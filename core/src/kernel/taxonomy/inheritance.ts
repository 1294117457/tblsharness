import type { CodeUnit, Role } from '../ir/index.js';
import { canReplaceRole } from '../ir/index.js';
import type { Link } from '../ir/link.js';
import type { ProfileContext } from './profiles/types.js';

/**
 * ★★★ Step 5：同工程继承与接口契约层级传递。
 *
 * 将工程内部明确的父类/接口分层传递到尚未定层（或仅有弱图猜想）的子类实现上，
 * 同时屏蔽外部第三方与存储契约基类（`ctx.storageContract` 已经在 Step 2 处理）。
 */
export function propagateInheritanceRoles(
  units: CodeUnit[],
  links: Link[],
  ctx: ProfileContext,
): Map<string, Role> {
  const result = new Map<string, Role>();
  const unitById = new Map(units.map((u) => [u.id, u]));

  // 按工程分区构建符号查找索引，避免跨工程同名类串台
  const unitsByProjectAndName = new Map<string, CodeUnit[]>();
  const addIndex = (u: CodeUnit, key: string | undefined) => {
    if (!key) return;
    const norm = key.trim();
    if (!norm) return;
    const mapKey = `${u.projectId}::${norm}`;
    const list = unitsByProjectAndName.get(mapKey) ?? [];
    if (!list.includes(u)) list.push(u);
    unitsByProjectAndName.set(mapKey, list);
  };

  for (const u of units) {
    const simple = u.fqn.split('.').pop();
    addIndex(u, u.fqn);
    addIndex(u, simple);
    addIndex(u, u.symbol);
  }

  const resolveParentUnits = (child: CodeUnit): CodeUnit[] => {
    const parents: CodeUnit[] = [];
    const seen = new Set<string>();
    const addParent = (p: CodeUnit | undefined) => {
      if (!p || p.id === child.id || seen.has(p.id)) return;
      seen.add(p.id);
      parents.push(p);
    };

    // 1. 显式 signals.superTypes + refs(note='继承')
    const superNames = new Set<string>(child.signals?.superTypes ?? []);
    for (const r of child.refs ?? []) {
      if (r.note === '继承' && r.target) {
        const bare = r.target.replace(/<.*$/, '').split('.').pop()?.trim();
        if (bare) superNames.add(bare);
      }
    }

    // 剔除框架存储契约（已由 Step 2 归位）
    const nonContractNames = [...superNames].filter((n) => !ctx.storageContract([n]));
    for (const sup of nonContractNames) {
      const hits = unitsByProjectAndName.get(`${child.projectId}::${sup}`) ?? [];
      if (hits.length === 1) addParent(hits[0]);
    }

    // 2. links 中的继承/实现边（子 → 父）
    for (const l of links) {
      if (l.kind !== 'code' || l.from !== child.id) continue;
      if (l.note !== '继承' && l.note !== '实现') continue;
      const target = unitById.get(l.to);
      if (target && target.projectId === child.projectId) {
        addParent(target);
      }
    }

    return parents;
  };

  const parentCache = new Map<string, CodeUnit[]>();
  for (const u of units) {
    parentCache.set(u.id, resolveParentUnits(u));
  }

  const roleOf = (id: string): Role => result.get(id) ?? unitById.get(id)!.role;

  // 多趟不动点迭代，支持 A extends B extends Base
  const MAX_ROUNDS = 4;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let changed = false;
    for (const child of units) {
      const curRole = roleOf(child.id);
      if (
        curRole.roleSource === 'human' ||
        curRole.roleSource === 'agent' ||
        curRole.roleSource === 'fact' ||
        curRole.roleSource === 'structure'
      ) {
        continue;
      }

      const parents = parentCache.get(child.id) ?? [];
      for (const p of parents) {
        const pRole = roleOf(p.id);
        // 父类自身尚未确定或仅凭命名 → 不传递
        if (!pRole.layer && pRole.category !== 'data') continue;
        if (pRole.category === 'unclassified') continue;
        if (pRole.roleSource === 'guess' || pRole.roleSource === 'name') continue;

        if (!canReplaceRole(curRole, 'graph')) continue;

        const inherited: Role = {
          category: pRole.category,
          layer: pRole.layer,
          foundationKind: pRole.foundationKind,
          supportKind: pRole.supportKind,
          roleSource: 'graph',
        };
        if (
          inherited.category !== curRole.category ||
          inherited.layer !== curRole.layer ||
          inherited.foundationKind !== curRole.foundationKind ||
          inherited.supportKind !== curRole.supportKind
        ) {
          result.set(child.id, inherited);
          changed = true;
          break;
        }
      }
    }
    if (!changed) break;
  }

  return result;
}

/**
 * 将继承传递推导出的角色就地写回 units。
 */
export function applyInheritanceRoles(
  units: CodeUnit[],
  links: Link[],
  ctx: ProfileContext,
): number {
  const propagated = propagateInheritanceRoles(units, links, ctx);
  let count = 0;
  for (const unit of units) {
    const next = propagated.get(unit.id);
    if (!next) continue;
    unit.role = next;
    count++;
  }
  return count;
}
