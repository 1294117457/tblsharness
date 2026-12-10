/**
 * Codial HTTP 协议契约 —— ★ 客户端与服务端之间唯一的类型真相源。
 *
 * ★ 为什么单独一个文件：
 *   客户端（Web / IDE 插件 / Electron）只认 `/api/*` 这套协议。
 *   协议的类型定义必须**跟着协议走**，而不是跟着某个实现走 ——
 *   否则改内核实现就会波及客户端，或者类型会漂移。
 *
 *   这里是「浏览器安全的类型集合」：
 *   - 零 Node 内建依赖（能直接进浏览器 / Electron 渲染进程）
 *   - 类型内容对齐内核 IR（core/src/kernel/ir/*）
 *
 * ★ 类型不漂移的保证：
 *   core/test/ir-types.test.ts 用「键集合相等」断言内核 IR ↔ 本文件的类型。
 *   内核改一个字段、这里没改 → 编译就红。
 *
 * ★ 用法：
 *   import type { Entry, Chain } from '@dustporridge/codial-core/http/contract';
 */

// ══════════════════════════════════════════════════════════
// 技术栈 / 角色
// ══════════════════════════════════════════════════════════

/** 技术栈标识（自由字符串：java / python / vue / react / …）。 */
export type Stack = string;

/**
 * ★★★ 语义角色 —— v3：category + layer 两个正交维度。
 *
 *   「这是什么」（category）与「在链路的哪一格」（layer）是两个正交问题。
 *
 *   ★ 数据结构（PO / DTO / VO）只有 category，没有 layer ——
 *     它们是层与层之间流动的载体，不是链路上的实现步骤。
 */
export interface Role {
  /** 它是什么 */
  category: Category;
  /** 它在链路的哪一格 —— category='data' 时为 undefined */
  layer?: Layer;
  /** 基础层细分 —— 访问的是哪一类外部资源 */
  foundationKind?: FoundationKind;
  /**
   * ★ 横切细分 —— 「它是哪一类横切」。
   *
   *   util / config 是**已判定**的横切；
   *   unknown 是**判不出**的 —— 等着被「谁调用我」定层。
   */
  supportKind?: SupportKind;
}

/**
 * 单元类别 —— 「这是什么」。
 *
 * ★ v25：新增 `unclassified` —— 规则判不出层归属的单元。
 *   「宁缺毋滥」：判不出就进「未分类」目录，等 Agent 二次规划。
 */
export type Category = 'data' | 'component' | 'support' | 'unclassified';

/**
 * ★ 链路层 —— 「在链路的哪一格」。
 *
 *   ★★★ v4：四分类 —— 入口 / 功能 / 基础（+ 数据体，不占层）★★★
 *
 *   后端与前端**共用**同一套层名：
 *     入口层   Controller / Router / 前端路由
 *     功能层   Service / 前端页面 / 组件 / store
 *     基础层   Mapper / Repository / RedisClient / api.ts
 *
 * ★ v3 的 'ui' / 'request' 两条前端专用层已取消 ——
 *   前后端必须用同一套层名，四分类才能横向对比。
 */
export type Layer = 'entry' | 'function' | 'foundation';

/** 基础层细分 —— 外部资源的种类。 */
export type FoundationKind = 'storage' | 'cache' | 'mq' | 'remote' | 'sdk';

/**
 * ★ 横切细分 —— 横切单元的具体种类。
 *
 *   util / config 是**已判定**的横切；
 *   unknown 是**判不出**的 —— 等着被「谁调用我」定层。
 */
export type SupportKind = 'util' | 'config' | 'unknown';

/** 主次关系。 */
export type Belong = 'primary' | 'secondary';

/** 代码单元种类。 */
export type UnitKind =
  // ── 后端通用 ──
  | 'controller'
  | 'router'
  | 'service'
  | 'repository'
  | 'po'
  | 'request'
  | 'response'
  | 'dto'
  | 'bo'
  | 'vo'
  // ── 前端 ──
  | 'view'
  | 'component'
  | 'api'
  | 'store'
  | 'composable'
  // ── 其它 ──
  | 'config'
  | 'support'
  | 'interface';

/** 模块进度状态。 */
export type ProgressStatus = 'planned' | 'in-progress' | 'blocked' | 'done' | 'paused';

/** HTTP 方法。 */
export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'DELETE'
  | 'PATCH'
  | 'HEAD'
  | 'OPTIONS';

// ══════════════════════════════════════════════════════════
// 原子结构
// ══════════════════════════════════════════════════════════

/** 参数签名。 */
export interface ParamSig {
  name: string;
  type: string;
  default?: string;
  annotations?: string[];
}

/**
 * ★ 一次方法级调用。
 *
 *   `receiver` 是**线索**，不是结论 ——
 *   它只说明「源码里写的是 `xxx.foo()`」，
 *   `xxx` 到底是哪个类型，要靠 refs 一起看。
 */
export interface MethodCall {
  /** 被调用的方法名 */
  target: string;
  /** 接收者变量名（`this.poolService` → `poolService`） */
  owner?: string;
  /** 接收者的类型线索（从字段声明 / 局部变量推断） */
  receiver?: string;
  /** 出现在源码里的原始形态，如 `poolService.listPools(...)` */
  raw?: string;
  /** 「同类调用」标记 —— `this.foo()` / 无接收者的 `foo()` */
  self?: boolean;
  /**
   * ★ 调用实参 —— 「这次调用把谁传进去了」。
   *
   * ★ 用途：
   *   Spring/MyBatis-Plus 的常见写法是**把 Mapper 当参数传给工具方法**：
   *     `List<NoticePO> rows = TopN.query(noticeMapper, wrapper, n);`
   *   这里 `noticeMapper` 是**实参**，不是接收者 ——
   *   调用边只指向 `TopN.query`。
   */
  args?: string[];
}

/** 方法可见性 —— 「这个方法对外暴露吗」。 */
export type MethodVisibility = 'public' | 'protected' | 'private';

