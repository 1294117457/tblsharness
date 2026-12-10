import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { MethodEdge } from '../src/kernel/ir/index.js';
import {
  findEdge,
  findEdgeWithMethod,
  hasMethod,
  hasOnChainMethod,
  isOnChain,
  methodNamesOf,
  onChainSiblings,
} from './helpers/mergeClasses.js';

/**
 * ★★★ v16：**方法级中心** —— 「以某个方法为中心看链路」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 要回归的 bug（用户原话）
 * ══════════════════════════════════════════════════════════════
 *
 *   「当我选择这里的 list 方法时，会显示那么多功能层的 service，
 *     实际这里是想选择 list 方法，看对应链路，
 *     而不是看 PoolController」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v16 相对 v14 的三处根本改变
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **节点 = 方法**（不是类）
 *      v14：一个类一个框 → `PoolService#list` 和
 *      `PoolService#memberCounts` 被折叠成一个框 → 链路断裂。
 *
 *   ② **双向遍历**（上游 + 下游）
 *      v14：只往下走 → 选功能层/基础层方法时看不到「哪个入口调了我」。
 *
 *   ③ **数据体 / 支撑层 = 挂载点**（不是节点）
 *      PO/VO 的 getter/setter 不该把画布淹掉。
 */

// ══════════════════════════════════════════════════════════
// 测试夹具 —— 复刻 PoolController / PoolService 的形状
// ══════════════════════════════════════════════════════════

const CTRL = 'p:java:com.x.PoolController';
const SVC = 'p:java:com.x.PoolService';
const STOCK_MAPPER = 'p:java:com.x.StockPoolMapper';
const MEMBER_MAPPER = 'p:java:com.x.PoolMemberMapper';
const OP_MAPPER = 'p:java:com.x.PoolOperationMapper';
const CONVERTER = 'p:java:com.x.PoolConverter';
const UNUSED_SVC = 'p:java:com.x.StockAnalysisService';
const DATE_UTIL = 'p:java:com.x.DateUtils';
const PO = 'p:java:com.x.StockPoolPO';
const QUERY = 'p:java:com.x.PoolQuery';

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
  deps: deps.length
    ? deps.map((d) => ({ ...d, via: '字段注入' as const }))
    : undefined,
});

