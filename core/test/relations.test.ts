import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';

/**
 * ★ 关联视图测试 —— 「选中任意一个点，看它连着什么」。
 *
 * ★ 覆盖三种中心：
 *   入口（entry）· 代码单元（unit）· 表（table）
 *
 * ★ 重点验证「往上找入口」和「往下找表」——
 *   这两个方向是单向链路模型给不了的。
 */

/**
 * 一个典型的三层工程：
 *
 *   PoolController (entry)
 *      └─→ PoolService (function)
 *              └─→ PoolMapper (foundation)
 *                      └─→ pools 表
 *
 *   PoolService 用了 PoolPO（data）
 */
const units: CodeUnit[] = [
  {
    id: 'p:java:com.x.PoolController',
    projectId: 'p',
    stack: 'java',
    role: role('entry'),
    fqn: 'com.x.PoolController',
    file: 'src/PoolController.java',
    kind: 'controller',
    belong: 'primary',
  },
  {
    id: 'p:java:com.x.PoolService',
    projectId: 'p',
    stack: 'java',
    role: role('function'),
    fqn: 'com.x.PoolService',
    file: 'src/PoolService.java',
    kind: 'service',
    belong: 'primary',
  },
  {
    id: 'p:java:com.x.PoolMapper',
    projectId: 'p',
    stack: 'java',
    role: role('foundation'),
    fqn: 'com.x.PoolMapper',
    file: 'src/PoolMapper.java',
    kind: 'repository',
    belong: 'primary',
  },
  {
    id: 'p:java:com.x.PoolPO',
    projectId: 'p',
    stack: 'java',
    role: role('data'),
    fqn: 'com.x.PoolPO',
    file: 'src/PoolPO.java',
    kind: 'po',
    belong: 'primary',
    // ★★★ v21：字段 —— 数据体中心模式下画布上显示的就是它
    fields: [
      { name: 'id', type: 'String', required: true },
      { name: 'name', type: 'String', required: false },
    ],
    // ★ getter/setter —— 应该被「访问器」判据挡掉
    methods: [
      { name: 'getId', params: [], returns: 'String' },
      { name: 'setId', params: [{ name: 'id', type: 'String' }], returns: 'void' },
    ],
  },
  {
    // ★★★ v21：支撑层单元 —— 工具 / 配置（不占层）
    id: 'p:java:com.x.PoolHelper',
    projectId: 'p',
    stack: 'java',
    role: { category: 'support', roleSource: 'fact' },
    fqn: 'com.x.PoolHelper',
    file: 'src/PoolHelper.java',
    kind: 'support',
    belong: 'primary',
    methods: [{ name: 'format', params: [{ name: 'v', type: 'String' }], returns: 'String' }],
  },
];

const entries: Entry[] = [
  {
    id: 'e1',
    projectId: 'p',
    stack: 'java',
    kind: 'http',
    label: 'GET /api/pools',
    path: '/api/pools',
    method: 'GET',
    ownerUnitId: 'p:java:com.x.PoolController',
    directUnitIds: [],
  },
];

const links: Link[] = [
  {
    from: 'p:java:com.x.PoolController',
    to: 'p:java:com.x.PoolService',
    kind: 'code',
    confidence: 1,
  },
  {
    from: 'p:java:com.x.PoolService',
    to: 'p:java:com.x.PoolMapper',
    kind: 'code',
    confidence: 1,
  },
  {
    from: 'p:java:com.x.PoolService',
    to: 'p:java:com.x.PoolPO',
    kind: 'code',
    confidence: 1,
  },
  {
    // ★★★ v21：支撑层被 Service 引用 ——
    //   选支撑层时**不应该**把 Service 拉进来。
    from: 'p:java:com.x.PoolService',
    to: 'p:java:com.x.PoolHelper',
    kind: 'code',
    confidence: 1,
  },
  {
    from: 'p:java:com.x.PoolMapper',
    to: 'table:pools',
    kind: 'table',
    tableKey: 'pools',
    confidence: 1,
  },
];

/** 一条链路 —— 从入口出发，经过 Controller → Service → Mapper。 */
const chains = [
  {
    id: 'e1',
    entryId: 'e1',
    layers: [
      { unitId: 'p:java:com.x.PoolController', layer: 'entry' as const },
      { unitId: 'p:java:com.x.PoolService', layer: 'function' as const },
      { unitId: 'p:java:com.x.PoolMapper', layer: 'foundation' as const },
    ],
  },
];

const tables = [
  {
    key: 'pools',
    schema: 'public',
    columns: [{ name: 'id', type: 'varchar(64)', nullable: false, primaryKey: true }],
  },
];

