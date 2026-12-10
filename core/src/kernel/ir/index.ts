/**
 * 统一中间模型（IR）—— 全内核的地基。
 *
 * 设计约束（见 docs/level2/Codial第二阶段设计.md §6）：
 *   1. 本文件**零依赖**（不 import 任何其它模块），是依赖图的叶子；
 *   2. 所有技术栈的适配器（StackAdapter）产出同一套 CodeUnit / Entry / Chain；
 *   3. 结构字段与语义字段分离 —— 前者扫描器独占写，后者只有 Agent/人能写。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 技术栈无关化（v2）
 * ══════════════════════════════════════════════════════════════
 *
 * v1 把技术栈写死在 `Side = 'java' | 'python' | 'vue'` 里，
 * 导致加 React / Go / .NET 就要改核心。v2 拆成两层：
 *
 *   Stack  —— 技术栈标识（自由字符串）：'java' / 'python' / 'vue' / 'react' / 'go' …
 *   Role   —— 语义角色（封闭枚举）：这个单元在**链路**里处于哪一层
 *
 * 「跨技术栈统一」靠的是 **Role**，不是 Stack。
 * 一个 Java Controller 和一个 React 页面，Stack 不同，
 * 但都是链路的入口层（entry），所以能对齐。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v3：把「层」和「是什么」拆成两个正交维度（2026-12）
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 之前的问题：
 *   `Role` 一个枚举里混了两种完全不同的问题：
 *
 *     'entity'  / 'contract'  →  「这是什么东西」（PO / DTO / VO）
 *     'entry'   / 'business'  →  「它在链路的哪一格」
 *
 *   两者正交，却塞进同一个枚举 —— 于是：
 *     · PO（数据结构）被当成「持久层」的一部分；
 *     · `ChainLayer` 里留了个永不出现的 'entity' 死值
 *       （ROLE_TO_LAYER 里 entity: undefined）；
 *     · 为容纳不符合三层的结构，roles.ts 只能写特判 + 名字黑名单。
 *
 * ★ 现在的模型：
 *
 *   Category —— 「这是什么」：data（数据结构）/ component（实现）/ support（横切）
 *   Layer    —— 「在链路的哪一格」：entry / function / foundation / ui / request
 *
 *   ★ 数据结构（PO / DTO / VO / BO / Entity / Request / Response）
 *     **不占层** —— 它们是**层与层之间流动的数据载体**，
 *     就像函数参数从一个函数流向另一个函数。
 *
 *   ★ 三层主结构（后端）：
 *     入口层   Controller / Router / CLI / MQ Consumer
 *     功能层   Service / UseCase / Handler / Runtime
 *     基础层   Mapper / Repository / RedisClient / Feign / MQ / SDK
 *
 *   前端另有两条（不是后端三层）：
 *     界面层   View / Page / Component
 *     请求层   api.ts / client.ts（往上游调用）
 */

// ════════════════════════════════════════════════════════════
// 基础枚举
// ════════════════════════════════════════════════════════════

/**
 * 技术栈标识 —— 自由字符串，由适配器声明。
 *
 * ★ 不再是封闭枚举：加一个技术栈 = 写一个 adapter，核心不动。
 */
export type Stack = string;

/**
 * ★ 前端技术栈清单 —— 用于区分「前端单元」与「后端单元」。
 *
 *   为什么需要它：前端路由（/agent/models）和后端接口（/api/agent/models）
 *   要能对齐成一条链路，但后端 Controller 的 role 也是 'entry'，
 *   所以不能靠 role 判断前后端，只能靠 stack。
 *
 *   新增前端框架时往这里加一项即可。
 */
export const FRONTEND_STACKS: ReadonlySet<Stack> = new Set<Stack>([
  'vue',
  'react',
  'angular',
  'svelte',
  'solid',
  'next',
  'nuxt',
]);

/**
 * ★ 判断一个技术栈是否为前端。
 */
export function isFrontendStack(stack: Stack): boolean {
  return FRONTEND_STACKS.has(stack);
}

/**
 * ★★★ 单元类别 —— 「这是什么」。
 *
 *   与 Layer 正交：一个 category='data' 的单元**没有层**。
 */
export type Category =
  /**
   * ★ 数据结构 —— PO / DTO / VO / BO / Entity / Request / Response。
   *
   *   它们是**层与层之间流动的载体**，不是链路上的一个实现步骤。
   *   所以没有 layer —— 只有在链路上被「带过」时才作为契约出现。
   */
  | 'data'
  /** 实现单元 —— Controller / Service / Mapper / Component（占层） */
  | 'component'
  /** 横切单元 —— Util / Config / Cache / MQ（占层或作周边） */
  | 'support'
  /**
   * ★★★ v25：**未分类** —— 规则判不出层归属的单元。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 为什么要有这一类（用户原话）
   * ══════════════════════════════════════════════════════════════
   *
   *   「如果有存在可能分类不准的，不应该随意分类，
   *     而是增加一个未分类目录，专门收纳分类规则无法分类的对象或者类等、
   *     后续让 agent 来分类划分而不是乱分类，宁缺毋滥」
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 核心原则：**宁缺毋滥**
   * ══════════════════════════════════════════════════════════════
   *
   *   ★ 为什么「猜一个错的」比「不判」更糟：
   *     错的分类会**沉淀进事实层** ——
   *     它会出现在链路上、出现在画布上、出现在 Agent 的上下文里，
   *     影响下游的每一个判断，而且**没人知道它是错的**。
   *
   *     不判 → 它进「未分类」目录 → Agent 结合工程设计 + 人类意图二次规划。
   *
   * ★ 与 `support/unknown` 的区别：
   *   `support/unknown` 是**判定过程**的中间态（还没定层）；
   *   `unclassified` 是**判定结束后的最终结论**（确实定不了）。
   *
   * ★ 它没有 layer —— 因为「说不清在哪一层」正是它的定义。
   */
  | 'unclassified';

/**
 * ★★★ 链路层 —— 「在链路的哪一格」。
 *
 *   ★★★ v4：统一成**四分类**（含数据体）★★★
 *
 *   三层主结构（后端 + 前端通用）：
 *     入口层   Controller / Router / CLI / MQ Consumer / 定时任务 / 前端路由
 *     功能层   Service / UseCase / Handler / Runtime / 前端页面 / 组件 / store
 *     基础层   Mapper / Repository / RedisClient / Feign / MQ / SDK / api.ts
 *
 *   ★ `foundation`（基础层）装的是「访问外部资源的技术实现」：
 *     数据库（Mapper/Repository）、缓存（Redis）、消息（MQ）、
 *     外部服务（Feign/gRPC/HTTP client）、第三方 SDK。
 *
 *     这与 DDD 的 Infrastructure 语义一致，但**不要求读者懂 DDD** ——
 *     「基础层」描述的是**位置**（离核心最远），不是内容。
 *
 * ★ v3 里的 'ui'（界面层）/ 'request'（请求层）已取消 ——
 *   原因：**前后端必须用同一套层名**，四分类才能横向对比。
 *
 *     前端页面 → 功能层（与后端 Service 对齐）
 *     前端 api.ts → 基础层·远程（与后端 Feign / Mapper 对齐）
 *
 * ★ 数据体（PO / DTO / VO）是 category='data' —— **不占层**。
 */
export type Layer =
  /** 入口层：Controller / Router / CLI / MQ Consumer / 定时任务 / 前端路由 */
  | 'entry'
  /** 功能层：Service / UseCase / Handler / Runtime / 前端页面组件 */
  | 'function'
  /** 基础层：Mapper / Repository / RedisClient / Feign / MQ / SDK / api.ts */
  | 'foundation';

/**
 * ★★★ 语义角色 —— 一个单元的完整定位。
 *
 *   为什么不是单一字符串：
 *     「这是 PO」（category）和「它在功能层」（layer）是两个正交的问题。
 *     数据结构只有 category，没有 layer。
 */
export interface Role {
  /** 它是什么 */
  category: Category;
  /** 它在链路的哪一格 —— category='data' 时为 undefined */
  layer?: Layer;
  /**
   * ★ 基础层内部的细分 —— 「访问的是哪一类外部资源」。
   *
   *   同属基础层，但语义差别很大：
   *     storage —— 自有数据库（Mapper / Repository）
   *     cache   —— 缓存（Redis / Memcached）
   *     mq      —— 消息队列（Kafka / RabbitMQ）
   *     remote  —— 外部服务（Feign / gRPC / 第三方 HTTP）
   *
   *   只有 category='support' 且 layer='foundation' 时有值。
   */
  foundationKind?: FoundationKind;
  /**
   * ★★★ 横切细分 —— 「它是哪一类横切」。
   *
   *   ★ 为什么需要它：
   *     category='support' 里面有两种完全不同的东西：
   *
   *       ① 已判定的横切 —— Util / Helper / Config（名字或注解已经说明了）
   *          → 不该再被「谁调用我」改判
   *       ② 判不出的 —— 一个叫 `task/service.py` 的文件，
   *          注解没有、名字也没有，靠**位置**才能定层
   *          → 应该被 refineRoles 修正
   *
   *     没有这个标记，两者在 refineRoles 里长得一样 ——
   *     于是「工具类被 Controller 引用」会被误判成功能层。
   */
  supportKind?: SupportKind;
  /**
   * ★★★ 角色来源 —— 「这个层是怎么定出来的」。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 为什么需要它
   * ══════════════════════════════════════════════════════════════
   *
   * 分层判据的**可靠度**差异极大，必须记录来源，
   * 否则低可靠度的判定会「一锤定音」，永远无法被纠正。
   *
   *   fact    —— 语法级事实（注解 / 装饰器 / 资源命令）
   *               → ★ 不可改 —— 这是硬事实
   *   graph   —— 图结构（入口拓扑 / 谁调用我）
   *               → 可被更强的证据纠正
   *   name    —— 命名约定（*Service / *Mapper）
   *               → ★ 最弱 —— 随时可以被纠正
   *   guess   —— 目录约定 / 兜底
   *               → ★ 最弱
   *
   * ★ v4 的核心改进：
   *   旧实现里，「名字猜出来的层」和「注解确认的层」**无法区分** ——
   *   于是 `roleFromName` 的错误永远不会被 `refineRoles` 纠正。
   *   现在有了这个标记，`refineRoles` 可以**只改可改的**。
   */
  roleSource?: RoleSource;
}

