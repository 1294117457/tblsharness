import type {
  CodeUnit,
  Domain,
  DomainIndex,
  DomainView,
  Drift,
  Facts,
  Graph,
  Link,
  ModuleBinding,
  ModuleFact,
  ModuleSemanticsPatch,
  Requirement,
  RequirementStatus,
  TableSnapshot,
  TaxonomyDimension,
  TaxonomyIndex,
  WorkspaceConfig,
  WorkspaceDatabase,
} from '../model/index.js';
import { readWorkspace } from './store/config.js';
import { FactsStore } from './store/factsStore.js';
import { resolvePaths } from './store/paths.js';
import { LinkStore } from './store/linkStore.js';
import { DomainStore } from './store/domainStore.js';
import { OverrideStore } from './store/overrideStore.js';
import {
  ChainOverrideStore,
  type ChainOverridesFile,
  type ChainPatch,
  type ChainRevertFilter,
} from './store/chainOverrideStore.js';
import { PlanStore } from './store/planStore.js';
import { RequirementStore } from './store/requirementStore.js';
import { ConnectionStore } from './connection/store.js';
import type { ConnectionDriver, ConnectionProfile } from './connection/profile.js';
import type {
  ClassificationDecision,
  ClassificationQueueItem,
  ClassificationTarget,
  ClassificationTrace,
} from '../engine/classify/index.js';
import type { PlanFile, PlanModule } from '../engine/planning/index.js';
import type { ProjectTree } from '../engine/views/index.js';
import type { ProfileMeta } from './taxonomy/profiles/index.js';
import type { WorkspaceIndex } from './store/workspaceRegistry.js';
import type {
  DetailFlags,
  RelationDensity,
  RelationDetail,
  RelationScope,
  RelationView,
  UnitDetail,
} from '../engine/views/index.js';
import type { PickAnchor, PickResult } from './util/picker.js';
import { createNodeHost, type HostCapabilities } from '../host/index.js';
import {
  createServices,
  type CheckOptions,
  type CodialServices,
  type ContextOptions,
  type ScanOptions,
  type SearchHit,
  type StatusSummary,
} from '../services/index.js';

export type { CheckOptions, ContextOptions, ScanOptions, SearchHit, StatusSummary };

/**
 * ★★ 内核的唯一对外门面（薄协调层）。
 *
 * 所有具体领域逻辑均下沉到 `src/services/*`，门面只负责组装依赖与对外委托。
 */
export class Codial {
  readonly root: string;
  readonly paths: ReturnType<typeof resolvePaths>;
  readonly host: HostCapabilities;
  readonly services: CodialServices;

  private configCache?: WorkspaceConfig;

  constructor(workspaceDir: string, host: HostCapabilities = createNodeHost()) {
    this.root = resolvePaths(workspaceDir).root;
    this.paths = resolvePaths(this.root);
    this.host = host;

    const factsStore = new FactsStore(this.root);
    const requirementStore = new RequirementStore(this.root);
    const connectionStore = new ConnectionStore(this.root);
    const linkStore = new LinkStore(this.paths);
    const domainStore = new DomainStore(this.paths);
    const overrideStore = new OverrideStore(this.paths);
    const chainOverrideStore = new ChainOverrideStore(this.paths);
    const planStore = new PlanStore(this.paths);

    this.services = createServices({
      root: this.root,
      paths: this.paths,
      factsStore,
      requirementStore,
      connectionStore,
      linkStore,
      domainStore,
      overrideStore,
      chainOverrideStore,
      planStore,
      host: this.host,
      getWorkspace: async () => {
        if (this.configCache) return this.configCache;
        const cfg = await readWorkspace(this.paths.workspaceFile);
        this.configCache = cfg;
        return cfg;
      },
      setWorkspaceCache: (cfg) => {
        this.configCache = cfg;
      },
    });
  }

  // ── 多工作区与工程 ──
  listRegisteredWorkspaces(): Promise<WorkspaceIndex> {
    return this.services.workspace.listRegisteredWorkspaces();
  }
  registerWorkspace(root: string, name?: string): Promise<WorkspaceIndex> {
    return this.services.workspace.registerWorkspace(root, name);
  }
  renameWorkspace(id: string, name: string): Promise<WorkspaceIndex> {
    return this.services.workspace.renameWorkspace(id, name);
  }
  createWorkspace(baseDir: string, name = 'workspace') {
    return this.services.workspace.createWorkspace(baseDir, name);
  }
  unregisterWorkspace(idOrPath: string): Promise<WorkspaceIndex> {
    return this.services.workspace.unregisterWorkspace(idOrPath);
  }
  reorderWorkspaces(ids: string[]): Promise<WorkspaceIndex> {
    return this.services.workspace.reorderWorkspaces(ids);
  }
  touchWorkspace(): Promise<void> {
    return this.services.workspace.touchWorkspace();
  }
  workspace(): Promise<WorkspaceConfig> {
    return this.services.workspace.workspace();
  }
  writeWorkspace(config: WorkspaceConfig): Promise<void> {
    return this.services.workspace.writeWorkspace(config);
  }
  config(): Promise<WorkspaceConfig> {
    return this.services.workspace.workspace();
  }
  listWorkspaceProjects() {
    return this.services.workspace.listWorkspaceProjects();
  }
  addProject(input: { id?: string; name?: string; path: string; stacks?: string[] }): Promise<WorkspaceConfig> {
    return this.services.workspace.addProject(input);
  }
  removeProject(id: string): Promise<WorkspaceConfig> {
    return this.services.workspace.removeProject(id);
  }
  listDirectories(cwd?: string) {
    return this.services.workspace.listDirectories(cwd);
  }
  init(): Promise<{ created: string[] }> {
    return this.services.workspace.init();
  }

