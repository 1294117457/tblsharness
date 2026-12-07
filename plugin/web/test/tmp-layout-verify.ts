// 临时校验脚本：复刻 RelationCanvas.layoutCanvas 的布局规则，
// 用真实 relations API 数据验证「三层等距」+「数据体在上 / 支撑层在下」。
import { layoutCanvas } from '../src/components/RelationCanvas';

const BASE = process.env.ECP_BASE ?? 'http://127.0.0.1:3780';

const centers = [
  'backend:java:AgentChatController#conversations',
  'backend:java:AgentChatController#chat',
  'backend:java:PoolController',
  'backend:java:QuantConfigService',
  'backend:java:AuthController',
  'backend:java:CollectController',
  'backend:java:AgentConversationService',
  'backend:java:StockController',
  'backend:java:QuantBoardController',
  'backend:java:DataBoardController',
];

let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.log(`  FAIL ${msg}`);
};
const ok = (msg: string) => console.log(`  ok   ${msg}`);

/** 复刻 RelationPanel.canvasLayerOf。 */
const canvasLayerOf = (n: any): string => {
  if (n.layer) return n.layer;
  if (n.kind === 'table') return 'table';
  if (n.role?.category === 'support') return 'support';
  if (n.role?.category === 'unclassified') return 'unclassified';
  return 'data';
};

for (const center of centers) {
  console.log(`\n=== ${center} ===`);
  // ★ 方法中心用 dense（方法框 + 全挂载），类中心用 full（类框 + 全挂载）
  const detail = center.includes('#') ? 'dense' : 'full';
  const url = `${BASE}/api/relations/${encodeURIComponent(center)}?density=full&detail=${detail}`;
  let v: any;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      console.log(`  (skip, HTTP ${res.status})`);
      continue;
    }
    v = await res.json();
  } catch {
    console.log('  (skip, fetch failed)');
    continue;
  }
  if (!v?.nodes?.length) {
    console.log('  (skip, empty)');
    continue;
  }

  const nodes = v.nodes.map((n: any) => ({
    id: n.id,
    label: n.title ?? n.id,
    layer: canvasLayerOf(n),
    kind: (n.kind === 'entry' ? 'entry' : n.kind === 'table' ? 'table' : 'unit') as
      | 'entry'
      | 'unit'
      | 'table',
    methods: n.method
      ? [{ id: n.method.id, name: n.method.name, active: true }]
      : [],
    fields: n.fields ?? [],
  }));

  const mounts = (v.mounts ?? []).map((m: any) => ({
    unitId: m.unitId,
    domain: m.domain,
    host: m.host,
    from: m.from,
    to: m.to,
    kind: m.kind,
  }));

  const edges = (v.edges ?? []).map((e: any) => ({
    from: e.from,
    to: e.to,
    kind: e.kind ?? 'call',
  }));

  for (const direction of ['horizontal', 'vertical'] as const) {
    const data = layoutCanvas(nodes, edges, direction, mounts as any);
    const along = (b: any) => (direction === 'horizontal' ? b.x : b.y);

    // 主干三层 —— 按**视觉位置**排序
    const trunkByLayer = new Map<string, number[]>();
    for (const b of data.nodes) {
      if (!['entry', 'function', 'foundation'].includes(b.layer)) continue;
      const arr = trunkByLayer.get(b.layer) ?? [];
      arr.push(along(b));
      trunkByLayer.set(b.layer, arr);
    }
    const trunks = [...trunkByLayer.keys()].sort((a, b) => {
      const am = Math.min(...trunkByLayer.get(a)!);
      const bm = Math.min(...trunkByLayer.get(b)!);
      return am - bm;
    });
    console.log(` [${direction}] 主干层顺序: ${trunks.join(' -> ') || '(none)'}`);

    // ① 三层等距
    if (trunks.length >= 2) {
      const gaps: number[] = [];
      for (let i = 1; i < trunks.length; i++) {
        const prev = Math.max(...trunkByLayer.get(trunks[i - 1])!);
        const cur = Math.min(...trunkByLayer.get(trunks[i])!);
        gaps.push(cur - prev);
      }
      const uniform = gaps.every((g) => Math.abs(g - gaps[0]) < 0.5);
      const gapTxt = gaps.map((g) => g.toFixed(0)).join(' / ');
      if (uniform) ok(`[${direction}] 层间距一致: ${gapTxt}`);
      else fail(`[${direction}] 层间距不一致: ${gapTxt}`);
    }

    // ② 数据体在上 / 支撑层在下
    const trunkPositions = trunks.flatMap((l) => trunkByLayer.get(l)!);
    if (trunkPositions.length) {
      // ★ 主干的**实际范围**（含节点高度）
      let trunkMin = Infinity;
      let trunkMax = -Infinity;
      for (const b of data.nodes) {
        if (!['entry', 'function', 'foundation'].includes(b.layer)) continue;
        const start = direction === 'horizontal' ? b.y : b.x;
        const size = direction === 'horizontal' ? b.h : b.w;
        trunkMin = Math.min(trunkMin, start);
        trunkMax = Math.max(trunkMax, start + size);
      }
      let bad = 0;
      for (const b of data.nodes) {
        if (b.layer !== 'data') continue;
        const above =
          direction === 'horizontal'
            ? b.y + b.h <= trunkMin + 1
            : b.x + b.w <= trunkMin + 1;
        if (!above) {
          bad++;
          fail(
            `[${direction}] 数据体 ${b.id} 未在主干上方 (x=${b.x} y=${b.y} h=${b.h} trunkMin=${trunkMin})`,
          );
        }
      }
      for (const b of data.nodes) {
        if (b.layer !== 'support') continue;
        const below =
          direction === 'horizontal'
            ? b.y >= trunkMax - 1
            : b.x >= trunkMax - 1;
        if (!below) {
          bad++;
          fail(
            `[${direction}] 支撑层 ${b.id} 未在主干下方 (x=${b.x} y=${b.y} trunkMax=${trunkMax})`,
          );
        }
      }
      const dataCount = data.nodes.filter((b) => b.layer === 'data').length;
      const supCount = data.nodes.filter((b) => b.layer === 'support').length;
      const unclsCount = data.nodes.filter((b) => b.layer === 'unclassified').length;
      if (!bad) {
        ok(
          `[${direction}] 数据体 ${dataCount} / 支撑层 ${supCount} / 未分类 ${unclsCount} 已按上-下横切摆开`,
        );
      }
    }
  }
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURES`}`);
process.exit(failures === 0 ? 0 : 1);