/**
 * ★ 角色来源 —— 可靠度从高到低。
 */
export type RoleSource =
  /** 语法/框架硬事实 —— 路由注解 / 存储契约 / 出站契约 / 直接资源操作。不可自动推翻。 */
  | 'fact'
  /** 代码结构事实 —— 纯字段数据体 / 无状态工具类 / 常量枚举 / 异常 / 进程入口。 */
  | 'structure'
  /** 图结构与依赖传导 —— 依赖拓扑 / 继承传递 / 拓扑形状 / held 推导。可被更强证据推翻。 */
  | 'graph'
  /** 框架弱提示 —— @Service / @Component（容器托管提示），可被强结构或拓扑推翻。 */
  | 'framework-hint'
  /** Agent 二次分类覆盖 —— 静态管道不得覆盖。 */
  | 'agent'
  /** 开发者人工标注 —— 最高优先级，不可自动覆盖。 */
  | 'human'
  /** 兼容保留：已废弃命名约定。 */
  | 'name'
  /** 兜底 / 未解决猜测。最弱。 */
  | 'guess';

/** RoleSource 证据优先级 —— 数值越大权威性越高。 */
export const ROLE_SOURCE_PRIORITY: Record<RoleSource, number> = {
  human: 60,
  agent: 50,
  fact: 40,
  structure: 35,
  graph: 25,
  'framework-hint': 15,
  name: 5,
  guess: 0,
};

/** 取角色来源的优先级分数（未设置按 guess=0 处理）。 */
export function roleSourcePriority(source?: RoleSource): number {
  return source ? (ROLE_SOURCE_PRIORITY[source] ?? 0) : 0;
}

/** 横切细分 —— 横切单元的具体种类。 */
export type SupportKind =
  /** 工具类 —— 纯函数工具 */
  | 'util'
  /** 配置 */
  | 'config'
  /** 其它 / 判不出 */
  | 'unknown';

/** 基础层细分 —— 外部资源的种类。 */
export type FoundationKind = 'storage' | 'cache' | 'mq' | 'remote' | 'sdk';

/**
 * ★ 语义角色的简写构造 —— 便于在扫描器里一行写出来。
 *
 * ★ `source` —— 角色来源标记 —— 决定它**能不能被 refineRoles 纠正**。
 */
export function role(layer: Layer, source?: RoleSource): Role;
export function role(category: Category, source?: RoleSource): Role;
export function role(spec: Layer | Category, source?: RoleSource): Role {
  // ★★★ v25：`unclassified` 是**类别**，不是层 —— 它没有 layer。
  if (spec === 'data' || spec === 'support' || spec === 'component' || spec === 'unclassified') {
    return source ? { category: spec, roleSource: source } : { category: spec };
  }
  return source
    ? { category: 'component', layer: spec, roleSource: source }
    : { category: 'component', layer: spec };
}

/**
 * ★ 基础层角色 —— 带细分的构造。
 *
 * ★★★ v17：category 从 'support' 改成 'component' ★★★
 *
 *   ★ 为什么要改：
 *     之前基础层的 category 是 'support' —— 于是「基础层」和「横切支撑层」
 *     共用了同一个 category，代码里到处是双重否定：
 *
 *         u.role.category === 'support' && !u.role.layer   // 「真横切」
 *
 *     改后语义变成**单条件**：
 *
 *         isCrossCut(r)    = r.category === 'support'    // 横切（工具/配置）
 *         isFoundation(r)  = r.category === 'component' && r.layer === 'foundation'
 *
 *   ★ 三个 category 的语义（互斥且完备）：
 *     component —— 有实现的单元（**占层**：entry/function/foundation）
 *     data      —— 层间流动的载体（**不占层**）
 *     support   —— 横切单元（**不占层**）
 */
export function foundationRole(kind: FoundationKind, source?: RoleSource): Role {
  return source
    ? { category: 'component', layer: 'foundation', foundationKind: kind, roleSource: source }
    : { category: 'component', layer: 'foundation', foundationKind: kind };
}

/**
 * ★★★ 判断一个角色是「真横切」—— 支撑层（工具 / 配置）。
 *
 * ★ 单条件判定 —— 取代到处散落的
 *   `role.category === 'support' && !role.layer` 双重否定。
 *
 * ★ 基础层不算横切 —— 它的 category 是 'component'。
 */
export function isCrossCut(r: Role | undefined): boolean {
  return r?.category === 'support' && r.layer === undefined;
}

/**
 * ★★★ 判断一个角色是「基础层」。
 */
export function isFoundation(r: Role | undefined): boolean {
  return r?.category === 'component' && r.layer === 'foundation';
}

/**
 * ★ 判断一个角色是「数据体」（层间载体，不占层）。
 */
export function isData(r: Role | undefined): boolean {
  return r?.category === 'data';
}

/**
 * ★★★ v25：**未分类角色** —— 「规则判不出层归属」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 什么时候用
 * ══════════════════════════════════════════════════════════════
 *
 *   分类引擎把所有规则跑完之后，如果**仍然**没有结论 ——
 *   那就是「确实判不出来」，而不是「还没判」。
 *
 *   ★ 核心原则：**宁缺毋滥**
 *     猜一个错的，比不判更糟：
 *     错的会沉淀进事实层，越积越乱。
 *
 *   ★ 它会被送到「未分类」目录，等 Agent 结合
 *     工程设计 + 人类意图做二次规划。
 *
 * @param source 来源标记（默认 'guess' —— 它就是「兜底」的结论）
 */
export function unclassifiedRole(source: RoleSource = 'guess'): Role {
  return { category: 'unclassified', roleSource: source };
}

/**
 * ★★★ v25：判断一个角色是「未分类」。
 *
 * ★ 与 `isUnresolved` 的区别：
 *   `isUnresolved` —— 判定**过程**的中间态（support/unknown，还能被 refineRoles 改）
 *   `isUnclassified` —— 判定**结束后的结论**（真的定不了，进未分类目录）
 */
export function isUnclassified(r: Role | undefined): boolean {
  return r?.category === 'unclassified';
}

/**
 * ★ 横切角色 —— 工具类 / 配置。
 *
 * ★ 带 supportKind —— 标记「已经判定过了」，
 *   refineRoles 不会再拿「谁调用我」来改判它。
 */
export function supportRole(
  kind: Exclude<SupportKind, 'unknown'>,
  source?: RoleSource,
): Role {
  return source
    ? { category: 'support', supportKind: kind, roleSource: source }
    : { category: 'support', supportKind: kind };
}

/**
 * ★ 判不出的角色 —— 扫描阶段什么线索都没有。
 *
 * ★ 只有这种才允许 refineRoles 用「谁调用我」来定层。
 */
export function unknownRole(): Role {
  return { category: 'support', supportKind: 'unknown' };
}

/**
 * ★★★ 判断一个角色**能不能被纠正**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 这是 v4 的核心机制
 * ══════════════════════════════════════════════════════════════
 *
 *   不可纠正（硬事实）：
 *     · roleSource = 'fact'   —— 注解 / 装饰器 / 直接资源命令
 *     · supportKind 已判定     —— util / config 有自己的位置语义
 *
 *   可纠正（软判定）：
 *     · roleSource = 'name'   —— 命名约定，**随时可被事实推翻**
 *     · roleSource = 'graph'  —— 图结构推导，可被更强证据推翻
 *     · roleSource = 'guess'  —— 目录约定 / 兜底
 *     · roleSource 未设置      —— 视为 guess（保守）
 *
 * ★ 旧实现的问题：没有这个机制 →
 *   `roleFromName`（靠 `*Service` 后缀）判出来的层**永远无法被纠正**，
 *   于是「叫 OrderService 的工具类」会被永久误判成功能层。
 */
export function isCorrectable(r: Role): boolean {
  // ★ 已判定的横切 —— util / config 有自己的位置语义，不该被改判
  if (r.category === 'support' && r.supportKind && r.supportKind !== 'unknown') {
    return false;
  }
  // ★ 语法/框架硬事实、代码结构事实、Agent/人工覆盖 —— 不可被图规则自动推翻
  if (
    r.roleSource === 'fact' ||
    r.roleSource === 'structure' ||
    r.roleSource === 'agent' ||
    r.roleSource === 'human'
  ) {
    return false;
  }
  return true;
}

/**
 * 判断候选角色来源能否替换当前角色。
 *   - human / agent 永不被静态分类规则覆盖
 *   - unresolved / unclassified 可被任何有效判定填入
 *   - 否则仅允许严格更高优先级的来源替换
 */
export function canReplaceRole(current: Role, nextSource: RoleSource): boolean {
  if (current.roleSource === 'human' || current.roleSource === 'agent') return false;
  if (isUnresolved(current) || current.category === 'unclassified') return true;
  return roleSourcePriority(nextSource) > roleSourcePriority(current.roleSource);
}

/**
 * ★ 判断一个角色是否占层（即：能否出现在链路的某一格）。
 */
export function hasLayer(r: Role): r is Role & { layer: Layer } {
  return r.category !== 'data' && r.layer !== undefined;
}

/**
 * ★ 判断一个角色是否「待定」—— 等着被 refineRoles 定层。
 */
export function isUnresolved(r: Role): boolean {
  return r.category === 'support' && r.supportKind === 'unknown';
}

// ════════════════════════════════════════════════════════════
// ★★★ 方法级角色 —— 分类的真正最小单元
// ════════════════════════════════════════════════════════════

