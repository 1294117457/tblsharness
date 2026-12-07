/**
 * @dustporridge/codial-launcher —— Codial 启动器。
 *
 * ★ 职责边界：
 *   启动器**只做编排** —— 「起内核进程 + 起客户端进程」。
 *   它不认识内核实现，也不 import 任何插件代码。
 *
 *   launcher ──→ core       （以子进程方式调用内核 CLI）
 *   launcher ──→ plugin 包   （只读 package.json 的 codial 声明）
 *   plugin ──→ sdk           （客户端只依赖协议）
 *   core     ──→ kernel     （内核不依赖任何插件）
 * ★ 用法：
 *   import { discoverPlugins, start } from '@dustporridge/codial-launcher';
 */

export { discoverPlugins, findPlugin, pluginRoot } from './registry.js';
export type {
  CodialPlugin,
  CodialPluginSpec,
  PluginProcessSpec,
  PluginStaticSpec,
} from './registry.js';

export { start, attachCleanup, DEFAULT_CORE_PORT } from './supervisor.js';
export type { SupervisorOptions, SupervisorResult } from './supervisor.js';

export { parseCommand, flagValue } from './args.js';
export type { ParsedCommand } from './args.js';

export { main as launcherMain } from './cli.js';
