import { describe, expect, it } from 'vitest';
import { layoutCanvas, type CanvasMount } from '../src/components/RelationCanvas';

/**
 * ★★★ v10：画布布局 —— 「主干 + 挂载」。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么测这个
 * ══════════════════════════════════════════════════════════════
 *
 *   旧的布局把所有节点按层**分列** ——
 *   数据体和支撑层各自占一列，排在最后。
 *
 *   ★ 这表达错了语义：
 *     数据体不是「链路的一层」—— 它是**在两层之间流动的东西**。
 *     支撑层也不是「链路的一层」—— 它是**挂在某个节点旁边的工具**。
 *
 *   新的布局：
 *     · 主干 = 入口 → 功能 → 基础（各占一条带）
 *     · 数据体 = 落在「上游 → 下游」两节点的中点
 *     · 支撑层 = 落在宿主节点旁边
 *
 *   这些是**视觉契约** —— 一旦破了，画布就读不出结构。
 */

// ══════════════════════════════════════════════════════════
// 测试夹具
// ══════════════════════════════════════════════════════════

const NODE_W = 190;
const NODE_H = 52;

/** 主干节点 —— 入口 / 功能 / 基础。 */
function trunk(id: string, layer: string, label = id): {
  id: string;
  label: string;
  layer: string;
  kind: 'unit';
} {
  return { id, label, layer, kind: 'unit' };
}

/** 挂载节点 —— 数据体 / 支撑层。 */
function mount(id: string, layer: 'data' | 'support', label = id): {
  id: string;
  label: string;
  layer: string;
  kind: 'unit';
} {
  return { id, label, layer, kind: 'unit' };
}

/** 节点中心点。 */
function center(n: { x: number; y: number; w: number; h: number }): {
  x: number;
  y: number;
} {
  return { x: n.x + n.w / 2, y: n.y + n.h / 2 };
}

// ══════════════════════════════════════════════════════════
// 测试
// ══════════════════════════════════════════════════════════

describe('layoutCanvas —— 主干 + 挂载', () => {
  it('主干三层按「入口 → 功能 → 基础」排开', () => {
    const data = layoutCanvas(
      [trunk('e', 'entry'), trunk('f', 'function'), trunk('b', 'foundation')],
      [],
      'horizontal',
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    expect(byId.get('e')!.x).toBeLessThan(byId.get('f')!.x);
    expect(byId.get('f')!.x).toBeLessThan(byId.get('b')!.x);
  });

  it('数据体落在「上游 → 下游」两节点之间的中点', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'po', domain: 'data', from: 'f', to: 'b', via: '返回' },
    ];
    const data = layoutCanvas(
      [trunk('e', 'entry'), trunk('f', 'function'), trunk('b', 'foundation'), mount('po', 'data')],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const from = center(byId.get('f')!);
    const to = center(byId.get('b')!);
    const po = center(byId.get('po')!);

    // ★ 数据体的横向位置在两者之间
    expect(po.x).toBeGreaterThan(from.x);
    expect(po.x).toBeLessThan(to.x);
  });

  it('支撑层落在宿主节点**旁边**（不占主干带）', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'conv', domain: 'support', host: 'f', via: '引用' },
    ];
    const data = layoutCanvas(
      [trunk('e', 'entry'), trunk('f', 'function'), trunk('b', 'foundation'), mount('conv', 'support')],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const host = byId.get('f')!;
    const conv = byId.get('conv')!;

    // ★ 支撑节点在宿主的**右侧**（横向模式）
    expect(conv.x).toBeGreaterThan(host.x + host.w);
  });

  it('支撑挂载不会压到下一条主干带', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'conv', domain: 'support', host: 'f', via: '引用' },
    ];
    const data = layoutCanvas(
      [trunk('e', 'entry'), trunk('f', 'function'), trunk('b', 'foundation'), mount('conv', 'support')],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const conv = byId.get('conv')!;
    const next = byId.get('b')!;

    // ★ 支撑节点的右边界不能越过下一条带的左边界
    expect(conv.x + conv.w).toBeLessThanOrEqual(next.x);
  });

  it('同宿主的多个支撑挂载**错开**，不叠在一起', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'conv1', domain: 'support', host: 'f', via: 'a' },
      { unitId: 'conv2', domain: 'support', host: 'f', via: 'b' },
    ];
    const data = layoutCanvas(
      [trunk('f', 'function'), mount('conv1', 'support'), mount('conv2', 'support')],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const c1 = byId.get('conv1')!;
    const c2 = byId.get('conv2')!;
    expect(c1.x).not.toBe(c2.x);
  });

  it('挂载边会画出来（数据体两段 / 支撑一段）', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'po', domain: 'data', from: 'f', to: 'b', via: '返回' },
      { unitId: 'conv', domain: 'support', host: 'f', via: '引用' },
    ];
    const data = layoutCanvas(
      [trunk('f', 'function'), trunk('b', 'foundation'), mount('po', 'data'), mount('conv', 'support')],
      [],
      'horizontal',
      mounts,
    );
    const keys = new Set(data.edges.map((e) => `${e.from}->${e.to}:${e.kind}`));
    // ★ 数据体：上游 → 数据体 → 下游
    expect(keys.has('f->po:data')).toBe(true);
    expect(keys.has('po->b:data')).toBe(true);
    // ★ 支撑：宿主 → 支撑
    expect(keys.has('f->conv:mount')).toBe(true);
  });

  it('没有挂载点时（老数据）布局不报错，节点照常排开', () => {
    const data = layoutCanvas(
      [trunk('e', 'entry'), trunk('f', 'function'), mount('po', 'data')],
      [],
      'horizontal',
    );
    expect(data.nodes.length).toBe(3);
    // ★ 孤立的数据体不能被丢掉
    expect(data.nodes.find((n) => n.id === 'po')).toBeDefined();
  });

  it('纵向模式下支撑层落在宿主**下方**', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'conv', domain: 'support', host: 'f', via: '引用' },
    ];
    const data = layoutCanvas(
      [trunk('e', 'entry'), trunk('f', 'function'), mount('conv', 'support')],
      [],
      'vertical',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const host = byId.get('f')!;
    const conv = byId.get('conv')!;
    expect(conv.y).toBeGreaterThan(host.y + host.h);
  });

  it('主干节点尺寸不变，挂载节点更小', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'conv', domain: 'support', host: 'f', via: '引用' },
    ];
    const data = layoutCanvas(
      [trunk('f', 'function'), mount('conv', 'support')],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    expect(byId.get('f')!.w).toBe(NODE_W);
    expect(byId.get('conv')!.w).toBeLessThan(NODE_W);
    expect(byId.get('conv')!.h).toBeLessThan(NODE_H);
  });
});
