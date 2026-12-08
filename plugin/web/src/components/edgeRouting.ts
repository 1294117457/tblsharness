/**
 * ══════════════════════════════════════════════════════════
 * ★★★ v32：**正交边路由** —— UML 标准的折线 + 精细通道
 * ══════════════════════════════════════════════════════════
 *
 * ★ 为什么不用贝塞尔曲线
 * ══════════════════════════════════════════════════════════
 *
 *   ① **UML 类图的标准画法就是正交折线** ——
 *     AutoClass / PlantUML / Visual Paradigm 默认都出折线。
 *     曲线是流程图的画法，不是类图的。
 *
 *   ② **曲线避不开节点** ——
 *     三次贝塞尔在中段会「拱」出直线，
 *     入口节点高 200px、基础层节点矮 52px 时，
 *     曲线必然穿过中间的节点框。
 *     折线只要控制点选在对的位置，就永远不穿。
 *
 *   ③ **折线能走「通道」** ——
 *     多条边可以各占一条垂直通道，互不重叠。
 *
 * ══════════════════════════════════════════════════════════
 * ★ 路由算法
 * ══════════════════════════════════════════════════════════
 *
 *   横向模式（主干从左到右推进）：
 *
 *     A                B
 *     ┌───┐            ┌───┐
 *     │   │──┐     ┌──│   │
 *     └───┘  │     │  └───┘
 *            └─────┘
 *            ↑ 通道（在带间空隙里）
 *
 *   ★ 通道（channel）—— 两条主干带之间的**垂直走线位置**。
 *
 *   ★ 分配策略（精细版）：
 *     ① 按「跨了几条带」给边分级 ——
 *        跨 1 带 = 短边，通道靠近起点
 *        跨 2 带 = 长边，通道偏向中点
 *     ② 同一对节点的第 N 条边 —— 通道额外偏移 N * 槽宽
 *     ③ 通道按**稳定排序**贪心分配 ——
 *        排序键 = (起点带, 终点带, 边序号)，
 *        保证每次渲染位置稳定，不会随机跳动。
 */

/** 一条边在画布上的路由结果。 */
export interface EdgeRoute {
  /** SVG path 的 `d` 属性 */
  d: string;
  /** 中点 —— 用来放方法名标签 */
  mid: { x: number; y: number };
  /** 箭头的落点 —— 贴着目标节点边缘 */
  tip: { x: number; y: number };
  /** 箭头的方向（弧度）—— 给 marker 用 */
  angle: number;
}

/** 参与路由的节点（只要矩形就够）。 */
export interface RouteNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * ★ 通道槽宽 —— 相邻两条边的垂直走线间距。
 *
 * ★ 10px 的取舍：
 *   · 7px  → 一条带间能塞 ~13 条边，但视觉很挤（Visio 感）
 *   · 10px → ~9 条边，够用且不乱 ✅
 *   · 14px → ~6 条边，干净但边多了会挤
 */
export const CHANNEL_SLOT = 10;

/**
 * ★ 通道的**边界留白** —— 通道不能贴到带边，
 * 要留一点空隙，否则线会擦着节点框走。
 */
const CHANNEL_PAD = 14;

/**
 * ★ 计算一条边的正交路由。
 *
 * @param a         起点节点
 * @param b         终点节点
 * @param slot      通道槽位序号（同一对节点的第 N 条边传 N）
 * @param dir       主干推进方向
 * @param obstacles **障碍** —— 边不能穿过的矩形（中间节点、挂载框）
 *
 * ★ 为什么要障碍这个参数：
 *   「线和节点重叠」的根因是 —— 边从 A 连到 B 时，
 *   **中间横着的那个节点**会被直接穿过。
 *   通道只能解决「边和边重叠」，解决不了「边和节点重叠」。
 */
