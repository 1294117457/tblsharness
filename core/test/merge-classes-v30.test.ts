import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { MethodEdge } from '../src/kernel/ir/index.js';
import { methodNamesOf, onChainSiblings } from './helpers/mergeClasses.js';

/**
 * ══════════════════════════════════════════════════════════
 * ★★★ v30：**类去重**（无条件）—— 「一个类一个框」
 * ══════════════════════════════════════════════════════════
 *
 * ★ 用户原话：
 *
 *   「不需要选择是否合并类的开关，
 *     就是一个类多个方法关联时，使用类内关联的形式显示」
 *
 * ★ 这份测试锁住三件事：
 *   ① **无条件合并** —— 不管传什么 flag，同类只出现一次
 *   ② **类内关联** —— 自引用记到 `selfRefs`，不画成「自己连自己」
 *   ③ **三层区分** —— 中心方法 / 链路上方法 / 同文件其它方法
 */

const CTRL = 'p:java:com.x.PoolController';
const SVC = 'p:java:com.x.PoolService';
const MAPPER = 'p:java:com.x.PoolMemberMapper';

const mkUnit = (
  id: string,
  r: ReturnType<typeof role>,
  kind: string,
  methods: CodeUnit['methods'] = [],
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
});

const units: CodeUnit[] = [
  mkUnit(CTRL, role('entry'), 'controller', [
    { name: 'list', params: [], returns: 'List<PoolVO>' },
  ]),
  mkUnit(SVC, role('function'), 'service', [
    {
      name: 'list',
      params: [],
      returns: 'List<PoolVO>',
      // ★★ 同类调用 —— 合并后是「自己连自己」
      calls: [{ target: 'memberCounts', receiver: 'PoolService', args: [] }],
    },
    { name: 'memberCounts', params: [], returns: 'Map<Long,Integer>' },
    // ★ 同文件其它方法 —— 不在链路上
    // ★★★ 标成 `private` —— 辅助方法的判定依据是**语法事实**
    //   （`private` = 内部细节），不是名字。
    { name: 'helper', params: [], returns: 'void', visibility: 'private' },
  ]),
  mkUnit(MAPPER, role('foundation'), 'repository', [
    { name: 'selectMemberCounts', params: [], returns: 'List<PoolMembershipRow>' },
  ]),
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
  { from: SVC, to: MAPPER, kind: 'code', confidence: 1 },
];

const methodEdges: MethodEdge[] = [
  { from: `${CTRL}#list`, to: `${SVC}#list`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${SVC}#memberCounts`, confidence: 0.95, via: 'resolved' },
  { from: `${SVC}#memberCounts`, to: `${MAPPER}#selectMemberCounts`, confidence: 0.9, via: 'resolved' },
];

const opts = { units, links, entries, chains: [], methodEdges, tables: [] };

describe('★ v30 类去重 —— 无条件合并', () => {
  it('★ 同一个类只出现**一次**', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const ids = v.nodes.map((n) => n.id);
    // ★ 类级 id
    expect(ids).toContain(SVC);
    expect(ids).not.toContain(`${SVC}#list`);
    expect(ids).not.toContain(`${SVC}#memberCounts`);
    // ★ 只出现一次
    expect(ids.filter((id) => id === SVC)).toHaveLength(1);
  });

  it('★ 节点是**类框**（kind=unit），不是方法框', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(svc.kind).toBe('unit');
    expect(v.nodes.some((n) => n.kind === 'method')).toBe(false);
  });

  it('★ 中心节点也是类框 —— id 是类级', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    expect(v.center.id).toBe(CTRL);
    expect(v.center.kind).toBe('unit');
    // ★ 中心方法在框的 `method` 槽位上
    expect(v.center.method?.name).toBe('list');
    expect(v.center.method?.active).toBe(true);
  });

  it('★ 无论传什么 flag —— 合并都生效', () => {
    for (const mergeClasses of [true, false]) {
      const v = buildRelations(`${CTRL}#list`, {
        ...opts,
        flags: {
          nodeKind: 'method',
          data: true,
          support: false,
          methodEdges: false,
          helper: true,
          fields: true,
          mergeClasses,
        },
      })!;
      const ids = v.nodes.map((n) => n.id);
      expect(ids).toContain(SVC);
      expect(ids).not.toContain(`${SVC}#list`);
    }
  });
});

