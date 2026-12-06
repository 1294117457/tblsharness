import type { Chain, ChainNode, Role } from '../api/types';

/**
 * ★ 分层链路的列构建 —— **唯一实现**。
 *
 * ══════════════════════════════════════════════════════════════
 * 核心概念（v3）
 * ══════════════════════════════════════════════════════════════
 *
 *   横向 = 层：入口层 → 功能层 → 基础层
 *   纵向 = 该层在这条链路上的实例
 *
 *   ★★ 数据结构（PO / DTO / VO）**不占层** ——
 *     它们是层与层之间流动的载体，不是链路上的一个实现步骤。
 *     所以它们统一挂在 `data` 字段里，渲染成一条「流动带」。
 *
 *     ┌──────────────┬──────────────┬──────────────┐
 *     │   入口层      │   功能层      │   基础层      │
 *     ├──────────────┼──────────────┼──────────────┤
 *     │ ChatController│ Conversation │ Conversation │
 *     │              │ Service      │ Mapper       │
 *     └──────────────┴──────────────┴──────────────┘
 *        ↕ 流动的数据结构：AgentChatRequest / AgentConversationPO
 *
 * ★★★ v4：前后端**共用**同一套层 ——
 *     前端页面 → 功能层（与后端 Service 对齐）
 *     前端 api.ts → 基础层·远程（与后端 Feign / Mapper 对齐）
 */

/** 矩阵的一列。 */
export interface MatrixColumn {
  layer: string;
  label: string;
  nodes: MatrixNode[];
}

/** 列里的一个单元（某层的一个实现）。 */
export interface MatrixNode {
  unitId: string;
  label: string;
  file: string;
  /** 挂在这个单元下面的数据结构 —— 只对基础层有意义 */
  children?: string[];
  /**
   * ★ 数据结构的 unitId —— 点击时要用它去查详情。
   *   和 `children`（显示名）一一对应。
   */
  childrenIds?: string[];
}

/**
 * ★ 层的显示顺序与名称。
 *
 * ★★ v4：四分类 —— 入口 / 功能 / 基础（+ 数据体，不占层）★★★
 *
 *   入口层   放对外暴露的功能点（Controller / Router / 前端路由）
 *   功能层   放功能实现（Service / 前端页面 / 组件 / store）
 *   基础层   放访问外部资源的技术实现（Mapper / Redis / Feign / api.ts）
 *
 * ★ 前端不再有独立的「界面层 / 请求层」——
 *   前后端共用一套层名，四分类才能横向对比。
 */
export const LAYER_META: { layer: string; label: string }[] = [
  { layer: 'entry', label: '入口层' },
  { layer: 'function', label: '功能层' },
  { layer: 'foundation', label: '基础层' },
];

/**
 * ★ 把链路拆成分层的列。
 *
 * ★ PO / DTO 的归属：谁引用了它 → 挂在那个单元下面。
 *   找不到归属的 → 进「流动带」（loose）。
 */
export function buildColumns(chain: Chain): MatrixColumn[] {
  // 数据结构 → 归属的单元（谁的签名里用了它）
  const dataByOwner = new Map<string, { label: string; unitId: string }[]>();
  const foundationIds = new Set(
    chain.layers.filter((n) => n.layer === 'foundation').map((n) => n.unitId),
  );
  const loose: { label: string; unitId: string }[] = [];

  // ★ v3：所有数据结构统一在 chain.data 里
  for (const d of chain.data ?? []) {
    const owners = chain.layers
      .filter((n) => n.next.includes(d.unitId))
      .map((n) => n.unitId)
      .filter((id) => foundationIds.has(id));
    if (owners.length) {
      const key = owners[0]!;
      const arr = dataByOwner.get(key) ?? [];
      arr.push({ label: d.label, unitId: d.unitId });
      dataByOwner.set(key, arr);
    } else {
      loose.push({ label: d.label, unitId: d.unitId });
    }
  }

  const out: MatrixColumn[] = [];
  for (const meta of LAYER_META) {
    const nodes: MatrixNode[] = chain.layers
      .filter((n) => n.layer === meta.layer)
      .map((n) => {
        const ents = dataByOwner.get(n.unitId);
        return {
          unitId: n.unitId,
          label: n.label,
          file: n.file,
          children: ents?.map((e) => e.label),
          childrenIds: ents?.map((e) => e.unitId),
        };
      });
    if (!nodes.length) continue;
    out.push({ layer: meta.layer, label: meta.label, nodes });
  }

  return out;
}

/**
 * ★ 数据结构 —— 层间流动的载体。
 *
 *   ★ 不占层，所以单独返回 —— UI 渲染成一条横向的「流动带」。
 */
export interface DataFlow {
  label: string;
  unitId: string;
  file: string;
  /** 它在哪个单元的签名里出现 */
  owners: string[];
}

export function buildDataFlow(chain: Chain): DataFlow[] {
  const out: DataFlow[] = [];
  for (const d of chain.data ?? []) {
    const owners = chain.layers.filter((n) => n.next.includes(d.unitId)).map((n) => n.unitId);
    out.push({ label: d.label, unitId: d.unitId, file: d.file, owners });
  }
  return out;
}

/**
 * ★ 按层分组的节点 —— 供「纵向」渲染用。
 *
 *   返回顺序跟 `LAYER_META` 一致。
 */
export function groupByLayer(chain: Chain): [string, ChainNode[]][] {
  const map = new Map<string, ChainNode[]>();
  for (const node of chain.layers) {
    const arr = map.get(node.layer) ?? [];
    arr.push(node);
    map.set(node.layer, arr);
  }
  const index = (layer: string) => {
    const i = LAYER_META.findIndex((m) => m.layer === layer);
    return i === -1 ? LAYER_META.length : i;
  };
  return [...map.entries()].sort((a, b) => index(a[0]) - index(b[0]));
}