export function routeOrthogonal(
  a: RouteNode,
  b: RouteNode,
  slot: number,
  dir: 'horizontal' | 'vertical',
  obstacles: Obstacle[] = [],
): EdgeRoute {
  // ══════════════════════════════════════════════════════════
  // 横向模式 —— 主干从左到右
  // ══════════════════════════════════════════════════════════
  if (dir === 'horizontal') {
    const x1 = a.x + a.w; // 从起点右边出发
    const y1 = a.y + a.h / 2;
    const x2 = b.x; // 到终点左边
    const y2 = b.y + b.h / 2;

    // ★ 反向（A 在 B 右边）—— 绕到下方走。
    //   这种情况不多见（链路是单向的），
    //   但「继承 / 实现」边可能是。
    if (x2 < x1) {
      return routeAround(a, b, 'horizontal', obstacles);
    }

    // ── 通道 x —— 在两个节点之间的空隙里 ──
    //   基础位置：空隙中点，再按 slot 偏移
    const gap = x2 - x1;
    const midX = x1 + gap / 2;
    // ★ 通道偏移量 —— 同一对节点的第 N 条边各占一条
    const offset = slot * CHANNEL_SLOT;
    // ★ 通道不能超出空隙（否则会贴到别的节点上）
    const maxOffset = Math.max(0, gap / 2 - CHANNEL_PAD);
    const clampedOffset = Math.min(offset, maxOffset);
    const channelX = midX + clampedOffset;

    // ── ★★★ v32：**避让中间的节点** ★★★
    //
    //   A 和 B **同高**时（最常见 —— 同一带内的节点），
    //   横向段会从中间的节点**正中穿过** ❌
    //
    //   解法：先找一个「安全高度」再横穿。
    const safeY = pickSafeY(y1, y2, x1, x2, obstacles, slot);
  if (safeY === null) {
    // ★ 找不到安全高度 → 退回「原路 + 通道」的最简形态
    //
    //   ★ 但如果 y1 === y2（同一行），这条退路会**横穿中间的节点** ❌
    //     这时候必须绕到整行的外面去。
    const d =
      y1 === y2
        ? buildHorizontalPath(x1, y1, x2, y2, y1 - 16)
        : `M ${x1} ${y1} ` +
          `L ${channelX} ${y1} ` +
          `L ${channelX} ${y2} ` +
          `L ${x2} ${y2}`;
    return {
      d,
      mid: pickMid(
        { x: x1, y: y1 },
        { x: channelX, y: y1 },
        { x: channelX, y: y2 },
        { x: x2, y: y2 },
      ),
      tip: { x: x2, y: y2 },
      angle: 0,
    };
  }

    // ── 路径 ──
    //   A 右 → 垂直到安全高度 → 横穿 → 垂直到 B 的中线 → B 左
    const d = buildHorizontalPath(x1, y1, x2, y2, safeY);

    return {
      d,
      // ★ 标签放**最长那一段**的中点
      mid: pickMid(
        { x: x1, y: y1 },
        { x: x1, y: safeY },
        { x: x2, y: safeY },
        { x: x2, y: y2 },
      ),
      tip: { x: x2, y: y2 },
      // ★ 箭头朝右（0 弧度）
      angle: 0,
    };
  }

  // ══════════════════════════════════════════════════════════
  // 纵向模式 —— 主干从上到下
  // ══════════════════════════════════════════════════════════
  const x1 = a.x + a.w / 2;
  const y1 = a.y + a.h; // 从起点下边出发
  const x2 = b.x + b.w / 2;
  const y2 = b.y; // 到终点上边

  // ★★★ v32：**反向边**（B 在 A 上方）★★★
  //
  //   ★ 纵向模式下 B 在上方 —— 挂载在「上方」的数据体就是这样。
  //     不能用 `routeAround`（它往**右**绕，会撞到同列的节点）。
  //
  //   ★ 正确做法：先**水平**挪到安全 x，
  //     再竖着走到 B 的上边缘，最后水平回到 B 的中线。
  if (y2 < y1) {
    // ★ 安全 x —— 找一条不被任何节点挡住的竖线
    const upX = pickSafeX(x1, x2, y2, y1, obstacles, slot);
    if (upX !== null) {
      const d = buildVerticalPath(x1, y1, x2, y2, upX);
      return {
        d,
        mid: pickMid(
          { x: x1, y: y1 },
          { x: upX, y: y1 },
          { x: upX, y: y2 },
          { x: x2, y: y2 },
        ),
        tip: { x: x2, y: y2 },
        angle: -Math.PI / 2,
      };
    }
    // ★ 找不到安全 x → 退回绕行
    return routeAround(a, b, 'vertical', obstacles);
  }

  // ── 通道 y ──
  const gap = y2 - y1;
  const midY = y1 + gap / 2;
  const offset = slot * CHANNEL_SLOT;
  const maxOffset = Math.max(0, gap / 2 - CHANNEL_PAD);
  const clampedOffset = Math.min(offset, maxOffset);
  const channelY = midY + clampedOffset;

  // ── ★★★ v32：**避让中间的节点** ★★★
  //
  //   纵向模式下，撞人的是**纵向段** ——
  //   它从 y1 拉到 y2，中间的节点会被竖着穿过去 ❌
  //
  //   ★ 关键：纵向段**不能**走 x1 / x2（那两列是节点的**中线**，
  //     正中间有个节点的话必然被穿）。
  //     必须先**横向**挪开，再竖着走。
  //
  //   解法（与横向模式完全对称）：
  //   ① 先**水平**挪到安全 x
  //   ② 竖着走完
  //   ③ 水平回到 B
  const safeX = pickSafeX(x1, x2, y1, y2, obstacles, slot);

  if (safeX === null) {
    // ★ 找不到安全 x → 退回「原路 + 通道」的最简形态
    //
    //   ★ 但如果 x1 === x2（同一列），这条退路会**竖穿中间的节点** ❌
    //     这时候必须绕到整列的外面去。
    const d =
      x1 === x2
        ? buildVerticalPath(x1, y1, x2, y2, x1 - 16)
        : `M ${x1} ${y1} ` +
          `L ${x1} ${channelY} ` +
          `L ${x2} ${channelY} ` +
          `L ${x2} ${y2}`;
    return {
      d,
      mid: pickMid(
        { x: x1, y: y1 },
        { x: x1, y: channelY },
        { x: x2, y: channelY },
        { x: x2, y: y2 },
      ),
      tip: { x: x2, y: y2 },
      angle: Math.PI / 2,
    };
  }

  // ── 路径 ──
  //   ★ 与横向模式对称：**先水平挪开，再竖着走**
  //   A 下 → 水平到安全 x → 竖直到 B 上 → 水平回到 B 的中线
  const parts = [`M ${x1} ${y1}`];

  // ── ① 水平挪到安全 x ──
  if (safeX !== x1) {
    parts.push(`L ${safeX} ${y1}`);
  }

  // ── ② 竖着走到 B 的上边缘 ──
  parts.push(`L ${safeX} ${y2}`);

  // ── ③ 水平回到 B 的中线 ──
  if (safeX !== x2) {
    parts.push(`L ${x2} ${y2}`);
  }
  const d = parts.join(' ');

  return {
    d,
    mid: pickMid(
      { x: x1, y: y1 },
      { x: safeX, y: y1 },
      { x: safeX, y: y2 },
      { x: x2, y: y2 },
    ),
    tip: { x: x2, y: y2 },
    // ★ 箭头朝下（90 弧度）
    angle: Math.PI / 2,
  };
}

