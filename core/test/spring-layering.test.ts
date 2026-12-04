import { describe, expect, it } from 'vitest';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { applyRoleRefinement } from '../src/kernel/taxonomy/roles.js';
import { mergeInterfaceImpls } from '../src/kernel/taxonomy/implMerge.js';
import type { CodeUnit } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ Spring 分层回归测试
 * ══════════════════════════════════════════════════════════════
 *
 * 覆盖三个真实误判（都来自 demo-workspace 实测）：
 *
 *   ① **Service 在基础层** —— 规则 0 把「使用 Redis」当「封装 Redis」
 *   ② **Mapper 在功能层** —— 规则 2 把「调用 Mapper」当「封装存储」
 *   ③ **Service 在功能层但接口是空壳** —— Spring 的「接口 + 实现」
 *
 * ★ 判据一以贯之：**调用 ≠ 封装**。
 *   一个类只有当「资源操作就是它的职责」时才是基础层。
 */

const ctx = {
  projectId: 'backend',
  root: '/x',
  file: 'x.java',
  modulePaths: [] as { id: string; paths: string[]; projectId?: string }[],
};

/** 扫一个 Java 文件。 */
function scan(file: string, source: string): CodeUnit {
  const units = javaAdapter.scan(file, source, { ...ctx, file });
  expect(units.length).toBeGreaterThan(0);
  return units[0]!;
}

// ══════════════════════════════════════════════════════════
// ① Service 用 Redis 做缓存 → 仍是功能层
// ══════════════════════════════════════════════════════════

describe('① Service 用 Redis 做缓存加速 → 仍是功能层', () => {
  const AUTH_SERVICE = [
    'package com.x.auth.service;',
    '',
    'import org.springframework.stereotype.Service;',
    'import org.springframework.data.redis.core.StringRedisTemplate;',
    '',
    '@Service',
    'public class AuthService {',
    '  private final StringRedisTemplate redis;',
    '  private final UserMapper userMapper;',
    '',
    '  public String login(String account) {',
    '    String cached = redis.opsForValue().get("k:" + account);',
    '    if (cached != null) { return cached; }',
    '    return "token";',
    '  }',
    '',
    '  public void logout(String token) {',
    '    redis.delete("k:" + token);',
    '  }',
    '}',
    '',
  ].join('\n');

  it('扫描时 resourceUse.direct 命中 cache（这是事实）', () => {
    const unit = scan('src/com/x/auth/service/AuthService.java', AUTH_SERVICE);
    expect(unit.resourceUse?.direct).toBe('cache');
  });

  it('但它**不是**资源封装者 → 不该被规则 0 打成基础层', () => {
    const unit = scan('src/com/x/auth/service/AuthService.java', AUTH_SERVICE);
    const links: Link[] = [
      { from: 'backend:java:AuthController', to: unit.id, kind: 'code', via: 'x', confidence: 0.9, note: '字段注入' },
    ];
    applyRoleRefinement([unit], links);
    // ★ 关键断言：仍然在功能层
    expect(unit.role.layer).toBe('function');
  });
});

// ══════════════════════════════════════════════════════════
// ② 调用 Mapper ≠ 封装存储
// ══════════════════════════════════════════════════════════

describe('② 「调用 Mapper」不等于「封装存储」', () => {
  /**
   * ★ 实证误判（demo-workspace）：
   *   ScheduleRegistrar / InternalScheduleInvoker
   *   → foundation/storage（roleSource: graph）❌
   *
   * 它们只是**调用**了一次 Mapper（启动初始化），不是存储的封装者。
   */
  const REGISTRAR = [
    'package com.x.schedule.service;',
    '',
    'import org.springframework.stereotype.Service;',
    '',
    '@Service',
    'public class ScheduleRegistrar {',
    '  private final ScheduleTaskMapper taskMapper;',
    '',
    '  public void init() {',
    '    taskMapper.listEnabled().forEach(t -> System.out.println(t));',
    '  }',
    '}',
    '',
  ].join('\n');

  it('注册器调用 Mapper，但自己不是存储封装者 → 功能层', () => {
    const unit = scan('src/com/x/schedule/service/ScheduleRegistrar.java', REGISTRAR);
    const links: Link[] = [
      { from: 'backend:java:ScheduleController', to: unit.id, kind: 'code', via: 'x', confidence: 0.9, note: '字段注入' },
    ];
    applyRoleRefinement([unit], links);
    expect(unit.role.layer).toBe('function');
  });

  it('Mapper 自己被调用 → 仍然是基础层·存储（架构契约锁）', () => {
    const mapper = scan(
      'src/com/x/schedule/mapper/ScheduleTaskMapper.java',
      [
        'package com.x.schedule.mapper;',
        '',
        'import org.apache.ibatis.annotations.Mapper;',
        '',
        '@Mapper',
        'public interface ScheduleTaskMapper {',
        '  java.util.List<String> listEnabled();',
        '}',
        '',
      ].join('\n'),
    );
    const service = scan('src/com/x/schedule/service/ScheduleRegistrar.java', REGISTRAR);

    const links: Link[] = [
      { from: service.id, to: mapper.id, kind: 'code', via: 'x', confidence: 0.9, note: '字段注入' },
    ];
    applyRoleRefinement([mapper, service], links);

    expect(mapper.role.layer).toBe('foundation');
    expect(mapper.role.foundationKind).toBe('storage');
    expect(service.role.layer).toBe('function');
  });
});

