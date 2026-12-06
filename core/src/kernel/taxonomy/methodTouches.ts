import type { CodeUnit, FoundationKind, MethodSig } from '../ir/index.js';
import type { ProfileContext } from './profiles/types.js';
import { resolveType, buildTypeIndex, type TypeIndex } from './methodEdges.js';

/**
 * ════════════════════════════════════════════════════════════
 * ★★★ 方法级资源触达 —— 「这个方法碰了什么」
 * ════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要方法级触达
 * ══════════════════════════════════════════════════════════════
 *
 *   类级 `touches` 有一个致命缺陷 —— **它把整个类当成一个整体**：
 *
 *     @Service class OrderService {
 *       save()      → 碰 DB          ← 基础层
 *       validate()  → 纯计算         ← 支撑层
 *       apply()     → 调别的 Service  ← 功能层
 *     }
 *
 *   类级 touches 只能说「这个类碰了 DB 和别的业务单元」——
 *   判成功能层。然后 `validate()` 被归错。
 *
 *   ★ 方法级触达把「碰了什么」下沉到方法：
 *     save()      → direct=[storage]        → 基础层
 *     validate()  → direct=[]               → 支撑层
 *     apply()     → direct=[], domain=true   → 功能层
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ direct vs held —— 「封装」与「使用」的分界
 * ══════════════════════════════════════════════════════════════
 *
 *   这是本模块**最关键**的区分：
 *
 *     private final StringRedisTemplate redis;   ← held（只是持有）
 *     public void lock() { redis.set(k, v); }    ← direct（方法体在操作它）
 *
 *   ★ direct → 这个方法**就是**在管理这类资源 → 基础层
 *   ★ held   → 这个方法只是**用**了这类资源     → 由其它信号定层
 *
 *   实证：
 *     `LoginRateLimiter.lock()`   → direct=[cache] → 基础层·缓存 ✅
 *     `AuthService.login()`       → held=[cache]   → 功能层 ✅
 */

/**
 * ★ 方法级资源触达 —— 一个方法碰到的所有东西。
 */
export interface MethodTouches {
  /**
   * ★ 直接下命令的资源类别 —— 「方法体里真的在操作它」。
   *
   * ★ 这是「封装」的判据 —— 基础层由此判定。
   */
  direct?: FoundationKind[];
  /**
   * ★ 只持有没动的资源类别 —— 「注入了但方法体不碰」。
   */
  held?: FoundationKind[];
  /**
   * ★ 碰了**其它业务单元** —— 「在编排别人的业务逻辑」。
   *
   * ★ 这是「功能层」的判据 —— 编排者的核心特征。
   */
  domain?: boolean;
  /** 证据 —— 「为什么这么判」 */
  evidence?: string[];
}

/**
 * ★★★ 计算一个方法的触达画像。
 *
 * @param method  目标方法
 * @param unit    方法所属单元
 * @param index   类型索引（跨工程）
 * @param ctx     规则上下文 —— 提供资源类型表（框架知识）
 */