/**
 * ★★★ v32：**纵向路径** —— 走安全 x 的那条。
 * ══════════════════════════════════════════════════════════
 *
 * ★ 形状（★ 关键：**先水平，后垂直**）：
 *
 *     A 下
 *      │
 *      └────→ 安全 x ────┐
 *                        │
 *     B 上 ←─────────────┘   ← 竖着走完再水平回来
 *
 * ★ 为什么必须「先水平」：
 *   从 A 的下边缘**先竖着**走的那一段，
 *   走的是 x = A 的**中线** —— 而 A 的中线**正好是中间节点所在的列**，
 *   竖着穿过去必然撞上 ❌
 */
function buildVerticalPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  safeX: number,
): string {
  const parts = [`M ${x1} ${y1}`];

  // ── ① 水平挪到安全 x ──
  if (safeX !== x1) {
    parts.push(`L ${safeX} ${y1}`);
  }

  // ── ② 竖着走到 B 的上边缘 ──
  parts.push(`L ${safeX} ${y2}`);

  // ── ③ 水平回到 B 的中线 ──
  if (safeX !== x2) {
    parts.push(`L ${x2} ${y2}`);
  }

  return parts.join(' ');
}

/**
 * ★ 从候选 x 坐标里挑一个**不撞任何障碍**的（纵向模式用）。
 *
 * ★ 与 `pickSafeY` 完全对称 ——
 *   纵向模式下，问题从「横向段穿节点」变成「纵向段穿节点」，
 *   候选是障碍的**左边缘左侧 8px** 和 **右边缘右侧 8px**。
 */
