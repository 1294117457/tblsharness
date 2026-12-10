import fs from 'node:fs/promises';
import path from 'node:path';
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
import {
  type ChainOverridesFile,
  type ChainPatch,
  type ChainRevertFilter,
} from '../kernel/store/chainOverrideStore.js';
import { projectAbsPath, toAbsolute } from '../kernel/store/paths.js';
import type { ScanService } from './scanService.js';
import type { ServiceContext } from './types.js';

export interface UnitSourceResult {
  unitId: string;
  file: string;
  role: unknown;
  methods: string[];
  fields: string[];
  snippet: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
}

export interface OverlayDiffResult {
  classificationOverrides: {
    total: number;
    items: {
      unitId: string;
      method?: string;
      role: ClassificationDecision['role'];
      source: ClassificationDecision['source'];
      reason?: string;
    }[];
  };
  chainPatches: {
    appliedCount: number;
    proposalCount: number;
    applied: ChainPatch[];
    proposals: ChainPatch[];
  };
}

export class ClassificationService {
  constructor(
    private readonly ctx: ServiceContext,
    private readonly scan?: ScanService,
  ) {}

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

  async unitSource(
    unitId: string,
    options: { method?: string; maxLines?: number } = {},
  ): Promise<UnitSourceResult | undefined> {
    const facts = await this.ctx.factsStore.readTolerant();
    const unit = (facts?.units ?? []).find((u) => u.id === unitId);
    if (!unit) return undefined;

    const config = await this.ctx.getWorkspace();
    const project = (config.projects ?? []).find((p) => p.id === unit.projectId);
    const roots = [
      ...(project ? [projectAbsPath(this.ctx.root, project.path)] : []),
      this.ctx.root,
    ];

    let resolvedPath: string | undefined;
    let rawContent: string | undefined;
    for (const base of roots) {
      const candidate = path.resolve(base, unit.file);
      const rel = path.relative(base, candidate);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      try {
        rawContent = await fs.readFile(candidate, 'utf8');
        resolvedPath = candidate;
        break;
      } catch {
        // try next base
      }
    }

    if (rawContent === undefined) {
      const fallback = toAbsolute(this.ctx.root, unit.file);
      try {
        rawContent = await fs.readFile(fallback, 'utf8');
        resolvedPath = fallback;
      } catch {
        return undefined;
      }
    }

    const lines = rawContent.split(/\r?\n/);
    const maxLines = Math.max(10, Math.min(options.maxLines ?? 200, 600));
    let startIdx = 0;
    let endIdx = Math.min(lines.length, maxLines);

    if (options.method) {
      const escaped = options.method.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const sigRegex = new RegExp(`\\b${escaped}\\s*\\(`);
      const hitIdx = lines.findIndex((line) => sigRegex.test(line));
      if (hitIdx !== -1) {
        startIdx = Math.max(0, hitIdx - 5);
        endIdx = Math.min(lines.length, startIdx + maxLines);
      }
    }

    const snippet = lines
      .slice(startIdx, endIdx)
      .map((line, i) => `L${startIdx + i + 1}: ${line}`)
      .join('\n');

    return {
      unitId: unit.id,
      file: resolvedPath ? path.relative(this.ctx.root, resolvedPath).split(path.sep).join('/') : unit.file,
      role: unit.role,
      methods: (unit.methods ?? []).map((m) => m.name),
      fields: (unit.fields ?? []).map((f) => `${f.name}: ${f.type}`),
      snippet,
      startLine: startIdx + 1,
      endLine: endIdx,
      totalLines: lines.length,
      truncated: startIdx > 0 || endIdx < lines.length,
    };
  }

  async proposeChainPatches(
    patches: ChainPatch[],
    batchId?: string,
  ): Promise<ChainOverridesFile> {
    return this.ctx.chainOverrideStore.propose(patches, batchId);
  }

  async applyChainPatches(
    batchId?: string,
  ): Promise<{ file: ChainOverridesFile; appliedCount: number; rescanned: boolean }> {
    const res = await this.ctx.chainOverrideStore.apply(batchId);
    let rescanned = false;
    if (res.appliedCount > 0 && this.scan && (await this.ctx.factsStore.readTolerant())) {
      await this.scan.scan();
      rescanned = true;
    }
    return { ...res, rescanned };
  }

  async revertChainPatches(
    filter: ChainRevertFilter,
  ): Promise<{ file: ChainOverridesFile; removedCount: number; rescanned: boolean }> {
    const res = await this.ctx.chainOverrideStore.revert(filter);
    let rescanned = false;
    if (res.removedCount > 0 && this.scan && (await this.ctx.factsStore.readTolerant())) {
      await this.scan.scan();
      rescanned = true;
    }
    return { ...res, rescanned };
  }

  async overlayDiff(): Promise<OverlayDiffResult> {
    const overrides = await this.ctx.overrideStore.read();
    const chainFile = await this.ctx.chainOverrideStore.readFile();
    return {
      classificationOverrides: {
        total: overrides.length,
        items: overrides.map((o) => ({
          unitId: o.target.unitId,
          ...(o.target.method ? { method: o.target.method } : {}),
          role: o.role,
          source: o.source,
          ...(o.reason ? { reason: o.reason } : {}),
        })),
      },
      chainPatches: {
        appliedCount: chainFile.patches.length,
        proposalCount: chainFile.proposals.length,
        applied: chainFile.patches,
        proposals: chainFile.proposals,
      },
    };
  }
}
