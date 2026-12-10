import type { WorkspaceConfig } from '../model/index.js';
import type { FactsStore } from '../kernel/store/factsStore.js';
import type { LinkStore } from '../kernel/store/linkStore.js';
import type { DomainStore } from '../kernel/store/domainStore.js';
import type { OverrideStore } from '../kernel/store/overrideStore.js';
import type { ChainOverrideStore } from '../kernel/store/chainOverrideStore.js';
import type { PlanStore } from '../kernel/store/planStore.js';
import type { RequirementStore } from '../kernel/store/requirementStore.js';
import type { ConnectionStore } from '../kernel/connection/store.js';
import type { WorkspacePaths } from '../kernel/store/paths.js';
import type { HostCapabilities } from '../host/index.js';

export interface ScanOptions {
  /** 只扫这些工程 id */
  projects?: string[];
  /** 只扫这些技术栈 */
  stacks?: string[];
  /** 框架增强规则包开关（覆盖 workspace.json 的 profiles） */
  profiles?: {
    genericOnly?: boolean;
    enabled?: Record<string, boolean>;
  };
}

export interface ContextOptions {
  depth?: 'shallow' | 'full';
  includeRequirements?: boolean;
  includeAdrs?: boolean;
  includeStandards?: boolean;
  includeDrift?: boolean;
}

export interface CheckOptions {
  rules?: string[];
  includeInfo?: boolean;
}

export interface StatusSummary {
  project: string;
  projects: {
    id: string;
    name?: string;
    path: string;
    exists: boolean;
    unitCount: number;
    routeCount: number;
    tableCount: number;
    errors?: string[];
  }[];
  modules: {
    id: string;
    name?: string;
    status?: string;
    next?: string;
    owner?: string;
    summary?: string;
    tableCount: number;
    routeCount: number;
    unitCount: number;
  }[];
  totals: {
    projects: number;
    modules: number;
    tables: number;
    routes: number;
    units: number;
    requirements: number;
    openRequirements: number;
  };
}

export interface SearchHit {
  kind: 'module' | 'code' | 'table' | 'requirement' | 'adr' | 'standard' | 'project';
  id: string;
  title: string;
  path?: string;
  excerpt?: string;
}

/** 各 Service 共享的工作区上下文与存储依赖。 */
export interface ServiceContext {
  readonly root: string;
  readonly paths: WorkspacePaths;
  readonly factsStore: FactsStore;
  readonly linkStore: LinkStore;
  readonly domainStore: DomainStore;
  readonly overrideStore: OverrideStore;
  readonly chainOverrideStore: ChainOverrideStore;
  readonly planStore: PlanStore;
  readonly requirementStore: RequirementStore;
  readonly connectionStore: ConnectionStore;
  readonly host: HostCapabilities;
  getWorkspace(): Promise<WorkspaceConfig>;
  setWorkspaceCache(cfg: WorkspaceConfig | undefined): void;
}
