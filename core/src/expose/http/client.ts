import type {
  Chain,
  ClassificationDecision,
  ClassificationQueueItem,
  ClassificationTarget,
  ClassificationTrace,
  CodeUnit,
  ConnectionProfile,
  Database,
  DirListing,
  DiscoveredInstance,
  Domain,
  DomainIndex,
  DomainView,
  Drift,
  DriverInfo,
  DsnExample,
  Entry,
  Facts,
  Link,
  ModuleFact,
  PickAnchor,
  PickResult,
  PlanFile,
  PlanModule,
  ProfileMeta,
  ProfileSelection,
  ProjectTree,
  RelationDensity,
  RelationDetail,
  DetailFlags,
  RelationScope,
  RelationView,
  Snapshot,
  Status,
  TableSnapshot,
  TaxonomyDimension,
  TaxonomyGroup,
  TaxonomyIndex,
  UnitDetail,
  WorkspaceInfo,
  WorkspaceProject,
  WorkspaceRecord,
} from './contract.js';
import { flagsToQuery } from './contract.js';
import { OPERATIONS, type OperationName } from '../../protocol/operations.js';

/**
 * ★★★ v16：事实层过期错误 —— 客户端可识别。
 *
 * ★ 为什么客户端要能识别：
 *   内核在事实层过期时返 **409 + `code: 'STALE_FACTS'`**，
 *   而不是笼统的 500。
 *
 *   ★ 前端据此显示「请重新扫描」的横幅，
 *     而不是让用户对着「服务器错误」发呆。
 *
 * ★ 这是本次重构的核心保障之一：
 *   以前事实层结构过期时内核**静默降级**，
 *   用户拿到的是一份**错误的**关联图且毫无察觉。
 */
export class StaleFactsError extends Error {
  /** 机器可读的错误码（如 `STALE_FACTS`） */
  readonly code: string;
  /** 是否可以通过重新扫描修复 */
  readonly rescan: boolean;
  /** 事实层里的版本号 */
  readonly foundVersion: unknown;
  /** 期望的版本号 */
  readonly expectedVersion: unknown;

  constructor(
    message: string,
    opts: {
      code?: string;
      rescan?: boolean;
      foundVersion?: unknown;
      expectedVersion?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'StaleFactsError';
    this.code = opts.code ?? 'STALE_FACTS';
    this.rescan = opts.rescan ?? true;
    this.foundVersion = opts.foundVersion;
    this.expectedVersion = opts.expectedVersion;
  }
}

/**
 * CodialClient —— ★ 客户端 SDK（纯 fetch，零 Node 依赖）。
 *
 * ★ 设计约束：**零 Node 依赖**。
 *   只用 `fetch`（Node 18+ / 浏览器 / VSCode / Cursor / Electron 全都有），
 *   不 import fs/path —— 所以能在任何宿主里跑。
 *
 * ★ 与内核的关系：
 *   客户端只认 HTTP 协议（`/api/*`），不认内核的实现。
 *   内核怎么实现（进程内、MCP、别的语言）客户端都不关心。
 *   这就是「内核与客户端分离」的落点。
 *
 * ★ 没有进程内降级：
 *   连不上就是连不上 —— 抛错，让调用方明确知道「内核没起」。
 *   （要进程内能力就用 @dustporridge/codial-core 的 createCodial，那是另一条路。）
 *
 * ★ 用法：
 *   // Web（相对路径，走 Vite proxy 或同源）
 *   const client = new CodialClient({ url: '' });
 *   // IDE 插件 / Electron（直连）
 *   const client = new CodialClient({ url: 'http://127.0.0.1:3780' });
 */

export interface CodialClientOptions {
  /** 内核服务地址（如 http://127.0.0.1:3780）。空串 = 相对路径（当前源）。 */
  url?: string;
  /** 请求超时（毫秒），默认 30s */
  timeout?: number;
  /** 自定义 fetch 实现（测试或特殊宿主用） */
  fetch?: typeof globalThis.fetch;
}

export interface CodialClientRequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
  timeout?: number;
}

