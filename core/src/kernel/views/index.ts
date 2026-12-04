/**
 * 视图层 —— 把 `Facts` 投影成不同用途的视图。
 *
 * ★ 这四个模块是同一个抽象的四种实现：
 *   graph   → 模块交互边图（给画布/拓扑视图）
 *   context → 上下文包（给 Agent 冷启动）
 *   check   → 一致性校验/漂移（给 CI 与看板）
 *   render  → 人读 Markdown（给人看）
 *
 *   共同点：纯函数，输入 Facts，输出视图；无状态、无 IO。
 *   所以放在一起，而不是各占一个目录。
 */

/** 构建模块交互边图。 */
export { buildGraph, buildMatrix } from './graph.js';
/** 组装上下文包。 */
export { buildContext, collectDependencies } from './context.js';
export type { BuildContextOptions } from './context.js';
/** 一致性校验（漂移规则）。 */
export { runDriftRules } from './check.js';
export type { DriftRuleOptions } from './check.js';
/** 派生人读 Markdown 视图。 */
export { renderViews } from './render.js';
export type { RenderedFile } from './render.js';
