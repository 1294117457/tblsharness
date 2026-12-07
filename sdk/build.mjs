import * as esbuild from 'esbuild';
import { readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

/**
 * 构建 @dustporridge/codial-sdk —— 客户端 SDK。
 *
 *   - dist/index.js      统一入口（re-export）
 *   - dist/client.js     CodialClient（★ browser 平台，零 Node 依赖）
 *   - dist/contract.js   协议契约（只有类型）
 *
 * ★ 用 platform:'browser' 构建 ——
 *   这是「客户端零 Node 依赖」的硬防线：
 *   一旦有人往客户端里 import fs/path，构建直接失败。
 *
 * ★ 本包**不依赖 @dustporridge/codial-core** —— 客户端不认识内核实现，只认 HTTP 协议。
 */
const watch = process.argv.includes('--watch');
// ★ 发布构建：NODE_ENV=production 或 --prod（压缩 + 不产出 sourcemap）
const production = process.env.NODE_ENV === 'production' || process.argv.includes('--prod');

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/** @type {import('esbuild').BuildOptions} */
const browser = {
  bundle: true,
  platform: 'browser',
  target: ['es2022', 'chrome100', 'firefox100', 'safari15'],
  format: 'esm',
  sourcemap: !production,
  minify: production,
  logLevel: watch ? 'warning' : 'info',
};

const builds = [
  { ...browser, entryPoints: ['src/index.ts'], outfile: 'dist/index.js' },
  { ...browser, entryPoints: ['src/client.ts'], outfile: 'dist/client.js' },
  { ...browser, entryPoints: ['src/contract.ts'], outfile: 'dist/contract.js' },
];

if (watch) {
  for (const options of builds) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
  }
  console.log(`[watch] ${pkg.name} ${pkg.version} 构建中…`);
} else {
  // ★ 生产构建前先清掉 dist/（避免上次开发构建的 .map 混进 npm 包）
  if (production) {
    rmSync(new URL('./dist/', import.meta.url), { recursive: true, force: true });
  }
  for (const options of builds) {
    await esbuild.build(options);
  }
  // 类型声明
  const result = spawnSync(
    process.execPath,
    ['../node_modules/typescript/bin/tsc', '--emitDeclarationOnly', '--declaration', '--outDir', 'dist', '-p', '.'],
    { stdio: 'inherit', cwd: new URL('.', import.meta.url) },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
  console.log(`[build] ${pkg.name} ${pkg.version} → dist/`);
}
