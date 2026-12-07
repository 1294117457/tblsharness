import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';

/**
 * ★★★ 关系画布 —— 「可缩放、可平移、可换方向」的关系图。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么是画布而不是表格
 * ══════════════════════════════════════════════════════════════
 *
 *   关系是**网状的**，不是列表。
 *   一个功能层单元同时连着上游的入口层、下游的基础层、
 *   横向的数据体 —— 表格表达不了「同时连着谁」。
 *
 * ══════════════════════════════════════════════════════════════
 * 交互
 * ══════════════════════════════════════════════════════════════
 *
 *   缩放  —— 滚轮（以光标为锚点）+ 工具栏按钮 + Ctrl+滚轮
 *   平移  —— 拖拽空白处
 *   方向  —— 横向（自左而右）/ 纵向（自上而下）
 *
 *   ★ 缩放以**光标为锚点** —— 这是缩放手感的关键：
 *     光标下的内容保持在原地，手指/鼠标不用追。
 */

/** 布局方向。 */
export type CanvasDirection = 'horizontal' | 'vertical';

/** 画布上的一个节点。 */
export interface CanvasNode {
  id: string;
  label: string;
  /** 所属层 —— 决定颜色 */
  layer: string;
  /** 节点种类 */
  kind: 'entry' | 'unit' | 'table';
  /** 是否是当前焦点 */
  focus?: boolean;
  /** 副标题 */
  sub?: string;
  /**
   * ★★★ 方法维度 —— 「文件框里列方法」。
   *
   *   ★ active  = 链路上那个方法（高亮）
   *   ★ siblings = 同文件的其它方法（灰显占位）
   *
   *   ★ 这就是 UML 类图的说法：
   *     文件 = 类框，方法 = 类框里的槽位。
   */
  methods?: CanvasMethod[];
  /**
   * ★★★ v21：**字段列表** —— 数据体框里显示的字段。
   *
   *   ★ 数据体是**纯被动的** —— 它没有行为，只有形状。
   *     所以选它的时候，画布上那个框显示的是**字段**
   *     （`conversationId: String` / `message: String ✓`），
   *     而不是「谁用了它」那一大堆别的层。
   */
  fields?: CanvasField[];
  /** ★ 落点坐标（由布局算法算出） */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** ★★★ v21：画布节点里的一个字段。 */
export interface CanvasField {
  name: string;
  /** 字段类型 */
  type: string;
  /** 是否必填 */
  required?: boolean;
  /** 注释 */
  comment?: string;
}

/** 画布节点里的一个方法。 */
export interface CanvasMethod {
  id: string;
  name: string;
  /** ★ 是否是「选中的那个方法」 */
  active?: boolean;
  /** 签名摘要 */
  signature?: string;
  /**
   * ★★★ v12：参数列表摘要 —— `AgentChatRequest, String`。
   *
   *   ★ 为什么单独抽出来：
   *     签名是 `chat(AgentChatRequest): void` 这种整串，
   *     但画布上 `name` 已经单独渲染了，
   *     再显示整串就重复了 —— 只补上「参数」这一段。
   *
   *   ★ 这一段就是用户要的关键信息：
   *     「入口层的方法 create(DTO) 里的 DTO 到底是哪个类」。
   */
  params?: string;
  /**
   * ★★★ v8：源文件里的位置（0 起）。
   *
   *   ★ 用途：把高亮方法**放回原位** ——
   *     切换同一个 Controller 的不同接口时，
   *     方法列表的顺序保持不变，只有「哪个被点亮」变了。
   *     否则高亮的每次都跳到第一位，用户的眼睛要重新找位置。
   */
  order?: number;
  /**
   * ★★★ v26：**这是辅助方法吗** —— 「它是内部细节，不是对外契约」。
   *
   *   ★ 用户原话：
   *     「工程目录和画布中对应类中的方法**显示效果也不同**」
   *
   *   ★ 画布里用它把辅助方法**淡显**（斜体），
   *     和核心方法在视觉上分开。
   */
  helper?: boolean;
}

/** 边的种类。 */
export type CanvasEdgeKind = 'code' | 'table' | 'http' | 'data' | 'mount';

/** 画布上的一条边。 */
export interface CanvasEdge {
  from: string;
  to: string;
  kind: CanvasEdgeKind;
  /**
   * ★★★ v9：**方法级**的边 —— 「A.foo() 调了 B.bar()」。
   *
   *   ★ 有这个字段的边才画方法名标签 ——
   *     功能层 → 基础层的连线上标出「调了哪个方法」。
   */
  method?: {
    from: string;
    to: string;
  };
  /**
   * ★★★ v12：边上的方法标签 —— 「哪个方法走的这条线」。
   *
   *   ★ 用于数据体边：
   *     `AgentChatController --chat(AgentChatRequest)--> AgentChatRequest`
   *     用户一眼就知道「这个 DTO 是 chat() 带进来的」。
   */
  label?: string;
  /** 边的依据（如「链路」） */
  via?: string;
}

/** 画布的一条挂载 —— 「数据体 / 工具挂在链路的哪一段」。 */
export interface CanvasMount {
  /** 被挂载的节点 id */
  unitId: string;
  /** 挂载的域 */
  domain: 'data' | 'support';
  /** 支撑层：挂在谁身上 */
  host?: string;
  /** 数据体：从谁流向谁 */
  from?: string;
  /** 数据体：流向谁 */
  to?: string;
  kind?: string;
  via?: string;
  /** ★★★ v12：上游哪个方法用到了这个数据体 */
  fromMethod?: string;
  /** ★★★ v12：下游哪个方法消费了这个数据体 */
  toMethod?: string;
  /** ★★★ v12：宿主里哪个方法用到了这个支撑对象 */
  hostMethod?: string;
}

/** 画布的完整数据。 */
export interface CanvasData {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

// ══════════════════════════════════════════════════════════
// 布局
// ══════════════════════════════════════════════════════════

/** 节点尺寸。 */
const NODE_W = 190;
const NODE_H = 52;

/**
 * ★★★ v5：方法行高 —— 文件框里每个方法占的高度。
 *
 * ★ 15px 刚好放一行 12px 的文字 + 上下留白。
 */
const METHOD_ROW_H = 15;

/**
 * ★ 方法最多显示几个 —— 超过就折叠成「还有 N 个」。
 *
 * ★ 为什么要限：有些类有 40 个方法，全列出来框就变成一堵墙。
 * ★ 链路上那个方法**永远显示**，其余的按数量截断。
 */
const MAX_SIBLING_METHODS = 6;

/**
 * ★★★ v21：**字段行高** —— 数据体框里每个字段占的高度。
 *
 * ★ 与 `METHOD_ROW_H` 一样是 15px ——
 *   字段行和方法行长得一样（都是「名字 + 类型」），
 *   混排时不会跳。
 */
const FIELD_ROW_H = 15;

/**
 * ★ 字段最多显示几个 —— 超过就折叠成「还有 N 个字段…」。
 *
 * ★ 与方法的 `MAX_SIBLING_METHODS` 同一个量级 ——
 *   PO 一般十几个字段，全列出来框就变成一堵墙。
 */
const MAX_FIELDS = 8;

/**
 * ★ 主干（trunk）的推进顺序 —— 入口层 → 功能层 → 基础层 → 表。
 *
 * ★★★ v10：主干和挂载**彻底分开** ★★★
 *
 *   主干 = 「脊柱」—— 入口 → 功能 → 基础，一路向下。
 *   挂载 = 数据体（在主干两段之间流动）/ 支撑层（挂在主干节点旁边）。
 *
 *   旧的 LAYER_ORDER 把 data / support 也当成一层排在最后，
 *   视觉上就成了「第五层」，读不出「它们是横切的」这层意思。
 */
const TRUNK_ORDER = ['entry', 'function', 'foundation', 'table'];

/** 挂载节点（数据体 / 支撑层）的尺寸 —— 比主干节点小。 */
const MOUNT_W = 156;
const MOUNT_H = 34;

/**
 * ★★★ v28：主干带之间的间距 —— **三层统一**。
 *
 * ★ 用户原话：
 *   「入口层、功能层、基础层要有相同间距，且间距大小要合适」
 *
 * ★ v27 及之前的实现：
 *   `offset += NODE_W + laneWidth + BAND_GAP`
 *   —— `laneWidth` 是「这条带有几个支撑挂载」的宽度。
 *   于是**有支撑挂载的带**和**没有的带**间距不同 ——
 *   画布上就变成「有的层挨得近、有的层离得远」，读不出层级的平行关系。
 *
 * ★ v28 的做法：
 *   支撑挂载**不再占用主干推进方向的宽度** ——
 *   它们改成**横切**（上下摆开），所以主干带可以等距排布。
 */
const BAND_GAP = 96;

/**
 * ★★★ v28：主干节点之间的间距（带内节点竖排 / 横排的间隔）。
 */
const NODE_GAP = 12;

/**
 * ★★★ v28：**挂载行**的偏移 —— 主干带上方 / 下方留出的空间。
 *
 * ★ 横向模式：
 *   · 数据体 → 落在主干**上方**（横切摆开）
 *   · 支撑层 → 落在主干**下方**（横切摆开）
 *
 * ★ 纵向模式：
 *   · 数据体 → 落在主干**左侧**
 *   · 支撑层 → 落在主干**右侧**
 *
 * ★ 为什么是「上方 / 下方」而不是「后面」：
 *   用户原话「支撑层、数据体在画布中显示是在对应链路位置横切摆开，
 *   不是在基础层后面，而是在链路的两边，比如数据体在上边，支撑层在下方」。
 *
 * ★ 这也符合语义：
 *   数据体是**层间流动的载体**（横切在链路中间），
 *   支撑层是**挂在这段上的工具**（横切在这段旁边）——
 *   它们本来就不该占一条「主干带」。
 */
const MOUNT_ROW_OFFSET = 58;

/** 挂载行内部的行距（同一条挂载行上多个框的间隔）。 */
const MOUNT_ROW_GAP = 8;

/** 横截面（垂直于主干方向）的起点。 */
const CROSS_START = 40;

/**
 * ★★★ v10：布局算法 —— 「主干 + 挂载」。
 *
 * ══════════════════════════════════════════════════════════════
 * 布局分成两件事
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **主干** —— 三个链路层各占一条「带」（band），
 *     带内节点竖排（横向模式）/ 横排（纵向模式），
 *     各带的横截面**居中对齐**。
 *
 *   ② **挂载** —— 数据体和支撑层**不占带**：
 *     · 数据体 → 落在「上游 → 下游」的**中点**，往外侧偏开
 *       （视觉：数据在这两段之间流动）
 *     · 支撑层 → 落在**宿主节点的旁边**
 *       （视觉：它是挂在这一段上的工具 / 配置）
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么支撑层要「加宽带」
 * ══════════════════════════════════════════════════════════════
 *
 *   支撑节点要放在宿主旁边，就得有地方放。
 *   带内节点是紧凑竖排的（间隔只有 12px），塞不进去 ——
 *   所以**有支撑挂载的带要加宽**，给它留出旁边那一列。
 */
export function layoutCanvas(
  nodes: {
    id: string;
    label: string;
    layer: string;
    kind: 'entry' | 'unit' | 'table';
    sub?: string;
    focus?: boolean;
    methods?: CanvasMethod[];
    /** ★★★ v21：字段 —— 数据体框里的字段（占高度） */
    fields?: CanvasField[];
  }[],
  edges: CanvasEdge[],
  direction: CanvasDirection,
  mounts: CanvasMount[] = [],
): CanvasData {
  const metaById = new Map(nodes.map((n) => [n.id, n]));

  // ── 主干 vs 挂载 ──
  //
  // ★★★ v28：**未分类**也算挂载域 ★★★
  //
  //   未分类的单元**不属于链路上的任何一段** ——
  //   它既不是「层间流动的载体」，也不是「挂在某段上的工具」，
  //   而是「我们还不知道它在哪一层」。
  //
  //   ★ 如果把它当主干带，它会独占一条带（排到最后），
  //     看起来就像「第四个层」—— 那是在撒谎。
  //   ★ 所以它归到挂载域，横切排在支撑层下方，
  //     视觉上就传达「这些是待定的，不在主链路上」。
  const isMountLayer = (layer: string): boolean =>
    layer === 'data' || layer === 'support' || layer === 'unclassified';
  const trunkNodes = nodes.filter((n) => !isMountLayer(n.layer));
  const mountNodes = nodes.filter((n) => isMountLayer(n.layer));

  // ── 按层分桶（只分主干）──
  const buckets = new Map<string, string[]>();
  for (const n of trunkNodes) {
    const arr = buckets.get(n.layer) ?? [];
    arr.push(n.id);
    buckets.set(n.layer, arr);
  }

  // ── 主干层序 ──
  const layers = [...buckets.keys()].sort((a, b) => {
    const ia = TRUNK_ORDER.indexOf(a);
    const ib = TRUNK_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const positions = new Map<string, { x: number; y: number }>();

  // ★★★ v8：方法列表的**可见行数** —— 布局和渲染必须用同一个口径，
  //   否则框的高度和实际内容对不上（会溢出或留白）。
  //
  //   ★ 规则：最多 MAX_ROWS 行（高亮方法 + 最多 MAX_SIBLING_METHODS 个邻居）；
  //     高亮方法**永远占一行**。
  const visibleRowsOf = (n: (typeof nodes)[number]): number => {
    const all = n.methods ?? [];
    if (!all.length) return 0;
    return Math.min(all.length, MAX_SIBLING_METHODS + 1);
  };

  // ★★★ v5：节点高度随方法数量变化 ───
  //
  //   一个文件框里有几个方法，框就有多高。
  //   只有 active 方法时是矮框，带 siblings 时是高框。
  //
  // ★★★ v21：**字段也占高度** ★★★
  //   数据体中心模式下那个框显示的是**字段** ——
  //   框要撑得开，字段行才挤得出来。
  const heightOf = (n: (typeof nodes)[number]): number => {
    const count = visibleRowsOf(n);
    const fieldCount = visibleFieldRowsOf(n);
    if (!count && !fieldCount) return NODE_H;
    return NODE_H + count * METHOD_ROW_H + fieldCount * FIELD_ROW_H;
  };

  /**
   * ★★★ v21：字段的**可见行数**。
   *
   * ★ 与方法的 `visibleRowsOf` 同一个口径 ——
   *   布局算的高度和渲染出来的行数必须一致，否则会溢出/留白。
   */
  const visibleFieldRowsOf = (n: (typeof nodes)[number]): number => {
    const all = n.fields ?? [];
    if (!all.length) return 0;
    return Math.min(all.length, MAX_FIELDS);
  };

  /**
   * ★★★ v12：挂载节点（数据体 / 支撑层）的高度。
   *
   *   ★ 为什么单独一个函数：
   *     挂载节点默认只有一行（MOUNT_H = 34px）——
   *     它们是「流动的载体」，不是「类框」，不该占大空间。
   *
   *   ★ 但**有方法时必须撑开**（用户反馈）：
   *     `AgentModelRuntime`（Lombok @Data 的 POJO）有 18 个 getter/setter，
   *     它挂在链路中间 —— 如果还按 34px 画，
   *     方法行要么被裁掉、要么糊成一团。
   *
   *   ★ 代价：数据体一多，画布会变高 ——
   *     但这正是「我要看到方法」的代价，值得。
   */
  const mountHeightOf = (n: (typeof nodes)[number]): number => {
    const count = visibleRowsOf(n);
    const fieldCount = visibleFieldRowsOf(n);
    if (!count && !fieldCount) return MOUNT_H;
    return MOUNT_H + count * METHOD_ROW_H + fieldCount * FIELD_ROW_H;
  };

  // ══════════════════════════════════════════════════════════
  // ★★★ v10：挂载点索引
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 支撑挂载按**宿主**分组 —— 同宿主的多个支撑要占**不同的车道**，
  //     否则它们会叠在一起。
  //
  //   ★ 车道数 = 某条带里「单个宿主的最大支撑数」——
  //     带内节点在横截面上是错开的（竖排 / 横排），
  //     所以每个宿主可以各占一条车道。
  const supportByHost = new Map<string, CanvasMount[]>();
  for (const m of mounts) {
    if (m.domain !== 'support' || !m.host) continue;
    const arr = supportByHost.get(m.host) ?? [];
    arr.push(m);
    supportByHost.set(m.host, arr);
  }

  // ── 数据体挂载 —— 挂在两节点之间 ──
  // ★★★ v28：数据体挂载 —— **单边也要算** ★★★
  //
  //   ★ 旧实现要求 `m.from && m.to` 同时存在 ——
  //     但真实数据里**大量**数据体只有一边：
  //     `ApiResponse` 只挂在入口的返回值上（`to` 有、`from` 空），
  //     `PoolCreateRequest` 只挂在入参上（`from` 有、`to` 空）。
  //
  //   ★ 少了一边就整条挂载被丢掉 ——
  //     数据体既没有框、也没有连线 ❌
  //
  //   ★★★★ v28：**只有 host 的也要算** ★★★★
  //
  //   ★ 真实场景（方法级视图）：
  //     `AgentModelRuntime` 的挂载是
  //     `{ domain: 'data', host: 'X#method', from: '', to: '' }`
  //     —— 它是「这个方法体里用到的数据体」，
  //     没有明确的上下游，但**有宿主**。
  //
  //   ★ 旧实现 `m.from || m.to` 把它漏掉了 ——
  //     结果它成了孤儿，被甩到画布最尾巴 ❌
  const dataMounts = mounts.filter(
    (m) => m.domain === 'data' && (m.from || m.to || m.host),
  );

  // ── 每条带的「支撑车道数」──
  const lanesOf = new Map<string, number>();
  for (const layer of layers) {
    let maxLanes = 0;
    for (const id of buckets.get(layer) ?? []) {
      const n = supportByHost.get(id)?.length ?? 0;
      if (n > maxLanes) maxLanes = n;
    }
    lanesOf.set(layer, maxLanes);
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v10：主干带的位置
  // ══════════════════════════════════════════════════════════
  //
  //   横向：带从左到右排；纵向：从上到下排。
  //
  //   ★ 每条带的推进步长 = 本带宽度 + **支撑车道宽度** + 带间距。
  //     支撑车道必须**预留出来** ——
  //     否则支撑节点会压到下一条带的节点上。
  const bandSpan = new Map<string, number>();
  for (const layer of layers) {
    const ids = buckets.get(layer)!;
    if (direction === 'horizontal') {
      // ★ 竖排 —— 累加每个节点的实际高度
      const span = ids.reduce((sum, id) => {
        const meta = metaById.get(id)!;
        return sum + heightOf(meta) + 12;
      }, -12);
      bandSpan.set(layer, span);
    } else {
      // ★ 横排 —— 高度不影响排布，用最大宽度
      const span = ids.length * (NODE_W + 12) - 12;
      bandSpan.set(layer, span);
    }
  }

  // ★★ 所有带的横截面总跨度 —— 用于居中对齐
  //   横向模式：y 方向的总高（各带取最大）
  //   纵向模式：x 方向的总宽（各带取最大）
  const maxSpan = Math.max(0, ...layers.map((l) => bandSpan.get(l)!));

  // ══════════════════════════════════════════════════════════
  // ★ 主干带起点（沿推进方向）
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 横向模式：推进方向 = x（带从左到右），横截面 = y
  //     · 带内节点竖排，占 y
  //
  //   ★ 纵向模式：推进方向 = y（带从上到下），横截面 = x
  //     · 带内节点横排，占 x
  //
  // ★★★ v28：**推进步长不再受挂载影响** ★★★
  //
  //   旧实现：`offset += NODE_W + laneWidth + BAND_GAP`
  //   —— laneWidth 是「这条带的支撑挂载占多宽」。
  //   于是有支撑挂载的带和没有的带**间距不一样** ❌
  //
  //   新实现：`offset += NODE_W + BAND_GAP`
  //   —— 每一层的间距**完全相同** ✅
  //   挂载改成横切（上下摆开）后，本来就不该再占推进方向的宽度。
  let offset = CROSS_START;
  for (const layer of layers) {
    const ids = buckets.get(layer)!;
    const span = bandSpan.get(layer)!;

    if (direction === 'horizontal') {
      // ★ 竖排 —— 逐个累加高度，在**总跨度**里居中
      let y = CROSS_START + (maxSpan - span) / 2;
      for (const id of ids) {
        const meta = metaById.get(id)!;
        const h = heightOf(meta);
        positions.set(id, { x: offset, y });
        y += h + NODE_GAP;
      }
    } else {
      // ★ 横排 —— 沿 x 排，在**总宽度**里居中
      for (let i = 0; i < ids.length; i++) {
        const along = (span / 2) * -1 + (i + 0.5) * (span / ids.length);
        positions.set(ids[i]!, { x: CROSS_START + along, y: offset });
      }
    }

    // ★ 推进步长 —— **每层都一样**
    offset +=
      direction === 'horizontal'
        ? NODE_W + BAND_GAP
        : NODE_H + BAND_GAP;
  }

  // ══════════════════════════════════════════════════════════
  // ★★★★ v28：**主干的实际横截面范围**
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 用途：支撑层挂载行要排在**主干下方**，
  //     数据体挂载行要排在**主干上方**。
  //
  //   ★ 为什么不能用 `CROSS_START + maxSpan`：
  //     `maxSpan` 是「所有带里最大的那条带的高度」，
  //     而每条带是在总跨度里**居中**的 ——
  //     实际的主干范围可能是 `[CROSS_START + (maxSpan - span)/2, ...]`。
  //     直接用 `CROSS_START + maxSpan` 会把支撑行排得**太靠上**，
  //     压在别的带的节点上 ❌
  //
  //   ★ 所以这里直接量**实际坐标** —— 主干节点的最上/最下边。
  const trunkExtent = (() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const [id, pos] of positions) {
      const meta = metaById.get(id);
      if (!meta || isMountLayer(meta.layer)) continue;
      const size = direction === 'horizontal' ? heightOf(meta) : NODE_W;
      const start = direction === 'horizontal' ? pos.y : pos.x;
      lo = Math.min(lo, start);
      hi = Math.max(hi, start + size);
    }
    if (!Number.isFinite(lo)) return { lo: CROSS_START, hi: CROSS_START };
    return { lo, hi };
  })();
  /** 主干最下边 —— 支撑层挂载行的基准。 */
  const trunkBottom = trunkExtent.hi;
  /** 主干最上边 —— 数据体挂载行的基准。 */
  const trunkTop = trunkExtent.lo;

  // 鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲
  // 鈽呪槄鈽?v28锛氭寕杞借妭鐐圭殑浣嶇疆 鈥斺€?**妯垏鎽嗗紑**
  // 鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲鈺愨晲
  //
  // 鈽?鐢ㄦ埛鍘熻瘽锛?
  //   銆屾敮鎾戝眰銆佹暟鎹綋鍦ㄧ敾甯冧腑鏄剧ず鏄湪瀵瑰簲閾捐矾浣嶇疆妯垏鎽嗗紑锛?
  //     涓嶆槸鍦ㄥ熀纭€灞傚悗闈紝鑰屾槸鍦ㄩ摼璺殑涓よ竟锛?
  //     姣斿鏁版嵁浣撳湪涓婅竟锛屾敮鎾戝眰鍦ㄤ笅鏂广€?
  //
  // 鈽?v27 鍙婁箣鍓嶇殑瀹炵幇锛堜袱涓瘺鐥咃級锛?
  //   鈶?鏁版嵁浣撹惤鍦ㄣ€屼笂娓?鈫?涓嬫父銆嶈繛绾夸腑鐐癸紝鍐嶆部妯埅闈?*寰€涓?*鍋?鈥斺€?
  //      妯悜妯″紡涓嬪氨鏄€屽帇鍦ㄩ摼璺腑闂淬€嶏紝鐢氳嚦鎺夊埌涓嬩竴鏉″甫閲屻€?
  //   鈶?鏀拺灞傝惤鍦ㄥ涓荤殑**鍙宠竟**锛堟í鍚戞ā寮忥級鈥斺€?
  //      閭ｆ鏄€屼笅涓€鏉″甫銆嶇殑鏂瑰悜锛岀瓑浜庢妸鏀拺灞傛帓鍒颁簡鍩虹灞傚悗闈?鉂?
  //
  // 鈽?v28 鐨勫仛娉?鈥斺€?鎶婁袱涓煙鍒嗗埌涓诲共**涓や晶**锛?
  //
  //     妯悜妯″紡锛堟帹杩涙柟鍚?= x锛屾í鎴潰 = y锛?
  //       路 鏁版嵁浣?鈫?涓诲共**涓婃柟**涓€琛岋紙y 璐熸柟鍚戯級
  //       路 鏀拺灞?鈫?涓诲共**涓嬫柟**涓€琛岋紙y 姝ｆ柟鍚戯級
  //
  //     绾靛悜妯″紡锛堟帹杩涙柟鍚?= y锛屾í鎴潰 = x锛?
  //       路 鏁版嵁浣?鈫?涓诲共**宸︿晶**涓€鍒楋紙x 璐熸柟鍚戯級
  //       路 鏀拺灞?鈫?涓诲共**鍙充晶**涓€鍒楋紙x 姝ｆ柟鍚戯級
  //
  // 鈽?鎸傝浇鐨?*鎺ㄨ繘鏂瑰悜浣嶇疆**浠嶇劧瀵瑰簲銆岄摼璺殑鍝竴娈点€嶏細
  //   路 鏁版嵁浣?鈫?銆屼笂娓?鈫?涓嬫父銆嶈繖娈电殑涓偣
  //   路 鏀拺灞?鈫?瀹夸富鎵€鍦ㄧ殑浣嶇疆
  //   涔熷氨鏄锛?*妯悜浣嶇疆 = 鎸傚湪鍝竴娈?*锛?*鎺掑竷鏂瑰悜 = 妯垏鍦ㄥ摢涓€渚?*銆?

  /** 鎸傝浇椤?鈥斺€?璁板綍瀹冩寕鍦ㄥ摢锛堟帹杩涙柟鍚戝潗鏍囷級銆?*/
  interface MountItem {
    unitId: string;
    /** 沿推进方向的位置（锚点）。 */
    anchor: number;
  }

  const dataItems: MountItem[] = [];
  const supportItems: MountItem[] = [];

  /**
   * ★ 节点的宽度 —— 用来算挂载锚点（中心点）。
   *
   * ★ `positions` 只存 `{x, y}`（渲染时要的最小信息），
   *   所以宽度要另外查 —— 主干节点一律 `NODE_W`，挂载节点一律 `MOUNT_W`。
   */
  const widthOf = (id: string): number => {
    const meta = metaById.get(id);
    if (!meta) return NODE_W;
    return isMountLayer(meta.layer) ? MOUNT_W : NODE_W;
  };

  /**
   * ★★★★ v28：**类 id → 方法节点 id** 的解析。
   *
   * ★ 为什么需要：
   *   方法级视图里，**节点**是方法级的（`X#toVOList`），
   *   而**挂载点的 unitId** 是类级的（`X`）——
   *   两者对不上，挂载就找不到对应的框。
   *
   * ★ 真实场景：
   *   节点   `backend:java:AgentConversationConverter#toVOList`
   *   挂载   `{ unitId: 'backend:java:AgentConversationConverter', ... }`
   *
   * ★ 规则：按 `类 id + '#'` 前缀找**唯一**匹配的方法节点。
   *   找到多个就放弃（不猜）—— 宁可少一条线，也不能挂错。
   */
  const methodNodeOf = (classId: string): string | undefined => {
    if (classId.includes('#')) return undefined; // 已经是方法 id
    const prefix = `${classId}#`;
    const hits = nodes.filter((n) => n.id.startsWith(prefix));
    return hits.length === 1 ? hits[0]!.id : undefined;
  };

  /**
   * ★ 挂载对象在**画布上的节点 id**。
   *
   * ★ 挂载的 `unitId` 可能是类 id，而节点是方法 id ——
   *   这里统一解析成「画布上真实存在的那个 id」。
   */
  const mountNodeIdOf = (unitId: string): string =>
    metaById.get(unitId) ? unitId : (methodNodeOf(unitId) ?? unitId);

  /**
   * ★★★ v28：把挂载的锚点**解析到主干节点**上。
   *
   * ★ 为什么需要这一步：
   *   挂载的 `host` / `from` / `to` 有可能指向**另一个挂载节点**
   *   （比如「数据体 → 支撑层的方法」这种链式引用）——
   *   而挂载节点自己不在主干带里，它的 x 是**横切排出来的**，
   *   拿它当锚点会把挂载推到很偏的地方（v27 的老毛病）。
   *
   * ★ 规则（按优先级）：
   *   ① 指向的节点在主干带里 → 直接用它
   *   ② 指向的节点是挂载节点 → 顺着它的 host/from/to **再找一层**主干节点
   *   ③ 还是找不到 → 退到**边的另一端**：
   *      「谁调用了它」或「它调用了谁」——
   *      那个端点通常在主干上（真实工程里就是这样：
   *      `PoolService` 调 `PoolConverter.toVO()`，
   *      而 `PoolConverter` 自己的 host 就是它自己）。
   *   ④ 再找不到 → undefined（走孤儿兜底）
   */
  const trunkAnchorOf = (
    id: string | undefined,
    seen: Set<string> = new Set(),
  ): number | undefined => {
    if (!id) return undefined;
    // ★ 防环 —— 挂载可能指向自己（`PoolConverter` 的 host 就是它自己）
    if (seen.has(id)) return undefined;
    seen.add(id);

    // ── 直接命中主干 ──
    const meta = metaById.get(id);
    const pos = positions.get(id);
    if (meta && pos && !isMountLayer(meta.layer)) {
      return pos.x + widthOf(id) / 2;
    }

    // ── ★ v28：类 id → 方法节点 id ──
    //
    //   方法级视图里，节点是方法级的（`X#toVOList`），
    //   而挂载的 host/from/to 有时是类级的（`X`）——
    //   直接查表查不到，得先换成方法节点 id。
    if (!id.includes('#')) {
      const methodNode = methodNodeOf(id);
      if (methodNode) {
        const m2 = metaById.get(methodNode);
        const p2 = positions.get(methodNode);
        if (m2 && p2 && !isMountLayer(m2.layer)) {
          return p2.x + widthOf(methodNode) / 2;
        }
      }
    }

    // ── 指向挂载节点 → 顺着它再找一层主干 ──
    const mount = mounts.find((m) => m.unitId === id);
    if (mount) {
      const viaHost = trunkAnchorOf(mount.host, seen);
      if (viaHost !== undefined) return viaHost;
      const viaFrom = trunkAnchorOf(mount.from, seen);
      if (viaFrom !== undefined) return viaFrom;
      const viaTo = trunkAnchorOf(mount.to, seen);
      if (viaTo !== undefined) return viaTo;
    }

    // ── ★ v28：退到**边的另一端** ──
    //
    //   「谁调用了它」或「它调用了谁」——
    //   那个端点通常在主干上。
    //
    //   ★ 真实场景：
    //     `PoolService` ──调用──> `PoolConverter#toVO`
    //     而 `PoolConverter` 的 mount host 恰恰是**它自己** ——
    //     顺着 host/from/to 找不到主干，只能从边找。
    for (const e of edges) {
      const other = e.from === id ? e.to : e.to === id ? e.from : undefined;
      if (!other) continue;
      const otherMeta = metaById.get(other);
      const otherPos = positions.get(other);
      if (otherMeta && otherPos && !isMountLayer(otherMeta.layer)) {
        return otherPos.x + widthOf(other) / 2;
      }
    }
    return undefined;
  };

  // ── ① 数据体 —— 锚在「上游 → 下游」这段的中点 ──
  for (const m of dataMounts) {
    const aCenter = trunkAnchorOf(m.from);
    const bCenter = trunkAnchorOf(m.to);
    // ★ v28：只有 host 的数据体 —— 锚在宿主那一段
    const hCenter = aCenter === undefined && bCenter === undefined ? trunkAnchorOf(m.host) : undefined;
    if (aCenter === undefined && bCenter === undefined && hCenter === undefined) continue;
    const anchor =
      aCenter !== undefined && bCenter !== undefined
        ? (aCenter + bCenter) / 2
        : (aCenter ?? bCenter ?? hCenter)!;
    // ★ v28：挂载对象可能只有类 id，而节点是方法 id —— 统一解析
    dataItems.push({ unitId: mountNodeIdOf(m.unitId), anchor });
  }

  // ── ② 支撑层 —— 锚在宿主上 ──
  for (const [hostId, list] of supportByHost) {
    const anchor = trunkAnchorOf(hostId);
    if (anchor === undefined) continue;
    for (const m of list) {
      // ★ v28：同上 —— 类 id → 方法节点 id
      supportItems.push({ unitId: mountNodeIdOf(m.unitId), anchor });
    }
  }

  const placeMounts = (
    items: MountItem[],
    side: '-' | '+',
    base: number,
  ): void => {
    if (!items.length) return;
    const byAnchor = new Map<string, MountItem[]>();
    for (const it of items) {
      const key = String(Math.round(it.anchor));
      const arr = byAnchor.get(key) ?? [];
      arr.push(it);
      byAnchor.set(key, arr);
    }
    for (const group of byAnchor.values()) {
      // ★★★★ v28：**按这一组里最高的挂载框留出空间** ★★★★
      //
      //   ★ 旧实现固定用 `MOUNT_H`（34px）——
      //     但数据体框会**撑高**（有字段 / 有方法时可达 154px），
      //     于是它会**压到主干上** ❌
      //
      //   ★ 现在：这一组最高的框有多高，上方/下方就留多远。
      //
      //   ★ 注意：横截面方向要用**对应方向的尺寸** ——
      //     横向模式的横截面是 y（看高度），
      //     纵向模式的横截面是 x（看宽度）。
      const tallest = group.reduce((max, it) => {
        const meta = metaById.get(it.unitId);
        if (!meta) return Math.max(max, MOUNT_H);
        return direction === 'horizontal'
          ? Math.max(max, mountHeightOf(meta))
          : Math.max(max, MOUNT_W);
      }, MOUNT_H);

      group.forEach((it, i) => {
        const lateral = i * (MOUNT_W + MOUNT_ROW_GAP);
        if (direction === 'horizontal') {
          const y =
            side === '-'
              ? base - MOUNT_ROW_OFFSET - tallest
              : base + MOUNT_ROW_OFFSET;
          positions.set(it.unitId, { x: it.anchor - MOUNT_W / 2 + lateral, y });
        } else {
          const x =
            side === '-'
              ? base - MOUNT_ROW_OFFSET - MOUNT_W
              : base + MOUNT_ROW_OFFSET;
          positions.set(it.unitId, { x, y: it.anchor - MOUNT_H / 2 });
        }
      });
    }
  };

  // ★ 数据体挂载行 —— 主干**上方**（基准是主干的实际最上边）
  placeMounts(dataItems, '-', trunkTop);
  // ★ 支撑层挂载行 —— 主干**下方**（基准是主干的实际最下边）
  placeMounts(supportItems, '+', trunkBottom + MOUNT_ROW_OFFSET);

  // ══════════════════════════════════════════════════════════
  // ★★★ v28：没有挂载点的「孤儿」挂载节点
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 数据体 / 支撑层里，有一部分**不属于任何挂载点**
  //     （比如它只是「被引用」，但没有构成流动或挂载关系）。
  //   ★ 还有一部分是**链路上的参与者**（比如 `PoolConverter#toVO`
  //     —— 它被 `PoolService` 调用，但内核没有为它生成挂载记录）。
  //
  //   ★ v28 的处理：按**边**找它在主干上的位置 ——
  //     「谁调用了它」/「它调用了谁」，
  //     那一端通常在主干带里。
  //     找到就挂在那一段（横切在上/下方），
  //     找不到才排到末尾兜底。
  const orphans = mountNodes.filter((n) => !positions.has(n.id));
  if (orphans.length) {
    // ── 先按边找锚点 ──
    const anchored: MountItem[] = [];
    const unanchored: string[] = [];
    for (const n of orphans) {
      let anchor: number | undefined;
      for (const e of edges) {
        const other = e.from === n.id ? e.to : e.to === n.id ? e.from : undefined;
        if (!other) continue;
        const otherMeta = metaById.get(other);
        const otherPos = positions.get(other);
        if (otherMeta && otherPos && !isMountLayer(otherMeta.layer)) {
          anchor = otherPos.x + widthOf(other) / 2;
          break;
        }
      }
      if (anchor === undefined) unanchored.push(n.id);
      else anchored.push({ unitId: n.id, anchor });
    }

    // ── 有锚点的 → 挂到对应那一段（横向模式下「上方」是数据体，撑住层次）──
    //
    //   ★ 支撑层 / 未分类统一排在**下方** ——
    //     它们不是「层间流动的载体」，不该占用上方那条数据体行。
    placeMounts(anchored, '+', trunkBottom + MOUNT_ROW_OFFSET);

    // ── 真孤儿 → 排在末尾兜底 ──
    if (unanchored.length) {
      const tailOffset = offset;
      const orphanBase = trunkBottom + MOUNT_ROW_OFFSET * 2;
      unanchored.forEach((id, i) => {
        if (direction === 'horizontal') {
          positions.set(id, {
            x: tailOffset + i * (MOUNT_W + MOUNT_ROW_GAP),
            y: orphanBase,
          });
        } else {
          positions.set(id, {
            x: trunkBottom + MOUNT_ROW_OFFSET * 2,
            y: tailOffset + i * (MOUNT_H + MOUNT_ROW_GAP),
          });
        }
      });
    }
  }

  // ══════════════════════════════════════════════════════════
  // ── 组装节点 ──
  // ══════════════════════════════════════════════════════════
  const out: CanvasNode[] = [];
  for (const n of nodes) {
    const pos = positions.get(n.id);
    if (!pos) continue;
    const isMount = isMountLayer(n.layer);
    out.push({
      id: n.id,
      label: n.label,
      layer: n.layer,
      kind: n.kind,
      focus: n.focus,
      sub: n.sub,
      methods: n.methods,
      // ★★★ v21：字段 —— 数据体框里显示的字段
      fields: n.fields,
      x: pos.x,
      y: pos.y,
      w: isMount ? MOUNT_W : NODE_W,
      // ★★★ v12：挂载节点（数据体 / 支撑层）**有方法时也要撑高** ——
      //   原来一律用 MOUNT_H（34px），
      //   于是 `AgentModelRuntime` 这种带方法的框被压扁，
      //   方法行挤不出来 / 溢出裁掉。
      h: isMount ? mountHeightOf(n) : heightOf(n),
    });
  }

  // ══════════════════════════════════════════════════════════
  // ── 组装边 ──
  // ══════════════════════════════════════════════════════════
  const outEdges: CanvasEdge[] = [];
  const seen = new Set<string>();
  for (const e of edges) {
    if (!positions.has(e.from) || !positions.has(e.to)) continue;
    const key = `${e.from}->${e.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    outEdges.push(e);
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v10：挂载边 —— 把挂载关系画出来
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 数据体 → 「上游 → 数据体 → 下游」两段（虚线）
  //   ★ 支撑层 → 「宿主 → 支撑」一段（点线）
  //
  //   ★ 这两类边**独立于**主干边 —— 它们表达的是
  //     「谁挂在哪」，不是「谁调用谁」。
  for (const m of mounts) {
    // ★★★ v28：数据体挂载**单边也要画** ★★★
    //
    //   ★ 旧实现要求 `m.from && m.to` 同时存在 ——
    //     但真实数据里大量数据体只有一边：
    //     `ApiResponse` 只挂在入口的返回值上（只有 `to`），
    //     `PoolCreateRequest` 只挂在入参上（只有 `from`）。
    //     少一边 → 整条挂载的线都消失 ❌
    //
    // ★ v28：挂载的 id 可能是**类 id**，而节点是**方法 id** ——
    //   统一解析成画布上真实存在的 id。
    const unitId = mountNodeIdOf(m.unitId);
    const fromId = m.from ? mountNodeIdOf(m.from) : undefined;
    const toId = m.to ? mountNodeIdOf(m.to) : undefined;
    const hostId = m.host ? mountNodeIdOf(m.host) : undefined;

    if (m.domain === 'data' && (fromId || toId || hostId)) {
      if (!positions.has(unitId)) continue;

      // ── 上游那一段（有 from 才有）──
      if (fromId && positions.has(fromId)) {
        outEdges.push({
          from: fromId,
          to: unitId,
          kind: 'data',
          via: m.via,
          // ★★★ v12：标出「哪个方法把这个数据体带进来的」
          //   —— `chat(AgentChatRequest)` → `AgentChatRequest`
          method: m.fromMethod
            ? { from: m.fromMethod, to: unitId }
            : undefined,
          label: m.fromMethod,
        });
      }

      // ── 下游那一段（有 to 才有）──
      if (toId && positions.has(toId)) {
        outEdges.push({
          from: unitId,
          to: toId,
          kind: 'data',
          via: m.via,
          // ★ 同理 —— 下游哪个方法消费了它
          method: m.toMethod
            ? { from: unitId, to: m.toMethod }
            : undefined,
          label: m.toMethod,
        });
      }

      // ── 只有 host 的数据体（v28）──
      //
      //   「这个方法体里用到了它」—— 没有明确的上下游，
      //   但有宿主 —— 连一条**宿主 → 数据体**的线。
      if (!fromId && !toId && hostId && positions.has(hostId)) {
        outEdges.push({
          from: hostId,
          to: unitId,
          kind: 'data',
          via: m.via,
          label: m.hostMethod,
        });
      }
    } else if (m.domain === 'support' && hostId) {
      if (!positions.has(hostId) || !positions.has(unitId)) continue;
      outEdges.push({
        from: hostId,
        to: unitId,
        kind: 'mount',
        via: m.via,
        // ★★★ v12：支撑层也要标出「宿主是哪个方法用它的」
        label: m.hostMethod,
      });
    }
  }

  return { nodes: out, edges: outEdges };
}

// ══════════════════════════════════════════════════════════
// 组件
// ══════════════════════════════════════════════════════════

export interface RelationCanvasProps {
  nodes: {
    id: string;
    label: string;
    layer: string;
    kind: 'entry' | 'unit' | 'table';
    sub?: string;
  }[];
  edges: CanvasEdge[];
  /**
   * ★★★ v10：**横切挂载点** —— 「数据体 / 工具挂在链路的哪一段」。
   *
   *   ★ 没有挂载点时，布局退化成「纯主干分列」——
   *     老数据（没 mounts 字段）也能正常显示。
   */
  mounts?: CanvasMount[];
  /** 当前焦点节点 id */
  focusId?: string | null;
  /**
   * ★ 单击节点 —— **只高亮，不切换画布中心**。
   *
   *   为什么：画布上节点挨得近，点一下就换中心，
   *   用户的注意力会被拽走 —— 误触率高得没法用。
   *   所以单击只做「我看看这个」，真正要换中心去点左边的树。
   */
  onHighlight?: (id: string | null) => void;
  /**
   * ★ 双击节点 —— **让左边的树展开并定位到这个对象**。
   *
   *   同样不切换画布中心 —— 展开是「去看原始出处」，
   *   和「以它为中心重画关系」是两件事，混在一起会让人失去方向感。
   */
  onRevealInTree?: (id: string) => void;
  /** 布局方向 */
  direction: CanvasDirection;
  /** 切换方向 */
  onDirectionChange: (d: CanvasDirection) => void;
  /**
   * ★★★ 工具栏右侧的**扩展插槽** —— 深度（1/2/3 跳）控件。
   *
   *   ★ 为什么做成插槽而不是直接写死在画布里？
   *     深度控件**有状态**（选中几跳）且**要重新拉数据**，
   *     它属于面板层，不属于画布层。
   *     但它**必须和缩放按钮排在同一行** —— 它们是「同一组视图控制」。
   *
   *   ★ 用插槽（render prop）而不是 children 节点：
   *     这样父组件能精确控制它在工具栏里的位置（右侧），
   *     而不用把整个工具栏的结构暴露给父组件。
   */
  toolbarExtra?: React.ReactNode;
}

/**
 * ★★★ 关系画布组件。
 */
export function RelationCanvas({
  nodes,
  edges,
  mounts,
  focusId,
  onHighlight,
  onRevealInTree,
  direction,
  onDirectionChange,
  toolbarExtra,
}: RelationCanvasProps): React.ReactElement {
  // ── 视口状态 ──
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  /** 拖拽状态 */
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  /** ★ 当前高亮的节点 —— 单击的结果 */
  const [highlighted, setHighlighted] = useState<string | null>(null);
  /** ★ 画布 DOM 引用 —— 用于挂原生事件监听 */
  const canvasRef = useRef<HTMLDivElement | null>(null);

  // ══════════════════════════════════════════════════════════
  // ★★★ 选区清理 —— 防止拖拽/双击留下文字高亮
  // ══════════════════════════════════════════════════════════
  //
  // CSS 的 `user-select: none` 只能防住「**新**产生的选中」，
  // 防不住**已经存在**的选区 ——
  // 用户在别处（正文/表格）选了字，再拖到画布上，
  // 会看到那一片蓝色高亮块跟着鼠标跑（选区跨到了画布里）。
  //
  // 所以在每次按下 / 拖拽 / 双击时主动清掉选区。
  const clearSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel) return;
    // ★ removeAllRanges 只清「范围」，还要把 type 复位，
    //   否则某些浏览器里选区还处于「活动」状态。
    if (sel.rangeCount > 0) sel.removeAllRanges();
    sel.empty?.();
  }, []);

  // ── 布局 ──
  const data = useMemo(
    () =>
      layoutCanvas(
        nodes.map((n) => ({ ...n, focus: n.id === focusId })),
        edges,
        direction,
        mounts,
      ),
    [nodes, edges, direction, focusId, mounts],
  );

  /** 内容尺寸 —— 用来算缩放范围和空白区 */
  const bounds = useMemo(() => {
    let maxX = 0;
    let maxY = 0;
    // ★ v28：数据体挂到主干**上方**，y 可能是负的 ——
    //   所以这里也要跟踪**最小值**，否则画布会把它裁掉。
    let minX = 0;
    let minY = 0;
    for (const n of data.nodes) {
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
    }
    return {
      w: maxX - minX + 60,
      h: maxY - minY + 60,
      // ★ 内容左上角相对原点的偏移 —— 渲染时要把负坐标平移进来
      minX,
      minY,
    };
  }, [data]);

  // ── 缩放（以光标为锚点）──
  const zoomAt = useCallback((factor: number, clientX?: number, clientY?: number) => {
    setScale((prev) => {
      const next = Math.min(2.5, Math.max(0.25, prev * factor));
      if (next === prev) return prev;
      // ★ 以光标为锚点 —— 内容在光标下保持不动
      if (clientX !== undefined && clientY !== undefined) {
        // ★ 用 ref 而不是 document.querySelector ——
        //   页面上可能有多个画布时，querySelector 会拿到**第一个**，
        //   缩放锚点就算到别的画布上去了。
        const rect = canvasRef.current?.getBoundingClientRect();
        if (rect) {
          const px = clientX - rect.left;
          const py = clientY - rect.top;
          setOffset((o) => ({
            x: px - ((px - o.x) * next) / prev,
            y: py - ((py - o.y) * next) / prev,
          }));
        }
      }
      return next;
    });
  }, []);

  // ══════════════════════════════════════════════════════════
  // ★★★ 滚轮缩放 —— **必须用非被动（non-passive）原生监听**
  // ══════════════════════════════════════════════════════════
  //
  // ★★★ 踩过的坑 ★★★
  //
  //   React 的 `onWheel` 是**被动监听**（passive: true）——
  //   浏览器在 wheel 事件上默认 passive，因为「等事件跑完再滚动」
  //   能保证滚动流畅（touch 场景需要）。
  //
  //   后果：在 `onWheel` 里调 `e.preventDefault()` **不生效**，
  //   浏览器照样滚页面 —— 于是「滚轮缩放画布」变成了
  //   「缩放画布 + 整个页面上/下滚」★★★
  //
  //   ★ 唯一可靠的做法：`addEventListener(..., { passive: false })`
  //     明确声明「我要自己处理滚动」，preventDefault 才有效。
  //
  //   ★ 顺带解决：**滚轮在画布上一律缩放**，不再要求按 Ctrl ——
  //     否则用户滚一下，画布缩放没反应、页面却滚走了，非常困惑。
  //     （Ctrl+滚轮 依然是缩放，行为一致。）
  const wheelRef = useRef<{ zoom: (factor: number, x: number, y: number) => void } | null>(null);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const onWheelNative = (e: WheelEvent): void => {
      // ★ 无论按不按 Ctrl，滚轮在画布上都是「缩放」
      e.preventDefault();
      const zoom = wheelRef.current;
      if (!zoom) return;
      // ★ deltaMode 归一化 —— Firefox 的 deltaMode=1（行）要换算成像素
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
      const delta = e.deltaY * unit;
      if (delta === 0) return;
      zoom.zoom(delta < 0 ? 1.12 : 0.89, e.clientX, e.clientY);
    };

    el.addEventListener('wheel', onWheelNative, { passive: false });
    return () => el.removeEventListener('wheel', onWheelNative);
  }, []);

  // ★ 把 zoomAt 挂到 ref 上 —— 让原生监听能拿到最新的闭包
  useEffect(() => {
    wheelRef.current = { zoom: zoomAt };
  }, [zoomAt]);

  // ── 拖拽平移 ──
  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    setOffset({ x: d.ox + (e.clientX - d.x), y: d.oy + (e.clientY - d.y) });
  }, []);

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    dragRef.current = null;
    setDragging(false);
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
  }, []);

  // ── 适配窗口 ──
  const fit = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const sx = (rect.width - 40) / bounds.w;
    const sy = (rect.height - 40) / bounds.h;
    const s = Math.min(sx, sy);
    setScale(Math.min(2.5, Math.max(0.25, s)));
    setOffset({
      x: (rect.width - bounds.w * s) / 2,
      y: (rect.height - bounds.h * s) / 2,
    });
  }, [bounds]);

  // ── 单击 / 双击 ──
  //
  // ★★ 这里有个坑：`dblclick` 触发**之后**，`click` 还会再触发一次。
  //   如果单击立即执行，双击就变成「高亮 + 展开」两次动作。
  //
  //   所以：单击**延迟**一个短窗口，等一下看有没有等到双击。
  //   窗口取 220ms —— 略短于系统默认的双击间隔（500ms），
  //   手感上察觉不到延迟，但能可靠地区分单击和双击。
  const clickTimer = useRef<number | null>(null);

  const clearClickTimer = useCallback(() => {
    if (clickTimer.current !== null) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
  }, []);

  /** 单击 —— 只高亮 */
  const onNodeClick = useCallback(
    (id: string) => {
      clearClickTimer();
      clickTimer.current = window.setTimeout(() => {
        clickTimer.current = null;
        setHighlighted((prev) => (prev === id ? null : id));
        onHighlight?.(id);
      }, 220);
    },
    [clearClickTimer, onHighlight],
  );

  /** 双击 —— 让左边的树展开定位 */
  const onNodeDoubleClick = useCallback(
    (id: string, e?: React.MouseEvent) => {
      // ★ 双击前清选区 —— 浏览器默认会选中被双击的那个词
      clearSelection();
      e?.preventDefault();
      clearClickTimer();
      // ★ 双击时把高亮也落到这个节点上 —— 用户已经明确「我在看这个」
      setHighlighted(id);
      onHighlight?.(id);
      onRevealInTree?.(id);
    },
    [clearClickTimer, onHighlight, onRevealInTree, clearSelection],
  );

  /** ★★★ v11：双击**方法行** —— 定位到树里的那一个方法 */
  const onMethodDoubleClick = useCallback(
    (nodeId: string, methodId: string, e: React.MouseEvent) => {
      // ★ 关键：`stopPropagation` —— 否则会冒泡到节点的双击处理，
      //   结果「定位到方法」和「定位到文件」同时触发，
      //   树会跳到文件那一行（方法定位被覆盖）❌
      e.stopPropagation();
      e.preventDefault();
      clearSelection();
      clearClickTimer();
      setHighlighted(nodeId);
      onHighlight?.(nodeId);
      // ★ 方法 id 形如 `<unitId>#<methodName>` —— 树里也是这个 id
      onRevealInTree?.(methodId);
    },
    [clearClickTimer, onHighlight, onRevealInTree, clearSelection],
  );

  // ★ 卸载时清掉定时器 —— 否则会对已卸载的组件 setState
  useEffect(() => clearClickTimer, [clearClickTimer]);

  /** 点空白处 —— 取消高亮 */
  const onCanvasPointerDown = useCallback(
    (e: React.PointerEvent) => {
      // ★ 拖拽/点击前先清掉可能存在的选区
      clearSelection();
      // ★ 点节点不触发平移
      if ((e.target as HTMLElement).closest('.rc-node')) return;
      dragRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
      setDragging(true);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    [offset, clearSelection],
  );

  // ══════════════════════════════════════════════════════════
  // ★★★ 原生事件拦截 —— 彻底断掉「选中文字 → 触发搜索」
  // ══════════════════════════════════════════════════════════
  //
  // 为什么要单独拦这些：
  //
  //   1. `dblclick` —— 浏览器**先选中单词**，再派发 dblclick 事件。
  //      所以只在 onDoubleClick 里 preventDefault 是**拦不住**选词的，
  //      必须在更早的 `mousedown` 阶段就拦。
  //
  //   2. `dragstart` —— 拖拽节点文字会触发 HTML5 拖放，
  //      浏览器会显示「拖拽幽灵图」，并且某些环境会把它当搜索/分享操作。
  //
  //   3. `selectstart` —— 兜底：即便 CSS 没生效（比如浏览器差异），
  //      也在选区开始的瞬间掐断。
  //
  //   4. `contextmenu` —— 右键时不弹系统菜单，避免打断操作。
  const onNativeMouseDown = useCallback(
    (e: React.MouseEvent) => {
      // ★ 只拦画布内的，工具栏的按钮照常工作
      clearSelection();
      // ★ 阻止默认的文本选择 / 拖放启动
      e.preventDefault();
    },
    [clearSelection],
  );

  const onNativeDragStart = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  const onNativeDoubleClick = useCallback((e: React.MouseEvent) => {
    // ★ 双击时再次清选区 —— 兜住某些浏览器的延迟选词
    clearSelection();
    e.preventDefault();
  }, [clearSelection]);

  // ══════════════════════════════════════════════════════════
  // ★ 原生 `selectstart` 监听 —— CSS 之外的兜底
  // ══════════════════════════════════════════════════════════
  //
  // React 的类型定义里**没有** `onSelectStart`（它是非标准 DOM 事件），
  // 所以只能用 `addEventListener` 挂原生监听。
  //
  // 作用：在选区**刚开始**的那一瞬就掐断 ——
  // 这是最后一道保险，万一某个浏览器没认 `user-select: none`，
  // 也不会出现「选中文字 → 触发搜索」。
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onSelectStart = (e: Event) => {
      e.preventDefault();
    };
    el.addEventListener('selectstart', onSelectStart);
    return () => el.removeEventListener('selectstart', onSelectStart);
  }, []);

