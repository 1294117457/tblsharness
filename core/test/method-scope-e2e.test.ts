import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { MethodEdge } from '../src/kernel/ir/index.js';
import { findEdgeWithMethod, hasMethod, hasOnChainMethod, methodNamesOf } from './helpers/mergeClasses.js';

/**
 * ★★★ v18 端到端：**复刻用户报告的场景**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 用户的原始数据（贴出来的 console 输出）
 * ══════════════════════════════════════════════════════════════
 *
 *   center: {id: "entry:backend:http:POST /api/pools", kind: "entry", ...}
 *   edges:
 *     [0]  PoolController → PoolController          （自环！）
 *     [1]  PoolController → PoolService
 *     [2]  PoolController → CollectTaskService      ← ★ 不该出现
 *     [3]  PoolController → CollectTaskValidator    ← ★ 不该出现
 *     [4]  PoolController → CollectorCatalog        ← ★ 不该出现
 *     [5]  PoolController → PoolConverter           ← ★ 不该出现
 *     [6]  PoolController → StockPoolMapper
 *     [7]  PoolController → StockInfoService        ← ★ 不该出现
 *     [8]  PoolController → PoolMemberMapper
 *     ...
 *
 *   nodes: 14 个**类**节点（不是方法节点）
 *
 *   ★★★ 症状解读 ★★★
 *
 *   ① `kind: "unit"` —— 全是**类**节点，不是方法节点
 *      → 说明内核走的是**类级**分支，不是方法级。
 *
 *   ② `PoolController → X` 的边 —— 类级 BFS 的文件级引用边。
 *
 *   ③ 那些「不该出现」的 service —— 它们是 Controller **其它方法**调的。
 *
 *   ★ 结论：这是**类级中心**的结果 —— 说明传进去的 id **不带 `#`**。
 *         即：Web 层把「方法项」降级成了「单元项」。
 */

const CTRL = 'backend:java:PoolController';
const SVC = 'backend:java:PoolService';
const COLLECT_SVC = 'backend:java:CollectTaskService';
const VALIDATOR = 'backend:java:CollectTaskValidator';
const CATALOG = 'backend:java:CollectorCatalog';
const CONVERTER = 'backend:java:PoolConverter';
const STOCK_MAPPER = 'backend:java:StockPoolMapper';
const MEMBER_MAPPER = 'backend:java:PoolMemberMapper';
const OP_MAPPER = 'backend:java:PoolOperationMapper';
const INFO_SVC = 'backend:java:StockInfoService';
const STOCK_INFO_MAPPER = 'backend:java:StockInfoMapper';
const SECTOR_MAPPER = 'backend:java:SectorIndexMapper';
const CLIENT = 'backend:java:CollectorClient';
const MARKET_CONVERTER = 'backend:java:MarketConverter';

const mk = (id: string, layer: 'entry' | 'function' | 'foundation', kind: string): CodeUnit =>
  ({
    id,
    projectId: 'backend',
    stack: 'java',
    role:
      layer === 'foundation'
        ? { category: 'component', layer: 'foundation', roleSource: 'fact' }
        : { category: 'component', layer, roleSource: 'fact' },
    fqn: `com.x.${id.split(':').pop()}`,
    file: `src/${id.split(':').pop()}.java`,
    kind,
    belong: 'primary',
  }) as CodeUnit;

/**
 * ★★ 关键：Controller 有 6 个方法。
 *   只有 `create` 调 PoolService；其它方法调别的 service。
 *   ★ 这正是「显示这个 controller 所有方法关联的 service」的成因。
 */
const ctrl = mk(CTRL, 'entry', 'controller');
ctrl.methods = [
  {
    name: 'list',
    params: [],
    returns: 'List<PoolVO>',
    calls: [{ target: 'list', receiver: 'StockInfoService', args: [] }],
  },
  {
    name: 'create',
    params: [{ name: 'cmd', type: 'PoolCmd' }],
    returns: 'Long',
    calls: [{ target: 'create', receiver: 'PoolService', args: [] }],
  },
  {
    name: 'collect',
    params: [],
    returns: 'void',
    calls: [{ target: 'run', receiver: 'CollectTaskService', args: [] }],
  },
  {
    name: 'validate',
    params: [],
    returns: 'void',
    calls: [{ target: 'check', receiver: 'CollectTaskValidator', args: [] }],
  },
  {
    name: 'catalog',
    params: [],
    returns: 'List<Catalog>',
    calls: [{ target: 'all', receiver: 'CollectorCatalog', args: [] }],
  },
  {
    name: 'convert',
    params: [],
    returns: 'PoolVO',
    calls: [{ target: 'toVO', receiver: 'PoolConverter', args: [] }],
  },
];

const units: CodeUnit[] = [
  ctrl,
  mk(SVC, 'function', 'service'),
  mk(COLLECT_SVC, 'function', 'service'),
  mk(VALIDATOR, 'function', 'service'),
  mk(CATALOG, 'function', 'service'),
  mk(CONVERTER, 'function', 'service'),
  mk(INFO_SVC, 'function', 'service'),
  mk(MARKET_CONVERTER, 'function', 'service'),
  mk(STOCK_MAPPER, 'foundation', 'repository'),
  mk(MEMBER_MAPPER, 'foundation', 'repository'),
  mk(OP_MAPPER, 'foundation', 'repository'),
  mk(STOCK_INFO_MAPPER, 'foundation', 'repository'),
  mk(SECTOR_MAPPER, 'foundation', 'repository'),
  mk(CLIENT, 'foundation', 'client'),
];

