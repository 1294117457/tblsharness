import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * ★★★ v32：**当前模块所在目录** —— ESM / CJS 都能用。
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 为什么要专门写这个
 * ══════════════════════════════════════════════════════════════
 *
 *   常见写法 `path.dirname(fileURLToPath(import.meta.url))`
 *   在 **CJS 产物**里会炸 ❌
 *
 *   原因：esbuild 把 CJS 里的 `import.meta` 编成 `import_meta = {}` ——
 *   `import_meta.url` 是 `undefined`，
 *   `fileURLToPath(undefined)` 直接抛错。
 *
 *   ★ 而且本仓库**确实**会产出 CJS 产物：
 *     `core/build.mjs` 里的 `dist/index.cjs` ——
 *     它把 CLI（`src/expose/cli/index.ts`）和 serve 都打进去了。
 *   ★ 实测：CJS 产物跑 `codial dev` → `[codial] 错误：Invalid URL` ❌
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 怎么解决 —— **构建期把整个模块换掉**
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 关键洞察：
 *     「我的模块目录在哪」**编译期就知道** ——
 *     ESM 知道自己的 `import.meta.url`，
 *     CJS 知道自己的 `__dirname`。
 *
 *   ★ 所以不在运行时判断，也不用 `define` 塞表达式
 *     （esbuild 的 `define` 只接受**标识符或字面量**，
 *       塞不了 `dirname(fileURLToPath(import.meta.url))` 这种表达式 ❌）。
 *
 *   ★ 改用 esbuild 的 **`alias`** ——
 *     把 `moduleDir.js` 这个 import **整个替换掉**：
 *       · CJS 构建 → 别名指向 `moduleDir.cjs.ts`（用 `__dirname`）
 *       · ESM 构建 → 别名指向 `moduleDir.esm.ts`（用 `import.meta.url`）
 *
 *   ★ 好处：
 *     ① **CJS 产物里完全不出现 `import.meta`** → esbuild 不再报警告 ✅
 *     ② 运行时**零判断**
 *     ③ 每个产物用**最原生**的写法取路径
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 本文件（`moduleDir.ts`）是**哪个**版本？
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 它是**开发态**的版本 ——
 *     tsx / vitest 直接跑 `.ts` 源码，**不经过** esbuild，
 *     所以没有 alias 生效，用的就是这个文件。
 *
 *   ★ 开发态一定是 ESM（tsx / vitest 都跑 ESM）——
 *     所以这里用 `import.meta.url` 是安全的 ✅
 *
 *   ★ 构建产物里**永远不会**出现这个文件 ——
 *     ESM 产物被 alias 换成 `moduleDir.esm.ts`，
 *     CJS 产物被 alias 换成 `moduleDir.cjs.ts`。
 */

/** ESM —— 用 `import.meta.url`。 */
export function moduleDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}
