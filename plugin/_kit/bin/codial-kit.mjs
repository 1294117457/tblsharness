#!/usr/bin/env node
/**
 * codial-kit —— Codial 多客户端插件公共开发/构建脚手架。
 *
 * 用法（在 plugin/<name> 目录下）：
 *   codial-kit dev [-- ...extraCoreArgs]
 *   codial-kit build [--prod]
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const kitDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.resolve(kitDir, '..', '..');
const coreDir = path.join(repoRoot, 'core');
const coreDist = path.join(coreDir, 'dist');
const coreBuildScript = path.join(coreDir, 'build.mjs');
const coreCliSrc = path.join(coreDir, 'src', 'expose', 'cli', 'index.ts');

const pluginDir = process.cwd();
const args = process.argv.slice(2);
const command = args[0];

if (command !== 'dev' && command !== 'build') {
  console.error('用法：codial-kit <dev|build> [--prod]');
  process.exit(1);
}

const configFile = path.join(pluginDir, 'codial.plugin.mjs');
if (!existsSync(configFile)) {
  console.error(`[codial-kit] 找不到插件配置文件：${configFile}`);
  process.exit(1);
}

const mod = await import(pathToFileURL(configFile).href);
const plugin = mod.default;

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

function coreIsStale() {
  const src = newestMtime(path.join(coreDir, 'src'));
  const out = newestMtime(coreDist);
  return !out || src > out;
}

function findBin(relativePaths, label) {
  for (const rel of relativePaths) {
    const abs = path.resolve(rel);
    if (existsSync(abs)) return abs;
  }
  console.error(`[codial-kit] 找不到 ${label} —— 请先在仓库根目录执行 npm install`);
  process.exit(1);
}

function copyIfExists(src, dest) {
  if (existsSync(src)) cpSync(src, dest);
}

async function runBuild() {
  const production = process.env.NODE_ENV === 'production' || args.includes('--prod');

  // ① 确保 core 构建产物是最新的（生产构建强制重编以避免夹带旧 sourcemap）
  if (production || coreIsStale()) {
    console.log('[codial-kit] ① 构建 core …');
    execFileSync(process.execPath, [coreBuildScript, ...(production ? ['--prod'] : [])], {
      cwd: coreDir,
      stdio: 'inherit',
    });
  } else {
    console.log('[codial-kit] core 产物是最新的，跳过');
  }

  // ② 构建插件 UI
  if (plugin.ui?.kind === 'vite') {
    console.log('[codial-kit] ② 构建插件 UI（vite）…');
    const { build } = await import('vite');
    await build({
      configFile: path.resolve(pluginDir, plugin.ui.config ?? './vite.config.ts'),
      root: pluginDir,
      logLevel: 'warn',
    });
  } else if (typeof plugin.ui?.build === 'function') {
    console.log('[codial-kit] ② 构建插件 UI（custom）…');
    await plugin.ui.build({ pluginDir, repoRoot, production });
  }

  // ③ 按模式组合产物
  const distDir = path.join(pluginDir, 'dist');
  console.log(`[codial-kit] ③ 组合产物（mode=${plugin.mode}）…`);

  if (plugin.mode === 'bundled') {
    for (const dir of ['core', 'http']) {
      rmSync(path.join(distDir, dir), { recursive: true, force: true });
    }
    mkdirSync(path.join(distDir, 'core'), { recursive: true });

    for (const f of ['index.js', 'index.cjs', 'index.d.ts']) {
      copyIfExists(path.join(coreDist, f), path.join(distDir, 'core', f));
    }
    for (const entry of ['http', 'mcp', 'cli']) {
      const src = path.join(coreDist, entry);
      if (existsSync(src)) cpSync(src, path.join(distDir, 'core', entry), { recursive: true });
    }
    const dtsExpose = path.join(coreDist, 'expose');
    if (existsSync(dtsExpose)) {
      cpSync(dtsExpose, path.join(distDir, 'core', 'expose'), { recursive: true });
    }

    // 独立 browser SDK 入口
    mkdirSync(path.join(distDir, 'http'), { recursive: true });
    for (const f of ['client.js', 'contract.js']) {
      copyIfExists(path.join(coreDist, 'http', f), path.join(distDir, 'http', f));
    }
    for (const f of ['client.d.ts', 'contract.d.ts']) {
      copyIfExists(path.join(coreDist, 'expose', 'http', f), path.join(distDir, 'http', f));
    }

    if (plugin.bin) {
      const binSrc = typeof plugin.bin === 'string'
        ? path.resolve(pluginDir, plugin.bin)
        : path.join(pluginDir, 'bin', 'codial.js');
      copyIfExists(binSrc, path.join(distDir, 'cli.js'));
    }
  } else {
    // attached 模式：只复制轻量 browser protocol 产物（如需要）
    mkdirSync(path.join(distDir, 'http'), { recursive: true });
    for (const f of ['client.js', 'contract.js']) {
      copyIfExists(path.join(coreDist, 'http', f), path.join(distDir, 'http', f));
    }
  }

  console.log(`[codial-kit] ${plugin.name} → ${path.relative(repoRoot, distDir)}/`);
}

async function runDev() {
  const corePort = String(process.env.CODIAL_PORT ?? plugin.corePort ?? 3780);
  const webPort = String(process.env.CODIAL_WEB_PORT ?? plugin.ui?.port ?? 5199);
  const webHost = String(plugin.ui?.host ?? '127.0.0.1');
  const extraCoreArgs = args.slice(1);

  const tsxBin = findBin(
    [
      path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      path.join(coreDir, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      path.join(pluginDir, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    ],
    'tsx',
  );

  const children = [];
  let closed = false;

  const shutdown = (code = 0) => {
    if (closed) return;
    closed = true;
    for (const child of children) {
      if (!child.killed) {
        try {
          child.kill('SIGINT');
        } catch {
          // ignore
        }
      }
    }
    process.exit(code);
  };

  const startChild = (label, cmd, cmdArgs, options = {}) => {
    const child = spawn(cmd, cmdArgs, { stdio: 'inherit', ...options });
    child.on('exit', (code, signal) => {
      if (signal) return;
      console.log(`[codial-kit] ${label} 退出（code=${code}）`);
      shutdown(code ?? 0);
    });
    children.push(child);
    return child;
  };

  process.once('SIGINT', () => shutdown(0));
  process.once('SIGTERM', () => shutdown(0));

  // ① 启动前构建一次 core 产物
  console.log('[codial-kit] ① 构建 core 产物 …');
  execFileSync(process.execPath, [coreBuildScript], { cwd: coreDir, stdio: 'inherit' });

  // ② tsx watch 启动内核 HTTP 服务（改 core/src 自动热重启）
  console.log('[codial-kit] ② 启动内核（tsx watch 热重载）…');
  startChild(
    '内核',
    process.execPath,
    [tsxBin, 'watch', coreCliSrc, 'serve', '--port', corePort, '--no-static', ...extraCoreArgs],
    { cwd: repoRoot },
  );

  // ③ core 产物监听重建（驱动前端 SDK/契约 HMR）
  console.log('[codial-kit] ③ 启动 core 产物监听 …');
  startChild('core-watch', process.execPath, [coreBuildScript, '--watch'], { cwd: coreDir });

  // ④ 启动插件 UI 开发服务
  if (plugin.ui?.kind === 'vite') {
    const viteBin = findBin(
      [
        path.join(pluginDir, 'node_modules', 'vite', 'bin', 'vite.js'),
        path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js'),
      ],
      'vite',
    );
    console.log('[codial-kit] ④ 启动 vite 开发服务器 …');
    startChild('vite', process.execPath, [viteBin, '--host', webHost, '--port', webPort], {
      cwd: pluginDir,
    });
  } else if (typeof plugin.ui?.dev === 'function') {
    console.log('[codial-kit] ④ 启动自定义 UI 开发进程 …');
    await plugin.ui.dev({ pluginDir, repoRoot, corePort, startChild });
  }

  console.log(`[codial-kit] 内核：http://127.0.0.1:${corePort}`);
  if (plugin.ui?.kind === 'vite') {
    console.log(`[codial-kit] 前端：http://${webHost}:${webPort}`);
  }
  console.log('[codial-kit] Ctrl+C 停止');
}

if (command === 'build') {
  await runBuild();
} else {
  await runDev();
}
