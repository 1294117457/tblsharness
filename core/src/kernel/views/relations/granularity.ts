import type { RelationEdge, RelationMount, RelationNode } from '../relations.js';

/**
 * ★★★ v16：**粒度** —— 「看清到哪一层」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要两个轴（粒度 × 密度）
 * ══════════════════════════════════════════════════════════════
 *
 *   用户的原话：
 *     「这里方法级的关联和类级的关联都是有需要的，
 *       但是要有开关可以区分让我自由选择」
 *
 *   ★ **密度**回答：「**显示多少**信息」
 *     compact 精简 / standard 标准 / full 完整
 *     —— 门控数据体、支撑层、挂载线。
 *
 *   ★ **粒度**回答：「**看清到哪一层**」
 *     method 方法级 / class 类级 / mixed 混合
 *     —— 门控**节点粒度**本身。
 *
 *   两个轴**正交**：
 *     密度管「附带的细节」，粒度管「主干画到多细」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 三档的语义
 * ══════════════════════════════════════════════════════════════
 *
 *   method —— **方法级**
 *     一个方法一个框，边带方法名。
 *     ★ 选 `PoolService#list`，看到
 *       `list() → memberCounts() → selectMemberCounts()`。
 *
 *   class —— **类级**
 *     一个类一个框，边是文件级引用。
 *     ★ 选 `PoolService`，看到它关联的所有 Mapper / Converter。
 *
 *   mixed —— **混合**（默认）
 *     链路上**有方法级信息**的单元用方法框，
 *     没有的退回类框。
 *     ★ 最实用的默认 —— 方法级解析成功的地方精确展示，
 *       解析失败的地方至少显示类，不丢信息。
 */
export type RelationGranularity = 'method' | 'class' | 'mixed';

/**
 * ★★★ v16：粒度门控表。
 */
export const GRANULARITY_RULES: Record<
  RelationGranularity,
  { methodNodes: boolean; classNodes: boolean }
> = {
  // ★ 方法级 —— 只有方法框（类作为方法的宿主，隐含在签名里）
  method: { methodNodes: true, classNodes: false },
  // ★ 类级 —— 只有类框
  class: { methodNodes: false, classNodes: true },
  // ★ 混合 —— 两者都要
  mixed: { methodNodes: true, classNodes: true },
};

/**
 * ★★★ 把**方法视图**按粒度重整。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 三种粒度下的处理
 * ══════════════════════════════════════════════════════════════
 *
 *   mixed —— 原样返回（方法框 + 少量类框）。
 *
 *   method —— **剔除纯类节点**（`kind === 'unit'` 且没有方法引用）。
 *     ★ 这些节点是「旁挂依赖」—— 注入了但这个方法没调，
 *       严格的方法级视图里它们**不属于任何方法**，所以不画。
 *
 *   class —— **把方法框聚合成类框**。
 *     ★ 同类的多个方法合并成一个类框；
 *       类框里列出这条路径上出现过的方法（`method` + `siblings`），
 *       边也按类聚合（但保留方法名信息在 `via` / `method` 上）。
 */
