import { describe, expect, it } from 'vitest';
import { role, type CodeUnit, type Route, type WorkspaceConfig } from '../src/kernel/ir/index.js';
import type { Domain } from '../src/kernel/ir/link.js';
import { buildLinks } from '../src/kernel/scan/links.js';
import { buildTaxonomy } from '../src/kernel/taxonomy/index.js';
import { buildDomainView } from '../src/kernel/domain/view.js';
import { SymbolTableImpl } from '../src/kernel/scan/symbolTable.js';

// ══════════════════════════════════════════════════════════
// 测试夹具
// ══════════════════════════════════════════════════════════

/** 路由夹具 —— handler 在测试里不重要，允许省略。 */
type RouteFixture = Omit<Route, 'handler'> & { handler?: string };

function unit(
  partial: Omit<Partial<CodeUnit>, 'routes'> & {
    id: string;
    file: string;
    routes?: RouteFixture[];
  },
): CodeUnit {
  return {
    projectId: 'backend',
    stack: 'java',
    role: role('support'),
    belong: 'primary',
    fqn: partial.id.split(':').pop() ?? partial.id,
    kind: 'support',
    moduleCandidates: [],
    ...partial,
    // ★ Route.handler 是必填 —— 这里补个默认值，
    //   测试只想关心 path/method 时不用每次都写。
    routes: partial.routes?.map((r) => ({ handler: 'handle', ...r })),
  };
}

const workspaceConfig: WorkspaceConfig = {
  version: 1,
  name: 'demo',
  projects: [
    { id: 'frontend', path: '../frontend' },
    { id: 'backend', path: '../backend' },
  ],
};

// ══════════════════════════════════════════════════════════
// 关系边
// ══════════════════════════════════════════════════════════

describe('buildLinks —— http 边', () => {
  it('匹配前端与后端的同一路由', () => {
    const units: CodeUnit[] = [
      unit({
        id: 'frontend:vue:src/features/agent/api',
        projectId: 'frontend',
        stack: 'vue',
        file: 'src/features/agent/api.ts',
        kind: 'api',
        role: role('foundation'),
        routes: [{ method: 'GET', path: '/api/agent/models', stack: 'vue' }],
      }),
      unit({
        id: 'backend:java:AgentModelController',
        file: 'src/AgentModelController.java',
        kind: 'controller',
        role: role('entry'),
        routes: [{ method: 'GET', path: '/api/agent/models', stack: 'java' }],
      }),
    ];

    const links = buildLinks(units);
    const http = links.filter((l) => l.kind === 'http');
    expect(http).toHaveLength(1);
    expect(http[0]).toMatchObject({
      from: 'frontend:vue:src/features/agent/api',
      to: 'backend:java:AgentModelController',
      via: 'GET /api/agent/models',
    });
  });

  it('归一化路径参数后再匹配', () => {
    const units: CodeUnit[] = [
      unit({
        id: 'frontend:vue:api',
        projectId: 'frontend',
        stack: 'vue',
        file: 'api.ts',
        kind: 'api',
        role: role('foundation'),
        routes: [{ method: 'GET', path: '/api/users/{param}', stack: 'vue' }],
      }),
      unit({
        id: 'backend:java:UserController',
        file: 'UserController.java',
        kind: 'controller',
        role: role('entry'),
        routes: [{ method: 'GET', path: '/api/users/{id}', stack: 'java' }],
      }),
    ];
    expect(buildLinks(units).filter((l) => l.kind === 'http')).toHaveLength(1);
  });

  it('方法不同则不匹配', () => {
    const units: CodeUnit[] = [
      unit({
        id: 'frontend:vue:api',
        projectId: 'frontend',
        stack: 'vue',
        file: 'api.ts',
        kind: 'api',
        role: role('foundation'),
        routes: [{ method: 'GET', path: '/api/x', stack: 'vue' }],
      }),
      unit({
        id: 'backend:java:C',
        file: 'C.java',
        kind: 'controller',
        role: role('entry'),
        routes: [{ method: 'POST', path: '/api/x', stack: 'java' }],
      }),
    ];
    expect(buildLinks(units).filter((l) => l.kind === 'http')).toHaveLength(0);
  });
});

