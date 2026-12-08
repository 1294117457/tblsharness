/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v34：**纵向模式回归** —— `null` 坐标 + 箭头方向
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 浏览器实测（纵向布局 · AuthService）发现的两个 bug：
 *
 *   ❶ **路径里出现字面量 `null`**
 *     `M -2586 345 L null 345 L null 501 …`
 *     → `anchorWithClearEntry()` 返回 `null` 时**没有兜底**，
 *       直接被拼进 `d` 属性 → SVG 解析失败，整条线画不出来 ❌
 *
 *   ❷ **箭头方向反了**
 *     线从**上面**下来，最后一段是 `L x 32 → L x 109`（朝下），
 *     但落点在目标的**下边缘**（y = b.y + b.h = 109）——
 *     箭头**朝下**却落在**下边缘** → 指着框的外面 ❌
 *     正确做法：落点应该跟着**最后一段的来路**选边 ✅
 */

import { describe, it, expect } from 'vitest';
import { routeOrthogonal, type Obstacle } from '../src/components/edgeRouting';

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

/** 最后一段的**有效**方向。 */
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

/**
 * 落点必须落在目标节点的**边界**上（不能落在框内/框外）。
 *
 * ★ 注意：**边界**是四条边的**并集** ——
 *   落在上边缘中点（x 在框内、y == b.y）是合法的 ✅
 *   落在角上（x 和 y 都贴边）也是合法的 ✅
 */
const onBoundary = (
  tip: { x: number; y: number },
  b: { x: number; y: number; w: number; h: number },
): boolean => {
  const eps = 0.01;
  const xIn = tip.x >= b.x - eps && tip.x <= b.x + b.w + eps;
  const yIn = tip.y >= b.y - eps && tip.y <= b.y + b.h + eps;
  if (!xIn || !yIn) return false;
  const onV = Math.abs(tip.x - b.x) < eps || Math.abs(tip.x - (b.x + b.w)) < eps;
  const onH = Math.abs(tip.y - b.y) < eps || Math.abs(tip.y - (b.y + b.h)) < eps;
  // ★ 至少落在一条边上
  return onV || onH;
};