  // ── 宿主原生对话框 ──
  pickDirectory(options: { startDir?: string; title?: string; anchor?: PickAnchor } = {}): Promise<PickResult> {
    return this.host.dialog.pickDirectory({
      startDir: options.startDir ?? this.root,
      title: options.title,
      anchor: options.anchor,
    });
  }
  pickFile(
    options: { startDir?: string; title?: string; filter?: string; anchor?: PickAnchor } = {},
  ): Promise<PickResult> {
    return this.host.dialog.pickFile({
      startDir: options.startDir ?? this.root,
      title: options.title,
      filter: options.filter,
      anchor: options.anchor,
    });
  }

  // ── 数据库与连接 ──
  listDatabases(): Promise<WorkspaceDatabase[]> {
    return this.services.database.listDatabases();
  }
  saveDatabase(input: WorkspaceDatabase): Promise<WorkspaceConfig> {
    return this.services.database.saveDatabase(input);
  }
  removeDatabase(id: string): Promise<WorkspaceConfig> {
    return this.services.database.removeDatabase(id);
  }
  drivers() {
    return this.services.database.drivers();
  }
  connectionInfo(id: string): Promise<{
    driver?: ConnectionDriver;
    endpoint?: string;
    hasPassword: boolean;
    defaultSchema?: string;
  }> {
    return this.services.database.connectionInfo(id);
  }
  testConnection(
    profile: ConnectionProfile,
    options: { defaultSchema?: string; include?: string[]; exclude?: string[] } = {},
  ) {
    return this.services.database.testConnection(profile, options);
  }
  saveConnection(input: {
    id: string;
    profile: ConnectionProfile;
    defaultSchema?: string;
    include?: string[];
    exclude?: string[];
    tblsPath?: string;
  }) {
    return this.services.database.saveConnection(input);
  }
  snapshotDatabase(id: string): Promise<unknown> {
    return this.services.database.snapshotDatabase(id);
  }
  tables(filter?: { dbId?: string; key?: string }): Promise<TableSnapshot[]> {
    return this.services.database.tables(filter);
  }
  databaseSnapshot(id: string): Promise<unknown> {
    return this.services.database.databaseSnapshot(id);
  }
  getProfiles(): Promise<{
    available: ProfileMeta[];
    active: { genericOnly?: boolean; enabled?: Record<string, boolean> };
  }> {
    return this.services.scan.getProfiles();
  }
  saveProfiles(profiles: {
    genericOnly?: boolean;
    enabled?: Record<string, boolean>;
  }): Promise<{ genericOnly?: boolean; enabled?: Record<string, boolean> }> {
    return this.services.scan.saveProfiles(profiles);
  }
  tblsStatus(configured?: string) {
    return this.services.database.tblsStatus(configured);
  }

  // ── 扫描与事实查询 ──
  scan(options: ScanOptions = {}): Promise<Facts> {
    return this.services.scan.scan(options);
  }
  facts(): Promise<Facts> {
    return this.services.scan.facts();
  }
  links(filter?: { kind?: Link['kind'] }): Promise<Link[]> {
    return this.services.scan.links(filter);
  }
  linksOf(unitId: string): Promise<Link[]> {
    return this.services.scan.linksOf(unitId);
  }
  listModules(): Promise<ModuleFact[]> {
    return this.services.scan.listModules();
  }
  listUnits(filter?: { projectId?: string; moduleId?: string }): Promise<CodeUnit[]> {
    return this.services.scan.listUnits(filter);
  }
  listBindings(): Promise<ModuleBinding[]> {
    return this.services.scan.listBindings();
  }
  status(): Promise<StatusSummary> {
    return this.services.scan.status();
  }
  search(query: string): Promise<SearchHit[]> {
    return this.services.scan.search(query);
  }

