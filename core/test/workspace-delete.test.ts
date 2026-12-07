import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/expose/http/index.js';

/**
 * ★ 回归测试：删掉当前工作区后，内容必须跟着清空。
 *
 *   踩过的坑：
 *   服务端把「当前工作区」记在 currentRoot 里。用户把工作区从注册表删了，
 *   currentRoot 还指着那个旧目录 —— 于是所有内容接口继续返回老数据，
 *   用户看到「工作区没了，但内容还在」。
 *
 *   正确行为：
 *   - 删掉当前工作区 → currentRoot 置空
 *   - 内容类接口返回「空壳」（不是 404，前端要能渲染空状态）
 *   - 工作区管理类接口（list/create/remove/switch）照常工作
 */

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codial-wsdel-'));
const wsDir = path.join(tmpRoot, 'ws');
await fs.mkdir(path.join(wsDir, 'codial'), { recursive: true });
await fs.writeFile(
  path.join(wsDir, 'codial', 'workspace.json'),
  JSON.stringify(
    { version: 1, name: 'del-ws', projects: [], databases: [], modules: [], standards: [], staleDays: 14 },
    null,
    2,
  ),
  'utf8',
);

process.env.CODIAL_HOME = path.join(tmpRoot, 'home');

const port = 3987;
const server = await startServer({ root: wsDir, port, host: '127.0.0.1' });
const base = `http://127.0.0.1:${port}`;

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

/** 取注册表里的工作区 id。 */
async function workspaceIds(): Promise<string[]> {
  const res = await fetch(`${base}/api/workspaces`);
  const list = (await res.json()) as { id: string }[];
  return list.map((w) => w.id);
}

describe('删除当前工作区 → 内容清空', () => {
  beforeAll(async () => {
    // 确认工作区已注册（启动时会自动注册当前 root）
    expect((await workspaceIds()).length).toBeGreaterThan(0);
  });

  it('删除后 current.root 变为空', async () => {
    const ids = await workspaceIds();
    const res = await fetch(`${base}/api/workspaces/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: ids[0] }),
    });
    expect(res.ok).toBe(true);

    const cur = (await (await fetch(`${base}/api/workspace`)).json()) as {
      root: string;
      workspace: { name: string };
    };
    expect(cur.root).toBe('');
    expect(cur.workspace.name).toBe('');
  });

  it('内容类接口返回空壳而不是老数据', async () => {
    const units = (await (await fetch(`${base}/api/units`)).json()) as unknown[];
    expect(units).toEqual([]);

    const projects = (await (await fetch(`${base}/api/projects`)).json()) as unknown[];
    expect(projects).toEqual([]);

    const links = (await (await fetch(`${base}/api/links`)).json()) as unknown[];
    expect(links).toEqual([]);

    const tax = (await (await fetch(`${base}/api/taxonomy`)).json()) as {
      groups: unknown[];
      total: number;
    };
    expect(tax.groups).toEqual([]);
    expect(tax.total).toBe(0);

    const status = (await (await fetch(`${base}/api/status`)).json()) as {
      totals: { units: number; projects: number };
    };
    expect(status.totals.units).toBe(0);
    expect(status.totals.projects).toBe(0);

    const domains = (await (await fetch(`${base}/api/domains`)).json()) as { domains: unknown[] };
    expect(domains.domains).toEqual([]);
  });

  it('工作区管理类接口仍然可用（不因无当前工作区而挂）', async () => {
    // 列表 —— 可用
    const res = await fetch(`${base}/api/workspaces`);
    expect(res.ok).toBe(true);
    expect(await res.json()).toEqual([]);

    // 探活 —— 可用
    const health = await fetch(`${base}/api/health`);
    expect(health.ok).toBe(true);

    // 新建 —— 可用
    const created = await fetch(`${base}/api/workspaces/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseDir: path.join(tmpRoot, 'new'), name: 'fresh' }),
    });
    expect(created.ok).toBe(true);
    const body = (await created.json()) as { root: string; name: string; id: string };
    expect(body.name).toBe('fresh');
    expect(body.id).toBeTruthy();

    // 切换过去 —— 可用，且内容接口恢复正常
    const switched = await fetch(`${base}/api/workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root: body.root }),
    });
    expect(switched.ok).toBe(true);

    const cur = (await (await fetch(`${base}/api/workspace`)).json()) as { root: string };
    expect(cur.root).toBe(body.root);
  });
});
