import type {
  CodeUnit,
  MethodEdge,
  MethodEdgeVia,
  MethodRef,
  MethodSig,
} from '../ir/index.js';
import { methodId } from '../ir/methodId.js';
import type { Link } from '../ir/link.js';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ 方法级调用边 —— 「方法 A 调了方法 B」
 * ══════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要这个模块
 * ══════════════════════════════════════════════════════════════
 *
 * 之前链路只到**文件级**：
 *
 *     GET /auth/login  →  AuthController  →  AuthService  →  AuthMapper
 *
 * 用户真正想知道的是：
 *
 *     GET /auth/login  →  AuthController.login()
 *                        →  AuthService.authenticate()
 *                        →  AuthMapper.selectByAccount()
 *
 * ★ 关键洞察：**数据早就在了** —— 扫描器已经抽出了 `MethodSig.calls`，
 *   只是没人把它接到视图层。本模块就是那个「接线」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 核心原则 —— 绝不假装精确
 * ══════════════════════════════════════════════════════════════
 *
 * 静态分析在真实工程里**一定会断链**（反射 / 代理 / 动态派发 / ORM）。
 * 所以每条边都带 `via`：
 *
 *   resolved —— 接收者类型明确 + 目标方法唯一    → 0.9
 *   inferred —— 类型是猜的，或目标方法有多义      → 0.6
 *   fallback —— 方法级解析失败，退回文件级        → 0.3
 *
 * UI 靠 `via` 区分实线 / 虚线，人一眼看出「这条边是猜的」。
 * 这跟 `RoleSource`（fact / graph / name / guess）是同一套哲学。
 */

// ════════════════════════════════════════════════════════════
// 工具
// ════════════════════════════════════════════════════════════

/**
 * ★ 方法 id —— `<unitId>#<methodName>@<arity>`。
 *
 * ★★★ v17：id 生成与解析**统一到 `ir/methodId.ts`** ★★★
 *
 *   之前这个契约散在 5 个模块各写一份 ——
 *   改一处漏一处就会出现「边指向不存在的方法」。
 *
 * ★ 下面两个函数只做 re-export —— 保持既有 import 路径可用。
 */
export { methodId, parseMethodId } from '../ir/methodId.js';

/** 方法签名摘要 —— `login(LoginReq): LoginResp`。 */
export function methodSignature(m: MethodSig): string {
  const params = m.params.map((p) => p.type || p.name).join(', ');
  const ret = m.returns ? `: ${m.returns}` : '';
  return `${m.name}(${params})${ret}`;
}

/**
 * ★★ 构造一个 MethodRef。
 *
 * @param active 是否是「当前选中的那个方法」（UI 高亮用）
 * @param order  该方法在源文件里的位置（0 起）——
 *   UI 用它把高亮方法**放回原位**，切换接口时列表不重排。
 */
export function toMethodRef(
  unit: CodeUnit,
  m: MethodSig,
  opts: { active?: boolean; role?: MethodRef['role']; order?: number } = {},
): MethodRef {
  const arity = m.params?.length ?? 0;
  return {
    // ★★★ v17：方法 id 用**可读形式** ★★★
    //
    //   id = `<unitId>#<methodName>` —— 与画布 / 树定位一致。
    //   arity 单独放在 `arity` 字段 —— 需要区分重载时读它，不靠 id 编码。
    //
    //   ★ 为什么不用 `<unitId>#<name>@<arity>` 当 id：
    //     ① id 会出现在 UI 的 React key、树的锚点、边的 from/to ——
    //        带 arity 会让「双击画布方法 → 树里定位」对不上
    //     ② 重载在真实工程里罕见，而**读起来不直观**的代价是天天付
    //
    //   ★ 事实层里方法级边仍然是精确的 ——
    //     `MethodEdge` 的 from/to 用可读 id，
    //     而 `MethodRef.arity` 保留了参数个数信息。
    id: methodId(unit.id, m.name),
    name: m.name,
    unitId: unit.id,
    arity,
    signature: methodSignature(m),
    active: opts.active,
    order: opts.order,
    role: opts.role,
  };
}

// ════════════════════════════════════════════════════════════
// 类型索引
// ════════════════════════════════════════════════════════════

/**
 * ★ 类型索引 —— 「简单类名 → 单元」。
 *
 * ★ 同工程优先 —— 跨工程同名类太常见（`UserService` 到处都有），
 *   先在同工程找，找不到再退回全局。
 */
export interface TypeIndex {
  byProjectFqn: Map<string, CodeUnit>;
  byFqn: Map<string, CodeUnit>;
  unitsByProject: Map<string, CodeUnit[]>;
  byProjectSimpleName: Map<string, CodeUnit>;
  bySimpleName: Map<string, CodeUnit>;
  /** 接口名 → 实现类（`XxxService` → `XxxServiceImpl`） */
  implByInterface: Map<string, CodeUnit>;
  /** ★★ 符号名 → 单元（Python 的类名 → 模块单元） */
  byProjectSymbol: Map<string, CodeUnit>;
  bySymbol: Map<string, CodeUnit>;
  unitById: Map<string, CodeUnit>;
}