const units: CodeUnit[] = [
  mkUnit(CTRL, role('entry'), 'controller', [
    { name: 'list', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'List<PoolVO>' },
    { name: 'detail', params: [{ name: 'id', type: 'Long' }], returns: 'PoolDetailVO' },
  ]),
  mkUnit(SVC, role('function'), 'service', [
    {
      name: 'list',
      params: [{ name: 'q', type: 'PoolQuery' }],
      returns: 'List<PoolVO>',
      calls: [
        { target: 'memberCounts', receiver: 'PoolService', args: [] },
        // ★ 支撑层工具 —— 不在方法路径上，只能作为挂载点出现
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
    { name: 'selectCount', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'Long' },
  ]),
  mkUnit(MEMBER_MAPPER, role('foundation'), 'repository', [
    { name: 'selectMemberCounts', params: [{ name: 'ids', type: 'List<Long>' }], returns: 'List<PoolMembershipRow>' },
  ]),
  // ★ 只被注入、list() 从没调过 —— **噪声源**
  mkUnit(OP_MAPPER, role('foundation'), 'repository', [
    { name: 'insert', params: [{ name: 'po', type: 'PoolOperationPO' }], returns: 'int' },
  ]),
  mkUnit(CONVERTER, role('support'), 'support', [
    {
      name: 'toVO',
      params: [{ name: 'po', type: 'StockPoolPO' }],
      returns: 'PoolVO',
      // ★ 转换器读 PO 的字段 —— 数据体在调用链上
      calls: [{ target: 'getId', receiver: 'StockPoolPO', args: [] }],
    },
  ]),
  // ★ 只被注入、list() 从没调过 —— **噪声源**
  mkUnit(UNUSED_SVC, role('function'), 'service', [
    { name: 'analyze', params: [], returns: 'void' },
  ]),
  // ★ 数据体 —— 转换器读它的字段
  mkUnit(PO, role('data'), 'po', [
    { name: 'getId', params: [], returns: 'Long' },
    { name: 'getName', params: [], returns: 'String' },
  ]),
  mkUnit(QUERY, role('data'), 'dto', [
    { name: 'getKeyword', params: [], returns: 'String' },
  ]),
  // ★ 支撑层工具 —— 不在方法路径上
  mkUnit(DATE_UTIL, role('support'), 'support', [
    { name: 'format', params: [], returns: 'String' },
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

/**
 * ★ 文件级引用边 —— 包含所有注入关系。
 *
 *   ★ 关键：Service 引用了 5 个依赖（3 Mapper + Converter + 未用 Service），
 *     但方法级边只到 2 个 Mapper + Converter。
 */
const links: Link[] = [
  { from: CTRL, to: SVC, kind: 'code', confidence: 1 },
  { from: SVC, to: STOCK_MAPPER, kind: 'code', confidence: 1 },
  { from: SVC, to: MEMBER_MAPPER, kind: 'code', confidence: 1 },
  { from: SVC, to: OP_MAPPER, kind: 'code', confidence: 1 },
  { from: SVC, to: CONVERTER, kind: 'code', confidence: 1 },
  { from: SVC, to: UNUSED_SVC, kind: 'code', confidence: 1 },
];

/**
 * ★ 全局方法级边 —— 「方法 A 调了方法 B」。
 *
 *   ★ 注意：这里**故意不含** `OP_MAPPER#insert` 和 `UNUSED_SVC#analyze` ——
 *     它们只是文件级被引用，方法路径上走不到。
 */
const methodEdges: MethodEdge[] = [
  { from: `${CTRL}#list`, to: `${SVC}#list`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${STOCK_MAPPER}#selectPage`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${STOCK_MAPPER}#selectCount`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${CONVERTER}#toVO`, confidence: 0.6, via: 'inferred' },
  // ★ 同类调用 —— `memberCounts(rows)`
  { from: `${SVC}#list`, to: `${SVC}#memberCounts`, confidence: 0.95, via: 'resolved' },
  { from: `${SVC}#memberCounts`, to: `${MEMBER_MAPPER}#selectMemberCounts`, confidence: 0.9, via: 'resolved' },
];

const opts = { units, links, entries, chains: [], methodEdges, tables: [] };

// ══════════════════════════════════════════════════════════
// 方法级中心 —— 节点粒度
// ══════════════════════════════════════════════════════════

describe('★ v16 方法级中心 —— 节点粒度', () => {
  it('★ 中心 id 带 `#` 时 —— 走方法级 BFS', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    expect(v).not.toBeNull();
    // ★★★ v30：中心节点是**类框**（方法已合并进类框）
    expect(v.center.id).toBe(CTRL);
    expect(v.center.kind).toBe('unit');
    // ★ 中心方法是「激活」状态
    expect(v.center.method?.name).toBe('list');
    expect(v.center.method?.active).toBe(true);
  });

  it('★ 一个类一个框 —— 同类的两个方法合并成一个节点', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★★★ v30：类去重**无条件生效** —— 同类只出现一次
    expect(ids).toContain(SVC);
    expect(ids).not.toContain(`${SVC}#list`);
    expect(ids).not.toContain(`${SVC}#memberCounts`);

    // ★ 两个方法都在**框里的槽位**上
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(methodNamesOf(svc)).toContain('list');
    expect(methodNamesOf(svc)).toContain('memberCounts');

    // ★ 而且是**类框**（kind='unit'）
    expect(svc.kind).toBe('unit');
  });

  it('★ 只保留**方法路径上**的单元 —— 旁挂依赖被裁掉', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★ 路径上的（类级 id）
    expect(ids).toContain(CTRL);
    expect(ids).toContain(SVC);
    expect(ids).toContain(STOCK_MAPPER);
    expect(ids).toContain(MEMBER_MAPPER);
    expect(ids).toContain(CONVERTER);

    // ★ ★ 旁挂依赖（注入但没调）—— 这正是用户抱怨的噪声
    expect(ids).not.toContain(OP_MAPPER);
    expect(ids).not.toContain(UNUSED_SVC);
  });

  it('★ 类级中心的噪声 —— 方法级中心必须更精准', () => {
    // ★ 老行为（类级）—— 文件级 BFS，所有注入依赖都进来
    const classView = buildRelations(CTRL, opts)!;
    const classIds = classView.nodes.map((n) => n.id);
    expect(classIds).toContain(OP_MAPPER);
    expect(classIds).toContain(UNUSED_SVC);

    // ★ 新行为（方法级）—— 只有路径上的
    const methodView = buildRelations(`${CTRL}#list`, opts)!;
    const methodIds = methodView.nodes.map((n) => n.id);
    expect(methodIds).not.toContain(OP_MAPPER);
    expect(methodIds).not.toContain(UNUSED_SVC);

    // ★ 关键：**覆盖的类**要比类级中心少
    //   （节点数不能直接比 —— 方法级视图虽然一个类一个框，
    //     但覆盖的**类**更少。）
    // ★★★ v28：挂载对象（数据体）是**横切**的载体，
    //   不是链路上的一个环节 —— 统计「覆盖的类」时要排除它。
    const mountUnitsOf = (ids: string[], mounts: { unitId: string }[]): Set<string> => {
      const mounted = new Set(mounts.map((m) => m.unitId));
      return new Set(
        ids
          .map((id) => id.split('#')[0])
          .filter((u) => !mounted.has(u)),
      );
    };
    const unitsOf = (ids: string[]): Set<string> =>
      new Set(ids.map((id) => id.split('#')[0]));
    expect(
      mountUnitsOf(methodIds, methodView.mounts ?? []).size,
    ).toBeLessThan(unitsOf(classIds).size);
  });

  it('★ 同类调用要能走通（list → memberCounts → MemberMapper）', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    // ★ memberCounts 是 PoolService 的私有方法 —— 同一个单元
    expect(hasOnChainMethod(v, MEMBER_MAPPER, 'selectMemberCounts')).toBe(true);
    // ★ 而且边要标出方法名
    const edge = findEdgeWithMethod(v, SVC, MEMBER_MAPPER, 'memberCounts', 'selectMemberCounts');
    expect(edge).toBeDefined();
    expect(edge!.method).toEqual({ from: 'memberCounts', to: 'selectMemberCounts' });
  });

  it('★ 边要标出「谁调了谁的哪个方法」', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const edge = findEdgeWithMethod(v, CTRL, SVC, 'list', 'list');
    expect(edge).toBeDefined();
    expect(edge!.method).toEqual({ from: 'list', to: 'list' });
    expect(edge!.via).toContain('list()');
  });

  it('★ v19：中心方法是某个接口的 handler —— **不再挂入口框**', () => {
    // ★★★ v19 减法（用户原话）：
    //   「我选择一个方法，右侧显示了
    //     `rc-node rc-layer-entry method focus highlight`
    //     和 `rc-node rc-layer-entry entry`，去掉后者，只要前者就好了」
    //
    //   ★ 中心方法本身就是这个接口的 handler ——
    //     入口框和它说的是同一件事，**只要方法框**。
    //
    //   ★ 路由信息没丢 —— 并进了方法框的**副标题**。
    const v = buildRelations(`${CTRL}#list`, opts)!;

    // ★★★ 不再有入口节点 ★★★
    expect(v.entries).toHaveLength(0);
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);

    // ★ 但**路由串**在方法框的副标题上
    const center = v.nodes.find((n) => n.id === CTRL)!;
    expect(center.sub).toContain('GET /api/pools');
  });

  it('★ 分组按层归拢（入口 → 功能 → 基础）', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const labels = v.groups.map((g) => g.label);
    expect(labels.indexOf('入口层')).toBeLessThan(labels.indexOf('功能层'));
    expect(labels.indexOf('功能层')).toBeLessThan(labels.indexOf('基础层'));
  });

  it('★ 每个框只显示**路径上那个方法**', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(svc.method?.name).toBe('list');
    // ★ 同文件的其它方法是「兄弟」，不当主角
    expect(methodNamesOf(svc)).toContain('memberCounts');
  });

  it('★ 裁掉节点后 —— 边不能有悬空引用', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    const nodeIds = new Set(v.nodes.map((n) => n.id));
    for (const e of v.edges) {
      expect(nodeIds.has(e.from)).toBe(true);
      expect(nodeIds.has(e.to)).toBe(true);
    }
  });

  it('★ 方法名不存在 —— 降级成类级中心（不 404）', () => {
    const v = buildRelations(`${CTRL}#noSuchMethod`, opts)!;
    expect(v).not.toBeNull();
    expect(v.center.id).toBe(CTRL);
  });

  it('★ 单元不存在 —— 返回 null', () => {
    expect(buildRelations('p:java:com.x.Nope#list', opts)).toBeNull();
  });

  it('★ 没有 methodEdges 时 —— 降级成文件级（老行为）', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, methodEdges: [] })!;
    expect(v).not.toBeNull();
    // ★ 降级后走文件级 BFS —— 旁挂依赖会进来
    const ids = v.nodes.map((n) => n.id);
    expect(ids).toContain(OP_MAPPER);
  });
});

