import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { MethodEdge } from '../src/kernel/ir/index.js';
import {
  findEdge,
  findEdgeWithMethod,
  hasOnChainMethod,
  onChainSiblings,
} from './helpers/mergeClasses.js';

/**
 * ★★★ v23：**方向纯净 + 兄弟剪枝** 回归测试。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 要回归的 bug（用户原话）
 * ══════════════════════════════════════════════════════════════
 *
 *   「当我选择 PoolController 的 list 方法时，
 *     会显示那么多功能层的 service」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 根因（实测 Attribution_Analysis 工程）
 * ══════════════════════════════════════════════════════════════
 *
 *   旧 BFS 让**每个**前沿节点同时向上下两个方向展开：
 *
 *     PoolController#list
 *        └─ down → PoolConverter#toVO        (d=2)
 *                   └─ up → PoolService#create  (d=3)  ❌ 兄弟方法
 *                   └─ up → PoolService#one     (d=3)  ❌ 兄弟方法
 *                   └─ up → PoolService#patch   (d=3)  ❌ 兄弟方法
 *
 *   ★ 「先往下走到转换器，再从转换器往回走」
 *     —— 凡是调过这个转换器的**其它**方法，全被拉进来。
 *
 * ★ 修法（两条）：
 *   ① **方向纯净** —— 上游链只往上，下游链只往下
 *   ② **兄弟剪枝** —— 上游只走「跨层」的调用者
 */

