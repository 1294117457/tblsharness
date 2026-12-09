import { describe, expect, it } from 'vitest';
import { layoutCanvas, type CanvasMount } from '../src/components/RelationCanvas';

/**
 * ★★★★ v35：**主干等高居中 + 跨带网格**。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么测这个
 * ══════════════════════════════════════════════════════════════
 *
 *   用户原话：
 *     「当前使用时，如果数据体和支撑层数量少显示效果还好，
 *       如果数量多时，所有数据体自上而下一排，观感很差；
 *       首先入口、功能、基础层应该是固定在中间不动，
 *       然后数据体和支撑层用最合适的排法排开」
 *
 *   三条**视觉契约**：
 *     ① 主干三层**等高居中** —— 固定在中间，不随挂载数量变
 *     ② 挂载**横向铺开** —— 数量多时不是「一根柱子」
 *     ③ 挂载**不重叠** —— 任何两个框都不遮挡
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
  const out: [string, string][] = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i]!;
      const b = nodes[j]!;
      if (rectsOverlap(a, b)) out.push([a.id, b.id]);
    }
  }
  return out;
}

/** ★ 造一批挂在同一宿主上的数据体（模拟「数量多」）。 */
function manyDataMounts(count: number, host = 'f'): CanvasMount[] {
  const out: CanvasMount[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      unitId: `d${i}`,
      domain: 'data',
      from: 'e',
      to: host,
      via: `flow-${i}`,
    });
  }
  return out;
}

// ══════════════════════════════════════════════════════════
// ① 主干三层：等高、居中、固定在中间
// ══════════════════════════════════════════════════════════

describe('v35 —— 主干三层等高居中', () => {
  it('入口/功能/基础三层的 y 区间**完全对齐**', () => {
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
      ],
      [],
      'horizontal',
      [],
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const e = byId.get('e')!;
    const f = byId.get('f')!;
    const b = byId.get('b')!;

    // ★ 三层的**中心线**一致
    const centers = [e.y + e.h / 2, f.y + f.h / 2, b.y + b.h / 2];
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
  });

  it('主干的位置**不随挂载数量变化**', () => {
    const trunkNodes = [
      trunk('e', 'entry'),
      trunk('f', 'function'),
      trunk('b', 'foundation'),
    ];
    const few = layoutCanvas(
      [...trunkNodes, mount('d0', 'data')],
      [],
      'horizontal',
      [{ unitId: 'd0', domain: 'data', from: 'e', to: 'f', via: 'x' }],
    );
    const many = layoutCanvas(
      [
        ...trunkNodes,
        ...Array.from({ length: 20 }, (_, i) => mount(`d${i}`, 'data')),
      ],
      [],
      'horizontal',
      manyDataMounts(20),
    );
    const f1 = few.nodes.find((n) => n.id === 'f')!;
    const f2 = many.nodes.find((n) => n.id === 'f')!;

    // ★ 主干「固定在中间不动」—— 挂载再多也不动 ✅
    expect(f2.x).toBe(f1.x);
    expect(f2.y).toBe(f1.y);
  });

  it('纵向模式 → 三层的 x 区间对齐', () => {
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
      ],
      [],
      'vertical',
      [],
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const e = byId.get('e')!;
    const f = byId.get('f')!;
    const b = byId.get('b')!;

    const centers = [e.x + e.w / 2, f.x + f.w / 2, b.x + b.w / 2];
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
  });
});

// ══════════════════════════════════════════════════════════
// ② 跨带网格：数量多时横向铺开，不是一根柱
// ══════════════════════════════════════════════════════════