function pickSafeX(
  x1: number,
  x2: number,
  y1: number,
  y2: number,
  obstacles: Obstacle[],
  slot = 0,
): number | null {
  const candidates = new Set<number>();
  candidates.add(x1);
  candidates.add(x2);
  for (const o of obstacles) {
    // ★ 只考虑**纵向可能穿过**的障碍
    if (o.y + o.h < y1 || o.y > y2) continue;
    candidates.add(o.x - 8);
    candidates.add(o.x + o.w + 8);
  }

  // ★★★ v32：**兜底候选 —— 整列的左右外侧** ★★★
  //
  //   ★ 问题（真实案例 · 纵向模式）：
  //     纵向布局把节点排在**同一列**里 ——
  //     A 在上、B 在下、中间横着一个 C（三者 x 范围几乎相同）。
  //     此时「C 的左边缘 / 右边缘」都还在**这一列里面**，
  //     从那儿竖着走仍然会撞到 C 或它的邻居 ❌
  //
  //   ★ 解法：把候选扩到**整列的外侧** ——
  //     从列的左边绕出去，竖着走完再绕回来。
  if (obstacles.length) {
    let minX = Infinity;
    let maxX = -Infinity;
    for (const o of obstacles) {
      if (o.y + o.h < y1 || o.y > y2) continue;
      minX = Math.min(minX, o.x);
      maxX = Math.max(maxX, o.x + o.w);
    }
    if (minX !== Infinity) {
      candidates.add(minX - 16);
      candidates.add(maxX + 16);
    }
  }

  if (candidates.size <= 1) {
    return candidates.size ? (candidates.values().next().value as number) : null;
  }

  const sorted = [...candidates].sort(
    (a, b) =>
      Math.min(Math.abs(a - x1), Math.abs(a - x2)) -
      Math.min(Math.abs(b - x1), Math.abs(b - x2)),
  );

  for (const cx of sorted) {
    if (!hitsAnyX(cx, y1, y2, obstacles)) {
      // ★ 按槽位偏移 —— 与 `pickSafeY` 对称
      const offset = slot * CHANNEL_SLOT;
      if (offset === 0) return cx;
      const right = cx + offset;
      if (!hitsAnyX(right, y1, y2, obstacles)) return right;
      const left = cx - offset;
      if (!hitsAnyX(left, y1, y2, obstacles)) return left;
      return cx;
    }
  }
  return null;
}

