import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';

import {
  allocateChannels,
  routeOrthogonal,
  type EdgeRoute,
  type Obstacle,
} from './edgeRouting.js';
import {
  edgeKey,
  routeWithLibavoid,
  spreadEdgeLabels,
  type RoutedEdgeResult,
} from './libavoidRouting.js';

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
  kind: 'entry' | 'unit' | 'table' | 'method';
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
  /**
   * ★★★ v30：**类内关联** —— 「这个类内部的方法互相调用」。
   *
   *   ★ 用户原话：
   *     「一个类多个方法关联时，使用类内关联的形式显示」
   *
   *   ★ 为什么需要它：
   *     合并成类框后，`PoolService#list → PoolService#memberCounts`
   *     这条边聚合后变成「PoolService 连 PoolService」——
     *     **自己连自己**，视觉上等于消失 ❌
     *     所以内核把这类自引用单独记在这里。
   *
   * ★★★ v31：**结构化** —— 前端在类框**内部**画箭头：
   *   一条主线从「list」行引出，
   *   每到一个目标方法行就折返指向它。
   *
   *   ★ 语义：这是「类内部的协作」，不是「跨类的链路」。
   */
  selfRefs?: CanvasSelfRef[];
  /** ★ 落点坐标（由布局算法算出） */
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * ★★★ v31：**类内关联**（结构化） —— 「谁调了谁」。
 *
 * ★ 只有方法名 —— 它要跟类框里的**方法行**对得上。
 */
export interface CanvasSelfRef {
  from: string;
  to: string;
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
  /**
   * ★★★ v30：**它在这条链路上出现过吗** —— 「类内关联」的次级高亮。
   *
   *   ★ 用户原话：
   *     「一个类多个方法关联时，使用类内关联的形式显示」
   *
   *   ★ 三个层次（UML 类图的「槽位」区分）：
   *     · `active`  = 中心方法      → 实心高亮（当前焦点）
   *     · `onChain` = 链路上出现过的 → 次级高亮（蓝框）
   *     · 无标记    = 同文件其它方法 → 灰显
   *
   *   ★ `onChain` 是**内核合并类框时**打的标记 ——
   *     合并前它是「方法节点」，合并后它是「类框里的一个槽位」。
   */
  onChain?: boolean;
  /**
   * ★★★ v31：**它被框内箭头指向吗** —— 「中心方法直接调了它」。
   *
   *   ★ 这是**另一个维度**，跟 `onChain` 独立：
   *     · `onChain` = 「它在这条链路上出现过」
   *     · `selfRefTarget` = 「中心方法**直接调了**它」
   *
   *   ★ 一个方法可以两者都是（`loadRatioMap` 既是链路上的、
   *     又是被 `list` 直接调的），也可以都不是。
   */
  selfRefTarget?: boolean;
}

/**
 * ★★★ v32：**边的种类** —— UML 六关系 + 两种非类关系。
 *
 * | kind          | UML 关系 | 线型 | 箭头       |
 * |---------------|----------|------|------------|
 * | `extends`     | 继承     | 实线 | 空心三角   |
 * | `implements`  | 实现     | 虚线 | 空心三角   |
 * | `composition` | 组合     | 实线 | 实心菱形   |
 * | `aggregation` | 聚合     | 实线 | 空心菱形   |
 * | `association` | 关联     | 实线 | 普通箭头   |
 * | `code`        | 依赖     | 虚线 | 普通箭头   |
 * | `table`       | （数据流）| 虚线 | 无箭头     |
 * | `http`        | （调用） | 实线 | 普通箭头   |
 * | `data`        | （数据体）| 虚线 | 无箭头     |
 * | `mount`       | （挂载） | 点线 | 无箭头     |
 */
export type CanvasEdgeKind =
  | 'code'
  | 'table'
  | 'http'
  | 'data'
  | 'mount'
  | 'extends'
  | 'implements'
  | 'composition'
  | 'aggregation'
  | 'association';

// ══════════════════════════════════════════════════════════
// ★★★ v32：**UML 箭头符号**
// ══════════════════════════════════════════════════════════

/** ★ 一个 marker 的定义。 */
interface UmlMarker {
  id: string;
  shape: 'triangle' | 'diamond' | 'arrow';
  /** 填充色 —— 空心符号用 'none' */
  fill: string;
  /** 描边色 */
  stroke: string;
}

/**
 * ★ 各种 UML 关系对应的箭头符号。
 *
 * ★ 照 uml.md 的关系表：
 *   · 继承（泛化）→ **空心三角** + 实线
 *   · 实现         → **空心三角** + 虚线
 *   · 组合         → **实心菱形** + 实线
 *   · 聚合         → **空心菱形** + 实线
 *   · 关联 / 依赖  → **普通箭头**
 */
export const UML_MARKERS: UmlMarker[] = [
  // ★ 空心三角 —— 继承 / 实现
  { id: 'rc-arrow-hollow', shape: 'triangle', fill: 'none', stroke: 'var(--layer-plain, #64748b)' },
  // ★ 实心菱形 —— 组合
  { id: 'rc-arrow-composition', shape: 'diamond', fill: 'var(--layer-plain, #64748b)', stroke: 'var(--layer-plain, #64748b)' },
  // ★ 空心菱形 —— 聚合
  { id: 'rc-arrow-aggregation', shape: 'diamond', fill: 'none', stroke: 'var(--layer-plain, #64748b)' },
  // ★ 普通箭头 —— 关联 / 依赖
  { id: 'rc-arrow-solid', shape: 'arrow', fill: 'var(--layer-plain, #64748b)', stroke: 'var(--layer-plain, #64748b)' },
];

/**
 * ★ 边类型 → marker id。
 *
 * ★ 注意 `table` / `data` / `mount` **没有箭头** ——
 *   它们是「数据流」不是「控制流」，
 *   UML 里数据流用的是**开放箭头**（不是实心三角），
 *   画成实心三角会误导成「调用」。
 */
export const UML_MARKER_OF: Partial<Record<CanvasEdgeKind, string>> = {
  extends: 'rc-arrow-hollow',
  implements: 'rc-arrow-hollow',
  composition: 'rc-arrow-composition',
  aggregation: 'rc-arrow-aggregation',
  association: 'rc-arrow-solid',
  code: 'rc-arrow-solid',
  http: 'rc-arrow-solid',
};

/** 边层色与 SVG 箭头颜色变量映射（直接引用 CSS 变量，日/夜切换零重绘同步） */
const EDGE_TONE_VAR: Record<EdgeSemantics, string> = {
  entry: 'var(--layer-entry, #2563eb)',
  function: 'var(--layer-function, #e11d48)',
  foundation: 'var(--layer-foundation, #d97706)',
  support: 'var(--layer-support, #7c3aed)',
  data: 'var(--layer-data, #059669)',
  table: 'var(--layer-table, #d97706)',
  ui: 'var(--layer-ui, #ea580c)',
  request: 'var(--layer-request, #7c3aed)',
  uml: 'var(--layer-support, #7c3aed)',
  plain: 'var(--layer-plain, #64748b)',
};

const TONED_UML_MARKERS: UmlMarker[] = [
  ...UML_MARKERS,
  ...(Object.entries(EDGE_TONE_VAR) as Array<[EdgeSemantics, string]>).flatMap(([tone, color]) =>
    tone === 'plain'
      ? []
      : UML_MARKERS.map((m) => ({
          id: `${m.id}-${tone}`,
          shape: m.shape,
          fill: m.fill === 'none' ? 'none' : color,
          stroke: color,
        })),
  ),
];

export function edgeMarkerId(
  kind: CanvasEdgeKind,
  semantics: EdgeSemantics,
): string | undefined {
  const base = UML_MARKER_OF[kind];
  if (!base) return undefined;
  return semantics === 'plain' ? base : `${base}-${semantics}`;
}

/**
 * 根据当前选中节点与选中连线，计算需要整体高亮的节点 id 集合：
 * - 单击节点：高亮该节点
 * - 单击连线：同时高亮该连线连接的起点与终点两个节点
 */
export function resolveHighlightedNodeIds(
  selectedNodeId: string | null,
  selectedEdge: Pick<CanvasEdge, 'from' | 'to'> | null,
): Set<string> {
  const ids = new Set<string>();
  if (selectedNodeId) ids.add(selectedNodeId);
  if (selectedEdge) {
    ids.add(selectedEdge.from);
    ids.add(selectedEdge.to);
  }
  return ids;
}

/**
 * ★ UML 关系的中文名 —— 图例上显示。
 *
 * ★ 照 uml.md 的关系表。
 */
export const UML_RELATION_LABEL: Partial<Record<CanvasEdgeKind, string>> = {
  extends: '继承',
  implements: '实现',
  composition: '组合',
  aggregation: '聚合',
  association: '关联',
  code: '依赖',
};

/** ★ 图例里小图标的线长。 */
const UML_LEGEND_LEN = 22;

/**
 * ★ 画布上**实际出现**的 UML 关系类型（按固定顺序）。
 *
 * ★ 只显示真的有的 —— 图例不能是一张「可能有用」的清单。
 */
function umlKindsOf(edges: CanvasEdge[]): CanvasEdgeKind[] {
  const ORDER: CanvasEdgeKind[] = [
    'extends',
    'implements',
    'composition',
    'aggregation',
    'association',
    'code',
  ];
  const present = new Set(edges.map((e) => e.kind));
  return ORDER.filter((k) => present.has(k));
}

/** 画布上的一条边。 */
function methodLabelOf(value: string): string {
  const withoutParams = value.replace(/\([^)]*\)$/, '');
  const methodPart = withoutParams.split('#').pop() ?? withoutParams;
  return `${methodPart.split(':').pop() ?? methodPart}()`;
}

export function edgeDisplayLabel(edge: CanvasEdge): string | undefined {
  if (edge.labels?.length) {
    const uniq = [...new Set(edge.labels.map(methodLabelOf))];
    return uniq.join(' / ');
  }
  if (edge.label) return methodLabelOf(edge.label);
  if (edge.method) return methodLabelOf(edge.method.to);
  return undefined;
}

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
  /** 同对节点↔数据体多条挂载合并后的原始方法标签列表 */
  labels?: string[];
  /** 边的依据（如「链路」） */
  via?: string;
}

/**
 * ★★★ 边的颜色语义 —— 以「主动依赖方 / 发起者」所在层为主体。
 *
 * - 数据体 / 表属于被动载体，当 `from` 是被动层且 `to` 是代码单元时，
 *   主动依赖方实际是 `to` 端（如 `DTO -> Service` 仍取 `Service` 的层色）。
 */
export type EdgeSemantics =
  | 'entry'
  | 'function'
  | 'foundation'
  | 'support'
  | 'data'
  | 'table'
  | 'ui'
  | 'request'
  | 'uml'
  | 'plain';

const PASSIVE_EDGE_LAYERS = new Set(['data', 'table']);

/**
 * 算边的颜色语义 —— 优先看主动依赖方所在层；未传 `sourceLayer` 时兼容按 `targetLayer` 回退。
 */
