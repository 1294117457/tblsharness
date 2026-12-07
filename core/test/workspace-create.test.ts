import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createCodial } from '../src/kernel/codial.js';

/**
 * ★ 新建默认工作区 —— 一步到位。
 *
 *   交互契约（Web 端依赖）：
 *     点「+」→ 目录建出来 + codial/ 骨架就位 + 注册进全局注册表，
 *     然后前端拿到 { root, name } 进入行内改名。
 */
describe('createWorkspace —— 新建默认工作区', () => {
  let home: string;
  let base: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'codial-home-'));
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'codial-ws-'));
    process.env.CODIAL_HOME = home;
  });

  afterEach(async () => {
    delete process.env.CODIAL_HOME;
    await fs.rm(home, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(base, { recursive: true, force: true }).catch(() => undefined);
  });

  it('建出目录 + codial/ 骨架 + 注册进注册表', async () => {
    const codial = createCodial(base);
    const result = await codial.createWorkspace(base, 'demo');

    expect(result.name).toBe('demo');
    expect(result.root).toBe(path.join(path.resolve(base), 'demo'));

    // 目录存在
    const stat = await fs.stat(result.root);
    expect(stat.isDirectory()).toBe(true);

    // codial/ 骨架就位
    const files = await fs.readdir(path.join(result.root, 'codial'));
    expect(files).toContain('workspace.json');
    expect(files).toContain('facts.json');

    // workspace.json 里的名字对得上
    const cfg = JSON.parse(
      await fs.readFile(path.join(result.root, 'codial', 'workspace.json'), 'utf8'),
    ) as { name: string };
    expect(cfg.name).toBe('demo');

    // 注册表里有它
    const index = await codial.listRegisteredWorkspaces();
    const record = index.workspaces.find((w) => path.resolve(w.path) === path.resolve(result.root));
    expect(record).toBeDefined();
    expect(record!.name).toBe('demo');
  });

  it('同名不覆盖，自动加序号', async () => {
    const codial = createCodial(base);
    const first = await codial.createWorkspace(base, 'demo');
    const second = await codial.createWorkspace(base, 'demo');

    expect(first.root).not.toBe(second.root);
    expect(second.name).toBe('demo-2');

    // 第一个目录的内容没被动过
    const cfg = JSON.parse(
      await fs.readFile(path.join(first.root, 'codial', 'workspace.json'), 'utf8'),
    ) as { name: string };
    expect(cfg.name).toBe('demo');
  });

  it('父目录不存在时也会被创建', async () => {
    const codial = createCodial(base);
    const deep = path.join(base, 'a', 'b', 'c');
    const result = await codial.createWorkspace(deep, 'ws');
    const stat = await fs.stat(result.root);
    expect(stat.isDirectory()).toBe(true);
  });

  it('改名后注册表与 workspace.json 同步', async () => {
    const codial = createCodial(base);
    const created = await codial.createWorkspace(base, 'demo');
    const index = await codial.listRegisteredWorkspaces();
    const record = index.workspaces.find((w) => path.resolve(w.path) === path.resolve(created.root));
    expect(record).toBeDefined();

    await codial.renameWorkspace(record!.id, '改名了');

    const after = await codial.listRegisteredWorkspaces();
    const renamed = after.workspaces.find((w) => w.id === record!.id);
    expect(renamed!.name).toBe('改名了');
  });
});