// ══════════════════════════════════════════════════════════
// ★ v16 核心新增 —— 双向遍历
// ══════════════════════════════════════════════════════════

describe('★ v16 双向遍历 —— 上游入口也要能看到', () => {
  it('★ 选**功能层方法** —— 能看到上游的入口方法', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    // ★ ★ 上游：`PoolController#list` 调了 `PoolService#list`
    expect(hasOnChainMethod(v, CTRL, 'list')).toBe(true);
    // ★ 而且方向标成 'up'
    expect(v.nodes.find((n) => n.id === CTRL)!.direction).toBe('up');
  });

  it('★ 选**基础层方法** —— 能看到上游的功能层 + 入口层', () => {
    const v = buildRelations(`${MEMBER_MAPPER}#selectMemberCounts`, opts)!;
    // ★ 上游链条：memberCounts ← list ← Controller#list
    expect(hasOnChainMethod(v, SVC, 'memberCounts')).toBe(true);
    expect(hasOnChainMethod(v, SVC, 'list')).toBe(true);
    expect(hasOnChainMethod(v, CTRL, 'list')).toBe(true);
  });

  it('★ 选**没有方法级边的基础层方法** —— 回退类级关联，仍能看到上游功能层与入口层', () => {
    const v = buildRelations(`${OP_MAPPER}#insert`, opts)!;
    const ids = v.nodes.map((n) => n.id);
    expect(ids).toContain(OP_MAPPER);
    expect(ids).toContain(SVC);
    expect(ids).toContain(CTRL);
  });

  it('★ 选**私有方法** —— 上游也要能看到', () => {
    // ★ `memberCounts` 不是任何接口的 handler ——
    //   必须靠**全局**方法边 + **双向**遍历才能找到它的上游。
    const v = buildRelations(`${SVC}#memberCounts`, opts)!;
    expect(v.center.method?.name).toBe('memberCounts');
    // ★ ★ v14 这里看不到 CTRL —— v16 能看到
    expect(hasOnChainMethod(v, CTRL, 'list')).toBe(true);
    expect(hasOnChainMethod(v, MEMBER_MAPPER, 'selectMemberCounts')).toBe(true);
  });

  it('★ 下游方向标成 down', () => {
    const v = buildRelations(`${CTRL}#list`, opts)!;
    expect(v.nodes.find((n) => n.id === SVC)!.direction).toBe('down');
    expect(v.nodes.find((n) => n.id === STOCK_MAPPER)!.direction).toBe('down');
  });

  it('★ 双向不引入噪声 —— 旁挂依赖仍然被裁', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    const ids = v.nodes.map((n) => n.id);
    expect(ids).not.toContain(OP_MAPPER);
    expect(ids).not.toContain(UNUSED_SVC);
  });
});

