import type { CodeUnit, FoundationKind, Touches } from '../ir/index.js';
import { classifyResourceType } from './resources.js';
import { DEFAULT_PROFILE_CONTEXT } from './profiles/index.js';
import type { ProfileContext } from './profiles/types.js';

/**
 * ★★★ v10：触达画像 —— 「这个单元碰了哪些种类的外部资源」。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么这是分层判据的核心
 * ══════════════════════════════════════════════════════════════
 *
 *   分层的本质是「**编排 vs 封装 vs 纯计算**」：
 *
 *     ┌──────────────────────────────────────────────────────┐
 *     │ 编排（功能层）                                        │
 *     │   同时碰 ≥2 类东西，**或**碰其它业务单元（domain=true） │
 *     ├──────────────────────────────────────────────────────┤
 *     │ 封装（基础层）                                        │
 *     │   只碰 1 类外部资源（storage / cache / mq / remote）    │
 *     ├──────────────────────────────────────────────────────┤
 *     │ 纯计算（支撑层）                                      │
 *     │   一类都不碰（none=true）                              │
 *     └──────────────────────────────────────────────────────┘
 *
 * ══════════════════════════════════════════════════════════════
 * ★★ 为什么不能用注解
 * ══════════════════════════════════════════════════════════════
 *
 *   `@Service` 是**框架注解**（Spring 托管这个 bean），
 *   不是**分层注解**（它在哪一层）。
 *
 *   实证（demo-workspace）：
 *     LoginRateLimiter  @Service + 只碰 Redis  → 基础层·缓存 ❌（注解判成功能层）
 *     NewsService       @Service + 碰存储+领域  → 功能层     ✅
 *
 *   ★ 所以 `@Service` 只能当「初判」，最终由 `touches` 定夺。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ 关键：判据必须**不依赖 role**
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ `touches` 在 `refineRoles` **之前**计算 ——
 *     因为角色修正要用 `touches` 来纠正「注解与结构矛盾」的判定。
 *
 *   ★ 所以它**不能**依赖 `dep.role.layer`（那时还没定层），
 *     也不能依赖 `role.supportKind`（那是名字判的，会循环）。
 *
 *   ★ 全部判据都来自**语法 / 类型**事实：
 *     storage ← kind='repository'（@Mapper 注解）
 *              ← extends BaseMapper（继承事实）
 *              ← 声明了表（@TableName / XML）
 *              ← 依赖解析到的单元自己也是仓储
 *     cache/mq/remote ← 依赖类型命中框架类型表
 *     domain ← 依赖解析到的单元是**非仓储**的项目内单元
 *     none   ← 上面全否
 */

/** 资源种类 → touches 字段名。 */
const KIND_FIELD: Record<FoundationKind, 'storage' | 'cache' | 'mq' | 'remote'> = {
  storage: 'storage',
  cache: 'cache',
  mq: 'mq',
  remote: 'remote',
  sdk: 'remote',
};

/**
 * ★★★ 计算一个单元的触达画像。
 *
 * @param unit  目标单元
 * @param index 类型名 → 单元 的索引（跨工程）
 */
export function computeTouches(
  unit: CodeUnit,
  index: TypeIndex,
  ctx: ProfileContext = DEFAULT_PROFILE_CONTEXT,
): Touches | undefined {
  const touches: Touches = {};
  const evidence: string[] = [];

  // ══════════════════════════════════════════════════════════
  // ① 存储 —— 最强的语法级事实
  // ══════════════════════════════════════════════════════════
  if (unit.kind === 'repository') {
    touches.storage = true;
    evidence.push('仓储契约（@Mapper / @Repository）→ 访问存储');
  }
  if ((unit.tables?.length ?? 0) > 0 && unit.role.category !== 'data') {
    touches.storage = true;
    evidence.push(`声明了表 ${unit.tables!.map((t) => t.key).join(', ')} → 访问存储`);
  }
  if (extendsStorageContract(unit, ctx)) {
    touches.storage = true;
    evidence.push('继承存储契约（ProfileContext.storageContract）→ 访问存储');
  }

  // ══════════════════════════════════════════════════════════
  // ② 外部资源 —— 从**依赖类型**与规则包判定
  // ══════════════════════════════════════════════════════════
  for (const dep of unit.deps ?? []) {
    const kind = ctx.resourceKind(dep.typeName) ?? classifyResourceType(dep.typeName);
    if (kind) {
      const field = KIND_FIELD[kind];
      if (touches[field] !== true) {
        touches[field] = true;
        evidence.push(`依赖 ${dep.typeName} → ${kind}`);
      }
      continue;
    }

    const target = resolveByType(dep.typeName, unit.projectId, index);
    if (!target) continue;

    if (isStorageLike(target, ctx)) {
      if (touches.storage !== true) {
        touches.storage = true;
        evidence.push(`依赖仓储 ${dep.typeName} → 访问存储`);
      }
      continue;
    }

    if (touches.domain !== true) {
      touches.domain = true;
      evidence.push(`依赖业务单元 ${dep.typeName} → 领域依赖`);
    }
  }

  // 直接外部资源操作与持有补充
  if (unit.resourceUse?.direct && touches[KIND_FIELD[unit.resourceUse.direct]] !== true) {
    const k = unit.resourceUse.direct;
    touches[KIND_FIELD[k]] = true;
    evidence.push(`直接操作 ${k} 资源`);
  }
  if (unit.resourceUse?.held && touches[KIND_FIELD[unit.resourceUse.held]] !== true) {
    touches[KIND_FIELD[unit.resourceUse.held]] = true;
    evidence.push(`持有 ${unit.resourceUse.held} 资源`);
  }

  // 非数据单元若显式导入了外部 IO 库，补入对应外部触达维度
  if (unit.role.category !== 'data') {
    for (const imp of unit.signals?.imports ?? []) {
      const k = ctx.ioLibraryKind(imp);
      if (!k) continue;
      const field = KIND_FIELD[k];
      if (touches[field] !== true) {
        touches[field] = true;
        evidence.push(`导入 IO 库 ${imp} → ${k}`);
      }
    }
  }

  // ══════════════════════════════════════════════════════════
  // ③ 纯计算 —— 一类都不碰
  // ══════════════════════════════════════════════════════════
  const hasExternal = touches.storage || touches.cache || touches.mq || touches.remote;
  if (!hasExternal && !touches.domain) {
    const methods = unit.methods ?? [];
    if (methods.length > 0) {
      touches.none = true;
      evidence.push(`零外部依赖（${methods.length} 个方法）→ 纯计算`);
    }
  }

  if (!Object.keys(touches).length) return undefined;
  if (evidence.length) touches.evidence = evidence;
  return touches;
}

