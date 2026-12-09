import fs from 'node:fs/promises';
import type { Facts, ModuleFact, ModuleSemanticsPatch } from '../ir/index.js';
import { resolvePaths, toRelative, type WorkspacePaths } from './paths.js';

/**
 * 事实层存储 —— 读写 `codial/facts.json`。
 *
 * ★ 写入策略：
 *   - 结构字段由扫描器覆盖写；
 *   - 语义字段（name/summary/purpose/status/next/owner/notes）**永不**被覆盖，
 *     扫描器刷新时先保留旧值。
 */

/**
 * 事实层文件版本。
 *
 * ★★★ v2（2026-12）：
 *   事实层结构变了 —— 方法级边（methodEdges）从链路里独立出来，
 *   `role` 从字符串改成受约束的枚举。
 *
 * ★★★ v3（2026-12）：
 *   ① `CodeUnit` 新增 `methodRoles` / `roleSummary`
 *      —— 分类下沉到方法级，类级变成汇总
 *   ② 方法 id 格式变 `<unitId>#<methodName>@<arity>`
 *      —— 解决重载方法的 id 冲突
 *   ③ 基础层 `role.category` 从 'support' 改为 'component'
 *      —— 消除「基础层 vs 横切层」的双重否定判断
 *
 * ★★★ v4（2026-12）：
 *   规划层统一收敛到 `codial/plan.json`（合并原 domains.json 与语义模块），
 *   `facts.modules` 降级为只读投影，不再承担规划真相写入职责。
 *
 *   版本号必须跟着结构走，否则老文件会被当成新文件读，
 *   读出一堆错位的数据（比报错更糟）。
 */
export const FACTS_VERSION = 4;

/**
 * ★ 事实层版本过期 —— 磁盘上的 facts.json 是旧版结构。
 *
 * ★ 为什么单独一个错误类型（而不是复用 Error）：
 *   HTTP 层要靠它区分「事实层过期（409，提示重扫）」和
 *   「真出错了（500）」—— 前者是可恢复的业务状态，后者是 bug。
 */
export class StaleFactsError extends Error {
  /** 磁盘上实际的版本号 */
  readonly foundVersion: unknown;
  /** 当前内核要求的版本号 */
  readonly expectedVersion: number;

  constructor(foundVersion: unknown, expectedVersion: number = FACTS_VERSION) {
    super(`facts.json version incompatible: ${String(foundVersion)} (expected ${expectedVersion})`);
    this.name = 'StaleFactsError';
    this.foundVersion = foundVersion;
    this.expectedVersion = expectedVersion;
  }
}

/** 空事实。 */
export function emptyFacts(name: string): Facts {
  return {
    version: FACTS_VERSION,
    generatedAt: new Date().toISOString(),
    project: { name },
    modules: [],
    bindings: [],
    units: [],
    tables: [],
  };
}

/**
 * 语义字段白名单 —— 只有这些字段 Agent/人能写。
 * ★ 与设计文档 §4.3 的字段级权限一致；改动这里等于改动权限边界。
 */
export const SEMANTIC_FIELDS = [
  'name',
  'summary',
  'purpose',
  'status',
  'next',
  'owner',
  'notes',
] as const satisfies readonly (keyof ModuleFact)[];

export type SemanticField = (typeof SEMANTIC_FIELDS)[number];

/** 只保留语义字段（剥掉其余结构字段）。 */
export function pickSemantics(module: ModuleFact): Partial<ModuleFact> {
  const out: Partial<ModuleFact> = {};
  for (const key of SEMANTIC_FIELDS) {
    const value = module[key];
    if (value !== undefined) {
      (out as Record<string, unknown>)[key] = value;
    }
  }
  return out;
}

function moduleIdOf(module: ModuleFact): string {
  return module.id;
}

/** 事实层读写。 */
export class FactsStore {
  readonly paths: WorkspacePaths;

  constructor(root: string) {
    this.paths = resolvePaths(root);
  }

  /**
   * ★ 严格读取 —— 事实层过期时抛错。
   *
   *   内容接口用这个：过期的事实层读出来是错位的结构，
   *   与其给前端一堆错数据，不如明确告诉它「重扫一下」。
   */
  async read(): Promise<Facts> {
    const parsed = await this.readRaw();
    if (parsed.version !== FACTS_VERSION) {
      throw new StaleFactsError(parsed.version, FACTS_VERSION);
    }
    return parsed;
  }

