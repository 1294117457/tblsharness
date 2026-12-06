import type {
  CodeUnit,
  ClassificationState,
  Entry,
  FoundationKind,
  Layer,
  MethodClassification,
  MethodSig,
  Role,
  SupportKind,
} from '../ir/index.js';
import { METHOD_ROLE_WEIGHT, foundationRole, role, supportRole } from '../ir/index.js';
import type { ProfileContext } from './profiles/types.js';
import { buildTypeIndex, type TypeIndex } from './methodEdges.js';
import { computeMethodTouches } from './methodTouches.js';
import { hasBehavioralAnnotation } from './helper.js';

/**
 * ════════════════════════════════════════════════════════════
 * ★★★ 方法级分类 —— 「这个方法在哪一层」
 * ════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v17：这是本次基础分类重构的**核心**
 * ══════════════════════════════════════════════════════════════
 *
 *   设计目标原文：
 *     「层级方法级为准、类级为汇总」
 *     「选中某个方法，显示对应类和所有方法，选中的方法高亮；
 *       也就是类和方法是绑定的」
 *
 *   ★ 之前：分类是**类级**的。
 *     一个混杂类只能得到一个答案 —— 必然错一半。
 *
 *   ★ 现在：分类是**方法级**的，类级只是汇总。
 *     每个方法有自己的判定，类的层由方法投票决定。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ 判定流程 —— 全部是结构事实，不看名字
 * ══════════════════════════════════════════════════════════════
 *
 *                    ┌──────────────────────────────┐
 *                    │ 这个方法是某个 Entry 的      │
 *                    │ handler 吗？（注解事实）      │
 *                    └───────────┬──────────────────┘
 *                          是 ↓            ↓ 否
 *                   ┌──────────────┐  ┌─────────────────────────┐
 *                   │  入口层      │  │ 方法体碰了几类外部资源？ │
 *                   │  entry       │  └───────────┬─────────────┘
 *                   └──────────────┘      0 类      1 类      ≥2 类
 *                                    ┌────────┐ ┌────────┐ ┌────────┐
 *                                    │ 支撑层  │ │ 基础层 │ │ 功能层 │
 *                                    │ support│ │found.  │ │function│
 *                                    └────────┘ └────────┘ └────────┘
 *                                        ↑         ↑         ↑
 *                                      纯计算    封装资源   编排多资源
 *
 *   ★ 关键：`direct` 资源数是**主判据**，`held` 只是辅助。
 *   ★ 完全不依赖名字 —— 这是「不要按照名称分类」的要求。
 */

/**
 * ★★★ 方法级分类的输入。
 */
export interface ClassifyMethodsOptions {
  /** 全部代码单元 */
  units: CodeUnit[];
  /** 入口 —— 用来判「这个方法是入口 handler」 */
  entries?: Entry[];
  /** 规则上下文 —— 提供注解事实与资源类型表 */
  ctx: ProfileContext;
  /** 类型索引（不给就自己建） */
  index?: TypeIndex;
}

/**
 * ★★★ 给所有单元做方法级分类。
 *
 * @returns unitId → 方法级分类表（方法名 → 分类）
 */
