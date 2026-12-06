import { describe, expect, it } from 'vitest';
import { buildProjectTree } from '../src/components/projectTree';
import type { CodeUnit } from '../src/api/types';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v17：**数据体分组** —— 标题必须自明
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 用户原话：
 *   「数据体中，我看到很多的 service 和 mapper 以及 convert，
 *     这是当前静态基础分类和框架加强规则难以覆盖吗，还是哪里错了」
 *
 * ★ 真相：
 *   那些 Service / Mapper / Converter 是**分组标题**（归属者），
 *   不是数据体的成员 —— 组里的每一项都是真正的
 *   Request / Response / VO / PO / Row。
 *
 * ★ 但旧标题只有一个光秃秃的类名，夹在「数据体」分类下，
 *   看起来就像它是数据体的一员 ❌
 *
 * ★ v17 的两个改动：
 *   ① 标题改成「**XXX 引用**」+ 层副标题 —— 自明
 *   ② key 用 owner 的 **unitId** —— 不同工程同名不撞组
 */

/** 一个 Java 数据体单元。 */
function javaData(className: string, kind = 'vo'): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'data', roleSource: 'name' },
    fqn: `com.attribution.auth.vo.${className}`,
    file: `attribution-auth/src/main/java/com/attribution/auth/vo/${className}.java`,
    kind,
    belong: 'primary',
    methods: [{ name: 'getId', params: [], returns: 'Long' }],
  } as CodeUnit;
}

/** 一个 Java Service 单元（归属者）。 */
function javaService(className: string): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'component', layer: 'function', roleSource: 'fact' },
    fqn: `com.attribution.auth.service.${className}`,
    file: `attribution-auth/src/main/java/com/attribution/auth/service/${className}.java`,
    kind: 'service',
    belong: 'primary',
    methods: [{ name: 'list', params: [], returns: 'void' }],
  } as CodeUnit;
}

/** 一个 Java Mapper 单元（归属者）。 */
function javaMapper(className: string): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'component', layer: 'foundation', foundationKind: 'storage', roleSource: 'fact' },
    fqn: `com.attribution.auth.mapper.${className}`,
    file: `attribution-auth/src/main/java/com/attribution/auth/mapper/${className}.java`,
    kind: 'repository',
    belong: 'primary',
    methods: [{ name: 'selectById', params: [], returns: 'void' }],
  } as CodeUnit;
}

describe('数据体分组 —— 标题自明 + 不撞组', () => {
  it('★ 组标题带「引用」后缀 —— 不会误以为归属者是数据体成员', () => {
    const units = [javaService('RoleService'), javaData('RoleVO')];
    const tree = buildProjectTree({
      projectId: 'backend',
      units,
      entries: [],
      links: [{ from: 'backend:java:RoleService', to: 'backend:java:RoleVO', kind: 'code' }],
    });

    const data = tree.categories.find((c) => c.category === 'data')!;
    const ownerGroup = data.groups.find((g) => g.by === 'owner' && g.id !== 'data:tables')!;

    // ★ ★ 关键断言：标题自明
    expect(ownerGroup.label).toBe('RoleService 引用');
    // ★ 副标题说明归属者自己是什么层
    expect(ownerGroup.sub).toBe('功能层');
    // ★ 组里的每一项都是真正的数据体
    expect(ownerGroup.items.map((i) => i.label)).toContain('RoleVO');
  });

  it('★ 归属者是 Mapper 时 —— 副标题是「基础层」', () => {
    const units = [javaMapper('RoleMapper'), javaData('RolePO', 'po')];
    const tree = buildProjectTree({
      projectId: 'backend',
      units,
      entries: [],
      links: [{ from: 'backend:java:RoleMapper', to: 'backend:java:RolePO', kind: 'code' }],
    });

    const data = tree.categories.find((c) => c.category === 'data')!;
    const ownerGroup = data.groups.find((g) => g.by === 'owner' && g.id !== 'data:tables')!;

    expect(ownerGroup.label).toBe('RoleMapper 引用');
    expect(ownerGroup.sub).toBe('基础层');
  });

  it('★ 同名归属者（不同工程）—— 不撞组', () => {
    const svcA: CodeUnit = {
      ...javaService('UserService'),
      id: 'backendA:java:UserService',
      projectId: 'backendA',
    };
    const svcB: CodeUnit = {
      ...javaService('UserService'),
      id: 'backendB:java:UserService',
      projectId: 'backendB',
    };
    const voA: CodeUnit = { ...javaData('UserVO'), id: 'backendA:java:UserVO', projectId: 'backendA' };
    const voB: CodeUnit = { ...javaData('UserVO'), id: 'backendB:java:UserVO', projectId: 'backendB' };

    const tree = buildProjectTree({
      projectId: 'backend',
      units: [svcA, svcB, voA, voB],
      entries: [],
      links: [
        { from: 'backendA:java:UserService', to: 'backendA:java:UserVO', kind: 'code' },
        { from: 'backendB:java:UserService', to: 'backendB:java:UserVO', kind: 'code' },
      ],
    });

    const data = tree.categories.find((c) => c.category === 'data')!;
    const ownerGroups = data.groups.filter((g) => g.by === 'owner' && g.id !== 'data:tables');

    // ★ ★ 两个同名 Service 分成**两组**（旧实现会合并成一组 ❌）
    expect(ownerGroups.length).toBe(2);
    // ★ 每组各带一个 VO（单元项 + 它的方法项）
    expect(ownerGroups.every((g) => g.items.some((i) => i.label === 'UserVO'))).toBe(true);
    // ★ 两组的 id 不同（用 owner unitId 当 key）
    expect(ownerGroups[0]!.id).not.toBe(ownerGroups[1]!.id);
  });

  it('★ 没有归属者的数据体 —— 归到「未被引用」组', () => {
    const units = [javaData('OrphanVO')];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const data = tree.categories.find((c) => c.category === 'data')!;
    const ownerGroup = data.groups.find((g) => g.by === 'owner' && g.id !== 'data:tables')!;

    expect(ownerGroup.label).toBe('未被引用');
    expect(ownerGroup.items.map((i) => i.label)).toContain('OrphanVO');
  });
});
