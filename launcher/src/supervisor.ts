import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { CodialPlugin } from './registry.js';
import { resolveCoreCli } from './registry.js';

/**
 * 进程编排 —— 拉起内核 + 指定客户端。
 *
 * ★ 启动顺序是有讲究的：
 *   ① 先起内核（HTTP 服务端）
 *   ② 轮询 /api/health 直到它真的活着
 *   ③ 再起客户端（客户端启动后立刻就能拿到数据）
 *
 *   反过来做的话，客户端可能在内核就绪前就去拉数据，得到一堆空响应。
 *
 * ★ 两种模式：
 *   dev  —— 内核只提供 /api（--no-static），客户端起自己的 dev server（热更新）
 *   prod —— 内核托管客户端的构建产物（--static），只开一个端口
 *
 * ★ 退出联动：
 *   Ctrl+C 时内核和客户端一起收 —— 避免留下孤儿内核进程
 *   （内核会往 ~/.codial/daemon.json 注册自己，孤儿进程会占着端口）。
 */

/** 内核默认端口。 */
export const DEFAULT_CORE_PORT = 3780;

/** 启动选项。 */
export interface SupervisorOptions {
  /** codial 仓库根（codial/ 目录） */
  repoRoot: string;
  /** 要启动的插件（null = 只起内核） */
  plugin?: CodialPlugin | null;
  /** 工作区目录（透传给内核） */
  root?: string;
  /** 内核端口 */
  port?: number;
  /** 内核 host */
  host?: string;
  /** 是否开发模式（客户端走 dev server，代码热更新） */
  dev?: boolean;
  /** 工作区白名单 */
  allowedRoots?: string[];
}

/** 启动结果。 */
export interface SupervisorResult {
  /** 内核进程 */
  core: ChildProcess;
  /** 客户端进程（prod 模式 = 内核托管静态产物，则没有） */
  client?: ChildProcess;
  /** 内核地址 */
  coreUrl: string;
  /** 客户端访问地址 */
  clientUrl?: string;
  /** 工作区目录 */
  workspace: string;
}

/**
 * 解析内核 CLI 的绝对路径。
 *
 * ★ 优先级：
 *   ① 仓库内 `core/dist/cli/index.js` —— monorepo 开发态
 *   ② npm 装出来的 `@dustporridge/codial-core` —— 发布态
 *
 *   发布态下 core 不在 `../core/` 里，硬拼相对路径必然失败，
 *   所以走 Node 的模块解析（见 resolve.ts）。
 */
export function coreCliPath(repoRoot: string): string {
  const local = path.join(repoRoot, 'core', 'dist', 'cli', 'index.js');
  if (existsSync(local)) return local;
  return resolveCoreCli() ?? local;
}

/** 内核源码入口（dev 模式用 tsx）。 */
function coreSourcePath(repoRoot: string): string {
  return path.join(repoRoot, 'core', 'src', 'expose', 'cli', 'index.ts');
}

/** 找 tsx 可执行文件。 */
function tsxBin(repoRoot: string): string {
  const candidates = [
    path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    path.join(repoRoot, 'core', 'node_modules', 'tsx', 'dist', 'cli.mjs'),
  ];
  return candidates.find((c) => existsSync(c)) ?? candidates[0]!;
}

