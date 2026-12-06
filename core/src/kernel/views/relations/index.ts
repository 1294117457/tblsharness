/**
 * ★★★ v16：关联视图模块的**统一出口**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 模块结构
 * ══════════════════════════════════════════════════════════════
 *
 *   relations.ts              —— 类型契约 + 主流程编排（`buildRelations`）
 *   relations/
 *     ├─ common.ts            —— 纯工具（id 解析、签名格式化、类型匹配）
 *     ├─ nodeView.ts          —— 节点解析（id → 节点）
 *     ├─ methodPath.ts        —— 方法级**双向**链路（BFS）
 *     ├─ methodView.ts        —— 方法级视图（节点 = 方法）
 *     ├─ mounts.ts            —— 数据体 / 支撑层挂载点
 *     └─ granularity.ts       —— 粒度整形（方法级 / 类级 / 混合）
 *
 * ★ 所有对外的导入都应该走这个 barrel ——
 *   `import { buildRelations, type RelationView } from './views/relations/index.js'`
 *
 *   好处：内部文件怎么拆都不会影响外部调用方。
 */

export {
  buildRelations,
  RELATION_LAYER_LABEL,
  GRANULARITY_RULES,
  DETAIL_RULES,
  DETAIL_LABEL,
  DETAIL_HINT,
  detailFromLegacy,
  type BuildRelationsOptions,
  type RelationDensity,
  type RelationDetail,
  type RelationEdge,
  type RelationGranularity,
  type RelationMount,
  type RelationNode,
  type RelationTrunk,
  type RelationView,
} from '../relations.js';

// ★ 共享工具 —— 画布 / 树定位等场景会用到
export {
  byLabel,
  displayName,
  methodCallingType,
  methodRefOf,
  methodSignatureOf,
  methodUsingType,
  normalizeTableId,
  parseMethodIdOf,
  tableKeyOf,
} from './common.js';

// ★ 节点解析
export { resolveCenter, resolveNode } from './nodeView.js';

// ★ 方法级链路的底层能力 —— 供「以方法为中心」的其它视图复用
export {
  buildMethodPath,
  methodIdOf,
  methodRefsOf,
  parseMethodId,
  type BuildMethodPathOptions,
  type MethodDirection,
  type MethodPath,
  type MethodPathEdge,
} from './methodPath.js';

// ★ 方法级视图
export { buildMethodView, type BuildMethodViewOptions } from './methodView.js';

// ★ 挂载点
export { buildMethodMounts, type BuildMethodMountsOptions } from './mounts.js';

// ★ 粒度整形
export { applyGranularity, classIdOf } from './granularity.js';
