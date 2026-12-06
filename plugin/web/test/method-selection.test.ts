import { describe, expect, it } from 'vitest';
import { buildProjectTree, type TreeItem } from '../src/components/projectTree';
import { pickTreeTarget } from '../src/components/CombinedView';
import type { CodeUnit } from '../src/api/types';

/**
 * ★★★ v18 回归：**选中方法 → 中心是方法 id，不是单元 id**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 用户的原话
 * ══════════════════════════════════════════════════════════════
 *
 *   「当前我选中一个 controller 的一个方法，
 *     会显示这个 controller 所有方法关联的 service」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 根因
 * ══════════════════════════════════════════════════════════════
 *
 *   Web 层在选中方法项时传的是**单元 id**（`PoolController`）。
 *   内核按 id 里有没有 `#` 判断走哪套 BFS：
 *     带 `#` → 方法级 BFS（方法级调用边）→ 精准
 *     不带   → 类级 BFS（文件级引用边）→ 整个类的引用都进来
 *
 *   所以「方法 id」这件事是 Web 层和内核之间的**接口契约**。
 */

/** 一个 Java Service（功能层）—— 功能层的树里有**方法项**。 */
function javaService(className: string): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'component', layer: 'function', roleSource: 'fact' },
    fqn: `com.attribution.pool.${className}`,
    file: `pool/src/main/java/com/attribution/pool/${className}.java`,
    kind: 'service',
    belong: 'primary',
    methods: [
      { name: 'list', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'List<PoolVO>' },
      { name: 'collect', params: [{ name: 'cmd', type: 'CollectCmd' }], returns: 'void' },
    ],
  } as CodeUnit;
}

/** 一个 Java Controller（入口层）—— 入口分类只展示**接口**，不含方法项。 */
function javaController(className: string): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'component', layer: 'entry', roleSource: 'fact' },
    fqn: `com.attribution.pool.${className}`,
    file: `pool/src/main/java/com/attribution/pool/${className}.java`,
    kind: 'controller',
    belong: 'primary',
    methods: [
      { name: 'list', params: [{ name: 'q', type: 'PoolQuery' }], returns: 'List<PoolVO>' },
      { name: 'collect', params: [{ name: 'cmd', type: 'CollectCmd' }], returns: 'void' },
    ],
  } as CodeUnit;
}

/** 在树里找到某个 id 的项。 */
function findItem(items: TreeItem[], id: string): TreeItem | undefined {
  return items.find((i) => i.id === id);
}

/** 递归收集所有项。 */
function allItems(cats: ReturnType<typeof buildProjectTree>['categories']): TreeItem[] {
  const out: TreeItem[] = [];
  for (const c of cats) {
    for (const g of c.groups) {
      out.push(...g.items);
      for (const child of g.children) out.push(...child.items);
    }
  }
  return out;
}