  /**
   * ★ 宽容读取 —— 事实层过期时**抢救语义字段**返回，不抛错。
   *
   * ★ 为什么需要它（死锁修复）：
   *   `codial.scan()` 为了保留语义字段（summary/purpose/owner…）
   *   要先读上一版事实 —— 而上一版正好是过期的。
   *   如果这里抛错，扫描自己就被过期的事实层挡住，
   *   前端「重新扫描」按钮永远修不好（409 死锁）。
   *
   * ★ 抢救什么、不抢救什么：
   *   抢救 —— 模块的语义字段（人/Agent 写的，永不被扫描器覆盖）
   *   不抢救 —— 结构字段（units/chains/entries/methodEdges…）
   *            老 schema 的结构跟新 schema 对不上，硬读会错位。
   *
   * @returns 文件损坏时返回 null（救不了，别卡死扫描）
   */
  async readTolerant(): Promise<Facts | null> {
    let parsed: Facts;
    try {
      parsed = await this.readRaw();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return emptyFacts('workspace');
      }
      // ★ 坏 JSON —— 救不了，返回 null 而不是抛错卡死扫描。
      return null;
    }

    if (parsed.version === FACTS_VERSION) return parsed;

    // ★ 过期 —— 只抢救语义字段。
    const salvaged: Facts = {
      ...emptyFacts(parsed.project?.name ?? 'workspace'),
      generatedAt: parsed.generatedAt,
      modules: (parsed.modules ?? []).map((m) => ({
        id: m.id,
        name: m.name,
        summary: m.summary,
        purpose: m.purpose,
        status: m.status,
        next: m.next,
        owner: m.owner,
        notes: m.notes,
      })),
      // ★ 结构字段一律不抢救 —— 老 schema 的结构对不上新 schema。
      units: [],
      entries: [],
      chains: [],
      methodEdges: [],
      bindings: [],
      tables: [],
    };
    return salvaged;
  }

  /** 读原始 JSON（不做版本判断）。文件不存在时抛 ENOENT。 */
  private async readRaw(): Promise<Facts> {
    const raw = await fs.readFile(this.paths.factsFile, 'utf8');
    return JSON.parse(raw) as Facts;
  }

  /** 写事实（原子写）。 */
  async write(facts: Facts): Promise<void> {
    await fs.mkdir(this.paths.codialDir, { recursive: true });
    const tmp = `${this.paths.factsFile}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(facts, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, this.paths.factsFile);
  }

  async getModule(moduleId: string): Promise<ModuleFact | undefined> {
    const facts = await this.read();
    return facts.modules.find((m) => m.id === moduleId);
  }

  async listModules(): Promise<ModuleFact[]> {
    return (await this.read()).modules;
  }

  /**
   * 写语义字段。
   * ★ 只接受语义补丁类型 —— 结构字段不在类型里，编译期挡住越权写入。
   */
  async updateSemantics(moduleId: string, patch: ModuleSemanticsPatch): Promise<ModuleFact> {
    const facts = await this.read();
    const index = facts.modules.findIndex((m) => m.id === moduleId);
    if (index < 0) throw new Error(`module not found: ${moduleId}`);
    const next: ModuleFact = { ...facts.modules[index]!, ...patch };
    facts.modules[index] = next;
    await this.write(facts);
    return next;
  }

  /** 扫描器写模块 —— 覆盖结构字段，保留语义字段。 */
  async putModule(module: ModuleFact): Promise<void> {
    const facts = await this.read();
    const index = facts.modules.findIndex((m) => m.id === moduleIdOf(module));
    const preserved = index >= 0 ? pickSemantics(facts.modules[index]!) : {};
    const merged: ModuleFact = { ...module, ...preserved };
    if (index >= 0) facts.modules[index] = merged;
    else facts.modules.push(merged);
    await this.write(facts);
  }

  relative(target: string): string {
    return toRelative(this.paths.root, target);
  }
}

/** 确保 codial 目录结构存在。 */
export async function ensureCodialDirs(root: string): Promise<WorkspacePaths> {
  const paths = resolvePaths(root);
  await Promise.all([
    fs.mkdir(paths.codialDir, { recursive: true }),
    fs.mkdir(paths.requirementsDir, { recursive: true }),
    fs.mkdir(paths.standardsDir, { recursive: true }),
    fs.mkdir(paths.adrsDir, { recursive: true }),
    fs.mkdir(paths.contextDir, { recursive: true }),
    fs.mkdir(paths.dbDir, { recursive: true }),
  ]);
  return paths;
}
