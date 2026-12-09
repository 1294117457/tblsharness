import fs from 'node:fs/promises';
import path from 'node:path';
import type { ModuleBinding, ModuleSemanticsPatch } from '../../model/index.js';
import {
  applySemanticsPatchToPlanModule,
  migrateLegacyToPlan,
  type PlanFile,
  type PlanModule,
} from '../../engine/planning/index.js';
import type { DomainStore } from './domainStore.js';
import type { FactsStore } from './factsStore.js';
import type { WorkspacePaths } from './paths.js';

/**
 * 统一规划真相存储 —— `codial/plan.json`。
 *
 * 合并旧版 `domains.json` 与 `facts.modules` 中的人为/Agent 语义字段与绑定关系，
 * `facts.modules` 降级为只读投影，扫描器刷新不会丢失规划真相。
 */
export class PlanStore {
  constructor(private readonly paths: WorkspacePaths) {}

  get file(): string {
    return this.paths.planFile;
  }

  async exists(): Promise<boolean> {
    try {
      await fs.access(this.file);
      return true;
    } catch {
      return false;
    }
  }

  async read(): Promise<PlanFile> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as PlanFile;
      if (parsed.version !== 1 || !Array.isArray(parsed.modules)) {
        return { version: 1, modules: [] };
      }
      return parsed;
    } catch {
      return { version: 1, modules: [] };
    }
  }

  async readOrMigrate(domainStore?: DomainStore, factsStore?: FactsStore): Promise<PlanFile> {
    if (await this.exists()) {
      return this.read();
    }

    const legacyDomains = domainStore ? await domainStore.readIndex() : undefined;
    const legacyFacts = factsStore ? ((await factsStore.readTolerant()) ?? undefined) : undefined;
    const hasLegacy =
      Boolean(legacyDomains?.domains.length || legacyDomains?.proposals?.length) ||
      Boolean(legacyFacts?.bindings?.length) ||
      Boolean(
        legacyFacts?.modules?.some(
          (m) => m.name || m.summary || m.purpose || m.status || m.next || m.owner || m.notes,
        ),
      );

    const plan = migrateLegacyToPlan(legacyDomains, legacyFacts);
    if (hasLegacy) {
      await this.write(plan);
    }
    return plan;
  }

  async write(plan: PlanFile): Promise<PlanFile> {
    const next: PlanFile = {
      ...plan,
      version: 1,
      updatedAt: new Date().toISOString(),
    };
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, this.file);
    return next;
  }

  async saveProposals(
    proposals: PlanModule[],
    domainStore?: DomainStore,
    factsStore?: FactsStore,
  ): Promise<PlanFile> {
    const plan = await this.readOrMigrate(domainStore, factsStore);
    const stamped = proposals.map((m) => ({
      ...m,
      status: 'proposed' as const,
      updatedAt: new Date().toISOString(),
    }));
    return this.write({ ...plan, proposals: stamped });
  }

  async applyProposals(
    confirmedBy: 'agent' | 'human' = 'agent',
    domainStore?: DomainStore,
    factsStore?: FactsStore,
  ): Promise<PlanFile> {
    const plan = await this.readOrMigrate(domainStore, factsStore);
    const proposals = plan.proposals ?? [];
    if (!proposals.length) return plan;

    const now = new Date().toISOString();
    const byId = new Map(plan.modules.map((m) => [m.id, m]));
    for (const p of proposals) {
      byId.set(p.id, {
        ...p,
        status: 'confirmed',
        confirmedBy,
        confirmedAt: now,
        updatedAt: now,
      });
    }

    return this.write({
      ...plan,
      modules: [...byId.values()],
      proposals: undefined,
    });
  }

  async updateModule(
    moduleId: string,
    patch: Partial<PlanModule>,
    domainStore?: DomainStore,
    factsStore?: FactsStore,
  ): Promise<PlanModule | undefined> {
    const plan = await this.readOrMigrate(domainStore, factsStore);
    const idx = plan.modules.findIndex((m) => m.id === moduleId);
    if (idx < 0) return undefined;
    const updated: PlanModule = {
      ...plan.modules[idx]!,
      ...patch,
      id: moduleId,
      updatedAt: new Date().toISOString(),
    };
    const modules = [...plan.modules];
    modules[idx] = updated;
    await this.write({ ...plan, modules });
    return updated;
  }

  async removeModule(
    moduleId: string,
    domainStore?: DomainStore,
    factsStore?: FactsStore,
  ): Promise<boolean> {
    const plan = await this.readOrMigrate(domainStore, factsStore);
    const next = plan.modules.filter((m) => m.id !== moduleId);
    if (next.length === plan.modules.length) return false;
    await this.write({ ...plan, modules: next });
    return true;
  }

  async updateSemantics(
    moduleId: string,
    patch: ModuleSemanticsPatch,
    domainStore?: DomainStore,
    factsStore?: FactsStore,
  ): Promise<PlanModule> {
    const plan = await this.readOrMigrate(domainStore, factsStore);
    const idx = plan.modules.findIndex((m) => m.id === moduleId);
    const base: PlanModule =
      idx >= 0 ? plan.modules[idx]! : { id: moduleId, members: [] };
    const updated = applySemanticsPatchToPlanModule(base, patch);
    const modules = [...plan.modules];
    if (idx >= 0) modules[idx] = updated;
    else modules.push(updated);
    await this.write({ ...plan, modules });
    return updated;
  }

  async addBinding(
    binding: ModuleBinding,
    domainStore?: DomainStore,
    factsStore?: FactsStore,
  ): Promise<PlanFile> {
    const plan = await this.readOrMigrate(domainStore, factsStore);
    const key = (b: ModuleBinding) =>
      `${b.moduleId}:${b.unitId ?? b.tableKey ?? b.paths?.join(',') ?? ''}`;
    const bindings = (plan.bindings ?? []).filter((b) => key(b) !== key(binding));
    bindings.push({ ...binding, confirmedAt: binding.confirmedAt ?? new Date().toISOString() });
    return this.write({ ...plan, bindings });
  }
}
