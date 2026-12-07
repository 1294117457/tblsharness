import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { MethodEdge } from '../src/kernel/ir/index.js';
import { hasOnChainMethod, methodNamesOf } from './helpers/mergeClasses.js';

/**
 * ★★★ v16：**粒度开关** —— 「看清到哪一层」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 用户的原话
 * ══════════════════════════════════════════════════════════════
 *
 *   「这里方法级的关联和类级的关联都是有需要的，
 *     但是要有开关可以区分让我自由选择」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 三档的期望行为
 * ══════════════════════════════════════════════════════════════
 *
 *   method —— 方法级：一个方法一个框，剔除纯类框
 *   class  —— 类级：方法框聚合成类框
 *   mixed  —— 混合：默认，方法框为主
 *
 * ★ 两个轴**正交**：
 *   密度（density）管「显示多少信息」，
 *   粒度（granularity）管「节点画到多细」。
 */

// ══════════════════════════════════════════════════════════
// 测试夹具
// ══════════════════════════════════════════════════════════

const CTRL = 'p:java:com.x.PoolController';
const SVC = 'p:java:com.x.PoolService';
const STOCK_MAPPER = 'p:java:com.x.StockPoolMapper';
const MEMBER_MAPPER = 'p:java:com.x.PoolMemberMapper';
const CONVERTER = 'p:java:com.x.PoolConverter';
const UNUSED_SVC = 'p:java:com.x.StockAnalysisService';
const DATE_UTIL = 'p:java:com.x.DateUtils';
const PO = 'p:java:com.x.StockPoolPO';

const mkUnit = (
  id: string,
  r: ReturnType<typeof role>,
  kind: string,
  methods: CodeUnit['methods'] = [],
  deps: CodeUnit['deps'] = [],
): CodeUnit => ({
  id,
  projectId: 'p',
  stack: 'java',
  role: r,
  fqn: id.replace('p:java:', ''),
  file: `src/${id.split('.').pop()}.java`,
  kind,
  belong: 'primary',
  methods: methods.length ? methods : undefined,
  deps: deps.length ? deps.map((d) => ({ ...d, via: '字段注入' as const })) : undefined,
});

const units: CodeUnit[] = [
  mkUnit(CTRL, role('entry'), 'controller', [
    { name: 'list', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'List<PoolVO>' },
  ]),
  mkUnit(SVC, role('function'), 'service', [
    {
      name: 'list',
      params: [{ name: 'q', type: 'PoolQuery' }],
      returns: 'List<PoolVO>',
      calls: [
        { target: 'memberCounts', receiver: 'PoolService', args: [] },
        { target: 'format', receiver: 'DateUtils', args: [] },
      ],
    },
    {
      name: 'memberCounts',
      params: [{ name: 'rows', type: 'List<StockPoolPO>' }],
      returns: 'Map<Long,Integer>',
    },
  ]),
  mkUnit(STOCK_MAPPER, role('foundation'), 'repository', [
    { name: 'selectPage', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'Page<StockPoolPO>' },
  ]),
  mkUnit(MEMBER_MAPPER, role('foundation'), 'repository', [
    { name: 'selectMemberCounts', params: [{ name: 'ids', type: 'List<Long>' }], returns: 'List<Row>' },
  ]),
  mkUnit(CONVERTER, role('support'), 'support', [
    {
      name: 'toVO',
      params: [{ name: 'po', type: 'StockPoolPO' }],
      returns: 'PoolVO',
      calls: [{ target: 'getId', receiver: 'StockPoolPO', args: [] }],
    },
  ]),
  mkUnit(UNUSED_SVC, role('function'), 'service', [
    { name: 'analyze', params: [], returns: 'void' },
  ]),
  mkUnit(PO, role('data'), 'po', [{ name: 'getId', params: [], returns: 'Long' }]),
  mkUnit(DATE_UTIL, role('support'), 'support', [{ name: 'format', params: [], returns: 'String' }]),
];

const entries: Entry[] = [
  {
    id: 'e-pools',
    projectId: 'p',
    stack: 'java',
    kind: 'http',
    label: 'GET /api/pools',
    path: '/api/pools',
    method: 'GET',
    ownerUnitId: CTRL,
    handler: 'list',
    directUnitIds: [],
  },
];

const links: Link[] = [
  { from: CTRL, to: SVC, kind: 'code', confidence: 1 },
  { from: SVC, to: STOCK_MAPPER, kind: 'code', confidence: 1 },
  { from: SVC, to: MEMBER_MAPPER, kind: 'code', confidence: 1 },
  { from: SVC, to: CONVERTER, kind: 'code', confidence: 1 },
  { from: SVC, to: UNUSED_SVC, kind: 'code', confidence: 1 },
];

