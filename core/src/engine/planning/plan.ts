import type {
  CodeUnit,
  Domain,
  DomainIndex,
  DomainMember,
  DomainStatus,
  Facts,
  ModuleBinding,
  ModuleFact,
  ModuleSemanticsPatch,
} from '../../model/index.js';

export interface PlanModule {
  id: string;
  name?: string;
  summary?: string;
  purpose?: string;
  status?: DomainStatus;
  next?: string;
  owner?: string;
  notes?: string;
  paths?: string[];
  tables?: string[];
  members: DomainMember[];
  rationale?: string;
  evidence?: string[];
  dependsOn?: string[];
  updatedAt?: string;
  confirmedBy?: 'agent' | 'human';
  confirmedAt?: string;
}

export interface PlanFile {
  version: 1;
  updatedAt?: string;
  modules: PlanModule[];
  proposals?: PlanModule[];
  bindings?: ModuleBinding[];
}

export function domainToPlanModule(d: Domain): PlanModule {
  return {
    id: d.id,
    name: d.name,
    summary: d.summary,
    purpose: d.purpose,
    status: d.status,
    members: d.members ?? [],
    tables: d.tables,
    rationale: d.rationale,
    evidence: d.evidence,
    updatedAt: d.updatedAt,
    confirmedBy: d.confirmedBy,
    confirmedAt: d.confirmedAt,
  };
}

export function planModuleToDomain(m: PlanModule): Domain {
  return {
    id: m.id,
    name: m.name,
    summary: m.summary,
    purpose: m.purpose,
    status: m.status ?? 'confirmed',
    members: m.members ?? [],
    tables: m.tables,
    rationale: m.rationale,
    evidence: m.evidence,
    updatedAt: m.updatedAt,
    confirmedBy: m.confirmedBy,
    confirmedAt: m.confirmedAt,
  };
}

/** 将旧版 domains.json + facts.modules 语义字段迁移为统一的 PlanFile。 */
export function migrateLegacyToPlan(
  domains: DomainIndex | undefined,
  facts: Facts | undefined,
): PlanFile {
  const byId = new Map<string, PlanModule>();

  for (const d of domains?.domains ?? []) {
    byId.set(d.id, domainToPlanModule(d));
  }

  for (const mf of facts?.modules ?? []) {
    const existing = byId.get(mf.id);
    const hasSemantics = Boolean(
      mf.name || mf.summary || mf.purpose || mf.status || mf.next || mf.owner || mf.notes,
    );
    if (!existing && !hasSemantics) continue;
    const members: DomainMember[] = existing?.members?.length
      ? existing.members
      : (mf.codeUnits ?? []).map((u) => ({
          unitId: u.id,
          file: u.file,
          belong: 'primary' as const,
        }));
    byId.set(mf.id, {
      ...(existing ?? { id: mf.id, members }),
      name: existing?.name ?? mf.name,
      summary: existing?.summary ?? mf.summary,
      purpose: existing?.purpose ?? mf.purpose,
      next: existing?.next ?? mf.next,
      owner: existing?.owner ?? mf.owner,
      notes: existing?.notes ?? mf.notes,
      paths: existing?.paths ?? mf.paths,
      tables: existing?.tables ?? mf.tables?.map((t) => t.key),
      dependsOn: existing?.dependsOn ?? mf.dependsOn,
      members,
    });
  }

  const proposals = domains?.proposals?.map(domainToPlanModule);

  return {
    version: 1,
    updatedAt: domains?.updatedAt ?? new Date().toISOString(),
    modules: [...byId.values()],
    ...(proposals?.length ? { proposals } : {}),
    ...(facts?.bindings?.length ? { bindings: [...facts.bindings] } : {}),
  };
}

/** 将 PlanFile 投影为兼容旧版 DomainIndex 的视图。 */
export function planToDomainIndex(plan: PlanFile): DomainIndex {
  return {
    version: 1,
    updatedAt: plan.updatedAt,
    domains: plan.modules.map(planModuleToDomain),
    proposals: plan.proposals?.map(planModuleToDomain),
  };
}

/** 将 PlanFile 中的模块语义投影回只读的 facts.modules（保持下游读兼容）。 */
export function projectPlanToModules(
  plan: PlanFile,
  factsModules: readonly ModuleFact[],
  factsUnits: readonly CodeUnit[] = [],
): ModuleFact[] {
  const byId = new Map<string, ModuleFact>();
  for (const m of factsModules) {
    byId.set(m.id, { ...m });
  }
  const unitById = new Map(factsUnits.map((u) => [u.id, u]));

  for (const pm of plan.modules) {
    const existing = byId.get(pm.id);
    const mergedUnits = existing?.codeUnits ? [...existing.codeUnits] : [];
    const seenIds = new Set(mergedUnits.map((u) => u.id));
    for (const member of pm.members ?? []) {
      if (!seenIds.has(member.unitId)) {
        const u = unitById.get(member.unitId);
        if (u) {
          mergedUnits.push(u);
          seenIds.add(member.unitId);
        }
      }
    }

    byId.set(pm.id, {
      ...(existing ?? { id: pm.id }),
      id: pm.id,
      ...(pm.name !== undefined ? { name: pm.name } : {}),
      ...(pm.summary !== undefined ? { summary: pm.summary } : {}),
      ...(pm.purpose !== undefined ? { purpose: pm.purpose } : {}),
      ...(pm.next !== undefined ? { next: pm.next } : {}),
      ...(pm.owner !== undefined ? { owner: pm.owner } : {}),
      ...(pm.notes !== undefined ? { notes: pm.notes } : {}),
      ...(pm.paths !== undefined ? { paths: pm.paths } : {}),
      ...(pm.dependsOn !== undefined ? { dependsOn: pm.dependsOn } : {}),
      ...(mergedUnits.length ? { codeUnits: mergedUnits } : {}),
    });
  }

  return [...byId.values()];
}

export function applySemanticsPatchToPlanModule(
  mod: PlanModule,
  patch: ModuleSemanticsPatch,
): PlanModule {
  return {
    ...mod,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
    ...(patch.purpose !== undefined ? { purpose: patch.purpose } : {}),
    ...(patch.status !== undefined ? { status: patch.status as DomainStatus } : {}),
    ...(patch.next !== undefined ? { next: patch.next } : {}),
    ...(patch.owner !== undefined ? { owner: patch.owner } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
    updatedAt: new Date().toISOString(),
  };
}
