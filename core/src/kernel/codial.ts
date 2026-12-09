import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  Drift,
  WorkspaceConfig,
  Facts,
  Graph,
  ModuleBinding,
  ModuleFact,
  ModuleSemanticsPatch,
  Requirement,
  RequirementStatus,
  TableSnapshot,
  WorkspaceDatabase,
} from './ir/index.js';
import {
  addProject,
  defaultWorkspace,
  listProjects,
  readWorkspace,
  removeProject,
  validateWorkspace,
  writeWorkspace,
} from './store/config.js';
import { FactsStore, FACTS_VERSION, ensureCodialDirs } from './store/factsStore.js';
import { resolvePaths } from './store/paths.js';
import { LinkStore } from './store/linkStore.js';
import { DomainStore } from './store/domainStore.js';
import { buildLinks } from './scan/links.js';
import { buildTaxonomy, findGroup, groupsByDimension } from './taxonomy/index.js';
import { buildDomainView } from './domain/view.js';
import type {
  Domain,
  DomainIndex,
  DomainView,
  Link,
  TaxonomyDimension,
  TaxonomyIndex,
} from './ir/link.js';
import {
  readWorkspaceIndex,
  registerWorkspace,
  touchWorkspace,
  unregisterWorkspace,
  updateWorkspace,
  reorderWorkspaces,
  type WorkspaceIndex,
} from './store/workspaceRegistry.js';
import { RequirementStore } from './store/requirementStore.js';
import { buildContext } from './views/context.js';
import { buildGraph } from './views/graph.js';
import { buildUnitDetail, type UnitDetail } from './views/unitDetail.js';
import {
  buildRelations,
  type RelationDensity,
  type RelationDetail,
  type RelationView,
  type DetailFlags,
} from './views/relations.js';
import { runDriftRules } from './views/check.js';
import { renderViews } from './views/render.js';
import { scanWorkspace } from './scan/index.js';
import { readSnapshot, runTbls } from './connection/tbls.js';
import { ConnectionStore } from './connection/store.js';
import {
  CONNECTION_DRIVERS,
  CUSTOM_DSN_EXAMPLES,
  connectionLabel,
  defaultConnectionName,
  validateProfile,
  type ConnectionDriver,
  type ConnectionProfile,
} from './connection/profile.js';
import { probeTblsVersion, resolveTblsPath } from './connection/resolver.js';
import { pickDirectory, pickFile, type PickAnchor, type PickResult } from './util/picker.js';

/**
 * ★★ 内核的唯一对外门面。
 *
 * 插件、MCP Server、CLI 都只调这个 —— 不直接碰内部模块。
 *
 * ★ 工作区是一等抽象：Codial(workspaceDir) 指向独立工作区目录，
 *   代码工程通过 workspace.json 链接进来（可多个、可任意目录）。
 */

export interface ScanOptions {
  /** 只扫这些工程 id */
  projects?: string[];
  /** 只扫这些技术栈 */
  stacks?: string[];
}

export interface ContextOptions {
  depth?: 'shallow' | 'full';
  includeRequirements?: boolean;
  includeAdrs?: boolean;
  includeStandards?: boolean;
  includeDrift?: boolean;
}

export interface CheckOptions {
  rules?: string[];
  includeInfo?: boolean;
}

export interface StatusSummary {
  project: string;
  /** 工作区下的工程 */
  projects: {
    id: string;
    name?: string;
    path: string;
    exists: boolean;
    unitCount: number;
    routeCount: number;
    tableCount: number;
    errors?: string[];
  }[];
  modules: {
    id: string;
    name?: string;
    status?: string;
    next?: string;
    owner?: string;
    summary?: string;
    tableCount: number;
    routeCount: number;
    unitCount: number;
  }[];
  totals: {
    projects: number;
    modules: number;
    tables: number;
    routes: number;
    units: number;
    requirements: number;
    openRequirements: number;
  };
}

export interface SearchHit {
  kind: 'module' | 'code' | 'table' | 'requirement' | 'adr' | 'standard' | 'project';
  id: string;
  title: string;
  path?: string;
  excerpt?: string;
}

/** 内核实例。 */
export class Codial {
  readonly root: string;
  readonly paths: ReturnType<typeof resolvePaths>;

  private readonly factsStore: FactsStore;
  private readonly requirementStore: RequirementStore;
  private readonly connectionStore: ConnectionStore;
  private readonly linkStore: LinkStore;
  private readonly domainStore: DomainStore;
  private configCache?: WorkspaceConfig;

  constructor(workspaceDir: string) {
    this.root = resolvePaths(workspaceDir).root;
    this.paths = resolvePaths(this.root);
    this.factsStore = new FactsStore(this.root);
    this.requirementStore = new RequirementStore(this.root);
    this.connectionStore = new ConnectionStore(this.root);
    this.linkStore = new LinkStore(this.paths);
    this.domainStore = new DomainStore(this.paths);
  }

  // ══════════════════════════════════════════════════════════
  // 多工作区注册表
  // ══════════════════════════════════════════════════════════

  /** 列出所有已注册工作区。 */
  async listRegisteredWorkspaces(): Promise<WorkspaceIndex> {
    return readWorkspaceIndex(this.paths.workspaceIndexFile);
  }