/** 方法级结构信号（扫描期抽取）。 */
export interface MethodSignals {
  /** 是否纯读写访问器（getter / setter / equals / hashCode / toString） */
  isTrivialAccessor?: boolean;
  /** 方法体内部是否有显式事务控制 / 连接管理语句 */
  hasLocalTransaction?: boolean;
  /** 控制流分支圈复杂度粗估（用于区分编排与简单透传） */
  branchCount?: number;
}

/** 方法签名。 */
export interface MethodSig {
  name: string;
  params?: ParamSig[];
  returns?: string;
  async?: boolean;
  annotations?: string[];
  /**
   * ★ 方法可见性 —— 「它对外暴露吗」。
   *
   * ★ 判「辅助方法 vs 核心方法」的第一判据。
   * ★ 缺省 = `'public'`（保守：宁可当核心方法，别把契约藏起来）。
   */
  visibility?: MethodVisibility;
  /**
   * ★ **这是「实现的细节」吗** —— 不是接口契约的一部分。
   *
   * ★ 场景（接口 / 实现合并后）：
   *   实现类的 private 方法被挂到接口上 ——
   *   它们带着真实的 calls，丢掉就少了一环，
   *   但要标明「这是实现细节，不是对外承诺」。
   *
   * ★ 缺省 = 契约。
   */
  internal?: boolean;
  /** ★★ 方法级出向调用 —— 「这个方法调了谁」 */
  calls?: MethodCall[];
  /** 方法级结构信号（扫描期抽取） */
  signals?: MethodSignals;
}

/** 字段签名。 */
export interface FieldSig {
  name: string;
  type: string;
  required?: boolean;
  comment?: string;
  normalizedType?: string;
}

/** 引用关系。 */
export interface Ref {
  /** 目标：CodeUnit id / 表 key / URL / 配置 key */
  target: string;
  kind: 'code' | 'table' | 'http' | 'config';
  /** 备注（如"通过 Feign 调用"） */
  note?: string;
  /** 置信度（代码引用一般 0.8；同包 0.9） */
  confidence?: number;
}

/** 表引用。 */
export interface TableRef {
  key: string;
  schema?: string;
  belong: Belong;
  via: string;
}

/** 模块归属候选（带证据）。 */
export interface ModuleCandidate {
  /** 候选模块 id */
  module: string;
  /** 推导理由 */
  reason: string;
  /** 置信度 0-1 */
  confidence: number;
  /** 推导方式 */
  via: string;
  /** 支撑证据 */
  evidence?: string[];
}

/** HTTP 路由。 */
export interface Route {
  method: HttpMethod;
  path: string;
  rawPath?: string;
  handler: string;
  params?: ParamSig[];
  returns?: string;
  permission?: string;
  stack?: Stack;
  owner?: string;
  calls?: { method: HttpMethod; path: string }[];
  component?: string;
}

// ══════════════════════════════════════════════════════════
// 工作区
// ══════════════════════════════════════════════════════════

export interface WorkspaceRecord {
  id: string;
  name: string;
  path: string;
  hasWorkspace: boolean;
}

export interface WorkspaceProject {
  id: string;
  name?: string;
  path: string;
  absolutePath: string;
  exists: boolean;
  stacks?: Stack[];
}

export interface WorkspaceInfo {
  root: string;
  workspace: { name: string };
}

// ══════════════════════════════════════════════════════════
// 事实
// ══════════════════════════════════════════════════════════

export interface CodeUnit {
  id: string;
  projectId: string;
  stack: Stack;
  role: Role;
  fqn: string;
  /** ★ 符号名 —— 方法级边解析用 */
  symbol?: string;
  file: string;
  moduleId?: string;
  moduleCandidates?: ModuleCandidate[];
  kind: UnitKind;
  belong: Belong;
  domain?: string;
  domains?: string[];
  routes?: Route[];
  meta?: Record<string, string>;
  methods?: MethodSig[];
  fields?: FieldSig[];
  refs?: Ref[];
  /** ★★★ 类级依赖 —— UML 类图的「字段」区 */
  deps?: UnitDep[];
  /** ★★★ 资源使用画像 —— 「直接操作」vs「持有」 */
  resourceUse?: ResourceUse;
  /**
   * ★★★ v10：触达画像 —— 「这个单元碰了哪些种类的外部资源」。
   *
   *   ★ 分层的**唯一结构判据**：
   *     碰 ≥2 类 / 碰业务单元 → 功能层（编排）
   *     只碰 1 类外部资源     → 基础层（封装）
   *     一类都不碰            → 支撑层（纯计算）
   */
  touches?: Touches;
  /** ★★★ 提供的依赖 —— FastAPI 的 provider */
  providers?: ProviderInfo[];
  /** ★★★ 接口的实现 —— 「实现在哪个文件」 */
  implementation?: ImplementationRef;
  tables?: TableRef[];
  summary?: string;
  note?: string;
  /** ★★★ 这个单元的其它物理文件（如 MyBatis 的 XML） */
  extraFiles?: string[];
  /** ★ 结构级客观信号（扫描期抽取，不含分层语义判断） */
  signals?: StructuralSignals;
}

/** 单元级客观结构信号（扫描期抽取，供分类管线消费）。 */
export interface StructuralSignals {
  /** 类级注解 / 装饰器简单名（不含 @ 与参数） */
  annotations?: string[];
  /** 直接继承的父类与实现的接口名 */
  superTypes?: string[];
  /** 代码导入目标（包名 / 模块路径） */
  imports?: string[];
  /** 语义修饰符（abstract / final / static / interface / enum / record / dataclass 等） */
  modifiers?: string[];
  /** 纯常量类或枚举（无行为逻辑） */
  isConstantOrEnum?: boolean;
  /** 异常类（继承 Exception / Error / Throwable / BaseException 等） */
  isException?: boolean;
  /** 纯数据形态：仅含字段与/或纯读写访问器，无外部协作调用 */
  hasOnlyFieldsAndAccessors?: boolean;
  /** 无状态纯工具：成员全 static / 无实例可变字段 / 顶层无类函数簇 */
  isStatelessUtility?: boolean;
  /** 进程级入口标志（如 Java public static void main / Python __main__） */
  hasProcessEntry?: boolean;
}

