import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import {
  DEFAULT_DETAIL_FLAGS,
  flagsFromQuery,
  flagsToQuery,
  detailFromFlags,
  flagsFromDetail,
} from '../src/kernel/views/relations/detail.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { MethodEdge } from '../src/kernel/ir/index.js';
import { methodNamesOf } from './helpers/mergeClasses.js';

/**
 * ★★★ v29：**显示开关** —— 「显示什么」的自由组合。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 要解决的问题（用户原话）
 * ══════════════════════════════════════════════════════════════
 *
 *   「关于数据体、基础设施、辅助方法、字段，
 *     都增加选择框在 rc-toolbar 让用户自由选择需要展示什么」
 *
 *   ★ 旧的五档（`detail`）是**加法**的 ——
 *     用户想要的组合**不成链**：
 *       · 类框 + 数据体（不要支撑层）
 *       · 方法框 + 数据体 + 支撑层（不要辅助方法）
 *       · 类框 + 数据体 + 字段（不要方法行）
 *
 *   ★ 所以新增**独立开关**（`flags`），
 *     五档保留为**向后兼容的快捷方式**。
 */

// ══════════════════════════════════════════════════════════
// 测试夹具
// ══════════════════════════════════════════════════════════

const CTRL = 'p:java:com.x.PoolController';
const SVC = 'p:java:com.x.PoolService';
const MAPPER = 'p:java:com.x.StockPoolMapper';
const CONVERTER = 'p:java:com.x.PoolConverter';
const PO = 'p:java:com.x.StockPoolPO';
const QUERY = 'p:java:com.x.PoolQuery';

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
    { name: 'list', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'List<PoolVO>' },
  ]),
  mkUnit(SVC, role('function'), 'service', [
    {
      name: 'list',
      params: [{ name: 'q', type: 'PoolQuery' }],
      returns: 'List<PoolVO>',
      calls: [{ target: 'toVO', receiver: 'PoolConverter', args: [] }],
    },
  ]),
  mkUnit(MAPPER, role('foundation'), 'repository', [
    { name: 'selectPage', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'Page<StockPoolPO>' },
  ]),
  mkUnit(CONVERTER, role('support'), 'support', [
    {
      name: 'toVO',
      params: [{ name: 'po', type: 'StockPoolPO' }],
      returns: 'PoolVO',
      calls: [{ target: 'getId', receiver: 'StockPoolPO', args: [] }],
    },
  ]),
  mkUnit(PO, role('data'), 'po', [
    { name: 'getId', params: [], returns: 'Long' },
    { name: 'getName', params: [], returns: 'String' },
  ]),
  mkUnit(QUERY, role('data'), 'dto', [
    { name: 'name', params: [], returns: 'String' },
  ]),
];

const entries: Entry[] = [];
const chains = [];

