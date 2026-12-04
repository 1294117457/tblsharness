/**
 * ★ 从内核 API 拉链路，检查分层。
 *
 * 用法：npx tsx scripts/check-chain.ts [path片段]
 */
const target = process.argv[2] ?? '/api/auth/login';

const res = await fetch('http://127.0.0.1:3780/api/chains');
const data = (await res.json()) as any;
const chains: any[] = Array.isArray(data) ? data : (data.chains ?? []);

console.log(`链路总数: ${chains.length}`);

const hit = chains.find((c) => (c.path ?? '').includes(target));

if (!hit) {
  console.log(`没找到 ${target}`);
  for (const c of chains.slice(0, 15)) console.log(`  ${c.method} ${c.path}`);
  process.exit(0);
}

const LAYER_LABEL: Record<string, string> = {
  entry: '入口层',
  function: '功能层',
  foundation: '基础层',
};

console.log(`\n=== ${hit.method} ${hit.path} ===`);
console.log('');

for (const layer of ['entry', 'function', 'foundation']) {
  const nodes = (hit.layers ?? []).filter((n: any) => n.layer === layer);
  console.log(`── ${LAYER_LABEL[layer]} (${nodes.length}) ──`);
  for (const n of nodes) {
    const m = n.method ? `   ● ${n.method.name}()` : '';
    const sib = n.siblings?.length ? `   [同文件其它方法 ${n.siblings.length} 个]` : '';
    console.log(`   ${n.label ?? n.unitId}${m}${sib}`);
    console.log(`      ${n.file ?? ''}`);
  }
  console.log('');
}
