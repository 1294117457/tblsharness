import { describe, expect, it } from 'vitest';
import { methodsOf } from '../src/components/RelationPanel';
import type { RelationNode } from '../src/api/types';

/**
 * ★★★ v31：**被箭头指向的方法**打标记 —— `selfRefTarget`。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么测这个
 * ══════════════════════════════════════════════════════════════
 *
 *   框内箭头画出来之后，用户还需要一眼看出：
 *     **哪个方法被箭头指了**。
 *
 *   ★ `selfRefTarget` 是**独立于 `onChain` 的另一个维度**：
 *     · `onChain`       = 「它在这条链路上出现过」
 *     · `selfRefTarget` = 「中心方法**直接调了**它」
 *
 *   一个方法可以两者都是（`loadRatioMap`），
 *   也可以都不是（`stats`）—— 这两种情况都要能区分开。
 */

const SVC = 'backend:java:KlineService';

const node = {
  id: SVC,
  label: 'KlineService',
  kind: 'unit',
  role: 'chain',
  method: {
    id: `${SVC}#list`,
    name: 'list',
    unitId: SVC,
    arity: 2,
    signature: 'list(String symbol, KlineQuery query): List<KlineVO>',
    role: 'chain',
  },
  siblings: [
    {
      id: `${SVC}#loadRatioMap`,
      name: 'loadRatioMap',
      unitId: SVC,
      arity: 1,
      signature: 'loadRatioMap(String symbol): Map',
      role: 'sibling',
      helper: true,
      onChain: true,
    },
    {
      id: `${SVC}#applyQfq`,
      name: 'applyQfq',
      unitId: SVC,
      arity: 1,
      signature: 'applyQfq(List<KlineVO>): List<KlineVO>',
      role: 'sibling',
      helper: true,
      onChain: true,
    },
    {
      id: `${SVC}#stats`,
      name: 'stats',
      unitId: SVC,
      arity: 1,
      signature: 'stats(String symbol): KlineStatsVO',
      role: 'sibling',
    },
  ],
  // ★★★ v31：**结构化**的类内关联
  selfRefs: [
    { from: 'list', to: 'loadRatioMap' },
    { from: 'list', to: 'applyQfq' },
  ],
} as unknown as RelationNode;

describe('★ v31 被箭头指向的方法 —— selfRefTarget 标记', () => {
  it('★ 被箭头指向的方法标记为 `selfRefTarget`', () => {
    const methods = methodsOf(node);
    const loadRatioMap = methods.find((m) => m.name === 'loadRatioMap')!;
    const applyQfq = methods.find((m) => m.name === 'applyQfq')!;
    expect(loadRatioMap.selfRefTarget).toBe(true);
    expect(applyQfq.selfRefTarget).toBe(true);
  });

  it('★ 没被指向的方法**不带**这个标记', () => {
    const methods = methodsOf(node);
    const stats = methods.find((m) => m.name === 'stats')!;
    expect(stats.selfRefTarget).toBeFalsy();
  });

  it('★ `selfRefTarget` 与 `onChain` **互不干扰**', () => {
    const methods = methodsOf(node);
    const loadRatioMap = methods.find((m) => m.name === 'loadRatioMap')!;
    const stats = methods.find((m) => m.name === 'stats')!;
    // ★ loadRatioMap 两个维度都占
    expect(loadRatioMap.onChain).toBe(true);
    expect(loadRatioMap.selfRefTarget).toBe(true);
    // ★ stats 两个维度都不占
    expect(stats.onChain).toBeFalsy();
    expect(stats.selfRefTarget).toBeFalsy();
  });

  it('★ 没有 `selfRefs` 的节点 —— 不打任何标记', () => {
    const plain = { ...node, selfRefs: undefined } as unknown as RelationNode;
    const methods = methodsOf(plain);
    expect(methods.every((m) => !m.selfRefTarget)).toBe(true);
  });

  it('★ 调用方自己被指向（自调用）→ 也标记', () => {
    const selfCall = {
      ...node,
      selfRefs: [{ from: 'list', to: 'list' }],
    } as unknown as RelationNode;
    const methods = methodsOf(selfCall);
    const list = methods.find((m) => m.name === 'list')!;
    expect(list.selfRefTarget).toBe(true);
  });
});