  return (
    <div className="rc-wrap">
      {/* ══════════════════════════════════════════════════════════
          工具栏 —— 缩放 + 方向 + （深度）
          ══════════════════════════════════════════════════════════ */}
      <div className="rc-toolbar">
        <button type="button" className="rc-tool" onClick={() => zoomAt(1.2)} title="放大">
          ＋
        </button>
        <button type="button" className="rc-tool" onClick={() => zoomAt(0.83)} title="缩小">
          －
        </button>
        <button type="button" className="rc-tool" onClick={fit} title="适配窗口">
          ⤢
        </button>
        <span className="rc-zoom">{Math.round(scale * 100)}%</span>

        <span className="rc-sep" />

        {/* ★ 方向切换 —— 横向 / 纵向 */}
        <button
          type="button"
          className={`rc-tool rc-dir ${direction === 'horizontal' ? 'active' : ''}`}
          onClick={() => onDirectionChange('horizontal')}
          title="横向排列（自左而右）"
        >
          ←→
        </button>
        <button
          type="button"
          className={`rc-tool rc-dir ${direction === 'vertical' ? 'active' : ''}`}
          onClick={() => onDirectionChange('vertical')}
          title="纵向排列（自上而下）"
        >
          ↕
        </button>

        {/* ★★★ 深度（1/2/3 跳）—— 和缩放按钮同属「视图控制」，排同一行 */}
        {toolbarExtra && <span className="rc-sep" />}
        {toolbarExtra}
      </div>

      {/* ══════════════════════════════════════════════════════════
          画布
          ══════════════════════════════════════════════════════════ */}
      <div
        ref={canvasRef}
        className={`rc-canvas ${dragging ? 'dragging' : ''}`}
        onPointerDown={onCanvasPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        // ★ 拦截原生行为 —— 防止选中文字 / 触发浏览器搜索
        onMouseDown={onNativeMouseDown}
        onDragStart={onNativeDragStart}
        onDoubleClick={onNativeDoubleClick}
      >
        <div
          className="rc-stage"
          style={{
            // ★ v28：把内容整体平移进来 ——
            //   数据体挂到主干上方时 y 可能是负的，
            //   不平移的话会被画布裁掉。
            transform: `translate(${offset.x - bounds.minX * scale}px, ${
              offset.y - bounds.minY * scale
            }px) scale(${scale})`,
          }}
        >
          {/* ── 边（先画，压在节点下面）── */}
          <svg className="rc-edges" width={bounds.w} height={bounds.h}>
            {data.edges.map((e, i) => {
              const a = data.nodes.find((n) => n.id === e.from);
              const b = data.nodes.find((n) => n.id === e.to);
              if (!a || !b) return null;
              const { d, mid } = edgePath(a, b, direction);
              // ★★★ v9：方法级边 —— 在连线中点标出「调了哪个方法」
              //
              //   ★ 只标**终点的方法名**（`selectPage()`）——
              //     起点的方法名已经在起点节点上显示了，重复标会挤。
              //
              // ★★★ v12：数据体边用 `label` —— 标的是
              //   「**哪个方法**把这个数据体带进来的」（`chat()`），
              //   而不是终点的方法名（终点是数据体，没有方法）。
              const label = e.label
                ? `${e.label}()`
                : e.method
                  ? `${e.method.to}()`
                  : undefined;
              return (
                <g key={i}>
                  <path d={d} className={`rc-edge ${e.kind}`} />
                  <circle cx={mid.x} cy={mid.y} r={2.5} className={`rc-edge-dot ${e.kind}`} />
                  {label && (
                    <text
                      x={mid.x}
                      y={mid.y - 6}
                      className="rc-edge-label"
                      textAnchor="middle"
                    >
                      {label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {/* ── 节点 ──
              ★ 单击只高亮，双击让左树展开定位 —— 都不换中心 */}
          {data.nodes.map((n) => {
            const isHi = highlighted === n.id;
            // ★★★ v8：方法列表 —— 文件框里列方法
            //
            //   ★ **按源文件里的位置排序**，高亮方法**留在原位**。
            //
            //   ★ 为什么：
            //     切换同一个 Controller 的不同接口时，
            //     方法列表是同一批方法，只是「哪个被点亮」变了。
            //     如果高亮的每次都跳到第一位（老做法），
            //     用户的眼睛要重新找位置 —— 非常晃。
            //
            //   ★ 降级：内核没给 `order` 时（老数据）→ 老做法（高亮排最前）。
            const all = n.methods ?? [];
            const hasOrder = all.some((m) => m.order !== undefined);
            const ordered = hasOrder
              ? [...all].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
              : [...all].sort((a, b) => Number(!!b.active) - Number(!!a.active));

            // ★ 折叠 —— 除高亮方法外，最多再列 N 个
            const activeIdx = ordered.findIndex((m) => m.active);
            const MAX_ROWS = MAX_SIBLING_METHODS + 1;
            let shown = ordered;
            let hidden = 0;
            if (ordered.length > MAX_ROWS) {
              // ★ 保留高亮 + 前 N-1 个
              const head = ordered.slice(0, MAX_ROWS - 1);
              if (activeIdx >= MAX_ROWS - 1) {
                head[head.length - 1] = ordered[activeIdx]!;
              }
              shown = head;
              hidden = ordered.length - shown.length;
            }

            // ★★★ v21：**字段** —— 数据体框里的内容 ★★★
            //
            //   ★ 字段按**声明顺序**显示（扫描器保序）——
            //     字段的顺序本身带信息（主键在前、外键在后）。
            //
            //   ★ 折叠口径与 `visibleFieldRowsOf` 一致 ——
            //     布局算高度、这里算行数，必须是同一个数。
            const allFields = n.fields ?? [];
            const shownFields = allFields.slice(0, MAX_FIELDS);
            const hiddenFields = allFields.length - shownFields.length;

            return (
              <div
                key={n.id}
                className={`rc-node rc-layer-${n.layer} ${n.kind} ${n.focus ? 'focus' : ''} ${
                  isHi ? 'highlight' : ''
                }`}
                style={{ left: n.x, top: n.y, width: n.w, height: n.h }}
                onClick={() => onNodeClick(n.id)}
                onDoubleClick={(e) => onNodeDoubleClick(n.id, e)}
                title={
                  n.sub
                    ? `${n.label}\n${n.sub}\n（单击高亮，双击在左侧树中定位）`
                    : `${n.label}\n（单击高亮，双击在左侧树中定位）`
                }
              >
                <span className="rc-node-label">{n.label}</span>
                {/* ★ v8：副标题可能有多行（文件路径 + 路由串）——
                    用 `<span>` 分行渲染，`white-space: nowrap` 仍保留。 */}
                {n.sub &&
                  n.sub.split('\n').map((line, i) => (
                    <span className="rc-node-sub" key={i}>
                      {line}
                    </span>
                  ))}

                {/* ★★★ 方法列表 —— UML 类图的「槽位」 */}
                {shown.length > 0 && (
                  <div className="rc-node-methods">
                    {shown.map((m) => (
                      <div
                        key={m.id}
                        className={`rc-method ${m.active ? 'rc-method-active' : 'rc-method-sibling'}${
                          // ★★★ v26：辅助方法 —— 淡显 + 斜体，和核心方法区分开
                          m.helper ? ' rc-method-helper' : ''
                        }`}
                        // ★★★ v11：双击方法行 —— 让左边的树定位到**这个方法**
                        //
                        //   ★ 为什么要有这一层：
                        //     节点双击只能定位到**文件**（树里的类/单元项）。
                        //     用户要的是「定位到我正在看的那个方法」——
                        //     功能层的树项是「类 → 方法列表」两层结构，
                        //     定位到类还得自己找哪个方法。
                        //
                        //   ★ `stopPropagation` 很重要 ——
                        //     否则会同时触发节点的双击（定位到文件），
                        //     方法定位就被覆盖了。
                        onDoubleClick={(e) => onMethodDoubleClick(n.id, m.id, e)}
                        title={`${m.name}${m.signature ? ` — ${m.signature}` : ''}（双击在左侧树中定位）`}
                      >
                        <span className="rc-method-dot" />
                        <span className="rc-method-name">{m.name}</span>
                        {/* ★★★ v12：方法签名内联显示 ——
                            `create(AgentChatRequest)` ——
                            让用户**不点开**就知道这个方法要什么、返回什么。
                            ★ 只显示参数部分（`name` 已经单独渲染了）。 */}
                        {m.params && (
                          <span className="rc-method-params">{m.params}</span>
                        )}
                      </div>
                    ))}
                    {hidden > 0 && (
                      <div className="rc-method rc-method-more">还有 {hidden} 个方法…</div>
                    )}
                  </div>
                )}

                {/* ★★★ v21：**字段列表** —— 数据体框里的「槽位」 ★★★
                    ★ 数据体是纯被动的 —— 它没有行为，只有形状。
                      所以选它的时候，框里显示的是**字段**：
                        conversationId: String
                        message: String ✓
                    ★ 字段比 getter/setter 有用 ——
                      类型和「是否必填」都在，getter/setter 一点信息都没有。 */}
                {shownFields.length > 0 && (
                  <div className="rc-node-methods rc-node-fields">
                    {shownFields.map((f) => (
                      <div
                        key={f.name}
                        className="rc-method rc-field"
                        title={f.comment ? `${f.name}: ${f.type} —— ${f.comment}` : `${f.name}: ${f.type}`}
                      >
                        <span className="rc-field-dot" />
                        <span className="rc-field-name">{f.name}</span>
                        <span className="rc-field-type">{f.type}</span>
                        {/* ★ 必填 —— 用 ✓ 标出来，一眼看出哪些是必传字段 */}
                        {f.required && <span className="rc-field-req">✓</span>}
                      </div>
                    ))}
                    {hiddenFields > 0 && (
                      <div className="rc-method rc-method-more">还有 {hiddenFields} 个字段…</div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── 图例 ── */}
      <div className="rc-legend">
        <span className="rc-legend-item rc-layer-entry">入口层</span>
        <span className="rc-legend-item rc-layer-function">功能层</span>
        <span className="rc-legend-item rc-layer-foundation">基础层</span>
        <span className="rc-legend-item rc-layer-data">数据体</span>
        <span className="rc-legend-item rc-layer-support">支撑层</span>
        <span className="rc-legend-item rc-layer-table">表</span>
        {/* ★ v5：方法图例 —— 说明框里两种方法的区别 */}
        <span className="rc-legend-sep" />
        <span className="rc-legend-item rc-legend-method">
          <i className="rc-legend-dot rc-legend-dot-active" />
          链路上
        </span>
        <span className="rc-legend-item rc-legend-method">
          <i className="rc-legend-dot rc-legend-dot-sibling" />
          同文件其它方法
        </span>
      </div>
    </div>
  );
}

/**
 * ★ 边的路径 —— 从节点边缘到节点边缘。
 *
 *   横向：从右边中点 → 左边中点
 *   纵向：从下边中点 → 上边中点
 */
function edgePath(
  a: CanvasNode,
  b: CanvasNode,
  direction: CanvasDirection,
): { d: string; mid: { x: number; y: number } } {
  if (direction === 'horizontal') {
    const x1 = a.x + a.w;
    const y1 = a.y + a.h / 2;
    const x2 = b.x;
    const y2 = b.y + b.h / 2;
    const mx = (x1 + x2) / 2;
    return {
      d: `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`,
      mid: { x: mx, y: (y1 + y2) / 2 },
    };
  }
  const x1 = a.x + a.w / 2;
  const y1 = a.y + a.h;
  const x2 = b.x + b.w / 2;
  const y2 = b.y;
  const my = (y1 + y2) / 2;
  return {
    d: `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`,
    mid: { x: (x1 + x2) / 2, y: my },
  };
}
