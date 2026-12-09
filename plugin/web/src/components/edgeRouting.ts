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

/**
 * ★★★ v33：**箭头落点 + 切入方向** —— 让箭头**永远贴着节点、方向正确** ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 问题（用户反馈）：
 *   「service 层到基础层的线条和对应的**箭头分离了**」
 *
 * ★ 根因（不是「指向 node 名称」的问题）：
 *   箭头是 SVG `markerEnd` 画的 ——
 *   `orient="auto-start-reverse"` 会让箭头**跟着路径最后一段的切线方向**。
 *
 *   而旧实现里，最后一段的方向**经常是错的**：
 *     · 纵向**反向**（B 在 A 上方）→ 最后一段是 `L x2 y2`（**水平**），
 *       而 `x2 = b.x + b.w/2`（目标**水平中心**）、`y2 = b.y`（目标**上边缘**）
 *       → 箭头**水平朝右**戳进节点顶边，
 *         但线是从**下面**上来的 → **箭头和线分离** ❌
 *     · 横向**反向** → 最后一段水平朝右，但 B 在**左边** → 箭头朝错 ❌
 *
 * ★ 解法（**不依赖节点名称，纯几何**）：
 *   把路径的**最后一段**改成**垂直于目标边界**地刺进去 ——
 *   落点落在目标节点的**边界上**，方向和线一致 ✅
 *
 *   横向正向：落点 = B 的**左边缘**，方向 = 从左往右
 *   横向反向：落点 = B 的**右边缘**，方向 = 从右往左
 *   纵向正向：落点 = B 的**上边缘**，方向 = 从上往下
 *   纵向反向：落点 = B 的**下边缘**，方向 = 从下往上
 */
