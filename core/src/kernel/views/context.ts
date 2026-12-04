import type { ContextPackage, Facts, ModuleFact } from '../ir/index.js';

/** 上下文包选项（与 api.ts 保持一致，独立于 api.ts 避免循环依赖）。 */
export interface BuildContextOptions {
  depth?: 'shallow' | 'full';
  includeRequirements?: boolean;
  includeAdrs?: boolean;
  includeStandards?: boolean;
  includeDrift?: boolean;
}

/** 组装上下文包 —— facts + requirements → ContextPackage。 */
export function buildContext(
  facts: Facts,
  moduleId: string,
  options: BuildContextOptions = {},
): ContextPackage {
  const module = facts.modules.find((m) => m.id === moduleId);
  if (!module) {
    throw new Error(`模块不存在：${moduleId}（现有模块：${facts.modules.map((m) => m.id).join(', ') || '无'}）`);
  }
  const depth = options.depth ?? 'full';
  const pkg: ContextPackage = {
    module: moduleId,
    generatedAt: new Date().toISOString(),
    summary: {
      name: module.name,
      status: module.status,
      next: module.next,
      owner: module.owner,
      purpose: module.purpose,
      summary: module.summary,
    },
    facts: {
      routes: module.routes,
      tables: depth === 'full'
        ? (module.tables ?? []).map((t) => ({
            ...t,
            columns: facts.tables?.find((s) => s.key === t.key)?.columns,
          }))
        : module.tables,
      codeUnits: module.codeUnits,
    },
    requirements: [],
    adrs: [],
    standards: [],
    drift: [],
    openQuestions: [],
  };
  if (options.includeRequirements === false) delete pkg.requirements;
  if (options.includeAdrs === false) delete pkg.adrs;
  if (options.includeStandards === false) delete pkg.standards;
  if (options.includeDrift === false) delete pkg.drift;
  return pkg;
}

/** 计算模块的依赖信息（从边图派生）。 */
export function collectDependencies(
  facts: Facts,
  module: ModuleFact,
): { module: string; count: number; via?: string[] }[] {
  const result = new Map<string, { module: string; count: number; via: string[] }>();
  for (const dep of module.dependsOn ?? []) {
    if (dep === module.id) continue;
    result.set(dep, { module: dep, count: 0, via: [] });
  }
  if (facts.modules.length > 0) {
    // 从其它模块的 dependsOn 反推共享
    for (const m of facts.modules) {
      if (m.id === module.id) continue;
      if ((m.dependsOn ?? []).includes(module.id)) {
        // 这是"被依赖"，不放入 dependencies（那是从本模块出发的依赖）
      }
    }
  }
  return [...result.values()];
}