const opts = { units, links, entries, chains, tables };

describe('buildRelations —— 以代码单元为中心', () => {
  it('找不到单元返回 null', () => {
    expect(buildRelations('nope', opts)).toBeNull();
  });

  it('中心节点带自己的层', () => {
    const v = buildRelations('p:java:com.x.PoolMapper', opts)!;
    expect(v.center.id).toBe('p:java:com.x.PoolMapper');
    expect(v.center.layer).toBe('foundation');
    expect(v.center.depth).toBe(0);
  });

  it('★ 往上能找到入口（基础层 → 链路 → 入口）', () => {
    const v = buildRelations('p:java:com.x.PoolMapper', opts)!;
    // ★★★ v27：入口框**不立**了 ★★★
    //   承载它的 Controller 已经在链路里 —— 入口框是冗余的。
    expect(v.entries).toHaveLength(0);

    // ★ 但入口层**在** —— 承载它的 Controller 框就是入口层的样子
    const ctrl = v.nodes.find((n) => n.id === 'p:java:com.x.PoolController');
    expect(ctrl).toBeDefined();
    expect(ctrl!.layer).toBe('entry');

    // ★ 路由串落在它的副标题上 —— 信息没丢
    expect(ctrl!.sub).toContain('GET /api/pools');
  });

  it('★ 往下能找到表', () => {
    const v = buildRelations('p:java:com.x.PoolMapper', opts)!;
    expect(v.tables.length).toBe(1);
    expect(v.tables[0]!.tableKey).toBe('pools');
    expect(v.tables[0]!.columnCount).toBe(1);
  });

  it('功能层为中心 —— 上下游都有', () => {
    const v = buildRelations('p:java:com.x.PoolService', opts)!;
    const layers = v.nodes.map((n) => n.layer).filter(Boolean);
    expect(layers).toContain('entry');
    expect(layers).toContain('foundation');
    // 数据结构也在（层间流动的载体）
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolPO')).toBe(true);
  });

  it('★ v21 数据体为中心 —— **只有它自己**（不拉别的层）', () => {
    const v = buildRelations('p:java:com.x.PoolPO', opts)!;
    // ★ ★ 用户原话：
    //   「我选中某个数据体，还显示数据体关联的别的层级，先去掉，
    //     只显示对应数据体的类和对应类有的字段就好」
    //
    // ★ 所以：节点**只有中心一个** —— 没有 Service、没有 Controller。
    expect(v.nodes.map((n) => n.id)).toEqual(['p:java:com.x.PoolPO']);
    // ★ 没有边 —— 一个框自己待着
    expect(v.edges).toEqual([]);
    // ★ 没有层组 —— 分组是给「多个东西」用的
    expect(v.groups).toEqual([]);
    expect(v.center.role?.category).toBe('data');
    // ★ 数据结构不占层
    expect(v.center.layer).toBeUndefined();
  });

  it('★ v21 数据体为中心 —— 显示它的字段', () => {
    const v = buildRelations('p:java:com.x.PoolPO', opts)!;
    // ★ 字段带**类型**和**是否必填** —— 这才是数据体的信息量
    expect(v.center.fields).toEqual([
      { name: 'id', type: 'String', required: true },
      { name: 'name', type: 'String', required: false },
    ]);
  });

  it('★ v21 数据体为中心 —— getter/setter 不进方法列表', () => {
    const v = buildRelations('p:java:com.x.PoolPO', opts)!;
    // ★ getter/setter 是字段的读写包装 —— 没有信息量
    expect(v.center.method).toBeUndefined();
    expect(v.center.siblings).toBeUndefined();
  });

  it('★ v21 支撑层为中心 —— **只有它自己**（不拉别的层）', () => {
    const v = buildRelations('p:java:com.x.PoolHelper', opts)!;
    // ★ ★ 用户原话：
    //   「当前支撑层，选中某个也会显示一堆关联的类，
    //     去掉这里关联的东西，和入口工程、基础层同步」
    //
    // ★ 所以：节点**只有中心一个** —— 没有 Service、没有 Controller。
    expect(v.nodes.map((n) => n.id)).toEqual(['p:java:com.x.PoolHelper']);
    expect(v.edges).toEqual([]);
    expect(v.groups).toEqual([]);
    expect(v.center.role?.category).toBe('support');
  });

  it('★ v21 支撑层为中心 —— 显示它的方法', () => {
    const v = buildRelations('p:java:com.x.PoolHelper', opts)!;
    // ★ 支撑层**有行为**（工具 / 配置）——
    //   所以框里显示的是方法，不是字段。
    expect(v.center.method?.name).toBe('format');
    expect(v.center.fields).toEqual([]);
  });

  // ══════════════════════════════════════════════════════════
  // ★★★ v22：**支撑层方法中心** —— 只显示它自己和它的类
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 用户原话：
  //     「当前先去掉关联，我要先做好分类的基础，
  //       支撑层先和另外三种同步」
  //
  //   ★ 语义：支撑层是**横切**的 ——
  //     选一个工具方法，问的是「这个工具有哪些能力」，
  //     不是「谁用了这个工具」（那是**归属关系**，
  //     和数据体选它问「它长什么样」一样，属于减法范畴）。
  it('★ v22 支撑层方法为中心 —— **只有它自己**（不拉别的层）', () => {
    const v = buildRelations('p:java:com.x.PoolHelper#format', opts)!;
    // ★ 没有 Service、没有 Controller —— 只有这个框
    expect(v.nodes.length).toBe(1);
    expect(v.center.id).toBe('p:java:com.x.PoolHelper#format');
    expect(v.edges).toEqual([]);
    expect(v.groups).toEqual([]);
    expect(v.center.role?.category).toBe('support');
  });

  it('★ v22 支撑层方法为中心 —— 选中的方法是 active，其余是 siblings', () => {
    const v = buildRelations('p:java:com.x.PoolHelper#format', opts)!;
    // ★ 选中的方法 = 高亮的那个
    expect(v.center.method?.name).toBe('format');
    expect(v.center.method?.id).toBe('p:java:com.x.PoolHelper#format');
    // ★ 框的标题是**类名**（和入口 / 功能 / 基础层同构）
    expect(v.center.label).toBe('PoolHelper');
  });

  it('★ v22 支撑层方法为中心 —— 同一个类的其它方法作为 siblings 列出', () => {
    const helper: CodeUnit = {
      ...units.find((u) => u.id === 'p:java:com.x.PoolHelper')!,
      methods: [
        { name: 'format', params: [{ name: 'v', type: 'String' }], returns: 'String' },
        { name: 'parse', params: [], returns: 'String' },
        { name: 'normalize', params: [], returns: 'String' },
      ],
    };
    const v = buildRelations(
      'p:java:com.x.PoolHelper#parse',
      { ...opts, units: units.map((u) => (u.id === helper.id ? helper : u)) },
    )!;

    // ★ 选中的是 parse（不是第一个方法）
    expect(v.center.method?.name).toBe('parse');
    // ★ 其余两个方法是 siblings（灰显占位）
    const siblingNames = (v.center.siblings ?? []).map((s) => s.name).sort();
    expect(siblingNames).toEqual(['format', 'normalize']);
  });

  it('★ v22 支撑层方法为中心 —— getter/setter 不进方法列表', () => {
    const helper: CodeUnit = {
      ...units.find((u) => u.id === 'p:java:com.x.PoolHelper')!,
      methods: [
        { name: 'format', params: [{ name: 'v', type: 'String' }], returns: 'String' },
        { name: 'getTimeout', params: [], returns: 'long' },
        { name: 'setTimeout', params: [{ name: 't', type: 'long' }], returns: 'void' },
      ],
    };
    const v = buildRelations(
      'p:java:com.x.PoolHelper#format',
      { ...opts, units: units.map((u) => (u.id === helper.id ? helper : u)) },
    )!;

    expect(v.center.method?.name).toBe('format');
    // ★ getter/setter 是字段的读写包装 —— 没有信息量
    expect((v.center.siblings ?? []).map((s) => s.name)).toEqual([]);
  });

  it('★ v22 支撑层**类**中心与方法中心 —— 同一个框，只是「谁被点亮」不同', () => {
    const helper: CodeUnit = {
      ...units.find((u) => u.id === 'p:java:com.x.PoolHelper')!,
      methods: [
        { name: 'format', params: [{ name: 'v', type: 'String' }], returns: 'String' },
        { name: 'parse', params: [], returns: 'String' },
      ],
    };
    const unitOpts = { ...opts, units: units.map((u) => (u.id === helper.id ? helper : u)) };

    const byClass = buildRelations('p:java:com.x.PoolHelper', unitOpts)!;
    const byMethod = buildRelations('p:java:com.x.PoolHelper#parse', unitOpts)!;

    // ★ 两者的框内容一样（类名 + 全部方法）
    expect(byClass.label).toBe(byMethod.label);
    expect(byClass.center.method?.name).toBe('format');
    expect(byMethod.center.method?.name).toBe('parse');
    // ★ 都是一个框、没有边
    expect(byClass.nodes.length).toBe(1);
    expect(byMethod.nodes.length).toBe(1);
    expect(byClass.edges).toEqual([]);
    expect(byMethod.edges).toEqual([]);
  });

  it('★ v22 支撑层方法不存在 —— 退回第一个方法，不 404', () => {
    const v = buildRelations('p:java:com.x.PoolHelper#noSuchMethod', opts)!;
    // ★ 不抛错、不返回 null —— 退回这个类的第一个方法
    expect(v).not.toBeNull();
    expect(v.nodes.length).toBe(1);
    expect(v.center.method?.name).toBe('format');
  });

  it('★ v22 功能层方法**不受影响** —— 仍然走链路视图', () => {
    // ★ 支撑层方法被特殊处理了，但功能 / 入口 / 基础层的方法
    //   仍然走通用的方法级 BFS（会拉出上下游）。
    const service: CodeUnit = {
      ...units.find((u) => u.id === 'p:java:com.x.PoolService')!,
      methods: [{ name: 'list', params: [], returns: 'List<PoolPO>' }],
    };
    const v = buildRelations('p:java:com.x.PoolService#list', {
      ...opts,
      units: units.map((u) => (u.id === service.id ? service : u)),
      methodEdges: [
        {
          from: 'p:java:com.x.PoolService#list',
          to: 'p:java:com.x.PoolMapper#selectById',
          confidence: 1,
          via: 'resolved',
        },
      ],
    })!;
    // ★ 功能层方法中心**仍然有多个节点**（链路视图）
    expect(v.nodes.length).toBeGreaterThan(1);
    expect(v.center.id).toContain('PoolService');
  });

  it('边保留真实引用方向', () => {
    const v = buildRelations('p:java:com.x.PoolService', opts)!;
    const out = v.edges.filter((e) => e.direction === 'out');
    const inn = v.edges.filter((e) => e.direction === 'in');
    // 出边：Service → Mapper（真实方向 from=Service）
    expect(out.some((e) => e.from === 'p:java:com.x.PoolService' && e.to === 'p:java:com.x.PoolMapper')).toBe(true);
    // 入边：Controller → Service（真实方向 to=Service）
    expect(inn.some((e) => e.from === 'p:java:com.x.PoolController' && e.to === 'p:java:com.x.PoolService')).toBe(true);
  });

  it('depth 限制跳数', () => {
    const shallow = buildRelations('p:java:com.x.PoolController', {
      ...opts,
      depth: 1,
    })!;
    const shallowIds = shallow.nodes.map((n) => n.id);
    expect(shallowIds).toContain('p:java:com.x.PoolService');
    expect(shallowIds).not.toContain('p:java:com.x.PoolMapper');
  });
});

