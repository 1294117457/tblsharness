import path from 'node:path';

/**
 * ★★★ v32：**当前模块所在目录** —— CJS 版。
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 为什么单独一个文件
 * ══════════════════════════════════════════════════════════════
 *
 *   CJS 产物里**不能出现 `import.meta`** ——
 *   esbuild 把它编成 `import_meta = {}`，
 *   既会报警告，运行时也是空值 ❌
 *
 *   ★ 所以：**构建期**用 esbuild 的 `alias` 把 `moduleDir.js`
 *     整个换成本文件（CJS 构建）/ `moduleDir.esm.ts`（ESM 构建）。
 *
 *   ★ CJS 里 `__dirname` 是**原生就有**的（Windows 也对）——
 *     不用做任何转换。
 */
export function moduleDir(): string {
  return path.dirname(__dirname);
}
