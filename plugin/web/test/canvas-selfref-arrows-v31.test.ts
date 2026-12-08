import { describe, expect, it } from 'vitest';
import {
  selfRefGeometry,
  type CanvasSelfRef,
} from '../src/components/RelationCanvas';

/**
 * ★★★ v31：**框内箭头**的几何计算。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么测这个
 * ══════════════════════════════════════════════════════════════
 *
 *   用户诉求（UML 类图视角）：
 *     「类内方法的关系，在类框内 ——
 *       `list` 一条线从左侧出去，
 *       然后有三个垂直的转弯，分别指向对应的三个辅助方法」
 *
 *   这是一条**视觉契约**：
 *     · 主干走**左侧** —— 右边是签名，箭头盖上去就废了
 *     · 起点行、终点行要对得上 —— 对不上就没有箭头
 *     · 目标方法被折叠（量不到坐标）→ 这条箭头画不出来
 */

/** ★ 方法行高 —— 和 `METHOD_ROW_H` 一致。 */
const METHOD_ROW_H = 15;
/** ★ 主干 x 偏移。 */
const TRUNK_X = 12;
/** ★ 箭头水平长度。 */
const ARROW_LEN = 7;

const NODE = 'p:java:com.x.KlineService';

/**
 * ★ 造一份「方法行坐标表」。
 *
 * @param names 方法名，按**显示顺序**从上到下
 */
function rows(...names: string[]): Record<string, number> {
  const map: Record<string, number> = {};
  names.forEach((n, i) => {
    map[`${NODE}::${n}`] = i * METHOD_ROW_H;
  });
  return map;
}

describe('★ v31 框内箭头 —— selfRefGeometry', () => {
  it('★ 从起点行出发、折返指入终点行', () => {
    const geo = selfRefGeometry(
      { from: 'list', to: 'loadRatioMap' },
      rows('list', 'loadRatioMap', 'applyQfq'),
      NODE,
    );
    expect(geo).toBeDefined();
    // ★ 路径是四段折线：起点 → 主干 → 垂直 → 折返指入
    expect(geo!.d.split(' ').length).toBeGreaterThan(0);
    expect(geo!.d).toContain('M');
    expect(geo!.d).toContain('L');
  });

  it('★ 主干走**左侧**（x = 12）—— 不挤方法签名', () => {
    const geo = selfRefGeometry(
      { from: 'list', to: 'loadRatioMap' },
      rows('list', 'loadRatioMap'),
      NODE,
    );
    expect(geo).toBeDefined();
    // ★ 路径里必须出现主干的 x 坐标
    expect(geo!.d).toContain(`L ${TRUNK_X} `);
    // ★ 箭头尖在主干右侧一点 —— 水平指入方法名
    expect(geo!.tipX).toBe(TRUNK_X + ARROW_LEN);
  });

  it('★ 箭头尖落在**目标行的中线**上', () => {
    const geo = selfRefGeometry(
      { from: 'list', to: 'applyQfq' },
      rows('list', 'loadRatioMap', 'applyQfq'),
      NODE,
    );
    expect(geo).toBeDefined();
    // ★ applyQfq 是第 3 行（index 2）→ y = 2*15 + 15/2 = 37.5
    expect(geo!.tipY).toBe(2 * METHOD_ROW_H + METHOD_ROW_H / 2);
  });

  it('★ 起点在**下方**也能画（不假设调用方一定在上面）', () => {
    const geo = selfRefGeometry(
      { from: 'applyQfq', to: 'list' },
      rows('list', 'loadRatioMap', 'applyQfq'),
      NODE,
    );
    expect(geo).toBeDefined();
    // ★ 箭头尖指向 list 行
    expect(geo!.tipY).toBe(METHOD_ROW_H / 2);
  });

  it('★ 目标方法被折叠（量不到坐标）→ 画不出箭头', () => {
    // ★ rows 里没有 `queryStockName` —— 模拟它被折叠掉了
    const geo = selfRefGeometry(
      { from: 'list', to: 'queryStockName' },
      rows('list', 'loadRatioMap'),
      NODE,
    );
    expect(geo).toBeUndefined();
  });

  it('★ 调用方被折叠 → 画不出箭头', () => {
    const geo = selfRefGeometry(
      { from: 'list', to: 'loadRatioMap' },
      rows('loadRatioMap'),
      NODE,
    );
    expect(geo).toBeUndefined();
  });

  it('★ 自调用（起点和终点同一行）→ 画不出箭头', () => {
    const geo = selfRefGeometry(
      { from: 'list', to: 'list' },
      rows('list', 'loadRatioMap'),
      NODE,
    );
    expect(geo).toBeUndefined();
  });

  it('★ 三个辅助方法 → 三条独立的箭头，主干共用同一个 x', () => {
    const tops = rows('list', 'loadRatioMap', 'applyQfq', 'queryStockName');
    const targets = ['loadRatioMap', 'applyQfq', 'queryStockName'];
    const geos = targets.map((to) =>
      selfRefGeometry({ from: 'list', to } as CanvasSelfRef, tops, NODE),
    );
    expect(geos.every((g) => g !== undefined)).toBe(true);
    // ★ 主干 x 一致 —— 三条线共用一条竖干
    const trunkXs = geos.map((g) => g!.tipX);
    expect(new Set(trunkXs).size).toBe(1);
    // ★ 但落点各不相同 —— 三条线指向三个不同的行
    const tipYs = geos.map((g) => g!.tipY);
    expect(new Set(tipYs).size).toBe(3);
  });
});
