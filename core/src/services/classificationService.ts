import type { TaxonomyDimension, TaxonomyIndex } from '../model/index.js';
import {
  buildClassificationQueue,
  buildUnitTrace,
  unitFingerprint,
  type ClassificationDecision,
  type ClassificationQueueItem,
  type ClassificationTarget,
  type ClassificationTrace,
} from '../engine/classify/index.js';
import { buildTaxonomy, findGroup, groupsByDimension } from '../engine/planning/index.js';
import type { ServiceContext } from './types.js';

export class ClassificationService {
  constructor(private readonly ctx: ServiceContext) {}

  async taxonomy(): Promise<TaxonomyIndex> {
    const facts = await this.ctx.factsStore.read();
    const config = await this.ctx.getWorkspace();
    const links = await this.ctx.linkStore.read();
    return buildTaxonomy(facts.units ?? [], config, {
      links,
      entries: facts.entries ?? [],
      chains: facts.chains ?? [],
    });
  }

  async taxonomyGroups(dimension: TaxonomyDimension) {
    const taxonomy = await this.taxonomy();
    return groupsByDimension(taxonomy, dimension);
  }

  async taxonomyGroup(id: string) {
    const taxonomy = await this.taxonomy();
    return findGroup(taxonomy, id);
  }

  async queue(): Promise<ClassificationQueueItem[]> {
    const facts = await this.ctx.factsStore.read();
    const links = await this.ctx.linkStore.read();
    const overrides = await this.ctx.overrideStore.read();
    return buildClassificationQueue(facts.units ?? [], links, overrides);
  }

  async explain(unitId: string): Promise<ClassificationTrace | undefined> {
    const facts = await this.ctx.factsStore.read();
    const unit = (facts.units ?? []).find((u) => u.id === unitId);
    if (!unit) return undefined;
    const overrides = await this.ctx.overrideStore.read();
    return buildUnitTrace(unit, overrides);
  }

  async applyDecisions(
    decisions: ClassificationDecision[],
  ): Promise<{ updated: number; totalOverrides: number }> {
    const facts = await this.ctx.factsStore.readTolerant();
    const unitById = new Map((facts?.units ?? []).map((u) => [u.id, u]));
    const stamped = decisions.map((d) => {
      const u = unitById.get(d.target.unitId);
      return {
        ...d,
        fingerprint: d.fingerprint ?? (u ? unitFingerprint(u) : undefined),
        decidedAt: d.decidedAt ?? new Date().toISOString(),
      };
    });

    const saved = await this.ctx.overrideStore.upsert(stamped);
    let updated = 0;

    if (facts) {
      for (const decision of stamped) {
        const unit = unitById.get(decision.target.unitId);
        if (!unit) continue;
        if (decision.target.method) {
          unit.methodRoles = unit.methodRoles ?? {};
          unit.methodRoles[decision.target.method] = {
            layer: decision.role.layer,
            foundationKind: decision.role.foundationKind,
            supportKind: decision.role.supportKind,
            roleSource: decision.source,
            state: 'resolved',
            evidence: decision.reason
              ? [decision.reason]
              : decision.evidence.map((e) => e.value),
          };
          updated++;
        } else {
          const trace = buildUnitTrace(unit, saved.decisions);
          unit.role = trace.finalRole;
          updated++;
        }
      }
      if (updated > 0) {
        await this.ctx.factsStore.write(facts);
      }
    }

    return { updated, totalOverrides: saved.decisions.length };
  }

  async revertDecisions(targets: ClassificationTarget[]): Promise<{ remaining: number }> {
    const saved = await this.ctx.overrideStore.revert(targets);
    return { remaining: saved.decisions.length };
  }
}
