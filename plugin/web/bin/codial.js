#!/usr/bin/env node
/**
 * codial —— 命令行入口（npm 包 @dustporridge/codial）。
 *
 * ★ 这个包是「内核 + Web 客户端」的完整产物：
 *   bin/codal.js  →  dist/core/cli/index.js  （内核 CLI）
 *   dist/web/                                （Web 界面）
 *
 * ★ 为什么用转发而不是直接调内核 API：
 *   内核 CLI 已经有完整的子命令（scan / context / serve / mcp / workspace …），
 *   转发能原样保留它们的全部行为；直接调 API 就得把每个子命令重写一遍。
 *
 * ★ 内核 CLI 不知道 Web 的存在 —— 它只认 `--static <dir>`。
 *   静态目录是**这里**注入的，所以内核保持纯粹（不依赖任何客户端）。
 *
 * ★ `--static` 注入规则：
 *   - 用户没显式给 --static / --no-static，且命令是 serve → 注入本包的 dist/web
 *   - 用户显式给了 → 尊重用户的（调试时可以指向别的产物）
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..');

/** 内核 CLI 的绝对路径。 */
const coreCli = path.join(pkgRoot, 'dist', 'core', 'cli', 'index.js');

/** 本包自带的 Web 静态产物。 */
const webDir = path.join(pkgRoot, 'dist', 'web');

const args = process.argv.slice(2);

/** 用户的第一个非 flag 参数（子命令）。 */
function firstCommand(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('-')) {
      // 带值的 flag 要跳过它的值
      if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) i++;
      continue;
    }
    return a;
  }
  return undefined;
}

function hasFlag(argv, flag) {
  return argv.includes(flag);
}

if (!existsSync(coreCli)) {
  console.error(
    `[codial] 找不到内核 CLI：${coreCli}\n` +
      `           这个包可能没构建完整 —— 试试 npm i -g @dustporridge/codial 重新安装。`,
  );
  process.exit(1);
}

const command = firstCommand(args);
const wantsServe = command === 'serve' || command === undefined;
const hasStatic = hasFlag(args, '--static');
const noStatic = hasFlag(args, '--no-static');

const finalArgs = [...args];
if (wantsServe && !hasStatic && !noStatic && existsSync(webDir)) {
  finalArgs.push('--static', webDir);
}

const child = spawn(process.execPath, [coreCli, ...finalArgs], {
  stdio: 'inherit',
  env: process.env,
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.exit(1);
  }
  process.exit(code ?? 0);
});

child.on('error', (err) => {
  console.error(`[codial] 启动内核失败：${err.message}`);
  process.exit(1);
});