  /** 注册/创建工作区（目录必须存在；通常先 mkdir 再注册）。 */
  async registerWorkspace(root: string, name?: string): Promise<WorkspaceIndex> {
    const index = await registerWorkspace(this.paths.workspaceIndexFile, root, name);
    await touchWorkspace(this.paths.workspaceIndexFile, root);
    return index;
  }

  /** 修改工作区注册信息。 */
  async renameWorkspace(id: string, name: string): Promise<WorkspaceIndex> {
    return updateWorkspace(this.paths.workspaceIndexFile, id, { name });
  }

  /**
   * ★ 新建一个「默认工作区」——目录 + codial/ 骨架，一步到位。
   *
   *   与 registerWorkspace 的区别：registerWorkspace 要求目录已存在，
   *   这里负责把目录建出来、把 codial/workspace.json + facts.json 初始化好，
   *   再注册进全局注册表。
   *
   * @param baseDir 父目录（默认取用户主目录）
   * @param name    工作区名（默认 `workspace`，重复时自动加序号）
   */
  async createWorkspace(
    baseDir: string,
    name = 'workspace',
  ): Promise<{ root: string; name: string; id: string; index: WorkspaceIndex }> {
    const parent = path.resolve(baseDir);
    await fs.mkdir(parent, { recursive: true });

    // 同名加序号，避免直接覆盖已有目录
    let candidate = name;
    let n = 2;
    for (;;) {
      const target = path.join(parent, candidate);
      const exists = await fs
        .stat(target)
        .then(() => true)
        .catch(() => false);
      if (!exists) break;
      candidate = `${name}-${n++}`;
    }
    const root = path.join(parent, candidate);

    // 建目录 + codial/ 骨架（workspace.json / facts.json）
    await fs.mkdir(root, { recursive: true });
    const scoped = new Codial(root);
    await scoped.init();
    await scoped.writeWorkspace(defaultWorkspace(candidate));

    const index = await scoped.registerWorkspace(root, candidate);
    // 回传注册表里的 id —— 前端要靠它定位「刚建的工作区」
    const record = index.workspaces.find((w) => path.resolve(w.path) === path.resolve(root));
    return { root, name: candidate, id: record?.id ?? candidate, index };
  }

  /** 注销工作区（不删除目录与 codial 数据）。 */
  async unregisterWorkspace(idOrPath: string): Promise<WorkspaceIndex> {
    return unregisterWorkspace(this.paths.workspaceIndexFile, idOrPath);
  }

  /**
   * ★ 重排工作区顺序（拖拽排序）。
   *
   * @param ids 完整的新顺序（前端拖拽算出来的）
   */
  async reorderWorkspaces(ids: string[]): Promise<WorkspaceIndex> {
    return reorderWorkspaces(this.paths.workspaceIndexFile, ids);
  }

  /** 标记工作区最近打开。 */
  async touchWorkspace(): Promise<void> {
    await touchWorkspace(this.paths.workspaceIndexFile, this.root);
  }

  // ══════════════════════════════════════════════════════════
  // 工作区配置
  // ══════════════════════════════════════════════════════════

  /** 读 workspace.json。 */
  async workspace(): Promise<WorkspaceConfig> {
    if (this.configCache) return this.configCache;
    const cfg = await readWorkspace(this.paths.workspaceFile);
    this.configCache = cfg;
    return cfg;
  }

  /** 写 workspace.json。 */
  async writeWorkspace(config: WorkspaceConfig): Promise<void> {
    const problems = validateWorkspace(config);
    if (problems.length) throw new Error(`workspace.json 不合法：\n  - ${problems.join('\n  - ')}`);
    await writeWorkspace(this.paths.workspaceFile, config);
    this.configCache = config;
  }

  /** 兼容旧名。 */
  async config(): Promise<WorkspaceConfig> {
    return this.workspace();
  }

  /** 列出工作区里的工程（含绝对路径与存在性）。 */
  async listWorkspaceProjects(): Promise<
    { id: string; name?: string; path: string; absolutePath: string; exists: boolean; stacks?: string[] }[]
  > {
    return listProjects(this.root, this.paths.workspaceFile);
  }

  /** 添加工程到工作区。id 可省略 —— 从目录名自动推导。 */
  async addProject(input: {
    id?: string;
    name?: string;
    path: string;
    stacks?: string[];
  }): Promise<WorkspaceConfig> {
    const cfg = await addProject(this.root, this.paths.workspaceFile, {
      id: input.id,
      name: input.name,
      path: input.path,
      stacks: input.stacks,
    });
    this.configCache = cfg;
    return cfg;
  }

  /** 从工作区移除工程。 */
  async removeProject(id: string): Promise<WorkspaceConfig> {
    const cfg = await removeProject(this.paths.workspaceFile, id);
    this.configCache = cfg;
    return cfg;
  }

  // ══════════════════════════════════════════════════════════
  // 数据库连接（tbls 快照）
  // ══════════════════════════════════════════════════════════

  /** 列出数据库连接（含快照摘要）。 */
  async listDatabases(): Promise<WorkspaceDatabase[]> {
    const cfg = await this.workspace();
    return Promise.all((cfg.databases ?? []).map(async (db) => {
      const snap = await readSnapshot(this.dbSnapshotFile(db.id)).catch(() => null);
      const profile = await this.connectionStore.read(db.id);
      return {
        ...db,
        endpoint: db.endpoint ?? (profile ? connectionLabel(profile) : undefined),
        lastSnapshotAt: snap?.generatedAt ?? db.lastSnapshotAt,
        tableCount: snap?.tables.length ?? db.tableCount,
      };
    }));
  }

