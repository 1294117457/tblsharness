import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { Chain } from '../src/kernel/ir/index.js';

/**
 * ★★★ v8：入口节点的合并 —— 「一个接口一个框，还是一个 Controller 一个框？」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 问题
 * ══════════════════════════════════════════════════════════════
 *
 *   以前以某个接口为中心时，画布上会出现**两个入口层的框**：
 *
 *     ┌────────────────────────────────┐
 *     │ GET /api/agent/tools/xxx/{id} │  ← 入口节点（路由串 + 1 个方法）
 *     └────────────────────────────────┘
 *     ┌────────────────────────────────┐
 *     │ XxxController                  │  ← 承载它的 Controller（类名 + N 个方法）
 *     │  · xxx()  ← 高亮              │
 *     │  · yyy()                      │
 *     └────────────────────────────────┘
 *
 *   两个框指向**同一个文件、同一批方法** —— 纯冗余，还占地方。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 期望
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 入口层只保留**一个框** —— 承载它的 Controller。
 *   ② 路由串降级成副标题（想看还在，但不抢主位）。
 *   ③ 切换同一个 Controller 的不同接口时：
 *      节点集合不变、方法顺序不变，**只有高亮的那个方法变了**。
 */

/** 一个带 3 个方法的 Controller。 */
const controller: CodeUnit = {
  id: 'p:java:com.x.AgentToolController',
  projectId: 'p',
  stack: 'java',
  role: role('entry'),
  fqn: 'com.x.AgentToolController',
  file: 'src/AgentToolController.java',
  kind: 'controller',
  belong: 'primary',
  methods: [
    { name: 'stock', params: [], returns: 'String' },
    { name: 'klines', params: [], returns: 'String' },
    { name: 'notices', params: [], returns: 'String' },
  ],
};

const service: CodeUnit = {
  id: 'p:java:com.x.NewsService',
  projectId: 'p',
  stack: 'java',
  role: role('function'),
  fqn: 'com.x.NewsService',
  file: 'src/NewsService.java',
  kind: 'service',
  belong: 'primary',
};

const units: CodeUnit[] = [controller, service];

/** 同一个 Controller 的三个接口。 */
const entries: Entry[] = [
  {
    id: 'e-stock',
    projectId: 'p',
    stack: 'java',
    kind: 'http',
    label: 'GET /api/tools/stock/{symbol}',
    path: '/api/tools/stock/{symbol}',
    method: 'GET',
    handler: 'stock',
    ownerUnitId: controller.id,
    directUnitIds: [],
  },
  {
    id: 'e-klines',
    projectId: 'p',
    stack: 'java',
    kind: 'http',
    label: 'GET /api/tools/klines/{symbol}',
    path: '/api/tools/klines/{symbol}',
    method: 'GET',
    handler: 'klines',
    ownerUnitId: controller.id,
    directUnitIds: [],
  },
  {
    id: 'e-notices',
    projectId: 'p',
    stack: 'java',
    kind: 'http',
    label: 'GET /api/tools/notices/{symbol}',
    path: '/api/tools/notices/{symbol}',
    method: 'GET',
    handler: 'notices',
    ownerUnitId: controller.id,
    directUnitIds: [],
  },
];

const links: Link[] = [
  {
    from: controller.id,
    to: service.id,
    kind: 'code',
    confidence: 1,
  },
];

/** 每条链路：入口 → Controller → Service。 */
function chainOf(entryId: string, activeName: string): Chain {
  return {
    id: entryId,
    projectId: 'p',
    entryId,
    label: entries.find((e) => e.id === entryId)!.label,
    path: entries.find((e) => e.id === entryId)!.path,
    method: 'GET',
    layers: [
      {
        unitId: controller.id,
        layer: 'entry',
        label: 'AgentToolController',
        file: controller.file,
        next: [service.id],
        method: {
          id: `${controller.id}#${activeName}`,
          name: activeName,
          unitId: controller.id,
          active: true,
          role: 'chain',
          order: controller.methods!.findIndex((m) => m.name === activeName),
        },
        siblings: controller.methods!
          .map((m, i) => ({ m, i }))
          .filter((x) => x.m.name !== activeName)
          .map((x) => ({
            id: `${controller.id}#${x.m.name}`,
            name: x.m.name,
            unitId: controller.id,
            active: false,
            role: 'sibling' as const,
            order: x.i,
          })),
      },
      {
        unitId: service.id,
        layer: 'function',
        label: 'NewsService',
        file: service.file,
        next: [],
      },
    ],
    satellites: [],
  } as unknown as Chain;
}

const chains = [chainOf('e-stock', 'stock'), chainOf('e-klines', 'klines'), chainOf('e-notices', 'notices')];

