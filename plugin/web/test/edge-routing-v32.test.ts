import { describe, expect, it } from 'vitest';

import {
  allocateChannels,
  routeOrthogonal,
  routeOrthogonalAvoiding,
  CHANNEL_SLOT,
  type Obstacle,
  type RouteNode,
} from '../src/components/edgeRouting';

/**
 * ★★★ v32：**正交边路由** —— 测试。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么测这个
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **正交性** —— 路径必须只有横线和竖线。
 *      曲线会「拱」进节点框里，正交不会。
 *
 *   ② **不穿节点** —— 边的每一段都不能与节点框相交。
 *      这是用户反馈的核心问题（线和 node 重叠）。
 *
 *   ③ **通道分配** —— 同一组的多条边必须拿到**不同**的槽位，
 *      否则它们会画在同一个位置（完全重叠）。
 *
 *   ④ **避让挂载框** —— 横向模式下，挂载框横切在主干上方，
 *      边必须绕开它。
 */

// ══════════════════════════════════════════════════════════
// 测试夹具
// ══════════════════════════════════════════════════════════

function node(id: string, x: number, y: number, w = 190, h = 52): RouteNode {
  return { id, x, y, w, h };
}

/**
 * ★ 解析 path 的 `d` —— 取出所有线段的端点。
 *
 * ★ 只支持 `M` / `L`（我们的路由只产生这两种）。
 */
function parsePath(d: string): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  const re = /([ML])\s*(-?[\d.]+)\s+(-?[\d.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) {
    pts.push({ x: Number(m[2]), y: Number(m[3]) });
  }
  return pts;
}

/** ★ 提取所有线段。 */
function segmentsOf(d: string): [number, number, number, number][] {
  const pts = parsePath(d);
  const segs: [number, number, number, number][] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    segs.push([pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y]);
  }
  return segs;
}

/**
 * ★ 线段是否与矩形相交。
 *
 * ★★★ v33：**「只在边框上收尾」不算相交** ★★★
 *
 *   ★ 为什么：
 *     路径的**终点本来就应该落在**目标节点的边框上 ——
 *     那是箭头的落点（`tip`）。
 *     如果把它算成「相交」，
 *     那**任何**正确画法的边都会被判为「穿节点」❌
 *
 *   ★ 所以判定要**要求正长度的重叠**：
 *     水平段 —— y 必须**严格**落在矩形**内部**
 *     竖直段 —— x 必须**严格**落在矩形**内部**
 *     并且沿轴方向要有**正长度**的交集
 */
function segmentHitsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r: { x: number; y: number; w: number; h: number },
): boolean {
  const loX = Math.min(x1, x2);
  const hiX = Math.max(x1, x2);
  const loY = Math.min(y1, y2);
  const hiY = Math.max(y1, y2);
  if (hiX < r.x || loX > r.x + r.w) return false;
  if (hiY < r.y || loY > r.y + r.h) return false;

  if (y1 === y2) {
    // ★ 水平段 —— y 要**严格**在内部，且 x 方向要有**正长度**交集
    if (!(y1 > r.y && y1 < r.y + r.h)) return false;
    return Math.min(hiX, r.x + r.w) - Math.max(loX, r.x) > 0;
  }
  if (x1 === x2) {
    // ★ 竖直段 —— x 要**严格**在内部，且 y 方向要有**正长度**交集
    if (!(x1 > r.x && x1 < r.x + r.w)) return false;
    return Math.min(hiY, r.y + r.h) - Math.max(loY, r.y) > 0;
  }
  return false;
}

// ══════════════════════════════════════════════════════════
// ① 正交性
// ══════════════════════════════════════════════════════════

describe('v32 正交路由 —— 正交性', () => {
  it('横向模式的每一段都是水平或垂直的', () => {
    const a = node('A', 0, 100);
    const b = node('B', 400, 100);
    const r = routeOrthogonal(a, b, 0, 'horizontal');
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      const horizontal = y1 === y2;
      const vertical = x1 === x2;
      expect(horizontal || vertical).toBe(true);
    }
  });

  it('纵向模式的每一段都是水平或垂直的', () => {
    const a = node('A', 100, 0);
    const b = node('B', 100, 300);
    const r = routeOrthogonal(a, b, 0, 'vertical');
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      expect(y1 === y2 || x1 === x2).toBe(true);
    }
  });

  it('路径从起点节点的右边缘出发', () => {
    const a = node('A', 0, 100, 190, 52);
    const b = node('B', 400, 100);
    const r = routeOrthogonal(a, b, 0, 'horizontal');
    const first = parsePath(r.d)[0]!;
    expect(first.x).toBe(190);
    expect(first.y).toBe(126); // 100 + 52/2
  });

  it('路径终止在终点节点的左边缘', () => {
    const a = node('A', 0, 100);
    const b = node('B', 400, 100);
    const r = routeOrthogonal(a, b, 0, 'horizontal');
    const last = parsePath(r.d).at(-1)!;
    expect(last.x).toBe(400);
    expect(r.tip.x).toBe(400);
  });
});

