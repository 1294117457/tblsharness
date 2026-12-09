import type { RelationNode } from '../api/types';
import type { CanvasEdge, CanvasField, CanvasMethod, CanvasMount, CanvasSelfRef } from './RelationCanvas';

/** 五种画布业务分类：三条主干层 + 两个横切挂载域。 */
export type CanvasDisplayCategory =
  | 'entry'
  | 'function'
  | 'foundation'
  | 'support'
  | 'data';

/** 单个分类的四维显示配置。 */
export interface CategoryDisplayRule {
  /** 是否显示该分类的节点（主干三层默认保留不可隐藏，数据体/支撑层可自由关闭）。 */
  nodes: boolean;
  /** 是否显示类内的属性字段。 */
  fields: boolean;
  /** 是否显示类内的方法列表（关闭后节点收敛为紧凑类框）。 */
  methods: boolean;
  /** 是否显示辅助方法（仅在 methods=true 时生效）。 */
  helper: boolean;
}

/** 画布五分类显示偏好全集。 */
export type CanvasDisplayConfig = Record<CanvasDisplayCategory, CategoryDisplayRule>;

export const CANVAS_DISPLAY_STORAGE_KEY = 'codial-canvas-display';

export const TRUNK_DISPLAY_CATEGORIES: readonly CanvasDisplayCategory[] = [
  'entry',
  'function',
  'foundation',
];

export const CANVAS_DISPLAY_CATEGORIES: {
  key: CanvasDisplayCategory;
  label: string;
  hint: string;
  trunk: boolean;
}[] = [
  {
    key: 'entry',
    label: '入口层',
    hint: 'Controller / Router / MQ / Scheduled 等对外入口（主干层默认保留）',
    trunk: true,
  },
  {
    key: 'function',
    label: '功能层',
    hint: 'Service / UseCase / Handler / 前端页面组件等（主干层默认保留）',
    trunk: true,
  },
  {
    key: 'foundation',
    label: '基础层',
    hint: 'Mapper / Repository / Redis / Feign / API 请求层等（主干层默认保留）',
    trunk: true,
  },
  {
    key: 'support',
    label: '支撑层',
    hint: '工具类 / 转换器 / 配置 / 上下文等横切设施（可直接不显示）',
    trunk: false,
  },
  {
    key: 'data',
    label: '数据体',
    hint: 'PO / DO / DTO / VO / Request / Response（可直接不显示）',
    trunk: false,
  },
];

export const DEFAULT_CANVAS_DISPLAY_CONFIG: CanvasDisplayConfig = {
  entry: { nodes: true, fields: false, methods: true, helper: true },
  function: { nodes: true, fields: false, methods: true, helper: true },
  foundation: { nodes: true, fields: false, methods: true, helper: true },
  support: { nodes: false, fields: false, methods: true, helper: true },
  data: { nodes: true, fields: true, methods: false, helper: false },
};

export type CanvasDisplayPresetId = 'default' | 'structure' | 'full';

export const CANVAS_DISPLAY_PRESETS: {
  id: CanvasDisplayPresetId;
  label: string;
  hint: string;
}[] = [
  {
    id: 'default',
    label: '标准链路',
    hint: '主干三层展示方法 + 数据体展示字段（默认）',
  },
  {
    id: 'structure',
    label: '仅类结构',
    hint: '保持当前可见节点，收起所有类内字段与方法',
  },
  {
    id: 'full',
    label: '全部展开',
    hint: '显示全部五类节点，并展开字段、方法与辅助方法',
  },
];

/** 复制一份默认配置，避免外部修改污染常量。 */
export function cloneCanvasDisplayConfig(
  src: CanvasDisplayConfig = DEFAULT_CANVAS_DISPLAY_CONFIG,
): CanvasDisplayConfig {
  return {
    entry: { ...src.entry },
    function: { ...src.function },
    foundation: { ...src.foundation },
    support: { ...src.support },
    data: { ...src.data },
  };
}

export function isTrunkDisplayCategory(cat: CanvasDisplayCategory): boolean {
  return TRUNK_DISPLAY_CATEGORIES.includes(cat);
}

/** 校验并补全外部/本地持久化读取的显示配置，强制保证主干三层默认全部保留显示。 */
export function clampCanvasDisplayConfig(raw: unknown): CanvasDisplayConfig {
  const next = cloneCanvasDisplayConfig(DEFAULT_CANVAS_DISPLAY_CONFIG);
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const { key, trunk } of CANVAS_DISPLAY_CATEGORIES) {
      const item = obj[key];
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      next[key] = {
        nodes: trunk ? true : typeof r.nodes === 'boolean' ? r.nodes : next[key].nodes,
        fields: typeof r.fields === 'boolean' ? r.fields : next[key].fields,
        methods: typeof r.methods === 'boolean' ? r.methods : next[key].methods,
        helper: typeof r.helper === 'boolean' ? r.helper : next[key].helper,
      };
    }
  }
  for (const trunkCat of TRUNK_DISPLAY_CATEGORIES) {
    next[trunkCat].nodes = true;
  }
  return next;
}

export function readInitialCanvasDisplay(): CanvasDisplayConfig {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return cloneCanvasDisplayConfig();
    }
    const raw = window.localStorage.getItem(CANVAS_DISPLAY_STORAGE_KEY);
    if (!raw) return cloneCanvasDisplayConfig();
    return clampCanvasDisplayConfig(JSON.parse(raw));
  } catch {
    return cloneCanvasDisplayConfig();
  }
}

export function saveCanvasDisplay(config: CanvasDisplayConfig): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(CANVAS_DISPLAY_STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* ignore storage failures */
  }
}

