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

/** ★ v28：取某一层所有节点的 x 区间（band 的左右边界）。 */
function bandOf(
  data: { nodes: { layer: string; x: number; w: number }[] },
  layer: string,
): { left: number; right: number } {
  const g = data.nodes.filter((n) => n.layer === layer);
  return {
    left: Math.min(...g.map((n) => n.x)),
    right: Math.max(...g.map((n) => n.x + n.w)),
  };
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

  it('支撑层落在主干**下方**（横切摆开，不占主干带）', () => {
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

    // ★ v28：支撑层在主干的**下方**（y 更大），而不是右侧
    expect(conv.y).toBeGreaterThan(host.y + host.h);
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

    // ★ v28：支撑层横切在主干**下方** → 不再往 x 方向侵占下一条带
    expect(conv.x + conv.w).toBeLessThanOrEqual(next.x + next.w);
    // ★ 并且它和宿主**不重叠**（y 方向完全分开）
    expect(conv.y).toBeGreaterThanOrEqual(next.y + next.h);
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
    // ★★★★ v35：同一宿主的多个挂载**横向铺开**（不再是竖着的一柱）★★
    //
    //   ★ v29 的做法是「同宿主 → 同 x → 竖着排成一列」，
    //     理由是「横着排就变成串成一长排了」。
    //   ★ 但 v35 的用户诉求正好相反：
    //     「如果数量多时，所有数据体自上而下一排，观感很差」
    //     → 竖着的一柱正是**要消除**的观感 ❌
    //   ★ v35：同一宿主的挂载**横向错开**，
    //     仍然表达「它们是同一伙的」（都在宿主附近），
    //     但不再是一根柱 ✅
    expect(c1.x).not.toBe(c2.x);
    // ★ 两个框**不能重叠**
    const overlapX = c1.x < c2.x + c2.w && c2.x < c1.x + c1.w;
    const overlapY = c1.y < c2.y + c2.h && c2.y < c1.y + c1.h;
    expect(overlapX && overlapY).toBe(false);
    // ★ 但它们**仍然聚在宿主附近**（不跑到别的段去）
    const f = byId.get('f')!;
    const fMid = f.x + f.w / 2;
    expect(Math.abs(c1.x + c1.w / 2 - fMid)).toBeLessThan(400);
    expect(Math.abs(c2.x + c2.w / 2 - fMid)).toBeLessThan(400);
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

  it('纵向模式下支撑层落在主干**右侧**（横切摆开）', () => {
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
    // ★ v28：纵向模式下「横截面」是 x ——
    //   支撑层横切在主干的**右侧**（x 更大）
    expect(conv.x).toBeGreaterThan(host.x + host.w);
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
    );    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    expect(byId.get('f')!.w).toBe(NODE_W);
    expect(byId.get('conv')!.w).toBeLessThan(NODE_W);
    expect(byId.get('conv')!.h).toBeLessThan(NODE_H);
  });
});

// ══════════════════════════════════════════════════════════
// ★★★ v28：三层等距 + 挂载横切摆开
// ══════════════════════════════════════════════════════════
//
// ★ 用户原话：
//   「入口层、功能层、基础层要有相同间距，且间距大小要合适」
//   「支撑层、数据体在画布中显示是在对应链路位置横切摆开，
//     不是在基础层后面，而是在链路的两边，
//     比如数据体在上边，支撑层在下方」
//
// ★ 这两条是**视觉契约** —— 破了就读不出结构。

