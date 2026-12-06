import type { CodeUnit, Role } from '../ir/index.js';
import { foundationRole, isCorrectable, isUnresolved, role } from '../ir/index.js';
import type { Link } from '../ir/link.js';
import { externalKindsOf } from './touches.js';

/**
 * ★★★ 图结构驱动的角色修正 —— **看关系定层**。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要这一层
 * ══════════════════════════════════════════════════════════════
 *
 * 扫描时的角色判定只能看**单元自己**（注解 / 类名 / 目录名）。
 * 但很多单元自己什么都不说：
 *
 *   collector/src/context/collector/task/service.py
 *     - 没有 @Service 注解（Python 没有）
 *     - 文件名不叫 service.py（在 task/ 目录下）
 *     - 没有 __tablename__（不是实体）
 *     - 没有 Depends（它是**被**依赖的，不是依赖别人的）
 *     → 扫描时只能判成 support
 *
 * 但它**显然**是功能层 —— 因为 router 直接 import 并调用它的函数。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v4 判定依据的优先级
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 资源操作（语法事实）—— 已在扫描阶段判完，不动
 *   ② provider 返回类型（语法事实）—— 已在 providers.ts 判完
 *   ③ **图结构**（谁引用我）—— 本模块
 *   ④ 命名约定 —— 最后的兜底
 *
 * ★★★ v4 的关键改进：**只有「可纠正」的判定才会被改** ★★★
 *
 *   旧实现：`if (!isUnresolved(unit.role)) continue;`
 *     → 名字猜出来的层（`roleFromName`）**永远无法被纠正**
 *
 *   现在：`if (!isCorrectable(unit.role)) continue;`
 *     → 只有 'fact' 来源（注解 / 装饰器 / 资源命令）才不可改
 *     → 'name' / 'graph' / 'guess' 全部可被更强的证据推翻
 *
 * ══════════════════════════════════════════════════════════════
 * 判定依据：谁引用了我
 * ══════════════════════════════════════════════════════════════
 *
 *   entry      ← 被 router 直接调用         → 功能层
 *   function   ← 被功能层调用               → 功能层（子服务）
 *   foundation ← 被功能层调用，且自己访问表  → 基础层
 *
 * ★★ 关键：只认**强边**（注入 / 字段注入 / 调用 / 依赖提供）。
 *   import 边不算 —— 装配点文件 import 一切，不能据此判层。
 */

/** 强边 —— 真的调用/注入了，不是 import。 */
const STRONG_NOTES = new Set([
  '字段注入',
  '参数注入',
  '依赖注入',
  'Depends注入',
  '依赖提供',
  '调用',
  '继承',
  '构造注入',
  '会话作用域',
]);

/** 边是否代表真实的调用/注入关系。 */
function isStrongLink(link: Link): boolean {
  return STRONG_NOTES.has(link.note ?? '');
}

/**
 * ★ 角色修正 —— 返回修正后的角色映射。
 *
 * @param units 全部代码单元
 * @param links 全部关系边
 * @returns unitId → 修正后的 role（只包含**发生变化**的）
 */
export function refineRoles(units: CodeUnit[], links: Link[]): Map<string, Role> {
  const unitById = new Map(units.map((u) => [u.id, u]));
  const refined = new Map<string, Role>();

  // ── 入向强边索引：unit → 谁在用它 ──
  const strongIn = new Map<string, { from: string; note: string }[]>();
  // ── ★★ 出向强边索引：unit → 它调用了谁 ──
  //   ★ 用于「没人用我，但我用别人」的兜底定层。
  const strongOut = new Map<string, { to: string; note: string }[]>();
  for (const link of links) {
    if (link.kind !== 'code') continue;
    if (!isStrongLink(link)) continue;
    const arr = strongIn.get(link.to) ?? [];
    arr.push({ from: link.from, note: link.note ?? '' });
    strongIn.set(link.to, arr);

    const outArr = strongOut.get(link.from) ?? [];
    outArr.push({ to: link.to, note: link.note ?? '' });
    strongOut.set(link.from, outArr);
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v7：迭代到不动点 —— 消除**顺序依赖**
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 为什么要迭代：
  //     分层判据依赖「调用者的层」，而调用者的层本身也是算出来的。
  //     单趟扫描就会产生顺序依赖：
  //
  //       InternalScheduleInvoker        （先处理 → 定为功能层）
  //         └─→ InternalInvokeEndpointResolver（后处理 → 看到调用者是功能层 ✅）
  //
  //       但如果数组顺序反过来：
  //
  //       InternalInvokeEndpointResolver  （先处理 → 调用者还没定层 → 跳过 ❌）
  //         └─→ InternalScheduleInvoker
  //
  //     ★ 实证：demo-workspace 里 `InternalInvokeEndpointResolver`
  //       最后停在 `support/unknown` —— 树上根本不显示。
  //
  //   ★ 迭代到不动点：
  //     反复跑同一趟判定，直到没有任何单元的层再发生变化。
  //     ★ 层数最多 4 层（入口 → 功能 → 基础 → 数据），所以最多 4~5 趟就收敛。
  //
  //   ★ 收敛性保证：
  //     每趟只会把「待定」的单元定下来（`isCorrectable` 为 true 的），
  //     而 `isCorrectable` 判定的角色一旦定成 'fact' 就不再变 ——
  //     所以层数有限，必然收敛。
  const MAX_ROUNDS = 6;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const changed = refineRound(units, unitById, strongIn, strongOut, refined);
    if (!changed) break;
  }

  return refined;
}

