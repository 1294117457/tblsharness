import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCodial } from '../src/kernel/codial.js';
import { buildProjectTree } from '../src/engine/views/projectTree.js';
import type { CodeUnit } from '../src/model/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('P6 shared projectTree engine view', () => {
  it('groups units into the 6 canonical categories without any browser/node dependencies', () => {
    const units: CodeUnit[] = [
      {
        id: 'app:com.demo.UserController',
        projectId: 'app',
        stack: 'java',
        file: 'src/main/java/com/demo/UserController.java',
        kind: 'controller',
        fqn: 'com.demo.UserController',
        role: { category: 'component', layer: 'entry', roleSource: 'fact' },
        routes: [{ method: 'GET', path: '/api/users', handler: 'list' }],
        methods: [{ name: 'list', params: [], returns: 'List' }],
      },
      {
        id: 'app:com.demo.UserService',
        projectId: 'app',
        stack: 'java',
        file: 'src/main/java/com/demo/UserService.java',
        kind: 'service',
        fqn: 'com.demo.UserService',
        role: { category: 'component', layer: 'function', roleSource: 'fact' },
        methods: [{ name: 'list', params: [], returns: 'List' }],
      },
      {
        id: 'app:com.demo.UserPO',
        projectId: 'app',
        stack: 'java',
        file: 'src/main/java/com/demo/UserPO.java',
        kind: 'entity',
        fqn: 'com.demo.UserPO',
        role: { category: 'data', roleSource: 'fact' },
      },
      {
        id: 'app:com.demo.Mystery',
        projectId: 'app',
        stack: 'java',
        file: 'src/main/java/com/demo/Mystery.java',
        kind: 'support',
        fqn: 'com.demo.Mystery',
        role: { category: 'unclassified', roleSource: 'guess' },
      },
    ];

    const tree = buildProjectTree({ projectId: 'app', units, entries: [], tables: [] });
    const byId = new Map(tree.categories.map((c) => [c.category, c]));
    expect(byId.get('entry')?.count).toBe(1);
    expect(byId.get('function')?.count).toBe(1);
    expect(byId.get('data')?.count).toBe(1);
    expect(byId.get('unclassified')?.count).toBe(1);
  });

  it('serves viewTree() from Codial service layer after workspace scan', async () => {
    const ws = await makeTempDir('codial-p6-tree-');
    const proj = path.join(ws, 'app');
    await fs.mkdir(path.join(proj, 'src', 'main', 'java', 'com', 'demo'), { recursive: true });
    await fs.writeFile(
      path.join(proj, 'src', 'main', 'java', 'com', 'demo', 'HelloController.java'),
      'package com.demo;\nimport org.springframework.web.bind.annotation.*;\n@RestController\npublic class HelloController {\n  @GetMapping("/hello")\n  public String hello() { return "hi"; }\n}\n',
    );

    const codial = createCodial(ws);
    await codial.addProject({ id: 'app', path: proj, stack: 'java' });
    await codial.scan();

    const tree = await codial.viewTree('app');
    const entryCat = tree.categories.find((c) => c.category === 'entry');
    expect(entryCat?.count).toBeGreaterThanOrEqual(1);
  });
});