/**
 * ★★★ Provider 信息 —— 「这个单元提供的依赖」。
 */
export interface ProviderInfo {
  /** provider 函数名 */
  name: string;
  /** 返回类型注解（简单名） */
  returnType?: string;
  /** 返回类型命中哪种外部资源 */
  resourceKind?: FoundationKind;
  /** 返回的是项目内的类（需要继续追） */
  returnsProjectType?: boolean;
}

/**
 * ★★★ 资源使用画像。
 *
 *   ★ `direct` —— **直接**操作了资源（发出了命令）→ 基础层的硬判据
 *   ★ `held`   —— **持有**了资源（类型注解 / 工厂）→ 可能是编排者（功能层）
 */
export interface ResourceUse {
  /** 直接操作了哪类资源（基础层细分） */
  direct?: FoundationKind;
  /** 持有了哪类资源 */
  held?: FoundationKind;
  /** 直接操作了哪几种（可能多种，如既连库又发 MQ） */
  directKinds?: FoundationKind[];
  /** import 了哪些 IO 库 */
  ioImports?: string[];
  /** 证据（给 Agent / 人看） */
  evidence?: string[];
}

/**
 * ★★★ v10：触达画像 —— 「这个单元碰了哪些种类的外部资源」。
 *
 *   ★ 这是分层的**唯一结构判据** —— 不依赖名字，不依赖注解。
 */
export interface Touches {
  /** 访问数据库（Mapper / Repository / JDBC） */
  storage?: boolean;
  /** 访问缓存（Redis / Caffeine / CacheManager） */
  cache?: boolean;
  /** 访问消息队列（Kafka / Rabbit / MQ） */
  mq?: boolean;
  /** 访问外部服务（HTTP / gRPC / Feign） */
  remote?: boolean;
  /** ★ 只依赖其它业务单元（不碰外部资源，但调别的 Service） */
  domain?: boolean;
  /** ★ 纯计算 —— 零外部依赖 */
  none?: boolean;
  /** 证据（给 Agent / 人看） */
  evidence?: string[];
}

/**
 * ★★★ 单元级依赖 —— 「这个类持有哪些 collaborator」。
 *
 *   ★ 与 `refs` 的区别：
 *     refs —— import 关系（文件级）
 *     deps —— **注入 / 持有**关系（类级协作关系）
 */
export interface UnitDep {
  /** 被依赖的单元 id —— 解析不出时为空 */
  unitId?: string;
  /** 被依赖的类型名（简单名） */
  typeName: string;
  /** 字段 / 参数名 —— `roleMapper` */
  name?: string;
  /** 注入方式 */
  via: '字段注入' | '构造注入' | '参数注入' | '持有';
  /** 是否是接口类型（Spring 注入的都是接口） */
  interface?: boolean;
}

/** ★★★ 实现引用 —— 「接口的实现类」。 */
export interface ImplementationRef {
  /** 实现类 id */
  unitId: string;
  /** 实现类文件路径 */
  file: string;
  /** 实现类名 */
  className: string;
}

export interface ModuleFact {
  id: string;

  // ── 结构字段：扫描器独占写 ──
  /** 模块包含的路径（glob），可跨多侧 */
  paths?: string[];
  /** 模块的路由汇总 */
  routes?: Route[];
  /** 模块涉及的表 */
  tables?: TableRef[];
  /** 模块的代码单元 */
  codeUnits?: CodeUnit[];
  /** 依赖的其它模块 id */
  dependsOn?: string[];

  // ── 语义字段：只有 Agent / 人能写 ──
  /** 显示名 */
  name?: string;
  /** 一句话职责 */
  summary?: string;
  /** 业务目的 */
  purpose?: string;
  /** 当前状态 */
  status?: ProgressStatus;
  /** 下一步做什么 */
  next?: string;
  /** 负责人 */
  owner?: string;
  /** 其它备注 */
  notes?: string;
}

export interface Drift {
  rule: string;
  severity: string;
  detail: string;
  hint?: string;
}

export interface Status {
  project: string;
  projects: {
    id: string;
    name?: string;
    path: string;
    exists: boolean;
    unitCount: number;
    routeCount: number;
    tableCount: number;
    entryCount?: number;
    errors?: string[];
  }[];
  modules: {
    id: string;
    name?: string;
    status?: string;
    next?: string;
    owner?: string;
    summary?: string;
    tableCount: number;
    routeCount: number;
    unitCount: number;
  }[];
  totals: {
    projects: number;
    modules: number;
    tables: number;
    routes: number;
    units: number;
    requirements?: number;
    openRequirements?: number;
  };
}

/** 扫描结果 —— 内核 `/api/scan` 直接返回整个 facts 文档。 */
export interface Facts {
  /** ★ 事实层版本 —— 当前为 2。 */
  version: 2;
  generatedAt?: string;
  project: { id?: string; name?: string; path?: string; stacks?: Stack[] };
  projects?: { id: string; unitCount?: number; routeCount?: number; tableCount?: number }[];
  modules: ModuleFact[];
  bindings?: unknown[];
  units?: CodeUnit[];
  /**
   * ★★★ v9：被折叠进接口的**实现类**（另存）。
   *
   *   ★ key = 实现类 id，value = 它被折叠进的接口 id
   */
  implSources?: Record<string, string>;
  entries?: Entry[];
  chains?: Chain[];
  /** ★★★ v2：全局方法级调用边。 */
  methodEdges?: MethodEdge[];
  tables?: TableSnapshot[];
}

/**
 * 表结构快照 —— 来自 tbls，含列信息。
 *
 *   ★ 代码扫描只能拿到「表名」（从 ORM 注解 / SQL 里反解），
 *     列名 / 类型 / 主键 / 外键必须连库才能拿到 —— 所以这一层是 tbls 的职责。
 */
export interface TableSnapshot {
  db?: string;
  /** 短表名 */
  key: string;
  schema?: string;
  comment?: string;
  columns: {
    name: string;
    type: string;
    logicalType?: string;
    nullable?: boolean;
    primaryKey?: boolean;
    unique?: boolean;
    comment?: string;
  }[];
  /** 外键：from 列 → to 表 */
  relations?: { from: string[]; to: string[]; toTable: string }[];
}