/** 轮询探活，直到内核就绪。 */
async function waitForHealthy(url: string, timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) return true;
    } catch {
      // 还没起来 —— 继续等
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

/**
 * 启动内核 + 客户端。
 *
 * @param options 启动选项
 */
export async function start(options: SupervisorOptions): Promise<SupervisorResult> {
  const port = options.port ?? DEFAULT_CORE_PORT;
  const host = options.host ?? '127.0.0.1';
  const coreUrl = `http://${host}:${port}`;
  const repoRoot = options.repoRoot;
  const plugin = options.plugin ?? null;
  const dev = options.dev ?? false;

  // ── ① 起内核 ──
  const useSource = dev && existsSync(coreSourcePath(repoRoot));
  const coreArgs = useSource
    ? [tsxBin(repoRoot), coreSourcePath(repoRoot), 'serve', '--port', String(port)]
    : [coreCliPath(repoRoot), 'serve', '--port', String(port)];

  if (!useSource && !existsSync(coreCliPath(repoRoot))) {
    throw new Error(
      `找不到内核可执行文件：${coreCliPath(repoRoot)}\n` +
        `请先在 codial/ 目录执行 npm run build（或用 dev 模式：codial start --dev）。`,
    );
  }

  const coreArgsWithRoot: string[] = [...coreArgs];
  // ★ --root 必须传**绝对路径**。
  //   内核是在**自己的 cwd**（内核包目录）里解析相对路径的，
  //   而启动器的 cwd 是用户当前目录 —— 两者不一样，
  //   相对路径会被解析到内核包下面去，工作区就「不存在」了。
  if (options.root) coreArgsWithRoot.push('--root', path.resolve(options.root));
  for (const allowed of options.allowedRoots ?? []) {
    coreArgsWithRoot.push('--allow-root', path.resolve(allowed));
  }

  // ★ dev 模式 → 内核只提供 /api，客户端起自己的 dev server（热更新）。
  //   prod 模式 → 内核托管客户端的构建产物，只开一个端口。
  let staticDir: string | undefined;
  if (dev) {
    coreArgsWithRoot.push('--no-static');
  } else if (plugin?.spec.prod?.staticDir) {
    const candidate = path.resolve(plugin.dir, plugin.spec.prod.staticDir);
    if (existsSync(candidate)) {
      staticDir = candidate;
      coreArgsWithRoot.push('--static', candidate);
    } else {
      console.warn(
        `[codial] 插件 ${plugin.client} 的静态产物不存在：${candidate}\n` +
          `           请先执行：npm run build -w ${plugin.packageName ?? plugin.client}`,
      );
    }
  }

  console.log(`[codial] 启动内核 … ${coreUrl}`);
  const core = spawn(process.execPath, coreArgsWithRoot, {
    // ★ cwd 用内核包所在目录（发布态下不是 repoRoot/core）。
    //   用 dirname(cli) 既能保证相对路径可用，又不影响工作区定位 ——
    //   工作区是由 --root / 注册表决定的，跟 cwd 无关。
    cwd: path.dirname(coreArgs[0]!),
    stdio: 'inherit',
    env: {
      ...process.env,
      CODIAL_HOME: process.env.CODIAL_HOME ?? path.join(repoRoot, '.codial-home'),
    },
  });

  // ── ② 等内核就绪 ──
  const healthy = await waitForHealthy(coreUrl);
  if (!healthy) {
    core.kill();
    throw new Error(`内核在 20s 内没有就绪（${coreUrl}）`);
  }
  console.log(`[codial] 内核就绪 ✓`);

  // ── ③ 起客户端 ──
  if (!plugin) {
    return { core, client: undefined, coreUrl, workspace: options.root ?? '' };
  }

  // prod 模式：内核已托管静态产物 → 访问地址就是内核地址，没有独立进程。
  if (!dev && staticDir) {
    console.log(`[codial] 客户端 ${plugin.client}（内核托管）→ ${coreUrl}`);
    return { core, client: undefined, coreUrl, clientUrl: coreUrl, workspace: options.root ?? '' };
  }

  const spec = plugin.spec.dev;
  if (!spec?.command) {
    console.warn(`[codial] 插件 ${plugin.client} 没有声明 dev 启动方式，跳过`);
    return { core, client: undefined, coreUrl, workspace: options.root ?? '' };
  }

  const cwd = path.resolve(plugin.dir, spec.cwd ?? '.');
  const args = [...(spec.args ?? [])];

  // ★ 把内核地址注入给客户端 —— 插件不需要知道端口是多少。
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CODIAL_CORE_URL: coreUrl,
    CODIAL_CORE_PORT: String(port),
    ...(spec.env ?? {}),
  };

  console.log(`[codial] 启动客户端 ${plugin.client} …`);
  // ★ Windows 上 npm 是 .cmd 批处理，必须走 shell 才能启动。
  //   但 shell:true + 数组参数会触发 Node 的参数注入弃用警告 ——
  //   所以在 Windows 上拼成一条命令字符串，Unix 上直接传数组。
  const useShell = process.platform === 'win32';
  const client = useShell
    ? spawn([spec.command, ...args].join(' '), {
        cwd,
        stdio: 'inherit',
        env,
        shell: true,
      })
    : spawn(spec.command, args, {
        cwd,
        stdio: 'inherit',
        env,
      });

  const clientUrl = spec.url ?? coreUrl;
  console.log(`[codial] 客户端 ${plugin.client} → ${clientUrl}`);

  return { core, client, coreUrl, clientUrl, workspace: options.root ?? '' };
}

/**
 * 进程清理 —— 内核和客户端一起收。
 *
 * ★ 内核会往 ~/.codial/daemon.json 注册自己，
 *   留着孤儿进程会占着端口，别人再也起不来。
 */
export function attachCleanup(
  children: { core: ChildProcess; client?: ChildProcess },
  onDone?: () => void,
): void {
  let closed = false;
  const shutdown = () => {
    if (closed) return;
    closed = true;
    for (const child of [children.client, children.core]) {
      if (child && !child.killed) {
        try {
          child.kill('SIGINT');
        } catch {
          // 已经退了
        }
      }
    }
    onDone?.();
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  children.core.once('exit', (code) => {
    shutdown();
    if (code !== 0 && code !== null) process.exit(code);
  });
}