// ══════════════════════════════════════════════════════════
// ③ Spring 的「接口 + 实现」→ 合并成一个类框
// ══════════════════════════════════════════════════════════

describe('③ Spring 接口 + 实现 → 合并成一个类框（UML 语义）', () => {
  const IFACE = [
    'package com.x.auth.service;',
    '',
    'public interface RoleService {',
    '  java.util.List<RoleVO> list();',
    '  RoleVO create(RolePO po);',
    '}',
    '',
  ].join('\n');

  const IMPL = [
    'package com.x.auth.service.impl;',
    '',
    'import org.springframework.stereotype.Service;',
    'import com.x.auth.service.RoleService;',
    '',
    '@Service',
    'public class RoleServiceImpl implements RoleService {',
    '  private final RoleMapper roleMapper;',
    '',
    '  @Override',
    '  public java.util.List<RoleVO> list() {',
    '    return roleMapper.selectAll();',
    '  }',
    '',
    '  @Override',
    '  public RoleVO create(RolePO po) {',
    '    return null;',
    '  }',
    '}',
    '',
  ].join('\n');

  it('合并后接口拿到了实现的方法体', () => {
    const iface = scan('src/com/x/auth/service/RoleService.java', IFACE);
    const impl = scan('src/com/x/auth/service/impl/RoleServiceImpl.java', IMPL);

    expect(iface.kind).toBe('interface');
    expect(impl.kind).toBe('service');

    const links: Link[] = [];
    mergeInterfaceImpls([iface, impl], links);

    // ★ 接口现在有方法了（之前是空壳）
    expect(iface.methods?.length).toBe(2);
    // ★ 而且方法带 `calls` —— 能看出它调了谁
    const list = iface.methods?.find((m) => m.name === 'list');
    expect(list?.calls?.[0]?.target).toBe('selectAll');
  });

  it('合并后接口记录了实现信息（可跳过去看代码）', () => {
    const iface = scan('src/com/x/auth/service/RoleService.java', IFACE);
    const impl = scan('src/com/x/auth/service/impl/RoleServiceImpl.java', IMPL);

    mergeInterfaceImpls([iface, impl], []);

    expect(iface.implementation?.className).toBe('RoleServiceImpl');
    expect(iface.implementation?.unitId).toBe(impl.id);
    expect(iface.implementation?.file).toContain('RoleServiceImpl.java');
  });

  it('合并后加了「实现」边（UML 的实现关系）', () => {
    const iface = scan('src/com/x/auth/service/RoleService.java', IFACE);
    const impl = scan('src/com/x/auth/service/impl/RoleServiceImpl.java', IMPL);

    const links: Link[] = [];
    mergeInterfaceImpls([iface, impl], links);

    const implEdge = links.find((l) => l.from === impl.id && l.to === iface.id);
    expect(implEdge).toBeDefined();
    expect(implEdge?.note).toBe('实现');
  });

  it('依赖也合并进接口（UML 类框的字段区）', () => {
    const iface = scan('src/com/x/auth/service/RoleService.java', IFACE);
    const impl = scan('src/com/x/auth/service/impl/RoleServiceImpl.java', IMPL);

    mergeInterfaceImpls([iface, impl], []);

    // ★ 实现类的字段注入被搬到了接口
    expect(iface.deps?.some((d) => d.typeName === 'RoleMapper')).toBe(true);
  });
});

// ══════════════════════════════════════════════════════════
// ④ 迭代到不动点 —— 消除顺序依赖
// ══════════════════════════════════════════════════════════

