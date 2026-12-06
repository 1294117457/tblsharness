import type { Chain, CodeUnit, Entry, Layer, Stack, WorkspaceConfig } from '../ir/index.js';
import type { Category } from '../ir/index.js';
import type {
  Link,
  TaxonomyDimension,
  TaxonomyDimensionDef,
  TaxonomyGroup,
  TaxonomyIndex,
} from '../ir/link.js';
import { buildCandidateDomains } from './domains.js';

/**
 * 粗分类引擎 —— 多维度、正交的分组。
 *
 * ★ 核心原则：**不含任何语义判断**。
 *   全部靠路径/文件名/关系边等确定性依据，置信度 100%。
 *   语义划分交给 Agent（见 domain/ 层）。
 *
 * ★ 为什么是「多维度正交」而不是一棵树：
 *   技术栈（java/vue/python）、工程模块（maven module）、分层（controller/service）、
 *   包路径 —— 这四个切面互相独立，一个单元在每个切面都有归属。
 *   Agent 做领域规划时，需要同时看到所有切面才能交叉判断。
 *
 * ★★ 主维度是 `cluster`（候选域）：
 *   其余维度（stack/module/layer/package）是**证据来源**，
 *   用来解释「为什么这些单元被归到一起」，但默认折叠。
 *   粗分类的产出不是「一棵更细的目录树」，而是「几个可讨论的业务域候选」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v2 语义：候选域**按工程分组**
 * ══════════════════════════════════════════════════════════════
 *
 *   v1 —— 全工作区所有单元一起做连通分量 → 域跨工程（15 个全局域）
 *   v2 —— ★ 每个工程独立分域 → 域不跨工程
 *
 *   跨工程的对应关系（前端路由 ≡ 后端接口）由 `counterparts` 表达，
 *   在画布视图里做视觉对齐，**不参与合并**。
 */

/** 默认维度定义。 */
export const DEFAULT_DIMENSIONS: TaxonomyDimensionDef[] = [
  {
    id: 'cluster',
    label: '候选域',
    enabled: true,
    primary: true,
    hint: '每个工程内部的链路聚类。粗分类的主要产出。',
  },
  { id: 'stack', label: '技术栈', enabled: true, hint: '工程 × 语言。' },
  { id: 'module', label: '工程模块', enabled: true, hint: 'Maven 子模块 / 前端 features。' },
  { id: 'layer', label: '分层', enabled: true, hint: '入口层 / 功能层 / 基础层 / 数据体 / 支撑层（与事实层同源）' },
  {
    id: 'package',
    label: '包路径',
    enabled: true,
    depth: 3,
    hint: '包路径前缀。与工程模块高度重叠，默认折叠。',
  },
  {
    id: 'unclassified',
    label: '待二次分类',
    enabled: true,
    hint: '静态规则判不出的单元 —— 二次分类（Agent）的输入清单。数量越少说明规则覆盖越好。',
  },
];

/**
 * ★★★ v17：`LAYER_KEYWORDS` 已删除 ★★★
 *
 *   之前这里有一张「按路径段猜层」的关键词表
 *   （controller / service / repository / po / request / …），
 *   和事实层的 `Role` 是**两套独立语义** ——
 *
 *     同一个 `OrderService`：
 *       事实层 Role        → layer='function'
 *       粗分类 layer 维度  → 'service'（另一套命名）
 *
 *   ★ 结果：粗分类维度和事实层就此分裂，
 *     用户在两个地方看到两个答案，且都不知道哪个对。
 *
 *   ★ 现在统一以 `Role` 为唯一真相源 —— 见 `groupByLayer()`。
 */

/**
 * 构建粗分类。
 */
