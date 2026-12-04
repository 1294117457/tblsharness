import type { Chain, ChainLayer, CodeUnit, Entry, WorkspaceConfig } from '../ir/index.js';
import type { Link, TaxonomyGroup } from '../ir/link.js';

/**
 * ★ 实现层 —— 只有这些层的单元能作为「同域」的证据。
 *
 *   function / foundation = 后端的真正业务实现
 *   ui                    = 前端的实现（组件 / 页面）
 *   entry / request       = 入口，共享入口不代表同域
 *
 * ★ 前端现在也有功能层（页面/组件/store）——
 *   所以 IMPLEMENTATION_LAYERS 不再需要单独列 'ui'。
 *
 * ★ 注意：数据结构（PO / DTO）**不在**这里 ——
 *   它们是层间流动的载体，不是「实现」。
 */
const IMPLEMENTATION_LAYERS = new Set<ChainLayer>(['function', 'foundation']);

/**
 * ★ 候选域 —— 每个工程内部的链路聚类。
 *
 * ══════════════════════════════════════════════════════════════
 * v1 → v2 的关键变化
 * ══════════════════════════════════════════════════════════════
 *
 *   v1 —— 全工作区所有 CodeUnit 一起做并查集连通分量
 *        → 15 个**跨工程**的全局域（前端和后端被表前缀合并）
 *
 *   v2 —— ★ 每个工程**独立**分域
 *        → 每个工程 3-8 个域，域内只含本工程的链路
 *        → 跨工程对应关系由 `counterparts` 表达，不参与合并
 *
 *   ★ 这正是用户要的：「初步扫描，提取各工程内部元素，
 *     而不是直接就将其跨工程合并」。
 *
 * ══════════════════════════════════════════════════════════════
 * 聚类算法（工程内）
 * ══════════════════════════════════════════════════════════════
 *
 *   对每个工程，把它的**链路**当作聚类单元：
 *
 *   1. **强信号** —— 两个链路共享实现单元 → 同一域
 *      （两个接口调同一个 Service → 属于同一业务域）
 *
 *   2. **次强信号** —— 共享数据库表 → 同一域
 *      （fundamental_* 表被多个链路碰 → 同域）
 *
 *   3. **弱信号** —— 表名前缀相同 → 同一域
 *      （agent_* / sys_* 前缀分组）
 *
 *   4. **不合并** —— 跨工程的链路永远不合并（counterparts 只做展示）
 */

/** 构建候选域的输入。 */
export interface BuildDomainsOptions {
  units: CodeUnit[];
  chains: Chain[];
  entries: Entry[];
  links: Link[];
  config: WorkspaceConfig;
}

/** 构建候选域的结果。 */
export interface DomainResult {
  groups: TaxonomyGroup[];
}

/**
 * ★ 构建候选域。
 */
