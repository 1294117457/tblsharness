/**
 * ★ 验证角色分层修正效果。
 *
 *   检查三件事：
 *     ① Mapper 是否都在基础层
 *     ② Service 是否都在功能层
 *     ③ 同 id 单元是否已去重
 *
 * 用法：npx tsx scripts/verify-roles.ts <workspaceRoot>
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.argv[2] ?? '../demo-workspace';

const cfgPath = path.join(root, 'codial', 'workspace.json');
const cfg = JSON.parse(await readFile(cfgPath, 'utf8'));

console.log('工作区：', root);
console.log('projects:', (cfg.projects ?? []).map((p: { id: string }) => p.id).join(', '));
console.log('');

// ── 直接调用扫描 API ──
const { scanWorkspace } = await import('../src/kernel/scan/index.js');

const facts = await scanWorkspace(root, cfg);
const units = facts.units;

// ── ① 去重检查 ──
const idCount = new Map<string, number>();
for (const u of units) idCount.set(u.id, (idCount.get(u.id) ?? 0) + 1);
const dups = [...idCount.entries()].filter(([, n]) => n > 1);
console.log(`=== ① 重复 id ===`);
console.log(dups.length ? `❌ 仍有 ${dups.length} 个重复：` : '✅ 无重复');
for (const [id, n] of dups.slice(0, 10)) console.log(`   ${id} × ${n}`);
console.log('');

// ── ② 层分布 ──
console.log(`=== ② 层分布（${units.length} units）===`);
const dist = new Map<string, number>();
for (const u of units) {
  const key = `${u.role.category}/${u.role.layer ?? '(none)'}`;
  dist.set(key, (dist.get(key) ?? 0) + 1);
}
for (const [k, n] of [...dist.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`   ${k.padEnd(28)} ${n}`);
}
console.log('');

// ── ③ Mapper 检查 ──
console.log(`=== ③ Mapper / Repository 分层 ===`);
const mappers = units.filter(
  (u) => u.kind === 'repository' || /(Repository|Mapper|Dao)$/i.test(u.fqn.split('.').pop() ?? ''),
);
const badMappers = mappers.filter((u) => u.role.layer !== 'foundation');
console.log(`   Mapper 总数: ${mappers.length}`);
console.log(
  badMappers.length
    ? `   ❌ ${badMappers.length} 个不在基础层：`
    : `   ✅ 全部在基础层`,
);
for (const u of badMappers.slice(0, 20)) {
  console.log(`      ${u.fqn}  → ${u.role.layer} (${u.role.roleSource})`);
}
console.log('');

// ── ④ Service 检查 ──
console.log(`=== ④ Service / Manager 分层 ===`);
const services = units.filter(
  (u) => u.kind === 'service' || /(Service|Manager|Runtime|Engine)$/i.test(u.fqn.split('.').pop() ?? ''),
);
const badServices = services.filter((u) => u.role.layer !== 'function');
console.log(`   Service 总数: ${services.length}`);
console.log(
  badServices.length ? `   ⚠ ${badServices.length} 个不在功能层：` : `   ✅ 全部在功能层`,
);
for (const u of badServices.slice(0, 20)) {
  console.log(
    `      ${u.fqn}  → ${u.role.layer ?? u.role.category}/${u.role.foundationKind ?? '-'} (${u.role.roleSource})`,
  );
}
console.log('');

// ── ⑤ 基础层明细 ──
console.log(`=== ⑤ 基础层构成 ===`);
const founds = units.filter((u) => u.role.layer === 'foundation');
const byKind = new Map<string, number>();
for (const u of founds) {
  const k = u.role.foundationKind ?? '(none)';
  byKind.set(k, (byKind.get(k) ?? 0) + 1);
}
for (const [k, n] of [...byKind.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`   ${k.padEnd(12)} ${n}`);
}
console.log('');
console.log('--- 基础层单元清单（java/py） ---');
for (const u of founds.filter((u) => u.stack !== 'vue' && u.stack !== 'react')) {
  console.log(
    `   [${u.role.foundationKind ?? '-'}] ${u.fqn}  (${u.role.roleSource})  res=${u.resourceUse?.direct ?? '-'}`,
  );
}