export function computeMethodTouches(
  method: MethodSig,
  unit: CodeUnit,
  index: TypeIndex,
  ctx: ProfileContext,
): MethodTouches {
  const direct = new Set<FoundationKind>();
  const held = new Set<FoundationKind>();
  const evidence: string[] = [];
  let domain = false;

  // ══════════════════════════════════════════════════════════
  // ① 方法体里的调用 —— 主判据
  // ══════════════════════════════════════════════════════════
  for (const call of method.calls ?? []) {
    const receiver = call.receiver;
    if (!receiver) continue;

    // ── ①-a 框架资源类型（RedisTemplate / KafkaTemplate …）──
    //
    //   ★ 这是**最强**的证据 —— 接收者类型明确是资源类型，
    //     而且是「在方法体里对它下命令」。
    const kind = ctx.resourceKind(simpleTypeName(receiver));
    if (kind) {
      direct.add(kind);
      evidence.push(`接收者 ${receiver} → ${kind}（方法体直接操作）`);
      continue;
    }

    // ── ①-b 解析接收者类型 → 单元 ──
    const target = resolveType(receiver, unit.projectId, index);
    if (!target) continue;

    // ── ①-c 目标是仓储 → 存储 ──
    //
    //   ★★★ v24 修法 B：仓储算「held」（使用），**不算**「direct」（封装）★★★
    //
    //   ★ 为什么（用户原话）：
    //     「这个 AttributionBoardServiceImpl.java 为什么被归纳为基础层」
    //
    //   ★ 病根：
    //     `stockInfoMapper.countAttributionStocks(...)` 里，
    //     接收者 `StockInfoMapper` 是仓储 → 旧实现直接 `direct.add('storage')`
    //     → 方法级分类判成基础层·存储 → 类级汇总把整个 Service 翻成基础层。
    //
    //   ★ 为什么这是**语义越界**：
    //     本模块自己的定义（见文件头）：
    //
    //       direct → 这个方法**就是**在管理这类资源 → 基础层
    //       held   → 这个方法只是**用**了这类资源     → 由其它信号定层
    //
    //     实证：
    //       `LoginRateLimiter.lock()`   → direct=[cache] → 基础层·缓存 ✅
    //       `AuthService.login()`       → held=[cache]   → 功能层 ✅
    //
    //     ★ 而「调 Mapper 的方法」是**使用别人封装好的存储访问** ——
    //       就像 `AuthService.login()` 调 Redis 一样。
    //       真正「封装存储」的是 **Mapper 自己**（`kind='repository'`），
    //       那条路已经被 `methodRoles.ts` 的「架构契约」分支覆盖了 ✅
    //
    //   ★ 结论：
    //     接收者是仓储 → `held`（存储），不是 `direct`。
    //     这样 `stocks()` 既不碰资源（direct=[]）也不碰业务单元（domain=false）
    //     → 落到「零依赖」的分支 → 但它**不是**纯计算工具方法…
    //
    //   ★ 那它该判成什么？—— 交给 `domain`：
    //     Service 调 Mapper 是「使用基础层」，而**编排**才是功能层。
    //     `AttributionBoardService` 只调 Mapper、不调别的 Service，
    //     按「零直接资源 + 零业务依赖」会判成支撑层 ❌
    //
    //   ★ 所以还需要配套的一条（见 `methodRoles.ts`）：
    //     **持有存储依赖** 本身是「它在用基础设施」——
    //     它是「功能层」的弱信号，不该退化成支撑层。
    //
    //   ★ 这里先记 `held`，让下游 `methodRoles.ts` 拿得到这个信息。
    if (isStorageLike(target)) {
      held.add('storage');
      evidence.push(`接收者 ${receiver} → 仓储 ${target.symbol ?? target.fqn}（仅使用，非封装）`);
      continue;
    }

    // ── ①-d 目标是**其它业务单元** → 领域依赖 ──
    //
    //   ★ 判据：目标单元**占层**（entry/function/foundation）
    //     且不是自己 —— 调自己不算跨单元依赖。
    //
    //   ★★★ v27：**基础层不算「业务单元」** ★★★
    //
    //   ★ 病根（用户原话：「converter 应该不能为功能层而是支撑层」）：
    //     `CollectorCatalog`（@Component，在 `service/support/` 包里）
    //     只是包了一层远程调用 + 异常兜底 —— 它是**支撑层**的横切能力。
    //
    //     但它调 `CollectorClient`（基础层·远程）→
    //       旧判据：目标占层 → `domain = true`
    //       → 规则 ③「碰了别的业务单元（编排者）」→ 判成**功能层** ❌
    //
    //   ★ 为什么这是错的：
    //     `domain` 的原意是「在**编排别人的业务逻辑**」——
    //     业务逻辑住在**功能层**（Service）和**入口层**（Controller）。
    //     基础层是**基础设施**（存储 / 远程 / 缓存）——
    //     「用基础设施」是**使用**关系，不是**编排业务**关系。
    //
    //     ★ 实证：
    //       `CollectorCatalog` → 调 `CollectorClient`（基础层）→ 支撑层 ✅
    //       `CollectLogService` → 调 `CollectLogMapper`（基础层）
    //                          → 但它有 `@Service`（事实）→ 功能层 ✅
    //       `StockAnalysisService` → 调另一个 `*Service`（功能层）
    //                                → 功能层 ✅
    //
    //   ★ 所以：只有调到**入口层/功能层**才算 domain；
    //     调到基础层 → 由规则 ④「使用基础设施」处理（held → 功能层）。
    if (
      target.id !== unit.id &&
      target.role.layer &&
      (target.role.layer === 'entry' || target.role.layer === 'function')
    ) {
      domain = true;
      evidence.push(`接收者 ${receiver} → 业务单元 ${target.role.layer}`);
    }
  }

  // ══════════════════════════════════════════════════════════
  // ② 参数类型里的资源 —— 「只持有」
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 参数里的资源类型算「持有」不算「直接操作」——
  //     方法把资源**传下去**，没自己下命令。
  for (const p of method.params ?? []) {
    if (!p.type) continue;
    const kind = ctx.resourceKind(simpleTypeName(p.type));
    if (!kind) continue;
    if (direct.has(kind)) continue;
    held.add(kind);
    evidence.push(`参数 ${p.name}: ${p.type} → ${kind}（仅持有）`);
  }

  // ══════════════════════════════════════════════════════════
  // ③ 单元级资源持有 —— 兜底
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 单元持有资源但方法体不碰它 —— 方法只是「在有这个资源的类里」。
  //   ★ 只记 `held`，不记 `direct` —— 判据必须严格。
  const unitHeld = unit.resourceUse?.held;
  if (unitHeld && !direct.has(unitHeld) && !held.has(unitHeld)) {
    held.add(unitHeld);
    evidence.push(`所属单元持有 ${unitHeld}`);
  }

  const out: MethodTouches = {};
  if (direct.size) out.direct = [...direct];
  if (held.size) out.held = [...held];
  if (domain) out.domain = true;
  if (evidence.length) out.evidence = evidence;
  return out;
}

