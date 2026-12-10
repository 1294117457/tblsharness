import type {
  CodeUnit,
  FoundationKind,
  Layer,
  Role,
  Stack,
  SupportKind,
} from '../../ir/index.js';

/**
 * ★★★ v16：**框架规则包**（RulePack）—— 分类规则的「方言」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么要有这一层
 * ══════════════════════════════════════════════════════════════
 *
 *   设计目标里写得很清楚：
 *
 *     「基础分类是通用规则 + 框架分类规则增强」
 *     「通用规则可以适配别的不同框架」
 *
 *   而现状是**耦合**的：
 *     · `roles.ts`      里硬编码 `@Service` / `@Component` 的保守纠正
 *     · `methodEdges.ts` 里硬编码 MyBatis-Plus 的 `BaseMapper` 方法集
 *     · `touches.ts`    里硬编码 `/BaseMapper|BaseRepository|JpaRepository/`
 *     · `chains.ts`     里硬编码 `BaseMapper` / `BaseMapperPlus`
 *
 *   后果：想接 FastAPI / Express / Go，就必须去改**内核通用引擎** ——
 *   而内核是所有框架共用的。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 分层原则
 * ══════════════════════════════════════════════════════════════
 *
 *   **通用引擎**（`roles.ts` / `methodEdges.ts` / `touches.ts` / `chains.ts`）
 *     只认拓扑与语法事实：引用图、调用图、参数类型、继承关系、命名约定。
 *     ★ 它**不知道** Spring 是什么。
 *
 *   **规则包**（`profiles/`）
 *     声明「在这个框架里，这些注解/父类型/命名约定意味着什么」。
 *     ★ 加一个框架 = 加一个规则包文件，通用引擎不动。
 *
 *   这与本工程既有的 `scan/adapter.ts`（`StackAdapter`）是**同一个范式**：
 *   「加一个技术栈 = 写一个 adapter，编排器不动」。
 *   规则包是它在分类维度上的对应物。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 与 Role 证据优先级的配合
 * ══════════════════════════════════════════════════════════════
 *
 *   规则包产出的角色一律标 `roleSource: 'fact'` ——
 *   因为注解 / 继承关系是**语法级事实**，比命名约定可靠。
 *   通用引擎里的「名字猜」仍标 `'name'`，可被规则包的事实纠正。
 *
 *   这正是 `Role.roleSource` 这个字段存在的意义：
 *   「规则统一」不等于「规则一样强」。
 */

/**
 * ★ 注解规则 —— 「这个注解意味着什么角色」。
 *
 * ★ 通用引擎不认注解名，它只问规则包：
 *   「这个单元身上的注解 `RestController`，你判定它是什么？」
 */
export interface AnnotationRule {
  /** 注解简单名（不带包名） */
  name: string;
  /** 命中后的角色 */
  role: Role;
  /** 命中后的 `kind`（`CodeUnit['kind']`）—— 覆盖扫描器猜的 */
  kind?: CodeUnit['kind'];
  /**
   * ★ 规则强度：
   *   - `'fact'`：硬事实（如 @RestController / @Mapper / @FeignClient），不可被弱信号覆盖
   *   - `'hint'`：容器托管弱提示（如 @Service / @Component），可被结构/IO/图冲突推翻
   */
  strength?: 'fact' | 'hint';
  /** @deprecated 优先使用 `strength` 与 `role.roleSource` */
  roleSource?: 'fact' | 'name' | 'framework-hint';
}

export interface ProfileSelection {
  /** 仅启用基础通用规则（关闭全部非 generic 框架增强规则包） */
  genericOnly?: boolean;
  /** 按规则包 id 显式开关（true=强制开启，false=关闭） */
  enabled?: Record<string, boolean>;
  /** 兼容旧版 extra 列表 */
  extra?: readonly string[];
}

export interface ProfileMeta {
  id: string;
  label: string;
  stacks: Stack[];
  generic: boolean;
  priority: number;
}

/**
 * ★ 存储契约 —— 「继承/实现了什么，就自动获得哪些方法」。
 *
 * ★ 场景（MyBatis-Plus）：
 *   ```java
 *   @Mapper
 *   public interface NoticeMapper extends BaseMapper<NoticePO> {}
 *   ```
 *   接口**空无一物** —— `selectPage` / `selectList` 全都继承自 `BaseMapper`。
 *   但这些方法**确实存在**（运行时由框架提供）。
 *
 * ★ 通用引擎只知道「它继承了 `BaseMapper`」这个语法事实；
 *   「`BaseMapper` 上有哪些方法」是**框架知识** → 规则包提供。
 */
