import { describe, expect, it, vi } from 'vitest';
import { CodialClient } from '../src/expose/http/client.js';

/**
 * ★ 客户端 SDK 单元测试。
 *
 *   重点验证：
 *     1. URL 拼装正确（尤其是 query string 编码）
 *     2. 错误处理（非 2xx 抛错、连不上不静默降级）
 *     3. 空 url = 相对路径（浏览器同源 / Vite proxy）
 *
 *   ★ 这些是「所有客户端共用一个内核」的地基 ——
 *     Web / Cursor / VSCode / Electron 走的都是这段代码。
 */

/** 造一个 mock fetch，记录调用参数。 */
function mockFetch(response: unknown = {}, ok = true, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(response), {
      status: ok ? status : status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  return { fetchImpl: fetchImpl as unknown as typeof globalThis.fetch, calls };
}

describe('CodialClient —— URL 拼装', () => {
  it('空 url 时用相对路径', async () => {
    const { fetchImpl, calls } = mockFetch({ ok: true });
    const client = new CodialClient({ url: '', fetch: fetchImpl });
    await client.ping();
    expect(calls[0]?.url).toBe('/api/health');
  });

  it('未传 url 时也是相对路径', async () => {
    const { fetchImpl, calls } = mockFetch({ ok: true });
    const client = new CodialClient({ fetch: fetchImpl });
    await client.ping();
    expect(calls[0]?.url).toBe('/api/health');
  });

  it('去掉末尾斜杠', async () => {
    const { fetchImpl, calls } = mockFetch({ ok: true });
    const client = new CodialClient({ url: 'http://127.0.0.1:3780/', fetch: fetchImpl });
    await client.ping();
    expect(calls[0]?.url).toBe('http://127.0.0.1:3780/api/health');
  });

  it('query string 跳过空值', async () => {
    const { fetchImpl, calls } = mockFetch([]);
    const client = new CodialClient({ url: 'http://x', fetch: fetchImpl });
    await client.entries({ projectId: 'p1' });
    expect(calls[0]?.url).toBe('http://x/api/entries?projectId=p1');
  });

  it('query string 跳过 undefined', async () => {
    const { fetchImpl, calls } = mockFetch([]);
    const client = new CodialClient({ url: 'http://x', fetch: fetchImpl });
    await client.entries({ projectId: undefined });
    expect(calls[0]?.url).toBe('http://x/api/entries');
  });

  it('query string 做 URL 编码', async () => {
    const { fetchImpl, calls } = mockFetch([]);
    const client = new CodialClient({ url: 'http://x', fetch: fetchImpl });
    await client.search('a b&c=d');
    // ★ URLSearchParams 用 %20 表示空格（不是 +）
    expect(calls[0]?.url).toBe('http://x/api/search?q=a%20b%26c%3Dd');
  });

  it('路径参数做 URL 编码', async () => {
    const { fetchImpl, calls } = mockFetch({});
    const client = new CodialClient({ url: 'http://x', fetch: fetchImpl });
    await client.domainView('a/b c');
    expect(calls[0]?.url).toBe('http://x/api/domain-view/a%2Fb%20c');
  });
});

describe('CodialClient —— 请求方法与 body', () => {
  it('GET 不带 body', async () => {
    const { fetchImpl, calls } = mockFetch([]);
    const client = new CodialClient({ url: 'http://x', fetch: fetchImpl });
    await client.units();
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('POST 带 JSON body', async () => {
    const { fetchImpl, calls } = mockFetch({});
    const client = new CodialClient({ url: 'http://x', fetch: fetchImpl });
    await client.scan({ projects: ['p1'], stacks: ['java'] });
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      projects: ['p1'],
      stacks: ['java'],
    });
  });

  it('POST 带 Content-Type', async () => {
    const { fetchImpl, calls } = mockFetch({});
    const client = new CodialClient({ url: 'http://x', fetch: fetchImpl });
    await client.scan();
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
  });
});

describe('CodialClient —— 错误处理', () => {
  it('非 2xx 时抛出服务端给的 error', async () => {
    const { fetchImpl } = mockFetch({ error: '内核没起' }, false, 400);
    const client = new CodialClient({ url: 'http://x', fetch: fetchImpl });
    await expect(client.status()).rejects.toThrow('内核没起');
  });

  it('非 2xx 且无 error 字段时用状态码', async () => {
    const { fetchImpl } = mockFetch({}, false, 503);
    const client = new CodialClient({ url: 'http://x', fetch: fetchImpl });
    await expect(client.status()).rejects.toThrow(/503/);
  });

  it('响应不是 JSON 时不炸', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html>502</html>', { status: 200 }));
    const client = new CodialClient({
      url: 'http://x',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    });
    // ★ 解析失败 → 空对象，不抛
    await expect(client.ping()).resolves.toBe(true);
  });

  it('网络错误时 ping 返回 false', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const client = new CodialClient({
      url: 'http://x',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    });
    expect(await client.ping()).toBe(false);
  });

  it('网络错误时业务调用抛错（不静默降级）', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const client = new CodialClient({
      url: 'http://x',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    });
    await expect(client.status()).rejects.toThrow();
  });
});

