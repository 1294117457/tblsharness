import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { MethodEdge } from '../src/kernel/ir/index.js';
import { findEdge, hasOnChainMethod } from './helpers/mergeClasses.js';

/**
 * ★★★ v18 回归：**入口 / 方法中心的链路必须收敛到「一条链路」**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 用户反馈（原始）
 * ══════════════════════════════════════════════════════════════
 *
 *   「当前我选中一个 controller 的一个方法，
 *     会显示这个 controller 所有方法关联的 service」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 根因
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **Web 层**：选中方法项时把**单元 id**当中心传出去
 *      （`setSelected(item.unitId)`）——
 *      关联视图收到的是 `PoolController`（不带 `#`），
 *      于是**根本进不了方法级分支**，走的是类级 BFS。
 *
 *   ② **Core 层**：入口中心（`entry:<id>`）走的是**类级** BFS，
 *      会把承载 Controller 的**全部引用边**都拉进来 ——
 *      同一个 Controller 的其它方法所调用的 service 全部出现。
 *
 *   ★ 两条路径的共同症状：画布上出现了「这个方法没碰过」的单元。
 */

const CTRL = 'p:java:com.x.PoolController';
const SVC = 'p:java:com.x.PoolService';
const OTHER_SVC = 'p:java:com.x.CollectTaskService';
const MAPPER = 'p:java:com.x.StockPoolMapper';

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

/**
 * ★ 关键形状：**同一个 Controller 里有多个方法**，
 *   每个方法调不同的 service ——
 *   这正是用户看到的「显示这个 controller 所有方法关联的 service」。
 */
