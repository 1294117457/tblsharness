import type { Server, IncomingMessage, ServerResponse } from 'node:http';
import type { FSWatcher } from 'node:fs';
import type { ConnectionProfile } from '../../kernel/connection/profile.js';
import type { Codial } from '../../kernel/codial.js';
import type { RelationDensity, RelationDetail } from '../../kernel/views/relations.js';
import { flagsFromQuery } from '../../kernel/views/relations.js';
import type { DetailFlags } from '../../kernel/views/relations.js';
import { StaleFactsError } from '../../kernel/store/factsStore.js';
import { createInstanceId, registerInstance, unregisterInstance } from './daemon.js';
import type { PickAnchor } from './contract.js';

function parsePickAnchor(raw: unknown): PickAnchor | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const x = Number((raw as { x?: unknown }).x);
  const y = Number((raw as { y?: unknown }).y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * ★★★ v12：信息密度参数归一化。
 *
 *   ★ 老客户端会传 `?depth=1|2|3` —— 这里做一次友好映射，
 *     免得老链接直接 400 或者行为诡异。
 */
function normalizeDensity(raw: string | null): RelationDensity {
  if (raw === 'compact' || raw === 'standard' || raw === 'full') return raw;
  // ★ 兼容老的 `depth` —— 1→精简 2→标准 3→完整
  if (raw === '1') return 'compact';
  if (raw === '3') return 'full';
  return 'standard';
}

/**
 * ★★★ v16.2：**显示层级**参数归一化。
 *
 *   ★ 五档：chain / flow / dense / class / full
 *     —— `dense` 是「完整信息 + 仍然按方法看」的档位。
 *
 *   ★ 传了就用它；没传 → `undefined` → 内核按 `density` 推导。
 */
function normalizeDetail(raw: string | null): RelationDetail | undefined {
  if (
    raw === 'chain' ||
    raw === 'flow' ||
    raw === 'dense' ||
    raw === 'class' ||
    raw === 'full'
  ) {
    return raw;
  }
  return undefined;
}

/**
 * ★★★ v29：**显示开关（位掩码）**参数解析。
 *
 *   ★ 格式：`?detail=method|data|support|helper|fields`
 *     —— 竖线分隔，每个开关一个词。
 *
 *   ★ 与旧的五档**共存**：
 *     · 五档（`chain` / `flow` / ...）→ 走 `normalizeDetail`（旧路径）
 *     · 位掩码（含 `|` 或含已知开关名）→ 走 `flagsFromQuery`（新路径）
 *
 *   ★ 为什么不合并成一个参数：
 *     `detail` 这个参数名已经被五档占用了，
 *     换个名字（`flags=`）会让老客户端 404。
 *     同一个参数、按**内容**分流最省事。
 *
 *   ★ 解析不出来 → undefined → 内核按 `density` 推导（旧行为）。
 */
function parseDetailFlags(raw: string | null): DetailFlags | undefined {
  if (!raw) return undefined;
  // ★ 五档 —— 不是位掩码
  if (normalizeDetail(raw)) return undefined;
  return flagsFromQuery(raw);
}

/**
 * 内核的 HTTP 服务层 —— 供 Web 插件（或其它客户端）调用。
 *
 * ★ 这是 ② 号暴露方式：纯序列化层。
 *   所有业务逻辑都在 kernel/ 里（kernel/codial.ts），
 *   这里只做「HTTP ↔ 门面」的映射。
 *
 * ★ 工作区是一等抽象：
 *   - 启动时指定工作区目录；
 *   - Web 端可切换工作区、管理工作区里的工程。
 */

/** 启动 HTTP 服务。 */
export async function startServer(options: {
  root: string;
  port?: number;
  host?: string;
  staticDir?: string;
  /** 允许的工作区目录白名单；不传则允许任意存在的目录 */
  allowedRoots?: string[];
}): Promise<Server> {
  const http = await import('node:http');
  const fs = await import('node:fs/promises');
  const fsSync = await import('node:fs');
  const path = await import('node:path');
  const { createCodial } = await import('../../kernel/codial.js');

  let currentRoot = path.resolve(options.root);
  let codial = createCodial(currentRoot);
  const allowed = options.allowedRoots?.map((r) => path.resolve(r));
  // 当前工作区自动进入注册表
  await codial.registerWorkspace(currentRoot);

  // ── SSE 实时推送：监听 <workspace>/codial/ 产物变更（如 MCP 写入 overrides / facts / plan）──
  const WATCHED_WORKSPACE_FILES = new Set([
    'workspace.json',
    'facts.json',
    'overrides.json',
    'chainOverrides.json',
    'plan.json',
    'domains.json',
    'links.json',
  ]);
  const sseClients = new Set<ServerResponse>();
  let watcher: FSWatcher | undefined;
  let watchDebounce: NodeJS.Timeout | undefined;
  const pendingChangedFiles = new Set<string>();

  const broadcastWorkspaceChanged = () => {
    if (!pendingChangedFiles.size || !sseClients.size) {
      pendingChangedFiles.clear();
      return;
    }
    const payload = JSON.stringify({
      type: 'workspace-changed',
      root: currentRoot,
      files: [...pendingChangedFiles],
      at: new Date().toISOString(),
    });
    pendingChangedFiles.clear();
    for (const client of sseClients) {
      try {
        client.write(`event: workspace-changed\ndata: ${payload}\n\n`);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const resetWatcher = (root: string) => {
    if (watchDebounce) {
      clearTimeout(watchDebounce);
      watchDebounce = undefined;
    }
    pendingChangedFiles.clear();
    if (watcher) {
      watcher.close();
      watcher = undefined;
    }
    if (!root) return;
    const codialDir = path.join(root, 'codial');
    if (!fsSync.existsSync(codialDir)) return;
    try {
      watcher = fsSync.watch(codialDir, (_eventType, filename) => {
        const name = typeof filename === 'string' ? filename : '';
        if (!name || name.endsWith('.tmp') || !WATCHED_WORKSPACE_FILES.has(name)) return;
        pendingChangedFiles.add(name);
        if (watchDebounce) clearTimeout(watchDebounce);
        watchDebounce = setTimeout(broadcastWorkspaceChanged, 250);
        watchDebounce.unref?.();
      });
      watcher.on('error', () => {
        watcher?.close();
        watcher = undefined;
      });
    } catch {
      // 忽略不支持 fs.watch 的受限文件系统
    }
  };

  resetWatcher(currentRoot);

  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(': ping\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 30_000);
  heartbeat.unref?.();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = decodeURIComponent(url.pathname);

      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });
        res.write(`event: ready\ndata: ${JSON.stringify({ root: currentRoot })}\n\n`);
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname, url.searchParams, {
          getRoot: () => currentRoot,
          getCodial: () => codial,
          setRoot: async (root: string) => {
            const abs = path.resolve(root);
            if (allowed && !allowed.some((a) => a === abs || abs.startsWith(`${a}${path.sep}`))) {
              throw new Error(`工作区路径不在白名单中：${abs}`);
            }
            const stat = await fs.stat(abs).catch(() => null);
            if (!stat?.isDirectory()) throw new Error(`目录不存在：${abs}`);
            currentRoot = abs;
            codial = createCodial(abs);
            await codial.registerWorkspace(abs);
            resetWatcher(abs);
            return abs;
          },
          listWorkspaces: async () => {
            const fsMod = await import('node:fs/promises');
            const index = await codial.listRegisteredWorkspaces();
            const result: {
              id: string;
              name: string;
              path: string;
              activeId?: string;
              hasWorkspace: boolean;
            }[] = [];
            for (const w of index.workspaces) {
              const stat = await fsMod.stat(w.path).catch(() => null);
              if (!stat?.isDirectory()) continue;
              result.push({
                id: w.id,
                name: w.name,
                path: w.path,
                activeId: index.activeId,
                hasWorkspace: await fsMod.stat(path.join(w.path, 'codial', 'workspace.json'))
                  .then(() => true).catch(() => false),
              });
            }
            return result;
          },
          registerWorkspace: async (root: string, name?: string) => {
            const abs = path.resolve(root);
            if (allowed && !allowed.some((a) => a === abs || abs.startsWith(`${a}${path.sep}`))) {
              throw new Error(`工作区路径不在白名单中：${abs}`);
            }
            const stat = await fs.stat(abs).catch(() => null);
            if (!stat?.isDirectory()) throw new Error(`目录不存在：${abs}`);
            return codial.registerWorkspace(abs, name);
          },
          unregisterWorkspace: async (idOrPath: string) => {
            const index = await codial.unregisterWorkspace(idOrPath);
            // ★ 删掉的正是当前工作区 → 清空当前上下文，前端内容随之清空。
            //   不清的话 currentRoot 还指着旧目录，所有内容接口仍在返回老数据，
            //   用户看到「工作区没了但内容还在」。
            const stillRegistered = index.workspaces.some(
              (w) => path.resolve(w.path) === path.resolve(currentRoot),
            );
            if (!stillRegistered) {
              // 保留一个占位 codial（root 为空），内容接口由 handleApi 的守卫拦掉
              currentRoot = '';
              codial = createCodial(process.cwd());
              resetWatcher('');
            }
            return index;
          },
          reorderWorkspaces: async (ids: string[]) => codial.reorderWorkspaces(ids),
          createWorkspace: async (baseDir?: string, name?: string) => {
            const os = await import('node:os');
            const base = baseDir ?? path.join(os.homedir(), 'Codial-Workspaces');
            const result = await codial.createWorkspace(base, name);
            return { root: result.root, name: result.name, id: result.id };
          },
        });
        return;
      }

      // ── 静态文件 ──
      if (options.staticDir) {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const filePath = path.resolve(options.staticDir, rel);
        if (!filePath.startsWith(path.resolve(options.staticDir))) {
          res.writeHead(403).end('Forbidden');
          return;
        }
        try {
          const content = await fs.readFile(filePath);
          const ext = path.extname(filePath);
          const mime: Record<string, string> = {
            '.html': 'text/html; charset=utf-8',
            '.js': 'text/javascript; charset=utf-8',
            '.css': 'text/css; charset=utf-8',
            '.json': 'application/json; charset=utf-8',
            '.svg': 'image/svg+xml',
            '.ico': 'image/x-icon',
            '.wasm': 'application/wasm',
          };
          res.writeHead(200, { 'Content-Type': mime[ext] ?? 'application/octet-stream' });
          res.end(content);
          return;
        } catch {
          if (!path.extname(rel)) {
            const index = await fs.readFile(path.join(options.staticDir, 'index.html'));
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(index);
            return;
          }
        }
      }
      res.writeHead(404).end('Not found');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  });

  const port = options.port ?? 3780;
  const host = options.host ?? '127.0.0.1';
  await new Promise<void>((resolve) => server.listen(port, host, resolve));

  // ── 注册到本机服务注册表（服务发现）──
  const instanceId = createInstanceId();
  await registerInstance({
    id: instanceId,
    pid: process.pid,
    port,
    host,
    root: currentRoot,
  }).catch(() => {
    // 注册失败不影响服务本身（只影响发现）
  });

  // 退出时注销，避免留下死实例；并释放 watcher 与 SSE 连接
  const closeSse = () => {
    clearInterval(heartbeat);
    resetWatcher('');
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // 忽略已关闭连接
      }
    }
    sseClients.clear();
  };
  server.on('close', closeSse);

  const cleanup = () => {
    closeSse();
    void unregisterInstance(instanceId).catch(() => {});
  };
  process.once('exit', cleanup);
  process.once('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });

  console.log(`[codial] server listening on http://${host}:${port} (workspace: ${currentRoot})`);
  return server;
}

