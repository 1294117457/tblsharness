/**
 * ★ 分类质量验证脚本 —— 对真实工程跑一遍扫描，输出分层分布。
 *
 * 用法：npx tsx scripts/verify-classification.ts <工程路径>
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pythonAdapter } from '../src/kernel/scan/python.js';
import { vueAdapter } from '../src/kernel/scan/vue.js';
import { reactAdapter } from '../src/kernel/scan/react.js';
import { javaAdapter } from '../src/kernel/scan/java.js';
import type { CodeUnit } from '../src/kernel/ir/index.js';

const root = process.argv[2] ?? '.';
const adapters = [pythonAdapter, javaAdapter, vueAdapter, reactAdapter];

/**
 * ★ 选适配器 —— 按「内容特征」而非「谁先匹配」。
 *
 * ★ 因为 Vue 的 `matches` 覆盖所有 `.ts`，
 *   若按数组顺序取第一个，React 的 `.ts` 会被 Vue 抢走。
 */
function pickAdapter(rel: string, source: string): (typeof adapters)[number] | undefined {
  // ★ JSX / React 特征 —— 最强信号
  if (rel.endsWith('.tsx') || rel.endsWith('.jsx')) return reactAdapter;
  if (/\bfrom\s+['"]react(-dom)?['"]/.test(source)) return reactAdapter;
  if (/\buse(State|Effect|Memo|Callback|Ref|Context)\s*\(/.test(source)) return reactAdapter;
  if (/<\/[A-Z]\w*>/.test(source)) return reactAdapter;

  // ★ Vue 特征
  if (rel.endsWith('.vue')) return vueAdapter;
  if (/<template[\s>]/.test(source)) return vueAdapter;
  if (/\bdefineComponent\s*\(/.test(source)) return vueAdapter;
  if (/\bfrom\s+['"]vue['"]/.test(source)) return vueAdapter;

  // ★ 其余按扩展名（并用 adapter 自己的 matches 过滤）
  if (rel.endsWith('.py') && pythonAdapter.matches(rel)) return pythonAdapter;
  if (rel.endsWith('.java') && javaAdapter.matches(rel)) return javaAdapter;
  if (rel.endsWith('.ts')) {
    // ★ Next.js App Router → React
    if (/(^|\/)app\/.*\/(route|page)\.(tsx?|jsx?)$/.test(rel)) return reactAdapter;
    if (vueAdapter.matches(rel)) return vueAdapter;
  }
  return undefined;
}

const units: CodeUnit[] = [];

async function walk(dir: string): Promise<void> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '__pycache__') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      await walk(full);
      continue;
    }
    const rel = path.relative(root, full).replace(/\\/g, '/');
    try {
      const source = await fs.readFile(full, 'utf8');
      const adapter = pickAdapter(rel, source);
      if (!adapter) continue;
      units.push(
        ...adapter.scan(rel, source, {
          projectId: 'p',
          root,
          file: rel,
          modulePaths: [],
        }),
      );
    } catch {
      // ignore
    }
  }
}

await walk(root);

// ── 分层分布 ──
const byLayer = new Map<string, number>();
for (const u of units) {
  const key = u.role.layer ?? `data:${u.role.category}`;
  byLayer.set(key, (byLayer.get(key) ?? 0) + 1);
}
console.log('=== 分层分布 ===');
for (const [k, v] of [...byLayer.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`${k.padEnd(20)} ${v}`);
}

console.log('\n=== 基础层细分 ===');
const byKind = new Map<string, number>();
for (const u of units) {
  if (u.role.layer !== 'foundation') continue;
  const k = u.role.foundationKind ?? '?';
  byKind.set(k, (byKind.get(k) ?? 0) + 1);
}
for (const [k, v] of [...byKind.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`${k.padEnd(20)} ${v}`);
}

console.log('\n=== 角色来源分布 ===');
const bySource = new Map<string, number>();
for (const u of units) {
  const k = u.role.roleSource ?? '(none)';
  bySource.set(k, (bySource.get(k) ?? 0) + 1);
}
for (const [k, v] of [...bySource.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`${k.padEnd(20)} ${v}`);
}

console.log('\n=== 抽样（每个层 8 个）===');
for (const layer of ['entry', 'function', 'foundation']) {
  console.log(`\n--- ${layer} ---`);
  units
    .filter((u) => u.role.layer === layer)
    .slice(0, 8)
    .forEach((u) => {
      const src = u.role.roleSource ?? '-';
      const res = u.resourceUse
        ? ` [${u.resourceUse.direct ? `直接:${u.resourceUse.direct}` : ''}${u.resourceUse.held ? ` 持有:${u.resourceUse.held}` : ''}]`
        : '';
      console.log(`  (${src}) ${u.file}${res}`);
    });
}

console.log('\n=== 全部 function 层（按路径排序，用于人工审计）===');
units
  .filter((u) => u.role.layer === 'function')
  .map((u) => u.file)
  .sort()
  .forEach((f) => console.log(`  ${f}`));

console.log('\n=== 全部 foundation 层 ===');
units
  .filter((u) => u.role.layer === 'foundation')
  .map((u) => `${u.file} [${u.role.foundationKind}]`)
  .sort()
  .forEach((f) => console.log(`  ${f}`));

console.log('\n=== 未定层（待 refineRoles）===');
units
  .filter((u) => !u.role.layer)
  .map((u) => u.file)
  .sort()
  .forEach((f) => console.log(`  ${f}`));

console.log('\n=== 纯逻辑 / core 层单元 ===');
units
  .filter((u) => /(^|\/)(core|domain|model|models)\//.test(u.file))
  .slice(0, 15)
  .forEach((u) => {
    console.log(
      `  ${u.role.layer ?? u.role.category}(${u.role.roleSource ?? '-'}) ${u.file}` +
        (u.resourceUse?.ioImports?.length ? ` <- IO: ${u.resourceUse.ioImports.join(',')}` : ''),
    );
  });
