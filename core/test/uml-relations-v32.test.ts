import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';

/**
 * ★★★ v32：**UML 类关系边** —— 测试。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么测这个
 * ══════════════════════════════════════════════════════════════
 *
 *   画布要画标准 UML 类图 —— 关系必须**语义正确**：
 *
 *   | 关系   | kind          | 来源                          |
 *   |--------|---------------|-------------------------------|
 *   | 继承   | `extends`     | `refs` 里 note='继承'，目标是类 |
 *   | 实现   | `implements`  | `refs` 里 note='继承'，目标是接口 |
 *   | 实现   | `implements`  | `unit.implementation`         |
 *   | 组合   | `composition` | `deps` 里 via='持有' + final 字段 |
 *   | 聚合   | `aggregation` | `deps` 里 via='持有'           |
 *   | 依赖   | `code`        | `deps` 里 via='字段注入'/'构造注入' |
 *
 *   ★ 方向也重要 —— 照 uml.md：
 *     「指向方（符号左）= 子类 / 整体 / 使用方」
 *     → `from` 是子类，`to` 是父类。
 */

// ══════════════════════════════════════════════════════════
// 测试夹具 —— 一个带继承 / 实现 / 组合 / 聚合的三层工程
// ══════════════════════════════════════════════════════════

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
    // ★★★ v32：**依赖** —— 构造注入的 Mapper
    deps: [
      { typeName: 'PoolMapper', name: 'poolMapper', via: '构造注入' },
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
  },
  {
    // ★★★ v32：**接口** —— 会被 `implements`
    id: 'p:java:com.x.PoolServiceApi',
    projectId: 'p',
    stack: 'java',
    role: role('function'),
    fqn: 'com.x.PoolServiceApi',
    file: 'src/PoolServiceApi.java',
    kind: 'interface',
    belong: 'primary',
  },
  {
    // ★★★ v32：**实现类** —— `implements PoolServiceApi`
    id: 'p:java:com.x.PoolServiceImpl',
    projectId: 'p',
    stack: 'java',
    role: role('function'),
    fqn: 'com.x.PoolServiceImpl',
    file: 'src/PoolServiceImpl.java',
    kind: 'service',
    belong: 'primary',
    refs: [{ target: 'PoolServiceApi', kind: 'code', note: '继承' }],
  },
  {
    // ★★★ v32：**子类** —— `extends BaseService`
    id: 'p:java:com.x.PoolServiceExt',
    projectId: 'p',
    stack: 'java',
    role: role('function'),
    fqn: 'com.x.PoolServiceExt',
    file: 'src/PoolServiceExt.java',
    kind: 'service',
    belong: 'primary',
    refs: [{ target: 'BaseService', kind: 'code', note: '继承' }],
  },
  {
    // ★★★ v32：**父类** —— 被继承
    id: 'p:java:com.x.BaseService',
    projectId: 'p',
    stack: 'java',
    role: role('foundation'),
    fqn: 'com.x.BaseService',
    file: 'src/BaseService.java',
    kind: 'service',
    belong: 'primary',
  },
  {
    // ★★★ v32：**组合** —— final 字段
    id: 'p:java:com.x.PoolHolder',
    projectId: 'p',
    stack: 'java',
    role: role('function'),
    fqn: 'com.x.PoolHolder',
    file: 'src/PoolHolder.java',
    kind: 'service',
    belong: 'primary',
    fields: [{ name: 'mapper', type: 'PoolMapper', modifiers: 'final' }],
    deps: [{ typeName: 'PoolMapper', name: 'mapper', via: '持有' }],
  },
  {
    // ★★★ v32：**聚合** —— 非 final 字段
    id: 'p:java:com.x.PoolCollector',
    projectId: 'p',
    stack: 'java',
    role: role('function'),
    fqn: 'com.x.PoolCollector',
    file: 'src/PoolCollector.java',
    kind: 'service',
    belong: 'primary',
    fields: [{ name: 'mapper', type: 'PoolMapper' }],
    deps: [{ typeName: 'PoolMapper', name: 'mapper', via: '持有' }],
  },
];