export function buildCandidateDomains(options: BuildDomainsOptions): DomainResult {
  const { units, chains, entries, links, config } = options;
  const groups: TaxonomyGroup[] = [];
  /** 已用过的 group id —— 保证唯一。 */
  const usedGroupIds = new Set<string>();

  const unitById = new Map(units.map((u) => [u.id, u]));
  const entryById = new Map(entries.map((e) => [e.id, e]));

  // ── 按工程分组链路 ──
  const chainsByProject = new Map<string, Chain[]>();
  for (const chain of chains) {
    const arr = chainsByProject.get(chain.projectId) ?? [];
    arr.push(chain);
    chainsByProject.set(chain.projectId, arr);
  }

  // ── 表前缀索引（工程内）──
  //   key = `${projectId}:${prefix}` → 表 key 集合
  const tablesByPrefix = new Map<string, Set<string>>();
  //   key = `${projectId}:${tableKey}` → 碰过它的链落下标
  const chainsByTable = new Map<string, number[]>();

  for (const [projectId, projectChains] of chainsByProject) {
    const chainIndex = new Map<Chain, number>();
    projectChains.forEach((c, i) => chainIndex.set(c, i));

    for (const chain of projectChains) {
      for (const node of chain.layers) {
        const unit = unitById.get(node.unitId);
        if (!unit) continue;
        for (const table of unit.tables ?? []) {
          const tableKey = table.key;
          const prefix = tablePrefixOf(tableKey);
          if (prefix) {
            const k = `${projectId}:${prefix}`;
            const set = tablesByPrefix.get(k) ?? new Set<string>();
            set.add(tableKey);
            tablesByPrefix.set(k, set);
          }
          const tk = `${projectId}:${tableKey}`;
          const arr = chainsByTable.get(tk) ?? [];
          const idx = chainIndex.get(chain)!;
          if (!arr.includes(idx)) arr.push(idx);
          chainsByTable.set(tk, arr);
        }
      }
    }
  }

  // ── 每个工程独立聚类 ──
  for (const [projectId, projectChains] of chainsByProject) {
    const project = config.projects.find((p) => p.id === projectId);
    const clusters = clusterChains(
      projectChains,
      projectId,
      chainsByTable,
      tablesByPrefix,
    );

    for (const cluster of clusters) {
      const clusterChains = cluster.indices.map((i) => projectChains[i]!);
      if (!clusterChains.length) continue;

      // 域内单元 = 所有链路上的单元
      const clusterUnitIds = new Set<string>();
      const clusterEntryIds: string[] = [];
      const clusterTables = new Set<string>();
      const stackSet = new Set<string>();
      let routeCount = 0;

      for (const chain of clusterChains) {
        for (const node of chain.layers) clusterUnitIds.add(node.unitId);
        const entry = entryById.get(chain.entryId);
        if (entry) clusterEntryIds.push(entry.id);
        for (const node of chain.layers) {
          const unit = unitById.get(node.unitId);
          if (!unit) continue;
          stackSet.add(unit.stack);
          for (const t of unit.tables ?? []) clusterTables.add(t.key);
          routeCount += unit.routes?.length ?? 0;
        }
      }

      // 域内边数（紧密度）
      let internalLinkCount = 0;
      for (const link of links) {
        if (link.kind === 'table') continue;
        if (clusterUnitIds.has(link.from) && clusterUnitIds.has(link.to)) internalLinkCount++;
      }

      // ★ 三端覆盖
      const coverage = { frontend: 0, backend: 0, database: 0 };
      for (const chain of clusterChains) {
        if (chain.stack === 'vue' || chain.stack === 'react') coverage.frontend++;
        else coverage.backend++;
      }
      coverage.database = clusterTables.size;

      // ★ 角色画像
      const roles = {
        entrypoint: [] as string[],
        core: [] as string[],
        storage: [] as string[],
        other: [] as string[],
      };
      for (const chain of clusterChains) {
        roles.entrypoint.push(chain.label);
      }
      for (const unitId of clusterUnitIds) {
        const unit = unitById.get(unitId);
        if (!unit) continue;
        const layer = unit.role.layer;
        if (layer === 'function') roles.core.push(unit.file);
        else if (layer === 'foundation') roles.storage.push(unit.file);
        else if (layer !== 'entry') roles.other.push(unit.file);
      }

      // ★ 置信度
      const confidence = scoreConfidence(clusterChains, coverage, internalLinkCount);

      // ★ 跨栈对应 —— 该域的入口在其它技术栈的对应物
      const counterparts = new Set<string>();
      for (const chain of clusterChains) {
        for (const cp of chain.counterparts ?? []) counterparts.add(cp);
      }

      const label = guessDomainLabel(clusterChains, clusterTables);

      // ★ id 必须唯一 —— 同一工程里可能有两个域都叫 'agent'
      const baseId = `${projectId}/cluster/${cluster.key}`;
      let groupId = baseId;
      let suffix = 2;
      while (usedGroupIds.has(groupId)) {
        groupId = `${baseId}-${suffix}`;
        suffix++;
      }
      usedGroupIds.add(groupId);

      groups.push({
        id: groupId,
        dimension: 'cluster',
        label,
        path: project?.path ?? projectId,
        projectId,
        stack: stackSet.size === 1 ? [...stackSet][0] : undefined,
        unitCount: clusterUnitIds.size,
        breakdown: breakdownOf(clusterUnitIds, unitById),
        routeCount,
        tableCount: clusterTables.size,
        tables: clusterTables.size ? [...clusterTables] : undefined,
        chainIds: clusterChains.map((c) => c.id),
        entryIds: clusterEntryIds,
        internalLinkCount,
        coverage,
        roles,
        confidence,
        unitIds: sortedUnitIds(clusterUnitIds, unitById),
        counterparts: counterparts.size ? [...counterparts] : undefined,
      });
    }
  }

  return { groups };
}

// ════════════════════════════════════════════════════════════
// 聚类
// ════════════════════════════════════════════════════════════

/** 并查集。 */
class DisjointSet {
  private parent = new Map<number, number>();

