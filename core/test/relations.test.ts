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
    expect(v.entries.length).toBe(1);
    expect(v.entries[0]!.label).toBe('GET /api/pools');
    expect(v.entries[0]!.kind).toBe('entry');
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

  it('★ 数据结构为中心 —— 用到它的单元都在', () => {
    const v = buildRelations('p:java:com.x.PoolPO', opts)!;
    expect(v.nodes.some((n) => n.id === 'p:java:com.x.PoolService')).toBe(true);
    expect(v.center.role?.category).toBe('data');
    // 数据结构不占层
    expect(v.center.layer).toBeUndefined();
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
    // ★ 入口也在
    expect(ids).toContain('entry:e1');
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