export interface StorageContractRule {
  /** 父类型 / 接口的简单名（`BaseMapper` / `BaseRepository`） */
  superType: string;
  /**
   * ★ 该契约**继承来的方法名**。
   *
   *   key   = 父类型简单名
   *   value = 方法名列表
   */
  inheritedMethods?: Record<string, string[]>;
}

/**
 * ★★★ v17：**方法级注解规则** —— 「方法身上的注解意味着什么」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么必须和类级注解分开
 * ══════════════════════════════════════════════════════════════
 *
 *   类级注解定的是「这个**类**在哪一层」，
 *   方法级注解定的是「这个**方法**在哪一层」——
 *   两者粒度不同，语义也不同。
 *
 *   ★ 典型例子（Spring）：
 *
 *     @RestController          ← 类级 → 入口层
 *     class NoticeController {
 *       @GetMapping("/list")    ← 方法级 → 这个方法是入口
 *       public List<X> list() {...}
 *
 *         validate() { ... }    ← 方法级 → 纯计算 → 支撑层
 *       private boolean validate(X x) {...}
 *     }
 *
 *   ★ 如果只做类级判定，这个 Controller 的所有方法都会是入口层 ——
 *     而 `validate()` 明明是纯计算。
 *
 *   ★ 入口层判定是**方法级**最关键的判据 ——
 *     有了它，「哪些方法是入口」就是事实，而不是推断。
 */
export interface MethodAnnotationRule {
  /** 注解简单名（不带包名） */
  name: string;
  /** 命中后的层 */
  layer: Layer;
  /** 命中后的细分（基础层 kind / 支撑层 kind） */
  foundationKind?: FoundationKind;
  supportKind?: SupportKind;
}

/**
 * ★ 命名约定 —— 「名字长这样，大概是什么角色」。
 *
 * ★ 这是**最弱**的证据（`roleSource: 'name'`），
 *   所以必须可被规则包里的注解事实纠正。
 *
 * ★ 为什么放在规则包而不是内核：
 *   Java 后端叫 `*Mapper`，Python 后端叫 `*Repository`，
 *   Go 后端可能叫 `*Store` —— 约定本来就随框架/社区而变。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v17：意图型命名**不再产生层判定**
 * ══════════════════════════════════════════════════════════════
 *
 *   命名规则严格分成两类：
 *
 *   **结构型**（structural）—— 名字直接对应一个**语法结构**：
 *     `*Repository` / `*Mapper` / `*Dao` → 继承自框架契约
 *     `*DTO` / `*PO` / `*VO` / `*Request` → 纯数据载体
 *     `*Config` / `*Configuration` → 配置类
 *   → 可信度高（`roleSource: 'name'`），可被事实纠正
 *
 *   **意图型**（intentional）—— 名字表达**业务意图**，不表达结构：
 *     `*Service` / `*Client` / `*Provider` / `*Util` / `*Converter`
 *   → ★ **不能用来定层**。
 *     `LoginRateLimiter`（@Service，只碰 Redis）→ 基础层·缓存
 *     `PoolService`（只做转发）→ 可能是支撑层
 *
 *   ★ ★★ 关键决策：意图型命名**已被移除** ★★
 *     移除后，功能层判定**只**来自：
 *       ① 框架注解（@Service 等）
 *       ② 结构证据（方法级触达画像）
 *     —— 不再有「靠名字猜出来的层永远无法被纠正」这个死结。
 */
export interface NamingRule {
  /** 正则（匹配类名）→ 角色 */
  service?: { pattern: string; role: Role }[];
  repository?: { pattern: string; role: Role }[];
  data?: { pattern: string; role: Role }[];
  support?: { pattern: string; role: Role }[];
  /** 远程客户端（基础层·远程） */
  remote?: { pattern: string; role: Role }[];
}

/**
 * ★ 资源类型 —— 「哪些类型是外部资源」。
 *
 * ★ 用于基础层细分（storage / cache / mq / remote / sdk）。
 */
export interface ResourceRule {
  storage?: string[];
  cache?: string[];
  mq?: string[];
  remote?: string[];
  sdk?: string[];
}

/**
 * 框架自动激活探测器 —— 决定一个工作区应该激活哪些框架规则包。
 */
export interface ProfileDetector {
  /** 从导入路径前缀命中，如 'org.springframework' / 'fastapi' */
  importPrefixes?: string[];
  /** 从类级或方法级注解名命中 */
  annotations?: string[];
  /** 从技术栈命中 */
  stacks?: Stack[];
}

/**
 * ★★★ 框架规则包 —— 一个框架的分类「方言」。
 */