const opts = { units, links, entries, chains };

describe('v8 —— 入口节点与承载 Controller 合并', () => {
  it('★ 入口层只出现一个框（承载它的 Controller）', () => {
    const v = buildRelations('entry:e-notices', opts)!;

    // ★ 不该再有独立的 entry 节点
    expect(v.nodes.filter((n) => n.kind === 'entry')).toHaveLength(0);

    // ★ Controller 作为入口层的框出现
    const ctrl = v.nodes.find((n) => n.id === controller.id);
    expect(ctrl).toBeDefined();
    expect(ctrl!.layer).toBe('entry');
    expect(ctrl!.label).toBe('AgentToolController');
  });

  it('★ 路由串降级成副标题（不抢主位）', () => {
    const v = buildRelations('entry:e-notices', opts)!;
    const ctrl = v.nodes.find((n) => n.id === controller.id)!;
    expect(ctrl.sub).toContain('GET /api/tools/notices/{symbol}');
    // ★ 主位还是类名
    expect(ctrl.label).toBe('AgentToolController');
  });

  it('★ 切换接口 —— 节点集合完全不变', () => {
    const a = buildRelations('entry:e-stock', opts)!;
    const b = buildRelations('entry:e-klines', opts)!;
    const c = buildRelations('entry:e-notices', opts)!;

    const idsOf = (v: typeof a) => v.nodes.map((n) => n.id).sort().join('|');
    expect(idsOf(a)).toBe(idsOf(b));
    expect(idsOf(b)).toBe(idsOf(c));
  });

  it('★ 切换接口 —— 方法顺序不变，只是高亮换了', () => {
    const orderOf = (entryId: string) => {
      const v = buildRelations(`entry:${entryId}`, opts)!;
      const ctrl = v.nodes.find((n) => n.id === controller.id)!;
      // ★ UI 的渲染口径：按 order 排
      return [ctrl.method, ...(ctrl.siblings ?? [])]
        .filter(Boolean)
        .sort((a, b) => (a!.order ?? 0) - (b!.order ?? 0))
        .map((m) => m!.name)
        .join(',');
    };

    const expected = 'stock,klines,notices';
    expect(orderOf('e-stock')).toBe(expected);
    expect(orderOf('e-klines')).toBe(expected);
    expect(orderOf('e-notices')).toBe(expected);
  });

  it('★ 切换接口 —— 高亮的方法跟着接口走', () => {
    for (const [entryId, method] of [
      ['e-stock', 'stock'],
      ['e-klines', 'klines'],
      ['e-notices', 'notices'],
    ] as const) {
      const v = buildRelations(`entry:${entryId}`, opts)!;
      const ctrl = v.nodes.find((n) => n.id === controller.id)!;
      expect(ctrl.method?.name).toBe(method);
      expect(ctrl.method?.active).toBe(true);
    }
  });

  it('★ 边改指 Controller（入口节点没了，边得跟上）', () => {
    const v = buildRelations('entry:e-notices', opts)!;
    // ★ 没有任何边还指向已删除的入口节点
    expect(v.edges.some((e) => e.from === 'entry:e-notices')).toBe(false);
    expect(v.edges.some((e) => e.to === 'entry:e-notices')).toBe(false);
    // ★ Controller 和 Service 之间仍然连着
    expect(
      v.edges.some(
        (e) =>
          (e.from === controller.id && e.to === service.id) ||
          (e.from === service.id && e.to === controller.id),
      ),
    ).toBe(true);
  });

  it('★ 入口没有 ownerUnitId 时 —— 保留入口节点（别把画布清空）', () => {
    const orphanEntries: Entry[] = [
      {
        id: 'e-orphan',
        projectId: 'p',
        stack: 'java',
        kind: 'http',
        label: 'GET /api/orphan',
        path: '/api/orphan',
        method: 'GET',
        directUnitIds: [],
      },
    ];
    const orphanChains = [
      {
        id: 'e-orphan',
        entryId: 'e-orphan',
        projectId: 'p',
        stack: 'java',
        label: 'GET /api/orphan',
        path: '/api/orphan',
        method: 'GET',
        layers: [{ unitId: service.id, layer: 'function' as const, label: 'NewsService', file: service.file, next: [] }],
        satellites: [],
      } as unknown as Chain,
    ];

    const v = buildRelations('entry:e-orphan', {
      units,
      links,
      entries: orphanEntries,
      chains: orphanChains,
    })!;
    // ★ 入口节点还在（它没有承载 Controller 可合并）
    expect(v.nodes.some((n) => n.kind === 'entry')).toBe(true);
  });
});
