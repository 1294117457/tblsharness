import type { CodeUnit, Role } from '../ir/index.js';
import { foundationRole, isCorrectable, isUnresolved, role } from '../ir/index.js';
import type { Link } from '../ir/link.js';
import { DEFAULT_PROFILE_CONTEXT } from './profiles/index.js';
import type { ProfileContext } from './profiles/types.js';
import { externalKindsOf } from './touches.js';

/**
 * ★★★ Step 4：图结构驱动的强依赖角色修正（不动点迭代，无命名猜测）。
 *
 * 只沿强边（字段/构造/参数注入、Depends、实际调用、继承、会话作用域）传播与纠正；
 * 彻底忽略弱 `import` 边与类名后缀猜测。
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
 * ★ 角色修正 —— 返回修正后的角色映射（UnitId → Role）。
 */
export function refineRoles(
  units: CodeUnit[],
  links: Link[],
  ctx: ProfileContext = DEFAULT_PROFILE_CONTEXT,
): Map<string, Role> {
  const unitById = new Map(units.map((u) => [u.id, u]));
  const refined = new Map<string, Role>();

  const strongIn = new Map<string, { from: string; note: string }[]>();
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

  const MAX_ROUNDS = 6;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const changed = refineRound(units, unitById, strongIn, strongOut, refined, ctx);
    if (!changed) break;
  }

  return refined;
}

