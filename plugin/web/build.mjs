import { existsSync, mkdirSync, cpSync, rmSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * 构建 @dustporridge/codial —— **内核 + Web 客户端**的完整产物。
 *
 * ★ 打包链（三段，顺序不能乱）：
 *
 *   ① core 构建        core/dist/
 *                        ├ index.js / index.cjs        进程内库
 *                        ├ http/client.js             客户端 SDK（browser，零 Node 依赖）
 *                        ├ http/contract.js           协议契约
 *                        ├ http/index.js               HTTP 服务端
 *                        ├ mcp/index.js                MCP 服务端
 *                        └ cli/index.js                CLI
 *
 *   ② vite 构建        plugin/web/dist/               React SPA
 *
 *   ③ 组合             plugin/web/dist/
 *                        ├ core/…                     ①的产物
 *                        ├ http/…                     ①的 browser 产物
 *                        ├ web/…                      ②的产物
 *                        └ cli.js                     本包的 bin 入口
 *
 * ★ 为什么 Web 消费 core 的**构建产物**而不是源码：
 *   客户端拿到的必须和用户最终装到 npm 上的是同一份代码 ——
 *   「源码能跑、打包后炸」这种事必须在打包阶段就暴露。
 *
 * ★ 为什么 core 不用另发一个 npm 包：
 *   每个客户端产物**自带**一份内核副本，用户装一个包就能跑。
 *   代价是内核改动要重新发所有客户端产物 —— 但换来「下载即用、零配置」。
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const coreDir = path.join(repoRoot, 'core');
const coreDist = path.join(coreDir, 'dist');
const webDist = path.join(here, 'dist');

const production = process.env.NODE_ENV === 'production' || process.argv.includes('--prod');

/** ── ① 确保 core 是最新的 ─────────────────────────────────────────── */

/**
 * 目录里最新的文件修改时间（ms）。目录不存在返回 0。
 *
 * @param {string} dir
 * @returns {number}
 */
function newestMtime(dir) {
  if (!existsSync(dir)) return 0;
  let newest = 0;
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        walk(full);
      } else {
        const m = statSync(full).mtimeMs;
        if (m > newest) newest = m;
      }
    }
  };
  walk(dir);
  return newest;
}

/**
 * core 产物是否比源码旧。
 *
 * ★ 比较的是**源码最新时间** vs **产物最新时间** ——
 *   只比目录 mtime 不准（改文件内容不会更新目录 mtime）。
 *
 * @returns {boolean}
 */
function coreIsStale() {
  const src = newestMtime(path.join(coreDir, 'src'));
  const out = newestMtime(coreDist);
  if (!out) return true; // 根本没构建过
  return src > out;
}

function buildCore() {
  if (!coreIsStale()) {
    console.log('[build] core 产物是最新的，跳过');
    return;
  }
  console.log('[build] ① 构建 core …');
  execFileSync(process.execPath, [path.join(coreDir, 'build.mjs'), ...(production ? ['--prod'] : [])], {
    cwd: coreDir,
    stdio: 'inherit',
  });
}

/** ── ② 构建 Web（vite） ──────────────────────────────────────────── */

async function buildWeb() {
  console.log('[build] ② 构建 Web（vite）…');
  const { build } = await import('vite');
  await build({
    configFile: path.join(here, 'vite.config.ts'),
    root: here,
    logLevel: 'warn',
  });
}

/** ── ③ 组合产物 ───────────────────────────────────────────────────── */

/**
 * 复制单个文件（存在才复制）。
 *
 * @param {string} src
 * @param {string} dest
 */
function copyFile(src, dest) {
  if (existsSync(src)) cpSync(src, dest);
}

function assemble() {
  console.log('[build] ③ 组合产物 …');

  // 清理上一轮组合出来的目录（保留 vite 刚生成的 web/）
  for (const dir of ['core', 'http']) {
    rmSync(path.join(webDist, dir), { recursive: true, force: true });
  }

  mkdirSync(path.join(webDist, 'core'), { recursive: true });

  // ① core 的产物 → dist/core/
  //    注意：tsc 生成的 .d.ts 在 dist/expose/** 下（镜像 src 结构），
  //    esbuild 生成的 .js 在 dist/** 顶层（扁平结构）。两者都要带上。
  copyFile(path.join(coreDist, 'index.js'), path.join(webDist, 'core', 'index.js'));
  copyFile(path.join(coreDist, 'index.cjs'), path.join(webDist, 'core', 'index.cjs'));
  copyFile(path.join(coreDist, 'index.d.ts'), path.join(webDist, 'core', 'index.d.ts'));
  for (const entry of ['http', 'mcp', 'cli']) {
    const src = path.join(coreDist, entry);
    if (existsSync(src)) cpSync(src, path.join(webDist, 'core', entry), { recursive: true });
  }
  // 类型声明（src 镜像结构）
  const dts = path.join(coreDist, 'expose');
  if (existsSync(dts)) cpSync(dts, path.join(webDist, 'core', 'expose'), { recursive: true });

  // ① core 的 browser 产物 → dist/http/（独立入口，给外部客户端用）
  mkdirSync(path.join(webDist, 'http'), { recursive: true });
  for (const f of ['client.js', 'contract.js']) {
    copyFile(path.join(coreDist, 'http', f), path.join(webDist, 'http', f));
  }
  for (const f of ['client.d.ts', 'contract.d.ts']) {
    copyFile(path.join(coreDist, 'expose', 'http', f), path.join(webDist, 'http', f));
  }

  // bin 入口
  copyFile(path.join(here, 'bin', 'codial.js'), path.join(webDist, 'cli.js'));

  console.log(`[build] @dustporridge/codial → ${path.relative(repoRoot, webDist)}/`);
}

/** ── 主流程 ───────────────────────────────────────────────────────── */

await buildCore();
await buildWeb();
assemble();