describe('v18 —— 选中方法项传方法 id', () => {
  it('★ 树里的方法项 id 是 `<unitId>#<method>`', () => {
    const tree = buildProjectTree({
      projectId: 'backend',
      units: [javaService('PoolService')],
      entries: [],
    });
    const items = allItems(tree.categories);

    const listItem = findItem(items, 'backend:java:PoolService#list');
    expect(listItem).toBeDefined();
    expect(listItem!.kind).toBe('method');
    // ★ id 带 `#` —— 这是内核识别「方法级中心」的依据
    expect(listItem!.id).toContain('#');
  });

  it('★ 选中方法项 → 中心是方法 id（带 #）', () => {
    const tree = buildProjectTree({
      projectId: 'backend',
      units: [javaService('PoolService')],
      entries: [],
    });
    const items = allItems(tree.categories);
    const listItem = findItem(items, 'backend:java:PoolService#list')!;

    const picked = pickTreeTarget(listItem);

    // ★★★ 核心断言：中心是**方法 id**，不是单元 id ★★★
    expect(picked.centerId).toBe('backend:java:PoolService#list');
    expect(picked.centerId).toContain('#');
    // ★ 不能退回单元 id —— 那正是 bug
    expect(picked.centerId).not.toBe('backend:java:PoolService');
  });

  it('★ 选中方法项 —— 显示名带方法名', () => {
    const tree = buildProjectTree({
      projectId: 'backend',
      units: [javaService('PoolService')],
      entries: [],
    });
    const items = allItems(tree.categories);
    const listItem = findItem(items, 'backend:java:PoolService#list')!;

    const picked = pickTreeTarget(listItem);
    expect(picked.label).toContain('list()');
  });

  it('★ 选中**单元**项 → 中心还是单元 id（不变）', () => {
    // ★ 功能层的结构是「一个类 = 一组」，组里只列方法项，
    //   **类本身不是 item** —— 所以这里用入口层验证单元级选中。
    const tree = buildProjectTree({
      projectId: 'backend',
      units: [javaController('PoolController')],
      entries: [],
    });
    const items = allItems(tree.categories);

    // ★ 入口层没有承载单元时，只有「其它入口」组 —— 没有单元项。
    //   所以这里直接构造一个单元项来验证 pickTreeTarget 的分支。
    const unitItem: TreeItem = {
      id: 'backend:java:PoolController',
      kind: 'unit',
      label: 'PoolController',
      category: 'function',
    };

    const picked = pickTreeTarget(unitItem);
    expect(picked.centerId).toBe('backend:java:PoolController');
    expect(picked.centerId).not.toContain('#');
    void items;
  });

  it('★ 选中**入口**项 → 中心是 entry id（不变）', () => {
    // ★ v19：入口分类不再有路由项 —— 路由项只存在于「其它入口」兜底组。
    //   这里直接构造一个入口项验证分支。
    const entryItem: TreeItem = {
      id: 'entry:backend:http:GET /api/pools',
      kind: 'entry',
      label: 'GET /api/pools',
      category: 'entry',
    };

    const picked = pickTreeTarget(entryItem);
    expect(picked.centerId).toBe('entry:backend:http:GET /api/pools');
  });

  it('★★ 入口层的 Controller 也有**方法项**（用户要选的就是它）', () => {
    // ★ 用户的原话：「我选中一个 controller 的一个方法」——
    //   Controller 在入口层。
    //
    //   ★ v19：入口分类现在和功能层 / 基础层**同构** ——
    //     一组 = 一个 Controller，组内 = 它的方法。
    const tree = buildProjectTree({
      projectId: 'backend',
      units: [javaController('PoolController')],
      entries: [
        {
          id: 'backend:http:GET /api/pools',
          projectId: 'backend',
          stack: 'java',
          kind: 'http',
          label: 'GET /api/pools',
          path: '/api/pools',
          method: 'GET',
          handler: 'list',
          ownerUnitId: 'backend:java:PoolController',
          directUnitIds: [],
        },
      ],
    });
    const items = allItems(tree.categories);

    // ★ Controller 的方法项必须存在
    const listItem = findItem(items, 'backend:java:PoolController#list');
    expect(listItem).toBeDefined();
    expect(listItem!.kind).toBe('method');

    // ★ 选中它 → 中心是方法 id
    const picked = pickTreeTarget(listItem!);
    expect(picked.centerId).toBe('backend:java:PoolController#list');
  });

  it('★ v19：入口分类里**没有路由项**了（做减法）', () => {
    const tree = buildProjectTree({
      projectId: 'backend',
      units: [javaController('PoolController')],
      entries: [
        {
          id: 'backend:http:GET /api/pools',
          projectId: 'backend',
          stack: 'java',
          kind: 'http',
          label: 'GET /api/pools',
          path: '/api/pools',
          method: 'GET',
          handler: 'list',
          ownerUnitId: 'backend:java:PoolController',
          directUnitIds: [],
        },
      ],
    });
    const entryCat = tree.categories.find((c) => c.category === 'entry')!;

    // ★★★ 入口分类下没有任何 `entry:` 路由项 ★★★
    for (const g of entryCat.groups) {
      expect(g.items.some((i) => i.kind === 'entry')).toBe(false);
      expect(g.items.some((i) => i.id.startsWith('entry:'))).toBe(false);
    }
  });
});
