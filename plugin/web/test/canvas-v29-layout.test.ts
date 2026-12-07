import { describe, expect, it } from 'vitest';
import { layoutCanvas, type CanvasMount } from '../src/components/RelationCanvas';

/**
 * ★★★ v29：六区分段 + 绝对防重叠。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么测这个
 * ══════════════════════════════════════════════════════════════
 *
 *   用户原话：
 *     「1.当前还是会有存在不同node间重复遮挡的问题，
 *        首先保障任何情况下都不会互相遮挡
 *      2.围绕链条，有左上/下，中上/下，右上/下，
 *        尽量将数据体和支撑层靠近对应的入口、功能、基础层，
 *        不要串在一起」
 *
 *   这两条是**视觉契约** —— 一旦破了，画布就读不出结构：
 *     · 遮挡 → 看不清哪个框是谁
 *     · 串成一长排 → 看不出「这个数据体属于哪一段链路」
 */

// ══════════════════════════════════════════════════════════
// 测试夹具
// ══════════════════════════════════════════════════════════

function trunk(id: string, layer: string): {
  id: string;
  label: string;
  layer: string;
  kind: 'unit';
} {
  return { id, label: id, layer, kind: 'unit' };
}

function mount(id: string, layer: 'data' | 'support'): {
  id: string;
  label: string;
  layer: string;
  kind: 'unit';
} {
  return { id, label: id, layer, kind: 'unit' };
}

/** ★ 两个矩形是否真重叠（有面积交集）。 */
function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return (
    a.x < b.x + b.w &&
    b.x < a.x + a.w &&
    a.y < b.y + b.h &&
    b.y < a.y + a.h
  );
}

/** ★ 找出所有互相遮挡的节点对。 */
function overlappingPairs(
  nodes: { id: string; x: number; y: number; w: number; h: number }[],
): [string, string][] {
  const pairs: [string, string][] = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (rectsOverlap(nodes[i]!, nodes[j]!)) {
        pairs.push([nodes[i]!.id, nodes[j]!.id]);
      }
    }
  }
  return pairs;
}

// ══════════════════════════════════════════════════════════
// ① 绝对防重叠
// ══════════════════════════════════════════════════════════

describe('v29 —— 任何情况下都不互相遮挡', () => {
  it('同一段里挂多个数据体 → 不重叠', () => {
    // ★ 三个数据体都挂在入口段（from/to 都在入口）
    const mounts: CanvasMount[] = [
      { unitId: 'd1', domain: 'data', from: 'e', to: 'e', via: 'x' },
      { unitId: 'd2', domain: 'data', from: 'e', to: 'e', via: 'x' },
      { unitId: 'd3', domain: 'data', from: 'e', to: 'e', via: 'x' },
    ];
    const data = layoutCanvas(
      [trunk('e', 'entry'), trunk('f', 'function'), mount('d1', 'data'), mount('d2', 'data'), mount('d3', 'data')],
      [],
      'horizontal',
      mounts,
    );
    expect(overlappingPairs(data.nodes)).toEqual([]);
  });

  it('段里塞不下 → 叠层而不是重叠', () => {
    // ★ 五个数据体挤在入口段 —— 段宽装不下
    const mounts: CanvasMount[] = Array.from({ length: 5 }, (_, i) => ({
      unitId: `d${i}`,
      domain: 'data' as const,
      from: 'e',
      to: 'e',
      via: 'x',
    }));
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        ...mounts.map((_, i) => mount(`d${i}`, 'data')),
      ],
      [],
      'horizontal',
      mounts,
    );
    expect(overlappingPairs(data.nodes)).toEqual([]);
    // ★ 五个都得在
    expect(data.nodes.length).toBe(7);
  });

  it('支撑层和数据体在上下两行 → 不重叠', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'd1', domain: 'data', from: 'e', to: 'f', via: 'x' },
      { unitId: 's1', domain: 'support', host: 'e', via: 'x' },
      { unitId: 'd2', domain: 'data', from: 'f', to: 'b', via: 'x' },
      { unitId: 's2', domain: 'support', host: 'f', via: 'x' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('d1', 'data'),
        mount('s1', 'support'),
        mount('d2', 'data'),
        mount('s2', 'support'),
      ],
      [],
      'horizontal',
      mounts,
    );
    expect(overlappingPairs(data.nodes)).toEqual([]);
  });

  it('纵向模式同样不重叠', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'd1', domain: 'data', from: 'e', to: 'f', via: 'x' },
      { unitId: 'd2', domain: 'data', from: 'e', to: 'f', via: 'x' },
      { unitId: 'd3', domain: 'data', from: 'f', to: 'b', via: 'x' },
      { unitId: 's1', domain: 'support', host: 'f', via: 'x' },
      { unitId: 's2', domain: 'support', host: 'f', via: 'x' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('d1', 'data'),
        mount('d2', 'data'),
        mount('d3', 'data'),
        mount('s1', 'support'),
        mount('s2', 'support'),
      ],
      [],
      'vertical',
      mounts,
    );
    expect(overlappingPairs(data.nodes)).toEqual([]);
  });

  it('孤儿挂载 + 游离挂载 → 也不重叠', () => {
    // ★ 没有挂载点关系的挂载节点（孤儿）+ 正常挂载
    const mounts: CanvasMount[] = [
      { unitId: 'd1', domain: 'data', from: 'e', to: 'f', via: 'x' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        mount('d1', 'data'),
        mount('orphan', 'data'),
        mount('orphan2', 'support'),
      ],
      [],
      'horizontal',
      mounts,
    );
    expect(overlappingPairs(data.nodes)).toEqual([]);
  });
});