/**
 * ★ 反向边 —— 起点在终点的「后面」。
 *
 * ★ 画法：从起点出发 → 先往下（横向模式）/往右（纵向模式）让开
 *   → 再走横向 → 最后进终点。
 *
 * ★ 为什么要专门处理：
 *   `继承` / `实现` 边可能是反向的
 *   （子类在右、父类在左 —— 按「子类→父类」的语义画就是这样）。
 *   硬套正向的算法会画出一条**穿过节点**的线。
 */
function routeAround(
  a: RouteNode,
  b: RouteNode,
  dir: 'horizontal' | 'vertical',
  obstacles: Obstacle[] = [],
): EdgeRoute {
  if (dir === 'horizontal') {
    // 从 A 的**下边**出发，绕到 B 的**下边**
    const x1 = a.x + a.w / 2;
    const y1 = a.y + a.h;
    const x2 = b.x + b.w / 2;
    const y2 = b.y + b.h;
    // ★ 让开线走在两个节点**下方**的最大底边再往下一点
    let bottom = Math.max(y1, y2) + 24;

    // ★★★ v32：**绕行也要避让障碍** ★★★
    //   一直往下挪，直到三段线都不撞障碍为止。
    for (let i = 0; i < 60; i++) {
      let hit = false;
      for (const o of obstacles) {
        if (
          segmentHitsObstacle(x1, bottom, x2, bottom, o) ||
          segmentHitsObstacle(x1, y1, x1, bottom, o) ||
          segmentHitsObstacle(x2, bottom, x2, y2, o)
        ) {
          hit = true;
          break;
        }
      }
      if (!hit) break;
      bottom += 14;
    }

    const d =
      `M ${x1} ${y1} ` +
      `L ${x1} ${bottom} ` +
      `L ${x2} ${bottom} ` +
      `L ${x2} ${y2}`;
    return {
      d,
      mid: { x: (x1 + x2) / 2, y: bottom },
      tip: { x: x2, y: y2 },
      angle: Math.PI / 2,
    };
  }
  // 纵向模式 —— 从 A 的**右边**出发，绕到 B 的右边
  const x1 = a.x + a.w;
  const y1 = a.y + a.h / 2;
  const x2 = b.x + b.w;
  const y2 = b.y + b.h / 2;

  // ★★★ v32：**绕行也要避让障碍** ★★★
  //   绕行线走在**整列的右边** —— 那儿不该有任何节点。
  //   如果右边还有节点（这一列塞满了），就继续往外让。
  let right = Math.max(x1, x2) + 24;
  for (let i = 0; i < 60; i++) {
    let hit = false;
    for (const o of obstacles) {
      if (
        segmentHitsObstacle(x1, y1, right, y1, o) ||
        segmentHitsObstacle(right, y1, right, y2, o) ||
        segmentHitsObstacle(right, y2, x2, y2, o)
      ) {
        hit = true;
        break;
      }
    }
    if (!hit) break;
    right += 14;
  }

  const d =
    `M ${x1} ${y1} ` +
    `L ${right} ${y1} ` +
    `L ${right} ${y2} ` +
    `L ${x2} ${y2}`;
  return {
    d,
    mid: { x: right, y: (y1 + y2) / 2 },
    tip: { x: x2, y: y2 },
    angle: 0,
  };
}

/**
 * ★ 挑一个最适合放标签的点 —— **最长那一段的中点**。
 *
 * ★ 为什么：
 *   标签贴在短段上会被拐角盖住；
 *   贴在最长段的中间最醒目。
 *
 * ★ 参数是**可变参** —— 路径的段数不固定
 *   （4 点的简版 / 5 点的避让版）。
 */