/**
 * ★★★ 方法级分类状态 —— 「这个方法分清楚了没有」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要显式状态
 * ══════════════════════════════════════════════════════════════
 *
 *   静态规则**一定会有判不出来的情况**（异构方法、动态派发、
 *   反射、纯业务计算、外部依赖无法解析……）。
 *
 *   ★ 如果这种情况被默默猜成某一层，
 *     误判会**沉淀进事实层** —— 越积越多、越改越乱。
 *
 *   ★ 所以「判不出」必须是**一等信息**：
 *     · 事实层如实记录 unresolved
 *     · 树上有独立的「其他」目录承接它们
 *     · 二次分类（Agent）拿到的就是这份待办清单
 *
 * ★ 四态的语义
 *
 *   resolved    已定论
 *               —— 语法级事实（注解 / 直接资源命令）。
 *               ★ 不可被纠正 —— 它是事实。
 *
 *   provisional 暂定
 *               —— 弱证据推导（拓扑关系）。
 *               ★ 可被更强证据推翻（Agent 二次分类会改它）。
 *
 *   unresolved  判不出
 *               —— ★ 进「其他」目录，等 Agent 二次分类。
 *               ★ **绝不猜** —— 猜错比不判更糟。
 *
 *   conflicted  证据打架
 *               —— 多个规则给出矛盾结论（注解说功能层，
 *                 结构说基础层）。
 *               ★ 需要人工 / Agent 裁决。
 */
export type ClassificationState =
  | 'resolved'
  | 'provisional'
  | 'unresolved'
  | 'conflicted';

/**
 * ★★★ 方法级分类 —— 一个方法在分类体系里的完整定位。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 与类级 `Role` 的关系：**方法级为准，类级为汇总**
 * ══════════════════════════════════════════════════════════════
 *
 *   类级 Role   = 该类方法的**加权多数派**（summarizeMethodRoles）
 *   方法级分类  = 这个方法**自己**的判定
 *
 * ★ 为什么必须下沉到方法：
 *   「判定颗粒度从类降为方法」是设计文档里明确写的。
 *   真实工程里混杂极常见：
 *
 *     @Service class OrderService {
 *       save()        → 碰 DB              → 基础层
 *       validate()    → 纯计算             → 支撑层
 *       applyPolicy() → 调别的 Service      → 功能层
 *     }
 *
 *   类级只能给**一个**答案 —— 必然错一半。
 *
 * ★ 为什么方法级**没有** `category='data'`：
 *   数据体是**类级**概念 —— 一个 DTO 类没有「方法可分类」这回事。
 *   方法级的 `layer === undefined` 就表示「不占层」（纯计算 / 配置）。
 *
 * ★ ★★ 注意命名：
 *   已有 `MethodRole`（'chain' | 'sibling'）是「方法在链路图上的位置」——
 *   和「方法在哪一层」是两回事。这里用 `MethodClassification` 避免混淆。
 */
export interface MethodClassification {
  /** 它在链路的哪一格 —— undefined 表示「不占层」（纯计算 / 配置） */
  layer?: Layer;
  /** 基础层细分 —— layer='foundation' 时有值 */
  foundationKind?: FoundationKind;
  /** 横切细分 —— layer=undefined 时区分「纯计算」与「配置」 */
  supportKind?: SupportKind;
  /**
   * ★ 判定来源 —— 决定能不能被纠正（与类级 `RoleSource` 同一套哲学）。
   *
   *   fact   —— 语法级事实（注解 / 直接资源命令）→ 不可改
   *   graph  —— 拓扑推导 → 可被更强证据推翻
   *   name   —— 命名约定 → 最弱，随时可被推翻
   *   guess  —— 目录约定 / 兜底 → 最弱
   */
  roleSource?: RoleSource;
  /** ★ 分类状态 —— 判不出就是 unresolved，不猜 */
  state: ClassificationState;
  /** ★ 证据 —— 「为什么判成这个」 */
  evidence?: string[];
  /**
   * ★★★ v26：**这是辅助方法吗** —— 「它是内部细节，不是对外契约」。
   *
   *   ★ 用户原话：
   *     「首先区分入口、功能、持久层中的**辅助方法**和**核心方法**」
   *
   *   ★ 语义：
   *     · 分类**照做**（它是什么层，仍然是有效信息）
   *     · 但**不参与**类级汇总投票
   *
   *   ★ 为什么「分类照做但不投票」：
   *     辅助方法判成支撑层是有用信息（「这是纯计算」），
   *     但它**不表达「这个类在做什么」** ——
   *     类是干什么的，由**对外契约**（核心方法）决定。
   *
   *   ★ 判据（分类期）：`private` 且无注解（语法事实）。
   *     更完整的判定（含拓扑）在 `taxonomy/helper.ts`。
   */
  helper?: boolean;
}

/**
 * ★ 方法级角色的权重 —— 用于类级汇总。
 *
 * ★ 为什么不是简单计数：
 *   一个「碰 DB 并下命令」的方法，比一个 getter 重得多。
 *   简单计数会让 `OrderService`（3 个纯 getter + 1 个 save）
 *   被汇总成支撑层 —— 但它显然是个写库的业务类。
 *
 * ★ 权重表：
 *   entry / foundation → 3   （结构性位置强证据）
 *   function           → 2
 *   support            → 1   （纯计算，最轻）
 */
export const METHOD_ROLE_WEIGHT: Record<string, number> = {
  entry: 3,
  foundation: 3,
  function: 2,
  support: 1,
};

/**
 * ★★★ 语义角色 —— ★ 跨技术栈统一的关键（v3）。
 *
 *   ★ 类型定义见上方 `Role` 接口 —— 它现在是 `{category, layer?}` 结构，
 *     而不是单一字符串。
 *
 *   迁移说明（旧 → 新）：
 *     'entry'       → { category:'component', layer:'entry' }
 *     'business'    → { category:'component', layer:'function' }
 *     'persistence' → { category:'component', layer:'foundation' }
 *     'ui'          → { category:'component', layer:'ui' }
 *     'client'      → { category:'component', layer:'request' }
 *     'entity'      → { category:'data' }        ← 不占层
 *     'contract'    → { category:'data' }        ← 不占层
 *     'cache'       → { category:'component', layer:'foundation', foundationKind:'cache' }
 *     'mq'          → { category:'component', layer:'foundation', foundationKind:'mq' }
 *     'util'        → { category:'support' }
 *     'config'      → { category:'support' }
 *     'support'     → { category:'support' }
 *
 *   ★ v17：基础层（含 cache / mq）的 category 由 'support' 改为 'component' ——
 *     让 isCrossCut() / isFoundation() 都变成单条件判定，消除双重否定。
 *     详见 `foundationRole()` 与 `isCrossCut()` / `isFoundation()`。
 */

/** 代码单元的类型。跨技术栈统一的多态枚举。 */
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
  /** 接口声明（Java interface / 抽象契约） */
  | 'interface';

/** 主次关系。primary = 本模块主场；secondary = 触碰但不主导。 */
export type Belong = 'primary' | 'secondary';

/** 模块进度状态。 */
export type ProgressStatus =
  | 'planned'
  | 'in-progress'
  | 'blocked'
  | 'done'
  | 'paused';

// ════════════════════════════════════════════════════════════
// 原子结构
// ════════════════════════════════════════════════════════════

/** HTTP 方法。 */
export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'DELETE'
  | 'PATCH'
  | 'HEAD'
  | 'OPTIONS';

/** 归一化类型 —— 用于跨语言字段比对。 */
export type NormalizedType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'array'
  | 'object'
  | 'unknown';

/** 字段（DTO / 实体 / 配置项）。 */
export interface FieldSig {
  name: string;
  /** 原始类型串（Java: `Long`；Python: `int | None`；TS: `string | null`） */
  type: string;
  /** 是否必填。Java: `@NotNull`/`@NotBlank`；Python: `Field(...)`；TS: 非可选。 */
  required?: boolean;
  comment?: string;
  /** 归一化后的类型（跨侧比对用） */
  normalizedType?: NormalizedType;
  /**
   * ★★★ v32：**字段修饰符** —— Java: `final` / `static` / `transient`。
   *
   * ★ 为什么要存它：
   *   UML 的「组合」vs「聚合」要靠它区分 ——
   *     `private final FooRepo repo;` → 组合（部分依附整体生命周期）
   *     `private FooRepo repo;`         → 聚合（可替换的独立对象）
   *
   *   ★ 没有它就只能把两者都画成聚合 —— 语义就丢了。
   *
   * ★ 其它语言留空 —— 它们没有等价的「final 字段」概念。
   */
  modifiers?: string;
}

/** 参数。 */
export interface ParamSig {
  name: string;
  type: string;
  default?: string;
  /** 参数上的注解（Java `@RequestParam`；FastAPI `Query`/`Body`/`Path`） */
  annotations?: string[];
}

/**
 * ★★★ 方法可见性 —— 「这个方法对外暴露吗」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要它
 * ══════════════════════════════════════════════════════════════
 *
 *   用户的原话：
 *     「首先区分入口、功能、持久层中的**辅助方法**和**核心方法**」
 *
 *   ★ 没有可见性，就分不出「辅助方法」和「核心方法」：
 *
 *     public  List<Map<String,Object>> listBars()      ← 核心方法（对外契约）
 *     private List<Map<String,Object>> listRows(...)  ← 辅助方法（内部细节）
 *
 *   ★ 这两者在**同一个类**里，肉眼一看就知道谁是核心；
 *     但内核把它们混在 `methods` 数组里，一视同仁。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么它是「语法级事实」而不是「推断」
 * ══════════════════════════════════════════════════════════════
 *
 *   `private` 是**源码里写着的** —— 编译器认，IDE 认，人也认。
 *
 *   ★ 相比之下「被同类调用」只是**拓扑推断**（可能被误判）：
 *     一个 `public` 的 `default` 方法只被同类调用，
 *     但它**仍然是契约**（对外可见）。
 *
 *   ★ 所以可见性是判「辅助方法」的**第一判据**，
 *     拓扑信号只是**补充判据**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 跨语言约定
 * ══════════════════════════════════════════════════════════════
 *
 *   Java    —— `public` / `protected` / `private`
 *   Python  —— `_` 前缀 = 私有（模块内可见）
 *   其它    —— 缺省视为 `public`
 */
export type MethodVisibility = 'public' | 'protected' | 'private';

/** 方法级客观结构信号（扫描期抽取）。 */
export interface MethodSignals {
  /** 是否纯读写访问器（getter / setter / equals / hashCode / toString） */
  isTrivialAccessor?: boolean;
  /** 方法体内部是否有显式事务控制 / 连接管理语句 */
  hasLocalTransaction?: boolean;
  /** 控制流分支圈复杂度粗估 */
  branchCount?: number;
}