  /** 添加/修改数据库连接。 */
  async saveDatabase(input: WorkspaceDatabase): Promise<WorkspaceConfig> {
    if (!input.id?.trim()) throw new Error('数据库 id 必填');
    const cfg = await this.workspace();
    cfg.databases = cfg.databases ?? [];
    const index = cfg.databases.findIndex((d) => d.id === input.id);
    const next: WorkspaceDatabase = { ...input, lastError: undefined };
    if (index >= 0) cfg.databases[index] = { ...cfg.databases[index], ...next };
    else cfg.databases.push(next);
    await this.writeWorkspace(cfg);
    return cfg;
  }

  /** 删除数据库连接（含凭据与快照）。 */
  async removeDatabase(id: string): Promise<WorkspaceConfig> {
    const cfg = await this.workspace();
    const before = cfg.databases?.length ?? 0;
    cfg.databases = (cfg.databases ?? []).filter((d) => d.id !== id);
    if ((cfg.databases?.length ?? 0) === before) throw new Error(`数据库不存在：${id}`);
    await this.writeWorkspace(cfg);
    await this.connectionStore.remove(id).catch(() => undefined);
    await fs.rm(this.dbSnapshotFile(id), { force: true }).catch(() => undefined);
    return cfg;
  }

  // ── 连接配置（凭据不进 workspace.json）──

  /** 可用驱动列表（给前端渲染表单）。 */
  drivers(): { drivers: typeof CONNECTION_DRIVERS; dsnExamples: typeof CUSTOM_DSN_EXAMPLES } {
    return { drivers: CONNECTION_DRIVERS, dsnExamples: CUSTOM_DSN_EXAMPLES };
  }

  /** 读取已存连接的脱敏信息（不含密码）。 */
  async connectionInfo(id: string): Promise<{
    driver?: ConnectionDriver;
    endpoint?: string;
    hasPassword: boolean;
    defaultSchema?: string;
  }> {
    const cfg = await this.workspace();
    const db = (cfg.databases ?? []).find((d) => d.id === id);
    const profile = await this.connectionStore.read(id);
    return {
      driver: (profile?.driver ?? db?.driver) as ConnectionDriver | undefined,
      endpoint: profile ? connectionLabel(profile) : db?.endpoint,
      hasPassword: Boolean(profile?.password || profile?.dsn),
      defaultSchema: db?.defaultSchema,
    };
  }

  /** 测试连接：真的跑一次 tbls，返回表数与耗时。 */
  async testConnection(
    profile: ConnectionProfile,
    options: { defaultSchema?: string; include?: string[]; exclude?: string[] } = {},
  ): Promise<{ ok: true; tables: number; relations: number; elapsedMs: number }> {
    const errors = validateProfile(profile);
    const first = Object.values(errors)[0];
    if (first) throw new Error(first);
    const db: WorkspaceDatabase = {
      id: 'test',
      driver: profile.driver,
      defaultSchema: options.defaultSchema,
      include: options.include,
      exclude: options.exclude,
    };
    const started = Date.now();
    const { schema } = await runTbls({
      workspaceRoot: this.root,
      db,
      profile,
      snapshotFile: this.dbSnapshotFile('__test__'),
      timeoutMs: 120_000,
    });
    return {
      ok: true,
      tables: schema.tables.length,
      relations: schema.relations?.length ?? 0,
      elapsedMs: Date.now() - started,
    };
  }

  /**
   * 保存连接并立即拉取快照。
   * 密码写进凭据存储；workspace.json 只留 driver/endpoint/schema。
   */
  async saveConnection(input: {
    id: string;
    profile: ConnectionProfile;
    defaultSchema?: string;
    include?: string[];
    exclude?: string[];
    tblsPath?: string;
  }): Promise<{ db: WorkspaceDatabase; tables: number }> {
    if (!input.id?.trim()) throw new Error('数据库 id 必填');
    const cfg = await this.workspace();
    const existing = (cfg.databases ?? []).find((d) => d.id === input.id);
    const saved = await this.connectionStore.read(input.id);

    // 编辑模式：密码留空表示沿用已存的
    let profile = input.profile;
    if (!input.profile.password && saved?.driver === input.profile.driver && saved.password) {
      profile = { ...profile, password: saved.password };
    }
    if (input.profile.driver === 'custom' && !input.profile.dsn?.trim() && saved?.driver === 'custom' && saved.dsn) {
      profile = { ...profile, dsn: saved.dsn };
    }
    const errors = validateProfile(profile, { passwordOptional: Boolean(existing) });
    const first = Object.values(errors)[0];
    if (first) throw new Error(first);

    await this.connectionStore.save(input.id, profile);
    const db: WorkspaceDatabase = {
      id: input.id,
      name: existing?.name ?? defaultConnectionName(profile),
      driver: profile.driver,
      defaultSchema: input.defaultSchema?.trim() || existing?.defaultSchema,
      endpoint: connectionLabel(profile),
      include: input.include ?? existing?.include,
      exclude: input.exclude ?? existing?.exclude,
      tblsPath: input.tblsPath ?? existing?.tblsPath,
    };

    let tables = 0;
    let lastError: string | undefined;
    try {
      const { schema } = await runTbls({
        workspaceRoot: this.root,
        db,
        profile,
        snapshotFile: this.dbSnapshotFile(input.id),
      });
      tables = schema.tables.length;
      db.lastSnapshotAt = new Date().toISOString();
      db.tableCount = tables;
    } catch (e) {
      lastError = (e as Error).message;
      db.lastError = lastError;
    }

    cfg.databases = cfg.databases ?? [];
    const index = cfg.databases.findIndex((d) => d.id === input.id);
    if (index >= 0) cfg.databases[index] = { ...cfg.databases[index], ...db };
    else cfg.databases.push(db);
    await this.writeWorkspace(cfg);
    if (lastError) throw new Error(lastError);
    return { db, tables };
  }