const units: CodeUnit[] = [
  mkUnit(CTRL, role('entry'), 'controller', [
    { name: 'list', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'List<PoolVO>' },
    {
      name: 'collect',
      params: [{ name: 'cmd', type: 'CollectCmd' }],
      returns: 'void',
      // ★ 只有 collect() 调 CollectTaskService
      calls: [{ target: 'run', receiver: 'CollectTaskService', args: [] }],
    },
  ]),
  mkUnit(SVC, role('function'), 'service', [
    {
      name: 'list',
      params: [{ name: 'q', type: 'PoolQuery' }],
      returns: 'List<PoolVO>',
      calls: [{ target: 'selectPage', receiver: 'StockPoolMapper', args: [] }],
    },
  ]),
  mkUnit(OTHER_SVC, role('function'), 'service', [
    { name: 'run', params: [{ name: 'cmd', type: 'CollectCmd' }], returns: 'void' },
  ]),
  mkUnit(MAPPER, role('foundation'), 'repository', [
    { name: 'selectPage', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'Page<StockPoolPO>' },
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
  {
    id: 'e-collect',
    projectId: 'p',
    stack: 'java',
    kind: 'http',
    label: 'POST /api/pools/collect',
    path: '/api/pools/collect',
    method: 'POST',
    ownerUnitId: CTRL,
    handler: 'collect',
    directUnitIds: [],
  },
];

/**
 * ★ 文件级引用边 —— **Controller 引用了两个 service**。
 *   类级 BFS 会把两个都拉进来。
 */
const links: Link[] = [
  { from: CTRL, to: SVC, kind: 'code', confidence: 1 },
  { from: CTRL, to: OTHER_SVC, kind: 'code', confidence: 1 },
  { from: SVC, to: MAPPER, kind: 'code', confidence: 1 },
];

/**
 * ★ 方法级边 —— **list() 只调 PoolService#list**。
 *   collect() → CollectTaskService#run 是**另一条**链路。
 */
const methodEdges: MethodEdge[] = [
  { from: `${CTRL}#list`, to: `${SVC}#list`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${MAPPER}#selectPage`, confidence: 0.9, via: 'resolved' },
  { from: `${CTRL}#collect`, to: `${OTHER_SVC}#run`, confidence: 0.9, via: 'resolved' },
];

const opts = { units, links, entries, chains: [], methodEdges, tables: [] };

describe('★ v18 回归 —— 选中一个方法只看这个方法的链路', () => {
  it('★ 选中 Controller#list —— 不该出现 collect() 的那条链路', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★ 本方法链路上的（v30：**类框**里的槽位）
    expect(hasOnChainMethod(v, SVC, 'list')).toBe(true);
    expect(hasOnChainMethod(v, MAPPER, 'selectPage')).toBe(true);

    // ★★★ 核心断言 —— 另一个方法的链路不能出现 ★★★
    //
    // ★ v30：类去重后「其它方法」是**同一个框里的灰显槽位** ——
    //   所以判据从「没有这个节点」变成
    //   「这个方法**不在链路上**」（不是中心方法、也不是 onChain 兄弟）。
    expect(hasOnChainMethod(v, OTHER_SVC, 'run')).toBe(false);
    expect(ids).not.toContain(OTHER_SVC);
    expect(hasOnChainMethod(v, CTRL, 'collect')).toBe(false);
  });

  it('★ 选中 Controller#collect —— 不该出现 list() 的那条链路', () => {
    const v = buildRelations(`${CTRL}#collect`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    expect(hasOnChainMethod(v, OTHER_SVC, 'run')).toBe(true);
    // ★★ list() 的链路不能出现
    expect(hasOnChainMethod(v, SVC, 'list')).toBe(false);
    expect(ids).not.toContain(SVC);
    expect(ids).not.toContain(MAPPER);
  });

  it('★ 入口中心 —— 只接这条接口的链路，不接同一个 Controller 的其它接口', () => {
    const v = buildRelations('entry:e-pools', opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★ 本接口的链路
    expect(hasOnChainMethod(v, SVC, 'list')).toBe(true);

    // ★★★ 核心断言 —— 同 Controller 的另一个接口的链路不能出现 ★★★
    expect(ids).not.toContain(OTHER_SVC);
    expect(hasOnChainMethod(v, CTRL, 'collect')).toBe(false);
  });

  it('★ 入口中心 —— 中心框是入口框，handler 方法在 depth 1', () => {
    const v = buildRelations('entry:e-pools', opts)!;

    // ★ 中心是入口框
    expect(v.center.kind).toBe('entry');
    expect(v.center.id).toBe('entry:e-pools');
    expect(v.center.label).toBe('GET /api/pools');

    // ★ handler 方法框在 depth 1
    //
    // ★ v30：框是**类框**（`kind: 'unit'`，id 是类 id）——
    //   handler 方法是框里**高亮的那个槽位**（`method`）。
    const handler = v.nodes.find((n) => n.id === CTRL)!;
    expect(handler).toBeDefined();
    expect(handler.kind).toBe('unit');
    expect(handler.method?.name).toBe('list');
    expect(handler.depth).toBe(1);

    // ★ 入口 → handler 的边
    const edge = findEdge(v, 'entry:e-pools', CTRL);
    expect(edge).toBeDefined();
    expect(edge!.kind).toBe('http');
    expect(edge!.via).toBe('/api/pools');
  });

  it('★ 入口中心 —— 另一个接口走它自己的链路', () => {
    const v = buildRelations('entry:e-collect', opts)!;
    const ids = v.nodes.map((n) => n.id);

    expect(hasOnChainMethod(v, OTHER_SVC, 'run')).toBe(true);
    // ★★ list() 的链路不能出现
    expect(hasOnChainMethod(v, SVC, 'list')).toBe(false);
    expect(ids).not.toContain(SVC);
    expect(ids).not.toContain(MAPPER);
  });

  it('★ 入口中心 —— 有链路时走 v8 的合并视图（保留 Controller 全部方法）', () => {
    // ★ 构造一条链路 —— 有链路时不该走方法级兜底
    const chain = {
      id: 'e-pools',
      entryId: 'e-pools',
      projectId: 'p',
      label: 'GET /api/pools',
      path: '/api/pools',
      method: 'GET',
      layers: [
        {
          unitId: CTRL,
          layer: 'entry' as const,
          label: 'PoolController',
          file: 'src/PoolController.java',
          next: [],
        },
        {
          unitId: SVC,
          layer: 'function' as const,
          label: 'PoolService',
          file: 'src/PoolService.java',
          next: [],
        },
      ],
      satellites: [],
    } as never;

    const v = buildRelations('entry:e-pools', { ...opts, chains: [chain] })!;

    // ★ v8：入口框与 Controller 框**合并** —— 不该有独立的 entry 节点
    expect(v.nodes.filter((n) => n.kind === 'entry')).toHaveLength(0);

    // ★ Controller 框存在，承载这个接口的链路
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl).toBeDefined();
    expect(ctrl.layer).toBe('entry');
    // ★ 路由串降级成副标题
    expect(ctrl.sub).toContain('GET /api/pools');
  });
});