const CTRL = 'p:java:com.x.PoolController';
const CTRL2 = 'p:java:com.x.OtherController';
const SVC = 'p:java:com.x.PoolService';
const CONV = 'p:java:com.x.PoolConverter';
const STOCK_MAPPER = 'p:java:com.x.StockPoolMapper';
const MEMBER_MAPPER = 'p:java:com.x.PoolMemberMapper';
const PO = 'p:java:com.x.StockPoolPO';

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
    // ★ 兄弟入口 —— 也调了同一个转换器，但**不在 list 这条链路上**
    { name: 'create', params: [], returns: 'PoolVO' },
  ]),
  mkUnit(CTRL2, role('entry'), 'controller', [
    { name: 'other', params: [], returns: 'void' },
  ]),
  mkUnit(SVC, role('function'), 'service', [
    { name: 'list', params: [], returns: 'List<PoolVO>' },
    // ★★★ 兄弟方法 —— 和 `#list` 同层，只因「也调了转换器」而被误拉进来
    { name: 'create', params: [], returns: 'PoolVO' },
    { name: 'patch', params: [], returns: 'PoolVO' },
    { name: 'members', params: [], returns: 'void' },
    // ★ 同类自调用 —— 链路的真实一环
    { name: 'memberCounts', params: [], returns: 'Map<Long,Integer>' },
  ]),
  // ★ 转换器 —— **无层**（category='support'），所以剪枝要靠「有效层序」
  mkUnit(CONV, role('support'), 'support', [
    { name: 'toVO', params: [], returns: 'PoolVO' },
  ]),
  mkUnit(STOCK_MAPPER, role('foundation'), 'repository', [
    { name: 'selectPage', params: [], returns: 'Page<StockPoolPO>' },
    { name: 'selectCount', params: [], returns: 'Long' },
  ]),
  mkUnit(MEMBER_MAPPER, role('foundation'), 'repository', [
    { name: 'selectMemberCounts', params: [], returns: 'List<Row>' },
  ]),
  // ★ 数据体 —— 它的 getter/setter **不该**占路径预算
  mkUnit(PO, role('data'), 'po', [
    { name: 'getId', params: [], returns: 'Long' },
    { name: 'setId', params: [], returns: 'void' },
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
    id: 'e-create',
    projectId: 'p',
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

const links: Link[] = [];

/**
 * ★ 关键边集 —— 复刻真实工程里「兄弟方法也调同一个转换器」的形状。
 */
const methodEdges: MethodEdge[] = [
  { from: `${CTRL}#list`, to: `${SVC}#list`, confidence: 0.9, via: 'resolved' },
  // ★★ 兄弟方法也调同一个转换器 —— 这就是噪声的入口
  { from: `${SVC}#create`, to: `${CONV}#toVO`, confidence: 0.6, via: 'inferred' },
  { from: `${SVC}#patch`, to: `${CONV}#toVO`, confidence: 0.6, via: 'inferred' },
  { from: `${SVC}#members`, to: `${CONV}#toVO`, confidence: 0.6, via: 'inferred' },
  // ★ 链路的真实下游
  { from: `${SVC}#list`, to: `${CONV}#toVO`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${STOCK_MAPPER}#selectPage`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${STOCK_MAPPER}#selectCount`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${SVC}#memberCounts`, confidence: 0.95, via: 'resolved' },
  { from: `${SVC}#memberCounts`, to: `${MEMBER_MAPPER}#selectMemberCounts`, confidence: 0.9, via: 'resolved' },
  // ★ 数据体的 getter —— 不该进路径
  { from: `${CONV}#toVO`, to: `${PO}#getId`, confidence: 0.9, via: 'resolved' },
  { from: `${CONV}#toVO`, to: `${PO}#setId`, confidence: 0.9, via: 'resolved' },
];

const opts = { units, links, entries, chains: [], methodEdges, tables: [] };

describe('★ v23 方向纯净 —— 上游链不会「往回走」', () => {
  it('★★ 选 list —— 兄弟方法**不被拉进来**（核心回归）', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, detail: 'chain' })!;
    const node = v.nodes.find((n) => n.id === SVC)!;

    // ★★★ 核心断言：这三个是「只因调了同一个转换器」而被误拉进来的
    //
    // ★ v30：类去重后，`PoolService` 本身**在**画布上（它是链路的一环）——
    //   但这三个兄弟方法**不在链路上**（只是框里的灰显槽位）。
    expect(node).toBeDefined();
    expect(hasOnChainMethod(v, SVC, 'create')).toBe(false);
    expect(hasOnChainMethod(v, SVC, 'patch')).toBe(false);
    expect(hasOnChainMethod(v, SVC, 'members')).toBe(false);
    expect(onChainSiblings(node)).not.toContain('create');
    expect(onChainSiblings(node)).not.toContain('patch');
    expect(onChainSiblings(node)).not.toContain('members');
  });

  it('★★ 选 list —— 兄弟入口也不被拉进来', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, detail: 'chain' })!;
    // ★ `PoolController#create` 是兄弟入口 —— 不该在链路上
    expect(hasOnChainMethod(v, CTRL, 'create')).toBe(false);
    // ★ 但 `list` 本身在
    expect(hasOnChainMethod(v, CTRL, 'list')).toBe(true);
  });

  it('★ 真实下游**完整保留**', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, detail: 'chain' })!;
    const ids = v.nodes.map((n) => n.id);

    expect(ids).toContain(SVC);
    expect(ids).toContain(CONV);
    expect(ids).toContain(STOCK_MAPPER);
    // ★ 方法级信息也还在 —— 每个类的关键方法都在链路上
    expect(hasOnChainMethod(v, SVC, 'list')).toBe(true);
    expect(hasOnChainMethod(v, CONV, 'toVO')).toBe(true);
    expect(hasOnChainMethod(v, STOCK_MAPPER, 'selectPage')).toBe(true);
    expect(hasOnChainMethod(v, STOCK_MAPPER, 'selectCount')).toBe(true);
  });

  it('★★ 同类调用要能走通（list → memberCounts → MemberMapper）', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, detail: 'chain' })!;

    // ★ `memberCounts` 和 `list` 属于**同一个类** —— 合并进同一个框
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(svc).toBeDefined();
    expect(hasOnChainMethod(v, SVC, 'memberCounts')).toBe(true);
    expect(onChainSiblings(svc)).toContain('memberCounts');

    // ★ 类内自引用记到 `selfRefs`（不画成「自己连自己」的边）
    // ★★★ v31：**结构化** —— `{ from, to }`
    expect(svc.selfRefs!.some((r) => r.from === 'list' && r.to === 'memberCounts')).toBe(true);

    // ★ 但链路**没断** —— `PoolMemberMapper#selectMemberCounts` 照样在，
    //   而且边 `SVC → MEMBER_MAPPER` 上带着方法信息
    expect(v.nodes.map((n) => n.id)).toContain(MEMBER_MAPPER);
    expect(hasOnChainMethod(v, MEMBER_MAPPER, 'selectMemberCounts')).toBe(true);
    const edge = findEdgeWithMethod(v, SVC, MEMBER_MAPPER, 'memberCounts', 'selectMemberCounts');
    expect(edge).toBeDefined();
    expect(edge!.method).toEqual({ from: 'memberCounts', to: 'selectMemberCounts' });
  });

  it('★ 入口只挂**上游那一个**（不是所有 handler）', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, detail: 'chain' })!;
    // ★ 中心方法本身就是 handler → v19 减法：入口框不重复挂
    expect(v.entries).toHaveLength(0);
  });
});

