import fs from 'node:fs/promises';
import type { Facts, ModuleFact, ModuleSemanticsPatch } from '../ir/index.js';
import { resolvePaths, toRelative, type WorkspacePaths } from './paths.js';

/**
 * 事实层存储 —— 读写 `ecp/facts.json`。
 *
 * ★ 写入策略：
 *   - 结构字段由扫描器覆盖写；
 *   - 语义字段（name/summary/purpose/status/next/owner/notes）**永不**被覆盖，
 *     扫描器刷新时先保留旧值。
 */

/** 事实层文件版本。 */
export const FACTS_VERSION = 1;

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

  /** 读取事实（文件不存在返回空事实）。 */
  async read(): Promise<Facts> {
    try {
      const raw = await fs.readFile(this.paths.factsFile, 'utf8');
      const parsed = JSON.parse(raw) as Facts;
      if (parsed.version !== FACTS_VERSION) {
        throw new Error(`facts.json version incompatible: ${parsed.version} (expected ${FACTS_VERSION})`);
      }
      return parsed;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return emptyFacts('workspace');
      }
      throw err;
    }
  }

  /** 写事实（原子写）。 */
  async write(facts: Facts): Promise<void> {
    await fs.mkdir(this.paths.ecpDir, { recursive: true });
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

/** 确保 ecp 目录结构存在。 */
export async function ensureEcpDirs(root: string): Promise<WorkspacePaths> {
  const paths = resolvePaths(root);
  await Promise.all([
    fs.mkdir(paths.ecpDir, { recursive: true }),
    fs.mkdir(paths.requirementsDir, { recursive: true }),
    fs.mkdir(paths.standardsDir, { recursive: true }),
    fs.mkdir(paths.adrsDir, { recursive: true }),
    fs.mkdir(paths.contextDir, { recursive: true }),
    fs.mkdir(paths.dbDir, { recursive: true }),
  ]);
  return paths;
}
