import type { CodeUnit, MethodSig } from '../../ir/index.js';
import { isCrossCut } from '../../ir/index.js';
import { parseMethodId } from './methodPath.js';

/**
 * ★★★ v16：**数据体与支撑层的挂载** —— 「谁在用它」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么要单独一个模块
 * ══════════════════════════════════════════════════════════════
 *
 *   用户要的是：
 *     「核心是要能快速看选择的方法单元的入口、功能、基础的链路，
 *       以及**链路中的数据体和支持层**」
 *
 *   ★ 「链路中的数据体和支持层」**不是链路的节点** ——
 *     它们是**挂在链路上的东西**。
 *
 *   ★ 如果把它们画成普通节点：
 *     `PoolConverter#toVO` 要给 PO/VO 的每个字段调一次 getter/setter ——
 *     于是 PO/VO 的访问器方法全被拉进链路，
 *     画布变成「一大框小框」，主链路反而看不清。
 *
 *   ★ 所以：**数据体不展开成方法节点**，
 *     而是作为**挂载点**（`RelationMount`）挂在方法之间 / 方法身上。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据的差别（数据体 vs 支撑层）
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ **数据体** —— 看**签名**（参数类型 / 返回类型）：
 *     `list(PoolQuery query): PageResult<PoolVO>`
 *     → `PoolQuery` 是入参数据体，`PageResult` / `PoolVO` 是出参数据体。
 *
 *   ★ **支撑层** —— 看**方法体里的调用**（`calls[].receiver`）：
 *     `toVO(pool)` 里的 `pool.getName()` → receiver 是 `PoolPO`（数据体）
 *     `PageResult.of(...)`    → receiver 是 `PageResult`（数据体）
 *     `DateUtils.format(...)` → receiver 是 `DateUtils`（支撑层）
 *
 *   ★ 区别在于**「谁在调用」**：
 *     数据体是被**读/写**的载体（getter/setter/构造），
 *     支撑层是被**调用行为**的协作者。
 */

/** 挂载点的语义类别。 */
export type MountDomain = 'data' | 'support';

/**
 * ★★★ 方法级挂载点。
 *
 * ★ 与 `relations.ts` 里原有 `RelationMount` 的差异：
 *   · 这里的 `hostMethod` / `fromMethod` / `toMethod` 是**方法 id**
 *     （`<unitId>#<method>`），不是类 id
 *   · 粒度更细 —— 一个类里不同方法的数据体流向可以不同
 */
export interface MethodMount {
  /** 被挂载的单元 id */
  unitId: string;
  /** 挂载的域 */
  domain: MountDomain;
  /**
   * ★ 宿主方法 id（`<unitId>#<method>`）。
   *
   *   ★ 支撑层：**这个方法用到了它**。
   *   ★ 数据体：也可以是「这个方法的签名里出现了它」。
   */
  hostMethod?: string;
  /**
   * ★ 数据体：从谁流向谁（方法 id）。
   */
  fromMethod?: string;
  /** 数据体：流向谁（方法 id）。 */
  toMethod?: string;
  /** 挂载理由（给用户看的一句话） */
  via: string;
  /** 细分类别（`po` / `dto` / `vo` / `util` / `converter` …） */
  kind?: string;
}

/** 挂载构建参数。 */
export interface BuildMethodMountsOptions {
  /** 链路上的方法 id 集合 */
  methodIds: Set<string>;
  /** 方法 id → 方法所属单元 */
  unitOf: Map<string, string>;
  /** 全部代码单元 */
  units: CodeUnit[];
  /** 单元 id → 单元 */
  unitById: Map<string, CodeUnit>;
  /**
   * ★ 已经在链路上的**单元** id 集合。
   *
   *   ★ 用途：支撑层单元如果在链路上，它会作为**节点**出现
   *     （它是链路的一环）——
   *     这时再挂一个挂载点就是**重复**。
   *
   *   ★ 数据体**不受此限制** ——
   *     数据体永远只做挂载点，绝不展开成节点。
   */
  pathUnitIds?: Set<string>;
}

