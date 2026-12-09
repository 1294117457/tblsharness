import type { TaxonomyDimension, TaxonomyIndex } from '../model/index.js';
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
}