// ══════════════════════════════════════════════════════════
// ★ 单元详情（GET /api/units/:id）
// ══════════════════════════════════════════════════════════

/** 对照用的一侧字段（代码字段或数据库列，归一化后同形）。 */
export interface FieldRow {
  name: string;
  type?: string;
  required?: boolean;
  primaryKey?: boolean;
  comment?: string;
  /** ★ 匹配到的另一侧名字 —— 有值 = 配上了 */
  matched?: string;
  /** ★ 匹配依据 */
  matchBy?: 'exact' | 'normalized' | 'suffix' | 'loose';
  /** ★ 匹配强度 0-1 */
  confidence?: number;
}

/** 一张表的字段对照结果 —— ★ 代码字段 ↔ 数据库列。 */
export interface TableFieldComparison {
  key: string;
  schema?: string;
  source: 'code' | 'db';
  matched: FieldRow[];
  /** 只在代码侧有（数据库没这列） */
  codeOnly: FieldRow[];
  /** 只在数据库侧有（代码没这个字段） */
  dbOnly: FieldRow[];
  /** 配上了但类型对不上 */
  typeMismatch: { code: FieldRow; db: FieldRow }[];
}

/**
 * ★ 单元详情 —— 一个类的完整上下文。
 *
 *   一次响应给全：方法签名 / 字段 / 上下游引用 / 关联表 / PO↔DB 字段对照。
 */
export interface UnitDetail {
  unit: CodeUnit;
  /** 上游 —— 谁引用了它 */
  upstream: Link[];
  /** 下游 —— 它引用了谁 */
  downstream: Link[];
  /** 关联的表（含数据库列） */
  tables: (TableSnapshot & { usedBy?: string[] })[];
  /** ★ PO ↔ 数据库列 对照 */
  comparisons: TableFieldComparison[];
  /** 引用清单（解析成可读形态） */
  refs: {
    target: string;
    kind: 'code' | 'table' | 'http' | 'config';
    note?: string;
    resolved?: { id: string; fqn: string; role: string; file: string };
  }[];
}

// ══════════════════════════════════════════════════════════
// ★★★ 方法级 IR —— 「方法是节点，文件是容器」
// ══════════════════════════════════════════════════════════

/**
 * ★ 方法引用 —— 一个方法的稳定标识 + 展示信息。
 *
 *   id 形如 `p:java:com.x.AuthController#login`。
 */
export interface MethodRef {
  /** 全局唯一 id —— `<unitId>#<methodName>` */
  id: string;
  /** 方法名 */
  name: string;
  /** 所属单元 id */
  unitId: string;
  /** 签名摘要 —— 如 `login(LoginReq): LoginResp` */
  signature?: string;
  /** ★ 是否是「当前选中的那个方法」—— UI 用它高亮 */
  active?: boolean;
  /**
   * ★★★ v8：该方法在源文件里的位置（0 起）。
   *
   *   ★ UI 用它把高亮方法**放回原位** ——
   *     切换同一个 Controller 的不同接口时，方法列表不重排，
   *     用户的眼睛不用重新找位置。
   */
  order?: number;
  /** ★ 在链路中的角色 —— 参与链路 / 只是同文件的邻居 */
  role?: MethodRole;
  /**
   * ★★★ v26：**这是辅助方法吗** —— 「它是内部细节，不是对外契约」。
   *
   * ★ 缺省 = 核心方法（保守：别把契约藏起来）。
   */
  helper?: boolean;
  /**
   * ★★★ v29：**这个方法在链路上出现过** —— 「不是中心，但参与链路」。
   *
   * ★ 用途（类去重后）：
   *   一个类只显示**一个框**，框里列出这个类在链路上出现过的**所有方法**。
   *   ★ 用户要「对应所有用到的方法都高亮或者有所区分」——
   *     `active`  = 中心方法（实心高亮）
   *     `onChain` = 链路上出现过的其它方法（次级高亮）
   *     无标记    = 同文件的其它方法（灰显）
   */
  onChain?: boolean;
}

/** 方法在链路中的角色。 */
export type MethodRole = 'chain' | 'sibling';

/**
 * ★ 方法级调用边 —— 「方法 A 调了方法 B」。
 *
 * ★ 置信度分级（跟内核 RoleSource 同一套哲学）：
 *   resolved —— 接收者类型明确 + 目标方法唯一  → 0.9
 *   inferred —— 类型是猜的，或目标方法重载      → 0.6
 *   fallback —— 方法级解析失败，退回文件级      → 0.3
 */
export interface MethodEdge {
  from: string;
  to: string;
  confidence: number;
  via: MethodEdgeVia;
  evidence?: string;
}

/** 方法级边的判定方式。 */
export type MethodEdgeVia = 'resolved' | 'inferred' | 'fallback';

// ══════════════════════════════════════════════════════════
// ★★★ 关联视图（GET /api/relations/:id）
// ══════════════════════════════════════════════════════════

/**
 * ★ 关联节点 —— 一个可点击的实体，**带分层身份**。
 *
 *   kind 决定它是什么：
 *     entry  → 入口（对外的抓手）
 *     unit   → 代码单元（类 / 组件 / 文件）
 *     method → **方法**（方法级关联视图里的节点）
 *     table  → 表（数据库侧的落地物）
 */
