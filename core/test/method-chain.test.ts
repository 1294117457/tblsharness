import { describe, expect, it } from 'vitest';
import { buildChains } from '../src/kernel/taxonomy/chains.js';
import { buildMethodEdges, findEntryMethod, methodId } from '../src/kernel/taxonomy/methodEdges.js';
import { role, type CodeUnit, type Entry, type MethodSig } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';

/**
 * ★★★ 方法级链路测试 —— 「方法是节点，文件是容器」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 验证的核心命题
 * ══════════════════════════════════════════════════════════════
 *
 *   用户的需求原文：
 *
 *     「我选择一个入口，比如某个接口，对应下方显示对应的controller文件，
 *       然后关联对应的业务代码的文件和关联的基础层的文件」
 *
 *     「实际我想要的是入口层文件和对应选择的接口的方法、功能层文件和
 *       对应关联的方法、基础层文件和关联方法」
 *
 *   也就是：**文件 + 方法**成对出现，而不是只有文件。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 测试工程
 * ══════════════════════════════════════════════════════════════
 *
 *   PoolController#list()  → PoolService#query() → PoolMapper#select()
 *   PoolController#other() （同文件的另一个接口 —— 应该灰显，不参与链路）
 */

/** 方法签名小助手。 */
function m(name: string, calls?: MethodSig['calls']): MethodSig {
  return { name, params: [], calls };
}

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
    methods: [
      m('list', [{ target: 'query', owner: 'poolService', receiver: 'PoolService' }]),
      // ★ 同文件的另一个接口 —— 不该出现在链路上
      m('detail', [{ target: 'query', owner: 'poolService', receiver: 'PoolService' }]),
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
      m('query', [{ target: 'select', owner: 'poolMapper', receiver: 'PoolMapper' }]),
      // ★ 同文件的其它方法 —— 应该作为 sibling 灰显
      m('save'),
      m('delete'),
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
    methods: [m('select'), m('insert')],
  },
];

const entries: Entry[] = [
  {
    id: 'p:http:GET /api/pools',
    projectId: 'p',
    stack: 'java',
    kind: 'http',
    label: 'GET /api/pools',
    path: '/api/pools',
    method: 'GET',
    ownerUnitId: 'p:java:com.x.PoolController',
    handler: 'list',
    directUnitIds: ['p:java:com.x.PoolController'],
  },
];

const links: Link[] = [
  {
    from: 'p:java:com.x.PoolController',
    to: 'p:java:com.x.PoolService',
    kind: 'code',
    via: '字段注入',
    confidence: 0.9,
  },
  {
    from: 'p:java:com.x.PoolService',
    to: 'p:java:com.x.PoolMapper',
    kind: 'code',
    via: '字段注入',
    confidence: 0.9,
  },
];

describe('方法级边 —— 推导', () => {
  it('★ 字段注入能解析出接收者类型 → resolved', () => {
    const { edges } = buildMethodEdges({ units, links });
    const edge = edges.find(
      (e) =>
        e.from === methodId('p:java:com.x.PoolController', 'list') &&
        e.to === methodId('p:java:com.x.PoolService', 'query'),
    );
    expect(edge).toBeDefined();
    expect(edge!.via).toBe('resolved');
    expect(edge!.confidence).toBeGreaterThan(0.8);
  });

  it('★ 三层链路的方法边都推出来了', () => {
    const { edges } = buildMethodEdges({ units, links });
    const pairs = edges.map((e) => `${e.from}->${e.to}`);
    expect(pairs).toContain(
      `${methodId('p:java:com.x.PoolController', 'list')}->${methodId('p:java:com.x.PoolService', 'query')}`,
    );
    expect(pairs).toContain(
      `${methodId('p:java:com.x.PoolService', 'query')}->${methodId('p:java:com.x.PoolMapper', 'select')}`,
    );
  });

  it('★ 解析不出来就不画边（绝不假装精确）', () => {
    // ★ 目标单元里没有同名方法 —— 不该产生指向它的边
    const broken: CodeUnit[] = [
      {
        ...units[0]!,
        methods: [
          m('list', [{ target: 'nonexistent', owner: 'poolService', receiver: 'PoolService' }]),
        ],
      },
      units[1]!,
    ];
    const { edges } = buildMethodEdges({ units: broken, links });
    const bad = edges.filter((e) => e.to.endsWith('#nonexistent'));
    expect(bad).toHaveLength(0);
  });
});