function refineRound(
  units: CodeUnit[],
  unitById: Map<string, CodeUnit>,
  strongIn: Map<string, { from: string; note: string }[]>,
  strongOut: Map<string, { to: string; note: string }[]>,
  refined: Map<string, Role>,
  ctx: ProfileContext,
): boolean {
  let changed = false;

  const roleOf = (id: string): Role | undefined => {
    const u = unitById.get(id);
    if (!u) return undefined;
    return refined.get(id) ?? u.role;
  };

  for (const unit of units) {
    // ── 绝对保护人工与 Agent 覆盖 ──
    if (unit.role.roleSource === 'human' || unit.role.roleSource === 'agent') {
      continue;
    }

    // ── 事务控制边界锁（@Transactional / TransactionTemplate 等）→ 功能层 ──
    if (
      ctx.hasTransactionMarker(unit) &&
      unit.role.roleSource !== 'fact' &&
      !isArchitecturalContract(unit, ctx)
    ) {
      const txRole = role('function', 'structure');
      if (!sameRole(roleOf(unit.id)!, txRole)) {
        refined.set(unit.id, txRole);
        changed = true;
      }
      continue;
    }

    // ── 结构封装 / 编排锁（先于 isCorrectable，可纠偏 @Service 等 framework-hint）──
    const structural = structuralLock(unit, ctx);
    if (structural) {
      if (!sameRole(roleOf(unit.id)!, structural)) {
        refined.set(unit.id, structural);
        changed = true;
      }
      continue;
    }

    // ── 纯数据载体锁 ──
    if (isPureDataCarrier(unit)) {
      const target = role('data', unit.role.roleSource === 'fact' ? 'fact' : 'structure');
      if (!sameRole(roleOf(unit.id)!, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }

    // ── 仅修正可纠正来源（framework-hint / graph / guess / name）──
    if (!isCorrectable(roleOf(unit.id)!)) continue;

    const inEdges = strongIn.get(unit.id);

    // ── 规则 -2：无入向强边，但主动调用基础/业务单元 ──
    if (!inEdges?.length) {
      const outEdges = strongOut.get(unit.id);
      if (!outEdges?.length) continue;

      if (isNonBusinessStructure(unit)) continue;

      const calleeLayers = new Set<string>();
      for (const edge of outEdges) {
        const calleeRole = roleOf(edge.to);
        if (!calleeRole) continue;
        if (calleeRole.layer) calleeLayers.add(calleeRole.layer);
      }
      if (!calleeLayers.size) continue;

      if (isArchitecturalContract(unit, ctx)) {
        const target = foundationRole('storage', 'fact');
        if (!sameRole(roleOf(unit.id)!, target)) {
          refined.set(unit.id, target);
          changed = true;
        }
        continue;
      }

      if (unit.resourceUse?.direct && isResourceEncapsulator(unit)) {
        const target = foundationRole(unit.resourceUse.direct, 'structure');
        if (!sameRole(roleOf(unit.id)!, target)) {
          refined.set(unit.id, target);
          changed = true;
        }
        continue;
      }

      if (calleeLayers.has('foundation')) {
        const target = role('function', 'graph');
        if (!sameRole(roleOf(unit.id)!, target)) {
          refined.set(unit.id, target);
          changed = true;
        }
      }
      continue;
    }

    // ── 看调用者层级 ──
    const callerLayers = new Set<string>();
    for (const edge of inEdges) {
      const callerRole = roleOf(edge.from);
      if (!callerRole) continue;
      if (callerRole.layer) callerLayers.add(callerRole.layer);
    }
    if (!callerLayers.size) continue;

    if (isNonBusinessStructure(unit)) continue;

    // ── 规则 -1：架构契约锁 ──
    if (isArchitecturalContract(unit, ctx)) {
      const target = foundationRole('storage', 'fact');
      if (!sameRole(roleOf(unit.id)!, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }

    // ── 规则 0：资源封装者优先 ──
    if (unit.resourceUse?.direct && isResourceEncapsulator(unit)) {
      const target = foundationRole(unit.resourceUse.direct, 'structure');
      if (!sameRole(roleOf(unit.id)!, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }

    // ── 规则 1：被入口层调用 → 功能层 ──
    if (callerLayers.has('entry')) {
      const target = role('function', 'graph');
      if (!sameRole(roleOf(unit.id)!, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }

    // ── 规则 2：被功能层调用 → 自身封装存储归基础层，否则功能层 ──
    if (callerLayers.has('function')) {
      const touchesStorage = touchesStorageOf(unit, ctx);
      const target = touchesStorage
        ? foundationRole('storage', 'graph')
        : role('function', 'graph');
      if (!sameRole(roleOf(unit.id)!, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }

    // ── 规则 3：被基础层调用且自身确实为数据载体 → 数据体 ──
    if (callerLayers.has('foundation')) {
      if (!isDataCarrierKind(unit)) continue;
      const target = role('data', 'graph');
      if (!sameRole(roleOf(unit.id)!, target)) {
        refined.set(unit.id, target);
        changed = true;
      }
      continue;
    }
  }

  return changed;
}

function isDataCarrierKind(unit: CodeUnit): boolean {
  if (unit.role.category === 'data') return true;
  if (unit.signals?.hasOnlyFieldsAndAccessors) return true;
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

function isPureDataCarrier(unit: CodeUnit): boolean {
  if (unit.signals?.hasOnlyFieldsAndAccessors) return true;
  const realMethods = (unit.methods ?? []).filter((m) => !m.annotations?.includes('inherited'));
  if (realMethods.some((m) => !m.signals?.isTrivialAccessor)) return false;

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

/** 异常 / 常量枚举 / 纯数据载体：被上层引用也不变成功能层。 */
function isNonBusinessStructure(unit: CodeUnit): boolean {
  return Boolean(
    unit.signals?.isException ||
      unit.signals?.isConstantOrEnum ||
      unit.signals?.hasOnlyFieldsAndAccessors,
  );
}

function superTypesOf(unit: CodeUnit): string[] {
  const out = new Set<string>(unit.signals?.superTypes ?? []);
  for (const r of unit.refs ?? []) {
    if (r.note !== '继承' || !r.target) continue;
    const bare = r.target.replace(/<.*$/, '').split('.').pop()?.trim();
    if (bare) out.add(bare);
  }
  return [...out];
}

function structuralLock(unit: CodeUnit, ctx: ProfileContext): Role | undefined {
  if (unit.role.roleSource === 'human' || unit.role.roleSource === 'agent') {
    return undefined;
  }
  if (ctx.hasTransactionMarker(unit)) {
    return undefined;
  }
  if (isArchitecturalContract(unit, ctx)) {
    return undefined;
  }

  const touches = unit.touches;
  if (!touches) return undefined;

  const kinds = externalKindsOf(touches);

  // 方向 A：只触达 1 类外部资源 + 不触达其它业务单元 + 直接发出命令 → 基础层（structure，可推翻 framework-hint）
  if (!touches.domain && kinds.length === 1) {
    const kind = kinds[0]!;
    if (unit.resourceUse?.direct === kind && unit.role.roleSource !== 'fact') {
      return foundationRole(kind, 'structure');
    }
  }

  // 方向 B：当前在基础层（非硬事实）却编排其它业务单元 → 功能层
  if (unit.role.layer === 'foundation' && touches.domain && unit.role.roleSource !== 'fact') {
    return role('function', 'graph');
  }

  return undefined;
}

function isArchitecturalContract(unit: CodeUnit, ctx: ProfileContext): boolean {
  if (unit.kind === 'repository') return true;
  if (
    unit.role.layer === 'foundation' &&
    unit.role.foundationKind === 'storage' &&
    unit.role.roleSource === 'fact'
  ) {
    return true;
  }
  const supers = superTypesOf(unit);
  return Boolean(supers.length && ctx.storageContract(supers));
}

function isResourceEncapsulator(unit: CodeUnit): boolean {
  const methods = unit.methods ?? [];
  if (!methods.length) return false;

  const RESOURCE_CMD =
    /\b(get|set|setnx|setex|delete|exists|expire|ttl|mget|hget|hset|hgetall|sadd|srem|zadd|zrange|incr|decr|pipeline|eval|execute|executemany|select|insert|update|send|publish|produce|ack|nack|consume|subscribe)\b/i;

  let hits = 0;
  for (const m of methods) {
    if (RESOURCE_CMD.test(m.name)) hits++;
  }
  if (hits / methods.length >= 0.5) return true;
  if (methods.length === 1 && RESOURCE_CMD.test(methods[0]!.name)) return true;
  return false;
}

function touchesStorageOf(unit: CodeUnit, ctx: ProfileContext): boolean {
  if ((unit.tables?.length ?? 0) > 0 && unit.role.category !== 'data') return true;
  if (isArchitecturalContract(unit, ctx)) return true;
  if (isStorageEncapsulator(unit)) return true;
  return false;
}

function isStorageEncapsulator(unit: CodeUnit): boolean {
  const methods = unit.methods ?? [];
  if (!methods.length) return false;

  const STORAGE_CMD =
    /^(select|insert|update|delete|upsert|truncate|save|remove|persist|merge|flush)\w*$/i;

  let hits = 0;
  for (const m of methods) {
    if (STORAGE_CMD.test(m.name)) hits++;
  }
  return hits / methods.length >= 0.5;
}

/**
 * ★ 应用角色修正 —— 就地改写 units。
 *
 * @returns 被修正的单元数量
 */
export function applyRoleRefinement(
  units: CodeUnit[],
  links: Link[],
  ctx: ProfileContext = DEFAULT_PROFILE_CONTEXT,
): number {
  const refined = refineRoles(units, links, ctx);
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

function sameRole(a: Role, b: Role): boolean {
  return (
    a.category === b.category &&
    a.layer === b.layer &&
    a.foundationKind === b.foundationKind &&
    a.supportKind === b.supportKind &&
    a.roleSource === b.roleSource
  );
}

/**
 * ★ 导出置信度映射 —— 供 UI / Agent / 质量评估使用。
 */
export function roleConfidence(r: Role): number {
  switch (r.roleSource) {
    case 'human':
      return 1;
    case 'fact':
      return 1;
    case 'agent':
      return 0.9;
    case 'structure':
      return 0.9;
    case 'graph':
      return 0.7;
    case 'framework-hint':
      return 0.55;
    case 'name':
      return 0.4;
    case 'guess':
      return 0.2;
    default:
      return r.supportKind === 'unknown' ? 0.3 : 0.5;
  }
}

/** 判定一个角色是否「待定」—— 等着被 refineRoles 定层。 */
export { isUnresolved };