/**
 * ★★★ 构建方法级挂载点。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 三类挂载
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **签名数据体**（`via: '入参 …'` / `'返回 …'`）
 *      方法的 `params[].type` / `returns` 命中数据体单元。
 *
 *   ② **调用数据体**（`via: '方法体内引用 …'`）
 *      方法的 `calls[].receiver` 命中数据体单元。
 *      ★ 这是「转换器读写 PO/VO」的主要来源。
 *
 *   ③ **调用支撑层**（`via: '调用 …'`）
 *      方法的 `calls[].receiver` 命中支撑层单元。
 *      ★ 这是「`DateUtils.format(...)`」这类。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么数据体「不展开成方法节点」
 * ══════════════════════════════════════════════════════════════
 *
 *   PO/VO 是纯数据类 —— 它的方法全是 getter/setter（`@Data` 合成的）。
 *   展开它们 = 画布上多出几十个 `getXxx()` 节点，
 *   而用户想看的是 `list() → memberCounts() → selectMemberCounts()`。
 *
 *   ★ 所以数据体的**类**作为挂载点出现，**方法**不出现。
 */
export function buildMethodMounts(options: BuildMethodMountsOptions): MethodMount[] {
  // ★ v28：`pathUnitIds` 不再用于过滤 ——
  //   链路上已有的支撑层**也要**发挂载点（画布要靠它知道挂在哪个方法身上）。
  //   选项本身保留（调用方还在传），但这里不再解构。
  const { methodIds, unitOf, units, unitById } = options;

  // ── 数据体 / 支撑层 单元索引 ──
  const dataUnits = new Map<string, CodeUnit>();
  const supportUnits = new Map<string, CodeUnit>();
  for (const u of units) {
    if (u.role.category === 'data') {
      dataUnits.set(u.id, u);
    } else if (isCrossCut(u.role)) {
      // ★ 支撑层里**不占层**的那些（util / converter / config）——
      //   占层的（entry/function/foundation）不在这里，它们是链路节点。
      supportUnits.set(u.id, u);
    }
  }

  const mounts: MethodMount[] = [];
  const seen = new Set<string>();

  const push = (m: MethodMount): void => {
    const key = `${m.domain}|${m.unitId}|${m.hostMethod ?? ''}|${m.fromMethod ?? ''}|${
      m.toMethod ?? ''
    }`;
    if (seen.has(key)) return;
    seen.add(key);
    mounts.push(m);
  };

  for (const mid of methodIds) {
    const unitId = unitOf.get(mid);
    if (!unitId) continue;
    const unit = unitById.get(unitId);
    if (!unit) continue;

    const parsed = parseMethodId(mid);
    if (!parsed) continue;
    const sig = (unit.methods ?? []).find((m) => m.name === parsed.name);
    if (!sig) continue;

    // ══════════════════════════════════════════════════════════
    // ① 签名数据体（支持泛型包装如 Result<List<SectorIndexVO>> 与联合类型 list[VO] | None）
    // ══════════════════════════════════════════════════════════
    for (const p of sig.params ?? []) {
      for (const target of resolveAllByType(p.type, unit, dataUnits, unitById)) {
        push({
          unitId: target.id,
          domain: 'data',
          hostMethod: mid,
          fromMethod: mid,
          kind: target.kind,
          via: `入参 ${p.name}: ${p.type}`,
        });
      }
    }

    if (sig.returns) {
      for (const retTarget of resolveAllByType(sig.returns, unit, dataUnits, unitById)) {
        push({
          unitId: retTarget.id,
          domain: 'data',
          hostMethod: mid,
          toMethod: mid,
          kind: retTarget.kind,
          via: `返回 ${sig.returns}`,
        });
      }
    }

    // ══════════════════════════════════════════════════════════
    // ② ③ 方法体里的调用 —— 数据体 / 支撑层
    // ══════════════════════════════════════════════════════════
    for (const call of sig.calls ?? []) {
      // ★★★★ v28：**静态调用也要认** ★★★★
      //
      //   ★ 扫描器对静态调用（`AgentConversationConverter.toVOList()`）
      //     常常**不给 receiver** —— 只有 `raw` 里有类名。
      //     旧实现 `if (!receiver) continue` 直接跳过 ——
      //     于是「转换器」这种最典型的支撑层**没有挂载点**，
      //     画布上找不到宿主，只能当孤儿甩到最尾巴 ❌
      //
      //   ★ 兜底：从 `raw` 里把类名抠出来
      //     `AgentConversationConverter.toVOList` → `AgentConversationConverter`
      const receiver = call.receiver ?? receiverFromRaw(call.raw);
      if (!receiver) continue;

      // ── 支撑层 ──
      //
      //   ★ 分两种情况：
      //     ① 支撑层**在链路上** —— 它已经作为**节点**出现了，
      //        但**挂载点还是要给** ——
      //        因为画布需要知道「它挂在哪个方法身上」，
      //        才能把它横切排在链路下方、而不是当成链路的一环。
      //        ★ v28：不发挂载 → 画布找不到宿主
      //          → 只能当孤儿甩到画布最尾巴 ❌
      //     ② 支撑层**不在链路上** —— 它是「被这个方法用到的工具」，
      //        作为挂载点出现。
      const support = resolveByType(receiver, unit, supportUnits, unitById);
      if (support) {
        push({
          unitId: support.id,
          domain: 'support',
          hostMethod: mid,
          kind: support.kind,
          via: `调用 ${displayNameOf(support)}.${call.target}()`,
        });
        continue;
      }

      // ── 数据体 ──
      const data = resolveByType(receiver, unit, dataUnits, unitById);
      if (!data) continue;
      push({
        unitId: data.id,
        domain: 'data',
        hostMethod: mid,
        kind: data.kind,
        via: `方法体内引用 ${displayNameOf(data)}.${call.target}()`,
      });
    }
  }

  return mounts;
}

