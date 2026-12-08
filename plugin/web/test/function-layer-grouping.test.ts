import { describe, expect, it } from 'vitest';
import { buildProjectTree } from '../src/components/projectTree';
import type { CodeUnit } from '../src/api/types';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ 功能层分组 —— 按**类**分，组内列方法（UML 类图）
 * ══════════════════════════════════════════════════════════════
 *
 * 旧行为：按包路径分组 → `service/` 下所有 Service 挤进一组，
 *         点开只有一串类名，看不到任何方法。
 *
 * 新行为：一个类一组，组内是它的方法：
 *
 *   功能层
 *   ▸ RoleService          (2 个方法)
 *       list()
 *       create()
 *
 * ★ 这是「像 UML 类图一样看功能层」的落地点 ——
 *   类框里列方法，方法带着签名和返回类型。
 */

// ══════════════════════════════════════════════════════════
// 测试夹具
// ══════════════════════════════════════════════════════════

/** 一个 Java Service 单元（带方法）。 */
function javaService(
  className: string,
  methods: { name: string; params?: { name: string; type: string }[]; returns?: string }[],
): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'component', layer: 'function', roleSource: 'fact' },
    fqn: `com.attribution.auth.service.${className}`,
    file: `attribution-auth/src/main/java/com/attribution/auth/service/${className}.java`,
    kind: 'service',
    belong: 'primary',
    methods,
  } as CodeUnit;
}

/** 一个已被合并进接口的实现类（内核会打这个标记）。 */
function mergedImpl(className: string): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'component', layer: 'function', roleSource: 'fact' },
    fqn: `com.attribution.auth.service.impl.${className}`,
    file: `attribution-auth/src/main/java/com/attribution/auth/service/impl/${className}.java`,
    kind: 'service',
    belong: 'primary',
    note: '已合并进接口 RoleService',
  } as CodeUnit;
}

// ══════════════════════════════════════════════════════════
// 用例
// ══════════════════════════════════════════════════════════

describe('功能层分组 —— 一个类一组，组内列方法', () => {
  it('每个 Service 是独立的一组', () => {
    const units = [
      javaService('RoleService', [{ name: 'list' }]),
      javaService('UserService', [{ name: 'get' }]),
    ];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const fn = tree.categories.find((c) => c.category === 'function')!;
    expect(fn.groups.length).toBe(2);
    expect(fn.groups.map((g) => g.label).sort()).toEqual(['RoleService', 'UserService']);
  });

  it('组内列的是方法，方法带签名', () => {
    const units = [
      javaService('RoleService', [
        { name: 'list', params: [{ name: 'query', type: 'RoleQuery' }], returns: 'List<RoleVO>' },
        { name: 'create', params: [{ name: 'req', type: 'CreateRoleRequest' }], returns: 'RoleVO' },
      ]),
    ];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const fn = tree.categories.find((c) => c.category === 'function')!;
    const group = fn.groups[0]!;

    // ★★★ v32：组内第一项是**类项**（UML 的本体）
    expect(group.items.length).toBe(3);
    expect(group.items[0]!.kind).toBe('unit');
    expect(group.items[0]!.label).toBe('RoleService');
    // ★ 类项的 id 不带 `#` —— 内核据此走类级 BFS
    expect(group.items[0]!.id).toBe('backend:java:RoleService');

    expect(group.items[1]!.kind).toBe('method');
    expect(group.items[1]!.label).toBe('list()');
    expect(group.items[1]!.signature).toBe('list(RoleQuery): List<RoleVO>');
    expect(group.items[1]!.returns).toBe('List<RoleVO>');
    // ★ 方法项要指回它所属的单元（点击时用）
    expect(group.items[1]!.unitId).toBe('backend:java:RoleService');
  });

  it('组副标题显示方法数', () => {
    const units = [
      javaService('RoleService', [{ name: 'list' }, { name: 'create' }, { name: 'delete' }]),
    ];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const fn = tree.categories.find((c) => c.category === 'function')!;
    expect(fn.groups[0]!.sub).toBe('3 个方法');
  });

  it('已被合并进接口的实现类不再单独出现', () => {
    const units = [
      javaService('RoleService', [{ name: 'list' }]),
      mergedImpl('RoleServiceImpl'),
    ];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const fn = tree.categories.find((c) => c.category === 'function')!;
    // ★ 只剩接口一组
    expect(fn.groups.length).toBe(1);
    expect(fn.groups[0]!.label).toBe('RoleService');
  });

  it('没有方法的单元不列空方法区，但仍显示为组', () => {
    const units = [javaService('EmptyService', [])];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const fn = tree.categories.find((c) => c.category === 'function')!;
    expect(fn.groups.length).toBe(1);
    // ★★★ v32：仍然有**类项**（只有一个类，没有方法）
    expect(fn.groups[0]!.items.length).toBe(1);
    expect(fn.groups[0]!.items[0]!.kind).toBe('unit');
    // ★ 副标题退回文件路径
    expect(fn.groups[0]!.sub).toContain('EmptyService.java');
  });

  it('基础层也按类分组（v11：和功能层统一，组内列方法）', () => {
    const mapper: CodeUnit = {
      id: 'backend:java:RoleMapper',
      projectId: 'backend',
      stack: 'java',
      role: { category: 'component', layer: 'foundation', foundationKind: 'storage', roleSource: 'fact' },
      fqn: 'com.attribution.auth.mapper.RoleMapper',
      file: 'attribution-auth/src/main/java/com/attribution/auth/mapper/RoleMapper.java',
      kind: 'repository',
      belong: 'primary',
      methods: [{ name: 'selectById', params: [], returns: 'RolePO' }],
    } as CodeUnit;

    const tree = buildProjectTree({ projectId: 'backend', units: [mapper], entries: [] });
    const fdn = tree.categories.find((c) => c.category === 'foundation')!;

    expect(fdn.groups.length).toBe(1);
    // ★ v11：基础层改成「一个类一组」—— 和功能层统一，
    //   这样 Mapper 的方法能直接列出来（原来按包分组，方法一个都看不到）。
    expect(fdn.groups[0]!.by).toBe('unit');
    // ★ 组标题是类名，组内第一项是**类项**，其余是**方法**
    expect(fdn.groups[0]!.label).toBe('RoleMapper');
    expect(fdn.groups[0]!.items.length).toBe(2);
    expect(fdn.groups[0]!.items[0]!.kind).toBe('unit');
    expect(fdn.groups[0]!.items[0]!.label).toBe('RoleMapper');
    expect(fdn.groups[0]!.items[1]!.kind).toBe('method');
    expect(fdn.groups[0]!.items[1]!.label).toBe('selectById()');
  });
});