describe('入口方法绑定', () => {
  it('★ 按 handler 名找到入口方法', () => {
    const found = findEntryMethod(units[0]!, 'list', '/api/pools');
    expect(found?.name).toBe('list');
  });

  it('★ handler 对不上时按路径末段兜底', () => {
    // ★ handler 名不存在，但路径末段 `login` 能对上 `login()`
    const loginUnit: CodeUnit = {
      ...units[0]!,
      methods: [m('login'), m('logout')],
    };
    const found = findEntryMethod(loginUnit, 'unknown', '/api/auth/login');
    expect(found?.name).toBe('login');
  });

  it('★ 路径末段复数 → 单数方法名', () => {
    // ★ `GET /api/pools` → `pool()`
    const poolUnit: CodeUnit = {
      ...units[0]!,
      methods: [m('pool'), m('save')],
    };
    const found = findEntryMethod(poolUnit, undefined, '/api/pools');
    expect(found?.name).toBe('pool');
  });

  it('★ REST 路径和方法名完全对不上时返回 undefined（不指错）', () => {
    // ★ `/api/pools` 与 `list()` 没有任何安全的对应关系 —— 宁可不指
    const found = findEntryMethod(units[0]!, 'unknown', '/api/pools');
    expect(found).toBeUndefined();
  });

  it('★ 对不上就返回 undefined（不指错方法）', () => {
    const found = findEntryMethod(units[0]!, 'unknown', '/api/totally-different');
    expect(found).toBeUndefined();
  });
});

describe('链路 —— 方法维度', () => {
  const chains = buildChains({ links, entries, units });

  it('★ 入口方法被绑上了', () => {
    expect(chains).toHaveLength(1);
    const chain = chains[0]!;
    expect(chain.entryMethod?.name).toBe('list');
    expect(chain.entryMethod?.active).toBe(true);
    expect(chain.entryMethod?.unitId).toBe('p:java:com.x.PoolController');
  });

  it('★★★ 入口层节点带上了「选中的方法」', () => {
    const chain = chains[0]!;
    const entryNode = chain.layers.find((n) => n.layer === 'entry')!;
    expect(entryNode.method?.name).toBe('list');
    expect(entryNode.method?.active).toBe(true);
  });

  it('★★★ 功能层节点带上了「被调用的方法」', () => {
    const chain = chains[0]!;
    const fnNode = chain.layers.find((n) => n.layer === 'function')!;
    expect(fnNode.method?.name).toBe('query');
  });

  it('★★★ 基础层节点带上了「被调用的方法」', () => {
    const chain = chains[0]!;
    const fdNode = chain.layers.find((n) => n.layer === 'foundation')!;
    expect(fdNode.method?.name).toBe('select');
  });

  it('★★★ 同文件的其它方法作为 siblings 灰显占位', () => {
    const chain = chains[0]!;
    const fnNode = chain.layers.find((n) => n.layer === 'function')!;
    // ★ 链路上的是 query，其余两个是兄弟
    expect(fnNode.siblings?.map((s) => s.name).sort()).toEqual(['delete', 'save']);
    // ★ 兄弟方法不参与链路
    expect(fnNode.siblings?.every((s) => s.role === 'sibling')).toBe(true);
  });

  it('★ 同文件的另一个接口出现在 siblings，不在 method 上', () => {
    const chain = chains[0]!;
    const entryNode = chain.layers.find((n) => n.layer === 'entry')!;
    expect(entryNode.method?.name).toBe('list');
    expect(entryNode.siblings?.map((s) => s.name)).toContain('detail');
  });

  it('★ 方法级边只收两端都在链路上的', () => {
    const chain = chains[0]!;
    expect(chain.methodEdges).toBeDefined();
    expect(chain.methodEdges!.length).toBeGreaterThan(0);
    const chainMethodIds = new Set(
      chain.layers.map((n) => n.method?.id).filter(Boolean) as string[],
    );
    for (const edge of chain.methodEdges!) {
      expect(chainMethodIds.has(edge.from)).toBe(true);
      expect(chainMethodIds.has(edge.to)).toBe(true);
    }
  });
});

