import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * 开发编排 —— `npm run dev`（在 plugin/web 下）。
 *
 * ★ 一条命令同时起两个进程：
 *   ① 内核   tsx 跑 core 的**源码**（core/src/expose/cli/index.ts serve --no-static）
 *   ② 前端   vite dev server（热更新）
 *
 *   vite 的 proxy 把 /api 转发到 127.0.0.1:3780（见 vite.config.ts）。
 *
 * ★ 为什么内核跑源码而不是 dist：
 *   开发时内核代码经常在改 —— 跑 dist 就得每次重新构建。
 *   tsx 直接跑 TS，改完刷新页面就是最新的。
 *
 * ★ 为什么用 --no-static：
 *   开发时前端由 vite 提供，内核**不要**托管 dist ——
 *   否则 3780 端口会返回上次 build 的旧产物，改了代码看不到变化，
 *   很容易误判「代码没生效」。
 *
 * ★ 生产构建走 build.mjs（构建 core → vite → 组合产物），
 *   开发不需要经过它。
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const coreSrc = path.join(repoRoot, 'core', 'src', 'expose', 'cli', 'index.ts');

/** 内核端口（vite proxy 指向它）。 */
const CORE_PORT = process.env.CODIAL_PORT ?? '3780';
/** vite dev server 端口。 */
const WEB_PORT = process.env.CODIAL_WEB_PORT ?? '5199';

/** 找 tsx 可执行文件（从仓库根往上找 —— workspaces 会把依赖提升到根）。 */
function findTsx() {
  const candidates = [
    path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    path.join(repoRoot, 'core', 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    path.join(here, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
  ];
  const found = candidates.find((c) => existsSync(c));
  if (!found) {
    console.error('[dev] 找不到 tsx —— 请先在仓库根执行 npm install');
    process.exit(1);
  }
  return found;
}

/** 找 vite 可执行文件。 */
function findVite() {
  const candidates = [
    path.join(here, 'node_modules', 'vite', 'bin', 'vite.js'),
    path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js'),
  ];
  const found = candidates.find((c) => existsSync(c));
  if (!found) {
    console.error('[dev] 找不到 vite —— 请先在仓库根执行 npm install');
    process.exit(1);
  }
  return found;
}

const children = [];

/** 起一个子进程并登记（便于统一清理）。 */
function start(label, command, args, options = {}) {
  const child = spawn(command, args, {
    stdio: 'inherit',
    ...options,
  });
  child.on('exit', (code, signal) => {
    if (signal) return; // 被我们 kill 的
    console.log(`[dev] ${label} 退出（code=${code}）`);
    shutdown(code ?? 0);
  });
  children.push(child);
  return child;
}

/** 统一清理 —— Ctrl+C 时内核和 vite 一起收。 */
let closed = false;
function shutdown(code = 0) {
  if (closed) return;
  closed = true;
  for (const child of children) {
    if (!child.killed) {
      try {
        child.kill('SIGINT');
      } catch {
        // 已经退了
      }
    }
  }
  process.exit(code);
}

process.once('SIGINT', () => shutdown(0));
process.once('SIGTERM', () => shutdown(0));

// ── ① 内核（先构建产物）────────────────────────────────────────────
//
// ★ Web 消费的是 core 的**构建产物**（core/dist/http/client.js 等），
//   不是 core 的源码 —— vite 通过包的 exports 映射解析到它。
//   所以改完 core 的契约/客户端后，必须让 dist 跟上，否则前端拿到的是旧产物。
//
//   这里做两件事：
//   ① 启动前构建一次（保证 dist 是新的）
//   ② 起一个 watcher（改 core 源码 → 自动重建 dist → vite 触发 HMR）
const coreBuild = path.join(repoRoot, 'core', 'build.mjs');

console.log('[dev] ① 构建 core 产物 …');
try {
  execFileSync(process.execPath, [coreBuild], { cwd: path.join(repoRoot, 'core'), stdio: 'inherit' });
} catch {
  console.error('[dev] core 构建失败 —— 前端可能拿到旧产物');
}

// ── ② 内核 ──
console.log('[dev] ② 启动内核（tsx 跑 core 源码）…');
start(
  '内核',
  process.execPath,
  [
    findTsx(),
    coreSrc,
    'serve',
    '--port',
    CORE_PORT,
    // ★ 开发时前端由 vite 提供，内核只提供 /api。
    '--no-static',
    ...process.argv.slice(2),
  ],
  { cwd: repoRoot },
);

// ── ③ core 监听重建 ──
//
// ★ 改了 core 的契约/客户端源码 → 自动重建 dist → vite 感知到 dist 变化 → HMR。
//   没有这一步，前端会一直用旧的 dist（改契约时前端不报错，只是数据不对 —— 最难查的那种）。
console.log('[dev] ③ 启动 core 监听重建…');
start('core-watch', process.execPath, [coreBuild, '--watch'], {
  cwd: path.join(repoRoot, 'core'),
});

// ── ④ 前端 ──
// 等内核起来再起 vite？不必 —— vite 启动很快，
// 而内核的探活是懒的（第一次请求时如果没起来会失败一次）。
console.log('[dev] ④ 启动 vite 开发服务器…');
start('vite', process.execPath, [findVite(), '--host', '127.0.0.1', '--port', WEB_PORT], {
  cwd: here,
});

console.log(`[dev] 内核：http://127.0.0.1:${CORE_PORT}`);
console.log(`[dev] 前端：http://127.0.0.1:${WEB_PORT}`);
console.log('[dev] Ctrl+C 停止');