const links: Link[] = [
  { from: 'p:java:com.x.PoolController', to: 'p:java:com.x.PoolService', kind: 'code' },
  { from: 'p:java:com.x.PoolService', to: 'p:java:com.x.PoolMapper', kind: 'code' },
];

const entries: Entry[] = [
  {
    id: 'e1',
    label: 'GET /api/pools',
    kind: 'http',
    method: 'GET',
    path: '/api/pools',
    ownerUnitId: 'p:java:com.x.PoolController',
  },
];

const chains = [
  {
    id: 'c1',
    entryId: 'e1',
    layers: [
      { unitId: 'p:java:com.x.PoolController', layer: 'entry' },
      { unitId: 'p:java:com.x.PoolService', layer: 'function' },
      { unitId: 'p:java:com.x.PoolMapper', layer: 'foundation' },
    ],
    methods: [],
  },
];

const opts = { units, links, entries, chains, tables: [] };

// ══════════════════════════════════════════════════════════
// 辅助
// ══════════════════════════════════════════════════════════

/** ★ 找一个单元的全部出边（from = 该单元）。 */
function outEdgesOf(v: NonNullable<ReturnType<typeof buildRelations>>, unitId: string) {
  return v!.edges.filter((e) => e.from === unitId);
}

/** ★ 找一条特定 kind 的边。 */
function findEdge(
  v: NonNullable<ReturnType<typeof buildRelations>>,
  from: string,
  to: string,
  kind: string,
) {
  return v!.edges.find((e) => e.from === from && e.to === to && e.kind === kind);
}

// ══════════════════════════════════════════════════════════
// ① 继承 / 实现
// ══════════════════════════════════════════════════════════

describe('v32 UML 关系 —— 继承 / 实现', () => {
  it('★ 子类 → 父类 —— 产生 `extends` 边', () => {
    // ★ 把继承相关单元都拉进视图 ——
    //   它们不在链路上，所以要用 links 把它们连进来。
    const v = buildRelations('p:java:com.x.PoolService', {
      ...opts,
      links: [
        ...links,
        { from: 'p:java:com.x.PoolService', to: 'p:java:com.x.PoolServiceExt', kind: 'code' },
        { from: 'p:java:com.x.PoolServiceExt', to: 'p:java:com.x.BaseService', kind: 'code' },
      ],
    })!;

    const e = findEdge(v, 'p:java:com.x.PoolServiceExt', 'p:java:com.x.BaseService', 'extends');
    expect(e).toBeDefined();
    // ★ 方向：子类 → 父类（照 uml.md 的约定）
    expect(e!.from).toBe('p:java:com.x.PoolServiceExt');
    expect(e!.to).toBe('p:java:com.x.BaseService');
    expect(e!.via).toBe('继承');
  });

  it('★ 实现类 → 接口 —— 产生 `implements` 边', () => {
    const v = buildRelations('p:java:com.x.PoolService', {
      ...opts,
      links: [
        ...links,
        { from: 'p:java:com.x.PoolService', to: 'p:java:com.x.PoolServiceImpl', kind: 'code' },
        { from: 'p:java:com.x.PoolServiceImpl', to: 'p:java:com.x.PoolServiceApi', kind: 'code' },
      ],
    })!;

    const e = findEdge(v, 'p:java:com.x.PoolServiceImpl', 'p:java:com.x.PoolServiceApi', 'implements');
    expect(e).toBeDefined();
    expect(e!.from).toBe('p:java:com.x.PoolServiceImpl');
    expect(e!.to).toBe('p:java:com.x.PoolServiceApi');
  });

  it('★ 目标是接口时 —— 归类为 `implements` 而不是 `extends`', () => {
    // ★ PoolServiceApi 的 kind 是 'interface'
    const v = buildRelations('p:java:com.x.PoolService', {
      ...opts,
      links: [
        ...links,
        { from: 'p:java:com.x.PoolService', to: 'p:java:com.x.PoolServiceImpl', kind: 'code' },
        { from: 'p:java:com.x.PoolServiceImpl', to: 'p:java:com.x.PoolServiceApi', kind: 'code' },
      ],
    })!;

    const impl = findEdge(v, 'p:java:com.x.PoolServiceImpl', 'p:java:com.x.PoolServiceApi', 'implements');
    expect(impl).toBeDefined();
    // ★ 同一对节点**不能**再有 extends 边
    expect(findEdge(v, 'p:java:com.x.PoolServiceImpl', 'p:java:com.x.PoolServiceApi', 'extends')).toBeUndefined();
  });

  it('★ 泛型实参不算继承 —— `extends BaseMapper<FooPO>` 只连 BaseMapper', () => {
    const withGeneric: CodeUnit[] = units.map((u) =>
      u.id === 'p:java:com.x.PoolServiceExt'
        ? {
            ...u,
            refs: [{ target: 'BaseMapper<FooPO>', kind: 'code', note: '继承' }],
          }
        : u,
    );
    const v = buildRelations('p:java:com.x.PoolService', {
      ...opts,
      units: withGeneric,
      links: [
        ...links,
        { from: 'p:java:com.x.PoolService', to: 'p:java:com.x.PoolServiceExt', kind: 'code' },
        { from: 'p:java:com.x.PoolServiceExt', to: 'p:java:com.x.BaseService', kind: 'code' },
      ],
    })!;

    // ★ `BaseMapper` 不在画布上 → 不产生边
    expect(findEdge(v, 'p:java:com.x.PoolServiceExt', 'p:java:com.x.BaseMapper', 'extends')).toBeUndefined();
  });
});

