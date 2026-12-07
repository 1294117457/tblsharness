import type { Belong, Role, Stack } from './index.js';

/**
 * 关系层 —— 把「代码单元」连成网。
 *
 * ★ 为什么要单独一层：
 *   `CodeUnit` 是**点**（一个类、一个文件），但工程的价值在**线**：
 *     前端 api.ts --HTTP--> 后端 Controller --SQL--> 数据库表
 *
 *   没有这层，领域划分就只能靠路径猜；有了这层，
 *   「auth 领域」= 沿边扩展出来的连通子图。
 *
 * ★ 存独立文件 `codial/links.json`（不塞 facts.json）：
 *   - 关系会频繁重算（每次扫描都变），facts.json 是快照；
 *   - 体量大（上千单元 → 上千条边），混在一起会让 facts.json 臃肿。
 */

// ════════════════════════════════════════════════════════════
// 边
// ════════════════════════════════════════════════════════════

/** 边的类型。 */
export type LinkKind =
  /** 前端调用后端（HTTP 路径匹配） */
  | 'http'
  /** 代码访问数据库表 */
  | 'table'
  /** 代码引用代码（import / 调用） */
  | 'code'
  /** 跨工程引用 */
  | 'project';

/** 一条关系边。 */
export interface Link {
  /** 起点 id */
  from: string;
  /** 终点 id */
  to: string;
  kind: LinkKind;
  /** 边的依据（HTTP 时是 "POST /api/auth/login"） */
  via?: string;
  /** 置信度：1 = 确定，0-1 = 推断 */
  confidence: number;
  /** 起点技术栈（便于按栈筛选） */
  fromStack?: Stack;
  /** 终点技术栈 */
  toStack?: Stack;
  /** 起点文件（便于人/Agent 直接定位） */
  fromFile?: string;
  /** 终点文件 */
  toFile?: string;
  /** 终点表 key（kind=table 时） */
  tableKey?: string;
  /** 证据说明 */
  note?: string;
}

/** 关系层文件 —— `codial/links.json`。 */
export interface LinkIndex {
  version: 1;
  generatedAt?: string;
  links: Link[];
}

// ════════════════════════════════════════════════════════════
// 粗分类（taxonomy）—— 规则引擎产出，不含语义
// ════════════════════════════════════════════════════════════

/** 分类维度。 */
export type TaxonomyDimension =
  /**
   * ★ 候选域 —— **按工程分组**的链路集合。
   *
   *   这是**主维度**：粗分类的唯一职责是把「几百个代码单元」
   *   收敛成「每个工程各自几个可讨论的业务域候选」。
   *
   *   ★★ v2 语义变化：
   *     v1 —— 全工作区所有单元一起做连通分量，域跨工程（15 个全局域）
   *     v2 —— **每个工程独立分域**，域不跨工程（工程内链路聚类）
   *
   *   跨工程的对应关系（前端路由 ≡ 后端接口）由 `counterparts` 表达，
   *   在画布视图里做视觉对齐，**不参与合并**。
   */
  | 'cluster'
  /** 技术栈（java / vue / python / react …） */
  | 'stack'
  /** 工程内的模块（Maven module / 前端 features / Python package） */
  | 'module'
  /** 链路分层（entry / function / foundation / data / support —— 与事实层 `Role` 同源） */
  | 'layer'
  /** 包路径前缀（辅助维度，默认折叠） */
  | 'package'
  /**
   * ★★★ v17：待二次分类 —— 静态规则判不出的单元。
   *
   *   ★ 二次分类（Agent）的**输入清单**。
   *   ★ 同时是**质量指标** —— 这个维度为空，说明静态规则全覆盖。
   */
  | 'unclassified';

/** 一个分组。 */
export interface TaxonomyGroup {
  /** 全局 id，如 `backend/cluster/agent` */
  id: string;
  /** 所属维度 */
  dimension: TaxonomyDimension;
  /** 显示名 */
  label: string;
  /** 该组的根路径（相对工作区，用 / 分隔） */
  path: string;
  /** 所属工程 id */
  projectId?: string;
  /** 所属技术栈 */
  stack?: Stack;
  /** 单元数 */
  unitCount: number;
  /** 按 kind 的分布 */
  breakdown: Record<string, number>;
  /** 路由数 */
  routeCount: number;
  /** 表引用数 */
  tableCount: number;
  /** 子分组 id */
  children?: string[];
  /** 父分组 id */
  parent?: string;
  /** 该组的表（汇总去重） */
  tables?: string[];

  // ── cluster 维度专属 ──