/**
 * ★ 继承存储契约 —— 通过 ProfileContext.storageContract 查询框架存储基类。
 */
function extendsStorageContract(
  unit: CodeUnit,
  ctx: ProfileContext = DEFAULT_PROFILE_CONTEXT,
): boolean {
  const superTypes = [
    ...(unit.signals?.superTypes ?? []),
    ...(unit.refs ?? [])
      .filter((r) => r.note === '继承')
      .map((r) => (r.target ?? '').replace(/<.*$/, '').split('.').pop()?.trim() ?? ''),
  ].filter(Boolean);
  if (!superTypes.length) return false;
  return Boolean(ctx.storageContract(superTypes));
}

/**
 * ★ 这个单元是不是「存储性的」—— 它访问数据库。
 */
export function isStorageLike(
  unit: CodeUnit,
  ctx: ProfileContext = DEFAULT_PROFILE_CONTEXT,
): boolean {
  if (unit.role.category === 'data') return false;
  if (unit.kind === 'repository') return true;
  if (
    unit.role.layer === 'foundation' &&
    unit.role.foundationKind === 'storage' &&
    unit.role.roleSource === 'fact'
  ) {
    return true;
  }
  if (extendsStorageContract(unit, ctx)) return true;
  if ((unit.tables?.length ?? 0) > 0) return true;
  return false;
}

// ══════════════════════════════════════════════════════════
// 类型索引
// ══════════════════════════════════════════════════════════

/** 类型名 → 候选单元。 */
export interface TypeIndex {
  byName: Map<string, CodeUnit[]>;
}

/**
 * ★ 类型名 → 单元 的索引。
 *
 * ★ 为什么要它：
 *   `deps` 里只有**类型名**（`NoticeMapper`），
 *   要判断「这个依赖是不是存储 / 是不是业务单元」，
 *   得反查同工程里有没有这个类型。
 *
 *   ★ 用 `symbol`（单元里定义的类名）+ fqn 末段做键 ——
 *     两者覆盖了「类名」和「Python 模块名」两种形态。
 */
export function buildTypeIndex(units: CodeUnit[]): TypeIndex {
  const byName = new Map<string, CodeUnit[]>();
  for (const u of units) {
    const names = new Set<string>();
    if (u.symbol) names.add(u.symbol);
    const simple = u.fqn.split('.').pop();
    if (simple) names.add(simple);
    for (const n of names) {
      if (!n) continue;
      const arr = byName.get(n) ?? [];
      arr.push(u);
      byName.set(n, arr);
    }
  }
  return { byName };
}

/**
 * ★ 按类型名解析单元 —— 同工程优先。
 */
function resolveByType(
  typeName: string,
  projectId: string,
  index: TypeIndex,
): CodeUnit | undefined {
  const candidates = index.byName.get(typeName);
  if (!candidates?.length) return undefined;
  // ★ 同工程优先 —— 避免跨工程的同名类串味
  return (
    candidates.find((c) => c.projectId === projectId) ??
    candidates.find((c) => c.kind !== 'interface') ??
    candidates[0]
  );
}

/**
 * ★★★ 触达画像的**快捷判定** —— 「这个单元碰了几类外部资源」。
 */
export function externalKindsOf(touches: Touches | undefined): FoundationKind[] {
  if (!touches) return [];
  const out: FoundationKind[] = [];
  if (touches.storage) out.push('storage');
  if (touches.cache) out.push('cache');
  if (touches.mq) out.push('mq');
  if (touches.remote) out.push('remote');
  return out;
}

/**
 * ★★★ 触达画像的**快捷判定** —— 「这个单元是编排者吗」。
 *
 * ★ 判据：碰了其它业务单元，或碰了 ≥2 类外部资源。
 */
export function isOrchestrator(touches: Touches | undefined): boolean {
  if (!touches) return false;
  if (touches.domain) return true;
  return externalKindsOf(touches).length >= 2;
}

/**
 * ★★★ 触达画像的**快捷判定** —— 「这个单元是资源封装者吗」。
 *
 * ★ 判据：只碰 1 类外部资源，且不碰业务单元。
 */
export function isResourceEncapsulatorByTouches(
  touches: Touches | undefined,
): FoundationKind | undefined {
  if (!touches) return undefined;
  if (touches.domain) return undefined;
  const kinds = externalKindsOf(touches);
  if (kinds.length !== 1) return undefined;
  return kinds[0];
}