export interface FrameworkProfile {
  /** 规则包 id（写进 `facts.profiles`，如 `spring` / `mybatis-plus`） */
  id: string;
  /** 显示名（给用户看） */
  label: string;
  /** 适用的技术栈（空数组表示跨技术栈通用） */
  stacks: Stack[];
  /** 自动激活探测规则 */
  detector?: ProfileDetector;
  /** 注解规则 */
  annotations?: AnnotationRule[];
  /**
   * ★★★ v17：**方法级注解规则** —— 「方法身上的注解意味着什么」。
   *
   * ★ 入口层判定的最强证据：
   *   `@GetMapping` / `@PostMapping` → 这个方法**就是**入口
   *   `@Scheduled` / `@KafkaListener` → 也是入口
   */
  methodAnnotations?: MethodAnnotationRule[];
  /** 存储契约 */
  storageContracts?: StorageContractRule[];
  /** 出站客户端契约标记（优先级高于入口层 HTTP 注解，防止 Feign/HttpExchange 接口被误判为入口） */
  outboundMarkers?: string[];
  /** 隐式入口标记（事件监听 / 定时任务 / MQ 消费 / Filter / 启动生命周期等无显式 HTTP 入边入口） */
  implicitEntryMarkers?: string[];
  /** 事务与编排边界标记（命中则说明处于事务协调边界，优先支持 function 判层） */
  transactionMarkers?: string[];
  /** 数据实体/模型标记注解与基类（与纯字段访问器结构判据互补） */
  dataMarkers?: string[];
  /** 外部 IO 导入库映射（包前缀或模块名 → 基础层资源类别） */
  ioLibraries?: Record<string, FoundationKind>;
  /** @deprecated 命名规则已从静态分类移除，仅作兼容保留 */
  naming?: NamingRule;
  /** 资源类型 */
  resources?: ResourceRule;
  /**
   * ★ 优先级 —— 多个规则包同时命中时谁优先。
   *
   *   ★ 数字越大越优先。
   */
  priority?: number;
  /**
   * ★ 纯通用规则包（不含具体 Web 框架耦合）。
   *
   *   例：`generic-io` —— 跨语言外部 IO 驱动基线。永远激活，优先级最低。
   */
  generic?: boolean;
}

/**
 * ★★★ 规则上下文 —— 通用引擎消费规则包的**唯一入口**。
 *
 * ★ 通用引擎不 import 任何规则包，只接收这个对象。
 */
export interface ProfileContext {
  /** 激活的规则包（按优先级降序） */
  readonly profiles: readonly FrameworkProfile[];
  /** 本次涉及的技术栈 */
  readonly stacks: readonly Stack[];

  /** 查注解规则 —— 「这个注解名有没有被定义？」 */
  annotationRule(name: string): AnnotationRule | undefined;

  /** 查方法级注解规则 —— 「这个方法上的注解意味着什么层？」 */
  methodAnnotationRule(name: string): MethodAnnotationRule | undefined;

  /** 查存储契约 —— 「继承/实现了这些父类型中的哪个？」 */
  storageContract(superTypes: readonly string[]): StorageContractRule | undefined;

  /** 查继承方法集 —— 「这个父类型上有哪些继承来的方法？」 */
  inheritedMethods(superType: string): string[] | undefined;

  /** 单元是否命中出站客户端契约（如 @FeignClient / @HttpExchange） */
  isOutboundContract(unit: CodeUnit): boolean;

  /** 单元是否命中隐式框架入口契约（事件 / 定时 / MQ / Filter / Runner） */
  isImplicitEntry(unit: CodeUnit): boolean;

  /** 单元是否带有事务或本地连接管理边界标记 */
  hasTransactionMarker(unit: CodeUnit): boolean;

  /** 单元是否带有数据模型注解或基类契约 */
  isDataMarker(unit: CodeUnit): boolean;

  /** 查导入包/模块属于哪种外部 IO 资源类别 */
  ioLibraryKind(importTarget: string): FoundationKind | undefined;

  /** 返回当前激活的规则包 */
  activeProfiles(): readonly FrameworkProfile[];

  /** @deprecated 命名规则已废除，始终返回空数组 */
  namingRules(kind: keyof NamingRule): { pattern: string; role: Role }[];

  /** 查资源类型 —— 「这个类型是存储/缓存/队列/远程/SDK 吗？」 */
  resourceKind(typeName: string): FoundationKind | undefined;

  /** @deprecated 命名规则已废除，空对象 */
  readonly genericNaming: NamingRule;
}

/**
 * ★ 层序 —— 「从上往下」的顺序。
 *
 * ★ 数据体挂载要顺着层序（入口 → 功能 → 基础），
 *   不能任意配对（否则会产生一堆无意义的双向挂载）。
 */
export const LAYER_ORDER: readonly Layer[] = ['entry', 'function', 'foundation'];
