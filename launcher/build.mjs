import * as esbuild from 'esbuild';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * 构建 @dustporridge/codial-launcher —— 启动器。
 *
 *   - dist/index.js   库入口（registry / supervisor）
 *   - dist/cli.js     可执行 CLI（bin: codial）
 *
 * ★ 启动器**不依赖内核** —— 它只是「起内核进程 + 起客户端进程」的编排者。
 */
const watch = process.argv.includes('--watch');
const production = process.env.NODE_ENV === 'production';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/** @type {import('esbuild').BuildOptions} */
const shared = {
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'esm',
  sourcemap: !production,
  minify: production,
  logLevel: watch ? 'warning' : 'info',
  external: ['node:*'],
};

const builds = [
  { ...shared, entryPoints: ['src/index.ts'], outfile: 'dist/index.js' },
  {
    ...shared,
    entryPoints: ['src/cli.ts'],
    outfile: 'dist/cli.js',
    banner: { js: '#!/usr/bin/env node' },
  },
];

if (watch) {
  for (const options of builds) {
    const ctx = await esbuild.context(options);
    await ctx.wait();
    await ctx.watch();
  }
  console.log(`[watch] ${pkg.name} ${pkg.version} 构建中…`);
} else {
  for (const options of builds) {
    await esbuild.build(options);
  }
  // 生成 .d.ts
  // ★ npm workspaces 把依赖提升到仓库根 —— 不能假设
  //   `../node_modules/typescript` 存在，从脚本自身位置往上找。
  const tscBin = resolveTscBin();
  if (!tscBin) {
    console.warn('[build] 找不到 tsc（typescript 未安装）—— 跳过类型声明生成');
  } else {
    const result = spawnSync(
      process.execPath,
      [tscBin, '--emitDeclarationOnly', '--declaration', '--outDir', 'dist', '-p', '.'],
      { stdio: 'inherit', cwd: new URL('.', import.meta.url) },
    );
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
  console.log(`[build] ${pkg.name} ${pkg.version} → dist/`);
}

/** 找 tsc 可执行文件（从脚本位置往上找，兼容 workspaces 提升依赖）。 */
function resolveTscBin() {
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\//, ''));
  const candidates = [
    path.join(here, 'node_modules', 'typescript', 'bin', 'tsc'),
    path.join(here, '..', 'node_modules', 'typescript', 'bin', 'tsc'),
    path.join(here, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'),
  ];
  return candidates.find((c) => existsSync(c));
}
