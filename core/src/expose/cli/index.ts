/**
 * codial CLI —— 内核的第一公民入口（不依赖任何 IDE）。
 *
 * 命令：
 *   codial workspace list               列出所有工作区
 *   codial workspace add <name> <dir>   注册一个工作区目录
 *   codial workspace create <name> [dir] 新建默认工作区（目录 + codial/ 骨架）
 *   codial workspace remove <id|dir>    注销（不删目录）
 *   codial workspace use <id|dir>       设为最近打开
 *   codial init                         初始化当前工作区骨架
 *   codial scan
 *   codial graph
 *   codial context <module>
 *   codial project
 *   codial check
 *   codial status
 *   codial search <query>
 *   codial serve [--port 3780] [--static <dir>] [--no-static] [--allow-root <dir>]
 *   codial add-project <id> <path> [--name <name>] 添加工程到工作区
 *   codial remove-project <id>            从工作区移除工程
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import { createCodial } from '../../kernel/codial.js';
import { moduleDir } from './moduleDir.js';

/** 打印帮助。 */
function help(): void {
  console.log(`codial — 工程上下文协议工具（工作区版）

最常用：
  codial serve                     ★ 启动内核 + Web（自动定位工作区与静态资源）
  codial dev                       ★ 启动内核 + Vite 开发服务器（前端热更新）

暴露方式（同一份内核，三种接法）：
  ① 进程内库   import { createCodial } from '@dustporridge/codial-core'
  ② HTTP       codial serve  +  import { CodialClient } from '@dustporridge/codial-core/http/client'
  ③ MCP        codial mcp    +  IDE 里直接给 Agent 用（stdio）

    ★ 所有客户端（Web / IDE 插件 / Electron）统一走 ② HTTP。
    ★ 内核**不认识**任何客户端 —— 每个客户端产物自带一份内核副本，
      由它的 bin 注入 --static 指向自己的界面产物。

工作区：
  codial workspace list                  列出所有工作区
  codial workspace add <name> <dir>      注册一个工作区目录
  codial workspace create <name> [dir]   新建默认工作区（目录 + codial/ 骨架）
  codial workspace remove <id|dir>       注销（不删目录）
  codial workspace use <id|dir>          设为最近打开

内容：
  codial init                           初始化 codial/ 骨架
  codial add-project <id> <path> [--name <name>]  添加工程到工作区
  codial remove-project <id>             从工作区移除工程
  codial scan                            扫描工作区 → facts.json
  codial graph                           模块交互边图
  codial context <module>                ★ 生成模块上下文包（Agent 冷启动入口）
  codial project                         派生 docs/Codial/*.md（人读视图）
  codial check                           一致性校验
  codial status                          工作区进度看板
  codial search <query>                  搜索工程/模块/代码/表/需求

服务：
  codial serve [--port 3780] [--static <web-dist>] [--no-static] [--allow-root <dir>]
  codial dev   [--port 3780]
  codial mcp   [--root <workspace>]

开发：
  npm run dev -- serve --root <workspace>     用 tsx 直接跑 TS（免 build）
  npm run dev -- serve --no-static            只提供 /api，前端走 Vite

工作区目录用 --root <dir> 指定；不指定时取「最近打开的工作区」。
`);
}