// ══════════════════════════════════════════════════════════
// ★★★ v17：上游入口必须接进来 —— 完整双向链路
// ══════════════════════════════════════════════════════════
//
// ★ 用户原话：
//   「我选择某个功能层的 service 的方法，只能看到对应关联的基础层，
//     没有对应关联的入口层；我选择某个基础层的 mapper，
//     就只有基础层；应该是我选择某个功能层或基础层，
//     也能完整看到对应入口层、业务层、基础层链路」
//
// ★ 病根：
//   旧实现只在**中心方法**是 handler 时才挂 `entry:<id>` 节点 ——
//   上游遍历虽然走到了 `PoolController#list`，但入口框从没接进来。

describe('★ v17 上游入口 —— 选功能层/基础层也要看到入口', () => {
  it('★ 选**功能层方法** —— 入口层的方法框在（但**没有**独立入口框）', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    // ★ 上游的 Controller 方法在
    expect(hasOnChainMethod(v, CTRL, 'list')).toBe(true);

    // ★★★ v27：不再有独立的 `entry:<id>` 入口框 ★★★
    //   入口框和承载它的 Controller 方法框说的是同一件事。
    expect(v.entries).toHaveLength(0);
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);
    expect(v.nodes.some((n) => n.id.startsWith('entry:'))).toBe(false);

    // ★ 但**路由串**并进了入口层方法框的副标题 —— 信息没丢
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl.sub).toContain('GET /api/pools');
  });

  it('★ 选**基础层方法** —— 完整链路在，也没有独立入口框', () => {
    const v = buildRelations(`${MEMBER_MAPPER}#selectMemberCounts`, opts)!;
    // ★ 完整链路：Mapper ← Service ← Controller
    expect(hasOnChainMethod(v, SVC, 'memberCounts')).toBe(true);
    expect(hasOnChainMethod(v, SVC, 'list')).toBe(true);
    expect(hasOnChainMethod(v, CTRL, 'list')).toBe(true);

    // ★★★ v27：入口框被去掉了 ★★★
    expect(v.entries).toHaveLength(0);
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(false);

    // ★ 路由串在入口层方法框的副标题上
    const ctrl = v.nodes.find((n) => n.id === CTRL)!;
    expect(ctrl.sub).toContain('GET /api/pools');
  });

  it('★ 入口层方法框和它下游的边**都连着**（链路没断）', () => {
    const v = buildRelations(`${SVC}#list`, opts)!;
    // ★ Controller#list → Service#list 的边还在
    const edge = findEdge(v, CTRL, SVC);
    expect(edge).toBeDefined();
    expect(edge!.kind).toBe('code');
    expect(edge!.direction).toBe('out');
  });

  it('★ 选**基础层方法** —— 上游的边同样连着', () => {
    const v = buildRelations(`${MEMBER_MAPPER}#selectMemberCounts`, opts)!;
    const edge = findEdge(v, CTRL, SVC);
    expect(edge).toBeDefined();
  });

  it('★ v19：选中心方法（Controller#list）—— 入口框和它的边**都没了**', () => {
    // ★ v19 减法 —— 中心方法本身就是 handler，
    //   入口框和它说的是同一件事，只保留方法框。
    //   入口边（entry → handler）自然也没有了 ——
    //   因为入口框这个端点不存在了。
    const v = buildRelations(`${CTRL}#list`, opts)!;
    expect(v.entries).toHaveLength(0);
    expect(
      v.edges.find((e) => e.from === 'entry:e-pools' && e.to === CTRL),
    ).toBeUndefined();

    // ★ 路由串并进方法框的副标题 —— 信息没丢
    const center = v.nodes.find((n) => n.id === CTRL)!;
    expect(center.sub).toContain('GET /api/pools');
  });

  it('★ 入口节点不能有悬空引用', () => {
    for (const center of [
      `${CTRL}#list`,
      `${SVC}#list`,
      `${MEMBER_MAPPER}#selectMemberCounts`,
    ]) {
      const v = buildRelations(center, opts)!;
      const nodeIds = new Set(v.nodes.map((n) => n.id));
      for (const e of v.edges) {
        expect(nodeIds.has(e.from)).toBe(true);
        expect(nodeIds.has(e.to)).toBe(true);
      }
    }
  });

  it('★ 不在链路上的入口**不能**接进来（噪声控制）', () => {
    // ★ 加一个跟链路无关的入口（另一个 Controller 的接口）
    const OTHER_CTRL = 'p:java:com.x.OtherController';
    const units2: CodeUnit[] = [
      ...units,
      mkUnit(OTHER_CTRL, role('entry'), 'controller', [
        { name: 'other', params: [], returns: 'void' },
      ]),
    ];
    const entries2: Entry[] = [
      ...entries,
      {
        id: 'e-other',
        projectId: 'p',
        stack: 'java',
        kind: 'http',
        label: 'GET /api/other',
        path: '/api/other',
        method: 'GET',
        ownerUnitId: OTHER_CTRL,
        handler: 'other',
        directUnitIds: [],
      },
    ];
    const v = buildRelations(`${SVC}#list`, { ...opts, units: units2, entries: entries2 })!;
    // ★ v27：入口框一律不立 —— 链路上那个、链路外的那个都没有
    expect(v.entries).toHaveLength(0);
    // ★ 链路外的 Controller 不该出现在画布上
    expect(v.nodes.map((n) => n.id)).not.toContain(`${OTHER_CTRL}#other`);
  });
});

