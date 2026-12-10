import fs from 'node:fs/promises';
import path from 'node:path';
import type { LinkKind } from '../ir/link.js';
import type { WorkspacePaths } from './paths.js';

export type ChainPatchOpKind =
  | 'add_edge'
  | 'mute_edge'
  | 'set_chain_role'
  | 'bind_counterpart';

export interface ChainPatch {
  id: string;
  batchId?: string;
  op: ChainPatchOpKind;
  from?: string;
  to?: string;
  kind?: LinkKind;
  via?: string;
  note?: string;
  chainId?: string;
  unitId?: string;
  chainRole?: 'trunk' | 'satellite';
  fromChainId?: string;
  toChainId?: string;
  source: 'agent' | 'human';
  reason?: string;
  evidence?: string[];
  confidence?: number;
  gitCommit?: string;
  sourceHash?: string;
  createdAt?: string;
}

export interface ChainOverridesFile {
  version: 1;
  updatedAt?: string;
  proposals: ChainPatch[];
  patches: ChainPatch[];
}

export interface ChainRevertFilter {
  patchIds?: string[];
  batchId?: string;
  unitId?: string;
  includeProposals?: boolean;
}

function normalizeFile(raw: Partial<ChainOverridesFile> | null | undefined): ChainOverridesFile {
  return {
    version: 1,
    updatedAt: raw?.updatedAt,
    proposals: Array.isArray(raw?.proposals) ? raw.proposals : [],
    patches: Array.isArray(raw?.patches) ? raw.patches : [],
  };
}

/**
 * L3 链路与关系增强补丁存储 —— `codial/chainOverrides.json`。
 *
 * 与 `facts.json` 严格分离：只记录 Agent / 人工的隐式补边、噪音边屏蔽、
 * 主干/旁挂调整与跨端绑定，支持草稿提案、生效与随时撤销。
 */
export class ChainOverrideStore {
  constructor(private readonly paths: WorkspacePaths) {}

  private get file(): string {
    return this.paths.chainOverridesFile;
  }

  async readFile(): Promise<ChainOverridesFile> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ChainOverridesFile>;
      if (parsed.version !== 1) {
        return { version: 1, proposals: [], patches: [] };
      }
      return normalizeFile(parsed);
    } catch {
      return { version: 1, proposals: [], patches: [] };
    }
  }

  async read(): Promise<ChainPatch[]> {
    return (await this.readFile()).patches;
  }

  async readProposals(): Promise<ChainPatch[]> {
    return (await this.readFile()).proposals;
  }

  async write(data: Omit<ChainOverridesFile, 'version' | 'updatedAt'>): Promise<ChainOverridesFile> {
    const payload: ChainOverridesFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      proposals: [...data.proposals].sort((a, b) => a.id.localeCompare(b.id)),
      patches: [...data.patches].sort((a, b) => a.id.localeCompare(b.id)),
    };
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, this.file);
    return payload;
  }

  async propose(incoming: ChainPatch[], batchId?: string): Promise<ChainOverridesFile> {
    const current = await this.readFile();
    const map = new Map(current.proposals.map((p) => [p.id, p]));
    const now = new Date().toISOString();
    const resolvedBatchId = batchId ?? `batch-${Date.now()}`;
    for (const p of incoming) {
      map.set(p.id, {
        ...p,
        batchId: p.batchId ?? resolvedBatchId,
        createdAt: p.createdAt ?? now,
      });
    }
    return this.write({
      proposals: [...map.values()],
      patches: current.patches,
    });
  }

  async apply(batchId?: string): Promise<{ file: ChainOverridesFile; appliedCount: number }> {
    const current = await this.readFile();
    const toApply = batchId
      ? current.proposals.filter((p) => p.batchId === batchId)
      : current.proposals;
    const remainingProposals = batchId
      ? current.proposals.filter((p) => p.batchId !== batchId)
      : [];

    const patchMap = new Map(current.patches.map((p) => [p.id, p]));
    for (const p of toApply) {
      patchMap.set(p.id, p);
    }

    const file = await this.write({
      proposals: remainingProposals,
      patches: [...patchMap.values()],
    });
    return { file, appliedCount: toApply.length };
  }

  async revert(filter: ChainRevertFilter): Promise<{ file: ChainOverridesFile; removedCount: number }> {
    const current = await this.readFile();
    const idSet = new Set(filter.patchIds ?? []);
    const matches = (p: ChainPatch): boolean => {
      if (idSet.size > 0 && idSet.has(p.id)) return true;
      if (filter.batchId && p.batchId === filter.batchId) return true;
      if (
        filter.unitId &&
        (p.from === filter.unitId || p.to === filter.unitId || p.unitId === filter.unitId)
      ) {
        return true;
      }
      return false;
    };

    const nextPatches = current.patches.filter((p) => !matches(p));
    const nextProposals = filter.includeProposals
      ? current.proposals.filter((p) => !matches(p))
      : current.proposals;

    const removedCount =
      current.patches.length -
      nextPatches.length +
      (current.proposals.length - nextProposals.length);

    const file = await this.write({
      proposals: nextProposals,
      patches: nextPatches,
    });
    return { file, removedCount };
  }
}