describe('★ v28 —— 三层等距', () => {
  it('★ 入口 → 功能 → 基础 的间距**完全相同**', () => {
    const data = layoutCanvas(
      [trunk('e', 'entry'), trunk('f', 'function'), trunk('b', 'foundation')],
      [],
      'horizontal',
    );
    const e = bandOf(data, 'entry');
    const f = bandOf(data, 'function');
    const b = bandOf(data, 'foundation');

    expect(f.left - e.right).toBe(b.left - f.right);
  });

  it('★ 有支撑挂载时，间距**仍然相同**（挂载不再撑宽带）', () => {
    // ★ 这正是 v27 的 bug ——
    //   旧实现 `offset += NODE_W + laneWidth + BAND_GAP`
    //   → 有支撑挂载的那条带更宽 → 三层间距不等。
    const mounts: CanvasMount[] = [
      { unitId: 'conv', domain: 'support', host: 'f', via: '引用' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('conv', 'support'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const e = bandOf(data, 'entry');
    const f = bandOf(data, 'function');
    const b = bandOf(data, 'foundation');

    expect(f.left - e.right).toBe(b.left - f.right);
  });

  it('★ 间距是**正数**且不小于 40px（不是挤在一起）', () => {
    const data = layoutCanvas(
      [trunk('e', 'entry'), trunk('f', 'function'), trunk('b', 'foundation')],
      [],
      'horizontal',
    );
    const e = bandOf(data, 'entry');
    const f = bandOf(data, 'function');
    const b = bandOf(data, 'foundation');
    expect(f.left - e.right).toBeGreaterThanOrEqual(40);
    expect(b.left - f.right).toBeGreaterThanOrEqual(40);
  });
});

describe('★ v28 —— 挂载横切摆开', () => {
  it('★ 数据体在主干**上方**（横向模式）', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'po', domain: 'data', from: 'f', to: 'b', via: '返回' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('po', 'data'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const po = byId.get('po')!;
    const trunkTop = Math.min(
      ...data.nodes
        .filter((n) => n.layer !== 'data' && n.layer !== 'support')
        .map((n) => n.y),
    );

    // ★ 数据体的下边界在主干上边界**之上**
    expect(po.y + po.h).toBeLessThanOrEqual(trunkTop);
  });

  it('★ 支撑层在主干**下方**（横向模式）', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'conv', domain: 'support', host: 'f', via: '引用' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('conv', 'support'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const conv = byId.get('conv')!;
    const trunkBottom = Math.max(
      ...data.nodes
        .filter((n) => n.layer !== 'data' && n.layer !== 'support')
        .map((n) => n.y + n.h),
    );

    // ★ 支撑层的上边界在主干下边界**之下**
    expect(conv.y).toBeGreaterThanOrEqual(trunkBottom);
  });

  it('★ 挂载的横向位置仍对应「链路的哪一段」', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'po', domain: 'data', from: 'f', to: 'b', via: '返回' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('po', 'data'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const po = center(byId.get('po')!);
    const f = center(byId.get('f')!);
    const b = center(byId.get('b')!);

    // ★ 横向位置在「上游 → 下游」之间
    expect(po.x).toBeGreaterThan(f.x);
    expect(po.x).toBeLessThan(b.x);
  });

  it('★ 纵向模式下：数据体在左侧、支撑层在右侧', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'po', domain: 'data', from: 'f', to: 'b', via: '返回' },
      { unitId: 'conv', domain: 'support', host: 'f', via: '引用' },
    ];
    const data = layoutCanvas(
      [
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('po', 'data'),
        mount('conv', 'support'),
      ],
      [],
      'vertical',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const po = byId.get('po')!;
    const conv = byId.get('conv')!;
    const f = byId.get('f')!;

    expect(po.x + po.w).toBeLessThanOrEqual(f.x);
    expect(conv.x).toBeGreaterThanOrEqual(f.x + f.w);
  });

  it('★ 挂载**不侵占**主干带的推进方向空间', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'conv', domain: 'support', host: 'f', via: '引用' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('conv', 'support'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const conv = byId.get('conv')!;
    const foundation = bandOf(data, 'foundation');

    // ★ 支撑层的**左边界**不越过基础层的右边界 ——
    //   即它没有排到「基础层后面」。
    expect(conv.x).toBeLessThan(foundation.right);
  });

  it('★ 单边挂载（只有 from 或只有 to）也要能定位', () => {
    // ★ 真实场景：`ApiResponse` 只挂在入口的返回值上（只有 `to`）
    const mounts: CanvasMount[] = [
      { unitId: 'resp', domain: 'data', to: 'e', via: '返回 ApiResponse' },
    ];
    const data = layoutCanvas(
      [
        trunk('e', 'entry'),
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('resp', 'data'),
      ],
      [],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const resp = byId.get('resp')!;
    const entry = byId.get('e')!;

    // ★ 单边挂载也要定位到对应那一段
    expect(resp).toBeDefined();
    // ★ v35：挂载框落在**自己那一段的列**上 ——
    //   列心与宿主中心可能差半个框宽（MOUNT_W/2 vs NODE_W/2），
    //   但**必须落在同一段内**（不跑到别的段去）✅
    expect(resp.x + resp.w / 2).toBeGreaterThanOrEqual(entry.x - 1);
    expect(resp.x + resp.w / 2).toBeLessThanOrEqual(entry.x + entry.w + 1);
  });

  it('★ 单边挂载也要画出连线', () => {
    const mounts: CanvasMount[] = [
      { unitId: 'resp', domain: 'data', to: 'e', via: '返回 ApiResponse' },
    ];
    const data = layoutCanvas(
      [trunk('e', 'entry'), mount('resp', 'data')],
      [],
      'horizontal',
      mounts,
    );
    const keys = new Set(data.edges.map((e) => `${e.from}->${e.to}:${e.kind}`));
    // ★ 只有 `to` 也有「数据体 → 下游」这一段
    expect(keys.has('resp->e:data')).toBe(true);
  });

  it('★ 指向挂载节点的挂载，会顺到主干上定位', () => {
    // ★ 真实场景：`PoolConverter` 的 host 是它自己
    //   （`PoolConverter#toVO` 既是支撑层节点，也是自己的宿主）
    const mounts: CanvasMount[] = [
      { unitId: 'conv', domain: 'support', host: 'conv', via: '引用' },
    ];
    const data = layoutCanvas(
      [
        trunk('f', 'function'),
        trunk('b', 'foundation'),
        mount('conv', 'support'),
      ],
      [{ from: 'f', to: 'conv', kind: 'code' }],
      'horizontal',
      mounts,
    );
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const conv = byId.get('conv')!;
    const f = byId.get('f')!;

    // ★ 它挂到调用它的那个主干节点所在的位置
    // ★ v35：落在**宿主那一段的列**上（列心与宿主中心可能差半个框宽）✅
    expect(conv.x + conv.w / 2).toBeGreaterThanOrEqual(f.x - 1);
    expect(conv.x + conv.w / 2).toBeLessThanOrEqual(f.x + f.w + 1);
  });
});