export function buildTaxonomy(
  units: CodeUnit[],
  config: WorkspaceConfig,
  options: {
    dimensions?: TaxonomyDimensionDef[];
    /** ★ 关系边 —— cluster 维度必需 */
    links?: Link[];
    /** ★ 入口 —— cluster 维度必需 */
    entries?: Entry[];
    /** ★ 链路 —— cluster 维度必需 */
    chains?: Chain[];
  } = {},
): TaxonomyIndex {
  const dimensions = options.dimensions ?? DEFAULT_DIMENSIONS;
  const groups: TaxonomyGroup[] = [];

  for (const dim of dimensions) {
    if (dim.enabled === false) continue;
    switch (dim.id) {
      case 'cluster':
        // ★ 主维度 —— 每个工程内部的链路聚类
        groups.push(
          ...buildCandidateDomains({
            units,
            chains: options.chains ?? [],
            entries: options.entries ?? [],
            links: options.links ?? [],
            config,
          }).groups,
        );
        break;
      case 'stack':
        groups.push(...groupByStack(units, config));
        break;
      case 'module':
        groups.push(...groupByModule(units, config));
        break;
      case 'layer':
        groups.push(...groupByLayer(units, config));
        break;
      case 'package':
        groups.push(...groupByPackage(units, config, dim.depth ?? 3));
        break;
      case 'unclassified':
        groups.push(...groupByUnclassified(units, config));
        break;
    }
  }

  // 排序：主维度排前面（且按组内单元数降序），其余维度按 id 排
  const primaryDims = new Set(
    dimensions.filter((d) => d.primary !== false && d.id === 'cluster').map((d) => d.id),
  );
  groups.sort((a, b) => {
    const pa = primaryDims.has(a.dimension) ? 0 : 1;
    const pb = primaryDims.has(b.dimension) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    if (pa === 0) {
      // 主维度内：先按工程，再按单元数降序
      if (a.projectId !== b.projectId) return (a.projectId ?? '').localeCompare(b.projectId ?? '');
      return b.unitCount - a.unitCount;
    }
    return a.id.localeCompare(b.id);
  });

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    dimensions,
    groups,
  };
}

/** 按技术栈分组。 */
function groupByStack(units: CodeUnit[], config: WorkspaceConfig): TaxonomyGroup[] {
  const byStack = new Map<Stack, CodeUnit[]>();
  for (const unit of units) {
    const arr = byStack.get(unit.stack) ?? [];
    arr.push(unit);
    byStack.set(unit.stack, arr);
  }
  const groups: TaxonomyGroup[] = [];
  for (const [stack, stackUnits] of byStack) {
    const projectIds = [...new Set(stackUnits.map((u) => u.projectId))];
    for (const projectId of projectIds) {
      const inProject = stackUnits.filter((u) => u.projectId === projectId);
      const project = config.projects.find((p) => p.id === projectId);
      groups.push(
        makeGroup({
          id: `${projectId}/${stack}`,
          dimension: 'stack',
          label: `${project?.name ?? projectId} · ${stack}`,
          path: project?.path ?? projectId,
          projectId,
          stack,
          units: inProject,
        }),
      );
    }
  }
  return groups;
}

/** 按工程内模块分组（Maven module / 前端 features / Python package）。 */
function groupByModule(units: CodeUnit[], config: WorkspaceConfig): TaxonomyGroup[] {
  const groups: TaxonomyGroup[] = [];
  for (const project of config.projects) {
    const projectUnits = units.filter((u) => u.projectId === project.id);
    if (!projectUnits.length) continue;

    const buckets = new Map<string, CodeUnit[]>();
    for (const unit of projectUnits) {
      const key = moduleKeyOf(unit.file, project.path);
      const arr = buckets.get(key) ?? [];
      arr.push(unit);
      buckets.set(key, arr);
    }
    for (const [key, bucketUnits] of buckets) {
      groups.push(
        makeGroup({
          id: `${project.id}/module/${key}`,
          dimension: 'module',
          label: key,
          path: joinPath(project.path, key),
          projectId: project.id,
          stack: bucketUnits[0]?.stack,
          units: bucketUnits,
        }),
      );
    }
  }
  return groups;
}

/**
 * ★ 按链路分层分组 —— 直接用 `unit.role`，不再自己猜。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v17：删掉旧的 `detectLayer()` ★★★
 * ══════════════════════════════════════════════════════════════
 *
 *   旧实现按**路径关键词**推断层：
 *
 *     service/     → 'service'
 *     mapper/      → 'repository'
 *     controller/  → 'controller'
 *
 *   ★ 问题：这是**第三套层语义**（前两套是事实层 `Role` 和树的 `TreeCategory`）。
 *     三个地方给出三个答案，用户无从判断哪个对。
 *
 *   ★ 现在统一以 `Role` 为唯一真相源：
 *     layer='entry'      → 入口层
 *     layer='function'   → 功能层
 *     layer='foundation' → 基础层
 *     layer=undefined    → 按 category 分（data=数据体 / support=支撑层）
 *
 *   ★ 好处：粗分类维度和事实层**永远一致** ——
 *     因为它们读的是同一份 `Role`。
 */