describe('CodialClient —— 服务发现', () => {
  it('firstHealthy 返回第一个健康的', async () => {
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      call += 1;
      return new Response('{}', { status: call === 1 ? 500 : 200 });
    });
    const client = await CodialClient.firstHealthy(['http://a', 'http://b'], {
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    });
    expect(client).not.toBeNull();
    expect(client?.url).toBe('http://b');
  });

  it('firstHealthy 全都不健康时返回 null', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 500 }));
    const client = await CodialClient.firstHealthy(['http://a'], {
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    });
    expect(client).toBeNull();
  });

  it('discover 返回每个地址的健康状态', async () => {
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      call += 1;
      return new Response('{}', { status: call === 1 ? 200 : 500 });
    });
    const found = await CodialClient.discover(['http://127.0.0.1:3780', 'http://127.0.0.1:4000'], {
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    });
    expect(found).toHaveLength(2);
    expect(found[0]?.healthy).toBe(true);
    expect(found[1]?.healthy).toBe(false);
    expect(found[0]?.port).toBe(3780);
  });
});

describe('CodialClient —— API 覆盖面', () => {
  it('所有客户端关心的接口都在 SDK 里', () => {
    const client = new CodialClient({ url: 'http://x' });
    const methods = [
      'ping',
      'workspace',
      'workspaces',
      'switchWorkspace',
      'projects',
      'addProject',
      'removeProject',
      'scan',
      'facts',
      'modules',
      'units',
      'graph',
      'drift',
      'context',
      'status',
      'requirements',
      'entries',
      'chains',
      'links',
      'taxonomy',
      'domains',
      'domainView',
      'proposeDomains',
      'applyDomains',
      'search',
      'drivers',
      'databases',
      'saveDatabase',
      'removeDatabase',
      'snapshotDatabase',
      'databaseSnapshot',
      'testConnection',
      'saveConnection',
      'connectionInfo',
      'tblsStatus',
      'directories',
      'pickDirectory',
      'pickFile',
    ] as const;

    for (const name of methods) {
      expect(typeof (client as unknown as Record<string, unknown>)[name]).toBe('function');
    }
  });
});

describe('CodialClient —— 目录选择与超时覆盖', () => {
  it('pickDirectory / pickFile 发送正确请求并保留服务端 error', async () => {
    const { fetchImpl, calls } = mockFetch({
      cancelled: false,
      error: '选择框启动失败',
    });
    const client = new CodialClient({ url: 'http://x', fetch: fetchImpl });

    const dirRes = await client.pickDirectory('选择目录', 'D:/work', { x: 320, y: 140 });
    expect(calls[0]?.url).toBe('http://x/api/pick/directory');
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      title: '选择目录',
      startDir: 'D:/work',
      anchor: { x: 320, y: 140 },
    });
    expect(dirRes).toEqual({ cancelled: false, error: '选择框启动失败' });

    const fileRes = await client.pickFile('选择文件');
    expect(calls[1]?.url).toBe('http://x/api/pick/file');
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
      title: '选择文件',
      startDir: undefined,
    });
    expect(fileRes).toEqual({ cancelled: false, error: '选择框启动失败' });
  });

  it('pickDirectory 覆盖短默认超时，不会被 20ms 默认超时误杀', async () => {
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 60);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(init.signal?.reason ?? new Error('aborted'));
          },
          { once: true },
        );
      });
      return new Response(JSON.stringify({ cancelled: false, path: '/ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const client = new CodialClient({
      url: 'http://x',
      timeout: 20,
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    });

    await expect(client.status()).rejects.toThrow();
    await expect(client.pickDirectory()).resolves.toEqual({ cancelled: false, path: '/ok' });
  });
});