export interface RelationNode {
  /** 全局唯一 id —— 与 unitId / entryId / 表 key 同构 */
  id: string;
  kind: 'entry' | 'unit' | 'method' | 'table';
  label: string;
  file?: string;
  /**
   * ★★★ v16：相对中心的方向 —— 上游（被谁调）/ 下游（调了谁）。
   *
   *   ★ 只在方法级视图里有意义。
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
  /** ★ 细粒度角色 */
  role?: Role;
  /** ★ 距离中心的跳数 —— 0 = 选中项本身 */
  depth: number;
  /** ★ 这个节点出现在哪些链路上 */
  chainIds?: string[];
  tableKey?: string;
  /** 数据库列数（表节点） */
  columnCount?: number;
  /**
   * ★★★ 方法维度 —— 这个节点代表的方法。
   *
   *   ★ 缺失 = 方法级解析失败，UI 降级为纯文件节点。
   */
  method?: MethodRef;
  /**
   * ★ 同文件的其它方法 —— 灰显占位，不展开。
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
   * ★★★ v13：这个节点在主干里的**位置**。
   *
   *   ★ 为什么要加这个字段（用户反馈：「选择某个入口的接口，
   *     会出现很多的功能层的 service 和持久层的 mapper」）：
   *
   *     链路的构建口径是**文件级 BFS**（最多 6 跳），
   *     而**注入边是强边**、无条件展开 ——
   *     所以 `AgentToolController` 注入的 6 个 Service
   *     会把 6 个 Service + 6 个 Mapper 全拉进链路。
   *
   *     但用户真正想看的是「**这个方法**实际走了哪几个类」。
   *
   *   ★ 三种位置：
   *     'chain'   —— 在**方法路径**上（这个接口真的经过它）
   *     'injected'—— **不在**方法路径上，只是被宿主注入了
   *                  （Controller 注入的其它 Service —— 噪声来源）
   *     'unknown' —— 判不出来（比如没有方法级信息）
   *
   *   ★ UI 用它决定：画实线框还是虚线灰框、要不要折叠。
   */
  trunk?: RelationTrunk;
  /**
   * ★★★ v16.2：**所属类** —— 方法节点所在类的显示名。
   *
   *   ★ 用户诉求：「聚焦的单元是方法，显示的是**方法对应的类包含着方法**」
   *
   *   ★ `label` 是类名，方法名在 `method.name` 里 ——
   *     这个字段让 UI 能明确区分「类名」和「方法名」。
   */
  classLabel?: string;
  /**
   * ★★★ v29：**类内自引用** —— 「这个类的方法调了自己类的方法」。
   *
   *   ★ 场景：`PoolService#list` 调了 `PoolService#memberCounts` ——
   *     类去重后它们在**同一个框**里，
   *     画布上就看不到「它们之间有调用」了 ——
   *     自引用边会变成「自己连自己」，视觉上等于消失。
   *
   * ★★★ v31：**结构化** —— `{ from: 'list', to: 'memberCounts' }`
   *   前端在类框**内部**画「主线 + 折返箭头」，
   *   从「list」那一行指到「memberCounts」那一行。
   */
  selfRefs?: { from: string; to: string }[];
}

/**
 * ★★★ v13：节点在主干里的位置。
 *
 *   ★ 'chain'   —— 在方法路径上（链路的业务环节）
 *   ★ 'injected' —— 被宿主注入，但不在方法路径上
 *   ★ 'unknown' —— 判不出来
 *   ★ 'barrier' —— ★★★ v16.2：共享横切设施（UserContext / ApiResponse …）
 *                   —— 在链路上，但不是链路的业务环节，只是「环境」
 */
export type RelationTrunk = 'chain' | 'injected' | 'unknown' | 'barrier';

/**
 * ★★★ v32：**UML 关系类型** —— 六种标准类关系。
 *
 * ★ 对照 uml.md 的关系表：
 *   继承（泛化）→ `extends`      实现 → `implements`
 *   组合        → `composition`  聚合 → `aggregation`
 *   关联        → `association`  依赖 → `code`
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
  kind: RelationEdgeKind;
  via?: string;
  /** ★ 相对于中心的方向 */
  direction: 'out' | 'in';
  /**
   * ★★★ v9：**方法级**的边 —— 「A.foo() 调了 B.bar()」。
   *
   *   ★ 只在跨层的方法级边上出现；
   *     UI 用它给连线标注「调了哪个方法」。
   */
  method?: {
    from: string;
    to: string;
  };
}

/**
 * ★★★ v12：信息密度 —— 用户真正控制的旋钮。
 *
 *   ★ 不是「跳数」的别名 —— 是**信息类别**的门控开关：
 *     compact  精简 —— 只画主干三层 + 方法签名
 *     standard 标准 —— 主干三层 + 数据体 + 数据流转线
 *     full     完整 —— 再加上支撑层和全部挂载线
 */
export type RelationDensity = 'compact' | 'standard' | 'full';

/**
 * ★★★ v16：**粒度** —— 「看清到哪一层」。
 *
 *   ★ 和密度（`RelationDensity`）**正交**：
 *     密度管「显示多少信息」，粒度管「节点画到多细」。
 *
 *   method —— 方法级：一个方法一个框，边带方法名
 *   class  —— 类级：一个类一个框（方法聚合进类框）
 *   mixed  —— 混合（默认）：方法框为主，混入类框
 */
export type RelationGranularity = 'method' | 'class' | 'mixed';

/**
 * ★★★ v16.2：**显示层级** —— 「我要看多详细」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 这是新的一轴，取代「粒度 × 密度」两个正交开关
 * ══════════════════════════════════════════════════════════════
 *
 *   用户反馈：「这里的粒度和密度如何优化……
 *     我想一方面控制显示的内容的层级，
 *       比如是否显示具体数据体和支撑层」
 *
 *   ★ 原来两个轴语义重叠（都控制「显示多少」），
 *     组合出 9 种状态，但用户真正想要的只有几个**完整场景**。
 *
 *   四档（从聚焦到发散）：
 *
 *   | 档位  | 节点    | 数据体 | 支撑层 | 场景                 |
 *   |-------|---------|--------|--------|----------------------|
 *   | chain | 方法框  | ✗      | ✗      | 追一条具体调用链     |
 *   | flow  | 方法框  | ✓      | ✗      | 看数据怎么流         |
 *   | class | 类框    | ✗      | ✗      | 看模块依赖全景       |
 *   | full  | 类框+方法 | ✓    | ✓      | 看完整影响面         |
 *
 * ★ `detail` 传了就用它；没传则回落到旧的
 *   `density` + `granularity`（映射见 `detailFromLegacy`）。
 */
export type RelationDetail = 'chain' | 'flow' | 'dense' | 'class' | 'full';

