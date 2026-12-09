import type { CodeUnit, MethodSig, Ref, UnitDep } from '../ir/index.js';
import { canReplaceRole } from '../ir/index.js';
import type { Link } from '../ir/link.js';

/**
 * ★★★ Spring 的「接口 + 实现」合并 —— 让 UML 类图只有一个类框。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 问题
 * ══════════════════════════════════════════════════════════════
 *
 *   Spring 的标准写法是「注入接口，实现在 Impl 里」：
 *
 *     class RoleController {
 *       private final RoleService roleService;   // ← 注入的是**接口**
 *     }
 *     interface RoleService {                    // ← 契约，**没有方法体**
 *       List<RoleVO> list();
 *     }
 *     class RoleServiceImpl implements RoleService {
 *       public List<RoleVO> list() { ... }       // ← 方法体**在这里**
 *     }
 *
 *   ★ 后果（实测 demo-workspace）：
 *
 *     ① `RoleServiceImpl` **一条边都没有** —— 它在图上是孤岛。
 *        （`links.json` 里 `"from": "RoleServiceImpl"` 0 条）
 *
 *     ② 依赖挂在了**接口**上 —— 因为字段声明在接口里，
 *        实现类只是 `@Autowired` 继承。
 *
 *     ③ 用户在功能层看到的是**空壳接口** —— 看不到方法体，
 *        看不出这个 Service 到底做了什么。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 方案：接口吸收实现
 * ══════════════════════════════════════════════════════════════
 *
 *   把实现的**方法**和**依赖**合并进接口：
 *
 *     ┌──────────────────────┐
 *     │ RoleService          │  ← 一个类框
 *     │──────────────────────│
 *     │ - RoleMapper mapper  │  ← 依赖（来自实现类）
 *     │ + list()             │  ← 方法（来自实现类）
 *     └──────────────────────┘
 *
 *   ★ 为什么合并而不是保留两个框：
 *     Spring 的**注入语义**就是「注入接口」——
 *     用户的心智模型里「RoleService」就是一个东西。
 *     保留两个框 → 画布节点翻倍 + 接口框是空的。
 *
 *   ★ 同时保留实现信息（`ImplementationRef`）：
 *     想看实现代码时能跳过去，不丢信息。
 */

/** 合并的结果。 */
export interface MergeResult {
  /** 被合并掉（隐藏）的实现类 id 集合 */
  hiddenImplIds: Set<string>;
  /** 实际发生合并的接口 id 集合 */
  mergedIfaceIds: Set<string>;
  /** 实现类 id → 它被合并进的接口 id */
  ifaceByImpl: Map<string, string>;
}

// ══════════════════════════════════════════════════════════
// 主入口
// ══════════════════════════════════════════════════════════

/**
 * ★★★ 把实现类合并进接口。
 *
 * @param units 全部代码单元（原地修改）
 * @param links 关系边（会补一条「实现」边）
 * @returns 合并结果
 */
