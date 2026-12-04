import type { CodeUnit, EntryKind, Ref, Role, Stack } from '../ir/index.js';
import { foundationRole, role, supportRole } from '../ir/index.js';

/**
 * ★ 技术栈适配器 —— 「加一个技术栈 = 写一个 adapter」。
 *
 * ══════════════════════════════════════════════════════════════
 * 核心抽象
 * ══════════════════════════════════════════════════════════════
 *
 * 分类的抓手是**入口**（route / endpoint），但每个技术栈
 * 「入口长什么样」不一样：
 *
 *   Vue     : routes: [{ path: '/agent', component: () => import('...') }]
 *   React   : createBrowserRouter([{ path: '/agent', element: <Agent/> }])
 *   Angular : { path: 'agent', component: AgentComponent }
 *   Java    : @GetMapping("/models") on a Controller method
 *   Python  : @router.get("/models") on a function
 *   Go      : r.GET("/models", handler)
 *
 * ★ 这些差异全部关在 adapter 里。核心只认识三个概念：
 *
 *   1. **入口**（Entry）—— 一个对外功能点
 *   2. **角色**（Role）—— 单元在链路里处于哪一层
 *   3. **旁挂**（Satellite）—— 被引用但不主导的单元
 */

/** 适配器声明的入口（扫描结果，尚未归一化成 Entry）。 */
export interface RawEntry {
  /** ★ 入口种类 —— 决定它是什么形态的对外功能点 */
  kind: EntryKind;
  /** 显示名，如 `GET /api/agent/models` */
  label: string;
  /** 归一化路径 */
  path: string;
  /** HTTP 方法 */
  method: string;
  /** 承载实现的代码单元 id */
  ownerUnitId: string;
  /** 权限码 */
  permission?: string;
  /** 元信息（title / icon 等） */
  meta?: Record<string, string>;
  /** ★ 出向调用 —— 这个入口调用了哪些外部接口 */
  calls?: { method: string; path: string }[];
  /** ★ 前端路由的页面组件（组件路径） */
  component?: string;
  /**
   * ★★★ 承载实现的方法名 —— 「这个接口是哪个方法实现的」。
   *
   *   ★ 这是**方法级链路的关键锚点**：
   *     没有它，只能知道「AuthController 这个文件提供了这个接口」，
   *     不知道是 `login()` 还是 `logout()`。
   *
   *   ★ 各栈的取值：
   *     Java  — 方法名（`@GetMapping` 标注的方法）
   *     Python — 函数名（`@router.get` 装饰的函数）
   *     前端  — 路由表的 component（页面组件）→ 组件名
   */
  handler?: string;
}

/**
 * 技术栈适配器。
 *
 * ★ 每个技术栈一个实现。新增技术栈不动核心。
 */
