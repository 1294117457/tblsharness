import type { Route } from '../../ir/index.js';
import { parseParams, unwrapType } from './params.js';
import { collectAnnotations, parseStringArg } from './annotations.js';
import type { RawJavaMethod } from './types.js';

/**
 * ★★★ Java 路由抽取。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 它回答「哪些方法是 HTTP 入口」
 * ══════════════════════════════════════════════════════════════
 *
 * ★★★ v25：**Feign 客户端不是入口** ★★★
 *
 *   旧版有个致命漏洞：
 *
 *     @FeignClient(name = "collector")
 *     public interface CollectorClient {
 *       @GetMapping("/api/collect/services")
 *       Map<String, Object> services();
 *     }
 *
 *   `@GetMapping` 被当成了**入站路由** → `CollectorClient.services()`
 *   成了一个「入口 endpoint」 → 整个接口被判成入口层 ❌
 *
 *   ★ 但 Feign 的 `@GetMapping` 是**出站**契约：
 *     它描述「我调别人哪个地址」，不是「别人调我哪个地址」。
 *
 *   ★ 判据（**框架知识**）：
 *     方法所属的类型带 `@FeignClient` / `@HttpExchange`
 *     → 这些方法的 `@XxxMapping` 是出站契约 → **不生成入站路由**
 *
 * ★ 这条判据放在**路由生成这一层**最合适 ——
 *   因为错误的根源就是「把出站契约当入站路由」。
 */

/** ★ HTTP 方法映射注解 → HTTP 动词 */
const HTTP_METHOD_ANNOTATIONS: Record<string, Route['method']> = {
  GetMapping: 'GET',
  PostMapping: 'POST',
  PutMapping: 'PUT',
  DeleteMapping: 'DELETE',
  PatchMapping: 'PATCH',
};

/**
 * ★ 出站客户端的**类型级**注解。
 *
 * ★ 这些注解标在**接口/类**上，标在方法上的 `@GetMapping` 才是出站契约。
 */
const OUTBOUND_CLIENT_ANNOTATIONS = new Set([
  'FeignClient',
  'HttpExchange',
  'HttpClient',
  'RetrofitClient',
]);

/**
 * ★ 拼接路径 —— 类级前缀 + 方法级子路径。
 */
export function joinPath(base: string, sub: string): string {
  const b = (base ?? '').replace(/\/+$/, '');
  const s = (sub ?? '').replace(/^\/+/, '');
  if (!b) return `/${s}`;
  if (!s) return b;
  return `${b}/${s}`;
}

/**
 * ★★★ 判断一个 HTTP 注解代表哪个动词。
 */
export function httpMethodOf(annotation: string, args?: string): Route['method'] | undefined {
  const mapped = HTTP_METHOD_ANNOTATIONS[annotation];
  if (mapped) return mapped;
  // @RequestMapping(method = RequestMethod.GET)
  if (annotation === 'RequestMapping') {
    const m = /RequestMethod\.(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)/.exec(args ?? '');
    if (m) return m[1] as Route['method'];
  }
  return undefined;
}

/**
 * ★★★ 判断这个类型是不是**出站客户端** —— 它的 `@XxxMapping` 不是入站路由。
 *
 * ★ 判据走规则包 —— 因为「哪些注解代表出站客户端」是**框架知识**：
 *   Spring WebFlux 的 `@HttpExchange`、Feign 的 `@FeignClient` …
 *   加新框架时改规则包，不改内核。
 *
 * @param classAnnotations 类型上的注解名
 */
export function isOutboundClient(classAnnotations: string[]): boolean {
  return classAnnotations.some((a) => OUTBOUND_CLIENT_ANNOTATIONS.has(a));
}

/**
 * ★★★ 抽取路由。
 *
 * @param methods          已切出的方法
 * @param routeBase        类级 `@RequestMapping` 前缀
 * @param outboundClient   该类型是否是出站客户端（Feign 等）
 */
export function extractRoutes(
  methods: RawJavaMethod[],
  routeBase: string | undefined,
  outboundClient: boolean,
): Route[] {
  const routes: Route[] = [];

  // ★★★ v25：出站客户端的 `@GetMapping` 是**出站契约**，不生成入站路由 ★★★
  if (outboundClient) return routes;

  for (const raw of methods) {
    if (raw.isDeclaration) continue;

    const methodAnnotations = collectAnnotations(raw.raw);

    // ★ 必须优先找具体方法注解（@GetMapping 等）。
    //   方法切片会带上类级 @RequestMapping（它在 180 字窗口内），
    //   若按顺序 find 会先命中 RequestMapping，而它没有对应 HTTP 方法 → 路由被丢掉。
    const specific = methodAnnotations.filter((a) =>
      Object.keys(HTTP_METHOD_ANNOTATIONS).includes(a.name),
    );
    // 多个 RequestMapping 时取最后一个 —— 切片里靠后的那个才是方法自己的
    const requestMappings = methodAnnotations.filter((a) => a.name === 'RequestMapping');
    const httpAnn = specific[specific.length - 1] ?? requestMappings[requestMappings.length - 1];
    if (!httpAnn) continue;

    const method = httpMethodOf(httpAnn.name, httpAnn.args);
    if (!method) continue;

    const subPath = parseStringArg(httpAnn.args ?? '') ?? '';
    const path = joinPath(routeBase ?? '', subPath);
    const params = parseParams(raw.params);
    const returnType = unwrapType(raw.returnType);

    const permAnn = methodAnnotations.find(
      (a) => a.name === 'RequirePermission' || a.name === 'RBACRequirePermission',
    );
    const permission = permAnn ? parseStringArg(permAnn.args ?? '') : undefined;

    routes.push({
      method,
      path,
      rawPath: path,
      handler: raw.name,
      params,
      returns: returnType,
      permission: permission ?? undefined,
      stack: 'java',
    });
  }

  return routes;
}