/** 方法签名。 */
export interface MethodSig {
  name: string;
  params: ParamSig[];
  /** 返回类型（已拆包装：`R<T>` / `List<T>` / `Page<T>` → `T`） */
  returns?: string;
  /** Python `async def` → true */
  async?: boolean;
  /** 方法上的注解/装饰器名 */
  annotations?: string[];
  /**
   * ★★★ 方法可见性 —— 「它对外暴露吗」。
   *
   *   ★ 判「辅助方法 vs 核心方法」的第一判据。
   *   ★ 缺省 = `'public'`（保守：宁可当核心方法，别把契约藏起来）。
   */
  visibility?: MethodVisibility;
  /**
   * ★★★ v26：**这是「实现的细节」吗** —— 不是接口契约的一部分。
   *
   *   ★ 场景（接口 / 实现合并后）：
   *
   *     interface QuantConfigService {
   *       List<...> listBars();          ← 契约
   *     }
   *
   *     class QuantConfigServiceImpl implements QuantConfigService {
   *       public  List<...> listBars()     { return listRows(...); }
   *       private List<...> listRows(...)  { ... }   ← 实现细节，合并后挂到接口上
   *     }
   *
   *   ★ 合并后接口上会挂着实现的 private 方法 ——
   *     它们**带着真实的 calls**（方法体），
   *     丢掉的话「Service 调了什么」就少了一环。
   *
   *   ★ 所以保留，但标上 `internal: true` ——
   *     让下游知道「这是实现细节，不是对外承诺」。
   *
   *   ★ 缺省 = 契约（接口自己声明的、或实现里 public 的）。
   */
  internal?: boolean;
  /**
   * ★★ 方法级出向调用 —— 「这个方法调了谁」。
   *
   *   为什么要有：类级的 `refs` 只能回答
   *   「`PoolController` 引用了 `PoolService`」，
   *   但回答不了「**哪个方法**调的」。
   *
   *   有了它才能画出方法级的精确链路：
   *     getPools() → queryPools() → selectByCondition()
   *
   *   ★ `receiver` 是**线索**，不是结论 ——
   *   它只说明「源码里写的是 `xxx.foo()`」，
   *   `xxx` 到底是哪个类型，要靠 refs 一起看。
   */
  calls?: MethodCall[];
  /** ★ 方法级客观结构信号（扫描期抽取） */
  signals?: MethodSignals;
}

/**
 * ★ 一次方法级调用。
 *
 *   字段：
 *   · target —— 被调用的方法名（简单名，不含接收者）
 *   · owner  —— 接收者变量名（`this.poolService` → `poolService`；`this` → `this`）
 *   · receiver —— 接收者的类型线索（从字段声明 / 局部变量推断）
 */
export interface MethodCall {
  /** 被调用的方法名 */
  target: string;
  /** 接收者的变量名（`this.poolService` → `poolService`；`this` → `this`） */
  owner?: string;
  /** 接收者的类型线索（从字段声明 / 局部变量推断） */
  receiver?: string;
  /** 出现在源码里的原始形态，如 `poolService.listPools(...)` */
  raw?: string;
  /**
   * ★★★ 「同类调用」标记 —— `this.foo()` / 无接收者的 `foo()`。
   *
   *   ★ 为什么用**独立的标志位**而不是靠 owner 缺失来判断：
   *     owner 缺失也可能是「调用了一个静态导入的方法」——
   *     那种情况本类并没有声明它，不该被当成同类调用。
   */
  self?: boolean;
  /**
   * ★★★ v9：调用实参 —— 「这次调用把谁传进去了」。
   *
   *   ★ 用途：
   *     Spring/MyBatis-Plus 的常见写法是**把 Mapper 当参数传给工具方法**：
   *
   *       List<NoticePO> rows = TopN.query(noticeMapper, wrapper, n);
   *
   *     这里 `noticeMapper` 是**实参**，不是接收者 ——
   *     所以调用边只指向 `TopN.query`，
   *     `NoticeMapper` 压根不出现在 `receiver` 里。
   *
   *   ★ 有了 args，才能顺着实参找到
   *     「这个 Service 方法最终操作了哪个 Mapper 的哪个方法」。
   */
  args?: string[];
}

// ════════════════════════════════════════════════════════════
// ★★★ 方法级 IR —— 「方法是节点，文件是容器」
// ════════════════════════════════════════════════════════════

/**
 * ★★★ 方法引用 —— 一个方法的稳定标识 + 展示信息。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要它
 * ══════════════════════════════════════════════════════════════
 *
 * 之前链路只到**文件级**：
 *
 *     GET /auth/login  →  AuthController  →  AuthService  →  AuthMapper
 *                        （整个文件）        （整个文件）      （整个文件）
 *
 * 但用户真正想知道的是：
 *
 *     GET /auth/login  →  AuthController.login()
 *                        →  AuthService.authenticate()
 *                        →  AuthMapper.selectByAccount()
 *
 * ★ 差别不是「多几个节点」，而是**分辨率** ——
 *   文件级视图里，你无法回答「login() 到底调了哪个 Service 方法」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ id 的构造 —— `<unitId>#<methodName>@<arity>`
 * ══════════════════════════════════════════════════════════════
 *
 *   `p:java:com.x.AuthController#login@1`
 *
 *   ★ 用 `#` 而不是 `:` —— 因为 `:` 已经是 id 的分隔符了。
 *
 *   ★★★ v17：加 `@<arity>`（参数个数）—— 解决重载歧义 ★★★
 *
 *     之前 id 只用方法名 —— `save(User)` 和 `save(Order)` 会撞 id：
 *       · 方法级边去重会把两条边吃掉一条
 *       · Agent 引用方法时会指错
 *
 *     现在 id 带参数个数 —— `save@1` vs `save@2`。
 *
 *     ★ 为什么用 arity 而不是签名哈希：
 *       · arity 短、可读，人一眼能看懂
 *       · Java 重载几乎不会同参数个数（那才是真歧义）
 *       · 签名哈希会让 facts.json 膨胀
 */
export interface MethodRef {
  /** 全局唯一 id —— `<unitId>#<methodName>@<arity>` */
  id: string;
  /** 方法名 */
  name: string;
  /** 所属单元 id */
  unitId: string;
  /**
   * ★ 参数个数 —— 方法 id 的重载区分位。
   *
   * ★ 缺失 = 老数据（v2 事实层）—— 解析时按 -1 处理。
   */
  arity?: number;
  /** 签名摘要 —— 如 `login(LoginReq): LoginResp` */
  signature?: string;
  /** ★ 是否是「当前选中的那个方法」—— UI 用它高亮 */
  active?: boolean;
  /**
   * ★★★ v8：该方法在**源文件里的位置**（0 起）。
   *
   *   ★ 用途：UI 渲染方法列表时用它**把高亮方法放回原位**，
   *     而不是「高亮的顶到最上面」。
   *
   *   ★ 为什么重要：
   *     切换同一个 Controller 的不同接口时，
   *     方法列表如果每次都重排（高亮的跳到第一位），
   *     用户的眼睛要重新找位置 —— 非常晃。
   *     保持原位，就只有「哪一个被点亮」变了。
   */
  order?: number;
  /** ★ 该方法在链路上的角色 —— 参与链路 / 只是同文件的邻居 */
  role?: MethodRole;
  /**
   * ★★★ v29：**这个方法在链路上出现过** —— 「不是中心，但参与链路」。
   *
   * ★ 用途（类去重后）：
   *   一个类只显示**一个框**，框里列出这个类在链路上出现过的**所有方法**。
   *   ★ 用户要「对应所有用到的方法都高亮或者有所区分」——
   *     `active`  = 中心方法（实心高亮）
   *     `onChain` = 链路上出现过的其它方法（次级高亮）
   *     无标记    = 同文件的其它方法（灰显）
   *
   * ★ 缺省 = 灰显（保守）。
   */
  onChain?: boolean;
  /**
   * ★★★ v26：**这是辅助方法吗** —— 「它是内部细节，不是对外契约」。
   *
   *   ★ 用户原话：
   *     「首先区分入口、功能、持久层中的**辅助方法**和**核心方法**，
   *       工程目录和画布中对应类中的方法显示效果也不同」
   *
   *   ★ UI 靠它区分显示效果：
   *     · 核心方法 → 正常亮度
   *     · 辅助方法 → 淡显 / 加标记 / 折叠到「内部方法」分组
   *
   *   ★ 缺省 = 核心方法（保守：别把契约藏起来）。
   */
  helper?: boolean;
}

/**
 * ★ 方法在链路中的角色。
 *
 *   chain  —— 在调用链上（真的被调到了）
 *   sibling —— 同文件里的其它方法（只占位，不展开）
 */
export type MethodRole = 'chain' | 'sibling';

/**
 * ★★★ 方法级调用边 —— 「方法 A 调了方法 B」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么要有这个（而不是复用 Link）
 * ══════════════════════════════════════════════════════════════
 *
 * `Link` 是**文件级**的（from/to 都是 unitId）。
 * 方法级边需要额外表达：
 *   · 起点是哪个方法、终点是哪个方法
 *   · 这条边有多确定（解析出来了？降级了？）
 *   · 降级时依据是什么
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 置信度分级 —— 和 RoleSource 同一套哲学
 * ══════════════════════════════════════════════════════════════
 *
 *   resolved —— 接收者类型解析成功，目标方法唯一确定   → 0.9
 *   inferred —— 接收者类型猜的，目标方法名匹配但可能多义 → 0.6
 *   fallback —— 方法级解析失败，**降级为文件级边**       → 0.3
 *
 * ★ 关键原则：**绝不假装精确**。
 *   解析不出来就明确标记 fallback，UI 上用虚线 / 不同样式，
 *   人一眼能看出「这条边是猜的」。
 */
export interface MethodEdge {
  /** 起点方法 id —— `<unitId>#<methodName>` */
  from: string;
  /** 终点方法 id */
  to: string;
  /** ★ 置信度 —— 1 = 确定，0-1 = 推断 */
  confidence: number;
  /** ★ 边的判定方式 */
  via: MethodEdgeVia;
  /** ★ 证据 —— 如「字段 poolService: PoolService」 */
  evidence?: string;
}

