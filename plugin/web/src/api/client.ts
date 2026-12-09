import { CodialClient } from '@dustporridge/codial-core/http/client';
import type {
  Chain,
  CodeUnit,
  ConnectionProfile,
  Database,
  DetailFlags,
  DirListing,
  Domain,
  DomainIndex,
  DomainView,
  Drift,
  DriverInfo,
  Entry,
  Link,
  ModuleFact,
  PickResult,
  RelationDensity,
  RelationDetail,
  Snapshot,
  Status,
  TableSnapshot,
  TaxonomyDimension,
  TaxonomyGroup,
  TaxonomyIndex,
  UnitDetail,
  WorkspaceInfo,
  WorkspaceProject,
  WorkspaceRecord,
} from './types';

/**
 * Web 端的 API 门面 —— 薄适配层。
 *
 * ★ 真正的实现在 core 的客户端产物里（纯 fetch，零 Node 依赖，
 *   浏览器 / Node / IDE / Electron 通用）。
 *   这里只做两件事：
 *   1. 固定内核地址（开发时走 Vite proxy，'/api' → 127.0.0.1:3780）；
 *   2. 把 SDK 的方法名对齐成 Web 组件习惯的叫法（list* / create* …）。
 *
 * ★ 为什么要有这层：
 *   组件里写 api.listProjects() 比 client.projects() 更直观；
 *   而「怎么连内核」的知识（地址、超时、错误处理）只在这层出现一次。
 */

// ★ 开发时 Vite proxy 把 /api 转发到内核；生产时内核同源托管静态文件。
const client = new CodialClient({ url: '' });

