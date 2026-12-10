import fs from 'node:fs/promises';
import type { Drift, Graph } from '../model/index.js';
import {
  buildContext,
  buildGraph,
  buildProjectTree,
  buildRelations,
  buildUnitDetail,
  renderViews,
  runDriftRules,
  type DetailFlags,
  type ProjectTree,
  type RelationDensity,
  type RelationDetail,
  type RelationScope,
  type RelationView,
  type UnitDetail,
} from '../engine/views/index.js';
import type { CheckOptions, ContextOptions, ServiceContext } from './types.js';
import type { WorkspaceService } from './workspaceService.js';
import type { DatabaseService } from './databaseService.js';

export class ViewService {
  constructor(
    private readonly ctx: ServiceContext,
    private readonly workspaces: WorkspaceService,
    private readonly databases: DatabaseService,
  ) {}

  async graph(): Promise<Graph> {
    const facts = await this.ctx.factsStore.read();
    return buildGraph(facts);
  }

  async tree(projectId = ''): Promise<ProjectTree> {
    const facts = await this.ctx.factsStore.read();
    const links = await this.ctx.linkStore.read();
    const units = projectId
      ? (facts.units ?? []).filter((u) => u.projectId === projectId)
      : (facts.units ?? []);
    const entries = projectId
      ? (facts.entries ?? []).filter((e) => e.projectId === projectId)
      : (facts.entries ?? []);
    return buildProjectTree({
      projectId,
      units,
      entries,
      tables: facts.tables ?? [],
      links,
    });
  }

  async context(moduleId: string, options: ContextOptions = {}): Promise<unknown> {
    const facts = await this.ctx.factsStore.read();
    const pkg = buildContext(facts, moduleId, options);
    if (options.includeRequirements !== false) {
      pkg.requirements = await this.ctx.requirementStore.toRefs({ module: moduleId });
    }
    return pkg;
  }

  async unitDetail(unitId: string): Promise<UnitDetail | null> {
    const facts = await this.ctx.factsStore.read();
    const links = await this.ctx.linkStore.read();
    const cfg = await this.ctx.getWorkspace();
    const tables = await this.databases.collectTables(cfg);
    return buildUnitDetail(unitId, {
      units: facts.units ?? [],
      links,
      tables,
    });
  }

  async relations(
    centerId: string,
    density: RelationDensity = 'standard',
    showInjected = false,
    detail?: RelationDetail,
    flags?: DetailFlags,
    scope?: RelationScope,
  ): Promise<RelationView | null> {
    const facts = await this.ctx.factsStore.read();
    const links = await this.ctx.linkStore.read();
    const cfg = await this.ctx.getWorkspace();
    const tables = await this.databases.collectTables(cfg);
    return buildRelations(centerId, {
      units: facts.units ?? [],
      links,
      entries: facts.entries ?? [],
      chains: facts.chains ?? [],
      methodEdges: facts.methodEdges ?? [],
      tables,
      density,
      showInjected,
      detail,
      flags,
      scope,
    });
  }

  async project(): Promise<{ path: string; bytes: number }[]> {
    const facts = await this.ctx.factsStore.read();
    const files = renderViews(facts);
    const written: { path: string; bytes: number }[] = [];
    for (const file of files) {
      const abs = `${this.ctx.paths.viewsDir}/${file.path}`;
      await fs.mkdir(abs.slice(0, abs.lastIndexOf('/')), { recursive: true });
      await fs.writeFile(abs, file.content, 'utf8');
      written.push({ path: file.path, bytes: Buffer.byteLength(file.content, 'utf8') });
    }
    return written;
  }

  async check(options: CheckOptions = {}): Promise<Drift[]> {
    const facts = await this.ctx.factsStore.read();
    const config = await this.ctx.getWorkspace();
    const drifts = runDriftRules(facts, config as never, options);
    for (const p of await this.workspaces.listWorkspaceProjects()) {
      if (!p.exists) {
        drifts.push({
          rule: 'project.missing',
          severity: 'error',
          detail: `工程 ${p.id} 的路径不存在：${p.absolutePath}`,
          subject: p.id,
          hint: '更新 workspace.json 里的 projects[].path',
        });
      }
    }
    return drifts;
  }
}
