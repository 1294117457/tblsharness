/** 校验已持久化的 facts.json 的分层结果。 */
import { readFile } from 'node:fs/promises';

const path = process.argv[2] ?? '../demo-workspace/codial/facts.json';
const f = JSON.parse(await readFile(path, 'utf8'));
const units: any[] = f.units ?? [];

console.log('file  :', path);
console.log('units :', units.length);

const ids = new Map<string, number>();
for (const u of units) ids.set(u.id, (ids.get(u.id) ?? 0) + 1);
const dups = [...ids.entries()].filter(([, n]) => n > 1);
console.log('重复 id :', dups.length === 0 ? '无' : dups.length + ' 个');
for (const [id, n] of dups.slice(0, 5)) console.log(`   ${id} × ${n}`);

const dist = new Map<string, number>();
for (const u of units) {
  const k = u.role.layer ?? u.role.category;
  dist.set(k, (dist.get(k) ?? 0) + 1);
}
console.log('层分布 :');
for (const [k, n] of [...dist.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`   ${k.padEnd(12)} ${n}`);
}

const mappers = units.filter(
  (u) => u.kind === 'repository' || /(Repository|Mapper|Dao)$/i.test(u.fqn.split('.').pop() ?? ''),
);
const badM = mappers.filter((u) => u.role.layer !== 'foundation');
console.log(`\nMapper/Repository : ${mappers.length} 个，不在基础层 : ${badM.length}`);
for (const u of badM.slice(0, 10)) {
  console.log(`   ${u.fqn} → ${u.role.layer} (${u.role.roleSource})`);
}

const services = units.filter(
  (u) => u.kind === 'service' || /(Service|Manager|Runtime|Engine)$/i.test(u.fqn.split('.').pop() ?? ''),
);
const badS = services.filter((u) => u.role.layer !== 'function');
console.log(`\nService/Manager : ${services.length} 个，不在功能层 : ${badS.length}`);
for (const u of badS.slice(0, 12)) {
  console.log(
    `   ${u.fqn} → ${u.role.layer ?? u.role.category}/${u.role.foundationKind ?? '-'} (${u.role.roleSource})`,
  );
}

const withExtra = units.filter((u) => u.extraFiles?.length);
console.log(`\n合并了 XML 的单元 : ${withExtra.length}`);
for (const u of withExtra.slice(0, 5)) {
  console.log(`   ${u.fqn}  ← ${u.extraFiles.join(', ')}`);
}