export const api = {
  // ── 工作区注册表 ──
  listWorkspaces: () => client.workspaces(),
  createWorkspace: (body: { root: string; name?: string }) => client.createWorkspace(body),
  /**
   * ★ 新建默认工作区 —— 后端建目录 + codial/ 骨架，一步到位。
   *   不传 baseDir 则落在用户主目录的 `Codial-Workspaces/` 下。
   */
  createDefaultWorkspace: (body?: { baseDir?: string; name?: string }) =>
    postJson<{ root: string; name: string; id: string }>('/workspaces/create', body ?? {}),
  openWorkspace: (root: string) => client.switchWorkspace(root),
  currentWorkspace: () => client.workspace(),
  renameWorkspace: (id: string, name: string) => client.renameWorkspace(id, name),
  removeWorkspace: (id: string) => client.removeWorkspace(id),
  /** ★ 重排工作区顺序（拖拽排序）—— ids 是完整的新顺序。 */
  reorderWorkspaces: (ids: string[]) => client.reorderWorkspaces(ids),

  // ── 工程 ──
  listProjects: () => client.projects(),
  addProject: (body: { id?: string; name?: string; path: string; stacks?: string[] }) =>
    client.addProject(body),
  removeProject: (id: string) => client.removeProject(id),

  // ── 数据库 ──
  listDatabases: () => client.databases(),
  saveDatabase: (body: {
    id?: string;
    name?: string;
    driver?: string;
    dsnEnv?: string;
    defaultSchema?: string;
    tblsPath?: string;
    include?: string[];
    exclude?: string[];
  }) => client.saveDatabase(body),
  removeDatabase: (id: string) => client.removeDatabase(id),
  snapshotDatabase: (id: string) => client.snapshotDatabase(id),
  databaseSnapshot: (id: string) =>
    request<Snapshot>(`/databases/${encodeURIComponent(id)}/snapshot`),
  // ★ 内核 drivers() 返回的是 { drivers, dsnExamples }，不是扁平数组 —— 别拿错。
  drivers: () => client.drivers(),

  // ── 连接（codial-cursor 那套 profile 模型）──
  testConnection: (body: { profile: ConnectionProfile; defaultSchema?: string }) =>
    client.testConnection(body),
  saveConnection: (body: {
    id?: string;
    profile: ConnectionProfile;
    defaultSchema?: string;
    tblsPath?: string;
  }) => client.saveConnection(body),
  connectionInfo: (id: string) => client.connectionInfo(id),

  // ── 事实 ──
  status: () => client.status(),
  modules: () => client.modules(),
  units: (params?: { projectId?: string; moduleId?: string }) => client.units(params ?? {}),
  drift: () => client.drift(),
  /**
   * ★ 重新扫描 —— 后端返回整个 facts 文档（不是 Status）。
   *   扫描器逻辑改了之后，点这个按钮就能用新规则重扫整个工作区。
   */
  scan: () => client.scan(),

  // ── 入口 / 链路（分类的核心抓手）──
  /**
   * ★ 取入口 —— 一个对外暴露的功能点。
   *   kind=http 后端接口 / kind=frontend-route 前端路由 / rpc / mq / cli / schedule…
   */
  entries: (params?: { projectId?: string; kind?: string }) => client.entries(params ?? {}),

  /**
   * ★ 取纵向实现链路 —— 每个入口的完整落地路径。
   *   layers = 入口层→功能层→基础层；satellites = 周边（Redis/工具类）。
   */
  chains: (params?: { projectId?: string; chainId?: string; stack?: string }) =>
    client.chains(params ?? {}),

  /**
   * ★ 取表结构（含列名 / 类型 / 主键 / 外键）——
   *   来自 tbls 连库快照，代码扫描只能拿到表名。
   */
  tables: (params?: { dbId?: string; key?: string }) => client.tables(params ?? {}),

  /**
   * ★ 单元详情 —— 「点开一个类，看清它到底是什么」。
   *
   *   给全：方法签名（入参/出参）、方法级调用、字段、
   *        上下游引用、关联表、PO↔数据库列的字段对照。
   */
  unitDetail: (unitId: string) => client.unitDetail(unitId),

  /**
   * ★★★ 关联视图 —— 「选中任意一个点，看它连着什么」。
   *
   *   中心 id 可以是：
   *     · 代码单元 id（`com.x.FooService`）
   *     · 入口 id（`entry:<entryId>`）
   *     · 表 key（`table:<key>`）
   *
   * ★★★ v12：density = 信息密度（默认 standard）
   *   compact  精简 —— 只画主干三层 + 方法签名
   *   standard 标准 —— 主干 + 数据体 + 数据流转线
   *   full     完整 —— 再加上支撑层和全部挂载线
   *
   * ★★★ v23：detail = 显示层级（新的一轴，默认 flow）
   *   chain  纯链路 —— 只有调用链
   *   flow   数据流 —— + 数据体
   *   dense  密集   —— + 数据体 + 工具，**仍一个方法一个框**
   *   class  类级   —— 方法聚进类框
   *
   * ★★★ v29：flags = 显示开关（位掩码）—— 「显示什么」的**自由组合**
   *   method|data|support|methodEdges|helper|fields|mergeClasses
   *   ★ 与 `detail` **共存** —— 传了 `flags` 就优先用它。
   */
  relations: (
    centerId: string,
    density: RelationDensity = 'standard',
    showInjected = false,
    detail?: RelationDetail,
    flags?: DetailFlags,
  ) => client.relations(centerId, density, showInjected, detail, flags),

  // ── 关系层 ──
  links: (params?: { kind?: string; unitId?: string }) => client.links(params ?? {}),

  // ── 粗分类 ──
  /**
   * ★ 取粗分类结果。
   *
   *   不传 dimension → 只取主维度（候选域），这是最常用的情况。
   *   Web 端要展示完整树时，用 taxonomyAll() 一次拿全。
   */
  taxonomy: (dimension?: TaxonomyDimension) =>
    request<TaxonomyIndex | { dimension: string; groups: TaxonomyGroup[] }>(
      `/taxonomy${dimension ? `?dimension=${encodeURIComponent(dimension)}` : ''}`,
    ),

  /**
   * ★ 取全部维度的粗分类（Web 端画完整树用）。
   *
   *   内核默认只返回主维度，所以这里逐个维度拉 —— 免得把上百个
   *   证据组一次性糊给前端。
   */
  taxonomyAll: async (): Promise<TaxonomyIndex> => {
    const primary = await api.taxonomy();
    const dims: TaxonomyDimension[] = ['stack', 'module', 'layer', 'package'];
    const rest = await Promise.all(
      dims.map((d) =>
        api.taxonomy(d).then(
          (r) => ('groups' in r ? r.groups : []),
          () => [],
        ),
      ),
    );
    const groups = [
      ...('groups' in primary ? primary.groups : []),
      ...rest.flat(),
    ];
    return {
      version: 1,
      groups,
      dimensions: [
        { id: 'cluster', label: '候选域', primary: true },
        { id: 'stack', label: '技术栈' },
        { id: 'module', label: '工程模块' },
        { id: 'layer', label: '分层' },
        { id: 'package', label: '包路径' },
      ],
    };
  },

  // ── 领域层 ──
  domains: () => client.domains(),
  proposeDomains: (domains: Domain[]) => client.proposeDomains(domains),
  applyDomains: (confirmedBy: 'human' | 'agent' = 'human') => client.applyDomains(confirmedBy),
  domainView: (id: string) => client.domainView(id),

  // ── 目录浏览 ──
  listDirectories: (cwd?: string) => client.directories(cwd),
  pickDirectory: (
    title?: string,
    startDir?: string,
    anchor?: { x: number; y: number },
  ) => client.pickDirectory(title, startDir, anchor),
  pickFile: (
    title?: string,
    filter?: string,
    anchor?: { x: number; y: number },
  ) => client.pickFile(title, undefined, filter, anchor),
};

// ══════════════════════════════════════════════════════════
// 少量还没进 SDK 的接口 —— 直接发请求
// ══════════════════════════════════════════════════════════

/** 通用请求（相对路径）。 */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) detail = body.error;
    } catch {
      /* 忽略解析失败 */
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

/** POST JSON（给还没进 SDK 的接口用）。 */
function postJson<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', body: JSON.stringify(body) });
}

/** 供组件按需引用的类型（避免组件各处重复 import 路径）。 */
export type {
  Chain,
  CodeUnit,
  ConnectionProfile,
  Database,
  DetailFlags,
  DirListing,
  Domain,
  DomainIndex,
  DomainView,
  Drift,
  DriverInfo,
  Entry,
  Link,
  ModuleFact,
  PickResult,
  Snapshot,
  Status,
  TableSnapshot,
  TaxonomyIndex,
  UnitDetail,
  WorkspaceInfo,
  WorkspaceProject,
  WorkspaceRecord,
};