/** 构建类型索引。 */
export function buildTypeIndex(units: CodeUnit[]): TypeIndex {
  const unitById = new Map(units.map((u) => [u.id, u]));
  const byProjectFqn = new Map<string, CodeUnit>();
  const byFqn = new Map<string, CodeUnit>();
  const unitsByProject = new Map<string, CodeUnit[]>();
  const bySimpleName = new Map<string, CodeUnit>();
  const byProjectSimpleName = new Map<string, CodeUnit>();
  const implByInterface = new Map<string, CodeUnit>();
  const bySymbol = new Map<string, CodeUnit>();
  const byProjectSymbol = new Map<string, CodeUnit>();

  for (const unit of units) {
    const pFqnKey = `${unit.projectId}:${unit.fqn}`;
    if (!byProjectFqn.has(pFqnKey)) byProjectFqn.set(pFqnKey, unit);
    if (!byFqn.has(unit.fqn)) byFqn.set(unit.fqn, unit);
    const list = unitsByProject.get(unit.projectId) ?? [];
    list.push(unit);
    unitsByProject.set(unit.projectId, list);

    const simple = unit.fqn.split('.').pop() ?? unit.fqn;
    if (!bySimpleName.has(simple)) bySimpleName.set(simple, unit);
    const pk = `${unit.projectId}:${simple}`;
    if (!byProjectSimpleName.has(pk)) byProjectSimpleName.set(pk, unit);

    // ★★ 符号名索引 —— Python 的类名
    //
    //   Python 单元的 fqn 是**模块路径**（`...bar_config_service`），
    //   代码里写的是**类名**（`BarConfigService`）——
    //   对不上，方法级边就接不到。
    if (unit.symbol) {
      if (!bySymbol.has(unit.symbol)) bySymbol.set(unit.symbol, unit);
      const spk = `${unit.projectId}:${unit.symbol}`;
      if (!byProjectSymbol.has(spk)) byProjectSymbol.set(spk, unit);
    }

    // ★ 接口 → 实现 —— Spring 常见「注入接口，实现在 Impl 里」
    if (simple.endsWith('Impl')) {
      const iface = simple.slice(0, -4);
      const ik = `${unit.projectId}:${iface}`;
      if (!implByInterface.has(ik)) implByInterface.set(ik, unit);
    }
  }

  return {
    byProjectFqn,
    byFqn,
    unitsByProject,
    byProjectSimpleName,
    bySimpleName,
    implByInterface,
    byProjectSymbol,
    bySymbol,
    unitById,
  };
}

/** ★ 单元的简单类名 —— `com.x.AuthService` → `AuthService`。 */
function simpleNameOf(unit: CodeUnit): string {
  return unit.fqn.split('.').pop() ?? unit.fqn;
}

/** 将 Python 相对导入（`.repo` / `..service`）基于当前模块 FQN 还原为完整模块路径。 */
function resolvePythonRelativeModule(fromFqn: string, relTarget: string): string {
  const m = /^(\.+)(.*)$/.exec(relTarget);
  if (!m) return relTarget;
  const dots = m[1]!.length;
  const rest = m[2] ?? '';
  const parts = fromFqn.split('.');
  const dropCount = Math.min(dots, parts.length);
  const base = parts.slice(0, parts.length - dropCount);
  if (!rest) return base.join('.') || relTarget;
  return [...base, ...rest.split('.').filter(Boolean)].join('.');
}

/** ★ 按类型名找单元 —— 优先完整 FQN，再四级回退。 */
export function resolveType(
  typeName: string,
  projectId: string,
  index: TypeIndex,
): CodeUnit | undefined {
  // 0) 完整 FQN 精确匹配（及 Python 根前缀偏移后缀匹配，避免同名文件如 service.py 冲突）
  if (typeName.includes('.')) {
    const clean = typeName.replace(/^\.+/, '');
    const exactLocal =
      index.byProjectFqn.get(`${projectId}:${clean}`) ??
      index.byProjectFqn.get(`${projectId}:${clean}.__init__`);
    if (exactLocal) return exactLocal;

    const suffix = `.${clean}`;
    const suffixMatch = (index.unitsByProject.get(projectId) ?? []).find(
      (u) => u.fqn.endsWith(suffix) || u.fqn.endsWith(`${suffix}.__init__`),
    );
    if (suffixMatch) return suffixMatch;

    const exactGlobal = index.byFqn.get(clean) ?? index.byFqn.get(`${clean}.__init__`);
    if (exactGlobal) return exactGlobal;
  }

  const simple = typeName.split('.').pop() ?? typeName;
  if (!simple) return undefined;

  // 1) 同工程同名
  const local = index.byProjectSimpleName.get(`${projectId}:${simple}`);
  if (local) return local;

  // 2) ★★ 同工程**符号名**（Python 的类名）
  const localSymbol = index.byProjectSymbol.get(`${projectId}:${simple}`);
  if (localSymbol) return localSymbol;

  // 3) 全局同名
  const global = index.bySimpleName.get(simple);
  if (global) return global;

  // 4) 全局符号名
  const globalSymbol = index.bySymbol.get(simple);
  if (globalSymbol) return globalSymbol;

  // 5) 接口 → 实现
  return index.implByInterface.get(`${projectId}:${simple}`);
}

// ════════════════════════════════════════════════════════════
// 方法级边推导
// ════════════════════════════════════════════════════════════