/** 客户端 —— 所有客户端（Web / Cursor / VSCode / Electron / CLI）都用这一个门面。 */
export class CodialClient {
  /** 内核服务地址（去掉末尾斜杠）。空串表示「相对路径」。 */
  readonly url: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(options: CodialClientOptions = {}) {
    // ★ 允许空 url —— 浏览器里用相对路径（'/api/xxx'）走同源 / 代理。
    //   空串不是「没填」，而是「就当前源」。
    this.url = (options.url ?? '').replace(/\/$/, '');
    this.timeoutMs = options.timeout ?? 30_000;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  // ══════════════════════════════════════════════════════════
  // 连接
  // ══════════════════════════════════════════════════════════

  /**
   * 探活一组候选地址，返回第一个健康的。
   *
   * ★ 客户端通用 —— 不依赖文件系统。
   *   「有哪些内核实例」由调用方告诉客户端（它可以读注册表、
   *   读配置、或者硬编码），客户端只负责探活。
   */
  static async firstHealthy(
    urls: string[],
    options: CodialClientOptions = {},
  ): Promise<CodialClient | null> {
    for (const url of urls) {
      const client = new CodialClient({ ...options, url });
      if (await client.ping()) return client;
    }
    return null;
  }

  /**
   * 探活一组候选地址，返回所有实例的健康状态。
   *
   * ★ 浏览器端读不到 ~/.codial/daemon.json（那是内核的落盘实现），
   *   所以「有哪些实例」由调用方给出，客户端只负责探活。
   */
  static async discover(
    urls: string[],
    options: CodialClientOptions = {},
  ): Promise<DiscoveredInstance[]> {
    const results: DiscoveredInstance[] = [];
    for (const url of urls) {
      const healthy = await pingUrl(`${url.replace(/\/$/, '')}/api/health`, options.fetch);
      results.push({
        id: url,
        pid: 0,
        port: Number(new URL(url).port || 3780),
        host: new URL(url).hostname,
        root: '',
        startedAt: '',
        healthy,
      });
    }
    return results;
  }

  /** 探活。 */
  async ping(): Promise<boolean> {
    try {
      const res = await this.request('/api/health', { method: 'GET' });
      return res.ok;
    } catch {
      return false;
    }
  }

  // ══════════════════════════════════════════════════════════
  // 工作区
  // ══════════════════════════════════════════════════════════

  async workspace(): Promise<WorkspaceInfo> {
    return this.get('/api/workspace');
  }

  async workspaces(): Promise<WorkspaceRecord[]> {
    return this.get('/api/workspaces');
  }

  async switchWorkspace(root: string): Promise<{ root: string }> {
    return this.post('/api/workspace', { root });
  }

  async init(): Promise<unknown> {
    return this.post('/api/workspace/init', {});
  }

  async renameWorkspace(id: string, name: string): Promise<WorkspaceRecord> {
    return this.post('/api/workspaces/update', { id, name });
  }

  async removeWorkspace(id: string): Promise<{ ok: boolean }> {
    return this.post('/api/workspaces/remove', { id });
  }

  /**
   * ★ 重排工作区顺序（拖拽排序）。
   *
   * @param ids 完整的新顺序 —— 不是「移动了哪几个」。
   */
  async reorderWorkspaces(ids: string[]): Promise<unknown> {
    return this.post('/api/workspaces/reorder', { ids });
  }

  async createWorkspace(body: { root: string; name?: string }): Promise<WorkspaceRecord> {
    return this.post('/api/workspaces', body);
  }

  /** 新建默认工作区（建目录 + codial/ 骨架 + 注册进全局注册表）。 */
  async createDefaultWorkspace(
    body: { baseDir?: string; name?: string } = {},
  ): Promise<{ root: string; name: string; id: string }> {
    return this.post('/api/workspaces/create', body);
  }

  /** 按操作注册表发起通用调用（自动继承 method / path / timeoutMs）。 */
  async call<TRes = unknown>(
    name: OperationName,
    body?: unknown,
    query?: Record<string, string | undefined>,
  ): Promise<TRes> {
    const spec = OPERATIONS[name];
    const queryStr = query ? qs(query) : '';
    const fullPath = `${spec.path}${queryStr}`;
    const opts = spec.timeoutMs ? { timeout: spec.timeoutMs } : {};
    if (spec.method === 'GET') {
      return this.get<TRes>(fullPath, opts);
    }
    return this.post<TRes>(fullPath, body ?? {}, opts);
  }

  // ══════════════════════════════════════════════════════════
  // 工程
  // ══════════════════════════════════════════════════════════

  async projects(): Promise<WorkspaceProject[]> {
    return this.get('/api/projects');
  }

  async addProject(body: { id?: string; path: string; name?: string; stacks?: string[] }): Promise<WorkspaceProject[]> {
    return this.post('/api/projects', body);
  }

  async removeProject(id: string): Promise<WorkspaceProject[]> {
    return this.post('/api/projects/remove', { id });
  }

  // ══════════════════════════════════════════════════════════
  // 内容
  // ══════════════════════════════════════════════════════════

  /** ★ 重新扫描 —— 返回整个 facts 文档。 */
  async profiles(): Promise<{
    available: ProfileMeta[];
    active: { genericOnly?: boolean; enabled?: Record<string, boolean> };
  }> {
    return this.get('/api/profiles');
  }

  async saveProfiles(profiles: {
    genericOnly?: boolean;
    enabled?: Record<string, boolean>;
  }): Promise<{ genericOnly?: boolean; enabled?: Record<string, boolean> }> {
    return this.post('/api/profiles', profiles);
  }

  async scan(
    options: {
      projects?: string[];
      stacks?: string[];
      profiles?: ProfileSelection;
    } = {},
  ): Promise<Facts> {
    return this.post('/api/scan', options);
  }

  async facts(): Promise<Facts> {
    return this.get('/api/facts');
  }

  async modules(): Promise<ModuleFact[]> {
    return this.get('/api/modules');
  }

  async units(filter: { projectId?: string; moduleId?: string } = {}): Promise<CodeUnit[]> {
    return this.get(`/api/units${qs(filter)}`);
  }

  async graph(): Promise<unknown> {
    return this.get('/api/graph');
  }

  async drift(): Promise<Drift[]> {
    return this.get('/api/drift');
  }

  /** ★ 生成模块上下文包 —— Agent 冷启动入口。 */
  async context(moduleId: string): Promise<unknown> {
    return this.get(`/api/context/${encodeURIComponent(moduleId)}`);
  }

  async status(): Promise<Status> {
    return this.get('/api/status');
  }

  async requirements(): Promise<unknown[]> {
    return this.get('/api/requirements');
  }

  // ══════════════════════════════════════════════════════════
  // 入口 / 链路 —— 分类的核心抓手
  // ══════════════════════════════════════════════════════════

  async entries(params: { projectId?: string; kind?: string } = {}): Promise<Entry[]> {
    return this.get(`/api/entries${qs(params)}`);
  }

  async chains(params: { projectId?: string; chainId?: string; stack?: string } = {}): Promise<Chain[]> {
    return this.get(`/api/chains${qs(params)}`);
  }

  /**
   * ★ 表结构快照 —— 含列名 / 类型 / 主键 / 外键。
   *
   *   来自 tbls 快照（连库扫出来的），代码扫描只能拿到表名。
   */
  async tables(params: { dbId?: string; key?: string } = {}): Promise<TableSnapshot[]> {
    return this.get(`/api/tables${qs(params)}`);
  }

  /**
   * ★ 单元详情 —— 「点开一个类，看清它到底是什么」。
   *
   *   给全：方法签名（入参/出参）、字段、上下游引用、关联表、PO↔DB 字段对照。
   */
  async unitDetail(unitId: string): Promise<UnitDetail> {
    return this.get(`/api/units/${encodeURIComponent(unitId)}`);
  }

  /**
   * ★★★ 关联视图 —— 「选中任意一个点，看它连着什么」。
   *
   *   ★ 任意节点都能当起点：
   *     · 代码单元 id（`com.x.FooService`）
   *     · 入口 id（`entry:<entryId>`）
   *     · 表 key（`table:<key>`）
   *
   * ★★★ v12：density = 信息密度（默认 standard）
   *   compact  精简 —— 只画主干三层 + 方法签名
   *   standard 标准 —— 主干 + 数据体 + 数据流转线
   *   full     完整 —— 再加上支撑层和全部挂载线
   *
   * ★★★ v13：showInjected = 是否显示「旁挂依赖」
   *   被宿主注入、但**不在方法路径上**的单元
   *   （比如 Controller 注入了 6 个 Service，但这个方法只调了 1 个）
   *
   *   默认 false —— 只显示这条链路**真正走过**的单元。
   *
   * ★★★ v16：granularity = 粒度 —— 「看清到哪一层」
   *   method 方法级 —— 一个方法一个框，边带方法名
   *   class  类级   —— 一个类一个框
   *   mixed  混合   —— 方法框为主，混入类框（默认）
   *
   * ★★★ v16.2：detail = 显示层级 —— 「我要看多详细」
   *   chain 追链 / flow 数据流 / class 全景 / full 完整
   *   ★ 传了就用它（取代 density + granularity）；没传则用旧参数。
   */
  async relations(
    centerId: string,
    density: RelationDensity = 'standard',
    showInjected = false,
    /**
     * ★★★ v16.2：detail = 显示层级 —— 「我要看多详细」
     *   chain 追链 / flow 数据流 / class 全景 / full 完整
     *   ★ 传了就用它（取代 density）；没传则用默认档位。
     */
    detail?: RelationDetail,
    /**
     * ★★★ v29：**显示开关（位掩码）** —— 「显示什么」的**自由组合**。
     *
     * ★ 与 `detail` 的关系：`flags` 优先于 `detail`（位掩码更精确）。
     * ★ 序列化：`?detail=method|data|support|helper|fields`
     */
    flags?: DetailFlags,
    scope?: RelationScope,
  ): Promise<RelationView> {
    const injected = showInjected ? '&injected=1' : '';
    const scopePart = scope ? `&scope=${scope}` : '';
    // ★★★ v29：位掩码优先 —— 它比五档更精确
    const detailPart = flags
      ? `&detail=${flagsToQuery(flags)}`
      : detail
        ? `&detail=${detail}`
        : '';
    return this.get(
      `/api/relations/${encodeURIComponent(centerId)}?density=${density}${detailPart}${injected}${scopePart}`,
    );
  }

  // ══════════════════════════════════════════════════════════
  // 关系层 / 粗分类 / 领域层
  // ══════════════════════════════════════════════════════════

  async links(filter: { kind?: string; unitId?: string } = {}): Promise<Link[]> {
    return this.get(`/api/links${qs(filter)}`);
  }

  async taxonomy(
    dimension?: TaxonomyDimension,
  ): Promise<TaxonomyIndex | { dimension: string; groups: TaxonomyGroup[] }> {
    return this.get(`/api/taxonomy${dimension ? `?dimension=${encodeURIComponent(dimension)}` : ''}`);
  }

  /** 拉取全部维度的粗分类（Web 端及后续多端插件共用）。 */
  async taxonomyAll(): Promise<TaxonomyIndex> {
    const primary = await this.taxonomy();
    const dims: TaxonomyDimension[] = ['stack', 'module', 'layer', 'package'];
    const rest = await Promise.all(
      dims.map((d) =>
        this.taxonomy(d).then(
          (r) => ('groups' in r ? r.groups : []),
          () => [] as TaxonomyGroup[],
        ),
      ),
    );
    const groups = [
      ...('groups' in primary ? primary.groups : []),
      ...rest.flat(),
    ];
    return {
      version: 1,
      groups,
      dimensions: [
        { id: 'cluster', label: '候选域', primary: true },
        { id: 'stack', label: '技术栈' },
        { id: 'module', label: '工程模块' },
        { id: 'layer', label: '分层' },
        { id: 'package', label: '包路径' },
      ],
    };
  }

  async domains(): Promise<DomainIndex> {
    return this.get('/api/domains');
  }

  async domainView(domainId: string): Promise<DomainView> {
    return this.get(`/api/domain-view/${encodeURIComponent(domainId)}`);
  }

  async proposeDomains(domains: Domain[]): Promise<{ applied: boolean }> {
    return this.post('/api/domains', { domains });
  }

  async applyDomains(confirmedBy: 'human' | 'agent' = 'human'): Promise<{ applied: boolean }> {
    return this.post('/api/domains/apply', { confirmedBy });
  }

  async search(query: string): Promise<unknown[]> {
    return this.get(`/api/search?q=${encodeURIComponent(query)}`);
  }

  // ══════════════════════════════════════════════════════════
  // 数据库 / 目录
  // ══════════════════════════════════════════════════════════

  /**
   * 取驱动列表。
   *
   * ★ 内核返回的是 { drivers, dsnExamples }，不是扁平数组 —— 这里拆开。
   */
  async drivers(): Promise<DriverInfo[]> {
    const res = await this.get<{ drivers?: DriverInfo[]; dsnExamples?: DsnExample[] }>('/api/drivers');
    return res.drivers ?? [];
  }

  /** 取 DSN 示例（BigQuery / Snowflake 等自定义驱动的参考写法）。 */
  async dsnExamples(): Promise<DsnExample[]> {
    const res = await this.get<{ drivers?: DriverInfo[]; dsnExamples?: DsnExample[] }>('/api/drivers');
    return res.dsnExamples ?? [];
  }

  async databases(): Promise<Database[]> {
    return this.get('/api/databases');
  }

  async saveDatabase(body: {
    id?: string;
    name?: string;
    driver?: string;
    dsnEnv?: string;
    defaultSchema?: string;
    tblsPath?: string;
    include?: string[];
    exclude?: string[];
  }): Promise<Database[]> {
    return this.post('/api/databases', body);
  }

  async removeDatabase(id: string): Promise<Database[]> {
    return this.post('/api/databases/remove', { id });
  }

  /** ★ 生成 tbls 快照（写操作 —— 重新扫数据库）。 */
  async snapshotDatabase(id: string): Promise<Snapshot> {
    return this.post('/api/databases/snapshot', { id });
  }

  /** ★ 读已有快照（不重新生成）。 */
  async databaseSnapshot(id: string): Promise<Snapshot> {
    return this.get(`/api/databases/${encodeURIComponent(id)}/snapshot`);
  }

  // ── 连接测试（codial-cursor 那套 profile 模型）──

  async testConnection(body: {
    profile: ConnectionProfile;
    defaultSchema?: string;
    include?: string[];
    exclude?: string[];
  }): Promise<{ ok: boolean; message?: string; tableCount?: number }> {
    return this.post('/api/connections/test', body);
  }

  async saveConnection(body: {
    id?: string;
    profile: ConnectionProfile;
    defaultSchema?: string;
    tblsPath?: string;
  }): Promise<{ id: string }> {
    return this.post('/api/connections/save', body);
  }

  async connectionInfo(id: string): Promise<{ profile: ConnectionProfile; endpoint?: string }> {
    return this.get(`/api/connections/${encodeURIComponent(id)}/info`);
  }

  async tblsStatus(tblsPath?: string): Promise<unknown> {
    return this.get(`/api/tbls/status${tblsPath ? `?tblsPath=${encodeURIComponent(tblsPath)}` : ''}`);
  }

  async directories(cwd?: string): Promise<DirListing> {
    return this.get(`/api/directories${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`);
  }

  /** 弹出原生目录选择框（只有桌面宿主有 UI 时可用）。 */
  async pickDirectory(title?: string, startDir?: string, anchor?: PickAnchor): Promise<PickResult> {
    return this.post('/api/pick/directory', { title, startDir, anchor }, { timeout: 190_000 });
  }

  /** 弹出原生文件选择框。 */
  async pickFile(
    title?: string,
    startDir?: string,
    filter?: string,
    anchor?: PickAnchor,
  ): Promise<PickResult> {
    return this.post('/api/pick/file', { title, startDir, filter, anchor }, { timeout: 190_000 });
  }

  // ══════════════════════════════════════════════════════════
  // 分类增强与人工 / Agent 覆写
  // ══════════════════════════════════════════════════════════

  async classifyQueue(): Promise<ClassificationQueueItem[]> {
    return this.get('/api/classify/queue');
  }

  async explainClassification(unitId: string): Promise<ClassificationTrace> {
    return this.get(`/api/classify/explain?unitId=${encodeURIComponent(unitId)}`);
  }

  async classifyUnits(
    decisions: ClassificationDecision[],
  ): Promise<{ updated: number; totalOverrides: number }> {
    return this.post('/api/classify/units', { decisions });
  }

  async revertClassification(targets: ClassificationTarget[]): Promise<{ remaining: number }> {
    return this.post('/api/classify/revert', { targets });
  }

  // ══════════════════════════════════════════════════════════
  // 统一模块规划（plan.json）
  // ══════════════════════════════════════════════════════════

  async plan(): Promise<PlanFile> {
    return this.get('/api/plan');
  }

  async proposePlan(modules: PlanModule[]): Promise<PlanFile> {
    return this.post('/api/plan/propose', { modules });
  }

  async applyPlan(confirmedBy: 'agent' | 'human' = 'agent'): Promise<PlanFile> {
    return this.post('/api/plan/apply', { confirmedBy });
  }

  async viewTree(projectId?: string): Promise<ProjectTree> {
    return this.get(`/api/view/tree${qs({ projectId })}`);
  }

  // ══════════════════════════════════════════════════════════
  // 内部
  // ══════════════════════════════════════════════════════════

  private async get<T>(path: string, options: { timeout?: number } = {}): Promise<T> {
    const res = await this.request(path, { method: 'GET', ...options });
    return this.unwrap<T>(res);
  }

  private async post<T>(
    path: string,
    body: unknown,
    options: { timeout?: number } = {},
  ): Promise<T> {
    const res = await this.request(path, { method: 'POST', body, ...options });
    return this.unwrap<T>(res);
  }

  /** 发起请求，返回原始 Response（调用方决定怎么解析）。 */
  private async request(path: string, options: CodialClientRequestOptions): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeout ?? this.timeoutMs);
    // 调用方自己传了 signal → 合并两者
    const signal = options.signal
      ? AbortSignal.any([options.signal, controller.signal])
      : controller.signal;
    try {
      return await this.fetchImpl(`${this.url}${path}`, {
        method: options.method ?? 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /** 解析响应：非 2xx 抛错，2xx 返回 JSON。 */
  private async unwrap<T>(res: Response): Promise<T> {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = (data as { error?: string }).error ?? `请求失败：${res.status}`;
      // ★ v16：事实层过期 → 专用错误类型（前端可识别并提示重扫）
      const code = (data as { code?: string }).code;
      if (code === 'STALE_FACTS') {
        throw new StaleFactsError(message, {
          code,
          rescan: (data as { rescan?: boolean }).rescan ?? true,
          foundVersion: (data as { foundVersion?: unknown }).foundVersion,
          expectedVersion: (data as { expectedVersion?: unknown }).expectedVersion,
        });
      }
      throw new Error(message);
    }
    return data as T;
  }
}

/** 便捷函数 —— 建一个客户端。 */
export function createClient(options: CodialClientOptions): CodialClient {
  return new CodialClient(options);
}

// ══════════════════════════════════════════════════════════
// 工具
// ══════════════════════════════════════════════════════════

/** 把对象拼成 query string（空值跳过）。 */
function qs(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const s = search.toString();
  return s ? `?${s}` : '';
}

/** 探活单个地址。 */
async function pingUrl(url: string, fetchImpl?: typeof globalThis.fetch): Promise<boolean> {
  try {
    const f = fetchImpl ?? globalThis.fetch.bind(globalThis);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await f(url, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}