interface ApiContext {
  getRoot(): string;
  getCodial(): Codial;
  setRoot(root: string): Promise<string>;
  listWorkspaces(): Promise<{
    id: string;
    name: string;
    path: string;
    activeId?: string;
    hasWorkspace: boolean;
  }[]>;
  registerWorkspace(root: string, name?: string): Promise<unknown>;
  unregisterWorkspace(idOrPath: string): Promise<unknown>;
  reorderWorkspaces(ids: string[]): Promise<unknown>;
  createWorkspace(
    baseDir?: string,
    name?: string,
  ): Promise<{ root: string; name: string; id: string }>;
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * ★ 当前没有工作区时，各内容接口该返回什么「空」。
 *
 *   没有工作区 ≠ 接口报错 —— 前端要能正常渲染「空状态」。
 *   所以这里按接口形状给出对应的空壳，而不是一律 404 或老数据。
 */
function emptyFor(pathname: string): unknown {
  switch (pathname) {
    case '/api/projects':
      return [];
    case '/api/units':
    case '/api/modules':
    case '/api/facts':
    case '/api/graph':
    case '/api/drift':
    case '/api/requirements':
    case '/api/links':
    case '/api/bindings':
      return [];
    case '/api/status':
      return {
        project: '',
        projects: [],
        modules: [],
        totals: { projects: 0, modules: 0, tables: 0, routes: 0, units: 0 },
      };
    case '/api/taxonomy':
      return { dimension: 'cluster', groups: [], total: 0 };
    case '/api/entries':
      return [];
    case '/api/chains':
      return [];
    case '/api/domains':
      return { version: 1, domains: [], proposals: [] };
    case '/api/search':
      return [];
    case '/api/databases':
      return [];
    case '/api/snapshots':
      return [];
    case '/api/tables':
      return [];
    default:
      return {};
  }
}

/** 这些接口在没有工作区时仍然有意义（工作区管理本身）。 */
const WORKSPACE_AGNOSTIC = new Set([
  '/api/health',
  '/api/workspaces',
  '/api/workspaces/create',
  '/api/workspaces/update',
  '/api/workspaces/remove',
  '/api/workspaces/reorder',
  '/api/workspace',
  '/api/directories',
  '/api/pick/directory',
  '/api/pick/file',
  '/api/drivers',
]);

/**
 * ★★★ 内容类接口 —— 事实层过期时返回 409（而不是 500）。
 *
 *   ★ 为什么是 409 而不是 500：
 *     500 = 服务坏了（前端只能显示「出错了」）；
 *     409 = 「事实层是旧版的，请重新扫描」——
 *     这是一个**可恢复的业务状态**，前端应该引导用户点「重新扫描」。
 *
 *   ★ 为什么 `/api/scan` 不在名单里（死锁修复）：
 *     扫描是**唯一**能把过期事实层修好的操作。
 *     如果扫描自己也返回 409，前端的「重新扫描」按钮就永远修不好问题 ——
 *     用户只能手动去删 facts.json。
 */
const STALE_FACTS_EXEMPT = new Set(['/api/scan']);

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  params: URLSearchParams,
  ctx: ApiContext,
): Promise<void> {
  const json = (status: number, data: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  };

  // ★ 没有当前工作区 → 内容类接口一律返回「空壳」，前端据此清空界面。
  if (!ctx.getRoot() && !WORKSPACE_AGNOSTIC.has(pathname)) {
    return json(200, emptyFor(pathname));
  }

  const codial = ctx.getCodial();

  try {
    return await dispatchApi(req, pathname, params, ctx, json, codial);
  } catch (err) {
    // ★ 事实层过期 → 409（可恢复，提示重扫），别当 500 报。
    if (err instanceof StaleFactsError && !STALE_FACTS_EXEMPT.has(pathname)) {
      return json(409, {
        error: err.message,
        code: 'STALE_FACTS',
        foundVersion: err.foundVersion,
        expectedVersion: err.expectedVersion,
      });
    }
    throw err;
  }
}

