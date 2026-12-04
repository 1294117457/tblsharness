import type {
  Chain,
  CodeUnit,
  Database,
  Domain,
  DomainIndex,
  DomainView,
  Drift,
  DriverInfo,
  Entry,
  Link,
  ModuleFact,
  Snapshot,
  Status,
  TableSnapshot,
  TaxonomyIndex,
  WorkspaceInfo,
  WorkspaceProject,
  WorkspaceRecord,
} from '../api/types';

/** 右侧视图模式。 */
export type ViewMode =
  | 'combined'
  | 'canvas'
  | 'domains'
  | 'modules'
  | 'links'
  | 'drift';

/** 模态框类型。 */
export type ModalState =
  | { kind: 'project' }
  | { kind: 'connection'; id?: string }
  | { kind: 'domain-proposal' }
  | null;

/** 全局状态。 */
export interface AppState {
  // ── 数据 ──
  workspaces: WorkspaceRecord[];
  current: WorkspaceInfo | null;
  projects: WorkspaceProject[];
  databases: Database[];
  snapshots: Record<string, Snapshot>;
  status: Status | null;
  units: CodeUnit[];
  modules: ModuleFact[];
  drifts: Drift[];
  links: Link[];
  /** ★ 入口 —— 分类的主实体（前端路由 / 后端接口） */
  entries: Entry[];
  /** ★ 链路 —— 每个入口的纵向实现链路 */
  chains: Chain[];
  /** ★ 表结构快照（含列名）—— 来自 tbls 连库扫描 */
  tables: TableSnapshot[];
  taxonomy: TaxonomyIndex | null;
  domains: DomainIndex | null;
  domainView: DomainView | null;
  drivers: DriverInfo[];

  // ── UI ──
  view: ViewMode;
  selectedGroupId: string | null;
  selectedDomainId: string | null;
  modal: ModalState;
  loading: boolean;
  /** ★ 正在重新扫描（与一般加载区分开，扫描可能耗时数秒） */
  scanning: boolean;
  /** 上次扫描完成时间 */
  scannedAt?: string;
  error: string | null;
  /** 折叠的分组 id 集合 */
  collapsed: Record<string, boolean>;
}

/** 全局动作。 */
export interface AppActions {
  refresh: () => Promise<void>;
  setView: (view: ViewMode) => void;
  selectGroup: (id: string | null) => void;
  selectDomain: (id: string | null) => void;
  openModal: (modal: ModalState) => void;
  closeModal: () => void;
  toggleCollapse: (id: string) => void;
  /** 直接上报一条错误（给行内操作用）。 */
  reportError: (message: string) => void;

  // ── 工作区 ──
  switchWorkspace: (root: string) => Promise<void>;
  createWorkspace: (root: string, name?: string) => Promise<void>;
  renameWorkspace: (id: string, name: string) => Promise<void>;
  removeWorkspace: (id: string) => Promise<void>;
  /** ★ 重排工作区顺序（拖拽排序）—— ids 是完整的新顺序。 */
  reorderWorkspaces: (ids: string[]) => Promise<void>;

  // ── 工程 ──
  addProject: (path: string, name?: string) => Promise<void>;
  removeProject: (id: string) => Promise<void>;

  // ── 数据库 ──
  saveDatabase: (body: {
    id?: string;
    name?: string;
    driver?: string;
    dsnEnv?: string;
    defaultSchema?: string;
    tblsPath?: string;
  }) => Promise<void>;
  removeDatabase: (id: string) => Promise<void>;
  snapshotDatabase: (id: string) => Promise<void>;

  // ── 领域 ──
  applyDomains: () => Promise<void>;
  proposeDomains: (domains: Domain[]) => Promise<void>;

  // ── 扫描 ──
  scan: () => Promise<void>;
}
