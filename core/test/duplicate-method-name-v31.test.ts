import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { MethodEdge } from '../src/kernel/ir/index.js';
import { methodNamesOf, onChainSiblings } from './helpers/mergeClasses.js';

/**
 * ══════════════════════════════════════════════════════════
 * ★★★ v31：**同名方法不重复显示** —— 「list 显示两遍」
 * ══════════════════════════════════════════════════════════
 *
 * ★ 真实案例（用户报告）：
 *
 *   选 `KlineService#list`（接口方法，实现体在 `KlineServiceImpl`），
 *   画布上的类框里 **`list` 出现了两次**：
 *
 *     ┌────────────────────────────┐
 *     │ KlineService                │
 *     │ ● list()      ← method 槽位 │
 *     │ ◉ queryStockName()          │
 *     │ ◉ loadRatioMap()            │
 *     │ ◉ applyQfq()                │
 *     │   loadAsc()                 │
 *     │   stats()                   │
 *     │   one()                     │
 *     │   list()      ← ❌ 又来了    │
 *     └────────────────────────────┘
 *
 * ★ 根因链（三步）：
 *
 *   ① **接口吸收实现**（`implMerge.ts`）
 *      `KlineService` 吸收 `KlineServiceImpl` 的方法
 *      → 7 个方法：`list`/`stats`/`one` + 4 个私有方法
 *
 *   ② **同类裸调用**（`methodEdges.ts`）
 *      `list` 内部裸调用 `loadRatioMap()` / `applyQfq()` / `queryStockName()`
 *      → 这三个方法**各自成为方法节点**（`classIdOf` 都映射到同一个类）
 *
 *   ③ **类框合并**（`mergeClasses.ts`）
 *      4 个方法节点合成 1 个类框。
 *      `siblingsOf` 排除的是「**自己那个** ref」——
 *      所以 `loadRatioMap` 节点的 siblings 里**含 `list`**；
 *      合并时 `list` 从别的节点的 siblings 漏进来
 *      → `method.list`（active）+ `siblings.list` → 显示两遍
 *
 * ★ 修法（三层）：
 *   ① `mergeClasses.ts` —— 中心方法名**预占位**去重集合
 *   ② `methodView.ts` —— `siblingsOf` 排除**同类的链路上方法**
 *   ③ `RelationPanel.tsx` —— 前端兜底过滤同名 sibling
 */

const CTRL = 'backend:java:AgentToolController';
const SVC = 'backend:java:KlineService';
const MAPPER = 'backend:java:TechKlineMapper';

/**
 * ★ `KlineService` 的方法集 —— 模拟「接口吸收实现」后的结果。
 *
 * ★ 7 个方法，其中 `list` **只有一个**。
 */
const svcMethods: CodeUnit['methods'] = [
  {
    name: 'list',
    params: [
      { name: 'symbol', type: 'String' },
      { name: 'query', type: 'KlineQuery' },
    ],
    returns: 'PageResult<KlineVO>',
    // ★ 同类裸调用 —— 这三个方法因此也进了方法路径
    calls: [
      { target: 'loadRatioMap', receiver: '', args: [], self: true },
      { target: 'applyQfq', receiver: '', args: [], self: true },
      { target: 'queryStockName', receiver: '', args: [], self: true },
    ],
  },
  // ★ 同文件其它方法（不在链路上）
  { name: 'stats', params: [{ name: 'symbol', type: 'String' }], returns: 'KlineStatsVO' },
  { name: 'one', params: [{ name: 'symbol', type: 'String' }], returns: 'KlineVO' },
  { name: 'queryStockName', params: [{ name: 'symbol', type: 'String' }], returns: 'String' },
  { name: 'loadRatioMap', params: [{ name: 'symbol', type: 'String' }], returns: 'Map' },
  { name: 'applyQfq', params: [{ name: 'rows', type: 'List' }], returns: 'void' },
  { name: 'loadAsc', params: [{ name: 'symbol', type: 'String' }], returns: 'List' },
];

const mkUnit = (
  id: string,
  r: ReturnType<typeof role>,
  kind: string,
  methods: CodeUnit['methods'] = [],
): CodeUnit => ({
  id,
  projectId: 'backend',
  stack: 'java',
  role: r,
  fqn: id.replace('backend:java:', ''),
  file: `attribution-stock/src/main/java/com/attribution/stock/service/stock/${id
    .split(':')
    .pop()}.java`,
  kind,
  belong: 'primary',
  methods: methods.length ? methods : undefined,
});

const units: CodeUnit[] = [
  mkUnit(CTRL, role('entry'), 'controller', [
    { name: 'list', params: [], returns: 'String' },
  ]),
  mkUnit(SVC, role('function'), 'service', svcMethods),
  mkUnit(MAPPER, role('foundation'), 'repository', [
    { name: 'selectList', params: [], returns: 'List' },
  ]),
];

