import type { RelationGranularity } from './granularity.js';

/**
 * ════════════════════════════════════════════════════════════
 * ★★★ v16.2：**显示层级（detail）** —— 「显示多少细节」
 * ════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么和「粒度（granularity）」是两个轴
 * ══════════════════════════════════════════════════════════════
 *
 *   用户的原话：
 *     「这里方法级的关联和类级的关联都是有需要的，
 *       但是要有开关可以区分让我自由选择」
 *
 *   ★ **粒度**（`granularity.ts`）回答：「**看清到哪一层**」
 *     method 方法级 / class 类级 / mixed 混合
 *     —— 门控**节点粒度**本身。
 *
 *   ★ **显示层级**（本文件）回答：「**显示多少**信息」
 *     chain / flow / class / full
 *     —— 门控**附带的细节**：数据体、支撑层、挂载点。
 *
 *   两个轴**正交**：
 *     粒度管「主干画到多细」，显示层级管「旁边挂多少东西」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 四档的语义
 * ══════════════════════════════════════════════════════════════
 *
 *   chain —— **纯链路**
 *     只有方法框 + 入口框。没有任何挂载点。
 *     ★ 最干净 —— 「就给我这条调用链」。
 *
 *   flow —— **数据流**
 *     方法框 + **数据体**挂载点（参数/返回值里的 DTO / PO / VO）。
 *     ★ 不挂支撑层 —— 工具类不是数据流的一环。
 *
 *   class —— **类级**
 *     类节点（方法聚进类框）+ 数据体挂载点。
 *     ★ 没有支撑层挂载点。
 *
 *   dense —— **密集**
 *     方法节点（仍是一个方法一个框）+ 数据体 + 支撑层挂载点。
 *     ★ 与 `full` 的区别只在**节点形态**：
 *       `full`  → 类框（方法聚进类框）
 *       `dense` → 方法框（保留方法级精度），但挂载点一样全。
 *
 *   full —— **完整**
 *     类节点 + 数据体 + 支撑层挂载点。
 *     ★ 信息最全，也最吵。
 */
export type RelationDetail = 'chain' | 'flow' | 'dense' | 'class' | 'full';

/**
 * ★★★ v16.2：显示层级门控表。
 *
 * ★ `nodeKind` —— 这一档的**节点形态**：
 *   'method' → 一个方法一个框
 *   'class'  → 一个类一个框（方法聚进类框）
 */
export const DETAIL_RULES: Record<
  RelationDetail,
  { nodeKind: 'method' | 'class'; data: boolean; support: boolean; methodEdges: boolean }
> = {
  // ★ 纯链路 —— 方法框，什么都不挂
  chain: { nodeKind: 'method', data: false, support: false, methodEdges: false },
  // ★ 数据流 —— 方法框 + 数据体，不挂支撑层
  flow: { nodeKind: 'method', data: true, support: false, methodEdges: false },
  // ★ 类级 —— 类框，什么都不挂
  class: { nodeKind: 'class', data: false, support: false, methodEdges: false },
  // ★ 密集 —— 方法框，但挂载点全要（数据体 + 支撑层）
  dense: { nodeKind: 'method', data: true, support: true, methodEdges: true },
  // ★ 完整 —— 类框 + 数据体 + 支撑层 + 方法级边
  full: { nodeKind: 'class', data: true, support: true, methodEdges: true },
};

/**
 * ★ 显示层级的显示名。
 */
export const DETAIL_LABEL: Record<RelationDetail, string> = {
  chain: '纯链路',
  flow: '数据流',
  dense: '密集',
  class: '类级',
  full: '完整',
};

/**
 * ★ 显示层级的提示文案。
 */
export const DETAIL_HINT: Record<RelationDetail, string> = {
  chain: '只显示调用链路本身 —— 方法框与入口框，不挂任何数据体/工具',
  flow: '调用链路 + 数据体挂载点（参数与返回值里的 DTO / PO / VO）',
  dense: '调用链路 + 数据体 + 工具，但仍然一个方法一个框',
  class: '按类聚合 —— 方法聚进类框，另挂数据体',
  full: '信息最全 —— 类框 + 数据体 + 支撑层工具',
};

/**
 * ★★★ 从旧的「密度（density）」推导出「显示层级（detail）」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么要有这个转换
 * ══════════════════════════════════════════════════════════════
 *
 *   v16 之前只有一个轴：**密度**
 *     compact / standard / full
 *
 *   v16 拆成两个轴后，老的密度值需要一个**明确**的映射 ——
 *   否则「用户上次选的 standard」会悄悄变成别的东西。
 *
 * ★ 映射表
 *
 *   granularity=method:
 *     compact  → chain   （精简 = 只要链路）
 *     standard → flow    （标准 = 链路 + 数据体）
 *     full     → full    （完整 = 全要）
 *
 *   granularity=class:
 *     compact  → class   （类框，什么都不挂）
 *     standard → class   （类框）
 *     full     → full    （类框 + 数据体 + 支撑层）
 *
 *   ★ 注意 granularity 的优先级**高于** density ——
 *     因为「节点形态」（方法框 / 类框）是更根本的一层。
 *     density 只决定**挂多少东西**。
 */
export function detailFromLegacy(
  density: 'compact' | 'standard' | 'full',
  granularity: RelationGranularity = 'mixed',
): RelationDetail {
  // ★ 类级粒度 —— 节点是类框
  if (granularity === 'class') {
    return density === 'full' ? 'full' : 'class';
  }
  // ★ 方法级粒度 —— 节点是方法框
  if (granularity === 'method') {
    if (density === 'compact') return 'chain';
    if (density === 'full') return 'full';
    return 'flow';
  }
  // ★ 混合粒度（默认）—— 节点是方法框
  //
  //   ★★★ v24 修正：`full` 在 **mixed** 下 → **`dense`** ★★★
  //
  //   ★ v16 的语义：`density='full'` = 「数据体 + 支撑层挂载点全要」，
  //     而**节点形态**由 `granularity` 单独决定（mixed → 方法框）。
  //     v16 测试 `density:'full'` 断言 `${CONVERTER}#toVO` 是**节点** ——
  //     也就是「方法框 + 全部挂载点」= `dense`。
  //
  //   ★ v16.2 引入 `detail` 时把 mixed 也映射成了 `'full'`（= 类框），
  //     于是「方法框」悄悄变成「类框」—— 这是**语义漂移**：
  //     只传 `density:'full'` 的老调用方，拿到的节点 id 全变了
  //     （`X#toVO` → `X`）。
  //
  //   ★ 现在三档各自明确：
  //     method + full → `full`  （类框 + 全挂载）—— v16.2 显式断言，保持不变
  //     mixed  + full → `dense` （方法框 + 全挂载）—— v16 语义
  //     class  + full → `full`  （类框 + 全挂载）
  if (density === 'compact') return 'chain';
  if (density === 'full') return 'dense';
  return 'flow';
}