describe('v35 —— 跨带网格（数量多时横向铺开）', () => {
  it('20 个数据体 → x 有**多个不同取值**（不是一根柱）', () => {
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        ...Array.from({ length: 20 }, (_, i) => mount(`d${i}`, 'data')),
      ],
      [],
      'horizontal',
      manyDataMounts(20),
    );
    const dataNodes = data.nodes.filter((n) => n.layer === 'data');
    expect(dataNodes).toHaveLength(20);

    // ★ 关键断言：x **不唯一** → 说明是横向铺开而不是竖着一柱 ✅
    const xs = new Set(dataNodes.map((n) => n.x));
    expect(xs.size).toBeGreaterThan(1);

    // ★ 而且铺开的**列数**要够多（不是只多一点点）
    expect(xs.size).toBeGreaterThanOrEqual(4);
  });

  it('20 个数据体 → 全部**互不重叠**', () => {
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        ...Array.from({ length: 20 }, (_, i) => mount(`d${i}`, 'data')),
      ],
      [],
      'horizontal',
      manyDataMounts(20),
    );
    // ★ 任何两个节点（含主干）都不许遮挡 ✅
    expect(overlappingPairs(data.nodes)).toEqual([]);
  });

  it('20 个数据体 + 20 个支撑层 → 全部互不重叠', () => {
    const mounts: CanvasMount[] = [
      ...manyDataMounts(20),
      ...Array.from({ length: 20 }, (_, i) => ({
        unitId: `s${i}`,
        domain: 'support' as const,
        host: 'f',
        via: `use-${i}`,
      })),
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        ...Array.from({ length: 20 }, (_, i) => mount(`d${i}`, 'data')),
        ...Array.from({ length: 20 }, (_, i) => mount(`s${i}`, 'support')),
      ],
      [],
      'horizontal',
      mounts,
    );
    expect(overlappingPairs(data.nodes)).toEqual([]);
  });

  it('纵向模式 → 20 个数据体也不重叠', () => {
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        ...Array.from({ length: 20 }, (_, i) => mount(`d${i}`, 'data')),
      ],
      [],
      'vertical',
      manyDataMounts(20),
    );
    expect(overlappingPairs(data.nodes)).toEqual([]);
  });

  it('数据体在主干**上方**、支撑层在**下方**（左右两侧分治）', () => {
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('d0', 'data'),
        mount('s0', 'support'),
      ],
      [],
      'horizontal',
      [
        { unitId: 'd0', domain: 'data', from: 'e', to: 'f', via: 'x' },
        { unitId: 's0', domain: 'support', host: 'f', via: 'y' },
      ],
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const d = byId.get('d0')!;
    const s = byId.get('s0')!;
    const f = byId.get('f')!;

    // ★ 数据体在主干上方（y 小）
    expect(d.y + d.h).toBeLessThanOrEqual(f.y);
    // ★ 支撑层在主干下方（y 大）
    expect(s.y).toBeGreaterThanOrEqual(f.y + f.h);
  });
});

// ══════════════════════════════════════════════════════════
// ③ 语义保持：挂载仍归属于对应的那一段
// ══════════════════════════════════════════════════════════

describe('v35 —— 挂载仍归属于对应的那一段', () => {
  it('各段的数据体 x **互不相同**（不串成一长排）', () => {
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('dE', 'data'),
        mount('dF', 'data'),
        mount('dB', 'data'),
      ],
      [],
      'horizontal',
      [
        { unitId: 'dE', domain: 'data', from: 'e', to: 'e', via: 'x' },
        { unitId: 'dF', domain: 'data', from: 'f', to: 'f', via: 'x' },
        { unitId: 'dB', domain: 'data', from: 'b', to: 'b', via: 'x' },
      ],
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const xs = ['dE', 'dF', 'dB'].map((id) => byId.get(id)!.x);
    expect(new Set(xs).size).toBe(3);
    // ★ 顺序保持：入口 < 功能 < 基础
    expect(xs[0]!).toBeLessThan(xs[1]!);
    expect(xs[1]!).toBeLessThan(xs[2]!);
  });

  it('每个数据体都落在**自己宿主那一段**的 x 范围内', () => {
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('dF', 'data'),
      ],
      [],
      'horizontal',
      [{ unitId: 'dF', domain: 'data', from: 'f', to: 'f', via: 'x' }],
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const d = byId.get('dF')!;
    const f = byId.get('f')!;
    // ★ 落在宿主那一段内（±1px 容差）
    expect(d.x + d.w / 2).toBeGreaterThanOrEqual(f.x - 1);
    expect(d.x + d.w / 2).toBeLessThanOrEqual(f.x + f.w + 1);
  });
});
