/**
 * @dustporridge/codial-core —— 协议契约（从 SDK re-export）。
 *
 * ★ 为什么核心包不自己定义协议，而从 SDK 转出：
 *   协议契约只有**一份** —— 在 `@dustporridge/codial-sdk` 里。
 *
 *   以前这里有一份副本，SDK 里又有一份 ——  两份**已经分叉**：
 *     · SDK 有 `StaleFactsError` / `RelationGranularity`，核心没有
 *     · 核心有 `visibility` / `internal` / `fields`，SDK 没有
 *
 *   结果是：装 `@dustporridge/codial-sdk` 的用户和用
 *   `codial-core/http/client` 的用户，拿到的是**两个行为不同的客户端**。
 *
 * ★ 依赖方向（关键）：
 *   sdk  ←── core        （核心依赖 SDK 的协议，不反过来）
 *   sdk  ←── plugin/web  （Web 插件只依赖协议，不依赖内核）
 *
 *   ★ 核心**不能**被 SDK 依赖 —— SDK 必须零 Node 依赖（浏览器可用）。
 *   所以协议住在 SDK，核心向下依赖它。
 */

// ★ 值导出（flagsToQuery / flagsFromQuery / DEFAULT_DETAIL_FLAGS）
export {
  flagsToQuery,
  flagsFromQuery,
  DEFAULT_DETAIL_FLAGS,
} from '@dustporridge/codial-sdk/contract';

// ★ 类型导出 —— 契约的全部类型
export type * from '@dustporridge/codial-sdk/contract';