const methodEdges: MethodEdge[] = [
  { from: `${CTRL}#list`, to: `${SVC}#list`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#list`, to: `${CONVERTER}#toVO`, confidence: 0.9, via: 'resolved' },
  { from: `${CONVERTER}#toVO`, to: `${MAPPER}#selectPage`, confidence: 0.9, via: 'resolved' },
];

const opts = { units, links: [], entries, chains, methodEdges, tables: [] };

// ══════════════════════════════════════════════════════════
// ① 位掩码编解码
// ══════════════════════════════════════════════════════════

describe('★ v29 位掩码 —— 编解码', () => {
  it('★ 默认值 —— 数据体开、支撑层关、辅助方法开、字段开', () => {
    expect(DEFAULT_DETAIL_FLAGS.nodeKind).toBe('method');
    expect(DEFAULT_DETAIL_FLAGS.data).toBe(true);
    expect(DEFAULT_DETAIL_FLAGS.support).toBe(false);
    expect(DEFAULT_DETAIL_FLAGS.helper).toBe(true);
    expect(DEFAULT_DETAIL_FLAGS.fields).toBe(true);
    // ★★★ v30：类去重**恒定生效** —— 这个值只是兼容占位
    expect(DEFAULT_DETAIL_FLAGS.mergeClasses).toBe(true);
  });

  it('★ 编解码可逆（含「关」的开关）', () => {
    const flags = {
      nodeKind: 'class' as const,
      data: true,
      support: true,
      methodEdges: false,
      helper: false,
      fields: true,
      mergeClasses: true,
    };
    const q = flagsToQuery(flags);
    expect(q).toContain('class');
    expect(q).toContain('data');
    expect(q).toContain('support');
    expect(q).toContain('fields');
    expect(q).toContain('mergeClasses');
    // ★ 关掉的开关带 `-` 前缀
    expect(q).toContain('-helper');
    expect(q).toContain('-methodEdges');
    // ★ 往返**无损**
    expect(flagsFromQuery(q)).toEqual(flags);
  });

  it('★ 简写形式 —— 只写开着的', () => {
    // ★ 老客户端 / 手写形式：没列的 = 默认值
    const f = flagsFromQuery('method|data|support');
    expect(f).toBeDefined();
    expect(f!.data).toBe(true);
    expect(f!.support).toBe(true);
    // ★ 没列的用默认值
    expect(f!.helper).toBe(true);
    // ★★★ v30：类去重默认**开**（且恒定生效）
    expect(f!.mergeClasses).toBe(true);
  });

  it('★ 认不出来的字符串 → undefined（回落旧逻辑）', () => {
    expect(flagsFromQuery('')).toBeUndefined();
    expect(flagsFromQuery('garbage')).toBeUndefined();
  });

  it('★ 五档不被误解析成位掩码', () => {
    // ★ 'full' / 'class' 等既像档位又像开关名 ——
    //   只有 'class' 会命中，'full' 不会。
    expect(flagsFromQuery('full')).toBeUndefined();
  });

  it('★ 五档 ↔ 开关组可互转', () => {
    const fromChain = flagsFromDetail('chain');
    expect(fromChain.nodeKind).toBe('method');
    expect(fromChain.data).toBe(false);
    expect(fromChain.support).toBe(false);

    const fromFull = flagsFromDetail('full');
    expect(fromFull.nodeKind).toBe('class');
    expect(fromFull.data).toBe(true);
    expect(fromFull.support).toBe(true);

    // ★ 开关组 → 档位（能映射回去就映射）
    expect(detailFromFlags(fromFull)).toBe('full');
  });
});

// ══════════════════════════════════════════════════════════
// ② 开关的实际效果
// ══════════════════════════════════════════════════════════

describe('★ v29 开关 —— 实际效果', () => {
  it('★ data 关 → 没有数据体挂载点', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...opts,
      flags: { ...DEFAULT_DETAIL_FLAGS, data: false },
    })!;
    const mounts = v.mounts ?? [];
    expect(mounts.some((m) => m.domain === 'data')).toBe(false);
  });

  it('★ data 开 → 有数据体挂载点', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...opts,
      flags: { ...DEFAULT_DETAIL_FLAGS, data: true },
    })!;
    const mounts = v.mounts ?? [];
    expect(mounts.some((m) => m.domain === 'data')).toBe(true);
  });

  it('★ support 关 → 没有支撑层挂载点', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...opts,
      flags: { ...DEFAULT_DETAIL_FLAGS, data: true, support: false },
    })!;
    const mounts = v.mounts ?? [];
    expect(mounts.some((m) => m.domain === 'support')).toBe(false);
  });

  it('★ support 开 → 有支撑层挂载点', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...opts,
      flags: { ...DEFAULT_DETAIL_FLAGS, data: true, support: true },
    })!;
    const mounts = v.mounts ?? [];
    expect(mounts.some((m) => m.domain === 'support')).toBe(true);
  });

  it('★ nodeKind=class → 类框（一个类一个节点）', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...opts,
      flags: { ...DEFAULT_DETAIL_FLAGS, nodeKind: 'class' },
    })!;
    // ★ 类级视图里不该有方法级节点
    expect(v.nodes.some((n) => n.kind === 'method')).toBe(false);
  });

  it('★ nodeKind=method → 也恒定是类框（v30 起无条件合并）', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...opts,
      flags: { ...DEFAULT_DETAIL_FLAGS, nodeKind: 'method' },
    })!;
    // ★★★ v30：类去重**无条件生效** ——
    //   不管 nodeKind 是什么，节点恒定是类框。
    expect(v.nodes.some((n) => n.kind === 'method')).toBe(false);
    expect(v.nodes.some((n) => n.id === SVC)).toBe(true);
  });

  it('★ mergeClasses 恒定生效 → 同类的多个方法合并成一个节点', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...opts,
      // ★ 即使显式传 false，也**照样合并**（字段已废弃）
      flags: { ...DEFAULT_DETAIL_FLAGS, mergeClasses: false },
    })!;
    const ids = v.nodes.map((n) => n.id);
    // ★ 一个类只出现一次
    expect(ids).toContain(SVC);
    expect(ids).not.toContain(`${SVC}#list`);
    // ★ 方法在框里的槽位上
    const svc = v.nodes.find((n) => n.id === SVC)!;
    expect(methodNamesOf(svc)).toContain('list');
  });

  it('★ helper 关 → 辅助方法不出现', () => {
    const v = buildRelations(`${CTRL}#list`, {
      ...opts,
      flags: { ...DEFAULT_DETAIL_FLAGS, helper: false },
    })!;
    // ★ 辅助方法的标记不该再出现
    const helpers = v.nodes.filter((n) => n.method?.helper);
    expect(helpers).toHaveLength(0);
  });

  it('★ flags 优先于 detail（五档）', () => {
    // ★ detail 说「chain」（不要数据体），flags 说「要数据体」——
    //   flags 是**更精确**的表达，应该赢。
    const v = buildRelations(`${CTRL}#list`, {
      ...opts,
      detail: 'chain',
      flags: { ...DEFAULT_DETAIL_FLAGS, data: true },
    })!;
    expect((v.mounts ?? []).some((m) => m.domain === 'data')).toBe(true);
  });

  it('★ 只传 detail（老客户端）→ 行为不变', () => {
    const v = buildRelations(`${CTRL}#list`, { ...opts, detail: 'chain' })!;
    expect((v.mounts ?? []).some((m) => m.domain === 'data')).toBe(false);
  });

  it('★ 非数据体类（入口/功能）从 deps 投影成员属性字段，参数注入除外', () => {
    const unitsWithDeps: CodeUnit[] = units.map((u) =>
      u.id === SVC
        ? {
            ...u,
            deps: [
              { typeName: 'StockPoolMapper', name: 'poolMapper', via: '持有', final: true },
              { typeName: 'PoolConverter', name: 'converter', via: '构造注入' },
              { typeName: 'PoolQuery', name: 'q', via: '参数注入' },
            ],
          }
        : u,
    );
    const v = buildRelations(`${CTRL}#list`, {
      ...opts,
      units: unitsWithDeps,
      flags: { ...DEFAULT_DETAIL_FLAGS, fields: true },
    })!;
    const svc = v.nodes.find((n) => n.id === SVC);
    expect(svc?.fields).toEqual([
      { name: 'poolMapper', type: 'StockPoolMapper', required: true, comment: '持有' },
      { name: 'converter', type: 'PoolConverter', required: false, comment: '构造注入' },
    ]);

    const hidden = buildRelations(`${CTRL}#list`, {
      ...opts,
      units: unitsWithDeps,
      flags: { ...DEFAULT_DETAIL_FLAGS, fields: false },
    })!;
    expect(hidden.nodes.find((n) => n.id === SVC)?.fields).toBeUndefined();
  });
});