export function classifyMethods(options: ClassifyMethodsOptions): Map<string, Record<string, MethodClassification>> {
  const { units, entries = [], ctx } = options;
  const index = options.index ?? buildTypeIndex(units);

  // ── 入口 handler 索引：`<unitId>#<methodName>` → true ──
  const entryHandlers = new Set<string>();
  for (const e of entries) {
    if (!e.ownerUnitId || !e.handler) continue;
    entryHandlers.add(`${e.ownerUnitId}#${e.handler}`);
  }

  const result = new Map<string, Record<string, MethodClassification>>();

  for (const unit of units) {
    const methods = unit.methods ?? [];
    if (!methods.length) continue;

    const table: Record<string, MethodClassification> = {};

    for (const m of methods) {
      // ★★★ v17：合成方法（继承 / Lombok 生成）不参与分类 ★★★
      //
      //   `inherited` 标记的方法是**框架提供**的（BaseMapper.selectList、
      //   Lombok 的 getter/setter）——
      //   它们不表达「这个类在做什么」，参与投票会污染汇总。
      if (m.annotations?.includes('inherited')) continue;

      // ★★★ v26：**辅助方法不参与分类** ★★★
      //
      //   ★ 问题（用户原话：「首先区分入口、功能、持久层中的
      //     **辅助方法**和**核心方法**」）：
      //
      //     `QuantConfigServiceImpl` 里有 4 个 private 辅助方法：
      //       listRows / saveOne / invokeVoid / blankToNull
      //
      //     它们全是「拆信封」「判空」——零外部依赖 →
      //     方法级判成**支撑层**（纯计算）→ 参与类级投票。
      //
      //   ★ 后果：
      //     `listRows`（1 个）+ `saveOne`（1 个）+ `invokeVoid`（1 个）
      //       = 3 个支撑层方法（权重 1×3 = 3）
      //     `listBars` / `listFactors` / `saveBar` … = 12 个功能层方法
      //       （权重 2×12 = 24）
      //
      //     → 汇总判成功能层 ✅（这次没翻车）
      //
      //     但换个类：
      //       3 个 private 纯计算 helper + 1 个 public 基础层方法
      //       → 支撑层 3 分 vs 基础层 3 分 → **平票**
      //       → `topOf` 取先遇到的 → 可能判成支撑层 ❌
      //
      //   ★ 根本问题：**辅助方法不表达「这个类在做什么」**。
      //     类是干什么的，由**对外契约**（核心方法）决定，
      //     不该由「顺手写的内部小工具」投票决定。
      //
      //   ★★★ v26 修正：**分类照做，但不投票** ★★★
      //
      //     ★ 之前（v26 初版）我直接把辅助方法**踢出**分类表 ——
      //       错了：那会让 `methodRoles['toVO']` 整个消失，
      //       下游查不到它的分类（v24 回归测试就红了）。
      //
      //     ★ 正确做法：
      //       ① 照样分类（它是什么层，仍然是有效信息）
      //       ② 标上 `helper: true`
      //       ③ 汇总投票时**跳过**它（见 `summarizeMethodRoles`）
      //
      //     ★ 这样两个需求同时满足：
      //       · 「辅助方法是支撑层」→ 查得到 ✅
      //       · 「辅助方法不干扰类级判定」→ 不投票 ✅
      //
      //   ★ 判据用**语法事实**（`private`），不用拓扑推断 ——
      //     因为 `classifyMethods` 跑在方法级边生成**之前**，
      //     拿不到「谁调了我」。
      //
      //   ★ 保守策略：只排除**语法明确**的 private。
      //     「只被同类调用」这种拓扑推断留给 `helper.ts` 的
      //     `classifyMethodKind`（它有方法边可用）。
      const isHelper = isSyntaxHelper(m);

      const cls = classifyMethod(m, unit, index, ctx, entryHandlers);
      // ★ 标上「这是辅助方法」—— 汇总时不投票，但分类信息保留
      table[m.name] = isHelper ? { ...cls, helper: true } : cls;
    }

    if (Object.keys(table).length) {
      result.set(unit.id, table);
    }
  }

  return result;
}

/**
 * ★★★ v26：**语法级的辅助方法** —— 「源码里就写着它是私有的」。
 *
 * ★ 判据（两条全满足）：
 *   ① `visibility === 'private'`
 *   ② **没有「行为性注解」** —— 行为性注解 = 被框架点名的
 *      （`@GetMapping` / `@Override` / `@Transactional` / `@PostConstruct` …）
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v26 修正：不是「任何注解」，而是「行为性注解」 ★★★
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 真实案例（Attribution_Analysis · QuantConfigServiceImpl）：
 *
 *     @SuppressWarnings("unchecked")
 *     private List<Map<String, Object>> listRows(...) { ... }   ← 辅助方法
 *
 *     @SuppressWarnings("unchecked")
 *     private Map<String, Object> saveOne(...) { ... }         ← 辅助方法
 *
 *   ★ 这两个都是**辅助方法** ——
 *     但它们带 `@SuppressWarnings`，所以「任何注解 → 核心方法」的
 *     粗判据会把它们漏掉 ❌
 *
 *   ★ `@SuppressWarnings` 是**编译器提示**（关掉警告），
 *     不是**行为声明**（这个方法该被谁调、什么时候调）。
 *     它不影响方法的角色 ❌
 *
 *   ★ 所以判据改成：**只看行为性注解**。
 *     编译器提示 / 文档 / 标记类注解 → 一律忽略。
 *
 * ★ 为什么要防住行为性注解：
 *   Spring 允许 `private` 的 handler 方法：
 *
 *     @RestController
 *     class X {
 *       @GetMapping("/x")
 *       private String x() { ... }   ← private，但它是入口！
 *     }
 *
 *   ★ 一刀切按 `private` 排除，会把入口方法踢出分类 ❌
 *
 * ★ 为什么不排除 `static`：
 *   `private static` 的工具方法（`blankToNull`）**确实是**辅助方法 ——
 *   它们不表达「这个类在做什么」，排除掉是对的。
 */
