/**
 * ★★★ v24 验证脚本 —— 读**扫描产物** facts.json，检查分类是否正确。
 *
 *   用法：node scripts/verify-v24-classification.mjs <workspaceRoot>
 *
 *   它会打印：
 *     · 判成 foundation 的「Service 类」清单（修复前这些是误判）
 *     · Mapper 有没有被带偏（不该变成 function）
 *     · 若干 Service 的 role / methodRoles / roleSummary
 *     · 分层分布
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const workspaceRoot = resolve(process.argv[2] ?? process.cwd());

const factsPath = join(workspaceRoot, 'codial', 'facts.json');
if (!existsSync(factsPath)) {
  console.error(`✗ 找不到 ${factsPath}`);
  console.error('  先跑一次扫描：npm run scan -- --root <workspaceRoot>');
  process.exit(1);
}

const facts = JSON.parse(readFileSync(factsPath, 'utf8'));
const units = facts.units ?? [];

console.log(`▶ facts：${factsPath}`);
console.log(`▶ 单元数：${units.length}\n`);

// ══════════════════════════════════════════════════════════
// ① Service 类却被判成 foundation —— 修复前的主要受害者
// ══════════════════════════════════════════════════════════
const misjudged = units.filter(
  (u) => /Service$/.test(u.fqn ?? '') && u.role?.layer === 'foundation',
);

console.log('═'.repeat(72));
console.log(`① Service 类被判成 foundation 的：${misjudged.length} 个`);
console.log('═'.repeat(72));
for (const u of misjudged) {
  console.log(`  ✗ ${u.fqn}`);
  console.log(`      role = ${u.role.layer}/${u.role.foundationKind ?? '-'} (${u.role.roleSource})`);
  console.log(`      summary = ${u.roleSummary?.dominant ?? '-'} — ${u.roleSummary?.reason ?? '-'}`);
}

// ══════════════════════════════════════════════════════════
// ② 反向检查：Mapper 有没有被带偏
// ══════════════════════════════════════════════════════════
const mapperWrong = units.filter(
  (u) => /Mapper$|Repository$/.test(u.fqn ?? '') && u.role?.layer !== 'foundation',
);
console.log('\n' + '═'.repeat(72));
console.log(`② Mapper/Repository 被判成非 foundation 的：${mapperWrong.length} 个`);
console.log('═'.repeat(72));
for (const u of mapperWrong) {
  console.log(`  ✗ ${u.fqn} → ${u.role.layer}/${u.role.foundationKind ?? '-'} (${u.role.roleSource})`);
}

// ══════════════════════════════════════════════════════════
// ③ Controller 有没有被带偏
// ══════════════════════════════════════════════════════════
const ctrlWrong = units.filter(
  (u) => /Controller$/.test(u.fqn ?? '') && u.role?.layer !== 'entry',
);
console.log('\n' + '═'.repeat(72));
console.log(`③ Controller 被判成非 entry 的：${ctrlWrong.length} 个`);
console.log('═'.repeat(72));
for (const u of ctrlWrong) {
  console.log(`  ✗ ${u.fqn} → ${u.role.layer} (${u.role.roleSource})`);
}

// ══════════════════════════════════════════════════════════
// ④ Service 方法级分类抽查
// ══════════════════════════════════════════════════════════
console.log('\n' + '═'.repeat(72));
console.log('④ Service 方法级分类抽查');
console.log('═'.repeat(72));
const services = units.filter((u) => /Service$/.test(u.fqn ?? '') && u.methodRoles);
for (const s of services.slice(0, 14)) {
  console.log(`\n  ${s.fqn}`);
  console.log(`    role = ${s.role.layer}/${s.role.foundationKind ?? '-'} (${s.role.roleSource})`);
  console.log(`    summary = ${s.roleSummary?.dominant ?? '-'} — ${s.roleSummary?.reason ?? '-'}`);
  for (const [name, mr] of Object.entries(s.methodRoles ?? {})) {
    const tag = mr.layer
      ? `${mr.layer}${mr.foundationKind ? '/' + mr.foundationKind : ''}`
      : `support/${mr.supportKind}`;
    console.log(`      · ${name}() → ${tag}  (${mr.roleSource})`);
    for (const e of (mr.evidence ?? []).slice(0, 2)) console.log(`          ${e}`);
  }
}

// ══════════════════════════════════════════════════════════
// ⑤ 分层分布
// ══════════════════════════════════════════════════════════
const dist = {};
for (const u of units) {
  const k = `${u.role?.layer ?? u.role?.category}${u.role?.foundationKind ? '/' + u.role.foundationKind : ''}`;
  dist[k] = (dist[k] ?? 0) + 1;
}
console.log('\n' + '═'.repeat(72));
console.log('⑤ 分层分布');
console.log('═'.repeat(72));
for (const [k, v] of Object.entries(dist).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k.padEnd(26)} ${v}`);
}

// ══════════════════════════════════════════════════════════
// ⑥ 结论
// ══════════════════════════════════════════════════════════
console.log('\n' + '═'.repeat(72));
const ok = misjudged.length === 0 && mapperWrong.length === 0 && ctrlWrong.length === 0;
console.log(ok ? '✔ 全部通过 —— 没有 Service 被误判成基础层' : '✗ 仍有误判');
console.log('═'.repeat(72));
process.exit(ok ? 0 : 1);