  find(x: number): number {
    const p = this.parent.get(x);
    if (p === undefined) {
      this.parent.set(x, x);
      return x;
    }
    if (p === x) return x;
    const root = this.find(p);
    this.parent.set(x, root);
    return root;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    // 小并大
    if (ra < rb) this.parent.set(rb, ra);
    else this.parent.set(ra, rb);
  }
}

/** 一个聚类结果。 */
interface Cluster {
  key: string;
  indices: number[];
}

/**
 * ★ 工程内链路聚类。
 */
function clusterChains(
  chains: Chain[],
  projectId: string,
  chainsByTable: Map<string, number[]>,
  tablesByPrefix: Map<string, Set<string>>,
): Cluster[] {
  const ds = new DisjointSet();
  chains.forEach((_, i) => ds.find(i));

  // ── 强信号：共享**实现层**单元 ──
  //   ★ 只看 business / persistence / entity 层 ——
  //   共享一个 Service / Mapper 才说明是同一个业务域；
  //   共享一个 DTO 或公共类（ApiResponse、JWTException）说明不了什么，
  //   如果算进去，整个后端会塌成 1 个域。
  const chainsByUnit = new Map<string, number[]>();
  for (const [i, chain] of chains.entries()) {
    for (const node of chain.layers) {
      if (!IMPLEMENTATION_LAYERS.has(node.layer)) continue;
      const arr = chainsByUnit.get(node.unitId) ?? [];
      arr.push(i);
      chainsByUnit.set(node.unitId, arr);
    }
  }
  for (const indices of chainsByUnit.values()) {
    for (let i = 1; i < indices.length; i++) {
      ds.union(indices[0]!, indices[i]!);
    }
  }

  // ── 次强信号：共享表 ──
  for (const [, indices] of chainsByTable) {
    if (indices.length < 2) continue;
    for (let i = 1; i < indices.length; i++) {
      ds.union(indices[0]!, indices[i]!);
    }
  }

  // ── 弱信号：表名前缀 ──
  const prefixKey = `${projectId}:`;
  for (const [key, tableSet] of tablesByPrefix) {
    if (!key.startsWith(prefixKey)) continue;
    const indices = new Set<number>();
    for (const tableKey of tableSet) {
      for (const idx of chainsByTable.get(`${projectId}:${tableKey}`) ?? []) {
        indices.add(idx);
      }
    }
    const list = [...indices];
    for (let i = 1; i < list.length; i++) {
      ds.union(list[0]!, list[i]!);
    }
  }

  // ── 收集分组 ──
  const groups = new Map<number, number[]>();
  for (const [i] of chains.entries()) {
    const root = ds.find(i);
    const arr = groups.get(root) ?? [];
    arr.push(i);
    groups.set(root, arr);
  }

  const clusters: Cluster[] = [];
  for (const indices of groups.values()) {
    clusters.push({ key: clusterKey(chains, indices), indices });
  }
  return clusters;
}

/**
 * ★ 域的 key —— 用最有代表性的路径段。
 *
 * ⚠️ 不能用首段就完事 —— 后端接口首段永远是 'api'，
 *   128 个 Controller 全叫 'api' → id 冲突、label 无意义。
 *   所以要**跳过公共前缀**（api / v1 / v2 …），
 *   再取第一个有区分度的段；都不行就退回路径全hash。
 */
function clusterKey(chains: Chain[], indices: number[]): string {
  // 优先用「前两段」组合 —— 单段容易撞（多个 /agent/xxx）
  const pairCount = new Map<string, number>();
  const segCount = new Map<string, number>();
  for (const i of indices) {
    const chain = chains[i]!;
    const segs = significantSegments(chain.path);
    if (segs.length >= 2) {
      const pair = `${segs[0]}-${segs[1]}`;
      pairCount.set(pair, (pairCount.get(pair) ?? 0) + 1);
    }
    for (const seg of segs) segCount.set(seg, (segCount.get(seg) ?? 0) + 1);
  }
  if (pairCount.size) {
    const best = [...pairCount.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].length - b[0].length,
    )[0]!;
    return best[0];
  }
  if (segCount.size) {
    const best = [...segCount.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].length - b[0].length,
    )[0]!;
    return best[0];
  }
  // 兜底：路径首段 + 索引，保证唯一
  const first = chains[indices[0]!];
  return `${first.path?.split('/').filter(Boolean)[0] ?? 'misc'}-${indices.join('_')}`;
}

/**
 * ★ 路径里有区分度的段 —— 跳过公共前缀（api / v1 / v2 …）和路径参数（{id}）。
 */
