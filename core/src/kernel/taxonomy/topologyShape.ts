import type { CodeUnit } from '../ir/index.js';
import { isUnresolved, role, supportRole, unknownRole } from '../ir/index.js';
import type { Link } from '../ir/link.js';
import type { ProfileContext } from './profiles/types.js';

const WEAK_NOTES = new Set(['import', 'weak', '']);

/**
 * ★★★ Step 6：全局图拓扑形状约束（高扇入零出边下沉 / 零入边无路线校验）。
 *
 * 说明：
 *   1. 高扇入零出边纯叶节点（仅对仍处于 `unknown` 未决状态、无 IO / 事务 / 数据特征的节点生效）：
 *      若 `inDegree >= 3` 且 `outDegree === 0`，极大概率是被广泛复用的纯公共工具模块 → `support/util`（graph）。
 *   2. 隐式入口复核：命中框架隐式入口（如定时任务/事件监听/MQ消费/Filter/CLI Runner）但尚未落入口层的单元 → 补正为 `entry`。
 *   3. 零入边伪入口复核：若某单元被弱规则推成 `entry`，但既无 routes、无方法入口注解、非进程入口、也非隐式入口 → 撤回为未决等待处理。
 */
export function applyTopologyShapeRules(
  units: CodeUnit[],
  links: Link[],
  ctx: ProfileContext,
): number {
  const inCount = new Map<string, number>();
  const outCount = new Map<string, number>();

  for (const l of links) {
    if (l.kind !== 'code') continue;
    const note = l.note ?? '';
    if (WEAK_NOTES.has(note)) continue;
    outCount.set(l.from, (outCount.get(l.from) ?? 0) + 1);
    inCount.set(l.to, (inCount.get(l.to) ?? 0) + 1);
  }

  const verifiedEntryNames = new Set<string>();
  for (const u of units) {
    if (
      u.role.layer === 'entry' &&
      (u.role.roleSource === 'fact' || u.role.roleSource === 'structure')
    ) {
      const simple = u.fqn.split('.').pop();
      if (simple) verifiedEntryNames.add(simple);
      verifiedEntryNames.add(u.fqn);
      if (u.symbol) verifiedEntryNames.add(u.symbol);
    }
  }

  let changed = 0;

  for (const unit of units) {
    if (unit.role.roleSource === 'human' || unit.role.roleSource === 'agent') {
      continue;
    }

    // 1. 隐式框架入口补充（不受 zero-in 限制）
    if (
      ctx.isImplicitEntry(unit) &&
      !ctx.isOutboundContract(unit) &&
      unit.role.layer !== 'entry' &&
      unit.role.roleSource !== 'fact'
    ) {
      unit.role = role('entry', 'fact');
      changed++;
      continue;
    }

    // 2. 伪入口复核（非硬事实 / 非隐式 / 无路由 / 无 main / 且非继承自已确认入口父类）
    const inheritedVerifiedEntry = (unit.signals?.superTypes ?? []).some((s) =>
      verifiedEntryNames.has(s),
    );
    if (
      unit.role.layer === 'entry' &&
      unit.role.roleSource !== 'fact' &&
      unit.role.roleSource !== 'structure' &&
      !inheritedVerifiedEntry &&
      !ctx.isImplicitEntry(unit) &&
      !(unit.routes?.length) &&
      !unit.signals?.hasProcessEntry &&
      !(unit.methods ?? []).some((m) =>
        (m.annotations ?? []).some((a) => ctx.methodAnnotationRule(a)?.layer === 'entry'),
      )
    ) {
      unit.role = unknownRole();
      changed++;
      continue;
    }

    // 3. 高扇入零出边下沉：仅在单元尚未判定且零外部 IO / 零事务 / 非数据时提升为公共支撑工具
    if (!isUnresolved(unit.role)) continue;

    const fanIn = inCount.get(unit.id) ?? 0;
    const fanOut = outCount.get(unit.id) ?? 0;
    const hasIo =
      Boolean(unit.resourceUse?.direct) ||
      Boolean(unit.resourceUse?.held) ||
      Boolean(unit.tables?.length) ||
      Boolean(unit.touches?.storage || unit.touches?.cache || unit.touches?.mq || unit.touches?.remote);

    if (
      fanIn >= 3 &&
      fanOut === 0 &&
      !hasIo &&
      !ctx.hasTransactionMarker(unit) &&
      !ctx.isDataMarker(unit) &&
      !unit.signals?.hasOnlyFieldsAndAccessors
    ) {
      unit.role = supportRole('util', 'graph');
      changed++;
    }
  }

  return changed;
}