/**
 * ★★★ v29：**显示开关** —— 「显示什么」的**自由组合**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么从「档位」升级成「开关」
 * ══════════════════════════════════════════════════════════════
 *
 *   旧的五档（`RelationDetail`）是**加法**的 ——
 *   用户想要的组合远不止五档：
 *     · 类框 + 数据体（不要支撑层）
 *     · 方法框 + 数据体 + 支撑层（不要辅助方法）
 *     · 类框 + 数据体 + 字段（不要方法行）
 *
 *   ★ 用户原话（v29）：
 *     「关于数据体、基础设施、辅助方法、字段，
 *       都增加选择框在 rc-toolbar 让用户自由选择需要展示什么」
 *
 *   ★ 所以新增这组**独立开关** ——
 *     `RelationDetail` 保留为**向后兼容的快捷档位**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 走 HTTP 时怎么传
 * ══════════════════════════════════════════════════════════════
 *
 *   位掩码字符串：`?detail=method|data|support|helper|fields`
 *   （竖线分隔，每个开关一个词）
 *
 *   ★ 与五档**共存** —— 按参数内容分流：
 *     `?detail=full`               → 五档
 *     `?detail=method|data|fields`  → 开关组
 */
export interface DetailFlags {
  /** ★ 节点形态 —— 'method' 一个方法一个框 / 'class' 一个类一个框 */
  nodeKind: 'method' | 'class';
  /** ★ 数据体（PO / VO / DTO / Request） */
  data: boolean;
  /** ★ 基础设施 / 支撑层（util / converter / context / 配置） */
  support: boolean;
  /** ★ 方法级边 —— 连线上标出「调了哪个方法」 */
  methodEdges: boolean;
  /**
   * ★ 辅助方法 —— 「内部细节，不是对外契约」。
   *
   * ★ **关掉 = 辅助方法完全不出现**（树和画布都看不到）。
   *   开 = 出现但**淡显**。
   */
  helper: boolean;
  /**
   * ★ 字段 —— 只控制**数据体框里字段行**的显示。
   */
  fields: boolean;
  /**
   * ★ 类去重 —— 「一个类只显示一次」。
   *
   * ★ 开启后同一个类的所有方法合并成**一个类框**，
   *   框里列出链路上出现过的所有方法。
   *   ★ **已废弃** —— 现在**恒定合并**。
   *
   *   ★ 保留是为了向后兼容：旧客户端传 `mergeClasses` 不至于 400，
   *     新内核忽略它的值。真正的行为由内核里的**无条件合并**决定。
   */
  mergeClasses: boolean;
}

/**
 * ★ 所有开关的默认值 —— 「标准」那一档。
 *
 * ★ 这是协议的**默认值定义** —— 内核与客户端共用一份，
 *   避免两边各写一套导致「客户端解析出来的开关 ≠ 内核的默认」。
 */
export const DEFAULT_DETAIL_FLAGS: DetailFlags = {
  nodeKind: 'method',
  data: true,
  support: false,
  methodEdges: false,
  helper: true,
  fields: true,
  // ★ 类去重**恒定生效** —— 这个值只是兼容占位
  mergeClasses: true,
};

/**
 * ★★★ v29：开关组 → 位掩码字符串（**完整快照**）。
 *
 *   `method|data|-support|-helper|fields|-methodEdges|-mergeClasses`
 *
 *   ★ 每个开关都出现 —— 关的带 `-` 前缀（保证可逆）。
 */
export function flagsToQuery(flags: DetailFlags): string {
  const parts: string[] = [flags.nodeKind];
  parts.push(flags.data ? 'data' : '-data');
  parts.push(flags.support ? 'support' : '-support');
  parts.push(flags.methodEdges ? 'methodEdges' : '-methodEdges');
  parts.push(flags.helper ? 'helper' : '-helper');
  parts.push(flags.fields ? 'fields' : '-fields');
  parts.push(flags.mergeClasses ? 'mergeClasses' : '-mergeClasses');
  return parts.join('|');
}

/**
 * ★★★ v29：位掩码字符串 → 开关组。
 *
 *   ★ 支持两种写法：
 *     ① 完整快照：`method|data|-support|-helper|fields`
 *        —— `-` 前缀 = 明确关闭
 *     ② 简写：`method|data|support`
 *        —— 只列出「开着的」，没列的 = 默认值
 *
 *   ★ 解析不出任何已知开关 → undefined（让调用方回落旧逻辑）。
 */
export function flagsFromQuery(raw: string): DetailFlags | undefined {
  if (!raw) return undefined;
  const parts = raw
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return undefined;

  const flags: DetailFlags = { ...DEFAULT_DETAIL_FLAGS };
  let matched = false;

  for (const rawPart of parts) {
    const off = rawPart.startsWith('-');
    const p = off ? rawPart.slice(1) : rawPart;
    switch (p) {
      case 'method':
        flags.nodeKind = 'method';
        matched = true;
        break;
      case 'class':
        flags.nodeKind = 'class';
        matched = true;
        break;
      case 'data':
        flags.data = !off;
        matched = true;
        break;
      case 'support':
        flags.support = !off;
        matched = true;
        break;
      case 'methodEdges':
        flags.methodEdges = !off;
        matched = true;
        break;
      case 'helper':
        flags.helper = !off;
        matched = true;
        break;
      case 'fields':
        flags.fields = !off;
        matched = true;
        break;
      case 'mergeClasses':
        flags.mergeClasses = !off;
        matched = true;
        break;
      default:
        break;
    }
  }
  return matched ? flags : undefined;
}

/** ★ 关联视图 —— 选中一个点之后的完整上下文。 */
export interface RelationView {
  /** 中心节点 */
  center: RelationNode;
  /** 全部可达节点 */
  nodes: RelationNode[];
  edges: RelationEdge[];
  /** ★ 分组 —— 按层归拢 */
  groups: { layer?: Layer; label: string; nodes: RelationNode[] }[];
  /** 涉及的表 */
  tables: RelationNode[];
  /** ★ 涉及的入口 */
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
   *   ★ 用户要的是「create(DTO) 里显示对应 DTO 是什么，
   *     然后一条线链接到 DTO 的 UNIT 对象」——
   *     这条线要能回答「**哪个方法**把这个 DTO 带进来的」。
   */
  fromMethod?: string;
  /** ★★★ v12：下游那个**消费这个数据体的方法**。 */
  toMethod?: string;
  /** ★★★ v12：宿主里**用到了这个支撑对象的方法**。 */
  hostMethod?: string;
}

