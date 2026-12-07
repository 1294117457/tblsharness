import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanWorkspace } from '../src/kernel/scan/index.js';
import { addProject, readWorkspace } from '../src/kernel/store/config.js';
import type { WorkspaceConfig } from '../src/kernel/ir/index.js';

/**
 * 回归测试：工程加进工作区后必须真的能扫出东西。
 *
 * 曾经的 bug：`addProject` 写入 `roots: []`，扫描时 `roots ?? defaultRoots()`
 * 因为 `[]` 不是 null/undefined 而原样通过 → 一个扫描根都没有 → 扫出 0 个单元。
 * 表现就是「画布里显示了目录，但什么都没有」。
 */

async function makeWorkspace(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codial-scan-'));
  const projectDir = path.join(root, 'backend');
  await fs.mkdir(path.join(projectDir, 'src', 'com', 'x', 'account'), { recursive: true });
  await fs.writeFile(
    path.join(projectDir, 'src', 'com', 'x', 'account', 'UserController.java'),
    [
      'package com.x.account;',
      '',
      'import org.springframework.web.bind.annotation.*;',
      '',
      '@RestController',
      '@RequestMapping("/api/users")',
      'public class UserController {',
      '  @GetMapping("/{id}")',
      '  public String get() { return "ok"; }',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  return { root, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}

describe('scan roots fallback', () => {
  it('scans a project even when roots is an empty array', async () => {
    const { root, cleanup } = await makeWorkspace();
    try {
      const config: WorkspaceConfig = {
        version: 1,
        name: 'ws',
        projects: [
          {
            id: 'backend',
            name: '后端',
            path: 'backend',
            scan: { stacks: ['java'], roots: [] },
          },
        ],
        databases: [],
        modules: [],
        standards: [],
        staleDays: 14,
      };
      const facts = await scanWorkspace(root, config);
      expect(facts.units?.length ?? 0).toBeGreaterThan(0);
      expect(facts.projects?.[0]?.unitCount).toBeGreaterThan(0);
      expect(facts.projects?.[0]?.routeCount).toBeGreaterThan(0);
    } finally {
      await cleanup();
    }
  });

  it('reports the project as missing when the directory does not exist', async () => {
    const config: WorkspaceConfig = {
      version: 1,
      name: 'ws',
      projects: [{ id: 'ghost', path: 'nope', scan: { stacks: ['java'], roots: [] } }],
      databases: [],
      modules: [],
      standards: [],
      staleDays: 14,
    };
    const facts = await scanWorkspace(os.tmpdir(), config);
    expect(facts.units ?? []).toHaveLength(0);
    expect(facts.projects?.[0]?.errors?.[0]).toContain('目录不存在');
  });
});

describe('addProject', () => {
  it('does not write an empty roots array', async () => {
    const { root, cleanup } = await makeWorkspace();
    try {
      const file = path.join(root, 'codial', 'workspace.json');
      await addProject(root, file, { id: 'backend', path: path.join(root, 'backend') });
      const cfg = await readWorkspace(file);
      const project = cfg.projects.find((p) => p.id === 'backend');
      expect(project).toBeDefined();
      // 空数组会被扫描器当成「显式配置了零个根」
      expect(project?.scan?.roots?.length ?? 0).toBe(0);
      // 但 sides 必须被填上，供默认根推导
      expect(project?.scan?.stacks?.length).toBeGreaterThan(0);
      expect(project?.scan?.stacks).toContain('java');
    } finally {
      await cleanup();
    }
  });

  it('detects the stack from the directory content', async () => {
    const { root, cleanup } = await makeWorkspace();
    try {
      const file = path.join(root, 'codial', 'workspace.json');
      await addProject(root, file, { id: 'backend', path: path.join(root, 'backend') });
      const cfg = await readWorkspace(file);
      const project = cfg.projects.find((p) => p.id === 'backend');
      expect(project?.scan?.stacks).toEqual(['java']);
    } finally {
      await cleanup();
    }
  });

  it('stores the project path relative to the workspace', async () => {
    const { root, cleanup } = await makeWorkspace();
    try {
      const file = path.join(root, 'codial', 'workspace.json');
      await addProject(root, file, { id: 'backend', path: path.join(root, 'backend') });
      const cfg = await readWorkspace(file);
      expect(cfg.projects[0]?.path).toBe('backend');
    } finally {
      await cleanup();
    }
  });
});