/** 仅横切挂载域（支撑层 / 数据体）允许取消“显示节点”，主干三层默认始终保留。 */
export function canDisableCategoryNodes(
  _config: CanvasDisplayConfig,
  cat: CanvasDisplayCategory,
): boolean {
  return !isTrunkDisplayCategory(cat);
}

/** 更新单个分类规则；主干三层的 `nodes` 恒定保留为 true。 */
export function updateCategoryDisplayRule(
  config: CanvasDisplayConfig,
  cat: CanvasDisplayCategory,
  patch: Partial<CategoryDisplayRule>,
): CanvasDisplayConfig {
  const next = cloneCanvasDisplayConfig(config);
  next[cat] = {
    ...next[cat],
    ...patch,
    ...(isTrunkDisplayCategory(cat) ? { nodes: true } : {}),
  };
  return next;
}

/** 应用显示预设。 */
export function applyCanvasDisplayPreset(
  current: CanvasDisplayConfig,
  preset: CanvasDisplayPresetId,
): CanvasDisplayConfig {
  if (preset === 'default') return cloneCanvasDisplayConfig(DEFAULT_CANVAS_DISPLAY_CONFIG);
  if (preset === 'structure') {
    const next = cloneCanvasDisplayConfig(current);
    for (const { key } of CANVAS_DISPLAY_CATEGORIES) {
      next[key] = { ...next[key], fields: false, methods: false };
    }
    return clampCanvasDisplayConfig(next);
  }
  return {
    entry: { nodes: true, fields: true, methods: true, helper: true },
    function: { nodes: true, fields: true, methods: true, helper: true },
    foundation: { nodes: true, fields: true, methods: true, helper: true },
    support: { nodes: true, fields: true, methods: true, helper: true },
    data: { nodes: true, fields: true, methods: true, helper: true },
  };
}

/** 待过滤的画布节点骨架（保留原始 RelationNode 以便按需提取方法）。 */
export interface RawCanvasNodeItem {
  id: string;
  label: string;
  layer: string;
  kind: 'entry' | 'unit' | 'table' | 'method';
  sub?: string;
  fields?: CanvasField[];
  selfRefs?: CanvasSelfRef[];
  rawNode: RelationNode;
}

/** 渲染态画布节点（结构与 RelationCanvas `nodes` 一致）。 */
export interface FilteredCanvasNode {
  id: string;
  label: string;
  layer: string;
  kind: 'entry' | 'unit' | 'table' | 'method';
  sub?: string;
  methods?: CanvasMethod[];
  fields?: CanvasField[];
  selfRefs?: CanvasSelfRef[];
}

export interface FilteredCanvasResult {
  nodes: FilteredCanvasNode[];
  edges: CanvasEdge[];
  mounts: CanvasMount[];
}

function resolveCategoryOfLayer(
  layer: string,
): CanvasDisplayCategory | 'table' | 'unclassified' {
  switch (layer) {
    case 'entry':
    case 'function':
    case 'foundation':
    case 'support':
    case 'data':
      return layer;
    case 'table':
      return 'table';
    case 'unclassified':
      return 'unclassified';
    default:
      return 'data';
  }
}

/**
 * 按五分类显示配置过滤画布节点、边与挂载点：
 * - 入口层 / 功能层 / 基础层（主干三层）始终全部保留，保证调用主干完整；
 * - 数据体 / 支撑层可按配置直接不显示（当其自身作为单框中心时豁免保留，避免白屏）；
 * - 五种分类各自独立控制类内属性字段、方法列表与辅助方法的显隐。
 */
export function filterCanvasByDisplay(args: {
  nodes: RawCanvasNodeItem[];
  edges: CanvasEdge[];
  mounts: CanvasMount[];
  focusId?: string;
  display: CanvasDisplayConfig;
  buildMethods: (raw: RelationNode, showHelper: boolean) => CanvasMethod[];
}): FilteredCanvasResult {
  const { nodes, edges, mounts, focusId, display, buildMethods } = args;
  if (!nodes.length) return { nodes: [], edges: [], mounts: [] };

  const keptIds = new Set<string>();
  for (const n of nodes) {
    const isCenter = Boolean(focusId && n.id === focusId);
    const cat = resolveCategoryOfLayer(n.layer);
    if (cat === 'unclassified' || cat === 'table' || isTrunkDisplayCategory(cat)) {
      keptIds.add(n.id);
      continue;
    }
    if (display[cat].nodes || isCenter) {
      keptIds.add(n.id);
    }
  }

  const finalNodes: FilteredCanvasNode[] = [];
  for (const n of nodes) {
    if (!keptIds.has(n.id)) continue;
    if (n.layer === 'table') {
      finalNodes.push({
        id: n.id,
        label: n.label,
        layer: n.layer,
        kind: n.kind,
        sub: n.sub,
      });
      continue;
    }

    const cat = resolveCategoryOfLayer(n.layer);
    const rule: CategoryDisplayRule =
      cat === 'unclassified' || cat === 'table'
        ? { nodes: true, fields: true, methods: true, helper: true }
        : display[cat];

    const methods = rule.methods ? buildMethods(n.rawNode, rule.helper) : [];
    finalNodes.push({
      id: n.id,
      label: n.label,
      layer: n.layer,
      kind: n.kind,
      sub: n.sub,
      methods,
      fields: rule.fields ? n.fields : undefined,
      selfRefs: rule.methods ? n.selfRefs : undefined,
    });
  }

  const finalNodeIds = new Set(finalNodes.map((n) => n.id));
  const finalEdges = edges.filter((e) => finalNodeIds.has(e.from) && finalNodeIds.has(e.to));
  const finalMounts = mounts.filter((m) => finalNodeIds.has(m.unitId));

  return {
    nodes: finalNodes,
    edges: finalEdges,
    mounts: finalMounts,
  };
}
