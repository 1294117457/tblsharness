import type { Role } from '../../ir/index.js';
import type { ProfileContext } from '../../taxonomy/profiles/types.js';
import {
  ANNOTATION_RE,
  normalizeAnnotation,
  type JavaAnnotation,
  type ParsedClassAnnotations,
} from './types.js';

export type { JavaAnnotation };

/**
 * ★★★ Java 注解解析。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 它回答两个问题
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 「这个类身上有哪些注解？」→ 供规则包判定角色
 *   ② 「这个类级 @RequestMapping 的路径前缀是什么？」→ 供路由拼接
 *
 * ★★★ v25：**类级注解规则从规则包查** ★★★
 *
 *   之前 `java.ts` 自己硬编码了一份注解表：
 *
 *     RestController / Controller  → controller
 *     Service                      → service
 *     Repository / Mapper          → repository
 *     Entity / Table / TableName   → po
 *
 *   ★ 那份表**和规则包重复**，而且**漏了 `@FeignClient`** ——
 *     于是 `CollectorClient` 判不出 kind → 落到名称规则 →
 *     再被方法级 `@GetMapping` 拉成入口层 ❌
 *
 *   ★ 现在：**注解 → 角色/kind 的映射由规则包提供**
 *     （`spring.ts` / `mybatis-plus.ts`），通用引擎不认识任何框架注解名。
 *
 *   优先级：`ProfileContext.annotationRule()` > 本文件的名字兜底。
 */

/**
 * ★★★ 解析类级注解（只取 `class` 关键字之前的）。
 *
 * ★ 必须与方法级注解分开：
 *   类级注解在 `class` 之前，方法级注解在 `class` 之后。
 *
 * @param source 源码全文
 * @param classPos `class` 关键字的位置（源码里找不到就取全文）
 */
export function parseClassAnnotations(source: string, classPos = -1): ParsedClassAnnotations {
  const head = classPos >= 0 ? source.slice(0, classPos) : source;
  const annotations = collectAnnotations(head);

  // 类级 @RequestMapping 的路径前缀
  const requestMapping = annotations.find((a) => a.name === 'RequestMapping');
  const routeBase = requestMapping ? parseStringArg(requestMapping.args ?? '') : undefined;

  return { annotations, routeBase };
}

/**
 * ★ 抽取一段文本里的全部注解。
 *
 * ★ 为什么要排除**注释**里的注解：
 *   `// @Deprecated 用这个` 里的 `@Deprecated` 不是真注解。
 *   但完整剥注释需要词法分析 —— 代价太高。
 *   折中：只处理**行注释和块注释**，不处理字符串字面量。
 */
export function collectAnnotations(text: string): JavaAnnotation[] {
  const stripped = stripComments(text);
  const out: JavaAnnotation[] = [];
  ANNOTATION_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ANNOTATION_RE.exec(stripped))) {
    out.push({ name: normalizeAnnotation(m[1] ?? ''), args: m[2] });
  }
  return out;
}

/**
 * ★★★ 剥掉行注释与块注释。
 *
 * ★ 为什么需要：
 *   注释里出现的 `@GetMapping` / `@Deprecated` 会被当成真注解 ——
 *   而这个工程里「用注释解释注解」的做法非常常见
 *   （比如在 JSDoc 里写「这个方法对应 @GetMapping 路由」）。
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/**
 * ★ 抽取方法上的注解（只取紧挨方法签名的那一段）。
 *
 * @param slice 方法前 180 字符的窗口
 */
export function parseMethodAnnotations(slice: string): JavaAnnotation[] {
  return collectAnnotations(slice);
}

/**
 * ★ 解析注解的第一个字符串参数。
 *
 *   `@RequestMapping("/api/xxx")`      → `/api/xxx`
 *   `@RequestMapping(value = "/api")`  → `/api`
 *   `@RequestMapping(path = "/api")`    → `/api`
 */
export function parseStringArg(args: string): string | undefined {
  const m = /"([^"]*)"/.exec(args);
  return m?.[1];
}

/**
 * ★ 解析注解的字符串列表参数。
 *
 *   `@Table(name = {"a", "b"})` → `['a', 'b']`
 */
export function parseStringList(args: string): string[] {
  const out: string[] = [];
  for (const m of args.matchAll(/"([^"]*)"/g)) out.push(m[1] ?? '');
  return out;
}

// ════════════════════════════════════════════════════════════
// ★★★ v25：**注解 → 角色 / kind** —— 走规则包
// ════════════════════════════════════════════════════════════

/**
 * ★★★ 查类级注解规则 —— **规则包优先**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判定顺序
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 规则包（`ctx.annotationRule`）—— 框架增强规则，优先级最高
 *      · `@RestController` → entry
 *      · `@Service`        → function
 *      · `@Mapper`         → foundation/storage
 *      · `@FeignClient`    → foundation/remote ★ 之前漏掉的
 *
 *   ② 通用兜底 —— **结构型**（不是意图型）
 *      · `@Entity` / `@Table` / `@TableName` → po
 *      · `@Data` / `@Value` / `@Builder`      → 数据载体候选
 *
 * ★ ② 之所以还留着 `@Entity`/`@Table`：
 *   它们**不是命名约定**，而是「这个类映射到一张表」的**声明**——
 *   属于语法级事实，任何框架都一样可靠。
 *
 * ★ ③ 什么都不匹配 → `undefined`（**不猜**）
 *   → 交给名字兜底 / 未分类，绝不硬塞。
 *
 * @param annotations 类级注解
 * @param ctx         规则上下文
 */
export function ruleFromAnnotations(
  annotations: JavaAnnotation[],
  ctx: ProfileContext,
): { role: Role; kind?: string } | undefined {
  // ── ① 规则包（框架增强）──
  for (const ann of annotations) {
    const rule = ctx.annotationRule(ann.name);
    if (!rule) continue;
    return { role: rule.role, kind: rule.kind };
  }

  // ── ② 通用兜底 —— 只认「声明式」的注解 ──
  const names = new Set(annotations.map((a) => a.name));

  // 表映射声明 —— 「这个类是一张表」
  if (names.has('Table') || names.has('TableName')) {
    return { role: { category: 'data' }, kind: 'po' };
  }
  if (names.has('Entity')) {
    return { role: { category: 'data' }, kind: 'po' };
  }

  return undefined;
}

/**
 * ★ 注解声明的资源种类 —— 走规则包的 `resources` 表。
 *
 * ★ 与 `detectJavaResourceByAnnotations` 的区别：
 *   那个函数是**硬编码**的 Java 专属表；
 *   这个走规则包 —— 加框架时改规则包，不改内核。
 *
 * @param annotations 类级注解
 * @param ctx         规则上下文
 */
export function resourceByAnnotations(
  annotations: JavaAnnotation[],
  ctx: ProfileContext,
): { kind: string; evidence: string } | undefined {
  for (const ann of annotations) {
    // ★ 规则包的 `resources.remote` 里有 `FeignClient` ——
    //   但那是**类型名**表，不是注解名表。
    //   所以注解 → 资源的映射放在这里，走「注解名是否命中资源表」。
    const kind = ctx.resourceKind(ann.name);
    if (kind) {
      return { kind, evidence: `注解声明资源：${ann.name} → ${kind}` };
    }
  }
  return undefined;
}