const methodEdges: MethodEdge[] = [
  { from: `${CTRL}#list`, to: `${SVC}#list`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${STOCK_MAPPER}#selectPage`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${CONVERTER}#toVO`, confidence: 0.6, via: 'inferred' },
  { from: `${SVC}#list`, to: `${SVC}#memberCounts`, confidence: 0.95, via: 'resolved' },
  { from: `${SVC}#memberCounts`, to: `${MEMBER_MAPPER}#selectMemberCounts`, confidence: 0.9, via: 'resolved' },
];

const base = { units, links, entries, chains: [], methodEdges, tables: [] };

// ══════════════════════════════════════════════════════════
// mixed —— 默认档
// ══════════════════════════════════════════════════════════

describe('★ v16 粒度 —— mixed（默认）', () => {
  it('★ 类框为主 —— 同类的两个方法合并成一个节点', () => {
    const v = buildRelations(`${CTRL}#list`, { ...base, granularity: 'mixed' })!;
    const ids = v.nodes.map((n) => n.id);
    // ★★★ v30：类去重**无条件生效** —— 同类只出现一次
    expect(ids).toContain(SVC);
    expect(ids).not.toContain(`${SVC}#list`);
    expect(ids).not.toContain(`${SVC}#memberCounts`);
    // ★ 两个方法都在框里的槽位上
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(methodNamesOf(svc)).toContain('list');
    expect(methodNamesOf(svc)).toContain('memberCounts');
    expect(svc.kind).toBe('unit');
  });

  it('★ 缺省不传粒度 —— 等价于 mixed', () => {
    const withDefault = buildRelations(`${CTRL}#list`, base)!;
    const withMixed = buildRelations(`${CTRL}#list`, { ...base, granularity: 'mixed' })!;
    expect(withDefault.nodes.map((n) => n.id).sort()).toEqual(
      withMixed.nodes.map((n) => n.id).sort(),
    );
  });

  it('★ 方向标记 —— 上游 / 下游', () => {
    // ★ 以功能层方法为中心 —— 上游是入口，下游是基础层
    const v = buildRelations(`${SVC}#list`, { ...base, granularity: 'mixed' })!;
    const up = v.nodes.find((n) => n.id === CTRL);
    const down = v.nodes.find((n) => n.id === STOCK_MAPPER);
    expect(up?.direction).toBe('up');
    expect(down?.direction).toBe('down');
  });
});

// ══════════════════════════════════════════════════════════
// method —— 纯方法级
// ══════════════════════════════════════════════════════════

describe('★ v16 粒度 —— method（纯方法级）', () => {
  it('★ 剔除纯类节点 —— 只剩类框和入口框', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...base,
      granularity: 'method',
      showInjected: true,
    })!;
    // ★★★ v28：挂载对象（数据体）**保留** ★★★
    //   它们也是 `kind === 'unit'` 的类框，
    //   但没有它们，画布上数据体既没有框、也没有连线。
    //   这里断言的是「**旁挂依赖**（injected）被剔掉了」。
    const mountedIds = new Set((v.mounts ?? []).map((m) => m.unitId));
    const classNodes = v.nodes.filter(
      (n) => n.kind === 'unit' && !mountedIds.has(n.id),
    );
    // ★★★ v30：合并后的类框**有** `method`（中心方法）——
    //   所以它们**不被剔除**（这正是我们要的：一个类一个框）。
    //   真正被剔的是「既没有方法、又不是挂载对象」的纯类框。
    for (const n of classNodes) {
      expect(n.method).toBeDefined();
    }
  });

  it('★ v28：挂载对象（数据体）在 method 档**保留**', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...base,
      granularity: 'method',
    })!;
    // ★ 有挂载 → 挂载对象必须在节点表里
    for (const id of (v.mounts ?? []).map((m) => m.unitId)) {
      expect(v.nodes.some((n) => n.id === id)).toBe(true);
    }
  });

  it('★ 方法一个不少 —— 都在类框的槽位里', () => {
    const v = buildRelations(`${CTRL}#list`, { ...base, granularity: 'method' })!;
    // ★★★ v30：节点是类级的 —— 方法在框的槽位里
    expect(hasOnChainMethod(v, CTRL, 'list')).toBe(true);
    expect(hasOnChainMethod(v, SVC, 'list')).toBe(true);
    expect(hasOnChainMethod(v, SVC, 'memberCounts')).toBe(true);
    expect(hasOnChainMethod(v, STOCK_MAPPER, 'selectPage')).toBe(true);
    expect(hasOnChainMethod(v, MEMBER_MAPPER, 'selectMemberCounts')).toBe(true);
  });

  it('★ 边不能悬空 —— 两端都得是保留的节点', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...base,
      granularity: 'method',
      showInjected: true,
    })!;
    const ids = new Set(v.nodes.map((n) => n.id));
    for (const e of v.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    }
  });

  it('★ 挂载点不能悬空', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...base,
      granularity: 'method',
      density: 'full',
    })!;
    const ids = new Set(v.nodes.map((n) => n.id));
    for (const m of v.mounts) {
      if (m.host) expect(ids.has(m.host)).toBe(true);
      if (m.from) expect(ids.has(m.from)).toBe(true);
      if (m.to) expect(ids.has(m.to)).toBe(true);
    }
  });

  it('★ 中心仍是类框（v30 起合并恒定生效）', () => {
    const v = buildRelations(`${CTRL}#list`, { ...base, granularity: 'method' })!;
    // ★★★ v30：中心节点恒定是**类框** ——
    //   中心方法在框的 `method` 槽位上。
    expect(v.center.kind).toBe('unit');
    expect(v.center.id).toBe(CTRL);
    expect(v.center.method?.name).toBe('list');
  });
});