/**
 * ★ 方法级边的判定方式。
 *
 *   resolved —— 接收者类型明确（字段声明 / 参数注解 / import），
 *               且目标类里有唯一同名方法
 *   inferred —— 类型是猜的，或目标类里有多个同名方法（重载）
 *   fallback —— 方法级解析失败，退回文件级引用边
 */
export type MethodEdgeVia = 'resolved' | 'inferred' | 'fallback';


/** 表引用。多库场景必须带 `db`。 */
export interface TableRef {
  /** 数据库 id（多库时必填），如 `db-biz` */
  db?: string;
  /** 短表名（已剥掉默认 schema 前缀），如 `sys_users` */
  key: string;
  /** schema 名 */
  schema?: string;
  /** 归属角色 */
  belong: Belong;
  /** 发现方式：orm=注解声明；sql=SQL 字面量；infer=命名约定推导；mybatis=XML resultType；sqlalchemy=核心式 Table() */
  via: 'orm' | 'sql' | 'infer' | 'mybatis' | 'sqlalchemy';
}

/** 出向引用。 */
export interface Ref {
  /** 目标：CodeUnit id / 表 key / URL / 配置 key */
  target: string;
  kind: 'code' | 'table' | 'http' | 'config';
  /** 备注（如"通过 Feign 调用"） */
  note?: string;
  /** 置信度（代码引用一般 0.8；同包 0.9） */
  confidence?: number;
}

/** 模块候选归属（扫描器推导，带证据）。 */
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

/**
 * ★★★ 单元级依赖 —— 「这个类持有哪些 collaborator」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 用途：画 UML 类图的依赖线
 * ══════════════════════════════════════════════════════════════
 *
 *   `refs` 是「import 了什么」（文件级），
 *   `deps` 是「**注入 / 持有**了什么」（类级协作关系）。
 *
 *   区别很实际：
 *
 *     import java.util.List;      → refs（不是协作关系）
 *     @Autowired RoleMapper m;     → deps ✅（真正的依赖）
 *     private final DataSource ds; → deps ✅
 */
export interface UnitDep {
  /** 被依赖的单元 id —— 解析不出时为空 */
  unitId?: string;
  /** 被依赖的类型名（简单名）—— 解析不出单元时至少能显示名字 */
  typeName: string;
  /** 字段 / 参数名 —— `roleMapper` */
  name?: string;
  /** 注入方式 */
  via: '字段注入' | '构造注入' | '参数注入' | '持有';
  /** 是否是接口类型（Spring 注入的都是接口） */
  interface?: boolean;
  /**
   * ★★★ v32：字段是不是 `final` —— 决定「组合」还是「聚合」。
   * ══════════════════════════════════════════════════════════
   *
   * ★ 为什么要记在 dep 上（而不是去查 `unit.fields`）：
   *   事实层**只给数据载体（PO/VO/DTO）存字段** ——
   *   Controller / Service 的 `private final XxxService x;`
   *   在 `unit.fields` 里**根本不存在** ❌
   *
   *   而 UML 的组合 / 聚合判定恰恰要看 Controller / Service 的字段 ——
   *   所以这个信息**必须在抽取 dep 的那一刻**记下来
   *   （那时候正则正扫着字段声明，`final` 就在眼前）。
   *
   * ★ 语义：
   *   `private final XxxService x;`  → final = true  → **组合**
   *   `private XxxService x;`        → final = false → **聚合**
   */
  final?: boolean;
}

/**
 * ★★★ 实现引用 —— 「接口的实现类」。
 *
 * ★ 合并接口与实现后，接口单元带着这个字段，
 *   UI 可以显示「实现在 RoleServiceImpl.java」。
 */
export interface ImplementationRef {
  /** 实现类 id */
  unitId: string;
  /** 实现类文件路径 */
  file: string;
  /** 实现类名 */
  className: string;
}

/** HTTP 路由。 */
export interface Route {
  method: HttpMethod;
  /** 归一化后的完整路径，如 `/api/users/{id}` */
  path: string;
  /** 归一化前的原始路径 */
  rawPath?: string;
  /** 处理方法名 */
  handler: string;
  params?: ParamSig[];
  returns?: string;
  /** 权限码（Java `@RequirePermission`；Vue `meta.permissions`） */
  permission?: string;
  /** 技术栈来源 */
  stack?: Stack;
  /** 该路由所属的 CodeUnit id */
  owner?: string;
  /**
   * ★ 出向请求 —— 这个入口调用了哪些外部接口。
   *   前端路由 = 出站 API 调用；后端接口 = 出站的第三方/内部调用。
   */
  calls?: { method: HttpMethod; path: string }[];
  /**
   * ★ 前端路由的页面组件 —— 这条路由渲染哪个组件。
   *
   *   `component: () => import('@/features/x/List.vue')` → '@/features/x/List.vue'
   *
   * ★ 没有它，路由的所有链路都从「路由表文件」出发，
   *   分不清 /a 走 A.vue 还是 B.vue。
   */
  component?: string;
}

// ════════════════════════════════════════════════════════════
// 代码单元
// ════════════════════════════════════════════════════════════

/**
 * 一个可识别的代码单元（类 / 函数 / 文件级单元）。
 *
 * ★ 字段权限约定（见设计文档 §4.3）：
 *   结构字段（file/kind/methods/fields/routes/tables/refs/moduleCandidates）
 *     → 扫描器独占写；Agent 写入会在下次 scan 时被覆盖。
 *   语义字段（summary）
 *     → 只有 Agent / 人能写；扫描器永不触碰。
 */
export interface CodeUnit {
  /** 全局唯一 id：`<projectId>:<stack>:<fqn>` */
  id: string;
  /** 所属工程 id（工作区内稳定别名） */
  projectId: string;
  /** 技术栈标识（adapter 声明，如 'java' / 'vue'） */
  stack: Stack;
  /** ★ 语义角色 —— 在链路里处于哪一层 */
  role: Role;
  /** Java: `com.x.Y`；Python: `ctx.api.user`；Vue: `features/auth/LoginView.vue` */
  fqn: string;
  /**
   * ★★★ 符号名 —— 「这个单元里定义的类 / 主要类型」。
   *
   *   Java: `AuthController`（= fqn 最后一段）
   *   Python: `BarConfigService`（★ fqn 是**模块路径**，
   *            模块路径 ≠ 类名 —— 同一个模块里可以有多个类）
   *   Vue: 组件名
   *
   * ★ 为什么需要它 ——
   *   Python 里 `from ...bar_config_service import BarConfigService`，
   *   代码里写的是 `BarConfigService()`，但单元的 fqn 是
   *   `src.context.bar.service.bar_config_service` —— 对不上。
   *   没有 symbol，方法级边就接不到。
   */
  symbol?: string;
  /** 相对所属工程根目录的路径 */
  file: string;
  /** 确认后的模块归属 */
  moduleId?: string;
  /** 扫描器推导的候选归属（未确认，带证据） */
  moduleCandidates?: ModuleCandidate[];
  kind: UnitKind;
  /** 主次关系。primary = 本模块主场；secondary = 触碰但不主导。 */
  belong: Belong;
  /** 显式领域标注（`@Domain` / `@domain` / `<!-- @domain -->`） */
  domain?: string;
  /** 显式次引用标注（`@SecondaryDomain` / `secondary_domain`） */
  domains?: string[];
  routes?: Route[];
  /** ★ 元信息（前端路由的 title / name / icon 等） */
  meta?: Record<string, string>;
  methods?: MethodSig[];
  /**
   * ★★★ v17：**方法级角色** —— 分类的真正载体。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 为什么加这个
   * ══════════════════════════════════════════════════════════════
   *
   *   分类的最小单元是**方法**，不是类。
   *   一个混杂类里，不同的方法可能属于不同的层：
   *
   *     @Service class OrderService {
   *       save()        → 碰 DB         → 基础层
   *       validate()    → 纯计算        → 支撑层
   *       applyPolicy() → 调别的 Service → 功能层
   *     }
   *
   *   类级只能给**一个**答案 —— 必然错一半。
   *
   * ★ key = 方法**名**（不是方法 id）
   *   —— 它是 `CodeUnit` 的内部字段，unitId 冗余。
   *
   * ★ 某个方法**没有**记录 = 该方法还没被分类（视为 unresolved）。
   */
  methodRoles?: Record<string, MethodClassification>;
  /**
   * ★★★ v17：**类级角色的汇总说明** —— 「这个类为什么是这个层」。
   *
   * ★ 没有这个字段，用户看到「类在功能层」却不知道依据。
   *
   * ★ `distribution` 兼作**质量指标**：
   *   unresolved / conflicted 的数量 = 静态规则的覆盖缺口
   *   = 二次分类（Agent）的输入清单规模。
   */
  roleSummary?: {
    /** 各分类状态的方法计数 */
    distribution: Record<ClassificationState, number>;
    /** 主导层 —— 加权多数派 */
    dominant?: Layer;
    /** 主导理由（人可读） */
    reason?: string;
  };
  fields?: FieldSig[];
  refs?: Ref[];
  /**
   * ★★★ 单元级依赖 —— 「这个类持有哪些 collaborator」。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 为什么要有它（UML 类图的需要）
   * ══════════════════════════════════════════════════════════════
   *
   *   `refs` 回答的是「这个文件 import 了什么」——
   *   那是**文件级**的关系，不是**类级**的。
   *
   *   UML 类图要画的是**类与类之间的依赖**：
   *
   *     ┌──────────────────────┐
   *     │ RoleServiceImpl      │
   *     │──────────────────────│
   *     │ - RoleMapper mapper  │  ← 字段（依赖）
   *     │ + list()             │  ← 方法
   *     └──────────────────────┘
   *
   *   ★ 只有 `refs` 的话，UML 框里画不出「持有哪个 collaborator」，
   *     只能画一串 import —— 那不是类图，是依赖清单。
   *
   *   ★ 与 `refs` 的区别：
   *     refs  —— import 关系（编译期可见的所有引用）
   *     deps  —— **注入 / 持有**关系（这个类真正协作的对象）
   */
  deps?: UnitDep[];
  /**
   * ★★★ 这个单元的实现 —— 「接口的实现类是谁」。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ Spring 的「接口 + 实现」是头号特征
   * ══════════════════════════════════════════════════════════════
   *
   *   典型结构：
   *
   *     interface RoleService        ← 契约（Controller 注入的就是它）
   *     class RoleServiceImpl        ← 实现（方法体在这里）
   *       implements RoleService
   *
   *   ★ 用户看到的应该是**一个类框**（RoleService），
   *     框里的方法来自实现类 —— 这才符合 Spring 的依赖注入语义。
   *
   *   ★ 所以实现类被合并进接口后，这里记一笔：
   *     - unitId —— 实现类 id（想跳过去看代码时用）
   *     - file   —— 实现类的文件路径
   *     - className —— 实现类名
   */
  implementation?: ImplementationRef;
  tables?: TableRef[];
  /**
   * ★★★ 资源使用画像 —— 「这个单元碰了什么外部资源」。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 为什么把它做成一等字段
   * ══════════════════════════════════════════════════════════════
   *
   * 分层的核心判据是「**这个单元在请求处理链里扮演什么角色**」，
   * 而角色由「**它操作了什么资源**」决定 —— 而不是它的名字。
   *
   *   直接操作资源（发出命令）→ 基础层
   *       generic_repo.select(...)      → 基础层·存储
   *       materialize_lock.redis.set()  → 基础层·缓存
   *
   *   只持有资源（拿在手上传递）→ 功能层（编排者）
   *       DataSourceImpl(raw=session)   → 功能层
   *
   * ★ 这两个字段让分层判据**与命名彻底解耦**：
   *   项目怎么给类起名都不影响判定。
   */
  resourceUse?: ResourceUse;
  /**
   * ★★★ v10：**触达画像** —— 「这个单元碰了哪些种类的外部资源」。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 为什么要有它（和 `resourceUse` 的区别）
   * ══════════════════════════════════════════════════════════════
   *
   *   `resourceUse` —— 「怎么用的」（直接命令 / 持有），
   *     它只有**一个** direct 值，表达力有限。
   *
   *   `touches` —— 「碰了哪几类」，是**多值**的：
   *
   *     NewsService      → { storage: true, domain: true }
   *                          （碰存储 + 碰其它业务单元 → 编排者 → 功能层）
   *
   *     LoginRateLimiter → { cache: true }
   *                          （只碰缓存 → 封装者 → 基础层·缓存）
   *
   *     Step4Converter   → { none: true }
   *                          （纯计算 → 支撑层·工具）
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 为什么分层判据要基于它
   * ══════════════════════════════════════════════════════════════
   *
   *   分层的本质是「**编排 vs 封装**」：
   *
   *     编排（功能层）→ 同时碰 ≥2 类东西，或碰其它业务单元
   *     封装（基础层）→ 只碰 1 类外部资源
   *     纯计算（支撑层）→ 一类都不碰
   *
   *   ★ 这个判据是**结构性的** —— 不依赖名字，不依赖注解。
   *     `LoginRateLimiter` 有 `@Service` 但只碰 Redis → 基础层 ✅
   *     `NewsService` 有 `@Service` 且碰 Mapper + Converter → 功能层 ✅
   */
  touches?: Touches;
  /**
   * ★★★ 本单元提供的依赖 —— 「FastAPI 的 provider」。
   *
   *   `def get_redis_dep() -> aioredis.Redis` → provider
   *   `def get_ref_query_service() -> RefQueryService` → provider
   *
   * ★ 有了它，才能顺着 `Depends(get_x)` 跨文件追到「这依赖是什么层」。
   */
  providers?: ProviderInfo[];
  /** ★ 语义字段 —— Agent 写 */
  summary?: string;
  /** 扫描器留下的提示（如未解析的表关联） */
  note?: string;
  /**
   * ★★★ 这个单元的**其它物理文件**。
   *
   *   典型场景：MyBatis 的 Mapper 有两个文件 ——
   *     Java 接口  → `.../mapper/UserMapper.java`   （role / kind / refs）
   *     XML 映射   → `.../mapper/UserMapper.xml`    （tables / statement id）
   *
   *   两者 id 相同，扫描时会合并成一个单元；
   *   `file` 保留 .java（能定位源码），XML 路径记在这里。
   */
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
  /**
   * ★★★ import 了哪些 IO 库 —— 「这个单元碰过哪些外部资源」。
   *
   * ★ 用于架构约束检测（core 层零 IO）。
   */
  ioImports?: string[];
  /** 证据（给 Agent / 人看） */
  evidence?: string[];
}