// ══════════════════════════════════════════════════════════
// 入口 / 链路
// ══════════════════════════════════════════════════════════

/**
 * ★★★ 入口种类 —— 这个入口是什么形态的。
 *
 *   http          HTTP 接口（前后端都是）
 *   frontend-route 前端路由（也是 http，只是栈不同）
 *   rpc / mq / schedule / cli / websocket / hook …
 */
export type EntryKind =
  | 'http'
  | 'rpc'
  | 'mq'
  | 'schedule'
  | 'cli'
  | 'websocket'
  | 'hook'
  | 'frontend-route'
  | 'other';

export interface Entry {
  id: string;
  projectId: string;
  stack: Stack;
  /** ★ 入口种类 */
  kind: EntryKind;
  label: string;
  path?: string;
  method?: HttpMethod;
  ownerUnitId?: string;
  /**
   * ★★★ 承载实现的方法名 —— 「这个接口是哪个方法实现的」。
   *
   *   ★ 方法级链路的锚点 —— 缺失时链路降级为文件级。
   */
  handler?: string;
  directUnitIds: string[];
  counterparts?: string[];
  permission?: string;
  meta?: Record<string, string>;
}

/** 链路层 —— 与 IR 的 `Layer` 一致。 */
export type ChainLayer = Layer;

export interface ChainNode {
  unitId: string;
  layer: ChainLayer;
  label: string;
  file: string;
  next: string[];
  /**
   * ★★★ 方法维度 —— 链路上代表的方法。
   *
   *   ★ 缺失 = 方法级解析失败，UI 降级为纯文件节点。
   */
  method?: MethodRef;
  /**
   * ★ 同文件里的其它方法 —— 灰显占位，不展开。
   */
  siblings?: MethodRef[];
}

/**
 * ★ 周边单元 —— 属于某一层，但不在纵向链上。
 */
export interface Peripheral {
  unitId: string;
  /**
   * ★ 它属于哪一层 —— undefined 表示「横切」，不属于任何一层。
   */
  layer?: ChainLayer;
  kind: PeripheralKind;
  via: string;
}

/** 周边类型 —— 「以什么方式参与这条链路」。 */
export type PeripheralKind = 'cache' | 'util' | 'config' | 'mq' | 'remote' | 'other';

/**
 * @deprecated 用 `Peripheral`。
 */
export type Satellite = Peripheral;

export interface Chain {
  id: string;
  projectId: string;
  stack: Stack;
  entryId: string;
  label: string;
  path?: string;
  method?: HttpMethod;
  layers: ChainNode[];
  /**
   * ★★★ 入口方法 —— 这个入口对应的是哪个方法。
   *
   *   例：`GET /auth/login` → `AuthController#login`
   */
  entryMethod?: MethodRef;
  /**
   * ★★★ 方法级调用边 —— 这条链路上的方法调用。
   *
   *   ★ 只收两端都在链路上的边。
   *   ★ 文件级降级的边也带进来（via='fallback'），UI 用不同样式区分。
   */
  methodEdges?: MethodEdge[];
  /**
   * ★ 数据结构 —— 在层间流动的载体，**不占层**。
   *
   *   PO / DTO / VO / Entity / Request / Response 都归这里。
   */
  data?: ChainNode[];
  /**
   * @deprecated 用 `data` —— 不再区分 contracts / entities。
   */
  contracts?: ChainNode[];
  /**
   * @deprecated 用 `data` —— 同上。
   */
  entities?: ChainNode[];
  satellites: Satellite[];
  /**
   * ★★★ v10：横切挂载点 —— 「数据体 / 工具挂在链路的哪一段」。
   *
   *   ★ 数据体（domain='data'）—— 挂在**两节点之间**：
   *     { from: 'NewsService', to: 'NoticeMapper', unitId: 'NoticePO' }
   *
   *   ★ 支撑层（domain='support'）—— 挂在**某节点旁边**：
   *     { host: 'NoticeMapper', unitId: 'Step4Converter' }
   */
  mounts?: CrossCutMount[];
  counterparts?: string[];
}

/**
 * ★★★ v10：横切挂载点 —— 「数据体 / 工具挂在链路的哪里」。
 */
export interface CrossCutMount {
  /** 被挂载的单元 id */
  unitId: string;
  /** 挂载的域 —— data（流动）/ support（旁挂） */
  domain: 'data' | 'support';
  /** 支撑层：挂在谁身上 */
  host?: string;
  /** 数据体：从谁流向谁 */
  from?: string;
  /** 数据体：流向谁 */
  to?: string;
  /** 细分类型 */
  kind?: string;
  /** 挂载的依据 */
  via: string;
  confidence?: number;
}

// ══════════════════════════════════════════════════════════
// 关系层 / 粗分类 / 领域层
// ══════════════════════════════════════════════════════════

export type LinkKind =
  /** 前端调用后端（HTTP 路径匹配） */
  | 'http'
  /** 代码访问数据库表 */
  | 'table'
  /** 代码引用代码（import / 调用） */
  | 'code'
  /** 跨工程引用 */
  | 'project';

export interface Link {
  from: string;
  to: string;
  kind: LinkKind;
  via?: string;
  confidence: number;
  fromStack?: Stack;
  toStack?: Stack;
  fromFile?: string;
  toFile?: string;
  tableKey?: string;
  note?: string;
}

export type TaxonomyDimension =
  | 'cluster'
  | 'stack'
  | 'module'
  | 'layer'
  | 'package'
  /** ★ 待二次分类（静态规则判不出的单元） */
  | 'unclassified';

export interface TaxonomyDimensionDef {
  id: TaxonomyDimension;
  label: string;
  enabled?: boolean;
  depth?: number;
  primary?: boolean;
  hint?: string;
}

