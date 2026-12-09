import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { OPERATION_LIST, OPERATIONS } from '../src/protocol/operations.js';
import { CodialClient } from '../src/expose/http/client.js';
import { OperationRouter } from '../src/expose/registry.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const protocolDir = path.resolve(here, '..', 'src', 'protocol');

describe('P3 操作注册表（protocol/operations）契约守卫', () => {
  it('HTTP method+path 无冲突，MCP 工具名无冲突，且 ui 专属操作绝不暴露给 MCP', () => {
    const httpKeys = new Set<string>();
    const mcpNames = new Set<string>();

    for (const op of OPERATION_LIST) {
      if (op.expose.http) {
        const key = `${op.method} ${op.path}`;
        expect(httpKeys.has(key), `重复 HTTP 路由：${key}`).toBe(false);
        httpKeys.add(key);
      }
      if (op.expose.mcp) {
        expect(op.expose.ui, `ui 操作 ${op.name} 不得暴露给 MCP`).not.toBe(true);
        expect(mcpNames.has(op.expose.mcp), `重复 MCP 工具：${op.expose.mcp}`).toBe(false);
        mcpNames.add(op.expose.mcp);
      }
    }
  });

  it('protocol/ 目录零 Node 内建依赖（浏览器安全）', async () => {
    const files = await fs.readdir(protocolDir);
    for (const f of files.filter((x) => x.endsWith('.ts'))) {
      const src = await fs.readFile(path.join(protocolDir, f), 'utf8');
      expect(src).not.toMatch(/from\s+['"]node:/);
    }
  });

  it('CodialClient.call 与 OperationRouter 按同一操作名正确分发', async () => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method,
        body: init?.body ? String(init.body) : undefined,
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const client = new CodialClient({
      url: 'http://127.0.0.1:3780',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    });
    await client.call('classify.units', { decisions: [] });
    expect(calls[0]).toEqual({
      url: 'http://127.0.0.1:3780/api/classify/units',
      method: 'POST',
      body: JSON.stringify({ decisions: [] }),
    });

    const router = new OperationRouter<string>();
    router.bind('classify.units', (_input, ctx) => ({ ctx }));
    const hit = router.matchHttp('POST', OPERATIONS['classify.units'].path);
    expect(hit).toBeDefined();
    expect(await hit!.handler({}, 'ok')).toEqual({ ctx: 'ok' });
  });
});
