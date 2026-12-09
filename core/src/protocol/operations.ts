/**
 * Layer ⑥ protocol/operations —— 单一操作注册表（浏览器安全，零 Node 依赖）。
 *
 * 每个内核能力只在此声明一次：
 *   - HTTP 路由（method + path）
 *   - MCP 工具名（mcp）
 *   - CLI 子命令（cli）
 *   - 宿主 GUI 标记（ui: true 时 MCP 自动排除）
 *   - 客户端请求超时覆盖（timeoutMs）
 */

export type HttpVerb = 'GET' | 'POST';

export interface OperationSpec<Name extends string = string> {
  readonly name: Name;
  readonly title: string;
  readonly description: string;
  readonly method: HttpVerb;
  readonly path: string;
  readonly mutates: boolean;
  readonly timeoutMs?: number;
  readonly expose: {
    readonly http?: boolean;
    readonly mcp?: string;
    readonly cli?: string;
    readonly ui?: boolean;
  };
}

export function defineOperation<const Name extends string>(
  spec: OperationSpec<Name>,
): OperationSpec<Name> {
  return spec;
}

export const OPERATIONS = {
  // ── 系统探活 ──
  'system.health': defineOperation({
    name: 'system.health',
    title: '健康检查',
    description: '检查内核 HTTP 服务是否在线并返回当前工作区路径',
    method: 'GET',
    path: '/api/health',
    mutates: false,
    expose: { http: true },
  }),

  // ── 工作区 ──
  'workspace.current': defineOperation({
    name: 'workspace.current',
    title: '当前工作区',
    description: '读取当前活跃工作区配置',
    method: 'GET',
    path: '/api/workspace',
    mutates: false,
    expose: { http: true },
  }),
  'workspace.switch': defineOperation({
    name: 'workspace.switch',
    title: '切换工作区',
    description: '切换服务端当前活跃工作区目录',
    method: 'POST',
    path: '/api/workspace',
    mutates: true,
    expose: { http: true },
  }),
  'workspace.init': defineOperation({
    name: 'workspace.init',
    title: '初始化工作区',
    description: '初始化 codial/ 目录与骨架文件',
    method: 'POST',
    path: '/api/workspace/init',
    mutates: true,
    expose: { http: true, cli: 'init' },
  }),
  'workspace.list': defineOperation({
    name: 'workspace.list',
    title: '列出工作区',
    description: '列出全局注册表中的全部工作区',
    method: 'GET',
    path: '/api/workspaces',
    mutates: false,
    expose: { http: true, cli: 'workspace list' },
  }),
  'workspace.register': defineOperation({
    name: 'workspace.register',
    title: '注册工作区',
    description: '注册已有工作区目录',
    method: 'POST',
    path: '/api/workspaces',
    mutates: true,
    expose: { http: true, cli: 'workspace add' },
  }),
  'workspace.createDefault': defineOperation({
    name: 'workspace.createDefault',
    title: '新建默认工作区',
    description: '创建工作区目录、初始化骨架并注册进全局注册表',
    method: 'POST',
    path: '/api/workspaces/create',
    mutates: true,
    expose: { http: true, cli: 'workspace create' },
  }),
  'workspace.rename': defineOperation({
    name: 'workspace.rename',
    title: '重命名工作区',
    description: '修改已注册工作区的显示名称',
    method: 'POST',
    path: '/api/workspaces/update',
    mutates: true,
    expose: { http: true },
  }),
  'workspace.remove': defineOperation({
    name: 'workspace.remove',
    title: '注销工作区',
    description: '从全局注册表注销工作区（不删除磁盘文件）',
    method: 'POST',
    path: '/api/workspaces/remove',
    mutates: true,
    expose: { http: true, cli: 'workspace remove' },
  }),
  'workspace.reorder': defineOperation({
    name: 'workspace.reorder',
    title: '重排工作区顺序',
    description: '按新 id 顺序保存工作区展示排序',
    method: 'POST',
    path: '/api/workspaces/reorder',
    mutates: true,
    expose: { http: true },
  }),

  // ── 工程 ──
  'project.list': defineOperation({
    name: 'project.list',
    title: '列出工程',
    description: '列出当前工作区关联的全部代码工程',
    method: 'GET',
    path: '/api/projects',
    mutates: false,
    expose: { http: true },
  }),
  'project.add': defineOperation({
    name: 'project.add',
    title: '添加工程',
    description: '将本地代码工程目录链接到当前工作区',
    method: 'POST',
    path: '/api/projects',
    mutates: true,
    expose: { http: true, cli: 'add-project' },
  }),
  'project.remove': defineOperation({
    name: 'project.remove',
    title: '移除工程',
    description: '从当前工作区移除指定工程链接',
    method: 'POST',
    path: '/api/projects/remove',
    mutates: true,
    expose: { http: true, cli: 'remove-project' },
  }),

  // ── 扫描与事实 ──
  'scan.run': defineOperation({
    name: 'scan.run',
    title: '扫描工程',
    description: '重新扫描工作区并刷新 facts.json 与 links.json',
    method: 'POST',
    path: '/api/scan',
    mutates: true,
    expose: { http: true, mcp: 'codial_scan', cli: 'scan' },
  }),
  'facts.get': defineOperation({
    name: 'facts.get',
    title: '读取事实层',
    description: '读取当前工作区的结构化扫描真相 facts.json',
    method: 'GET',
    path: '/api/facts',
    mutates: false,
    expose: { http: true, mcp: 'codial_facts' },
  }),
  'facts.status': defineOperation({
    name: 'facts.status',
    title: '工作区总览',
    description: '返回工作区工程、模块、单元、路由、表与需求统计',
    method: 'GET',
    path: '/api/status',
    mutates: false,
    expose: { http: true, mcp: 'codial_status', cli: 'status' },
  }),
  'facts.modules': defineOperation({
    name: 'facts.modules',
    title: '列出模块',
    description: '列出工作区内的模块投影摘要',
    method: 'GET',
    path: '/api/modules',
    mutates: false,
    expose: { http: true, mcp: 'codial_modules' },
  }),
  'facts.units': defineOperation({
    name: 'facts.units',
    title: '查询代码单元',
    description: '按工程或模块查询代码单元',
    method: 'GET',
    path: '/api/units',
    mutates: false,
    expose: { http: true, mcp: 'codial_units' },
  }),
  'facts.entries': defineOperation({
    name: 'facts.entries',
    title: '查询入口',
    description: '查询对外暴露的功能入口',
    method: 'GET',
    path: '/api/entries',
    mutates: false,
    expose: { http: true, mcp: 'codial_entries' },
  }),
  'facts.chains': defineOperation({
    name: 'facts.chains',
    title: '查询链路',
    description: '查询纵向实现链路',
    method: 'GET',
    path: '/api/chains',
    mutates: false,
    expose: { http: true, mcp: 'codial_chains' },
  }),
  'facts.links': defineOperation({
    name: 'facts.links',
    title: '查询关系边',
    description: '查询前后端与数据库关系边',
    method: 'GET',
    path: '/api/links',
    mutates: false,
    expose: { http: true, mcp: 'codial_links' },
  }),
  'facts.tables': defineOperation({
    name: 'facts.tables',
    title: '查询数据库表结构',
    description: '查询 tbls 快照中的表结构与列信息',
    method: 'GET',
    path: '/api/tables',
    mutates: false,
    expose: { http: true, mcp: 'codial_tables' },
  }),
  'facts.search': defineOperation({
    name: 'facts.search',
    title: '搜索工程上下文',
    description: '跨工程/模块/代码/表/需求搜索',
    method: 'GET',
    path: '/api/search',
    mutates: false,
    expose: { http: true, mcp: 'codial_search', cli: 'search' },
  }),
  'facts.drift': defineOperation({
    name: 'facts.drift',
    title: '一致性校验',
    description: '检测工作区漂移与一致性告警',
    method: 'GET',
    path: '/api/drift',
    mutates: false,
    expose: { http: true, mcp: 'codial_drift', cli: 'check' },
  }),

  // ── 分类与聚类（L1-L3）──
  'taxonomy.get': defineOperation({
    name: 'taxonomy.get',
    title: '粗分类视图',
    description: '读取确定性多维度粗分类与候选域聚类',
    method: 'GET',
    path: '/api/taxonomy',
    mutates: false,
    expose: { http: true, mcp: 'codial_taxonomy' },
  }),
  'classify.queue': defineOperation({
    name: 'classify.queue',
    title: '待裁决分类队列',
    description: '获取未分类、低置信、冲突或源码已变化的待复核单元及紧凑证据包',
    method: 'GET',
    path: '/api/classify/queue',
    mutates: false,
    expose: { http: true, mcp: 'codial_classify_queue' },
  }),
  'classify.explain': defineOperation({
    name: 'classify.explain',
    title: '解释单元分类过程',
    description: '返回指定单元的完整分类判定轨迹与证据链',
    method: 'GET',
    path: '/api/classify/explain',
    mutates: false,
    expose: { http: true, mcp: 'codial_classify_explain' },
  }),
  'classify.units': defineOperation({
    name: 'classify.units',
    title: '提交单元分类裁决',
    description: '批量提交 Agent 或人工分类裁决，持久化至 overrides.json',
    method: 'POST',
    path: '/api/classify/units',
    mutates: true,
    expose: { http: true, mcp: 'codial_classify_units' },
  }),
  'classify.revert': defineOperation({
    name: 'classify.revert',
    title: '撤销分类裁决',
    description: '从 overrides.json 移除指定单元或方法的覆写裁决',
    method: 'POST',
    path: '/api/classify/revert',
    mutates: true,
    expose: { http: true, mcp: 'codial_classify_revert' },
  }),

  // ── 规划与领域（L4）──
  'domains.get': defineOperation({
    name: 'domains.get',
    title: '读取领域划分',
    description: '读取已确认领域与待确认提案',
    method: 'GET',
    path: '/api/domains',
    mutates: false,
    expose: { http: true, mcp: 'codial_domains' },
  }),
  'domains.propose': defineOperation({
    name: 'domains.propose',
    title: '提交领域划分提案',
    description: '保存领域划分草稿提案（待确认）',
    method: 'POST',
    path: '/api/domains',
    mutates: true,
    expose: { http: true, mcp: 'codial_propose_domains' },
  }),
  'domains.apply': defineOperation({
    name: 'domains.apply',
    title: '应用领域划分提案',
    description: '确认提案并写入生效领域划分',
    method: 'POST',
    path: '/api/domains/apply',
    mutates: true,
    expose: { http: true, mcp: 'codial_apply_domains' },
  }),
  'plan.get': defineOperation({
    name: 'plan.get',
    title: '读取模块规划',
    description: '读取统一的模块规划真相（plan.json）',
    method: 'GET',
    path: '/api/plan',
    mutates: false,
    expose: { http: true, mcp: 'codial_plan_get' },
  }),
  'plan.propose': defineOperation({
    name: 'plan.propose',
    title: '提交模块规划提案',
    description: '结合开发者意图提交模块规划草稿提案',
    method: 'POST',
    path: '/api/plan/propose',
    mutates: true,
    expose: { http: true, mcp: 'codial_plan_propose' },
  }),
  'plan.apply': defineOperation({
    name: 'plan.apply',
    title: '确认模块规划',
    description: '将模块规划提案生效并投影至 facts.modules',
    method: 'POST',
    path: '/api/plan/apply',
    mutates: true,
    expose: { http: true, mcp: 'codial_plan_apply' },
  }),

  // ── 视图 ──
  'view.tree': defineOperation({
    name: 'view.tree',
    title: '工程树视图',
    description: '获取按工程与六大分类分组的工程树投影',
    method: 'GET',
    path: '/api/view/tree',
    mutates: false,
    expose: { http: true },
  }),
  'view.graph': defineOperation({
    name: 'view.graph',
    title: '模块依赖图',
    description: '获取模块级依赖关系图',
    method: 'GET',
    path: '/api/graph',
    mutates: false,
    expose: { http: true, mcp: 'codial_graph', cli: 'graph' },
  }),

  // ── 宿主 GUI 能力（ui: true，绝不暴露给 MCP）──
  'host.directories': defineOperation({
    name: 'host.directories',
    title: '浏览本地目录',
    description: '列举本机子目录与磁盘根目录',
    method: 'GET',
    path: '/api/directories',
    mutates: false,
    expose: { http: true, ui: true },
  }),
  'host.pickDirectory': defineOperation({
    name: 'host.pickDirectory',
    title: '原生目录选择器',
    description: '唤起操作系统原生文件夹选择对话框',
    method: 'POST',
    path: '/api/pick/directory',
    mutates: false,
    timeoutMs: 190_000,
    expose: { http: true, ui: true },
  }),
  'host.pickFile': defineOperation({
    name: 'host.pickFile',
    title: '原生文件选择器',
    description: '唤起操作系统原生文件选择对话框',
    method: 'POST',
    path: '/api/pick/file',
    mutates: false,
    timeoutMs: 190_000,
    expose: { http: true, ui: true },
  }),
} as const satisfies Record<string, OperationSpec>;

export type OperationName = keyof typeof OPERATIONS;
export const OPERATION_LIST: readonly OperationSpec[] = Object.values(OPERATIONS);