export interface TaxonomyGroup {
  id: string;
  dimension: TaxonomyDimension;
  label: string;
  path: string;
  projectId?: string;
  stack?: Stack;
  unitCount: number;
  breakdown: Record<string, number>;
  routeCount: number;
  tableCount: number;
  children?: string[];
  parent?: string;
  tables?: string[];
  chainIds?: string[];
  entryIds?: string[];
  internalLinkCount?: number;
  coverage?: { frontend: number; backend: number; database: number };
  roles?: { entrypoint?: string[]; core?: string[]; storage?: string[]; other?: string[] };
  confidence?: number;
  unitIds?: string[];
  counterparts?: string[];
}

export interface TaxonomyIndex {
  version: 1;
  generatedAt?: string;
  dimensions: TaxonomyDimensionDef[];
  groups: TaxonomyGroup[];
}

export type DomainStatus = 'proposed' | 'confirmed' | 'rejected';

export interface DomainMember {
  unitId: string;
  file: string;
  stack?: Stack;
  projectId?: string;
  role?: Role;
  belong?: Belong;
}

export interface Domain {
  id: string;
  name?: string;
  summary?: string;
  purpose?: string;
  status: DomainStatus;
  members: DomainMember[];
  tables?: string[];
  routes?: { method: string; path: string }[];
  rationale?: string;
  evidence?: string[];
  confirmedBy?: 'agent' | 'human';
  confirmedAt?: string;
  updatedAt?: string;
}

export interface DomainIndex {
  version: 1;
  updatedAt?: string;
  domains: Domain[];
  proposals?: Domain[];
}

export interface DomainChain {
  method?: string;
  path?: string;
  frontend?: string;
  backend?: string;
  tables?: string[];
  confidence: number;
}

export interface DomainView {
  domain: string;
  name?: string;
  summary?: string;
  status?: DomainStatus;
  rationale?: string;
  frontend: {
    files: string[];
    units: DomainMember[];
    routes: { method: string; path: string; file?: string }[];
  };
  backend: {
    files: string[];
    units: DomainMember[];
    routes: { method: string; path: string; file?: string }[];
  };
  database: {
    tables: {
      key: string;
      schema?: string;
      columns?: { name: string; type: string; primaryKey?: boolean }[];
      usedBy?: string[];
    }[];
  };
  others?: { stack: Stack; files: string[]; units: DomainMember[] }[];
  chains: DomainChain[];
  stats: {
    units: number;
    frontendFiles: number;
    backendFiles: number;
    tables: number;
    chains: number;
  };
}

// ══════════════════════════════════════════════════════════
// 数据库连接
// ══════════════════════════════════════════════════════════

export type ConnectionDriver =
  | 'postgres'
  | 'mysql'
  | 'mariadb'
  | 'sqlserver'
  | 'sqlite'
  | 'clickhouse'
  | 'redshift'
  | 'custom';

export type ConnectionField = 'host' | 'port' | 'database' | 'user' | 'password' | 'file' | 'dsn';

export interface ConnectionProfile {
  version: 1;
  driver: ConnectionDriver;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  file?: string;
  security?: string;
  params?: Record<string, string>;
  dsn?: string;
}

export interface DsnExample {
  label: string;
  example: string;
}

export interface DriverInfo {
  id: ConnectionDriver;
  label: string;
  scheme?: string;
  defaultPort?: number;
  fields: ConnectionField[];
  security?: {
    label: string;
    options: { value: string; label: string }[];
    local: string;
    remote: string;
  };
  note?: string;
  schemaHint?: string;
}

// ══════════════════════════════════════════════════════════
// 数据库 / 目录
// ══════════════════════════════════════════════════════════

export interface Database {
  id: string;
  name?: string;
  driver?: string;
  endpoint?: string;
  defaultSchema?: string;
  tblsPath?: string;
  lastSnapshotAt?: string;
  tableCount?: number;
  lastError?: string;
}

export interface Snapshot {
  db: string;
  generatedAt?: string;
  source?: string;
  tables: {
    key: string;
    schema?: string;
    comment?: string;
    columns: { name: string; type: string; primaryKey?: boolean; nullable?: boolean }[];
    relations?: { from: string[]; to: string[]; toTable: string }[];
  }[];
}

export interface DirListing {
  cwd: string;
  parent?: string;
  roots?: string[];
  entries: { name: string; path: string; hasChildren: boolean }[];
}

export interface PickAnchor {
  /** 触发按钮在屏幕上的左上/左下角参考 X（CSS/逻辑像素） */
  x: number;
  /** 触发按钮在屏幕上的底部参考 Y（CSS/逻辑像素） */
  y: number;
}

export interface PickResult {
  path?: string;
  cancelled: boolean;
  error?: string;
}

// ══════════════════════════════════════════════════════════
// 服务发现（内核写入，客户端只读）
// ══════════════════════════════════════════════════════════

export interface DaemonInstance {
  id: string;
  pid: number;
  port: number;
  host: string;
  root: string;
  name?: string;
  startedAt: string;
}

export interface DiscoveredInstance extends DaemonInstance {
  healthy: boolean;
}

// ══════════════════════════════════════════════════════════
// 通用响应包络
// ══════════════════════════════════════════════════════════

export type {
  ClassificationEvidence,
  ClassificationTarget,
  ClassificationDecision,
  ClassificationTrace,
  ClassificationQueueItem,
} from '../../engine/classify/index.js';

export type { PlanFile, PlanModule } from '../../engine/planning/index.js';

export type { ProfileMeta, ProfileSelection } from '../../kernel/taxonomy/profiles/index.js';

export {
  CATEGORY_META,
  categoryLabel,
  buildProjectTree,
  displayName,
  type TreeCategory,
  type TreeItem,
  type TreeGroup,
  type TreeCategoryNode,
  type ProjectTree,
  type BuildTreeOptions,
} from '../../engine/views/projectTree.js';

/** 内核统一错误响应 —— 客户端据此抛错。 */
export interface ErrorResponse {
  error: string;
}