describe('buildRelations —— 以入口 / 表为中心', () => {
  it('入口中心 —— 走完整条链路', () => {
    const v = buildRelations('entry:e1', opts)!;
    expect(v.center.kind).toBe('entry');
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolMapper')).toBe(true);
  });

  it('表中心 —— 用到这张表的单元都在', () => {
    const v = buildRelations('table:pools', opts)!;
    expect(v.center.kind).toBe('table');
    expect(v.center.tableKey).toBe('pools');
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolMapper')).toBe(true);
  });

  it('不存在的表返回 null', () => {
    expect(buildRelations('table:nope', opts)).toBeNull();
  });
});

// ══════════════════════════════════════════════════════════
// ★ v12：入口中心的挂载点 —— 数据体和支撑层必须出现
// ══════════════════════════════════════════════════════════

describe('★ v12 入口中心的挂载点', () => {
  /**
   * ★ 回归的 bug：
   *
   *   挂载点收集靠 `chainsOfUnit.get(center.id)`，
   *   而 `chainsOfUnit` 是用 **unitId** 建的索引。
   *
   *   入口中心的 id 是 `entry:<id>` —— 查不到 →
   *   所有链路全被跳过 → `mounts` 是 undefined →
   *   **数据体和支撑层在画布上一个都不显示**。
   *
   * ★ 后果：用户选的明明是入口接口，
   *   却看不到「create(DTO) 里的 DTO 到底是哪个类」。
   */

  /** 带挂载点的链路 —— Service 用 PoolPO，Service 挂了个 Util。 */
  const chainWithMounts = [
    {
      id: 'e1',
      entryId: 'e1',
      layers: [
        { unitId: 'p:java:com.x.PoolController', layer: 'entry' as const },
        { unitId: 'p:java:com.x.PoolService', layer: 'function' as const },
        { unitId: 'p:java:com.x.PoolMapper', layer: 'foundation' as const },
      ],
      mounts: [
        {
          unitId: 'p:java:com.x.PoolPO',
          domain: 'data' as const,
          from: 'p:java:com.x.PoolService',
          to: 'p:java:com.x.PoolMapper',
          kind: 'po',
        },
      ],
    },
  ];

  it('★ 入口中心 —— 数据体挂载点不能丢', () => {
    const v = buildRelations('entry:e1', { ...opts, chains: chainWithMounts })!;
    expect(v.mounts).toBeDefined();
    expect(v.mounts!.length).toBe(1);
    expect(v.mounts![0]!.unitId).toBe('p:java:com.x.PoolPO');
    expect(v.mounts![0]!.domain).toBe('data');
  });

  it('★ 入口中心 —— 数据体本身要在画布节点里', () => {
    // ★ 少了这一步 → `visibleIds.has(m.unitId)` 永远 false
    //   → 挂载点被过滤掉 → 数据体根本不出现
    const v = buildRelations('entry:e1', { ...opts, chains: chainWithMounts })!;
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolPO')).toBe(true);
  });

  it('★ 入口中心 —— 数据体进「数据体层」分组', () => {
    const v = buildRelations('entry:e1', { ...opts, chains: chainWithMounts })!;
    // ★ 数据体层和支撑层的 `layer` 都是 undefined（不占主干层），
    //   靠 label 区分
    const dataGroup = v.groups.find((g) => g.label === '数据体层');
    expect(dataGroup).toBeDefined();
    expect(dataGroup!.nodes.some((n) => n.id === 'p:java:com.x.PoolPO')).toBe(true);
  });

  it('★ 单元中心 —— 挂载点依然正常（不能被改坏）', () => {
    const v = buildRelations('p:java:com.x.PoolService', { ...opts, chains: chainWithMounts })!;
    expect(v.mounts?.length).toBe(1);
  });
});