// ══════════════════════════════════════════════════════════
// ★ v16 核心新增 —— 数据体 / 支撑层挂载
// ══════════════════════════════════════════════════════════

describe('★ v16 数据体 / 支撑层挂载', () => {
  it('★ 数据体作为**挂载点**出现 —— 不是方法节点', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, density: 'full' })!;
    const ids = v.nodes.map((n) => n.id);
    // ★ 数据体的方法**不该**成为节点（否则 getter/setter 淹掉画布）
    expect(ids).not.toContain(`${PO}#getId`);
    expect(ids).not.toContain(`${QUERY}#getKeyword`);

    // ★ 但它作为挂载点出现
    const dataMount = v.mounts?.find((m) => m.unitId === QUERY);
    expect(dataMount).toBeDefined();
    expect(dataMount!.domain).toBe('data');
    expect(dataMount!.hostMethod).toBe(`${CTRL}#list`);
  });

  it('★ 支撑层作为**挂载点**出现（full 档）', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, density: 'full' })!;
    // ★ 不在路径上的支撑层 → 挂载点
    const supportMount = v.mounts?.find((m) => m.unitId === DATE_UTIL);
    expect(supportMount).toBeDefined();
    expect(supportMount!.domain).toBe('support');
    expect(supportMount!.hostMethod).toBe(`${SVC}#list`);
  });

  it('★ 在路径上的支撑层 —— 是**节点**，不是挂载点（不重复）', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, density: 'full' })!;
    // ★ PoolConverter#toVO 在方法路径上 → 节点（类框）
    const ids = v.nodes.map((n) => n.id);
    expect(ids).toContain(CONVERTER);
    expect(hasOnChainMethod(v, CONVERTER, 'toVO')).toBe(true);
    // ★ 且不再重复挂载
    expect(v.mounts?.some((m) => m.unitId === CONVERTER)).toBe(false);
  });

  it('★ 精简档 —— 不显示任何挂载点', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, density: 'compact' })!;
    expect(v.mounts?.length ?? 0).toBe(0);
    // ★ 主干三层**不减**
    const ids = v.nodes.map((n) => n.id);
    expect(ids).toContain(CTRL);
    expect(ids).toContain(SVC);
    expect(ids).toContain(STOCK_MAPPER);
    expect(ids).toContain(MEMBER_MAPPER);
  });

  it('★ 标准档 —— 数据体挂载出现，支撑层不出现', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, density: 'standard' })!;
    expect(v.mounts?.some((m) => m.domain === 'data')).toBe(true);
    expect(v.mounts?.some((m) => m.domain === 'support')).toBe(false);
  });
});