// ══════════════════════════════════════════════════════════
// ② 不穿节点
// ══════════════════════════════════════════════════════════

describe('v32 正交路由 —— 不穿节点', () => {
  it('横向边不与中间的第三个节点相交', () => {
    const a = node('A', 0, 100);
    const b = node('B', 600, 100);
    // ★ 中间横着一个节点 —— 边如果走直线就会撞上
    const middle = { x: 300, y: 100, w: 190, h: 52 };
    const r = routeOrthogonal(a, b, 0, 'horizontal', [middle]);
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      expect(segmentHitsRect(x1, y1, x2, y2, middle)).toBe(false);
    }
  });

  it('不同高度的节点 —— 边从节点之间穿过', () => {
    const a = node('A', 0, 100);
    const b = node('B', 600, 300);
    const middle = { x: 300, y: 100, w: 190, h: 52 };
    const r = routeOrthogonal(a, b, 0, 'horizontal', [middle]);
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      expect(segmentHitsRect(x1, y1, x2, y2, middle)).toBe(false);
    }
  });

  it('纵向边不与中间的第三个节点相交', () => {
    const a = node('A', 100, 0);
    const b = node('B', 100, 600);
    const middle = { x: 100, y: 300, w: 190, h: 52 };
    const r = routeOrthogonal(a, b, 0, 'vertical', [middle]);
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      expect(segmentHitsRect(x1, y1, x2, y2, middle)).toBe(false);
    }
  });
});

// ══════════════════════════════════════════════════════════
// ③ 通道分配
// ══════════════════════════════════════════════════════════

describe('v32 通道分配', () => {
  const bandOf = (id: string): number =>
    id.startsWith('f') ? 1 : 2; // function 层 → 1，foundation 层 → 2

  it('同一组的多条边拿到不同槽位', () => {
    const edges = [
      { from: 'f1', to: 'b1', key: 'e0' },
      { from: 'f2', to: 'b1', key: 'e1' },
      { from: 'f3', to: 'b2', key: 'e2' },
    ];
    const slots = allocateChannels(edges, bandOf);
    expect(slots.get('e0')).toBe(0);
    expect(slots.get('e1')).toBe(1);
    expect(slots.get('e2')).toBe(2);
  });

  it('不同组的边各自从槽位 0 开始', () => {
    const edges = [
      { from: 'f1', to: 'b1', key: 'e0' }, // 1→2
      { from: 'b1', to: 'f1', key: 'e1' }, // 2→1 —— 同组
      { from: 'f1', to: 'f2', key: 'e2' }, // 1→1 —— 另一组
    ];
    const slots = allocateChannels(edges, bandOf);
    expect(slots.get('e0')).toBe(0);
    expect(slots.get('e1')).toBe(1); // 反向边归同一组
    expect(slots.get('e2')).toBe(0); // 不同组 → 重新从 0 开始
  });

  it('分配是稳定的 —— 同样的输入得到同样的结果', () => {
    const edges = [
      { from: 'f1', to: 'b1', key: 'e0' },
      { from: 'f2', to: 'b1', key: 'e1' },
    ];
    const a = allocateChannels(edges, bandOf);
    const b = allocateChannels(edges, bandOf);
    expect(a.get('e0')).toBe(b.get('e0'));
    expect(a.get('e1')).toBe(b.get('e1'));
  });

  it('槽位越大，通道偏移越多（边不重叠）', () => {
    const a = node('A', 0, 100);
    const b = node('B', 600, 300);
    const r0 = routeOrthogonal(a, b, 0, 'horizontal');
    const r1 = routeOrthogonal(a, b, 1, 'horizontal');
    const r2 = routeOrthogonal(a, b, 2, 'horizontal');
    // ★ 横穿段的 y 坐标应该各不相同（槽位不同 → 高度不同）
    const hy = (r: typeof r0): number => {
      const segs = segmentsOf(r.d);
      // ★ 找最长的水平段
      let best: [number, number, number, number] | undefined;
      let bestLen = -1;
      for (const s of segs) {
        if (s[1] !== s[3]) continue;
        const len = Math.abs(s[2] - s[0]);
        if (len > bestLen) {
          bestLen = len;
          best = s;
        }
      }
      return best ? best[1] : -1;
    };
    expect(hy(r0)).not.toBe(-1);
    expect(hy(r1)).not.toBe(-1);
    expect(hy(r0)).not.toBe(hy(r1));
    expect(hy(r1)).not.toBe(hy(r2));
    // ★ 相邻槽位的间隔就是 CHANNEL_SLOT
    expect(Math.abs(hy(r1) - hy(r0))).toBe(CHANNEL_SLOT);
  });
});