function pickMid(
  ...pts: { x: number; y: number }[]
): { x: number; y: number } {
  const segs: { a: { x: number; y: number }; b: { x: number; y: number } }[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    segs.push({ a: pts[i]!, b: pts[i + 1]! });
  }
  if (!segs.length) return pts[0] ?? { x: 0, y: 0 };
  let best = segs[0]!;
  let bestLen = -1;
  for (const s of segs) {
    const len = Math.abs(s.b.x - s.a.x) + Math.abs(s.b.y - s.a.y);
    if (len > bestLen) {
      bestLen = len;
      best = s;
    }
  }
  return {
    x: (best.a.x + best.b.x) / 2,
    y: (best.a.y + best.b.y) / 2,
  };
}

/**
 * ★★★ v32：**横向路径** —— 走安全高度的那条。
 * ══════════════════════════════════════════════════════════
 *
 * ★ 形状（★ 关键：**先垂直，后水平**）：
 *
 *     A 右
 *      │
 *      │          ← ① 贴着 A 的右边缘垂直挪到安全高度
 *      │
 *      └──────────→──────────────────┐   ← ② 在安全高度上横穿
 *                                     │
 *      B 左 ←─────────────────────────┘   ← ③ 贴着 B 的左边缘垂直下来
 *
 * ★ 为什么必须「先垂直」而不是「先水平」：
 *   从 A 的右边缘**先水平**走出去的那一段，
 *   走的是 y = A 的中线 —— 而 A 的中线**正好是中间节点所在的高度**，
 *   横穿过去必然撞上 ❌
 *
 *   先垂直挪到安全高度，再横穿，就完全避开了 ❌
 *
 * ★ 为什么垂直段贴在节点边缘而不是通道：
 *   垂直段只有 x = A 的右边缘这一条线 —— 它从 A 的**侧边**走过，
 *   不会撞到 A 自己（障碍判定里排除了端点）。
 *   而横穿段在安全高度上，中间没有节点。
 */
function buildHorizontalPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  safeY: number,
): string {
  const parts = [`M ${x1} ${y1}`];

  // ── ① 垂直挪到安全高度 ──
  if (y1 !== safeY) {
    parts.push(`L ${x1} ${safeY}`);
  }

  // ── ② 在安全高度上横穿 ──
  parts.push(`L ${x2} ${safeY}`);

  // ── ③ 垂直挪到 B 的中线 ──
  if (y2 !== safeY) {
    parts.push(`L ${x2} ${y2}`);
  }

  return parts.join(' ');
}

/**
 * ★★★ v32：**通道分配** —— 给每条边一条独立的走线位置。
 * ══════════════════════════════════════════════════════════
 *
 * ★ 输入：所有边 + 节点表
 * ★ 输出：`edgeId → 槽位序号`
 *
 * ★ 算法（精细版）：
 *   ① 按「起点带 → 终点带」分组
 *      —— 同一组里的边**共享同一段通道**，要互相让开
 *   ② 组内按**稳定键**排序（from, to, 原始序号）
 *      —— 保证每次渲染位置稳定
 *   ③ 组内第 N 条边 → 槽位 N
 *
 * ★ 为什么按「带」分组而不是按「节点对」：
 *   两条边 `A→C` 和 `B→D`（A/B 在同一带，C/D 在下一带）
 *   它们的垂直段会**穿过同一段空间** —— 必须让开。
 *   按节点对分组的话它们各自都是槽位 0，就重叠了。
 */
export function allocateChannels(
  edges: { from: string; to: string; key: string }[],
  bandOf: (id: string) => number,
): Map<string, number> {
  // ── ① 按「起点带 → 终点带」分组 ──
  const groups = new Map<string, string[]>();
  for (const e of edges) {
    const fromBand = bandOf(e.from);
    const toBand = bandOf(e.to);
    // ★ 规范键 —— 小的带在前，保证 A→C 和 C→A 归同一组
    const key =
      fromBand <= toBand ? `${fromBand}->${toBand}` : `${toBand}->${fromBand}`;
    const list = groups.get(key) ?? [];
    list.push(e.key);
    groups.set(key, list);
  }

  // ── ② 组内稳定排序 ──
  const order = new Map(edges.map((e, i) => [e.key, i]));
  for (const list of groups.values()) {
    list.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  }

  // ── ③ 分配槽位 ──
  const slots = new Map<string, number>();
  for (const list of groups.values()) {
    list.forEach((key, i) => {
      slots.set(key, i);
    });
  }
  return slots;
}