/**
 * ★★★ v10：触达画像 —— 「这个单元碰了哪些种类的外部资源」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 分层的**唯一结构判据**
 * ══════════════════════════════════════════════════════════════
 *
 *   分层的本质是「**编排 vs 封装 vs 纯计算**」：
 *
 *   ┌────────────────────────────────────────────────────────┐
 *   │ 编排（功能层）                                          │
 *   │   同时碰 ≥2 类东西，**或**碰其它业务单元（domain=true）  │
 *   ├────────────────────────────────────────────────────────┤
 *   │ 封装（基础层）                                          │
 *   │   只碰 1 类外部资源（storage / cache / mq / remote）      │
 *   ├────────────────────────────────────────────────────────┤
 *   │ 纯计算（支撑层）                                        │
 *   │   一类都不碰（none=true）—— 只有普通方法调用              │
 *   └────────────────────────────────────────────────────────┘
 *
 * ★ 为什么这个判据比注解可靠：
 *   `@Service` 是**框架注解**（Spring 托管），不是分层注解。
 *   `touches` 是从**依赖类型 + 方法体调用**算出来的结构事实。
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

// ════════════════════════════════════════════════════════════
// ★ 入口（Entry）—— 分类的核心抓手
// ════════════════════════════════════════════════════════════

/**
 * ★★★ 入口种类 —— 「这个入口是什么形态的」。
 *
 *   ★ v3 之前是 `EntryRole = 'route' | 'endpoint' | 'table'`：
 *     · 'route' 与 'endpoint' 其实是**同一种东西**（HTTP），
 *       只是分属前端/后端 —— 用 kind 区分反而把「跨栈对齐」变难了；
 *     · 'table' 根本不是入口，是**数据**，塞进来是维度混乱；
 *     · 缺了 MQ / 定时任务 / CLI / gRPC —— 而这些在真实系统里
 *       和 HTTP 接口一样重要（订单消费、定时对账、批处理…）。
 *
 *   现在：
 *     · HTTP 统一成 'http'，前端/后端靠 stack 区分，靠 path+method 对齐；
 *     · 'table' 移出 —— 表归 `TableSnapshot` / facts 管；
 *     · 补齐其它入口形态。
 */
export type EntryKind =
  /** HTTP 接口（前后端都是） */
  | 'http'
  /** RPC 服务（gRPC / Thrift / Dubbo） */
  | 'rpc'
  /** 消息队列消费者 */
  | 'mq'
  /** 定时任务 */
  | 'schedule'
  /** 命令行入口 */
  | 'cli'
  /** WebSocket / 长连接消息处理 */
  | 'websocket'
  /** Webhook 回调 */
  | 'hook'
  /** 前端路由 —— 也是 http，只是栈不同 */
  | 'frontend-route'
  /** 其它（暂未归类） */
  | 'other';

/**
 * 入口 —— 「一个对外暴露的功能点」。
 *
 * ★ 这是分类的核心实体，不是 CodeUnit。
 *   CodeUnit 是**文件级**的（一个 Controller 类 = 1 个单元，但有 6 个接口），
 *   Entry 是**入口级**的（1 个接口 = 1 个入口）。
 *   分类围绕入口展开，才符合「粗分类」的粒度。
 */
export interface Entry {
  /** 全局唯一 id：`<projectId>:<kind>:<key>` */
  id: string;
  /** 所属工程 id */
  projectId: string;
  /** 技术栈来源 */
  stack: Stack;
  /** ★ 入口种类 —— 跨栈对齐靠 path+method，分类靠它 */
  kind: EntryKind;
  /** 显示名，如 `GET /api/agent/models` */
  label: string;
  /** 归一化路径 —— 跨栈匹配靠它 */
  path?: string;
  /** HTTP 方法 */
  method?: HttpMethod;
  /** 承载实现的代码单元 id */
  ownerUnitId?: string;
  /**
   * ★★★ 承载实现的**方法名** —— 「这个接口是哪个方法实现的」。
   *
   *   ★ 这是**方法级链路的锚点**：
   *     没有它，只能知道「AuthController 这个文件提供了这个接口」，
   *     不知道是 `login()` 还是 `logout()`。
   *
   *   ★ 缺失时链路降级为文件级（UI 只显示文件名）。
   */
  handler?: string;
  /** ★ 直接下挂的实现单元（树的第一层） */
  directUnitIds: string[];
  /** ★ 跨栈对应（前端路由 ↔ 后端接口 ↔ 表） */
  counterparts?: string[];
  /** 入口的权限码 */
  permission?: string;
  /** 前端路由的元信息（title / icon 等） */
  meta?: Record<string, string>;
}

// ════════════════════════════════════════════════════════════
// ★ 链路（Chain）—— 纵向实现链路
// ════════════════════════════════════════════════════════════

/**
 * ★ 链路层 —— 技术栈无关的纵向分层。
 *
 *   ★★ 直接等于 `Layer` —— 不再是独立的枚举。
 *   之前这里多了一份 `ChainLayer` 枚举，跟 `Role` 里的层重复定义，
 *   结果 `entity` 成了「枚举里有、但永远不会出现」的死值。
 *
 *   后端三层：entry（入口） → function（功能） → foundation（基础）
 *   前端两条：ui（界面） → request（请求，往上游调）
 *
 *   前端 'request' 层的**出向**调用指向后端 'entry' 层 —— 这就是跨栈链路。
 *
 *   ★ 数据结构（PO / DTO / VO）**不占层** —— 它们是层间流动的载体，
 *     见 Chain.data。
 */
export type ChainLayer = Layer;

/**
 * ★ 链路层上的一个节点。
 *
 * ★★★ v5：节点 = **文件框**，框内列方法 ★★★
 *
 *   链路节点本身仍然是一个文件（CodeUnit），
 *   但它额外携带**方法维度**：
 *     · method   —— 这个节点在链路上代表的方法（链上的那个）
 *     · siblings —— 同文件里的其它方法（灰显占位，不展开）
 *
 *   这样既保留了「文件整体性」（你能看到这个文件还有 7 个方法），
 *   又保留了「方法级精度」（链路上那个方法被高亮）。
 */