/**
 * ★★ 周边单元 —— 属于某一层，但不在纵向链上。
 *
 *   RedisClient / FeignClient / MQ Producer / 工具类 / 配置。
 *
 *   ★ 它们**有明确的层**（RedisClient 属于基础层），
 *     只是被「持有/引用」而不是被「调用」——
 *     所以不在主链路上，但应该按层分组显示。
 *
 *   ★ 工具类 / 配置是**横切** —— 不属于任何一层（layer = undefined）。
 */
export interface PeripheralGroup {
  /** 所属层 —— undefined = 横切 */
  layer: string;
  layerLabel: string;
  items: { unitId: string; label: string; kind: string; via: string }[];
}

/** 周边类型的显示名。 */
export const PERIPHERAL_LABEL: Record<string, string> = {
  cache: '缓存',
  util: '工具',
  config: '配置',
  mq: '消息',
  remote: '外部服务',
  other: '其它',
};

export function buildPeripheralGroups(chain: Chain): PeripheralGroup[] {
  const groups = new Map<string, PeripheralGroup>();
  for (const p of chain.satellites ?? []) {
    const key = p.layer ?? 'cross';
    const arr = groups.get(key) ?? {
      layer: key,
      layerLabel: p.layer ? layerLabel(p.layer) : '横切',
      items: [],
    };
    arr.items.push({ unitId: p.unitId, label: p.unitId, kind: p.kind, via: p.via });
    groups.set(key, arr);
  }
  return [...groups.values()];
}

/**
 * ★ 看板的层间连线。
 *
 *   `next[]` 是「每个节点通向下一层的单元 id 列表」，
 *   这里反查成 (from → to) 对，并标出层信息。
 */
export function buildEdges(chain: Chain): ChainEdge[] {
  const layerById = new Map(chain.layers.map((n) => [n.unitId, n.layer]));
  const edges: ChainEdge[] = [];
  const seen = new Set<string>();

  for (const node of chain.layers) {
    for (const nextId of node.next ?? []) {
      const key = `${node.unitId}->${nextId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const toLayer = layerById.get(nextId);
      edges.push({
        from: node.unitId,
        to: nextId,
        fromLayer: node.layer,
        toLayer: toLayer ?? '',
        crossLayer: toLayer !== undefined && toLayer !== node.layer,
      });
    }
  }

  return edges;
}

/** 一条层间连线。 */
export interface ChainEdge {
  from: string;
  to: string;
  fromLayer: string;
  toLayer: string;
  /** 是否跨层（true = 下一跳；false = 同层内） */
  crossLayer: boolean;
}

/**
 * ★ 边的索引 —— 出向 / 入向两张表。
 *
 *   UI 画箭头时需要：
 *     out —— 「我指向了谁」（下一层）
 *     in  —— 「谁指向了我」（上一层）
 */
export function edgeIndex(edges: ChainEdge[]): {
  out: Map<string, ChainEdge[]>;
  in: Map<string, ChainEdge[]>;
} {
  const out = new Map<string, ChainEdge[]>();
  const incoming = new Map<string, ChainEdge[]>();
  for (const edge of edges) {
    const outs = out.get(edge.from) ?? [];
    outs.push(edge);
    out.set(edge.from, outs);

    const ins = incoming.get(edge.to) ?? [];
    ins.push(edge);
    incoming.set(edge.to, ins);
  }
  return { out, in: incoming };
}

/**
 * ★ 角色的 CSS 类名后缀。
 *
 *   让 CSS 能按「层 / 类别」上色 —— 入口层、功能层、基础层各有各的色。
 */
export function roleClass(r: Role): string {
  if (r.layer) return r.layer;
  if (r.category === 'data') return 'data';
  // ★★★ v25：未分类有自己的 CSS 类 —— 让用户一眼看出「这是待定的」
  if (r.category === 'unclassified') return 'unclassified';
  return 'unknown';
}

/**
 * ★ 层名 —— 「这个节点在哪一格」。
 */
export function layerLabel(layer: string): string {
  return LAYER_META.find((m) => m.layer === layer)?.label ?? layer;
}

/**
 * ★ 把角色压成可读字符串。
 *
 *   ★ v3：角色是 `{category, layer?, foundationKind?, supportKind?}` 结构。
 *
 *     { category:'component', layer:'function' }              → '功能层'
 *     { category:'data' }                                     → '数据结构'
 *     { category:'support', layer:'foundation', ...:'cache' } → '基础层·缓存'
 *     { category:'support', supportKind:'util' }               → '工具'
 */
export function roleLabel(r: Role): string {
  if (r.foundationKind) {
    return `${layerLabel(r.layer ?? 'foundation')}·${FOUNDATION_LABEL[r.foundationKind] ?? r.foundationKind}`;
  }
  if (r.supportKind && r.supportKind !== 'unknown') {
    return SUPPORT_LABEL[r.supportKind] ?? r.supportKind;
  }
  if (r.layer) return layerLabel(r.layer);
  if (r.category === 'data') return '数据结构';
  // ★★★ v25：未分类 —— 明确说「未分类」，而不是含糊的「待定」
  if (r.category === 'unclassified') return '未分类';
  return '待定';
}

/** 基础层细分的显示名。 */
export const FOUNDATION_LABEL: Record<string, string> = {
  storage: '存储',
  cache: '缓存',
  mq: '消息',
  remote: '外部服务',
  sdk: 'SDK',
};

/** 横切细分的显示名。 */
export const SUPPORT_LABEL: Record<string, string> = {
  util: '工具',
  config: '配置',
  unknown: '待定',
};
