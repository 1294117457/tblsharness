import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createCodial } from '../../kernel/codial.js';
import { moduleDir } from './moduleDir.js';import { startServer } from '../http/index.js';
import { globalWorkspaceIndexFile } from '../../kernel/store/paths.js';
import { readWorkspaceIndex } from '../../kernel/store/workspaceRegistry.js';

/**
 * 内核启动器 —— 让 `codial serve` / `codial dev` 尽可能少打几个字。
 *
 * ★ 设计取向：
 *   用户不该每次都记 --root / --static / --port。
 *   工作区注册表已经记了「最近打开的是哪个」，
 *   所以默认就该用它 —— 而不是 cwd。
 */

export interface ServeOptions {
  /** 工作区目录；不传则用注册表里的最近打开项 */
  root?: string;
  port?: number;
  host?: string;
  /** 由内核托管的静态文件目录（Web 的 dist） */
  staticDir?: string;
  /**
   * ★ 明确不托管静态文件。
   *
   *   开发时用：内核只提供 /api，前端走 Vite 的 dev server（带热更新）。
   *   否则内核会顺手托管 plugin/web/dist —— 那是上次 build 的旧产物，
   *   改了前端代码在 3780 上看不到变化，很容易误判「代码没生效」。
   */
  noStatic?: boolean;
  /** 工作区目录白名单 */
  allowedRoots?: string[];
  /** 是否自动探测同仓库的 Web 插件 dist */
  autoStatic?: boolean;
}

/** 解析实际要用的工作区目录。 */
export async function resolveWorkspaceRoot(explicit?: string): Promise<string> {
  if (explicit) return path.resolve(explicit);

  // 1) cwd 里就是一个工作区（有 codial/workspace.json）
  const cwd = path.resolve(process.cwd());
  if (await isWorkspace(cwd)) return cwd;

  // 2) 注册表里最近打开的
  const index = await readWorkspaceIndex(globalWorkspaceIndexFile());
  const active = index.workspaces.find((w) => w.id === index.activeId) ?? index.workspaces[0];
  if (active && (await isWorkspace(active.path))) return path.resolve(active.path);

  // 3) 只有一个已注册工作区时直接用它
  if (index.workspaces.length === 1 && (await isWorkspace(index.workspaces[0]!.path))) {
    return path.resolve(index.workspaces[0]!.path);
  }

  // 4) 兜底：cwd
  return cwd;
}

/** 目录是不是一个工作区。 */
async function isWorkspace(dir: string): Promise<boolean> {
  const stat = await fs.stat(path.join(dir, 'codial', 'workspace.json')).catch(() => null);
  return stat?.isFile() ?? false;
}

/**
 * 探测同仓库里的 Web 构建产物（**仅开发态**）。
 *
 * 目的：让 `codial serve` 一条命令就能出完整界面，
 * 不必再手写 --static 的相对路径。
 *
 * ★ 发布态下内核**不**探测任何客户端：
 *   每个客户端产物自带自己的内核副本（npm 包 @dustporridge/codial），
 *   由它的 bin 注入 `--static <自己的 dist/web>`。
 *   内核保持纯粹 —— 它不依赖、也不认识任何客户端。
 */
export async function detectStaticDir(explicit?: string): Promise<string | undefined> {
  if (explicit) {
    const abs = path.resolve(explicit);
    const ok = await fs.stat(path.join(abs, 'index.html')).then((s) => s.isFile()).catch(() => false);
    return ok ? abs : undefined;
  }

  // ① 仓库内（开发态：monorepo 里直接跑 core 的 CLI）
  //
  // ★ v32：用 `moduleDir()` 而不是 `fileURLToPath(import.meta.url)` ——
  //   后者在 **CJS** 产物里会炸（`import.meta.url` 是 undefined）。
  const here = moduleDir();
  const repoRoot = findRepoRoot(here);
  if (repoRoot) {
    const candidates = [
      path.join(repoRoot, 'plugin', 'web', 'dist'),
      path.join(repoRoot, 'codial', 'plugin', 'web', 'dist'),
    ];
    for (const candidate of candidates) {
      const ok = await fs.stat(path.join(candidate, 'index.html')).then((s) => s.isFile()).catch(() => false);
      if (ok) return path.resolve(candidate);
    }
  }

  return undefined;
}

/** 往上找包含 core/package.json 的仓库根。 */
function findRepoRoot(from: string): string | undefined {
  let dir = path.resolve(from);
  for (let i = 0; i < 6; i++) {
    const marker = path.join(dir, 'core', 'package.json');
    if (existsSyncSafe(marker)) return dir;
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

/**
 * 启动内核服务。
 *
 * 返回实际使用的配置，便于打印有用的提示。
 */
export async function serve(options: ServeOptions = {}): Promise<{
  root: string;
  port: number;
  url: string;
  staticDir?: string;
}> {
  const root = await resolveWorkspaceRoot(options.root);
  // ★ noStatic → 不托管任何静态文件（开发模式：前端由 Vite 提供）。
  const staticDir = options.noStatic ? undefined : await detectStaticDir(options.staticDir);
  const port = options.port ?? 3780;

  const codial = createCodial(root);
  await codial.registerWorkspace(root);

  await startServer({
    root,
    port,
    host: options.host,
    staticDir,
    allowedRoots: options.allowedRoots,
  });

  const url = `http://127.0.0.1:${port}`;
  return { root, port, url, staticDir };
}
