import type {
  CodeUnit,
  Entry,
  FieldSig,
  Layer,
  MethodEdge,
  MethodRef,
  MethodSig,
  Role,
  UnitDep,
} from '../ir/index.js';
import { isCrossCut } from '../ir/index.js';
import { parseMethodId } from '../ir/methodId.js';
import type { Link } from '../ir/link.js';
import type { RelationDetail } from './relations/detail.js';
import { DETAIL_RULES, detailFromLegacy } from './relations/detail.js';
import type { DetailFlags } from './relations/detail.js';
import type { RelationGranularity } from './relations/granularity.js';
import { buildMethodView } from './relations/methodView.js';
import { isAccessorMethod, isRedundantEntryNode, optionalFieldsOf, unitFieldsOf } from './relations/common.js';

export type { RelationDetail } from './relations/detail.js';
export {
  DETAIL_RULES,
  DETAIL_HINT,
  DETAIL_LABEL,
  detailFromLegacy,
  // ★★★ v29：自由组合的显示开关
  DEFAULT_DETAIL_FLAGS,
  flagsFromQuery,
  flagsToQuery,
  flagsFromDetail,
  detailFromFlags,
} from './relations/detail.js';
export type { DetailFlags } from './relations/detail.js';
export type { RelationGranularity } from './relations/granularity.js';
export { GRANULARITY_RULES } from './relations/granularity.js';

/**
 * ★★★ 关联视图 —— 「选中任意一个点，看它连着什么」。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要它
 * ══════════════════════════════════════════════════════════════
 *
 * 之前的模型是**单向的**：入口 → 链路 → 层 → 单元。
 * 只能从入口往下看，看不到「这个 Service 被哪些接口用」。
 *
 * 但真实的排查场景是**从任意点出发**：
 *   · 「这个 Mapper 改了会影响哪些接口？」   → 往上找入口
 *   · 「这个 PO 字段在哪些链路里流转？」   → 找使用它的单元
 *   · 「这个 Service 属于哪个业务域？」     → 找它的入口
 *
 * ══════════════════════════════════════════════════════════════
 * 核心概念
 * ══════════════════════════════════════════════════════════════
 *
 *   节点（Node）—— 一个可点击的实体，**带分层身份**：
 *     · 入口节点   —— Entry（对外的抓手）
 *     · 单元节点   —— CodeUnit（代码里的类 / 组件 / 文件）
 *     · 数据节点   —— 表（数据库侧的落地物）
 *
 *   每个节点带 `depth` —— 距离选中的中心节点有多远。
 *   depth=0 是选中项本身，depth=1 是直接邻居，以此类推。
 *
 *   ★ 边的方向保留，但**同时给出反向可达**：
 *     一个功能层单元的「上游」是入口层，「下游」是基础层 ——
 *     这个方向差异对用户很有价值，所以不合并成无向图。
 */

/**
 * ★★★ v16.2：**主干身份** —— 节点在画布上的「角色」。
 *
 *   chain    —— 链路的业务环节（实心框）
 *   barrier  —— 共享横切设施（淡色虚线框）
 *   injected —— 旁挂依赖（只被注入、这个方法没调）
 */
export type RelationTrunk = 'chain' | 'barrier' | 'injected';

/** 一个关联节点。 */
export interface RelationNode {
  /** 全局唯一 id —— 和 unitId / entryId / 表 key 同构 */
  id: string;
  /**
   * ★ 节点种类。
   *
   * ★★★ v16：新增 `'method'` —— **方法框** ★★★
   *
   *   ★ 方法级视图里，一个方法一个框：
   *     `PoolService#list` 和 `PoolService#memberCounts`
   *     是**两个**节点，不是折叠在一起的一个类框。
   *
   *   ★ 折叠成类框会切断链路 ——
   *     用户的原话：「当我选择这里的 list 方法时，
   *       会显示那么多功能层的 service」——
   *       折叠之后 `list → memberCounts → selectMemberCounts`
   *       这条链就断了。
   */
  kind: 'entry' | 'unit' | 'table' | 'method';
  /** 显示名 */
  label: string;
  /** 文件路径（单元节点有） */
  file?: string;
  /**
   * ★ v16.2：**所属类的显示名** —— 方法节点用它显示「类包含着方法」。
   *
   * ★ 方法节点的 `label` 是类名，`classLabel` 也是类名 ——
   *   两者一致，但语义不同（`label` 是「显示什么」，
   *   `classLabel` 是「这个方法属于谁」）。
   */
  classLabel?: string;
  /**
   * ★ v16.2：**主干身份** —— 这个节点在画布上是「链路环节」还是「环境」。
   *
   *   chain    —— 链路的业务环节（实心框）
   *   barrier  —— 共享横切设施（淡色虚线框）—— 能走到，但不能穿过
   *   injected —— 旁挂依赖（只被注入、这个方法没调）—— 默认不显示
   */
  trunk?: RelationTrunk;
  /**
   * ★ v16.2：相对中心的方向 —— 上游（被谁调）/ 下游（调了谁）。
   *
   * ★ 方法级视图用 `up` / `down`；
   *   类级视图用 `in` / `out`（见 `RelationEdge.direction`）。
   */
  direction?: 'up' | 'down';
  /**
   * ★★★ v8：副标题 —— 显示在标签下方的那行小字。
   *
   *   ★ 用途：承载入口的 Controller 框，把路由串放这里 ——
   *     主位是类名（`AgentToolController`），
   *     路由串（`GET /api/xxx`）降级成附注，不抢主位。
   */
  sub?: string;
  /** ★ 分层身份 —— 「它在第几格」 */
  layer?: Layer;
  /** ★ 细粒度角色 —— 数据结构 / 横切 / 基础层细分 */
  role?: Role;
  /** ★ 距离中心的距离 —— 0 = 选中项本身 */
  depth: number;
  /** ★ 关联的链路 id —— 这个节点出现在哪些入口的链路上 */
  chainIds?: string[];
  /** 关联的表 key（表节点） */
  tableKey?: string;
  /** 数据库列数（表节点，来自 tbls 快照） */
  columnCount?: number;
  /**
   * ★★★ 方法维度 —— 这个节点代表的方法。
   *
   *   ★ 缺失 = 方法级解析失败，UI 降级为纯文件节点。
   */
  method?: MethodRef;
  /**
   * ★ 同文件的其它方法 —— 灰显占位，不展开。
   *
   *   ★ 用途：让用户知道「这个文件里还有这些方法我没看」。
   */
  siblings?: MethodRef[];
  /**
   * ★★★ v21：**字段列表** —— 数据体单元的字段。
   *
   *   ★ 用途：选一个数据体时，画布上那个框显示它的**字段**
   *     （`conversationId: String` / `message: String ✓`）。
   *
   *   ★ 为什么不用 methods 表达字段：
   *     getter/setter 是字段的读写包装 —— 一个字段对应两个方法，
   *     展示成方法既冗余又丢掉了「类型 / 是否必填」这两个关键信息。
   *
   *   ★ 只有数据体单元才有字段 —— 其它层为 undefined。
   */
  fields?: FieldSig[];
  /**
   * ★★★ v29：**类内自引用** —— 「这个类的方法调了自己类的方法」。
   *
   *   ★ 场景：`PoolService#list` 调了 `PoolService#memberCounts` ——
   *     类去重后它们在**同一个框**里，
   *     画布上就看不到「它们之间有调用」了 ——
   *     自引用边会变成「自己连自己」，视觉上等于消失。
   *
   * ★★★ v31：**改为结构化** —— 前端要画「框内箭头」 ★★★
   *
   *   ★ 之前是 `['list() → memberCounts()']`（**字符串**）——
   *     前端只能把它当一行文字显示，**画不出箭头**：
   *     字符串里没有「起点方法」和「终点方法」是**哪两个槽位**的信息。
   *
   *   ★ 现在是 `{ from: 'list', to: 'memberCounts' }`（**结构化**）——
   *     前端能把它映射到方法列表的**具体行**，
   *     从而在类框内画「主线 + 折返箭头」。
   *
   *   ★ 语义：这是「类内部的协作」，不是「跨类的链路」。
   */
  selfRefs?: ClassSelfRef[];
}

/**
 * ★★★ v31：**类内自引用**（结构化） —— 「谁调了谁」。
 *
 * ★ 只有方法名（不带签名、不带 id）——
 *   因为它要跟类框里的**方法槽位**对得上，
 *   而槽位上显示的就是方法名。
 */
export interface ClassSelfRef {
  /** 调用方方法名（框内的起点行） */
  from: string;
  /** 被调用方方法名（框内的终点行） */
  to: string;
}

/**
 * ★★★ v32：**UML 关系类型** —— 六种标准类关系。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 对照 uml.md 的关系表
 * ══════════════════════════════════════════════════════════════
 *
 *   | UML 关系      | kind           | 线型 | 箭头       |
 *   |---------------|----------------|------|------------|
 *   | 继承（泛化）  | `extends`      | 实线 | 空心三角   |
 *   | 实现          | `implements`   | 虚线 | 空心三角   |
 *   | 组合          | `composition`  | 实线 | 实心菱形   |
 *   | 聚合          | `aggregation`  | 实线 | 空心菱形   |
 *   | 关联          | `association`  | 实线 | 普通箭头   |
 *   | 依赖          | `code`         | 虚线 | 普通箭头   |
 *
 * ★ 另有两种**非 UML 类关系**（保留原有语义）：
 *   · `table` —— 代码单元 ↔ 数据表（数据流，不是类关系）
 *   · `http`  —— HTTP 调用（跨进程，不是类关系）
 */
export type RelationEdgeKind =
  | 'code'
  | 'table'
  | 'http'
  | 'extends'
  | 'implements'
  | 'composition'
  | 'aggregation'
  | 'association';

/** 一条关联边。 */
export interface RelationEdge {
  from: string;
  to: string;
  /** 边类型 —— UML 关系（见 `RelationEdgeKind`） */
  kind: RelationEdgeKind;
  /** 边的依据 */
  via?: string;
  /** ★ 相对于中心的方向 */
  direction: 'out' | 'in';
  /**
   * ★★★ v9：**方法级**的边 —— 「A.foo() 调了 B.bar()」。
   *
   *   ★ 用途：
   *     功能层 → 基础层的连线标上**具体调了哪个方法**，
   *     用户才能回答「这个 Service 方法到底查了哪张表」。
   *
   *   ★ 只在**方法级边**上出现；文件级边没有这个字段。
   */
  method?: {
    /** 起点的方法名 */
    from: string;
    /** 终点的方法名 */
    to: string;
  };
}

/** 关联视图 —— 选中一个点之后的完整上下文。 */
export interface RelationView {
  /** 中心节点 */
  center: RelationNode;
  /** 全部可达节点（按 depth 升序，同层按 label 排序） */
  nodes: RelationNode[];
  /** 全部边 */
  edges: RelationEdge[];
  /** ★ 分组 —— 按层归拢，方便 UI 直接渲染成一列一列 */
  groups: {
    layer?: Layer;
    label: string;
    nodes: RelationNode[];
  }[];
  /** 涉及的表（表节点） */
  tables: RelationNode[];
  /** ★ 涉及的入口（能顺着链路走到的入口） */
  entries: RelationNode[];
  /**
   * ★★★ v10：**横切挂载点** —— 「数据体 / 工具挂在链路的哪一段」。
   *
   *   ★ 与 `groups` 的区别：
   *     groups  按**层**归拢（入口 / 功能 / 基础 / 数据体 / 支撑）
   *     mounts 按**位置**归拢（挂在谁身上 / 在谁和谁之间流动）
   *
   *   ★ 画布要用 `mounts` 做「主干 + 挂载」布局。
   */
  mounts?: RelationMount[];
  /** 高扇入或超大链路触发预算截断时的提示信息 */
  truncated?: { shownNodes: number; reason: string };
  /** 命中当前节点的关联业务链路摘要（用于主链路聚焦与影响面展开切换） */
  relatedChains?: RelatedChainSummary[];
}

export type RelationScope = 'core' | 'impact';

export interface RelatedChainSummary {
  id: string;
  entryId: string;
  label: string;
  moduleId?: string;
  core?: boolean;
}

/**
 * ★★★ v10：关系视图里的挂载点。
 */
export interface RelationMount {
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
  via: string;
  /**
   * ★★★ v12：上游那个**用到这个数据体的方法**。
   *
   *   ★ 用途：
   *     用户的原话是「入口层的方法比如 create(DTO) 中还要显示对应 DTO 是什么，
   *     然后一条线路在画布中链接对应的 DTO 的 UNIT 对象」。
   *
   *     所以这条线要能回答「**哪个方法**把这个数据体带进来的」——
   *     光有「Service → DTO → Mapper」的位置线不够，
   *     得标出是 `chat(AgentChatRequest)` 这个方法。
   *
   *   ★ 只在能确定时才有 —— 匹配不上就不给，宁缺毋滥。
   */
  fromMethod?: string;
  /**
   * ★★★ v12：下游那个**消费这个数据体的方法**。
   *
   *   ★ 例如 `list() → AgentConversationPO` 这条转换/查询边。
   */
  toMethod?: string;
  /**
   * ★★★ v12：宿主里**用到了这个支撑对象的方法**。
   *
   *   ★ 支撑层的判据和数据体不同：
   *     数据体 —— 看参数类型
   *     支撑层 —— 看方法体里的调用
   */
  hostMethod?: string;
}