  /** 用已保存的连接刷新快照。 */
  async snapshotDatabase(id: string): Promise<unknown> {
    const cfg = await this.workspace();
    const db = (cfg.databases ?? []).find((d) => d.id === id);
    if (!db) throw new Error(`数据库不存在：${id}`);
    const profile = await this.connectionStore.read(id);
    if (!profile) throw new Error(`连接 ${id} 没有凭据，请重新添加连接。`);
    try {
      const { schema } = await runTbls({
        workspaceRoot: this.root,
        db,
        profile,
        snapshotFile: this.dbSnapshotFile(id),
      });
      await this.saveDatabase({ ...db, lastSnapshotAt: new Date().toISOString(), tableCount: schema.tables.length, lastError: undefined });
      // ★ 快照刷新后立刻同步进事实层 —— 不用等下一次全量扫描。
      await this.syncTablesIntoFacts(cfg);
      return readSnapshot(this.dbSnapshotFile(id));
    } catch (e) {
      await this.saveDatabase({ ...db, lastError: (e as Error).message });
      throw e;
    }
  }

  /**
   * ★ 把快照里的表结构同步进事实层（只改 `facts.tables`，不动别的）。
   *
   *   快照刷新和代码扫描是**两条独立的链** ——
   *   数据库结构变了不该要求重扫代码，反之亦然。
   */
  private async syncTablesIntoFacts(config: WorkspaceConfig): Promise<void> {
    const facts = await this.factsStore.read();
    facts.tables = await this.collectTables(config);
    await this.factsStore.write(facts);
  }

  /**
   * 表结构快照 —— 含列名 / 类型 / 主键 / 外键。
   *
   *   来源是 tbls 快照（`codial/db/<id>.json`），
   *   按 db id 过滤；不传 dbId 则返回全部。
   */
  async tables(filter?: { dbId?: string; key?: string }): Promise<TableSnapshot[]> {
    const cfg = await this.workspace();
    let tables = await this.collectTables(cfg);
    if (filter?.dbId) tables = tables.filter((t) => t.db === filter.dbId);
    if (filter?.key) tables = tables.filter((t) => t.key === filter.key);
    return tables;
  }

  /** 读取最近一次数据库快照。 */
  async databaseSnapshot(id: string): Promise<unknown> {
    const cfg = await this.workspace();
    if (!(cfg.databases ?? []).some((d) => d.id === id)) throw new Error(`数据库不存在：${id}`);
    return readSnapshot(this.dbSnapshotFile(id)) ?? { db: id, tables: [], generatedAt: undefined };
  }

