import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import type { CodeUnit, Entry, Link, MethodEdge } from '../src/kernel/ir/index.js';
import { findEdge, hasOnChainMethod } from './helpers/mergeClasses.js';

/**
 * ★★★ v20：入口层方法 —— **不再挂重复的入口框**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 用户原话
 * ══════════════════════════════════════════════════════════════
 *
 *   「入口目录中，我选择一个方法，右侧显示了
 *     `rc-node rc-layer-entry method focus highlight`
 *     和 `rc-node rc-layer-entry entry`，去掉后者，只要前者就好了」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么两个框说的是同一件事
 * ══════════════════════════════════════════════════════════════
 *
 *   中心方法 `PoolController#list` **就是** `GET /api/pools` 的 handler：
 *
 *     · 方法框  —— 「这个方法是谁」
 *     · 入口框  —— 「这个方法对外暴露的是哪个路由」
 *
 *   ★ 减法后：**只要方法框**，路由串并进方法框的**副标题**。
 *   ★ 信息不丢，框少一半。
 */

// ══════════════════════════════════════════════════════════
// 夹具
// ══════════════════════════════════════════════════════════

const CTRL = 'p:java:com.x.PoolController';
const SVC = 'p:java:com.x.PoolService';
const MAPPER = 'p:java:com.x.PoolMapper';

function role(layer: string): CodeUnit['role'] {
  return {
    category: layer === 'data' ? 'data' : 'component',
    layer,
    roleSource: 'fact',
  } as CodeUnit['role'];
}

function mkUnit(
  id: string,
  r: CodeUnit['role'],
  kind: string,
  methods: CodeUnit['methods'],
): CodeUnit {
  return {
    id,
    projectId: 'p',
    stack: 'java',
    role: r,
    fqn: id.replace('p:java:', ''),
    file: `src/${id.split('.').pop()}.java`,
    kind,
    belong: 'primary',
    methods,
  } as CodeUnit;
}

const units: CodeUnit[] = [
  mkUnit(CTRL, role('entry'), 'controller', [
    { name: 'list', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'List<PoolVO>' },
  ]),
  mkUnit(SVC, role('function'), 'service', [
    { name: 'list', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'List<PoolVO>' },
  ]),
  mkUnit(MAPPER, role('foundation'), 'repository', [
    { name: 'selectPage', params: [], returns: 'Page<StockPoolPO>' },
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
  { from: `${SVC}#list`, to: `${MAPPER}#selectPage`, confidence: 0.9, via: 'resolved' },
];

const opts = { units, links, entries, chains: [], methodEdges, tables: [] };

// ══════════════════════════════════════════════════════════
// 用例
// ══════════════════════════════════════════════════════════

describe('★ v20 入口层方法 —— 不再挂重复的入口框', () => {
  it('★★★ 选入口层方法 —— 画布上只有方法框，没有入口框', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;

    // ★★★ 不再有 entry 节点 ★★★
    expect(v.entries).toHaveLength(0);
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);

    // ★ 节点里没有 `entry:` 前缀的 id
    expect(v.nodes.some((n) => n.id.startsWith('entry:'))).toBe(false);
  });

  it('★ 路由串进了方法框的**副标题** —— 信息没丢', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    //
    // ★ v30：框是**类框**（id 是类 id）—— 路由串落在类框的副标题上。
    const center = v.nodes.find((n) => n.id === CTRL)!;
    expect(center).toBeDefined();
    expect(center.sub).toContain('GET /api/pools');
  });

  it('★ 入口框的边也没了（端点不存在了）', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    expect(findEdge(v, 'entry:e-pools', CTRL)).toBeUndefined();
  });

  it('★ 下游链路**没断** —— 方法级 BFS 照常', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★ 方法级链路的下游还在（v30：类框 + 槽位）
    expect(ids).toContain(SVC);
    expect(ids).toContain(MAPPER);
    expect(hasOnChainMethod(v, SVC, 'list')).toBe(true);
    expect(hasOnChainMethod(v, MAPPER, 'selectPage')).toBe(true);

    // ★ 边也没断
    expect(findEdge(v, CTRL, SVC)).toBeDefined();
  });

  it('★ v27：选**功能层**方法 —— 上游的入口框**也去掉了**', () => {
    // ★ v27 减法 —— 入口框和承载它的 Controller 方法框说的是同一件事。
    //   选功能层/持久层方法时，上游的 Controller#list 是**另一个**方法，
    //   但入口框依然是冗余的 —— 路由串已经并进方法框的副标题。
    const v = buildRelations(`${SVC}#list`, opts)!;

    // ★ 上游的入口框**不在**了
    expect(v.entries).toHaveLength(0);
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);

    // ★ 但**入口层的方法框**在 —— 链路的上游还是看得见
    //
    // ★ v30：框是**类框** —— 入口层的方法是框里**高亮的那个槽位**。
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl).toBeDefined();
    expect(ctrl.kind).toBe('unit');
    expect(ctrl.method?.name).toBe('list');
    expect(ctrl.layer).toBe('entry');

    // ★ 路由串并进了它的副标题 —— 信息没丢
    expect(ctrl.sub).toContain('GET /api/pools');

    // ★ 入口边也没了（端点不存在了）
    expect(findEdge(v, 'entry:e-pools', CTRL)).toBeUndefined();

    // ★ 但 Controller → Service 的边还在 —— 链路没断
    expect(findEdge(v, CTRL, SVC)).toBeDefined();
  });

  it('★ 类级粒度 —— 同样不再有重复的入口框', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, granularity: 'class' })!;
    expect(v.entries).toHaveLength(0);

    // ★ 路由串进了类框的副标题
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl.sub).toContain('GET /api/pools');
  });
});
