import { describe, expect, it, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCodial } from '../src/kernel/codial.js';
import { CodialClient } from '../src/expose/http/client.js';
import { startServer } from '../src/expose/http/index.js';
import { createMcpServer } from '../src/expose/mcp/index.js';
import { readDaemonIndex } from '../src/expose/http/daemon.js';

/**
 * 三种暴露方式的集成测试。
 *
 * ★ 核心断言：**三种方式拿到的内容一致**。
 *   因为它们共用 kernel/ 下的实现，差别只在序列化层。
 */

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codial-expose-'));

// ── 造一个最小工作区 ──
const projectDir = path.join(tmpRoot, 'backend');
await fs.mkdir(path.join(projectDir, 'src'), { recursive: true });
await fs.writeFile(
  path.join(projectDir, 'src', 'UserController.java'),
  [
    '@RestController',
    '@RequestMapping("/api/users")',
    'public class UserController {',
    '  @GetMapping("/{id}")',
    '  public String get() { return "ok"; }',
    '}',
  ].join('\n'),
  'utf8',
);

const workspaceDir = path.join(tmpRoot, 'ws');
await fs.mkdir(path.join(workspaceDir, 'codial'), { recursive: true });
await fs.writeFile(
  path.join(workspaceDir, 'codial', 'workspace.json'),
  JSON.stringify(
    {
      version: 1,
      name: 'test-ws',
      projects: [
        { id: 'backend', name: '后端', path: '../backend', scan: { stacks: ['java'], roots: [] } },
      ],
      databases: [],
      modules: [{ id: 'user', name: '用户', paths: [] }],
      standards: [],
      staleDays: 14,
    },
    null,
    2,
  ),
  'utf8',
);

process.env.CODIAL_HOME = path.join(tmpRoot, 'home');

// ── 起 HTTP 服务 ──
const port = 3971;
const server = await startServer({ root: workspaceDir, port, host: '127.0.0.1' });

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('① 进程内库', () => {
  it('直接拿到 facts', async () => {
    const codial = createCodial(workspaceDir);
    const facts = await codial.scan();
    expect(facts.units?.length ?? 0).toBeGreaterThan(0);
    expect(facts.units?.some((u) => u.routes?.length)).toBe(true);
  });

  it('能生成上下文包', async () => {
    const codial = createCodial(workspaceDir);
    await codial.scan();
    const pkg = await codial.context('user');
    expect(pkg).toBeDefined();
    expect((pkg as { module: string }).module).toBe('user');
  });
});