describe('降级 —— 解析不出来时', () => {
  it('★ 入口方法找不到时，链路降级为纯文件级', () => {
    const noHandler: Entry[] = [
      {
        ...entries[0]!,
        id: 'p:http:GET /api/nothing-matches',
        path: '/api/nothing-matches',
        handler: undefined,
      },
    ];
    const chains = buildChains({ links, entries: noHandler, units });
    const chain = chains[0]!;
    expect(chain.entryMethod).toBeUndefined();
    // ★ 节点还在（文件级保留），但没有方法
    expect(chain.layers.every((n) => n.method === undefined)).toBe(true);
  });
});

describe('接口 → 实现 —— Spring 的标准写法', () => {
  /**
   * ★ 真实工程里 Controller 注入的是**接口**，方法体在 `Impl` 里：
   *
   *   private final AuthService authService;   // 接口
   *   interface AuthService { }                // 没有方法体
   *   class AuthServiceImpl implements AuthService {
   *     public login() { ... }                 // 方法在这
   *   }
   *
   * ★ 接口单元里**一个方法都没有** → 不做跳转的话边就断了。
   */
  const ifaceUnits: CodeUnit[] = [
    {
      id: 'p:java:com.x.AuthController',
      projectId: 'p',
      stack: 'java',
      role: role('entry'),
      fqn: 'com.x.AuthController',
      file: 'src/AuthController.java',
      kind: 'controller',
      belong: 'primary',
      methods: [m('login', [{ target: 'login', owner: 'authService', receiver: 'AuthService' }])],
    },
    {
      id: 'p:java:com.x.AuthService',
      projectId: 'p',
      stack: 'java',
      role: role('function'),
      fqn: 'com.x.AuthService',
      file: 'src/AuthService.java',
      kind: 'interface',
      belong: 'primary',
      // ★ 接口里没有方法体 —— 抽不出方法
      methods: [],
    },
    {
      id: 'p:java:com.x.AuthServiceImpl',
      projectId: 'p',
      stack: 'java',
      role: role('function'),
      fqn: 'com.x.AuthServiceImpl',
      file: 'src/AuthServiceImpl.java',
      kind: 'service',
      belong: 'primary',
      methods: [m('login'), m('logout')],
    },
  ];

  const ifaceLinks: Link[] = [
    {
      from: 'p:java:com.x.AuthController',
      to: 'p:java:com.x.AuthService',
      kind: 'code',
      via: '字段注入',
      confidence: 0.9,
    },
    {
      from: 'p:java:com.x.AuthService',
      to: 'p:java:com.x.AuthServiceImpl',
      kind: 'code',
      via: '继承',
      confidence: 0.9,
    },
  ];

  it('★ 接口没方法时，边跳到实现类', () => {
    const { edges } = buildMethodEdges({ units: ifaceUnits, links: ifaceLinks });
    const edge = edges.find((e) => e.to === methodId('p:java:com.x.AuthServiceImpl', 'login'));
    expect(edge).toBeDefined();
    expect(edge!.from).toBe(methodId('p:java:com.x.AuthController', 'login'));
  });

  it('★ 边上带着「接口 → 实现」的证据', () => {
    const { edges } = buildMethodEdges({ units: ifaceUnits, links: ifaceLinks });
    const edge = edges.find((e) => e.to.endsWith('#login') && e.to.includes('Impl'));
    expect(edge!.evidence).toContain('AuthService');
    expect(edge!.evidence).toContain('AuthServiceImpl');
  });

  it('★ 链路上功能层节点拿到的是实现类的方法', () => {
    const ifaceEntries: Entry[] = [
      {
        id: 'p:http:POST /api/auth/login',
        projectId: 'p',
        stack: 'java',
        kind: 'http',
        label: 'POST /api/auth/login',
        path: '/api/auth/login',
        method: 'POST',
        ownerUnitId: 'p:java:com.x.AuthController',
        handler: 'login',
        directUnitIds: ['p:java:com.x.AuthController'],
      },
    ];
    const chains = buildChains({ links: ifaceLinks, entries: ifaceEntries, units: ifaceUnits });
    const chain = chains[0]!;
    const fnNode = chain.layers.find(
      (n) => n.unitId === 'p:java:com.x.AuthServiceImpl',
    );
    expect(fnNode?.method?.name).toBe('login');
  });
});