describe('buildLinks —— table 边', () => {
  it('代码 → 表', () => {
    const units: CodeUnit[] = [
      unit({
        id: 'backend:java:UserPO',
        file: 'UserPO.java',
        kind: 'po',
        tables: [{ key: 'sys_users', belong: 'primary', via: 'orm' }],
      }),
    ];
    const tableLinks = buildLinks(units).filter((l) => l.kind === 'table');
    expect(tableLinks).toHaveLength(1);
    expect(tableLinks[0]).toMatchObject({ from: 'backend:java:UserPO', tableKey: 'sys_users' });
  });

  it('MyBatis 来源的置信度略低', () => {
    const units: CodeUnit[] = [
      unit({
        id: 'backend:java:UserMapper',
        file: 'UserMapper.xml',
        kind: 'repository',
        tables: [{ key: 'sys_users', belong: 'primary', via: 'mybatis' }],
      }),
    ];
    const link = buildLinks(units).find((l) => l.kind === 'table')!;
    expect(link.confidence).toBeLessThan(0.95);
  });
});

// ══════════════════════════════════════════════════════════
// 符号表
// ══════════════════════════════════════════════════════════

describe('SymbolTableImpl', () => {
  it('用 javaType 查到表名', () => {
    const table = new SymbolTableImpl();
    table.absorb([
      unit({
        id: 'backend:java:UserPO',
        fqn: 'com.attribution.user.UserPO',
        file: 'UserPO.java',
        kind: 'po',
        tables: [{ key: 'sys_users', belong: 'primary', via: 'orm' }],
      }),
    ]);
    expect(table.tableOfJavaType('com.attribution.user.UserPO')).toBe('sys_users');
    // 简单类名也能查到（MyBatis 常写简单名）
    expect(table.tableOfJavaType('UserPO')).toBe('sys_users');
  });

  it('跨文件抽取前端 baseURL', () => {
    const table = new SymbolTableImpl();
    table.absorb([], "axios.create({ baseURL: '/api' })", 'src/shared/api/client.ts');
    expect(table.baseUrl).toBe('/api');
  });

  it('非客户端文件不抽 baseURL', () => {
    const table = new SymbolTableImpl();
    table.absorb([], "axios.create({ baseURL: '/api' })", 'src/features/agent/api.ts');
    expect(table.baseUrl).toBeUndefined();
  });
});

// ══════════════════════════════════════════════════════════
// 粗分类
// ══════════════════════════════════════════════════════════

describe('buildTaxonomy', () => {
  const units: CodeUnit[] = [
    unit({
      id: 'backend:java:UserController',
      projectId: 'backend',
      file: 'attribution-user/src/main/java/com/attribution/user/controller/UserController.java',
      kind: 'controller',
      role: role('entry'),
      routes: [{ method: 'GET', path: '/api/users', stack: 'java' }],
    }),
    unit({
      id: 'backend:java:UserService',
      projectId: 'backend',
      file: 'attribution-user/src/main/java/com/attribution/user/service/UserService.java',
      kind: 'service',
      // ★ v17：layer 维度直接读 `unit.role` —— 显式声明功能层
      role: role('function'),
      tables: [{ key: 'sys_users', belong: 'primary', via: 'orm' }],
    }),
    unit({
      id: 'frontend:vue:api',
      projectId: 'frontend',
      stack: 'vue',
      file: 'src/features/user/api.ts',
      kind: 'api',
    }),
  ];

  it('按四个维度分组', () => {
    const tax = buildTaxonomy(units, workspaceConfig);
    const dims = new Set(tax.groups.map((g) => g.dimension));
    expect(dims.has('stack')).toBe(true);
    expect(dims.has('module')).toBe(true);
    expect(dims.has('layer')).toBe(true);
    expect(dims.has('package')).toBe(true);
  });

  it('stack 维度按工程×侧分组', () => {
    const tax = buildTaxonomy(units, workspaceConfig);
    const stack = tax.groups.filter((g) => g.dimension === 'stack');
    expect(stack.find((g) => g.id === 'backend/java')?.unitCount).toBe(2);
    expect(stack.find((g) => g.id === 'frontend/vue')?.unitCount).toBe(1);
  });

  it('layer 维度识别 controller / service', () => {
    const tax = buildTaxonomy(units, workspaceConfig);
    const layers = tax.groups.filter((g) => g.dimension === 'layer').map((g) => g.id);
    // ★★★ v17：layer 维度直接读 `unit.role` —— 与事实层同源 ★★★
    //   之前它按**路径关键词**自己猜一套（controller / service / repository…），
    //   于是同一个类在「事实层」和「粗分类维度」里得到不同答案。
    //   现在只有一套语义：`Role.layer`。
    expect(layers).toContain('backend/entry');
    expect(layers).toContain('backend/function');
  });

  it('module 维度识别 Maven 子模块', () => {
    const tax = buildTaxonomy(units, workspaceConfig);
    const modules = tax.groups.filter((g) => g.dimension === 'module');
    expect(modules.some((g) => g.label === 'attribution-user')).toBe(true);
  });

  it('分组统计含路由数与表数', () => {
    const tax = buildTaxonomy(units, workspaceConfig);
    const backend = tax.groups.find((g) => g.id === 'backend/java');
    expect(backend?.routeCount).toBe(1);
    expect(backend?.tableCount).toBe(1);
    expect(backend?.tables).toContain('sys_users');
  });
});

