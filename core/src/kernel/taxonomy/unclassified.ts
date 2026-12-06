import type { CodeUnit, Role } from '../ir/index.js';
import { isUnclassified, unclassifiedRole } from '../ir/index.js';

/**
 * ★★★ v25：**未分类结算** —— 把「判不出」的单元归入未分类。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要这一步
 * ══════════════════════════════════════════════════════════════
 *
 *   用户原话：
 *     「如果有存在可能分类不准的，不应该随意分类，
 *       而是增加一个未分类目录，专门收纳分类规则无法分类的对象或者类等、
 *       后续让 agent 来分类划分而不是乱分类，宁缺毋滥」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判定过程（三段式）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 扫描期     —— `unknownRole()` = `support/unknown`
 *                    「什么线索都没有，等着定层」
 *
 *   ② 修正期     —— `refineRoles` 用「谁调用我 / 我调用谁」定层
 *                    「有拓扑证据 → 有层」
 *
 *   ③ 汇总期     —— `applyMethodClassification` 用方法投票校正类级
 *                    「方法有结论 → 类有结论」
 *
 *   ★ 三段都跑完还是没结论 → **真的判不出来** → 未分类。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 核心原则：宁缺毋滥
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 为什么「猜一个错的」比「不判」更糟：
 *     错的分类会**沉淀进事实层** ——
 *     出现在链路上、出现在画布上、出现在 Agent 的上下文里，
 *     影响下游每一个判断，而且**没人知道它是错的**。
 *
 *     不判 → 进「未分类」目录 → Agent 结合工程设计 + 人类意图二次规划。
 *
 * ★ 所以这一步是**保守**的 —— 只把「确实没有结论」的挑出来，
 *   绝不把有结论的改成未分类。
 */

/**
 * ★ 判断一个单元「是不是还没有结论」。
 *
 * ★ 三种形态都算「没结论」：
 *   ① `support/unknown` —— 扫描期的「待定」
 *   ② `component` 但没有 layer —— 理论上不该出现（占层的单元必须有层）
 *   ③ `unclassified` —— 已经结算过了（幂等，不重复计数）
 */
function hasNoConclusion(unit: CodeUnit): boolean {
  const r = unit.role;
  if (isUnclassified(r)) return false; // 已结算
  if (r.category === 'support' && r.supportKind === 'unknown') return true;
  if (r.category === 'component' && !r.layer) return true;
  return false;
}

/**
 * ★★★ 把「判不出」的单元归入未分类。
 *
 * ★ 为什么放在**最后**（方法级分类之后）：
 *   判定有三条路径（扫描 → 修正 → 方法汇总），
 *   任何一条给出结论都算数。
 *   只有三条都空白的，才是真的判不出。
 *
 * @param units 全部代码单元（就地修改）
 * @returns 被归入未分类的单元数量
 */
export function settleUnclassified(units: CodeUnit[]): number {
  let count = 0;

  for (const unit of units) {
    if (!hasNoConclusion(unit)) continue;

    // ★ 保留原有来源标记 —— 让下游知道「这有多可靠」
    //   （'guess' = 真的是猜不出来；'name' = 有名字线索但证据不足）
    const target: Role = unclassifiedRole(unit.role.roleSource ?? 'guess');
    unit.role = target;
    count++;
  }

  return count;
}
