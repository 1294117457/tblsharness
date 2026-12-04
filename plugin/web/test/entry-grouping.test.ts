import { describe, expect, it } from 'vitest';
import { buildProjectTree } from '../src/components/projectTree';
import type { CodeUnit, Entry } from '../src/api/types';

/**
 * ★★★ 入口层分组 —— 按**承载文件**分，不按路径分。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么测这个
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
function javaUnit(className: string, file: string): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'component', layer: 'entry', roleSource: 'fact' },
    fqn: `com.attribution.auth.controller.${className}`,
    file,
    kind: 'controller',
    belong: 'primary',
  } as CodeUnit;
}

/** 一个 FastAPI router 文件单元。 */
function pythonUnit(file: string): CodeUnit {
  return {
    id: `backend:python:${file.replace(/\.py$/, '').replace(/\//g, '.')}`,
    projectId: 'backend',
    stack: 'python',
    role: { category: 'component', layer: 'entry', roleSource: 'fact' },
    fqn: file.replace(/\.py$/, '').replace(/\//g, '.'),
    file,
    kind: 'router',
    belong: 'primary',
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

describe('入口分组 —— 按承载文件', () => {
  it('Spring：同一个 Controller 的接口不再被路径劈开', () => {
    const controller = javaUnit(
      'RoleController',
      'attribution-auth/src/main/java/com/attribution/auth/controller/RoleController.java',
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

    // ★ 只应该有一个组 —— 全部接口归在 RoleController 下
    expect(entryCat.groups).toHaveLength(1);
    expect(entryCat.groups[0]!.label).toBe('RoleController');
    expect(entryCat.groups[0]!.items).toHaveLength(6);

    // ★ 每个接口都带着方法名
    expect(entryCat.groups[0]!.items.map((i) => i.handler).sort()).toEqual([
      'all',
      'assignPermissions',
      'create',
      'delete',
      'permissions',
      'update',
    ]);
  });

  it('Spring：不同 Controller 分成不同组', () => {
    const roleCtl = javaUnit('RoleController', 'src/java/RoleController.java');
    const userCtl = javaUnit('UserController', 'src/java/UserController.java');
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
    const config = pythonUnit('src/context/bar/api/router/config.py');
    const dist = pythonUnit('src/context/materialize/api/router/dist.py');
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
    expect(configGroup.items).toHaveLength(4);
    expect(configGroup.items.map((i) => i.handler)).toContain('list_bars');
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
  });

  it('分组 id 用 unitId —— 显示名撞名也不会合并', () => {
    // ★ `quant/api/router/config.py` 和 `materialize/api/router/config.py`
    //   显示名都是 `router/config` —— 但它们是**两个不同的文件**。
    const a = pythonUnit('src/context/quant/api/router/config.py');
    const b = pythonUnit('src/context/materialize/api/router/config.py');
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
