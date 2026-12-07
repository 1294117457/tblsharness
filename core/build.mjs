import * as esbuild from 'esbuild';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';

/**
 * 构建 codial-core：
 *   - dist/index.js              ESM 入口（进程内库）
 *   - dist/index.cjs             CJS 入口
 *   - dist/http/index.js         HTTP 服务端
 *   - dist/http/client.js        客户端 SDK（★ browser 平台，零 Node 依赖）
 *   - dist/http/contract.js      协议契约（只有类型）
 *   - dist/mcp/index.js          MCP 服务端
 *   - dist/cli/index.js          可执行 CLI
 *   - dist/index.d.ts            类型声明（tsc --emitDeclarationOnly）
 *
 * ★ 三个暴露方式各自有独立入口，
 *   客户端可以只装自己需要的那个（不装 MCP SDK 就不会拉进来）。
 *
 * ★ 客户端 SDK 用 platform:'browser' 构建 ——
 *   这是「客户端零 Node 依赖」的硬防线：
 *   一旦有人往客户端里 import fs/path，构建直接失败。
 */
const watch = process.argv.includes('--watch');
// ★ 发布构建：NODE_ENV=production 或 --prod
//   压缩 + 不产出 sourcemap（sourcemap 会让 npm 包膨胀到 13MB）。
const production = process.env.NODE_ENV === 'production' || process.argv.includes('--prod');

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/** @type {import('esbuild').BuildOptions} */
const shared = {
  bundle: true,
  platform: 'node',
  target: 'node18',
  sourcemap: !production,
  minify: production,
  logLevel: watch ? 'warning' : 'info',
  // CJS 依赖（fast-glob 等）保持外部引用，避免 bundle 到 ESM 里出现
  // "Dynamic require is not supported"。
  external: [
    'vscode',
    'web-tree-sitter',
    'fast-glob',
    'yaml',
    // MCP SDK 保持外部：可选依赖，且有自己的 peer 依赖
    '@modelcontextprotocol/sdk',
    'zod',
    'node:*',
    'fs',
    'os',
    'path',
    'crypto',
    'url',
    'util',
    'events',
    'stream',
    'buffer',
  ],
};

const builds = [
  // ① 进程内库
  { ...shared, entryPoints: ['src/index.ts'], format: 'esm', outfile: 'dist/index.js' },
  { ...shared, entryPoints: ['src/index.ts'], format: 'cjs', outfile: 'dist/index.cjs' },
  // ② HTTP —— 服务端（Node）
  { ...shared, entryPoints: ['src/expose/http/index.ts'], format: 'esm', outfile: 'dist/http/index.js' },
  { ...shared, entryPoints: ['src/expose/http/daemon.ts'], format: 'esm', outfile: 'dist/http/daemon.js' },
  // ② HTTP —— 客户端 SDK（★ browser 平台：禁止 Node 内建模块）
  {
    ...shared,
    entryPoints: ['src/expose/http/client.ts'],
    format: 'esm',
    outfile: 'dist/http/client.js',
    platform: 'browser',
    target: ['es2022', 'chrome100', 'firefox100', 'safari15'],
  },
  // ② HTTP —— 协议契约（只有类型，零运行时）
  {
    ...shared,
    entryPoints: ['src/expose/http/contract.ts'],
    format: 'esm',
    outfile: 'dist/http/contract.js',
    platform: 'browser',
    target: ['es2022', 'chrome100', 'firefox100', 'safari15'],
  },
  // ③ MCP
  { ...shared, entryPoints: ['src/expose/mcp/index.ts'], format: 'esm', outfile: 'dist/mcp/index.js' },
  // CLI
  {
    ...shared,
    entryPoints: ['src/expose/cli/index.ts'],
    format: 'esm',
    outfile: 'dist/cli/index.js',
    banner: { js: '#!/usr/bin/env node' },
  },
];

if (watch) {
  for (const options of builds) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
  }
  console.log(`[watch] ${pkg.name} ${pkg.version} 构建中…`);
} else {
  // ★ 生产构建前先清掉 dist/ ——
  //   否则上一次开发构建留下的 .map 文件会混进 npm 包
  //   （每个 sourcemap 2MB+，会把包撑到 13MB）。
  if (production) {
    rmSync(new URL('./dist/', import.meta.url), { recursive: true, force: true });
  }
  for (const options of builds) {
    await esbuild.build(options);
  }
  // 生成 .d.ts（package.json 的 types 指向 dist/index.d.ts）
  const { spawnSync } = await import('node:child_process');
  const tscBin = resolveTscBin();
  if (!tscBin) {
    console.warn('[build] 找不到 tsc（typescript 未安装）—— 跳过类型声明生成');
  } else {
    const result = spawnSync(
      process.execPath,
      [tscBin, '--emitDeclarationOnly', '--declaration', '--outDir', 'dist', '-p', '.'],
      { stdio: 'inherit' },
    );
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
  console.log(`[build] ${pkg.name} ${pkg.version} → dist/`);
}

/**
 * 找 tsc 可执行文件。
 *
 * ★ npm workspaces 会把依赖**提升到仓库根** —— 子包自己的 node_modules 里
 *   常常没有 typescript。所以不能直接用相对路径
 *   `node_modules/typescript/bin/tsc`（那是相对 cwd 解析的，在子包里不存在）。
 *   这里从**脚本自身位置**往上找。
 */
function resolveTscBin() {
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\//, ''));
  const candidates = [
    path.join(here, 'node_modules', 'typescript', 'bin', 'tsc'),
    path.join(here, '..', 'node_modules', 'typescript', 'bin', 'tsc'),
    path.join(here, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'),
  ];
  return candidates.find((c) => existsSync(c));
}
