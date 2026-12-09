/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v35：**接入口车道必须落在目标框外** —— 箭头方向回归
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 浏览器实测（纵向布局 · DataBoardService）发现的 bug：
 *
 *   ❶ **箭头指着框的外面**
 *     目标 `BusinessException`（y=261..295），
 *     接入口车道被挤到 **y=269**（框**内部**）→
 *     `entryFromAbove = (269 <= 261) = false`
 *     → 落点选了**下边缘** y=295，
 *     最后一段 `L x 269 → L x 295` 是**朝下**的 ——
 *     箭头朝下、落在下边缘 → **箭头指着框的外面** ❌
 *
 *   ★ 根因：
 *     `nudgeClearY()` 只保证「那条横线不撞障碍」，
 *     **不保证车道落在目标框的外面** ❌
 *
 *   ★ 解法：
 *     车道先被 `entryLaneOutside()` **推到框外**，
 *     再按「车道在哪一侧」选边 —— 落点和方向永远自洽 ✅
 */

import { describe, it, expect } from 'vitest';
import { routeOrthogonal, type Obstacle } from '../src/components/edgeRouting';

const node = (id: string, x: number, y: number, w = 156, h = 34) => ({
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
 * ★★★ **路径的真正终点** ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 关键（v35 实测踩到的坑）：
 *   `routeOrthogonal()` 返回的 `r.tip` 和**路径实际终点**
 *   可能**不一致** ❌
 *
 *   实测（复刻生产几何）：
 *     路径 = `… L 5416 269 L 5416 295`（终点 y=295 = 下边缘）
 *     但 `r.tip` = `{x:5416, y:261}`（上边缘）❌
 *
 *   ★ SVG 的箭头是画在**路径终点**上的（`marker-end`）——
 *     所以必须检查**路径终点**，而不是 `r.tip` ✅
 */
const pathEnd = (d: string): { x: number; y: number } => {
  const pts = parsePath(d);
  return pts[pts.length - 1]!;
};

/** 最后一段的**有效**方向（跳过零长段）。 */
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
 * ★ 落点必须落在目标节点的**边界**上。
 * ★ 边界 = 四条边的**并集**（角上也算）。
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
  return onV || onH;
};

/**
 * ★★★ **箭头必须指向框的内部** ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 判据：
 *   落点在**上边缘** → 箭头必须**朝下**（dy > 0）
 *   落点在**下边缘** → 箭头必须**朝上**（dy < 0）
 *   落点在**左边缘** → 箭头必须**朝右**（dx > 0）
 *   落点在**右边缘** → 箭头必须**朝左**（dx < 0）
 */
const pointsInward = (
  tip: { x: number; y: number },
  dir: { dx: number; dy: number },
  b: { x: number; y: number; w: number; h: number },
): boolean => {
  const eps = 0.01;
  const onTop = Math.abs(tip.y - b.y) < eps;
  const onBottom = Math.abs(tip.y - (b.y + b.h)) < eps;
  const onLeft = Math.abs(tip.x - b.x) < eps;
  const onRight = Math.abs(tip.x - (b.x + b.w)) < eps;

  // ★ 落在角上时，优先按「竖直方向」判定（纵向模式的主场景）
  if (onTop && !onBottom) return dir.dy > 0;
  if (onBottom && !onTop) return dir.dy < 0;
  if (onLeft && !onRight) return dir.dx > 0;
  if (onRight && !onLeft) return dir.dx < 0;
  // ★ 角上：任意一个方向朝内即可
  return dir.dy !== 0 || dir.dx !== 0;
};

describe('v35 接入口车道 —— 箭头必须指向框内', () => {
  // ══════════════════════════════════════════════════════════
  // ❶ 复现生产环境的真实几何
  // ══════════════════════════════════════════════════════════

  it('★ 生产几何复现 —— 路径终点必须落在目标边界且箭头朝内', () => {
    // ★★★ 复刻 DataBoardService 纵向布局的真实坐标 ★★★
    //   源在主干 function 带（x≈-2384, y≈400）
    //   目标在**游离挂载区**（x=5338, y=261..295）
    //   障碍 = 主干带里密集的节点 + 挂载区里的邻居
    const b = node('B', 5338, 261);
    const a = node('A', -2384, 400);
    const obstacles: Obstacle[] = [];
    for (let i = 0; i < 26; i++) {
      obstacles.push({ x: -2483 + i * 202, y: 272, w: 190, h: 52 });
    }
    for (const [mx, my] of [
      [5338, 137],
      [5338, 199],
      [5338, 335],
      [5338, 397],
      [5338, 459],
      [5338, 49],
    ] as const) {
      obstacles.push({ x: mx, y: my, w: 156, h: 34 });
    }

    const r = routeOrthogonal(a, b, 0, 'vertical', obstacles);
    const end = pathEnd(r.d);
    const dir = lastDir(r.d);

    // ★ 路径终点（箭头真正所在的位置）必须落在 B 的边界上
    expect(onBoundary(end, b), `路径终点 ${JSON.stringify(end)} 必须落在 B 的边界上`).toBe(true);
    // ★ 箭头必须指向框内
    expect(pointsInward(end, dir, b), `箭头方向 ${JSON.stringify(dir)} 必须指向框内`).toBe(true);
    // ★ 路径终点和 `r.tip` 必须一致（否则箭头和返回的 tip 会对不上）
    expect(
      Math.abs(end.x - r.tip.x) < 0.01 && Math.abs(end.y - r.tip.y) < 0.01,
      `路径终点 ${JSON.stringify(end)} 必须和 r.tip ${JSON.stringify(r.tip)} 一致`,
    ).toBe(true);
  });

  // ══════════════════════════════════════════════════════════
  // ❷ 车道被挤进框内 —— 箭头仍要指向框内
  // ══════════════════════════════════════════════════════════

  it('★ 纵向反向 —— 目标框被「夹在中间」时箭头仍指向框内', () => {
    const b = node('B', 5338, 261);
    const a = node('A', -2384, 400);
    const r = routeOrthogonal(a, b, 0, 'vertical', []);
    const end = pathEnd(r.d);
    const dir = lastDir(r.d);

    expect(onBoundary(end, b), `路径终点 ${JSON.stringify(end)} 必须落在 B 的边界上`).toBe(true);
    expect(pointsInward(end, dir, b), `箭头方向 ${JSON.stringify(dir)} 必须指向框内`).toBe(true);
  });

  it('★ 纵向正向 —— 目标框被「夹在中间」时箭头仍指向框内', () => {
    const b = node('B', 5338, 261);
    const a = node('A', -2384, 100);
    const r = routeOrthogonal(a, b, 0, 'vertical', []);
    const end = pathEnd(r.d);
    const dir = lastDir(r.d);

    expect(onBoundary(end, b)).toBe(true);
    expect(pointsInward(end, dir, b)).toBe(true);
  });

  // ══════════════════════════════════════════════════════════
  // ❷ 全量扫描：随机布局下，三个不变量都要成立
  // ══════════════════════════════════════════════════════════

  it('★ 全量扫描 —— 落点/方向/坐标 三个不变量都成立', () => {
    const obstacles: Obstacle[] = [];
    // ★ 造一排密集障碍，把车道挤得到处都是
    for (let i = 0; i < 14; i++) {
      obstacles.push({ x: -2000 + i * 190, y: 200, w: 190, h: 52 });
    }
    for (let i = 0; i < 14; i++) {
      obstacles.push({ x: -2000 + i * 190, y: 420, w: 190, h: 52 });
    }

    let checked = 0;
    let violations = 0;
    const samples: string[] = [];

    for (let i = 0; i < 120; i++) {
      const bx = -2200 + (i % 20) * 190;
      const by = 150 + ((i * 7) % 11) * 40;
      const b = node('B', bx, by);
      const a = node('A', bx - 400 - (i % 5) * 60, 60 + ((i * 13) % 9) * 60);

      for (const mode of ['vertical', 'horizontal'] as const) {
        const r = routeOrthogonal(a, b, i % 4, mode, obstacles);
        if (/null|NaN|undefined/.test(r.d)) {
          violations++;
          if (samples.length < 5) samples.push(`null 坐标: ${r.d}`);
          continue;
        }
        const dir = lastDir(r.d);
        if (dir.dx === 0 && dir.dy === 0) {
          violations++;
          if (samples.length < 5) samples.push(`零长路径: ${r.d}`);
          continue;
        }
        // ★ 检查**路径终点**（箭头真正所在的位置），不是 `r.tip`
        const end = pathEnd(r.d);
        if (!onBoundary(end, b)) {
          violations++;
          if (samples.length < 5) {
            samples.push(`路径终点 ${JSON.stringify(end)} 不在 B ${JSON.stringify(b)} 的边界`);
          }
          continue;
        }
        if (!pointsInward(end, dir, b)) {
          violations++;
          if (samples.length < 5) {
            samples.push(
              `箭头朝外: 终点 ${JSON.stringify(end)} 方向 ${JSON.stringify(dir)} B=${JSON.stringify(b)}`,
            );
          }
          continue;
        }
        // ★ 路径终点和 `r.tip` 必须一致
        if (Math.abs(end.x - r.tip.x) > 0.01 || Math.abs(end.y - r.tip.y) > 0.01) {
          violations++;
          if (samples.length < 5) {
            samples.push(
              `终点 ${JSON.stringify(end)} 和 r.tip ${JSON.stringify(r.tip)} 不一致`,
            );
          }
          continue;
        }
        checked++;
      }
    }

    expect(checked, `不变量违规 ${violations} 例\n${samples.join('\n')}`).toBeGreaterThan(150);
    expect(violations, `不变量违规 ${violations} 例\n${samples.join('\n')}`).toBe(0);
  });

  // ══════════════════════════════════════════════════════════
  // ❸ 最后一段不能退化（箭头必须有真实切线）
  // ══════════════════════════════════════════════════════════

  it('★ 最后一段不能是零长段 —— 箭头才有真实切线', () => {
    const obstacles: Obstacle[] = [];
    for (let i = 0; i < 10; i++) {
      obstacles.push({ x: -1200 + i * 190, y: 240, w: 190, h: 52 });
    }
    let degenerate = 0;
    for (let i = 0; i < 60; i++) {
      const b = node('B', -1300 + (i % 12) * 190, 180 + ((i * 5) % 8) * 45);
      const a = node('A', b.x - 500, 40 + ((i * 11) % 7) * 70);
      for (const mode of ['vertical', 'horizontal'] as const) {
        const r = routeOrthogonal(a, b, i % 3, mode, obstacles);
        const pts = parsePath(r.d);
        const tail = pts.slice(-2);
        if (tail.length < 2) {
          degenerate++;
          continue;
        }
        const len = Math.hypot(
          tail[1]!.x - tail[0]!.x,
          tail[1]!.y - tail[0]!.y,
        );
        if (len < 0.5) degenerate++;
      }
    }
    expect(degenerate, '最后一段退化的边数').toBe(0);
  });
});