describe('★ v23 数据体方法不进路径', () => {
  it('★ 数据体的 getter/setter 不作为节点出现', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, detail: 'chain' })!;
    const ids = v.nodes.map((n) => n.id);
    // ★ 数据体整个类都不在画布上（更不用说它的 getter/setter）
    expect(ids).not.toContain(PO);
    expect(hasOnChainMethod(v, PO, 'getId')).toBe(false);
    expect(hasOnChainMethod(v, PO, 'setId')).toBe(false);
  });

  it('★ 数据体信息仍然通过**挂载点**承载（拆包泛型 Page<StockPoolPO> 后不展开其方法节点）', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, detail: 'flow' })!;
    expect(v.mounts?.some((m) => m.unitId === PO)).toBe(true);
    expect(hasOnChainMethod(v, PO, 'getId')).toBe(false);
    expect(hasOnChainMethod(v, PO, 'setId')).toBe(false);
  });
});

describe('★ v23 上游方向仍然完整', () => {
  it('★ 选功能层方法 —— 能看到上游入口层', () => {
    const v = buildRelations(`${SVC}#list`, { ...opts, detail: 'chain' })!;
    const ids = v.nodes.map((n) => n.id);
    expect(ids).toContain(CTRL);
    expect(hasOnChainMethod(v, CTRL, 'list')).toBe(true);

    // ★★★ v27：入口框**不接进来**了 ★★★
    //   入口层由 Controller 的**方法框**承载，路由串在它的副标题上。
    expect(v.entries).toHaveLength(0);
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);

    // ★ 上游的方向没丢 —— Controller → Service 的边还在
    expect(findEdge(v, CTRL, SVC)).toBeDefined();
    expect(findEdgeWithMethod(v, CTRL, SVC, 'list', 'list')).toBeDefined();

    // ★ 路由串在入口层方法框的副标题上
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl.sub).toContain('GET /api/pools');
  });

  it('★ 选基础层方法 —— 能看到完整上游链路', () => {
    const v = buildRelations(`${MEMBER_MAPPER}#selectMemberCounts`, {
      ...opts,
      detail: 'chain',
    })!;
    const ids = v.nodes.map((n) => n.id);
    expect(ids).toContain(SVC);
    expect(ids).toContain(CTRL);
    // ★ 上游的方法级信息也在
    expect(hasOnChainMethod(v, SVC, 'memberCounts')).toBe(true);
    expect(hasOnChainMethod(v, CTRL, 'list')).toBe(true);

    // ★ v27：同样没有独立入口框
    expect(v.entries).toHaveLength(0);
  });
});