describe('④ 迭代到不动点 —— 分层结果与遍历顺序无关', () => {
  /**
   * ★ 实证（demo-workspace）：
   *   InternalScheduleInvoker        → 功能层
   *     └─→ InternalInvokeEndpointResolver
   *
   *   旧实现是**单趟**的 —— 分层依赖「调用者的层」，
   *   而调用者的层也是算出来的，于是产生了**顺序依赖**：
   *
   *     遍历顺序 A：Invoker 先定层 → Resolver 看到调用者是功能层 ✅
   *     遍历顺序 B：Resolver 先处理 → 调用者还没定层 → 跳过 ❌
   *                  （最后停在 support/unknown —— 树上根本不显示）
   *
   *   ★ 现在迭代到不动点 → 两种顺序结果一致。
   */
  /**
   * ★ 三个单元，三条「字段注入」边构成一条链：
   *
   *   Controller（入口，注解判定）
   *     └─→ Middleware（无注解，层要靠图推）
   *           └─→ Resolver（无注解，层要靠图推）
   *
   * ★ Middleware 和 Resolver 的层**都**来自图 ——
   *   Middleware 被 Controller（入口）调用 → 功能层
   *   Resolver   被 Middleware（功能层）调用 → 功能层
   *
   * ★ 关键：**Resolver 的层依赖 Middleware 的层** ——
   *   这就是顺序依赖的来源。
   */
  const CONTROLLER = [
    'package com.x.schedule.controller;',
    '',
    'import org.springframework.web.bind.annotation.RestController;',
    '',
    '@RestController',
    'public class ScheduleController {',
    '  private final InternalScheduleInvoker invoker;',
    '',
    '  public String run() {',
    '    return invoker.invoke("/x");',
    '  }',
    '}',
    '',
  ].join('\n');

  const INVOKER = [
    'package com.x.schedule.service;',
    '',
    'import org.springframework.stereotype.Service;',
    '',
    '@Service',
    'public class InternalScheduleInvoker {',
    '  private final InternalInvokeEndpointResolver endpointResolver;',
    '',
    '  public String invoke(String path) {',
    '    return endpointResolver.baseUrl() + path;',
    '  }',
    '}',
    '',
  ].join('\n');

  const RESOLVER = [
    'package com.x.schedule.service;',
    '',
    'public class InternalInvokeEndpointResolver {',
    '  public String baseUrl() {',
    '    return "http://127.0.0.1:8080";',
    '  }',
    '',
    '  public boolean isLoopback(String url) {',
    '    return url.startsWith("http://127.0.0.1");',
    '  }',
    '}',
    '',
  ].join('\n');

  /**
   * ★ 两个单元 + 一条「字段注入」边：
   *   无注解的 Resolver ← 无注解的 Caller
   *
   * ★ Caller 的层来自「它被 Controller 调用」，
   *   而 Resolver 的层来自「它被 Caller 调用」——
   *   **后者的判定依赖前者的结果** → 顺序依赖。
   */
  function buildUnits(order: 'caller-first' | 'callee-first'): CodeUnit[] {
    const controller = scan('src/com/x/schedule/controller/ScheduleController.java', CONTROLLER);
    // ★ 去掉 @Service 注解 —— 让 Invoker 的层也来自图
    const invoker = scan(
      'src/com/x/schedule/service/InternalScheduleInvoker.java',
      INVOKER.replace('@Service\n', ''),
    );
    const resolver = scan('src/com/x/schedule/service/InternalInvokeEndpointResolver.java', RESOLVER);

    const links: Link[] = [
      { from: controller.id, to: invoker.id, kind: 'code', via: 'x', confidence: 0.9, note: '字段注入' },
      { from: invoker.id, to: resolver.id, kind: 'code', via: 'x', confidence: 0.9, note: '字段注入' },
    ];

    const units =
      order === 'caller-first' ? [invoker, resolver, controller] : [resolver, controller, invoker];
    applyRoleRefinement(units, links);
    return units;
  }

  it('遍历顺序 A（调用者在前）→ 被调用者也定到功能层', () => {
    const units = buildUnits('caller-first');
    const resolver = units.find((u) => u.fqn.endsWith('InternalInvokeEndpointResolver'))!;
    expect(resolver.role.layer).toBe('function');
  });

  it('遍历顺序 B（被调用者在前）→ 结果**相同**（无顺序依赖）', () => {
    const units = buildUnits('callee-first');
    const resolver = units.find((u) => u.fqn.endsWith('InternalInvokeEndpointResolver'))!;
    expect(resolver.role.layer).toBe('function');
  });
});

describe('⑤ 类级依赖抽取 —— UML 类框的「字段」区', () => {
  it('抽出字段注入的 collaborator', () => {
    const unit = scan(
      'src/com/x/auth/service/impl/RoleServiceImpl.java',
      [
        'package com.x.auth.service.impl;',
        '',
        '@Service',
        'public class RoleServiceImpl {',
        '  private final RoleMapper roleMapper;',
        '  private final PermissionService permissionService;',
        '  private String cacheKey;',
        '',
        '  public void run() {}',
        '}',
        '',
      ].join('\n'),
    );

    const types = (unit.deps ?? []).map((d) => d.typeName);
    expect(types).toContain('RoleMapper');
    expect(types).toContain('PermissionService');
    // ★ 基本类型不是 collaborator
    expect(types).not.toContain('String');
  });

  it('数据载体不是依赖（那是数据流，不是协作关系）', () => {
    const unit = scan(
      'src/com/x/auth/service/impl/RoleServiceImpl.java',
      [
        'package com.x.auth.service.impl;',
        '',
        '@Service',
        'public class RoleServiceImpl {',
        '  private final RolePO rolePO;',
        '  private final CreateRoleRequest request;',
        '',
        '  public void run() {}',
        '}',
        '',
      ].join('\n'),
    );

    const types = (unit.deps ?? []).map((d) => d.typeName);
    expect(types).not.toContain('RolePO');
    expect(types).not.toContain('CreateRoleRequest');
  });
});
