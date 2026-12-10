import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import type { Chain, CodeUnit, Link } from '../src/model/index.js';

describe('高扇入基础层节点图预算保护', () => {
  it('caps nodes and chains on high-fan-in foundation methods like PermissionMapper#delete', () => {
    const mapperId = 'be:java:com.demo.mapper.PermissionMapper';
    const mapper: CodeUnit = {
      id: mapperId,
      projectId: 'be',
      stack: 'java',
      file: 'src/main/java/com/demo/mapper/PermissionMapper.java',
      kind: 'repository',
      fqn: 'com.demo.mapper.PermissionMapper',
      role: { category: 'component', layer: 'foundation', foundationKind: 'storage', roleSource: 'fact' },
      methods: [{ name: 'delete', params: [{ name: 'id', type: 'Long' }], returns: 'int' }],
    };

    const units: CodeUnit[] = [mapper];
    const links: Link[] = [];
    const chains: Chain[] = [];

    for (let i = 0; i < 50; i++) {
      const svcId = `be:java:com.demo.service.Biz${i}Service`;
      const ctrlId = `be:java:com.demo.controller.Biz${i}Controller`;
      units.push(
        {
          id: svcId,
          projectId: 'be',
          stack: 'java',
          file: `src/main/java/com/demo/service/Biz${i}Service.java`,
          kind: 'service',
          fqn: `com.demo.service.Biz${i}Service`,
          role: { category: 'component', layer: 'function', roleSource: 'fact' },
          methods: [{ name: 'remove', params: [{ name: 'id', type: 'Long' }], returns: 'void' }],
        },
        {
          id: ctrlId,
          projectId: 'be',
          stack: 'java',
          file: `src/main/java/com/demo/controller/Biz${i}Controller.java`,
          kind: 'controller',
          fqn: `com.demo.controller.Biz${i}Controller`,
          role: { category: 'component', layer: 'entry', roleSource: 'fact' },
          methods: [{ name: 'remove', params: [{ name: 'id', type: 'Long' }], returns: 'void' }],
        },
      );
      links.push(
        { from: ctrlId, to: svcId, kind: 'code', note: '字段注入', confidence: 0.9 },
        { from: svcId, to: mapperId, kind: 'code', note: '字段注入', confidence: 0.9 },
      );
      chains.push({
        id: `chain-${i}`,
        entryId: `entry-${i}`,
        projectId: 'be',
        stack: 'java',
        layers: [
          { unitId: ctrlId, layer: 'entry' },
          { unitId: svcId, layer: 'function' },
          { unitId: mapperId, layer: 'foundation' },
        ],
      });
    }

    const view = buildRelations(`${mapperId}#delete`, {
      units,
      links,
      chains,
      entries: [],
      scope: 'impact',
      methodEdges: [
        // 有全局方法边但当前方法无直接方法边 → 触发基础层回退
        { from: `${units[1]!.id}#remove`, to: `${units[2]!.id}#remove`, via: 'resolved', confidence: 0.9 },
      ],
    });

    expect(view).not.toBeNull();
    expect(view!.nodes.length).toBeLessThanOrEqual(45);
    expect(view!.truncated).toBeDefined();
    expect(view!.truncated!.shownNodes).toBeLessThanOrEqual(45);
  });

  it('keeps foundation center strictly upstream and excludes test units and sibling downstream modules', () => {
    const permMapperId = 'be:java:com.demo.PermissionMapper';
    const permSvcId = 'be:java:com.demo.PermissionService';
    const permCtrlId = 'be:java:com.demo.PermissionController';
    const testId = 'be:java:com.demo.PermissionServiceTest';
    const captchaSvcId = 'be:java:com.demo.CaptchaService';
    const userMapperId = 'be:java:com.demo.UserMapper';
    const loginReqId = 'be:java:com.demo.LoginRequest';
    const permPoId = 'be:java:com.demo.PermissionPO';

    const units: CodeUnit[] = [
      {
        id: permMapperId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/PermissionMapper.java',
        kind: 'repository',
        fqn: 'com.demo.PermissionMapper',
        role: { category: 'component', layer: 'foundation', foundationKind: 'storage', roleSource: 'fact' },
        methods: [{ name: 'delete', params: [{ name: 'id', type: 'Long' }], returns: 'int' }],
      },
      {
        id: permPoId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/PermissionPO.java',
        kind: 'po',
        fqn: 'com.demo.PermissionPO',
        role: { category: 'data', roleSource: 'fact' },
      },
      {
        id: permSvcId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/PermissionService.java',
        kind: 'service',
        fqn: 'com.demo.PermissionService',
        role: { category: 'component', layer: 'function', roleSource: 'fact' },
        methods: [{ name: 'remove', params: [], returns: 'void' }],
      },
      {
        id: permCtrlId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/PermissionController.java',
        kind: 'controller',
        fqn: 'com.demo.PermissionController',
        role: { category: 'component', layer: 'entry', roleSource: 'fact' },
        methods: [{ name: 'remove', params: [], returns: 'void' }],
      },
      {
        id: testId,
        projectId: 'be',
        stack: 'java',
        file: 'src/test/java/com/demo/PermissionServiceTest.java',
        kind: 'support',
        fqn: 'com.demo.PermissionServiceTest',
        role: { category: 'support', supportKind: 'util', roleSource: 'structure' },
      },
      {
        id: captchaSvcId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/CaptchaService.java',
        kind: 'service',
        fqn: 'com.demo.CaptchaService',
        role: { category: 'component', layer: 'function', roleSource: 'fact' },
      },
      {
        id: userMapperId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/UserMapper.java',
        kind: 'repository',
        fqn: 'com.demo.UserMapper',
        role: { category: 'component', layer: 'foundation', foundationKind: 'storage', roleSource: 'fact' },
      },
      {
        id: loginReqId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/LoginRequest.java',
        kind: 'request',
        fqn: 'com.demo.LoginRequest',
        role: { category: 'data', roleSource: 'fact' },
      },
    ];

    const links: Link[] = [
      { from: permCtrlId, to: permSvcId, kind: 'code', note: '字段注入', confidence: 0.9 },
      { from: permSvcId, to: permMapperId, kind: 'code', note: '字段注入', confidence: 0.9 },
      { from: permMapperId, to: permPoId, kind: 'code', note: '实体', confidence: 0.9 },
      { from: testId, to: permMapperId, kind: 'code', note: 'import', confidence: 0.5 },
      // permSvc 也依赖了旁路/无关模块和 LoginRequest
      { from: permSvcId, to: captchaSvcId, kind: 'code', note: '字段注入', confidence: 0.9 },
      { from: permSvcId, to: userMapperId, kind: 'code', note: '字段注入', confidence: 0.9 },
      { from: permSvcId, to: loginReqId, kind: 'code', note: 'import', confidence: 0.5 },
    ];

    const view = buildRelations(`${permMapperId}#delete`, {
      units,
      links,
      chains: [
        {
          id: 'perm-chain',
          entryId: 'perm-entry',
          projectId: 'be',
          stack: 'java',
          layers: [
            { unitId: permCtrlId, layer: 'entry' },
            { unitId: permSvcId, layer: 'function' },
            { unitId: permMapperId, layer: 'foundation' },
          ],
          mounts: [
            // 上游 Service 的无关 DTO 不应被拉入基础层中心
            { unitId: loginReqId, domain: 'data', host: permSvcId, from: permSvcId, via: '入参' },
            // 基础层自身的数据体应保留
            { unitId: permPoId, domain: 'data', host: permMapperId, to: permMapperId, via: '返回' },
          ],
        },
      ],
      entries: [],
      methodEdges: [{ from: `${permCtrlId}#remove`, to: `${permSvcId}#remove`, via: 'resolved', confidence: 0.9 }],
    });

    const ids = view!.nodes.map((n) => n.id);
    expect(ids).toContain(permMapperId);
    expect(ids).toContain(permSvcId);
    expect(ids).toContain(permCtrlId);
    expect(ids).toContain(permPoId);
    expect(ids).not.toContain(testId);
    expect(ids).not.toContain(captchaSvcId);
    expect(ids).not.toContain(userMapperId);
    expect(ids).not.toContain(loginReqId);
  });

  it('focuses on primary core chain by default (scope=core) and expands cross-module chains on scope=impact', () => {
    const permMapperId = 'be:java:com.demo.PermissionMapper';
    const permSvcId = 'be:java:com.demo.PermissionService';
    const permCtrlId = 'be:java:com.demo.PermissionController';
    const authSvcId = 'be:java:com.demo.AuthService';
    const authCtrlId = 'be:java:com.demo.AuthController';
    const roleSvcId = 'be:java:com.demo.RoleService';
    const roleCtrlId = 'be:java:com.demo.RoleController';

    const units: CodeUnit[] = [
      {
        id: permMapperId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/PermissionMapper.java',
        kind: 'repository',
        fqn: 'com.demo.PermissionMapper',
        role: { category: 'component', layer: 'foundation', foundationKind: 'storage', roleSource: 'fact' },
        methods: [{ name: 'delete', params: [{ name: 'id', type: 'Long' }], returns: 'int' }],
      },
      {
        id: permSvcId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/PermissionService.java',
        kind: 'service',
        fqn: 'com.demo.PermissionService',
        role: { category: 'component', layer: 'function', roleSource: 'fact' },
      },
      {
        id: permCtrlId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/PermissionController.java',
        kind: 'controller',
        fqn: 'com.demo.PermissionController',
        role: { category: 'component', layer: 'entry', roleSource: 'fact' },
      },
      {
        id: authSvcId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/AuthService.java',
        kind: 'service',
        fqn: 'com.demo.AuthService',
        role: { category: 'component', layer: 'function', roleSource: 'fact' },
      },
      {
        id: authCtrlId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/AuthController.java',
        kind: 'controller',
        fqn: 'com.demo.AuthController',
        role: { category: 'component', layer: 'entry', roleSource: 'fact' },
      },
      {
        id: roleSvcId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/RoleService.java',
        kind: 'service',
        fqn: 'com.demo.RoleService',
        role: { category: 'component', layer: 'function', roleSource: 'fact' },
      },
      {
        id: roleCtrlId,
        projectId: 'be',
        stack: 'java',
        file: 'src/main/java/com/demo/RoleController.java',
        kind: 'controller',
        fqn: 'com.demo.RoleController',
        role: { category: 'component', layer: 'entry', roleSource: 'fact' },
      },
    ];

    const links: Link[] = [
      { from: permCtrlId, to: permSvcId, kind: 'code', note: '字段注入', confidence: 0.9 },
      { from: permSvcId, to: permMapperId, kind: 'code', note: '字段注入', confidence: 0.9 },
      { from: authCtrlId, to: authSvcId, kind: 'code', note: '字段注入', confidence: 0.9 },
      { from: authSvcId, to: permMapperId, kind: 'code', note: '字段注入', confidence: 0.9 },
      { from: roleCtrlId, to: roleSvcId, kind: 'code', note: '字段注入', confidence: 0.9 },
      { from: roleSvcId, to: permMapperId, kind: 'code', note: '字段注入', confidence: 0.9 },
    ];

    const chains: Chain[] = [
      {
        id: 'chain-auth',
        entryId: 'entry-auth',
        projectId: 'be',
        stack: 'java',
        layers: [
          { unitId: authCtrlId, layer: 'entry' },
          { unitId: authSvcId, layer: 'function' },
          { unitId: permMapperId, layer: 'foundation' },
        ],
      },
      {
        id: 'chain-perm',
        entryId: 'entry-perm',
        projectId: 'be',
        stack: 'java',
        layers: [
          { unitId: permCtrlId, layer: 'entry' },
          { unitId: permSvcId, layer: 'function' },
          { unitId: permMapperId, layer: 'foundation' },
        ],
      },
      {
        id: 'chain-role',
        entryId: 'entry-role',
        projectId: 'be',
        stack: 'java',
        layers: [
          { unitId: roleCtrlId, layer: 'entry' },
          { unitId: roleSvcId, layer: 'function' },
          { unitId: permMapperId, layer: 'foundation' },
        ],
      },
    ];

    const coreView = buildRelations(`${permMapperId}#delete`, {
      units,
      links,
      chains,
      entries: [],
      methodEdges: [{ from: `${authCtrlId}#login`, to: `${authSvcId}#login`, via: 'resolved', confidence: 0.9 }],
    });
    const coreIds = coreView!.nodes.map((n) => n.id);
    expect(coreIds).toContain(permMapperId);
    expect(coreIds).toContain(permSvcId);
    expect(coreIds).toContain(permCtrlId);
    expect(coreIds).not.toContain(authCtrlId);
    expect(coreIds).not.toContain(roleCtrlId);
    expect(coreView!.relatedChains?.length).toBe(3);
    expect(coreView!.relatedChains?.filter((c) => !c.core).length).toBe(2);

    const impactView = buildRelations(`${permMapperId}#delete`, {
      units,
      links,
      chains,
      entries: [],
      scope: 'impact',
      methodEdges: [{ from: `${authCtrlId}#login`, to: `${authSvcId}#login`, via: 'resolved', confidence: 0.9 }],
    });
    const impactIds = impactView!.nodes.map((n) => n.id);
    expect(impactIds).toContain(permCtrlId);
    expect(impactIds).toContain(authCtrlId);
    expect(impactIds).toContain(roleCtrlId);
  });
});
