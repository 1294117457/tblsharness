import type { RelationEdge, RelationNode, RelationView } from '../src/kernel/views/relations.js';

/**
 * ══════════════════════════════════════════════════════════
 * ★★★ v30：**类去重**后的测试辅助
 * ══════════════════════════════════════════════════════════
 *
 * ★ 背景（用户原话）：
 *
 *   「不需要选择是否合并类的开关，
 *     就是一个类多个方法关联时，使用类内关联的形式显示」
 *
 *   所以画布上的节点**恒定是类级** ——
 *   `PoolService#list` 和 `PoolService#memberCounts` 合并成
 *   **一个** `PoolService` 框，框里有两个「槽位」。
 *
 * ★ 槽位的三种状态：
 *
 *   · `method`（active）  —— 中心方法
 *   · `siblings`（onChain）—— 链路上出现过的其它方法
 *   · `siblings`（无标记） —— 同文件其它方法
 *
 * ★ 所以旧的「节点 id 带 `#`」断言要改成：
 *   ① 节点 id 是**类 id**
 *   ② 方法名出现在**框里的槽位**中
 */

/** ★ 类框里**全部**方法名（中心 + 兄弟）。 */
export function methodNamesOf(node: RelationNode | undefined): string[] {
  if (!node) return [];
  return [
    ...(node.method ? [node.method.name] : []),
    ...(node.siblings ?? []).map((s) => s.name),
  ];
}

/**
 * ★★ 这个**方法**在画布上出现了吗？
 *
 * ★ 它可能在**类框的槽位**里 —— 不再是独立的节点 id。
 */
export function hasMethod(view: RelationView, classId: string, methodName: string): boolean {
  const node = view.nodes.find((n) => n.id === classId);
  return methodNamesOf(node).includes(methodName);
}

/**
 * ★★ 这个方法在画布上，且**在链路上**（`onChain` 或中心方法）。
 *
 * ★ 用于「链路完整性」类断言 ——
 *   它比 `hasMethod` 更严格：同文件的其它方法不算。
 */
export function hasOnChainMethod(
  view: RelationView,
  classId: string,
  methodName: string,
): boolean {
  const node = view.nodes.find((n) => n.id === classId);
  if (!node) return false;
  if (node.method?.name === methodName) return true;
  return (node.siblings ?? []).some((s) => s.name === methodName && s.onChain);
}

/**
 * ★★ 这个方法在画布上，且是**链路上**的（`onChain` 标记）。
 *
 * ★ 注意：中心方法走 `node.method`（带 `active`），
 *   其它链路上方法走 `siblings` 且带 `onChain`。
 */
export function isOnChain(view: RelationView, classId: string, methodName: string): boolean {
  const node = view.nodes.find((n) => n.id === classId);
  if (!node) return false;
  if (node.method?.name === methodName) return true;
  return (node.siblings ?? []).some((s) => s.name === methodName && s.onChain);
}

/**
 * ★★ 边：**从某个类的某个方法**出发。
 *
 * ★ 合并后边的端点是**类 id** ——
 *   所以旧断言 `e.from === `${SVC}#list`` 要改成 `e.from === SVC`。
 */
export function findEdge(
  view: RelationView,
  fromClass: string,
  toClass: string,
): RelationEdge | undefined {
  return view.edges.find((e) => e.from === fromClass && e.to === toClass);
}

/**
 * ★★ 边：两端是**类 id**，且方法级信息匹配。
 *
 * ★ 合并后一条类边可能对应多条方法级调用 ——
 *   `PoolService` → `StockPoolMapper` 既有 `selectPage` 也有 `selectCount`。
 *   合并时只保留**第一条**的方法信息（`mergeClasses.ts` 的行为）。
 */
export function findEdgeWithMethod(
  view: RelationView,
  fromClass: string,
  toClass: string,
  methodFrom?: string,
  methodTo?: string,
): RelationEdge | undefined {
  return view.edges.find((e) => {
    if (e.from !== fromClass || e.to !== toClass) return false;
    if (methodFrom !== undefined && e.method?.from !== methodFrom) return false;
    if (methodTo !== undefined && e.method?.to !== methodTo) return false;
    return true;
  });
}

/**
 * ★★ 类框的**槽位**列表 —— 链路上出现过的方法（`onChain`）。
 */
export function onChainSiblings(node: RelationNode | undefined): string[] {
  if (!node) return [];
  return (node.siblings ?? []).filter((s) => s.onChain).map((s) => s.name);
}
