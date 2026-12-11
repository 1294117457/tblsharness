import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createCodial, type Codial } from '../../kernel/codial.js';
import { resolveWorkspaceRoot } from '../cli/serve.js';

/**
 * ③ 号暴露方式 —— MCP Server。
 *
 * ★ 为什么需要 MCP：
 *   IDE（Cursor / VSCode）里 Agent 通过 MCP 拿工具。
 *   MCP 相比裸 HTTP 的优势是**自描述**：
 *   工具名 + 参数 schema + 描述会被 IDE 自动读出来，
 *   Agent 不需要额外的文档就知道能调什么。
 *
 * ★ 设计取舍：
 *   - 只暴露「读 + 派生」类能力，不暴露会改数据的操作
 *     （scan 会写 facts.json，但它只是重新生成派生产物，不破坏人写的内容）；
 *   - 不暴露本机 UI 动作（picker 之类）—— 那些是 GUI 的事，不是 Agent 的事；
 *   - 所有实现都在 kernel/ 里，这里只是把方法包成 tool。
 */

export interface McpServerOptions {
  /** 工作区目录；不传则用注册表里的最近打开项 */
  root?: string;
  /** 是否包含会写派生文件的工具（scan / project） */
  includeWriteTools?: boolean;
}

export interface McpWorkspaceSession {
  readonly root: string;
  getCodial(explicitRoot?: string): Codial;
  resolveWorkspace(workspace: string): Promise<string>;
  useWorkspace(workspace: string, persistActive?: boolean): Promise<Codial>;
}

class DefaultMcpWorkspaceSession implements McpWorkspaceSession {
  private currentRoot: string;
  private readonly cache = new Map<string, Codial>();

  constructor(initialRoot: string) {
    this.currentRoot = path.resolve(initialRoot);
  }

  get root(): string {
    return this.currentRoot;
  }

  getCodial(explicitRoot?: string): Codial {
    const target = path.resolve(explicitRoot ?? this.currentRoot);
    let instance = this.cache.get(target);
    if (!instance) {
      instance = createCodial(target);
      this.cache.set(target, instance);
    }
    return instance;
  }

  async resolveWorkspace(workspace: string): Promise<string> {
    const query = workspace.trim();
    const index = await this.getCodial().listRegisteredWorkspaces();
    const matched = index.workspaces.find(
      (w) =>
        w.id === query ||
        w.name.toLowerCase() === query.toLowerCase() ||
        path.resolve(w.path) === path.resolve(query),
    );
    if (matched) return path.resolve(matched.path);
    return path.resolve(query);
  }

  async useWorkspace(workspace: string, persistActive = true): Promise<Codial> {
    const resolved = await this.resolveWorkspace(workspace);
    const codial = this.getCodial(resolved);
    // 确保目标目录是一个有效工作区（不存在 codial/workspace.json 时会抛明确错误）
    await codial.workspace();
    this.currentRoot = resolved;
    if (persistActive) {
      await codial.registerWorkspace(resolved).catch(() => {});
      await codial.touchWorkspace().catch(() => {});
    }
    return codial;
  }
}

/** 创建 MCP Server（不启动传输）。 */
export function createMcpServer(options: McpServerOptions = {}): {
  server: McpServer;
  codial: Codial;
  session: McpWorkspaceSession;
} {
  const session = new DefaultMcpWorkspaceSession(options.root ?? process.cwd());

  const server = new McpServer(
    { name: 'codial', version: '0.1.0' },
    {
      capabilities: { tools: {} },
      instructions:
        'Codial 工程上下文协议内核。' +
        '★ 推荐冷启动流程：先 codial_workspaces / codial_status 确认当前工作区（需要时用 codial_workspace_use 切换），' +
        '再用 codial_context 拿模块上下文包，codial_search / codial_units 深挖。' +
        'codial_drift 看一致性问题。',
    },
  );

  registerTools(server, session, options.includeWriteTools ?? true);
  return { server, codial: session.getCodial(), session };
}

