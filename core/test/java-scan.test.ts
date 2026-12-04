import { describe, expect, it } from 'vitest';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { pythonAdapter } from '../src/kernel/scan/python.js';

/**
 * 回归测试：Spring 路由必须能被扫出来。
 *
 * 更早的 bug（两个叠加）：
 *
 * 1. `parseAnnotations` 用 `m.index > classPos` 过滤。
 *    类级注解在 `class UserController` 之前，方法注解在之后 —— 位置刚好反了，
 *    导致类级注解被当成方法级注解解析。
 *
 * 2. 方法切片的 180 字窗口会带上类级 `@RequestMapping`。
 *    按顺序 find 会先命中它，而 RequestMapping 没有对应 HTTP 方法 → 整条路由被丢掉。
 */

const CONTROLLER = [
  'package com.x.account;',
  '',
  'import org.springframework.web.bind.annotation.*;',
  '',
  '@RestController',
  '@RequestMapping("/api/users")',
  'public class UserController {',
  '',
  '  @GetMapping("/{id}")',
  '  public UserVO get(@PathVariable("id") Long id) { return null; }',
  '',
  '  @PostMapping',
  '  public UserVO create(@RequestBody UserDTO dto) { return null; }',
  '',
  '  @DeleteMapping("/{id}")',
  '  public void delete(@PathVariable("id") Long id) {}',
  '',
  '}',
  '',
].join('\n');

function scan(source: string) {
  return javaAdapter.scan(
    'src/com/x/account/UserController.java',
    source,
    {
      projectId: 'backend',
      root: '/x',
      file: 'src/com/x/account/UserController.java',
      modulePaths: [],
    },
  );
}

describe('java route extraction', () => {
  it('extracts the method-level mapping, not the class-level one', () => {
    const units = scan(CONTROLLER);
    expect(units).toHaveLength(1);
    const routes = units[0]?.routes ?? [];
    expect(routes).toHaveLength(3);
  });

  it('joins the class-level base path with the method path', () => {
    const routes = scan(CONTROLLER)[0]?.routes ?? [];
    const get = routes.find((r) => r.method === 'GET');
    expect(get?.path).toBe('/api/users/{id}');
  });

  it('handles a mapping with no path (class base only)', () => {
    const routes = scan(CONTROLLER)[0]?.routes ?? [];
    const post = routes.find((r) => r.method === 'POST');
    expect(post?.path).toBe('/api/users');
  });

  it('reads the method return type and params', () => {
    const routes = scan(CONTROLLER)[0]?.routes ?? [];
    const get = routes.find((r) => r.method === 'GET');
    expect(get?.returns).toBe('UserVO');
    expect(get?.params?.map((p) => p.name)).toContain('id');
  });

  it('keeps class-level annotations for kind inference', () => {
    const units = scan(CONTROLLER);
    expect(units[0]?.kind).toBe('controller');
  });

  it('★ 语义角色：Controller 是入口层', () => {
    const units = scan(CONTROLLER);
    expect(units[0]?.role.layer).toBe('entry');
  });

  it('supports a method-level @RequestMapping with an explicit method', () => {
    const source = [
      '@RestController',
      '@RequestMapping("/api/items")',
      'public class ItemController {',
      '  @RequestMapping(value = "/find", method = RequestMethod.POST)',
      '  public String find() { return ""; }',
      '}',
    ].join('\n');
    const routes = scan(source)[0]?.routes ?? [];
    expect(routes).toHaveLength(1);
    expect(routes[0]?.method).toBe('POST');
    expect(routes[0]?.path).toBe('/api/items/find');
  });

  it('does not treat a class-level @RequestMapping as a route', () => {
    const source = [
      '@RestController',
      '@RequestMapping("/api/items")',
      'public class ItemController {',
      '  public String plain() { return ""; }',
      '}',
    ].join('\n');
    expect(scan(source)[0]?.routes ?? []).toHaveLength(0);
  });
});

// ══════════════════════════════════════════════════════════
// ★ v6：Entry.handler —— 「这个接口是哪个方法实现的」
// ══════════════════════════════════════════════════════════