export function mergeInterfaceImpls(units: CodeUnit[], links: Link[]): MergeResult {
  const hiddenImplIds = new Set<string>();
  const mergedIfaceIds = new Set<string>();
  const ifaceByImpl = new Map<string, string>();

  // ── 1. 找出所有「接口 → 实现」对 ──
  const pairs = findImplPairs(units);

  for (const { iface, impl } of pairs) {
    // ── 2. 方法：实现类的补进接口 ──
    //   ★ 接口的方法只是签名，实现的方法才是真相 ——
    //     所以**实现优先**，接口里没有的才用接口的。
    const merged = mergeMethods(iface.methods ?? [], impl.methods ?? []);
    if (merged.length) iface.methods = merged;

    // ── 3. 依赖：实现类的补进接口 ──
    const deps = mergeDeps(iface.deps ?? [], impl.deps ?? []);
    if (deps.length) iface.deps = deps;

    // ── 3.5 ★★★ v11：**引用（refs）：实现类的补进接口** ──
    //
    //   ★★★ 为什么必须合（实测 demo-workspace）★★★：
    //
    //     `AgentModelRuntime`（`@Data @Builder` 的 POJO）**只出现在实现类里**：
    //
    //       接口 AgentModelConfigService:
    //         AgentModelRuntime resolveForChat(int userId, Long modelConfigId);
    //         ↑ 返回类型是「裸名」→ PARAM_TYPE_RE 抽不到（它要 `Type name` 形式）
    //
    //       实现 AgentModelConfigServiceImpl:
    //         import com.attribution.agent.service.AgentModelRuntime;  ← 唯一线索
    //         return AgentModelRuntime.builder()...build();
    //
    //     ★ 接口的 `refs` 里**没有** AgentModelRuntime，
    //       实现类的 `refs` 里**有**（import）。
    //
    //   ★ 后果（用户反馈的「只显示关联代码文件，没有显示关联的方法」）：
    //     实现类被折叠进接口后，实现类的 refs **一起消失了** ——
    //     于是 `AgentModelRuntime` 在 links.json 里 **一条边都没有**，
    //     画布上选它就是个孤零零的框，什么都不连 ❌
    //
    //   ★ 解法：合并时把实现的 refs 也并进接口 ——
    //     引用关系是**类级别的事实**，接口「实现了它」也是事实。
    //     折叠后保留引用，不丢信息。
    const refs = mergeRefs(iface.refs ?? [], impl.refs ?? []);
    if (refs.length) iface.refs = refs;

    // ── 4. 记录实现信息 ──
    iface.implementation = {
      unitId: impl.id,
      file: impl.file,
      className: simpleNameOf(impl),
    };

    // ══════════════════════════════════════════════════════════
    // ★★★ v24 修法 A：**继承实现的 role** —— 注解事实不能丢
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（用户原话）：
    //     「这个 AttributionBoardServiceImpl.java 为什么被归纳为基础层」
    //
    //   ★ 病根：
    //     `@Service` 注解**写在实现类上**，接口 `AttributionBoardService`
    //     自己没有任何注解 —— 所以：
    //
    //       实现类  role = role('function', 'fact')   ← @Service
    //       接口    role = role('function', 'name')    ← `Service$` 命名规则
    //
    //     ★ 合并时**方法 / 依赖 / 引用都搬过来了，唯独 role 没搬** ——
    //       于是接口手里握着的是一个「约定级」判定（name），
    //       而 name 是**可被推翻**的（`isCorrectable`）。
    //
    //   ★ 后果（实测 demo-workspace）：
    //     后续的方法级汇总（加权多数派）判出 `foundation`，
    //     把整个 Service 翻成基础层 —— 功能层这一环在画布上消失。
    //
    //   ★ 修法：实现类是 fact 时，接口继承它的 fact。
    //     ★ 方向：**fact 优先** ——
    //       · 实现是 fact + 接口不是 fact → 接口继承实现的
    //       · 接口自己已经是 fact   → 保持接口的（接口的注解更权威）
    //       · 实现不是 fact          → 什么都不做（约定不能压约定）
    //
    //   ★ 为什么「接口的注解更权威」：
    //     接口是**契约** —— Controller 注入的是它。
    //     如果接口自己标了 `@Service`，那它就是权威判定；
    //     实现类的注解只是在描述实现。
    // 合并类级注解信号（如实现类上的 @Service / @Transactional）
    if (impl.signals?.annotations?.length) {
      const mergedAnns = new Set([
        ...(iface.signals?.annotations ?? []),
        ...impl.signals.annotations,
      ]);
      iface.signals = {
        ...iface.signals,
        annotations: [...mergedAnns],
      };
    }

    if (
      canReplaceRole(iface.role, impl.role.roleSource ?? 'guess') &&
      (impl.role.roleSource === 'fact' ||
        impl.role.roleSource === 'structure' ||
        impl.role.roleSource === 'framework-hint')
    ) {
      iface.role = { ...impl.role };
    }

    // ── 5. 加一条「实现」边（UML 的实现关系）──
    //   ★ 方向：实现 → 接口（谁实现了谁）
    //   ★ 不加这条边的话，UML 上看不出「这个接口有实现」。
    if (!links.some((l) => l.from === impl.id && l.to === iface.id)) {
      links.push({
        from: impl.id,
        to: iface.id,
        kind: 'code',
        via: simpleNameOf(impl),
        confidence: 0.9,
        note: '实现',
      });
    }

    hiddenImplIds.add(impl.id);
    mergedIfaceIds.add(iface.id);
    ifaceByImpl.set(impl.id, iface.id);
  }

  return { hiddenImplIds, mergedIfaceIds, ifaceByImpl };
}