/**
 * ★★★ 一趟角色修正 —— 返回本趟是否有变化。
 *
 * ★ 与旧的 `refineRoles` 主体一致，只是：
 *   ① 接收预构建的索引（多趟复用，不用重复算）
 *   ② 返回「有没有变化」（用于判断是否收敛）
 *   ③ 用**当前生效的层**（refined 优先，回落到原 role）来看调用者
 */
function refineRound(
  units: CodeUnit[],
  unitById: Map<string, CodeUnit>,
  strongIn: Map<string, { from: string; note: string }[]>,
  strongOut: Map<string, { to: string; note: string }[]>,
  refined: Map<string, Role>,
): boolean {
  let changed = false;

  /**
   * ★★★ 一个单元**当前生效**的角色 —— 已修正的优先。
   *
   * ★ 这是迭代能收敛的关键：
   *   第 1 趟把 InternalScheduleInvoker 定成功能层，
   *   第 2 趟看 InternalInvokeEndpointResolver 的调用者时，
   *   拿到的就是**功能层**而不是原始的 unknown。
   */
  const roleOf = (id: string): Role | undefined => {
    const u = unitById.get(id);
    if (!u) return undefined;
    return refined.get(id) ?? u.role;
  };

  for (const unit of units) {
    // ══════════════════════════════════════════════════════════
    // ★★★ v10：规则 -3 —— **`@Service` 与结构矛盾时的保守纠正**
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 背景：
    //     `@Service` 是**框架注解**（Spring 托管这个 bean），
    //     不是**分层注解**（它在哪一层）。
    //
    //     但我们**不能**全面降级 `@Service` ——
    //     绝大多数 `@Service` 确实是功能层，全面降级会误伤一片。
    //
    //   ★ 所以只纠正**一种明确矛盾**的形态：
    //       ① 它有 `@Service`（当前角色 = function，roleSource='fact'）
    //       ② 但它的 `touches` 显示它**只碰 1 类外部资源**
    //       ③ 且**不碰任何业务单元**（domain=false）
    //       ④ 且它的方法体**直接对资源下命令**（resourceUse.direct 存在）
    //
    //     → 它在**封装**一类资源，不是在编排业务流程 → 基础层·{资源}
    //
    //   ★ 实证（demo-workspace）：
    //     LoginRateLimiter  @Service + 直接操作 Redis + 无业务依赖
    //                       → 基础层·缓存 ✅（原来错判成功能层）
    //
    //     NewsService       @Service + 碰存储 + 碰领域 → 保持功能层 ✅
    //     AuthService       @Service + 用 Redis 缓存但也碰存储
    //                       → 保持功能层 ✅（它是「使用」不是「封装」）
    //
    //   ★ 注意：`@Service` 的 fact 身份在 `isCorrectable` 里被保护，
    //     所以这条规则必须**在 isCorrectable 检查之前**执行 ——
    //     否则永远走不到。
    //
    //   ★★★ v10：这条已合并进「规则 -1.5 结构封装的锁」 ★★★
    //   （那条锁排在调用者规则**之前**，
    //     能防止被规则 1「被入口层调用→功能层」覆盖）。
    //
    //   ★★★ v10 修正：这条锁必须放在**最前面**（在 isCorrectable 之前） ★★★
    //
    //     ① 它要纠正的单元，`roleSource` 可能是 'fact'（@Service 注解），
    //        而 'fact' 在 `isCorrectable` 里是**不可纠正**的 ——
    //        放在 isCorrectable 之后就永远走不到。
    //     ② 它要纠正的单元可能有调用者，
    //        规则 1「被入口层调用 → 功能层」会把它改回功能层。
    //
    //   ★★★ 锁的方向：**只看「它封装了什么」** ★★★
    //
    //     降级（功能 → 基础）：只碰 1 类资源 + 不碰业务单元
    //     升级（基础 → 功能）：碰了业务单元（domain=true）
    //
    //     ★ 为什么也锁「基础 → 功能」：
    //       `RedisScheduleLock`（持有 Redis + 有状态）
    //         被当成基础层·缓存，但它的 `resolveInstanceId` 是业务逻辑 ——
    //         它**碰了别的业务单元** → 是编排者 → 功能层
    const structural = structuralLock(unit);
    if (structural) {
      // ★ 幂等 —— 已是目标角色就不再写（否则每趟都算 changed，死循环）
      if (!sameRole(unit.role, structural)) {
        refined.set(unit.id, structural);
        changed = true;
      }
      continue;
    }

    // ══════════════════════════════════════════════════════════
    // ★★★ v11：**数据体锁** —— DTO / PO / VO / Request 永远不占层
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（实测 demo-workspace）：
    //     36 个 `*Request` / `*Query` / `*VO` 被判成**功能层** ❌
    //     原因：规则 1「被入口层调用 → 功能层」。
    //     而 Controller 的方法签名里带 `@RequestBody XxxRequest` ——
    //     于是 DTO「被入口层引用」了。
    //
    //   ★ 但 DTO 是什么？
    //     它是**层间流动的数据载体**，不是实现步骤。
    //     把它放在功能层，会让链路上多出一堆假节点。
    //
    //   ★ 这条必须排在**规则 1 之前** —— 否则 DTO 永远被降级成功能层。
    if (isPureDataCarrier(unit)) {
      const target = role('data', 'fact');
      if (!sameRole(unit.role, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }

    // ★★★ v4：只修正「**可纠正**」的判定 ★★★
    //   'fact'（注解 / 装饰器 / 资源命令）→ 硬事实，不动
    //   'name'（*Service / *Mapper）  → ★ 可被事实推翻
    //   'graph' / 'guess'             → 可被更强证据推翻
    if (!isCorrectable(unit.role)) continue;

    // ★ 但「已判定的横切」（util / config）有自己的位置语义 —— 也不动
    //   （isCorrectable 里已经处理）

    const inEdges = strongIn.get(unit.id);

    // ══════════════════════════════════════════════════════════
    // ★★★ 规则 -2：出向兜底 —— 「没人用我，但我用别人」
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 为什么要这条：
    //     有些类**没有入向强边**（没人注入它），但它**有出向强边**
    //     （它主动调用别人）—— 比如：
    //
    //       InternalInvokeEndpointResolver
    //         · 没有 @Component 注解 → kind='support'
    //         · 没人注入它 → 没有入向强边
    //         · 但它调用了别的东西 → 有出向强边
    //
    //     ★ 旧实现：直接 `continue` → 它永远留在 `support/unknown`，
    //       而 `buildProjectTree` 只取 function/foundation/data ——
    //       **这个类在树上根本不显示** ❌
    //
    //   ★ 判据：「它调用的是基础层吗」——
    //     是 → 它是功能层（在编排基础层）
    //     不是 → 它自己就是基础层（封装资源）
    if (!inEdges?.length) {
      const outEdges = strongOut.get(unit.id);
      if (!outEdges?.length) continue;

      // ★ 排除横切（异常 / 响应信封 / 上下文持有者）
      if (NON_BUSINESS_NAME.test(unitName(unit))) continue;

      // ★ 它调用的目标里有基础层吗？
      const calleeLayers = new Set<string>();
      for (const edge of outEdges) {
        const calleeRole = roleOf(edge.to);
        if (!calleeRole) continue;
        if (calleeRole.layer) calleeLayers.add(calleeRole.layer);
      }
      if (!calleeLayers.size) continue;

      // ★ 规则 -1 优先：架构契约（Mapper/Repository）不受影响
      if (isArchitecturalContract(unit)) {
        const target = foundationRole('storage', 'fact');
        if (!sameRole(unit.role, target)) {
          refined.set(unit.id, target);
          changed = true;
        }
        continue;
      }

      // ★★★ v10：结构封装的锁 —— 「没人用我，但我封装了一类资源」
      //
      //   ★ 这个分支里的单元**没有入向边**，
      //     所以最前面的结构锁可能已经处理过了 ——
      //     但最前面的锁在 `isCorrectable` 之前，
      //     而这里的单元在 isCorrectable 之后（可能是 'fact' 之外的），
      //     所以这里再兜一次底。
      const structuralNone = structuralLock(unit);
      if (structuralNone) {
        if (!sameRole(unit.role, structuralNone)) {
          refined.set(unit.id, structuralNone);
          changed = true;
        }
        continue;
      }

      // ★ 资源封装者 → 基础层
      if (unit.resourceUse?.direct && isResourceEncapsulator(unit)) {
        const target = foundationRole(unit.resourceUse.direct, 'fact');
        if (!sameRole(unit.role, target)) {
          refined.set(unit.id, target);
          changed = true;
        }
        continue;
      }

      // ★ 它在调用基础层 → 它是功能层（编排者）
      if (calleeLayers.has('foundation')) {
        const target = role('function', 'graph');
        if (!sameRole(unit.role, target)) {
          refined.set(unit.id, target);
          changed = true;
        }
      }
      continue;
    }

    // 看我的调用者都是什么层
    const callerLayers = new Set<string>();
    for (const edge of inEdges) {
      // ★ 用**当前生效**的层（迭代收敛的关键）
      const callerRole = roleOf(edge.from);
      if (!callerRole) continue;
      if (callerRole.layer) callerLayers.add(callerRole.layer);
    }
    if (!callerLayers.size) continue;

    // ── ★★ 排除：异常 / 常量 / 上下文持有者 ──
    //   这些类被 Controller 引用，但它们**不是功能层**：
    //     BusinessException  —— 抛异常用的
    //     CurrentUser        —— 上下文持有者（谁在处理请求）
    //     ApiResponse        —— 响应信封
    //   把它们算成功能层，链路会多出一堆噪声。
    if (NON_BUSINESS_NAME.test(unitName(unit))) continue;

    // ══════════════════════════════════════════════════════════
    // ★★★ 规则 -1（新）：**架构契约锁** —— 不允许被调用者层级改写
    // ══════════════════════════════════════════════════════════
    //
    //   Mapper / Repository 是**架构契约**，不是「谁调用我我就叫什么」。
    //   它们的存在意义就是「访问存储」——
    //   无论被 Service 调用还是被别的基础层调用，它都是基础层。
    //
    //   ★ 为什么这条必须排在规则 0/1/2 之前：
    //     之前的规则 2 是「被功能层调用 → 看自己碰不碰表 → 不碰就判功能层」。
    //     而 **Java 的 Mapper 接口本身没有 tables**：
    //       · 表名在 PO 的 @Table 上
    //       · 或在 Mapper XML 的 resultType 里（靠符号表翻译）
    //     所以 `touchesTable` 恒为 false → Mapper 被降级成功能层 ❌
    //
    //   实证（demo-workspace）：
    //     QuantDimBarMapper  → 被 QuantBoardServiceImpl 字段注入 → function ❌
    //     QuantFactorMapper  → 无人调用（refineRoles 没碰它）→ foundation ✅
    //     ScheduleTaskMapper → 调用者是基础层 → 规则 3 → foundation ✅
    //   同一个目录下三个 Mapper 三种结果 —— 全是规则 2 的锅。
    if (isArchitecturalContract(unit)) {
      const target = foundationRole('storage', 'fact');
      if (!sameRole(unit.role, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }

    // ══════════════════════════════════════════════════════════
    // ★★★ 规则 0：**资源封装者**优先 —— 覆盖「谁引用我」
    // ══════════════════════════════════════════════════════════
    //
    //   如果这个单元**封装**了外部资源（资源就是它的职责），它一定是基础层 ——
    //   哪怕它被功能层调用。
    //
    //   这解决了 v3 的一个典型误判：
    //     `MaterializeLock` 被 service 调用 → v3 判成功能层
    //     但它 `redis.set(...)` → 实际是基础层·缓存 ✅
    //
    //   ★★★ v5 的关键修正：**「使用资源」≠「就是基础层」 ★★★
    //
    //   之前只看 `resourceUse.direct`，但 `direct` 的语义是
    //   「本单元出现了资源命令」—— 一个 @Service 用 Redis 做缓存加速，
    //   照样会命中 `redis.set(...)` → 被误判成基础层·缓存 ❌
    //
    //   实证：AuthService（有 @Service，Controller 直接注入）
    //     → resourceUse.direct = 'cache' → 规则 0 → 基础层 ❌
    //
    //   ★ 正确的区分：
    //     封装资源 → 基础层    RedisClient / RedisScheduleLock / GenericRepo
    //     使用资源 → 保持原判  AuthService / UserService（用 Redis 做缓存）
    //
    //   判据见 `isResourceEncapsulator`。
    if (unit.resourceUse?.direct && isResourceEncapsulator(unit)) {
      const target = foundationRole(unit.resourceUse.direct, 'fact');
      if (!sameRole(unit.role, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }

    // ── 规则 1：被入口层直接调用 → 功能层 ──
    //   FastAPI: `from ...task.service import cancel_task` + `await cancel_task()`
    //   Spring  : Controller 字段注入 XxxService
    //
    //   ★ 注意：Service 即使碰了 Redis / MQ，这里也判功能层 ——
    //     「用资源」不等于「是资源」。
    if (callerLayers.has('entry')) {
      const target = role('function', 'graph');
      if (!sameRole(unit.role, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }

    // ── 规则 2：被功能层调用 → 功能层或基础层 ──
    //   自己触达存储 → 基础层（数据库访问）；否则 → 功能层
    //
    //   ★ v5：`touchesTable` 扩展为 `touchesStorage` ——
    //     原判据只看「自身有没有 tables」，覆盖面太窄：
    //       · Java Mapper 接口没有 tables（表名在 PO / XML 上）
    //       · Python repo 的表来自 ORM 声明，未必挂在 unit 上
    //     现在额外看「有没有引用仓储类」和「kind 是不是 repository」。
    if (callerLayers.has('function')) {
      const touchesStorage = touchesStorageOf(unit);
      const target = touchesStorage
        ? foundationRole('storage', 'graph')
        : role('function', 'graph');
      if (!sameRole(unit.role, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }

    // ── 规则 3：被基础层调用 → 数据结构 ──
    //   MyBatis: `interface FooMapper extends BaseMapper<FooPO>`
    //
    // ★★★ v23：**白名单闸门** —— 这是一条**闸门**，不是自动生效的规则 ★★★
    //
    //   ★ 问题（用户原话：「数据体中，我看到很多的 service 和 mapper
    //     以及 convert」）：
    //
    //     「被基础层调用」这个判据**太宽** ——
    //       · 一个 Converter 被 Mapper 引用 → 判成数据体 ❌
    //       · 一个 Service 被 Mapper 引用 → 判成数据体 ❌
    //
    //     实证（Attribution_Analysis 工程）：
    //       `PoolConverter` / `StockAnalysisService` 都被基础层引用过，
    //       结果它们的 `role.category` 变成了 `'data'` ——
    //       画布上它们被画进「数据体层」��— 用户完全看不懂。
    //
    //   ★ 规则的**本意**只是覆盖 MyBatis 那种形态：
    //
    //       interface FooMapper extends BaseMapper<FooPO>
    //                ↑ 引用了 FooPO → FooPO 是数据体
    //
    //     而这个形态里，被引用的对象**本身就是 PO** ——
    //     它的 kind 已经是 `po` 了（扫描期判定）。
    //
    //   ★ 所以闸门 = **必须是真正的数据载体**：
    //       ① `kind` 属于数据体种类（po / vo / dto / request / response / bo）
    //          —— 语法级事实，来自注解 / 结构
    //       ② 或者它**已经**是数据体（扫描期判过了，别改回去）
    //
    //   ★ 宁可**不改** —— 判错成数据体比判错成功能层危害更大：
    //     功能层只是多一个框，数据体会让整个数据体层变得不可信。
    if (callerLayers.has('foundation')) {
      if (!isDataCarrierKind(unit)) continue;
      const target = role('data', 'graph');
      if (!sameRole(unit.role, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }
  }

  return changed;
}

/**
 * ★★★ v23：这个单元**是不是数据载体** —— 规则 3 的白名单闸门。
 *
 * ★ 判据（任一即可）：
 *
 *   ① `kind` 属于数据体种类 —— request / response / dto / bo / vo / po
 *      （**语法级事实**：来自注解 / 结构，不是名字后缀）
 *
 *   ② 它**已经是**数据体 —— 扫描期判过了，别改回去
 *
 * ★ 排除的关键场景（实测踩过的坑）：
 *
 *   · `PoolConverter`（kind='support'）被 Mapper 引用 → 不是数据载体 ✅
 *   · `PoolService`（kind='service'）被 Mapper 引用 → 不是数据载体 ✅
 *   · `AgentModelRuntime`（kind='support'）→ 不是数据载体 ✅
 */
function isDataCarrierKind(unit: CodeUnit): boolean {
  if (unit.role.category === 'data') return true;
  const DATA_KINDS: ReadonlySet<CodeUnit['kind']> = new Set([
    'request',
    'response',
    'dto',
    'bo',
    'vo',
    'po',
  ]);
  return DATA_KINDS.has(unit.kind);
}

/**
 * ★★★ 这个单元是不是「**纯数据载体**」—— 数据体锁的判据。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（两条都要满足）
 *
 *   ① **它没有手写方法**
 *      —— 数据体是**被动载体**，它不实现业务，只在层间流转。
 *
 *   ② **它属于数据体种类**
 *      —— kind 属于 request / response / dto / vo / po，
 *        或者它**已经**是数据体（扫描期判过了，别改回去）。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v11：合成的方法（`inherited` 标记）**不算行为** ——
 *
 *   Lombok 的 getter/setter 是编译期生成的，
 *   它不代表「这个类会做业务」。
 *   不排除的话，`@Data` 类会被误判成功能层 ❌
 */
function isPureDataCarrier(unit: CodeUnit): boolean {
  // ── ① 没有手写方法 ──
  const realMethods = (unit.methods ?? []).filter((m) => !m.annotations?.includes('inherited'));
  if (realMethods.length > 0) return false;

  // ── ② 数据体种类 ──
  if (unit.role.category === 'data') return true;
  const DATA_KINDS: ReadonlySet<CodeUnit['kind']> = new Set([
    'request',
    'response',
    'dto',
    'vo',
    'po',
  ]);
  return DATA_KINDS.has(unit.kind);
}

/**
 * ★ 明显不是功能层的名字。
 *
 *   这些是**横切关注点**，被谁引用都改变不了它们的性质。
 */
const NON_BUSINESS_NAME =
  /(Exception|Error|Throwable|CurrentUser|ContextHolder|UserContext|RequestContext|ApiResponse|Response|Result|Cacheable|Const)/;

/** 单元的名字（简单名）。 */
function unitName(unit: CodeUnit): string {
  return unit.fqn.split('.').pop() ?? unit.fqn;
}

/**
 * ★★★ v10：`@Service` 与结构矛盾时的**保守纠正**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么要这条规则
 * ══════════════════════════════════════════════════════════════
 *
 *   `@Service` 是**框架注解**（Spring 托管这个 bean），
 *   不是**分层注解**（它在哪一层）。
 *
 *   但我们**不能**全面降级 `@Service` ——
 *   绝大多数 `@Service` 确实是功能层，全面降级会误伤一大片。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 只纠正**一种明确矛盾**的形态（四条全中才纠正）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 当前角色是 function 且 roleSource='fact'
 *      （即：它是靠 `@Service` 注解判成功能层的）
 *
 *   ② `touches` 显示它**只碰 1 类外部资源**
 *      （不是编排者 —— 编排者要碰 ≥2 类，或碰业务单元）
 *
 *   ③ **不碰任何业务单元**（`touches.domain !== true`）
 *      （不调其它 Service → 它不是在做业务编排）
 *
 *   ④ `resourceUse.direct` 存在
 *      （它**直接对资源下命令** —— 这是「封装」而非「使用」）
 *
 *   ★ 四条全中 → 它在**封装**一类资源 → 基础层·{资源}
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 实证（demo-workspace）
 * ══════════════════════════════════════════════════════════════
 *
 *   LoginRateLimiter
 *     @Service + redis.set/incr/expire + 只依赖 StringRedisTemplate
 *     → 基础层·缓存 ✅（原来被 @Service 锁死在功能层）
 *
 *   NewsService
 *     @Service + 依赖 NoticeMapper + 依赖其它业务单元
 *     → 保持功能层 ✅
 *
 *   AuthService
 *     @Service + 用 Redis 做缓存 + 也依赖 UserMapper
 *     → 保持功能层 ✅（它是「使用」资源，不是「封装」资源）
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么要求 ④（resourceUse.direct）
 * ══════════════════════════════════════════════════════════════
 *
 *   只碰 1 类资源 + 不碰业务单元，可能是两种情况：
 *
 *     ① **封装**：专门管理这个资源 → 基础层
 *        `private final StringRedisTemplate redis;`
 *        `public void lock() { redis.set(k, v); }`   ← 封装
 *
 *     ② **只是碰了一下**：方法体根本不碰它 → 还是功能层
 *        `private final StringRedisTemplate redis;`
 *        `public String login(...) { return repo.find(u); }`  ← 不碰 redis
 *
 *   ★ `resourceUse.direct` 区分这两者：
 *     它为真 → 方法体里确实有 `redis.set(...)` 之类 → ① 封装
 *     它为假 → 只是注入没用 → ② 保持功能层
 */
/**
 * ★★★ v10：**结构锁** —— 「这个单元封装的资源决定它的层」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 两种情形
 * ══════════════════════════════════════════════════════════════
 *
 *   **④-a 降级**（当前判成功能层 → 应该降到基础层）
 *
 *     条件：只碰 1 类外部资源 + 不碰业务单元
 *           + `resourceUse.direct` 就是那一类（真的在下命令）
 *           + 当前角色是 `fact`（靠 `@Service` 注解判的）
 *
 *     `LoginRateLimiter`：
 *       @Service + redis.set/incr + 只依赖 StringRedisTemplate
 *       → 基础层·缓存 ✅（原来被 @Service 锁死在功能层）
 *
 *     ★ 为什么要求 `roleSource === 'fact'`：
 *       名字判出来的 Service 走正常流程（可被更细的证据纠正），
 *       只有**注解硬事实**才需要这条保守纠正。
 *
 *   **④-b 远程客户端**（当前判成功能层 → 基础层·远程）
 *
 *     条件：只碰 remote + 不碰业务单元
 *
 *     `CollectorClient` / `QuantClient`（@FeignClient 标注的接口）
 *     `AgentServiceClient`（HttpURLConnection 手写 SSE）
 *       → 它们**只是传输层**：不碰存储、不碰业务单元、只对外发 HTTP
 *       → 基础层·远程 ✅
 *
 *     ★ 这条对 `fact` / `name` 都成立 ——
 *       Feign 客户端的语义由 `@FeignClient` 注解决定，
 *       跟类名长什么样无关。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么要求「不碰业务单元」
 * ══════════════════════════════════════════════════════════════
 *
 *   只碰 1 类资源 + 不碰业务单元，可能是两种情况：
 *
 *     ① **封装**：专门管理这个资源 → 基础层
 *        `private final StringRedisTemplate redis;`
 *        `public void lock() { redis.set(k, v); }`   ← 封装
 *
 *     ② **只是碰了一下**：方法体根本不碰它 → 还是功能层
 *        `private final StringRedisTemplate redis;`
 *        `public String login(...) { return repo.find(u); }`  ← 不碰 redis
 *
 *   ★ `resourceUse.direct` 区分这两者：
 *     它为真 → 方法体里确实有 `redis.set(...)` 之类 → ① 封装
 *     它为假 → 只是注入没用 → ② 保持功能层
 */
function structuralLock(unit: CodeUnit): Role | undefined {
  const touches = unit.touches;
  if (!touches) return undefined;

  const kinds = externalKindsOf(touches);

  // ══════════════════════════════════════════════════════════
  // ★ 方向 A：封装者 → 基础层
  // ══════════════════════════════════════════════════════════
  //
  //   三条全中：
  //     ① 只碰 1 类外部资源
  //     ② 不碰任何业务单元（碰了就是在编排）
  //     ③ `resourceUse.direct` 就是那一类 —— **方法体确实在操作它**
  //
  //   ★ ③ 是关键 discriminator ——
  //
  //     `NewsService`（碰 1 类存储：4 个 Mapper）
  //       → ③ 不成立：它自己不调 `select(...)`，是 Mapper 在调
  //       → 保持功能层 ✅
  //
  //     `LoginRateLimiter`（碰 1 类缓存）
  //       → ③ 成立：`redis.set/incr/expire` 就在它方法体里
  //       → 基础层·缓存 ✅
  //
  //     `CollectorClient`（@FeignClient）
  //       → ③ 成立：注解声明了 remote
  //       → 基础层·远程 ✅
  //
  //   ★ 为什么 ③ 能区分「封装」和「使用」：
  //     「使用」= 注入了这个资源但方法体不碰它（只是传给下游）
  //     「封装」= 方法体自己对这个资源下命令
  if (!touches.domain && kinds.length === 1) {
    const kind = kinds[0]!;
    const direct = unit.resourceUse?.direct;
    if (direct === kind) {
      return foundationRole(kind, 'graph');
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★ 方向 B：编排者 → 功能层
  // ══════════════════════════════════════════════════════════
  //
  //   条件：当前判成基础层 + **碰了业务单元**（domain=true）
  //
  //   ★ 实证：`RedisScheduleLock`（持有 Redis + 有业务状态）
  //     被规则 0「资源封装者」判成基础层·缓存，
  //     但它的 `resolveInstanceId` 要问别的业务单元 ——
  //     它是**编排者** → 功能层 ✅
  //
  //   ★ 为什么只认 domain（不认「碰了 ≥2 类资源」）：
  //     「碰了 ≥2 类资源」更像是**基础设施的装配点**
  //     （同时连库 + 连 Redis 的配置类），
  //     而「碰了业务单元」才是真正的业务编排信号。
  //
  //   ★ 但 Mapper 不受影响 —— 它走「架构契约锁」，
  //     而且 Mapper 不会 domain（它不依赖别的业务单元）。
  if (unit.role.layer === 'foundation' && touches.domain) {
    return role('function', 'graph');
  }

  return undefined;
}

/**
 * ★★★ 这个单元是不是「架构契约」—— 它的层由**约定**决定，不由调用者决定。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要它
 * ══════════════════════════════════════════════════════════════
 *
 *   Mapper / Repository 是**架构契约**：
 *   它的存在意义就是「访问存储」，无论谁调用它。
 *
 *     Service 调 Mapper    → Mapper 仍是基础层
 *     另一个基础层调 Mapper → Mapper 仍是基础层
 *
 *   ★ 之前没有这条规则时，Mapper 的层完全由「谁调用它」决定：
 *     被功能层调用 + 自身没 tables → 降级成功能层 ❌
 *     没人调用 → 保持名字判定的基础层 ✅
 *   同一个目录下三个 Mapper 三种结果 —— 全是这个坑。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据的可靠性
 * ══════════════════════════════════════════════════════════════
 *
 *   ① `kind === 'repository'` —— 最可靠。
 *      它来自 @Mapper / @Repository 注解，或 Mapper/Repository 后缀，
 *      是**语法级事实**。
 *
 *   ② 名字后缀 —— 兜底。
 *      覆盖「没加注解但确实叫 Mapper」的写法。
 */
function isArchitecturalContract(unit: CodeUnit): boolean {
  if (unit.kind === 'repository') return true;
  return /(Repository|Mapper|Dao)$/i.test(unitName(unit));
}

/**
 * ★★★ 这个单元是不是「资源封装者」—— 资源**就是**它的职责。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么必须区分「封装」和「使用」
 * ══════════════════════════════════════════════════════════════
 *
 *   `resourceUse.direct` 的语义是「**本单元出现了资源命令**」，
 *   它**不等于**「本单元是基础设施」。
 *
 *     RedisScheduleLock.redis.set(...)     → 封装 → 基础层·缓存 ✅
 *     AuthService.redisTemplate.opsForValue().set(...)
 *                                            → 使用 → 功能层 ✅
 *
 *   一个 @Service 用 Redis 做登录态缓存，是**功能层在使用基础层资源**，
 *   它的身份仍然是功能层。只有专门封装 Redis 操作的组件才是基础层。
 *
 *   ★ 实证：AuthService 有 @Service、被 Controller 直接注入，
 *     但因为 `resourceUse.direct === 'cache'` 被误判成基础层。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（三条，任一命中即可）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 名字像资源客户端 / 锁 / 仓储 —— 封装者的典型命名
 *        RedisClient / CacheClient / RedisScheduleLock / MaterializeLock
 *        GenericRepo / UserMapper ...
 *
 *   ② 方法名里资源命令占多数 —— 「这个单元的方法就是在操作资源」
 *        redis.get / redis.set / session.execute / kafka.send
 *
 *   ③ ★★ 资源接收者判据（最强） ★★
 *        字段/参数里有一个**资源类型**的接收者，
 *        且方法体在**对它**下命令 —— 这才是真正的「封装资源」。
 *
 *        private final StringRedisTemplate redis;
 *        public void lock() { redis.opsForValue().set(k, v); }   ← 封装 ✅
 *
 *        private final StringRedisTemplate redis;
 *        public String login(...) { redis.opsForValue().get(k); ... }  ← 使用
 *          ↑ 同一个字段，但方法名/职责不是资源命令 → 不算封装
 */
function isResourceEncapsulator(unit: CodeUnit): boolean {
  const name = unitName(unit);

  // ── ① 名字判据 ──
  //   ★ 锁类也算：RedisScheduleLock 的职责就是「管 Redis」
  if (
    /(RedisClient|CacheClient|Memcache|MongoClient|RedisLock|DistributedLock|RedisHelper|RedisUtil)$/i.test(
      name,
    )
  ) {
    return true;
  }

  // ── ② 方法名判据 ──
  const methods = unit.methods ?? [];
  if (!methods.length) return false;

  // 资源命令词 —— 与 taxonomy/resources.ts 的命令表保持一致
  const RESOURCE_CMD =
    /\b(get|set|setnx|setex|delete|exists|expire|ttl|mget|hget|hset|hgetall|sadd|srem|zadd|zrange|incr|decr|pipeline|eval|execute|executemany|select|insert|update|delete|send|publish|produce|ack|nack|consume|subscribe)\b/i;

  let hits = 0;
  for (const m of methods) {
    if (RESOURCE_CMD.test(m.name)) hits++;
  }
  // ★ 门槛 0.5：方法名一半以上是资源命令 → 它就是个资源封装器
  if (hits / methods.length >= 0.5) return true;

  // ── ③ 资源接收者判据 ──
  //   ★ Java 里「使用资源」和「封装资源」的差别很细：
  //     两者都有 redis 字段，都调 redis.opsForValue().set(...)
  //   ★ 唯一的差别是**这个单元的方法名整体是不是在操作资源** ——
  //     而 ② 已经覆盖了「方法名占多数」这个判据。
  //   ★ 所以这里只补一个更明确的形态：
  //     **方法名本身就是资源命令**（get / set / delete / put ...）
  //     且方法**只有一个** —— 单方法的类几乎必然是资源封装器
  //     （RedisTemplate 的 get / set 包装、锁的 acquire / release）
  if (methods.length === 1 && RESOURCE_CMD.test(methods[0]!.name)) return true;

  return false;
}

/**
 * ★★★ 这个单元有没有**触达存储** —— 「它是不是存储的封装者」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v6 关键修正：**调用 ≠ 封装** ★
 * ══════════════════════════════════════════════════════════════
 *
 *   旧实现（v5）：
 *     ① 自己声明了表              → 有
 *     ② kind 是 repository        → 有
 *     ③ ★ 引用了仓储类（Mapper/Repository/Dao）→ 有   ← ❌ 这个是错的
 *
 *   ★ ③ 是错误的根源：
 *     `ScheduleRegistrar` 只是**调用**了一次 `taskMapper.listEnabled()`
 *     （`@PostConstruct` 里的启动初始化），
 *     它 import 了 Mapper → 被判成基础层·存储 ❌
 *
 *     实证（demo-workspace）：
 *       InternalScheduleInvoker → foundation/storage ❌（实际是功能层）
 *       ScheduleRegistrar      → foundation/storage ❌（实际是功能层）
 *
 *   ★ 正确的区分（和规则 0 同一把尺子）：
 *     封装存储 → 基础层    UserMapper extends BaseMapper<UserPO>
 *     调用存储 → 功能层    ScheduleRegistrar 调用 taskMapper.listEnabled()
 *
 *   ★ 所以这里**复用 `isResourceEncapsulator`** ——
 *     规则 0（资源封装者）和规则 2（存储封装者）用同一套判据，
 *     逻辑才自洽。
 *
 *   ★ 保留原判据里的 ①② 作为兜底：
 *     ① 自己声明了表 —— 那是**语法级事实**（@Table 注解 / XML resultType）
 *     ② kind 是 repository —— 那是**语法级事实**（@Mapper 注解）
 */
function touchesStorageOf(unit: CodeUnit): boolean {
  // ── ① 语法级事实：自己声明了表 ──
  if ((unit.tables?.length ?? 0) > 0) return true;
  // ── ② 语法级事实：它就是仓储类 ──
  if (unit.kind === 'repository') return true;

  // ── ③ ★ 图形判据：它的方法名是不是在操作存储 ──
  //   `UserMapper.selectById()` / `UserRepo.findAll()` → 是封装者
  //   `ScheduleRegistrar.init()`                      → 不是
  if (isStorageEncapsulator(unit)) return true;

  return false;
}

/**
 * ★★★ 这个单元是不是「存储的封装者」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 名字像仓储 / DAO —— `UserMapper` / `UserRepository` / `UserDao`
 *
 *   ② 方法名在操作存储 —— `selectById` / `insert` / `updateById` / `deleteById`
 *
 *   ★ ★ 关键：**不因为「import 了 Mapper」就算数** ★
 *     那只是「用了一下」，不是「它的职责」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v6.1：命令词表收窄 —— 去掉 `get` / `list` / `find` / `send`
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 为什么收窄：
 *     这些词在**业务方法名**里太常见了 ——
 *
 *       InternalScheduleInvoker.send()      ← 发 HTTP 请求，不是存储
 *       RoleService.list()                  ← 业务列表，不是存储
 *       UserService.get()                   ← 业务查询，不是存储
 *
 *     实证：`InternalScheduleInvoker` 有 `send` 方法，
 *     命中宽词表 → 被判成基础层·存储 ❌
 *     （它实际是功能层 —— 一个调度执行器）
 *
 *   ★ 收窄后的词表只保留**明确的 CRUD 动词**：
 *     select / insert / update / delete / upsert / truncate / save / remove
 *
 *     ★ `save` / `remove` 保留 —— Spring Data JPA 的 `save()` / `delete()`
 *       是仓储的标准方法名。
 */
function isStorageEncapsulator(unit: CodeUnit): boolean {
  const name = unitName(unit);

  // ── ① 名字判据 ──
  if (/(Repository|Mapper|Dao|DAO)$/i.test(name)) return true;

  // ── ② 方法名判据 ──
  const methods = unit.methods ?? [];
  if (!methods.length) return false;

  // 存储操作词 —— 只保留明确的 CRUD 动词
  const STORAGE_CMD =
    /^(select|insert|update|delete|upsert|truncate|save|remove|persist|merge|flush)\w*$/i;

  let hits = 0;
  for (const m of methods) {
    if (STORAGE_CMD.test(m.name)) hits++;
  }
  // ★ 门槛 0.5：方法名一半以上是存储操作 → 它就是个存储封装者
  return hits / methods.length >= 0.5;
}

/**
 * ★ 应用角色修正 —— 就地改写 units。
 *
 * @returns 被修正的单元数量
 */
export function applyRoleRefinement(units: CodeUnit[], links: Link[]): number {
  const refined = refineRoles(units, links);
  let count = 0;
  for (const unit of units) {
    const r = refined.get(unit.id);
    if (r && !sameRole(unit.role, r)) {
      unit.role = r;
      count++;
    }
  }
  return count;
}

/** 两个角色是否等价。 */
function sameRole(a: Role, b: Role): boolean {
  return (
    a.category === b.category &&
    a.layer === b.layer &&
    a.foundationKind === b.foundationKind &&
    a.supportKind === b.supportKind
  );
}

/**
 * ★★★ 导出一个便捷判定 —— 「这个单元的层判定有多可靠」。
 *
 * ★ 给 UI / Agent 用的置信度提示：
 *   fact  → 100% —— 语法事实，不可能错
 *   graph → 70%  —— 图结构推导
 *   name  → 40%  —— 命名约定（可能被人违反）
 *   guess → 20%  —— 目录约定 / 兜底
 */
export function roleConfidence(r: Role): number {
  switch (r.roleSource) {
    case 'fact':
      return 1;
    case 'graph':
      return 0.7;
    case 'name':
      return 0.4;
    case 'guess':
      return 0.2;
    default:
      // ★ 没标记来源的 —— 保守按 guess 处理
      return r.supportKind === 'unknown' ? 0.3 : 0.5;
  }
}

/** 判定一个角色是否「待定」—— 等着被 refineRoles 定层。 */
export { isUnresolved };
