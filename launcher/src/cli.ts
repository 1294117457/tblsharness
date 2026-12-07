import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { discoverPlugins, findPlugin } from './registry.js';
import { start, attachCleanup, DEFAULT_CORE_PORT } from './supervisor.js';
import { parseCommand } from './args.js';

/**
 * harness CLI —— 启动器。
 *
 *   harness list                 列出所有可用客户端
 *   harness start [client]       启动内核 + 客户端（不指定则只起内核）
 *   harness web                  ★ 等价于 harness start web（start 可省略）
 *   harness start web --dev      开发模式（内核只提供 API，客户端走 dev server）
 */

/** 找 harness 仓库根 —— 从本文件位置往上找带 plugin/ 的目录。 */
function findRepoRoot(from: string): string {
  let dir = path.resolve(from);
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, 'plugin'))) return dir;
    if (existsSync(path.join(dir, 'core', 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(from, '..', '..');
}

/** 打印帮助。 */
function help(): void {
  console.log(`harness — Harness 启动器（内核 + 客户端）

用法：
  harness list                          列出所有可用客户端
  harness start [client]                启动内核（+ 客户端）
  harness start web --dev               开发模式（前端热更新）
  harness start web --port 4000         指定内核端口
  harness start web --root <dir>        指定工作区目录

  ★ 「start」可省略 —— harness web 等价于 harness start web

在 harness/ 仓库根下也可以（注意 -- 后面是传给启动器的）：
  npm start web -- --port 4000         → 同 harness start web --port 4000
  npm run dev web                       → 同 harness start web --dev
  npm run list                          → 同 harness list

选项：
  --dev            开发模式：内核只提供 /api，客户端起 dev server（热更新）
  --port <n>       内核端口（默认 ${DEFAULT_CORE_PORT}）
  --root <dir>     工作区目录（默认取注册表里最近打开的）
  --host <host>    内核 host（默认 127.0.0.1）
  --allow-root <d> 工作区白名单（可重复）

示例：
  harness list
  harness start web
  harness start web --dev --root ../demo-workspace
`);
}

/** CLI 主入口。 */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = findRepoRoot(here);
  const plugins = discoverPlugins(repoRoot);

  const parsed = parseCommand(argv, plugins.map((p) => p.client));

  // ── 未知命令 ──
  if (parsed.command === 'help') {
    const [raw = 'start'] = argv;
    const isHelp = raw === '--help' || raw === '-h' || raw === 'help';
    if (!isHelp) {
      console.error(`[harness] 未知命令：${raw}`);
    }
    help();
    return isHelp ? 0 : 1;
  }

  // ── list ──
  if (parsed.command === 'list') {
    if (!plugins.length) {
      console.log('（没有发现任何客户端插件）');
      return 0;
    }
    console.log('可用客户端：');
    for (const p of plugins) {
      const modes = [p.spec.dev ? 'dev' : '', p.spec.prod ? 'prod' : ''].filter(Boolean);
      console.log(`  ${p.client.padEnd(12)} ${p.title}${modes.length ? `  [${modes.join('/')}]` : ''}`);
      if (p.description) console.log(`  ${' '.repeat(12)} ${p.description}`);
    }
    return 0;
  }

  // ── start ──
  let plugin = null;
  if (parsed.client) {
    plugin = findPlugin(repoRoot, parsed.client) ?? null;
    if (!plugin) {
      const available = plugins.map((p) => p.client);
      console.error(
        `[harness] 找不到客户端：${parsed.client}` +
          (available.length
            ? `\n           可用：${available.join(', ')}`
            : '\n           （plugin/ 下没有可用插件）'),
      );
      return 1;
    }
  }

  try {
    const result = await start({
      repoRoot,
      plugin,
      root: parsed.root,
      port: parsed.port,
      host: parsed.host,
      dev: parsed.dev,
      allowedRoots: parsed.allowedRoots,
    });

    attachCleanup(result);
    console.log('');
    console.log(`[harness] 内核：${result.coreUrl}`);
    if (result.clientUrl) console.log(`[harness] 客户端：${result.clientUrl}`);
    console.log('[harness] Ctrl+C 停止');

    // 保持进程存活
    await new Promise<void>(() => {});
    return 0;
  } catch (err) {
    console.error(`[harness] 启动失败：${(err as Error).message}`);
    return 1;
  }
}

// 直接执行时运行
if (process.argv[1] && /(?:^|[/\\])cli\.(?:js|ts)$/.test(process.argv[1].replace(/\\/g, '/'))) {
  void main().then((code) => process.exit(code));
}