/**
 * ★★★ 找出所有「接口 → 实现」对。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（按可靠度）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① ** implements 声明 —— 最强
 *      `class RoleServiceImpl implements RoleService`
 *      这是语法级事实。
 *
 *   ② 命名约定 —— 兜底
 *      `XxxServiceImpl` → `XxxService`
 *      ★ 只在实现类**没有 implements 声明**、且确实存在同名接口时才用。
 *
 * ★ 为什么还要 ②：
 *   很多工程里 `implements` 写在泛型参数后面、跨行、
 *   或者压根没写（靠命名约定 + Spring 注入）。
 */
function findImplPairs(units: CodeUnit[]): { iface: CodeUnit; impl: CodeUnit }[] {
  const byId = new Map(units.map((u) => [u.id, u]));
  const bySimpleName = new Map<string, CodeUnit>();
  for (const u of units) {
    const simple = simpleNameOf(u);
    if (!bySimpleName.has(simple)) bySimpleName.set(simple, u);
  }

  const pairs: { iface: CodeUnit; impl: CodeUnit }[] = [];
  const seenIfaces = new Set<string>();

  for (const impl of units) {
    // ★ 实现类才有方法体 —— 接口自己不会被合并
    if (!impl.methods?.length) continue;
    // ★ 已经是接口的不会被合并
    if (impl.kind === 'interface') continue;

    const implSimple = simpleNameOf(impl);

    // ── ① implements 声明 ──
    //   ★ java.ts 的 `EXTENDS_RE` 把 extends/implements 都记成了 note='继承'，
    //     所以这里**不能**只靠 note 区分 —— 改用「接口后缀」过滤。
    const declared = declaredInterfaces(impl);
    let claimed = false;
    for (const ifaceName of declared) {
      const iface = lookupInterface(ifaceName, impl.projectId, bySimpleName, byId);
      if (!iface) continue;
      if (iface.id === impl.id) continue;
      if (seenIfaces.has(iface.id)) continue;
      seenIfaces.add(iface.id);
      claimed = true;
      pairs.push({ iface, impl });
    }
    if (claimed) continue;

    // ── ② 命名兜底：`XxxImpl` → `Xxx` ──
    if (!implSimple.endsWith('Impl')) continue;
    const guessName = implSimple.slice(0, -4);
    if (!guessName) continue;

    const iface = lookupInterface(guessName, impl.projectId, bySimpleName, byId);
    if (!iface) continue;
    if (iface.id === impl.id) continue;
    if (seenIfaces.has(iface.id)) continue;
    seenIfaces.add(iface.id);
    pairs.push({ iface, impl });
  }

  return pairs;
}

/**
 * ★ 查接口单元 —— 按名字找，且**必须是接口**。
 */
function lookupInterface(
  name: string,
  projectId: string,
  bySimpleName: Map<string, CodeUnit>,
  byId: Map<string, CodeUnit>,
): CodeUnit | undefined {
  // ★ 同工程优先
  const local = bySimpleName.get(name);
  if (local && local.projectId === projectId && isInterfaceUnit(local)) return local;

  const global = bySimpleName.get(name);
  if (global && isInterfaceUnit(global)) return global;

  // ★ 兜底：按 id 找（`${projectId}:java:${name}`）
  const byProjectId = byId.get(`${projectId}:java:${name}`);
  if (byProjectId && isInterfaceUnit(byProjectId)) return byProjectId;

  return undefined;
}

/**
 * ★ 这个单元是不是「接口」。
 *
 * ★ 判据：`kind === 'interface'` —— 扫描器判定（最可靠）。
 *   java.ts 里 `isInterface` 判定源码里有没有 `interface Xxx` 关键字，
 *   是语法级事实。
 */
function isInterfaceUnit(unit: CodeUnit): boolean {
  return unit.kind === 'interface';
}

/**
 * ★★★ 从实现类里抽出「它实现了哪些接口」。
 *
 * ★ 数据来源：`refs` 里 note='继承' 的项（java.ts 的 EXTENDS_RE 抽的）。
 *
 * ★ ★ 为什么不能只看 note：
 *   `extends` 和 `implements` 在 java.ts 里都记成了 '继承'，
 *   区分不开。所以这里**再叠一层判据**：
 *     · 实现类（kind != 'interface'）的 '继承' 目标 → 可能是 implements
 *     · 但 `extends BaseService`（抽象基类）也是类，不是接口 ——
 *       `lookupInterface` 会因为 kind 不是 'interface' 而拒掉它 ✅
 */
