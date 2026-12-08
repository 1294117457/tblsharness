import { describe, expect, it } from 'vitest';
import { buildProjectTree } from '../src/components/projectTree';
import type { CodeUnit, Entry } from '../src/api/types';

/**
 * ★★★ v19：入口层分组 —— **与功能层 / 基础层同构**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 目标形状
 * ══════════════════════════════════════════════════════════════
 *
 *   入口
 *   ▸ RoleController          (6 个方法)
 *       all()          ← GET  /api/roles
 *       create()       ← POST /api/roles
 *
 *   ★★★ v19 之前（老形状）：
 *     入口
 *     ▸ RoleController
 *         GET    /api/roles                  ← 路由项
 *         POST   /api/roles                  ← 路由项
 *         PATCH  /api/roles/{id}            ← 路由项
 *
 *   路由项被去掉了 —— 路由串并进方法的副标题。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么测这个
 * ══════════════════════════════════════════════════════════════
 *
 *   按路径分组的两个硬伤：
 *
 *   ① 同一个文件被劈成多组
 *      `RoleController` 的 6 个接口路径跨 `/api` 和 `/api/roles` 两组。
 *
 *   ② 不同文件混在同一组
 *      FastAPI 的 `config.py`（18 个接口）和 `dist.py` 共享
 *      `/api/quant` 前缀 → 全挤在一组。
 *
 *   这两个都是**回归高发点** —— 谁改一下分组逻辑就可能复发。
 */

// ══════════════════════════════════════════════════════════
// 测试夹具
// ══════════════════════════════════════════════════════════

/** 一个 Java Controller 单元。 */
function javaUnit(className: string, file: string, methods?: string[]): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'component', layer: 'entry', roleSource: 'fact' },
    fqn: `com.attribution.auth.controller.${className}`,
    file,
    kind: 'controller',
    belong: 'primary',
    ...(methods
      ? {
          methods: methods.map((name) => ({ name, params: [], returns: 'void' })),
        }
      : {}),
  } as CodeUnit;
}