function groupByLayer(units: CodeUnit[], config: WorkspaceConfig): TaxonomyGroup[] {
  const groups: TaxonomyGroup[] = [];
  const byProjectLayer = new Map<
    string,
    { projectId: string; stack: Stack; layer: string; units: CodeUnit[] }
  >();

  /**
   * ★ 层分组键 —— 稳定的英文 id + 中文显示名。
   *
   * ★ 为什么 id 用英文：
   *   分组 id 会被 URL / 锚点 / 前端状态引用 ——
   *   改它会打断外部契约。显示名（label）才适合用中文。
   *
   * ★ 三个链路层用 `Role.layer` 的原值（entry / function / foundation）——
   *   数据体 / 支撑层不占层，用 category 区分（data / support）。
   */
  const layerKeyOf = (layer: Layer | undefined, category: Category): string => {
    if (layer) return layer;
    return category; // 'data' | 'support'
  };

  /** 中文显示名。 */
  const layerLabelOf = (layer: Layer | undefined, category: Category): string => {
    if (layer === 'entry') return '入口层';
    if (layer === 'function') return '功能层';
    if (layer === 'foundation') return '基础层';
    if (category === 'data') return '数据体';
    if (category === 'support') return '支撑层';
    return '未分类';
  };

  for (const unit of units) {
    const layer = unit.role.layer;
    const category = unit.role.category;
    const key = `${unit.projectId}/${layerKeyOf(layer, category)}`;
    const entry = byProjectLayer.get(key) ?? {
      projectId: unit.projectId,
      stack: unit.stack,
      layer: layerLabelOf(layer, category),
      units: [],
    };
    entry.units.push(unit);
    byProjectLayer.set(key, entry);
  }

  for (const [key, entry] of byProjectLayer) {
    const project = config.projects.find((p) => p.id === entry.projectId);
    groups.push(
      makeGroup({
        id: key,
        dimension: 'layer',
        label: `${project?.name ?? entry.projectId} · ${entry.layer}`,
        path: project?.path ?? entry.projectId,
        projectId: entry.projectId,
        stack: entry.stack,
        units: entry.units,
      }),
    );
  }
  return groups;
}

/**
 * ★★★ v17：待二次分类 —— 静态规则判不出的单元。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要这个维度
 * ══════════════════════════════════════════════════════════════
 *
 *   静态规则**一定会有判不出来的情况**（异构方法、动态派发、
 *   反射、外部依赖解析不到……）。
 *
 *   ★ 如果这些单元被默默塞进某一层：
 *     误判会**沉淀进事实层** —— 越积越多、越改越乱。
 *
 *   ★ 所以「判不出」必须是一等信息：
 *     这个维度就是**二次分类（Agent）的输入清单**。
 *
 *   ★ 它同时是一个**质量指标**：
 *     这个维度的组越多，说明静态规则覆盖越差。
 */
function groupByUnclassified(units: CodeUnit[], config: WorkspaceConfig): TaxonomyGroup[] {
  const pending = units.filter((u) => isUnclassifiedUnit(u));
  if (!pending.length) return [];

  const byProject = new Map<string, CodeUnit[]>();
  for (const u of pending) {
    const arr = byProject.get(u.projectId) ?? [];
    arr.push(u);
    byProject.set(u.projectId, arr);
  }

  const groups: TaxonomyGroup[] = [];
  for (const [projectId, projectUnits] of byProject) {
    const project = config.projects.find((p) => p.id === projectId);
    groups.push(
      makeGroup({
        id: `${projectId}/unclassified`,
        dimension: 'unclassified',
        label: `${project?.name ?? projectId} · 待二次分类`,
        path: project?.path ?? projectId,
        projectId,
        stack: projectUnits[0]!.stack,
        units: projectUnits,
      }),
    );
  }
  return groups;
}

/**
 * ★★★ v17：这个单元是不是「静态规则判不出」。
 *
 * ★ 三条判据（任一成立即算）：
 *   ① 有 `roleSummary` 且 unresolved/conflicted 的方法数 > 0
 *   ② 没有 `roleSummary` 且**有方法** —— 根本没被分类过
 *   ③ 类的所有方法都没有 `methodRoles` 记录
 */
export function isUnclassifiedUnit(unit: CodeUnit): boolean {
  const dist = unit.roleSummary?.distribution;
  if (!dist) {
    // ★ 没有汇总 —— 要么没被分类，要么类里没方法
    return (unit.methods?.length ?? 0) > 0;
  }
  if (dist.unresolved > 0 || dist.conflicted > 0) return true;
  // ★ 有方法但一个都没分类过
  const roles = unit.methodRoles ?? {};
  const hasMethods = (unit.methods?.length ?? 0) > 0;
  return hasMethods && Object.keys(roles).length === 0;
}