  // ── 分类与粗聚类 ──
  taxonomy(): Promise<TaxonomyIndex> {
    return this.services.classification.taxonomy();
  }
  taxonomyGroups(dimension: TaxonomyDimension) {
    return this.services.classification.taxonomyGroups(dimension);
  }
  taxonomyGroup(id: string) {
    return this.services.classification.taxonomyGroup(id);
  }
  classifyQueue(): Promise<ClassificationQueueItem[]> {
    return this.services.classification.queue();
  }
  explainClassification(unitId: string): Promise<ClassificationTrace | undefined> {
    return this.services.classification.explain(unitId);
  }
  applyClassificationDecisions(
    decisions: ClassificationDecision[],
  ): Promise<{ updated: number; totalOverrides: number }> {
    return this.services.classification.applyDecisions(decisions);
  }
  revertClassificationDecisions(targets: ClassificationTarget[]): Promise<{ remaining: number }> {
    return this.services.classification.revertDecisions(targets);
  }
  unitSource(unitId: string, options?: { method?: string; maxLines?: number }) {
    return this.services.classification.unitSource(unitId, options);
  }
  proposeChainPatches(patches: ChainPatch[], batchId?: string): Promise<ChainOverridesFile> {
    return this.services.classification.proposeChainPatches(patches, batchId);
  }
  applyChainPatches(batchId?: string) {
    return this.services.classification.applyChainPatches(batchId);
  }
  revertChainPatches(filter: ChainRevertFilter) {
    return this.services.classification.revertChainPatches(filter);
  }
  overlayDiff() {
    return this.services.classification.overlayDiff();
  }

  // ── 规划、领域与需求 ──
  getPlan(): Promise<PlanFile> {
    return this.services.planning.getPlan();
  }
  proposePlan(modules: PlanModule[]): Promise<PlanFile> {
    return this.services.planning.proposePlan(modules);
  }
  applyPlan(confirmedBy: 'agent' | 'human' = 'agent'): Promise<PlanFile> {
    return this.services.planning.applyPlan(confirmedBy);
  }
  listDomains(): Promise<Domain[]> {
    return this.services.planning.listDomains();
  }
  domainIndex(): Promise<DomainIndex> {
    return this.services.planning.domainIndex();
  }
  domainView(domainId: string): Promise<DomainView | undefined> {
    return this.services.planning.domainView(domainId);
  }
  proposeDomains(domains: Domain[]): Promise<DomainIndex> {
    return this.services.planning.proposeDomains(domains);
  }
  applyDomains(confirmedBy: 'agent' | 'human' = 'agent'): Promise<Domain[]> {
    return this.services.planning.applyDomains(confirmedBy);
  }
  updateDomain(domainId: string, patch: Partial<Domain>): Promise<Domain | undefined> {
    return this.services.planning.updateDomain(domainId, patch);
  }
  removeDomain(domainId: string): Promise<boolean> {
    return this.services.planning.removeDomain(domainId);
  }
  updateSemantics(moduleId: string, patch: ModuleSemanticsPatch): Promise<ModuleFact> {
    return this.services.planning.updateSemantics(moduleId, patch);
  }
  confirmModule(binding: ModuleBinding): Promise<void> {
    return this.services.planning.confirmModule(binding);
  }
  mergeModules(from: string, into: string): Promise<void> {
    return this.services.planning.mergeModules(from, into);
  }
  splitModule(from: string, to: string, units: string[]): Promise<void> {
    return this.services.planning.splitModule(from, to, units);
  }
  assignUnit(unitId: string, moduleId: string): Promise<void> {
    return this.services.planning.assignUnit(unitId, moduleId);
  }
  listRequirements(filter?: { module?: string; status?: RequirementStatus }): Promise<Requirement[]> {
    return this.services.planning.listRequirements(filter);
  }
  createRequirement(input: { title: string; module?: string; owner?: string; body?: string }): Promise<Requirement> {
    return this.services.planning.createRequirement(input);
  }
  updateRequirement(
    id: string,
    patch: Partial<Pick<Requirement, 'title' | 'status' | 'module' | 'owner'>>,
  ): Promise<Requirement> {
    return this.services.planning.updateRequirement(id, patch);
  }
  appendAnalysis(id: string, content: string, author: 'agent' | 'human' = 'agent'): Promise<void> {
    return this.services.planning.appendAnalysis(id, content, author);
  }

  // ── 视图与派生 ──
  graph(): Promise<Graph> {
    return this.services.view.graph();
  }
  viewTree(projectId?: string): Promise<ProjectTree> {
    return this.services.view.tree(projectId);
  }
  context(moduleId: string, options: ContextOptions = {}): Promise<unknown> {
    return this.services.view.context(moduleId, options);
  }
  unitDetail(unitId: string): Promise<UnitDetail | null> {
    return this.services.view.unitDetail(unitId);
  }
  relations(
    centerId: string,
    density: RelationDensity = 'standard',
    showInjected = false,
    detail?: RelationDetail,
    flags?: DetailFlags,
    scope?: RelationScope,
  ): Promise<RelationView | null> {
    return this.services.view.relations(centerId, density, showInjected, detail, flags, scope);
  }
  project(): Promise<{ path: string; bytes: number }[]> {
    return this.services.view.project();
  }
  check(options: CheckOptions = {}): Promise<Drift[]> {
    return this.services.view.check(options);
  }
}

/** 所有外部入口都走这个函数。 */
export function createCodial(
  workspaceDir: string = process.cwd(),
  host?: HostCapabilities,
): Codial {
  return new Codial(workspaceDir, host);
}
