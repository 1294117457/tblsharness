/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v33：**箭头的落点 + 切入方向**
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 用户反馈：
 *   「service 层到基础层的线条和对应的**箭头分离了**」
 *
 * ★ 修法（**纯几何**，不看节点名字）：
 *   路径的**最后一段**改成**垂直于目标边界**地刺进去 ——
 *   箭头（`marker orient="auto"`）就会跟着最后一段的切线方向，
 *   正好指向目标节点 ✅
 *
 * ★ 三条规则：
 *   ① 落点（tip）在目标节点的**边框上**
 *   ② 箭头方向 = 最后一段的切线方向
 *   ③ 线**不压**边框 —— 车道落在边框**内侧 2px**，
 *      最后一段再从那里**走到边框**（而不是停在间隙点）
 */

import { describe, it, expect } from 'vitest';
import { routeOrthogonal } from '../src/components/edgeRouting';

const node = (id: string, x: number, y: number, w = 190, h = 52) => ({
  id,
  x,
  y,
  w,
  h,
});

/** 解析路径的所有点。 */
const parsePath = (d: string): { x: number; y: number }[] => {
  const nums = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push({ x: nums[i]!, y: nums[i + 1]! });
  }
  return pts;
};

/**
 * 最后一段的**有效**方向 —— 箭头就该朝这个方向。
 *
 * ★ 为什么要跳过「退化段」：
 *   路径里会有**连续重复的点**（如 `L 152 152 L 152 152`）——
 *   它们不构成方向，必须跳过 ❌
 */
const lastDir = (d: string): { dx: number; dy: number } => {
  const pts = parsePath(d);
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const dx = Math.sign(b.x - a.x);
    const dy = Math.sign(b.y - a.y);
    if (dx !== 0 || dy !== 0) return { dx, dy };
  }
  return { dx: 0, dy: 0 };
};

describe('v33 箭头 —— 落点与方向', () => {
  // ══════════════════════════════════════════════════════════
  // ① 横向模式
  // ══════════════════════════════════════════════════════════

  it('★ 横向正向 —— 落点在目标**左边缘**，箭头朝右', () => {
    const a = node('A', 0, 100);
    const b = node('B', 400, 100);
    const r = routeOrthogonal(a, b, 0, 'horizontal');
    expect(r.tip.x).toBe(400); // ★ B 的左边缘
    expect(r.tip.y).toBe(126); // ★ B 的中线
    expect(r.angle).toBe(0); // ★ 朝右
    const dir = lastDir(r.d);
    expect(dir.dx).toBe(1); // ★ 最后一段朝右 → 箭头朝右
    expect(dir.dy).toBe(0);
  });

  // ══════════════════════════════════════════════════════════
  // ② 纵向模式
  // ══════════════════════════════════════════════════════════

  it('★ 纵向正向 —— 落点在目标**上边缘**，箭头朝下', () => {
    const a = node('A', 100, 0);
    const b = node('B', 100, 300);
    const r = routeOrthogonal(a, b, 0, 'vertical');
    expect(r.tip.y).toBe(300); // ★ B 的上边缘
    expect(r.tip.x).toBe(195); // ★ B 的水平中线
    expect(r.angle).toBe(Math.PI / 2); // ★ 朝下
    const dir = lastDir(r.d);
    expect(dir.dy).toBe(1); // ★ 最后一段朝下 → 箭头朝下
    expect(dir.dx).toBe(0);
  });

  it('★★ 纵向反向（目标在上方）—— 落点在**下边缘**，箭头朝上', () => {
    // ★★★ 这是「箭头和线分离」的**核心 case** ★★★
    //
    //   ★ 旧实现：落点在目标的**上边缘**（b.y），
    //     最后一段是**水平**的 → 箭头水平戳进节点顶边，
    //     而线是从**下面**上来的 → **分离** ❌
    //
    //   ★ 新实现：落点在**下边缘**（b.y + b.h），
    //     最后一段是**竖直的、朝上的** → 箭头朝上，贴着节点 ✅
    const a = node('A', 100, 300);
    const b = node('B', 100, 0);
    const r = routeOrthogonal(a, b, 0, 'vertical');
    expect(r.tip.y).toBe(52); // ★ B 的**下边缘**（b.y + b.h）
    expect(r.tip.x).toBe(195);
    expect(r.angle).toBe(-Math.PI / 2); // ★ 朝上
    const dir = lastDir(r.d);
    expect(dir.dy).toBe(-1); // ★ 最后一段朝上 → 箭头朝上
    expect(dir.dx).toBe(0);
  });

  // ══════════════════════════════════════════════════════════
  // ③ 线不压框
  // ══════════════════════════════════════════════════════════

  it('★ 线**不压**目标节点的边框（车道落在边框内侧 2px）', () => {
    const a = node('A', 0, 100);
    const b = node('B', 400, 100);
    const r = routeOrthogonal(a, b, 0, 'horizontal');
    const pts = parsePath(r.d);
    // ★ 横向模式：终点**直接落在**边框上 ——
    //   最后一段是**水平的、朝右的** → 箭头朝右、贴着节点 ✅
    const last = pts[pts.length - 1]!;
    expect(last.x).toBe(400);
    expect(last.y).toBe(126);
    // ★ 箭头的落点也在边框上
    expect(r.tip.x).toBe(400);
    expect(r.tip.y).toBe(126);
  });

  it('★ 纵向正向 —— 车道不压上边框', () => {
    const a = node('A', 100, 0);
    const b = node('B', 100, 300);
    const r = routeOrthogonal(a, b, 0, 'vertical');
    const pts = parsePath(r.d);
    // ★ 竖直方向的「车道」在边框**内侧**（上方 2px）
    const lane = pts.find((p) => p.y === 298);
    expect(lane).toBeDefined();
    expect(r.tip.y).toBe(300);
  });

  it('★ 纵向反向 —— 车道不压下边框', () => {
    const a = node('A', 100, 300);
    const b = node('B', 100, 0);
    const r = routeOrthogonal(a, b, 0, 'vertical');
    const pts = parsePath(r.d);
    // ★ 车道在边框**外侧**（下方 2px）
    const lane = pts.find((p) => p.y === 54);
    expect(lane).toBeDefined();
    expect(r.tip.y).toBe(52);
  });
});