/** 一个 FastAPI router 文件单元。 */
function pythonUnit(file: string, methods?: string[]): CodeUnit {
  return {
    id: `backend:python:${file.replace(/\.py$/, '').replace(/\//g, '.')}`,
    projectId: 'backend',
    stack: 'python',
    role: { category: 'component', layer: 'entry', roleSource: 'fact' },
    fqn: file.replace(/\.py$/, '').replace(/\//g, '.'),
    file,
    kind: 'router',
    belong: 'primary',
    ...(methods
      ? {
          methods: methods.map((name) => ({ name, params: [], returns: 'void' })),
        }
      : {}),
  } as CodeUnit;
}

/** 一个 HTTP 入口。 */
function httpEntry(
  method: string,
  path: string,
  ownerUnitId: string,
  handler: string,
): Entry {
  return {
    id: `backend:http:${method} ${path}`,
    projectId: 'backend',
    stack: 'java',
    kind: 'http',
    label: `${method} ${path}`,
    path,
    method: method as Entry['method'],
    ownerUnitId,
    handler,
    directUnitIds: [ownerUnitId],
  } as Entry;
}

// ══════════════════════════════════════════════════════════
// 用例
// ══════════════════════════════════════════════════════════

describe('入口分组 —— 与功能层 / 基础层同构', () => {
  it('Spring：同一个 Controller 的方法不再被路径劈开', () => {
    const controller = javaUnit(
      'RoleController',
      'attribution-auth/src/main/java/com/attribution/auth/controller/RoleController.java',
      ['all', 'create', 'update', 'delete', 'permissions', 'assignPermissions'],
    );
    const entries = [
      httpEntry('GET', '/api/roles', controller.id, 'all'),
      httpEntry('POST', '/api/roles', controller.id, 'create'),
      httpEntry('PATCH', '/api/roles/{id}', controller.id, 'update'),
      httpEntry('DELETE', '/api/roles/{id}', controller.id, 'delete'),
      httpEntry('GET', '/api/roles/{id}/permissions', controller.id, 'permissions'),
      httpEntry('PUT', '/api/roles/{id}/permissions', controller.id, 'assignPermissions'),
    ];

    const tree = buildProjectTree({
      projectId: 'backend',
      units: [controller],
      entries,
    });
    const entryCat = tree.categories.find((c) => c.category === 'entry')!;

    // ★ 只应该有一个组 —— 全部方法归在 RoleController 下
    expect(entryCat.groups).toHaveLength(1);
    expect(entryCat.groups[0]!.label).toBe('RoleController');
    // ★★★ v32：组内 = 1 个类项 + 6 个方法项
    expect(entryCat.groups[0]!.items).toHaveLength(7);
    expect(entryCat.groups[0]!.items[0]!.kind).toBe('unit');

    // ★ 组副标题 —— 「6 个方法」（与功能层、基础层同口径）
    expect(entryCat.groups[0]!.sub).toBe('6 个方法');
  });

  it('★ 组内是**方法**项（不是路由项）', () => {
    const controller = javaUnit('RoleController', 'src/java/RoleController.java', [
      'all',
      'create',
    ]);
    const entries = [
      httpEntry('GET', '/api/roles', controller.id, 'all'),
      httpEntry('POST', '/api/roles', controller.id, 'create'),
    ];

    const tree = buildProjectTree({
      projectId: 'backend',
      units: [controller],
      entries,
    });
    const entryCat = tree.categories.find((c) => c.category === 'entry')!;
    const items = entryCat.groups[0]!.items;

    // ★★★ v32：第 0 项是**类项**（不带 `#`）——
    //   内核据此走**类级** BFS，能画出 UML 的类关系。
    expect(items[0]!.kind).toBe('unit');
    expect(items[0]!.id).toBe('backend:java:RoleController');

    // ★★★ 其余全是方法项 ★★★
    expect(items.slice(1).every((i) => i.kind === 'method')).toBe(true);

    // ★ 方法 id 带 `#` —— 内核据此走**方法级** BFS
    expect(items.slice(1).map((i) => i.id).sort()).toEqual([
      'backend:java:RoleController#all',
      'backend:java:RoleController#create',
    ]);

    // ★★★ 不该再有路由项（做减法） ★★★
    expect(items.some((i) => i.kind === 'entry')).toBe(false);
    expect(items.some((i) => i.id.startsWith('entry:'))).toBe(false);
  });

  it('★ 路由串并进方法的**副标题** —— 信息没丢', () => {
    const controller = javaUnit('RoleController', 'src/java/RoleController.java', [
      'all',
      'create',
    ]);
    const entries = [
      httpEntry('GET', '/api/roles', controller.id, 'all'),
      httpEntry('POST', '/api/roles', controller.id, 'create'),
    ];

    const tree = buildProjectTree({
      projectId: 'backend',
      units: [controller],
      entries,
    });
    const entryCat = tree.categories.find((c) => c.category === 'entry')!;
    const items = entryCat.groups[0]!.items;

    const all = items.find((i) => i.id.endsWith('#all'))!;
    expect(all.sub).toContain('GET /api/roles');

    const create = items.find((i) => i.id.endsWith('#create'))!;
    expect(create.sub).toContain('POST /api/roles');
  });

  it('★ 一个方法有多个路由 —— 副标题列全', () => {
    const controller = javaUnit('RoleController', 'src/java/RoleController.java', ['save']);
    const entries = [
      httpEntry('POST', '/api/roles', controller.id, 'save'),
      httpEntry('PUT', '/api/roles', controller.id, 'save'),
    ];

    const tree = buildProjectTree({
      projectId: 'backend',
      units: [controller],
      entries,
    });
    const entryCat = tree.categories.find((c) => c.category === 'entry')!;
    // ★★★ v32：第 0 项是**类项** —— 方法项从第 1 项开始
    const item = entryCat.groups[0]!.items.find((i) => i.id.endsWith('#save'))!;

    expect(item.sub).toContain('POST /api/roles');
    expect(item.sub).toContain('PUT /api/roles');
  });

  it('★ 没有路由的方法 —— 副标题用签名', () => {
    const controller = javaUnit('RoleController', 'src/java/RoleController.java', [
      'all',
      'helper',
    ]);
    const entries = [httpEntry('GET', '/api/roles', controller.id, 'all')];

    const tree = buildProjectTree({
      projectId: 'backend',
      units: [controller],
      entries,
    });
    const entryCat = tree.categories.find((c) => c.category === 'entry')!;
    const helper = entryCat.groups[0]!.items.find((i) => i.id.endsWith('#helper'))!;

    // ★ 没有路由 → 用签名（和功能层同口径）
    expect(helper.sub).toContain('helper');
  });

  it('Spring：不同 Controller 分成不同组', () => {
    const roleCtl = javaUnit('RoleController', 'src/java/RoleController.java', ['all']);
    const userCtl = javaUnit('UserController', 'src/java/UserController.java', ['list']);
    const entries = [
      httpEntry('GET', '/api/roles', roleCtl.id, 'all'),
      httpEntry('GET', '/api/users', userCtl.id, 'list'),
    ];

    const tree = buildProjectTree({
      projectId: 'backend',
      units: [roleCtl, userCtl],
      entries,
    });
    const entryCat = tree.categories.find((c) => c.category === 'entry')!;

    expect(entryCat.groups).toHaveLength(2);
    expect(entryCat.groups.map((g) => g.label).sort()).toEqual([
      'RoleController',
      'UserController',
    ]);
  });

  it('FastAPI：一个 router 文件的多个端点归为一组', () => {
    const config = pythonUnit('src/context/bar/api/router/config.py', [
      'list_bars',
      'save_bar',
      'delete_bar',
      'list_factors',
    ]);
    const dist = pythonUnit('src/context/materialize/api/router/dist.py', ['rows']);
    const entries = [
      httpEntry('GET', '/api/quant/config/bars', config.id, 'list_bars'),
      httpEntry('POST', '/api/quant/config/bars', config.id, 'save_bar'),
      httpEntry('DELETE', '/api/quant/config/bars/{bar_code}', config.id, 'delete_bar'),
      httpEntry('GET', '/api/quant/config/factors', config.id, 'list_factors'),
      httpEntry('POST', '/api/quant/dist/rows', dist.id, 'rows'),
    ];

    const tree = buildProjectTree({
      projectId: 'backend',
      units: [config, dist],
      entries,
    });
    const entryCat = tree.categories.find((c) => c.category === 'entry')!;

    // ★ 两个文件 → 两组（路径前缀相同也不能混）
    expect(entryCat.groups).toHaveLength(2);

    const configGroup = entryCat.groups.find((g) => g.label.includes('config'))!;
    // ★★★ v32：组内 = 1 个类项 + 4 个方法项
    expect(configGroup.items).toHaveLength(5);
    expect(configGroup.items.map((i) => i.id)).toContain(
      `backend:python:src.context.bar.api.router.config#list_bars`,
    );
  });

  it('兜底：找不到承载单元的入口归到「其它入口」', () => {
    const tree = buildProjectTree({
      projectId: 'backend',
      units: [],
      entries: [httpEntry('GET', '/api/roles', 'backend:java:Gone', 'all')],
    });
    const entryCat = tree.categories.find((c) => c.category === 'entry')!;

    expect(entryCat.groups).toHaveLength(1);
    expect(entryCat.groups[0]!.label).toBe('其它入口');
    // ★ 兜底组保留路由项 —— 至少知道有这么个对外接口
    expect(entryCat.groups[0]!.items).toHaveLength(1);
    expect(entryCat.groups[0]!.items[0]!.kind).toBe('entry');
  });

  it('分组 id 用 unitId —— 显示名撞名也不会合并', () => {
    // ★ `quant/api/router/config.py` 和 `materialize/api/router/config.py`
    //   显示名都是 `router/config` —— 但它们是**两个不同的文件**。
    const a = pythonUnit('src/context/quant/api/router/config.py', ['list_bars']);
    const b = pythonUnit('src/context/materialize/api/router/config.py', ['rows']);
    const entries = [
      httpEntry('GET', '/api/quant/config/bars', a.id, 'list_bars'),
      httpEntry('GET', '/api/materialize/dist/rows', b.id, 'rows'),
    ];

    const tree = buildProjectTree({
      projectId: 'backend',
      units: [a, b],
      entries,
    });
    const entryCat = tree.categories.find((c) => c.category === 'entry')!;

    // ★ 两个组，不是一个
    expect(entryCat.groups).toHaveLength(2);
    // ★ 组 id 唯一
    expect(new Set(entryCat.groups.map((g) => g.id)).size).toBe(2);
  });
});