// ══════════════════════════════════════════════════════════
// 领域视图
// ══════════════════════════════════════════════════════════

describe('buildDomainView —— 三合一', () => {
  const units: CodeUnit[] = [
    unit({
      id: 'frontend:vue:api',
      projectId: 'frontend',
      stack: 'vue',
      file: 'src/features/auth/api.ts',
      kind: 'api',
      role: role('foundation'),
      routes: [{ method: 'POST', path: '/api/auth/login', stack: 'vue' }],
    }),
    unit({
      id: 'backend:java:AuthController',
      file: 'src/AuthController.java',
      kind: 'controller',
      role: role('entry'),
      routes: [{ method: 'POST', path: '/api/auth/login', stack: 'java' }],
    }),
    unit({
      id: 'backend:java:AuthService',
      file: 'src/AuthService.java',
      kind: 'service',
      tables: [{ key: 'auth_user', belong: 'primary', via: 'orm' }],
    }),
  ];

  const domain: Domain = {
    id: 'auth',
    name: '认证授权',
    status: 'confirmed',
    members: units.map((u) => ({
      unitId: u.id,
      file: u.file,
      stack: u.stack,
      projectId: u.projectId,
    })),
    tables: ['auth_user'],
    rationale: '前端登录页与后端 AuthController 共用 auth_user 表',
  };

  const links = buildLinks(units);

  it('前端/后端/数据库三侧都有内容', () => {
    const view = buildDomainView(domain, { version: 1, project: { name: 'x' }, modules: [], units }, links);
    expect(view.frontend.files).toHaveLength(1);
    expect(view.backend.files).toHaveLength(2);
    expect(view.database.tables.map((t) => t.key)).toContain('auth_user');
  });

  it('跨链证据串起 前端→后端→表', () => {
    const view = buildDomainView(domain, { version: 1, project: { name: 'x' }, modules: [], units }, links);
    expect(view.chains.length).toBeGreaterThan(0);
    const chain = view.chains[0]!;
    expect(chain.frontend).toBe('frontend:vue:api');
    expect(chain.backend).toBe('backend:java:AuthController');
  });

  it('统计数字正确', () => {
    const view = buildDomainView(domain, { version: 1, project: { name: 'x' }, modules: [], units }, links);
    expect(view.stats.units).toBe(3);
    expect(view.stats.frontendFiles).toBe(1);
    expect(view.stats.backendFiles).toBe(2);
    expect(view.stats.tables).toBe(1);
  });

  it('表被多个单元使用时标出 usedBy', () => {
    const view = buildDomainView(domain, { version: 1, project: { name: 'x' }, modules: [], units }, links);
    const table = view.database.tables.find((t) => t.key === 'auth_user');
    expect(table?.usedBy).toContain('backend:java:AuthService');
  });
});