/** 文件级引用边 —— Controller 引用了**所有** service（类的引用）。 */
const links: Link[] = [
  { from: CTRL, to: SVC, kind: 'code', confidence: 1 },
  { from: CTRL, to: COLLECT_SVC, kind: 'code', confidence: 1 },
  { from: CTRL, to: VALIDATOR, kind: 'code', confidence: 1 },
  { from: CTRL, to: CATALOG, kind: 'code', confidence: 1 },
  { from: CTRL, to: CONVERTER, kind: 'code', confidence: 1 },
  { from: CTRL, to: INFO_SVC, kind: 'code', confidence: 1 },
  { from: CTRL, to: MARKET_CONVERTER, kind: 'code', confidence: 1 },
  { from: CTRL, to: STOCK_MAPPER, kind: 'code', confidence: 1 },
  { from: CTRL, to: MEMBER_MAPPER, kind: 'code', confidence: 1 },
  { from: CTRL, to: OP_MAPPER, kind: 'code', confidence: 1 },
  { from: CTRL, to: STOCK_INFO_MAPPER, kind: 'code', confidence: 1 },
  { from: CTRL, to: SECTOR_MAPPER, kind: 'code', confidence: 1 },
  { from: CTRL, to: CLIENT, kind: 'code', confidence: 1 },
];

/** 方法级边 —— 每个方法只调它自己该调的。 */
const methodEdges: MethodEdge[] = [
  { from: `${CTRL}#create`, to: `${SVC}#create`, confidence: 0.9, via: 'resolved' },
  { from: `${CTRL}#list`, to: `${INFO_SVC}#list`, confidence: 0.9, via: 'resolved' },
  { from: `${CTRL}#collect`, to: `${COLLECT_SVC}#run`, confidence: 0.9, via: 'resolved' },
];

const entries: Entry[] = [
  {
    id: 'backend:http:POST /api/pools',
    projectId: 'backend',
    stack: 'java',
    kind: 'http',
    label: 'POST /api/pools',
    path: '/api/pools',
    method: 'POST',
    ownerUnitId: CTRL,
    handler: 'create',
    directUnitIds: [],
  },
];

const opts = { units, links, entries, chains: [], methodEdges, tables: [] };

describe('v18 端到端 —— 复刻用户报告的场景', () => {
  it('★ 选中 PoolController#create —— 只显示 create 的链路', () => {
    const v = buildRelations(`${CTRL}#create`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★ v30：**类去重** —— 节点恒定是**类框**（`kind: 'unit'`），
    //   同类的多个方法合并进**一个框**，用槽位区分：
    //   `method`（active）= 中心方法，`siblings`（onChain）= 链路上出现过的。
    expect(v.center.kind).toBe('unit');
    expect(v.center.id).toBe(CTRL);
    expect(v.center.method?.name).toBe('create');
    expect(v.nodes.every((n) => n.kind === 'unit' || n.kind === 'entry')).toBe(true);

    // ★ 本方法链路上的
    expect(hasOnChainMethod(v, SVC, 'create')).toBe(true);

    // ★★★ 其它方法的链路全部不该出现 ★★★
    //
    // ★ v30：其它方法的**类**不该进画布 ——
    //   它们只是 Controller 框里的**灰显槽位**（不在链路上）。
    for (const other of [COLLECT_SVC, INFO_SVC]) {
      expect(ids).not.toContain(other);
    }
    // ★ Controller 的其它方法**不在链路上**（灰显而已）
    for (const other of ['list', 'collect', 'validate', 'catalog', 'convert']) {
      expect(hasOnChainMethod(v, CTRL, other)).toBe(false);
    }
  });

  it('★ 节点数量大幅下降（不再是一屏 14 个类）', () => {
    const v = buildRelations(`${CTRL}#create`, opts)!;

    // ★ 类级中心会有 14+ 个节点；方法级只有 2 个
    expect(v.nodes.length).toBeLessThanOrEqual(3);
  });

  it('★ 边带方法名（`create() → create()`）', () => {
    const v = buildRelations(`${CTRL}#create`, opts)!;
    //
    // ★ v30：边的端点是**类 id** —— 用 `findEdgeWithMethod` 找那条
    //   带方法信息的类边。
    const edge = findEdgeWithMethod(v, CTRL, SVC, 'create', 'create');

    expect(edge).toBeDefined();
    expect(edge!.method).toEqual({ from: 'create', to: 'create' });
  });

  it('★ v30：同类的多个方法合并成**一个框**，框里有槽位', () => {
    const v = buildRelations(`${CTRL}#create`, opts)!;

    // ★ Controller 只出现**一次**（类去重）
    const ctrlNodes = v.nodes.filter((n) => n.id === CTRL);
    expect(ctrlNodes).toHaveLength(1);

    // ★ 框里列出了这个类的全部方法
    expect(methodNamesOf(ctrlNodes[0]).sort()).toEqual(
      ['catalog', 'collect', 'convert', 'create', 'list', 'validate'].sort(),
    );
    // ★ 其中只有 `create` 在链路上（中心方法）
    expect(hasMethod(v, CTRL, 'list')).toBe(true);
    expect(hasOnChainMethod(v, CTRL, 'list')).toBe(false);
  });

  it('★ 对照：类级中心（不带 #）—— 确实会拉进所有 service', () => {
    // ★ 这就是用户之前看到的画面 —— 用来证明 bug 的存在
    const v = buildRelations(CTRL, opts)!;
    const ids = v.nodes.map((n) => n.id);

    expect(ids).toContain(COLLECT_SVC);
    expect(ids).toContain(VALIDATOR);
    expect(ids).toContain(CATALOG);
  });
});