  /** ★ 该域所属的链路 id —— 域 = 链路集合 */
  chainIds?: string[];
  /** ★ 该域包含的入口 id */
  entryIds?: string[];
  /** ★ 组内的关系边数 —— 「这个组有多实」 */
  internalLinkCount?: number;
  /**
   * ★ 三端覆盖 —— Agent 判断「这个域完整吗」的关键。
   *
   *   只有 backend 没有 frontend → 前端还没做
   *   只有 frontend 没有 backend → 接口还没实现
   *   只有 backend 没有 database → 数据没落库
   */
  coverage?: { frontend: number; backend: number; database: number };
  /**
   * ★ 角色画像 —— 成员在这个组里扮演什么角色。
   *
   *   entrypoint = 入口（controller / api）
   *   core       = 核心业务逻辑（service）
   *   storage    = 存储（repository / po）
   */
  roles?: { entrypoint?: string[]; core?: string[]; storage?: string[]; other?: string[] };
  /**
   * ★ 置信度 0-1 —— 边的密度 + 覆盖完整度。
   *
   *   边多、覆盖广 → 高置信；边少、只有单端 → 低置信。
   */
  confidence?: number;
  /** 成员 id 列表（仅 cluster 维度按需返回） */
  unitIds?: string[];
  /** ★ 跨栈对应 —— 该域的入口在其它技术栈里的对应物 */
  counterparts?: string[];
}

/** 分类维度定义 —— 规则引擎的输入。 */
export interface TaxonomyDimensionDef {
  id: TaxonomyDimension;
  label: string;
  /** 是否启用 */
  enabled?: boolean;
  /** 分组深度（包路径维度用） */
  depth?: number;
  /**
   * ★ 是否为「主维度」—— 主维度是粗分类的主要产出，
   *   Web 端默认只展示主维度，其余维度折叠为证据面板。
   */
  primary?: boolean;
  /** 说明（给 Agent 看的用途提示） */
  hint?: string;
}

/** 粗分类结果 —— `codial/taxonomy.json`。 */
export interface TaxonomyIndex {
  version: 1;
  generatedAt?: string;
  /** 维度定义 */
  dimensions: TaxonomyDimensionDef[];
  /** 全部分组 */
  groups: TaxonomyGroup[];
}

// ════════════════════════════════════════════════════════════
// 领域层 —— Agent 语义划分
// ════════════════════════════════════════════════════════════

/** 领域划分的状态。 */
export type DomainStatus =
  /** Agent 提案，未确认 */
  | 'proposed'
  /** 人工确认 */
  | 'confirmed'
  /** 人工否决 */
  | 'rejected';

/** 领域的一个成员。 */
export interface DomainMember {
  /** 代码单元 id */
  unitId: string;
  /** 相对工作区的文件路径（人/Agent 可直接打开） */
  file: string;
  /** 技术栈 */
  stack?: Stack;
  /** 工程 id */
  projectId?: string;
  /** 在该领域里的角色 */
  role?: Role;
  /** 主次关系 */
  belong?: Belong;
}

/** 领域 —— 一个业务域，贯穿前后端与数据库。 */
export interface Domain {
  id: string;
  name?: string;
  /** 一句话职责 */
  summary?: string;
  /** 业务目的 */
  purpose?: string;
  status: DomainStatus;
  /** 成员（代码单元） */
  members: DomainMember[];
  /** 涉及的表（与数据库侧关联） */
  tables?: string[];
  /** 涉及的路由路径 */
  routes?: { method: string; path: string }[];
  /** 为什么这么划分（Agent 给的推理） */
  rationale?: string;
  /** 支撑证据 */
  evidence?: string[];
  /** 谁确认的 */
  confirmedBy?: 'agent' | 'human';
  confirmedAt?: string;
  updatedAt?: string;
}

/** 领域划分文件 —— `codial/domains.json`。 */
export interface DomainIndex {
  version: 1;
  updatedAt?: string;
  domains: Domain[];
  /** 待确认的提案（未应用到 domains） */
  proposals?: Domain[];
}

// ════════════════════════════════════════════════════════════
// 领域视图 —— 前端/后端/数据库三合一
// ════════════════════════════════════════════════════════════

/** 跨链证据 —— 一个业务流在前端→后端→表之间的串联。 */
export interface DomainChain {
  /** HTTP 路径 */
  method?: string;
  path?: string;
  /** 前端单元 */
  frontend?: string;
  /** 后端单元 */
  backend?: string;
  /** 涉及的表 */
  tables?: string[];
  /** 置信度 */
  confidence: number;
}

/** 领域视图 —— 给人和 Agent 看的三合一汇总。 */
export interface DomainView {
  domain: string;
  name?: string;
  summary?: string;
  status?: DomainStatus;
  rationale?: string;
  /** 前端侧成员 */
  frontend: {
    files: string[];
    units: DomainMember[];
    routes: { method: string; path: string; file?: string }[];
  };
  /** 后端侧成员 */
  backend: {
    files: string[];
    units: DomainMember[];
    routes: { method: string; path: string; file?: string }[];
  };
  /** 数据库侧 */
  database: {
    tables: {
      key: string;
      schema?: string;
      columns?: { name: string; type: string; primaryKey?: boolean }[];
      /** 被哪些后端单元用 */
      usedBy?: string[];
    }[];
  };
  /** 其它侧（如 python 采集器） */
  others?: {
    stack: Stack;
    files: string[];
    units: DomainMember[];
  }[];
  /** 跨链证据 */
  chains: DomainChain[];
  /** 统计 */
  stats: {
    units: number;
    frontendFiles: number;
    backendFiles: number;
    tables: number;
    routes: number;
    chains: number;
  };
}
