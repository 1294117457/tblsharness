import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { isRedundantEntryNode } from '../src/kernel/views/relations/common.js';
import type { CodeUnit, Entry, Link, MethodEdge, RelationNode } from '../src/kernel/ir/index.js';
import { findEdge } from './helpers/mergeClasses.js';

/**
 * ★★★ v27：**入口框去重** —— 三种视角都不再出现多余的入口框。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 用户原话
 * ══════════════════════════════════════════════════════════════
 *
 *   「当前我从入口层或者持久层选择某个类的方法时，
 *     对应入口层会显示 `rc-node rc-layer-entry entry`
 *     和 `rc-node rc-layer-entry method`，
 *     实际只需要显示 `rc-node rc-layer-entry method`，
 *     而 `rc-node rc-layer-entry entry` 这个去掉就好了」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v20 → v27 的演进
 * ══════════════════════════════════════════════════════════════
 *
 *   v19/v20 —— 判据是「中心方法**就是**这个入口的 handler」
 *     → 只有「选入口层方法」时才去掉入口框
 *     → 选功能层/持久层方法时，**上游**的入口框还在 ❌
 *
 *   v27 —— 判据换成「这个入口的**承载单元**在画布上有没有节点」
 *     → 入口层 / 功能层 / 持久层**三种视角统一** ✅
 *     → 入口中心模式（用户主动点接口）**不受影响** ——
 *        那时入口框是中心，是唯一承载路由串的地方
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 信息不丢
 * ══════════════════════════════════════════════════════════════
 *
 *   路由串并进承载单元的**副标题**（`sub`）：
 *     方法框 → `sub: 'GET /api/pools'`
 *     类框   → `sub: 'src/…/PoolController.java\nGET /api/pools'`
 */

// ══════════════════════════════════════════════════════════
// 夹具
// ══════════════════════════════════════════════════════════

const CTRL = 'p:java:com.x.PoolController';
const SVC = 'p:java:com.x.PoolService';
const MAPPER = 'p:java:com.x.StockPoolMapper';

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

describe('★ v27 —— 入口框去重（三视角统一）', () => {
  it('★★★ 选**入口层方法** —— 没有入口框', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;

    expect(v.entries).toHaveLength(0);
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);
    expect(v.nodes.some((n) => n.id.startsWith('entry:'))).toBe(false);

    // ★ 路由串在方法框的副标题上
    // ★★★ v30：节点是**类框**（方法已合并进去）
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl.kind).toBe('unit');
    expect(ctrl.layer).toBe('entry');
    expect(ctrl.sub).toContain('GET /api/pools');
  });

  it('★★★ 选**功能层方法** —— 没有入口框（v27 的核心修复）', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;

    // ★★★ 入口框不见了 ★★★
    expect(v.entries).toHaveLength(0);
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);
    expect(v.nodes.some((n) => n.id.startsWith('entry:'))).toBe(false);

    // ★ 但入口层的方法框**在** —— 上游看得见
    // ★★★ v30：类框
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl).toBeDefined();
    expect(ctrl.kind).toBe('unit');
    expect(ctrl.layer).toBe('entry');

    // ★ 路由串并进了它的副标题 —— 信息没丢
    expect(ctrl.sub).toContain('GET /api/pools');

    // ★ 链路没断 —— Controller → Service 的边还在
    expect(findEdge(v, CTRL, SVC)).toBeDefined();
  });

  it('★★★ 选**持久层方法** —— 没有入口框（v27 的核心修复）', () => {
    const v = buildRelations(`${MAPPER}#selectPage`, opts)!;

    expect(v.entries).toHaveLength(0);
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);

    // ★ 完整的三段链路都在（类级 id）
    const ids = v.nodes.map((n) => n.id);
    expect(ids).toContain(CTRL);
    expect(ids).toContain(SVC);
    expect(ids).toContain(MAPPER);

    // ★ 路由串在入口层方法框的副标题上
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl.sub).toContain('GET /api/pools');
  });

  it('★ 选**类级**（持久层类）—— 同样没有入口框', () => {
    const v = buildRelations(MAPPER, opts)!;

    expect(v.entries).toHaveLength(0);
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);

    // ★ 入口层由 Controller 的类框承载
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl).toBeDefined();
    expect(ctrl.layer).toBe('entry');

    // ★ 路由串在它的副标题上
    expect(ctrl.sub).toContain('GET /api/pools');
  });

  it('★★ 入口中心模式（用户主动点接口）—— **入口框保留**', () => {
    // ★ 唯一例外 —— 入口框是**中心**，是唯一承载路由串的地方。
    const v = buildRelations('entry:e-pools', opts)!;

    expect(v.entries).toHaveLength(1);
    expect(v.entries[0]!.id).toBe('entry:e-pools');

    // ★ 中心就是入口框
    expect(v.center.kind).toBe('entry');
    expect(v.center.id).toBe('entry:e-pools');

    // ★ handler 方法框降为 depth 1
    // ★★★ v30：handler 的节点是**类框**（id = 类级）
    const handler = v.nodes.find((n) => n.id === CTRL)!;
    expect(handler).toBeDefined();
    expect(handler.depth).toBe(1);
  });

  it('★ 三种视角下都**没有**悬空的边引用', () => {
    for (const center of [`${CTRL}#list`, `${SVC}#list`, `${MAPPER}#selectPage`, MAPPER]) {
      const v = buildRelations(center, opts)!;
      const nodeIds = new Set(v.nodes.map((n) => n.id));
      for (const e of v.edges) {
        expect(nodeIds.has(e.from)).toBe(true);
        expect(nodeIds.has(e.to)).toBe(true);
      }
    }
  });
});

// ══════════════════════════════════════════════════════════
// 判据函数本身的单测
// ══════════════════════════════════════════════════════════

describe('★ v27 —— isRedundantEntryNode 判据', () => {
  const mkNode = (id: string, kind: RelationNode['kind']): RelationNode =>
    ({ id, kind, label: id, depth: 0 }) as RelationNode;

  it('★ 承载单元**已有**方法框 → 冗余', () => {
    const nodes = [mkNode(`${CTRL}#list`, 'method')];
    expect(isRedundantEntryNode(nodes, entries[0]!)).toBe(true);
  });

  it('★ 承载单元**已有**类框 → 冗余', () => {
    const nodes = [mkNode(CTRL, 'unit')];
    expect(isRedundantEntryNode(nodes, entries[0]!)).toBe(true);
  });

  it('★ 承载单元**没有**节点 → 不冗余（入口框要立）', () => {
    const nodes = [mkNode(`${SVC}#list`, 'method')];
    expect(isRedundantEntryNode(nodes, entries[0]!)).toBe(false);
  });

  it('★ 入口中心模式 → **永不**冗余', () => {
    const nodes = [mkNode(`${CTRL}#list`, 'method')];
    expect(isRedundantEntryNode(nodes, entries[0]!, { entryCenter: {} })).toBe(false);
  });

  it('★ 没有承载单元的入口 → 不冗余', () => {
    const orphan: Entry = { ...entries[0]!, id: 'e-orphan', ownerUnitId: undefined };
    const nodes = [mkNode(`${CTRL}#list`, 'method')];
    expect(isRedundantEntryNode(nodes, orphan)).toBe(false);
  });
});