// ══════════════════════════════════════════════════════════
// ④ 避让挂载框
// ══════════════════════════════════════════════════════════

describe('v32 避让挂载框', () => {
  it('横向边绕开横切在主干上方的挂载框', () => {
    const a = node('A', 0, 200);
    const b = node('B', 600, 200);
    // ★ 挂载框横切在 y=100（主干上方）
    const mount: Obstacle = { x: 250, y: 80, w: 156, h: 34 };
    const r = routeOrthogonalAvoiding(a, b, 0, 'horizontal', [mount]);
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      expect(segmentHitsRect(x1, y1, x2, y2, mount)).toBe(false);
    }
  });

  it('没有障碍时走普通路由', () => {
    const a = node('A', 0, 200);
    const b = node('B', 600, 200);
    const plain = routeOrthogonal(a, b, 0, 'horizontal');
    const avoiding = routeOrthogonalAvoiding(a, b, 0, 'horizontal', []);
    expect(avoiding.d).toBe(plain.d);
  });

  it('障碍在边**下方**且不挡路时 —— 路径不变（不做无谓的绕行）', () => {
    const a = node('A', 0, 200);
    const b = node('B', 600, 200);
    // ★ 障碍在 y=400，边在 y=226 —— 碰不到
    const mount: Obstacle = { x: 250, y: 400, w: 156, h: 34 };
    const plain = routeOrthogonal(a, b, 0, 'horizontal');
    const avoiding = routeOrthogonalAvoiding(a, b, 0, 'horizontal', [mount]);
    // ★ 路径点序列应该一致（不绕行）
    expect(avoiding.d).toBe(plain.d);
  });

  it('反向边绕行时会避开障碍', () => {
    const a = node('A', 400, 200);
    const b = node('B', 0, 200);
    // ★ 障碍放在下方，挡住绕行路径
    const mount: Obstacle = { x: 100, y: 280, w: 200, h: 40 };
    const r = routeOrthogonalAvoiding(a, b, 0, 'horizontal', [mount]);
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      expect(segmentHitsRect(x1, y1, x2, y2, mount)).toBe(false);
    }
  });

  it('★ 同一列的节点 —— 纵向边绕到整列外面', () => {
    // ★ 真实案例（纵向布局）：三个节点排在**同一列**里
    const a = node('A', 57, 40, 156, 112);
    const b = node('B', 57, 327, 156, 139);
    // ★ 中间那个节点（挡在路上）
    const middle = { x: 57, y: 210, w: 156, h: 109 };
    const r = routeOrthogonal(a, b, 0, 'vertical', [middle]);
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      expect(segmentHitsRect(x1, y1, x2, y2, middle)).toBe(false);
    }
  });

  it('★ 同一行的节点 —— 横向边绕到整行外面', () => {
    // ★ 真实案例（横向布局）：三个节点排在**同一行**里
    const a = node('A', 40, 57, 150, 112);
    const b = node('B', 327, 57, 150, 139);
    const middle = { x: 210, y: 57, w: 100, h: 156 };
    const r = routeOrthogonal(a, b, 0, 'horizontal', [middle]);
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      expect(segmentHitsRect(x1, y1, x2, y2, middle)).toBe(false);
    }
  });

  it('★ 同一列 —— 上方的挂载节点也不被穿过', () => {
    // ★ 真实案例：纵向布局 + 数据体挂在**上方**
    //
    //   ApiResponse  x=57 y=-97  w=156 h=79   ← 挂在 A 上方
    //   A            x=57 y=40   w=190 h=112
    //   HmacSigner   x=57 y=210  w=156 h=109
    //   ...
    const a = node('A', 57, 40, 190, 112);
    const apiResponse = { x: 57, y: -97, w: 156, h: 79 };
    const hmac = { x: 57, y: 210, w: 156, h: 109 };
    const r = routeOrthogonal(a, apiResponse as never, 0, 'vertical', [apiResponse, hmac]);
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      expect(segmentHitsRect(x1, y1, x2, y2, apiResponse)).toBe(false);
      expect(segmentHitsRect(x1, y1, x2, y2, hmac)).toBe(false);
    }
  });

  it('★ 同一列 —— 竖向边绕到整列外面（不竖穿中间节点）', () => {
    const a = node('A', 57, 40, 190, 112);
    const target = node('T', 57, 327, 156, 139);
    const hmac = { x: 57, y: 210, w: 156, h: 109 };
    const r = routeOrthogonal(a, target, 0, 'vertical', [hmac]);
    for (const [x1, y1, x2, y2] of segmentsOf(r.d)) {
      expect(segmentHitsRect(x1, y1, x2, y2, hmac)).toBe(false);
    }
  });
});