function declaredInterfaces(impl: CodeUnit): string[] {
  const names: string[] = [];
  for (const ref of impl.refs ?? []) {
    if (ref.note !== '继承') continue;
    // ★ ref.target 可能是全限定名（`com.x.RoleService`）或简单名
    const simple = ref.target.split('.').pop() ?? ref.target;
    if (!simple) continue;
    names.push(simple);
  }
  return names;
}

// ══════════════════════════════════════════════════════════
// 方法合并
// ══════════════════════════════════════════════════════════

/**
 * ★★★ 合并接口方法和实现方法。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 优先级：**实现 > 接口**
 * ══════════════════════════════════════════════════════════════
 *
 *   接口的方法只有签名（没方法体），
 *   实现的方法才有真实的 `calls`（它调了谁）。
 *
 *   ★ 所以合并后取实现的方法 —— 用户要看的是「这个 Service 调了什么」。
 *
 *   ★ 接口独有的方法（实现里没有的，比如 default 方法）保留。
 */
function mergeMethods(ifaceMethods: MethodSig[], implMethods: MethodSig[]): MethodSig[] {
  if (!implMethods.length) return ifaceMethods;
  if (!ifaceMethods.length) return implMethods;

  const implNames = new Set(implMethods.map((m) => m.name));
  const ifaceNames = new Set(ifaceMethods.map((m) => m.name));

  // ★ 实现类的方法全要（它才是真相）
  //
  //   ★ v26：**实现独有的方法标成 `internal`** ——
  //     它是「实现的细节」，不是「接口的契约」。
  const result: MethodSig[] = implMethods.map((m) => {
    // ★ 接口也声明了同名方法 → 那是**契约**，保留接口的可见性
    if (ifaceNames.has(m.name)) return m;

    // ★ 实现独有 —— 保留可见性 + 标记为实现细节
    return { ...m, internal: true };
  });

  // ★ 接口里独有的方法（实现里没有）—— 补上
  for (const m of ifaceMethods) {
    if (!implNames.has(m.name)) result.push(m);
  }
  return result;
}

// ══════════════════════════════════════════════════════════
// 依赖合并
// ══════════════════════════════════════════════════════════

/**
 * ★ 合并依赖列表 —— 按 `typeName + name` 去重。
 */
function mergeDeps(ifaceDeps: UnitDep[], implDeps: UnitDep[]): UnitDep[] {
  const result: UnitDep[] = [];
  const seen = new Set<string>();

  for (const d of [...implDeps, ...ifaceDeps]) {
    const key = `${d.typeName}:${d.name ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(d);
  }
  return result;
}

// ══════════════════════════════════════════════════════════
// 引用合并
// ══════════════════════════════════════════════════════════

/**
 * ★★★ v11：合并引用列表（refs）—— 按 `target + note` 去重。
 *
 * ★ 为什么 refs 也要合并（而不是只合 methods / deps）：
 *
 *   refs 是**类级别的引用事实**（import / 字段注入 / 参数注入 / 继承）。
 *   实现类被折叠进接口后，如果 refs 不跟着走，
 *   那些「只在实现类里出现过的类型」就会从图上彻底消失。
 *
 *   典型案例（demo-workspace）：
 *
 *     `AgentModelRuntime` 只在 `AgentModelConfigServiceImpl` 里被 import。
 *     折叠后接口没有这条 import → 它在 links.json 里零条边 →
 *     画布上选它是个孤岛，用户看到的是「只有关联代码文件、没有关联的方法」。
 *
 * ★ 去重键用 `target + note` —— 同一个目标不同来源是**不同证据**：
 *   `AgentModelRuntime` 既被 import 又被当参数注入 → 两条都留（信息更全）。
 */
function mergeRefs(ifaceRefs: Ref[], implRefs: Ref[]): Ref[] {
  const result: Ref[] = [];
  const seen = new Set<string>();

  for (const r of [...implRefs, ...ifaceRefs]) {
    const key = `${r.target}:${r.note ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(r);
  }
  return result;
}

/** 简单类名 —— `com.x.RoleService` → `RoleService`。 */
export function simpleNameOf(unit: CodeUnit): string {
  return unit.fqn.split('.').pop() ?? unit.fqn;
}

/** 实现类 id → 它实现的接口 id。 */
export function buildImplMap(pairs: { iface: CodeUnit; impl: CodeUnit }[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of pairs) map.set(p.impl.id, p.iface.id);
  return map;
}