/** 关联视图的构建参数。 */
export interface BuildRelationsOptions {
  units: CodeUnit[];
  links: Link[];
  entries: Entry[];
  /**
   * ★★★ v16：**全局方法级边** —— 「方法 A 调了方法 B」。
   *
   * ★ 用途：**方法级中心**视图。
   *   中心 id 带 `#`（`<unitId>#<method>`）时走方法级 BFS ——
   *   只有真正被调到的方法才在链路上（类级 BFS 会把
   *   「只被注入、没被调」的依赖也拉进来）。
   */
  methodEdges?: MethodEdge[];
  /**
   * ★ 链路 —— 用来把单元映射回入口。
   *
   * ★ v5：额外带方法维度 —— 链路上每个节点代表哪个方法。
   */
  chains?: {
    id: string;
    entryId: string;
    layers: {
      unitId: string;
      layer: Layer;
      method?: MethodRef;
      siblings?: MethodRef[];
    }[];
    /** ★ 入口方法 */
    entryMethod?: MethodRef;
    /**
     * ★★★ v9：这条链路上的**方法级边**。
     *
     *   ★ 用途：给「功能层 → 基础层」的连线标上具体方法 ——
     *     `NewsService.notices()` → `NoticeMapper.selectByUserAndSymbol()`。
     */
    methodEdges?: { from: string; to: string; via?: string; confidence?: number }[];
    /**
     * ★★★ v10：**横切挂载点** —— 「数据体 / 工具挂在链路的哪一段」。
     *
     *   ★ 用途：画布把数据体画在两个节点**之间**，
     *     把工具画在节点**旁边** —— 而不是塞进「数据体层」这一列。
     */
    mounts?: {
      unitId: string;
      domain: 'data' | 'support';
      host?: string;
      from?: string;
      to?: string;
      kind?: string;
      via: string;
      confidence?: number;
    }[];
  }[];
  /** 表快照（给表节点补列数） */
  tables?: { key: string; columns?: unknown[] }[];
  /**
   * ★★★ v12：展开**几跳** —— 默认 2（中心 + 直接邻居 + 邻居的邻居）
   *
   *   ★ 已**降级**为内部参数 —— 用户不再直接控制跳数，
   *     改用 `density`（信息密度）。
   */
  depth?: number;
  /**
   * ★★★ v12：信息密度 —— 用户真正控制的旋钮。
   *
   * ══════════════════════════════════════════════════════════════
   * 为什么要有密度
   * ══════════════════════════════════════════════════════════════
   *
   *   上一版把「1/2/3 跳」当成主控，但实测发现：
   *
   *     · 中心在功能层/基础层时，**主干三层无条件全展开**
   *       —— depth=1 和 depth=2 的主干形状完全一样
   *     · depth 实际只控制**外围邻居**（别的 Service、表）
   *
   *   所以「1 跳 / 2 跳 / 3 跳」这个隐喻已经名不副实 ——
   *   用户看主干永远全量，却以为跳数在控制它。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 密度的语义：**按信息类别门控**，而不是按图的远近
   * ══════════════════════════════════════════════════════════════
   *
   *   旧实现按跳数切会产生一个可观察的裂缝：
   *   depth=1 时 `AgentConversationPO` 已经作为节点出现，
   *   却没有连线 —— **节点出现了、线没出现**。
   *
   *   密度按类别切，节点和线**成对**出现/消失：
   *
   *     compact  精简 —— 只画主干三层 + 方法签名
   *                      （数据体、支撑层整体不出现）
   *     standard 标准 —— 主干三层 + 数据体 + 数据流转线
   *                      （支撑层不出现）
   *     full     完整 —— 主干三层 + 数据体 + 支撑层 + 全部挂载线
   *
   * ★ 底线：**主干三层任何密度都不减** —— 那是「链路完整性」，
   *   密度只管外围信息。
   */
  density?: RelationDensity;

  /**
   * ★★★ v16.2：**显示层级（detail）** —— 「显示多少细节」。
   *
   * ★ 与 `density` 的关系：
   *   `detail` 是**新的一轴**，直接给就用；
   *   没给就按 `detailFromLegacy(density, granularity)` 推导 ——
   *   保证老调用方（只传 density）的行为不变。
   *
   * ★ 四档：chain 纯链路 / flow 数据流 / class 类级 / full 完整
   */
  detail?: RelationDetail;

  /**
   * ★★★ v29：**显示开关（位掩码）** —— 「显示什么」的**自由组合**。
   *
   * ★ 与 `detail` 的关系：
   *   · `detail` —— 旧的**五档快捷方式**（向后兼容）
   *   · `flags` —— 新的**自由组合**（用户在 rc-toolbar 里逐项勾选）
   *
   * ★ 两者都给了 → `flags` 优先。
   *   都没给 → 按 `density` + `granularity` 推导。
   */
  flags?: DetailFlags;

  /**
   * ★★★ v16：**粒度（granularity）** —— 「看清到哪一层」。
   *
   * ★ method 方法级 / class 类级 / mixed 混合
   */
  granularity?: RelationGranularity;

  /**
   * ★★★ v16：**旁挂依赖** —— 「只被注入、这个方法没调的依赖」。
   *
   * ★ 默认**关闭** —— 严格的方法级视图里它们不属于任何方法。
   *   打开后才出现（UI 画成淡色虚线框，标成 `injected`）。
   */
  showInjected?: boolean;
  /** 关联范围：core = 聚焦核心主链路（默认）；impact = 展开全部跨模块关联链路 */
  scope?: RelationScope;
}

/**
 * ★★★ v12：信息密度。
 *
 *   ★ 不是「跳数」的别名 —— 是**信息类别**的门控开关。
 */
export type RelationDensity = 'compact' | 'standard' | 'full';

/** ★ 密度 → 内部 BFS 跳数（只影响外围邻居的展开半径）。 */
const DENSITY_DEPTH: Record<RelationDensity, number> = {
  compact: 2,
  standard: 2,
  full: 3,
};

/**
 * ★★★ v16：**方法级视图的跳数预算** —— 固定 4 跳。
 *
 *   ★ 为什么要有独立的预算（而不是沿用 `DENSITY_DEPTH`）：
 *
 *     文件级 BFS **按单元折叠** —— 一个类只占一个框，
 *     2 跳就已经把「这个类调用了谁」说清了。
 *
 *     方法级 BFS **一个方法一个框** —— 一跳就是**一个方法**。
 *     入口 → 功能 → 功能（同类私有方法）→ 基础，已经是 3 跳：
 *
 *       PoolController#list               (0)
 *         → PoolService#list              (1)
 *           → PoolService#memberCounts     (2)   ← 同类的另一跳
 *             → PoolMemberMapper#selectMemberCounts (3)
 *
 *   ★ 用 2 跳会把**最关键的那一跳**（到 Mapper）切掉 ——
 *     「这个接口最终查了哪个 Mapper 方法」就答不出来了。
 *
 *   ★ 方法级 BFS 精度高得多（不会把「只注入没调用」的依赖拉进来），
 *     所以给更深的预算不会带来噪声 —— 只会有更完整的链路。
 */
const METHOD_VIEW_DEPTH = 4;

/**
 * ★★★ v16.2：`DENSITY_SHOWS` 已删除 —— 由 `DETAIL_RULES` 取代。
 *
 *   ★ 之前密度这一轴同时管「数据体 / 支撑层 / 方法级边」三件事，
 *     想要「类框 + 数据体 + 方法边」这种组合就做不到 ——
 *     组合是**乘积**的，档位是**加法**的。
 *
 *   ★ 现在 `DETAIL_RULES` 直接枚举所有组合。
 */

/**
 * ★★ 分层标签 —— 层的显示名（内核侧，与 Web 端保持一致）。
 */
export const RELATION_LAYER_LABEL: Record<Layer, string> = {
  entry: '入口层',
  function: '功能层',
  foundation: '基础层',
};

/**
 * ★★★ 构建关联视图。
 *
 *   中心的种类由 id 前缀判定：
 *     `entry:` → 入口节点
 *     `table:` → 表节点
 *     其它     → 单元节点
 */
