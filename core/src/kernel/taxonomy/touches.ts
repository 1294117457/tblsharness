import type { CodeUnit, FoundationKind, Touches } from '../ir/index.js';
import { classifyResourceType } from './resources.js';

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
export function computeTouches(unit: CodeUnit, index: TypeIndex): Touches | undefined {
  const touches: Touches = {};
  const evidence: string[] = [];

  // ══════════════════════════════════════════════════════════
  // ① 存储 —— 最强的语法级事实
  // ══════════════════════════════════════════════════════════
  if (unit.kind === 'repository') {
    touches.storage = true;
    evidence.push('仓储契约（@Mapper / @Repository）→ 访问存储');
  }
  if ((unit.tables?.length ?? 0) > 0) {
    touches.storage = true;
    evidence.push(`声明了表 ${unit.tables!.map((t) => t.key).join(', ')} → 访问存储`);
  }
  if (extendsStorageContract(unit)) {
    touches.storage = true;
    evidence.push('继承 BaseMapper / BaseRepository → 访问存储');
  }

  // ══════════════════════════════════════════════════════════
  // ② 外部资源 —— 从**依赖类型**判定
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 只看 `deps`（注入 / 持有），不看 `refs`（import）。
  //   import 一切都不能说明「碰了什么资源」——
  //   装配点文件 import 一切。
  for (const dep of unit.deps ?? []) {
    // ── 框架类型（RedisTemplate / KafkaTemplate …）──
    const kind = classifyResourceType(dep.typeName);
    if (kind) {
      const field = KIND_FIELD[kind];
      if (touches[field] !== true) {
        touches[field] = true;
        evidence.push(`依赖 ${dep.typeName} → ${kind}`);
      }
      continue;
    }

    // ── 项目内类型 → 解析到单元，看它是什么 ──
    const target = resolveByType(dep.typeName, unit.projectId, index);
    if (!target) continue;

    if (isStorageLike(target)) {
      if (touches.storage !== true) {
        touches.storage = true;
        evidence.push(`依赖仓储 ${dep.typeName} → 访问存储`);
      }
      continue;
    }

    // ── 非仓储的项目内单元 → 领域依赖 ──
    //   ★ 排除「纯数据载体」—— deps 抽取时已经排除了 PO/DTO 等。
    if (touches.domain !== true) {
      touches.domain = true;
      evidence.push(`依赖业务单元 ${dep.typeName} → 领域依赖`);
    }
  }

  // ★ 补充：`resourceUse.held` 也是类型级判据
  if (unit.resourceUse?.held && touches[KIND_FIELD[unit.resourceUse.held]] !== true) {
    touches[KIND_FIELD[unit.resourceUse.held]] = true;
    evidence.push(`持有 ${unit.resourceUse.held} 资源`);
  }

  // ══════════════════════════════════════════════════════════
  // ③ 纯计算 —— 一类都不碰
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 要**所有**外部资源类别都不碰，才算 none。
  //   ★ 但注意：只有**有方法**的单元才谈得上「纯计算」——
  //   一个空接口（只有方法签名）不该被判成工具。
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
 * ★ 继承存储契约 —— `extends BaseMapper<X>` / `extends BaseRepository<X>`。
 *
 * ★ 这是**语法级事实**，比 `*Mapper` 名字可靠得多。
 *   大量项目写 `public interface UserDao extends BaseMapper<UserPO> {}`
 *   连 `@Mapper` 注解都没有 —— 只有继承能识别它。
 */
function extendsStorageContract(unit: CodeUnit): boolean {
  for (const ref of unit.refs ?? []) {
    if (ref.note !== '继承') continue;
    const target = ref.target ?? '';
    if (/BaseMapper|BaseRepository|BaseDao|CrudRepository|JpaRepository/i.test(target)) {
      return true;
    }
  }
  return false;
}

/**
 * ★ 这个单元是不是「存储性的」—— 它访问数据库。
 *
 * ★ 判据全是语法事实（不依赖 role，避免循环依赖）：
 *   ① kind='repository'（@Mapper / @Repository 注解）
 *   ② 继承 BaseMapper / BaseRepository
 *   ③ 声明了表
 */
export function isStorageLike(unit: CodeUnit): boolean {
  if (unit.kind === 'repository') return true;
  if (extendsStorageContract(unit)) return true;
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
