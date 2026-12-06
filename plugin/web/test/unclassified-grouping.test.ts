import { describe, expect, it } from 'vitest';
import { buildProjectTree } from '../src/components/projectTree';
import { roleClass, roleLabel } from '../src/components/chainModel';
import type { CodeUnit } from '../src/api/types';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v25：**未分类目录** —— 回归测试
 * ══════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 要实现的原则（用户原话）
 * ══════════════════════════════════════════════════════════════
 *
 *   「如果有存在可能分类不准的，不应该随意分类，
 *     而是增加一个未分类目录，专门收纳分类规则无法分类的对象或者类等、
 *     后续让 agent 来分类划分而不是乱分类，宁缺毋滥」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 拆成三件事
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 内核把「判不出」的单元标成 `category: 'unclassified'`
 *      （`taxonomy/unclassified.ts` 的 `settleUnclassified`）
 *
 *   ② 树上有一个**独立目录** —— 既不属于入口/功能/基础，
 *      也不属于支撑层，更不属于数据体
 *
 *   ③ 它的显示名是**明确的「未分类」**，不是含糊的「待定」
 *      ——「待定」暗示「还在判」，「未分类」才是「判完了，不知道」
 */

/** 一个未分类单元 —— 规则判不出层归属。 */
function unclassifiedUnit(
  className: string,
  methods: { name: string; params?: { name: string; type: string }[]; returns?: string }[] = [],
): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'unclassified', roleSource: 'guess' },
    fqn: `com.attribution.mystery.${className}`,
    file: `attribution-mystery/src/main/java/com/attribution/mystery/${className}.java`,
    kind: 'support',
    belong: 'primary',
    methods,
  } as CodeUnit;
}

describe('v25 未分类目录', () => {
  // ══════════════════════════════════════════════════════════
  // ① 树上有一个独立目录
  // ══════════════════════════════════════════════════════════
  it('树里有「未分类」这个分类', () => {
    const tree = buildProjectTree({ projectId: 'backend', units: [], entries: [] });
    const cat = tree.categories.find((c) => c.category === 'unclassified');
    expect(cat).toBeDefined();
    expect(cat!.label).toBe('未分类');
  });

  it('未分类的单元落在未分类目录下', () => {
    const units = [unclassifiedUnit('MysteryThing', [{ name: 'doIt' }])];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const cat = tree.categories.find((c) => c.category === 'unclassified')!;
    expect(cat.count).toBe(1);
    expect(cat.groups.map((g) => g.label)).toEqual(['MysteryThing']);
  });

  // ══════════════════════════════════════════════════════════
  // ② 未分类**不污染**其它分类
  // ══════════════════════════════════════════════════════════
  it('未分类的单元不会跑进支撑层 / 功能层', () => {
    const units = [unclassifiedUnit('MysteryThing', [{ name: 'doIt' }])];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    for (const catName of ['entry', 'function', 'foundation', 'support', 'data'] as const) {
      const cat = tree.categories.find((c) => c.category === catName)!;
      expect(cat.count, `${catName} 不该收走未分类单元`).toBe(0);
    }
  });

  // ══════════════════════════════════════════════════════════
  // ③ 显示名明确
  // ══════════════════════════════════════════════════════════
  it('显示名是「未分类」，不是含糊的「待定」', () => {
    expect(roleLabel({ category: 'unclassified' })).toBe('未分类');
  });

  it('CSS 类是 unclassified（能单独上色）', () => {
    expect(roleClass({ category: 'unclassified' })).toBe('unclassified');
  });

  it('其它分类的显示名不受影响', () => {
    expect(roleLabel({ category: 'data' })).toBe('数据结构');
    expect(roleLabel({ category: 'support', supportKind: 'util' })).toBe('工具');
    expect(roleLabel({ category: 'component', layer: 'function' })).toBe('功能层');
  });
});
