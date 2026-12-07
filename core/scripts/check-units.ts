/**
 * ★ 抽查指定单元的最终角色。
 *
 * 用法：npx tsx scripts/check-units.ts <workspaceRoot> <fqn关键词...>
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.argv[2] ?? '../demo-workspace';
const keys = process.argv.slice(3);

const cfg = JSON.parse(await readFile(path.join(root, 'codial', 'workspace.json'), 'utf8'));
const { scanWorkspace } = await import('../src/kernel/scan/index.js');
const facts = await scanWorkspace(root, cfg);

console.log(`扫描完成：${facts.units.length} units\n`);

if (!keys.length) {
  console.log('（未指定关键词 —— 列出所有 java Service / Python repo）');
}

for (const u of facts.units) {
  if (keys.length && !keys.some((k) => u.fqn.includes(k))) continue;
  const r = u.role;
  console.log(
    `${r.layer?.padEnd(11)} ${(r.foundationKind ?? r.supportKind ?? r.category).padEnd(10)} ` +
      `${(r.roleSource ?? '-').padEnd(6)} ${u.fqn}`,
  );
  if (u.resourceUse) {
    console.log(
      `             ↳ resourceUse: direct=${u.resourceUse.direct ?? '-'} held=${u.resourceUse.held ?? '-'}`,
    );
  }
  if (u.extraFiles?.length) console.log(`             ↳ extraFiles: ${u.extraFiles.join(', ')}`);
}
