import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { WorkspaceConfig } from '../model/index.js';
import {
  addProject,
  defaultWorkspace,
  listProjects,
  readWorkspace,
  removeProject,
  validateWorkspace,
  writeWorkspace,
} from '../kernel/store/config.js';
import { FACTS_VERSION, FactsStore, ensureCodialDirs } from '../kernel/store/factsStore.js';
import { resolvePaths } from '../kernel/store/paths.js';
import {
  readWorkspaceIndex,
  registerWorkspace,
  reorderWorkspaces,
  touchWorkspace,
  unregisterWorkspace,
  updateWorkspace,
  type WorkspaceIndex,
} from '../kernel/store/workspaceRegistry.js';
import type { ServiceContext } from './types.js';

export class WorkspaceService {
  constructor(private readonly ctx: ServiceContext) {}

  async listRegisteredWorkspaces(): Promise<WorkspaceIndex> {
    return readWorkspaceIndex(this.ctx.paths.workspaceIndexFile);
  }

  async registerWorkspace(root: string, name?: string): Promise<WorkspaceIndex> {
    const index = await registerWorkspace(this.ctx.paths.workspaceIndexFile, root, name);
    await touchWorkspace(this.ctx.paths.workspaceIndexFile, root);
    return index;
  }

  async renameWorkspace(id: string, name: string): Promise<WorkspaceIndex> {
    return updateWorkspace(this.ctx.paths.workspaceIndexFile, id, { name });
  }

  async createWorkspace(
    baseDir: string,
    name = 'workspace',
  ): Promise<{ root: string; name: string; id: string; index: WorkspaceIndex }> {
    const parent = path.resolve(baseDir);
    await fs.mkdir(parent, { recursive: true });

    let candidate = name;
    let n = 2;
    for (;;) {
      const target = path.join(parent, candidate);
      const exists = await fs
        .stat(target)
        .then(() => true)
        .catch(() => false);
      if (!exists) break;
      candidate = `${name}-${n++}`;
    }
    const root = path.join(parent, candidate);
    await fs.mkdir(root, { recursive: true });

    const paths = resolvePaths(root);
    await ensureCodialDirs(root);
    await writeWorkspace(paths.workspaceFile, defaultWorkspace(candidate));
    const factsStore = new FactsStore(root);
    await factsStore.write({
      version: FACTS_VERSION,
      generatedAt: new Date().toISOString(),
      project: { name: candidate },
      modules: [],
      bindings: [],
      units: [],
      tables: [],
    });

    const index = await registerWorkspace(paths.workspaceIndexFile, root, candidate);
    await touchWorkspace(paths.workspaceIndexFile, root);
    const record = index.workspaces.find((w) => path.resolve(w.path) === path.resolve(root));
    return { root, name: candidate, id: record?.id ?? candidate, index };
  }

  async unregisterWorkspace(idOrPath: string): Promise<WorkspaceIndex> {
    return unregisterWorkspace(this.ctx.paths.workspaceIndexFile, idOrPath);
  }

  async reorderWorkspaces(ids: string[]): Promise<WorkspaceIndex> {
    return reorderWorkspaces(this.ctx.paths.workspaceIndexFile, ids);
  }

  async touchWorkspace(): Promise<void> {
    await touchWorkspace(this.ctx.paths.workspaceIndexFile, this.ctx.root);
  }

  async workspace(): Promise<WorkspaceConfig> {
    return this.ctx.getWorkspace();
  }

  async writeWorkspace(config: WorkspaceConfig): Promise<void> {
    const problems = validateWorkspace(config);
    if (problems.length) throw new Error(`workspace.json 不合法：\n  - ${problems.join('\n  - ')}`);
    await writeWorkspace(this.ctx.paths.workspaceFile, config);
    this.ctx.setWorkspaceCache(config);
  }

  async listWorkspaceProjects(): Promise<
    { id: string; name?: string; path: string; absolutePath: string; exists: boolean; stacks?: string[] }[]
  > {
    return listProjects(this.ctx.root, this.ctx.paths.workspaceFile);
  }

  async addProject(input: {
    id?: string;
    name?: string;
    path: string;
    stacks?: string[];
  }): Promise<WorkspaceConfig> {
    const cfg = await addProject(this.ctx.root, this.ctx.paths.workspaceFile, {
      id: input.id,
      name: input.name,
      path: input.path,
      stacks: input.stacks,
    });
    this.ctx.setWorkspaceCache(cfg);
    return cfg;
  }

  async removeProject(id: string): Promise<WorkspaceConfig> {
    const cfg = await removeProject(this.ctx.paths.workspaceFile, id);
    this.ctx.setWorkspaceCache(cfg);
    return cfg;
  }

  async listDirectories(cwd?: string): Promise<{
    cwd: string;
    parent?: string;
    roots?: string[];
    entries: { name: string; path: string; hasChildren: boolean }[];
  }> {
    const raw = cwd?.trim();
    const expanded = !raw
      ? this.ctx.root
      : raw === '~'
        ? os.homedir()
        : raw.startsWith('~/') || raw.startsWith('~\\')
          ? path.join(os.homedir(), raw.slice(2))
          : raw;
    const base = path.resolve(expanded);
    const stat = await fs.stat(base).catch(() => null);
    if (!stat?.isDirectory()) throw new Error(`目录不存在：${base}`);

    const roots = await listFilesystemRoots();
    const items = await fs.readdir(base, { withFileTypes: true });
    const entries: { name: string; path: string; hasChildren: boolean }[] = [];
    for (const item of items) {
      if (!item.isDirectory()) continue;
      if (item.name.startsWith('.') || item.name === 'node_modules' || item.name === 'target') continue;
      const full = path.join(base, item.name);
      const hasChildren = await fs
        .readdir(full, { withFileTypes: true })
        .then((children) => children.some((c) => c.isDirectory() && !c.name.startsWith('.')))
        .catch(() => false);
      entries.push({ name: item.name, path: full, hasChildren });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return {
      cwd: base,
      parent: path.dirname(base) === base ? undefined : path.dirname(base),
      roots,
      entries,
    };
  }

  async init(): Promise<{ created: string[] }> {
    await ensureCodialDirs(this.ctx.root);
    const created: string[] = [];
    const workspaceExists = await fs
      .access(this.ctx.paths.workspaceFile)
      .then(() => true)
      .catch(() => false);
    if (!workspaceExists) {
      await this.writeWorkspace(defaultWorkspace(this.ctx.root.split(/[\\/]/).pop() ?? 'workspace'));
      created.push('codial/workspace.json');
    }
    const factsExists = await fs
      .access(this.ctx.paths.factsFile)
      .then(() => true)
      .catch(() => false);
    if (!factsExists) {
      const config = await readWorkspace(this.ctx.paths.workspaceFile);
      await this.ctx.factsStore.write({
        version: FACTS_VERSION,
        generatedAt: new Date().toISOString(),
        project: { name: config.name },
        modules: [],
        bindings: [],
        units: [],
        tables: [],
      });
      created.push('codial/facts.json');
    }
    return { created };
  }
}

async function listFilesystemRoots(): Promise<string[]> {
  if (process.platform !== 'win32') return ['/'];
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const checks = await Promise.all(
    letters.map(async (letter) => {
      const root = `${letter}:\\`;
      const ok = await fs
        .stat(root)
        .then((s) => s.isDirectory())
        .catch(() => false);
      return ok ? root : null;
    }),
  );
  return checks.filter((r): r is string => Boolean(r));
}