export interface EdgeApproach {
  /** 箭头尖端在目标节点**边界上**的坐标。 */
  tip: { x: number; y: number };
  /** 箭头指向（弧度）—— 0=右 π/2=下 π=左 -π/2=上。 */
  angle: number;
  /**
   * ★★★ v33：**路径真正的终点** —— 比 `tip` **往回缩** `ARROW_GAP`。
   *
   *   ★ 为什么要缩：
   *     线**正好终止在**节点边框上，
   *     几何判定会算成「碰到节点」❌。
   *     往回缩 2px 后：
   *       · 线**不碰**框 ✅
   *       · 箭头（marker 约 7px）**盖住**这段间隙，
   *         尖端仍**落在边框上** ✅
   */
  end: { x: number; y: number };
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
 * ★★★ v33：**箭头与节点边界的间隙** —— 线不要**正好压**在边框上。
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 为什么需要：
 *   线如果**正好终止在**节点边框上，
 *   在几何判定里会被算成「**碰到**节点」❌
 *   （视觉上也是「线压在框线上」）。
 *
 * ★ 取 2px 的理由：
 *   · 2px 足够小 —— 肉眼看不出来是「有空隙」
 *   · 但箭头（marker 约 7px 长）会**盖住**这段间隙 ——
 *     箭头的尖端仍然**落在节点边框上** ✅
 *     所以「线不碰框、箭头贴着框」两件事同时成立 ✅
 */
const ARROW_GAP = 2;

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
    // ★★★ v33：**终点接入口由几何决定** ★★★
    //
    //   ★ 正向（B 在 A 右边）→ 接入口 = B 的**左边缘**，箭头朝右 ✅
    //   ★ 反向（B 在 A 左边）→ 接入口 = B 的**右边缘**，箭头朝左 ✅
    //     —— 纯几何，不看节点名字
    const approach = targetApproach(b, a, 'horizontal');
    const x2 = approach.tip.x; // ★ 正向 = b.x，反向 = b.x + b.w
    const y2 = approach.tip.y;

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
    //
    // ★★★ v34：**兜底路径的落点 / 方向也必须自洽** ✅
    //   两条退路的**最后一段方向不同** ——
    //     ① `buildHorizontalPath`：最后一段是 `L x2 safeY → L x2 y2`（**竖直**）
    //     ② 通道形态：最后一段是 `L channelX y2 → L approach.end.x y2`（**水平**）
    //   所以接入口要**分别**按真实方向算 ✅
    let d: string;
    let fallbackApproach: EdgeApproach;
    if (y1 === y2) {
      d = buildHorizontalPath(x1, y1, x2, y2, y1 - 16);
      fallbackApproach = finalApproach(b, x2, y1 - 16, x2, y2);
    } else {
      d =
        `M ${x1} ${y1} ` +
        `L ${channelX} ${y1} ` +
        `L ${channelX} ${y2} ` +
        `L ${approach.end.x} ${y2}`;
      fallbackApproach = finalApproach(b, channelX, y2, approach.end.x, y2);
    }
    return {
      d,
      mid: pickMid(
        { x: x1, y: y1 },
        { x: channelX, y: y1 },
        { x: channelX, y: y2 },
        { x: approach.end.x, y: y2 },
      ),
      tip: fallbackApproach.tip,
      angle: fallbackApproach.angle,
    };
  }

    // ── ★★★ v32 修正：**垂直段也要避开障碍** ★★★
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（用户反馈）：
    //     「连接数据体的线条也是**直接和数据体覆盖了**」
    //
    //   ★ 根因：
    //     `pickSafeY` 只检查了**水平段**（x1→x2 那一条），
    //     **垂直段完全没查** ❌
    //
    //     而数据体行摆在主干**上方 / 下方** ——
    //     从 A 的右边缘垂直到安全高度这一段，
    //     正好会**穿过**挂在 A 上方/下方的数据体框。
    //
    //   ★ 解法：
    //     垂直段改成**先水平挪开**再垂直走
    //     （和纵向模式的 `buildVerticalPath` 完全对称）。
    const startX = nudgeClearX(x1, y1, safeY, obstacles);
    const endX = nudgeClearX(x2, safeY, y2, obstacles);

    if (startX === null || endX === null) {
      // ★ 找不到干净的竖线 → 退回「原路 + 通道」的最简形态
      //
      // ★★★ v34：**兜底路径的落点 / 方向也必须自洽** ✅
      //   最后一段是 `L channelX y2 → L x2 y2`（**水平**的）——
      //   落点必须在目标的**左/右边缘**，箭头朝右或朝左 ✅
      const d =
        `M ${x1} ${y1} ` +
        `L ${channelX} ${y1} ` +
        `L ${channelX} ${y2} ` +
        `L ${x2} ${y2}`;
      const fallbackApproach = finalApproach(b, channelX, y2, x2, y2);
      return {
        d,
        mid: pickMid(
          { x: x1, y: y1 },
          { x: channelX, y: y1 },
          { x: channelX, y: y2 },
          { x: x2, y: y2 },
        ),
        tip: fallbackApproach.tip,
        angle: fallbackApproach.angle,
      };
    }
    // ── 路径 ──
    //   A 右 →（横挪让开）→ 垂直到安全高度 → 横穿
    //   → 垂直到 B 的中线 →（横挪回来）→ B 左
    //
    // ★★★ v33：**最后一段水平刺进 B 的左边缘** ★★★
    //
    //   ★ 最后一段必须**非退化**且**水平的、朝右的** →
    //     `marker orient="auto"` 让箭头**朝右**，
    //     落点 = B 的**左边缘** → 箭头**贴着节点** ✅
    //
    //   ★★★ 关键：**竖线不能落在 x2 上** ★★★
    //
    //   ★ 问题（实测 · 残留案例）：
    //     `nudgeClearX(x2, safeY, y2, obstacles)` 常常**原样返回 x2** ——
    //     于是路径变成 `… L x2 safeY → L x2 y2`，
    //     最后一段是**竖直**的 → 箭头**朝下**戳在节点的左边缘 ❌
    //     （节点在**下方**，但箭头指着它的左边缘中点）
    //
    //   ★ 解法：竖线**必须留在 x2 左边** ——
    //     保证最后一段是一段**真正朝右**的水平线 ✅
    const finalX = endX < x2 ? endX : x2 - 2;

    // ★★★ v33：**接入口那一段也要干净** ★★★
    //
    //   ★ `finalX → x2` 这段水平线通向 B 的接入口 ——
    //     它同样可能**擦到别的节点** ❌
    //   ★ 查一下：脏了就退回「绕行」路线 ✅
    let entryBlocked = false;
    for (const o of obstacles) {
      if (segmentHitsObstacle(finalX, y2, x2, y2, o)) {
        entryBlocked = true;
        break;
      }
    }
    if (entryBlocked) {
      return routeAround(a, b, 'horizontal', obstacles);
    }

    // ★★★ v34：**接入口由「真实最后一段」决定** ★★★
    //
    //   ★ 最后一段是 `L finalX y2 → L x2 y2`（**水平**的）——
    //     `finalX` 被强制留在 `x2` 左边 2px，
    //     所以这一段**永远朝右**（正向）或朝左（反向）✅
    //
    //   ★ 用 `finalApproach()` 反推落点 + 箭头角度 ——
    //     落点和方向**永远自洽** ✅
    const hApproach = finalApproach(b, finalX, y2, x2, y2);

    const d =
      `M ${x1} ${y1} ` +
      `L ${startX} ${y1} ` +
      `L ${startX} ${safeY} ` +
      `L ${finalX} ${safeY} ` +
      `L ${finalX} ${y2} ` +
      `L ${x2} ${y2}`;

    return {
      d,
      // ★ 标签放**最长那一段**的中点
      mid: pickMid(
        { x: x1, y: y1 },
        { x: startX, y: y1 },
        { x: startX, y: safeY },
        { x: finalX, y: safeY },
        { x: finalX, y: y2 },
        { x: x2, y: y2 },
      ),
      tip: hApproach.tip,
      // ★ 箭头朝右（0 弧度）或朝左（π 弧度）—— 按实际来路决定
      angle: hApproach.angle,
    };
  }

  // ══════════════════════════════════════════════════════════
  // 纵向模式 —— 主干从上到下
  // ══════════════════════════════════════════════════════════
  const x1 = a.x + a.w / 2;
  const y1 = a.y + a.h; // 从起点下边出发
  const x2 = b.x + b.w / 2;
  // ★★★ v33：**把 A / B 自己也算成障碍** ★★★
  //
  //   ★ 问题（实测 · 残留案例）：
  //     障碍列表里**排除了 A 和 B**（它们是这条边的两端），
  //     于是锚点竖线可以**笔直穿过 A 自己** ❌
  //
  //     实测：`AuthService` 的锚点竖线在 x=-2605.75
  //     从 y=345 拉到 y=111 ——
  //     而 x=-2605.75 **就在 AuthService 自己的框里**
  //     （x=-2681..-2491）❌
  //
  //   ★ 解法：找竖线时把 A / B 也算进去 ✅
  //     —— 只用于**找竖线**，
  //     水平段仍可以贴着它们的边缘走（那是接入口）✅
  const selfBoxes: Obstacle[] = [
    { x: a.x, y: a.y, w: a.w, h: a.h },
    { x: b.x, y: b.y, w: b.w, h: b.h },
  ];
  const verticalObstacles = obstacles.concat(selfBoxes);
  // ★★★ v33：**终点接入口由几何决定** ★★★
  //
  //   ★ 反向时（B 在 A 上方）接入口是 B 的**下边缘** ——
  //     不是旧代码的 `b.y`（上边缘）❌
  //
  //   ★ 为什么要分「正向 / 反向」：
  //     线从**下面**上来的，就该从**下边缘**进、箭头**朝上** ——
  //     否则箭头会**水平**戳进节点顶边，和线分离 ❌
  //
  //   ★ 下面用 `targetApproach()` 统一算 —— 纯几何，不看节点名字 ✅
  const approach = targetApproach(b, a, 'vertical');
  const y2 = approach.tip.y; // ★ 正向 = b.y（���边缘），反向 = b.y + b.h（下边缘）

  // ★★★ v32：**反向边**（B 在 A 上方）★★★
  //
  //   ★ 纵向模式下 B 在上方 —— 挂载在「上方」的数据体就是这样。
  //     不能用 `routeAround`（它往**右**绕，会撞到同列的节点）。
  //
  //   ★ 正确做法：先**水平**挪到安全 x，
  //     再竖着走到 B 的下边缘。
  if (y2 < y1) {
    // ★ 安全 x —— 找一条不被任何节点挡住的竖线
    const upX = pickSafeX(x1, x2, y2, y1, obstacles, slot);
    if (upX !== null) {
      // ★★★ v32 修正：**水平段也要避开障碍** ★★★
      // ══════════════════════════════════════════════════════════
      //
      //   ★ 问题（纵向模式实测）：
      //     `buildVerticalPath` 的两段**水平线**
      //     （`y1` 处从 x1 到 upX、`y2` 处从 upX 到 x2）
      //     **完全没查障碍** ❌
      //
      //     而纵向布局把节点排在**同一行**里 ——
      //     那条水平线会**笔直穿过一整排节点** ❌
      //
      //   ★ 解法：水平段先**垂直挪开**再水平走
      //     （和正向分支、横向模式完全对称）。
      //
      // ★★★ v32 修正：**先定水平车道，再定竖线** ★★★
      // ══════════════════════════════════════════════════════════
      //
      //   ★ 为什么顺序重要：
      //     竖线要避开的高度范围 = **两条水平车道之间**，
      //     而车道是**先定**的 ——
      //     如果先定竖线（按 y2..y1 算），它检查的高度范围
      //     和实际要走的**不一致** ❌
      //     于是「检查时干净、实际走时撞上」——
      //     实测就是 `ResetPasswordRequest` 被穿过 ❌
      const upStartY = nudgeClearY(y1, x1, upX, obstacles);
      // ★★★ v33：**接入口的横车道落在「间隙点」上** ★★★
      //
      //   ★ 反向时接入口 = B 的**下边缘**（`y2 = b.y + b.h`）——
      //     线是从**下面**上来的，所以车道要落在边框**下方** 2px，
      //     最后一段再**朝上**刺进边框 ✅
      //
      //   ★ 为什么落在间隙点而不是边框：
      //     最后一段必须**从车道指向边框** ——
      //     车道若落在边框上，最后一段会「退回来」，箭头方向就反了 ❌
      const upEndY = nudgeClearY(approach.end.y, upX, x2, obstacles);
      if (upStartY !== null && upEndY !== null) {
        // ★★★ v33：**接入口按「实际来路」选** ★★★
        //
        //   ★ 问题（纵向模式实测 · 残留案例）：
        //     `targetApproach` 按**起点位置**决定接入口，
        //     但**两个节点可能在垂直方向上重叠** ——
        //     「起点在上」不代表「线从上面来」❌
        //
        //     实测：源底边 y=345、目标顶边 y=336（**重叠**），
        //     而接入口车道被挤到 y=509（在目标**下面**）→
        //     线从**下面**往上戳**上边缘** → 箭头指着框外 ❌
        //
        //   ★ 解法：看**接入口车道**（`upEndY`）实际在哪一侧 ✅
        const upLaneApproach = approachByLane(b, upEndY, false);
        // ★ 车道要按**新的接入口**重算 ✅
        let upEntryY = upEndY;
        if (upLaneApproach.end.y !== approach.end.y) {
          const recomputed = nudgeClearY(upLaneApproach.end.y, upX, x2, obstacles);
          if (recomputed !== null) upEntryY = recomputed;
        }
        // ══════════════════════════════════════════════════════════
        // ★★★ v32 修正：**起点的「锚点竖线」也要干净** ★★★
        // ══════════════════════════════════════════════════════════
        //
        //   ★ 问题（纵向模式实测 · 最后一类残留）：
        //     路径的第一段**竖线**（在 x1 上，从 y1 到 upStartY）
        //     **从来没被检查过** ❌
        //
        //     而 `x1 = a.x + a.w / 2`（节点的**水平中线**）——
        //     同一列里**相邻的节点**正好压在这个 x 上，
        //     于是这条短短的竖线就**穿过了邻居** ❌
        //
        //   ★ 解法：锚点竖线也要用 `nudgeClearX` 找干净的位置。
        //
        // ★★★ v33：**「起点那截水平线」也要干净** ★★★
        //
        //   ★ 问题（纵向模式实测 · 残留案例）：
        //     锚点竖线挪开后，路径是
        //     `M x1 y1 → L anchorX y1 → L anchorX laneY → …`
        //     其中 `x1 → anchorX` 这段**水平线**在 `y1`（源节点的下边缘）
        //     —— 而同一行里**相邻的节点**正好压在这个高度上，
        //     于是这条短短的水平线**穿过了邻居** ❌
        //
        //     实测：`InternalScheduleInvoker` 的
        //     `y = 197` 那截横线，从 x=-366 走到 x=-266，
        //     穿过了 `InternalScheduleInvoker` 自己 ❌
        //
        //   ★ 解法：找锚点 x 时，**同时**要求
        //     ① 该 x 上的**竖线**干净
        //     ② `x1 → 锚点` 这截**水平线**也干净 ✅
        const upAnchorLo = Math.min(y1, upStartY);
        const upAnchorHi = Math.max(y1, upStartY);
        // ★★★ v34：**锚点必须有兜底** —— 不许出现 `null` ★★★
        //
        //   ★ 问题（纵向模式实测 · 浏览器里看到的字面量 `null`）：
        //     `anchorWithClearEntry()` 在**找不到合格锚点**时返回 `null`，
        //     而旧代码**直接把 null 拼进了 d 属性** ——
        //     `M -705 752 L null 752 L null 752 …`
        //     → SVG 解析失败，**整条边都画不出来** ❌
        //
        //   ★ 解法：**三级兜底** ✅
        //     ① `anchorWithClearEntry` —— 竖线 + 入口横线都干净（最优）
        //     ② `nudgeClearX` —— 只要竖线干净（次优）
        //     ③ `x1` —— 实在找不到就用原位（宁可擦边也不画不出来）
        const upAnchorX =
          anchorWithClearEntry(
            x1,
            y1,
            upAnchorLo,
            upAnchorHi,
            verticalObstacles,
          ) ??
          nudgeClearX(x1, upAnchorLo, upAnchorHi, verticalObstacles) ??
          x1;

        // ══════════════════════════════════════════════════════════
        // ★★★ v32 修正：**车道要用「真实跨度」重新校验** ★★★
        // ══════════════════════════════════════════════════════════
        //
        //   ★ 问题（纵向模式实测 · 真正的最后一块）：
        //     上面算 `upStartY` 时，检查的 x 范围是 `[x1, upX]`。
        //     但**实际画的**水平段是 `[upAnchorX, upX]` ——
        //     而 `upAnchorX` 已经被锚点竖线**挪走了**，
        //     可能落在 `[x1, upX]` 之外 ❌
        //
        //     实测：`x1 = -366`（节点中线）、
        //     `upAnchorX = -265.93`（挪到了 AuthController 右侧）、
        //     `upX = -2576`。
        //     检查范围 `[-2576, -366]` **不含** AuthController
        //     的 x 范围 `[-461, -271]`（因为 -271 > -366）→
        //     于是判定「干净」❌
        //     但实际水平段 `[-2576, -265.93]` **横穿它** ❌
        //
        //   ★ 解法：用**真实跨度** `[upAnchorX, upX]` 重新校验车道，
        //     脏了就重挑车道（并顺带重挑锚点）。
        let laneY = upStartY;
        let anchorX = upAnchorX;
        let ok = isClearY(laneY, anchorX, upX, obstacles);
        if (!ok) {
          const retry = nudgeClearY(laneY, anchorX, upX, obstacles);
          if (retry !== null) {
            laneY = retry;
            ok = isClearY(laneY, anchorX, upX, obstacles);
          }
        }
        if (!ok) {
          // ★ 重挑锚点（锚点变了，跨度也变了）
          const aLo = Math.min(y1, laneY);
          const aHi = Math.max(y1, laneY);
          const retryAnchor = nudgeClearX(x1, aLo, aHi, obstacles);
          if (retryAnchor !== null) {
            anchorX = retryAnchor;
            ok = isClearY(laneY, anchorX, upX, obstacles);
          }
        }

        if (ok) {
          const laneLo = Math.min(laneY, upEntryY);
          const laneHi = Math.max(laneY, upEntryY);
          const cleanUpX =
            nudgeClearX(upX, laneLo, laneHi, verticalObstacles) ?? upX;

          // ★★★ v33：**接入口车道要用「真实跨度」校验** ★★★
          //
          //   ★ 问题（实测 · 残留案例）：
          //     `upEndY` 算的时候检查的 x 范围是 `[upX, x2]`，
          //     但**实际画的**水平段是 `[finalUpX, x2]` ——
          //     而 `finalUpX` 可能被挪到**很远**的地方 ❌
          //
          //     实测：`AuthService` 的接入口车道在 y=259，
          //     水平段从 x=-2486 一直拉到 x=-3673 ——
          //     而 `AuthService` 自己就在 x=-2681..-2491、y=188..345
          //     → 这条横线**笔直穿过它** ❌
          //
          //   ★ 解法：用**真实跨度** `[anchorX, x2]` 重新校验 ✅
          let upEntryY2 = upEntryY;
          if (!isClearY(upEntryY2, anchorX, x2, obstacles)) {
            const retry = nudgeClearY(upEntryY2, anchorX, x2, obstacles);
            if (retry !== null) {
              upEntryY2 = retry;
            }
          }

          // ★★★ v33：**接入口按「实际来路」选** ★★★
          //
          //   ★ 问题（纵向模式实测 · 残留案例）：
          //     反向分支的接入口由 `targetApproach` 按**起点位置**决定，
          //     但**两个节点可能在垂直方向上重叠** ——
          //     这时「起点在上」不代表「线从上面来」❌
          //
          //     实测：源节点底边 y=345，目标顶边 y=336（**重叠**），
          //     但接入口车道被挤到了 y=509（在目标**下面**）→
          //     线从**下面**往上戳进**上边缘** → 箭头指着框外 ❌
          //
          // ★ 解法：看**接入口车道**实际在哪一侧 ✅
          // ★★★ v34：这里的 `upApproach` 改成由「真实最后一段」推导 ——
          //   详见下面 `finalApproach()` 的调用处 ✅

          // ★★★ v33：**最后一段竖直刺进 B 的接入口** ★★★
          //
          //   ★ 路径形状：
          //     … → L cleanUpX upEndY → L x2 upEndY → **L x2 y2**（竖直向上）
          //
          //   ★ 关键：最后一段是**竖直的、朝上的** →
          //     `marker orient="auto"` 会让箭头**朝上**，
          //     而落点 = B 的**下边缘** → 箭头**贴着节点** ✅
          //     （旧代码最后一段是水平的 → 箭头水平戳进节点顶边 ❌）
          //
          //   ★ `upEndY` 落在边框**下方 2px**（间隙点）——
          //     最后一段从间隙点**继续朝上**走到边框 ✅
          //     线不压框，箭头补上这段间隙 ✅
          //
          // ★★★ v33：**竖线不能落在 x2 上** ★★★
          //
          //   ★ 问题（实测 · 残留案例）：
          //     `cleanUpX` 常常**原样返回 x2** ——
          //     于是最后一段 `L x2 upEndY → L x2 y2` 变成**竖直**的，
          //     但真正有效的那一段是**水平**的
          //     （`cleanUpX → x2` 在 `upEndY` 上）→
          //     箭头**横着**戳进节点的**下边缘** ❌
          //
          //   ★ 解法：横车道必须**停在 x2 旁边** ——
          //     保证最后一段是一段**真正朝上**的竖线 ✅
          const finalUpX = cleanUpX !== x2 ? cleanUpX : x2 - 2;

          // ★★★ v34：**接入口由「真实最后一段」决定** ★★★
          //
          //   ★ 问题（纵向模式实测 · 浏览器里看到的残留）：
          //     `upApproach` 是按 `upEndY`（**初始**车道）算的，
          //     但实际画出来的接入口车道是 `upEntryY2` ——
          //     两者可能差一整个节点的高度 ❌
          //
          //     实测：车道 y=32 在目标**上面**，
          //     但 `approachByLane` 按「起点在上方」选了**下边缘**，
          //     于是最后一段 `L x 32 → L x 109`（**朝下**），
          //     落点却是**下边缘** → 箭头朝下、指着框**外面** ❌
          //
          //   ★ 解法：
          //     先把「入口车道 → 边框」这一段的方向**定下来**，
          //     再用 `finalApproach()` 反推落点 + 箭头角度 ✅
          //     —— 落点和方向**永远自洽**，箭头**永远指向框内** ✅
          //
          //   ★ 入口车道 `upEntryY2` 在目标的**上面** → 从**上边缘**进，朝下
          //   ★ 入口车道 `upEntryY2` 在目标的**下面** → 从**下边缘**进，朝上
          //
          // ★★★ v35：**车道必须先被推到框外** ★★★
          //
          //   ★ 问题（纵向模式实测 · 本轮定位到的根因）：
          //     `nudgeClearY()` 只保证「那条横线不撞障碍」，
          //     **不保证车道落在目标框的外面** ❌
          //
          //     实测：目标 `BusinessException`（y=261..295），
          //     车道落在 **y=269**（框**内部**）→
          //     `entryFromAbove = (269 <= 261) = false`
          //     → 落点选**下边缘** y=295，
          //     最后一段 `L x 269 → L x 295` **朝下**
          //     → 箭头朝下、落在下边缘 → **箭头指着框外面** ❌
          //
          //   ★ 解法：车道先**推到框外**（`entryLaneOutside`），
          //     再按「车道在哪一侧」选边 —— 落点和方向永远自洽 ✅
          const upEntryY3 = entryLaneOutside(b, upEntryY2, ARROW_GAP);
          const entryFromAbove = upEntryY3 <= b.y;
          // ★ 边框上的落点 —— 和入口车道在同一侧 ✅
          const upTipY = entryFromAbove ? b.y : b.y + b.h;
          // ★ 最后一段一定是**竖直**的（x2 → x2），
          //   方向由「车道 → 边框」决定 ✅
          const upApproach = finalApproach(b, x2, upEntryY3, x2, upTipY);

          const d =
            `M ${x1} ${y1} ` +
            `L ${anchorX} ${y1} ` +
            `L ${anchorX} ${laneY} ` +
            `L ${finalUpX} ${laneY} ` +
            `L ${finalUpX} ${upEntryY3} ` +
            `L ${x2} ${upEntryY3} ` +
            `L ${x2} ${upTipY}`;
          return {
            d,
            mid: pickMid(
              { x: x1, y: y1 },
              { x: anchorX, y: y1 },
              { x: anchorX, y: laneY },
              { x: finalUpX, y: laneY },
              { x: finalUpX, y: upEntryY3 },
              { x: x2, y: upEntryY3 },
              { x: x2, y: upTipY },
            ),
            tip: upApproach.tip,
            angle: upApproach.angle,
          };
        }
      }
      // ★ 找不到干净的水平线 → 退回旧的简版
      //
      // ★★★ v34：**兜底路径的落点 / 方向也必须自洽** ✅
      //   `buildVerticalPath` 的最后一段是 `L upX y2 → L x2 y2`（**水平**的）——
      //   所以落点必须在目标的**左/右边缘**，箭头朝右或朝左 ✅
      const d = buildVerticalPath(x1, y1, x2, y2, upX);
      const fallbackApproach = finalApproach(b, upX, y2, x2, y2);
      return {
        d,
        mid: pickMid(
          { x: x1, y: y1 },
          { x: upX, y: y1 },
          { x: upX, y: y2 },
          { x: x2, y: y2 },
        ),
        tip: fallbackApproach.tip,
        angle: fallbackApproach.angle,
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
    //
    // ★★★ v34：**兜底路径的落点 / 方向也必须自洽** ✅
    //   最后一段是 `L x2 channelY → L x2 y2`（**竖直**的）——
    //   所以落点必须在目标的**上/下边缘**，箭头朝上或朝下 ✅
    const d =
      x1 === x2
        ? buildVerticalPath(x1, y1, x2, y2, x1 - 16)
        : `M ${x1} ${y1} ` +
          `L ${x1} ${channelY} ` +
          `L ${x2} ${channelY} ` +
          `L ${x2} ${y2}`;
    // ★ 用**真实最后一段**反推接入口 ✅
    const fallbackApproach = finalApproach(b, x2, channelY, x2, y2);
    return {
      d,
      mid: pickMid(
        { x: x1, y: y1 },
        { x: x1, y: channelY },
        { x: x2, y: channelY },
        { x: x2, y: y2 },
      ),
      tip: fallbackApproach.tip,
      angle: fallbackApproach.angle,
    };
  }

  // ── 路径 ──
  //   ★ 与横向模式对称：**先水平挪开，再竖着走**
  //   A 下 → 水平到安全 x → 竖直到 B 上 → 水平回到 B 的中线
  //
  // ★★★ v32 修正：**水平段也要避开障碍** ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题（用户反馈）：
  //     「连接支撑层的线条有问题，**超出支撑层对应的 node**」
  //
  //   ★ 根因：
  //     `pickSafeX` 只检查了**纵向段**（y1→y2 那一条），
  //     而 `y1`（A 的下边缘）和 `y2`（B 的上边缘）
  //     这两段**水平线**完全没查 ❌
  //
  //     纵向模式下，支撑层挂在主干的**左侧 / 右侧**，
  //     从 A 底部水平挪向安全 x 的那一段，
  //     正好会**穿过**旁边挂着的支撑层框。
  //
  //   ★ 解法：
  //     水平段改成**先垂直挪开**再水平走
  //     （和横向模式的 `buildHorizontalPath` 完全对称）。
  //
  // ★★★ v32 修正：**先定水平车道，再定竖线** ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 为什么顺序重要：
  //     竖线要避开的高度范围 = **两条水平车道之间**，
  //     而车道是**先定**的 ——
  //     先定竖线的话，它检查的高度范围
  //     和实际要走的**不一致** ❌
  const startY = nudgeClearY(y1, x1, safeX, obstacles);
  // ★★★ v33：**接入口的车道落在「间隙点」上** ★★★
  //
  //   ★ 为什么要用「间隙点」而不是边框：
  //     路径的**最后一段**必须**从车道指向边框** ——
  //     车道若落在边框上，最后一段会「退回来」，
  //     箭头方向就**反了** ❌
  //
  //   ★ 所以车道 = 间隙点（边框往回缩 ARROW_GAP），
  //     最后一段 = 从间隙点**继续**走到边框 ✅
  //
  //   ★★ 但「间隙点」落在**哪条边**上，要看**车道实际在哪一侧** ——
  //     所以这里先用**初始估计**，等车道定了再修正 ✅
  const endY = nudgeClearY(approach.end.y, safeX, x2, obstacles);

  if (startY === null || endY === null) {
    // ★ 找不到干净的水平线 → 退回「原路 + 通道」的最简形态
    //
    // ★★★ v34：**兜底路径的落点 / 方向也必须自洽** ✅
    //   最后一段是 `L x2 channelY → L x2 y2`（**竖直**的）——
    //   落点必须在目标的**上/下边缘**，方向跟着最后一段走 ✅
    const d =
      `M ${x1} ${y1} ` +
      `L ${x1} ${channelY} ` +
      `L ${x2} ${channelY} ` +
      `L ${x2} ${y2}`;
    const fallbackApproach = finalApproach(b, x2, channelY, x2, y2);
    return {
      d,
      mid: pickMid(
        { x: x1, y: y1 },
        { x: x1, y: channelY },
        { x: x2, y: channelY },
        { x: x2, y: y2 },
      ),
      tip: fallbackApproach.tip,
      angle: fallbackApproach.angle,
    };
  }

  const anchorLo = Math.min(y1, startY);
  const anchorHi = Math.max(y1, startY);
  // ★★★ v33：**入口那截水平线也要干净**（不只是竖线）★★★
  //   ★ 用 `verticalObstacles`（含 A / B 自己）——
  //     否则锚点竖线会**穿过自己的框** ❌
  let anchorX =
    anchorWithClearEntry(x1, y1, anchorLo, anchorHi, verticalObstacles) ??
    nudgeClearX(x1, anchorLo, anchorHi, verticalObstacles) ??
    x1;
  let laneY = startY;

  // ══════════════════════════════════════════════════════════
  // ★★★ v32 修正：**车道要用「真实跨度」重新校验** ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题（纵向模式实测）：
  //     上面算 `startY` 时检查的 x 范围是 `[x1, safeX]`，
  //     但**实际画的**水平段是 `[anchorX, safeX]` ——
  //     而 `anchorX` 会被锚点竖线**挪走**，
  //     可能落在 `[x1, safeX]` 之外 ❌
  //
  //   ★ 解法：用**真实跨度** `[anchorX, safeX]` 重新校验车道。
  if (!isClearY(laneY, anchorX, safeX, obstacles)) {
    const retry = nudgeClearY(laneY, anchorX, safeX, obstacles);
    if (retry !== null) laneY = retry;
    if (!isClearY(laneY, anchorX, safeX, obstacles)) {
      const aLo = Math.min(y1, laneY);
      const aHi = Math.max(y1, laneY);
      const retryAnchor = nudgeClearX(x1, aLo, aHi, verticalObstacles);
      if (retryAnchor !== null) anchorX = retryAnchor;
    }
  }

  // ★ 竖线要避开的高度范围 = **两条车道之间** ✅
  const laneLo = Math.min(laneY, endY);
  const laneHi = Math.max(laneY, endY);
  // ★★★ v33：用 `verticalObstacles`（含 A / B 自己）——
  //   否则接入口竖线会**穿过自己的框** ❌
  const cleanX = nudgeClearX(safeX, laneLo, laneHi, verticalObstacles) ?? safeX;
  // ══════════════════════════════════════════════════════════
  // ★★★ v32 修正：**起点的「锚点竖线」也要干净** ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题（纵向模式实测 · 最后一类残留）：
  //     路径是 `M x1 y1 L x1 startY L cleanX startY …` ——
  //     第一段**竖线**（在 x1 上，从 y1 到 startY）
  //     **从来没被检查过** ❌
  //
  //     而 `x1 = a.x + a.w / 2`（节点的**水平中线**）——
  //     同一列里**相邻的节点**正好压在这个 x 上，
  //     于是这条短短的竖线就**穿过了邻居** ❌
  //
  //   ★ 实测：`InternalScheduleInvoker` 的竖线
  //     （x=-366）在 y=197→185 之间
  //     穿过了 `AuthController`（x=-461..-271）❌
  //
  //   ★ 解法：锚点竖线也要用 `nudgeClearX` 找干净的位置。
  const parts = [`M ${x1} ${y1}`];

  // ── ① 水平挪到安全 x（先垂直让开，再水平走）──
  //
  // ★ `cleanX`（起点侧的竖线）先占位 ——
  //   接入口定下来后可能换成 `entryX`，那时再补这一段 ✅
  const startX = cleanX;
  if (laneY !== y1) {
    parts.push(`L ${anchorX} ${y1}`);
    parts.push(`L ${anchorX} ${laneY}`);
  } else {
    parts.push(`L ${anchorX} ${y1}`);
  }
  if (startX !== anchorX) {
    parts.push(`L ${startX} ${laneY}`);
  }

  // ── ② 竖着走到 B 的**接入口高度** ──
  //
  //   ★★★ v33：**接入口按「实际来路」选** ★★★
  //
  //   ★ 问题（纵向模式实测 · 残留案例）：
  //     接入口由 `targetApproach` 按**起点**位置决定 ——
  //     但**车道**可能被挤到目标的**另一侧**，
  //     于是最后一段变成「从下面往上戳进**上边缘**」→
  //     箭头朝上，却落在上边缘 → 箭头指着框**外面** ❌
  //
  //   ★ 解法：拿到**最终车道**后，
  //     用 `approachByLane` 重新决定从哪条边进 ✅
  //
  //   ★ 车道落在「间隙点」上（边框往回缩 ARROW_GAP）——
  //     最后一段从间隙点**继续**走到边框，方向不反 ✅
  //
  //   ★★ 要用 **`endY`**（**接入口**那条车道），不是 `laneY` ★★
  //     —— 最后一段是从**接入口车道**出发的，
  //     不是从起点车道 ❌
  const laneApproach = approachByLane(b, endY, b.y >= y1);

  // ★★★ v33：**车道要按「新的接入口」重算** ★★★
  //
  //   ★ 接入口换了边 → 间隙点也换了位置 →
  //     `endY` 得**重新找**一条干净的车道 ✅
  //   ★ 不重算的话，最后一段会从**错误的高度**出发 ❌
  let entryY = endY;
  if (laneApproach.end.y !== approach.end.y) {
    const recomputed = nudgeClearY(laneApproach.end.y, safeX, x2, obstacles);
    if (recomputed !== null) entryY = recomputed;
  }

  // ★★★ v33：**接入口车道要用「真实跨度」校验** ★★★
  //
  //   ★ 问题（实测 · 残留案例）：
  //     `endY` 算的时候检查的 x 范围是 `[safeX, x2]`，
  //     但**实际画的**水平段是 `[cleanX / entryX, x2]` ——
  //     而 `cleanX` 可能被挪到**很远**的地方 ❌
  //
  //     实测：`AuthService` 的接入口车道在 y=259，
  //     水平段从 x=-2486 一直拉到 x=-3673 ——
  //     而 `AuthService` 自己就在 x=-2681..-2491、y=188..345
  //     → 这条横线**笔直穿过它** ❌
  //
  //   ★ 解法：拿到 `entryX` 之后，
  //     用**真实跨度** `[startX, x2]` 重新校验这条车道 ✅
  const entryLo = Math.min(laneY, entryY);
  const entryHi = Math.max(laneY, entryY);
  const entryX = nudgeClearX(safeX, entryLo, entryHi, verticalObstacles) ?? safeX;

          // ★ 真实跨度校验 —— 车道 + 起点的竖线位置
          if (!isClearY(entryY, startX, x2, obstacles)) {
            const retry = nudgeClearY(entryY, startX, x2, obstacles);
            if (retry !== null) {
              entryY = retry;
            }
          }

  // ★★★ v34：**接入口由「真实最后一段」决定** ★★★
  //
  //   ★ 问题（纵向模式实测 · 残留案例）：
  //     `laneApproach` 是按 `endY`（**初始**车道）算的，
  //     但实际用的接入口车道是 `entryY`（可能重算过）——
  //     两者可能落在目标的**不同侧** ❌
  //
  //   ★ 解法：
  //     用**实际的车道 `entryY`** 判断线从哪一侧来，
  //     再据此定「落点在哪条边」+「箭头朝哪」 ✅
  //
  //   ★ 车道在目标**上面** → 从**上边缘**进，箭头朝下
  //   ★ 车道在目标**下面** → 从**下边缘**进，箭头朝上
  //
  // ★★★ v35：**车道必须先被推到框外** ★★★
  //
  //   ★ 问题（纵向模式实测）：
  //     `nudgeClearY()` 只保证「那条横线不撞障碍」，
  //     **不保证车道落在目标框的外面** ❌
  //     车道一旦落在框**内部**，
  //     `entryFromAbove` 的判断就失去意义，
  //     落点可能选到**相反**的那条边 → 箭头指着框外面 ❌
  //
  //   ★ 解法：车道先**推到框外**（`entryLaneOutside`），
  //     再按「车道在哪一侧」选边 —— 落点和方向永远自洽 ✅
  const entryY2 = entryLaneOutside(b, entryY, ARROW_GAP);
  const entryFromAbove = entryY2 <= b.y;
  // ★ 边框上的落点 —— 和车道在同一侧 ✅
  const tipY = entryFromAbove ? b.y : b.y + b.h;
  // ★ 车道（间隙点）—— 落在边框**外侧 2px**，线不压框 ✅
  const finalY = entryFromAbove ? tipY - ARROW_GAP : tipY + ARROW_GAP;
  // ★★★ v34：**最后一段是 `finalY → tipY`** —— 不是 `entryY → tipY`！★★★
  //
  //   ★ 这是本轮最容易踩的坑：
  //     `entryY` 是**逻辑车道**，`finalY` 是**实际画出来的间隙点** ——
  //     两者可能差很多（`finalY` 是从 `tipY` 推出来的）❌
  //     拿 `entryY` 算方向 → 方向和真实切线**对不上** ❌
  //
  //   ★ 必须用 **`finalY`**（真实起点）来算方向 ✅
  const finalApproachResult = finalApproach(b, x2, finalY, x2, tipY);

  if (cleanX !== entryX) {
    parts.push(`L ${entryX} ${laneY}`);
  }
  parts.push(`L ${entryX} ${finalY}`);

  // ── ③ 水平回到 B 的中线 ──
  if (finalY !== tipY) {
    parts.push(`L ${x2} ${finalY}`);
  }
  // ★★★ v33：**终点是边框本身** —— 箭头尖端落在框上 ✅
  parts.push(`L ${x2} ${tipY}`);
  const d = parts.join(' ');

  return {
    d,
    mid: pickMid(
      { x: x1, y: y1 },
      { x: x1, y: laneY },
      { x: startX, y: laneY },
      { x: startX, y: finalY },
      { x: entryX, y: finalY },
      { x: x2, y: finalY },
      { x: x2, y: tipY },
    ),
    tip: finalApproachResult.tip,
    // ★ 箭头朝下（90 弧度）或朝上 —— 按实际来路决定
    angle: finalApproachResult.angle,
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
    // ══════════════════════════════════════════════════════════
    // ★★★ v32 修正：**绕行方向要跟着目标走** ★★★
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（用户反馈 · 残留案例）：
    //     `CaptchaService`（y=1537）→ `CaptchaVO`（y=-625）
    //     目标是**上方**很远处，
    //     但旧实现**永远往下绕** ——
    //     于是线先下到 y=2483，再从 x=516 一路**往上插到 y=-531**，
    //     这一竖段**笔直穿过 PermissionMapper / RoleMapper / UserMapper** ❌
    //
    //   ★ 解法：
    //     先看目标在 A 的**上面**还是**下面**，
    //     再决定往哪边绕 —— 往**目标那一侧**绕，路径最短 ✅
    //     两个方向都试一遍，挑**先找到干净路**的那个。
    const up = b.y + b.h < a.y;
    const down = routeAroundOneWay(a, b, obstacles, up ? 'up' : 'down');
    if (!up) return down;
    // ★ 往上绕没找到 → 试往下绕
    return routeAroundOneWay(a, b, obstacles, 'down');
  }
  // 纵向模式 —— 从 A 的**右边**出发，绕到 B 的右边
  //
  // ★★★ v32 修正：**起点从右边缘**（旧实现是中心，会穿框）★★★
  const x1 = a.x + a.w; // ★ A 的**右边缘**
  const y1 = a.y + a.h / 2;
  const x2 = b.x + b.w; // ★ B 的**右边缘**
  const y2 = b.y + b.h / 2;

  // ★★★ v32：**绕行也要避让障碍** ★★★
  //   绕行线走在**整列的右边** —— 那儿不该有任何节点。
  //   如果右边还有节点（这一列塞满了），就继续往外让。
  let right = Math.max(x1, x2) + 24;
  for (let i = 0; i < 60; i++) {
    // ★ 三段都要查 —— 水平段（y1 / y2 处）和中间那条竖线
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

  // ★★★ v32 修正：**水平段也要避开障碍** ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题：
  //     纵向布局把节点排在**同一行**里 ——
  //     从 A 的右边缘水平走到 `right` 这一段，
  //     会**笔直穿过同行的其它节点** ❌
  //
  //   ★ 解法：水平段先**垂直挪开**再水平走。
  //
  // ★★★ v33：**接入口那一段也要干净** ★★★
  //
  //   ★ `right → x2` 这段水平线通向 B 的接入口 ——
  //     它同样可能**擦到别的节点** ❌
  //   ★ 所以：**整条路径都要干净**，才认这条绕行路线；
  //     否则把 `right` 再往外挪 ✅
  for (let i = 0; i < 60; i++) {
    const rightStartY = nudgeClearY(y1, x1, right, obstacles);
    const rightEndY = nudgeClearY(y2, right, x2, obstacles);
    if (rightStartY === null || rightEndY === null) {
      right += 14;
      continue;
    }
    // ★ 整条路径的**每一段**都要干净
    let entryBlocked = false;
    for (const o of obstacles) {
      if (
        segmentHitsObstacle(x1, rightStartY, right, rightStartY, o) ||
        segmentHitsObstacle(right, rightStartY, right, rightEndY, o) ||
        segmentHitsObstacle(right, rightEndY, x2, rightEndY, o)
      ) {
        entryBlocked = true;
        break;
      }
    }
    if (!entryBlocked) {
      // ★★★ v34：**最后一段是竖直的**（`x2 rightEndY → x2 y2`）——
      //   所以接入口必须是目标的**上/下边缘**，箭头朝上或朝下 ✅
      //   （旧代码落点在**右边缘中点**、角度写死 0（朝右）——
      //     和竖直的切线**完全对不上** → 箭头横着戳进侧边 ❌）
      const aroundApproach = finalApproach(b, x2, rightEndY, x2, y2);
      // ★ 落点改成目标的上/下边缘 —— 和最后一段的方向自洽 ✅
      const aroundTipY = aroundApproach.tip.y;
      const d =
        `M ${x1} ${y1} ` +
        `L ${x1} ${rightStartY} ` +
        `L ${right} ${rightStartY} ` +
        `L ${right} ${rightEndY} ` +
        `L ${x2} ${rightEndY} ` +
        `L ${x2} ${aroundTipY}`;
      return {
        d,
        mid: { x: right, y: (rightStartY + rightEndY) / 2 },
        tip: aroundApproach.tip,
        angle: aroundApproach.angle,
      };
    }
    // ★ 脏了 → 继续往外挪（下一轮）
    right += 14;
  }

  // ★★★ v34：**兜底路径的最后一段是水平的**（`right y2 → x2 y2`，
  //   `right` 在 `x2` 右边 → 方向**朝左**）——
  //   所以接入口 = 目标的**右边缘**，箭头朝左 ✅
  const fallbackApproach = finalApproach(b, right, y2, x2, y2);
  const d =
    `M ${x1} ${y1} ` +
    `L ${right} ${y1} ` +
    `L ${right} ${y2} ` +
    `L ${x2} ${y2}`;
  return {
    d,
    mid: { x: right, y: (y1 + y2) / 2 },
    tip: fallbackApproach.tip,
    angle: fallbackApproach.angle,
  };
}

/**
 * ★★★ v32：**单方向绕行** —— 往上绕 or 往下绕 ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 为什么要拆出来：
 *   绕行方向要**跟着目标走** ——
 *   目标在上方就往上绕，下方就往下绕。
 *
 * @param way 绕行方向（`up` / `down`）
 */
function routeAroundOneWay(
  a: RouteNode,
  b: RouteNode,
  obstacles: Obstacle[],
  way: 'up' | 'down',
): EdgeRoute {
  // ══════════════════════════════════════════════════════════
  // ★ 从节点**边缘**出发，不从中心出发 ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题（用户反馈）：
  //     「连接支撑层的线条有问题，**超出支撑层对应的 node**」
  //
  //   ★ 根因：
  //     旧实现 `x1 = a.x + a.w / 2`（**水平中心**），
  //     第一段 `L x1 bottom` 是从节点**正中**垂直往下 ——
  //     这一段**横穿节点自己的框** ❌
  //     视觉上就是「线从节点里长出来 / 超出节点」。
  //
  //   ★ 解法：
  //     起点从 A 的**下边缘**（`down`）或**上边缘**（`up`）出发，
  //     终点同理 —— 垂直段只在框**外**，不穿框 ✅
  const x1 = a.x + a.w / 2;
  const y1 = way === 'down' ? a.y + a.h : a.y; // ★ A 的边缘
  const x2 = b.x + b.w / 2;
  const y2 = way === 'down' ? b.y + b.h : b.y; // ★ B 的边缘

  // ★★★ v33：**把 A / B 自己也算成障碍** ★★★
  //
  //   ★ 问题（实测 · 残留案例）：
  //     障碍列表里**排除了 A 和 B**（它们是这条边的两端），
  //     于是竖线可以**笔直穿过 A 自己** ❌
  //
  //     实测：`AuthService` 的绕行竖线在 x=-2605.75
  //     从 y=345 拉到 y=111 ——
  //     而 x=-2605.75 **就在 AuthService 自己的框里**
  //     （x=-2681..-2491）❌
  //
  //   ★ 解法：竖线找位置时，把 A / B 也算进去 ✅
  //     —— 但只用于**找竖线**，
  //     水平段仍然可以贴着它们的边缘走（那是接入口）✅
  const selfBoxes: Obstacle[] = [
    { x: a.x, y: a.y, w: a.w, h: a.h },
    { x: b.x, y: b.y, w: b.w, h: b.h },
  ];
  const verticalObstacles = obstacles.concat(selfBoxes);

  // ★ 让开线走在两个节点**外侧**
  let lane =
    way === 'down' ? Math.max(y1, y2) + 24 : Math.min(y1, y2) - 24;

  // ══════════════════════════════════════════════════════════
  // ★★★ v32 修正：**三段都要避开障碍** ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题（用户反馈）：
  //     「连接数据体的线条也是**直接和数据体覆盖了**」
  //
  //   ★ 根因：
  //     旧实现只检查了**水平段**和两条垂直段 ——
  //     但从 B 的边缘垂直走到 `lane` 这一段，
  //     会**笔直穿过 B 自己**（B 在 A 上方时，
  //     这段线要穿过 A 的框）❌
  //
  //   ★ 更关键：绕行线走在节点**旁边**，
  //     而数据体 / 支撑层恰恰摆在主干**上方 / 下方**——
  //     于是这条「让开线」正好**横穿整排挂载框** ❌
  //
  //   ★ 解法：
  //     ① 水平段要让开所有障碍
  //     ② 两条垂直段也要让开（各自找一条**没障碍的竖线**）
  //     ③ 都找不到 → 把 `lane` 一路往外挪，直到**整条路径**干净
  const step = way === 'down' ? 14 : -14;
  for (let i = 0; i < 80; i++) {
    // ── ① 水平段 ──
    //
    //   ★★★ v33：**必须检查「实际要走的那几段」** ★★★
    //
    //   ★ 问题（实测 · 残留案例）：
    //     旧实现只检查 `x1 → x2` 这一整段 ❌
    //     但 `startX` / `endX` 会被**挪开**，
    //     实际走的水平段是：
    //       · `startX → endX`（车道上）
    //       · `endX → x2`（**接入口那一段**）← **从没被检查过** ❌
    //
    //     实测：`SendCodeRequest` 就是被 `endX → x2` 那一段擦到的
    //
    //   ★ 解法：**每一段都单独查** ✅
    //
    //   ★★★ 并且用**带余量**的判定（`isClearY`，pad = 2）——
    //     lane 正好压在某个框的**上边框**上时，
    //     `segmentHitsObstacle`（严格不等号）会判成「没撞」，
    //     于是那条线就**擦着框边**走过去 ❌
    //     实测：`SendCodeRequest` 被 `y = 666`（= 它的上边框）擦到。
    let hit = false;
    if (!isClearY(lane, x1, x2, obstacles)) hit = true;
    if (hit) {
      lane += step;
      continue;
    }

    // ── ② 垂直段 —— 起点那条（A 的边缘 → lane）──
    //
    //   ★ 起点就在 A 的**边缘**上，
    //     稍微往**外侧**挪一点就不会擦到 A 自己的框。
    //   ★★★ v33：**用 `verticalObstacles`（含 A / B 自己）** ✅
    const startX = nudgeClearX(x1, y1, lane, verticalObstacles);
    // ── 终点那条（lane → B 的边缘）──
    const endX = nudgeClearX(x2, lane, y2, verticalObstacles);

    // ★ 两条垂直段都干净 → 路径可用
    if (startX !== null && endX !== null) {
      // ★★★ v33：**接入口那一段也要干净** ★★★
      //
      //   ★ `endX → x2` 这段水平线通向 B 的接入口 ——
      //     它同样可能**擦到别的节点** ❌
      //   ★ 查一下：脏了就把 lane 再往外挪 ✅
      //   ★ 用**带余量**的判定 —— 擦边也不算通过 ✅
      if (!isClearY(lane, endX, x2, obstacles)) {
        lane += step;
        continue;
      }

      // ★★★ v33：**最后一段竖直刺进 B 的接入口** ★★★
      //
      //   ★ 旧形状：
      //     … L endX lane → L endX y2 → **L x2 y2**（**水平**收尾）
      //     → `marker orient="auto"` 让箭头**水平**戳进 B 的边缘，
      //       而线是从**上面/下面**来的 → **箭头和线分离** ❌
      //
      //   ★ 新形状：
      //     … L endX lane → **L x2 lane** → **L x2 y2**（**竖直**收尾）
      //     → 箭头方向 = 最后一段切线 = 竖直（朝上 / 朝下）
      //       且落点在 B 的**边缘**上 → 箭头**贴着节点** ✅
      // ★★★ v34：**接入口由「真实最后一段」决定** ✅
      //   最后一段是 `L x2 lane → L x2 y2`（**竖直**的）——
      //   方向和落点必须**自洽** ✅
      const oneWayApproach = finalApproach(b, x2, lane, x2, y2);
      const d =
        `M ${x1} ${y1} ` +
        `L ${startX} ${y1} ` +
        `L ${startX} ${lane} ` +
        `L ${endX} ${lane} ` +
        `L ${x2} ${lane} ` +
        `L ${x2} ${oneWayApproach.tip.y}`;
      return {
        d,
        mid: { x: (startX + endX) / 2, y: lane },
        tip: oneWayApproach.tip,
        angle: oneWayApproach.angle,
      };
    }

    // ★ 垂直段有障碍 → 整体再往外挪
    lane += step;
  }

  // ★ 挪了 80 次还没找到干净的路 —— 退回最简形态
  //   （宁可重叠，也不穿节点）
  //
  // ★★★ v33：**竖线要走在「整列的外侧」** ★★★
  //
  //   ★ 问题（实测 · 残留案例）：
  //     旧实现直接用 `x1`（节点的**水平中线**）画那条长竖线 ——
  //     而同一列里排着**几十个节点**，
  //     于是这条竖线**笔直穿过整列** ❌
  //
  //     实测：`x = 421` 的竖线从 y=197 拉到 y=2243，
  //     穿过了 `LoginRateLimiter` / `AdminBootstrapService` /
  //     `AgentConversationService` … 十几个节点 ❌
  //
  //   ★ 解法：把「挡路的那些节点」当成**一个整体**，
  //     竖线走到它们的**外侧** ✅
  //
  //   ★ 竖线必须落在**整群之外**，而不是某一两个节点之外 ——
  //     否则还是会从别的节点身上蹭过去 ❌
  const blockers = obstacles.filter((o) => {
    if (x1 <= o.x - 2 || x1 >= o.x + o.w + 2) return false;
    const loY = Math.min(y1, lane);
    const hiY = Math.max(y1, lane);
    return hiY > o.y - 2 && loY < o.y + o.h + 2;
  });
  // ★ 整群的外侧：右边 / 左边各算一次
  let groupLo = Infinity;
  let groupHi = -Infinity;
  for (const o of blockers) {
    groupLo = Math.min(groupLo, o.x);
    groupHi = Math.max(groupHi, o.x + o.w);
  }
  const outsideRight = blockers.length ? groupHi + 8 : x1;
  const outsideLeft = blockers.length ? groupLo - 8 : x1;
  // ★ 选**离目标更近**的那一侧 —— 路径更短 ✅
  const outsideX =
    Math.abs(outsideRight - x2) <= Math.abs(outsideLeft - x2)
      ? outsideRight
      : outsideLeft;

  // ★★★ v34：**最后一段是竖直的** → 落点 / 方向自洽 ✅
  const outsideApproach = finalApproach(b, x2, lane, x2, y2);
  const d =
    `M ${x1} ${y1} ` +
    `L ${outsideX} ${y1} ` +
    `L ${outsideX} ${lane} ` +
    `L ${x2} ${lane} ` +
    `L ${x2} ${outsideApproach.tip.y}`;
  return {
    d,
    mid: { x: (x1 + outsideX) / 2, y: lane },
    tip: outsideApproach.tip,
    angle: outsideApproach.angle,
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
 * ★★★ v33：**目标节点的「接入口」** —— 箭头该从哪边进去、朝哪指。
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 这是修「线条和箭头分离」的核心 ✅
 *
 * ★ 为什么不靠节点名称判断：
 *   方向完全由**几何**决定 ——
 *   目标在起点的**哪一侧**，就从**那一侧**进去。
 *   这样任何节点（不管它叫什么、属于哪层）行为都一致 ✅
 *
 * @param b     目标节点
 * @param from  起点节点
 * @param dir   主干推进方向
 *
 * ★ 返回：
 *   · `tip`   —— 箭头尖端，落在目标节点的**边界上**
 *   · `angle` —— 箭头指向（0=右 / π/2=下 / π=左 / -π/2=上）
 */
function targetApproach(
  b: RouteNode,
  from: RouteNode,
  dir: 'horizontal' | 'vertical',
): EdgeApproach {
  if (dir === 'horizontal') {
    // ★ 目标在起点的**右边** → 从左边进（朝右）
    //   目标在起点的**左边** → 从右边进（朝左）
    const rightSide = b.x + b.w / 2 >= from.x + from.w / 2;
    return rightSide
      ? {
          tip: { x: b.x, y: b.y + b.h / 2 },
          angle: 0,
          end: { x: b.x - ARROW_GAP, y: b.y + b.h / 2 },
        }
      : {
          tip: { x: b.x + b.w, y: b.y + b.h / 2 },
          angle: Math.PI,
          end: { x: b.x + b.w + ARROW_GAP, y: b.y + b.h / 2 },
        };
  }

  // ★ 纵向 —— 同理
  //
  //   ★ 关键：**用目标的「下边缘」而不是「上边缘」**
  //     —— 反向时（B 在 A 上方）线是从**下面**上来的，
  //     从下边缘进、箭头朝上，才是连贯的 ✅
  const below = b.y + b.h / 2 >= from.y + from.h / 2;
  return below
    ? {
        tip: { x: b.x + b.w / 2, y: b.y },
        angle: Math.PI / 2,
        end: { x: b.x + b.w / 2, y: b.y - ARROW_GAP },
      }
    : {
        tip: { x: b.x + b.w / 2, y: b.y + b.h },
        angle: -Math.PI / 2,
        end: { x: b.x + b.w / 2, y: b.y + b.h + ARROW_GAP },
      };
}

/**
 * ★★★ v35：**把「接入口车道」推到目标框的外面** ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 问题（纵向模式实测 · 本轮定位到的根因）：
 *   接入口车道 `laneY` 是靠 `nudgeClearY()` 找出来的 ——
 *   而 `nudgeClearY()` 只保证「那条横线不撞障碍」，
 *   **不保证车道落在目标框的外面** ❌
 *
 *   实测：
 *     目标 `BusinessException`（y=261..295），
 *     接入口车道落在 **y=269**（框**内部**）→
 *     `entryFromAbove = (269 <= 261) = false`
 *     → 落点选了**下边缘** y=295，
 *     最后一段 `L x 269 → L x 295` 是**朝下**的 ——
 *     箭头朝下、落在下边缘 → **箭头指着框的外面** ❌
 *
 * ★ 解法：
 *   车道**必须**严格在框外（`laneY <= b.y` 或 `laneY >= b.y + b.h`），
 *   否则把它**推出去**（推向上边或下边，取**距离更近**的一侧），
 *   并让落点跟车道在**同一侧** ✅
 *   —— 这样「最后一段的方向」和「落点在哪条边」永远自洽 ✅
 *
 * @param b      目标节点
 * @param laneY  接入口车道高度
 * @param gap    边框外侧的间隙（ARROW_GAP）
 * @returns      修正后的车道高度（一定在框外）
 */
function entryLaneOutside(b: RouteNode, laneY: number, gap: number): number {
  const top = b.y;
  const bottom = b.y + b.h;
  // ★ 已经在框外 → 保持不变 ✅
  if (laneY <= top) return laneY;
  if (laneY >= bottom) return laneY;

  // ★ 在框内 → 推到**更近**的那一侧外侧 ✅
  const toTop = laneY - top;
  const toBottom = bottom - laneY;
  return toTop <= toBottom ? top - gap : bottom + gap;
}

/**
 * ★★★ v33：**按「实际来路」重新选接入口** ★★★
 * ══════════════════════════════════════════════════════════
 *
 * ★ 问题（纵向模式实测 · 残留案例）：
 *   `targetApproach` 按**起点**的位置决定从目标哪条边进 ——
 *   但实际路径的**最后一段**可能被「车道」推到了**另一侧** ❌
 *
 *   ★ 实测：
 *     源节点在上、目标 `UserMapper`（y=336..493）在下 ——
 *     `targetApproach` 说「从**上边缘**进、箭头朝下」✅
 *     但横向车道被挤到了 y=509（在目标的**下面**），
 *     于是路径变成 `… L x 509 → L x 336`：
 *     从**下方**往上戳进**上边缘** →
 *     箭头朝上，却落在**上边缘** → 箭头指着框的外面 ❌
 *
 * ★ 解法：
 *   **看最后一段真正从哪边来** ——
 *   从下面来 → 用**下边缘**（箭头朝上）
 *   从上面来 → 用**上边缘**（箭头朝下）
 *   ★ 这样箭头**永远指向框的内部** ✅
 *
 * @param b         目标节点
 * @param laneY     最后一段所在的**车道高度**
 * @param fromAbove 起点是否在目标**上方**（决定默认方向）
 */
function approachByLane(
  b: RouteNode,
  laneY: number,
  fromAbove: boolean,
): EdgeApproach {
  // ★ 车道落在目标**下面** → 线从**下往上**走 → 用**下边缘**、箭头朝上
  const laneBelow = laneY >= b.y + b.h;
  // ★ 车道落在目标**框内 / 框上**（退化情况）→ 用起点那一侧
  const useBottom = laneBelow || (!fromAbove && laneY > b.y);

  if (useBottom) {
    return {
      tip: { x: b.x + b.w / 2, y: b.y + b.h },
      angle: -Math.PI / 2,
      end: { x: b.x + b.w / 2, y: b.y + b.h + ARROW_GAP },
    };
  }
  return {
    tip: { x: b.x + b.w / 2, y: b.y },
    angle: Math.PI / 2,
    end: { x: b.x + b.w / 2, y: b.y - ARROW_GAP },
  };
}

/**
 * ★★★ v34：**按「真实最后一段」定接入口** —— 最稳的做法 ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 为什么要再加这一层：
 *   `approachByLane` 是**按车道高度**猜的 ——
 *   但实际画出来的路径，
 *   最后一段的**方向**才是箭头真正的依据
 *   （SVG `marker orient="auto"` 跟的是路径切线）✅
 *
 *   ★ 问题（纵向模式实测 · 残留案例）：
 *     车道落在 y=32（目标的**上面**），
 *     但 `approachByLane` 按「起点在上方」选了**下边缘** ——
 *     于是路径最后一段是 `L x 32 → L x 109`（**朝下**），
 *     而落点 y=109 是**下边缘** → 箭头朝下、指着框**外面** ❌
 *
 *   ★ 解法：
 *     **先看最后一段真的朝哪个方向走**，
 *     再据此选目标节点的**那条边** + 算箭头角度 ✅
 *     —— 这样「落点」和「方向」**永远自洽**。
 *
 * @param b      目标节点
 * @param fromX  最后一段的**起点** x
 * @param fromY  最后一段的**起点** y
 * @param toX    最后一段的**终点** x
 * @param toY    最后一段的**终点** y
 */
function finalApproach(
  b: RouteNode,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): EdgeApproach {
  const dx = toX - fromX;
  const dy = toY - fromY;

  // ══════════════════════════════════════════════════════════
  // ① 水平方向收尾 —— 从左边进 / 从右边进
  // ══════════════════════════════════════════════════════════
  if (dx !== 0) {
    const fromLeft = dx > 0;
    return {
      tip: { x: fromLeft ? b.x : b.x + b.w, y: b.y + b.h / 2 },
      angle: fromLeft ? 0 : Math.PI,
      end: {
        x: fromLeft ? b.x - ARROW_GAP : b.x + b.w + ARROW_GAP,
        y: b.y + b.h / 2,
      },
    };
  }

  // ══════════════════════════════════════════════════════════
  // ② 竖直方向收尾 —— 从上面进 / 从下面进
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 关键：**从上面来（dy > 0，朝下）→ 落在上边缘** ✅
  //   ★ 从下面来（dy < 0，朝上）→ 落在下边缘 ✅
  //
  //   ★ 这保证箭头**永远指向框的内部** ——
  //     箭头的尖端停在边框上，方向朝内 ✅
  const fromAbove = dy > 0;
  if (fromAbove) {
    return {
      tip: { x: b.x + b.w / 2, y: b.y },
      angle: Math.PI / 2,
      end: { x: b.x + b.w / 2, y: b.y - ARROW_GAP },
    };
  }
  return {
    tip: { x: b.x + b.w / 2, y: b.y + b.h },
    angle: -Math.PI / 2,
    end: { x: b.x + b.w / 2, y: b.y + b.h + ARROW_GAP },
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
 *
 * ★ 注意：这里用**严格不等号** —— 正好压在边框上**不算撞**。
 *   「擦边」的视觉问题由 `isClearX` / `isClearY` 那层的
 *   **余量**（pad）负责 ❌ 不在这里加 —— 否则会让
 *   `nudgeClearX` 频繁找不到路，退回更差的路 ❌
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

/**
 * ★★★ v32：**把竖线挪到一条干净的位置** ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 用途：
 *   绕行路径的两条垂直段 ——
 *   它们必须**既不穿过障碍，也不擦着端点节点的框**。
 *
 * ★ 做法：
 *   ① 先试原位（最自然）
 *   ② 往**两侧**各挪几档（4px / 8px / 12px…）
 *   ③ 找一条**竖着走不撞任何障碍**的位置
 *
 * @param x    期望的 x
 * @param y1   竖段起点 y
 * @param y2   竖段终点 y
 * @returns 干净的 x；找不到返回 null
 */
/**
 * ★★★ v33：**找一个「竖线干净 + 入口横线也干净」的锚点** ★★★
 * ══════════════════════════════════════════════════════════
 *
 * ★ 问题（纵向模式实测 · 残留案例）：
 *   路径的**前两段**是：
 *
 *     M x1 y1 → L anchorX y1 → L anchorX laneY
 *          └── 水平 ──┘  └── 竖线 ──┘
 *
 *   旧实现只用 `nudgeClearX` 检查了**竖线**（anchorX 那条），
 *   **入口那截水平线**（`x1 → anchorX`，高度 = `y1`）从没被查过 ❌
 *
 *   ★ 而 `y1` 是**源节点的下边缘** ——
 *     同一行里**相邻的节点**正好压在这个高度上，
 *     于是这截短短的水平线**穿过了邻居** ❌
 *
 *   ★ 实测：`InternalScheduleInvoker` 的
 *     `y = 197` 那截横线（x=-366 → -266）
 *     穿过了 `InternalScheduleInvoker` 自己 ❌
 *
 * ★ 解法：找锚点时**同时**满足两个条件 ✅
 *   ① 该 x 上的**竖线**（y1 → laneY）干净
 *   ② `x1 → 锚点` 这截**水平线**（在 y1 上）也干净
 *
 * @returns 合格的锚点 x；找不到返回 null
 */
function anchorWithClearEntry(
  x1: number,
  entryY: number,
  y1: number,
  y2: number,
  obstacles: Obstacle[],
): number | null {
  // ① 先用 `nudgeClearX` 找一条竖线干净的 x
  const cand = nudgeClearX(x1, y1, y2, obstacles);
  if (cand === null) return null;
  // ② 入口那截水平线也要干净
  if (isClearY(entryY, x1, cand, obstacles)) return cand;
  // ③ 不行 → 在候选周围再找找
  for (let step = 1; step <= 8; step++) {
    const off = step * 4;
    for (const probe of [cand + off, cand - off]) {
      if (!isClearX(probe, y1, y2, obstacles)) continue;
      if (!isClearY(entryY, x1, probe, obstacles)) continue;
      return probe;
    }
  }
  return null;
}

/**
 * ★★★ v32：**把竖线挪到一条干净的位置** ★★★
 * ══════════════════════════════════════════════════════════
 *
 * ★ 三步走：
 *   ① 原位 —— 但要**避开擦边**。
 *   ② 往**两侧**各挪几档（4px / 8px / 12px…）
 *   ③ 找一条**竖着走不撞任何障碍**的位置
 *
 * @param x    期望的 x
 * @param y1   竖段起点 y
 * @param y2   竖段终点 y
 * @returns 干净的 x；找不到返回 null
 */
function nudgeClearX(
  x: number,
  y1: number,
  y2: number,
  obstacles: Obstacle[],
): number | null {
  // ① 原位 —— 但要**避开擦边**。
  //   `segmentHitsObstacle` 用的是严格不等号，
  //   所以正好压在障碍边缘上的线**不算撞** ——
  //   但视觉上「擦着框走」也很难看，
  //   所以这里额外要求**留出 2px 余量**。
  if (isClearX(x, y1, y2, obstacles)) return x;

  // ② 往两侧小步挪
  for (let step = 1; step <= 10; step++) {
    const off = step * 4;
    const right = x + off;
    if (isClearX(right, y1, y2, obstacles)) return right;
    const left = x - off;
    if (isClearX(left, y1, y2, obstacles)) return left;
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v32 修正：**跳到「阻挡群」的外侧** ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题（用户反馈 · 真实案例）：
  //     「连接数据体的线条也是**直接和数据体覆盖了**」
  //
  //   ★ 场景：
  //     数据体排成一列（x = 152, w = 156），
  //     主干节点的**右边缘**（x = 288）正好落在这一列**里面**。
  //     从那里垂直走，必然**穿过整列数据体** ❌
  //
  //     小步挪（±4 ~ ±40）**根本逃不出** 156px 宽的列 ❌
  //
  //   ★ 解法：
  //     把「挡路的那些障碍」当成**一个整体**，
  //     跳到它们的**外侧**（左边缘 - 8 / 右边缘 + 8）。
  //
  //   ★ 这和 `pickSafeX` 的「整列左右外侧」兜底是同一个思路 ✅
  const blockers = obstacles.filter((o) => {
    // ★ 只算「在这个 y 范围内、且横向确实挡着这条线」的障碍
    if (x <= o.x - 2 || x >= o.x + o.w + 2) return false;
    const loY = Math.min(y1, y2);
    const hiY = Math.max(y1, y2);
    return hiY > o.y - 2 && loY < o.y + o.h + 2;
  });
  if (blockers.length) {
    let minX = Infinity;
    let maxX = -Infinity;
    for (const o of blockers) {
      minX = Math.min(minX, o.x);
      maxX = Math.max(maxX, o.x + o.w);
    }
    // ★ 整群的外侧
    const outsideRight = maxX + 8;
    if (isClearX(outsideRight, y1, y2, obstacles)) return outsideRight;
    const outsideLeft = minX - 8;
    if (isClearX(outsideLeft, y1, y2, obstacles)) return outsideLeft;

    // ★ 外侧也不行 → 沿外侧再扩几档
    for (let step = 1; step <= 12; step++) {
      const off = step * 8;
      const r2 = maxX + 8 + off;
      if (isClearX(r2, y1, y2, obstacles)) return r2;
      const l2 = minX - 8 - off;
      if (isClearX(l2, y1, y2, obstacles)) return l2;
    }

    // ══════════════════════════════════════════════════════════
    // ★★★ v32 修正：**跳到「整列」的外面** ★★★
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（横向模式实测）：
    //     数据体排成一**列**（x = 152, w = 156），
    //     主干节点的**右边缘**正好落在这一列**里面** ——
    //     「阻挡群的外侧」（152-8 / 308+8）**还在这一列里**，
    //     从那儿竖着走仍然会撞到这一列的其它节点 ❌
    //
    //   ★ 解法：跳到**整列的外侧** ——
    //     所有挡路节点的左右边缘之外。
    //
    //   ★ 这和 `nudgeClearY` 的「整排外侧」兜底是同一个思路 ✅
    let colMinX = Infinity;
    let colMaxX = -Infinity;
    for (const o of obstacles) {
      const loY = Math.min(y1, y2);
      const hiY = Math.max(y1, y2);
      if (hiY <= o.y - 2 || loY >= o.y + o.h + 2) continue;
      colMinX = Math.min(colMinX, o.x);
      colMaxX = Math.max(colMaxX, o.x + o.w);
    }
    if (colMinX !== Infinity) {
      const colRight = colMaxX + 16;
      if (isClearX(colRight, y1, y2, obstacles)) return colRight;
      const colLeft = colMinX - 16;
      if (isClearX(colLeft, y1, y2, obstacles)) return colLeft;

      for (let step = 1; step <= 20; step++) {
        const off = step * 10;
        const r3 = colMaxX + 16 + off;
        if (isClearX(r3, y1, y2, obstacles)) return r3;
        const l3 = colMinX - 16 - off;
        if (isClearX(l3, y1, y2, obstacles)) return l3;
      }
    }
  }
  return null;
}

/**
 * ★ 一条竖线是否「干净」—— 不撞障碍，且不擦着障碍边缘。
 *
 * @param pad 余量 —— 竖线与障碍边缘至少保持这么远
 */
function isClearX(
  x: number,
  y1: number,
  y2: number,
  obstacles: Obstacle[],
  pad = 2,
): boolean {
  for (const o of obstacles) {
    // ★ 竖线所在的 x 是否落在障碍的宽度范围内（含余量）
    if (x > o.x - pad && x < o.x + o.w + pad) {
      // ★ 再看 y 范围是否重叠
      const loY = Math.min(y1, y2);
      const hiY = Math.max(y1, y2);
      if (hiY > o.y - pad && loY < o.y + o.h + pad) return false;
    }
  }
  return true;
}

/**
 * ★★★ v32：**把横线挪到一条干净的位置** ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 与 `nudgeClearX` 完全对称 ——
 *   纵向模式下撞人的是**水平段**，
 *   所以需要一条「横着走不撞任何障碍」的 y。
 *
 * @param x1   横段起点 x
 * @param x2   横段终点 x
 */
function nudgeClearY(
  y: number,
  x1: number,
  x2: number,
  obstacles: Obstacle[],
): number | null {
  // ① 原位
  if (isClearY(y, x1, x2, obstacles)) return y;

  // ② 往两侧小步挪
  for (let step = 1; step <= 10; step++) {
    const off = step * 4;
    const lower = y + off;
    if (isClearY(lower, x1, x2, obstacles)) return lower;
    const upper = y - off;
    if (isClearY(upper, x1, x2, obstacles)) return upper;
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v32 修正：**跳到「阻挡群」的外侧** ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 与 `nudgeClearX` 完全对称 ——
  //     纵向模式下，支撑层排成一**行**（横向铺开），
  //     主干节点的**下边缘**正好落在这一行**里面**，
  //     水平走必然**穿过整排支撑层** ❌
  //
  //   ★ 小步挪（±4 ~ ±40）逃不出宽行 ❌
  //   ★ 所以跳到阻挡群的**上下外侧**。
  const blockers = obstacles.filter((o) => {
    if (y <= o.y - 2 || y >= o.y + o.h + 2) return false;
    const loX = Math.min(x1, x2);
    const hiX = Math.max(x1, x2);
    return hiX > o.x - 2 && loX < o.x + o.w + 2;
  });
  if (blockers.length) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const o of blockers) {
      minY = Math.min(minY, o.y);
      maxY = Math.max(maxY, o.y + o.h);
    }
    const below = maxY + 8;
    if (isClearY(below, x1, x2, obstacles)) return below;
    const above = minY - 8;
    if (isClearY(above, x1, x2, obstacles)) return above;

    for (let step = 1; step <= 12; step++) {
      const off = step * 8;
      const b2 = maxY + 8 + off;
      if (isClearY(b2, x1, x2, obstacles)) return b2;
      const a2 = minY - 8 - off;
      if (isClearY(a2, x1, x2, obstacles)) return a2;
    }

    // ══════════════════════════════════════════════════════════
    // ★★★ v32 修正：**跳到「整排」的外面** ★★★
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（纵向模式实测）：
    //     纵向布局把主干节点排在**同一行**里 ——
    //     从 A 到 B 的水平段会**穿过这一行里的所有节点** ❌
    //
    //     而上面那些「外侧」候选（blockers 的上下边）——
    //     **还在这一行里面**（blockers 本身就是这一行的节点），
    //     从那儿横着走仍然会撞到别的节点 ❌
    //
    //   ★ 解法：跳到**整排的外侧** ——
    //     所有挡路节点（含这一行的）的上下边缘之外。
    //
    //   ★ 这和 `pickSafeY` 的「整行的上下外侧」兜底是同一个思路 ✅
    let rowMinY = Infinity;
    let rowMaxY = -Infinity;
    for (const o of obstacles) {
      const loX = Math.min(x1, x2);
      const hiX = Math.max(x1, x2);
      if (hiX <= o.x - 2 || loX >= o.x + o.w + 2) continue;
      rowMinY = Math.min(rowMinY, o.y);
      rowMaxY = Math.max(rowMaxY, o.y + o.h);
    }
    if (rowMinY !== Infinity) {
      const rowBelow = rowMaxY + 16;
      if (isClearY(rowBelow, x1, x2, obstacles)) return rowBelow;
      const rowAbove = rowMinY - 16;
      if (isClearY(rowAbove, x1, x2, obstacles)) return rowAbove;

      // ★ 外侧还不行 → 沿外侧再扩几档
      for (let step = 1; step <= 20; step++) {
        const off = step * 10;
        const rb = rowMaxY + 16 + off;
        if (isClearY(rb, x1, x2, obstacles)) return rb;
        const ra = rowMinY - 16 - off;
        if (isClearY(ra, x1, x2, obstacles)) return ra;
      }
    }
  }
  return null;
}

/**
 * ★ 一条横线是否「干净」—— 不撞障碍，且不擦着障碍边缘。
 */
function isClearY(
  y: number,
  x1: number,
  x2: number,
  obstacles: Obstacle[],
  pad = 2,
): boolean {
  for (const o of obstacles) {
    // ★ 横线所在的 y 是否落在障碍的高度范围内（含余量）
    if (y > o.y - pad && y < o.y + o.h + pad) {
      // ★ 再看 x 范围是否重叠
      const loX = Math.min(x1, x2);
      const hiX = Math.max(x1, x2);
      if (hiX > o.x - pad && loX < o.x + o.w + pad) return false;
    }
  }
  return true;
}