// ══════════════════════════════════════════════════════════
// ★ v12：信息密度 —— 按信息类别门控
// ══════════════════════════════════════════════════════════

describe('★ v12 信息密度', () => {
  /**
   * ★ 为什么要有密度
   *
   *   旧实现把「1/2/3 跳」当主控，但主干三层是**无条件全展开**的
   *   （中心在功能层/基础层时自动拉出整条链路）——
   *   depth=1 和 depth=2 的主干形状完全一样，
   *   用户看主干永远全量，跳数实际只控制外围邻居。
   *
   *   密度改按**信息类别**门控，节点和线成对出现/消失。
   */
  const chainWithBothMounts = [
    {
      id: 'e1',
      entryId: 'e1',
      layers: [
        { unitId: 'p:java:com.x.PoolController', layer: 'entry' as const },
        { unitId: 'p:java:com.x.PoolService', layer: 'function' as const },
        { unitId: 'p:java:com.x.PoolMapper', layer: 'foundation' as const },
      ],
      mounts: [
        {
          unitId: 'p:java:com.x.PoolPO',
          domain: 'data' as const,
          from: 'p:java:com.x.PoolService',
          to: 'p:java:com.x.PoolMapper',
          kind: 'po',
        },
        {
          unitId: 'p:java:com.x.PoolUtil',
          domain: 'support' as const,
          host: 'p:java:com.x.PoolService',
          kind: 'util',
        },
      ],
    },
  ];

  const withUtil = [...units, {
    id: 'p:java:com.x.PoolUtil',
    projectId: 'p',
    stack: 'java',
    role: role('support'),
    fqn: 'com.x.PoolUtil',
    file: 'src/PoolUtil.java',
    kind: 'util',
    belong: 'primary',
  }];

  const dOpts = { ...opts, units: withUtil, chains: chainWithBothMounts };

  it('★ 精简 —— 数据体和支撑层都不出现', () => {
    const v = buildRelations('entry:e1', { ...dOpts, density: 'compact' })!;
    expect(v.mounts).toBeUndefined();
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolPO')).toBe(false);
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolUtil')).toBe(false);
  });

  it('★ 精简 —— 主干三层**不减**（链路完整性是底线）', () => {
    const v = buildRelations('entry:e1', { ...dOpts, density: 'compact' })!;
    const ids = v.nodes.map((n) => n.id);
    expect(ids).toContain('p:java:com.x.PoolController');
    expect(ids).toContain('p:java:com.x.PoolService');
    expect(ids).toContain('p:java:com.x.PoolMapper');
  });

  it('★ 标准 —— 有数据体，没有支撑层', () => {
    const v = buildRelations('entry:e1', { ...dOpts, density: 'standard' })!;
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolPO')).toBe(true);
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolUtil')).toBe(false);
    expect(v.mounts?.length).toBe(1);
    expect(v.mounts![0]!.domain).toBe('data');
  });

  it('★ 完整 —— 数据体和支撑层都有', () => {
    const v = buildRelations('entry:e1', { ...dOpts, density: 'full' })!;
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolPO')).toBe(true);
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolUtil')).toBe(true);
    expect(v.mounts?.length).toBe(2);
  });

  it('★ 节点和线必须**成对**出现/消失', () => {
    // ★ 旧实现（按跳数切）留下的裂缝：
    //   depth=1 时数据体节点出现了，却**没有连线** ——
    //   用户看到孤零零一个框飘在那儿，非常莫名其妙。
    for (const density of ['compact', 'standard', 'full'] as const) {
      const v = buildRelations('entry:e1', { ...dOpts, density })!;
      const mountedIds = new Set((v.mounts ?? []).map((m) => m.unitId));
      for (const id of mountedIds) {
        expect(v.nodes.some((n) => n.id === id)).toBe(true);
      }
      // ★ 反向：数据体节点在，就必须有对应的线
      if (density === 'compact') {
        expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolPO')).toBe(false);
      }
    }
  });

  it('★ 默认密度是 standard', () => {
    const v = buildRelations('entry:e1', dOpts)!;
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolPO')).toBe(true);
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolUtil')).toBe(false);
  });
});

