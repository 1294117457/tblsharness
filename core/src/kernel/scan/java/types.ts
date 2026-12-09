/**
 * ★★★ Java 扫描器的**共享类型与正则**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么单独抽这一层
 * ══════════════════════════════════════════════════════════════
 *
 *   `java.ts` 曾经是 1882 行的单文件，里面混着六件事：
 *
 *     ① 正则与常量      ② 注解解析      ③ 方法抽取
 *     ④ 路由抽取        ⑤ 引用/依赖抽取  ⑥ 角色判定
 *
 *   拆开后它们各自成文件，但**正则和类型必须共享** ——
 *   否则同一个正则会散落在两处，各改各的，行为漂移。
 *
 *   ★ 所以这个文件是「词汇表」：只放**跨模块共享**的东西。
 *     模块私有的东西留在模块自己的文件里。
 */

/** ★ 抽取到的注解（简化名 + 原始参数串）。 */
export interface JavaAnnotation {
  /** 注解简单名（不含 @，不含包名） */
  name: string;
  /** 括号里的原始参数串（没有括号时是 undefined） */
  args?: string;
}

/** ★ 抽取到的方法（原始形态，尚未转成 `MethodSig`）。 */
export interface RawJavaMethod {
  /** 方法前的注解窗口 + 签名（用于路由识别） */
  raw: string;
  /** 返回类型（原始文本，可能带泛型） */
  returnType: string;
  /** 方法名 */
  name: string;
  /** 参数列表原文（`(a, b)` 去掉括号） */
  params: string;
  /** 访问修饰符（public/protected/private） */
  modifier?: string;
  /** 是否声明了 static 修饰符 */
  isStatic?: boolean;
  /** 方法上的注解名（不含 @） */
  annotations?: string[];
  /** 方法体（含大括号） */
  body: string;
  /** ★ 这是不是类/接口声明误匹配出来的 */
  isDeclaration: boolean;
}

/** ★ 类级注解的解析结果。 */
export interface ParsedClassAnnotations {
  /** 全部类级注解 */
  annotations: JavaAnnotation[];
  /** 类级 `@RequestMapping` 的路径前缀 */
  routeBase?: string;
}

// ════════════════════════════════════════════════════════════
// 正则
// ════════════════════════════════════════════════════════════

/** ★ 注解 —— `@Foo` / `@Foo(bar = 1)` */
export const ANNOTATION_RE = /@([A-Za-z_][\w.]*)\s*(?:\(([^)]*)\))?/g;

/** ★ 类/接口/枚举/记录声明 —— 取类名 */
export const CLASS_RE = /\b(?:public\s+|abstract\s+|final\s+)*(?:class|interface|enum|record)\s+(\w+)/;

/**
 * ★ 方法声明 —— `public List<X> foo(...)`。
 *
 * ★ v9：支持方法级泛型参数：
 *   `public static <PO> List<PO> query(BaseMapper<PO> mapper, ...)`
 *   → 泛型参数段是可选的，否则 `List` 会被当成方法名。
 */
export const METHOD_RE =
  /(public|protected|private)\s*(?:static\s+|final\s+|abstract\s+|synchronized\s+|native\s+)*(?:<\s*[A-Za-z_$][\w$]*\s*(?:,\s*[A-Za-z_$][\w$]*\s*)*>\s*)?([\w.]+(?:\s*<[^<>]*(?:<[^<>]*>)?[^<>]*>)?(?:\[\])?)\s+(\w+)\s*\(((?:[^()]|\([^()]*\))*)\)/g;

/**
 * ★ 接口方法 —— 没有访问修饰符的那些。
 *
 * ★ Java 的接口方法默认 public，源码里通常不写修饰符：
 *   `List<PoolMembershipRow> selectMemberCounts(List<Long> poolIds);`
 */
export const INTERFACE_METHOD_RE =
  /(?:^|\n)\s*(?:@\w+(?:\([^)]*\))?\s*)*([\w.]+(?:\s*<[^<>]*>)?(?:\[\])?)\s+(\w+)\s*\(((?:[^()]|\([^()]*\))*)\)\s*(?:;|\{)/g;

/** ★ import 语句 */
export const IMPORT_RE = /^\s*import\s+(?:static\s+)?([\w.]+(?:\.\*)?)\s*;/gm;

/**
 * ★ 字段/局部变量声明 —— `private final FooService fooService;`
 *
 * ★★★ v32：**捕获 `final`** ★★★
 *
 *   ★ 为什么要捕获：
 *     UML 的「组合」vs「聚合」靠 `final` 区分 ——
 *       `private final FooService foo;` → 组合（部分依附整体生命周期）
 *       `private FooService foo;`         → 聚合（可替换的独立对象）
 *
 *   ★ 原来 `final` 在**非捕获组**里（`(?:static\s+|final\s+|...)*`）——
 *     正则扫过就**丢掉了**，后面再也拿不到 ❌
 *     现在把它单独捕获成第 3 组。
 *
 * ★ 捕获组：
 *   ① 修饰符串（`final` / `static final` / `''`）
 *   ② 类型（`FooService`）
 *   ③ 字段名（`fooService`）
 */
export const FIELD_DECL_RE =
  /(?:private|protected|public)\s+((?:static\s+|final\s+|volatile\s+|transient\s+)*)([\w.]+(?:<[^>]+>)?(?:\[\])?)\s+(\w+)\s*(?:=|;|,)/g;

/** ★ 构造/方法参数注入 —— `(FooService fooService)` */
export const PARAM_TYPE_RE = /\b([A-Z]\w+)\s+\w+\s*(?:,|\))/g;

/**
 * ★ 继承 / 实现 —— `class Foo extends Base implements Bar`
 *
 * ★ 泛型实参也要抽 —— `BaseMapper<FooPO>` 里的 FooPO 正是实体层。
 */
export const EXTENDS_RE = /\b(?:extends|implements)\s+([\w.]+(?:<[^>]*>)?)/g;

/**
 * ★ 控制流关键字 —— 不是方法名。
 *
 * ★ `if (x) {` 会被 `INTERFACE_METHOD_RE` 误匹配成方法。
 */
export const CONTROL_KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'try',
  'catch',
  'finally',
  'return',
  'new',
  'throw',
  'throws',
  'assert',
  'synchronized',
  'super',
  'this',
  'break',
  'continue',
  'instanceof',
  'class',
  'interface',
  'enum',
  'record',
  'extends',
  'implements',
]);

// ════════════════════════════════════════════════════════════
// 判定
// ════════════════════════════════════════════════════════════

/** ★ 这个源文件是不是一个接口声明。 */
export function isInterfaceSource(source: string): boolean {
  return /^\s*(?:public\s+)?interface\s+\w+/m.test(source);
}

/**
 * ★ 注解名归一化 —— 去掉包名前缀。
 *
 *   `@org.springframework.web.bind.annotation.GetMapping`
 *     → `GetMapping`
 *
 * ★ 因为规则包按**简单名**匹配（`ctx.annotationRule('GetMapping')`）。
 */
export function normalizeAnnotation(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? name : name.slice(dot + 1);
}
