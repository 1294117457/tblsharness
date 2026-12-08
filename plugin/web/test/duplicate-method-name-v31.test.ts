import { describe, expect, it } from 'vitest';
import { methodsOf } from '../src/components/RelationPanel';
import type { RelationNode } from '../src/api/types';

/**
 * ══════════════════════════════════════════════════════════
 * ★★★ v31：**同名方法去重** —— 前端兜底
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 真实案例（用户报告）：
 *
 *   选 `KlineService#list`，画布上的类框里 **`list` 出现了两次**：
 *
 *     ┌────────────────────────────┐
 *     │ KlineService                │
 *     │ ● list()      ← method 槽位 │
 *     │   ...                       │
 *     │   list()      ← ❌ 又来了    │
 *     └────────────────────────────┘
 *
 * ★ 内核已修（`mergeClasses.ts` / `methodView.ts`），
 *   但前端**不依赖内核版本** ——
 *   老 facts / 老内核产出的数据也要正确显示。
 *
 * ★ 这份测试锁住前端兜底的**去重**与**开关**语义。
 */

/** ★ 一个「中心方法 + 同名 sibling」的节点 —— 复现 bug 数据。 */
const duplicated: RelationNode = {
  id: 'backend:java:KlineService',
  kind: 'unit',
  label: 'KlineService',
  depth: 0,
  method: {
    id: 'backend:java:KlineService#list',
    name: 'list',
    unitId: 'backend:java:KlineService',
    arity: 2,
    signature: 'list(String symbol, KlineQuery query): PageResult',
    active: true,
    role: 'chain',
  },
  siblings: [
    {
      id: 'backend:java:KlineService#queryStockName',
      name: 'queryStockName',
      unitId: 'backend:java:KlineService',
      arity: 1,
      signature: 'queryStockName(String symbol): String',
      role: 'sibling',
    },
    {
      id: 'backend:java:KlineService#loadRatioMap',
      name: 'loadRatioMap',
      unitId: 'backend:java:KlineService',
      arity: 1,
      signature: 'loadRatioMap(String symbol, AdjMode mode): Map',
      role: 'sibling',
    },
    // ★★★ 重复的 `list` —— 就是用户看到的那第二个
    {
      id: 'backend:java:KlineService#list',
      name: 'list',
      unitId: 'backend:java:KlineService',
      arity: 2,
      signature: 'list(String symbol, KlineQuery query): PageResult',
      role: 'sibling',
    },
    {
      id: 'backend:java:KlineService#stats',
      name: 'stats',
      unitId: 'backend:java:KlineService',
      arity: 1,
      signature: 'stats(String symbol): KlineStatsVO',
      role: 'sibling',
    },
  ],
} as unknown as RelationNode;

/** ★ 一个正常节点 —— 没有重复。 */
const normal: RelationNode = {
  id: 'backend:java:KlineService',
  kind: 'unit',
  label: 'KlineService',
  depth: 0,
  method: {
    id: 'backend:java:KlineService#list',
    name: 'list',
    unitId: 'backend:java:KlineService',
    arity: 2,
    signature: 'list(String symbol, KlineQuery query): PageResult',
    active: true,
    role: 'chain',
  },
  siblings: [
    {
      id: 'backend:java:KlineService#stats',
      name: 'stats',
      unitId: 'backend:java:KlineService',
      arity: 1,
      signature: 'stats(String symbol): KlineStatsVO',
      role: 'sibling',
    },
  ],
} as unknown as RelationNode;

/** ★ 一个「只有辅助方法」的节点 —— 测辅助方法开关。 */
const withHelper: RelationNode = {
  id: 'backend:java:KlineService',
  kind: 'unit',
  label: 'KlineService',
  depth: 0,
  method: {
    id: 'backend:java:KlineService#list',
    name: 'list',
    unitId: 'backend:java:KlineService',
    arity: 2,
    signature: 'list(String symbol, KlineQuery query): PageResult',
    active: true,
    role: 'chain',
  },
  siblings: [
    {
      id: 'backend:java:KlineService#loadAsc',
      name: 'loadAsc',
      unitId: 'backend:java:KlineService',
      arity: 4,
      signature: 'loadAsc(String symbol, LocalDate start, LocalDate end, int limit): List',
      role: 'sibling',
      helper: true,
    },
    {
      id: 'backend:java:KlineService#stats',
      name: 'stats',
      unitId: 'backend:java:KlineService',
      arity: 1,
      signature: 'stats(String symbol): KlineStatsVO',
      role: 'sibling',
    },
  ],
} as unknown as RelationNode;

describe('★ v31 同名方法去重 —— 前端兜底', () => {
  it('★ 中心方法只出现**一次**', () => {
    const methods = methodsOf(duplicated);
    const listCount = methods.filter((m) => m.name === 'list').length;
    expect(listCount).toBe(1);
  });

  it('★ 中心方法仍然是 `active` 的那个', () => {
    const methods = methodsOf(duplicated);
    const list = methods.find((m) => m.name === 'list')!;
    expect(list).toBeDefined();
    expect(list.active).toBe(true);
  });

  it('★ 去重后其它方法**一个不少**', () => {
    const names = methodsOf(duplicated).map((m) => m.name);
    expect(names).toContain('queryStockName');
    expect(names).toContain('loadRatioMap');
    expect(names).toContain('stats');
    // ★ 4 个不同方法（list 不重复）
    expect(new Set(names).size).toBe(4);
  });

  it('★ 正常节点不受影响', () => {
    const methods = methodsOf(normal);
    expect(methods.map((m) => m.name)).toEqual(['list', 'stats']);
  });

  it('★ 参数摘要照样内联', () => {
    const methods = methodsOf(duplicated);
    const list = methods.find((m) => m.name === 'list')!;
    expect(list.params).toBe('String symbol, KlineQuery query');
  });
});

describe('★ v31 辅助方法开关 —— 语义不变', () => {
  it('★ 开关打开 —— 辅助方法出现', () => {
    const names = methodsOf(withHelper, true).map((m) => m.name);
    expect(names).toContain('loadAsc');
  });

  it('★ 开关关闭 —— 辅助方法完全不出现', () => {
    const names = methodsOf(withHelper, false).map((m) => m.name);
    expect(names).not.toContain('loadAsc');
    expect(names).toContain('stats');
    // ★ 中心方法永远在
    expect(names).toContain('list');
  });
});
