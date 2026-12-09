import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { addProject, listProjects, removeProject } from '../src/kernel/store/config.js';
import { defaultWorkspace, writeWorkspace } from '../src/kernel/store/config.js';

/**
 * ★ 回归测试：添加工程时不传 id 也能成功。
 *
 *   踩过的坑：
 *   Web 端「选个目录加进来」只传 path，不传 id。
 *   而 addProject 原来把 id 当必填 —— 空串一路传到 writeWorkspace，
 *   校验直接炸：「workspace.json 不合法：- projects[0].id 必填」。
 *
 *   id 本来就是内部标识，不该让调用方操心 —— 应该从目录名推导。
 */
describe('addProject —— id 自动推导', () => {
  let root: string;
  let wsRoot: string;
  let file: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'codial-proj-'));
    wsRoot = path.join(root, 'ws');
    await fs.mkdir(wsRoot, { recursive: true });
    file = path.join(wsRoot, 'codial', 'workspace.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeWorkspace(file, defaultWorkspace('test'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  it('不传 id 时从目录名推导', async () => {
    const dir = path.join(root, 'backend');
    await fs.mkdir(dir, { recursive: true });

    const cfg = await addProject(wsRoot, file, { path: dir });

    expect(cfg.projects).toHaveLength(1);
    expect(cfg.projects[0]!.id).toBe('backend');
    expect(cfg.projects[0]!.name).toBe('backend');
    expect(cfg.projects[0]!.path).toBe('../backend');
  });

  it('中文目录名也能推导出合法 id', async () => {
    const dir = path.join(root, '后端服务');
    await fs.mkdir(dir, { recursive: true });

    const cfg = await addProject(wsRoot, file, { path: dir });
    expect(cfg.projects[0]!.id).toBe('后端服务');
  });

  it('目录名带特殊字符时清洗成 slug', async () => {
    const dir = path.join(root, 'my project (v2)');
    await fs.mkdir(dir, { recursive: true });

    const cfg = await addProject(wsRoot, file, { path: dir });
    expect(cfg.projects[0]!.id).toBe('my-project-v2');
  });

  it('同名目录自动加序号，不覆盖已有工程', async () => {
    const a = path.join(root, 'a', 'svc');
    const b = path.join(root, 'b', 'svc');
    await fs.mkdir(a, { recursive: true });
    await fs.mkdir(b, { recursive: true });

    const first = await addProject(wsRoot, file, { path: a });
    expect(first.projects[0]!.id).toBe('svc');

    const second = await addProject(wsRoot, file, { path: b });
    expect(second.projects).toHaveLength(2);
    expect(second.projects[1]!.id).toBe('svc-2');
  });

  it('显式传 id 时优先用传入的', async () => {
    const dir = path.join(root, 'backend');
    await fs.mkdir(dir, { recursive: true });

    const cfg = await addProject(wsRoot, file, { id: 'my-custom-id', path: dir });
    expect(cfg.projects[0]!.id).toBe('my-custom-id');
  });

  it('写入的 workspace.json 通过校验（能再读回来）', async () => {
    const dir = path.join(root, 'backend');
    await fs.mkdir(dir, { recursive: true });

    await addProject(wsRoot, file, { path: dir });

    // readWorkspace 内部会做校验 —— 读不回来就说明写坏了
    const projects = await listProjects(wsRoot, file);
    expect(projects).toHaveLength(1);
    expect(projects[0]!.id).toBe('backend');
    expect(projects[0]!.exists).toBe(true);
  });

  it('id 推导后 removeProject 能正常移除', async () => {
    const dir = path.join(root, 'backend');
    await fs.mkdir(dir, { recursive: true });

    const cfg = await addProject(wsRoot, file, { path: dir });
    const id = cfg.projects[0]!.id;

    const after = await removeProject(file, id);
    expect(after.projects).toHaveLength(0);
  });

  it('添加工作区根目录自身时存为 "." 且可正常列出', async () => {
    const cfg = await addProject(wsRoot, file, { path: wsRoot });
    expect(cfg.projects[0]!.path).toBe('.');

    const projects = await listProjects(wsRoot, file);
    expect(projects[0]!.path).toBe('.');
    expect(projects[0]!.absolutePath).toBe(path.resolve(wsRoot));
    expect(projects[0]!.exists).toBe(true);
  });

  it('空路径会明确报错拒绝', async () => {
    await expect(addProject(wsRoot, file, { path: '   ' })).rejects.toThrow('工程目录路径不能为空');
  });
});