describe('② HTTP', () => {
  it('服务端能响应', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/status`);
    expect(res.ok).toBe(true);
  });

  it('有 /api/health 探活端点', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(res.ok).toBe(true);
    const data = (await res.json()) as { ok: boolean; root: string };
    expect(data.ok).toBe(true);
    expect(data.root).toBe(workspaceDir);
  });

  it('客户端能连上并拿到同样的数据', async () => {
    const client = new CodialClient({ url: `http://127.0.0.1:${port}` });
    expect(await client.ping()).toBe(true);
    const status = await client.status();
    expect(status.totals.units).toBeGreaterThan(0);
  });

  it('客户端连不上时抛错（不静默降级）', async () => {
    const client = new CodialClient({ url: 'http://127.0.0.1:3999', timeout: 800 });
    expect(await client.ping()).toBe(false);
    await expect(client.status()).rejects.toThrow();
  });

  it('服务发现能找到本机实例', async () => {
    const index = await readDaemonIndex();
    const mine = index.instances.find((i) => i.port === port);
    expect(mine).toBeDefined();
  });

  it('服务实例已写入注册表', async () => {
    const index = await readDaemonIndex();
    expect(index.instances.some((i) => i.port === port)).toBe(true);
  });

  // ── 关系端点 ──
  it('/api/relations/:id 能返回邻接视图', async () => {
    // ★ 先取一个真实入口 —— 测试工作区里的入口 id 形如
    //   `backend:http:GET /api/users/{id}`（含空格和斜杠，必须编码）
    const listRes = await fetch(`http://127.0.0.1:${port}/api/entries`);
    const entries = (await listRes.json()) as { id: string }[];
    expect(entries.length).toBeGreaterThan(0);
    const entryId = entries[0]!.id;

    const res = await fetch(
      `http://127.0.0.1:${port}/api/relations/${encodeURIComponent(`entry:${entryId}`)}`,
    );
    expect(res.ok).toBe(true);
    const view = (await res.json()) as { center: { id: string; kind: string }; nodes: unknown[] };
    expect(view.center.id).toBe(`entry:${entryId}`);
    expect(view.center.kind).toBe('entry');
    expect(Array.isArray(view.nodes)).toBe(true);
  });

  it('/api/relations/:id 能处理 URL 编码的冒号（表中心）', async () => {
    // ★ 表中心的 id 里带冒号 —— `table:pools` 在路径里必须编码成 `table%3Apools`。
    //   服务端若不解码，就永远匹配不到表节点（404 而不是视图）。
    const res = await fetch(
      `http://127.0.0.1:${port}/api/relations/${encodeURIComponent('table:pools')}?depth=2`,
    );
    const body = (await res.json()) as { error?: string; center?: { kind: string } };
    if (res.status === 200) {
      expect(body.center?.kind).toBe('table');
    } else {
      // ★ 404 是「表不存在」的正常响应 —— 关键是错误信息里带着**解码后**的 id，
      //   这就证明服务端确实解码了。
      expect(res.status).toBe(404);
      expect(body.error).toContain('table:pools');
    }
  });

  it('directories 返回当前目录子文件夹与系统根目录', async () => {
    const client = new CodialClient({ url: `http://127.0.0.1:${port}` });
    const listing = await client.directories(workspaceDir);
    expect(listing.cwd).toBe(path.resolve(workspaceDir));
    expect(listing.entries.some((e) => e.name === 'codial')).toBe(true);
    expect(Array.isArray(listing.roots)).toBe(true);
    expect(listing.roots!.length).toBeGreaterThan(0);

    const homeListing = await client.directories('~');
    expect(homeListing.cwd).toBe(path.resolve(os.homedir()));
  });

  it('/api/events 能通过 SSE 推送工作区文件变更', async () => {
    const controller = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/events`, {
      signal: controller.signal,
    });
    expect(res.ok).toBe(true);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    // 先读到 ready 事件
    while (!buffer.includes('event: ready')) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
    }
    expect(buffer).toContain('event: ready');

    // 模拟 MCP 进程修改 codial/overrides.json
    await fs.writeFile(
      path.join(workspaceDir, 'codial', 'overrides.json'),
      JSON.stringify({ version: 1, decisions: [] }, null, 2),
      'utf8',
    );

    while (!buffer.includes('event: workspace-changed')) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
    }
    expect(buffer).toContain('event: workspace-changed');
    expect(buffer).toContain('overrides.json');

    controller.abort();
  });
});

describe('③ MCP', () => {
  it('能创建 Server 并注册工具', async () => {
    const { server: mcp } = createMcpServer({ root: workspaceDir });
    expect(mcp).toBeDefined();
    // SDK 内部保存了已注册的工具
    const registered = (mcp as unknown as {
      _registeredTools?: Record<string, unknown>;
    })._registeredTools ?? {};
    const names = Object.keys(registered);
    expect(names).toContain('codial_workspaces');
    expect(names).toContain('codial_workspace_use');
    expect(names).toContain('codial_workspace_create');
    expect(names).toContain('codial_project_add');
    expect(names).toContain('codial_project_remove');
    expect(names).toContain('codial_context');
    expect(names).toContain('codial_status');
    expect(names).toContain('codial_units');
  });

  it('支持在同一个 MCP 会话内动态切换工作区', async () => {
    const secondWs = path.join(tmpRoot, 'ws2');
    await fs.mkdir(path.join(secondWs, 'codial'), { recursive: true });
    await fs.writeFile(
      path.join(secondWs, 'codial', 'workspace.json'),
      JSON.stringify(
        {
          version: 1,
          name: 'second-ws',
          projects: [],
          databases: [],
          modules: [],
          standards: [],
          staleDays: 14,
        },
        null,
        2,
      ),
      'utf8',
    );

    const { session } = createMcpServer({ root: workspaceDir });
    expect(session.root).toBe(path.resolve(workspaceDir));

    const switched = await session.useWorkspace(secondWs, false);
    expect(session.root).toBe(path.resolve(secondWs));
    expect(switched.root).toBe(path.resolve(secondWs));
    expect(session.getCodial().root).toBe(path.resolve(secondWs));
    const cfg = await session.getCodial().workspace();
    expect(cfg.name).toBe('second-ws');
  });
});

describe('三种方式的一致性', () => {
  it('进程内与 HTTP 返回相同的状态统计', async () => {
    const inline = createCodial(workspaceDir);
    const inlineStatus = (await inline.status()) as { totals: { units: number } };

    const res = await fetch(`http://127.0.0.1:${port}/api/status`);
    const httpStatus = (await res.json()) as { totals: { units: number } };

    expect(httpStatus.totals.units).toBe(inlineStatus.totals.units);
  });});