/** 方法级边推导的输入。 */
export interface BuildMethodEdgesOptions {
  /** 全部代码单元 */
  units: CodeUnit[];
  /** 文件级关系边（降级时用） */
  links?: Link[];
  /** 只推导这些单元的方法边（不给 = 全部） */
  restrictTo?: Set<string>;
  /**
   * ★★★ v9：实现类 id → 它被折叠进的接口 id。
   *
   *   ★ 为什么需要：
   *     Spring 的标准写法是「注入接口，实现在 Impl 里」。
   *     合并之后接口已经拿到了实现的方法（连 `calls` 一起），
   *     所以方法边**应该落在接口上** ——
   *     否则实现类被折叠掉，边就指向了不存在的节点。
   *
   *   ★ 有了这张表，方法边推导时：
   *     · 目标解析到实现类 → 改指接口
   *     · 降级兜底时排除「实现→接口」这条实现边
   */
  ifaceByImpl?: Map<string, string>;
}

export interface MethodEdgeResult {
  /** 方法级边 */
  edges: MethodEdge[];
  /** 每个方法 id → 它出向调用的方法 id */
  outByMethod: Map<string, string[]>;
  /** 每个方法 id → 调它的方法 id */
  inByMethod: Map<string, string[]>;
}

/**
 * ★★★ 推导全部方法级边。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 推导流程
 * ══════════════════════════════════════════════════════════════
 *
 *   对每个单元的每个方法：
 *     1. 遍历 `MethodSig.calls`
 *     2. 解析接收者类型（`receiver` 线索 → 字段/参数/import 反查）
 *     3. 在目标单元里找同名方法
 *     4. 定级：
 *          找到唯一 → resolved
 *          找到多个（重载）→ inferred
 *          找不到 → 看文件级边，有就 fallback
 */