export function buildRelations(
  centerId: string,
  options: BuildRelationsOptions,
): RelationView | null {
  const { units, links, entries, chains = [], tables = [] } = options;
  // ★ v12：密度是主控 —— 跳数退化为密度的一个内部实现细节
  const density: RelationDensity = options.density ?? 'standard';
  const scope: RelationScope = options.scope ?? 'core';
  const maxDepth = options.depth ?? DENSITY_DEPTH[density];
  // ★★★ v16.2：显示层级 —— 新的一轴，直接给就用；没给按老密度推导
  const granularity: RelationGranularity = options.granularity ?? 'mixed';
  const detail: RelationDetail =
    options.detail ?? detailFromLegacy(density, granularity);
  // ★★★ v29：**显示开关组** —— `flags` 优先于 `detail` 档位。
  //
  //   ★ `flags` 是位掩码解析出来的自由组合，
  //     `detail` 是旧的五档快捷方式。
  //   ★ 都没给 → 按 density + granularity 推导（老行为不变）。
  const shows: DetailFlags = options.flags
    ? options.flags
    : {
        nodeKind: DETAIL_RULES[detail].nodeKind,
        data: DETAIL_RULES[detail].data,
        support: DETAIL_RULES[detail].support,
        methodEdges: DETAIL_RULES[detail].methodEdges,
        helper: DETAIL_RULES[detail].helper,
        fields: DETAIL_RULES[detail].fields,
        mergeClasses: DETAIL_RULES[detail].mergeClasses,
      };

  const unitById = new Map(units.map((u) => [u.id, u]));
  const entryById = new Map(entries.map((e) => [e.id, e]));
  const tableByKey = new Map(tables.map((t) => [t.key, t]));

  // ★★★ v27：**承载单元 → 它实现的路由串** ★★★
  //
  //   ★ 入口框被去掉后，路由信息要落在承载单元的副标题上 ——
  //     否则用户就看不到「这个类对外暴露了哪些接口」。
  const entriesOfOwner = new Map<string, string[]>();
  for (const e of entries) {
    if (!e.ownerUnitId) continue;
    const arr = entriesOfOwner.get(e.ownerUnitId) ?? [];
    arr.push(e.label);
    entriesOfOwner.set(e.ownerUnitId, arr);
  }

  // ── 单元 → 它出现在哪些链路上 ──
  const chainsOfUnit = new Map<string, string[]>();
  for (const chain of chains) {
    for (const node of chain.layers) {
      const arr = chainsOfUnit.get(node.unitId) ?? [];
      if (!arr.includes(chain.id)) arr.push(chain.id);
      chainsOfUnit.set(node.unitId, arr);
    }
  }

  // ── 链路 → 入口 ──
  const entryOfChain = new Map<string, string>();
  for (const chain of chains) entryOfChain.set(chain.id, chain.entryId);

  // ══════════════════════════════════════════════════════════
  // ★★★ v5：方法索引 —— 「这个单元在链路上代表哪个方法」
  // ══════════════════════════════════════════════════════════
  //
  //   key = `<chainId>:<unitId>` —— 因为同一个单元在不同链路里
  //   可能代表不同方法（`AuthService.login` vs `AuthService.logout`）。
  const methodOfChainUnit = new Map<string, { method?: MethodRef; siblings?: MethodRef[] }>();
  for (const chain of chains) {
    for (const node of chain.layers) {
      if (!node.method && !node.siblings?.length) continue;
      methodOfChainUnit.set(`${chain.id}:${node.unitId}`, {
        method: node.method,
        siblings: node.siblings,
      });
    }
  }

  /**
   * ★ 取某个单元在某条链路上的方法信息。
   *   找不到就退回「任意一条链路」上的（只有一个链路时没区别）。
   */
  const methodInfoOf = (
    unitId: string,
    chainIds: string[] | undefined,
  ): { method?: MethodRef; siblings?: MethodRef[] } | undefined => {
    if (chainIds?.length) {
      for (const cid of chainIds) {
        const hit = methodOfChainUnit.get(`${cid}:${unitId}`);
        if (hit) return hit;
      }
    }
    // ★ 兜底 —— 扫一遍（单元少时无所谓，多了会慢，但只在兜底路径触发）
    for (const [key, val] of methodOfChainUnit) {
      if (key.endsWith(`:${unitId}`)) return val;
    }
    return undefined;
  };

  // ══════════════════════════════════════════════════════════
  // 中心节点
  // ══════════════════════════════════════════════════════════
  // ★ 表名集合 —— 从关系层的表边里取。
  //   没有 tbls 快照时（表结构没同步），只要关系层有指向这张表的边，
  //   它就是「真实存在的表」，中心节点照样能解析出来。
  const tableKeysFromLinks = new Set<string>();
  for (const link of links) {
    if (link.kind !== 'table') continue;
    if (link.tableKey) tableKeysFromLinks.add(link.tableKey);
    else {
      const k = tableKeyOf(link.to);
      if (k) tableKeysFromLinks.add(k);
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v22：**支撑层方法中心** —— 只显示它自己和它的类
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 用户原话：
  //     「当前先去掉关联，我要先做好分类的基础，
  //       支撑层先和另外三种同步」
  //
  //   ★ 为什么支撑层的方法中心**不走通用方法级 BFS**：
  //
  //     通用方法级视图（`buildMethodView`）是**链路视图** ——
  //     它回答「这个方法走了哪条路」，会拉出上下游的类。
  //
  //     ★ 但支撑层是**横切**的：
  //       `UserContext.requireUserId` 被 13 个 controller 方法调用，
  //       选它一次就把 13 个类全拉进来 —— 噪声压倒信息。
  //
  //     ★ 语义上也不对：
  //       「谁用了这个工具」是**归属关系**，不是这个方法自己的定义。
  //       就像数据体 —— 选它问的是「它长什么样」，
  //       不是「谁引用了我」。
  //
  //   ★ 所以支撑层的方法中心 = **一个框**：
  //     · 框的标题 = 类名
  //     · 框的内容 = 选中方法（高亮）+ 同类的其它方法（灰显）
  //     · 没有边、没有邻居、没有层组
  //
  //   ★ 与**类中心**的关系（v22）：
  //     · 选类   → 框里列这个类的**全部**方法（第一个 active）
  //     · 选方法 → 框里**这个方法 active** + 其它方法灰显
  //     两者是同一个框，只是「谁被点亮」不同 —— 和入口/功能/基础层同构。
  if (centerId.includes('#')) {
    // ★ 先解析出「这是哪个单元的哪个方法」
    const sep = centerId.indexOf('#');
    const supportUnit = unitById.get(centerId.slice(0, sep));
    // ★ 支撑层 = category='support' 且不占层（`isCrossCut`）
    if (supportUnit && isCrossCut(supportUnit.role)) {
      const methodName = centerId.slice(sep + 1);
      // ★ 方法列表 —— 去掉 getter/setter（它们是字段的包装，没有信息量）
      const businessMethods = (supportUnit.methods ?? []).filter(
        (m) => !isAccessorMethod(m),
      );
      // ★ 找到选中的那个方法 —— 找不到就退回「第一个方法」
      const activeMethod =
        businessMethods.find((m) => m.name === methodName) ?? businessMethods[0];
      const siblings = activeMethod
        ? businessMethods.filter((m) => m.name !== activeMethod.name)
        : [];

      const soloCenter: RelationNode = {
        id: centerId,
        kind: 'unit',
        label: displayName(supportUnit),
        file: supportUnit.file,
        layer: supportUnit.role.layer,
        role: supportUnit.role,
        depth: 0,
        chainIds: chainsOfUnit.get(supportUnit.id),
        // ★ 副标题 = 文件路径
        sub: supportUnit.file,
        fields: shows.fields ? optionalFieldsOf(supportUnit) : undefined,
        // ★ 选中方法 = 高亮的那个
        method: activeMethod ? methodRefOf(supportUnit, activeMethod) : undefined,
        // ★ 同类的其它方法 —— 灰显占位
        siblings: siblings.length
          ? siblings.map((m) => methodRefOf(supportUnit, m))
          : undefined,
      };

      return {
        center: soloCenter,
        nodes: [soloCenter],
        edges: [],
        // ★ 没有分组 —— 只有一个框，分组没意义
        groups: [],
        tables: [],
        entries: [],
        mounts: undefined,
      };
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v16/v16.2：方法级中心 —— 「以某个方法为中心看链路」
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 中心 id 带 `#`（`<unitId>#<method>`）→ 走方法级视图。
  //
  //   ★★★ 为什么方法级要有**独立**的一套 BFS ★★★
  //
  //     类级 BFS 走**文件级引用边**（`Link`）：
  //       Controller → Service → Mapper → Converter → （注入但没调的其他 Mapper）
  //
  //     ★ 结果：选 `PoolService#list`，画布上会冒出
  //       `PoolOperationMapper`（只被注入、list() 从没调过）——
  //       噪声压倒信息。
  //
  //     方法级 BFS 走**方法级调用边**（`MethodEdge`）：
  //       list() → memberCounts() → selectMemberCounts()
  //
  //     ★ 只有真正被调到的方法才在链路上。
  //
  //   ★ 方法级还额外做**语义屏障**（`methodPath.ts`）：
  //     共享横切设施（`UserContext`）只进不出 ——
  //     否则「谁调用了 requireUserId」会把 13 个 controller 方法都拉进来。
  if (centerId.includes('#')) {
    // ★★★ v23：**方法级 BFS 需要方法级边** —— 没有就降级类级 ★★★
    //
    //   ★ 为什么必须在这里闸门（而不是让 buildMethodView 自己判断）：
    //
    //     没有方法级边时，`buildMethodPath` 会返回**只有一个中心节点**的图 ——
    //     一个「孤零零的方法框」，既没有链路，也没有降级。
    //
    //     ★ 用户看到的会是「点了一个方法，什么都没出来」——
    //       这比降级成类级视图**更糟**（类级至少还有引用关系）。
    //
    //   ★ 触发场景（真实存在）：
    //     · 扫描没产出方法级边（老数据 / 只扫了文件级引用）
    //     · 调用方没传 `methodEdges`
    //
    //   ★ 于是：**方法级边为空 → 走类级 BFS**（文件级引用边），
    //     行为和 v15 之前完全一致 —— 平滑降级，不 404、不空图。
    const methodEdges = options.methodEdges ?? [];
    const canUseMethodView = methodEdges.length > 0;

    const methodView = canUseMethodView
      ? buildMethodView({
          centerMethodId: centerId,
          units,
          methodEdges,
          entries,
          density,
          showInjected: options.showInjected ?? false,
          unitById,
          chainsOfUnit,
          // ★★★ v16：方法级 BFS 有**自己的**跳数预算 ★★★
          //
          //   ★ 为什么不能沿用文件级的 `maxDepth`（density=standard → 2）：
          //     文件级 BFS 的 2 跳之所以够用，是因为它**按单元折叠** ——
          //     一个类只占一个框，第二跳就已经把「这个类调用了谁」说清了。
          //
          //   ★ 方法级 BFS **一个方法一个框** —— 一跳就是**一个方法**。
          //     典型的入口 → 功能 → 功能（同类私有方法）→ 基础，
          //     已经是 **3 跳**：
          //
          //       PoolController#list          (0)
          //         → PoolService#list         (1)
          //           → PoolService#memberCounts (2)   ← 同类的另一跳
          //             → PoolMemberMapper#selectMemberCounts (3)
          //
          //     ★ 用 2 跳会把**最关键的那一跳**（到 Mapper）切掉 ——
          //       「这个接口最终查了哪个 Mapper 方法」就答不出来了。
          //
          //   ★ 方法级 BFS 精度高得多（不会把「只注入没调用」的依赖拉进来），
          //     所以给更深的预算不会带来噪声 —— 只会有更完整的链路。
          maxDepth: Math.max(maxDepth, METHOD_VIEW_DEPTH),
          granularity,
          detail,
          flags: shows,
        })
      : undefined;
    if (methodView) {
      const parsedCenter = parseMethodId(centerId);
      const centerUid = parsedCenter?.unitId;
      const centerU = centerUid ? unitById.get(centerUid) : undefined;
      const hasUnitRelations =
        centerU?.role.layer === 'foundation' &&
        Boolean(centerUid) &&
        ((chainsOfUnit.get(centerUid!)?.length ?? 0) > 0 ||
          links.some((l) => l.from === centerUid || l.to === centerUid));
      // 基础层方法若在 methodEdges 中完全孤立（仅中心 1 个节点），但类级 links / chains 存在上游调用，
      // 则回退到类级 BFS + 链路补全，确保点击基础层方法也能看到「入口 → 功能 → 基础」上游链路；
      // 当用户显式切换为 scope === 'impact' 时，也进入类级全量关联展开以查看跨模块影响面。
      if (
        (methodView.nodes.length > 1 || !hasUnitRelations) &&
        !(scope === 'impact' && centerU?.role.layer === 'foundation')
      ) {
        if (centerU?.role.layer === 'foundation' && centerUid) {
          const matching = chains.filter((c) => c.layers.some((n) => n.unitId === centerUid));
          if (matching.length > 1) {
            const visibleChainSet = new Set(
              methodView.nodes.flatMap((n) => n.chainIds ?? []),
            );
            methodView.relatedChains = matching.map((c) => {
              const entry = entryById.get(c.entryId);
              const owner = entry?.ownerUnitId ? unitById.get(entry.ownerUnitId) : undefined;
              return {
                id: c.id,
                entryId: c.entryId,
                label: entry?.label ?? c.id,
                moduleId: owner?.moduleId,
                core: visibleChainSet.has(c.id),
              };
            });
          }
        }
        return methodView;
      }
    }
    // ★ 方法级解析不出来（或完全孤立但存在类级关联）→ 退回类级（下面继续走）
    //   （方法名不存在 / 单元不存在 —— 降级成类级中心，不 404）
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v18：入口中心 —— **链路缺失时**走方法级兜底
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题（用户原话）：
  //     「当前我选中一个 controller 的一个方法，
  //       会显示这个 controller 所有方法关联的 service」
  //
  //   ★ 根因在 **Web 层**（已在 `CombinedView.selectNode` 修好）：
  //     选中方法项时传的是**单元 id**（不带 `#`），
  //     内核据此判定「类级中心」→ 走**类级 BFS**（文件级引用边）——
  //     而一个 Controller 的引用边是**整个类**的引用边，
  //     于是同 Controller 其它方法所调用的 service 全冒出来了。
  //
  //   ★ 入口中心（`entry:<id>`）**没有**这个问题：
  //     它走**链路**（`chains`）展开，而链路是**按接口**建的 ——
  //     一个 Controller 的每个接口各有各的链路，天然不串。
  //
  //   ★ 而且 v8 的「入口框与 Controller 框合并」是既定 UX：
  //     切换接口时节点集合不变、只换高亮的方法 —— 必须保留。
  //
  //   ★ 所以这里只做**兜底**：
  //     当 `chains` 为空（老数据 / 扫描没产出链路）时，
  //     入口中心会退化成「孤零零一个框」——
  //     此时用 `ownerUnitId` + `handler` 走方法级，至少能出一条链路。
  if (centerId.startsWith('entry:')) {
    const entryId = centerId.slice('entry:'.length);
    const entry = entryById.get(entryId);
    // ★ 只有在**没有链路**时才走方法级兜底 ——
    //   有链路时 v8 的合并视图更好（保留 Controller 全部方法 + 高亮切换）。
    const hasChain = chains.some((c) => c.entryId === entryId);
    const methodEdges = options.methodEdges ?? [];
    // ★★★ v23：没有方法级边 → 方法级兜底走不通（只会得到孤零零一个框）
    //   → 让它落回下面的类级 / 链路逻辑。
    if (!hasChain && entry?.ownerUnitId && entry.handler && methodEdges.length > 0) {
      const handlerMethodId = `${entry.ownerUnitId}#${entry.handler}`;
      const methodView = buildMethodView({
        centerMethodId: handlerMethodId,
        units,
        methodEdges,
        entries,
        density,
        showInjected: options.showInjected ?? false,
        unitById,
        chainsOfUnit,
        // ★ 同上 —— 方法级 BFS 有自己的跳数预算
          maxDepth: Math.max(maxDepth, METHOD_VIEW_DEPTH),
          granularity,
          detail,
          flags: shows,
          // ★ 入口中心 —— 中心框是**入口框**，handler 方法降为 depth 1
          entryCenter: {
          entryId: entry.id,
          label: entry.label,
          path: entry.path,
          ownerUnitId: entry.ownerUnitId,
          handler: entry.handler,
        },
      });
      if (methodView) return methodView;
      // ★ 方法级解析不出来 → 退回类级（下面继续走）
    }
  }

  // ★★★ v24：**方法 id 降级** —— 剥掉 `#方法名` ★★★
  //
  //   ★ 场景：`centerId` 带 `#`（方法中心），
  //     但方法级解析失败（方法名不存在 / 单元不存在 / 没有 methodEdges）——
  //     此时应该**降级成类级中心**，而不是 404。
  //
  //   ★ v16 测试断言：
  //     `buildRelations('p:java:com.x.PoolController#noSuchMethod')`
  //       → 不为 null，且 `center.id === 'p:java:com.x.PoolController'`
  //
  //   ★ 之前这里直接拿带 `#` 的 id 去查 `unitById` ——
  //     查不到 → `resolveCenter` 返回 null → 整个视图 404 ❌
  const classCenterId = centerId.includes('#')
    ? (parseMethodId(centerId)?.unitId ?? centerId)
    : centerId;

  const center = resolveCenter(classCenterId, {
    unitById,
    entryById,
    tableByKey,
    chainsOfUnit,
    entryOfChain,
    entries,
    tableKeysFromLinks,
    methodInfoOf,
  });
  if (!center) return null;

  // ═══════════════════════════════════════════════════════════════════════
  // ★★★ v21：**数据体 / 支撑层中心** —— 只显示它自己
  // ═══════════════════════════════════════════════════════════════════════
  //
  //   ★ 用户原话（数据体）：
  //     「我选中某个数据体，还显示数据体关联的别的层级，
  //       先去掉，只显示对应数据体的类和对应类有的字段就好」
  //
  //   ★ 用户原话（支撑层）：
  //     「当前支撑层，选中某个也会显示一堆关联的类，
  //       去掉这里关联的东西，和入口工程、基础层同步」
  //
  //   ★ 问题（实测）：
  //     选 `AgentChatRequest` → 画布上冒出 **21 个节点 / 5 个层组**：
  //       入口层 1 / 功能层 1 / 基础层 7 / 数据体层 6 / 支撑层 5
  //
  //     ★ 这些「别的层级」回答的是「谁用了我」——
  //       而用户选一个数据体，问的是「**它长什么样**」。
  //
  //   ★ 为什么这两层要**特殊对待**：
  //     其它层选一个类，看它的上下游是有意义的
  //     （Service 被谁调、调了谁 —— 那就是它的「职责」）。
  //     但数据体和支撑层都是**被动/横切**的 ——
  //     · 数据体：没有行为，只有形状（字段）
  //     · 支撑层：工具 / 配置，它的「上下游」是它的**使用现场**，
  //       而不是它自己的定义
  //     「谁用了它」是**归属关系**，不是它自己的属性。
  //
  //   ★ 所以这两层中心 = **一个框**：
  //     · 框的标题   = 类名
  //     · 框的内容   = 数据体→字段列表 / 支撑层→方法列表
  //     · 没有边、没有邻居、没有层组
  //
  //   ★ 字段比 getter/setter 有用得多：
  //     `AgentChatRequest` 有 3 个字段、6 个 getter/setter。
  //     字段带**类型**和**是否必填** —— getter/setter 一点信息都没有。
  const centerUnit = unitById.get(center.id);
  // ★ 数据体 —— category='data'
  const isDataCenter = centerUnit?.role.category === 'data' && center.kind === 'unit';
  // ★ 支撑层 —— `isCrossCut` = category='support' 且不占层
  const isSupportCenter = !!centerUnit && isCrossCut(centerUnit.role) && center.kind === 'unit';

  if ((isDataCenter || isSupportCenter) && centerUnit) {
    // ★ 方法列表 —— 去掉 getter/setter（它们是字段的包装，没有信息量）
    const businessMethods = (centerUnit.methods ?? []).filter((m) => !isAccessorMethod(m));

    const soloCenter: RelationNode = {
      ...center,
      // ★ 副标题 = 文件路径
      sub: centerUnit.file,
      // ★ 字段 —— 数据体的框显示的是它（支撑层支持从 deps 投影）
      //
      // ★★★ v29：受「字段」开关控制 —— 关掉就不下发字段。
      fields: shows.fields ? unitFieldsOf(centerUnit) : undefined,
      // ★ 方法只留「有业务含义的」
      method: businessMethods.length
        ? methodRefOf(centerUnit, businessMethods[0]!)
        : undefined,
      siblings: businessMethods.length
        ? businessMethods.slice(1).map((m) => methodRefOf(centerUnit, m))
        : undefined,
    };

    return {
      center: soloCenter,
      nodes: [soloCenter],
      edges: [],
      // ★ 没有分组 —— 只有一个框，分组没意义
      groups: [],
      tables: [],
      entries: [],
      mounts: undefined,
    };
  }

  // ══════════════════════════════════════════════════════════
  // BFS —— 按「跳数」展开邻域
  // ══════════════════════════════════════════════════════════
  const nodes = new Map<string, RelationNode>([[center.id, center]]);
  const edges: RelationEdge[] = [];
  const edgeKeys = new Set<string>();

  // ══════════════════════════════════════════════════════════
  // ★★★★ v28：**中心所在链路上的单元**集合
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 用途：BFS 判断「这个横切单元（数据体 / 支撑层）要不要进视图」。
  //
  //   ★ 判据：只有**这条链路上的**主干节点引用的横切单元才进来。
  //     理由：
  //       · `PoolService` 用 `PoolPO` → 在链路上 → 显示 ✅
  //       · `AuthController` 用 `LoginRequest` → 不在这条链路上 → 不显示 ✅
  //
  //   ★ 不这么做的话，类级 BFS 会 wander 到别的分支，
  //     拖进来几十个跟当前链路无关的 DTO ❌
  const chainUnitIds = new Set<string>();
  for (const chainId of chainsOfUnit.get(center.id) ?? []) {
    const chain = chains.find((c) => c.id === chainId);
    if (!chain) continue;
    for (const node of chain.layers ?? []) chainUnitIds.add(node.unitId);
  }
  // ★ 中心自己永远算「在链路上」
  chainUnitIds.add(center.id);

  /** 队列 —— { id, depth } */
  const MAX_RELATION_NODES = 40;
  const MAX_RELATION_CHAINS = 8;
  const isFoundationCenter = center.kind === 'unit' && center.layer === 'foundation';
  const clickedMethodName = centerId.includes('#') ? parseMethodId(centerId)?.name : undefined;

  // ★ 基础层汇聚点多链路分级：识别核心主链路（core）与跨模块关联链路（relatedChains）
  const foundationMatchingChains = isFoundationCenter
    ? chains.filter((c) => c.layers.some((n) => n.unitId === center.id))
    : [];
  let relatedChainsSummary: RelatedChainSummary[] | undefined;
  let allowedCoreChainIds: Set<string> | undefined;
  let allowedCoreUnitIds: Set<string> | undefined;

  if (isFoundationCenter && foundationMatchingChains.length > 1) {
    const centerStem = stemOfUnit(centerUnit);
    const scored = foundationMatchingChains.map((chain) => {
      const entry = entryById.get(chain.entryId);
      const entryOwner = entry?.ownerUnitId ? unitById.get(entry.ownerUnitId) : undefined;
      let score = 0;
      if (centerUnit?.moduleId && entryOwner?.moduleId === centerUnit.moduleId) {
        score += 100;
      }
      if (centerStem) {
        const hasMatchingStem =
          stemOfUnit(entryOwner) === centerStem ||
          chain.layers.some(
            (l) => l.unitId !== center.id && stemOfUnit(unitById.get(l.unitId)) === centerStem,
          );
        if (hasMatchingStem) score += 50;
      }
      if (clickedMethodName) {
        const methodMatch =
          entry?.handler === clickedMethodName ||
          chain.layers.some((l) => l.method?.name === clickedMethodName);
        if (methodMatch) score += 30;
      }
      return { chain, entry, entryOwner, score };
    });
    scored.sort((a, b) => b.score - a.score);
    const topScore = scored[0]?.score ?? 0;
    const withCore = scored.map((item, idx) => ({
      ...item,
      core: topScore > 0 ? item.score >= topScore : idx === 0,
    }));

    relatedChainsSummary = withCore.map((item) => ({
      id: item.chain.id,
      entryId: item.chain.entryId,
      label: item.entry?.label ?? item.chain.id,
      moduleId: item.entryOwner?.moduleId,
      core: item.core,
    }));

    if (scope === 'core' && withCore.some((x) => !x.core)) {
      allowedCoreChainIds = new Set(withCore.filter((x) => x.core).map((x) => x.chain.id));
      allowedCoreUnitIds = new Set<string>([center.id]);
      for (const item of withCore) {
        if (!item.core) continue;
        for (const l of item.chain.layers) allowedCoreUnitIds.add(l.unitId);
      }
    }
  }

  let truncatedReason: string | undefined;
  let frontier: { id: string; depth: number }[] = [{ id: center.id, depth: 0 }];

  /** 解析邻居 —— 三种形态统一处理 */
  const resolve = (id: string): RelationNode | null =>
    resolveNode(id, {
      unitById,
      entryById,
      tableByKey,
      chainsOfUnit,
      entryOfChain,
      methodInfoOf,
    });

  while (frontier.length) {
    const next: { id: string; depth: number }[] = [];
    for (const cur of frontier) {
      if (cur.depth >= maxDepth) continue;

      // ★★ 入口 / 表 是**终点**，不再往外扩 ——
      //   入口的「外面」是别的业务域，表的「外面」是数据库 ——
      //   顺着它们扩会把整个工程拖进来，噪声压倒信息。
      //   所以它们只作为**叶子**出现。
      //
      //   ★★ 但**中心节点例外**：
      //   用户选的就是这张表 / 这个入口 ——
      //   「选表 → 看用到它的入口/功能/基础整条链路」正是需求本身。
      //   中心不往外扩，就只剩一个孤零零的节点，什么也看不到。
      const isCenter = cur.id === center.id;
      if (!isCenter && (cur.id.startsWith('entry:') || cur.id.startsWith('table:'))) {
        continue;
      }

      // ★★★★ v28：**数据体 / 支撑层是叶子** ★★★★
      //
      //   ★ 为什么：
      //     数据体（PO/VO/DTO）和支撑层（工具/配置）是**横切**的 ——
      //     它们不属于链路的任何一段，只是「被链路上的某一环使用」。
      //
      //   ★ 旧行为：BFS 会**穿过**它们继续扩 ——
      //     `PoolController` → `PoolService` → `PoolConverter`(支撑层) → …
      //     于是「别的业务域的 DTO」也被拖进来：
      //     选 `PoolController` 却冒出 `LoginRequest` / `KlineVO` /
      //     `ScheduleTaskRequest` …… ❌
      //
      //   ★ 新行为：
      //     ① 数据体 / 支撑层**不作为 BFS 的中转站**（不再从它们往外扩）
      //     ② 它们**只作为叶子**进来 ——
      //        而且只有「被主干三层里的节点直接引用」时才进来
      //        （见下面的 `curIsTrunk` 判据）。
      //
      //   ★ 结果：画布上的数据体/支撑层 = **这条链路上真实在用的**那些，
      //     不再是「整个 package 里 import 过的都算」。
      if (!isCenter) {
        const curUnit = unitById.get(cur.id);
        if (curUnit && (curUnit.role.category === 'data' || isCrossCut(curUnit.role))) {
          continue;
        }
      }

      for (const link of links) {
        // ★ 边的两端必须有一端是当前节点。
        //   ★★ 比较前要**归一化表 id** ——
        //   关系层里表边的终点写的是 `db:<key>`，
        //   而中心节点是 `table:<key>` —— 不归一化就永远匹配不上，
        //   表中心会变成一个孤零零的节点。
        const linkFrom = normalizeTableId(link.from);
        const linkTo = normalizeTableId(link.to);

        let otherId: string;
        let direction: 'out' | 'in';
        if (linkFrom === cur.id) {
          otherId = linkTo;
          direction = 'out';
        } else if (linkTo === cur.id) {
          otherId = linkFrom;
          direction = 'in';
        } else {
          continue;
        }

        // ★ 基础层中心回退类级 BFS 时，上游节点（!isCenter）只沿纯上游（direction === 'in'）回溯，
        //   禁止在中途 Service 上顺着出边向下/旁路扩散出无关业务模块。
        if (isFoundationCenter && !isCenter && direction === 'out') {
          continue;
        }

        // ── 表边 ──
        //   表边的形态是「代码单元 ↔ table:<key>」，
        //   但有些扫描器写的是「代码单元 ↔ 表名」——
        //   两种都要归一到 `table:<key>` 形态。
        let neighborId = otherId;
        if (link.kind === 'table') {
          const tableKey = link.tableKey;
          if (!tableKey) continue;
          neighborId = `table:${tableKey}`;
        }

        const otherNode = resolve(neighborId);
        if (!otherNode) continue;

        // ★ scope === 'core' 时仅保留核心主链路上的上游节点
        if (
          allowedCoreUnitIds &&
          direction === 'in' &&
          !allowedCoreUnitIds.has(otherNode.id)
        ) {
          continue;
        }

        // ★★★★ v28：**数据体 / 支撑层只作为「主干节点的挂载」进来** ★★★★
        //
        //   ★ 它们**不能**通过 BFS 扩散 ——
        //     同一个 package 里 import 过的 DTO 一大把，
        //     全拉进来画布就废了（选 PoolController 却冒出 LoginRequest）。
        //
        //   ★ 但**直接被主干节点引用**的要留 ——
        //     `PoolService` 用了 `PoolPO` —— 那是这条链路上真实的数据载体，
        //     不显示就丢了「数据在层间流动」这条信息。
        //
        //   ★ 判据：**引用方**（cur）必须在**中心所在的链路**上。
        //     若 cur 只是 BFS  wander 到的别的分支 → 不进。
        //     若 cur 是别的数据体/支撑层 → 不进（避免连锁扩散）。
        const otherUnit = unitById.get(otherNode.id);
        // ★ 测试类不混入生产调用链（除非用户显式点击了该测试类本身）
        if (otherUnit && otherNode.id !== center.id && isTestUnit(otherUnit)) {
          continue;
        }
        // ★ 基础层中心的上游链路不展开共用 Service 的全部旁路 DTO / 支撑工具
        if (
          isFoundationCenter &&
          !isCenter &&
          otherUnit &&
          (otherUnit.role.category === 'data' || isCrossCut(otherUnit.role))
        ) {
          continue;
        }
        if (
          otherUnit &&
          otherNode.id !== center.id &&
          (otherUnit.role.category === 'data' || isCrossCut(otherUnit.role))
        ) {
          const curUnit = unitById.get(cur.id);
          const curIsTrunk =
            !!curUnit && !!curUnit.role.layer && curUnit.role.layer !== undefined;
          // ★ v28：**必须在这条链路上** ——
          //   BFS 会 wander 到别的分支（比如 `AuthController`），
          //   而它引用的一堆 DTO（`LoginRequest` / `CreateRoleRequest` …）
          //   跟当前链路**毫无关系** ——
          //   全拉进来画布就废了 ❌
          const curOnChain = chainUnitIds.has(cur.id);
          if (!curIsTrunk || !curOnChain) {
            // ★ 无关分支 —— 只记边，不加节点
            const edgeFrom = direction === 'in' ? neighborId : cur.id;
            const edgeTo = direction === 'in' ? cur.id : neighborId;
            const edgeKey = `${edgeFrom}->${edgeTo}`;
            if (!edgeKeys.has(edgeKey)) {
              edgeKeys.add(edgeKey);
              edges.push({
                from: edgeFrom,
                to: edgeTo,
                kind: link.kind === 'table' ? 'table' : link.kind === 'http' ? 'http' : 'code',
                via: link.via ?? link.note,
                direction,
              });
            }
            continue;
          }
          // ★ 链路上主干节点引用的横切单元 —— 加进来，但**不再从它往外扩**
          //   （`next.push` 省略），它只作为叶子。
        }

        if (!nodes.has(otherNode.id)) {
          if (nodes.size >= MAX_RELATION_NODES) {
            truncatedReason = `关联节点超过上限（${MAX_RELATION_NODES}），已截断部分分支`;
            continue;
          }
          nodes.set(otherNode.id, { ...otherNode, depth: cur.depth + 1 });
          // ★ v28：横切单元**不作为中转站** —— 它是叶子
          const otherIsCrossCut =
            otherUnit &&
            (otherUnit.role.category === 'data' || isCrossCut(otherUnit.role));
          if (!otherIsCrossCut) {
            next.push({ id: otherNode.id, depth: cur.depth + 1 });
          }
        }

        // ★★★ 边的 from/to 保持**真实的引用方向** ——
        //   UI 要按它画箭头（谁调谁）。
        //   direction 只说明「相对中心是进还是出」。
        //
        //   入边（link.to === cur.id）：from = 邻居，to = 中心
        //   出边（link.from === cur.id）：from = 中心，to = 邻居
        const edgeFrom = direction === 'in' ? neighborId : cur.id;
        const edgeTo = direction === 'in' ? cur.id : neighborId;
        const edgeKey = `${edgeFrom}->${edgeTo}`;
        if (!edgeKeys.has(edgeKey)) {
          edgeKeys.add(edgeKey);
          edges.push({
            from: edgeFrom,
            to: edgeTo,
            kind: link.kind === 'table' ? 'table' : link.kind === 'http' ? 'http' : 'code',
            via: link.via ?? link.note,
            direction,
          });
        }
      }
    }
    frontier = next;
  }

  // ══════════════════════════════════════════════════════════
  // 补全入口 —— 单元 → 链路 → 入口
  //
  // ★ 关键：这是「往上找入口」的路径。
  //   一个基础层的 Mapper 自己没有上游入口，
  //   但它所在的链路有 —— 那个链路的入口就是它的「业务归属」。
  // ══════════════════════════════════════════════════════════
  const chainIdsOfCenter = chainsOfUnit.get(center.id) ?? [];
  for (const chainId of chainIdsOfCenter) {
    const entryId = entryOfChain.get(chainId);
    if (!entryId) continue;
    const entry = entryById.get(entryId);
    if (!entry) continue;
    const entryNodeId = `entry:${entryId}`;
    if (nodes.has(entryNodeId)) continue;
    // ★★★ v27：承载单元已有节点 → **不立入口框** ★★★
    //
    //   ★ 入口框和承载它的 Controller 框说的是同一件事。
    //   ★ 路由串并进承载节点的 `sub` —— 信息不丢。
    //
    //   ★ 判据要**两处**都看：
    //     ① 画布上已有节点
    //     ② 这条链路的 layers 里含承载单元（还没放上画布 —— 下面那步才放）
    const chainOfEntry = chains.find((c) => c.id === chainId);
    const ownerInChain = !!chainOfEntry?.layers.some((n) => n.unitId === entry.ownerUnitId);
    if (ownerInChain || isRedundantEntryNode(nodes.values(), entry)) continue;
    // ★ v6：入口节点带上承载文件 —— 画布按文件折叠入口时用它做 key
    const entryOwner = entry.ownerUnitId ? unitById.get(entry.ownerUnitId) : undefined;
    nodes.set(entryNodeId, {
      id: entryNodeId,
      kind: 'entry',
      label: entry.label,
      file: entryOwner?.file,
      depth: center.depth + 1,
      layer: 'entry',
      chainIds: [chainId],
    });
    const edgeKey = `${entryNodeId}->${center.id}`;
    if (!edgeKeys.has(edgeKey)) {
      edgeKeys.add(edgeKey);
      edges.push({
        from: entryNodeId,
        to: center.id,
        kind: 'http',
        via: entry.path,
        direction: 'in',
      });
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v11：**中心是功能层 / 基础层** —— 拉出整条链路
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 需求（用户原话）：
  //     「选择某个功能层和基础层的方法时，
  //       对应默认从左到右显示对应的入口层、功能层、基础层链路和对应关联的方法，
  //       而不是当前选择某个基础层，最左侧还是对应基础层」
  //
  //   ★ 问题：
  //     上面那段「补全入口」只把**入口节点**接进来 ——
  //     画布上会出现「入口 → 基础层」，中间的**功能层整段缺失**。
  //     而布局是按 TRUNK_ORDER 排的（entry → function → foundation），
  //     所以选一个 Mapper 时，最左边是入口，Mapper 落在最右边 ——
  //     **中间的功能层空洞了**。
  //
  //   ★ 解法：
  //     中心在功能层/基础层时，把**它所在链路的所有层**都接进来，
  //     并按链路的层序连边 —— 这样画布上就是完整的
  //     「入口 → 功能 → 基础」三段链路。
  //
  //   ★ 为什么不能只靠 BFS：
  //     BFS 走的是 `links`（文件级引用边）——
  //     一个 Mapper 的入向引用边只有「谁引用了它」，
  //     **不会**把中间的 Service 带进来（Service 引用 Mapper，
  //     Mapper 不引用 Service —— 方向反了）。
  if (center.kind === 'unit' && (center.layer === 'function' || center.layer === 'foundation')) {
    let completedChains = 0;
    for (const chain of chains) {
      // ★ 只接「中心在这条链路上」的链路
      const chainUnitIds = new Set(chain.layers.map((n) => n.unitId));
      if (!chainUnitIds.has(center.id)) continue;
      if (allowedCoreChainIds && !allowedCoreChainIds.has(chain.id)) continue;
      if (completedChains >= MAX_RELATION_CHAINS || nodes.size >= MAX_RELATION_NODES) {
        truncatedReason = `关联链路超过预算（最多 ${MAX_RELATION_CHAINS} 条链路 / ${MAX_RELATION_NODES} 个节点），已按预算截断`;
        break;
      }
      completedChains++;

      // ── 1) 接入链路上缺失的层单元 ──
      //
      //   ★★★ v27：承载入口的单元要带上**路由串** ★★★
      //   （入口框被去掉了，路由信息要落在承载单元的副标题上）
      const chainEntryId = entryOfChain.get(chain.id);
      const chainEntry = chainEntryId ? entryById.get(chainEntryId) : undefined;
      const chainOwnerUnitId = chainEntry?.ownerUnitId;

      for (const node of chain.layers) {
        if (nodes.has(node.unitId)) continue;
        const unit = unitById.get(node.unitId);
        if (!unit || (node.unitId !== center.id && isTestUnit(unit))) continue;
        const info = methodInfoOf(node.unitId, [chain.id]);

        // ★ v27：承载入口的单元 → 副标题叠上路由串
        const isOwner = node.unitId === chainOwnerUnitId;
        const ownerRoutes = isOwner
          ? entriesOfOwner.get(node.unitId) ?? []
          : [];
        const sub = ownerRoutes.length
          ? `${unit.file}\n${ownerRoutes.join('  ·  ')}`
          : unit.file;

        nodes.set(node.unitId, {
          id: node.unitId,
          kind: 'unit',
          label: displayName(unit),
          file: unit.file,
          sub,
          layer: node.layer,
          role: unit.role,
          depth: center.depth + 1,
          chainIds: chainsOfUnit.get(node.unitId),
          method: info?.method ?? node.method,
          siblings: info?.siblings ?? node.siblings,
        });
      }

      // ── 2) 接入链路上的入口 ──
      const entryId = entryOfChain.get(chain.id);
      const entry = entryId ? entryById.get(entryId) : undefined;
      const entryNodeId = entry ? `entry:${entry.id}` : null;
      if (
        entry &&
        entryNodeId &&
        !nodes.has(entryNodeId) &&
        // ★★★ v27：承载单元已有节点 → **不立入口框** ★★★
        //   （不能 `continue` —— 后面还要按层序连边）
        !isRedundantEntryNode(nodes.values(), entry)
      ) {
        const entryOwner = entry.ownerUnitId ? unitById.get(entry.ownerUnitId) : undefined;
        nodes.set(entryNodeId, {
          id: entryNodeId,
          kind: 'entry',
          label: entry.label,
          file: entryOwner?.file,
          layer: 'entry',
          depth: center.depth + 1,
          chainIds: [chain.id],
        });
      }

      // ── 3) 按**层序**连边（不是按链路数组顺序） ──
      //
      //   ★ 为什么按层序：
      //     链路的 `layers` 数组顺序是 BFS 的发现顺序，
      //     不一定是「入口 → 功能 → 基础」的顺序。
      //     画布按层分列 —— 边的方向必须和列的顺序一致，
      //     否则会出现「箭头往回指」。
      const byLayer = new Map<Layer, string[]>();
      for (const node of chain.layers) {
        if (!nodes.has(node.unitId)) continue;
        const arr = byLayer.get(node.layer) ?? [];
        arr.push(node.unitId);
        byLayer.set(node.layer, arr);
      }

      const orderedLayers: Layer[] = ['entry', 'function', 'foundation'];
      const layerGroups: string[][] = [];
      for (const layer of orderedLayers) {
        const ids = byLayer.get(layer);
        if (ids?.length) layerGroups.push(ids);
      }

      // ★ 层内：按链路顺序串起来（第一个是这一层的「头」）
      for (const ids of layerGroups) {
        for (let i = 0; i + 1 < ids.length; i++) {
          const edgeKey = `${ids[i]}->${ids[i + 1]}`;
          if (edgeKeys.has(edgeKey)) continue;
          edgeKeys.add(edgeKey);
          edges.push({
            from: ids[i]!,
            to: ids[i + 1]!,
            kind: 'code',
            via: '链路',
            direction: 'out',
          });
        }
      }

      // ★ 层间：上一层的头 → 下一层的头
      for (let i = 0; i + 1 < layerGroups.length; i++) {
        const from = layerGroups[i]![0]!;
        const to = layerGroups[i + 1]![0]!;
        const edgeKey = `${from}->${to}`;
        if (edgeKeys.has(edgeKey)) continue;
        edgeKeys.add(edgeKey);
        edges.push({
          from,
          to,
          kind: 'code',
          via: '链路',
          direction: 'out',
        });
      }

      // ★ 入口 → 第一层
      if (entryNodeId && layerGroups.length) {
        const edgeKey = `${entryNodeId}->${layerGroups[0]![0]!}`;
        if (!edgeKeys.has(edgeKey)) {
          edgeKeys.add(edgeKey);
          edges.push({
            from: entryNodeId,
            to: layerGroups[0]![0]!,
            kind: 'http',
            via: entry?.path,
            direction: 'out',
          });
        }
      }
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★ 入口 / 表 作为中心时 —— 顺着链路展开
  //
  //   一个入口的中心节点是 `entry:<id>`，
  //   但链路里的单元 id 是裸 unitId —— 两边对不上，
  //   所以要把「中心是入口」的链路显式接进来。
  //
  //   同理，表作为中心时要把「用到这张表的链路」接进来。
  // ══════════════════════════════════════════════════════════
  if (center.kind === 'entry') {
    const entryId = center.id.slice('entry:'.length);
    const chain = chains.find((c) => c.entryId === entryId);
    if (chain) {
      // ★ 入口节点本身 —— 挂上入口方法
      const chainEntryMethod = chain.entryMethod;
      if (chainEntryMethod && center.method === undefined) {
        center.method = chainEntryMethod;
      }

      // ══════════════════════════════════════════════════════════
      // ★★★ v8：入口中心 —— **入口节点和承载它的 Controller 合并成一个框**
      //
      //   ★ 问题：
      //     链路的第一层（`layers[0]`）就是承载这个接口的 Controller，
      //     它和中心入口节点**指向同一个文件、承载同一批方法** ——
      //     画布上却画成两个框：
      //       「GET /api/xxx/{id}」  +  「XxxController」
      //     内容几乎一样，只是标签不同 —— 纯属冗余，还占地方。
      //
      //   ★ 做法：
      //     承载这个接口的 Controller 作为**唯一的入口层框**，
      //     路由串降级成它的副标题（想看时还在，但不抢主位）。
      //     中心入口节点自己不再单独出现在画布上。
      //
      //   ★ 副作用（好的）：
      //     切换同一个 Controller 的不同接口时，
      //     这个框的 id 不变（还是 Controller 的 unitId）——
      //     React 直接复用 DOM，只需要换高亮的方法，不用重排。
      const ownerUnitId = entryById.get(entryId)?.ownerUnitId;

      for (const node of chain.layers) {
        const unit = unitById.get(node.unitId);
        if (!unit) continue;
        if (nodes.has(unit.id)) continue;
        // ★ 方法维度 —— 这个文件在链路上代表哪个方法
        const info = methodInfoOf(node.unitId, [chain.id]);

        // ★★★ v8：承载入口的 Controller —— 合并入口信息
        const isOwner = node.unitId === ownerUnitId;
        const routeSub = isOwner
          ? `← ${center.label}` // 路由串降级成副标题
          : undefined;

        nodes.set(unit.id, {
          id: unit.id,
          kind: 'unit',
          label: displayName(unit),
          file: unit.file,
          // ★ 副标题 = 文件路径；承载入口时再叠上路由串
          sub: isOwner ? `${unit.file}\n${routeSub}` : unit.file,
          layer: node.layer,
          role: unit.role,
          depth: center.depth + 1,
          chainIds: chainsOfUnit.get(unit.id),
          method: info?.method ?? node.method,
          siblings: info?.siblings ?? node.siblings,
        });
        const edgeKey = `${center.id}->${unit.id}`;
        if (!edgeKeys.has(edgeKey)) {
          edgeKeys.add(edgeKey);
          edges.push({
            from: center.id,
            to: unit.id,
            kind: 'code',
            via: '链路',
            direction: 'out',
          });
        }
      }

      // ★★★ v8：把中心入口节点从画布上摘掉 ——
      //   它的内容（承载文件 + 方法）已经并进 Controller 框了。
      //
      //   ★ 但**边**要改指 —— 原边是 `entry:<id> -> Controller`，
      //     现在入口框没了，边得指向「替代它的那一层」。
      //
      //   ★ 留一个 fallback：如果这条链路上找不到承载 Controller
      //     （比如入口没有 ownerUnitId），就把入口节点放回去，
      //     免得画布上一个节点都没有。
      if (ownerUnitId && nodes.has(ownerUnitId)) {
        nodes.delete(center.id);
        // 边改指：所有原本指向中心入口的边 → 改指 Controller
        //
        // ★★★ v30：**剔除改指后变成自环的边** ★★★
        //
        //   ★ 问题（真实案例 · AgentChatController）：
        //     原边是 `entry:e-pools → AgentChatController`，
        //     改指后变成 `AgentChatController → AgentChatController`
        //     —— **自己连自己**，画布上就是一条无意义的弧线 ❌
        //
        //   ★ 为什么它是**无意义**而不是「类内关联」：
        //     这条边原本表达的是「HTTP 入口 → 承载它的 Controller」，
        //     是**入口与承载类**的关系，不是「类内部的方法互调」。
        //     类内关联（selfRefs）是另一回事 —— 那个由 `mergeClasses` 处理。
        //
        //   ★ 所以这里直接丢掉：入口框被摘掉后，
        //     「入口 → 承载类」这条信息已经由**承载类的副标题**
        //     （路由串）承载了。
        const rewritten: RelationEdge[] = [];
        for (const e of edges) {
          const from = e.from === center.id ? ownerUnitId : e.from;
          const to = e.to === center.id ? ownerUnitId : e.to;
          // ★ 自环 —— 丢掉
          if (from === to) continue;
          rewritten.push(from === e.from && to === e.to ? e : { ...e, from, to });
        }
        edges.length = 0;
        edges.push(...rewritten);
      }
    }
  }
  if (center.kind === 'table') {
    // ★ 表 → 用到它的单元（表边的另一端）
    for (const link of links) {
      if (link.kind !== 'table' || link.tableKey !== center.tableKey) continue;
      // ★ 两边都要归一化 —— 关系层的表边写的是 `db:<key>`，
      //   中心节点是 `table:<key>`。不归一化就取错了「代码那一端」。
      const linkFrom = normalizeTableId(link.from);
      const linkTo = normalizeTableId(link.to);
      const codeSide = linkFrom === center.id ? linkTo : linkFrom;
      const unit = unitById.get(codeSide);
      if (!unit) continue;
      if (nodes.has(unit.id)) continue;
      nodes.set(unit.id, {
        id: unit.id,
        kind: 'unit',
        label: displayName(unit),
        file: unit.file,
        layer: unit.role.layer,
        role: unit.role,
        depth: center.depth + 1,
        chainIds: chainsOfUnit.get(unit.id),
      });
      const edgeKey = `${unit.id}->${center.id}`;
      if (!edgeKeys.has(edgeKey)) {
        edgeKeys.add(edgeKey);
        edges.push({
          from: unit.id,
          to: center.id,
          kind: 'table',
          via: link.via ?? link.note,
          direction: 'in',
        });
      }
    }

    // ★★★ 表中心 → 往上追整条链路。
    //
    //   需求原文：「选择某个数据体，就显示有用到数据体的对应的入口、
    //   功能、基础层的整个链路」。
    //
    //   所以不能只停在「哪个 Mapper 用了这张表」——
    //   还要顺着链路补上 Service / Controller / 入口，
    //   否则用户看到的是一张表和一个 Mapper，看不出业务全貌。
    //
    //   做法：把「用到这张表的单元」所在的链路整条接进来。
    for (const chain of chains) {
      // ★ 链路上必须**有人用了这张表** —— 否则接进来的是无关链路。
      //
      //   ★★ 注意：不能只看「链路 layers 里有没有那个精确的单元」。
      //   表边的两端常常是 **PO / Entity**（`AgentConversationPO`），
      //   而链路 layers 里放的是 **Mapper**（`AgentConversationMapper`）——
      //   两者不在同一层，但业务上是同一条线。
      //
      //   所以判据放宽成：**链路的任何单元**（layers + next 图）
      //   都可能「用」这张表 —— 只要它的调用链能到达用表的单元。
      const chainUnitIds = new Set<string>();
      for (const node of chain.layers) chainUnitIds.add(node.unitId);

      const touchesTable = links.some((l) => {
        if (l.kind !== 'table' || l.tableKey !== center.tableKey) return false;
        // ★ 表边的「代码端」可能是 PO —— 它常常不在链路的 layers 里，
        //   但链路上有人间接用了它。
        const codeSide = l.from.startsWith('db:') || l.from.startsWith('table:') ? l.to : l.from;
        if (chainUnitIds.has(codeSide)) return true;
        // ★ 兜底：链路上有单元**同名族**（PO ↔ Mapper 那种关系）
        //   —— 用「去掉常见后缀后同名」来认亲。
        const simple = codeSide.split(':').pop() ?? codeSide;
        if (!simple) return false;
        const base = simple.replace(/(PO|Entity|Bean|Model|Record|DO)$/, '');
        if (!base) return false;
        for (const id of chainUnitIds) {
          const other = (id.split(':').pop() ?? id).replace(/(PO|Entity|Bean|Model|Record|DO)$/, '');
          if (other === base || other.startsWith(base)) return true;
        }
        return false;
      });
      if (!touchesTable) continue;

      const entryId = entryOfChain.get(chain.id);
      const entry = entryId ? entryById.get(entryId) : undefined;
      const entryNodeId = entry ? `entry:${entry.id}` : null;

      // ★★★ v27：**先放链路上的单元**，再决定要不要立入口框 ★★★
      //
      //   ★ 为什么顺序重要：
      //     冗余判据是「承载单元在画布上有没有节点」。
      //     如果先立入口框，那时单元还没放进来 → 判据永远不命中 ❌
      //
      //   ★ 放单元
      for (const node of chain.layers) {
        const unit = unitById.get(node.unitId);
        if (!unit) continue;
        if (nodes.has(unit.id)) continue;
        // ★ 方法维度
        const info = methodInfoOf(node.unitId, [chain.id]);
        nodes.set(unit.id, {
          id: unit.id,
          kind: 'unit',
          label: displayName(unit),
          file: unit.file,
          layer: node.layer,
          role: unit.role,
          depth: center.depth + 1,
          chainIds: chainsOfUnit.get(unit.id),
          method: info?.method ?? node.method,
          siblings: info?.siblings ?? node.siblings,
        });
      }

      // ★ 再放入口（链路的头）——
      //   ★★★ v27：承载单元已有节点 → **不立入口框** ★★★
      //   （入口框和承载它的 Controller 框说的是同一件事）
      if (
        entry &&
        entryNodeId &&
        !nodes.has(entryNodeId) &&
        !isRedundantEntryNode(nodes.values(), entry)
      ) {
        // ★ v6：带上承载文件 —— 画布按文件折叠入口时用它做 key
        const entryOwner = entry.ownerUnitId ? unitById.get(entry.ownerUnitId) : undefined;
        nodes.set(entryNodeId, {
          id: entryNodeId,
          kind: 'entry',
          label: entry.label,
          file: entryOwner?.file,
          layer: 'entry',
          depth: center.depth + 1,
          chainIds: [chain.id],
        });
      }

      // ★ 连边：入口 → 链路第一层；相邻层之间连起来
      const layerIds = chain.layers
        .map((n) => n.unitId)
        .filter((id) => unitById.has(id));
      // ★★★ v27：入口框**没立**时（承载单元已有节点）→ 不连入口边 ★★★
      //   否则边的端点不存在 → 悬空引用。
      if (entry && entryNodeId && nodes.has(entryNodeId) && layerIds.length) {
        const edgeKey = `${entryNodeId}->${layerIds[0]}`;
        if (!edgeKeys.has(edgeKey)) {
          edgeKeys.add(edgeKey);
          edges.push({
            from: entryNodeId,
            to: layerIds[0]!,
            kind: 'http',
            via: entry.path,
            direction: 'in',
          });
        }
      }
      for (let i = 0; i + 1 < layerIds.length; i++) {
        const edgeKey = `${layerIds[i]}->${layerIds[i + 1]}`;
        if (!edgeKeys.has(edgeKey)) {
          edgeKeys.add(edgeKey);
          edges.push({
            from: layerIds[i]!,
            to: layerIds[i + 1]!,
            kind: 'code',
            via: '链路',
            direction: 'out',
          });
        }
      }
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v9：方法级边 —— 「A.foo() 调了 B.bar()」
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 需求：
  //     「功能层对应关联的基础层的代码文件和方法有什么」
  //     —— 光知道「Service 依赖 Mapper」不够，
  //     要知道「**这个 Service 方法**查了**那个 Mapper 方法**」。
  //
  //   ★ 做法：
  //     链路的 `methodEdges` 里有方法级的调用边。
  //     把它们翻译成「单元 → 单元」的边，并在边上标出方法名。
  //
  //   ★ 只画**跨层**的（功能层 → 基础层 / 功能层 → 功能层）——
  //     同层内的方法互调画出来会变成一团乱麻。
  for (const chain of chains) {
    for (const me of chain.methodEdges ?? []) {
      // ★★★ v12：精简档不画方法级边 ——
      //   方法级边是「完整」档才该出现的信息密度。
      if (!shows.methodEdges) continue;
      const fromParsed = parseMethodIdOf(me.from);
      const toParsed = parseMethodIdOf(me.to);
      if (!fromParsed || !toParsed) continue;
      // ★ 两端都必须在画布上
      if (!nodes.has(fromParsed.unitId) || !nodes.has(toParsed.unitId)) continue;
      // ★ 跨层才画
      const fromLayer = nodes.get(fromParsed.unitId)!.layer;
      const toLayer = nodes.get(toParsed.unitId)!.layer;
      if (fromLayer === toLayer) continue;

      const edgeKey = `${fromParsed.unitId}->${toParsed.unitId}#${fromParsed.name}.${toParsed.name}`;
      if (edgeKeys.has(edgeKey)) continue;
      edgeKeys.add(edgeKey);
      edges.push({
        from: fromParsed.unitId,
        to: toParsed.unitId,
        kind: 'code',
        via: `${fromParsed.name}() → ${toParsed.name}()`,
        direction: 'out',
        method: { from: fromParsed.name, to: toParsed.name },
      });
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v12：**方法兜底** —— 单元没有链路方法时，用它自己的方法
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题（用户反馈）：
  //     「存在某些功能层的比如 AgentModelRuntime 和基础层的 Mapper 等，
  //       只显示对应的关联代码文件，没有显示关联的方法」
  //
  //   ★ 根因：
  //     链路的 `method` 是**从调用路径反推**出来的 ——
  //     一个单元只有在「确实被调用链经过」时才有链路方法。
  //     但下面这些单元天然不在调用路径上：
  //       · 数据体（`AgentModelRuntime` —— Lombok @Data 的 POJO）
  //       · 没有上游调用者的工具类（`RbacChecker`）
  //     它们的方法就一个都显示不出来 —— 只剩一个空文件框。
  //
  //   ★ 解法：
  //     链路方法**优先**；没有的话，回退到单元**自己声明的方法**
  //     （含扫描器合成的继承方法，如 BaseMapper 的 selectList 等）。
  //     第一个方法当「代表方法」（高亮），其余当「同文件其它方法」。
  for (const node of nodes.values()) {
    if (node.kind !== 'unit') continue;
    const unit = unitById.get(node.id);
    const methods = unit?.methods ?? [];
    if (!methods.length) continue;

    // ★ 已有链路方法 —— 只补齐缺失的「其它方法」
    if (node.method) {
      if (!node.siblings?.length) {
        node.siblings = methods
          .filter((m) => m.name !== node.method!.name)
          .map((m, i) => methodRefOf(unit!, m, { role: 'sibling', order: i }));
      }
      continue;
    }

    // ★ 没有链路方法 —— 整个文件框降级成「自己的方法列表」
    const refs = methods.map((m, i) => methodRefOf(unit!, m, { role: 'sibling', order: i }));
    node.method = { ...refs[0]!, role: 'chain' };
    node.siblings = refs.slice(1);
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v12：中心所在链路 —— **按中心的种类分别求**
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 原来的 bug（用户反馈：「入口层的方法要显示对应 DTO」）：
  //     挂载点收集靠 `chainsOfUnit.get(center.id)`，
  //     而 `chainsOfUnit` 是用 **unitId** 建的索引。
  //
  //     入口中心的 id 是 `entry:<id>` —— 查不到 → 所有链路全被跳过
  //     → `mounts` 是 undefined → **数据体和支撑层一个都不显示**。
  //
  //   ★ 三种中心的查法不同：
  //     单元中心 —— `chainsOfUnit.get(unitId)`
  //     入口中心 —— 链路上的 `entryId` 等于入口 id
  //     表中心   —— 没法直接查（表是链路的产物），由前面的分支单独处理
  const centerChainIds: string[] = (() => {
    if (center.kind === 'entry') {
      // ★ 入口中心 —— 直接按 entryId 找链路
      const entryId = center.id.slice('entry:'.length);
      return chains.filter((c) => c.entryId === entryId).map((c) => c.id);
    }
    if (center.kind === 'table') {
      // ★ 表中心 —— 走「用到这张表的链路」（上面已处理），这里不重复
      return [];
    }
    const list = chainsOfUnit.get(center.id) ?? [];
    return allowedCoreChainIds ? list.filter((cid) => allowedCoreChainIds.has(cid)) : list;
  })();

  // ══════════════════════════════════════════════════════════
  // ★★★ v12：把挂载点涉及的单元**补进视图**
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 为什么必须补：
  //     挂载点的两端（数据体的 from/to、支撑层的 host）
  //     已经在视图里了，但**挂载的对象本身**
  //     （`AgentChatRequest` / `AgentConversationConverter`）
  //     常常不在 —— 入口中心尤其明显：
  //     链路的 `layers` 只有三层主干的单元，数据体是**单独**存放的。
  //
  //   ★ 少了这一步 → `visibleIds.has(m.unitId)` 永远 false
  //     → 挂载点被过滤掉 → 数据体 / 支撑层在画布上根本不出现。
  //
  // ★ 放在「分组」之前 —— 分组要按 role.category 把它们
  //   分到「数据体层」/「支撑层」两组去。
  //
  // ★★★ v12：按**密度**门控 —— 节点和线必须成对出现/消失
  //
  //   ★ 旧实现（按跳数切）留下的裂缝：
  //     depth=1 时 `AgentConversationPO` 已经作为节点出现，
  //     却没有连线 —— 节点出现了、线没出现，用户看着莫名其妙。
  //
  //   ★ 这里按 domain 门控：
  //     compact  —— 数据体和支撑层**都不加**
  //     standard —— 只加数据体
  //     full     —— 全加
  for (const chain of chains) {
    if (!centerChainIds.includes(chain.id)) continue;
    for (const m of chain.mounts ?? []) {
      // ★ 密度门控 —— 数据体 / 支撑层分别开关
      if (m.domain === 'data' && !shows.data) continue;
      if (m.domain === 'support' && !shows.support) continue;
      // ★ 基础层中心回退类级时，只补直接挂载在中心自身上的数据体/支撑层，
      //   避免把同一条链路上游 Controller/Service 其它接口的全部 DTO/支撑工具拉进来。
      if (
        isFoundationCenter &&
        m.host !== center.id &&
        m.from !== center.id &&
        m.to !== center.id
      ) {
        continue;
      }
      if (nodes.has(m.unitId)) continue;
      const unit = unitById.get(m.unitId);
      if (!unit || isTestUnit(unit)) continue;
      nodes.set(m.unitId, {
        id: unit.id,
        kind: 'unit',
        label: displayName(unit),
        file: unit.file,
        // ★ 数据体 / 支撑层不占主干层 —— `role.layer` 是 undefined
        layer: unit.role.layer,
        role: unit.role,
        depth: center.depth + 1,
        chainIds: chainsOfUnit.get(unit.id),
      });
    }
  }

  // ★ 补齐单元节点的属性字段（数据体优先取 unit.fields，主干/支撑层回落 unit.deps）
  if (shows.fields) {
    for (const node of nodes.values()) {
      if (node.kind !== 'unit' || node.fields !== undefined) continue;
      const unit = unitById.get(node.id);
      if (!unit) continue;
      const fields = optionalFieldsOf(unit);
      if (fields) node.fields = fields;
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v27：**路由串落到承载单元的副标题** ★★★
  //
  //   ★ 为什么要在最后统一做：
  //     承载入口的 Controller 节点可能被**任何一步**加进来
  //     （BFS / v11 链路 / 表链路）——
  //     每一步都判断「要不要加路由串」会漏。
  //     最后统一补一遍，谁都不会漏。
  //
  //   ★ 为什么要做：
  //     v27 去掉了多余的入口框 —— 路由信息只能落在承载单元上，
  //     否则用户就看不到「这个类对外暴露了哪些接口」。
  for (const [ownerUnitId, routes] of entriesOfOwner) {
    const node = nodes.get(ownerUnitId);
    if (!node) continue;
    if (node.sub?.includes(routes[0]!)) continue; // 已经有了
    const routeLine = routes.join('  ·  ');
    node.sub = node.sub ? `${node.sub}\n${routeLine}` : routeLine;
  }

  // ══════════════════════════════════════════════════════════
  // 分组 —— 按层归拢
  // ══════════════════════════════════════════════════════════
  const all = [...nodes.values()];
  const groups: RelationView['groups'] = [];

  // ══════════════════════════════════════════════════════════
  // ★ v10：分组 —— 入口层 → 功能层 → 基础层 → 数据体层 → 支撑层
  // ══════════════════════════════════════════════════════════
  //
  //   ★ v4：'ui' / 'request' 已取消 —— 前端归入功能层 / 基础层
  //
  //   ★★★ v10 关键：数据体和支撑层必须**分开** ★★★
  //
  //   旧实现用 `layer === undefined` 一锅端 → 标签写死「数据结构」，
  //   于是 `Step4Converter`（工具）和 `NoticePO`（数据体）混在一组 ❌
  //
  //   ★ 怎么区分：
  //     role.category === 'data'    → 数据体层
  //     isCrossCut(role)            → 支撑层（category='support' 且不占层）
  //
  //   ★★★ v17：基础层的 category 改成了 'component'，
  //     所以现在不需要「同时要求 !role.layer」这个双重否定了 ——
  //     `isCrossCut()` 一个条件就够。
  const layerOrder: (Layer | undefined)[] = ['entry', 'function', 'foundation', undefined];

  for (const layer of layerOrder) {
    const inLayer = all.filter((n) => n.layer === layer && n.id !== center.id);
    if (!inLayer.length) continue;

    if (layer === undefined) {
      // ★ 把「无层」的节点拆成数据体层 / 支撑层两组
      const dataNodes = inLayer.filter((n) => n.role?.category === 'data');
      const supportNodes = inLayer.filter((n) => isCrossCut(n.role));
      // ★ 不属于这两类的（比如没带 role 的）→ 归到数据体组，不丢节点
      const rest = inLayer.filter(
        (n) => n.role?.category !== 'data' && !isCrossCut(n.role),
      );
      if (dataNodes.length || rest.length) {
        groups.push({
          layer: undefined,
          label: '数据体层',
          nodes: [...dataNodes, ...rest].sort(byLabel),
        });
      }
      if (supportNodes.length) {
        groups.push({
          layer: undefined,
          label: '支撑层',
          nodes: supportNodes.sort(byLabel),
        });
      }
      continue;
    }

    groups.push({
      layer,
      label: RELATION_LAYER_LABEL[layer as Layer],
      nodes: inLayer.sort(byLabel),
    });
  }

  // ══════════════════════════════════════════════════════════
  // 结果
  // ══════════════════════════════════════════════════════════
  const tableNodes = all.filter((n) => n.kind === 'table');
  const entryNodes = all.filter((n) => n.kind === 'entry');

  // ══════════════════════════════════════════════════════════
  // ★★★ v10：横切挂载点 —— 只保留**两端都在视图里**的
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 判据：
  //     支撑层 —— `host` 在视图里
  //     数据体 —— `from` / `to` **至少有一端**在视图里
  //
  //   ★★★★ v28：**单边挂载也要保留** ★★★★
  //
  //   ★ 旧实现要求 `from` 和 `to` **同时**存在 ——
  //     但真实数据里大量数据体只有一边：
  //     `ApiResponse` 只挂在入口的返回值上（`to` 有、`from` 空），
  //     `PoolCreateRequest` 只挂在入参上（`from` 有、`to` 空）。
  //
  //   ★ 少了一边就整条挂载被丢掉 ——
  //     而**节点却还在**（上面「补进视图」那步已经加进去了）——
  //     于是画布上出现「有框、无线、不知道该挂哪」的孤儿 ❌
  //
  //   ★ 现在：只要有一端在视图里就保留，
  //     另一端由画布按「单边线」处理（v28）。
  //
  //   ★ 来源：中心节点所在的链路 ——
  //     挂载点是链路的属性，跨链路的挂载没有意义。
  const visibleIds = new Set(all.map((n) => n.id));
  const mounts: RelationMount[] = [];
  const seenMounts = new Set<string>();

  for (const chain of chains) {
    // ★ 只取中心节点所在的链路
    if (!centerChainIds.includes(chain.id)) continue;

    for (const m of chain.mounts ?? []) {
      // ★★★ v12：密度门控 —— 与「补进视图」的逻辑保持一致
      //   （节点和线成对出现/消失）
      if (m.domain === 'data' && !shows.data) continue;
      if (m.domain === 'support' && !shows.support) continue;
      if (m.domain === 'support') {
        if (!m.host || !visibleIds.has(m.host)) continue;
      } else {
        // ★ v28：单边也要算 —— 只要有一端在视图里就保留
        const hasFrom = !!m.from && visibleIds.has(m.from);
        const hasTo = !!m.to && visibleIds.has(m.to);
        if (!hasFrom && !hasTo) continue;
        // ★ 两端都在时才是「流动」；只有一端时是「挂靠」——
        //   后者画布会画**单边线**（不假装它流到另一端）。
        if (hasFrom && hasTo) {
          // 两端都在 —— 保持原样
        } else {
          // 单边 —— 只保留在视图里的那一端，另一端置空
          if (!hasFrom) m.from = undefined;
          if (!hasTo) m.to = undefined;
        }
      }
      // ★ 挂载的单元本身也要在视图里
      if (!visibleIds.has(m.unitId)) continue;

      const key = `${m.domain}:${m.unitId}:${m.host ?? ''}:${m.from ?? ''}:${m.to ?? ''}`;
      if (seenMounts.has(key)) continue;
      seenMounts.add(key);

      // ★★★ v12：给数据体挂载点补上「哪个方法带进来的」。
      //
      //   ★ 用户要的是「create(DTO) 里显示对应 DTO 是什么，
      //     然后一条线链接到 DTO 的 UNIT 对象」——
      //     所以这条线要能回答「哪个方法用到了这个数据体」。
      //
      //   ★ 判据（保守，宁缺毋滥）：
      //     上游单元的方法里，**参数类型**命中这个数据体的名字。
      const fromMethod =
        m.domain === 'data' && m.from
          ? methodUsingType(unitById.get(m.from), m.unitId, unitById)
          : undefined;
      const toMethod =
        m.domain === 'data' && m.to
          ? methodUsingType(unitById.get(m.to), m.unitId, unitById)
          : undefined;

      // ★★★ v12：支撑层也补「宿主是哪个方法用它的」。
      //
      //   ★ 支撑层的判据不同 —— 它不是「参数类型」，
      //     而是「方法体里调用了它的方法」：
      //       `AgentConversationService.list()` 调了
      //       `AgentConversationConverter.toVOList()` → 转换器挂在 list() 上。
      const hostMethod =
        m.domain === 'support' && m.host
          ? methodCallingType(unitById.get(m.host), m.unitId, unitById)
          : undefined;

      mounts.push({
        unitId: m.unitId,
        domain: m.domain,
        host: m.host,
        from: m.from,
        to: m.to,
        kind: m.kind,
        via: m.via,
        fromMethod,
        toMethod,
        hostMethod,
      });
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v32：**UML 类关系边** —— 继承 / 实现 / 组合 / 聚合 / 关联 ★★★
  // ══════════════════════════════════════════════════════════
  //
  // ★ 为什么要单独加这一段：
  //   前面 BFS 出来的边是「**链路**」——
  //   谁调谁、谁读写哪张表、哪个 HTTP 入口。
  //   它们回答「**这条请求怎么走**」，
  //   但**不回答**「类与类之间的静态关系是什么」——
  //   而后者正是 UML 类图要表达的东西。
  //
  // ★ 数据来源（**全部现成**，不需要重新扫描）：
  //   · `refs` 里 `note === '继承'` → 继承 / 实现
  //   · `deps`（类级依赖）→ 组合 / 聚合 / 关联
  //   · `unit.implementation` → 实现（更可靠）
  //
  // ★ 方向约定（照 uml.md 的表）：
  //   「指向方（符号左）」= 子类 / 整体 / 使用方
  //   「被指向方（符号右）」= 父类 / 部分 / 被使用方
  //   → 所以 `from` = 子类，`to` = 父类。
  addUmlRelationEdges();

  return {
    center,
    nodes: all.sort((a, b) => a.depth - b.depth || byLabel(a, b)),
    edges,
    groups,
    tables: tableNodes.sort(byLabel),
    entries: entryNodes.sort(byLabel),
    mounts: mounts.length ? mounts : undefined,
    ...(truncatedReason ? { truncated: { shownNodes: nodes.size, reason: truncatedReason } } : {}),
    ...(relatedChainsSummary?.length ? { relatedChains: relatedChainsSummary } : {}),
  };

  // ══════════════════════════════════════════════════════════
  // ★★★ v32：**UML 类关系边**的推导
  // ══════════════════════════════════════════════════════════
  function addUmlRelationEdges(): void {
    // ★ 只有**单元节点**才有类关系 —— 表 / 入口不是类。
    const unitIds = [...nodes.values()]
      .filter((n) => n.kind === 'unit')
      .map((n) => n.id);
    if (unitIds.length < 2) return;

    // ★ 简单名 → 单元 id —— 用来把 `refs` 里的类型名解析成节点。
    //
    //   `refs.target` 可能是简单名（`BaseService`）也可能是全限定名
    //   （`com.x.BaseService`）—— 两种都要能对上。
    const bySimpleName = new Map<string, string[]>();
    for (const id of unitIds) {
      const unit = unitById.get(id);
      if (!unit) continue;
      const simple = simpleNameOf(unit.fqn ?? unit.id) ?? unit.symbol;
      if (!simple) continue;
      const list = bySimpleName.get(simple) ?? [];
      list.push(id);
      bySimpleName.set(simple, list);
    }

    /** ★ 把 `refs.target`（类型名）解析成画布上的节点 id。 */
    const resolveTarget = (target: string): string | undefined => {
      if (!target) return undefined;
      // ── ① 已经是完整 id ──
      if (nodes.has(target)) return target;
      // ── ② 全限定名 → 简单名 ──
      const simple = simpleNameOf(target) ?? target;
      const cands = bySimpleName.get(simple);
      if (!cands || !cands.length) return undefined;
      // ★ 多个同名（不同包）—— 取**第一个**，
      //   反正 `implMerge` 已经把接口/实现合并过了。
      return cands[0];
    };

    /** ★ 这个单元是不是接口 —— 决定「继承」还是「实现」。 */
    const isInterfaceUnit = (id: string): boolean =>
      unitById.get(id)?.kind === 'interface';

    // ══════════════════════════════════════════════════════════
    // ① **继承 / 实现** —— 来自 `refs` 的 `note === '继承'`
    // ══════════════════════════════════════════════════════════
    //
    //   ★ java.ts 的 `EXTENDS_RE` 把 `extends` 和 `implements`
    //     **都**记成了 `note: '继承'` ——
    //     所以要靠「目标是不是接口」来区分：
    //       目标是接口 → `implements`（实现）
    //       目标是类   → `extends`（继承）
    //
    //   ★ 泛型实参不参与 —— `extends BaseMapper<FooPO>` 里
    //     `FooPO` 是**泛型参数**不是父类。
    for (const id of unitIds) {
      const unit = unitById.get(id);
      if (!unit) continue;
      for (const ref of unit.refs ?? []) {
        if (ref.note !== '继承') continue;
        if (ref.kind !== 'code') continue;
        // ★ 剥掉泛型 —— `BaseMapper<FooPO>` → `BaseMapper`
        const bare = (ref.target ?? '').replace(/<.*$/, '').trim();
        if (!bare) continue;
        const targetId = resolveTarget(bare);
        if (!targetId || targetId === id) continue;
        // ★ 目标不在画布上 → 画出来就是一条断线，不画。
        if (!nodes.has(targetId)) continue;

        const kind: RelationEdgeKind = isInterfaceUnit(targetId)
          ? 'implements'
          : 'extends';
        pushUmlEdge(id, targetId, kind, '继承');
      }
    }

    // ══════════════════════════════════════════════════════════
    // ② **实现** —— 来自 `unit.implementation`
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 这是**更可靠**的实现信号 ——
    //     `implMerge` 已经把接口和实现类合并过了，
    //     接口单元带着 `implementation` 字段记着实现类。
    //
    //   ★ 方向：**实现类 → 接口**（照 uml.md 的约定）。
    for (const id of unitIds) {
      const unit = unitById.get(id);
      if (!unit) continue;
      const impl = unit.implementation;
      if (!impl?.unitId) continue;
      if (impl.unitId === id) continue;
      // ★ 实现类必须在画布上，接口也要在画布上。
      if (!nodes.has(impl.unitId)) continue;
      pushUmlEdge(impl.unitId, id, 'implements', '实现');
    }

    // ══════════════════════════════════════════════════════════
    // ③ **组合 / 聚合 / 关联** —— 来自 `deps`（类级依赖）
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 判据（照 uml.md 的语义 + Java 惯例）：
    //
    //     · `via === '持有'` → **持有**引用
    //       · 字段是 `final` → **组合**（部分依附整体生命周期）
    //       · 其它         → **聚合**（部分是独立对象）
    //
    //     · `via === '字段注入' / '构造注入'` → **依赖**（用完即弃）
    //
    //     · `via === '参数注入'` → **依赖**（方法级的一次性使用）
    //
    //   ★ 为什么「持有」才算聚合/组合：
    //     UML 里聚合/组合是**结构关系**——
    //     「这个类的对象里装着另一个类的对象」。
    //     注入的依赖不是「装着」，是「用」。
    for (const id of unitIds) {
      const unit = unitById.get(id);
      if (!unit) continue;
      for (const dep of unit.deps ?? []) {
        const targetId = resolveTarget(dep.typeName);
        if (!targetId || targetId === id) continue;
        if (!nodes.has(targetId)) continue;

        if (dep.via === '持有') {
          // ★ 组合 vs 聚合 —— 看字段是不是 `final`。
          //
          //   ★ 判据来自 **dep.final**（抽取时就记下了）——
          //     不能去查 `unit.fields`：事实层**只给数据载体存字段**，
          //     Controller / Service 的字段压根不在里面 ❌
          const kind: RelationEdgeKind = isFinalField(unit, dep)
            ? 'composition'
            : 'aggregation';
          pushUmlEdge(id, targetId, kind, dep.name ?? '持有');
          continue;
        }
        // ★ 注入 / 参数 → 依赖
        pushUmlEdge(id, targetId, 'code', dep.name ?? dep.via);
      }
    }
  }

  /**
   * ★ 这个依赖字段是不是 `final` —— 判「组合」还是「聚合」。
   *
   *   `private final FooService foo;` → 组合（生命周期依附）
   *   `private FooService foo;`         → 聚合（可替换）
   *
   * ★ 判据优先级：
   *   ① `dep.final` —— 抽取时就记下了（**最可靠**）
   *   ② `unit.fields` —— 数据体才有字段，兜底
   *
   * ★ 找不到证据 → 保守判**聚合**。
   */
  function isFinalField(unit: CodeUnit, dep: UnitDep): boolean {
    // ① dep 上的标记（抽取时捕获的 `final`）
    if (dep.final) return true;
    // ② 数据体的字段（只有它们在事实层里存了字段）
    if (!dep.name) return false;
    const field = (unit.fields ?? []).find((f) => f.name === dep.name);
    if (!field) return false;
    return /\bfinal\b/.test(field.modifiers ?? '') || /\bfinal\b/.test(field.type ?? '');
  }

  /**
   * ★ 加一条 UML 关系边 —— **去重**。
   *
   * ★ 为什么要按 `kind` 分开去重：
   *   同一个「A → B」可能既是继承又是实现（不太可能），
   *   更常见的是「A 继承 B」和「A 调用 B」同时存在 ——
   *   它们**语义不同**，必须都画出来。
   */
  function pushUmlEdge(
    from: string,
    to: string,
    kind: RelationEdgeKind,
    via: string,
  ): void {
    const key = `${from}->${to}#${kind}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({
      from,
      to,
      kind,
      via,
      // ★ 相对中心的方向 —— 中心是子类则 'out'，是父类则 'in'。
      direction:
        classCenterId === from ? 'out' : classCenterId === to ? 'in' : 'out',
    });
  }
}

// ══════════════════════════════════════════════════════════
// 辅助
// ══════════════════════════════════════════════════════════

/**
 * ★ 解析中心节点。
 *
 * ★ id 的三种形态：
 *   `entry:<entryId>` → 入口
 *   `table:<key>`     → 表
 *   `db:<key>`        → 表（关系层用的形态）
 *   其它              → 代码单元
 */
function resolveCenter(
  centerId: string,
  ctx: {
    unitById: Map<string, CodeUnit>;
    entryById: Map<string, Entry>;
    tableByKey: Map<string, { key: string; columns?: unknown[] }>;
    chainsOfUnit: Map<string, string[]>;
    entryOfChain: Map<string, string>;
    entries: Entry[];
    /** ★ 表边的表名 —— 没有 tbls 快照时的兜底 */
    tableKeysFromLinks?: Set<string>;
    /** ★ v5：方法信息查找 */
    methodInfoOf?: (
      unitId: string,
      chainIds: string[] | undefined,
    ) => { method?: MethodRef; siblings?: MethodRef[] } | undefined;
  },
): RelationNode | null {
  // ★ 表中心 —— 两种 id 形态都认：
  //   `table:<key>`  前端选的
  //   `db:<key>`     关系层写出来的（links 里的表边用的是这个）
  const tableKey = tableKeyOf(centerId);
  if (tableKey !== null) {
    const snap = ctx.tableByKey.get(tableKey);
    // ★ 表必须有依据 —— 要么 tbls 快照里有结构，
    //   要么关系层里确实有指向它的边。
    //   否则返回 null（点一个不存在的表得到空视图，看起来像 bug）。
    const known =
      snap !== undefined || (ctx.tableKeysFromLinks?.has(tableKey) ?? false);
    if (!known) return null;
    return {
      id: `table:${tableKey}`,
      kind: 'table',
      label: tableKey,
      tableKey,
      depth: 0,
      columnCount: snap?.columns?.length ?? 0,
    };
  }

  if (centerId.startsWith('entry:')) {
    const entryId = centerId.slice('entry:'.length);
    const entry = ctx.entryById.get(entryId);
    if (!entry) return null;
    // ★★★ v6：带上**承载文件** —— 承载这个接口的 Controller / router 文件。
    //
    //   ★ 用途有二：
    //     ① UI 头部显示「RoleController」而不是冗余的路由串
    //     ② 画布按文件折叠入口时用它做分组 key
    const owner = entry.ownerUnitId ? ctx.unitById.get(entry.ownerUnitId) : undefined;
    return {
      id: centerId,
      kind: 'entry',
      label: entry.label,
      file: owner?.file,
      depth: 0,
      layer: 'entry',
      chainIds: [entryId],
    };
  }

  const unit = ctx.unitById.get(centerId);
  if (!unit) return null;
  // ★ v5：方法维度 —— 中心单元在链路上代表哪个方法
  const unitChainIds = ctx.chainsOfUnit.get(unit.id);
  const info = ctx.methodInfoOf?.(unit.id, unitChainIds);
  return {
    id: unit.id,
    kind: 'unit',
    label: displayName(unit),
    file: unit.file,
    depth: 0,
    layer: unit.role.layer,
    role: unit.role,
    chainIds: unitChainIds,
    method: info?.method,
    siblings: info?.siblings,
  };
}

/**
 * ★ 解析一个邻居节点。
 *
 * ★ 三种可能：
 *   · 代码单元（id 直接命中）
 *   · 入口（id 直接命中 entries）
 *   · 表（`table:<key>`）—— 表边的另一端
 */
function resolveNode(
  id: string,
  ctx: {
    unitById: Map<string, CodeUnit>;
    entryById: Map<string, Entry>;
    tableByKey: Map<string, { key: string; columns?: unknown[] }>;
    chainsOfUnit: Map<string, string[]>;
    entryOfChain: Map<string, string>;
    /** ★ v5：方法信息查找 */
    methodInfoOf?: (
      unitId: string,
      chainIds: string[] | undefined,
    ) => { method?: MethodRef; siblings?: MethodRef[] } | undefined;
  },
): RelationNode | null {
  const unit = ctx.unitById.get(id);
  if (unit) {
    // ★ v5：方法维度 —— 这个单元在链路上代表哪个方法
    const chainIds = ctx.chainsOfUnit.get(unit.id);
    const info = ctx.methodInfoOf?.(unit.id, chainIds);
    return {
      id: unit.id,
      kind: 'unit',
      label: displayName(unit),
      file: unit.file,
      depth: 0,
      layer: unit.role.layer,
      role: unit.role,
      chainIds,
      method: info?.method,
      siblings: info?.siblings,
    };
  }

  const entry = ctx.entryById.get(id);
  if (entry) {
    // ★ v6：带上承载文件 —— 画布按文件折叠入口时用它做 key
    const entryOwner = entry.ownerUnitId ? ctx.unitById.get(entry.ownerUnitId) : undefined;
    return {
      id: `entry:${entry.id}`,
      kind: 'entry',
      label: entry.label,
      file: entryOwner?.file,
      depth: 0,
      layer: 'entry',
      chainIds: [entry.id],
    };
  }

  // ★ 表节点 —— 表边的终点用的是 `table:<key>` / `db:<key>` 两种形态，
  //   统一归一成 `table:<key>`。
  const tableKey = tableKeyOf(id);
  if (tableKey !== null) {
    const snap = ctx.tableByKey.get(tableKey);
    return {
      id: `table:${tableKey}`,
      kind: 'table',
      label: tableKey,
      tableKey,
      depth: 0,
      columnCount: snap?.columns?.length ?? 0,
    };
  }

  return null;
}

/**
 * ★ id 里的表名 —— 认两种前缀。
 *
 *   `table:<key>`  —— 前端选节点时用
 *   `db:<key>`     —— 关系层（links）写出来的表边终点
 *
 *   两种形态都归一到**裸表名**。
 */
function tableKeyOf(id: string): string | null {
  if (id.startsWith('table:')) return id.slice('table:'.length);
  if (id.startsWith('db:')) return id.slice('db:'.length);
  return null;
}

/**
 * ★ 归一化表 id —— `db:<key>` → `table:<key>`，其它原样返回。
 *
 *   关系层写表边时用的是 `db:<key>`，
 *   而节点 id 统一用 `table:<key>` —— 两边必须对齐才能比。
 */
function normalizeTableId(id: string): string {
  const key = tableKeyOf(id);
  return key === null ? id : `table:${key}`;
}

/**
 * ★ 拆方法 id —— `<unitId>#<methodName>@<arity>`。
 *
 * ★★★ v17：统一到 `ir/methodId.ts`（单一事实源）。
 */
function parseMethodIdOf(id: string): { unitId: string; name: string; arity: number } | null {
  const hash = id.indexOf('#');
  if (hash === -1) return null;
  const unitId = id.slice(0, hash);
  const rest = id.slice(hash + 1);
  if (!unitId || !rest) return null;
  const at = rest.lastIndexOf('@');
  if (at === -1) return { unitId, name: rest, arity: -1 };
  const name = rest.slice(0, at);
  const arity = Number(rest.slice(at + 1));
  if (!name || !Number.isFinite(arity)) return null;
  return { unitId, name, arity };
}

/**
 * ★★★ v12：找出「哪个方法的参数用到了这个数据体」。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么要有这个
 * ══════════════════════════════════════════════════════════════
 *
 *   用户的原话：
 *   「入口层的方法比如 create(DTO) 中还要显示对应 DTO 是什么，
 *     然后一条线路在画布中链接对应的 DTO 的 UNIT 对象」
 *
 *   光有「Service → DTO → Mapper」的位置线，
 *   用户看不出「**哪个方法**把这个 DTO 带进来的」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（保守 —— 宁可不给，不给错的）
 * ══════════════════════════════════════════════════════════════
 *
 *   1. 方法的**参数类型**里出现了这个数据体的**简单名**
 *      （`AgentChatRequest` ← 参数 `AgentChatRequest request`）
 *   2. 或者方法的**返回类型**就是它
 *      （`list(): AgentConversationVO`）
 *
 *   ★ 不猜「大概是用到了」——
 *     猜错的话线上会指向一个不相干的方法，比不标更糟。
 */
function methodUsingType(
  unit: CodeUnit | undefined,
  dataUnitId: string,
  unitById: Map<string, CodeUnit>,
): string | undefined {
  if (!unit) return undefined;
  const dataUnit = unitById.get(dataUnitId);
  if (!dataUnit) return undefined;
  const simple = simpleNameOf(dataUnit.fqn ?? dataUnit.id);
  if (!simple) return undefined;

  for (const m of unit.methods ?? []) {
    // ★ 参数命中
    for (const p of m.params ?? []) {
      const t = p.type ?? '';
      if (!t) continue;
      // ★ 类型里出现这个简单名（`List<AgentChatRequest>` 也算）
      if (new RegExp(`\\b${escapeRegExp(simple)}\\b`).test(t)) return m.name;
    }
    // ★ 返回类型命中
    const ret = m.returns ?? '';
    if (ret && new RegExp(`\\b${escapeRegExp(simple)}\\b`).test(ret)) return m.name;
  }
  return undefined;
}

/**
 * ★★★ v12：找出「宿主是哪个方法用到了这个支撑对象」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 支撑层的判据和数据体不一样
 * ══════════════════════════════════════════════════════════════
 *
 *   数据体 —— 看**参数类型**（`create(AgentChatRequest)`）
 *   支撑层 —— 看**方法体里的调用**（`list()` 调了 `converter.toVOList()`）
 *
 *   ★ 保守判据：
 *     方法的 `calls` 里，接收者类型命中这个支撑对象的简单名。
 *
 * @param unit 宿主单元
 * @param supportUnitId 支撑对象 id
 * @param unitById 单元索引
 * @returns 方法名；找不到返回 undefined
 */
function methodCallingType(
  unit: CodeUnit | undefined,
  supportUnitId: string,
  unitById: Map<string, CodeUnit>,
): string | undefined {
  if (!unit) return undefined;
  const supportUnit = unitById.get(supportUnitId);
  if (!supportUnit) return undefined;
  const simple = simpleNameOf(supportUnit.fqn ?? supportUnit.id);
  if (!simple) return undefined;

  for (const m of unit.methods ?? []) {
    for (const c of m.calls ?? []) {
      // ★ 接收者类型命中
      if (c.receiver && new RegExp(`\\b${escapeRegExp(simple)}\\b`).test(c.receiver)) {
        return m.name;
      }
      // ★ 或者调用原串里提到了它（`AgentConversationConverter.toVOList()`）
      if (c.raw && new RegExp(`\\b${escapeRegExp(simple)}\\b`).test(c.raw)) {
        return m.name;
      }
    }
  }
  return undefined;
}

/** ★ 正则转义 —— 类名里可能有 `$`（内部类）。 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** ★ 取简单名 —— `com.x.AgentChatRequest` → `AgentChatRequest`。 */
function simpleNameOf(fqn: string): string | undefined {
  const seg = fqn.split('.').pop();
  return seg?.trim() || undefined;
}

/** ★ 排序 —— 先按名。 */
function byLabel(a: RelationNode, b: RelationNode): number {
  return a.label.localeCompare(b.label);
}

/**
 * ★ 方法签名摘要 —— `list(RoleQuery): List<RoleVO>`。
 *
 *   与 taxonomy/methodEdges.ts 的 methodSignature 保持一致
 *   （复制一份，理由同 displayName —— views 层不依赖 taxonomy 层）。
 */
function methodSignatureOf(m: MethodSig): string {
  const params = (m.params ?? []).map((p) => p.type || p.name).join(', ');
  const ret = m.returns ? `: ${m.returns}` : '';
  return `${m.name}(${params})${ret}`;
}

/**
 * ★ 把单元里的方法签名转成 `MethodRef`。
 *
 *   方法 id 用 `<unitId>#<methodName>` ——
 *   和画布上双击方法行传出来的 id 完全一致，
 *   所以「双击画布方法 → 树里定位到那个方法」能对上。
 */
function methodRefOf(
  unit: CodeUnit,
  m: MethodSig,
  opts: { role?: MethodRef['role']; order?: number } = {},
): MethodRef {
  const arity = m.params?.length ?? 0;
  return {
    // ★★★ v17：视图层的 id 用**可读形式**（`<unitId>#<name>`） ★★★
    //   与方法级链路的 id 保持一致 —— 否则 refs.get(mid) 查不到。
    id: `${unit.id}#${m.name}`,
    name: m.name,
    unitId: unit.id,
    arity,
    signature: methodSignatureOf(m),
    order: opts.order,
    role: opts.role,
  };
}

/**
 * ★ 单元显示名 —— 与 taxonomy/chains.ts 的 displayName 保持一致。
 *
 *   复制一份而不是跨模块 import —— views 层不该依赖 taxonomy 层的实现细节。
 *   （两边各自演化时更好改。）
 */
export function displayName(unit: CodeUnit): string {
  if (unit.stack !== 'python') {
    return unit.fqn.split('.').pop() ?? unit.fqn;
  }
  const parts = unit.file.split('/').filter(Boolean);
  const file = parts[parts.length - 1] ?? unit.file;
  const name = file.replace(/\.py$/, '');
  const parent = parts.length >= 2 ? parts[parts.length - 2] : undefined;
  if (!parent || parent === '__init__' || parent === 'src') return name;
  return `${parent}/${name}`;
}

/** 识别测试文件单元，避免测试类混入生产链路视图。 */
function isTestUnit(unit: CodeUnit): boolean {
  const f = unit.file.replace(/\\/g, '/').toLowerCase();
  if (
    f.includes('/src/test/') ||
    f.includes('/__tests__/') ||
    /(?:^|\/)tests?\//.test(f)
  ) {
    return true;
  }
  const base = f.split('/').pop() ?? '';
  return (
    /(?:test|tests|spec)\.(?:java|kt|ts|tsx|js|jsx)$/.test(base) ||
    /^test_.*\.py$|_test\.py$/.test(base)
  );
}

/** 提取单元业务主词干（如 PermissionMapper / PermissionService / PermissionController → permission）。 */
function stemOfUnit(unit: CodeUnit | undefined): string | undefined {
  if (!unit) return undefined;
  const simple =
    unit.stack === 'python'
      ? (unit.file.split('/').pop() ?? unit.fqn).replace(/\.py$/, '')
      : (unit.fqn.split('.').pop() ?? unit.fqn);
  const stripped = simple
    .replace(/(?:ControllerAdvice|RestController|Controller|ServiceImpl|Service|Repository|Mapper|Client|Impl|Router|Handler|Repo|Api)$/i, '')
    .toLowerCase();
  return stripped || undefined;
}
