/**
 * @dustporridge/codial-core —— Codial 工程上下文协议内核。
 *
 * ★ 架构：**一个内核，一个出口**。
 *
 *                      ┌──────────────────────────────────────┐
 *   Web ─────────────▶ │                                      │
 *   Cursor 插件 ──────▶ │  ② HTTP  ← ★ 唯一的客户端出口        │
 *   VSCode 插件 ─────▶ │     /api/*                           │
 *   Electron ─────────▶ │                                      │
 *                      └────────────────┬─────────────────────┘
 *                                       │
 *   Agent ─────────────────────────────▶│
 *   CLI / 测试 ────────────────────────▶│  ① 进程内库（kernel/ 直接调用）
 *                                       │
 *   IDE ───────────────────────────────▶│  ③ MCP（stdio）
 *                                       ▼
 *                              kernel/（唯一实现）
 *                 codial.ts · ir · scan · store
 *                 connection · views · taxonomy · util
 *
 * ★ 客户端只认 HTTP 协议，不认内核实现：
 *   Web / Cursor 插件 / VSCode 插件 / Electron 共用同一个内核，
 *   各自不需要装一份内核。
 *
 * ★ 三种暴露方式，同一份内核实现：
 *
 *   ① 进程内库    import { createCodial } from '@dustporridge/codial-core'
 *                 —— Agent / CLI / 测试首选，零序列化、零端口
 *
 *   ② HTTP       import { startServer } from '@dustporridge/codial-core/http'
 *                 import { CodialClient } from '@dustporridge/codial-core/http/client'
 *                 —— 所有客户端的统一入口
 *
 *   ③ MCP        import { startMcpServer } from '@dustporridge/codial-core/mcp'
 *                 —— IDE 里直接给 Agent 用（stdio）
 *
 *   三者共用 kernel/ 下的实现，差别只在序列化层。
 */

// ══════════════════════════════════════════════════════════
// ① 进程内库 —— 内核门面
// ══════════════════════════════════════════════════════════

export { createCodial, Codial } from './kernel/codial.js';
export type {
  ScanOptions,
  ContextOptions,
  CheckOptions,
  StatusSummary,
  SearchHit,
} from './kernel/codial.js';

// IR 类型（给插件和 MCP 用）
export type * from './kernel/ir/index.js';
export type * from './kernel/ir/link.js';

// ══════════════════════════════════════════════════════════
// 关系层 / 粗分类 / 领域层
// ══════════════════════════════════════════════════════════

export { LinkStore } from './kernel/store/linkStore.js';
export { DomainStore } from './kernel/store/domainStore.js';
export {
  buildLinks,
  buildHttpLinks,
  buildTableLinks,
  buildCodeLinks,
} from './kernel/scan/links.js';
export { buildTaxonomy, findGroup, groupsByDimension, DEFAULT_DIMENSIONS } from './kernel/taxonomy/index.js';
export { buildEntries, entryId, groupEntriesByProject } from './kernel/taxonomy/entries.js';
export { buildChains, groupChainsByProject, statsOf, LAYER_LABEL } from './kernel/taxonomy/chains.js';
export { buildCandidateDomains } from './kernel/taxonomy/domains.js';
export { buildDomainView } from './kernel/domain/view.js';
export { adapters, ALL_STACKS } from './kernel/scan/index.js';
export { SymbolTableImpl } from './kernel/scan/symbolTable.js';
export type { StackAdapter, RawEntry, ScanContext } from './kernel/scan/adapter.js';

// ══════════════════════════════════════════════════════════
// ② HTTP —— 服务端 + 客户端 SDK + 协议契约
// ══════════════════════════════════════════════════════════

export { startServer } from './expose/http/index.js';
export { CodialClient, createClient } from './expose/http/client.js';
export type { CodialClientOptions } from './expose/http/client.js';
export { readDaemonIndex, writeDaemonIndex, registerInstance, unregisterInstance } from './expose/http/daemon.js';
export type { DaemonIndex, DaemonInstance } from './expose/http/daemon.js';

// ══════════════════════════════════════════════════════════
// ③ MCP —— Model Context Protocol Server
// ══════════════════════════════════════════════════════════

export { startMcpServer, createMcpServer } from './expose/mcp/index.js';
export type { McpServerOptions } from './expose/mcp/index.js';

// ══════════════════════════════════════════════════════════
// CLI
// ══════════════════════════════════════════════════════════

export { main as cliMain } from './expose/cli/index.js';

// ══════════════════════════════════════════════════════════
// 内部工具（高级用法）
// ══════════════════════════════════════════════════════════

export { scanProject, matchHttpRoutes, normalizeRoutePath } from './kernel/scan/index.js';
export { buildGraph, buildMatrix } from './kernel/views/graph.js';
export { buildContext, collectDependencies } from './kernel/views/context.js';
export { runDriftRules } from './kernel/views/check.js';
export { renderViews } from './kernel/views/render.js';
export { resolvePaths, globalWorkspaceIndexFile } from './kernel/store/paths.js';
export { defaultWorkspace, validateWorkspace } from './kernel/store/config.js';
export { FactsStore, ensureCodialDirs } from './kernel/store/factsStore.js';
export { RequirementStore } from './kernel/store/requirementStore.js';
export {
  CONNECTION_DRIVERS,
  CUSTOM_DSN_EXAMPLES,
  buildDsn,
  connectionLabel,
  defaultConnectionName,
  defaultPort,
  defaultSecurity,
  describeProfile,
  driverInfo,
  isLocalHost,
  parseStoredConnection,
  secretsOf,
  serializeConnection,
  validateProfile,
} from './kernel/connection/profile.js';
export type { ConnectionDriver, ConnectionField, ConnectionProfile, DriverInfo } from './kernel/connection/profile.js';
export { ConnectionStore } from './kernel/connection/store.js';
export { probeTblsVersion, resolveTblsPath, whichTbls } from './kernel/connection/resolver.js';
export { runTbls, parseTblsJson, normalizeTables, readSnapshot } from './kernel/connection/tbls.js';
export {
  defaultWorkspaceIndex,
  readWorkspaceIndex,
  writeWorkspaceIndex,
  registerWorkspace,
  unregisterWorkspace,
  touchWorkspace,
} from './kernel/store/workspaceRegistry.js';
