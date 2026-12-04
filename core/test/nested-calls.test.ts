import { describe, expect, it } from 'vitest';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { pythonAdapter } from '../src/kernel/scan/python.js';

/**
 * ★★★ 回归测试 —— **嵌套调用被吃掉**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 这个 bug 的杀伤力
 * ══════════════════════════════════════════════════════════════
 *
 *   Controller 最典型的写法：
 *
 *     return ApiResponse.ok(authService.login(request));
 *            ^^^^^^^^^^^^^ 消费掉了 '('
 *                         ^^^^^^^^^^^^^^^^^^^ 这条调用就匹配不上了
 *
 *   → 结果：**「接口 → Service」这一跳（最关键的一跳）整条丢失**。
 *
 *   而 `authService.logout(auth);` 这种独立语句的反而能抓到 ——
 *   所以现象是「有的方法有下游、有的没有」，看起来像随机，
 *   极难定位。
 *
 *   根因：正则的前缀 `(?:^|[^\w.$])` 是**消费式**的。
 *   修法：改成零宽的 lookbehind `(?<![\w.$])`。
 */

/** 一个带注入依赖的 Controller。 */
const CONTROLLER = [
  'package com.x.account;',
  '',
  'import com.x.account.service.AuthService;',
  '',
  '@RestController',
  '@RequestMapping("/api/auth")',
  'public class AuthController {',
  '',
  '  private final AuthService authService;',
  '',
  '  @PostMapping("/login")',
  '  public ApiResponse<?> login(@RequestBody LoginRequest request) {',
  '    request.setUserAgent("x");',
  '    // ★ 嵌套在别人参数里的调用 —— 修复前会丢',
  '    return ApiResponse.ok(authService.login(request));',
  '  }',
  '',
  '  @PostMapping("/logout")',
  '  public ApiResponse<?> logout(String token) {',
  '    authService.logout(token);',
  '    return ApiResponse.ok(null);',
  '  }',
  '',
  '}',
  '',
].join('\n');

describe('Java —— 嵌套调用不能丢', () => {
  const units = javaAdapter.scan(
    'src/com/x/account/AuthController.java',
    CONTROLLER,
    {
      projectId: 'backend',
      root: '/x',
      file: 'src/com/x/account/AuthController.java',
      modulePaths: [],
    },
  );
  const methods = units[0]?.methods ?? [];

  it('★ 嵌套在参数里的调用被抽到了', () => {
    const login = methods.find((m) => m.name === 'login');
    const calls = login?.calls ?? [];
    expect(calls.map((c) => c.raw)).toContain('authService.login');
  });

  it('★ 嵌套调用也带上了接收者类型', () => {
    const login = methods.find((m) => m.name === 'login');
    const call = login?.calls?.find((c) => c.target === 'login');
    expect(call?.receiver).toBe('AuthService');
  });

  it('★ 独立语句的调用没被改坏', () => {
    const logout = methods.find((m) => m.name === 'logout');
    const calls = logout?.calls ?? [];
    expect(calls.map((c) => c.raw)).toContain('authService.logout');
  });

  it('★ 不会把裸函数调用当成方法调用', () => {
    const login = methods.find((m) => m.name === 'login');
    // ★ `ApiResponse.ok(...)` 是包装类调用 —— 没有对应单元，会被后续过滤
    const owners = (login?.calls ?? []).map((c) => c.owner);
    expect(owners).toContain('authService');
    // ★ 不会把 `request` 之类的东西误当成 owner
    expect(owners.every((o) => (o ?? '').length > 0)).toBe(true);
  });
});

describe('Python —— 嵌套调用不能丢', () => {
  const source = [
    'from fastapi import APIRouter',
    '',
    'router = APIRouter()',
    '',
    'class AuthHandler:',
    '    def __init__(self, service: AuthService):',
    '        self.service = service',
    '',
    '    async def login(self, request: LoginRequest):',
    '        # ★ 嵌套调用 —— 修复前会丢',
    '        return wrap(self.service.login(request))',
    '',
  ].join('\n');

  const units = pythonAdapter.scan('app/api/auth.py', source, {
    projectId: 'backend',
    root: '/x',
    file: 'app/api/auth.py',
    modulePaths: [],
  });
  const methods = units[0]?.methods ?? [];

  it('★ 嵌套在参数里的调用被抽到了', () => {
    const login = methods.find((m) => m.name === 'login');
    const calls = login?.calls ?? [];
    // ★ Python 里 `self.` 前缀会被剥掉 —— raw 是 `service.login`
    expect(calls.map((c) => c.raw)).toContain('service.login');
  });
});