// ══════════════════════════════════════════════════════════
// ② 六区分段 —— 靠近对应的入口 / 功能 / 基础层
// ══════════════════════════════════════════════════════════

describe('v29 —— 数据体/支撑层靠近对应的层', () => {
  it('单一挂载 → 精确对齐宿主节点', () => {
    // ★ 一个数据体挂在功能段 → 应该正对功能层节点
    const mounts: CanvasMount[] = [
      { unitId: 'd1', domain: 'data', from: 'f', to: 'b', via: 'x' },
    ];
    const data = layoutCanvas(
      [trunk('e', 'entry'), trunk('f', 'function'), trunk('b', 'foundation'), mount('d1', 'data')],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const d1 = byId.get('d1')!;
    const f = byId.get('f')!;
    const b = byId.get('b')!;

    // ★ 数据体挂在「功能 → 基础」之间 → 中点应该在功能段附近
    const mid = d1.x + d1.w / 2;
    const fMid = f.x + f.w / 2;
    const bMid = b.x + b.w / 2;
    // ★ 中点不能离功能层太远（应在功能段或靠近它的位置）
    expect(Math.abs(mid - fMid)).toBeLessThan(Math.abs(mid - bMid) + 1);
  });

  it('不同段的挂载 → x 位置分开，不串成一长排', () => {
    // ★ 三个数据体分别挂在不同段
    const mounts: CanvasMount[] = [
      { unitId: 'dEntry', domain: 'data', from: 'e', to: 'e', via: 'x' },
      { unitId: 'dFunc', domain: 'data', from: 'f', to: 'f', via: 'x' },
      { unitId: 'dFound', domain: 'data', from: 'b', to: 'b', via: 'x' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('dEntry', 'data'),
        mount('dFunc', 'data'),
        mount('dFound', 'data'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const xOf = (id: string) => byId.get(id)!.x + byId.get(id)!.w / 2;

    // ★ 三段的挂载 x 必须**递增**（跟着链路走）
    expect(xOf('dEntry')).toBeLessThan(xOf('dFunc'));
    expect(xOf('dFunc')).toBeLessThan(xOf('dFound'));

    // ★ 每个挂载应该更靠近自己那一段的节点
    const e = byId.get('e')!;
    const f = byId.get('f')!;
    const b = byId.get('b')!;
    expect(Math.abs(xOf('dEntry') - (e.x + e.w / 2))).toBeLessThan(
      Math.abs(xOf('dEntry') - (f.x + f.w / 2)),
    );
    expect(Math.abs(xOf('dFunc') - (f.x + f.w / 2))).toBeLessThan(
      Math.abs(xOf('dFunc') - (b.x + b.w / 2)),
    );
    expect(Math.abs(xOf('dFound') - (b.x + b.w / 2))).toBeLessThan(
      Math.abs(xOf('dFound') - (f.x + f.w / 2)),
    );
  });

  it('支撑层和数据体分居主干两侧', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'd1', domain: 'data', from: 'e', to: 'f', via: 'x' },
      { unitId: 's1', domain: 'support', host: 'f', via: 'x' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        mount('d1', 'data'),
        mount('s1', 'support'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const d1 = byId.get('d1')!;
    const s1 = byId.get('s1')!;
    const f = byId.get('f')!;

    // ★ 数据体在主干**上方**（y 更小）
    expect(d1.y + d1.h).toBeLessThanOrEqual(f.y + 1);
    // ★ 支撑层在主干**下方**（y 更大）
    expect(s1.y).toBeGreaterThanOrEqual(f.y + f.h - 1);
  });
});

// ══════════════════════════════════════════════════════════
// ③ 列模型 —— 同宿主的挂载竖着排成一列
// ══════════════════════════════════════════════════════════

describe('v29 —— 列模型（同宿主的挂载排成一列）', () => {
  it('横向模式 → 同宿主的支撑层 x 对齐、y 错开', () => {
    const mounts: CanvasMount[] = [
      { unitId: 's1', domain: 'support', host: 'f', via: 'a' },
      { unitId: 's2', domain: 'support', host: 'f', via: 'b' },
      { unitId: 's3', domain: 'support', host: 'f', via: 'c' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        mount('s1', 'support'),
        mount('s2', 'support'),
        mount('s3', 'support'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const s1 = byId.get('s1')!;
    const s2 = byId.get('s2')!;
    const s3 = byId.get('s3')!;

    // ★ 三个框**同一列**（x 相同）
    expect(s1.x).toBe(s2.x);
    expect(s2.x).toBe(s3.x);
    // ★ 但 y **各不相同**（竖着排开）
    const ys = [s1.y, s2.y, s3.y].sort((a, b) => a - b);
    expect(new Set(ys).size).toBe(3);
    // ★ 互不重叠
    expect(s1.y + s1.h <= s2.y || s2.y + s2.h <= s1.y).toBe(true);
  });

  it('纵向模式 → 同宿主的支撑层 y 对齐、x 错开', () => {
    const mounts: CanvasMount[] = [
      { unitId: 's1', domain: 'support', host: 'f', via: 'a' },
      { unitId: 's2', domain: 'support', host: 'f', via: 'b' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        mount('s1', 'support'),
        mount('s2', 'support'),
      ],
      [],
      'vertical',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const s1 = byId.get('s1')!;
    const s2 = byId.get('s2')!;

    // ★ 纵向模式推进方向是 y → 同一列 = y 相同
    expect(s1.y).toBe(s2.y);
    // ★ 横截面是 x → 错开
    expect(s1.x).not.toBe(s2.x);
  });

  it('不同宿主（不同段）→ 各自一列', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'sEntry', domain: 'support', host: 'e', via: 'a' },
      { unitId: 'sFunc', domain: 'support', host: 'f', via: 'b' },
      { unitId: 'sFound', domain: 'support', host: 'b', via: 'c' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('sEntry', 'support'),
        mount('sFunc', 'support'),
        mount('sFound', 'support'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const xs = ['sEntry', 'sFunc', 'sFound'].map((id) => byId.get(id)!.x);
    // ★ 三列**互不相同**（不串成一长排）
    expect(new Set(xs).size).toBe(3);
  });
});

// ══════════════════════════════════════════════════════════
// ④ 重复挂载记录 → 只画一个框，落在最上游
// ══════════════════════════════════════════════════════════

describe('v29 —— 重复挂载记录去重', () => {
  it('同一数据体有多条挂载记录 → 只画一个框', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'req', domain: 'data', from: 'e', to: 'f', via: 'a' },
      { unitId: 'req', domain: 'data', from: 'f', to: 'b', via: 'b' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('req', 'data'),
      ],
      [],
      'horizontal',
      mounts,
    );
    // ★ 只出现**一次**
    expect(data.nodes.filter((n) => n.id === 'req')).toHaveLength(1);
  });

  it('取最上游的那条（入口优先）', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'req', domain: 'data', from: 'e', to: 'f', via: 'a' },
      { unitId: 'req', domain: 'data', from: 'f', to: 'b', via: 'b' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('req', 'data'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const req = byId.get('req')!;
    const e = byId.get('e')!;
    const f = byId.get('f')!;
    // ★ 靠**入口**更近（数据体从上游流下来）
    expect(Math.abs(req.x - e.x)).toBeLessThan(Math.abs(req.x - f.x));
  });
});