export interface ChainNode {
  /** 代码单元 id */
  unitId: string;
  /** 所在层 */
  layer: ChainLayer;
  /** 显示名 */
  label: string;
  /** 文件路径 */
  file: string;
  /** 该节点通向下一层的边 */
  next: string[];
  /**
   * ★★★ 方法维度 —— 链路上代表的方法。
   *
   *   ★ 缺失时表示「方法级解析失败」—— UI 降级为纯文件节点。
   */
  method?: MethodRef;
  /**
   * ★ 同文件里的其它方法 —— **只占位，不展开**。
   *
   *   ★ 存在的意义：让用户知道「这个文件里还有这些方法我没看」，
   *     而不是误以为这个文件只有链路上那一个方法。
   */
  siblings?: MethodRef[];
}

/**
 * ★ 周边单元 —— 属于某一层，但**不在主链路上**。
 *
 *   ★ 与旧 `Satellite` 的区别：
 *     旧的 Satellite 是「位置概念」—— 只要不在链路上就算。
 *     新的 Peripheral 是「层 + 周边」——
 *       它**有明确的层**（比如 RedisClient 属于基础层），
 *       只是它是被**持有/引用**而不是被**调用**，所以不在纵向链上。
 *
 *   例：
 *     功能层 Service ──注入──▶ RedisClient（基础层·周边）
 *     功能层 Service ──调用──▶ Mapper（基础层·主链路）
 *
 *   ★ 为什么保留这个区分：
 *     「基础层」是一个完整概念（DB/缓存/MQ/外部服务），
 *     但其中一部分不产生「下一跳」，硬塞进主链路会画出假边。
 */
export interface Peripheral {
  unitId: string;
  /**
   * ★ 它属于哪一层 —— undefined 表示「横切」，不属于任何一层。
   *
   *   RedisClient / FeignClient → 'foundation'（基础层）
   *   Util / Config           → undefined（横切，跟谁都挨着）
   */
  layer?: ChainLayer;
  /** 周边类型 */
  kind: PeripheralKind;
  /** 为什么挂在这个链路上（证据） */
  via: string;
}

/** 周边类型 —— 「以什么方式参与这条链路」。 */
export type PeripheralKind =
  /** 缓存客户端 */
  | 'cache'
  /** 工具类 */
  | 'util'
  /** 配置 */
  | 'config'
  /** 消息队列 */
  | 'mq'
  /** 外部服务客户端（Feign / gRPC / 第三方 HTTP） */
  | 'remote'
  /** 其它 */
  | 'other';

/**
 * @deprecated 用 `Peripheral` —— 旧的 Satellite 没有「属于哪层」的信息。
 */
export type Satellite = Peripheral;

/**
 * 链路 —— 一个入口的完整纵向实现链路。
 *
 * ★ 树形视图直接渲染它；画布视图把它横过来排。
 */
export interface Chain {
  /** 链路 id（通常等于入口 id） */
  id: string;
  /** 所属工程 id */
  projectId: string;
  /** 技术栈 */
  stack: Stack;
  /** 入口 */
  entryId: string;
  /** 入口显示名 */
  label: string;
  /** 归一化路径 */
  path?: string;
  /** HTTP 方法 */
  method?: HttpMethod;
  /** ★ 纵向分层节点 */
  layers: ChainNode[];
  /**
   * ★★★ 入口方法 —— 这个入口对应的是哪个方法。
   *
   *   ★ 例：`GET /auth/login` → `AuthController#login`
   *
   *   ★ 缺失时表示「没解析出来」—— 链路降级为纯文件级，
   *     UI 上入口节点只显示文件名，不显示方法。
   */
  entryMethod?: MethodRef;
  /**
   * ★★★ 方法级调用边 —— 这条链路上的方法调用。
   *
   *   ★ 只收**在链路上**的边 —— 起点和终点都是链上的方法。
   *   ★ 文件级降级的边也会带进来（via='fallback'），
   *     这样 UI 能画出连线，但用不同样式区分「猜的」。
   */
  methodEdges?: MethodEdge[];
  /**
   * ★ 数据结构 —— 在层间流动的载体，**不占层**。
   *
   *   ★ 为什么单独一个字段而不是塞进 layers：
   *     PO / DTO / VO 不是链路上的一个「实现步骤」——
   *     它们是数据在层与层之间流动时的形态。
   *     就像函数参数从一个函数流向另一个函数，参数本身不是「一层」。
   *
 *   ★ contracts vs entities：
 *     contracts —— 契约类（Request / Response / DTO / VO）
 *                  在入口层↔功能层之间流动
 *     entities  —— 实体类（PO / Entity / Row）
 *                  在功能层↔基础层之间流动
 *
 *   ★ v3 合并成一个 `data` —— 两者都是 category='data'，
 *     都是「层间流动的载体」，区分它们只是表现层的偏好。
 */
  data?: ChainNode[];
  /**
   * @deprecated 用 `data` —— 数据结构不再区分 contracts / entities。
   *   保留字段是为了兼容旧数据；新代码统一读 `data`。
   */
  contracts?: ChainNode[];
  /**
   * @deprecated 用 `data` —— 同上。
   */
  entities?: ChainNode[];
  /** ★ 周边单元 —— 属于某层但不在纵向链上（Redis / MQ / 工具 / 配置） */
  satellites: Peripheral[];
  /**
   * ★★★ v10：**横切挂载点** —— 「这个横切单元挂在链路的哪一段」。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 为什么需要它
   * ══════════════════════════════════════════════════════════════
   *
   *   `satellites` 只说「这个工具被这条链路引用了」，
   *   但不说「挂在**哪里**」——
   *   用户看到 `Step4Converter` 挂在链路上，
   *   不知道它是 Controller 用的还是 Mapper 用的。
   *
   *   ★ `mounts` 给出精确的挂载位置：
   *
   *     mounts: [
   *       { unitId: 'Step4Converter', host: 'NoticeMapper', ... }
   *     ]
   *
   *   → 画布上把它画在 `NoticeMapper` 旁边 ✅
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 数据体的挂载点语义不同
   * ══════════════════════════════════════════════════════════════
   *
   *   数据体不是「挂在某节点旁边」，而是「**在两节点之间流动**」：
   *
   *     mounts: [
   *       { unitId: 'NoticePO', from: 'NewsService', to: 'NoticeMapper', ... }
   *     ]
   *
   *   → 画布上把它画在两个框**中间** ✅
   */
  mounts?: CrossCutMount[];
  /** ★ 跨栈对应（同一功能的其它技术栈实现） */
  counterparts?: string[];
}

/**
 * ★★★ v10：横切挂载点 —— 「数据体 / 工具挂在链路的哪里」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 两种形态
 * ══════════════════════════════════════════════════════════════
 *
 *   **数据体**（domain='data'）—— 挂在**两节点之间**：
 *
 *     { unitId: 'NoticePO', from: 'NewsService', to: 'NoticeMapper' }
 *
 *     ★ 语义：「`NewsService` 把它交给了 `NoticeMapper`」
 *     —— 数据在层与层之间流动的形态。
 *
 *   **支撑层**（domain='support'）—— 挂在**某节点旁边**：
 *
 *     { unitId: 'Step4Converter', host: 'NoticeMapper' }
 *
 *     ★ 语义：「`NoticeMapper` 用它做转换」
 *     —— 工具是挂在调用者身上的。
 */
export interface CrossCutMount {
  /** 被挂载的单元 id */
  unitId: string;
  /** ★ 挂载的域 —— data（流动）/ support（旁挂） */
  domain: 'data' | 'support';
  /** ★ 支撑层：挂在谁身上 */
  host?: string;
  /** ★ 数据体：从谁流向谁 */
  from?: string;
  /** ★ 数据体：流向谁 */
  to?: string;
  /** ★ 细分类型 —— util / config / 契约 / 实体 */
  kind?: string;
  /** ★ 挂载的依据（证据） */
  via: string;
  /** ★ 置信度 */
  confidence?: number;
}

// ════════════════════════════════════════════════════════════
// 工作区（一等抽象）
// ════════════════════════════════════════════════════════════

/**
 * 工作区配置 —— `codial/workspace.json`（人写）。
 *
 * 工作区是一组相关工程的集合，是治理边界。
 * 工作区只存工程链接，**不复制代码**；同一工程可出现在多个工作区。
 */
export interface WorkspaceConfig {
  version: 1;
  /** 工作区名 */
  name: string;
  /** 工程列表（手动添加的任意目录） */
  projects: WorkspaceProject[];
  /** 工作区级数据库定义 */
  databases?: WorkspaceDatabase[];
  /** 初始领域模块（可选，Agent 可后续修正） */
  modules?: { id: string; name?: string; paths?: string[] }[];
  /** 机器可读的检查规范 id */
  standards?: string[];
  /** 进度僵尸判定天数 */
  staleDays?: number;
  /** 静态分类框架增强规则包开关（不配置则按工程技术栈与信号自动启用） */
  profiles?: {
    genericOnly?: boolean;
    enabled?: Record<string, boolean>;
  };
}

/** 工作区中的一个工程（任意目录，由人决定粒度）。 */
export interface WorkspaceProject {
  /** 稳定 id（别名），路径变化不影响 */
  id: string;
  /** 显示名 */
  name?: string;
  /** 相对工作区目录的路径（如 `../code/backend`） */
  path: string;
  /** 扫描配置 */
  scan?: {
    /** ★ 要扫描的技术栈（自由字符串） */
    stacks?: Stack[];
    roots?: ScanRoot[];
    /** 排除目录 */
    exclude?: string[];
  };
  /** 此工程关联的数据库 id */
  databases?: string[];
}