/** 实际的 API 分发。 */
async function dispatchApi(
  req: IncomingMessage,
  pathname: string,
  params: URLSearchParams,
  ctx: ApiContext,
  json: (status: number, data: unknown) => void,
  codial: Codial,
): Promise<void> {
  switch (pathname) {
    // ── 探活（服务发现用）──
    case '/api/health':
      return json(200, {
        ok: true,
        root: ctx.getRoot(),
        pid: process.pid,
        uptime: Math.round(process.uptime()),
      });

    // ── 工作区切换 ──
    case '/api/workspace':
      if (req.method === 'POST') {
        const body = await readBody(req);
        try {
          return json(200, { root: await ctx.setRoot(String(body.root ?? '')) });
        } catch (err) {
          return json(400, { error: (err as Error).message });
        }
      }
      // ★ 当前工作区被删了 → root 为空，前端据此清空所有内容
      if (!ctx.getRoot()) {
        return json(200, { root: '', workspace: { name: '' } });
      }
      return json(200, { root: ctx.getRoot(), workspace: await codial.workspace() });

    case '/api/workspaces':
      if (req.method === 'POST') {
        const body = await readBody(req);
        try {
          const root = String(body.root ?? '');
          return json(200, await ctx.registerWorkspace(root, body.name ? String(body.name) : undefined));
        } catch (err) {
          return json(400, { error: (err as Error).message });
        }
      }
      return json(200, await ctx.listWorkspaces());

    // ★ 新建默认工作区 —— 目录 + codial/ 骨架一步到位（不要求目录已存在）。
    case '/api/workspaces/create': {
      const body = req.method === 'POST' ? await readBody(req) : {};
      try {
        const baseDir = body.baseDir ? String(body.baseDir) : undefined;
        const name = body.name ? String(body.name) : undefined;
        const result = await ctx.createWorkspace(baseDir, name);
        return json(200, result);
      } catch (err) {
        return json(400, { error: (err as Error).message });
      }
    }

    case '/api/workspaces/update': {
      const body = await readBody(req);
      try {
        return json(200, await codial.renameWorkspace(String(body.id ?? ''), String(body.name ?? '')));
      } catch (err) {
        return json(400, { error: (err as Error).message });
      }
    }

    case '/api/workspaces/remove': {
      const body = await readBody(req);
      try {
        return json(200, await ctx.unregisterWorkspace(String(body.id ?? body.path ?? '')));
      } catch (err) {
        return json(400, { error: (err as Error).message });
      }
    }

    // ★ 重排工作区顺序（拖拽排序）—— ids 是完整的新顺序。
    case '/api/workspaces/reorder': {
      const body = await readBody(req);
      const ids = Array.isArray(body.ids) ? body.ids.map((x) => String(x)) : [];
      try {
        return json(200, await ctx.reorderWorkspaces(ids));
      } catch (err) {
        return json(400, { error: (err as Error).message });
      }
    }

    case '/api/workspace/init':
      return json(200, await codial.init());

    case '/api/workspace/rename': {
      const body = await readBody(req);
      try {
        const cfg = await codial.workspace();
        cfg.name = String(body.name ?? cfg.name);
        await codial.writeWorkspace(cfg);
        return json(200, cfg);
      } catch (err) { return json(400, { error: (err as Error).message }); }
    }

    // ── 工程（工作区内）──
    case '/api/projects':
      if (req.method === 'POST') {
        const body = await readBody(req);
        try {
          await codial.addProject({
            id: body.id ? String(body.id) : undefined,
            name: body.name ? String(body.name) : undefined,
            path: String(body.path ?? ''),
            stacks: body.stacks as string[] | undefined,
          });
          return json(200, await codial.listWorkspaceProjects());
        } catch (err) {
          return json(400, { error: (err as Error).message });
        }
      }
      return json(200, await codial.listWorkspaceProjects());

    case '/api/projects/remove': {
      const body = await readBody(req);
      try {
        await codial.removeProject(String(body.id ?? ''));
        return json(200, await codial.listWorkspaceProjects());
      } catch (err) {
        return json(400, { error: (err as Error).message });
      }
    }

    case '/api/units':
      return json(200, await codial.listUnits({
        projectId: params.get('projectId') ?? undefined,
        moduleId: params.get('moduleId') ?? undefined,
      }));
    case '/api/bindings':
      if (req.method === 'POST') {
        const body = await readBody(req);
        try {
          await codial.confirmModule({
            moduleId: String(body.moduleId ?? ''),
            unitId: body.unitId ? String(body.unitId) : undefined,
            tableKey: body.tableKey ? String(body.tableKey) : undefined,
            reason: body.reason ? String(body.reason) : undefined,
            evidence: Array.isArray(body.evidence) ? body.evidence.map(String) : undefined,
            confirmedBy: body.confirmedBy === 'human' ? 'human' : 'agent',
          });
          return json(200, await codial.listBindings());
        } catch (err) {
          return json(400, { error: (err as Error).message });
        }
      }
      return json(200, await codial.listBindings());

    // ── 工程数据 ──
    case '/api/status':
      return json(200, await codial.status());
    case '/api/modules':
      return json(200, await codial.listModules());
    case '/api/facts':
      return json(200, await codial.facts());
    case '/api/graph':
      return json(200, await codial.graph());
    case '/api/drift':
      return json(200, await codial.check());
    case '/api/requirements':
      return json(200, await codial.listRequirements());
    case '/api/search':
      return json(200, await codial.search(params.get('q') ?? ''));

    // ── 粗分类（规则引擎，无语义）──
    case '/api/taxonomy': {
      const dimension = params.get('dimension');
      const taxonomy = await codial.taxonomy();
      // ★ 不指定维度 → 只返回主维度（候选域）——
      //   全部维度加起来上百组，前端/Agent 拿到的都是噪音。
      if (!dimension) {
        const primary = taxonomy.dimensions.find((d) => d.primary)?.id ?? 'cluster';
        return json(200, {
          dimension: primary,
          groups: taxonomy.groups.filter((g) => g.dimension === primary),
          total: taxonomy.groups.filter((g) => g.dimension === primary).length,
        });
      }
      return json(200, {
        dimension,
        groups: taxonomy.groups.filter((g) => g.dimension === dimension),
      });
    }

    // ── 关系边（贯穿前后端数据库）──
    case '/api/links': {
      const kind = params.get('kind');
      const unitId = params.get('unitId');
      let links = await codial.links(kind ? { kind: kind as never } : undefined);
      if (unitId) links = links.filter((l) => l.from === unitId || l.to === unitId);
      return json(200, links);
    }

    // ── 入口 / 链路（分类的核心抓手）──
    case '/api/entries': {
      const facts = await codial.facts();
      let entries = facts.entries ?? [];
      const projectId = params.get('projectId');
      const kind = params.get('kind');
      if (projectId) entries = entries.filter((e) => e.projectId === projectId);
      if (kind) entries = entries.filter((e) => e.kind === kind);
      return json(200, entries);
    }

    case '/api/chains': {
      const facts = await codial.facts();
      let chains = facts.chains ?? [];
      const projectId = params.get('projectId');
      const chainId = params.get('chainId');
      const stack = params.get('stack');
      if (projectId) chains = chains.filter((c) => c.projectId === projectId);
      if (chainId) chains = chains.filter((c) => c.id === chainId);
      if (stack) chains = chains.filter((c) => c.stack === stack);
      return json(200, chains);
    }

    // ── 表结构（来自 tbls 快照）──
    //   ★ 含列名 / 类型 / 主键 / 外键 —— 代码扫描只能拿到「表名」，
    //   列信息必须靠 tbls 连库才有。
    case '/api/tables': {
      const dbId = params.get('dbId');
      const key = params.get('key');
      const tables = await codial.tables({
        dbId: dbId ?? undefined,
        key: key ?? undefined,
      });
      return json(200, tables);
    }

    // ── 统一规划层（codial/plan.json）──
    case '/api/plan': {
      const plan = await codial.getPlan();
      return json(200, plan);
    }

    case '/api/plan/propose': {
      if (req.method !== 'POST') return json(405, { error: 'method not allowed' });
      const body = await readBody(req);
      const modules = Array.isArray(body.modules) ? body.modules : [];
      const plan = await codial.proposePlan(modules as never);
      return json(200, plan);
    }

    case '/api/plan/apply': {
      if (req.method !== 'POST') return json(405, { error: 'method not allowed' });
      const body = await readBody(req);
      const confirmedBy = body.confirmedBy === 'human' ? 'human' : 'agent';
      const plan = await codial.applyPlan(confirmedBy);
      return json(200, plan);
    }

    // ── 领域层（Agent 语义划分，兼容路由，底层已统一至 plan.json）──
    case '/api/domains': {
      if (req.method === 'POST') {
        const body = await readBody(req);
        const index = await codial.proposeDomains((body.domains ?? []) as never);
        return json(200, { applied: false, proposals: index.proposals });
      }
      const index = await codial.domainIndex();
      return json(200, index);
    }

    case '/api/domains/apply': {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const domains = await codial.applyDomains(body.confirmedBy === 'human' ? 'human' : 'agent');
      return json(200, { applied: true, domains });
    }

    // ── 分类增强与人工/Agent 覆写 ──
    case '/api/classify/queue': {
      const queue = await codial.classifyQueue();
      return json(200, queue);
    }

    case '/api/classify/explain': {
      const unitId = params.get('unitId');
      if (!unitId) return json(400, { error: 'missing unitId' });
      const trace = await codial.explainClassification(unitId);
      if (!trace) return json(404, { error: `unit not found: ${unitId}` });
      return json(200, trace);
    }

    case '/api/classify/units': {
      if (req.method !== 'POST') return json(405, { error: 'method not allowed' });
      const body = await readBody(req);
      const decisions = Array.isArray(body.decisions) ? body.decisions : [];
      const result = await codial.applyClassificationDecisions(decisions as never);
      return json(200, result);
    }

    case '/api/classify/revert': {
      if (req.method !== 'POST') return json(405, { error: 'method not allowed' });
      const body = await readBody(req);
      const targets = Array.isArray(body.targets) ? body.targets : [];
      const result = await codial.revertClassificationDecisions(targets as never);
      return json(200, result);
    }

    case '/api/view/tree': {
      const projectId = params.get('projectId') ?? undefined;
      const tree = await codial.viewTree(projectId);
      return json(200, tree);
    }

    case '/api/profiles': {
      if (req.method === 'POST') {
        const body = await readBody(req);
        const saved = await codial.saveProfiles({
          genericOnly: typeof body.genericOnly === 'boolean' ? body.genericOnly : undefined,
          enabled:
            body.enabled && typeof body.enabled === 'object'
              ? (body.enabled as Record<string, boolean>)
              : undefined,
        });
        return json(200, saved);
      }
      return json(200, await codial.getProfiles());
    }

    case '/api/scan': {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const facts = await codial.scan({
        projects: body.projects as string[] | undefined,
        stacks: body.stacks as string[] | undefined,
        profiles: body.profiles as { genericOnly?: boolean; enabled?: Record<string, boolean> } | undefined,
      });
      return json(200, facts);
    }
    // ── 数据库连接（tbls 快照）──
    case '/api/drivers':
      return json(200, codial.drivers());

    case '/api/tbls/status': {
      const status = await codial.tblsStatus(params.get('tblsPath') ?? undefined);
      return json(200, status);
    }

    case '/api/directories': {
      const dir = await codial.listDirectories(params.get('cwd') ?? undefined);
      return json(200, dir);
    }

    // ── 原生系统对话框（浏览器拿不到真实路径，只能走服务端）──
    case '/api/pick/directory': {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const result = await codial.pickDirectory({
        startDir: body.startDir ? String(body.startDir) : undefined,
        title: body.title ? String(body.title) : undefined,
        anchor: parsePickAnchor(body.anchor),
      });
      return json(200, result);
    }

    case '/api/pick/file': {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const result = await codial.pickFile({
        startDir: body.startDir ? String(body.startDir) : undefined,
        title: body.title ? String(body.title) : undefined,
        filter: body.filter ? String(body.filter) : undefined,
        anchor: parsePickAnchor(body.anchor),
      });
      return json(200, result);
    }

    case '/api/connections/test': {
      const body = await readBody(req);
      try {
        return json(200, await codial.testConnection(body.profile as ConnectionProfile, {
          defaultSchema: body.defaultSchema ? String(body.defaultSchema) : undefined,
          include: Array.isArray(body.include) ? body.include.map(String) : undefined,
          exclude: Array.isArray(body.exclude) ? body.exclude.map(String) : undefined,
        }));
      } catch (err) {
        return json(400, { error: (err as Error).message });
      }
    }

    case '/api/connections/save': {
      const body = await readBody(req);
      try {
        const result = await codial.saveConnection({
          id: String(body.id ?? ''),
          profile: body.profile as ConnectionProfile,
          defaultSchema: body.defaultSchema ? String(body.defaultSchema) : undefined,
          include: Array.isArray(body.include) ? body.include.map(String) : undefined,
          exclude: Array.isArray(body.exclude) ? body.exclude.map(String) : undefined,
          tblsPath: body.tblsPath ? String(body.tblsPath) : undefined,
        });
        return json(200, result);
      } catch (err) {
        return json(400, { error: (err as Error).message });
      }
    }

    case '/api/databases':
      if (req.method === 'POST') {
        const body = await readBody(req);
        try {
          await codial.saveDatabase({
            id: String(body.id ?? ''),
            name: body.name ? String(body.name) : undefined,
            driver: body.driver ? String(body.driver) : undefined,
            dsnEnv: body.dsnEnv ? String(body.dsnEnv) : undefined,
            defaultSchema: body.defaultSchema ? String(body.defaultSchema) : undefined,
            tblsPath: body.tblsPath ? String(body.tblsPath) : undefined,
            include: Array.isArray(body.include) ? body.include.map(String) : undefined,
            exclude: Array.isArray(body.exclude) ? body.exclude.map(String) : undefined,
          });
          return json(200, await codial.listDatabases());
        } catch (err) { return json(400, { error: (err as Error).message }); }
      }
      return json(200, await codial.listDatabases());

    case '/api/databases/remove': {
      const body = await readBody(req);
      try {
        return json(200, await codial.removeDatabase(String(body.id ?? '')));
      } catch (err) { return json(400, { error: (err as Error).message }); }
    }

    case '/api/databases/snapshot': {
      const body = req.method === 'POST' ? await readBody(req) : {};
      try {
        return json(200, await codial.snapshotDatabase(String(body.id ?? '')));
      } catch (err) { return json(400, { error: (err as Error).message }); }
    }

    default: {
      if (pathname.startsWith('/api/connections/') && pathname.endsWith('/info')) {
        const id = decodeURIComponent(pathname.slice('/api/connections/'.length, -'/info'.length));
        try { return json(200, await codial.connectionInfo(id)); }
        catch (err) { return json(404, { error: (err as Error).message }); }
      }
      if (pathname.startsWith('/api/databases/') && pathname.endsWith('/snapshot')) {
        const id = decodeURIComponent(pathname.slice('/api/databases/'.length, -'/snapshot'.length));
        try { return json(200, await codial.databaseSnapshot(id)); }
        catch (err) { return json(404, { error: (err as Error).message }); }
      }
      if (pathname.startsWith('/api/context/')) {
        const moduleId = pathname.slice('/api/context/'.length);
        try {
          return json(200, await codial.context(moduleId));
        } catch (err) {
          return json(404, { error: (err as Error).message });
        }
      }
      // ★ 单元详情 —— 「点开一个类，看清它是什么」
      //   ★ pathname 已经被 decodeURIComponent 过（见 handleApi 入口），
      //     这里不要再解一次 —— 否则 id 里带 % 就会被解坏。
      if (pathname.startsWith('/api/units/')) {
        const unitId = pathname.slice('/api/units/'.length);
        const detail = await codial.unitDetail(unitId);
        if (!detail) return json(404, { error: `找不到单元 ${unitId}` });
        return json(200, detail);
      }
      // ★★★ 关联视图 —— 「选中任意一个点，看它连着什么」
      //   ★ pathname 已经被 decodeURIComponent 过（见 handleApi 入口），
      //     这里不要再解一次 —— 否则 id 里带 % 就会被解坏。
      //
      //   id 的前缀决定节点种类：
      //     entry:<entryId> → 入口
      //     table:<key>     → 表
      //     其它            → 代码单元
      if (pathname.startsWith('/api/relations/')) {
        // ★ 要 URL 解码 —— `table:agent_conversations` 里的冒号
        //   在路径里必须编码成 %3A，否则解码后会被当成路径分隔符。
        const centerId = decodeURIComponent(pathname.slice('/api/relations/'.length));
        // ★★★ v12：主控从「depth（跳数）」换成「density（信息密度）」
        //   ★ `depth` 参数仍然接受 —— 老客户端不至于崩，
        //     但它已经**不再决定**画布的主干形状。
        const density = normalizeDensity(params.get('density'));
        // ★★★ v16.2：显示层级 —— 新的一轴（`?detail=chain|flow|dense|class|full`）
        const detail = normalizeDetail(params.get('detail'));
        // ★★★ v29：显示开关位掩码（`?detail=method|data|fields`）
        //   ★ 与五档**共存** —— 按参数内容分流。
        const flags = parseDetailFlags(params.get('detail'));
        // ★ 旁挂依赖 —— `?injected=1` 才显示「注入了但没调的依赖」
        const showInjected = params.get('injected') === '1';
        const rawScope = params.get('scope');
        const scope = rawScope === 'impact' ? 'impact' : rawScope === 'core' ? 'core' : undefined;
        const view = await codial.relations(centerId, density, showInjected, detail, flags, scope);
        if (!view) return json(404, { error: `找不到节点 ${centerId}` });
        return json(200, view);
      }
      if (pathname.startsWith('/api/domain-view/')) {
        const domainId = decodeURIComponent(pathname.slice('/api/domain-view/'.length));
        const view = await codial.domainView(domainId);
        if (!view) return json(404, { error: `找不到领域 ${domainId}` });
        return json(200, view);
      }
      return json(404, { error: `未知 API：${pathname}` });
    }
  }
}