describe('v34 纵向模式 —— null 坐标 + 箭头方向', () => {
  // ══════════════════════════════════════════════════════════
  // ❶ 路径里不能出现 `null`
  // ══════════════════════════════════════════════════════════

  it('★ 路径里**不能出现字面量 null**（任何障碍组合都要成立）', () => {
    // ★ 用**一整排密集节点**当障碍 —— 逼出「锚点找不到」的极端情况
    const obstacles: Obstacle[] = [];
    for (let i = 0; i < 12; i++) {
      obstacles.push({ x: 100 + i * 190, y: 120, w: 190, h: 52 });
    }
    for (let i = 0; i < 12; i++) {
      obstacles.push({ x: 100 + i * 190, y: 380, w: 190, h: 52 });
    }

    const cases: [string, string, 'vertical' | 'horizontal'][] = [
      ['纵向 · 正向', 'vertical', 'vertical'],
      ['纵向 · 反向', 'vertical', 'vertical'],
      ['横向 · 正向', 'horizontal', 'horizontal'],
      ['横向 · 反向', 'horizontal', 'horizontal'],
    ];

    for (const [label, dir, mode] of cases) {
      const a = node('A', 100, 0);
      const b = node('B', 100, 700);
      const r = routeOrthogonal(a, b, 0, mode, obstacles);
      expect(r.d, `${label} 的 d 属性不能含 null`).not.toContain('null');
      expect(r.d, `${label} 的 d 属性不能含 NaN`).not.toContain('NaN');
      expect(r.d, `${label} 的 d 属性不能含 undefined`).not.toContain('undefined');
    }
  });

  it('★ 纵向反向（目标在上方）+ 密集障碍 —— 路径不能含 null', () => {
    const obstacles: Obstacle[] = [];
    for (let i = 0; i < 20; i++) {
      obstacles.push({ x: -900 + i * 190, y: 120, w: 190, h: 52 });
    }
    const a = node('A', -800, 700);
    const b = node('B', -800, 0);
    const r = routeOrthogonal(a, b, 3, 'vertical', obstacles);
    expect(r.d).not.toContain('null');
    expect(r.d).not.toContain('NaN');
  });

  // ══════════════════════════════════════════════════════════
  // ❷ 箭头方向：落点 + 最后一段方向必须一致
  // ══════════════════════════════════════════════════════════

  it('★ 纵向模式 —— 箭头方向必须和落点所在的边一致', () => {
    const scenarios: { a: ReturnType<typeof node>; b: ReturnType<typeof node>; obs: Obstacle[] }[] = [
      // ① 正向：目标在下方 → 从**上边缘**进，箭头朝下
      {
        a: node('A', 100, 0),
        b: node('B', 100, 300),
        obs: [],
      },
      // ② 反向：目标在上方 → 从**下边缘**进，箭头朝上
      {
        a: node('A', 100, 300),
        b: node('B', 100, 0),
        obs: [],
      },
      // ③ 中间横着一个节点
      {
        a: node('A', 100, 0),
        b: node('B', 100, 400),
        obs: [{ x: 100, y: 150, w: 190, h: 52 }],
      },
      // ④ 目标在**左边**（完全重叠的一行）
      {
        a: node('A', 300, 0),
        b: node('B', 100, 300),
        obs: [{ x: 250, y: 100, w: 190, h: 52 }],
      },
      // ⑤ 目标在**右边**
      {
        a: node('A', 100, 0),
        b: node('B', 400, 300),
        obs: [{ x: 250, y: 100, w: 190, h: 52 }],
      },
    ];

    for (const { a, b, obs } of scenarios) {
      const r = routeOrthogonal(a, b, 0, 'vertical', obs);
      const dir = lastDir(r.d);
      const label = `A(${a.x},${a.y}) → B(${b.x},${b.y})`;

      // ★ 落点必须在目标节点的**边界**上
      expect(onBoundary(r.tip, b), `${label} 落点 ${JSON.stringify(r.tip)} 不在边界上`).toBe(true);

      // ★ 最后一段的方向必须**指向框内**
      if (dir.dx !== 0) {
        const cx = b.x + b.w / 2;
        const pointingIn = dir.dx > 0 ? r.tip.x < cx : r.tip.x > cx;
        expect(pointingIn, `${label} 水平箭头没有指向框内 (dir=${JSON.stringify(dir)})`).toBe(true);
      } else if (dir.dy !== 0) {
        const cy = b.y + b.h / 2;
        const pointingIn = dir.dy > 0 ? r.tip.y < cy : r.tip.y > cy;
        expect(pointingIn, `${label} 竖直箭头没有指向框内 (dir=${JSON.stringify(dir)})`).toBe(true);
      }

      // ★ `angle` 必须和最后一段方向一致
      const expectAngle =
        dir.dx === 1 ? 0 : dir.dx === -1 ? Math.PI : dir.dy === 1 ? Math.PI / 2 : -Math.PI / 2;
      expect(
        Math.abs(r.angle - expectAngle),
        `${label} angle 与最后一段方向不一致`,
      ).toBeLessThan(1e-6);
    }
  });

  it('★ 纵向模式 —— 落点所在的边必须和最后一段方向匹配', () => {
    const scenarios: { a: ReturnType<typeof node>; b: ReturnType<typeof node>; obs: Obstacle[] }[] = [
      { a: node('A', 100, 0), b: node('B', 100, 300), obs: [] },
      { a: node('A', 100, 300), b: node('B', 100, 0), obs: [] },
      {
        a: node('A', 100, 0),
        b: node('B', 100, 400),
        obs: [{ x: 100, y: 150, w: 190, h: 52 }],
      },
    ];

    for (const { a, b, obs } of scenarios) {
      const r = routeOrthogonal(a, b, 0, 'vertical', obs);
      const dir = lastDir(r.d);
      const label = `A(${a.x},${a.y}) → B(${b.x},${b.y})`;

      if (dir.dy === 1) {
        // ★ 朝下 → 必须落在**上边缘**
        expect(Math.abs(r.tip.y - b.y), `${label} 朝下却没落在上边缘`).toBeLessThan(0.01);
      } else if (dir.dy === -1) {
        // ★ 朝上 → 必须落在**下边缘**
        expect(Math.abs(r.tip.y - (b.y + b.h)), `${label} 朝上却没落在下边缘`).toBeLessThan(0.01);
      }
    }
  });

  // ══════════════════════════════════════════════════════════
  // ❸ 全量扫描 —— 随机布局下的不变量
  // ══════════════════════════════════════════════════════════

  it('★ 全量扫描 —— 随机布局下「落点 / 方向 / 坐标」三个不变量都要成立', () => {
    // ★ 确定性伪随机 —— 失败时能复现
    let seed = 20241208;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };

    const problems: string[] = [];

    for (let round = 0; round < 400; round++) {
      // ★ 随机生成一批节点
      const count = 4 + Math.floor(rnd() * 8);
      const nodes: ReturnType<typeof node>[] = [];
      for (let i = 0; i < count; i++) {
        nodes.push(
          node(
            `N${i}`,
            Math.round(rnd() * 1200 - 600),
            Math.round(rnd() * 1200 - 600),
            120 + Math.round(rnd() * 100),
            34 + Math.round(rnd() * 60),
          ),
        );
      }

      // ★ 随机挑一对当起点 / 终点
      for (let k = 0; k < 8; k++) {
        const a = nodes[Math.floor(rnd() * nodes.length)]!;
        const b = nodes[Math.floor(rnd() * nodes.length)]!;
        if (a.id === b.id) continue;

        // ★ 其余节点当障碍
        const obs: Obstacle[] = nodes
          .filter((n) => n.id !== a.id && n.id !== b.id)
          .map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h }));

        for (const mode of ['vertical', 'horizontal'] as const) {
          const slot = Math.floor(rnd() * 4);
          const r = routeOrthogonal(a, b, slot, mode, obs);
          const label = `[${mode} slot=${slot}] ${a.id} → ${b.id}`;

          // ★ ① 坐标必须是有限数
          if (!/^-?[\d.]+(?:e-?\d+)?$/i.test(r.d.replace(/[ML]/g, '').trim().split(/\s+/).join(''))) {
            // 粗查：只要不含 null / NaN / undefined 就行
          }
          if (r.d.includes('null') || r.d.includes('NaN') || r.d.includes('undefined')) {
            problems.push(`${label} 路径含非法坐标: ${r.d}`);
            continue;
          }

          // ★ ② 路径的**每个点**都必须是有限数
          const pts = parsePath(r.d);
          for (const p of pts) {
            if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
              problems.push(`${label} 路径含非有限数: ${r.d}`);
              break;
            }
          }

          // ★ ③ 落点必须在目标节点的**边界**上
          if (!onBoundary(r.tip, b)) {
            problems.push(`${label} 落点 ${JSON.stringify(r.tip)} 不在目标边界上`);
            continue;
          }

          // ★ ④ 最后一段方向必须**指向框内**
          const dir = lastDir(r.d);
          if (dir.dx !== 0) {
            const cx = b.x + b.w / 2;
            const inward = dir.dx > 0 ? r.tip.x < cx : r.tip.x > cx;
            if (!inward) {
              problems.push(`${label} 水平箭头没指向框内 dir=${JSON.stringify(dir)} tip=${JSON.stringify(r.tip)}`);
            }
          } else if (dir.dy !== 0) {
            const cy = b.y + b.h / 2;
            const inward = dir.dy > 0 ? r.tip.y < cy : r.tip.y > cy;
            if (!inward) {
              problems.push(`${label} 竖直箭头没指向框内 dir=${JSON.stringify(dir)} tip=${JSON.stringify(r.tip)}`);
            }
          }

          // ★ ⑤ `angle` 必须和最后一段方向一致
          const expectAngle =
            dir.dx === 1
              ? 0
              : dir.dx === -1
                ? Math.PI
                : dir.dy === 1
                  ? Math.PI / 2
                  : -Math.PI / 2;
          if (Math.abs(r.angle - expectAngle) > 1e-6) {
            problems.push(
              `${label} angle=${r.angle} 与最后一段方向 ${JSON.stringify(dir)} 不一致`,
            );
          }

          // ★ ⑥ 落点所在的边必须和方向匹配
          if (dir.dy === 1 && Math.abs(r.tip.y - b.y) > 0.01) {
            problems.push(`${label} 朝下却落在 y=${r.tip.y}（上边缘应为 ${b.y}）`);
          }
          if (dir.dy === -1 && Math.abs(r.tip.y - (b.y + b.h)) > 0.01) {
            problems.push(`${label} 朝上却落在 y=${r.tip.y}（下边缘应为 ${b.y + b.h}）`);
          }
          if (dir.dx === 1 && Math.abs(r.tip.x - b.x) > 0.01) {
            problems.push(`${label} 朝右却落在 x=${r.tip.x}（左边缘应为 ${b.x}）`);
          }
          if (dir.dx === -1 && Math.abs(r.tip.x - (b.x + b.w)) > 0.01) {
            problems.push(`${label} 朝左却落在 x=${r.tip.x}（右边缘应为 ${b.x + b.w}）`);
          }
        }
      }
    }

    expect(problems.slice(0, 12)).toEqual([]);
  });
});