export interface StackAdapter {
  /** 技术栈标识（写进 CodeUnit.stack / Entry.stack） */
  stack: Stack;
  /** 显示名 */
  label: string;
  /** 是否处理这个文件 */
  matches(file: string): boolean;
  /** 是否依赖符号表（必须排在阶段 1 之后扫） */
  needsSymbolTable?: boolean;
  /**
   * ★ 扫描单个文件，产出 0..n 个 CodeUnit。
   *
   * ★ 每个 CodeUnit 必须带 `role` —— 语义分层由 adapter 判定。
   */
  scan(file: string, source: string, ctx: ScanContext): CodeUnit[];
  /**
   * ★ 抽入口 —— 这个技术栈的「路由 / 接口」在哪。
   *
   *   返回的 RawEntry 会被归一化成 Entry，成为分类主实体。
   */
  findEntries(file: string, source: string, ctx: ScanContext): RawEntry[];
  /**
   * ★ 判定一个单元的旁挂类型 —— RedisClient / 工具类 / MQ 等。
   *
   *   没实现 → 不产生旁挂。
   */
  classifySatellite?(file: string, source: string, ctx: ScanContext): SatelliteKind | undefined;
  /**
   * ★★★ 引用抽取 —— **链路展开的唯一依据**。
   *
   * ══════════════════════════════════════════════════════════════
   * 为什么要有这个统一契约
   * ══════════════════════════════════════════════════════════════
   *
   *   「接口 → 业务层 → 持久层」的展开完全靠引用关系，
   *   而不同技术栈**表达依赖的方式完全不同**：
   *
   *     Spring  : private final XxxService svc;   ← 字段声明
   *     FastAPI : def h(svc: XxxService = Depends(...)) ← 参数注解
   *
   *   语义上等价，但语法上完全不同。核心不该知道这个区别 ——
   *   所以约定：**adapter 把自己的依赖语法翻译成统一的 refs**，
   *   `buildChains` 只认 refs，不关心它从哪来。
   *
   * ══════════════════════════════════════════════════════════════
   * 实现要点
   * ══════════════════════════════════════════════════════════════
   *
   *   1. **目标标识**：要能被 `buildCodeLinks` 解析成 unit id。
   *      Java 用全限定名（`com.x.Y`），Python 用模块路径（`app.mod`）。
   *      解析逻辑在 links.ts —— 简单类名 / 同工程优先 / Impl 反查。
   *
   *   2. **注入方式**：写进 `Ref.note`，用于 UI 展示证据：
   *      Java  → '字段注入' / '参数注入' / 'import'
   *      Python→ 'Depends注入' / '参数注解' / 'import'
   *
   *   3. **只抽「项目内」的目标**：框架 / 第三方库没有对应单元，
   *      抽出来只会污染链路（links.ts 也有兜底过滤）。
   */
  extractRefs?(source: string, ctx: ScanContext): Ref[];
  /**
   * ★ 函数签名里的参数类型 —— 「谁是这条链路的一跳」。
   *
   *   Spring  : 方法参数里的类型（`public void chat(AgentChatRequest req)`）
   *   FastAPI : 参数注解 + `Depends(...)` 依赖
   *
   *   用于把**契约类**（Request / Response / DTO）挂到入口上，
   *   以及识别 FastAPI 的业务层依赖。
   */
  extractParamTypes?(
    source: string,
  ): { name: string; type: string; via: 'annotation' | 'depends' | 'injection' }[];
}

/** 旁挂类型。 */
export type SatelliteKind = 'cache' | 'util' | 'config' | 'mq' | 'other';

/** 扫描上下文。 */
export interface ScanContext {
  /** 所属工程 id（工作区内稳定别名） */
  projectId: string;
  /** 工程根目录（绝对路径） */
  root: string;
  /** 相对工程根的文件路径 */
  file: string;
  /** 模块 id → 路径 glob（用于归属推导，可跨工程） */
  modulePaths: { id: string; paths: string[]; projectId?: string }[];
  /**
   * 符号表 —— 跨文件解析用的全局索引。
   *
   * ★ 两阶段扫描的产物：
   *   阶段 1（Java）建 `javaType → tableKey` 映射，
   *   阶段 2（MyBatis XML）用它把 `resultType` 翻译成表名。
   *   没有这个，XML 里的表永远解不出来。
   */
  symbolTable?: SymbolTable;
}

/** 符号表 —— 跨文件解析索引。 */
export interface SymbolTable {
  /** javaType（全限定或简单类名）→ 表名 */
  tableOfJavaType(javaType: string): string | undefined;
  /** 已知的全部 javaType（调试用） */
  javaTypes(): string[];
  /**
   * 前端 HTTP 客户端的 baseURL（如 `/api`）。
   *
   * ★ 前端 api.ts 里写的是**相对 baseURL 的路径**：
   *   `http.get('/agent/models')` + `baseURL: '/api'` → 实际请求 `/api/agent/models`
   *   后端 Controller 标的是 `/api/agent/models`。
   *   不拼 baseURL，跨端关联就永远断。
   */
  baseUrl?: string;
  /**
   * ★ 路由表索引 —— 前端「哪个路由指向哪个组件」。
   *
   *   扫完路由文件后建立，供组件树构建使用。
   */
  routeTargets?: Map<string, string>;
}

