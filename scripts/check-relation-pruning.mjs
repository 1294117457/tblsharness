/**
 * ★ 端到端验证：选一个入口，看主干裁剪前后的差异。
 *
 *   对比两个 API 调用：
 *     /api/relations/<entry>?density=standard              → 默认（裁掉旁挂依赖）
 *     /api/relations/<entry>?density=standard&injected=1   → 全量
 */
const BASE = process.argv[2] ?? 'http://127.0.0.1:3802';

/** 找一个有链路的入口。 */
async function findEntry() {
  const res = await fetch(`${BASE}/api/entries`);
  const body = await res.json();
  const list = Array.isArray(body) ? body : (body.entries ?? body.items ?? []);
  return list.find((e) => e.id) ?? null;
}

/** 试几个可能的路径。 */
async function tryPaths(paths) {
  for (const p of paths) {
    try {
      const res = await fetch(`${BASE}${p}`);
      if (res.ok) {
        const body = await res.json();
        if (body && (body.nodes || body.entries)) return { path: p, body };
      }
    } catch {
      /* 试下一个 */
    }
  }
  return null;
}

const found = await tryPaths(['/api/entries', '/api/units', '/api/relations']);
if (!found) {
  console.log('找不到入口列表 API —— 换个方式');
  process.exit(1);
}
console.log('列表来源:', found.path);

const list = Array.isArray(found.body)
  ? found.body
  : (found.body.entries ?? found.body.items ?? found.body.units ?? []);
console.log('条目数:', list.length);
console.log('样本:', JSON.stringify(list.slice(0, 3), null, 2));

// 取一个 entry 类型的 id（入口的 kind 是 'http'）
const entry = list.find(
  (e) => e.kind === 'http' || e.kind === 'entry' || String(e.id).includes(':http:'),
);
if (!entry) {
  console.log('没有 entry');
  process.exit(1);
}

const centerId = String(entry.id).startsWith('entry:') ? entry.id : `entry:${entry.id}`;
console.log('\n═══ 中心:', centerId, '===');

const pruned = await (await fetch(`${BASE}/api/relations/${encodeURIComponent(centerId)}?density=standard`)).json();
const full = await (await fetch(`${BASE}/api/relations/${encodeURIComponent(centerId)}?density=standard&injected=1`)).json();

const brief = (v) => ({
  nodes: v.nodes?.length ?? 0,
  edges: v.edges?.length ?? 0,
  byTrunk: (v.nodes ?? []).reduce((acc, n) => {
    const k = n.trunk ?? '(none)';
    acc[k] = (acc[k] ?? 0) + 1;
    return acc;
  }, {}),
});

console.log('\n默认（裁剪后）:', JSON.stringify(brief(pruned), null, 2));
console.log('\nshowInjected（全量）:', JSON.stringify(brief(full), null, 2));

const prunedIds = new Set((pruned.nodes ?? []).map((n) => n.id));
const extra = (full.nodes ?? []).filter((n) => !prunedIds.has(n.id));
console.log('\n═══ 被裁掉的旁挂依赖 ═══');
for (const n of extra) {
  console.log(`  [${n.trunk ?? '?'}] ${n.layer ?? '-'} ${n.label}`);
}

console.log('\n═══ 保留的节点明细 ═══');
for (const n of pruned.nodes ?? []) {
  console.log(
    `  [${(n.trunk ?? 'none').padEnd(8)}] ${(n.layer ?? '-').padEnd(11)} ${n.label}` +
      `${n.method ? `  #${n.method.name}` : ''}`,
  );
}

console.log('\n═══ 完整性检查 ═══');
const nodeIds = new Set((pruned.nodes ?? []).map((n) => n.id));
const dangling = (pruned.edges ?? []).filter((e) => !nodeIds.has(e.from) || !nodeIds.has(e.to));
console.log('悬空的边:', dangling.length);
if (dangling.length) console.log(JSON.stringify(dangling, null, 2));
const layers = [...new Set((pruned.nodes ?? []).map((n) => n.layer))];
console.log('覆盖的层:', layers.join(', '));