/** CLI 主入口。 */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...args] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    help();
    return 0;
  }

  const root = findRootOption(args);
  const codial = createCodial(root);

  try {
    switch (command) {
      case 'workspace': {
        const action = args[0] ?? 'list';
        const index = await codial.listRegisteredWorkspaces();
        if (action === 'list') {
          console.log(`工作区注册表：${codial.paths.workspaceIndexFile}`);
          for (const w of index.workspaces) {
            console.log(`  ${w.id} | ${w.name} | ${w.path}${index.activeId === w.id ? '  [active]' : ''}`);
          }
          if (!index.workspaces.length) console.log('  （空）用 codial workspace add <name> <dir> 注册');
          return 0;
        }
        if (action === 'add') {
          const name = args[1] ?? '';
          const dir = args[2] ?? '';
          if (!name || !dir) {
            console.error('[codial] 用法：codial workspace add <name> <dir>');
            return 1;
          }
          await codial.registerWorkspace(dir, name);
          console.log(`[codial] 已注册工作区：${name} → ${dir}`);
          return 0;
        }
        // ★ create —— 建一个全新的默认工作区（目录 + codial/ 骨架）
        if (action === 'create') {
          const os = await import('node:os');
          const name = args[1] ?? 'workspace';
          const base = args[2] ?? path.join(os.homedir(), 'Codial-Workspaces');
          const result = await codial.createWorkspace(base, name);
          console.log(`[codial] 已新建工作区：${result.name} → ${result.root}`);
          return 0;
        }
        if (action === 'remove') {
          const target = args[1] ?? '';
          if (!target) {
            console.error('[codial] 用法：codial workspace remove <id|dir>');
            return 1;
          }
          await codial.unregisterWorkspace(target);
          console.log(`[codial] 已注销工作区：${target}（目录未删除）`);
          return 0;
        }
        if (action === 'use') {
          const target = args[1] ?? '';
          const record = index.workspaces.find((w) => w.id === target || w.path === target);
          if (!record) {
            console.error(`[codial] 工作区未注册：${target}`);
            return 1;
          }
          const { touchWorkspace } = await import('../../kernel/store/workspaceRegistry.js');
          await touchWorkspace(codial.paths.workspaceIndexFile, record.path);
          console.log(`[codial] 已设为最近打开：${record.name} → ${record.path}`);
          return 0;
        }
        console.error(`[codial] 未知 workspace 子命令：${action}`);
        return 1;
      }
      case 'init': {
        const result = await codial.init();
        await codial.registerWorkspace(codial.root);
        console.log(`[codial] 已初始化：${result.created.join(', ') || '已存在'}`);
        return 0;
      }
      case 'add-project': {
        const id = args.find((a) => !a.startsWith('--')) ?? '';
        const nonFlags = args.filter((a) => !a.startsWith('--'));
        const target = nonFlags[1] ?? '';
        const nameIndex = args.indexOf('--name');
        const name = nameIndex >= 0 ? args[nameIndex + 1] : undefined;
        if (!id || !target) {
          console.error('[codial] 用法：codial add-project <id> <path> [--name <name>]');
          return 1;
        }
        await codial.addProject({ id, name, path: target });
        console.log(`[codial] 已添加工程：${id} → ${target}`);
        return 0;
      }
      case 'remove-project': {
        const id = args.find((a) => !a.startsWith('--')) ?? '';
        if (!id) {
          console.error('[codial] 用法：codial remove-project <id>');
          return 1;
        }
        await codial.removeProject(id);
        console.log(`[codial] 已移除工程：${id}`);
        return 0;
      }
      case 'scan': {
        const facts = await codial.scan();
        console.log(
          `[codial] 扫描完成：${facts.projects?.length ?? 0} 工程，${facts.modules.length} 模块，${facts.units?.length ?? 0} 代码单元`,
        );
        for (const p of facts.projects ?? []) {
          console.log(`  · ${p.id}: ${p.unitCount} 单元, ${p.routeCount} 路由${p.errors?.length ? `, ${p.errors.length} 错误` : ''}`);
        }
        for (const m of facts.modules) {
          console.log(
            `  - ${m.id}: ${m.codeUnits?.length ?? 0} 单元, ${m.routes?.length ?? 0} 路由, ${m.tables?.length ?? 0} 表`,
          );
        }
        return 0;
      }
      case 'graph': {
        const graph = await codial.graph();
        console.log(`[codial] 边图：${graph.edges.length} 条边`);
        console.log(`  模块：${graph.matrix.modules.join(', ') || '无'}`);
        return 0;
      }
      case 'context': {
        const moduleId = args.find((a) => !a.startsWith('--'));
        if (!moduleId) {
          console.error('[codial] 用法：codial context <module>');
          return 1;
        }
        const pkg = await codial.context(moduleId);
        console.log(JSON.stringify(pkg, null, 2));
        return 0;
      }
      case 'project': {
        const files = await codial.project();
        console.log(`[codial] 已派生 ${files.length} 个视图：`);
        for (const f of files) console.log(`  docs/Codial/${f.path} (${f.bytes} bytes)`);
        return 0;
      }
      case 'check': {
        const drifts = await codial.check();
        if (!drifts.length) {
          console.log('[codial] 校验通过，无漂移。');
          return 0;
        }
        for (const d of drifts) {
          console.log(`  [${d.severity}] ${d.rule}: ${d.detail}`);
        }
        return drifts.some((d) => d.severity === 'error') ? 1 : 0;
      }
      case 'status': {
        const status = await codial.status();
        console.log(`项目：${status.project}`);
        console.log(
          `模块 ${status.totals.modules} | 表 ${status.totals.tables} | 路由 ${status.totals.routes} | 代码单元 ${status.totals.units}`,
        );
        for (const m of status.modules) {
          console.log(
            `  ${m.name ?? m.id} [${m.status ?? 'unknown'}] — ${m.tableCount} 表, ${m.routeCount} 路由${m.next ? ` · 下一步：${m.next}` : ''}`,
          );
        }
        return 0;
      }
      case 'search': {
        const query = args.find((a) => !a.startsWith('--'));
        if (!query) {
          console.error('[codial] 用法：codial search <query>');
          return 1;
        }
        const hits = await codial.search(query);
        for (const h of hits) console.log(`  [${h.kind}] ${h.id} — ${h.title}`);
        return 0;
      }
      case 'mcp': {
        // ③ 号暴露方式：以 stdio 提供 MCP Server 给 IDE 里的 Agent 用
        const { startMcpServer } = await import('../mcp/index.js');
        const rootIndex = args.indexOf('--root');
        const explicitRoot = rootIndex >= 0 ? args[rootIndex + 1] : undefined;
        await startMcpServer({ root: explicitRoot ?? root });
        // ★ 必须保持进程存活：stdio 传输靠这个进程的 stdin/stdout 通信，
        //   一旦 main() 返回，入口处的 process.exit() 会把连接掐断。
        await new Promise<void>(() => {});
        return 0;
      }
      case 'serve': {
        const { serve } = await import('./serve.js');
        const portIndex = args.indexOf('--port');
        const port = portIndex >= 0 && args[portIndex + 1] ? Number(args[portIndex + 1]) : undefined;
        const staticIndex = args.indexOf('--static');
        const staticDir = staticIndex >= 0 && args[staticIndex + 1] ? args[staticIndex + 1] : undefined;
        // ★ --no-static：只提供 /api，不托管 Web 构建产物（开发时用）。
        const noStatic = args.includes('--no-static');
        const allowedRoots = args
          .filter((_, i) => args[i - 1] === '--allow-root')
          .map((p) => path.resolve(p));
        const result = await serve({
          // ★ findRootOption 已经解析成绝对路径了 ——
          //   只有「没传 --root」时它才等于 cwd，
          //   那种情况下让 serve 自己去读工作区注册表（最近打开的）。
          root: root === process.cwd() ? undefined : root,
          port,
          staticDir,
          noStatic,
          allowedRoots: allowedRoots.length ? allowedRoots : undefined,
        });
        console.log(`[codial] 工作区：${result.root}`);
        console.log(`[codial] 内核已启动：${result.url}`);
        if (result.staticDir) console.log(`[codial] Web 静态：${result.staticDir}`);
        else if (noStatic) console.log('[codial] 仅 API 模式（--no-static），前端请用 Vite 开发服务器');
        else console.log('[codial] 提示：未找到 Web 构建产物，用 `codial dev` 或先在 plugin/web 执行 npm run build');
        console.log('[codial] Ctrl+C 停止');
        // 保持进程存活
        await new Promise<void>(() => {});
        return 0;
      }
      case 'dev': {
        // 同时起内核 + Vite 开发服务器（Web 带热更新）
        const { spawn } = await import('node:child_process');
        const { serve } = await import('./serve.js');
        const portIndex = args.indexOf('--port');
        const port = portIndex >= 0 && args[portIndex + 1] ? Number(args[portIndex + 1]) : undefined;
        const result = await serve({
          root: root === process.cwd() ? undefined : root,
          port,
          // ★ 开发模式下前端由 Vite 提供，内核不托管 dist（否则会看到旧构建产物）。
          noStatic: true,
        });
        console.log(`[codial] 工作区：${result.root}`);
        console.log(`[codial] 内核：${result.url}`);

        const webDir = findWebDir();
        if (!webDir) {
          console.error('[codial] 找不到 codial/plugin/web 目录，只启动了内核');
          await new Promise<void>(() => {});
          return 0;
        }
        const vite = spawn(
          process.execPath,
          [path.join(webDir, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1'],
          { cwd: webDir, stdio: 'inherit' },
        );
        console.log(`[codial] Web 开发服务器：http://127.0.0.1:5199 （目录 ${webDir}）`);
        vite.on('exit', (code) => process.exit(code ?? 0));
        await new Promise<void>(() => {});
        return 0;
      }
      default: {
        console.error(`[codial] 未知命令：${command}`);
        help();
        return 1;
      }
    }
  } catch (err) {
    console.error(`[codial] 错误：${(err as Error).message}`);
    return 1;
  }
}

/**
 * 从参数中找 --root <path>。
 *
 * ★ 相对路径按**当前工作目录**解析（不是内核包的目录）——
 *   `codial serve --root ./ws` 应该在用户敲命令的地方找 ws，
 *   而不是在内核包下面找。
 */
function findRootOption(args: string[]): string {
  const index = args.indexOf('--root');
  if (index >= 0 && args[index + 1]) return path.resolve(args[index + 1]!);
  return process.cwd();
}

/**
 * 找 codial/plugin/web 目录。
 *
 * 从内核自身位置往上找（core → plugin/web），
 * 这样不管在哪个目录敲命令都能定位到。
 */
function findWebDir(): string | undefined {
  // ★★★ v32：**用 `moduleDir()`** —— ESM / CJS 都能拿到正确的目录 ★★★
  //
  //   ★ 为什么要改：
  //     ① `import.meta.url` 在 **CJS** 产物里是空的
  //        （esbuild 把它编成 `import_meta = {}`）——
  //        `new URL(undefined)` 直接抛 `Invalid URL` ❌
  //        而 `dist/index.cjs` **恰好**是这个文件所在的产物 ❌❌
  //
  //     ② 就算在 ESM 里，`new URL(...).pathname` 在 **Windows** 上
  //        返回 `/D:/codes/...`（带前导斜杠）——
  //        靠 `.replace(/^\//, '')` 硬掰。
  //        ★ 那个 replace 是**手写**的，漏了就会拼出错误路径。
  //
  //   ★ `moduleDir()` 两边都对：
  //     · CJS 走 `__dirname`（原生绝对路径）；
  //     · ESM 走 `fileURLToPath(import.meta.url)`（跨平台原生路径）。
  const here = moduleDir();
  let dir = path.resolve(here);
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, 'plugin', 'web');
    if (existsSyncSafe(path.join(candidate, 'package.json'))) return candidate;
    const sibling = path.join(dir, '..', 'plugin', 'web');
    if (existsSyncSafe(path.join(sibling, 'package.json'))) return path.resolve(sibling);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

function existsSyncSafe(file: string): boolean {
  try {
    return existsSync(file);
  } catch {
    return false;
  }
}

// 直接执行时运行（兼容 Windows 反斜杠路径）
if (process.argv[1] && /(?:cli[/\\]index\.(?:js|ts))$/.test(process.argv[1].replace(/\\/g, '/'))) {
  void main().then((code) => process.exit(code));
}