const entries: Entry[] = [
  {
    id: 'e-kline',
    projectId: 'backend',
    stack: 'java',
    kind: 'http',
    label: 'GET /api/agent/tools/stock/{symbol}',
    path: '/api/agent/tools/stock/{symbol}',
    method: 'GET',
    ownerUnitId: CTRL,
    handler: 'list',
    directUnitIds: [],
  },
];

const links: Link[] = [
  { from: CTRL, to: SVC, kind: 'code', confidence: 1 },
  { from: SVC, to: MAPPER, kind: 'code', confidence: 1 },
];

/**
 * ★ 方法级边 —— 复现「list 裸调用三个私有方法」。
 *
 * ★ 这三条边是**同类自引用** ——
 *   合并后 from === to，会被内核抽到 `selfRefs`。
 */
const methodEdges: MethodEdge[] = [
  { from: `${CTRL}#list`, to: `${SVC}#list`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${SVC}#loadRatioMap`, confidence: 0.95, via: 'resolved' },
  { from: `${SVC}#list`, to: `${SVC}#applyQfq`, confidence: 0.95, via: 'resolved' },
  { from: `${SVC}#list`, to: `${SVC}#queryStockName`, confidence: 0.95, via: 'resolved' },
  { from: `${SVC}#loadRatioMap`, to: `${MAPPER}#selectList`, confidence: 0.9, via: 'resolved' },
];

const opts = { units, links, entries, chains: [], methodEdges, tables: [] };

/** ★ 中心方法名在类框里出现的**次数**。 */
const centerNameCount = (node: { method?: { name: string }; siblings?: { name: string }[] } | undefined) => {
  if (!node?.method) return 0;
  const name = node.method.name;
  return (
    1 + (node.siblings ?? []).filter((s) => s.name === name).length
  );
};

describe('★ v31 同名方法去重 —— 核心回归', () => {
  it('★ 中心方法 `list` 在类框里只出现**一次**', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(svc).toBeDefined();
    // ★★★ 这就是用户报告的 bug —— 修复前是 2
    expect(centerNameCount(svc)).toBe(1);
  });

  it('★ 类框里**没有**任何重复的方法名', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    for (const n of v.nodes) {
      const names = methodNamesOf(n);
      const dup = names.filter((name, i) => names.indexOf(name) !== i);
      expect({ node: n.id, dup }).toEqual({ node: n.id, dup: [] });
    }
  });

  it('★ 中心方法仍是 `active` 的那个', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(svc.method?.name).toBe('list');
    expect(svc.method?.active).toBe(true);
  });
});

describe('★ v31 同名方法去重 —— 不丢信息', () => {
  it('★ 三个私有方法仍在类框里（`onChain` 槽位）', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    const onChain = onChainSiblings(svc);
    // ★ 类内自调用带进来的三个方法 —— 都不能丢
    expect(onChain).toContain('loadRatioMap');
    expect(onChain).toContain('applyQfq');
    expect(onChain).toContain('queryStockName');
  });

  it('★ 同文件其它方法仍在类框里（灰显槽位）', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    const names = methodNamesOf(svc);
    expect(names).toContain('stats');
    expect(names).toContain('one');
    expect(names).toContain('loadAsc');
  });

  it('★ 方法**总数**不变 —— 7 个方法一个不少', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    // ★ 合并前是 7 个方法（list + stats + one + 4 个私有）
    //   修复前是 8 个（多了一个重复的 list）
    expect(methodNamesOf(svc)).toHaveLength(7);
  });

  it('★ 类内自引用仍记在 `selfRefs`', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(svc.selfRefs?.length).toBeGreaterThan(0);
    // ★★★ v31：**结构化** —— `{ from, to }`
    expect(
      svc.selfRefs!.some((r) => r.from === 'list' && r.to === 'loadRatioMap'),
    ).toBe(true);
  });

  it('★ 链路没断 —— Service → Mapper 的边还在', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    const edge = v.edges.find((e) => e.from === SVC && e.to === MAPPER);
    expect(edge).toBeDefined();
  });

  it('★ 没有「自己连自己」的边', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    expect(v.edges.filter((e) => e.from === e.to)).toHaveLength(0);
  });
});

describe('★ v31 同名方法去重 —— 单方法类不受影响', () => {
  it('★ 单方法类的框只有那一个方法', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl).toBeDefined();
    expect(centerNameCount(ctrl)).toBe(1);
  });

  it('★ 边不能悬空', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    const ids = new Set(v.nodes.map((n) => n.id));
    for (const e of v.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    }
  });
});