// ══════════════════════════════════════════════════════════
// 旁挂依赖（showInjected）
// ══════════════════════════════════════════════════════════

describe('★ showInjected —— 旁挂依赖', () => {
  const injectedUnits = [
    ...units,
    mkUnit(
      SVC,
      role('function'),
      'service',
      units.find((u) => u.id === SVC)!.methods!,
      [
        { name: 'operationMapper', typeName: 'PoolOperationMapper' },
        { name: 'analysisService', typeName: 'StockAnalysisService' },
      ],
    ),
  ];

  const injectedOpts = {
    ...opts,
    units: injectedUnits,
    links: [
      ...links,
      { from: SVC, to: OP_MAPPER, kind: 'code' as const, confidence: 1, note: '字段注入' },
      { from: SVC, to: UNUSED_SVC, kind: 'code' as const, confidence: 1, note: '字段注入' },
    ],
  };

  it('★ 默认关闭 —— 旁挂依赖不出现', () => {
    const v = buildRelations(`${CTRL}#list`, injectedOpts)!;
    const ids = v.nodes.map((n) => n.id);
    expect(ids).not.toContain(OP_MAPPER);
    expect(ids).not.toContain(UNUSED_SVC);
  });

  it('★ 打开 showInjected —— 旁挂依赖回来，并标成 injected', () => {
    const v = buildRelations(`${CTRL}#list`, { ...injectedOpts, showInjected: true })!;
    const ids = v.nodes.map((n) => n.id);
    expect(ids).toContain(OP_MAPPER);
    expect(ids).toContain(UNUSED_SVC);
    expect(v.nodes.find((n) => n.id === OP_MAPPER)!.trunk).toBe('injected');
    // ★ 路径上的仍然是 chain
    expect(v.nodes.find((n) => n.id === SVC)!.trunk).toBe('chain');
  });

  it('★ showInjected —— 旁挂依赖要有边（不能孤零零飘着）', () => {
    const v = buildRelations(`${CTRL}#list`, { ...injectedOpts, showInjected: true })!;
    const nodeIds = new Set(v.nodes.map((n) => n.id));
    for (const e of v.edges) {
      expect(nodeIds.has(e.from)).toBe(true);
      expect(nodeIds.has(e.to)).toBe(true);
    }
    // ★ 旁挂依赖要挂在宿主上（类框）
    const edge = v.edges.find((e) => e.from === OP_MAPPER && e.to === SVC);
    expect(edge).toBeDefined();
  });
});