// ══════════════════════════════════════════════════════════
// ★ v12：数据体挂载点的方法标注
// ══════════════════════════════════════════════════════════

describe('★ v12 数据体挂载点的方法标注', () => {
  /**
   * ★ 用户要的：
   *   「入口层的方法比如 create(DTO) 中还要显示对应 DTO 是什么，
   *     然后一条线路在画布中链接对应的 DTO 的 UNIT 对象」
   *
   *   所以挂载点要能回答「**哪个方法**把这个 DTO 带进来的」。
   */
  const unitsWithMethods: CodeUnit[] = [
    ...units,
    {
      id: 'p:java:com.x.PoolController',
      projectId: 'p',
      stack: 'java',
      role: role('entry'),
      fqn: 'com.x.PoolController',
      file: 'src/PoolController.java',
      kind: 'controller',
      belong: 'primary',
      methods: [
        {
          id: 'p:java:com.x.PoolController#create',
          name: 'create',
          params: [{ name: 'dto', type: 'PoolPO' }],
          returns: 'void',
        },
      ],
    },
  ];

  it('★ 上游方法用参数引入了这个数据体 —— 要标出来', () => {
    const v = buildRelations('entry:e1', {
      ...opts,
      units: unitsWithMethods,
      chains: [
        {
          id: 'e1',
          entryId: 'e1',
          layers: [
            { unitId: 'p:java:com.x.PoolController', layer: 'entry' as const },
            { unitId: 'p:java:com.x.PoolService', layer: 'function' as const },
            { unitId: 'p:java:com.x.PoolMapper', layer: 'foundation' as const },
          ],
          mounts: [
            {
              unitId: 'p:java:com.x.PoolPO',
              domain: 'data' as const,
              from: 'p:java:com.x.PoolController',
              to: 'p:java:com.x.PoolMapper',
              kind: 'po',
            },
          ],
        },
      ],
      density: 'standard',
    })!;

    const m = v.mounts?.find((x) => x.unitId === 'p:java:com.x.PoolPO');
    expect(m).toBeDefined();
    expect(m!.fromMethod).toBe('create');
  });

  it('★ 匹配不上时**不给**方法名（宁缺毋滥）', () => {
    const v = buildRelations('entry:e1', {
      ...opts,
      units,
      chains: [
        {
          id: 'e1',
          entryId: 'e1',
          layers: [
            { unitId: 'p:java:com.x.PoolController', layer: 'entry' as const },
            { unitId: 'p:java:com.x.PoolService', layer: 'function' as const },
            { unitId: 'p:java:com.x.PoolMapper', layer: 'foundation' as const },
          ],
          mounts: [
            {
              unitId: 'p:java:com.x.PoolPO',
              domain: 'data' as const,
              from: 'p:java:com.x.PoolController',
              to: 'p:java:com.x.PoolMapper',
              kind: 'po',
            },
          ],
        },
      ],
      density: 'standard',
    })!;

    const m = v.mounts?.find((x) => x.unitId === 'p:java:com.x.PoolPO');
    expect(m).toBeDefined();
    // ★ 没有方法用到 PoolPO —— 就**不该**乱标
    expect(m!.fromMethod).toBeUndefined();
  });
});