/**
 * 从文件路径推导候选模块（带证据）。
 *
 * ★ glob 匹配：支持 `**` / `*` / 字面量段。
 *   例：`backend/**\/account/**` 只匹配 backend 下 account 路径，
 *   不再把所有 backend 文件都塞进去。
 */
export function inferModuleCandidates(file: string, ctx: ScanContext): ModuleCandidate[] {
  const candidates: ModuleCandidate[] = [];
  for (const module of ctx.modulePaths) {
    // 如果模块声明了 projectId 限定，只在该工程内匹配
    if (module.projectId && module.projectId !== ctx.projectId) continue;
    for (const pattern of module.paths) {
      // 去掉工程名前缀（如 `backend/**/account/**` → `**/account/**`），
      // 因为 file 是相对工程根的路径
      let p = pattern.replace(/^\.\//, '');
      const parts = p.split('/');
      if (parts.length > 1 && parts[0] === ctx.projectId) {
        p = parts.slice(1).join('/');
      }
      if (globMatch(file, p)) {
        if (!candidates.some((c) => c.module === module.id)) {
          candidates.push({
            module: module.id,
            reason: `路径匹配 ${pattern}`,
            confidence: 0.7,
            via: 'path',
          });
        }
      }
    }
  }
  return candidates;
}

/**
 * glob 匹配（`**` 跨目录，`*` 单段，`?` 单字符）。
 * 纯字符串匹配，无 IO。
 */
export function globMatch(file: string, pattern: string): boolean {
  // 转成正则
  let re = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        // ** 可跨目录
        re += '.*';
        i++;
        if (pattern[i + 1] === '/') {
          // **/ 表示零个或多个目录
          re += '(?:[^/]+/)*';
          i++;
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if ('.+^${}()|[]\\'.includes(c)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  re += '$';
  try {
    return new RegExp(re).test(file);
  } catch {
    return file === pattern;
  }
}

/** 生成 CodeUnit id（带工程前缀，避免跨工程撞名）。 */
export function unitId(projectId: string, stack: Stack, fqn: string): string {
  return `${projectId}:${stack}:${fqn}`;
}

/** 去 Spring 包装类型：R<T> / List<T> / Page<T> / ResponseEntity<T> → T。 */
export function unwrapType(type: string): string {
  const trimmed = type.trim();
  const wrapper = /^(?:R|List|Set|Collection|Page|ResponseEntity|Optional)<(.+)>$/.exec(trimmed);
  return wrapper ? (wrapper[1] ?? trimmed) : trimmed;
}

/** 把注解名统一化（去掉包名和 @ 前缀）。 */
export function normalizeAnnotation(annotation: string): string {
  const last = annotation.split('.').pop() ?? annotation;
  return last.replace(/^@/, '');
}

/** 模块候选归属。 */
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

/** 代码单元的类型（跨技术栈统一的多态枚举）。 */
export type UnitKind =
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
  | 'view'
  | 'component'
  | 'api'
  | 'store'
  | 'composable'
  | 'config'
  | 'support'
  /** 接口声明（Java interface / 抽象契约） */
  | 'interface';

/** kind 推导的辅助：按类名后缀。 */
export function kindFromName(name: string): UnitKind | undefined {
  const rules: [RegExp, UnitKind][] = [
    [/Controller$/, 'controller'],
    [/Service$/, 'service'],
    [/(Repository|Mapper|Dao)$/, 'repository'],
    [/(Entity|PO|DO)$/, 'po'],
    [/(Req|Request|Query|Param|Command)$/, 'request'],
    [/(Resp|Response|VO)$/, 'response'],
    [/(DTO|Dto)$/, 'dto'],
    [/(Util|Helper|Config|Constant|Converter)$/, 'support'],
  ];
  for (const [pattern, kind] of rules) {
    if (pattern.test(name)) return kind;
  }
  return undefined;
}

/**
 * ★★★ 角色推导的辅助 —— 按类名后缀（Spring / 通用后端）。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要这一层
 * ══════════════════════════════════════════════════════════════
 *
 *   `kindFromName` 只能认出 7 种 kind，其余全落 'support'。
 *   但后端生态里有一大批**语义明确**的命名，落进 support 就等于
 *   把整条链路的信息抹掉了 ——
 *
 *     AgentServiceClient      → 基础层·外部服务
 *     AgentSseFilter          → 入口层（过滤器，在入口层参与请求）
 *     PoolMemberCountRow      → 数据结构
 *     AgentModelRuntime       → 功能层（运行时编排）
 *     AgentHistoryTruncator   → 横切（纯函数工具）
 *
 *   这些名字的**后缀本身就是语义**，比任何目录约定都可靠。
 *
 * ══════════════════════════════════════════════════════════════
 */
export function roleFromName(name: string): Role | undefined {
  // ★★★ 所有规则都标记为 'name' 源 ★★★
  //
  // ★ 这意味着它们**可以被 refineRoles 纠正** ——
  //   一个叫 `OrderService` 的工具类，如果它直接操作了 Redis，
  //   就会被改判成基础层·缓存。
  //
  // ★ 旧实现没有这个标记 → 名字猜出来的层**永远无法被纠正**。
  const rules: [RegExp, Role][] = [
    // ── 入口层：过滤器 / 拦截器 / 切面 —— 它们参与请求处理，在入口层 ──
    [/(Filter|Interceptor|Aspect|Guard|Middleware)$/, role('entry', 'name')],
    // ── 基础层·外部服务：对外调用的客户端 ──
    [/(Client|Gateway|Proxy|Feign|RpcClient)$/, foundationRole('remote', 'name')],
    // ── 功能层：编排 / 运行时 / 管理器 ──
    [
      /(Service|ServiceImpl|Manager|ManagerImpl|Runtime|Engine|Handler|Processor|Facade|Orchestrator)$/,
      role('function', 'name'),
    ],
    // ── 基础层·自有存储：仓储 / Mapper ──
    [/(Repository|RepositoryImpl|Mapper|Dao|Store|DAO)$/, foundationRole('storage', 'name')],
    // ── 数据结构：实体 / PO / 投影行 ──
    [/(Entity|PO|DO|Row|Record|Model)$/, role('data', 'name')],
    // ── 横切：纯函数工具 ──
    [
      /(Util|Utils|Helper|Converter|Assembler|Mapping|Truncator|Normalizer|Formatter|Parser|Builder|Factory)$/,
      supportRole('util', 'name'),
    ],
    // ── 基础层·缓存 / 消息 ──
    [/(Cache|RedisClient|CacheClient)$/, foundationRole('cache', 'name')],
    [/(Producer|Consumer|Listener|Publisher|Subscriber)$/, foundationRole('mq', 'name')],
    // ── 横切：配置 ──
    [/(Config|Configuration|Settings|Properties)$/, supportRole('config', 'name')],
  ];
  for (const [pattern, r] of rules) {
    if (pattern.test(name)) return r;
  }
  return undefined;
}

/**
 * ★ 实现类名候选 —— 处理 Spring 的「接口 + Impl」分离。
 *
 *   Controller 注入的是 `AgentConversationService`（接口），
 *   真正的实现在 `AgentConversationServiceImpl`。
 *   不做这层映射，链路就停在 Controller，业务层永远连不上。
 */
export function implNameCandidates(name: string): string[] {
  const out = [name];
  if (name.endsWith('Impl')) {
    // Impl → 接口
    out.push(name.slice(0, -4));
  } else {
    // 接口 → Impl
    out.push(`${name}Impl`);
  }
  // XxxRepository → XxxRepositoryImpl / XxxRepositoryMyBatisImpl
  if (name.endsWith('Repository')) {
    out.push(`${name}Impl`, `${name}MyBatisImpl`);
  }
  return out;
}