// ══════════════════════════════════════════════════════════
// ② 组合 / 聚合 / 依赖
// ══════════════════════════════════════════════════════════

describe('v32 UML 关系 —— 组合 / 聚合 / 依赖', () => {
  it('★ final 字段 + 持有 → `composition`（组合）', () => {
    const v = buildRelations('p:java:com.x.PoolHolder', {
      ...opts,
      links: [
        { from: 'p:java:com.x.PoolHolder', to: 'p:java:com.x.PoolMapper', kind: 'code' },
      ],
    })!;

    const e = findEdge(v, 'p:java:com.x.PoolHolder', 'p:java:com.x.PoolMapper', 'composition');
    expect(e).toBeDefined();
    // ★ 组合：整体 → 部分
    expect(e!.from).toBe('p:java:com.x.PoolHolder');
    expect(e!.to).toBe('p:java:com.x.PoolMapper');
  });

  it('★ 非 final 字段 + 持有 → `aggregation`（聚合）', () => {
    const v = buildRelations('p:java:com.x.PoolCollector', {
      ...opts,
      links: [
        { from: 'p:java:com.x.PoolCollector', to: 'p:java:com.x.PoolMapper', kind: 'code' },
      ],
    })!;

    const e = findEdge(v, 'p:java:com.x.PoolCollector', 'p:java:com.x.PoolMapper', 'aggregation');
    expect(e).toBeDefined();
  });

  it('★ 构造注入 → `code`（依赖）', () => {
    const v = buildRelations('p:java:com.x.PoolService', opts)!;
    const e = findEdge(v, 'p:java:com.x.PoolService', 'p:java:com.x.PoolMapper', 'code');
    expect(e).toBeDefined();
    // ★ 依赖：使用方 → 被使用方
    expect(e!.from).toBe('p:java:com.x.PoolService');
  });

  it('★ dep.final（Controller/Service 无 fields）→ `composition`', () => {
    // ★★★ v32：**真实案例** ★★★
    //
    //   `private final KlineService klineService;` 在 Controller 里。
    //   ★ 但事实层**只给数据载体存字段** ——
    //     Controller 的 `unit.fields` 是空的 ❌
    //   ★ 所以 `final` 必须由**抽取 dep 时**记在 dep 上。
    const holder: CodeUnit[] = units.map((u) =>
      u.id === 'p:java:com.x.PoolHolder'
        ? {
            ...u,
            // ★ 关键：字段**不在** unit.fields 里
            fields: undefined,
            deps: [{ typeName: 'PoolMapper', name: 'mapper', via: '持有', final: true }],
          }
        : u,
    );
    const v = buildRelations('p:java:com.x.PoolHolder', {
      ...opts,
      units: holder,
      links: [{ from: 'p:java:com.x.PoolHolder', to: 'p:java:com.x.PoolMapper', kind: 'code' }],
    })!;

    const e = findEdge(v, 'p:java:com.x.PoolHolder', 'p:java:com.x.PoolMapper', 'composition');
    expect(e).toBeDefined();
    // ★ 不能是聚合
    expect(findEdge(v, 'p:java:com.x.PoolHolder', 'p:java:com.x.PoolMapper', 'aggregation')).toBeUndefined();
  });

  it('★ dep.final 缺失 → 保守判 `aggregation`', () => {
    const holder: CodeUnit[] = units.map((u) =>
      u.id === 'p:java:com.x.PoolHolder'
        ? {
            ...u,
            fields: undefined,
            deps: [{ typeName: 'PoolMapper', name: 'mapper', via: '持有' }],
          }
        : u,
    );
    const v = buildRelations('p:java:com.x.PoolHolder', {
      ...opts,
      units: holder,
      links: [{ from: 'p:java:com.x.PoolHolder', to: 'p:java:com.x.PoolMapper', kind: 'code' }],
    })!;

    expect(findEdge(v, 'p:java:com.x.PoolHolder', 'p:java:com.x.PoolMapper', 'aggregation')).toBeDefined();
    expect(findEdge(v, 'p:java:com.x.PoolHolder', 'p:java:com.x.PoolMapper', 'composition')).toBeUndefined();
  });

  it('★ 同一对节点的「继承」和「依赖」是**两条边**（不能被去重吃掉）', () => {
    const v = buildRelations('p:java:com.x.PoolServiceExt', {
      ...opts,
      links: [
        { from: 'p:java:com.x.PoolServiceExt', to: 'p:java:com.x.BaseService', kind: 'code' },
      ],
    })!;
    // ★ 既有继承边，也有链路上的 code 边
    const kinds = v!.edges
      .filter((e) => e.from === 'p:java:com.x.PoolServiceExt' && e.to === 'p:java:com.x.BaseService')
      .map((e) => e.kind);
    expect(kinds).toContain('extends');
    expect(kinds).toContain('code');
  });
});

// ══════════════════════════════════════════════════════════
// ③ 边界
// ══════════════════════════════════════════════════════════

describe('v32 UML 关系 —— 边界', () => {
  it('★ 目标不在画布上 → 不产生悬空边', () => {
    // ★ PoolHolder 依赖 PoolMapper，但 PoolMapper 不在视图里
    const v = buildRelations('p:java:com.x.PoolHolder', {
      ...opts,
      links: [],
      chains: [],
    })!;
    const e = findEdge(v, 'p:java:com.x.PoolHolder', 'p:java:com.x.PoolMapper', 'composition');
    expect(e).toBeUndefined();
  });

  it('★ 视图里只有一个节点时 → 不产生任何边', () => {
    // ★ 数据体 / 支撑层中心是「减法」视图 —— 只有一个框
    const v = buildRelations('p:java:com.x.PoolHolder', {
      ...opts,
      links: [],
      chains: [],
    })!;
    expect(v!.edges).toEqual([]);
  });
});