describe('★ Entry.handler —— 方法名不是路由串', () => {
  /**
   * ★ 回归的 bug：
   *
   *   `RawEntry.handler` 这个字段从来没被读过 —— `scan/index.ts` 里写的是
   *   `handler: raw.label`，而 `label` 是路由串（`POST /api/roles`）。
   *
   *   后果：`Entry.handler` 拿到的是路由串 → `findEntryMethod` 的
   *   「名字完全匹配」规则永远不命中 → 只能退化成按路径猜，
   *   而路径和方法名经常对不上（`GET /api/pools` → `list()`）→
   *   方法级链路降级成文件级。
   */
  function findEntries(source: string) {
    return javaAdapter.findEntries(
      'src/com/x/account/UserController.java',
      source,
      {
        projectId: 'backend',
        root: '/x',
        file: 'src/com/x/account/UserController.java',
        modulePaths: [],
      },
    );
  }

  it('Java：RawEntry 带方法名', () => {
    const entries = findEntries(CONTROLLER);
    expect(entries).toHaveLength(3);
    expect(entries.find((e) => e.method === 'GET')?.handler).toBe('get');
    expect(entries.find((e) => e.method === 'POST')?.handler).toBe('create');
    expect(entries.find((e) => e.method === 'DELETE')?.handler).toBe('delete');
  });

  it('★ RawEntry.handler 不是路由串', () => {
    for (const e of findEntries(CONTROLLER)) {
      // ★ handler 必须是**标识符**，不能含空格 / 斜杠
      expect(e.handler).toMatch(/^[A-Za-z_$][\w$]*$/);
    }
  });

  it('★ FastAPI：RawEntry 带函数名', () => {
    const source = [
      'from fastapi import APIRouter',
      'router = APIRouter(prefix="/api/quant/config")',
      '',
      '@router.get("/bars")',
      'async def list_bars():',
      '    return []',
      '',
      '@router.post("/bars")',
      'async def save_bar(body: dict):',
      '    return {}',
    ].join('\n');

    const entries = pythonAdapter.findEntries('src/api/router/config.py', source, {
      projectId: 'backend',
      root: '/x',
      file: 'src/api/router/config.py',
      modulePaths: [],
    });

    expect(entries).toHaveLength(2);
    expect(entries.find((e) => e.method === 'GET')?.handler).toBe('list_bars');
    expect(entries.find((e) => e.method === 'POST')?.handler).toBe('save_bar');
  });
});

// ══════════════════════════════════════════════════════════
// ★ v12：方法参数解析 —— 注解里的逗号不能切坏参数
// ══════════════════════════════════════════════════════════

describe('★ v12 方法参数解析 —— 顶层逗号切分', () => {
  /**
   * ★ 回归的 bug：
   *
   *   `parseParams` 用裸 `split(',')` —— 注解参数里的逗号被当成参数分隔符：
   *
   *     @RequestParam(name = "page_size", defaultValue = "30") int pageSize
   *                                        ↑ 这里有个逗号
   *
   *   结果被切成两半：
   *     { name: '"page_size"', type: '(name =' }
   *     { name: 'pageSize',    type: 'defaultValue = "30") int' }
   *
   *   画布上会显示成 `pageSize(defaultValue = "30") int` —— 完全是垃圾。
   *
   * ★ 实测影响面：7410 个 Java 方法里 22 个中招，
   *   全是 `@RequestParam` / `@RequestHeader` 这类带参注解的 Controller 方法。
   */
  function methodsOf(source: string) {
    return scan(source)[0]?.methods ?? [];
  }

  it('★ 注解参数里的逗号不该切坏参数', () => {
    const source = [
      '@RestController',
      'public class PageController {',
      '  public String list(',
      '      @RequestParam(name = "page_size", defaultValue = "30") int pageSize,',
      '      @RequestHeader("Authorization") String auth) {',
      '    return "";',
      '  }',
      '}',
    ].join('\n');

    const params = methodsOf(source).find((m) => m.name === 'list')?.params ?? [];

    // ★ 应该是**两个**参数，不是一片碎片
    expect(params).toHaveLength(2);
    expect(params.map((p) => p.name)).toEqual(['pageSize', 'auth']);
    // ★ 类型要干净 —— 不能带 `defaultValue = "30")` 这种垃圾
    expect(params[0]?.type).toBe('int');
    expect(params[1]?.type).toBe('String');
  });

  it('★ 泛型里的逗号不该切坏参数', () => {
    const source = [
      'public class GenericController {',
      '  public String get(Map<String, Object> filters) { return ""; }',
      '}',
    ].join('\n');

    const params = methodsOf(source).find((m) => m.name === 'get')?.params ?? [];
    expect(params).toHaveLength(1);
    expect(params[0]?.name).toBe('filters');
    expect(params[0]?.type).toBe('Map<String, Object>');
  });

  it('★ 注解本身要被识别成注解', () => {
    const source = [
      '@RestController',
      'public class PageController {',
      '  public String list(',
      '      @RequestParam(name = "page_size", defaultValue = "30") int pageSize) {',
      '    return "";',
      '  }',
      '}',
    ].join('\n');

    const params = methodsOf(source).find((m) => m.name === 'list')?.params ?? [];
    expect(params[0]?.annotations).toContain('RequestParam');
  });
});