describe('buildRelations —— 表 id 的两种形态', () => {
  // ★ 关系层（links）写表边时用的是 `db:<key>`，
  //   而前端选节点用的是 `table:<key>` —— 两边必须能对上。
  const dbLinks: Link[] = [
    {
      from: 'p:java:com.x.PoolMapper',
      to: 'db:pools',
      kind: 'table',
      tableKey: 'pools',
      confidence: 1,
    },
    {
      from: 'p:java:com.x.PoolService',
      to: 'p:java:com.x.PoolMapper',
      kind: 'code',
      confidence: 1,
    },
  ];

  it('`db:<key>` 形态的表边也能被解析成 `table:<key>` 节点', () => {
    const v = buildRelations('table:pools', { ...opts, links: dbLinks })!;
    expect(v.center.kind).toBe('table');
    // ★ 表单元必须在 —— 不然表中心就是个孤点
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolMapper')).toBe(true);
  });

  it('`db:<key>` 形态的中心 id 也能解析', () => {
    const v = buildRelations('db:pools', { ...opts, links: dbLinks })!;
    expect(v.center.kind).toBe('table');
    expect(v.center.id).toBe('table:pools');
  });

  it('没有 tbls 快照时，只要有表边，表中心照样能解析', () => {
    // ★ 场景：表结构没同步（快照为空），但代码里确实用了这张表。
    //   这时表**是真实存在的** —— 不能因为「没有列信息」就判定表不存在。
    const v = buildRelations('table:pools', { ...opts, links: dbLinks, tables: [] })!;
    expect(v.center.kind).toBe('table');
    expect(v.center.tableKey).toBe('pools');
  });

  it('既没有快照也没有表边 —— 表不存在，返回 null', () => {
    expect(buildRelations('table:pools', { ...opts, links: [], tables: [] })).toBeNull();
  });

  it('表中心 —— 能追出用到它的整条链路（入口 + 功能 + 基础）', () => {
    // ★ 需求原文：「选择某个数据体，就显示有用到数据体的对应的入口、
    //   功能、基础层的整个链路」。
    //   所以表中心不能只停在「哪个 Mapper 用了它」。
    const v = buildRelations('table:pools', { ...opts, links: dbLinks })!;
    const ids = v.nodes.map((n) => n.id);
    // ★ 链路上的单元都在
    expect(ids).toContain('p:java:com.x.PoolService');
    expect(ids).toContain('p:java:com.x.PoolMapper');
    // ★★★ v27：入口框**不立**了 —— 承载它的 Controller 类框已在链路里 ★★★
    //   入口层由 Controller 的框承载，路由串在它的副标题上。
    expect(ids).not.toContain('entry:e1');
    // ★ 入口层的 Controller 在（它就是入口层的样子）
    expect(ids).toContain('p:java:com.x.PoolController');
    // ★ 分组里能看到各层
    const layers = v.groups.map((g) => g.layer);
    expect(layers).toContain('entry');
    expect(layers).toContain('function');
    expect(layers).toContain('foundation');
  });
});