/** 注册所有工具。 */
function registerTools(server: McpServer, session: McpWorkspaceSession, includeWrite: boolean): void {
  // ── 工作区与工程管理（不绑定死单个工作区，支持会话内动态切换）──
  server.registerTool(
    'codial_workspaces',
    {
      title: '列出所有工作区',
      description:
        '列出本机已注册的 Codial 工作区及当前 MCP 会话选中的工作区和工程列表。' +
        '若需切换目标工作区，请调用 codial_workspace_use。',
      inputSchema: {},
    },
    async () => {
      const codial = session.getCodial();
      const index = await codial.listRegisteredWorkspaces();
      const currentProjects = await codial.listWorkspaceProjects().catch(() => []);
      const currentConfig = await codial.workspace().catch(() => null);
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                currentRoot: session.root,
                currentName: currentConfig?.name,
                currentProjects,
                activeId: index.activeId,
                workspaces: index.workspaces.map((w) => ({
                  ...w,
                  active: w.id === index.activeId,
                  selectedInSession: path.resolve(w.path) === session.root,
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    'codial_workspace_use',
    {
      title: '切换当前工作区',
      description:
        '切换当前 MCP 会话操作的工作区（后续所有 codial_* 工具均作用于该工作区）。' +
        '支持传工作区 id、工作区名称或工作区目录绝对路径。',
      inputSchema: {
        workspace: z.string().describe('目标工作区 id、名称或目录路径'),
        persistActive: z
          .boolean()
          .optional()
          .describe('是否同步更新全局最近活跃工作区（默认 true）'),
      },
    },
    async ({ workspace, persistActive }) => {
      try {
        const codial = await session.useWorkspace(workspace, persistActive ?? true);
        const cfg = await codial.workspace();
        const projects = await codial.listWorkspaceProjects().catch(() => []);
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  switched: true,
                  root: codial.root,
                  name: cfg.name,
                  projects,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `切换工作区失败：${(err as Error).message}` }],
        };
      }
    },
  );

  if (includeWrite) {
    server.registerTool(
      'codial_workspace_create',
      {
        title: '新建工作区',
        description: '创建一个新的 Codial 工作区并自动注册到全局工作区列表，默认同时切换到该工作区。',
        inputSchema: {
          name: z.string().describe('工作区名称'),
          baseDir: z
            .string()
            .optional()
            .describe('父目录路径；不传则默认创建在 ~/Codial-Workspaces 下'),
          switchTo: z.boolean().optional().describe('创建后是否立即切换过去（默认 true）'),
        },
      },
      async ({ name, baseDir, switchTo }) => {
        try {
          const base = baseDir ? path.resolve(baseDir) : path.join(os.homedir(), 'Codial-Workspaces');
          const result = await session.getCodial().createWorkspace(base, name);
          if (switchTo !== false) {
            await session.useWorkspace(result.root, true);
          }
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    created: true,
                    switched: switchTo !== false,
                    ...result,
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        } catch (err) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: `新建工作区失败：${(err as Error).message}` }],
          };
        }
      },
    );

    server.registerTool(
      'codial_project_add',
      {
        title: '添加工程到工作区',
        description: '向当前（或指定）工作区添加一个代码工程目录。添加后建议调用 codial_scan 扫描事实。',
        inputSchema: {
          path: z.string().describe('代码工程目录路径'),
          id: z.string().optional().describe('工程 id；不传则按目录名自动生成'),
          name: z.string().optional().describe('工程显示名称'),
          stacks: z.array(z.string()).optional().describe('限定技术栈（如 ["java", "vue"]）'),
          workspace: z.string().optional().describe('可选目标工作区（不传则操作当前工作区）'),
        },
      },
      async ({ path: projectPath, id, name, stacks, workspace }) => {
        try {
          const targetRoot = workspace ? await session.resolveWorkspace(workspace) : undefined;
          const codial = session.getCodial(targetRoot);
          const cfg = await codial.addProject({ path: projectPath, id, name, stacks });
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    root: codial.root,
                    projects: cfg.projects,
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        } catch (err) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: `添加工程失败：${(err as Error).message}` }],
          };
        }
      },
    );

    server.registerTool(
      'codial_project_remove',
      {
        title: '从工作区移除工程',
        description: '从当前（或指定）工作区配置中移除指定工程（不会删除源码目录）。',
        inputSchema: {
          id: z.string().describe('工程 id'),
          workspace: z.string().optional().describe('可选目标工作区（不传则操作当前工作区）'),
        },
      },
      async ({ id, workspace }) => {
        try {
          const targetRoot = workspace ? await session.resolveWorkspace(workspace) : undefined;
          const codial = session.getCodial(targetRoot);
          const cfg = await codial.removeProject(id);
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    root: codial.root,
                    projects: cfg.projects,
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        } catch (err) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: `移除工程失败：${(err as Error).message}` }],
          };
        }
      },
    );
  }

  // ── 上下文包（Agent 冷启动入口）──
  server.registerTool(
    'codial_context',
    {
      title: '获取模块上下文包',
      description:
        '★ Agent 冷启动入口。返回指定模块的完整上下文：摘要、路由、表结构、代码单元、需求、漂移。' +
        '拿到这个包就不用再逐个翻代码了。',
      inputSchema: {
        moduleId: z.string().describe('模块 id（如 account、user）'),
      },
    },
    async ({ moduleId }) => {
      try {
        const pkg = await session.getCodial().context(moduleId);
        return { content: [{ type: 'text' as const, text: JSON.stringify(pkg, null, 2) }] };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `生成上下文包失败：${(err as Error).message}` }],
        };
      }
    },
  );

  // ── 工作区总览 ──
  server.registerTool(
    'codial_status',
    {
      title: '工作区总览',
      description: '返回工作区的统计概览：工程数、模块数、表数、路由数、代码单元数、需求状态。',
      inputSchema: {},
    },
    async () => {
      const codial = session.getCodial();
      const status = await codial.status();
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ root: codial.root, ...status }, null, 2),
          },
        ],
      };
    },
  );

  // ── 模块列表 ──
  server.registerTool(
    'codial_modules',
    {
      title: '列出模块',
      description: '列出工作区里的所有业务模块及其状态、摘要、路由数、表数。',
      inputSchema: {},
    },
    async () => {
      const modules = await session.getCodial().listModules();
      return { content: [{ type: 'text' as const, text: JSON.stringify(modules, null, 2) }] };
    },
  );

  // ── 代码单元查询 ──
  server.registerTool(
    'codial_units',
    {
      title: '查询代码单元',
      description:
        '查询代码单元（Controller / Service / Repository / DTO 等），可按工程或模块过滤。' +
        '返回每个单元的类名、方法、字段、路由、表引用。',
      inputSchema: {
        projectId: z.string().optional().describe('工程 id 过滤'),
        moduleId: z.string().optional().describe('模块 id 过滤'),
        keyword: z.string().optional().describe('按类名/路径关键字过滤'),
      },
    },
    async ({ projectId, moduleId, keyword }) => {
      let units = await session.getCodial().listUnits({ projectId, moduleId });
      if (keyword) {
        const kw = keyword.toLowerCase();
        units = units.filter(
          (u) =>
            u.fqn.toLowerCase().includes(kw) ||
            u.file.toLowerCase().includes(kw) ||
            (u.methods ?? []).some((m) => m.name.toLowerCase().includes(kw)),
        );
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify(units, null, 2) }] };
    },
  );

  // ── 搜索 ──
  server.registerTool(
    'codial_search',
    {
      title: '搜索工程上下文',
      description: '跨工程/模块/代码/表/需求搜索。适合「不知道在哪个模块」的场景。',
      inputSchema: {
        query: z.string().describe('搜索关键词'),
      },
    },
    async ({ query }) => {
      const hits = await session.getCodial().search(query);
      return { content: [{ type: 'text' as const, text: JSON.stringify(hits, null, 2) }] };
    },
  );

  // ── 事实层 ──
  server.registerTool(
    'codial_facts',
    {
      title: '读取事实层',
      description:
        '返回完整 facts.json（结构化扫描真相）：所有代码单元、路由、表引用、模块归属。' +
        '数据量大，建议先用 codial_context 或 codial_units 缩小范围。',
      inputSchema: {},
    },
    async () => {
      const facts = await session.getCodial().facts();
      return { content: [{ type: 'text' as const, text: JSON.stringify(facts, null, 2) }] };
    },
  );

  // ── 交互边图 ──
  server.registerTool(
    'codial_graph',
    {
      title: '模块交互边图',
      description: '返回模块之间的依赖边：表归属、代码引用、HTTP 调用。用于理解耦合关系。',
      inputSchema: {},
    },
    async () => {
      const graph = await session.getCodial().graph();
      return { content: [{ type: 'text' as const, text: JSON.stringify(graph, null, 2) }] };
    },
  );

  // ── 一致性校验 ──
  server.registerTool(
    'codial_drift',
    {
      title: '一致性校验（漂移）',
      description:
        '检查工程现状与数据库/模块声明是否一致：孤儿表、主表重复认领、模块缺摘要、需求过期等。' +
        '适合在写代码前先跑一遍，知道哪里已经烂了。',
      inputSchema: {
        rules: z.array(z.string()).optional().describe('只跑这些规则'),
      },
    },
    async ({ rules }) => {
      const drifts = await session.getCodial().check(rules?.length ? { rules } : {});
      return { content: [{ type: 'text' as const, text: JSON.stringify(drifts, null, 2) }] };
    },
  );

  // ── 数据库表结构 ──
  server.registerTool(
    'codial_tables',
    {
      title: '数据库表结构',
      description:
        '返回 tbls 快照里的表结构（列、类型、主键、外键）。' +
        '★ 这是「代码说的」和「数据库实际有的」的对照依据。',
      inputSchema: {
        dbId: z.string().optional().describe('数据库 id；不传则返回全部'),
      },
    },
    async ({ dbId }) => {
      const codial = session.getCodial();
      const dbs = await codial.listDatabases();
      if (!dbs.length) {
        return { content: [{ type: 'text' as const, text: '工作区里还没有配置数据库连接。' }] };
      }
      const targets = dbId ? dbs.filter((d) => d.id === dbId) : dbs;
      const out: unknown[] = [];
      for (const db of targets) {
        try {
          out.push({ id: db.id, name: db.name, snapshot: await codial.databaseSnapshot(db.id) });
        } catch (err) {
          out.push({ id: db.id, name: db.name, error: (err as Error).message });
        }
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify(out, null, 2) }] };
    },
  );

  // ── 需求 ──
  server.registerTool(
    'codial_requirements',
    {
      title: '列出需求',
      description: '列出工作区的需求条目（人写 + Agent 分析），含状态与负责人。',
      inputSchema: {
        status: z.string().optional().describe('按状态过滤'),
      },
    },
    async ({ status }) => {
      const reqs = await session.getCodial().listRequirements(status ? { status: status as never } : {});
      return { content: [{ type: 'text' as const, text: JSON.stringify(reqs, null, 2) }] };
    },
  );

  if (!includeWrite) return;
  // ══════════════════════════════════════════════════════════
  // 粗分类（taxonomy）—— Agent 规划领域前的输入
  // ══════════════════════════════════════════════════════════

  server.registerTool(
    'codial_taxonomy',
    {
      title: '候选域（粗分类主产出）',
      description:
        '★ Agent 做领域规划前的**主要输入**。默认返回「候选域」——' +
        '**每个工程内部**按链路（入口→业务→持久）聚类出的业务域候选，通常每个工程 3-8 个。\n' +
        '每个候选域含：\n' +
        '  - coverage：前端 / 后端 / 表 的覆盖数（★ 找缺口：只有前端没后端？只落库没接口？）\n' +
        '  - internalLinkCount：组内关系边数（边多 = 成员联系紧密 = 更可能是真的一个域）\n' +
        '  - confidence：置信度 0-1（边的密度 + 边强度 + 覆盖完整度）\n' +
        '  - roles：成员角色画像（entrypoint / core / storage）\n' +
        '  - chainIds：该域包含的链路（用 codial_chains 深入看）\n' +
        '  - tables：涉及的表\n' +
        '★ 注意：**候选域不跨工程**。跨工程的对应关系（前端路由 ≡ 后端接口）' +
        '通过 counterparts 表达，用 codial_chains 看。\n' +
        '★ 用法建议：\n' +
        '  1. 先看 coverage 找缺口 —— 哪些域只做了一半？\n' +
        '  2. 再看 confidence 判断哪些分组可信、哪些需要人工拆分\n' +
        '  3. 确认后用 codial_propose_domains 提交你的领域划分（可基于候选域，也可重新划分）\n' +
        '★ 这些分组是**规则推导**的（不含语义判断），业务语义仍需 Agent 裁决。',
      inputSchema: {
        dimension: z
          .string()
          .optional()
          .describe(
            '只取某个维度。默认（不传）只返回 cluster 候选域；' +
              '其它维度是「为什么这样分」的依据，需要时再取：' +
              'stack / module / layer / package',
          ),
        includeUnits: z
          .boolean()
          .optional()
          .describe('是否返回每个候选域的完整成员 id 列表（默认 false，只给摘要）'),
      },
    },
    async ({ dimension, includeUnits }) => {
      const taxonomy = await session.getCodial().taxonomy();

      // ★ 不指定维度 → 只返回主维度（候选域），别把上百个证据组糊给 Agent
      if (!dimension) {
        const clusters = taxonomy.groups.filter((g) => g.dimension === 'cluster');
        const groups = includeUnits
          ? clusters
          : clusters.map((g) => ({ ...g, unitIds: undefined }));
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                { dimension: 'cluster', groups, total: groups.length },
                null,
                2,
              ),
            },
          ],
        };
      }

      const groups = taxonomy.groups.filter((g) => g.dimension === dimension);
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ dimension, groups }, null, 2),
          },
        ],
      };
    },
  );

  server.registerTool(
    'codial_group',
    {
      title: '分组详情',
      description:
        '查看某个粗分类分组的详情：包含的代码单元、路由、表。' +
        '★ 深入某个分组时用这个。' +
        '  候选域用 cluster/xxx 的 id（先从 codial_taxonomy 拿到）；' +
        '  其它维度用 backend/java、backend/module/attribution-agent 这类 id。',
      inputSchema: {
        groupId: z.string().describe('分组 id（如 cluster/xxx 或 backend/module/attribution-agent）'),
        includeUnits: z.boolean().optional().describe('是否返回完整单元列表（默认 false，只给摘要）'),
      },
    },
    async ({ groupId, includeUnits }) => {
      const codial = session.getCodial();
      const taxonomy = await codial.taxonomy();
      const group = taxonomy.groups.find((g) => g.id === groupId);
      if (!group) {
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: `找不到分组 ${groupId}。可用分组：${taxonomy.groups.map((g) => g.id).join(', ')}`,
            },
          ],
        };
      }
      if (!includeUnits) {
        return { content: [{ type: 'text' as const, text: JSON.stringify(group, null, 2) }] };
      }

      // 展开单元
      const facts = await session.getCodial().facts();
      const allUnits = facts.units ?? [];

      // ★ 候选域有精确的成员 id 列表 —— 直接用，别再用路径前缀猜
      if (group.dimension === 'cluster' && group.unitIds?.length) {
        const ids = new Set(group.unitIds);
        const inGroup = allUnits.filter((u) => ids.has(u.id));
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ group, units: inGroup }, null, 2),
            },
          ],
        };
      }

      const units = allUnits.filter((u) => u.projectId === group.projectId);
      // 用 group.path 前缀筛
      const inGroup = units.filter((u) => u.file.startsWith(group.path));
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ group, units: inGroup }, null, 2),
          },
        ],
      };
    },
  );

  // ══════════════════════════════════════════════════════════
  // 入口 / 链路 —— 分类的核心抓手
  // ══════════════════════════════════════════════════════════

  server.registerTool(
    'codial_entries',
    {
      title: '入口（分类抓手）',
      description:
        '★ 返回所有「入口」—— 一个对外暴露的功能点。\n' +
        '  - role=route    前端路由（Vue Router / React Router…）\n' +
        '  - role=endpoint 后端接口（@RequestMapping / @router.get…）\n' +
        '★ 技术栈无关：前端路由和后端接口语义对齐，' +
        '通过 counterparts 表达「同一个功能的两个实现」。\n' +
        '★ 分类围绕入口展开 —— 一个 Controller 有 6 个接口就是 6 个入口。',
      inputSchema: {
        projectId: z.string().optional().describe('只看某个工程'),
        kind: z.string().optional().describe('只看某种入口（http / rpc / mq / cli / schedule…）'),
      },
    },
    async ({ projectId, kind }) => {
      const facts = await session.getCodial().facts();
      let entries = facts.entries ?? [];
      if (projectId) entries = entries.filter((e) => e.projectId === projectId);
      if (kind) entries = entries.filter((e) => e.kind === kind);
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(entries, null, 2) }],
      };
    },
  );

  server.registerTool(
    'codial_chains',
    {
      title: '实现链路',
      description:
        '★ 返回纵向实现链路 —— 每个入口的完整落地路径：\n' +
        '  后端：entry（接口层）→ business（业务层）→ persistence（持久层）→ entity（实体层）\n' +
        '  前端：entry（路由）→ ui（界面层）→ client（请求层）\n' +
        '★ satellites 是**旁挂单元**（RedisClient / 工具类 / MQ）—— ' +
        '它们不在主链路上，但被链路引用，所以挂在链路上。\n' +
        '★ counterparts 是跨技术栈对应（前端路由 ≡ 后端接口）。\n' +
        '★ 看懂一个功能怎么实现 → 用这个；做粗分类 → 用 codial_taxonomy。',
      inputSchema: {
        projectId: z.string().optional().describe('只看某个工程'),
        chainId: z.string().optional().describe('只看某条链路（精确 id）'),
        stack: z.string().optional().describe('只看某技术栈的链路'),
      },
    },
    async ({ projectId, chainId, stack }) => {
      const facts = await session.getCodial().facts();
      let chains = facts.chains ?? [];
      if (projectId) chains = chains.filter((c) => c.projectId === projectId);
      if (chainId) chains = chains.filter((c) => c.id === chainId);
      if (stack) chains = chains.filter((c) => c.stack === stack);
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(chains, null, 2) }],
      };
    },
  );

  // ══════════════════════════════════════════════════════════
  // 关系边（links）—— 贯穿前后端数据库的连接线
  // ══════════════════════════════════════════════════════════

  server.registerTool(
    'codial_links',
    {
      title: '关系边',
      description:
        '返回关系边：前端↔后端（HTTP 路径匹配）、代码↔数据库表（ORM/MyBatis）、代码↔代码（引用）。' +
        '★ 这是「贯穿前后端数据库」的连接线，Agent 靠它判断哪些单元属于同一业务。',
      inputSchema: {
        kind: z.string().optional().describe('只取某类：http / table / code'),
        unitId: z.string().optional().describe('只看某个单元相关的边'),
      },
    },
    async ({ kind, unitId }) => {
      let links = await session.getCodial().links(kind ? { kind: kind as never } : undefined);
      if (unitId) {
        links = links.filter((l) => l.from === unitId || l.to === unitId);
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify(links, null, 2) }] };
    },
  );

  // ══════════════════════════════════════════════════════════
  // 领域层（domains）—— Agent 写，人确认
  // ══════════════════════════════════════════════════════════

  server.registerTool(
    'codial_domains',
    {
      title: '领域划分',
      description:
        '读取领域划分（业务域）。领域是把前端、后端、数据库统一起来的语义单元。' +
        '★ 若尚无划分，先用 codial_taxonomy + codial_links 做规划，再用 codial_propose_domains 提交提案。',
      inputSchema: {},
    },
    async () => {
      const domains = await session.getCodial().listDomains();
      return { content: [{ type: 'text' as const, text: JSON.stringify(domains, null, 2) }] };
    },
  );

  server.registerTool(
    'codial_domain_view',
    {
      title: '领域视图（前后端数据库三合一）',
      description:
        '★ 返回某个领域的三合一视图：前端哪些文件、后端哪些文件、涉及哪些表、' +
        '以及前��→后端→表的跨链证据。人和 Agent 都能直接看懂这个业务全貌。',
      inputSchema: {
        domainId: z.string().describe('领域 id（如 auth）'),
      },
    },
    async ({ domainId }) => {
      const view = await session.getCodial().domainView(domainId);
      if (!view) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `找不到领域 ${domainId}。` }],
        };
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify(view, null, 2) }] };
    },
  );

  server.registerTool(
    'codial_propose_domains',
    {
      title: '提交领域划分提案',
      description:
        '★ Agent 规划领域后调用。**只写草稿，不生效** —— 需要人（或 codial_apply_domains）确认。' +
        '每个领域应给出：id、名称、成员单元 id、涉及的表、以及为什么这么划分（rationale）。',
      inputSchema: {
        domains: z
          .array(
            z.object({
              id: z.string().describe('领域 id（如 auth）'),
              name: z.string().optional().describe('显示名'),
              summary: z.string().optional().describe('一句话职责'),
              purpose: z.string().optional().describe('业务目的'),
              members: z
                .array(
                  z.object({
                    unitId: z.string().describe('代码单元 id'),
                    file: z.string().describe('相对工程根的文件路径'),
                    stack: z.string().optional().describe('java/python/vue/react'),
                    projectId: z.string().optional(),
                    role: z.string().optional().describe('primary / secondary'),
                  }),
                )
                .describe('领域成员（代码单元）'),
              tables: z.array(z.string()).optional().describe('涉及的表 key'),
              rationale: z.string().optional().describe('划分理由 —— 人靠它判断对不对'),
              evidence: z.array(z.string()).optional().describe('支撑证据（路由、链接）'),
            }),
          )
          .describe('领域划分方案'),
      },
    },
    async ({ domains }) => {
      try {
        const index = await session.getCodial().proposeDomains(domains as never);
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  applied: false,
                  message: '提案已保存（草稿）。确认无误后调用 codial_apply_domains 生效。',
                  proposals: index.proposals?.map((d) => ({
                    id: d.id,
                    name: d.name,
                    members: d.members.length,
                    tables: d.tables?.length ?? 0,
                  })),
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `提交提案失败：${(err as Error).message}` }],
        };
      }
    },
  );

  server.registerTool(
    'codial_apply_domains',
    {
      title: '应用领域划分提案',
      description:
        '把提案变成生效的领域划分（写入 codial/domains.json）。' +
        '★ 只有在人确认提案无误后才调用。历史版本靠 git 追踪，可回滚。',
      inputSchema: {
        confirmedBy: z.string().optional().describe('确认人：human 或 agent（默认 agent）'),
      },
    },
    async ({ confirmedBy }) => {
      const domains = await session.getCodial().applyDomains((confirmedBy as 'human' | 'agent') ?? 'agent');
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              { applied: true, domains: domains.map((d) => ({ id: d.id, members: d.members.length })) },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // ── 扫描（会写 facts.json）──
  server.registerTool(
    'codial_classify_queue',
    {
      title: '获取待分类/低置信度队列',
      description:
        '返回当前工作区中未分类（unclassified）、低置信度（low-confidence）、方法冲突或覆写过期的代码单元队列，供 Agent 批量精分类。',
      inputSchema: {},
    },
    async () => {
      const queue = await session.getCodial().classifyQueue();
      return { content: [{ type: 'text' as const, text: JSON.stringify(queue, null, 2) }] };
    },
  );

  server.registerTool(
    'codial_classify_explain',
    {
      title: '解释单元分类轨迹',
      description: '返回指定代码单元的完整分类判定轨迹（静态证据 + 覆写裁决 + 指纹状态）。',
      inputSchema: {
        unitId: z.string().describe('代码单元 id'),
      },
    },
    async ({ unitId }) => {
      const trace = await session.getCodial().explainClassification(unitId);
      if (!trace) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `找不到代码单元 ${unitId}。` }],
        };
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify(trace, null, 2) }] };
    },
  );

  server.registerTool(
    'codial_plan_get',
    {
      title: '读取统一模块规划',
      description: '读取 codial/plan.json 中的模块规划（含已确认模块、提案与绑定关系，自动迁移旧版 domains.json）。',
      inputSchema: {},
    },
    async () => {
      const plan = await session.getCodial().getPlan();
      return { content: [{ type: 'text' as const, text: JSON.stringify(plan, null, 2) }] };
    },
  );

  server.registerTool(
    'codial_unit_source',
    {
      title: '读取代码单元源码片段',
      description:
        '按 unitId（及可选 method）读取工作区源码片段，供 Agent 判断多态实现、MQ/事件、动态路由等链路关系。',
      inputSchema: {
        unitId: z.string().describe('代码单元 id'),
        method: z.string().optional().describe('可选方法名，传入时定位到该方法附近'),
        maxLines: z.number().int().min(10).max(600).optional().describe('最大返回行数，默认 200'),
      },
    },
    async ({ unitId, method, maxLines }) => {
      const res = await session.getCodial().unitSource(unitId, { method, maxLines });
      if (!res) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `找不到代码单元或源码文件: ${unitId}。` }],
        };
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify(res, null, 2) }] };
    },
  );

  server.registerTool(
    'codial_overlay_diff',
    {
      title: '查看 Agent 增强层差异',
      description:
        '返回当前工作区中 overrides.json 与 chainOverrides.json 相对于纯静态扫描的差异清单（已生效与待确认草稿）。',
      inputSchema: {},
    },
    async () => {
      const diff = await session.getCodial().overlayDiff();
      return { content: [{ type: 'text' as const, text: JSON.stringify(diff, null, 2) }] };
    },
  );

  if (includeWrite) {
    server.registerTool(
      'codial_plan_propose',
      {
        title: '提交模块规划提案',
        description: '结合开发者意图提交模块规划草稿提案（写入 codial/plan.json 的 proposals，不直接覆盖已确认模块）。',
        inputSchema: {
          modules: z
            .array(
              z.object({
                id: z.string(),
                name: z.string().optional(),
                summary: z.string().optional(),
                purpose: z.string().optional(),
                next: z.string().optional(),
                owner: z.string().optional(),
                notes: z.string().optional(),
                paths: z.array(z.string()).optional(),
                tables: z.array(z.string()).optional(),
                dependsOn: z.array(z.string()).optional(),
                rationale: z.string().optional(),
                evidence: z.array(z.string()).optional(),
                members: z
                  .array(
                    z.object({
                      unitId: z.string(),
                      file: z.string(),
                      stack: z.string().optional(),
                      projectId: z.string().optional(),
                      belong: z.enum(['primary', 'secondary']).optional(),
                    }),
                  )
                  .default([]),
              }),
            )
            .describe('模块规划提案列表'),
        },
      },
      async ({ modules }) => {
        const plan = await session.getCodial().proposePlan(modules as never);
        return { content: [{ type: 'text' as const, text: JSON.stringify(plan, null, 2) }] };
      },
    );

    server.registerTool(
      'codial_plan_apply',
      {
        title: '确认模块规划提案',
        description: '将 codial/plan.json 中的 proposals 确认生效，并投影至只读的 facts.modules。',
        inputSchema: {
          confirmedBy: z.enum(['agent', 'human']).optional(),
        },
      },
      async ({ confirmedBy }) => {
        const plan = await session.getCodial().applyPlan(confirmedBy ?? 'agent');
        return { content: [{ type: 'text' as const, text: JSON.stringify(plan, null, 2) }] };
      },
    );

    server.registerTool(
      'codial_classify_units',
      {
        title: '写入 Agent/人工 分类裁决',
        description:
          '将 Agent 或人工对代码单元/方法的分类裁决持久化到 codial/overrides.json 并同步更新 facts.json（后续重扫自动回放且不被静态规则覆盖）。',
        inputSchema: {
          decisions: z
            .array(
              z.object({
                target: z.object({
                  unitId: z.string().describe('代码单元 id'),
                  method: z.string().optional().describe('可选方法名'),
                }),
                role: z.object({
                  category: z.enum(['data', 'component', 'support', 'unclassified']),
                  layer: z.enum(['entry', 'function', 'foundation']).optional(),
                  foundationKind: z.enum(['storage', 'cache', 'mq', 'remote']).optional(),
                  supportKind: z.enum(['utility', 'config', 'unknown']).optional(),
                }),
                source: z.enum(['agent', 'human']).default('agent'),
                step: z.string().default('agent:classify'),
                reason: z.string().optional(),
                evidence: z
                  .array(
                    z.object({
                      kind: z.enum([
                        'annotation',
                        'io',
                        'structure',
                        'graph',
                        'inheritance',
                        'topology',
                        'method',
                        'override',
                      ]),
                      value: z.string(),
                      file: z.string().optional(),
                      line: z.number().optional(),
                    }),
                  )
                  .default([]),
                confidence: z.number().min(0).max(1).default(0.95),
              }),
            )
            .describe('分类裁决列表'),
        },
      },
      async ({ decisions }) => {
        const res = await session.getCodial().applyClassificationDecisions(decisions as never);
        return { content: [{ type: 'text' as const, text: JSON.stringify(res, null, 2) }] };
      },
    );

    server.registerTool(
      'codial_classify_revert',
      {
        title: '撤销分类覆写',
        description: '从 codial/overrides.json 中移除指定单元或方法的覆写裁决。',
        inputSchema: {
          targets: z
            .array(
              z.object({
                unitId: z.string().describe('代码单元 id'),
                method: z.string().optional().describe('可选方法名'),
              }),
            )
            .describe('待撤销的目标列表'),
        },
      },
      async ({ targets }) => {
        const res = await session.getCodial().revertClassificationDecisions(targets);
        return { content: [{ type: 'text' as const, text: JSON.stringify(res, null, 2) }] };
      },
    );

    server.registerTool(
      'codial_chain_propose',
      {
        title: '提交链路与关系增强提案',
        description:
          '向 codial/chainOverrides.json 提交链路增强草稿（add_edge 隐式补边 / mute_edge 噪音边屏蔽 / set_chain_role 主干旁挂调整 / bind_counterpart 跨端绑定），不污染 facts.json，需 codial_chain_apply 后生效。',
        inputSchema: {
          batchId: z.string().optional().describe('可选批次 id，便于后续按批生效或撤销'),
          patches: z
            .array(
              z.object({
                id: z.string().describe('补丁唯一 id'),
                op: z.enum(['add_edge', 'mute_edge', 'set_chain_role', 'bind_counterpart']),
                from: z.string().optional().describe('add_edge / mute_edge 起点 unitId'),
                to: z.string().optional().describe('add_edge / mute_edge 终点 unitId'),
                kind: z.enum(['http', 'table', 'code', 'project']).optional(),
                via: z.string().optional().describe('边依据（如 mq:order.paid / impl:Alipay）'),
                note: z.string().optional(),
                chainId: z.string().optional().describe('set_chain_role 限定链路 id'),
                unitId: z.string().optional().describe('set_chain_role 目标 unitId'),
                chainRole: z.enum(['trunk', 'satellite']).optional(),
                fromChainId: z.string().optional().describe('bind_counterpart 起点 chainId'),
                toChainId: z.string().optional().describe('bind_counterpart 终点 chainId'),
                source: z.enum(['agent', 'human']).default('agent'),
                reason: z.string().optional(),
                evidence: z.array(z.string()).optional(),
                confidence: z.number().min(0).max(1).optional(),
                gitCommit: z.string().optional(),
                sourceHash: z.string().optional(),
              }),
            )
            .describe('链路与关系补丁列表'),
        },
      },
      async ({ patches, batchId }) => {
        const res = await session.getCodial().proposeChainPatches(patches as never, batchId);
        return { content: [{ type: 'text' as const, text: JSON.stringify(res, null, 2) }] };
      },
    );

    server.registerTool(
      'codial_chain_apply',
      {
        title: '应用链路与关系增强提案',
        description:
          '将 codial/chainOverrides.json 中的 proposals 确认生效，并刷新工作区链路投影（支持按 batchId 局部生效）。',
        inputSchema: {
          batchId: z.string().optional().describe('可选批次 id；不填则应用全部 proposals'),
        },
      },
      async ({ batchId }) => {
        const res = await session.getCodial().applyChainPatches(batchId);
        return { content: [{ type: 'text' as const, text: JSON.stringify(res, null, 2) }] };
      },
    );

    server.registerTool(
      'codial_chain_revert',
      {
        title: '撤销链路与关系增强补丁',
        description:
          '从 codial/chainOverrides.json 中撤销指定补丁（按 patchIds / batchId / unitId），并刷新工作区链路恢复基准。',
        inputSchema: {
          patchIds: z.array(z.string()).optional().describe('要撤销的补丁 id 列表'),
          batchId: z.string().optional().describe('按批次撤销'),
          unitId: z.string().optional().describe('撤销涉及该 unitId 的全部链路补丁'),
          includeProposals: z.boolean().optional().describe('是否同时清理未应用的 proposals'),
        },
      },
      async (filter) => {
        const res = await session.getCodial().revertChainPatches(filter);
        return { content: [{ type: 'text' as const, text: JSON.stringify(res, null, 2) }] };
      },
    );
  }

  // ── 扫描（会写 facts.json）──
  server.registerTool(
    'codial_scan',
    {
      title: '扫描工程',
      description:
        '重新扫描工作区里的工程，刷新 facts.json。' +
        '只写派生文件（codial/facts.json），不会覆盖人写的需求和规范。',
      inputSchema: {
        projects: z.array(z.string()).optional().describe('只扫这些工程 id'),
        stacks: z.array(z.string()).optional().describe('只扫这些技术栈（java/python/vue）'),
      },
    },
    async ({ projects, stacks }) => {
      try {
        const facts = await session.getCodial().scan({
          projects,
          stacks: stacks as never,
        });
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  units: facts.units?.length ?? 0,
                  projects: (facts.projects ?? []).map((p) => ({
                    id: p.id,
                    units: p.unitCount,
                    routes: p.routeCount,
                    tables: p.tableCount,
                    errors: p.errors,
                  })),
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `扫描失败：${(err as Error).message}` }],
        };
      }
    },
  );
}

/**
 * 启动 MCP Server（stdio 传输）。
 *
 * ★ IDE 通过 stdio 启动这个进程，所以：
 *   - stdout 只能输出协议消息，日志必须走 stderr；
 *   - 必须先解析工作区，再开始服务。
 */
export async function startMcpServer(options: McpServerOptions = {}): Promise<void> {
  const root = options.root ?? (await resolveWorkspaceRoot());
  const { server } = createMcpServer({ ...options, root });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[codial] MCP server ready (workspace: ${root})`);
}