  /** tbls 可执行文件状态（给连接表单展示）。 */
  async tblsStatus(configured?: string): Promise<{
    ok: boolean;
    version?: string;
    resolvedPath?: string;
    error?: string;
  }> {
    try {
      const resolved = await resolveTblsPath(this.root, configured);
      const info = await probeTblsVersion(resolved);
      return { ok: info.ok, version: info.version, resolvedPath: info.resolvedPath, error: info.error };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** 浏览目录（给工程目录选择器用，支持 ~ 主目录与 Windows 盘符根切换）。 */
  async listDirectories(cwd?: string): Promise<{
    cwd: string;
    parent?: string;
    roots?: string[];
    entries: { name: string; path: string; hasChildren: boolean }[];
  }> {
    const raw = cwd?.trim();
    const expanded =
      !raw
        ? this.root
        : raw === '~'
          ? os.homedir()
          : raw.startsWith('~/') || raw.startsWith('~\\')
            ? path.join(os.homedir(), raw.slice(2))
            : raw;
    const base = path.resolve(expanded);
    const stat = await fs.stat(base).catch(() => null);
    if (!stat?.isDirectory()) throw new Error(`目录不存在：${base}`);

    const roots = await listFilesystemRoots();
    const items = await fs.readdir(base, { withFileTypes: true });
    const entries: { name: string; path: string; hasChildren: boolean }[] = [];
    for (const item of items) {
      if (!item.isDirectory()) continue;
      if (item.name.startsWith('.') || item.name === 'node_modules' || item.name === 'target') continue;
      const full = path.join(base, item.name);
      const hasChildren = await fs
        .readdir(full, { withFileTypes: true })
        .then((children) => children.some((c) => c.isDirectory() && !c.name.startsWith('.')))
        .catch(() => false);
      entries.push({ name: item.name, path: full, hasChildren });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return {
      cwd: base,
      parent: path.dirname(base) === base ? undefined : path.dirname(base),
      roots,
      entries,
    };
  }

  /** 打开系统原生的目录选择对话框。 */
  async pickDirectory(
    options: { startDir?: string; title?: string; anchor?: PickAnchor } = {},
  ): Promise<PickResult> {
    return pickDirectory({
      startDir: options.startDir ?? this.root,
      title: options.title,
      anchor: options.anchor,
    });
  }

  /** 打开系统原生的文件选择对话框。 */
  async pickFile(
    options: { startDir?: string; title?: string; filter?: string; anchor?: PickAnchor } = {},
  ): Promise<PickResult> {
    return pickFile({
      startDir: options.startDir ?? this.root,
      title: options.title,
      filter: options.filter,
      anchor: options.anchor,
    });
  }

  private dbSnapshotFile(id: string): string {
    // id 只允许安全字符，避免路径穿越
    const safe = id.replace(/[^A-Za-z0-9_-]/g, '_');
    return `${this.paths.dbDir}/${safe}.json`;
  }

  // ══════════════════════════════════════════════════════════
  // 扫描与读取
  // ══════════════════════════════════════════════════════════

  /** 扫描整个工作区 → 事实层。 */
  async scan(options: ScanOptions = {}): Promise<Facts> {
    const config = await this.workspace();
    // ★★★ 宽容读取 —— 事实层过期时**抢救语义字段**，不抛错。
    //
    //   ★ 为什么这里必须用 readTolerant 而不是 read：
    //     扫描要读上一版事实，是为了保住语义字段（summary/purpose/owner…）。
    //     而「上一版过期」恰恰是最需要重扫的场景 ——
    //     如果这里抛 StaleFactsError，扫描自己就被过期的事实层挡住，
    //     前端「重新扫描」按钮永远修不好（409 死锁）。
    const previous = (await this.factsStore.readTolerant()) ?? undefined;
    const facts = await scanWorkspace(this.root, config, { ...options, previous });
    // ★ 把 tbls 快照里的表结构并进 facts.tables ——
    //   快照本身存在 codial/db/<id>.json，但事实层是「一次拉齐」的入口，
    //   表结构必须在这里汇入，否则前端拿不到列信息。
    facts.tables = await this.collectTables(config);
    await this.factsStore.write(facts);

    // ── 关系层：扫描后重建边 ──
    //   单独存 links.json，不塞进 facts.json（边会频繁重算且体量大）。
    const links = buildLinks(facts.units ?? [], {
      dbIds: (config.databases ?? []).map((d) => d.id),
    });
    await this.linkStore.write(links);

    return facts;
  }

  /**
   * ★ 汇总所有数据库快照里的表结构。
   *
   *   快照按 db id 存在 `codial/db/<id>.json`，这里按配置顺序合并。
   *   同一个表名出现在多个库里时，用 `schema.key` 区分，避免互相覆盖。
   */
  private async collectTables(config: WorkspaceConfig): Promise<TableSnapshot[]> {
    const out: TableSnapshot[] = [];
    for (const db of config.databases ?? []) {
      const snap = await readSnapshot(this.dbSnapshotFile(db.id)).catch(() => null);
      if (!snap?.tables?.length) continue;
      for (const t of snap.tables) {
        // ★ 补上 db 标识 —— 快照是历史遗留的，可能没有这个字段
        out.push({ ...t, db: t.db ?? db.id });
      }
    }
    return out;
  }

  async facts(): Promise<Facts> {
    return this.factsStore.read();
  }

  // ══════════════════════════════════════════════════════════
  // 关系层（links）
  // ══════════════════════════════════════════════════════════

  /**
   * 关系边 —— 前端/后端/数据库的连接线。
   *
   * ★ 与 facts() 分开存（codial/links.json），因为：
   *   边会频繁重算，且体量大，不该塞进 facts.json。
   */
  async links(filter?: { kind?: Link['kind'] }): Promise<Link[]> {
    const all = await this.linkStore.read();
    return filter?.kind ? all.filter((l) => l.kind === filter.kind) : all;
  }

  /** 某单元的全部关系边。 */
  async linksOf(unitId: string): Promise<Link[]> {
    return this.linkStore.linksOf(unitId);
  }

  // ══════════════════════════════════════════════════════════
  // 粗分类（taxonomy）—— 规则引擎，无语义
  // ══════════════════════════════════════════════════════════

  /** 粗分类结果（多维度正交切分）。 */
  async taxonomy(): Promise<TaxonomyIndex> {
    const facts = await this.factsStore.read();
    const config = await this.workspace();
    // ★ cluster 维度需要关系边 + 入口 + 链路 —— 没有它们就退化成纯路径分类
    const links = await this.linkStore.read();
    return buildTaxonomy(facts.units ?? [], config, {
      links,
      entries: facts.entries ?? [],
      chains: facts.chains ?? [],
    });
  }

  /** 按维度取分组。 */
  async taxonomyGroups(dimension: TaxonomyDimension) {
    const taxonomy = await this.taxonomy();
    return groupsByDimension(taxonomy, dimension);
  }

  /** 取单个分组。 */
  async taxonomyGroup(id: string) {
    const taxonomy = await this.taxonomy();
    return findGroup(taxonomy, id);
  }

  // ══════════════════════════════════════════════════════════
  // 领域层（domains）—— Agent 语义划分
  // ══════════════════════════════════════════════════════════

  /** 领域列表。 */
  async listDomains(): Promise<Domain[]> {
    return this.domainStore.read();
  }

  /** 领域索引（含提案）。 */
  async domainIndex(): Promise<DomainIndex> {
    return this.domainStore.readIndex();
  }

  /**
   * ★ 领域视图 —— 前端/后端/数据库三合一。
   *
   * 这是「贯穿」的落地：给定一个领域 id，
   * 返回它在三层分别落在哪些文件、哪些表，以及怎么串起来的。
   */
  async domainView(domainId: string): Promise<DomainView | undefined> {
    const domains = await this.domainStore.read();
    const domain = domains.find((d) => d.id === domainId);
    if (!domain) return undefined;
    const facts = await this.factsStore.read();
    const links = await this.linkStore.read();
    return buildDomainView(domain, facts, links);
  }

  /**
   * ★ 提交领域划分提案 —— 只写草稿，不生效。
   *
   * ★ 为什么 propose / apply 分离：
   *   Agent 的判断需要人过一眼。propose 只落草稿，
   *   apply 才是显式动作，且永远可回滚（git 追踪 domains.json）。
   */
  async proposeDomains(domains: Domain[]): Promise<DomainIndex> {
    const proposals = domains.map((d) => ({
      ...d,
      status: 'proposed' as const,
      updatedAt: new Date().toISOString(),
    }));
    return this.domainStore.saveProposals(proposals);
  }

  /** 应用提案 → 生效的领域划分。 */
  async applyDomains(confirmedBy: 'agent' | 'human' = 'agent'): Promise<Domain[]> {
    return this.domainStore.applyProposals(confirmedBy);
  }

  /** 人工编辑单个领域。 */
  async updateDomain(domainId: string, patch: Partial<Domain>): Promise<Domain | undefined> {
    return this.domainStore.update(domainId, patch);
  }

  /** 删除领域。 */
  async removeDomain(domainId: string): Promise<boolean> {
    return this.domainStore.remove(domainId);
  }

  async graph(): Promise<Graph> {
    const facts = await this.factsStore.read();
    return buildGraph(facts);
  }

  /** ★ Agent 冷启动入口。 */
  async context(moduleId: string, options: ContextOptions = {}): Promise<unknown> {
    const facts = await this.factsStore.read();
    const pkg = buildContext(facts, moduleId, options);
    if (options.includeRequirements !== false) {
      pkg.requirements = await this.requirementStore.toRefs({ module: moduleId });
    }
    return pkg;
  }

  async listModules(): Promise<ModuleFact[]> {
    return this.factsStore.listModules();
  }

  /** 列出全部代码单元（可按工程/模块过滤）。 */
  async listUnits(filter?: { projectId?: string; moduleId?: string }): Promise<
    import('./ir/index.js').CodeUnit[]
  > {
    const facts = await this.factsStore.read();
    return (facts.units ?? []).filter(
      (u) =>
        (!filter?.projectId || u.projectId === filter.projectId) &&
        (!filter?.moduleId || u.moduleId === filter.moduleId ||
          (u.moduleCandidates ?? []).some((c) => c.module === filter.moduleId)),
    );
  }

  /** 列出 Agent/人确认过的归属绑定。 */
  async listBindings(): Promise<ModuleBinding[]> {
    return (await this.factsStore.read()).bindings ?? [];
  }

  /**
   * ★ 单元详情 —— 「点开一个类，看清它到底是什么」。
   *
   *   一次响应里给全：
   *     · 单元本身（方法签名 / 字段 / 引用）
   *     · 上游（谁引用它）+ 下游（它引用谁）
   *     · 关联的表（含数据库列）
   *     · PO ↔ 数据库列的字段对照
   *
   * ★ 数据来源都是现成的 —— facts.json + links.json + tbls 快照，
   *   这层只做聚合，不做推断。
   */
  async unitDetail(unitId: string): Promise<UnitDetail | null> {
    const facts = await this.factsStore.read();
    const links = await this.linkStore.read();
    const cfg = await this.workspace();
    const tables = await this.collectTables(cfg);
    return buildUnitDetail(unitId, {
      units: facts.units ?? [],
      links,
      tables,
    });
  }

  /**
   * ★★★ 关联视图 —— 「选中任意一个点，看它连着什么」。
   *
   *   ★ 这是新模型的核心能力：
   *     之前只能「从入口往下看」，现在**任意节点都能当起点**：
   *       · 选一个基础层的 Mapper  → 往上找它的入口、往下找它碰的表
   *       · 选一个数据结构（PO）    → 找出所有用到它的入口 / 功能 / 基础层
   *       · 选一个功能层 Service   → 找出它的入口层 + 基础层 + 流动的数据体
   *
   *   ★ id 的前缀决定节点种类：
   *     `entry:<entryId>` → 入口
   *     `table:<key>`     → 表
   *     其它              → 代码单元
   */
  /**
   * ★★★ v12：关联视图 —— 主控从「跳数」换成「信息密度」。
   *
   *   @param density 信息密度 —— `compact` / `standard` / `full`
   */
  async relations(
    centerId: string,
    density: RelationDensity = 'standard',
    showInjected = false,
    detail?: RelationDetail,
    /**
     * ★★★ v29：**显示开关（位掩码）** —— 「显示什么」的**自由组合**。
     *
     * ★ 与 `detail` 的关系：
     *   · `detail` —— 旧的五档快捷方式
     *   · `flags`  —— 新的自由组合（用户在 rc-toolbar 里逐项勾选）
     *
     * ★ 两者都给了 → `flags` 优先。
     */
    flags?: DetailFlags,
  ): Promise<RelationView | null> {
    const facts = await this.factsStore.read();
    const links = await this.linkStore.read();
    const cfg = await this.workspace();
    const tables = await this.collectTables(cfg);
    return buildRelations(centerId, {
      units: facts.units ?? [],
      links,
      entries: facts.entries ?? [],
      chains: facts.chains ?? [],
      // ★★★ 方法级边 —— 方法中心（`<unitId>#<method>`）的**唯一**依据。
      //
      //   ★ 不传的话，`buildMethodView` 拿到的是空边集 ——
      //     BFS 一步都走不动，方法中心会**静默降级**成类级视图，
      //     用户看到的就是「一堆注入依赖」（原始问题的根因）。
      methodEdges: facts.methodEdges ?? [],
      tables,
      density,
      showInjected,
      detail,
      flags,
    });
  }

  async status(): Promise<StatusSummary> {
    const facts = await this.factsStore.read();
    const projects = await this.listWorkspaceProjects();
    const requirements = await this.requirementStore.list();
    const projectStats = new Map((facts.projects ?? []).map((p) => [p.id, p]));

    return {
      project: facts.project.name,
      projects: projects.map((p) => {
        const stat = projectStats.get(p.id);
        return {
          id: p.id,
          name: p.name,
          path: p.path,
          exists: p.exists,
          unitCount: stat?.unitCount ?? 0,
          routeCount: stat?.routeCount ?? 0,
          tableCount: stat?.tableCount ?? 0,
          errors: stat?.errors,
        };
      }),
      modules: facts.modules.map((m) => ({
        id: m.id,
        name: m.name,
        status: m.status,
        next: m.next,
        owner: m.owner,
        summary: m.summary,
        tableCount: m.tables?.length ?? 0,
        routeCount: m.routes?.length ?? 0,
        unitCount: m.codeUnits?.length ?? 0,
      })),
      totals: {
        projects: projects.length,
        modules: facts.modules.length,
        tables: facts.tables?.length ?? 0,
        routes: facts.modules.reduce((n, m) => n + (m.routes?.length ?? 0), 0),
        units: facts.units?.length ?? 0,
        requirements: requirements.length,
        openRequirements: requirements.filter((r) => r.status !== 'done' && r.status !== 'dropped')
          .length,
      },
    };
  }

  async search(query: string): Promise<SearchHit[]> {
    const facts = await this.factsStore.read();
    const q = query.toLowerCase();
    const hits: SearchHit[] = [];
    for (const p of await this.listWorkspaceProjects()) {
      if (p.id.toLowerCase().includes(q) || p.name?.toLowerCase().includes(q)) {
        hits.push({ kind: 'project', id: p.id, title: p.name ?? p.id, path: p.path });
      }
    }
    for (const m of facts.modules) {
      if (
        m.id.toLowerCase().includes(q) ||
        m.name?.toLowerCase().includes(q) ||
        m.summary?.toLowerCase().includes(q)
      ) {
        hits.push({ kind: 'module', id: m.id, title: m.name ?? m.id, excerpt: m.summary });
      }
    }
    for (const u of facts.units ?? []) {
      if (u.fqn.toLowerCase().includes(q)) {
        hits.push({ kind: 'code', id: u.id, title: u.fqn, path: u.file });
      }
    }
    for (const t of facts.tables ?? []) {
      if (t.key.toLowerCase().includes(q)) {
        hits.push({ kind: 'table', id: t.key, title: t.key, excerpt: t.comment });
      }
    }
    for (const r of await this.requirementStore.list()) {
      if (
        r.id.toLowerCase().includes(q) ||
        r.title?.toLowerCase().includes(q) ||
        r.excerpt?.toLowerCase().includes(q)
      ) {
        hits.push({
          kind: 'requirement',
          id: r.id,
          title: r.title ?? r.id,
          path: r.path,
          excerpt: r.excerpt,
        });
      }
    }
    return hits;
  }

  // ══════════════════════════════════════════════════════════
  // 写入（Agent 用）
  // ══════════════════════════════════════════════════════════

  async updateSemantics(moduleId: string, patch: ModuleSemanticsPatch): Promise<ModuleFact> {
    return this.factsStore.updateSemantics(moduleId, patch);
  }

  /** 确认模块归属（带证据，可审计）。 */
  async confirmModule(binding: ModuleBinding): Promise<void> {
    const facts = await this.factsStore.read();
    const key = (b: ModuleBinding) => `${b.moduleId}:${b.unitId ?? b.tableKey ?? b.paths?.join(',') ?? ''}`;
    facts.bindings = (facts.bindings ?? []).filter((b) => key(b) !== key(binding));
    facts.bindings.push({ ...binding, confirmedAt: binding.confirmedAt ?? new Date().toISOString() });
    await this.factsStore.write(facts);
  }

  async mergeModules(from: string, into: string): Promise<void> {
    const facts = await this.factsStore.read();
    const source = facts.modules.find((m) => m.id === from);
    const target = facts.modules.find((m) => m.id === into);
    if (!source) throw new Error(`模块不存在：${from}`);
    if (!target) throw new Error(`模块不存在：${into}`);
    target.paths = [...(target.paths ?? []), ...(source.paths ?? [])];
    target.tables = [...(target.tables ?? []), ...(source.tables ?? [])];
    target.codeUnits = [...(target.codeUnits ?? []), ...(source.codeUnits ?? [])];
    target.routes = [...(target.routes ?? []), ...(source.routes ?? [])];
    target.dependsOn = [...new Set([...(target.dependsOn ?? []), ...(source.dependsOn ?? [])])];
    facts.modules = facts.modules.filter((m) => m.id !== from);
    await this.factsStore.write(facts);
  }

  async splitModule(from: string, to: string, units: string[]): Promise<void> {
    const facts = await this.factsStore.read();
    const source = facts.modules.find((m) => m.id === from);
    let target = facts.modules.find((m) => m.id === to);
    if (!source) throw new Error(`模块不存在：${from}`);
    if (!target) {
      target = { id: to };
      facts.modules.push(target);
    }
    const moving = new Set(units);
    const staying: ModuleFact['codeUnits'] = [];
    const movingUnits: ModuleFact['codeUnits'] = [];
    for (const unit of source.codeUnits ?? []) {
      (moving.has(unit.id) ? movingUnits : staying).push(unit);
    }
    source.codeUnits = staying;
    target.codeUnits = [...(target.codeUnits ?? []), ...movingUnits];
    await this.factsStore.write(facts);
  }

  async assignUnit(unitId: string, moduleId: string): Promise<void> {
    const facts = await this.factsStore.read();
    for (const module of facts.modules) {
      const units = module.codeUnits ?? [];
      const index = units.findIndex((u) => u.id === unitId);
      if (index >= 0) {
        const [unit] = units.splice(index, 1);
        if (unit) unit.moduleId = moduleId;
        module.codeUnits = units;
      }
    }
    for (const unit of facts.units ?? []) {
      if (unit.id === unitId) unit.moduleId = moduleId;
    }
    await this.factsStore.write(facts);
  }

  // ══════════════════════════════════════════════════════════
  // 需求
  // ══════════════════════════════════════════════════════════

  async listRequirements(filter?: {
    module?: string;
    status?: RequirementStatus;
  }): Promise<Requirement[]> {
    return this.requirementStore.list(filter);
  }

  async createRequirement(input: {
    title: string;
    module?: string;
    owner?: string;
    body?: string;
  }): Promise<Requirement> {
    return this.requirementStore.create(input);
  }

  async updateRequirement(
    id: string,
    patch: Partial<Pick<Requirement, 'title' | 'status' | 'module' | 'owner'>>,
  ): Promise<Requirement> {
    return this.requirementStore.update(id, patch);
  }

  async appendAnalysis(id: string, content: string, author: 'agent' | 'human' = 'agent'): Promise<void> {
    await this.requirementStore.appendAnalysis(id, content, author);
  }

  // ══════════════════════════════════════════════════════════
  // 派生与校验
  // ══════════════════════════════════════════════════════════

  async project(): Promise<{ path: string; bytes: number }[]> {
    const facts = await this.factsStore.read();
    const files = renderViews(facts);
    const written: { path: string; bytes: number }[] = [];
    for (const file of files) {
      const abs = `${this.paths.viewsDir}/${file.path}`;
      await fs.mkdir(abs.slice(0, abs.lastIndexOf('/')), { recursive: true });
      await fs.writeFile(abs, file.content, 'utf8');
      written.push({ path: file.path, bytes: Buffer.byteLength(file.content, 'utf8') });
    }
    return written;
  }

  async check(options: CheckOptions = {}): Promise<Drift[]> {
    const facts = await this.factsStore.read();
    const config = await this.workspace();
    const drifts = runDriftRules(facts, config as never, options);
    // 工作区级新增：工程路径失联
    for (const p of await this.listWorkspaceProjects()) {
      if (!p.exists) {
        drifts.push({
          rule: 'project.missing',
          severity: 'error',
          detail: `工程 ${p.id} 的路径不存在：${p.absolutePath}`,
          subject: p.id,
          hint: '更新 workspace.json 里的 projects[].path',
        });
      }
    }
    return drifts;
  }

  async init(): Promise<{ created: string[] }> {
    await ensureCodialDirs(this.root);
    const created: string[] = [];
    const workspaceExists = await fs
      .access(this.paths.workspaceFile)
      .then(() => true)
      .catch(() => false);
    if (!workspaceExists) {
      await this.writeWorkspace(defaultWorkspace(this.root.split(/[\\/]/).pop() ?? 'workspace'));
      created.push('codial/workspace.json');
    }
    const factsExists = await fs
      .access(this.paths.factsFile)
      .then(() => true)
      .catch(() => false);
    if (!factsExists) {
      const config = await this.workspace();
      await this.factsStore.write({
        // ★ 用 FACTS_VERSION，别写死数字 —— 事实层升级时这里不用改。
        version: FACTS_VERSION,
        generatedAt: new Date().toISOString(),
        project: { name: config.name },
        modules: [],
        bindings: [],
        units: [],
        tables: [],
      });
      created.push('codial/facts.json');
    }
    return { created };
  }
}

/** 所有外部入口都走这个函数。 */
export function createCodial(workspaceDir: string = process.cwd()): Codial {
  return new Codial(workspaceDir);
}

async function listFilesystemRoots(): Promise<string[]> {
  if (process.platform !== 'win32') return ['/'];
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const checks = await Promise.all(
    letters.map(async (letter) => {
      const root = `${letter}:\\`;
      const ok = await fs
        .stat(root)
        .then((s) => s.isDirectory())
        .catch(() => false);
      return ok ? root : null;
    }),
  );
  return checks.filter((r): r is string => Boolean(r));
}