/** 工作区级数据库连接定义（不保存明文 DSN）。 */
export interface WorkspaceDatabase {
  id: string;
  /** 显示名 */
  name?: string;
  /** tbls driver 名（postgres/mysql/sqlite/custom…） */
  driver?: string;
  /** DSN 环境变量名（可选的免密接入方式；明文 DSN 永远不落盘） */
  dsnEnv?: string;
  defaultSchema?: string;
  /** tbls 可执行文件绝对路径；留空则查 PATH 或 CODIAL_TBLS_PATH */
  tblsPath?: string;
  /** 表过滤 */
  include?: string[];
  exclude?: string[];
  /** 连接摘要（host:port/db，不含密码） */
  endpoint?: string;
  /** 最近一次快照时间 */
  lastSnapshotAt?: string;
  /** 最近一次快照的表数 */
  tableCount?: number;
  /** 最近一次快照错误 */
  lastError?: string;
}

/** 工程级事实（扫描产出）。 */
export interface ProjectFact {
  /** 工程 id */
  id: string;
  name?: string;
  /** 相对工作区目录的路径 */
  path: string;
  /** ★ 技术栈列表 */
  stacks?: Stack[];
  /** 代码单元数量 */
  unitCount: number;
  /** 路由数量 */
  routeCount: number;
  /** ★ 入口数量（分类主实体） */
  entryCount?: number;
  /** 表数量 */
  tableCount: number;
  /** 扫描耗时 ms */
  scanMs?: number;
  /** 扫描错误 */
  errors?: string[];
}

/** 工作区级项目信息。 */
export interface ProjectInfo {
  name: string;
  stacks?: string[];
  entrypoints?: { id: string; kind: string; path: string; stack?: Stack }[];
  commands?: Record<string, string>;
  databases?: { id: string; tableCount: number; schema?: string }[];
}

/** Agent 裁决产出的归属绑定（带证据与理由，可审计）。 */
export interface ModuleBinding {
  /** 绑定到的模块 id */
  moduleId: string;
  /** 被绑定的代码单元 id（`<project>:<stack>:<fqn>`） */
  unitId?: string;
  /** 绑定的表 key */
  tableKey?: string;
  /** 绑定理由 */
  reason?: string;
  /** 引用的证据（候选 reason / edge via） */
  evidence?: string[];
  /** 显式归属的路径 */
  paths?: string[];
  /** 显式归属的表 */
  tables?: TableRef[];
  /** 谁确认的 */
  confirmedBy: 'agent' | 'human';
  /** 确认时间 */
  confirmedAt?: string;
  /** 备注 */
  note?: string;
}

/** 模块事实 —— 事实层的核心单元。 */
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

/**
 * 语义字段补丁 —— Agent / 人能写的字段集合。
 *
 * ★ 这是**字段级权限的实现**（设计文档 §4.3）：
 *   结构字段（paths/routes/tables/codeUnits/dependsOn）不在这个类型里，
 *   所以 Agent 写它们**编译期就过不去**，不需要运行时校验。
 */
export type ModuleSemanticsPatch = Partial<
  Pick<ModuleFact, 'name' | 'summary' | 'purpose' | 'status' | 'next' | 'owner' | 'notes'>
>;

/** 表结构快照 —— 来自 tbls，归一化后。 */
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

/** 事实层 —— `codial/facts.json` 的完整形状（工作区级）。 */
export interface Facts {
  /**
   * ★★★ 事实层文件版本 —— 当前为 3。
   *
   * ★ v2 → v3 的结构变化：
   *   ① `CodeUnit` 新增 `methodRoles` / `roleSummary`
   *   ② 方法 id 格式变 `<unitId>#<name>@<arity>`
   *   ③ 基础层 `role.category` 从 'support' 改为 'component'
   *
   *   ★ 改动事实层的**结构**（加字段 / 改字段形状）必须同时：
   *     ① 把这里 + FACTS_VERSION 一起 +1
   *     ② 让读取方能识别旧版本（FactsStore.readTolerant）
   *   否则老 facts.json 会被当成新结构读 —— 静默错位比报错更糟。
   */
  version: 4;
  /** 最后扫描时间 */
  generatedAt?: string;
  /** 工作区级项目信息 */
  project: ProjectInfo;
  /** 各工程的扫描统计 */
  projects?: ProjectFact[];
  modules: ModuleFact[];
  /** 确认过的模块归属（Agent 裁决，带证据） */
  bindings?: ModuleBinding[];
  /** 全部代码单元（跨工程，id 带工程前缀） */
  units?: CodeUnit[];
  /**
   * ★★★ v9：被折叠进接口的**实现类**（另存）。
   *
   *   ★ 为什么另存而不是删掉：
   *     画布/树上一个类只该有一个框（接口），
   *     但用户可能想跳去看实现的源码 —— 信息不能丢。
   *
   *   ★ key = 实现类 id，value = 它被折叠进的接口 id
   */
  implSources?: Record<string, string>;
  /** ★ 全部入口（分类主实体） */
  entries?: Entry[];
  /** ★ 全部链路 */
  chains?: Chain[];
  /**
   * ★★★ v2：全部方法级调用边（跨工程）。
   *
   *   ★ v2 的结构变化 —— 之前方法边只藏在每条 chain 里面，
   *     想回答「这个方法到底被谁调用过」只能遍历所有链路；
   *     现在方法边独立成一层，可以直接查、可以画全局调用图。
   */
  methodEdges?: MethodEdge[];
  /** 表结构快照（来自 tbls） */
  tables?: TableSnapshot[];
}

// ════════════════════════════════════════════════════════════
// 边图
// ════════════════════════════════════════════════════════════

/** 一条边。 */
export interface Edge {
  from: string;
  to: string;
  kind: 'code' | 'table' | 'http' | 'config';
  /** 边的依据（HTTP 时是 "GET /api/users"） */
  via?: string;
  /** 置信度：1 = 确定，0-1 = 推断 */
  confidence: number;
  note?: string;
}

/** 模块交互矩阵。 */
export interface ModuleMatrix {
  /** 行 = from 模块，列 = to 模块 */
  modules: string[];
  /** matrix[from][to] = 边数 */
  counts: number[][];
  /** HTTP 路径构成的边 */
  httpPaths?: { from: string; to: string; method: string; path: string }[];
}

/** 边图。 */
export interface Graph {
  version: 1;
  generatedAt?: string;
  edges: Edge[];
  matrix: ModuleMatrix;
}

// ════════════════════════════════════════════════════════════
// 上下文包
// ════════════════════════════════════════════════════════════

/** 需求 / ADR / 规范的引用（摘要 + 路径）。 */
export interface RequirementRef {
  id: string;
  title?: string;
  status?: string;
  /** 相对项目根的路径 */
  path: string;
  /** 摘要（截断） */
  excerpt?: string;
  updated?: string;
}

/** 上下文包 —— Agent 冷启动的唯一入口。 */
export interface ContextPackage {
  module: string;
  generatedAt: string;
  summary: {
    name?: string;
    status?: ProgressStatus;
    next?: string;
    owner?: string;
    purpose?: string;
    summary?: string;
  };
  facts: {
    routes?: Route[];
    /** 表引用 + 字段 */
    tables?: (TableRef & { columns?: TableSnapshot['columns'] })[];
    codeUnits?: CodeUnit[];
    /** ★ 入口 + 链路（Agent 冷启动最需要的是这个） */
    entries?: Entry[];
    chains?: Chain[];
    /** 依赖的其它模块（含交互计数） */
    dependencies?: { module: string; count: number; via?: string[] }[];
    /** 共享模块 */
    sharedWith?: string[];
  };
  requirements?: RequirementRef[];
  adrs?: RequirementRef[];
  standards?: RequirementRef[];
  /** 已知漂移 —— 给 Agent 的待办提示 */
  drift?: Drift[];
  openQuestions?: string[];
}

// ════════════════════════════════════════════════════════════
// 需求层
// ════════════════════════════════════════════════════════════

/** 需求状态。 */
export type RequirementStatus = 'draft' | 'agreed' | 'doing' | 'done' | 'dropped';

/** 需求。 */
export interface Requirement {
  id: string;
  title?: string;
  status?: RequirementStatus;
  module?: string;
  owner?: string;
  created?: string;
  updated?: string;
  /** 正文文件路径（相对项目根） */
  path: string;
  /** 摘要（从正文抽取） */
  excerpt?: string;
}

/** 分析记录的一次追加。 */
export interface AnalysisEntry {
  /** ISO 时间 */
  at: string;
  author: 'agent' | 'human';
  content: string;
}

// ════════════════════════════════════════════════════════════
// 规范层
// ════════════════════════════════════════════════════════════

/** 规范。 */
export interface Standard {
  id: string;
  title?: string;
  /** `all` 或 `module:<id>` */
  scope: string;
  /** 是否被 codial check 校验 */
  enforced: boolean;
  path: string;
}

/** 机器可读的检查项。 */
export interface StandardCheck {
  id: string;
  checks: {
    kind: 'import.forbidden' | 'annotation.required' | 'naming.convention' | 'custom';
    from?: string;
    imports?: string[];
    target?: UnitKind;
    annotation?: string;
    pattern?: string;
    message?: string;
  }[];
}

// ════════════════════════════════════════════════════════════
// 漂移
// ════════════════════════════════════════════════════════════

/** 漂移严重级。 */
export type DriftSeverity = 'error' | 'warn' | 'info';

/** 一条漂移。 */
export interface Drift {
  /** 规则 id，如 `table.orphan` */
  rule: string;
  severity: DriftSeverity;
  /** 人类可读说明 */
  detail: string;
  /** 涉及的对象 */
  subject?: string;
  /** 修复建议 */
  hint?: string;
}

// ════════════════════════════════════════════════════════════
// 配置
// ════════════════════════════════════════════════════════════

/** 扫描根。 */
export interface ScanRoot {
  /** 技术栈 */
  stack: Stack;
  path: string;
  include?: string[];
  exclude?: string[];
}

/**
 * 项目配置 —— `codial/.codial.json`（旧格式，兼容保留）。
 * 新代码请用 `WorkspaceConfig`（`codial/workspace.json`）。
 */
export type CodialConfig = WorkspaceConfig & {
  /** 旧格式：全局扫描根（新格式在每个 project.scan.roots 里） */
  scan?: {
    stacks?: Stack[];
    roots?: ScanRoot[];
  };
  /** 旧格式：HTTP 配置 */
  http?: {
    baseUrls?: Partial<Record<Stack, string>>;
    ignoreMethods?: HttpMethod[];
  };
};
