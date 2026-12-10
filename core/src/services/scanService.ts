import type { CodeUnit, Facts, Link, ModuleBinding, ModuleFact } from '../model/index.js';
import { scanWorkspace } from '../kernel/scan/index.js';
import { buildLinks } from '../engine/graph/index.js';
import { applyLinkPatches } from '../kernel/taxonomy/chainOverlay.js';
import { projectPlanToModules } from '../engine/planning/index.js';
import { listProfiles, type ProfileMeta } from '../kernel/taxonomy/profiles/index.js';
import type { ScanOptions, SearchHit, ServiceContext, StatusSummary } from './types.js';
import type { WorkspaceService } from './workspaceService.js';
import type { DatabaseService } from './databaseService.js';

export class ScanService {
  constructor(
    private readonly ctx: ServiceContext,
    private readonly workspaces: WorkspaceService,
    private readonly databases: DatabaseService,
  ) {}

  async getProfiles(): Promise<{
    available: ProfileMeta[];
    active: { genericOnly?: boolean; enabled?: Record<string, boolean> };
  }> {
    const config = await this.ctx.getWorkspace();
    return {
      available: listProfiles(),
      active: config.profiles ?? {},
    };
  }

  async saveProfiles(profiles: {
    genericOnly?: boolean;
    enabled?: Record<string, boolean>;
  }): Promise<{ genericOnly?: boolean; enabled?: Record<string, boolean> }> {
    const config = await this.ctx.getWorkspace();
    const next = {
      ...config,
      profiles: {
        ...(profiles.genericOnly !== undefined ? { genericOnly: profiles.genericOnly } : {}),
        ...(profiles.enabled ? { enabled: profiles.enabled } : {}),
      },
    };
    await this.workspaces.writeWorkspace(next);
    return next.profiles ?? {};
  }

  async scan(options: ScanOptions = {}): Promise<Facts> {
    const config = await this.ctx.getWorkspace();
    const previous = (await this.ctx.factsStore.readTolerant()) ?? undefined;
    const overrides = await this.ctx.overrideStore.read();
    const chainPatches = await this.ctx.chainOverrideStore.read();
    const facts = await scanWorkspace(this.ctx.root, config, {
      ...options,
      previous,
      overrides,
      chainPatches,
    });
    facts.tables = await this.databases.collectTables(config);

    const plan = await this.ctx.planStore.readOrMigrate(this.ctx.domainStore, this.ctx.factsStore);
    if (plan.bindings?.length) {
      facts.bindings = plan.bindings;
    }
    if (plan.modules.length) {
      facts.modules = projectPlanToModules(plan, facts.modules, facts.units ?? []);
    }

    await this.ctx.factsStore.write(facts);

    const rawLinks = buildLinks(facts.units ?? [], {
      dbIds: (config.databases ?? []).map((d) => d.id),
    });
    const links = chainPatches.length
      ? applyLinkPatches(rawLinks, facts.units ?? [], chainPatches)
      : rawLinks;
    await this.ctx.linkStore.write(links);
    return facts;
  }

  async facts(): Promise<Facts> {
    return this.ctx.factsStore.read();
  }

  async links(filter?: { kind?: Link['kind'] }): Promise<Link[]> {
    const all = await this.ctx.linkStore.read();
    return filter?.kind ? all.filter((l) => l.kind === filter.kind) : all;
  }

  async linksOf(unitId: string): Promise<Link[]> {
    return this.ctx.linkStore.linksOf(unitId);
  }

  async listModules(): Promise<ModuleFact[]> {
    return this.ctx.factsStore.listModules();
  }

  async listUnits(filter?: { projectId?: string; moduleId?: string }): Promise<CodeUnit[]> {
    const facts = await this.ctx.factsStore.read();
    return (facts.units ?? []).filter(
      (u) =>
        (!filter?.projectId || u.projectId === filter.projectId) &&
        (!filter?.moduleId ||
          u.moduleId === filter.moduleId ||
          (u.moduleCandidates ?? []).some((c) => c.module === filter.moduleId)),
    );
  }

  async listBindings(): Promise<ModuleBinding[]> {
    return (await this.ctx.factsStore.read()).bindings ?? [];
  }

  async status(): Promise<StatusSummary> {
    const facts = await this.ctx.factsStore.read();
    const projects = await this.workspaces.listWorkspaceProjects();
    const requirements = await this.ctx.requirementStore.list();
    const projectStats = new Map((facts.projects ?? []).map((p) => [p.id, p]));

    return {
      project: facts.project.name,
      projects: projects.map((p) => {
        const stat = projectStats.get(p.id);
        return {
          id: p.id,
          name: p.name,
          path: p.path,
          exists: p.exists,
          unitCount: stat?.unitCount ?? 0,
          routeCount: stat?.routeCount ?? 0,
          tableCount: stat?.tableCount ?? 0,
          errors: stat?.errors,
        };
      }),
      modules: facts.modules.map((m) => ({
        id: m.id,
        name: m.name,
        status: m.status,
        next: m.next,
        owner: m.owner,
        summary: m.summary,
        tableCount: m.tables?.length ?? 0,
        routeCount: m.routes?.length ?? 0,
        unitCount: m.codeUnits?.length ?? 0,
      })),
      totals: {
        projects: projects.length,
        modules: facts.modules.length,
        tables: facts.tables?.length ?? 0,
        routes: facts.modules.reduce((n, m) => n + (m.routes?.length ?? 0), 0),
        units: facts.units?.length ?? 0,
        requirements: requirements.length,
        openRequirements: requirements.filter((r) => r.status !== 'done' && r.status !== 'dropped').length,
      },
    };
  }

  async search(query: string): Promise<SearchHit[]> {
    const facts = await this.ctx.factsStore.read();
    const q = query.toLowerCase();
    const hits: SearchHit[] = [];
    for (const p of await this.workspaces.listWorkspaceProjects()) {
      if (p.id.toLowerCase().includes(q) || p.name?.toLowerCase().includes(q)) {
        hits.push({ kind: 'project', id: p.id, title: p.name ?? p.id, path: p.path });
      }
    }
    for (const m of facts.modules) {
      if (
        m.id.toLowerCase().includes(q) ||
        m.name?.toLowerCase().includes(q) ||
        m.summary?.toLowerCase().includes(q)
      ) {
        hits.push({ kind: 'module', id: m.id, title: m.name ?? m.id, excerpt: m.summary });
      }
    }
    for (const u of facts.units ?? []) {
      if (u.fqn.toLowerCase().includes(q)) {
        hits.push({ kind: 'code', id: u.id, title: u.fqn, path: u.file });
      }
    }
    for (const t of facts.tables ?? []) {
      if (t.key.toLowerCase().includes(q)) {
        hits.push({ kind: 'table', id: t.key, title: t.key, excerpt: t.comment });
      }
    }
    for (const r of await this.ctx.requirementStore.list()) {
      if (
        r.id.toLowerCase().includes(q) ||
        r.title?.toLowerCase().includes(q) ||
        r.excerpt?.toLowerCase().includes(q)
      ) {
        hits.push({
          kind: 'requirement',
          id: r.id,
          title: r.title ?? r.id,
          path: r.path,
          excerpt: r.excerpt,
        });
      }
    }
    return hits;
  }
}
