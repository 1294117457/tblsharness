import * as esbuild from 'esbuild';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { resolve } from 'node:path';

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

/**
 * ★★★ v32：**模块目录** —— 构建期按格式**换整个模块** ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 为什么要这么做
 * ══════════════════════════════════════════════════════════════
 *
 *   `import.meta.url` 在 **CJS 产物**里是空的
 *   （esbuild 编成 `import_meta = {}`）——
 *   `fileURLToPath(undefined)` 抛错，
 *   `new URL(undefined)` 更直接抛 `Invalid URL` ❌
 *   实测：`dist/index.cjs` 跑 `codial dev` 直接崩。
 *
 * ★ 为什么不用 esbuild 的 `define`
 * ══════════════════════════════════════════════════════════════
 *
 *   `define` 只接受**标识符或字面量** ——
 *   塞不了 `dirname(fileURLToPath(import.meta.url))` 这种表达式 ❌
 *
 *   ★ 而且就算塞得进去，**运行时**再判断
 *     `typeof import.meta !== 'undefined'` 也没用 ——
 *     esbuild 依然会把 `import.meta` 编进 CJS 产物（照样报警告）。
 *
 * ★ 所以用 **esbuild 插件** ——
 *   拦截 `./moduleDir.js` 这个 import，
 *   按产物格式替换成不同实现：
 *     · CJS → `moduleDir.cjs.ts`（用 `__dirname`，CJS 原生就有）
 *     · ESM → `moduleDir.esm.ts`（用 `import.meta.url`）
 *
 * ★ 副作用：CJS 产物里**完全不出现 `import.meta`** → 警告消失 ✅
 */

/** ESM 版的模块目录模块（相对 core 根）。 */
const ESM_MODULE_DIR_IMPL = './src/expose/cli/moduleDir.esm.ts';

/** CJS 版的模块目录模块（相对 core 根）。 */
const CJS_MODULE_DIR_IMPL = './src/expose/cli/moduleDir.cjs.ts';

/**
 * ★ 拦截 `moduleDir` 的 import，按格式换实现。
 * @param impl 替换成的模块（相对 core 根）
 */
function moduleDirPlugin(impl) {
  // ★ esbuild 的 `file` 命名空间要求**绝对路径**
  const absImpl = resolve(impl);
  return {
    name: 'codial-module-dir',
    setup(build) {
      build.onResolve({ filter: /(^|\/)moduleDir\.js$/ }, () => ({
        path: absImpl,
        namespace: 'file',
      }));
    },
  };
}

const builds = [
  // ① 进程内库
  {
    ...shared,
    entryPoints: ['src/index.ts'],
    format: 'esm',
    outfile: 'dist/index.js',
    plugins: [moduleDirPlugin(ESM_MODULE_DIR_IMPL)],
  },
  {
    ...shared,
    entryPoints: ['src/index.ts'],
    format: 'cjs',
    outfile: 'dist/index.cjs',
    plugins: [moduleDirPlugin(CJS_MODULE_DIR_IMPL)],
  },
  // ② HTTP —— 服务端（Node）
  {
    ...shared,
    entryPoints: ['src/expose/http/index.ts'],
    format: 'esm',
    outfile: 'dist/http/index.js',
    plugins: [moduleDirPlugin(ESM_MODULE_DIR_IMPL)],
  },
  {
    ...shared,
    entryPoints: ['src/expose/http/daemon.ts'],
    format: 'esm',
    outfile: 'dist/http/daemon.js',
    plugins: [moduleDirPlugin(ESM_MODULE_DIR_IMPL)],
  },
  // ② HTTP —— 客户端 SDK（★ browser 平台：禁止 Node 内建模块）
  {
    ...shared,
    entryPoints: ['src/expose/http/client.ts'],
    format: 'esm',
    outfile: 'dist/http/client.js',
    platform: 'browser',
    target: ['es2022', 'chrome100', 'firefox100', 'safari15'],
    plugins: [moduleDirPlugin(ESM_MODULE_DIR_IMPL)],
  },
  // ② HTTP —— 协议契约（只有类型，零运行时）
  {
    ...shared,
    entryPoints: ['src/expose/http/contract.ts'],
    format: 'esm',
    outfile: 'dist/http/contract.js',
    platform: 'browser',
    target: ['es2022', 'chrome100', 'firefox100', 'safari15'],
    plugins: [moduleDirPlugin(ESM_MODULE_DIR_IMPL)],
  },
  // ③ MCP
  {
    ...shared,
    entryPoints: ['src/expose/mcp/index.ts'],
    format: 'esm',
    outfile: 'dist/mcp/index.js',
    plugins: [moduleDirPlugin(ESM_MODULE_DIR_IMPL)],
  },
  // CLI
  {
    ...shared,
    entryPoints: ['src/expose/cli/index.ts'],
    format: 'esm',
    outfile: 'dist/cli/index.js',
    banner: { js: '#!/usr/bin/env node' },
    plugins: [moduleDirPlugin(ESM_MODULE_DIR_IMPL)],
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
  // ★★★ v32：**用 `fileURLToPath`** —— 不要用 `.pathname` ★★★
  //
  //   ★ 为什么：
  //     `new URL(import.meta.url).pathname` 在 **Windows** 上返回
  //     `/D:/codes/...`（带前导斜杠）——
  //     靠 `.replace(/^\//, '')` 硬掰。
  //     ★ 那个 replace 是**手写**的，漏了就会拼出错误路径。
  //     `fileURLToPath` 直接给**原生路径**，不用手动修。
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, 'node_modules', 'typescript', 'bin', 'tsc'),
    path.join(here, '..', 'node_modules', 'typescript', 'bin', 'tsc'),
    path.join(here, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'),
  ];
  return candidates.find((c) => existsSync(c));
}