// ══════════════════════════════════════════════════════════
// class —— 纯类级
// ══════════════════════════════════════════════════════════

describe('★ v16 粒度 —— class（纯类级）', () => {
  it('★ 方法框聚合成类框', () => {
    const v = buildRelations(`${CTRL}#list`, { ...base, granularity: 'class' })!;
    const ids = v.nodes.map((n) => n.id);
    // ★ 不再有方法 id
    expect(ids).not.toContain(`${SVC}#list`);
    expect(ids).not.toContain(`${SVC}#memberCounts`);
    // ★ 只有类 id
    expect(ids).toContain(SVC);
    expect(ids).toContain(MEMBER_MAPPER);
  });

  it('★ 所有节点 kind 都是 unit / entry —— 没有 method', () => {
    const v = buildRelations(`${CTRL}#list`, { ...base, granularity: 'class' })!;
    for (const n of v.nodes) {
      expect(n.kind).not.toBe('method');
    }
  });

  it('★ 同一个类的多个方法 —— 聚进同一个框的 siblings', () => {
    const v = buildRelations(`${CTRL}#list`, { ...base, granularity: 'class' })!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(svc).toBeDefined();
    const names = [svc.method?.name, ...(svc.siblings ?? []).map((s) => s.name)];
    expect(names).toContain('list');
    expect(names).toContain('memberCounts');
  });

  it('★ 中心降级成类中心', () => {
    const v = buildRelations(`${CTRL}#list`, { ...base, granularity: 'class' })!;
    expect(v.center.id).toBe(CTRL);
    expect(v.center.kind).toBe('unit');
  });

  it('★ 边不能悬空', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...base,
      granularity: 'class',
      showInjected: true,
    })!;
    const ids = new Set(v.nodes.map((n) => n.id));
    for (const e of v.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    }
  });

  it('★ v19：中心方法的入口框**不再保留**（入口就是这一层）', () => {
    // ★★★ v19 减法：
    //   中心方法本身就是这个接口的 handler ——
    //   入口框和它说的是同一件事，只保留方法框。
    //
    //   ★ 路由串并进方法框的副标题，信息不丢。
    const v = buildRelations(`${CTRL}#list`, { ...base, granularity: 'class' })!;
    expect(v.entries).toHaveLength(0);
  });

  it('★ v19：路由串进了类框的副标题 —— 信息没丢', () => {
    const v = buildRelations(`${CTRL}#list`, { ...base, granularity: 'class' })!;
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl.sub).toContain('GET /api/pools');
  });
});

// ══════════════════════════════════════════════════════════
// 粒度 × 密度 —— 两个轴正交
// ══════════════════════════════════════════════════════════

describe('★ v16 粒度 × 密度 —— 两个轴正交', () => {
  it('★ 精简密度 —— 数据体挂载点整体不出现', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...base,
      granularity: 'method',
      density: 'compact',
    })!;
    expect(v.mounts).toHaveLength(0);
  });

  it('★ 完整密度 —— 数据体挂载点出现', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...base,
      granularity: 'method',
      density: 'full',
    })!;
    expect(v.mounts.length).toBeGreaterThan(0);
  });

  it('★ 密度不影响节点粒度 —— compact + method 仍是类框', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...base,
      granularity: 'method',
      density: 'compact',
    })!;
    // ★★★ v30：节点恒定是类框
    expect(v.nodes.find((n) => n.id === SVC)!.kind).toBe('unit');
  });
});