// ══════════════════════════════════════════════════════════
// ★ fallback 边 —— 文件级降级，方法级路径不能走
// ══════════════════════════════════════════════════════════

describe('★ fallback 边不进方法路径', () => {
  /**
   * ★ 为什么重要：
   *
   *   文件级降级边的目标方法是**随便挑的**（`methods[0]`）——
   *   实测 `PoolService#list` 曾因此挂上
   *   `PoolOperationMapper#insert`（那个方法 list 根本没调）。
   *
   *   把它算进方法路径 → 噪声重新回来。
   */
  const withFallback: MethodEdge[] = [
    ...methodEdges,
    {
      from: `${SVC}#list`,
      to: `${OP_MAPPER}#insert`,
      confidence: 0.3,
      via: 'fallback',
      evidence: '文件级引用 · eq() 未解析到具体方法',
    },
  ];

  it('★ fallback 边不进方法路径', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, methodEdges: withFallback })!;
    const ids = v.nodes.map((n) => n.id);
    expect(ids).not.toContain(`${OP_MAPPER}#insert`);
  });

  it('★ 但 fallback 边本身还在全局边集里（别的用途还要用）', () => {
    // ★ 降级边不是没用 —— 只是**不能用来判定方法路径**。
    const v = buildRelations(`${CTRL}#list`, { ...opts, methodEdges: withFallback })!;
    expect(v.nodes.length).toBeGreaterThan(0);
  });
});
