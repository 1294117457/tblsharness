import type { FoundationKind, ResourceUse } from '../../ir/index.js';
import {
  detectDirectResourceUsage,
  detectHeldResource,
} from '../../taxonomy/resources.js';
import { detectIoImports } from '../../taxonomy/architecture.js';

/**
 * ★★★ Java 资源使用画像。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 它回答「这个类碰了哪些外部资源」
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 这是**分层最核心的判据** ——
 *   注解只说明「声明了什么角色」，
 *   而资源画像说明「**实际在干什么**」。
 *
 * ★ 两类判据：
 *   ① **类型级** —— 代码里出现了 RedisTemplate / KafkaTemplate …
 *      → 直接操作 → 基础层
 *   ② **注解级** —— `@FeignClient` / `@KafkaListener` …
 *      → 类型名里没有任何线索，只有注解能识别
 */

/**
 * ★★★ Java 的**注解级**资源判据。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要它
 * ══════════════════════════════════════════════════════════════
 *
 *   有一类远程客户端，**类型名里没有任何 HTTP 线索**：
 *
 *     @FeignClient(name = "collector", url = "...")
 *     public interface CollectorClient {
 *       @GetMapping("/api/collect/services")
 *       Map<String, Object> services();
 *     }
 *
 *   ★ `CollectorClient` 这个名字既不含 `Http` 也不含 `RestTemplate` ——
 *     类型级判据完全识别不出它是「访问外部服务」的。
 *
 *   ★ 但 `@FeignClient` 是**语法级事实** ——
 *     它明确声明「这个接口是对外 HTTP 契约」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v25：**改成查规则包**
 * ══════════════════════════════════════════════════════════════
 *
 *   之前这里是**硬编码的 Java 专属表**：
 *
 *     if (names.has('FeignClient') || names.has('HttpExchange')) return 'remote';
 *
 *   ★ 问题：内核里写死了框架知识 ——
 *     而内核应该是**框架无关**的通用引擎。
 *     加一个框架（比如 Spring Cloud Gateway）就得改内核。
 *
 *   ★ 现在：`resources.remote` 表由规则包提供，
 *     内核只负责「查表 + 合并」。
 */

/**
 * ★★★ 查注解声明的资源种类 —— **走规则包**。
 *
 * @param annotations 类级注解名
 * @param ctx         规则上下文
 */
export function resourceByAnnotationNames(
  annotations: string[],
  ctx: { resourceKind: (t: string) => FoundationKind | undefined },
): { kind: FoundationKind; evidence: string } | undefined {
  for (const name of annotations) {
    // ★ 规则包的 `resources` 表登记的是**注解名**（FeignClient / KafkaListener …）
    const kind = ctx.resourceKind(name);
    if (!kind) continue;
    return { kind, evidence: `注解声明资源：${name} → ${kind}` };
  }
  return undefined;
}

/**
 * ★★★ Java 的资源使用画像 —— 类型级 + 注解级合并。
 *
 * @param source      源码
 * @param annotations 类级注解名
 * @param ctx         规则上下文
 */
export function detectJavaResourceUse(
  source: string,
  annotations: string[],
  ctx: { resourceKind: (t: string) => FoundationKind | undefined },
): ResourceUse | undefined {
  const ioImports = detectIoImports(source, 'java');
  const direct = detectDirectResourceUsage(source);
  const held = detectHeldResource(source);

  const out: ResourceUse = {};
  if (direct) out.direct = direct;
  if (held) out.held = held;
  if (ioImports.length) out.ioImports = ioImports;

  const evidence: string[] = [];
  if (direct) evidence.push(`直接操作资源：${direct}`);
  if (held) evidence.push(`持有资源：${held}`);
  if (ioImports.length) evidence.push(`IO 依赖：${ioImports.join(', ')}`);

  // ★★★ v25：注解级资源判据 —— **规则包优先**
  const ann = resourceByAnnotationNames(annotations, ctx);
  if (ann) {
    // ★ 注解判定的优先（它是明确的声明）
    if (!out.direct) out.direct = ann.kind;
    if (!out.held) out.held = ann.kind;
    evidence.push(ann.evidence);
  }

  if (evidence.length) out.evidence = evidence;

  return Object.keys(out).length ? out : undefined;
}