export function edgeSemantics(
  _kind: CanvasEdgeKind,
  targetLayer: string | undefined,
  sourceLayer?: string,
): EdgeSemantics {
  const activeLayer =
    sourceLayer !== undefined
      ? PASSIVE_EDGE_LAYERS.has(sourceLayer) &&
        targetLayer &&
        !PASSIVE_EDGE_LAYERS.has(targetLayer)
        ? targetLayer
        : sourceLayer
      : targetLayer;

  switch (activeLayer) {
    case 'entry':
    case 'function':
    case 'foundation':
    case 'support':
    case 'data':
    case 'table':
    case 'ui':
    case 'request':
      return activeLayer;
    default:
      return 'plain';
  }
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
 * ★★★ v31：**类内关联（框内箭头）最多画几条**。
 *
 * ★ 类内部调用通常就 1~2 条（`list()` 调 `memberCounts()`），
 *   很少超过 4 条 —— 超了就折叠，避免类框变成一堵墙。
 *
 * ★ 与 `MAX_SIBLING_METHODS` 配合：
 *   目标方法被折叠掉时，箭头指向「还有 N 个方法…」那一行。
 */
const MAX_SELFREFS = 4;

/**
 * ★★★ v31：**框内箭头的主干 x 偏移** —— 距离类框左边缘多少像素。
 *
 * ★ 主干走**左侧**（框内左边框内侧）——
 *   这样箭头从左边指入方法名，**不会挤掉方法签名**。
 */
const SELFREF_TRUNK_X = 12;

/**
 * ★★★ v31：**框内箭头指入方法名的水平距离** —— 从主干到箭头尖。
 *
 * ★ 够短才不会横穿方法名，太长会盖住后面的文字。
 */
const SELFREF_ARROW_LEN = 7;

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
 * ★★★★ v35：主干带之间的间距 —— **三层统一**。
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
 *
 * ★★★★ v35：**带宽到 180px** —— 为了让带间空隙**装得下一列挂载框** ✅
 *
 *   ★ 为什么：
 *     v35 用「跨带网格」把数据体**横向铺开**，
 *     而横向铺开需要**足够的列**。
 *     带间空隙 = `BAND_GAP`（96px），
 *     而挂载框 `MOUNT_W`（156px）+ 列间距（28px）= 184px
 *     → 96px 的空隙**装不下**一列 → 每条带只有 1 列
 *     → 数量多时还是竖着叠 ❌
 *
 *   ★ 180px ≥ 184 - 28 = 156 → 刚好装得下一列 ✅
 *     ⇒ 三条带 × 2 列 = **6 列** → 数据体/支撑层能铺成好几排 ✅
 *
 *   ★ 代价：画布变宽（要横向滚动）——
 *     但换来了「数量多时不再是一根柱」，
 *     这是用户明确要的 ✅
 */
const BAND_GAP = 220;

/**
 * ★★★ v28：主干节点之间的间距（带内节点竖排 / 横排的间隔）。
 */
const NODE_GAP = 28;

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
const MOUNT_ROW_OFFSET = 84;

/** 挂载行内部的行距（同一条挂载行上多个框的间隔）。 */
const MOUNT_ROW_GAP = 22;

/**
 * ★★★★ v35：**挂载网格的列间距** —— 横向排开的相邻挂载框之间的间隔。
 *
 * ★ 为什么需要独立于 `MOUNT_ROW_GAP`：
 *   · `MOUNT_ROW_GAP`（8px）= **同列内**上下两框的间距（很紧）
 *   · `MOUNT_GRID_GAP`（28px）= **相邻列**之间的间距（要能看清归属）
 *
 * ★ v35 用「跨带网格」把数据体**横向铺开**，
 *   列间距太紧会让人分不清哪个框属于哪一段 → 给足留白 ✅
 */
const MOUNT_GRID_GAP = 48;

/**
 * ★★★ v29：**六区分段** —— 「左上/左下、中上/中下、右上/右下」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 用户原话
 * ══════════════════════════════════════════════════════════════
 *
 *   「围绕链条，有左上/下，中上/下，右上/下，
 *     尽量将数据体和支撑层靠近对应的入口、功能、基础层，
 *     不要串在一起」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 怎么落地
 * ══════════════════════════════════════════════════════════════
 *
 *   主干带本身已经分成了 **entry / function / foundation** 三段。
 *   我们把主干带在**推进方向**上的 x 区间切成三段：
 *
 *     ┌──────────┬──────────┬──────────┐
 *     │  入口段   │  功能段   │  基础段   │  ← 主干带
 *     ├──────────┼──────────┼──────────┤
 *     │ 左上     │  中上     │  右上     │  ← 数据体行
 *     │ 左下     │  中下     │  右下     │  ← 支撑层行
 *     └──────────┴──────────┴──────────┘
 *
 *   每个挂载框**优先落在它自己那一段**里，
 *   段里塞不下才往**相邻段**借位。
 *
 * ★ 关键取舍：
 *   段的边界**跟着主干带走**（不是平均三等分）——
 *   入口段通常只有 1 个节点、基础段可能有 3 个，
 *   平均三等分会算出一堆「空段」。
 *
 * ★ `SEGMENT_GAP` 是段与段之间的**最小留白** ——
 *   避免「入口段的数据体」和「功能段的支撑层」贴在一起糊成一团。
 */
const SEGMENT_GAP = 64;

/**
 * ★★★ v29：**节点防重叠的最小间隙**。
 *
 * ★ 任何两个节点在**同一行**（横向模式：同一 y 带）上的最小间距。
 * ★ 保证「任何情况下都不会互相遮挡」。
 */
const MIN_NODE_GAP = 24;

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
    kind: 'entry' | 'unit' | 'table' | 'method';
    sub?: string;
    focus?: boolean;
    methods?: CanvasMethod[];
    /** ★★★ v21：字段 —— 数据体框里的字段（占高度） */
    fields?: CanvasField[];
    /** ★★★ v31：类内关联 —— 结构化，前端画框内箭头 */
    selfRefs?: CanvasSelfRef[];
  }[],
  edges: CanvasEdge[],
  direction: CanvasDirection,
  mounts: CanvasMount[] = [],
  options?: { minTrunkSpan?: number },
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
  //
  // ★★★ v31：**类内关联不再占高度** ★★★
  //   以前 `selfRefs` 是「类框底部几行文字」，每行占 15px。
  //   现在改成**框内箭头** —— 箭头画在方法行之间的空隙里，
  //   **不新增任何行**，所以高度里要去掉 `SELFREF_ROW_H`。
  const heightOf = (n: (typeof nodes)[number]): number => {
    const count = visibleRowsOf(n);
    const fieldCount = visibleFieldRowsOf(n);
    if (!count && !fieldCount) return NODE_H;
    const bothGap = count > 0 && fieldCount > 0 ? 8 : 0;
    return NODE_H + count * METHOD_ROW_H + fieldCount * FIELD_ROW_H + bothGap;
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
    // ★★★ v29：**纵向模式用紧凑高度** ★★★
    //
    //   ★ 为什么：
    //     纵向模式下推进方向是 **y**，
    //     三层主干带的间距只有 `BAND_GAP`（96px）——
    //     一个带方法/字段的数据体框（可达 154px）**塞不进**，
    //     硬塞就会**压住相邻的带** ❌
    //
    //   ★ 纵向模式是「密集视图」——
    //     框是细长条，方法/字段不展开；
    //     想看方法/字段切回横向模式。
    if (direction === 'vertical') return MOUNT_H;

    const count = visibleRowsOf(n);
    const fieldCount = visibleFieldRowsOf(n);
    if (!count && !fieldCount) return MOUNT_H;
    const bothGap = count > 0 && fieldCount > 0 ? 8 : 0;
    return MOUNT_H + count * METHOD_ROW_H + fieldCount * FIELD_ROW_H + bothGap;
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
  // ★★★★ v35：**主干的固定横截面跨度**
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 用户诉求：
  //     「入口、功能、基础层应该是固定在中间不动」
  //
  //   ★ v34 及之前的做法：
  //     每条带用**自己**的高度（`bandSpan`），
  //     然后在 `maxSpan` 里居中。
  //     ⇒ 入口带只有 1 个节点 → 很矮 → 缩在正中间；
  //       功能带 20 个节点 → 很高 → 占满整个跨度。
  //     ⇒ 三层的**上下边界各不相同** → 视觉上「三层不是一条脊柱」 ❌
  //
  //   ★ v35 的做法：
  //     三层**共用同一个 cross 区间** `[CROSS_START, CROSS_START + trunkSpan]`
  //     —— 上下边界完全对齐、中心线一致 → 一条完整的「脊柱」✅
  //
  //   ★ `trunkSpan` 取什么值：
  //     ① 至少能装下**最矮**的那条带（否则那条带会被压扁）
  //     ② 至少 `TRUNK_MIN_SPAN` —— 保证入口/功能/基础三层
  //        即使节点很少，也有一段像样的「厚度」，
  //        两侧的口袋才有存在空间
  const TRUNK_MIN_SPAN = 320;
  const trunkSpan = Math.max(maxSpan, TRUNK_MIN_SPAN, options?.minTrunkSpan ?? 0);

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
  /**
   * ★★★ v29：**主干带在推进方向上的区间** —— 六区分段的依据。
   *
   * ★ key = 层（`entry` / `function` / `foundation`）
   * ★ value = `{ lo, hi }` —— 该层节点占据的推进方向范围
   *
   * ★ 为什么要有：
   *   挂载框要「靠近对应的入口、功能、基础层」，
   *   就得知道**每一层具体占了哪一段**。
   */
  const bandRange = new Map<string, { lo: number; hi: number }>();

  for (const layer of layers) {
    const ids = buckets.get(layer)!;
    const span = bandSpan.get(layer)!;

    if (direction === 'horizontal') {
      // ★ 竖排 —— 逐个累加高度，在**主干统一跨度**里居中
      //
      //   ★ v35：跨度从「各带最大」改成「**固定的主干跨度**」——
      //     三层的上下边界完全对齐 → 一条笔直的「脊柱」✅
      let y = CROSS_START + (trunkSpan - span) / 2;
      for (const id of ids) {
        const meta = metaById.get(id)!;
        const h = heightOf(meta);
        positions.set(id, { x: offset, y });
        y += h + NODE_GAP;
      }
      // ★ 推进方向是 x —— 整条带占 `[offset, offset + NODE_W]`
      bandRange.set(layer, { lo: offset, hi: offset + NODE_W });
    } else {
      // ★ 横排 —— 沿 x 排，在**主干统一宽度**里居中
      for (let i = 0; i < ids.length; i++) {
        const along = (trunkSpan / 2) * -1 + (i + 0.5) * (trunkSpan / ids.length);
        positions.set(ids[i]!, { x: CROSS_START + along, y: offset });
      }
      // ★ 推进方向是 y —— 整条带占 `[offset, offset + NODE_H]`
      bandRange.set(layer, { lo: offset, hi: offset + NODE_H });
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

  /**
   * ★ 主干在**横截轴**上的中心 —— 用来判断「往外」是哪边。
   *
   *   ★ 数据体行在主干**上方/左侧** → 往外 = 减小 cross
   *   ★ 支撑层行在主干**下方/右侧** → 往外 = 增大 cross
   */
  const trunkCrossCenter = (trunkTop + trunkBottom) / 2;

  /**
   * ★★★★ v35：**每一段自己的主干横截面范围**
   *
   * ★ key = 层（`entry` / `function` / `foundation`）
   * ★ value = `{ lo, hi }` —— 该段主干节点占据的**横截面**区间
   *
   * ★ v35 的关键修正：
   *   v29 这里量的是「该段**节点内容**的实际上下边界」，
   *   于是入口段（1 个节点）只有几十 px 高、
   *   功能段（20 个节点）有上千 px 高 ——
   *   两段的挂载行**基准线差了上千 px**，
   *   挂载框会被甩到画布两端 ❌
   *
   *   ★ v35：既然 v35 已经让三层**等高居中**，
   *     那每一段的 cross 范围就是**同一个** `[CROSS_START, CROSS_START + trunkSpan]`。
   *     ⇒ 三段共用一条基线 → 挂载框在同一高度带里排布 ✅
   *     ⇒ 同时「谁的段」由**推进方向**（x）区分 —— 语义不丢 ✅
   */
  const zoneExtent = new Map<string, { lo: number; hi: number }>();
  for (const layer of buckets.keys()) {
    // ★ 主干统一跨度 —— 三段共用
    zoneExtent.set(layer, {
      lo: CROSS_START,
      hi: CROSS_START + trunkSpan,
    });
  }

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
  // ★★★ v33：支撑层分成两个去处（跟着数据体的 / 其余的）——
  //   变量在下面声明（要先算出「谁跟着谁」才知道去哪儿）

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
  /**
   * ★★★★ v29：**锚点必须取「推进方向」上的坐标** ★★★★
   *
   *   ★ 旧实现永远返回 `pos.x + w/2` —— 那只对**横向**成立。
   *     纵向模式下推进方向是 **y**，
   *     返回 x 会让所有挂载的锚点都变成「横截面坐标」——
   *     于是六区分段完全失效（所有挂载都挤在同一段），
   *     纵向就会退化成「串成一长排」❌
   *
   *   ★ 现在按 direction 取对应轴。
   */
  const anchorOf = (id: string): number => {
    const pos = positions.get(id)!;
    return direction === 'horizontal'
      ? pos.x + widthOf(id) / 2
      : pos.y + NODE_H / 2;
  };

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
      return anchorOf(id);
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
          return anchorOf(methodNode);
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
        return anchorOf(other);
      }
    }
    return undefined;
  };

  // 聚合所有关联，不再用「最上游的一条」替代多方使用关系。
  // Set 按节点去重，避免重复的方法挂载改变布局权重。
  const trunkRefs = new Map<string, Set<string>>();
  const supportData = new Map<string, Set<string>>();
  const addTrunkRef = (unitId: string, ref: string): void => {
    const refs = trunkRefs.get(unitId) ?? new Set<string>();
    refs.add(ref);
    trunkRefs.set(unitId, refs);
  };
  const relate = (rawId: string, rawRef: string): void => {
    const id = mountNodeIdOf(rawId);
    const ref = mountNodeIdOf(rawRef);
    const node = metaById.get(id);
    const other = metaById.get(ref);
    if (!node || !other || !isMountLayer(node.layer)) return;
    if (!isMountLayer(other.layer)) addTrunkRef(id, ref);
    if (node.layer === 'data' && other.layer === 'support') {
      const related = supportData.get(ref) ?? new Set<string>();
      related.add(id);
      supportData.set(ref, related);
    }
  };
  for (const m of mounts) {
    for (const ref of [m.host, m.from, m.to]) {
      if (!ref) continue;
      relate(m.unitId, ref);
      relate(ref, m.unitId);
    }
  }
  for (const e of edges) {
    relate(e.from, e.to);
    relate(e.to, e.from);
  }
  const mean = (values: number[]): number | undefined =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : undefined;
  const directAnchorOf = (id: string): number | undefined =>
    mean([...(trunkRefs.get(id) ?? [])].sort().map(anchorOf));

  // 直接参与主干的数据优先留在上方；仅与支撑相关的数据随后随局部组定位。
  for (const m of dataMounts) {
    const aCenter = trunkAnchorOf(m.from);
    const bCenter = trunkAnchorOf(m.to);
    const hCenter = aCenter === undefined && bCenter === undefined ? trunkAnchorOf(m.host) : undefined;
    if (aCenter === undefined && bCenter === undefined && hCenter === undefined) continue;
    const anchor = aCenter !== undefined && bCenter !== undefined
      ? (aCenter + bCenter) / 2
      : (aCenter ?? bCenter ?? hCenter)!;
    dataItems.push({ unitId: mountNodeIdOf(m.unitId), anchor });
  }
  // 同一数据体仍只画一个框，但保留最早的直接链路作为视觉归属；
  // 其它关联由 trunkRefs/supportData 继续参与转换局部组定位。
  const firstDataAnchor = new Map<string, number>();
  for (const item of dataItems) {
    const current = firstDataAnchor.get(item.unitId);
    if (current === undefined || item.anchor < current) firstDataAnchor.set(item.unitId, item.anchor);
  }
  for (let index = dataItems.length - 1; index >= 0; index--) {
    const item = dataItems[index]!;
    item.anchor = firstDataAnchor.get(item.unitId)!;
    if (dataItems.findIndex((candidate) => candidate.unitId === item.unitId) !== index) {
      dataItems.splice(index, 1);
    }
  }

  // ★★★ v33：**支撑层的两个去处** ──
  //   · `supportBesideItems` —— 跟着某个数据体的（排到数据体那一侧）
  //   · `supportBelowItems`  —— 其余的（排在主干下方）
  let supportBesideItems: MountItem[] = [];
  let supportBelowItems: MountItem[] = [];

  // ── ② 支撑层 —— 锚在宿主上 ──
  //
  // ★★★ v33：**支撑层要跟着「它加工的数据体」走** ★★★
  // ══════════════════════════════════════════════════════════
  //
  // ★ 问题（用户反馈）：
  //   「有的绿色线条指向支撑层，是不是有的数据体是支撑层 convert 处理的」
  //   —— 用户自己也察觉到了：**支撑层和数据体是一伙的**，
  //   不该被分到两个大区（数据体在上、支撑层在下）❌
  //
  // ★ 旧实现：支撑层的锚点**只**来自 `host` ——
  //   于是 `convert` 和它加工的 `XxxVO` 落在**不同的区**，
  //   视觉上「不相关」，但语义上它们是**一对** ❌
  //
  // ★ 新做法（**纯数据驱动**，不认名字）：
  //   ① 建「数据体 → 锚点」索引
  //   ② 某个支撑层如果出现在某个数据体的
  //      `host` / `from` / `to` 里 → 它的锚点**跟那个数据体**走
  //   ③ 多个数据体都指向它 → 取**最靠上游**的那个（同一口径）
  //
  // ★ 这样 `convert` 和它加工的数据体落在**同一个区** ——
  //   「这俩是一伙的」一眼看得出来 ✅
  {
    const supportFollowsData = new Map<string, number>();
    for (const [supportId, related] of supportData) {
      const anchors = [...related].sort()
        .map(directAnchorOf)
        .filter((anchor): anchor is number => anchor !== undefined);
      const hostAnchor = directAnchorOf(supportId);
      // 调用方和直接使用的数据共同决定位置，不因某个上游 DTO 把转换器拉走。
      if (hostAnchor !== undefined) anchors.push(hostAnchor);
      const anchor = mean(anchors);
      if (anchor !== undefined) supportFollowsData.set(supportId, anchor);
    }

    // ★★★ v33：**跟着数据体的支撑层 → 排到数据体那一侧** ★★★
    //
    //   ★ 为什么：
    //     数据体在上、支撑层在下的**硬编码分区**，
    //     让「convert 加工 XxxVO」这对关系**跨了主干** ——
    //     要跨过整条主干才能看到它们是一对 ❌
    //
    //   ★ 新做法：
    //     凡是**跟着某个数据体**的支撑层，
    //     直接排到**数据体那一侧**（上方），
    //     并且**紧挨着**那个数据体 ——
    //     「这俩是一伙的」不用看线就知道 ✅
    //
    //   ★ 剩下的支撑层（纯工具 / 配置）→ 仍然排在**下方**，
    //     保持「挂在链路上」的原语义 ✅
    const supportBeside: MountItem[] = [];
    const supportBelow: MountItem[] = [];

    for (const node of mountNodes.filter((n) => n.layer === 'support')) {
      const follows = supportFollowsData.get(node.id);
      const anchor = follows ?? directAnchorOf(node.id) ?? trunkAnchorOf(node.id);
      if (anchor === undefined) continue;
      (follows === undefined ? supportBelow : supportBeside).push({ unitId: node.id, anchor });
    }

    // ★ 跟着数据体的支撑层 → 排到**数据体那一侧** ✅
    //   （横向模式 = 上方；纵向模式 = 左侧）
    // ★ 其余支撑层 → 主干**下方**
    //
    // ★ 注意：真正的 `placeMounts` 调用放在**后面** ——
    //   `placeMounts` 是个 `const` 箭头函数，
    //   在它定义之前调用会踩 TDZ ❌
    supportBesideItems = supportBeside;
    supportBelowItems = supportBelow;
  }

  /**
   * ★★★ v29：支撑层同样**去重** —— 同一个框只排一次 ★★★
   *
   * ★ 支撑层也可能有多条挂载记录
   *   （同一个 util 被多个方法用 —— 各有一条记录）。
   * ★ 取**最靠上游**的那条（和数据体一个口径）。
   *
   * ★★★ v33：**两个去处各自去重** ★★★
   *   （同一个框只会出现在其中一个去处里）
   */
  {
    const dedupe = (items: MountItem[]): void => {
      const firstAnchor = new Map<string, number>();
      for (const it of items) {
        const cur = firstAnchor.get(it.unitId);
        if (cur === undefined || it.anchor < cur) {
          firstAnchor.set(it.unitId, it.anchor);
        }
      }
      for (const it of items) {
        it.anchor = firstAnchor.get(it.unitId)!;
      }
      const seen = new Set<string>();
      for (let i = items.length - 1; i >= 0; i--) {
        const id = items[i]!.unitId;
        if (seen.has(id)) {
          items.splice(i, 1);
        } else {
          seen.add(id);
        }
      }
    };
    dedupe(supportBesideItems);
    dedupe(supportBelowItems);
  }

  // 只在支撑处理中出现的数据体，与关联支撑节点同侧、同组。
  // 若同一数据体关联多个支撑，取这些支撑的平均位置，仍只绘制一次。
  const lowerDataItems: MountItem[] = [];
  const placedData = new Set(dataItems.map((item) => item.unitId));
  for (const node of mountNodes.filter((n) => n.layer === 'data')) {
    if (placedData.has(node.id)) continue;
    const partners = [...supportBesideItems, ...supportBelowItems]
      .filter((item) => supportData.get(item.unitId)?.has(node.id));
    const anchor = mean(partners.map((item) => item.anchor)) ?? trunkAnchorOf(node.id);
    if (anchor === undefined) continue;
    const upper = partners.some((item) => supportBesideItems.includes(item));
    (upper || !partners.length ? dataItems : lowerDataItems).push({ unitId: node.id, anchor });
  }

  /**
   * ★★★ v29：**六区分段** —— 挂载框落在哪一段。
   *
   * ★ 判据：**离哪个主干带最近** —— 而不是「落在哪个区间里」。
   *
   *   ★ 为什么用「最近」：
   *     带与带之间有 `BAND_GAP`（96px）的空隙，
   *     空隙里的锚点**不属于任何一段** ——
   *     用区间判定会漏掉它们（v29 初版的 bug）。
   *     用「最近」判定，空隙里的锚点会归到**相邻的段** ✅
   *
   * ★ 返回值：该段的标识（层的 lo 值）。
   * ★ 找不到任何主干带 → undefined（走整行排布兜底）。
   */
  const segmentOf = (
    anchor: number,
  ): { lo: number; hi: number; layer: string } | undefined => {
    let best: { lo: number; hi: number; layer: string } | undefined;
    let bestDist = Infinity;
    for (const layer of ['entry', 'function', 'foundation']) {
      const r = bandRange.get(layer);
      if (!r) continue;
      // ★ 到该带**中心**的距离
      const center = (r.lo + r.hi) / 2;
      const dist = Math.abs(anchor - center);
      if (dist < bestDist) {
        bestDist = dist;
        best = { ...r, layer };
      }
    }
    return best;
  };

  /**
   * ★★★★ v35：**列池状态** —— 同一个「口袋」里的所有挂载**共享**。
   *
   * ★ 为什么必须共享：
   *   数据体和「跟着数据体的支撑层」都在**同一侧**（上/左）——
   *   若它们各自独立选列 → 会选到**同一个列** → 框重叠 ❌
   *   共享后 → 支撑层自动排到数据体**没占用的列**或**下一排** ✅
   */
  interface ColumnPool {
    /** 所有可用的列心（推进方向坐标）。 */
    columns: number[];
    /** 已占用的列。 */
    used: Set<number>;
    /** 列 → 已放框数（决定排号）。 */
    rows: Map<number, number>;
    /** 网格的推进方向尺寸（列宽）。 */
    alongSize: number;
    /**
     * ★ v35：这个口袋里**最高的框**（横截面尺寸）—— 决定「排」的步进。
     *
     * ★ 必须是**口袋级**而不是**调用级**：
     *   数据体和支撑层共享上口袋，若各算各的步进，
     *   同一列上「数据体第 2 排」和「支撑层第 1 排」会撞在一起 ❌
     */
    crossSize: number;
  }

  /**
   * ★ 构建列池 —— 三条带共享的网格槽位。
   *
   * ★ 用**带间空隙**扩列 —— 带的推进方向区间是 `[lo, hi]`，
   *   但相邻带之间有 `BAND_GAP`（96px）的空隙，
   *   那段空隙**正好可以放一列** → 每条带能放 2 列 ✅
   */
  const buildColumnPool = (items: MountItem[]): ColumnPool => {
    const alongGap = MOUNT_GRID_GAP;

    // ── 全局网格的「列宽」——
    //   横向模式：所有挂载框宽度固定 MOUNT_W → 列宽统一 ✅
    //   纵向模式：高度可变 → 取最大值（保守，保证不重叠）
    const alongSize = (() => {
      if (direction === 'horizontal') return MOUNT_W;
      let mx = MOUNT_H;
      for (const it of items) {
        const meta = metaById.get(it.unitId);
        mx = Math.max(mx, meta ? mountHeightOf(meta) : MOUNT_H);
      }
      return mx;
    })();

    const columns: number[] = [];
    const segs = [...bandRange.entries()]
      .map(([l, r]) => ({ layer: l, lo: r.lo, hi: r.hi }))
      .sort((a, b) => a.lo - b.lo);
    for (const s of segs) {
      const len = Math.abs(s.hi - s.lo);
      // ── 本段能放几列 ──
      const cols = Math.max(
        1,
        Math.floor((len + alongGap) / (alongSize + alongGap)),
      );
      for (let i = 0; i < cols; i++) {
        columns.push(s.lo + alongSize / 2 + i * (alongSize + alongGap));
      }
      // ★ 带**右边**的空隙 → 还能再放一列（借给邻段用）★★
      const gapCols = Math.max(
        0,
        Math.floor((BAND_GAP + alongGap) / (alongSize + alongGap)),
      );
      for (let i = 0; i < gapCols; i++) {
        columns.push(
          s.hi + alongSize / 2 + alongGap + i * (alongSize + alongGap),
        );
      }
    }
    // ★ 按位置排序 —— 列池是**有序**的，方便「就近借用」
    columns.sort((a, b) => a - b);

    // ★★★ v35：这个口袋里**最高的框**（横截面尺寸）—— 决定「排」的步进
    //
    //   ★ 为什么按**最大值**而不是各自高度累加：
    //     同一排里的框**高度可能不同**（有的数据体有字段、有的没有）。
    //     若按各自高度累加，下一排的起点就不统一 → 排与排之间会错位 ❌
    //     用最大值 → 每一排的基线**整齐对齐** → 视觉上是真正的「几排」✅
    //
    //   ★ 横向模式：横截面 = y → 取最大高度
    //   ★ 纵向模式：横截面 = x → 宽度固定 MOUNT_W → 用 MOUNT_W
    const crossSize = (() => {
      if (direction !== 'horizontal') return MOUNT_W;
      let mx = MOUNT_H;
      for (const it of items) {
        const meta = metaById.get(it.unitId);
        mx = Math.max(mx, meta ? mountHeightOf(meta) : MOUNT_H);
      }
      return mx;
    })();

    return {
      columns,
      used: new Set<number>(),
      rows: new Map<number, number>(),
      alongSize,
      crossSize,
    };
  };

  const placeMounts = (
    items: MountItem[],
    side: '-' | '+',
    base: number,
    pool: ColumnPool,
  ): void => {
    if (!items.length) return;

    // ══════════════════════════════════════════════════════════
    // ★★★ v29：**按段分组** —— 「靠近对应的入口 / 功能 / 基础层」
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 用户原话：
    //     「围绕链条，有左上/下，中上/下，右上/下，
    //       尽量将数据体和支撑层靠近对应的入口、功能、基础层，
    //       不要串在一起」
    //
    //   ★ 做法：
    //     ① 按 `anchor` **最近的**主干带分组
    //     ② 段内按锚点排序 → 整簇**以簇心为基准**排开
    //     ③ 溢出由**防重叠 pass**兜底
    const segmentGroups = new Map<string, { layer: string; items: MountItem[] }>();
    const looseItems: MountItem[] = [];

    for (const it of items) {
      const seg = segmentOf(it.anchor);
      if (!seg) {
        looseItems.push(it);
        continue;
      }
      const key = `${seg.layer}@${Math.round(seg.lo)}`;
      const entry = segmentGroups.get(key) ?? { layer: seg.layer, items: [] };
      entry.items.push(it);
      segmentGroups.set(key, entry);
    }

    // ══════════════════════════════════════════════════════════
    // ★★★★ v35：**跨带网格** —— 三段共享的列位
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 关键设计：
    //     每个「段」有自己的**首选列区间**（本段的推进方向范围）。
    //     但实际分配时，**优先填自己段的列**，
    //     填满了就**借用邻段的空列**（全局列池），
    //     这样数量多时能横向铺开，而不是竖着叠成一根柱 ✅
    //
    //   ★ 列池由 `buildColumnPool` 构建，**同一个口袋的所有调用共享** ——
    //     数据体 + 跟着数据体的支撑层都在上方 → 不能各自选列 ✅
    const crossGap = MOUNT_ROW_GAP;
    const { columns, used: usedColumns, rows: rowOfColumn } = pool;

    /**
     * ★ 段内排布 —— **跨带网格**：一格一格铺开。
     *
     * @param group  这一段的框
     */
    const placeInSegment = (
      group: MountItem[],
      seg: { lo: number; hi: number },
      layer: string,
    ): void => {
      // ★ 区自己的**横截面**范围 —— 挂载贴着**自己这一段**排
      const ze = zoneExtent.get(layer);
      // ★ 兜底：没有该段信息时用全局范围
      const zoneLo = ze?.lo ?? trunkTop;
      const zoneHi = ze?.hi ?? trunkBottom;

      // ★ 按锚点排序（锚点 = 挂载的「语义位置」，决定先放哪个）
      const sorted = [...group].sort((a, b) => a.anchor - b.anchor);

      // ══════════════════════════════════════════════════════════
      // ★ 分配：每个框 → (列, 排)
      // ══════════════════════════════════════════════════════════
      //
      //   ★ 策略（v35）：
      //     · **首选离锚点最近的空列** ——
      //       锚点 = 挂载的「语义位置」
      //       （数据体 = 上游→下游的中点；支撑层 = 宿主所在位置）
      //       ⇒ 选最近的列 → 位置语义**完整保留** ✅
      //     · 同段内已占用的列 → 顺延到该段的下一个空列
      //     · 全局列池用尽 → 复用**最靠近锚点**的列，往下加排
      //     · 同一列上，第 n 个框 → 第 n 排（cross 方向）
      //
      //   ★ 为什么「按锚点选列」而不是「按段选列」：
      //     一个数据体从「功能」流到「基础」，
      //     它的锚点在**两段之间** ——
      //     若强行钉到「基础段」的列，就丢掉了「它在中间」这个信息 ❌
      //     按锚点选最近的列 → 它就落在两段之间的**空隙列**上 ✅
      for (const it of sorted) {
        // ── 选列 ──
        //
        //   ★★★ v35：**按锚点选最近的空列**，但**不许越过宿主那一侧** ★★★
        //
        //   ★ 「不许越过」的准确含义：
        //     挂载只允许落在**自己这一段**以及**紧邻的空隙列**里 ——
        //     也就是「宿主所在段的区间」向两侧各扩一列。
        //     ⇒ 「功能段的支撑层」绝不会跑到「入口段的列」上去 ❌
        //     ⇒ 但「功能 → 基础」中点的数据体，
        //     其锚点落在**两段之间的空隙** → 允许落在那个空隙列 ✅
        //
        //   ★ 为什么用「区间 + 扩展」而不是「距离比较」：
        //     距离比较会出现「两边差不多近 → 随机落到更远的那侧」，
        //     而**区间**能确定性地表达「属于哪一段」 ✅
        const laneLo = seg.lo - pool.alongSize - MOUNT_GRID_GAP;
        const laneHi = seg.hi + pool.alongSize + MOUNT_GRID_GAP;

        let col: number | undefined;
        let bestDist = Infinity;
        // ① 区间内的空列 → 取离锚点最近的
        for (const c of columns) {
          if (usedColumns.has(c)) continue;
          if (c < laneLo - 1 || c > laneHi + 1) continue;
          const d = Math.abs(c - it.anchor);
          if (d < bestDist) {
            bestDist = d;
            col = c;
          }
        }
        // ② 区间内满了 → 全局最近的空列（跨段借位）
        if (col === undefined) {
          bestDist = Infinity;
          for (const c of columns) {
            if (usedColumns.has(c)) continue;
            const d = Math.abs(c - it.anchor);
            if (d < bestDist) {
              bestDist = d;
              col = c;
            }
          }
        }
        // ★ 全局列池都占满了 → 复用**离锚点最近**的列，往下加排
        if (col === undefined) {
          let nearest = Infinity;
          for (const c of columns) {
            const d = Math.abs(c - it.anchor);
            if (d < nearest) {
              nearest = d;
              col = c;
            }
          }
          col ??= (seg.lo + seg.hi) / 2;
        }

        usedColumns.add(col);
        const row = rowOfColumn.get(col) ?? 0;
        rowOfColumn.set(col, row + 1);

        // ── 落位 ──
        // ★ 推进方向：**列心**，但**保留锚点在列内的偏移** ★
        //
        //   ★ 为什么：
        //     一个数据体从「功能」流到「基础」，锚点落在两段**之间**。
        //     若硬钉在列心 → 它的位置会偏离「真正的中点」，
        //     甚至可能跑到离宿主更远的那一侧 ❌
        //     保留列内偏移 → 位置语义完整保留 ✅
        //
        //   ★ 但要**夹在列内**（不能让框越出自己那一列，
        //     否则会和相邻列的框重叠）❌
        const colHalf = pool.alongSize / 2;
        const alongPos = Math.max(
          col - colHalf,
          Math.min(it.anchor, col + colHalf),
        );

        // ★ 横截面：第 row 排 → 沿 cross 往外叠
        //
        //   ★ 排间距用**该口袋的最大框尺寸**做步进 → 绝不重叠 ✅
        //     横向模式：横截面 = y，步进 = 最高框高 + 间距
        //     纵向模式：横截面 = x，步进 = 框宽 + 间距
        const crossStride = pool.crossSize + crossGap;
        const cross = row * crossStride;

        setMountPosInZone(it.unitId, alongPos, cross, side, zoneLo, zoneHi);
      }
    };

    /**
     * ★ 落位 —— 把一个挂载框写到 `positions`（**贴着某一段**）。
     *
     * @param along  推进方向的**中心**（不是左边）
     * @param cross  离挂载行的距离（**正数**，往外叠用）
     * @param zoneLo 段的横截面**起点**（上边 / 左边）
     * @param zoneHi 段的横截面**终点**（下边 / 右边）
     */
    const setMountPosInZone = (
      unitId: string,
      along: number,
      cross: number,
      side: '-' | '+',
      zoneLo: number,
      zoneHi: number,
    ): void => {
      const meta = metaById.get(unitId);
      // ★ 横截面尺寸 —— 决定挂载行离主干多远
      const crossSize = meta
        ? direction === 'horizontal'
          ? mountHeightOf(meta)
          : MOUNT_W
        : MOUNT_H;

      if (direction === 'horizontal') {
        // ★ side '-' = 数据体行在段的**上方**（y 更小）
        const y =
          side === '-'
            ? zoneLo - MOUNT_ROW_OFFSET - crossSize - cross
            : zoneHi + MOUNT_ROW_OFFSET + cross;
        // ★ along 是**中心**，宽度固定 `MOUNT_W`
        positions.set(unitId, { x: along - MOUNT_W / 2, y });
      } else {
        // ★ side '-' = 数据体行在段的**左侧**（x 更小）
        const x =
          side === '-'
            ? zoneLo - MOUNT_ROW_OFFSET - MOUNT_W - cross
            : zoneHi + MOUNT_ROW_OFFSET + cross;
        // ★ 纵向模式：推进方向是 y，高度可变（数据体可达 154px）
        const h = meta ? mountHeightOf(meta) : MOUNT_H;
        positions.set(unitId, { x, y: along - h / 2 });
      }
    };

    /**
     * ★ 落位 —— 把一个挂载框写到 `positions`。
     *
     * @param along  推进方向的**中心**（不是左边）
     * @param cross  离挂载行的距离（**正数**，往外叠用）
     */
    const setMountPos = (
      unitId: string,
      along: number,
      cross: number,
      side: '-' | '+',
      base: number,
    ): void => {
      const meta = metaById.get(unitId);
      // ★ 横截面尺寸 —— 决定挂载行离主干多远
      const crossSize = meta
        ? direction === 'horizontal'
          ? mountHeightOf(meta)
          : MOUNT_W
        : MOUNT_H;

      if (direction === 'horizontal') {
        // ★ side '-' = 数据体行在主干**上方**（y 更小）
        const y =
          side === '-'
            ? base - MOUNT_ROW_OFFSET - crossSize - cross
            : base + MOUNT_ROW_OFFSET + cross;
        // ★ along 是**中心**，宽度固定 `MOUNT_W`
        positions.set(unitId, { x: along - MOUNT_W / 2, y });
      } else {
        // ★ side '-' = 数据体行在主干**左侧**（x 更小）
        const x =
          side === '-'
            ? base - MOUNT_ROW_OFFSET - MOUNT_W - cross
            : base + MOUNT_ROW_OFFSET + cross;
        // ★ 纵向模式：推进方向是 y，高度可变（数据体可达 154px）
        const h = meta ? mountHeightOf(meta) : MOUNT_H;
        positions.set(unitId, { x, y: along - h / 2 });
      }
    };

    // ── 逐段排布 ──
    for (const [, entry] of segmentGroups) {
      const seg = segmentOf(entry.items[0]!.anchor)!;
      placeInSegment(entry.items, seg, entry.layer);
    }

    // ── 找不到段的（游离挂载）→ 排在最后一段之后 ──
    if (looseItems.length) {
      // ★ 推进方向的**末尾** ——
      //   横向模式是 x 的最大值，纵向模式是 y 的最大值。
      const lastSeg =
        bandRange.get('foundation') ?? bandRange.get('function') ?? bandRange.get('entry');
      const endOfTrunk =
        direction === 'horizontal'
          ? (lastSeg?.hi ?? trunkBottom)
          : (lastSeg?.hi ?? trunkBottom);
      let cursor = endOfTrunk + SEGMENT_GAP;
      for (const it of looseItems) {
        const meta = metaById.get(it.unitId);
        const sz =
          direction === 'horizontal'
            ? MOUNT_W
            : meta
              ? mountHeightOf(meta)
              : MOUNT_H;
        setMountPos(it.unitId, cursor + sz / 2, 0, side, base);
        cursor += sz + MOUNT_ROW_GAP;
      }
    }
  };

  // ══════════════════════════════════════════════════════════
  // ★★★★ v35：**口袋与列池的分配**
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 三个调用分属**两个口袋**：
  //     · 上/左口袋（side '-'）= 数据体 + 跟着数据体的支撑层
  //     · 下/右口袋（side '+'）= 其余支撑层
  //
  //   ★ **同一个口袋的调用必须共享列池** ——
  //     否则数据体和支持层会选到**同一个列** → 框重叠 ❌
  //
  //   ★ 跨口袋不共享 —— 它们在主干的**两侧**，物理上不冲突 ✅
  const upperItems = [...dataItems, ...supportBesideItems];
  const lowerItems = [...lowerDataItems, ...supportBelowItems];
  const upperPool = buildColumnPool(upperItems);
  const lowerPool = buildColumnPool(lowerItems);

  // 同侧节点一起分配槽位，避免先排完所有数据体再把转换器挤到最外排。
  placeMounts(upperItems, '-', trunkTop, upperPool);
  placeMounts(lowerItems, '+', trunkBottom + MOUNT_ROW_OFFSET, lowerPool);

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
          anchor = anchorOf(other);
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
    //
    //   ★ v35：与「其余支撑层」**共享下口袋的列池** → 不会撞列 ✅
    placeMounts(anchored, '+', trunkBottom + MOUNT_ROW_OFFSET, lowerPool);

    // ── 真孤儿 → 排在末尾兜底 ──
    if (unanchored.length) {
      const tailOffset = offset;
      const orphanBase = trunkBottom + MOUNT_ROW_OFFSET * 2;
      // ★★★ v29：兜底行也要**保证不重叠** ★★★
      //
      //   旧实现按固定的 `MOUNT_H`（34px）步进 ——
      //   但数据体框会**撑高**（有字段时可达 154px），
      //   于是相邻的两个孤儿框**压在一起** ❌
      //
      //   现在按每个框的**实际高度**累加。
      let cursor = tailOffset;
      unanchored.forEach((id) => {
        const meta = metaById.get(id);
        if (direction === 'horizontal') {
          positions.set(id, { x: cursor, y: orphanBase });
          cursor += MOUNT_W + MOUNT_ROW_GAP;
        } else {
          // ★ 纵向模式：推进方向是 y ——
          //   步进必须按**实际高度**算（数据体框可达 154px），
          //   否则相邻的孤儿框会压在一起 ❌
          const h = meta ? mountHeightOf(meta) : MOUNT_H;
          positions.set(id, { x: orphanBase, y: cursor });
          cursor += h + MOUNT_ROW_GAP;
        }
      });
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v29：**最终防重叠** —— 「任何情况下都不会互相遮挡」
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 用户原话：
  //     「当前还是会有存在不同node间重复遮挡的问题，
  //       首先保障任何情况下都不会互相遮挡」
  //
  //   ★ 设计原则（v29 修正）：
  //     **只挪真正重叠的，不挪不重叠的**。
  //     之前的版本把所有节点都重算了一遍 ——
  //     于是「挂载对齐锚点」的语义被破坏了
  //     （挂载框不再正对它的宿主节点）。
  //
  //   ★ 做法：
  //     ① 只处理**挂载节点** —— 主干节点的位置是布局的**核心语义**
  //        （等距三层、层内竖排），绝不能动。
  //     ② 两两检查**真实重叠**（两个矩形有交集）。
  //     ③ 重叠了 → 沿推进方向推开（推到对方的外侧），
  //        推不开就沿横截方向让开（换一行）。
  //     ④ **不重叠 → 一点不动** ✅
  {
    /**
     * ★ 节点在两个轴上的尺寸。
     *
     * ★ `alongSize` = 推进方向的长度（x / y）
     * ★ `crossSize` = 横截方向的长度（y / x）
     */
    const sizeOf = (id: string): { alongSize: number; crossSize: number } => {
      const meta = metaById.get(id);
      if (!meta) return { alongSize: NODE_W, crossSize: NODE_H };
      if (isMountLayer(meta.layer)) {
        // ★ 挂载：推进方向长度 = 宽度（横向）/ 高度（纵向）
        //   横截方向长度 = 高度（横向）/ 宽度（纵向）
        return direction === 'horizontal'
          ? { alongSize: MOUNT_W, crossSize: mountHeightOf(meta) }
          : { alongSize: mountHeightOf(meta), crossSize: MOUNT_W };
      }
      // ★ 主干：推进方向 = NODE_W / NODE_H，横截方向反之
      return direction === 'horizontal'
        ? { alongSize: NODE_W, crossSize: heightOf(meta) }
        : { alongSize: heightOf(meta), crossSize: NODE_W };
    };

    /** ★ 挂载节点（可动）+ 主干节点（不可动，但参与冲突判定）。 */
    interface Box {
      id: string;
      /** 推进方向的**中心** */
      along: number;
      /** 横截方向的**起点** */
      cross: number;
      /** 推进方向的长度 */
      w: number;
      /** 横截方向的长度 */
      h: number;
      movable: boolean;
    }

    const boxes: Box[] = [];
    for (const [id, pos] of positions) {
      const meta = metaById.get(id);
      if (!meta) continue;
      const { alongSize, crossSize } = sizeOf(id);
      const isMount = isMountLayer(meta.layer);
      boxes.push({
        id,
        along: direction === 'horizontal' ? pos.x + alongSize / 2 : pos.y + alongSize / 2,
        cross: direction === 'horizontal' ? pos.y : pos.x,
        w: alongSize,
        h: crossSize,
        movable: isMount,
      });
    }

    /** ★ 真实重叠判定 —— 两个矩形有交集。 */
    const overlaps = (a: Box, b: Box): boolean =>
      Math.abs(a.along - b.along) < (a.w + b.w) / 2 &&
      a.cross < b.cross + b.h &&
      b.cross < a.cross + a.h;

    /** ★ 挂载节点按「沿推进方向」排序 —— 从左到右依次处理。 */
    const movableBoxes = boxes
      .filter((b) => b.movable)
      .sort((a, b) => a.along - b.along);

    /** ★ 已定稿的框（含所有主干节点）。 */
    const settled: Box[] = boxes.filter((b) => !b.movable);

    /**
     * ★★★ v29：**槽位搜索** —— 保证**任何情况下都不重叠** ★★★
     *
     * ══════════════════════════════════════════════════════════════
     * ★ 算法
     * ══════════════════════════════════════════════════════════════
     *
     *   对每个挂载框：
     *     ① 沿着**横截轴**从「贴近主干」的位置开始，
     *        一步步往外扫（步进 = 自身高度 + 间距）；
     *     ② 找到第一个**不与任何已定稿框重叠**的位置 → 落位 ✅
     *     ③ 扫完一圈还找不到 → 沿**推进轴**让开一点再试
     *
     * ══════════════════════════════════════════════════════════════
     * ★ 为什么这样一定能收敛
     * ══════════════════════════════════════════════════════════════
     *
     *   横截轴是**无界**的 —— 只要一直往外扫，
     *   总会找到一块空地（前面定稿的框是有限的）。
     *   所以**必然**能找到不重叠的位置 ✅
     *
     * ══════════════════════════════════════════════════════════════
     * ★ 为什么沿横截轴扫，而不是沿推进轴
     * ══════════════════════════════════════════════════════════════
     *
     *   六区布局里，**横截轴**才是「往外叠」的方向 ——
     *   同一区的框本来就该在横截方向上排开。
     *   沿推进轴推会破坏「归到哪一区」的语义 ❌
     *
     * ★ 但**跨区**冲突（不同区的框撞上了）怎么办？
     *   它们的横截区间**不相交**（一上一下 / 一左一右），
     *   所以横截扫描时不会撞到它们 ——
     *   只有推进区间相交才会撞上，那就沿推进轴让开。
     */
    /**
     * ★★★★ v35：**网格行高** —— 防重叠 pass 的横截面步进。
     *
     * ★ 为什么要统一：
     *   网格布局已经把绝大多数框排整齐了，
     *   这个 pass 只是**兜底**（万一有漏网之鱼）。
     *   兜底时必须**按整行跳**，否则会把排的整齐感打破 ❌
     *
     * ★ 横向模式：横截面 = y → 步进 = 最高框高 + 行间距
     * ★ 纵向模式：横截面 = x → 步进 = 框宽 + 行间距
     */
    const gridStride = (() => {
      if (direction !== 'horizontal') return MOUNT_W + MOUNT_ROW_GAP;
      let mx = MOUNT_H;
      for (const b of movableBoxes) mx = Math.max(mx, b.h);
      return mx + MOUNT_ROW_GAP;
    })();

    for (const b of movableBoxes) {
      let along = b.along;
      let cross = b.cross;

      // ★ 沿横截轴**逐步往外扫** ——
      //   起点就是当前 cross（贴着主干的理想位置）。
      let found = false;
      for (let step = 0; step < 200; step++) {
        const candidate: Box = { ...b, along, cross };
        const hit = settled.find((s) => overlaps(candidate, s));
        if (!hit) {
          found = true;
          break;
        }
        // ★ 撞上了 → **跳一整行**（v35：网格步进，不是自身高度）★★
        //   ★ 为什么要按整行跳：
        //     v29 按「自身高度 + 间距」挪 → 落点是**任意偏移**，
        //     排与排之间**错位** → 网格的整齐感被破坏 ❌
        //     按整行跳 → 落点永远是**网格行** → 排严格对齐 ✅
        //
        //   ★ 方向：**远离主干** ——
        //   数据体行在主干上方/左侧 → 往上/往左挪；
        //   支撑层行在主干下方/右侧 → 往下/往右挪。
        const outward = b.cross <= trunkCrossCenter ? -gridStride : gridStride;
        cross += outward;
      }

      // ★ 横截轴扫完还撞 → 沿**推进轴**让开一点，再扫一轮
      if (!found) {
        for (const s of settled) {
          if (!overlaps({ ...b, along, cross }, s)) continue;
          const pushRight = s.along + s.w / 2 + MIN_NODE_GAP + b.w / 2;
          const pushLeft = s.along - s.w / 2 - MIN_NODE_GAP - b.w / 2;
          along = pushRight - b.along <= b.along - pushLeft ? pushRight : pushLeft;
        }
        // ★ 再扫一轮横截轴（此时推进方向已经让开了）
        for (let step = 0; step < 200; step++) {
          const candidate: Box = { ...b, along, cross };
          if (!settled.some((s) => overlaps(candidate, s))) {
            found = true;
            break;
          }
          const outward = b.cross <= trunkCrossCenter ? -gridStride : gridStride;
          cross += outward;
        }
      }

      // ★ 写回（along 是**中心**，cross 是**起点**）
      if (direction === 'horizontal') {
        positions.set(b.id, { x: along - b.w / 2, y: cross });
      } else {
        positions.set(b.id, { x: cross, y: along - b.w / 2 });
      }

      // ★ 定稿 —— 后续的挂载要避开它
      settled.push({ ...b, along, cross });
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
      // ★★★ v30：类内关联 —— 类框底部那几行
      selfRefs: n.selfRefs,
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
  // ── 组装边（同一节点 ↔ 同一数据体 / 支撑节点收敛为单边）──
  // ══════════════════════════════════════════════════════════
  const unorderedPairKey = (u: string, v: string): string =>
    u < v ? `${u}<->${v}` : `${v}<->${u}`;
  const layerOf = (id: string): string | undefined => metaById.get(id)?.layer;
  const isData = (id: string): boolean => layerOf(id) === 'data';
  const isSupport = (id: string): boolean => layerOf(id) === 'support';

  const appendEdgeMethodLabel = (
    target: CanvasEdge,
    nextLabel: string | undefined,
    nextMethod?: CanvasEdge['method'],
  ): void => {
    const existing = target.labels ?? (target.label ? [target.label] : []);
    const nextList = [...existing];
    if (nextLabel && !nextList.includes(nextLabel)) {
      nextList.push(nextLabel);
    }
    if (nextList.length > 0) target.labels = nextList;
    if (!target.label && nextLabel) target.label = nextLabel;
    if (!target.method && nextMethod) target.method = nextMethod;
  };

  const outEdges: CanvasEdge[] = [];
  const seen = new Set<string>();
  const dataPairEdges = new Map<string, CanvasEdge>();
  const supportPairEdges = new Map<string, CanvasEdge>();

  for (const e of edges) {
    if (!positions.has(e.from) || !positions.has(e.to)) continue;
    const touchesData = isData(e.from) !== isData(e.to);
    const touchesSupport = isSupport(e.from) !== isSupport(e.to);
    const pk = unorderedPairKey(e.from, e.to);

    if (touchesData) {
      const existing = dataPairEdges.get(pk);
      if (existing) {
        appendEdgeMethodLabel(existing, e.label ?? e.method?.to, e.method);
        continue;
      }
      const copy: CanvasEdge = {
        ...e,
        ...(e.label ? { labels: [e.label] } : {}),
      };
      outEdges.push(copy);
      dataPairEdges.set(pk, copy);
      continue;
    }

    if (touchesSupport && supportPairEdges.has(pk) && e.kind === 'code') {
      appendEdgeMethodLabel(supportPairEdges.get(pk)!, e.label ?? e.method?.to, e.method);
      continue;
    }

    const key = `${e.from}->${e.to}#${e.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const copy: CanvasEdge = {
      ...e,
      ...(e.label ? { labels: [e.label] } : {}),
    };
    outEdges.push(copy);
    if (touchesSupport && !supportPairEdges.has(pk)) {
      supportPairEdges.set(pk, copy);
    }
  }

  const upsertDataMountEdge = (
    trunkId: string,
    dataId: string,
    preferredFrom: string,
    preferredTo: string,
    methodLabel: string | undefined,
    methodObj: CanvasEdge['method'],
    via: string | undefined,
  ): void => {
    const pk = unorderedPairKey(trunkId, dataId);
    const existing = dataPairEdges.get(pk);
    if (existing) {
      appendEdgeMethodLabel(existing, methodLabel, methodObj);
      // ★ 若此前是普通静态 code 边，原地升级为语义更准确的 data 边并保留原有标签
      if (existing.kind === 'code') {
        existing.kind = 'data';
        existing.from = preferredFrom;
        existing.to = preferredTo;
        if (methodObj) existing.method = methodObj;
        if (methodLabel) existing.label = methodLabel;
      } else if (existing.kind === 'data' && existing.from === dataId && preferredFrom === trunkId) {
        // ★ 同一节点既有入参又有返回指向同一数据体时，方向统一规范为主动依赖方 → 数据体
        existing.from = trunkId;
        existing.to = dataId;
        if (methodObj) existing.method = methodObj;
        if (methodLabel) existing.label = methodLabel;
      }
      return;
    }
    const edge: CanvasEdge = {
      from: preferredFrom,
      to: preferredTo,
      kind: 'data',
      via,
      method: methodObj,
      label: methodLabel,
      ...(methodLabel ? { labels: [methodLabel] } : {}),
    };
    outEdges.push(edge);
    dataPairEdges.set(pk, edge);
  };

  for (const m of mounts) {
    const unitId = mountNodeIdOf(m.unitId);
    const fromId = m.from ? mountNodeIdOf(m.from) : undefined;
    const toId = m.to ? mountNodeIdOf(m.to) : undefined;
    const hostId = m.host ? mountNodeIdOf(m.host) : undefined;

    if (m.domain === 'data' && (fromId || toId || hostId)) {
      if (!positions.has(unitId)) continue;

      if (fromId && positions.has(fromId)) {
        upsertDataMountEdge(
          fromId,
          unitId,
          fromId,
          unitId,
          m.fromMethod,
          m.fromMethod ? { from: m.fromMethod, to: unitId } : undefined,
          m.via,
        );
      }

      if (toId && positions.has(toId)) {
        upsertDataMountEdge(
          toId,
          unitId,
          unitId,
          toId,
          m.toMethod,
          m.toMethod ? { from: unitId, to: m.toMethod } : undefined,
          m.via,
        );
      }

      if (!fromId && !toId && hostId && positions.has(hostId)) {
        upsertDataMountEdge(hostId, unitId, hostId, unitId, m.hostMethod, undefined, m.via);
      }
    } else if (m.domain === 'support' && hostId) {
      if (!positions.has(hostId) || !positions.has(unitId)) continue;
      const pk = unorderedPairKey(hostId, unitId);
      const existing = supportPairEdges.get(pk);
      if (existing) {
        appendEdgeMethodLabel(existing, m.hostMethod);
        if (existing.kind === 'code') {
          existing.kind = 'mount';
          existing.from = hostId;
          existing.to = unitId;
        }
        continue;
      }
      const edge: CanvasEdge = {
        from: hostId,
        to: unitId,
        kind: 'mount',
        via: m.via,
        label: m.hostMethod,
        ...(m.hostMethod ? { labels: [m.hostMethod] } : {}),
      };
      outEdges.push(edge);
      supportPairEdges.set(pk, edge);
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
    kind: 'entry' | 'unit' | 'table' | 'method';
    sub?: string;
    focus?: boolean;
    /** ★ 类框里的方法槽位 */
    methods?: CanvasMethod[];
    /** ★ 数据体框里的字段 */
    fields?: CanvasField[];
    /** ★★★ v31：类内关联 —— 结构化，前端画框内箭头 */
    selfRefs?: CanvasSelfRef[];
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
  /** ★ 当前单击选中的节点 —— 整卡按自身层色高亮 */
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  /** ★ 当前单击选中的连线 —— 同步高亮两端关联节点 */
  const [selectedEdgeKey, setSelectedEdgeKey] = useState<string | null>(null);
  /** ★ 当前鼠标悬浮的连线 */
  const [hoveredEdgeKey, setHoveredEdgeKey] = useState<string | null>(null);
  /** ★ 画布 DOM 引用 —— 用于挂原生事件监听 */
  const canvasRef = useRef<HTMLDivElement | null>(null);

  // ══════════════════════════════════════════════════════════
  // ★★★ v31：**框内箭头** —— 量方法行的坐标
  // ══════════════════════════════════════════════════════════
  //
  // ★ 目标：在类框**内部**画「主线 + 折返箭头」，
  //   从「list」那一行指到「loadRatioMap」那一行。
  //
  // ★ 为什么要量坐标：
  //   方法行是 flex 纵向排列，**渲染前不知道每行在哪**。
  //   唯一可靠的办法是渲染后读 `offsetTop`。
  //
  // ★ key 的设计：
  //   `${nodeId}::${methodName}` —— 因为 selfRefs 里记的是**方法名**，
  //   不是方法 id，所以要用方法名去对上号。
  //
  // ★ 用 `useState` 而不是 `useRef`：
  //   量完之后必须**触发重渲染**才能把箭头画出来。
  //   （`useRef` 改了不会重渲染，箭头就永远不出现。）
  const [rowTops, setRowTops] = useState<Record<string, number>>({});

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

  // ── 布局（同中心同方向下锁定主干跨度基准，避免切换显示范围导致三层主干上下漂移）──
  const trunkSpanRef = useRef<{ focusId?: string; direction: CanvasDirection; span: number }>({
    focusId,
    direction,
    span: 0,
  });
  const data = useMemo(() => {
    if (trunkSpanRef.current.focusId !== focusId || trunkSpanRef.current.direction !== direction) {
      trunkSpanRef.current = { focusId, direction, span: 0 };
    }
    const laid = layoutCanvas(
      nodes.map((n) => ({ ...n, focus: n.id === focusId })),
      edges,
      direction,
      mounts,
      { minTrunkSpan: trunkSpanRef.current.span },
    );
    let maxTrunkBottom = 0;
    let minTrunkTop = Infinity;
    for (const n of laid.nodes) {
      if (n.layer === 'entry' || n.layer === 'function' || n.layer === 'foundation') {
        minTrunkTop = Math.min(minTrunkTop, direction === 'horizontal' ? n.y : n.x);
        maxTrunkBottom = Math.max(
          maxTrunkBottom,
          direction === 'horizontal' ? n.y + n.h : n.x + n.w,
        );
      }
    }
    if (Number.isFinite(minTrunkTop) && maxTrunkBottom > minTrunkTop) {
      trunkSpanRef.current.span = Math.max(
        trunkSpanRef.current.span,
        maxTrunkBottom - minTrunkTop,
      );
    }
    return laid;
  }, [nodes, edges, direction, focusId, mounts]);

  // ══════════════════════════════════════════════════════════
  // ★★★ 正交避障路由（libavoid + 端口发散 + 同步降级兜底）★★★
  // ══════════════════════════════════════════════════════════
  const fallbackRoutes = useMemo(() => {
    const LAYER_BAND: Record<string, number> = {
      entry: 0,
      function: 1,
      foundation: 2,
      table: 3,
    };
    const bandOf = (id: string): number => {
      const n = data.nodes.find((x) => x.id === id);
      if (!n) return 9;
      if (n.layer === 'data' || n.layer === 'support') return 8;
      return LAYER_BAND[n.layer] ?? 4;
    };

    const keyed = data.edges.map((e, i) => ({
      from: e.from,
      to: e.to,
      key: edgeKey(e, i),
    }));
    const slots = allocateChannels(keyed, bandOf);

    const map = new Map<string, RoutedEdgeResult>();
    data.edges.forEach((e, i) => {
      const key = edgeKey(e, i);
      const a = data.nodes.find((n) => n.id === e.from);
      const b = data.nodes.find((n) => n.id === e.to);
      if (!a || !b) return;

      const obstacles: Obstacle[] = [];
      for (const n of data.nodes) {
        if (n.id === a.id || n.id === b.id) continue;
        obstacles.push({ x: n.x, y: n.y, w: n.w, h: n.h });
      }

      map.set(
        key,
        routeOrthogonal(a, b, slots.get(key) ?? 0, direction, obstacles),
      );
    });
    return map;
  }, [data, direction]);

  const [libavoidState, setLibavoidState] = useState<{
    data: typeof data;
    direction: CanvasDirection;
    routes: Map<string, RoutedEdgeResult>;
  } | null>(null);

  const LIBAVOID_MAX_NODES = 45;
  const LIBAVOID_MAX_EDGES = 90;
  const skipHeavyRouting =
    data.nodes.length > LIBAVOID_MAX_NODES || data.edges.length > LIBAVOID_MAX_EDGES;

  useEffect(() => {
    if (skipHeavyRouting) {
      setLibavoidState(null);
      return;
    }
    let cancelled = false;
    routeWithLibavoid(data.nodes, data.edges, direction, { rowTops })
      .then((nextRoutes) => {
        if (cancelled) return;
        setLibavoidState({ data, direction, routes: nextRoutes });
      })
      .catch(() => {
        // ★ WASM 未就绪或运行失败时保持 fallbackRoutes，不打断交互渲染
      });
    return () => {
      cancelled = true;
    };
  }, [data, direction, rowTops, skipHeavyRouting]);

  const routes = useMemo(
    () =>
      libavoidState && libavoidState.data === data && libavoidState.direction === direction
        ? libavoidState.routes
        : fallbackRoutes,
    [libavoidState, data, direction, fallbackRoutes],
  );

  const labelPositions = useMemo(() => {
    const items: Array<{ key: string; label: string; route: RoutedEdgeResult }> = [];
    data.edges.forEach((e, i) => {
      const label = edgeDisplayLabel(e);
      if (!label) return;
      const key = edgeKey(e, i);
      const route = routes.get(key);
      if (!route) return;
      items.push({ key, label, route });
    });
    return spreadEdgeLabels(items, data.nodes);
  }, [data, routes]);

  /**
   * ★ 取一条边的路由结果 —— 渲染时用。
   */
  const routeFor = useCallback(
    (e: CanvasEdge, i: number, a: CanvasNode, b: CanvasNode): EdgeRoute => {
      const key = edgeKey(e, i);
      const r = routes.get(key);
      if (r) return r;
      // ★ 兜底 —— 理论上不该走到这
      return routeOrthogonal(a, b, 0, direction);
    },
    [routes, direction],
  );

  const selectedEdge = useMemo(() => {
    if (!selectedEdgeKey) return null;
    return data.edges.find((e, i) => edgeKey(e, i) === selectedEdgeKey) ?? null;
  }, [data.edges, selectedEdgeKey]);

  const highlightedNodeIds = useMemo(
    () => resolveHighlightedNodeIds(selectedNodeId, selectedEdge),
    [selectedNodeId, selectedEdge],
  );

  const renderEdges = useMemo(() => {
    const nodeById = new Map(data.nodes.map((n) => [n.id, n]));
    const items = data.edges
      .map((e, i) => {
        const a = nodeById.get(e.from);
        const b = nodeById.get(e.to);
        if (!a || !b) return null;
        const key = edgeKey(e, i);
        const route = routeFor(e, i, a, b);
        const label = edgeDisplayLabel(e);
        const semantics = edgeSemantics(e.kind, b.layer, a.layer);
        const marker = edgeMarkerId(e.kind, semantics);
        const labelPos = label
          ? labelPositions.get(key) ?? { x: route.mid.x, y: route.mid.y - 6 }
          : undefined;
        const isSelected = selectedEdgeKey === key;
        const isHovered = hoveredEdgeKey === key;
        const isDimmed = Boolean(selectedEdge && !isSelected && !isHovered);
        return { e, key, route, label, semantics, marker, labelPos, isSelected, isHovered, isDimmed };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    // ★ 悬浮 / 选中边放在最后绘制，确保压过周边未高亮平行线
    items.sort(
      (lhs, rhs) => Number(lhs.isHovered || lhs.isSelected) - Number(rhs.isHovered || rhs.isSelected),
    );
    return items;
  }, [data.nodes, data.edges, routeFor, labelPositions, selectedEdgeKey, hoveredEdgeKey, selectedEdge]);

  // ══════════════════════════════════════════════════════════
  // ★★★ v32：**图例里要显示哪些 UML 关系** ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 只显示画布上**真的有**的关系 ——
  //     图例不能是一张「可能有用」的清单。
  const umlKinds = useMemo(() => umlKindsOf(data.edges), [data.edges]);

  // ══════════════════════════════════════════════════════════
  // ★★★ v31：**框内箭头** —— 量方法行坐标 ★★★
  // ══════════════════════════════════════════════════════════
  //
  // ★ 为什么要单独量：
  //   方法行是 flex 纵向排列，渲染前不知道每行 y 在哪。
  //   唯一可靠的办法是渲染后读 `offsetTop`。
  //
  // ★ 为什么用 `useEffect` + DOM 查询，而不是 ref 回调：
  //   ref 回调在**每次渲染**都会跑（解绑+绑定），
  //   在里面 setState 会造成「渲染→量→setState→渲染」的循环。
  //   useEffect 只在依赖变化后跑一次，稳。
  //
  // ★ `rowSig` 是「有哪些节点、每个几个方法」的指纹 ——
  //   指纹变了 = 布局变了 = 要重量。
  const rowSig = useMemo(
    () => data.nodes.map((n) => `${n.id}:${n.methods?.length ?? 0}`).join('|'),
    [data.nodes],
  );

  useEffect(() => {
    if (skipHeavyRouting) return;
    // ★★★ v31：**不要先清空** ★★★
    //
    //   ★ 为什么要先量再替换（而不是先清空再量）：
    //     清空 → 重渲染一次（箭头全没了）→ 再量 → 再重渲染（箭头回来）。
    //     用户会看到**箭头闪一下**。
    //
    //   ★ 先量后替换 = 一次重渲染搞定，箭头不闪。
    //
    //   ★ 而且旧坐标是**按 nodeId 命名空间**存的：
    //     换了中心节点，旧坐标的 key 里 nodeId 不同，
    //     自然查不到 → 不会画出错位的箭头。
    //
    // ★ 等一帧 —— DOM 刚渲染完，`offsetTop` 才准
    const raf = requestAnimationFrame(() => {
      const stage = canvasRef.current?.querySelector('.rc-stage');
      if (!stage) return;
      const next: Record<string, number> = {};
      for (const nodeEl of Array.from(stage.querySelectorAll('.rc-node'))) {
        const nodeId = nodeEl.getAttribute('data-node-id');
        if (!nodeId) continue;
        for (const rowEl of Array.from(nodeEl.querySelectorAll('.rc-method[data-method-name]'))) {
          const name = rowEl.getAttribute('data-method-name');
          if (!name) continue;
          next[`${nodeId}::${name}`] = (rowEl as HTMLElement).offsetTop;
        }
      }
      setRowTops(next);
    });
    return () => cancelAnimationFrame(raf);
  }, [rowSig, data]);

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

  const onPointerUp = useCallback(
    (e: React.PointerEvent) => {
      const d = dragRef.current;
      dragRef.current = null;
      setDragging(false);
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      // ★ 仅在原地单击空白（位移 < 4px）时清除高亮，拖动画布松手时不误消
      if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) {
        setSelectedNodeId(null);
        setSelectedEdgeKey(null);
        onHighlight?.(null);
      }
    },
    [onHighlight],
  );

  const anchoredFocusRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!data.nodes.length) return;
    if (anchoredFocusRef.current === focusId) return;
    anchoredFocusRef.current = focusId;
    setOffset({
      x: -bounds.minX * scale,
      y: -bounds.minY * scale,
    });
  }, [focusId, data.nodes.length, bounds.minX, bounds.minY, scale]);

  // ── 适配窗口 ──
  const fit = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const sx = (rect.width - 40) / bounds.w;
    const sy = (rect.height - 40) / bounds.h;
    const s = Math.min(sx, sy);
    const nextScale = Math.min(2.5, Math.max(0.25, s));
    setScale(nextScale);
    setOffset({
      x: (rect.width - bounds.w * nextScale) / 2 - bounds.minX * nextScale,
      y: (rect.height - bounds.h * nextScale) / 2 - bounds.minY * nextScale,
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

  /** 单击节点 —— 高亮该节点 */
  const onNodeClick = useCallback(
    (id: string) => {
      clearClickTimer();
      clickTimer.current = window.setTimeout(() => {
        clickTimer.current = null;
        setSelectedEdgeKey(null);
        setSelectedNodeId((prev) => {
          const next = prev === id ? null : id;
          onHighlight?.(next);
          return next;
        });
      }, 220);
    },
    [clearClickTimer, onHighlight],
  );

  /** 单击连线 —— 高亮该线及其连接的两个节点 */
  const onEdgeClick = useCallback(
    (key: string) => {
      clearSelection();
      clearClickTimer();
      setSelectedNodeId(null);
      setSelectedEdgeKey((prev) => (prev === key ? null : key));
      onHighlight?.(null);
    },
    [clearSelection, clearClickTimer, onHighlight],
  );

  /** 双击 —— 让左边的树展开定位 */
  const onNodeDoubleClick = useCallback(
    (id: string, e?: React.MouseEvent) => {
      // ★ 双击前清选区 —— 浏览器默认会选中被双击的那个词
      clearSelection();
      e?.preventDefault();
      clearClickTimer();
      // ★ 双击时把高亮也落到这个节点上 —— 用户已经明确「我在看这个」
      setSelectedEdgeKey(null);
      setSelectedNodeId(id);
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
      setSelectedEdgeKey(null);
      setSelectedNodeId(nodeId);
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
      // ★ 点节点或连线热区时不触发画布拖拽平移
      if ((e.target as HTMLElement).closest('.rc-node, .rc-edge-hit')) return;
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
          ★★★ v32：**UML 箭头符号**（marker）—— **共享定义**
          ══════════════════════════════════════════════════════════
          ★ 为什么要单独一个 SVG：
            marker 的引用（`url(#id)`）是**按文档**解析的，
            但只有**定义了它的那棵 SVG** 内部才能用。
            图例在画布**外面** —— 所以定义必须放在公共祖先上。

          ★ 各种关系用不同的箭头形状：
            · 空心三角 → 继承 / 实现（泛化）
            · 实心菱形 → 组合
            · 空心菱形 → 聚合
            · 普通箭头 → 关联 / 依赖

          ★ marker 的 `fill` 要显式设 ——
            否则会继承 `path` 的 `fill: none`，箭头就变成空心了。 */}
      <svg className="rc-marker-defs" width="0" height="0" aria-hidden="true">
        <defs>
          {TONED_UML_MARKERS.map((m) => (
            <marker
              key={m.id}
              id={m.id}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              {m.shape === 'triangle' ? (
                <path d="M 0 0 L 10 5 L 0 10 z" fill={m.fill} stroke={m.stroke} strokeWidth="1" />
              ) : m.shape === 'diamond' ? (
                <path d="M 5 0 L 10 5 L 5 10 L 0 5 z" fill={m.fill} stroke={m.stroke} strokeWidth="1" />
              ) : (
                <path d="M 0 0 L 10 5 L 0 10 z" fill={m.fill} />
              )}
            </marker>
          ))}
        </defs>
      </svg>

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
            // ★ 主干世界坐标锚定：不再减去动态 bounds.minX/minY，切换显示范围时主干不位移
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          }}
        >
          {/* ── 边（先画，压在节点下面；悬浮/选中边排到最后置顶绘制）── */}
          <svg className="rc-edges" width={bounds.w} height={bounds.h}>
            {renderEdges.map(({ e, key, route, label, semantics, marker, labelPos, isSelected, isHovered, isDimmed }) => (
              <g
                key={key}
                className={`rc-edge-group rc-tone-${semantics}${isSelected ? ' is-selected' : ''}${
                  isHovered ? ' is-hovered' : ''
                }${isDimmed ? ' is-dimmed' : ''}`}
              >
                <path
                  d={route.d}
                  className="rc-edge-hit"
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    clearSelection();
                  }}
                  onMouseEnter={() => setHoveredEdgeKey(key)}
                  onMouseLeave={() => setHoveredEdgeKey((prev) => (prev === key ? null : prev))}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onEdgeClick(key);
                  }}
                />
                <path
                  d={route.d}
                  className={`rc-edge rc-edge-${semantics} ${e.kind}`}
                  markerEnd={marker ? `url(#${marker})` : undefined}
                />
                {label && labelPos && (
                  <text
                    x={labelPos.x}
                    y={labelPos.y}
                    className="rc-edge-label"
                    textAnchor="middle"
                  >
                    {label}
                  </text>
                )}
              </g>
            ))}
          </svg>

          {/* ── 节点 ──
              ★ 单击节点高亮自身，单击连线高亮两端关联节点；双击让左树展开定位 —— 都不换中心 */}
          {data.nodes.map((n) => {
            const isHi = highlightedNodeIds.has(n.id);
            const isDim = Boolean(selectedEdge && !isHi);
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

              // ★★★ v31：**类内关联** —— 结构化，前端画框内箭头 ★★★
              //
              //   ★ 之前是「类框底部几行文字」（`list() → memberCounts()`），
              //     现在改成**框内箭头** —— 直接从方法行指到方法行。
              const allSelfRefs = n.selfRefs ?? [];
              const shownSelfRefs = allSelfRefs.slice(0, MAX_SELFREFS);
              const hiddenSelfRefs = allSelfRefs.length - shownSelfRefs.length;

              return (
                <div
                  key={n.id}
                  data-node-id={n.id}
                  className={`rc-node rc-layer-${n.layer} ${n.kind} ${n.focus ? 'focus' : ''} ${
                    isHi ? 'highlight' : ''
                  }${isDim ? ' is-dimmed' : ''}`}
                  style={{ left: n.x, top: n.y, width: n.w, height: n.h }}
                  onClick={() => onNodeClick(n.id)}
                  onDoubleClick={(e) => onNodeDoubleClick(n.id, e)}
                title={
                  n.sub
                    ? `${n.label}\n${n.sub}\n（单击高亮，双击在左侧树中定位）`
                    : `${n.label}\n（单击高亮，双击在左侧树中定位）`
                }
              >
                {/* ★★★ v31：**框内箭头图层** ★★★
                    ★ 这层 SVG 画在类框**内部**——
                      坐标是「框内局部坐标」，
                      所以每张 SVG 都得**跟着自己的类框**走。
                    ★ `pointer-events: none` —— 不能挡住方法的点击/双击。 */}
                {shownSelfRefs.length > 0 && (
                  <svg className="rc-selfref-svg" width="100%" height="100%">
                    {shownSelfRefs.map((r, i) => {
                      const geo = selfRefGeometry(r, rowTops, n.id);
                      if (!geo) return null;
                      return (
                        <g key={i} className="rc-selfref">
                          <path d={geo.d} className="rc-selfref-path" />
                          <circle cx={geo.tipX} cy={geo.tipY} r={2} className="rc-selfref-tip" />
                        </g>
                      );
                    })}
                  </svg>
                )}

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
                        data-method-name={m.name}
                        className={`rc-method ${m.active ? 'rc-method-active' : 'rc-method-sibling'}${
                          // ★★★ v26：辅助方法 —— 淡显 + 斜体，和核心方法区分开
                          m.helper ? ' rc-method-helper' : ''
                        }${
                          // ★★★ v30：**链路上出现过的方法** —— 次级高亮
                          //
                          //   ★ 三个层次（UML 类图的「槽位」区分）：
                          //     active  = 中心方法      → 实心高亮
                          //     onChain = 链路上出现过的 → 次级高亮
                          //     无标记  = 同文件其它方法 → 灰显
                          m.onChain ? ' rc-method-onchain' : ''
                        }${
                          // ★★★ v31：**被框内箭头指向的方法** —— 再加一层标记
                          //
                          //   ★ 它同时可能是 `onChain`（链路上），
                          //     但「被箭头指向」是**另一个维度**：
                          //     「list 直接调了它」。
                          m.selfRefTarget ? ' rc-method-selfref-target' : ''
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
                    {/* ★★★ v31：**折叠掉的类内关联** —— 提示还有几条箭头没画 ★★★
                        ★ 箭头画不出来（目标方法被折叠 / 被 `MAX_SELFREFS` 截断），
                          这里给个提示 —— 不然用户会以为「就这几个调用」。 */}
                    {hiddenSelfRefs > 0 && (
                      <div className="rc-method rc-method-more rc-selfref-more">
                        还有 {hiddenSelfRefs} 条类内调用…
                      </div>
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

        {/* ★★★ v32：**UML 关系图例** ★★★
            ★ 只在画布上**真的有** UML 关系边时才显示 ——
              否则图例一片空白，占地方又没信息。 */}
        {umlKinds.length > 0 && (
          <>
            <span className="rc-legend-sep" />
            {umlKinds.map((k) => (
              <span
                key={k}
                className="rc-legend-item rc-legend-relation"
                title={UML_RELATION_LABEL[k] ?? k}
              >
                <svg width="22" height="10" className="rc-legend-svg">
                  <path
                    d={`M 1 5 L ${UML_LEGEND_LEN - 8} 5`}
                    className={`rc-edge ${k}`}
                    markerEnd={`url(#${UML_MARKER_OF[k]})`}
                  />
                </svg>
                {UML_RELATION_LABEL[k]}
              </span>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * ══════════════════════════════════════════════════════════
 * ★★★ v31：**框内箭头**的几何计算
 * ══════════════════════════════════════════════════════════
 *
 * ★ 画出来长这样（`list` 调三个私有辅助方法）：
 *
 *     ┌────────────────────────────────┐
 *     │ KlineService                    │
 *     ├────────────────────────────────┤
 *     │ ● list() ┐                      │  ← 从 list 行引出
 *     │          │                      │
 *     │   loadRatioMap() ◄┐             │  ← 折返指入
 *     │          │       │              │
 *     │   applyQfq() ◄────┤             │
 *     │          │       │              │
 *     │   queryStockName() ◄┤           │
 *     └────────────────────────────────┘
 *
 * ★ 走**左侧**的原因：
 *   方法名右边是**签名**（`loadRatioMap(String, AdjMode): Map`）——
 *   箭头从右边来会把签名盖掉。
 *   左边是空白，主干贴左边框走，
 *   每个目标行从左边被箭头**指入**，签名完整保留。
 *
 * ★ 坐标全是**框内局部坐标**（`offsetTop` 相对类框）——
 *   因为 SVG 就画在类框内部。
 */
export function selfRefGeometry(
  ref: CanvasSelfRef,
  rowTops: Record<string, number>,
  nodeId: string,
): { d: string; tipX: number; tipY: number } | undefined {
  const fromTop = rowTops[`${nodeId}::${ref.from}`];
  const toTop = rowTops[`${nodeId}::${ref.to}`];
  // ★ 量不到 = 目标方法被折叠了（不在 DOM 里）→ 这条箭头画不了
  if (fromTop === undefined || toTop === undefined) return undefined;

  // ★ 行高 —— 行的**中线**才是箭头的落点
  const fromY = fromTop + METHOD_ROW_H / 2;
  const toY = toTop + METHOD_ROW_H / 2;

  // ★ 起点行和终点行一样高 —— 说明是自调用，画不了箭头
  if (Math.abs(fromY - toY) < 0.5) return undefined;

  const trunkX = SELFREF_TRUNK_X;
  // ★ 箭头尖 —— 从主干水平指入，落在方法名前面一点
  const tipX = trunkX + SELFREF_ARROW_LEN;

  // ★ 路径：起点 → 水平到主干 → 垂直走到目标行 → 水平折返指入
  const d = [
    `M ${trunkX + SELFREF_ARROW_LEN} ${fromY}`,
    `L ${trunkX} ${fromY}`,
    `L ${trunkX} ${toY}`,
    `L ${tipX} ${toY}`,
  ].join(' ');

  return { d, tipX, tipY: toY };
}