function significantSegments(path?: string): string[] {
  const segs = path?.split('/').filter(Boolean) ?? [];
  const start = segs.findIndex((s) => !GENERIC_SEGMENTS.has(s.toLowerCase()));
  const rest = start < 0 ? segs : segs.slice(start);
  const meaningful = rest.filter((s) => !isParamSegment(s));
  return meaningful.length ? meaningful : rest.length ? [rest[0]!] : [];
}

/** 是否是路径参数段。 */
function isParamSegment(seg: string): boolean {
  return (
    (seg.startsWith('{') && seg.endsWith('}')) ||
    seg.startsWith(':') ||
    seg === '*' ||
    seg === '**'
  );
}

/** 无区分度的通用段。 */
const GENERIC_SEGMENTS = new Set([
  'api',
  'v1',
  'v2',
  'v3',
  'gateway',
  'rest',
  'http',
  'rpc',
  'graphql',
  'ws',
]);

// ════════════════════════════════════════════════════════════
// 辅助
// ════════════════════════════════════════════════════════════

/** 表名前缀（长度 ≥ 3 的业务前缀）。 */
export function tablePrefixOf(tableKey: string): string | undefined {
  const idx = tableKey.indexOf('_');
  if (idx < 3) return undefined;
  return tableKey.slice(0, idx);
}

/**
 * 域显示名。
 *
 * ★ 优先用**表前缀**（agent / sys / fundamental）—— 这是业务域最稳的信号。
 *   其次用路径里的业务段。
 *   最后兜底用「前两段」拼一个更具体的名字。
 */
function guessDomainLabel(chains: Chain[], tables: Set<string>): string {
  // 1) 表前缀的众数
  const prefixCount = new Map<string, number>();
  for (const table of tables) {
    const prefix = tablePrefixOf(table);
    if (prefix) prefixCount.set(prefix, (prefixCount.get(prefix) ?? 0) + 1);
  }
  if (prefixCount.size) {
    const best = [...prefixCount.entries()].sort((a, b) => b[1] - a[1])[0]!;
    return best[0];
  }

  // 2) 路径里有区分度的段 —— 取前两个，拼成更具体的名字
  const segCount = new Map<string, number>();
  const firstTwo = new Map<string, number>();
  for (const chain of chains) {
    const segs = significantSegments(chain.path);
    for (const seg of segs) segCount.set(seg, (segCount.get(seg) ?? 0) + 1);
    if (segs.length >= 2) {
      const pair = `${segs[0]}/${segs[1]}`;
      firstTwo.set(pair, (firstTwo.get(pair) ?? 0) + 1);
    }
  }
  if (firstTwo.size) {
    const best = [...firstTwo.entries()].sort((a, b) => b[1] - a[1])[0]!;
    return best[0];
  }
  if (segCount.size) {
    const best = [...segCount.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].length - b[0].length,
    )[0]!;
    return best[0];
  }
  return 'misc';
}

/** kind 分布。 */
function breakdownOf(
  unitIds: Set<string>,
  unitById: Map<string, CodeUnit>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of unitIds) {
    const unit = unitById.get(id);
    if (!unit) continue;
    out[unit.kind] = (out[unit.kind] ?? 0) + 1;
  }
  return out;
}

/** 域内单元 id（按 file 排序，稳定输出）。 */
function sortedUnitIds(
  unitIds: Set<string>,
  unitById: Map<string, CodeUnit>,
): string[] {
  return [...unitIds].sort((a, b) => {
    const ua = unitById.get(a)?.file ?? a;
    const ub = unitById.get(b)?.file ?? b;
    return ua.localeCompare(ub);
  });
}

/**
 * ★ 置信度 0-1。
 *
 *   边多 + 覆盖广 → 高置信
 *   边少 + 只有单端 → 低置信
 */
function scoreConfidence(
  chains: Chain[],
  coverage: { frontend: number; backend: number; database: number },
  internalLinkCount: number,
): number {
  // 1) 规模置信：链路越多越可信
  const sizeScore = Math.min(1, chains.length / 5);

  // 2) 密度置信：每个链路的平均内边
  const density = chains.length ? internalLinkCount / chains.length : 0;
  const densityScore = Math.min(1, density / 3);

  // 3) 覆盖置信：前后端都有最好
  const tiers = [coverage.frontend > 0, coverage.backend > 0, coverage.database > 0].filter(Boolean)
    .length;
  const coverageScore = tiers / 3;

  const score = sizeScore * 0.35 + densityScore * 0.35 + coverageScore * 0.3;
  return Math.max(0, Math.min(1, Number(score.toFixed(2))));
}
