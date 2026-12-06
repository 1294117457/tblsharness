import type { CodeUnit, MethodEdge, MethodSig } from '../ir/index.js';
import { parseMethodId } from '../ir/methodId.js';

/**
 * ════════════════════════════════════════════════════════════
 * ★★★ v26：**核心方法 vs 辅助方法** —— 「这个方法是给谁用的」
 * ════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 问题（用户原话）
 * ══════════════════════════════════════════════════════════════
 *
 *   「根据调用关系链路，首先区分入口、功能、持久层中的
 *     **辅助方法**和**核心方法**，
 *     工程目录和画布中对应类中的方法显示效果也不同，
 *     然后点击某个辅助方法时，
 *     实际显示辅助方法关联的**核心方法的链路**」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 真实案例（Attribution_Analysis · QuantConfigService）
 * ══════════════════════════════════════════════════════════════
 *
 *   ```java
 *   @Override                                        ← 核心方法（对外契约）
 *   public List<Map<String, Object>> listBars() {
 *     return listRows(() -> quantClient.configBars(), "configBars");
 *   }                                                ← ↑ 辅助方法（内部细节）
 *
 *   private List<Map<String, Object>> listRows(...) { ... }
 *   private Map<String, Object> saveOne(...) { ... }
 *   private void invokeVoid(...) { ... }
 *   ```
 *
 *   ★ 用户点 `listRows` 时想看的是：
 *     `listBars`（核心）→ `QuantClient#configBars`（基础层·远程）
 *     —— 而不是 `listRows` 自己那个「拆信封」的小链路。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ 判定 —— **双信号**，语法事实优先
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **语法事实**：`private` 修饰符 / Python `_` 前缀
 *      —— 最强。源码里写着的，编译器认，人也认。
 *
 *   ② **拓扑事实**：只被**同类**方法调用
 *      —— 补充。「没人从外面调它，只有自己人调」= 内部细节。
 *
 *   ★ 为什么 ② 不能单独用：
 *     一个 `public` 的接口 `default` 方法只被同类调用，
 *     但它**仍然是契约**（对外可见的实现）。
 *     把它当辅助方法 → 用户在树上找不到这个公开方法 ❌
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ **排除项** —— 这些**永远**是核心方法
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 入口 handler —— 有 `@GetMapping` / `@KafkaListener` 等
 *      （Spring 支持 `private` 的 handler 方法！不能一刀切）
 *
 *   ② `public` / `protected` 且**有外部调用者**
 *      —— 它对外暴露过，不是内部细节
 *
 *   ③ 单元本身是**接口**时的方法
 *      —— 接口方法全是契约（哪怕实现里是 private，
 *         合并后接口上的方法也是对外承诺）
 *
 *   ★ 「宁缺毋滥」：宁可把辅助方法当核心方法（多显示），
 *     也别把核心方法当辅助方法（藏起来）。
 */

/** 方法的「角色」—— 核心还是辅助。 */
export type MethodKind = 'core' | 'helper';

/**
 * ★★★ 判定上下文 —— 判定需要哪些外部信息。
 *
 * ★ 为什么要「单元索引」而不是只给一个单元：
 *   判「调用者是不是辅助方法」时，
 *   需要拿到**调用者所在单元**的类型和它的方法签名。
 */
export interface MethodKindContext {
  /** 全部代码单元 —— 用于查调用者所在的单元 */
  units: readonly CodeUnit[];
  /** 全局方法级边 —— 用来算「谁调了我」 */
  methodEdges: readonly MethodEdge[];
}

/**
 * ★★★ 方法上有没有「**行为性注解**」—— 声明「这个方法该被怎么调」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据：**排除清单**（而不是包含清单）
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 为什么用排除清单：
 *     行为性注解的种类**没法穷举** ——
 *     Spring / Jakarta / JPA / MyBatis / 各种自定义注解
 *     都在往方法上加东西。
 *
 *     ★ 但「**不改变方法行为**」的注解是有**共性**的：
 *       · 编译器提示（`@SuppressWarnings` / `@SafeVarargs`）
 *       · 文档（`@Deprecated` / `@see`）
 *       · 纯标记（`@VisibleForTesting` / `@Override`）
 *
 *     ★ 这些是**少数**，用排除清单更稳 ——
 *       遇到没见过的框架注解，默认「有行为」→ 保守当核心方法。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 真实案例（Attribution_Analysis · QuantConfigServiceImpl）
 * ══════════════════════════════════════════════════════════════
 *
 *   ```java
 *   @SuppressWarnings("unchecked")
 *   private List<Map<String, Object>> listRows(...) { ... }   ← 辅助方法
 *   ```
 *
 *   ★ `@SuppressWarnings` 是**编译器提示**（关掉警告），
 *     不是**行为声明**（这个方法该被谁调、什么时候调）。
 *     它不影响方法的角色 ❌
 */