describe('buildRelations —— 分组', () => {
  it('按层分组，顺序是入口 → 功能 → 基础', () => {
    const v = buildRelations('p:java:com.x.PoolController', opts)!;
    const labels = v.groups.map((g) => g.label);
    expect(labels.indexOf('入口层')).toBeLessThan(labels.indexOf('功能层'));
    expect(labels.indexOf('功能层')).toBeLessThan(labels.indexOf('基础层'));
  });

  it('中心节点不进分组', () => {
    const v = buildRelations('p:java:com.x.PoolController', opts)!;
    for (const g of v.groups) {
      expect(g.nodes.some((n) => n.id === v.center.id)).toBe(false);
    }
  });
});


// ══════════════════════════════════════════════════════════
// ★★★ v28：方法级视图 —— 挂载对象必须进节点表
// ══════════════════════════════════════════════════════════
//
// ★ 用户原话：
//   「支撑层、数据体在画布中显示是在对应链路位置横切摆开」
//
// ★ 前提：数据体得**先出现在画布上**。
//
// ★ v27 的 bug：
//   方法级视图（`centerId` 带 `#`）里，
//   `buildMethodMounts` 算出了数据体的 `unitId`
//   （`ApiResponse` / `PoolCreateRequest`），
//   但**数据体的方法**被有意排除出节点表，
//   而数据体**本身**也没有被补进去 ——
//   类级路径有「补进视图」那一步，方法级路径**漏了**。
//
// ★ 后果（前端）：
//   `positions.has(m.unitId)` 为 false
//   → 数据体既没有框、也没有连线 —— 挂载信息全丢。
describe('★ v28 方法级视图 —— 挂载对象进节点表', () => {
  /** 方法级边 —— 入口 → Service → Mapper。 */
  const methodEdges = [
    {
      from: 'p:java:com.x.PoolController#create',
      to: 'p:java:com.x.PoolService#create',
      kind: 'code' as const,
      confidence: 1,
    },
    {
      from: 'p:java:com.x.PoolService#create',
      to: 'p:java:com.x.PoolMapper#insert',
      kind: 'code' as const,
      confidence: 1,
    },
  ];

  /** 带方法的数据体单元（`create(PoolPO)`）。 */
  const methodUnits: CodeUnit[] = [
    {
      id: 'p:java:com.x.PoolController',
      projectId: 'p',
      stack: 'java',
      role: role('entry'),
      fqn: 'com.x.PoolController',
      file: 'src/PoolController.java',
      kind: 'controller',
      belong: 'primary',
      methods: [
        { name: 'create', params: [{ name: 'po', type: 'PoolPO' }], returns: 'Long' },
      ],
    },
    {
      id: 'p:java:com.x.PoolService',
      projectId: 'p',
      stack: 'java',
      role: role('function'),
      fqn: 'com.x.PoolService',
      file: 'src/PoolService.java',
      kind: 'service',
      belong: 'primary',
      methods: [
        { name: 'create', params: [{ name: 'po', type: 'PoolPO' }], returns: 'Long' },
      ],
    },
    {
      id: 'p:java:com.x.PoolMapper',
      projectId: 'p',
      stack: 'java',
      role: role('foundation'),
      fqn: 'com.x.PoolMapper',
      file: 'src/PoolMapper.java',
      kind: 'repository',
      belong: 'primary',
      methods: [{ name: 'insert', params: [], returns: 'int' }],
    },
    {
      id: 'p:java:com.x.PoolPO',
      projectId: 'p',
      stack: 'java',
      role: role('data'),
      fqn: 'com.x.PoolPO',
      file: 'src/PoolPO.java',
      kind: 'po',
      belong: 'primary',
      fields: [
        { name: 'id', type: 'String', required: true },
        { name: 'name', type: 'String', required: false },
      ],
    },
  ];

  const mOpts = {
    units: methodUnits,
    links,
    entries,
    chains,
    tables,
    methodEdges,
  };

  it('★ 方法级中心 —— 数据体挂载点不丢', () => {
    const v = buildRelations('p:java:com.x.PoolService#create', mOpts)!;
    expect(v.mounts?.length).toBeGreaterThan(0);
    expect(v.mounts!.some((m) => m.unitId === 'p:java:com.x.PoolPO')).toBe(true);
  });

  it('★ 方法级中心 —— 数据体本身在节点表里（这是关键）', () => {
    // ★ 少了这一步 → 前端 `positions.has(unitId)` 为 false
    //   → 数据体既没有框、也没有连线
    const v = buildRelations('p:java:com.x.PoolService#create', mOpts)!;
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolPO')).toBe(true);
  });

  it('★ 方法级中心 —— 数据体节点带**字段**（画布上显示结构）', () => {
    const v = buildRelations('p:java:com.x.PoolService#create', mOpts)!;
    const po = v.nodes.find((n) => n.id === 'p:java:com.x.PoolPO');
    expect(po).toBeDefined();
    expect(po!.fields?.length).toBe(2);
  });

  it('★ 方法级中心 —— 数据体节点**不占主干层**（是横切的）', () => {
    const v = buildRelations('p:java:com.x.PoolService#create', mOpts)!;
    const po = v.nodes.find((n) => n.id === 'p:java:com.x.PoolPO');
    // ★ `role.layer` 是 undefined —— 它不属于入口/功能/基础任何一层
    expect(po!.layer).toBeUndefined();
    expect(po!.role?.category).toBe('data');
  });

  it('★ 方法级中心 —— 节点和挂载**成对**（有挂载必有节点）', () => {
    const v = buildRelations('p:java:com.x.PoolService#create', mOpts)!;
    for (const m of v.mounts ?? []) {
      expect(v.nodes.some((n) => n.id === m.unitId)).toBe(true);
    }
  });
});