export function buildMethodEdges(options: BuildMethodEdgesOptions): MethodEdgeResult {
  const { units, links = [], restrictTo, ifaceByImpl } = options;
  const index = buildTypeIndex(units);

  const edges: MethodEdge[] = [];
  const outByMethod = new Map<string, string[]>();
  const inByMethod = new Map<string, string[]>();
  const seen = new Set<string>();

  // ── 文件级边索引 —— 降级时用 ──
  const fileOut = new Map<string, Link[]>();
  for (const link of links) {
    if (link.kind !== 'code') continue;
    const arr = fileOut.get(link.from) ?? [];
    arr.push(link);
    fileOut.set(link.from, arr);
  }

  /**
   * ★★★ v9：方法 id 归一化 —— 实现类的方法改指接口。
   *
   *   ★ 为什么：
   *     实现类会被折叠掉（画布上只留接口），
   *     方法边如果指向实现类，折叠后就指向了不存在的节点。
   *
   *   ★ 归一化后：
   *     `PoolServiceImpl#memberCounts` → `PoolService#memberCounts`
   *     而接口的方法**已经带着实现的 `calls`** ——
   *     所以边和调用信息都不会丢。
   */
  const normalizeMethodId = (id: string): string => {
    if (!ifaceByImpl || ifaceByImpl.size === 0) return id;
    const hash = id.indexOf('#');
    if (hash === -1) return id;
    const unitId = id.slice(0, hash);
    const name = id.slice(hash + 1);
    const ifaceId = ifaceByImpl.get(unitId);
    return ifaceId ? `${ifaceId}#${name}` : id;
  };

  /**
   * ★★★ v17：目标方法 id —— 可读形式 `<unitId>#<method>`。
   *
   * ★ 目标方法可能：
   *   · 在目标单元里**声明**了 → 用它的名字
   *   · 是**继承**来的（BaseMapper.selectList）→ 同上
   *   · 完全找不到 → 同上
   *
   * ★ 参数个数不参与 id ——
   *   `MethodRef.arity` 已经单独记录了它，
   *   而 id 要保持可读（UI / 树定位都靠它）。
   */
  const targetMethodId = (target: CodeUnit, name: string): string =>
    methodId(target.id, name);

  const addEdge = (
    from: string,
    to: string,
    confidence: number,
    via: MethodEdgeVia,
    evidence?: string,
  ): void => {
    // ★ 归一化 —— 实现类的方法改指接口
    const nFrom = normalizeMethodId(from);
    const nTo = normalizeMethodId(to);
    const key = `${nFrom}->${nTo}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from: nFrom, to: nTo, confidence, via, evidence });
    const outs = outByMethod.get(nFrom) ?? [];
    outs.push(nTo);
    outByMethod.set(nFrom, outs);
    const ins = inByMethod.get(nTo) ?? [];
    ins.push(nFrom);
    inByMethod.set(nTo, ins);
  };

  for (const unit of units) {
    if (restrictTo && !restrictTo.has(unit.id)) continue;
    const methods = unit.methods ?? [];
    if (!methods.length) continue;

    for (const m of methods) {
      const fromId = methodId(unit.id, m.name);
      const calls = m.calls ?? [];

      for (const call of calls) {
        // ══════════════════════════════════════════════════════════
        // ★★★ v9：实参里的 Mapper —— 「把 Mapper 当参数传进工具方法」
        // ══════════════════════════════════════════════════════════
        //
        //   ★ 问题（实测 demo-workspace）：
        //
        //     `NewsServiceImpl.notices()` 里写的是：
        //
        //       List<NoticePO> rows = TopN.query(noticeMapper, wrapper, n);
        //
        //     Mapper 是**实参**，不是接收者 ——
        //     所以调用边只到 `TopN.query`，
        //     `NoticeMapper` 完全不出现在调用边里。
        //
        //     ★ 结果：功能层和基础层之间**断链** ——
        //       用户选一个接口，看不到「最终查了哪张表」。
        //
        //   ★ 解法（两段式）：
        //
        //     ① **直接调用** —— `noticeMapper.selectById(...)`
        //        实参变量自己就是接收者 → 连到 Mapper 的同名方法。
        //
        //     ② **间接调用** —— `TopN.query(noticeMapper, ...)`
        //        Mapper 是**参数** → 顺着 `TopN.query` 的**方法体**往下找，
        //        看它内部调了 mapper 的哪个方法（`mapper.selectPage(...)`）。
        //        这才是**真正执行的那个方法**。
        for (const arg of call.args ?? []) {
          const mapper = resolveMapperByArg(arg, unit, index);
          if (!mapper) continue;

          // ── ① 直接调用：实参变量自己就是接收者 ──
          //   `noticeMapper.selectById(x)` —— owner 就是 arg
          if (call.owner === arg) continue; // 已在下面的「接收者类型」分支处理

          // ── ② 间接调用：顺着工具方法的**方法体**找 ──
          const helper = resolveHelperUnit(call, unit, index);
          const viaHelper = helper ? methodsCalledOnMapper(helper, call.target, mapper) : [];
          if (viaHelper.length && helper) {
            for (const mname of viaHelper) {
              addEdge(
                fromId,
                targetMethodId(mapper, mname),
                0.85,
                'resolved',
                `实参 ${arg} → ${helper.fqn.split('.').pop()}.${call.target}() → ${mapper.fqn.split('.').pop()}.${mname}()`,
              );
            }
            continue;
          }

          // ★ 兜底：工具方法里没找到 —— 用 Mapper 的继承方法集
          const inherited = inheritedMethodNames(mapper, index);
          for (const mname of inherited) {
            addEdge(
              fromId,
              targetMethodId(mapper, mname),
              0.5,
              'inferred',
              `实参 ${arg} → ${mapper.fqn.split('.').pop()} · 继承方法 ${mname}()`,
            );
          }
        }

        // ── 1) 解析接收者类型 ──
        const receiverType = call.receiver ?? '';
        let target: CodeUnit | undefined;
        let how = '';

        // ★★★ v14：**同类裸调用** —— `memberCounts(rows)`
        //
        //   ★ 问题：
        //     Java 里同类的私有辅助方法**不需要接收者**：
        //
        //       Map<Long, Integer> counts = memberCounts(rows);
        //                                  ↑ 裸调用
        //
        //     老逻辑只记**带接收者**的调用（`x.y()`）——
        //     这条边整个丢了，方法级链子在「Service 内部」就断了，
        //     `PoolMemberMapper.selectMemberCounts` 完全看不见。
        //
        //   ★ 解法：
        //     扫描期已经判定好了（`self: true`）——
        //     只有当调用名**恰好**是本类已声明的方法名时，
        //     才会被标成「同类调用」。
        //     于是这里直接：**目标就是本单元自己**。
        //
        //   ★ 置信度 0.95 —— 比「按类型猜接收者」还高，
        //     因为名字完全匹配本类的声明。
        if (call.self) {
          const selfCandidates = (unit.methods ?? []).filter((x) => x.name === call.target);
          if (selfCandidates.length === 1) {
            addEdge(
              fromId,
              targetMethodId(unit, call.target),
              0.95,
              'resolved',
              `同类调用 · 方法 ${call.target}()`,
            );
            continue;
          }
          if (selfCandidates.length > 1) {
            for (const c of selfCandidates) {
              addEdge(
                fromId,
                targetMethodId(unit, c.name),
                0.6,
                'inferred',
                `同类调用 · 重载（${selfCandidates.length} 个同名方法）`,
              );
            }
            continue;
          }
        }

        if (receiverType) {
          const resolvedReceiver =
            unit.stack === 'python' && receiverType.startsWith('.')
              ? resolvePythonRelativeModule(unit.fqn, receiverType)
              : receiverType;
          target = resolveType(resolvedReceiver, unit.projectId, index);
          if (target) how = `接收者类型 ${resolvedReceiver}`;
        }

        // ★ 接收者类型没抽到 —— 试试用**接收者变量名**反查同工程单元
        if (!target && call.owner) {
          const guess = guessByVariableName(call.owner, unit, index);
          if (guess) {
            target = guess.unit;
            how = `变量名 ${call.owner} → ${guess.type}`;
          }
        }

        // ── 2) 在目标单元里找同名方法 ──
        if (target) {
          const candidates = (target.methods ?? []).filter((x) => x.name === call.target);
          if (candidates.length === 1) {
            addEdge(
              fromId,
              targetMethodId(target, call.target),
              0.9,
              'resolved',
              how ? `${how} · 方法 ${call.target}()` : `方法 ${call.target}()`,
            );
            continue;
          }
          if (candidates.length > 1) {
            // ★ 重载 —— 目标方法多义，降级为 inferred
            for (const c of candidates) {
              addEdge(
                fromId,
                targetMethodId(target, c.name),
                0.6,
                'inferred',
                `${how ?? '类型匹配'} · 重载（${candidates.length} 个同名方法）`,
              );
            }
            continue;
          }

          // ★★★ v5：接口 → 实现 的跳转
          //
          //   Spring 的标准写法是「注入接口，实现在 Impl 里」：
          //
          //     class AuthController {
          //       private final AuthService authService;   // ← 接口
          //     }
          //     interface AuthService { ... }              // ← 没有方法体
          //     class AuthServiceImpl implements AuthService {
          //       public AuthResp login(...) { ... }        // ← 方法在这
          //     }
          //
          //   ★ 接口单元里**一个方法都没有**（只有签名），
          //     所以上面 `candidates` 永远是空 —— 边就断了。
          //
          //   ★ 处理：接口里找不到同名方法时，去找它的实现类。
          //     置信度降一档（0.9 → 0.8）—— 因为「调的是接口」是确定的，
          //     但「运行时跑的是哪个实现」严格说是 Spring 决定的。
          const impl = index.implByInterface.get(`${unit.projectId}:${simpleNameOf(target)}`);
          if (impl) {
            const implCandidates = (impl.methods ?? []).filter((x) => x.name === call.target);
            if (implCandidates.length === 1) {
              addEdge(
                fromId,
                targetMethodId(impl, call.target),
                0.8,
                'resolved',
                `${how ?? '类型匹配'} · 接口 ${simpleNameOf(target)} → 实现 ${simpleNameOf(impl)} · 方法 ${call.target}()`,
              );
              continue;
            }
          }

          // ★★★ v11：**MyBatis-Plus 的继承方法** —— 空 Mapper 接口
          // ══════════════════════════════════════════════════════════
          //
          //   ★ 问题（实测 demo-workspace）：
          //     `public interface AgentConversationMapper extends BaseMapper<AgentConversationPO> {}`
          //     —— **空接口**，一个方法都没声明。
          //
          //     `AgentConversationService.list()` 调 `conversationMapper.selectList(...)` ——
          //     接收者类型解析出来了（`AgentConversationMapper`），
          //     但目标单元里**没有 `selectList` 这个方法** →
          //     `candidates.length === 0` → 边被丢掉 ❌
          //
          //     结果：画布上 Mapper 框永远是 `method=-`，
          //     用户问「这个 Service 方法最终查了哪张表」答不上来。
          //
          //   ★ 解法：
          //     `selectList` / `selectById` / `updateById` 这些方法
          //     **确实存在** —— 运行时由 MyBatis-Plus 的 `BaseMapper` 提供。
          //     所以这里按「继承方法集」补一条边。
          //
          //   ★ 置信度：0.7（inferred）
          //     —— 「它调的是 BaseMapper 的方法」几乎确定，
          //        但「运行时到底调了哪个」是框架决定的。
          if (isInheritedMethodName(target, call.target, index)) {
            addEdge(
              fromId,
              targetMethodId(target, call.target),
              0.7,
              'inferred',
              `${how ?? '类型匹配'} · 继承方法 ${call.target}()（BaseMapper 提供）`,
            );
            continue;
          }

          // ★ 目标单元找到了，但里面没有这个方法 —— 可能是继承来的
          //   （`AuthService extends BaseService`，`login()` 定义在父类）
          //   → 降级到文件级
        }

        // ── 3) 降级 —— 文件级边 ──
        const fallback = findFallbackEdge(unit, target, fileOut, index, ifaceByImpl);
        if (fallback) {
          const toMethod = fallback.target.methods?.[0];
          if (toMethod) {
            addEdge(
              fromId,
              targetMethodId(fallback.target, toMethod.name),
              0.3,
              'fallback',
              `文件级引用 · ${call.target}() 未解析到具体方法`,
            );
          }
        }
      }
    }
  }

  return { edges, outByMethod, inByMethod };
}

/**
   * ★★★ v11：某个方法名是不是「继承来的」（父接口 / BaseMapper 提供）。
   *
   * ★ 判据（三条任一）：
   *
   *   ① 目标单元**自己声明**了同名方法
   *      —— 这条其实是冗余的（调用方已经查过），
   *         但保留它可以让这个函数**独立可用**。
   *
   *   ② 目标单元的 `refs` 里有 `BaseMapper` / `BaseMapperPlus` 的继承
   *      且方法名在 `BASE_MAPPER_METHODS` 里
   *
   *   ③ 继承链上的父接口声明了同名方法
   *
   * @param target 目标单元（通常是 Mapper）
   * @param name 被调用的方法名
   * @param index 类型索引
 */
function isInheritedMethodName(
  target: CodeUnit,
  name: string,
  index: TypeIndex,
): boolean {
  // ① 自己声明了
  if ((target.methods ?? []).some((m) => m.name === name)) return true;

  // ② BaseMapper 的标准方法集
  const parents = (target.refs ?? []).filter((r) => r.note === '继承');
  for (const r of parents) {
    const simple = r.target.split('.').pop() ?? r.target;
    if ((simple === 'BaseMapper' || simple === 'BaseMapperPlus') && BASE_MAPPER_METHODS.includes(name)) {
      return true;
    }
  }

  // ③ 父接口里声明了同名方法
  for (const r of parents) {
    const simple = r.target.split('.').pop() ?? r.target;
    const parent =
      index.byProjectSimpleName.get(`${target.projectId}:${simple}`) ??
      index.bySimpleName.get(simple);
    if (!parent) continue;
    if ((parent.methods ?? []).some((m) => m.name === name)) return true;
  }

  return false;
}

/**
   * ★★★ v9：实参 → Mapper 单元。
 *
 * ★ 逻辑：
 *   1. 实参是变量名（`noticeMapper`）→ 在当前单元的**依赖**里找同名的
 *   2. 找到的类型名 → 在类型索引里查单元
 *   3. 确认它是 Mapper（基础层 / `*Mapper`）
 *
 * @param arg 实参名
 * @param unit 当前单元（Service）
 * @param index 类型索引
 */
function resolveMapperByArg(
  arg: string,
  unit: CodeUnit,
  index: TypeIndex,
): CodeUnit | undefined {
  // ── 1. 在当前单元的依赖里找同名变量 ──
  //
  //   ★ `deps` 记的是「字段声明」（`private final NoticeMapper noticeMapper`）
  //   —— 变量名 → 类型名的映射。
  let typeName: string | undefined;
  for (const dep of unit.deps ?? []) {
    if (dep.name !== arg) continue;
    typeName = dep.typeName;
    break;
  }
  if (!typeName) return undefined;

  // ── 2. 类型名 → 单元 ──
  const simple = typeName.split('.').pop() ?? typeName;
  const found =
    index.byProjectSimpleName.get(`${unit.projectId}:${simple}`) ??
    index.bySimpleName.get(simple);
  if (!found) return undefined;

  // ── 3. 确认是 Mapper ──
  if (!isMapperUnit(found)) return undefined;
  return found;
}

/**
 * ★ 这个单元是不是「Mapper」。
 *
 * ★ 判据：
 *   · `kind === 'repository'` —— MyBatis XML / 扫描器判定
 *   · 简单名以 `Mapper` / `Dao` 结尾
 */
function isMapperUnit(unit: CodeUnit): boolean {
  if (unit.kind === 'repository') return true;
  const simple = unit.fqn.split('.').pop() ?? unit.fqn;
  return /(Mapper|Dao)$/.test(simple);
}

/**
 * ★★★ v9：Mapper 的**继承方法** —— `BaseMapper` 上的 CRUD。
 *
 *   ★ 问题：
 *     `NoticeMapper extends BaseMapper<NoticePO>` 是**空接口** ——
 *     `selectPage` / `selectList` / `selectById` / `insert` 全都继承自
 *     `BaseMapper`，接口里**一个声明都没有**。
 *
 *     所以「Service 方法调了 Mapper 的哪个方法」根本无从谈起。
 *
 *   ★ 解法：
 *     认出 MyBatis-Plus `BaseMapper` 的标准方法集，
 *     作为该 Mapper 的**继承方法**。
 *
 *   ★ 方法集来自 MyBatis-Plus `BaseMapper` 的公开 API（v3.x 稳定）。
 *
 *   ★★★ v11：导出去 —— 扫描器要**直接**把这些方法挂到 Mapper 单元上，
 *     否则树里的 Mapper 项永远是「没有方法」的空壳，
 *     用户点开只看到文件名，看不到「这个 Mapper 能干什么」。
 */
export const BASE_MAPPER_METHODS = [
  'insert',
  'deleteById',
  'deleteByMap',
  'delete',
  'updateById',
  'update',
  'selectById',
  'selectBatchIds',
  'selectByMap',
  'selectOne',
  'selectCount',
  'selectList',
  'selectMaps',
  'selectObjs',
  'selectPage',
  'selectVoPage',
  'selectVoList',
];

/**
 * ★★★ v9：某个 Mapper 的继承方法名列表。
 *
 * @param mapper Mapper 单元
 * @param index 类型索引
 */
function inheritedMethodNames(mapper: CodeUnit, index: TypeIndex): string[] {
  // ★ Mapper 自己声明的方法 —— 优先用它们
  const own = (mapper.methods ?? []).map((m) => m.name);
  if (own.length) return own;

  // ★ 空接口 → 认 BaseMapper 的标准方法
  const extendsBaseMapper = (mapper.refs ?? []).some((r) => {
    if (r.note !== '继承') return false;
    const simple = r.target.split('.').pop() ?? r.target;
    return simple === 'BaseMapper' || simple === 'BaseMapperPlus';
  });
  if (extendsBaseMapper) return BASE_MAPPER_METHODS;

  // ★ 继承链上还有别的接口（`XxxMapper extends CommonMapper`）
  //   → 顺着 refs 找那些接口的方法
  const fromParent: string[] = [];
  for (const r of mapper.refs ?? []) {
    if (r.note !== '继承') continue;
    const simple = r.target.split('.').pop() ?? r.target;
    const parent =
      index.byProjectSimpleName.get(`${mapper.projectId}:${simple}`) ??
      index.bySimpleName.get(simple);
    if (!parent) continue;
    for (const m of parent.methods ?? []) fromParent.push(m.name);
  }
  if (fromParent.length) return [...new Set(fromParent)];

  // ★ 认不出来 → 给 MyBatis-Plus 的常用方法（Mapper 大概率是 BaseMapper）
  return BASE_MAPPER_METHODS;
}

/**
 * ★★★ v9：工具方法所在的单元 —— `TopN.query(...)` 里的 `TopN`。
 *
 * ★ `TopN` 是**类名**，不是变量名 —— 所以用类型索引按简单名查。
 */
function resolveHelperUnit(
  call: { owner?: string; target: string; receiver?: string },
  unit: CodeUnit,
  index: TypeIndex,
): CodeUnit | undefined {
  const owner = call.owner;
  if (!owner) return undefined;
  // ★ 已经是接收者型调用（`foo.bar()` 的 foo 是变量）—— 不是工具类
  if (call.receiver) return undefined;

  const simple = owner.split('.').pop() ?? owner;
  return (
    index.byProjectSimpleName.get(`${unit.projectId}:${simple}`) ??
    index.bySimpleName.get(simple)
  );
}

/**
 * ★★★ v9：工具方法里**对某个 Mapper** 调了哪些方法。
 *
 * ★ 场景：
 *
 *   ```java
 *   // TopN.java
 *   public static <PO> List<PO> query(BaseMapper<PO> mapper, ...) {
 *       return mapper.selectPage(page, wrapper).getRecords();
 *   }
 *   ```
 *
 *   ★ 工具方法的**第一个参数**就是 Mapper ——
 *     所以在它的方法体里找「对参数变量的调用」。
 *
 * @param helper 工具类单元（`TopN`）
 * @param methodName 工具方法名（`query`）
 * @param mapper 目标 Mapper 单元
 */
function methodsCalledOnMapper(
  helper: CodeUnit,
  methodName: string,
  mapper: CodeUnit,
): string[] {
  const method = (helper.methods ?? []).find((m) => m.name === methodName);
  if (!method) return [];

  // ★ 工具方法的**参数名** —— 通常第一个参数就是 Mapper
  const paramNames = (method.params ?? []).map((p) => p.name).filter(Boolean) as string[];
  const mapperSimple = mapper.fqn.split('.').pop() ?? mapper.fqn;

  const found = new Set<string>();
  for (const call of method.calls ?? []) {
    // ★ 只看「接收者是参数变量」的调用
    //   `mapper.selectPage(...)` → owner='mapper'，owner 在 paramNames 里
    const owner = call.owner;
    if (!owner) continue;
    if (!paramNames.includes(owner)) continue;

    // ★ 而且这个参数的**类型**得是那个 Mapper（或它的父接口）
    //
    //   ★ 注意要**剥掉泛型**：
    //     `BaseMapper<PO>` 的简单名是 `BaseMapper<PO>`，
    //     直接比较会漏掉 → 所以先剥 `<...>`。
    const paramType = (method.params ?? []).find((p) => p.name === owner)?.type;
    const paramSimple = paramType?.replace(/<.*$/, '')?.split('.').pop();
    const mapperTypeMatches =
      !paramSimple ||
      paramSimple === mapperSimple ||
      paramSimple === 'BaseMapper' ||
      paramSimple === 'BaseMapperPlus';
    if (!mapperTypeMatches) continue;

    found.add(call.target);
  }

  return [...found];
}

/**
 * ★ 文件级降级 —— 找出「同文件引用边」指向的目标单元。
 *
 * ★ 逻辑：
 *   1. 优先找**明确指向**的（target 已解析出类型）
 *   2. 否则在出边里找一个「方法名对得上」的
 *   3. 都没有 → 放弃（宁可没有边，也不要画假边）
 */
function findFallbackEdge(
  unit: CodeUnit,
  target: CodeUnit | undefined,
  fileOut: Map<string, Link[]>,
  index: TypeIndex,
  /**
   * ★★★ v9：实现类 id → 接口 id。
   *
   *   ★ 用途：降级兜底时**跳过「实现边」**。
   *
   *   ★ 为什么：
   *     合并时补了一条 `PoolServiceImpl → PoolService` 的实现边。
   *     降级兜底会顺着文件级出边找「方法名对得上」的目标 ——
   *     结果匹配到**自己的接口**，产生
   *       `PoolService#memberCounts → PoolService#memberCounts`（自环！）
   *     这种边毫无意义，还会把真正的方法边挤掉。
   */
  ifaceByImpl?: Map<string, string>,
): { target: CodeUnit } | null {
  const out = fileOut.get(unit.id) ?? [];

  // 1) 目标类型已解析 → 用它
  if (target) {
    if (out.some((l) => l.to === target.id)) return { target };
  }

  // 2) 出边里找一个「方法名对得上」的
  //    —— 文件的某个方法名和目标单元的某个方法名相同
  const methodNames = new Set((unit.methods ?? []).map((m) => m.name));
  for (const link of out) {
    const to = index.unitById.get(link.to);
    if (!to) continue;
    // ★ 跳过「实现边」—— 否则会自环
    //
    //   ★ 实现边的形态是 `实现类 → 它的接口`（mergeInterfaceImpls 补的）。
    //     当正在处理**实现类**时，顺着这条边会找到**自己**的接口，
    //     方法名又对得上 → 产生
    //       `NewsServiceImpl#notices → NewsService#notices`
    //     归一化后就是 `NewsService#notices → NewsService#notices`（自环）。
    //
    //   ★ 两种方向都要挡：
    //     ① link.to 是自己的接口（实现 → 接口）
    //     ② link.to 是自己的实现（接口 → 实现）
    if (ifaceByImpl) {
      if (ifaceByImpl.get(link.to) === unit.id) continue;
      if (ifaceByImpl.get(unit.id) === link.to) continue;
    }
    if ((to.methods ?? []).some((m) => methodNames.has(m.name))) return { target: to };
  }

  return null;
}

/**
 * ★★ 变量名 → 单元 —— 「没有类型线索时的最后手段」。
 *
 *   `poolService.foo()` → 找简单名带 `PoolService` 的单元？
 *
 * ★ 只做**大小写不敏感的包含匹配** + 必须唯一命中 ——
 *   命中多个就放弃（宁可降级也不猜错）。
 */
function guessByVariableName(
  owner: string,
  unit: CodeUnit,
  index: TypeIndex,
): { unit: CodeUnit; type: string } | null {
  // 驼峰 → 下划线：`poolService` → `pool_service`
  const snake = owner.replace(/([A-Z])/g, '_$1').toLowerCase().replace(/^_/, '');
  const upper = owner.charAt(0).toUpperCase() + owner.slice(1);

  const candidates = new Map<string, CodeUnit>();
  for (const u of index.bySimpleName.values()) {
    const simple = u.fqn.split('.').pop() ?? u.fqn;
    if (u.projectId !== unit.projectId) continue;
    const norm = simple.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    if (norm === snake || simple === upper) {
      candidates.set(u.id, u);
    }
  }

  if (candidates.size !== 1) return null;
  const [only] = [...candidates.values()];
  return { unit: only, type: only.fqn.split('.').pop() ?? only.fqn };
}

// ════════════════════════════════════════════════════════════
// 入口方法绑定
// ════════════════════════════════════════════════════════════

/**
 * ★★★ 找到入口对应的方法 —— 「这个接口是哪个方法实现的」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 匹配策略（从强到弱）
 * ══════════════════════════════════════════════════════════════
 *
 *   1. 名字完全匹配 + 参数个数也对得上   → 最强
 *   2. 名字完全匹配                       → 强
 *   3. 路由路径末段驼峰化后匹配           → 中（`/auth/login` → `login`）
 *   4. 都对不上                           → 放弃（链路降级为文件级）
 *
 * ★ 第 4 条很重要 —— **宁可没有方法，也不要指错方法**。
 */
export function findEntryMethod(
  owner: CodeUnit,
  handler: string | undefined,
  routePath?: string,
): MethodSig | undefined {
  const methods = owner.methods ?? [];
  if (!methods.length) return undefined;

  // 1) 名字完全匹配 —— 最强
  if (handler) {
    const exact = methods.filter((m) => m.name === handler);
    if (exact.length === 1) return exact[0]!;
    if (exact.length > 1) {
      // ★ 重载 —— 看路径能不能区分
      const byPath = pickByPath(exact, routePath);
      if (byPath) return byPath;
    }
  }

  // 2) 按路由路径挑 —— handler 缺了或对不上时
  if (routePath) {
    const byPath = pickByPath(methods, routePath);
    if (byPath) return byPath;
  }

  return undefined;
}

/**
 * ★ 按路由路径挑方法 —— `/auth/login` 挑出 `login`。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 现实是 REST 路径和方法名**经常对不上**
 * ══════════════════════════════════════════════════════════════
 *
 *   `GET  /api/pools`      → `list()`      ← 集合用复数，动作另说
 *   `GET  /api/pools/{id}` → `detail()`
 *   `POST /api/pools`      → `create()`
 *
 * ★ 所以路径匹配**不是主判据**，只作为 handler 缺失时的兜底，
 *   且必须**唯一命中**才敢用 —— 宁可没有，也不要指错。
 *
 * ★ 匹配强度分级：
 *   ① 末段驼峰 == 方法名              → `login` → `login()`      最强
 *   ② 末段去掉复数 == 方法名          → `pools` → `pool()`       强
 *   ③ 段首是方法名的前缀（段在方法名后）→ `poolList` → `list()`   中
 */
function pickByPath(methods: MethodSig[], routePath?: string): MethodSig | undefined {
  if (!routePath) return undefined;

  const segments = routePath
    .split('/')
    .filter(Boolean)
    .map((s) => s.replace(/[{}]/g, ''))
    // 路径变量（`{id}`）排除 —— 它不是方法名
    .filter((s) => !/^\d+$/.test(s));

  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i]!;
    const camel = seg.replace(/[-_](\w)/g, (_, c: string) => c.toUpperCase());

    // ① 完全匹配
    const exact = methods.filter((m) => m.name === camel || m.name === seg);
    if (exact.length === 1) return exact[0]!;

    // ② 去复数（`pools` → `pool`）
    const singular = seg.replace(/ies$/, 'y').replace(/s$/, '');
    const singularCamel = singular.replace(/[-_](\w)/g, (_, c: string) => c.toUpperCase());
    const singularHit = methods.filter(
      (m) => m.name === singular || m.name === singularCamel,
    );
    if (singularHit.length === 1) return singularHit[0]!;

    // ③ 方法名是段的前缀 —— `poolList` 段 → `list()` 方法
    const prefixHit = methods.filter((m) => camel.toLowerCase().endsWith(m.name.toLowerCase()));
    if (prefixHit.length === 1) return prefixHit[0]!;
  }

  return undefined;
}