function isSyntaxHelper(method: MethodSig): boolean {
  if (method.visibility !== 'private') return false;
  // ★ 有**行为性注解** → 框架点名的，不是内部细节
  //   （`@SuppressWarnings` 这类编译器提示不算 —— 见 helper.ts）
  if (hasBehavioralAnnotation(method)) return false;
  return true;
}

/**
 * ★★★ 判定单个方法。
 *
 * ★ 判据（按优先级）：
 *   ① 入口层 —— 它是某个 Entry 的 handler（注解事实）→ resolved
 *   ② 基础层 —— `direct` 资源恰好 1 类 → resolved
 *   ③ 功能层 —— `domain`（碰别的业务单元）→ resolved
 *   ④ 功能层 —— `direct` 资源 ≥2 类（编排多资源）→ resolved
 *   ⑤ 支撑层 —— 零 `direct` 资源且零 domain → resolved
 *   ⑥ 其它 —— 判不出 → unresolved
 */
function classifyMethod(
  method: MethodSig,
  unit: CodeUnit,
  index: TypeIndex,
  ctx: ProfileContext,
  entryHandlers: Set<string>,
): MethodClassification {
  const evidence: string[] = [];

  // ══════════════════════════════════════════════════════════
  // ① 入口层 —— 注解事实，最强
  // ══════════════════════════════════════════════════════════
  if (entryHandlers.has(`${unit.id}#${method.name}`)) {
    return {
      layer: 'entry',
      roleSource: 'fact',
      state: 'resolved',
      evidence: ['是某个入口的 handler（路由注解事实）'],
    };
  }

  // ★ ①-b 方法级注解 —— `@GetMapping` / `@KafkaListener` / `@Scheduled`
  //
  //   ★ 这是**框架事实**（注解直接写在方法上）——
  //     比「是不是某个 Entry 的 handler」更底层：
  //     它不需要入口抽取成功，只需要注解在。
  const methodAnn = methodAnnotationOf(method, ctx);
  if (methodAnn) {
    return {
      layer: methodAnn.layer,
      foundationKind: methodAnn.foundationKind,
      supportKind: methodAnn.supportKind,
      roleSource: 'fact',
      state: 'resolved',
      evidence: [`方法注解 ${methodAnn.annotation} → ${methodAnn.layer}`],
    };
  }

  // ══════════════════════════════════════════════════════════
  // ② 触达画像
  // ══════════════════════════════════════════════════════════
  const touches = computeMethodTouches(method, unit, index, ctx);
  if (touches.evidence?.length) evidence.push(...touches.evidence);

  const direct = touches.direct ?? [];
  const directKinds = direct.length;

  // ★★★ v27：**类级的层位事实** —— 注解说这个类在哪层 ★★★
  //
  //   ★ 为什么需要这条：
  //     一个 `@Service` 的类，它的所有方法**都属于功能层** ——
  //     即使某个方法只调了个 Mapper（不碰别的 Service）。
  //     那是**注解事实**，比拓扑推断强。
  //
  //   ★ 实证（Attribution_Analysis）：
  //     `QuantConfigService`（@Service）→ 类级事实 = 功能层 ✅
  //       · `listBars` 调远程客户端 → 功能层 ✅
  //       · `listRows`（private helper）→ 辅助方法，不投票 ✅
  //
  //   ★ 为什么排除支撑层的事实：
  //     `@Component` + `supportKind: 'util'` 的类里，
  //     可能混着「真正在干活」的方法（比如 `@Component` 的 Service）。
  //     支撑层不锁方法 —— 只有**占层**的事实才锁。
  //
  //   ★ 为什么排除入口层：
  //     入口层的方法级判定靠**方法注解**（规则 ①-b）更准 ——
  //     一个 `@RestController` 里的私有校验方法**不是**入口。
  //     所以入口层走 ①-b，不走这条。
  //
  //   ★ 只认 `fact` —— `name` 来源的层位可以被拓扑纠正，
  //     不能反过来锁死方法。
  //
  //   ★★★ v27：**辅助方法不被锁** ★★★
  //
  //   ★ 为什么：
  //     一个 `@Service` 类里的 private 转换方法（`toVO` / `blankToNull`）
  //     其实是**支撑层**的纯计算 —— 它不表达「这个类在做什么」。
  //     类是干什么的，由**对外契约**（核心方法）决定。
  //
  //   ★ 实证：
  //     `AttributionBoardServiceImpl`（@Service）
  //       · `stocks`（public）  → 功能层 ✅
  //       · `toVO`（private）   → 支撑层·util ✅
  if (
    unit.role.roleSource === 'fact' &&
    unit.role.layer &&
    unit.role.layer !== 'entry' &&
    // ★ 辅助方法（语法级 private）走下面的规则自己判
    !isSyntaxHelper(method)
  ) {
    return {
      layer: unit.role.layer,
      foundationKind: unit.role.foundationKind,
      supportKind: unit.role.supportKind,
      roleSource: 'fact',
      state: 'resolved',
      evidence: [`类级注解事实：${unit.role.layer}`, ...evidence],
    };
  }

  // ★ 架构契约单元（Mapper / Repository / FeignClient）—— 它的方法天然是基础层
  //
  //   `NoticeMapper.selectById()`    → 直接访问存储 → 基础层·存储
  //   `CollectorClient.services()`   → 对外发 HTTP   → 基础层·远程
  //   ★ 这是**类级**的架构事实（见设计文档「架构契约」），
  //     应用到它的每一个方法上。
  //
  //   ★★★ v27：**出站客户端也是架构契约** ★★★
  //
  //   ★ 病根（用户原话：「client 不应该为入口层而是基础层」）：
  //     `CollectorClient` 的类级 role 是 `foundation/remote`（`@FeignClient` 事实），
  //     但它的方法被下面的规则 ④ 判成了 `function` ——
  //       `held: ['remote']` → 「在用基础层，非封装」→ 功能层 ❌
  //
  //   ★ 为什么这是错的：
  //     Feign 客户端**本身就是**那个远程资源。
  //     它不是「在用」远程 —— 它**是**远程访问的封装者。
  //     和 Mapper 一样：它是**封装方**，不是**使用方**。
  //
  //   ★ 实证：
  //     `NoticeMapper.selectById()`      → 基础层·存储 ✅（kind='repository'）
  //     `CollectorClient.services()`     → 基础层·远程 ✅（应同上）
  const contract = architecturalContractKind(unit);
  if (contract) {
    return {
      layer: 'foundation',
      foundationKind: contract,
      roleSource: 'fact',
      state: 'resolved',
      evidence: [
        contract === 'storage'
          ? '架构契约（仓储）：访问存储是它的职责'
          : '架构契约（出站客户端）：对外调用是它的职责',
        ...evidence,
      ],
    };
  }

  // ══════════════════════════════════════════════════════════
  // ② 基础层 —— 直接操作**恰好 1 类**资源
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 「恰好 1 类」是封装者的特征：
  //     1 类  → 封装 → 基础层
  //     ≥2 类 → 编排 → 功能层
  //
  if (directKinds === 1) {
    const kind = direct[0]!;
    return {
      layer: 'foundation',
      foundationKind: kind,
      roleSource: 'fact',
      state: 'resolved',
      evidence: [`直接操作 ${kind}（封装者）`, ...evidence],
    };
  }

  // ══════════════════════════════════════════════════════════
  // ③④ 功能层 —— 编排者
  // ══════════════════════════════════════════════════════════
  //
  //   ① 碰了**别的业务单元**（domain）—— 最强的编排信号
  //   ② 直接碰 ≥2 类资源 —— 多资源编排
  //
  if (touches.domain) {
    return {
      layer: 'function',
      roleSource: 'graph',
      state: 'resolved',
      evidence: ['调用其它业务单元（编排者）', ...evidence],
    };
  }

  if (directKinds >= 2) {
    return {
      layer: 'function',
      roleSource: 'graph',
      state: 'resolved',
      evidence: [`直接操作 ${directKinds} 类资源（多资源编排）`, ...evidence],
    };
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v24 修法 B 配套：**使用基础设施** → 功能层
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 场景（用户原话）：
  //     「这个 AttributionBoardServiceImpl.java 为什么被归纳为基础层」
  //
  //   ★ 背景：
  //     修法 B 把「调 Mapper」从 `direct` 改成了 `held` ——
  //     因为「调用别人封装好的存储访问」是**使用**不是**封装**。
  //
  //     ★ 但这样一来 `stocks()` 会掉进下面的「零直接资源 + 零业务依赖」
  //       → 判成**支撑层**（纯计算）❌ —— 还是不对！
  //
  //   ★ 「使用存储」和「纯计算」的区别在哪：
  //
  //     纯计算（`toVO` / `blankToNull`）：
  //       零资源、零业务依赖 → 它不碰任何外部世界 ✅ 支撑层
  //
  //     使用基础设施（`stocks`）：
  //       零**直接**资源、但**持有**存储依赖 → 它在读数据库 ✅ 功能层
  //
  //   ★ 判据：**持有**（held）资源 ≠ 直接操作（direct）资源，
  //     但它证明了「这个方法要访问外部世界」——
  //     所以它是功能层（用基础层）的弱信号。
  //
  //   ★ 为什么这个信号可靠：
  //     `held` 里出现 storage，只可能是「调了某个 Mapper / Repository」——
  //     而 Mapper 是基础层·存储。一个**去用基础层**的东西，
  //     要么是功能层（在业务上编排它），要么本身就是基础层
  //     （但那种情况 `direct` 会有值，走上面的分支了）。
  //
  //   ★ 实证（Attribution_Analysis 工程）：
  //     `AttributionBoardService#stocks` → held=[storage] → 功能层 ✅
  //     `AttributionBoardService#toVO`   → held=[]        → 支撑层 ✅
  const heldKinds = touches.held ?? [];
  if (heldKinds.length) {
    return {
      layer: 'function',
      roleSource: 'graph',
      state: 'resolved',
      evidence: [`使用 ${heldKinds.join(' / ')}（在用基础层，非封装）`, ...evidence],
    };
  }

  // ══════════════════════════════════════════════════════════
  // ⑤ 支撑层 —— 零直接资源、零业务依赖
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 纯计算 / 转换 / 配置 —— 没有业务编排，也没有资源封装。
  //
  if (directKinds === 0 && !touches.domain) {
    // ★ 区分「纯计算」和「配置」
    const kind: SupportKind = unit.kind === 'config' ? 'config' : 'util';
    return {
      supportKind: kind,
      roleSource: 'graph',
      state: 'resolved',
      evidence: ['零外部依赖（纯计算 / 转换）', ...evidence],
    };
  }

  // ══════════════════════════════════════════════════════════
  // ⑥ 判不出 —— **不猜**
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 走到这里说明：既没碰资源，又没碰业务单元，
  //     但触达画像里存在无法解析的东西（动态派发 / 反射）。
  //
  //   ★ 诚实地标 unresolved —— 它会进「其他」目录等 Agent 二次分类。
  //     猜一个错的，比不判更糟：错的会沉淀进事实层，越积越乱。
  return {
    state: 'unresolved',
    roleSource: 'guess',
    evidence: ['无法从结构事实判定层归属', ...evidence],
  };
}

/**
 * ★ 这个单元是不是「架构契约」—— 它的层由约定决定，不由调用者决定。
 *
 * ★ 判据：
 *   ① `kind === 'repository'` —— 最可靠（来自 @Mapper / @Repository）
 *   ② 继承存储契约 —— `extends BaseMapper<X>`
 *   ③ ★★★ v27：**类级 role 是 `foundation/remote`**（来自 `@FeignClient`）
 *
 * @returns 基础层子类；不是架构契约返回 undefined
 */
function architecturalContractKind(unit: CodeUnit): FoundationKind | undefined {
  // ★ ① 存储契约
  if (unit.kind === 'repository') return 'storage';
  const simple = unit.fqn.split('.').pop() ?? unit.fqn;
  if (/(Repository|Mapper|Dao|DAO)$/.test(simple)) return 'storage';
  for (const ref of unit.refs ?? []) {
    if (ref.note !== '继承') continue;
    if (/BaseMapper|BaseRepository|BaseDao|CrudRepository|JpaRepository/i.test(ref.target ?? '')) {
      return 'storage';
    }
  }

  // ★★★ v27：② **出站客户端** —— 基础层·远程 ★★★
  //
  //   ★ 判据用**类级 role**（`@FeignClient` 是注解事实 → roleSource='fact'）：
  //     `category === 'component' && layer === 'foundation' && foundationKind === 'remote'`
  //
  //   ★ 为什么用 role 而不是名字：
  //     `CollectorClient` / `FooApi` / `RemoteGateway` —— 名字形态太多，
  //     而 `@FeignClient` 是**硬事实**：它的职责就是对外发 HTTP。
  //
  //   ★ 只认 fact —— `roleSource === 'name'` 的「猜出来的远程」不可靠，
  //     那种情况让方法级规则自己去判。
  if (
    unit.role.category === 'component' &&
    unit.role.layer === 'foundation' &&
    unit.role.foundationKind === 'remote' &&
    unit.role.roleSource === 'fact'
  ) {
    return 'remote';
  }

  return undefined;
}

/**
 * ★★★ v17：方法身上的注解 —— 查它意味着哪一层。
 *
 * ★ 走 `ProfileContext` —— 通用引擎不认识任何框架注解名，
 *   「`@GetMapping` 是入口」是**规则包的知识**。
 */
function methodAnnotationOf(
  method: MethodSig,
  ctx: ProfileContext,
): { layer: Layer; foundationKind?: FoundationKind; supportKind?: SupportKind; annotation: string } | undefined {
  for (const ann of method.annotations ?? []) {
    const rule = ctx.methodAnnotationRule(ann);
    if (!rule) continue;
    return {
      layer: rule.layer,
      foundationKind: rule.foundationKind,
      supportKind: rule.supportKind,
      annotation: ann,
    };
  }
  return undefined;
}

// ════════════════════════════════════════════════════════════
// ★★★ 类级汇总
// ════════════════════════════════════════════════════════════

/**
 * ★★★ 类级角色 = 方法级角色的**加权多数派**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么是加权多数派，而不是简单计数
 * ══════════════════════════════════════════════════════════════
 *
 *   `OrderService`：3 个 getter（支撑层）+ 1 个 save（基础层）
 *
 *   简单计数 → 支撑层 ❌（但它显然是个写库的业务类）
 *   加权     → 基础层 ✅（3×1 vs 1×3）
 *
 *   权重表（`METHOD_ROLE_WEIGHT`）：
 *     entry / foundation → 3
 *     function           → 2
 *     support            → 1
 *
 * ══════════════════════════════════════════════════════════════
 * ★ ★★ 关键：unresolved 不参与投票
 * ══════════════════════════════════════════════════════════════
 *
 *   unresolved 是「判不出」，不是「一个具体的层」。
 *   把它算成某个层 = 制造误判。
 *
 *   ★ 但它会被**计数** —— 因为它决定这个类能不能算「已分类」。
 *     全是 unresolved → 类本身也是 unresolved → 进「其他」目录。
 */
export function summarizeMethodRoles(
  methodRoles: Record<string, MethodClassification>,
): { role: Role; summary: NonNullable<CodeUnit['roleSummary']> } {
  const distribution: Record<ClassificationState, number> = {
    resolved: 0,
    provisional: 0,
    unresolved: 0,
    conflicted: 0,
  };

  const layerScore = new Map<Layer, number>();
  const foundationScore = new Map<FoundationKind, number>();
  let supportScore = 0;
  let totalScore = 0;

  for (const r of Object.values(methodRoles)) {
    distribution[r.state]++;

    // ★★★ v26：**辅助方法不参与投票** ★★★
    //
    //   ★ 为什么：
    //     辅助方法（private 内部细节）**不表达「这个类在做什么」**。
    //     类是干什么的，由**对外契约**（核心方法）决定。
    //
    //   ★ 真实案例（AttributionBoardServiceImpl）：
    //     `private static toVO(AttributionStockRow row)` —— 纯字段搬运，
    //     方法级判成**支撑层**（零资源、零业务依赖）。
    //
    //     ★ 如果它参与投票：
    //       toVO（支撑层，权重 1）vs stocks（功能层，权重 2）
    //       → 功能层胜 ✅（这次没翻车）
    //
    //     ★ 但换个类就危险：
    //       3 个 private 纯计算 helper（3 分）
    //       + 1 个 public 基础层方法（3 分）→ **平票**
    //       → `topOf` 取先遇到的 → 可能判成支撑层 ❌
    //
    //   ★ 注意：它**仍然被计数**（distribution）——
    //     因为它决定这个类能不能算「已分类」。
    //     全是 unresolved → 类本身也是 unresolved → 进「其他」目录。
    //
    //   ★ 但**不加分**（layerScore / supportScore / totalScore）——
    //     它对「这个类在哪一层」没有发言权。
    if (r.helper) continue;

    if (r.state === 'unresolved' || r.state === 'conflicted') continue;

    const w = r.layer ? (METHOD_ROLE_WEIGHT[r.layer] ?? 1) : 1;
    totalScore += w;

    if (r.layer) {
      layerScore.set(r.layer, (layerScore.get(r.layer) ?? 0) + w);
    } else {
      supportScore += w;
    }
    if (r.foundationKind) {
      foundationScore.set(r.foundationKind, (foundationScore.get(r.foundationKind) ?? 0) + w);
    }
  }

  // ══════════════════════════════════════════════════════════
  // ★ 全部未分类 → 类也未分类
  // ══════════════════════════════════════════════════════════
  if (totalScore === 0) {
    return {
      role: { category: 'support', supportKind: 'unknown', roleSource: 'guess' },
      summary: {
        distribution,
        reason: '所有方法均未分类 —— 等待二次分类',
      },
    };
  }

  // ★ 主导层
  let dominant: Layer | undefined;
  let best = -1;
  for (const [layer, score] of layerScore) {
    if (score > best) {
      best = score;
      dominant = layer;
    }
  }

  // ★ 类级 role
  let classRole: Role;
  let reason: string;

  if (dominant === 'foundation') {
    const kind = topOf(foundationScore) ?? 'storage';
    classRole = foundationRole(kind, 'graph');
    reason = `多数方法在基础层（${kind}）`;
  } else if (dominant === 'entry') {
    classRole = role('entry', 'graph');
    reason = '多数方法是入口 handler';
  } else if (dominant === 'function') {
    classRole = role('function', 'graph');
    reason = '多数方法在编排业务';
  } else {
    // ★ 无层 —— 支撑层（纯计算 / 配置）
    const kind: SupportKind = supportScore > 0 ? 'util' : 'unknown';
    classRole = kind === 'unknown'
      ? { category: 'support', supportKind: 'unknown', roleSource: 'guess' }
      : supportRole(kind, 'graph');
    reason = '多数方法是纯计算 / 转换';
  }

  return {
    role: classRole,
    summary: { distribution, dominant, reason },
  };
}

/**
 * ★ 取分数最高的项。
 */
function topOf<T>(scores: Map<T, number>): T | undefined {
  let best: T | undefined;
  let bestScore = -1;
  for (const [key, score] of scores) {
    if (score > bestScore) {
      bestScore = score;
      best = key;
    }
  }
  return best;
}

/**
 * ★★★ 数据体种类 —— 「层间流动的数据载体」。
 *
 * ★ 与 `roles.ts` 的 `isPureDataCarrier`、
 *   `methodTouches.ts` 的 `DATA_KINDS` 保持一致 ——
 *   同一个语义在三处判定，必须用同一张表，否则会打架。
 */
const DATA_CARRIER_KINDS: ReadonlySet<CodeUnit['kind']> = new Set([
  'request',
  'response',
  'dto',
  'vo',
  'po',
  'bo',
]);

/** ★ 这个 kind 是不是数据体种类。 */
function isDataCarrierKind(kind: CodeUnit['kind']): boolean {
  return DATA_CARRIER_KINDS.has(kind);
}

/**
 * ★★★ 把方法级分类应用到单元上 —— 就地写入 `methodRoles` / `roleSummary`，
 *   并用汇总结果**校正**类级 `role`。
 *
 * @returns 被校正的单元数量
 */
export function applyMethodClassification(
  units: CodeUnit[],
  methodRoles: Map<string, Record<string, MethodClassification>>,
): number {
  let changed = 0;

  for (const unit of units) {
    const table = methodRoles.get(unit.id);
    if (!table) continue;

    unit.methodRoles = table;

    const { role: classRole, summary } = summarizeMethodRoles(table);
    unit.roleSummary = summary;

    // ★ ★★ 关键：类级 role **只在「汇总有把握」时**才覆盖 ★★
    //
    //   什么时候有把握？
    //   · 汇总出的层有实打实的分数（不是全 unresolved）
    //   · 且当前类级 role **不是** fact（注解事实不可被汇总推翻）
    //
    //   ★ 为什么不能无条件覆盖：
    //     `@RestController` 是入口层的事实（fact）——
    //     但它的某个私有方法可能判成了支撑层。
    //     汇总会把整个 Controller 降级成支撑层 ❌
    //
    //   ★ 所以规则是：
    //     fact  → 永远保留（注解是硬事实）
    //     其它  → 用汇总结果覆盖（类级本来就该是方法级的汇总）
    //
    // ★★★ v25：**数据体永不覆盖** ★★★
    //
    //   ★ 问题（用户原话：「未分类/支撑层不要乱分类」）：
    //     `CollectLogPO`（kind='po'）/ `CollectLogVO`（kind='response'）
    //     扫描期已经判成 `data`（数据体，不占层）。
    //
    //     但它们的方法全是 getter/setter ——
    //     方法级判成「零外部依赖（纯计算）」→ 支撑层·util
    //     → 汇总把类级 role 覆盖成 `support/util` ❌
    //
    //   ★ 为什么这是错的：
    //     PO / VO / DTO 是**层间流动的数据载体**，
    //     它们**不占层**，更不是「支撑层」。
    //     判成支撑层会让画布上多出一堆假节点。
    //
    //   ★ 而且这是**语义倒退**：扫描期的 `data` 判定比方法汇总更可靠 ——
    //     方法汇总看不出「这个类整体是数据载体」，只看单个方法。
    //
    //   ★ 与 `roles.ts` 的 `isPureDataCarrier` 一致 ——
    //     同一个语义在两处判定，必须一致。
    if (isDataCarrierKind(unit.kind)) {
      continue;
    }

    // ══════════════════════════════════════════════════════════
    // ★★★ v25：**纯支撑层的汇总，不能给「本来没结论」的类下结论** ★★★
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题：
    //     一个什么线索都没有的类（没注解、没调用者、没资源），
    //     它的方法全是「零外部依赖」→ 汇总判成 `support/util`
    //     → 类被「扶正」成支撑层。
    //
    //   ★ 为什么这是错的：
    //     「这个方法不依赖任何人」只能说明**这个方法**是纯计算，
    //     说明不了**这个类**是工具类。
    //
    //     真正判它为工具类的证据是**类级**的：
    //       · 名字像工具（`*Util` / `*Converter`）
    //       · 注解声明了它（`@Component` + 无业务）
    //       · 方法是 static 的（Java 工具类的典型形态）
    //
    //   ★ 「宁缺毋滥」：
    //     没有类级证据 → 保持没结论 → 后面 `settleUnclassified` 归入未分类，
    //     等 Agent 二次规划。而不是塞进支撑层冒充确定。
    //
    //   ★ 只挡「纯支撑层」——
    //     入口 / 功能 / 基础的汇总**是**有意义的（方法真的在那一层干活的）。
    if (
      classRole.category === 'support' &&
      !classRole.layer &&
      unit.role.category === 'support' &&
      unit.role.supportKind === 'unknown'
    ) {
      continue;
    }

    if (unit.role.roleSource !== 'fact' && classRole.roleSource !== 'guess') {
      if (!sameRole(unit.role, classRole)) {
        unit.role = classRole;
        changed++;
      }
    }
  }

  return changed;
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