/**
 * ★★★★ v28：从 `raw` 调用串里抠出**接收者类型名**。
 *
 * ★ 场景：静态调用 —— 扫描器只给了 `raw`，没给 `receiver`。
 *
 *     `AgentConversationConverter.toVOList` → `AgentConversationConverter`
 *     `com.x.Foo.bar()`                   → `com.x.Foo`
 *     `foo.bar()`                         → `foo`（局部变量，后面解析不到就作废）
 *
 * ★ 只取**最后一段**之前的那部分 —— 也就是「类名」。
 */
function receiverFromRaw(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const dot = raw.indexOf('.');
  if (dot <= 0) return undefined;
  const head = raw.slice(0, dot).trim();
  if (!head) return undefined;
  // ★ 只保留像类型名的部分（不含空格、不含 `new` / `return` 之类）
  if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(head)) return undefined;
  return head;
}

/**
 * 拆解泛型/集合/联合类型表达式中的所有候选类型（如 `Result<List<SectorIndexVO>>`、`list[VO] | None`）。
 */
function resolveAllByType(
  typeName: string,
  fromUnit: CodeUnit,
  candidates: Map<string, CodeUnit>,
  unitById: Map<string, CodeUnit>,
): CodeUnit[] {
  if (!typeName) return [];
  const tokens = typeName
    .split(/[<>\[\],|&()\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const found: CodeUnit[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const target = resolveByType(token, fromUnit, candidates, unitById);
    if (target && !seen.has(target.id)) {
      seen.add(target.id);
      found.push(target);
    }
  }
  return found;
}

/**
 * ★ 按类型名找单元。
 *
 * ★ 顺序：先在候选集里按简单名找，再按全局简单名找。
 */
function resolveByType(
  typeName: string,
  fromUnit: CodeUnit,
  candidates: Map<string, CodeUnit>,
  unitById: Map<string, CodeUnit>,
): CodeUnit | undefined {
  if (!typeName) return undefined;
  // ★ 剥掉泛型：`PageResult<PoolVO>` → `PageResult`
  const raw = typeName.replace(/<.*$/, '').trim();
  const simple = raw.split('.').pop() ?? raw;
  if (!simple) return undefined;

  // ① 候选集里直接命中
  for (const u of candidates.values()) {
    if (u.fqn.split('.').pop() === simple) return u;
    if (u.id === simple) return u;
  }

  // ② 全局按简单名找，**但必须属于候选类别**
  //
  // ★ v28：旧实现只看「同一个工程」，不看类别 ——
  //   于是查支撑层时，`AgentConversationService`（功能层）也会被匹配上，
  //   画布上就出现「功能层被当成支撑层挂到链路下方」❌
  //
  //   ★ 正确判据：候选类别（support / data）必须对得上。
  for (const u of unitById.values()) {
    if (u.fqn.split('.').pop() !== simple) continue;
    if (!candidates.has(u.id)) continue; // ★ 类别对不上 → 跳过
    if (u.projectId === fromUnit.projectId) return u;
  }

  return undefined;
}

/** 单元显示名。 */
function displayNameOf(unit: CodeUnit): string {
  return unit.fqn.split('.').pop() ?? unit.fqn;
}

/**
 * ★★★ 判断一个方法是不是「纯访问器」（getter / setter）。
 *
 * ★ 用途：数据体单元如果只有访问器方法，它就不该有自己的方法节点。
 *
 * @param sig 方法签名
 */
export function isAccessorMethod(sig: MethodSig): boolean {
  return /^(get|set|is|has)[A-Z]/.test(sig.name);
}