const NON_BEHAVIORAL_ANNOTATIONS = new Set([
  // ── 编译器提示 ──
  'SuppressWarnings',
  'SafeVarargs',
  // ── 文档 / 标记 ──
  'Deprecated',
  'Override',
  'VisibleForTesting',
  'VisibleForTesting2',
  'ApiStatus',
  'CheckReturnValue',
  // ── Lombok（生成代码的标记）──
  'SneakyThrows',
]);

/** 方法上有没有「行为性注解」。 */
export function hasBehavioralAnnotation(method: MethodSig): boolean {
  for (const ann of method.annotations ?? []) {
    // ★ 注解名可能带参数（`@SuppressWarnings("x")`）——
    //   扫描器存的是纯名字，但保险起见剥掉可能的参数。
    const name = ann.split('(')[0]!.trim();
    if (NON_BEHAVIORAL_ANNOTATIONS.has(name)) continue;
    return true;
  }
  return false;
}

/**
 * ★★★ 判定一个方法是「核心方法」还是「辅助方法」。
 *
 * @param method 目标方法
 * @param unit   方法所属单元
 * @param ctx    判定上下文
 */
export function classifyMethodKind(
  method: MethodSig,
  unit: CodeUnit,
  ctx: MethodKindContext,
): MethodKind {
  // ══════════════════════════════════════════════════════════
  // ★ 排除项 ①：**入口 handler** —— 永远核心
  // ══════════════════════════════════════════════════════════
  //
  //   Spring 允许 `private` 的 handler 方法：
  //
  //     @RestController
  //     class X {
  //       @GetMapping("/x")
  //       private String x() { ... }   ← private，但它是入口！
  //     }
  //
  //   ★ 判据：方法上有**行为性注解** → 它是被框架点名的，
  //     不是「顺手写的内部细节」。
  //
  //   ★ 注意：**不是**「任何注解」——
  //     `@SuppressWarnings("unchecked")` 是编译器提示，
  //     不改变方法的行为。真实案例（QuantConfigServiceImpl）：
  //
  //       @SuppressWarnings("unchecked")
  //       private List<Map<String, Object>> listRows(...) { ... }   ← 辅助方法！
  //
  //     一刀切按「任何注解」判，会把这类辅助方法漏掉 ❌
  if (hasBehavioralAnnotation(method)) return 'core';

  // ══════════════════════════════════════════════════════════
  // ★ 排除项 ②：**接口上的方法** —— 全是契约
  // ══════════════════════════════════════════════════════════
  //
  //   接口方法定义的是「契约」——
  //   哪怕实现类里它是 private（虽然少见），
  //   合并到接口上后它仍然代表对外承诺。
  //
  //   ★★★ v26：**但 `internal` 的要排除** ★★★
  //
  //     接口 / 实现合并后，接口上会挂着实现的 private 方法 ——
  //     它们标了 `internal: true`（不是契约，是实现细节）。
  //
  //     ★ 如果这里一刀切「接口方法全是核心」，
  //       合并后的 private 方法就识别不出是辅助方法了 ❌
  if (unit.kind === 'interface' && !method.internal) return 'core';

  // ══════════════════════════════════════════════════════════
  // ★ 找「谁调了我」—— 只算**确定的**边
  // ══════════════════════════════════════════════════════════
  const callers = inboundCallers(method.name, unit.id, ctx.methodEdges);

  // ══════════════════════════════════════════════════════════
  // ★ 判据 ①：**语法事实** —— `private` = 辅助方法
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 但要先确认「没有外部调用者」——
  //     一个 private 方法被**外部**调用，说明有反射 / 框架魔法，
  //     保守起见当核心方法。
  if (method.visibility === 'private') {
    const hasExternalCaller = callers.some((c) => c.unitId !== unit.id);
    if (!hasExternalCaller) return 'helper';
  }

  // ══════════════════════════════════════════════════════════
  // ★ 判据 ②：**拓扑事实** —— 只被同类调用 = 内部细节
  // ══════════════════════════════════════════════════════════
  //
  //   ★★★ 只对 `protected` 生效，**`public` 不算** ★★★
  //
  //   ★ 为什么 public 不算：
  //     `public` 是**对外承诺** —— 它写在类契约上，
  //     外部完全可以调（只是当前工程里恰好没人调）。
  //
  //     ★ 真实反例（`PoolService#memberCounts`）：
  //
  //       public Map<Long,Integer> memberCounts(List<StockPoolPO> rows)
  //
  //       它在工程里**只被自己类的 `list` 调** ——
  //       按拓扑规则会被判成「辅助方法」，
  //       点它就会重定向到 `list`，中心不再是 `memberCounts` ❌
  //
  //       ★ 但用户点 `memberCounts` 就是想看**它自己**的链路
  //         （它 → MemberMapper#selectMemberCounts），
  //         上游 `list` 在同一次 BFS 里自然会出现 ✅
  //
  //   ★ `protected` 不同 —— 它对外**不暴露**，
  //     只被同类调用就是「本类专用」→ 内部细节 ✅
  //
  //   ★ 保守原则：「宁缺毋滥」——
  //     少判一个辅助方法（多显示）好过误判（藏掉契约）。
  //
  //   ★ 必须**有调用者**且**全部是同类**：
  //     一个没人调的方法（孤儿）→ 不判（可能是动态派发）→ 保持核心。
  if (
    method.visibility === 'protected' &&
    callers.length > 0 &&
    callers.every((c) => c.unitId === unit.id)
  ) {
    return 'helper';
  }

  // ══════════════════════════════════════════════════════════
  // ★ 其它 —— 核心方法（保守）
  // ══════════════════════════════════════════════════════════
  return 'core';
}

