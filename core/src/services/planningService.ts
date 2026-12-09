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
import { buildDomainView } from '../engine/planning/index.js';
import type { ServiceContext } from './types.js';

export class PlanningService {
  constructor(private readonly ctx: ServiceContext) {}

  async listDomains(): Promise<Domain[]> {
    return this.ctx.domainStore.read();
  }

  async domainIndex(): Promise<DomainIndex> {
    return this.ctx.domainStore.readIndex();
  }

  async domainView(domainId: string): Promise<DomainView | undefined> {
    const domains = await this.ctx.domainStore.read();
    const domain = domains.find((d) => d.id === domainId);
    if (!domain) return undefined;
    const facts = await this.ctx.factsStore.read();
    const links = await this.ctx.linkStore.read();
    return buildDomainView(domain, facts, links);
  }

  async proposeDomains(domains: Domain[]): Promise<DomainIndex> {
    const proposals = domains.map((d) => ({
      ...d,
      status: 'proposed' as const,
      updatedAt: new Date().toISOString(),
    }));
    return this.ctx.domainStore.saveProposals(proposals);
  }

  async applyDomains(confirmedBy: 'agent' | 'human' = 'agent'): Promise<Domain[]> {
    return this.ctx.domainStore.applyProposals(confirmedBy);
  }

  async updateDomain(domainId: string, patch: Partial<Domain>): Promise<Domain | undefined> {
    return this.ctx.domainStore.update(domainId, patch);
  }

  async removeDomain(domainId: string): Promise<boolean> {
    return this.ctx.domainStore.remove(domainId);
  }

  async updateSemantics(moduleId: string, patch: ModuleSemanticsPatch): Promise<ModuleFact> {
    return this.ctx.factsStore.updateSemantics(moduleId, patch);
  }

  async confirmModule(binding: ModuleBinding): Promise<void> {
    const facts = await this.ctx.factsStore.read();
    const key = (b: ModuleBinding) => `${b.moduleId}:${b.unitId ?? b.tableKey ?? b.paths?.join(',') ?? ''}`;
    facts.bindings = (facts.bindings ?? []).filter((b) => key(b) !== key(binding));
    facts.bindings.push({ ...binding, confirmedAt: binding.confirmedAt ?? new Date().toISOString() });
    await this.ctx.factsStore.write(facts);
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