// ══════════════════════════════════════════════════════════
// ★★★ v32：**障碍避让** —— 边绕开挂载节点
// ══════════════════════════════════════════════════════════

/**
 * ★ 一个**障碍** —— 边不能穿过的矩形。
 *
 * ★ 用途：挂载节点（数据体 / 支撑层）。
 *   它们横切摆开在主干**上方 / 下方**，
 *   而主干之间的边是**横向**穿过的 ——
 *   不避让就必然从挂载框里穿过去 ❌
 */
export interface Obstacle {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * ★ 一条线段是否与障碍相交。
 *
 * ★ 用「线段穿过的行/列」来判 ——
 *   水平线段：检查它的 y 是否落在 [obstacle.y, obstacle.y+h] 内，
 *             且 x 区间与 [obstacle.x, obstacle.x+w] **有重叠**。
 *   垂直线段：对称。
 */
function segmentHitsObstacle(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  o: Obstacle,
): boolean {
  const loX = Math.min(x1, x2);
  const hiX = Math.max(x1, x2);
  const loY = Math.min(y1, y2);
  const hiY = Math.max(y1, y2);

  // ★ 矩形与线段包围盒有交集才可能撞上
  if (hiX < o.x || loX > o.x + o.w) return false;
  if (hiY < o.y || loY > o.y + o.h) return false;

  // ★ 水平线段 —— y 必须在矩形的高度范围内
  if (y1 === y2) {
    return y1 > o.y && y1 < o.y + o.h;
  }
  // ★ 垂直线段 —— x 必须在矩形的宽度范围内
  if (x1 === x2) {
    return x1 > o.x && x1 < o.x + o.w;
  }
  return false;
}

/**
 * ★★★ v32：**带障碍的路由** —— 横向模式下让边绕开挂载框。
 * ══════════════════════════════════════════════════════════
 *
 * ★ 问题（真实布局）：
 *
 *   横向模式里，数据体横切摆在主干**上方**：
 *
 *     ┌──────────────┐        ┌──────────────┐
 *     │ PoolCreateReq│        │ PoolDetailVO │   ← 挂载行
 *     └──────────────┘        └──────────────┘
 *              ┌────────────────┐
 *              │ PoolService    │                 ← 主干
 *              └────────────────┘
 *
 *   主干之间的横向边如果走 y = 主干中线，
 *   正好从挂载框**中间穿过** ❌
 *
 * ★ 解法：**分两段走** ——
 *   ① 从起点垂直挪到「安全高度」
 *   ② 横向穿过
 *   ③ 再垂直回到终点
 *
 * ★ 「安全高度」怎么找：
 *   扫一遍候选高度（障碍的上下边缘外侧 + 少量偏移），
 *   取**第一个不撞任何障碍**的。
 */
export function routeOrthogonalAvoiding(
  a: RouteNode,
  b: RouteNode,
  slot: number,
  dir: 'horizontal' | 'vertical',
  obstacles: Obstacle[] = [],
): EdgeRoute {
  // ★ v32 起，避让逻辑已经并进 `routeOrthogonal` ——
  //   因为「避开中间节点」和「避开挂载框」是**同一件事**：
  //   都是「别穿过这个矩形」。
  return routeOrthogonal(a, b, slot, dir, obstacles);
}

/**
 * ★ 从候选高度里挑一个**不撞任何障碍**的。
 *
 * ★ 候选高度从哪来：
 *   ① 起点 / 终点的中线（y1 / y2）—— 原始路径
 *   ② 每个障碍的**上边缘上方 8px** 和 **下边缘下方 8px**
 *      —— 从障碍的「缝」里钻过去
 *
 * ★ 返回 null 表示所有候选都不行 —— 调用方退回普通路由。
 */
function pickSafeY(
  y1: number,
  y2: number,
  x1: number,
  x2: number,
  obstacles: Obstacle[],
  slot = 0,
): number | null {
  // ── 候选集 ──
  const candidates = new Set<number>();
  candidates.add(y1);
  candidates.add(y2);
  for (const o of obstacles) {
    // ★ 只考虑**横向可能穿过**的障碍
    if (o.x + o.w < x1 || o.x > x2) continue;
    candidates.add(o.y - 8);
    candidates.add(o.y + o.h + 8);
  }

  // ★★★ v32：**兜底候选 —— 整行的上下外侧** ★★★
  //
  //   ★ 问题（真实案例 · 横向模式）：
  //     同一带内的节点排在**同一行**里 ——
  //     A 在左、B 在右、中间横着一个 C（三者 y 范围几乎相同）。
  //     此时「C 的上边缘 / 下边缘」都还在**这一行里面**，
  //     从那儿横着走仍然会撞到 C 或它的邻居 ❌
  //
  //   ★ 解法：把候选扩到**整行的外侧** ——
  //     从行的上边绕出去，横着走完再绕回来。
  if (obstacles.length) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const o of obstacles) {
      if (o.x + o.w < x1 || o.x > x2) continue;
      minY = Math.min(minY, o.y);
      maxY = Math.max(maxY, o.y + o.h);
    }
    if (minY !== Infinity) {
      candidates.add(minY - 16);
      candidates.add(maxY + 16);
    }
  }

  if (candidates.size <= 1) {
    // ★ 只有一个候选（y1 === y2 且没障碍）—— 不用绕
    return candidates.size ? (candidates.values().next().value as number) : null;
  }

  // ★ 按「离原路径越近越好」排序 ——
  //   偏离原路径越少，视觉上越自然。
  const sorted = [...candidates].sort(
    (a, b) =>
      Math.min(Math.abs(a - y1), Math.abs(a - y2)) -
      Math.min(Math.abs(b - y1), Math.abs(b - y2)),
  );

  for (const cy of sorted) {
    // ★ 检查整条水平段（从 x1 到 x2）
    let hit = false;
    for (const o of obstacles) {
      if (segmentHitsObstacle(x1, cy, x2, cy, o)) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      // ★★★ v32：**按槽位偏移** ★★★
      //   同一组的多条边要**各自占一条高度**，
      //   否则它们会画在完全相同的位置（重叠）。
      //
      //   ★ 但偏移后必须**重新验证** —— 偏移可能正好撞上别的障碍。
      const offset = slot * CHANNEL_SLOT;
      if (offset === 0) return cy;
      // ↑ 往下偏移（更远离主干中线）
      const lower = cy + offset;
      if (!hitsAny(lower, x1, x2, obstacles)) return lower;
      // ↓ 往上偏移
      const upper = cy - offset;
      if (!hitsAny(upper, x1, x2, obstacles)) return upper;
      // ★ 都不行 → 用原高度（宁可重叠也不穿节点）
      return cy;
    }
  }
  return null;
}

/** ★ 某个高度上有没有障碍。 */
function hitsAny(
  y: number,
  x1: number,
  x2: number,
  obstacles: Obstacle[],
): boolean {
  for (const o of obstacles) {
    if (segmentHitsObstacle(x1, y, x2, y, o)) return true;
  }
  return false;
}

/** ★ 某个 x 坐标上有没有障碍（纵向段）。 */
function hitsAnyX(
  x: number,
  y1: number,
  y2: number,
  obstacles: Obstacle[],
): boolean {
  for (const o of obstacles) {
    if (segmentHitsObstacle(x, y1, x, y2, o)) return true;
  }
  return false;
}