/**
 * ★ 剥掉泛型 + 取简单名。
 *
 *   `StringRedisTemplate` → `StringRedisTemplate`
 *   `BaseMapper<NoticePO>` → `BaseMapper`
 */
function simpleTypeName(type: string): string {
  const noGeneric = type.replace(/<.*$/, '');
  return noGeneric.split('.').pop() ?? noGeneric;
}

/**
 * ★ 数据体种类 —— 「层间流动的数据载体」。
 *
 * ★ 与 `roles.ts` 的 `isPureDataCarrier` 保持一致 ——
 *   同一个语义在两处判定，必须用同一张表，否则会打架。
 *
 * ★ v25：新增。用途 —— **数据体不是存储访问**。
 *   `CollectLogPO` 有 `@TableName`，但它是「表的一行」，
 *   不是「访问表的那个东西」。
 */
const DATA_KINDS: ReadonlySet<CodeUnit['kind']> = new Set([
  'request',
  'response',
  'dto',
  'vo',
  'po',
  'bo',
]);

/**
 * ★ 这个单元是不是「存储性的」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v25：**数据载体不是存储访问** ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 病根（用户原话：「converter 应该不能为功能层而是支撑层」）：
 *
 *   旧判据 ② 是「声明了表（@TableName / XML）」——
 *   而 `CollectLogPO` 恰好有 `@TableName("collect_log")`！
 *
 *   于是：
 *     `CollectLogPO` → `isStorageLike` = true → 被当成「仓储」
 *     → Converter 的 `toVO(po)` → `held: ['storage']`
 *     → 「使用基础设施」→ 判成**功能层** ❌
 *
 *   ★ 但 PO 是**数据载体** —— 它是「表的一行」，
 *     **不是访问表的那个东西**。访问表的是 Mapper / Repository。
 *
 *   ★ 实证：
 *     `NoticePO`（@TableName）  → 数据体，不占层
 *     `NoticeMapper`（@Mapper） → 基础层·存储 ✅
 *
 * ★ 所以判据 ② 必须**排除数据体**。
 *
 * ★ 保留判据 ② 是为了覆盖**纯 MyBatis XML**（没有 @Mapper 注解的 Mapper）
 *   —— 那种情况确实只有「声明了表」这一个信号。
 *
 * @param unit 目标单元
 */
function isStorageLike(unit: CodeUnit): boolean {
  // ★ ① 架构契约 —— @Mapper / @Repository（不可纠正的事实）
  if (unit.kind === 'repository') return true;

  // ★★★ v25：**数据载体排除** —— PO / VO / DTO / Request 不是存储访问 ★★★
  //
  //   `kind` 属于数据体种类 → 它是**层间流动的数据载体**，
  //   它有 `@TableName` 只说明「它对应一张表」，
  //   不说明「它在访问表」。
  //
  //   ★ 为什么用 `kind` 而不是 `role.category`：
  //     方法级触达发生在**角色修正之前** ——
  //     那时 `role.category` 可能还是 'support'（未定层）。
  //     而 `kind` 是**扫描期就定死的**（来自注解），可靠。
  if (DATA_KINDS.has(unit.kind)) return false;
  if (unit.role.category === 'data') return false;

  // ★ ② 声明了表（@TableName / XML）—— 覆盖纯 XML Mapper
  if ((unit.tables?.length ?? 0) > 0) return true;

  // ★ ③ 继承存储契约 —— `extends BaseMapper<X>`
  for (const ref of unit.refs ?? []) {
    if (ref.note !== '继承') continue;
    if (/BaseMapper|BaseRepository|BaseDao|CrudRepository|JpaRepository/i.test(ref.target ?? '')) {
      return true;
    }
  }
  return false;
}

/**
 * ★ 建索引的便捷入口 —— 避免每个调用方都自己建。
 */
export function methodTouchIndex(units: CodeUnit[]): TypeIndex {
  return buildTypeIndex(units);
}