export function applyGranularity(args: {
  nodes: Map<string, RelationNode>;
  edges: RelationEdge[];
  mounts: RelationMount[];
  center: RelationNode;
  granularity: RelationGranularity;
}): { nodes: RelationNode[]; edges: RelationEdge[]; mounts: RelationMount[]; center: RelationNode } {
  const { nodes, edges, mounts, center, granularity } = args;

  if (granularity === 'mixed') {
    return {
      nodes: [...nodes.values()],
      edges,
      mounts,
      center,
    };
  }

  if (granularity === 'method') {
    // ★ 剔除纯类节点（没有方法引用的单元框）
    //
    //   ★★★ v16.2 例外：**旁挂依赖**（`trunk === 'injected'`）要保留 ——
    //     它是用户**主动打开**「显示旁挂依赖」开关才出现的。
    //     把它剔除等于让开关失效 ❌
    //
    //     ★ 它的 id 是类级（没有 `#`），所以不会和方法节点撞。
    //
    //   ★★★ v28 例外：**挂载对象**（数据体 / 支撑层）要保留 ——
    //     它们是 `kind === 'unit'` 的纯类框，
    //     如果按「纯类节点」剔掉，
    //     画布上就**既没有数据体的框、也没有它的连线** ❌
    //     （挂载点还在，但挂载对象没了 —— 信息对不上）
    const mountUnitIds = new Set(mounts.map((m) => m.unitId));
    const kept = [...nodes.values()].filter(
      (n) =>
        n.kind !== 'unit' ||
        !!n.method ||
        n.trunk === 'injected' ||
        mountUnitIds.has(n.id),
    );
    const keptIds = new Set(kept.map((n) => n.id));
    return {
      nodes: kept,
      edges: edges.filter((e) => keptIds.has(e.from) && keptIds.has(e.to)),
      mounts: mounts.filter((m) => {
        if (m.host && !keptIds.has(m.host)) return false;
        if (m.from && !keptIds.has(m.from)) return false;
        if (m.to && !keptIds.has(m.to)) return false;
        return true;
      }),
      center,
    };
  }

  // ══════════════════════════════════════════════════════════
  // class —— 方法框聚合成类框
  // ══════════════════════════════════════════════════════════
  /** 类 id → 该类的框 */
  const classNodes = new Map<string, RelationNode>();
  /** 方法 id → 所属类 id */
  const methodToClass = new Map<string, string>();

  for (const n of nodes.values()) {
    if (n.kind === 'entry') {
      // ★ 入口节点保持不变 —— 入口本身就是「接口」这一层
      classNodes.set(n.id, n);
      continue;
    }
    if (n.kind === 'method') {
      const classId = classIdOf(n.id);
      methodToClass.set(n.id, classId);
      const existing = classNodes.get(classId);
      if (!existing) {
        classNodes.set(classId, {
          ...n,
          id: classId,
          kind: 'unit',
          // ★ 方法框的信息搬到类框的 `method` / `siblings` 上
          method: n.method,
          siblings: n.siblings,
          direction: undefined,
          depth: n.depth,
        });
      } else {
        // ★ 同一个类的另一个方法 → 并入 `siblings`
        if (n.method) {
          existing.siblings = [...(existing.siblings ?? []), n.method];
        }
        existing.depth = Math.min(existing.depth ?? 99, n.depth ?? 99);
        if (!existing.chainIds && n.chainIds) existing.chainIds = n.chainIds;
      }
      continue;
    }
    // ★ 已经是类框（旁挂依赖）→ 原样保留
    classNodes.set(n.id, n);
  }

  // ★ 边 —— 按类聚合
  const classEdges: RelationEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const e of edges) {
    const from = methodToClass.get(e.from) ?? e.from;
    const to = methodToClass.get(e.to) ?? e.to;
    if (!classNodes.has(from) || !classNodes.has(to)) continue;
    const key = `${from}->${to}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    classEdges.push({ ...e, from, to });
  }

  // ★ 挂载点 —— 按类聚合
  const classMounts: RelationMount[] = [];
  const mountKeys = new Set<string>();
  for (const m of mounts) {
    const host = m.host ? (methodToClass.get(m.host) ?? m.host) : undefined;
    const from = m.from ? (methodToClass.get(m.from) ?? m.from) : undefined;
    const to = m.to ? (methodToClass.get(m.to) ?? m.to) : undefined;
    const key = `${m.unitId}|${host ?? ''}|${from ?? ''}|${to ?? ''}`;
    if (mountKeys.has(key)) continue;
    mountKeys.add(key);
    classMounts.push({ ...m, host, from, to });
  }

  // ★ 中心 —— 方法中心降级成类中心
  const centerClassId = methodToClass.get(center.id) ?? center.id;
  const centerOut: RelationNode = { ...center, id: centerClassId, kind: 'unit' };
  const centerClass = classNodes.get(centerClassId);
  if (centerClass) {
    centerOut.label = centerClass.label;
    centerOut.file = centerClass.file;
    centerOut.layer = centerClass.layer;
    centerOut.role = centerClass.role;
    centerOut.method = centerClass.method;
    centerOut.siblings = centerClass.siblings;
  }

  return {
    nodes: [...classNodes.values()],
    edges: classEdges,
    mounts: classMounts,
    center: centerOut,
  };
}

/**
 * ★ 方法 id → 类 id。
 *
 *   `PoolService#list` → `PoolService`
 *
 *   ★ 方法 id 的格式是 `<unitId>#<method>`，
 *     但 `unitId` 本身可能含 `#` 吗？—— 不含。
 *     所以取**最后一个** `#` 之前的部分。
 */
export function classIdOf(methodId: string): string {
  const idx = methodId.lastIndexOf('#');
  return idx < 0 ? methodId : methodId.slice(0, idx);
}