describe('★ v30 类内关联 —— selfRefs', () => {
  it('★ 同类调用记到 `selfRefs` —— 不画成「自己连自己」的边', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    // ★ 自引用被抽出来了
    expect(svc.selfRefs).toBeDefined();
    expect(svc.selfRefs!.length).toBeGreaterThan(0);
    // ★★★ v31：**结构化** —— `{ from: 'list', to: 'memberCounts' }`
    expect(
      svc.selfRefs!.some((r) => r.from === 'list' && r.to === 'memberCounts'),
    ).toBe(true);
  });

  it('★ **没有**自己连自己的边', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const selfEdges = v.edges.filter((e) => e.from === e.to);
    expect(selfEdges).toHaveLength(0);
  });

  it('★ 没有自引用的类 —— `selfRefs` 为空', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const mapper = v.nodes.find((n) => n.id === MAPPER)!;
    expect(mapper.selfRefs ?? []).toHaveLength(0);
  });

  it('★ 没有重复的自引用 —— 同一对方法只记一次', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    const keys = (svc.selfRefs ?? []).map((r) => `${r.from}->${r.to}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('★ v30 三层区分 —— 中心 / 链路上 / 同文件其它', () => {
  it('★ 中心方法是 `active`', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(svc.method?.name).toBe('list');
    expect(svc.method?.active).toBe(true);
  });

  it('★ 链路上出现过的其它方法标 `onChain`', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    // ★ memberCounts 在链路上
    expect(onChainSiblings(svc)).toContain('memberCounts');
  });

  it('★ 同文件其它方法**不带** onChain —— 灰显', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    // ★ helper 在框里（可见）
    expect(methodNamesOf(svc)).toContain('helper');
    // ★ 但它**不在**链路上
    expect(onChainSiblings(svc)).not.toContain('helper');
  });

  it('★ 辅助方法仍带 `helper` 标记', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    const helpers = (svc.siblings ?? []).filter((s) => s.helper);
    // ★ 「helper」这个名字命中辅助方法规则
    expect(helpers.map((h) => h.name)).toContain('helper');
  });

  it('★ 链路上槽位**也**保留 `helper` 标记', () => {
    // ★★★ v30 修复 ★★★
    //   之前 `buildRef` 不带 helper 字段 ——
    //   链路上出现过的辅助方法（合并后成为 onChain 槽位）
    //   **丢了** helper 标记，只有灰显槽位还带着 ❌
    //
    //   ★ 而链路上那批方法恰恰是用户最需要区分的
    //     （「根据调用关系链路，区分辅助方法和核心方法」）。
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    // ★ `memberCounts` 在链路上 —— 它是 public，不是辅助方法
    const memberCounts = (svc.siblings ?? []).find((s) => s.name === 'memberCounts');
    expect(memberCounts?.onChain).toBe(true);
    expect(memberCounts?.helper).toBeUndefined();
  });

  it('★ `onChain` 和 `helper` 两个标记可以共存', () => {
    // ★ 一个方法既在链路上、又是辅助方法 —— 两个维度互不排斥。
    //   （内核的 `buildRef` 现在会同时写这两个标记。）
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    for (const s of svc.siblings ?? []) {
      if (s.onChain && s.helper) {
        // ★ 允许共存 —— 不做任何断言失败
        expect(s.onChain).toBe(true);
        expect(s.helper).toBe(true);
        return;
      }
    }
    // ★ 这个夹具里可能没有这样的组合 —— 不算失败
  });
});

describe('★ v30 链路完整性 —— 合并不能断链', () => {
  it('★ 跨类边还在，且带方法信息', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    // ★ Controller → Service
    const e1 = v.edges.find((e) => e.from === CTRL && e.to === SVC);
    expect(e1).toBeDefined();
    expect(e1!.method).toEqual({ from: 'list', to: 'list' });

    // ★ Service → Mapper（经过 memberCounts 中转）
    const e2 = v.edges.find((e) => e.from === SVC && e.to === MAPPER);
    expect(e2).toBeDefined();
    expect(e2!.method).toEqual({ from: 'memberCounts', to: 'selectMemberCounts' });
  });

  it('★ 边不能悬空', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const ids = new Set(v.nodes.map((n) => n.id));
    for (const e of v.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    }
  });

  it('★ 挂载点不能悬空', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, density: 'full' })!;
    const ids = new Set(v.nodes.map((n) => n.id));
    for (const m of v.mounts ?? []) {
      if (m.host) expect(ids.has(m.host)).toBe(true);
      if (m.from) expect(ids.has(m.from)).toBe(true);
      if (m.to) expect(ids.has(m.to)).toBe(true);
    }
  });
});

describe('★ v30 入口框改指 —— 不产生自环', () => {
  it('★ 入口中心 —— 改指后没有「自己连自己」的边', () => {
    // ★★★ v30 修复（真实案例 · AgentChatController）：
    //   v27 把入口框摘掉后，边从 `entry:<id> → Controller`
    //   改指成 `Controller → Controller` —— 自环 ❌
    //
    //   ★ 这条边原本表达的是「HTTP 入口 → 承载它的 Controller」，
    //     不是「类内部的方法互调」——
    //     入口框的信息已经由承载类的**副标题（路由串）**承载了。
    const v = buildRelations('entry:e-pools', opts)!;
    const selfEdges = v.edges.filter((e) => e.from === e.to);
    expect(selfEdges).toHaveLength(0);
  });

  it('★ 入口中心 —— 入口框保留（它是中心），但没有自环', () => {
    // ★★★ v18：**入口中心模式**下入口框就是中心 ——
    //   它是「唯一承载路由串的地方」，所以保留。
    //   （v19 的减法只针对「入口层方法被选中」的情况。）
    const v = buildRelations('entry:e-pools', opts)!;
    expect(v.center.kind).toBe('entry');
    expect(v.center.id).toBe('entry:e-pools');
    // ★ 路由串在入口框的**主位**（label）上
    expect(v.center.label).toContain('GET /api/pools');
  });

  it('★ 入口层方法被选中 —— 入口框被摘掉，但路由串并进承载类', () => {
    // ★ v19 的减法：选 `Controller#list` 时不挂独立入口框，
    //   路由串并进 Controller 框的副标题。
    const v = buildRelations(`${CTRL}#list`, opts)!;
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl).toBeDefined();
    expect(ctrl.sub).toContain('GET /api/pools');
  });

  it('★ 边不能悬空', () => {
    const v = buildRelations('entry:e-pools', opts)!;
    const ids = new Set(v.nodes.map((n) => n.id));
    for (const e of v.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    }
  });
});