/**
 * ★ 找「谁调了这个方法」—— 返回调用者（单元 id + 方法名）。
 *
 * ★ 只用 `via !== 'fallback'` 的边 ——
 *   `fallback` 是「猜的」（方法级解析失败退回文件级），
 *   拿它判断「谁调了我」不可靠。
 *
 * ★ 按「单元 id + 方法名」匹配，不比 arity ——
 *   与 `methodPath.ts` 的 `splitMethodId` 口径一致。
 */
export function inboundCallers(
  methodName: string,
  unitId: string,
  methodEdges: readonly MethodEdge[],
): { unitId: string; name: string }[] {
  const out: { unitId: string; name: string }[] = [];
  const seen = new Set<string>();

  for (const e of methodEdges) {
    if (e.via === 'fallback') continue;
    const callee = parseMethodId(e.to);
    if (!callee) continue;
    if (callee.unitId !== unitId || callee.name !== methodName) continue;

    const caller = parseMethodId(e.from);
    if (!caller) continue;

    const key = `${caller.unitId}#${caller.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ unitId: caller.unitId, name: caller.name });
  }

  return out;
}

/**
 * ★★★ 找出这个方法**关联的核心方法** —— 「点辅助方法时该看谁的链路」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 语义
 * ══════════════════════════════════════════════════════════════
 *
 *   「辅助方法关联的核心方法」= **调用了它**的那些方法。
 *
 *   ```java
 *   public List<...> listBars()    { return listRows(...); }   ← 调用者
 *   public List<...> listFactors() { return listRows(...); }   ← 调用者
 *   private List<...> listRows(...) { ... }                    ← 辅助方法
 *   ```
 *
 *   ★ 点 `listRows` → 显示 `listBars` 的链路（→ `QuantClient#configBars`）
 *     和 `listFactors` 的链路。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 返回什么
 * ══════════════════════════════════════════════════════════════
 *
 *   返回**调用者方法 id** 列表（`<unitId>#<method>`）。
 *   空数组 = 没有核心调用者（孤儿辅助方法）→ 调用方应回退到原方法。
 *
 * @param method 目标方法
 * @param unit   方法所属单元
 * @param ctx    判定上下文
 */
export function coreMethodsOfHelper(
  method: MethodSig,
  unit: CodeUnit,
  ctx: MethodKindContext,
): string[] {
  // ★ 只找**核心方法**当调用者 —— 辅助方法调辅助方法不应该成为准中心
  const callers = inboundCallers(method.name, unit.id, ctx.methodEdges);

  const unitById = new Map(ctx.units.map((u) => [u.id, u]));

  const out: string[] = [];
  for (const c of callers) {
    const callerUnit = unitById.get(c.unitId);
    if (!callerUnit) continue;

    const sig = (callerUnit.methods ?? []).find((m) => m.name === c.name);
    if (!sig) continue;

    // ★ 调用者本身是辅助方法 → 跳过（往上再找一层）
    if (classifyMethodKind(sig, callerUnit, ctx) === 'helper') continue;

    out.push(`${c.unitId}#${c.name}`);
  }

  return out;
}
