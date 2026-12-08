import { describe, expect, it } from 'vitest';
import { buildProjectTree } from '../src/components/projectTree';
import type { CodeUnit, Entry } from '../src/api/types';

/**
 * ★★★ v19 快照 —— 三个链路层的**同构**验证。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 用户的要求
 * ══════════════════════════════════════════════════════════════
 *
 *   「入口层当前我看有接口路由和方法，
 *     然后功能层只有方法，
 *     请将入口层的接口路由去掉，相关的关联方法也去掉
 *     和功能层持久层那样保持一致，先做减法」
 *
 *   ★ 也就是说：三个链路层必须是**同一个模子**：
 *     一组 = 一个类，组内 = 方法。
 */

/** 打印一棵树的分类 / 组 / 项结构。 */
function dumpTree(units: CodeUnit[], entries: Entry[]): string {
  const tree = buildProjectTree({ projectId: 'backend', units, entries });
  const lines: string[] = [];
  for (const cat of tree.categories) {
    if (!cat.groups.length) continue;
    lines.push(`${cat.label} (${cat.count})`);
    for (const g of cat.groups) {
      lines.push(`  ▸ ${g.label}${g.sub ? `  [${g.sub}]` : ''}`);
      for (const i of g.items) {
        lines.push(`      ${i.label}${i.sub ? `  — ${i.sub}` : ''}`);
      }
    }
  }
  return lines.join('\n');
}

const controller = {
  id: 'backend:java:PoolController',
  projectId: 'backend',
  stack: 'java',
  role: { category: 'component', layer: 'entry', roleSource: 'fact' },
  fqn: 'com.x.PoolController',
  file: 'src/PoolController.java',
  kind: 'controller',
  belong: 'primary',
  methods: [
    { name: 'list', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'List<PoolVO>' },
    { name: 'create', params: [{ name: 'cmd', type: 'PoolCmd' }], returns: 'Long' },
    { name: 'helper', params: [], returns: 'void' },
  ],
} as CodeUnit;

const service = {
  id: 'backend:java:PoolService',
  projectId: 'backend',
  stack: 'java',
  role: { category: 'component', layer: 'function', roleSource: 'fact' },
  fqn: 'com.x.PoolService',
  file: 'src/PoolService.java',
  kind: 'service',
  belong: 'primary',
  methods: [
    { name: 'list', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'List<PoolVO>' },
    { name: 'create', params: [{ name: 'cmd', type: 'PoolCmd' }], returns: 'Long' },
  ],
} as CodeUnit;

const mapper = {
  id: 'backend:java:StockPoolMapper',
  projectId: 'backend',
  stack: 'java',
  role: { category: 'component', layer: 'foundation', roleSource: 'fact' },
  fqn: 'com.x.StockPoolMapper',
  file: 'src/StockPoolMapper.java',
  kind: 'repository',
  belong: 'primary',
  methods: [{ name: 'selectPage', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'Page<StockPoolPO>' }],
} as CodeUnit;

const entries = [
  {
    id: 'backend:http:GET /api/pools',
    projectId: 'backend',
    stack: 'java',
    kind: 'http',
    label: 'GET /api/pools',
    path: '/api/pools',
    method: 'GET',
    ownerUnitId: controller.id,
    handler: 'list',
    directUnitIds: [],
  },
  {
    id: 'backend:http:POST /api/pools',
    projectId: 'backend',
    stack: 'java',
    kind: 'http',
    label: 'POST /api/pools',
    path: '/api/pools',
    method: 'POST',
    ownerUnitId: controller.id,
    handler: 'create',
    directUnitIds: [],
  },
] as Entry[];

describe('v19 快照 —— 三个链路层同构', () => {
  it('★ 打印结构（人工核对）', () => {
    const out = dumpTree([controller, service, mapper], entries);
    // eslint-disable-next-line no-console
    console.log('\n' + out + '\n');
    expect(out).toContain('入口');
  });

  it('★★★ v32：入口 / 功能 / 基础 三层的项 = **1 个类项 + 若干方法项**', () => {
    const tree = buildProjectTree({
      projectId: 'backend',
      units: [controller, service, mapper],
      entries,
    });

    for (const cat of tree.categories) {
      if (!['entry', 'function', 'foundation'].includes(cat.category)) continue;
      for (const g of cat.groups) {
        // ★★★ v32：每组**第一项**是类项（UML 的本体），
        //   后面才是方法项。
        expect(g.items.length, `分类 ${cat.category} 的组 ${g.label} 是空的`).toBeGreaterThan(0);
        expect(
          g.items[0]!.kind,
          `分类 ${cat.category} 的组 ${g.label} 第一项不是类项`,
        ).toBe('unit');
        // ★ 类项的 id **不带 `#`** —— 内核据此走类级 BFS
        expect(g.items[0]!.id.includes('#')).toBe(false);
        // ★ 其余都是方法项
        expect(
          g.items.slice(1).every((i) => i.kind === 'method'),
          `分类 ${cat.category} 的组 ${g.label} 里有非方法项`,
        ).toBe(true);
      }
    }
  });

  it('★ 三层的组结构一致：组 = 一个类，组内 = 方法', () => {
    const tree = buildProjectTree({
      projectId: 'backend',
      units: [controller, service, mapper],
      entries,
    });

    const shapeOf = (category: string) => {
      const cat = tree.categories.find((c) => c.category === category)!;
      return cat.groups.map((g) => ({
        label: g.label,
        // ★★★ v32：组内 = 1 个类项 + 方法项
        methods: g.items.map((i) => i.label),
        // ★ 组副标题口径一致：「N 个方法」
        sub: g.sub,
      }));
    };

    expect(shapeOf('entry')).toEqual([
      {
        label: 'PoolController',
        // ★ 第一项是类项（label = 类名，不带 `()`）
        methods: ['PoolController', 'list()', 'create()', 'helper()'],
        sub: '3 个方法',
      },
    ]);
    expect(shapeOf('function')).toEqual([
      {
        label: 'PoolService',
        methods: ['PoolService', 'list()', 'create()'],
        sub: '2 个方法',
      },
    ]);
    expect(shapeOf('foundation')).toEqual([
      {
        label: 'StockPoolMapper',
        methods: ['StockPoolMapper', 'selectPage()'],
        sub: '1 个方法',
      },
    ]);
  });

  it('★ 入口层的路由串进了副标题 —— 信息没丢', () => {
    const tree = buildProjectTree({
      projectId: 'backend',
      units: [controller, service, mapper],
      entries,
    });
    const cat = tree.categories.find((c) => c.category === 'entry')!;
    const items = cat.groups[0]!.items;

    const list = items.find((i) => i.id.endsWith('#list'))!;
    expect(list.sub).toContain('GET /api/pools');

    const create = items.find((i) => i.id.endsWith('#create'))!;
    expect(create.sub).toContain('POST /api/pools');

    // ★ 没有路由的私有方法 → 用签名
    const helper = items.find((i) => i.id.endsWith('#helper'))!;
    expect(helper.sub).toContain('helper');
  });
});
