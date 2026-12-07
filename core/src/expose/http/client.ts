/**
 * @dustporridge/codial-core —— 客户端 SDK（从 SDK 转出）。
 *
 * ★ 为什么核心包不自己实现客户端，而从 SDK 转出：
 *   客户端实现只有**一份** —— 在 `@dustporridge/codial-sdk` 里。
 *
 *   以前这里有一份副本，SDK 里又有一份 —— 两份**已经分叉**：
 *     · SDK 的 `relations()` 多了一个 `granularity` 位置参数，
 *       而核心的服务端**根本不读这个参数** ——
 *       于是 SDK 客户端传过去的 `detail` / `flags` 全部错位一格。
 *     · SDK 有 `StaleFactsError`（能识别 409 过期），
 *       核心那份只抛裸 `Error`。
 *
 *   结果是：装 SDK 的用户和用核心的用户，拿到的是**两个行为不同的客户端**。
 *
 * ★ 依赖方向：
 *   sdk ←── core
 *
 *   ★ 核心**不能**被 SDK 依赖 —— SDK 必须零 Node 依赖（浏览器可用）。
 *   所以客户端住在 SDK，核心向下依赖它。
 *
 * ★ 零 Node 依赖依然成立：
 *   本文件只做 re-export，SDK 用 platform:'browser' 构建，
 *   一旦有人往 SDK 里 import fs/path，构建直接失败。
 */

// ★ 值导出
export { CodialClient, createClient, StaleFactsError } from '@dustporridge/codial-sdk/client';

// ★ 类型导出
export type {
  CodialClientOptions,
  CodialClientRequestOptions,
} from '@dustporridge/codial-sdk/client';
