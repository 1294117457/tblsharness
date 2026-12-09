/**
 * Layer ① model —— 零依赖统一中间模型（IR）。
 * 禁止 import 任何外部包、node:* 或上层模块。
 */
export * from '../kernel/ir/index.js';
export * from '../kernel/ir/link.js';
export * from '../kernel/ir/methodId.js';
