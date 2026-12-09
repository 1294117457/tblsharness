import type {
  Domain,
  DomainIndex,
  DomainView,
  ModuleBinding,
  ModuleFact,
  ModuleSemanticsPatch,
  Requirement,
  RequirementStatus,
} from '../model/index.js';
import {
  buildDomainView,
  domainToPlanModule,
  planModuleToDomain,
  planToDomainIndex,
  projectPlanToModules,
  type PlanFile,
  type PlanModule,
} from '../engine/planning/index.js';
import type { ServiceContext } from './types.js';

export class PlanningService {
  constructor(private readonly ctx: ServiceContext) {}

  private async syncFactsProjection(plan: PlanFile): Promise<void> {
    const facts = await this.ctx.factsStore.readTolerant();
    if (!facts) return;
    facts.modules = projectPlanToModules(plan, facts.modules, facts.units ?? []);
    if (plan.bindings?.length) {
      facts.bindings = plan.bindings;
    }
    await this.ctx.factsStore.write(facts);
  }

  async getPlan(): Promise<PlanFile> {
    return this.ctx.planStore.readOrMigrate(this.ctx.domainStore, this.ctx.factsStore);
  }

  async proposePlan(modules: PlanModule[]): Promise<PlanFile> {
    return this.ctx.planStore.saveProposals(modules, this.ctx.domainStore, this.ctx.factsStore);
  }

  async applyPlan(confirmedBy: 'agent' | 'human' = 'agent'): Promise<PlanFile> {
    const plan = await this.ctx.planStore.applyProposals(
      confirmedBy,
      this.ctx.domainStore,
      this.ctx.factsStore,
    );
    await this.syncFactsProjection(plan);
    return plan;
  }

  async listDomains(): Promise<Domain[]> {
    const plan = await this.getPlan();
    return plan.modules.map(planModuleToDomain);
  }

  async domainIndex(): Promise<DomainIndex> {
    const plan = await this.getPlan();
    return planToDomainIndex(plan);
  }

  async domainView(domainId: string): Promise<DomainView | undefined> {
    const domains = await this.listDomains();
    const domain = domains.find((d) => d.id === domainId);
    if (!domain) return undefined;
    const facts = await this.ctx.factsStore.read();
    const links = await this.ctx.linkStore.read();
    return buildDomainView(domain, facts, links);
  }

  async proposeDomains(domains: Domain[]): Promise<DomainIndex> {
    const plan = await this.proposePlan(domains.map(domainToPlanModule));
    return planToDomainIndex(plan);
  }

  async applyDomains(confirmedBy: 'agent' | 'human' = 'agent'): Promise<Domain[]> {
    const plan = await this.applyPlan(confirmedBy);
    return plan.modules.map(planModuleToDomain);
  }

  async updateDomain(domainId: string, patch: Partial<Domain>): Promise<Domain | undefined> {
    const updated = await this.ctx.planStore.updateModule(
      domainId,
      patch,
      this.ctx.domainStore,
      this.ctx.factsStore,
    );
    if (!updated) return undefined;
    await this.syncFactsProjection(await this.getPlan());
    return planModuleToDomain(updated);
  }

  async removeDomain(domainId: string): Promise<boolean> {
    return this.ctx.planStore.removeModule(domainId, this.ctx.domainStore, this.ctx.factsStore);
  }

  async updateSemantics(moduleId: string, patch: ModuleSemanticsPatch): Promise<ModuleFact> {
    const updatedPlanMod = await this.ctx.planStore.updateSemantics(
      moduleId,
      patch,
      this.ctx.domainStore,
      this.ctx.factsStore,
    );
    await this.syncFactsProjection(await this.getPlan());
    const facts = await this.ctx.factsStore.readTolerant();
    const projected = facts?.modules.find((m) => m.id === moduleId);
    if (projected) return projected;
    return {
      id: updatedPlanMod.id,
      name: updatedPlanMod.name,
      summary: updatedPlanMod.summary,
      purpose: updatedPlanMod.purpose,
      next: updatedPlanMod.next,
      owner: updatedPlanMod.owner,
      notes: updatedPlanMod.notes,
    };
  }

  async confirmModule(binding: ModuleBinding): Promise<void> {
    const plan = await this.ctx.planStore.addBinding(
      binding,
      this.ctx.domainStore,
      this.ctx.factsStore,
    );
    await this.syncFactsProjection(plan);
  }

  async mergeModules(from: string, into: string): Promise<void> {
    const facts = await this.ctx.factsStore.read();
    const source = facts.modules.find((m) => m.id === from);
    const target = facts.modules.find((m) => m.id === into);
    if (!source) throw new Error(`模块不存在：${from}`);
    if (!target) throw new Error(`模块不存在：${into}`);
    target.paths = [...(target.paths ?? []), ...(source.paths ?? [])];
    target.tables = [...(target.tables ?? []), ...(source.tables ?? [])];
    target.codeUnits = [...(target.codeUnits ?? []), ...(source.codeUnits ?? [])];
    target.routes = [...(target.routes ?? []), ...(source.routes ?? [])];
    target.dependsOn = [...new Set([...(target.dependsOn ?? []), ...(source.dependsOn ?? [])])];
    facts.modules = facts.modules.filter((m) => m.id !== from);
    await this.ctx.factsStore.write(facts);
  }

  async splitModule(from: string, to: string, units: string[]): Promise<void> {
    const facts = await this.ctx.factsStore.read();
    const source = facts.modules.find((m) => m.id === from);
    let target = facts.modules.find((m) => m.id === to);
    if (!source) throw new Error(`模块不存在：${from}`);
    if (!target) {
      target = { id: to };
      facts.modules.push(target);
    }
    const moving = new Set(units);
    const staying: ModuleFact['codeUnits'] = [];
    const movingUnits: ModuleFact['codeUnits'] = [];
    for (const unit of source.codeUnits ?? []) {
      (moving.has(unit.id) ? movingUnits : staying).push(unit);
    }
    source.codeUnits = staying;
    target.codeUnits = [...(target.codeUnits ?? []), ...movingUnits];
    await this.ctx.factsStore.write(facts);
  }

  async assignUnit(unitId: string, moduleId: string): Promise<void> {
    const facts = await this.ctx.factsStore.read();
    for (const module of facts.modules) {
      const units = module.codeUnits ?? [];
      const index = units.findIndex((u) => u.id === unitId);
      if (index >= 0) {
        const [unit] = units.splice(index, 1);
        if (unit) unit.moduleId = moduleId;
        module.codeUnits = units;
      }
    }
    for (const unit of facts.units ?? []) {
      if (unit.id === unitId) unit.moduleId = moduleId;
    }
    await this.ctx.factsStore.write(facts);
  }

  async listRequirements(filter?: {
    module?: string;
    status?: RequirementStatus;
  }): Promise<Requirement[]> {
    return this.ctx.requirementStore.list(filter);
  }

  async createRequirement(input: {
    title: string;
    module?: string;
    owner?: string;
    body?: string;
  }): Promise<Requirement> {
    return this.ctx.requirementStore.create(input);
  }

  async updateRequirement(
    id: string,
    patch: Partial<Pick<Requirement, 'title' | 'status' | 'module' | 'owner'>>,
  ): Promise<Requirement> {
    return this.ctx.requirementStore.update(id, patch);
  }

  async appendAnalysis(id: string, content: string, author: 'agent' | 'human' = 'agent'): Promise<void> {
    await this.ctx.requirementStore.appendAnalysis(id, content, author);
  }
}