/** 按包路径前缀分组。 */
function groupByPackage(
  units: CodeUnit[],
  config: WorkspaceConfig,
  depth: number,
): TaxonomyGroup[] {
  const groups: TaxonomyGroup[] = [];
  const buckets = new Map<
    string,
    { projectId: string; stack: Stack; path: string; units: CodeUnit[] }
  >();

  for (const unit of units) {
    const project = config.projects.find((p) => p.id === unit.projectId);
    const pkg = packagePrefix(unit.file, project?.path ?? '', unit.stack, depth);
    if (!pkg) continue;
    const key = `${unit.projectId}/package/${pkg}`;
    const entry = buckets.get(key) ?? {
      projectId: unit.projectId,
      stack: unit.stack,
      path: pkg,
      units: [],
    };
    entry.units.push(unit);
    buckets.set(key, entry);
  }

  for (const [key, entry] of buckets) {
    const project = config.projects.find((p) => p.id === entry.projectId);
    groups.push(
      makeGroup({
        id: key,
        dimension: 'package',
        label: entry.path,
        path: joinPath(project?.path ?? entry.projectId, entry.path),
        projectId: entry.projectId,
        stack: entry.stack,
        units: entry.units,
      }),
    );
  }
  return groups;
}

// ════════════════════════════════════════════════════════════
// 辅助
// ════════════════════════════════════════════════════════════

/** 造一个分组（含聚合统计）。 */
function makeGroup(input: {
  id: string;
  dimension: TaxonomyDimension;
  label: string;
  path: string;
  projectId?: string;
  stack?: Stack;
  units: CodeUnit[];
}): TaxonomyGroup {
  const breakdown: Record<string, number> = {};
  let routeCount = 0;
  const tables = new Set<string>();
  for (const unit of input.units) {
    breakdown[unit.kind] = (breakdown[unit.kind] ?? 0) + 1;
    routeCount += unit.routes?.length ?? 0;
    for (const t of unit.tables ?? []) tables.add(t.key);
  }
  return {
    id: input.id,
    dimension: input.dimension,
    label: input.label,
    path: input.path,
    projectId: input.projectId,
    stack: input.stack,
    unitCount: input.units.length,
    breakdown,
    routeCount,
    tableCount: tables.size,
    tables: tables.size ? [...tables] : undefined,
  };
}

/** 工程根下的第一层目录（Maven module / features）。 */
function moduleKeyOf(file: string, projectPath: string): string {
  const rel = stripProject(file, projectPath);
  const segments = rel.split('/').filter(Boolean);
  const skip = new Set([
    'src',
    'main',
    'java',
    'kotlin',
    'resources',
    'test',
    'app',
    'lib',
    'server',
    'client',
  ]);
  for (const seg of segments) {
    if (skip.has(seg.toLowerCase())) continue;
    return seg;
  }
  return segments[0] ?? '(root)';
}

/** 包路径前缀。 */
function packagePrefix(file: string, projectPath: string, stack: Stack, depth: number): string {
  const rel = stripProject(file, projectPath);
  const segments = rel.split('/').filter(Boolean);
  const markers: Record<string, string[]> = {
    java: ['java', 'kotlin'],
    python: ['python'],
    vue: ['src', 'app'],
    react: ['src', 'app'],
  };
  const marker = markers[stack] ?? ['src', 'app'];
  let start = -1;
  for (let i = 0; i < segments.length - 1; i++) {
    if (marker.includes(segments[i]!.toLowerCase())) {
      start = i + 1;
      break;
    }
  }
  const pkgSegments = start >= 0 ? segments.slice(start) : segments;
  const dirs = pkgSegments.slice(0, -1);
  if (!dirs.length) return '';
  return dirs.slice(0, depth).join('/');
}

/** 去掉工程路径前缀。 */
function stripProject(file: string, projectPath: string): string {
  let rel = file;
  const prefix = projectPath.replace(/^\.\//, '').replace(/\/$/, '');
  if (prefix && rel.startsWith(prefix)) rel = rel.slice(prefix.length);
  return rel.replace(/^\/+/, '');
}

/**
 * ★★★ v17：`detectLayer()` 已删除 ★★★
 *
 *   旧实现按路径关键词猜层（controller / service / repository / …）——
 *   那是一套**独立于事实层 `Role` 的第三套语义**，
 *   导致同一个类在「事实层」和「粗分类维度」里得到不同答案。
 *
 *   现在分层维度直接读 `unit.role`，与事实层同源。
 *   见 `groupByLayer()`。
 */

/** 拼路径。 */
function joinPath(base: string, sub: string): string {
  if (!base) return sub;
  if (!sub) return base;
  return `${base.replace(/\/$/, '')}/${sub.replace(/^\//, '')}`;
}

/** 查分组。 */
export function findGroup(taxonomy: TaxonomyIndex, id: string): TaxonomyGroup | undefined {
  return taxonomy.groups.find((g) => g.id === id);
}

/** 按维度取分组。 */
export function groupsByDimension(
  taxonomy: TaxonomyIndex,
  dim: TaxonomyDimension,
): TaxonomyGroup[] {
  return taxonomy.groups.filter((g) => g.dimension === dim);
}
