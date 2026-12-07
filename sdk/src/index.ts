/**
 * @dustporridge/codial-sdk —— Codial 客户端 SDK。
 *
 * ★ 客户端**只认协议**，不认内核实现：
 *   - `contract` —— HTTP 协议契约（客户端与服务端之间唯一的类型真相源）
 *   - `client`   —— CodialClient（纯 fetch，零 Node 依赖）
 *
 * ★ 零 Node 依赖是硬约束 ——
 *   本包用 `platform:'browser'` 构建，往里 import fs/path 会直接构建失败。
 *   浏览器 / Node / VSCode / Cursor / Electron 全都能跑同一份代码。
 *
 * ★ 与内核的关系：
 *   内核（@dustporridge/codial-core）通过 HTTP 暴露 /api/*；
 *   客户端只依赖本包，**不依赖** @dustporridge/codial-core ——
 *   装客户端不需要装内核，也不需要装内核的依赖树。
 *
 * ★ 用法：
 *   // Web（相对路径，走 Vite proxy 或同源）
 *   import { CodialClient } from '@dustporridge/codial-sdk';
 *   const client = new CodialClient({ url: '' });
 *
 *   // IDE 插件 / Electron（直连）
 *   const client = new CodialClient({ url: 'http://127.0.0.1:3780' });
 */

export { CodialClient, createClient, StaleFactsError } from './client.js';
export type { CodialClientOptions, CodialClientRequestOptions } from './client.js';

export type * from './contract.js';

// ★★★ v29：显示开关的位掩码编解码 —— **值导出**（不是纯类型）
export { flagsToQuery, flagsFromQuery, DEFAULT_DETAIL_FLAGS } from './contract.js';
