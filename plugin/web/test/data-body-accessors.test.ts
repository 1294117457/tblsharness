import { describe, expect, it } from 'vitest';
import { buildProjectTree } from '../src/components/projectTree';
import type { CodeUnit } from '../src/api/types';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v21：**数据体不显示 getter / setter** ★★★
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 用户原话：
 *   「数据体中……其中还会显示一些 setter 和 getter 方法，
 *     这里去掉 setter 和 getter 方法」
 *
 * ★ 为什么：
 *   数据体的 getter/setter 就是字段的读写包装（Lombok `@Data` 自动生成），
 *   一个都没有信息量。
 *
 *   实测（demo-workspace）：数据体单元 269 个，方法 3947 个 ——
 *   `getSymbol` 74 次、`setSymbol` 74 次、`getName` 71 次、`setName` 71 次……
 *
 * ★ 但**不能只看名字**：
 *   `getDataSource()`（真·查询方法）长得像 getter，却有业务含义 ——
 *   拿掉会丢信息。所以判据要加上**签名约束**：
 *     · `getXxx()` —— 无参 + 返回值非 void
 *     · `setXxx(...)` —— 恰好 1 个参数 + 返回 void
 *     · `isXxx()` —— 无参 + 返回 boolean
 */

/** 一个带 getter/setter 的数据体单元。 */
function dataUnit(className: string, methods: CodeUnit['methods']): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'data', roleSource: 'name' },
    fqn: `com.attribution.auth.dto.${className}`,
    file: `attribution-auth/src/main/java/com/attribution/auth/dto/${className}.java`,
    kind: 'dto',
    belong: 'primary',
    methods,
  } as CodeUnit;
}

/** 归属者（功能层 Service）。 */
function ownerUnit(className: string): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'component', layer: 'function', roleSource: 'fact' },
    fqn: `com.attribution.auth.service.${className}`,
    file: `attribution-auth/src/main/java/com/attribution/auth/service/${className}.java`,
    kind: 'service',
    belong: 'primary',
  } as CodeUnit;
}

/** 取数据体组里的所有项（排除「数据库表」组）。 */
function dataItems(units: CodeUnit[]) {
  const tree = buildProjectTree({
    projectId: 'backend',
    units,
    entries: [],
    links: [{ from: 'backend:java:RoleService', to: 'backend:java:RoleDTO', kind: 'code' }],
  });
  const data = tree.categories.find((c) => c.category === 'data')!;
  const group = data.groups.find((g) => g.by === 'owner' && g.id !== 'data:tables')!;
  return group.items;
}

describe('v21 数据体 —— getter/setter 不进树', () => {
  it('★ getter / setter 都不显示', () => {
    const items = dataItems([
      ownerUnit('RoleService'),
      dataUnit('RoleDTO', [
        { name: 'getId', params: [], returns: 'Long' },
        { name: 'setId', params: [{ name: 'id', type: 'Long' }], returns: 'void' },
      ]),
    ]);

    const methodItems = items.filter((i) => i.kind === 'method');
    expect(methodItems).toHaveLength(0);
  });

  it('★ boolean getter（isXxx）也不显示', () => {
    const items = dataItems([
      ownerUnit('RoleService'),
      dataUnit('RoleDTO', [{ name: 'isAdmin', params: [], returns: 'boolean' }]),
    ]);

    expect(items.filter((i) => i.kind === 'method')).toHaveLength(0);
  });

  it('★ 单元项还在（数据体本身不能丢）', () => {
    const items = dataItems([
      ownerUnit('RoleService'),
      dataUnit('RoleDTO', [
        { name: 'getId', params: [], returns: 'Long' },
        { name: 'setId', params: [{ name: 'id', type: 'Long' }], returns: 'void' },
      ]),
    ]);

    expect(items.map((i) => i.label)).toContain('RoleDTO');
    expect(items.find((i) => i.label === 'RoleDTO')!.kind).toBe('unit');
  });

  it('★ ★ 有业务含义的同名方法**保留** —— 判据不是只看名字', () => {
    const items = dataItems([
      ownerUnit('RoleService'),
      dataUnit('RoleDTO', [
        // ★ `getDataSource()` —— 长得像 getter，但它是真·查询方法（有参数、有返回值）
        { name: 'getDataSource', params: [{ name: 'id', type: 'Long' }], returns: 'String' },
        // ★ `setId()` 但返回非 void —— 不是标准 setter
        { name: 'setId', params: [{ name: 'id', type: 'Long' }], returns: 'Long' },
        // ★ 真正的业务方法
        { name: 'toVO', params: [], returns: 'RoleVO' },
      ]),
    ]);

    const labels = items.filter((i) => i.kind === 'method').map((i) => i.label);
    expect(labels).toContain('getDataSource()');
    expect(labels).toContain('setId()');
    expect(labels).toContain('toVO()');
  });

  it('★ getter 但**带参数** —— 不是访问器，保留', () => {
    const items = dataItems([
      ownerUnit('RoleService'),
      dataUnit('RoleDTO', [
        { name: 'getId', params: [{ name: 'id', type: 'Long' }], returns: 'Long' },
      ]),
    ]);

    expect(items.filter((i) => i.kind === 'method').map((i) => i.label)).toContain('getId()');
  });

  it('★ getter 但**返回 void** —— 不是访问器，保留', () => {
    const items = dataItems([
      ownerUnit('RoleService'),
      dataUnit('RoleDTO', [{ name: 'getId', params: [], returns: 'void' }]),
    ]);

    expect(items.filter((i) => i.kind === 'method').map((i) => i.label)).toContain('getId()');
  });
});
