import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolvePackageDir, scanInstalledPlugins, type PluginManifest } from './resolve.js';

/**
 * 插件注册表 —— 找出所有可用的客户端，并读出每个客户端的「怎么起」。
 *
 * ★ 为什么要有这一层：
 *   启动器不能硬编码「有哪些客户端」—— 那是内核/启动器的反向依赖。
 *   插件自己声明自己怎么起，launcher 只负责读声明 + 执行。
 *
 * ★ 插件契约（package.json 里的 `codial` 字段）：
 *
 *   {
 *     "codial": {
 *       "client": "web",              // 客户端标识（启动器用它匹配）
 *       "title": "Web 查看端",         // 显示名
 *       "description": "...",         // 描述
 *       "dev": {                      // 开发模式：起一个独立进程
 *         "command": "npm",
 *         "args": ["run", "dev"],
 *         "cwd": ".",                 // 相对插件目录
 *         "env": { "FOO": "1" },
 *         "url": "http://127.0.0.1:5199"   // 启动后提示用户的地址
 *       },
 *       "prod": {                     // 生产模式：内核托管静态产物
 *         "staticDir": "dist"        // 相对插件目录
 *       }
 *     }
 *   }
 *
 * ★ 依赖方向：
 *   launcher ──→ plugin 包  （只读 package.json，不 import 插件代码）
 *   plugin ──→ sdk          （只依赖协议，不依赖内核）
 *   core     ──→ kernel    （内核不依赖任何插件）
 *
 * ★ 插件从哪来（两条路都支持）：
 *   ① 仓库内的 plugin/* 目录  —— 开发时的 monorepo 布局
 *   ② node_modules 里的已发布包 —— 用户 npm install 之后的布局
 *   两条路都扫，先扫仓库（开发态优先），再扫 node_modules（发布态）。
 */

/** 插件在 package.json 里声明的启动方式。 */
export interface CodialPluginSpec {
  /** 客户端标识 —— `codial start web` 用它匹配 */
  client: string;
  /** 显示名 */
  title?: string;
  /** 描述 */
  description?: string;
  /** 开发模式：起独立进程 */
  dev?: PluginProcessSpec;
  /** 生产模式：内核托管静态产物 */
  prod?: PluginStaticSpec;
}

/** 插件要起的进程。 */
export interface PluginProcessSpec {
  /** 可执行命令（npm / node / …） */
  command: string;
  /** 参数 */
  args?: string[];
  /** 工作目录（相对插件目录；默认插件目录本身） */
  cwd?: string;
  /** 额外环境变量 */
  env?: Record<string, string>;
  /** 启动后提示用户的访问地址 */
  url?: string;
  /** 端口（用于把内核地址注入给插件） */
  port?: number;
}

/** 插件的静态产物（内核托管）。 */
export interface PluginStaticSpec {
  /** 静态目录（相对插件目录） */
  staticDir?: string;
}

/** 一个已发现的插件。 */
export interface CodialPlugin {
  /** 客户端标识 */
  client: string;
  /** 显示名 */
  title: string;
  /** 描述 */
  description?: string;
  /** 插件所在目录（绝对路径） */
  dir: string;
  /** package.json 的 name */
  packageName?: string;
  /** 启动方式声明 */
  spec: CodialPluginSpec;
}

/** 插件根目录（`plugin/`）。 */
export function pluginRoot(repoRoot: string): string {
  return path.join(repoRoot, 'plugin');
}

/**
 * 扫描出全部客户端。
 *
 * ★ 只认带 `codial.client` 字段的 package.json ——
 *   plugin/ 下的其它目录（比如共享的样例）会被自动跳过。
 */
export function discoverPlugins(repoRoot: string): CodialPlugin[] {
  const plugins: CodialPlugin[] = [];
  // ★ 按 **client 标识**去重，不是按目录。
  //   为什么：monorepo 里 npm workspaces 会把 plugin/web 软链到
  //   node_modules/@dustporridge/codial-plugin-web ——
  //   同一个插件有两个路径，按目录去重会漏掉，client 就会重复。
  //   而 client 标识按契约是**全局唯一**的（launcher 靠它匹配）。
  const seen = new Set<string>();

  // ── ① 仓库内的 plugin/*（开发态，优先）──
  for (const p of scanRepoPlugins(repoRoot)) {
    if (seen.has(p.client)) continue;
    seen.add(p.client);
    plugins.push(p);
  }

  // ── ② node_modules 里的已发布插件包（发布态）──
  for (const { dir, manifest } of scanInstalledPlugins(repoRoot)) {
    const spec = manifest.codial!;
    if (seen.has(spec.client)) continue;
    seen.add(spec.client);
    plugins.push({
      client: spec.client,
      title: spec.title ?? manifest.name ?? path.basename(dir),
      description: spec.description,
      dir,
      packageName: manifest.name,
      spec,
    });
  }

  // 按 client 排序，保证输出稳定
  plugins.sort((a, b) => a.client.localeCompare(b.client));
  return plugins;
}

/** 扫描仓库内的 plugin/* 目录。 */
function scanRepoPlugins(repoRoot: string): CodialPlugin[] {
  const root = pluginRoot(repoRoot);
  if (!existsSync(root)) return [];

  const plugins: CodialPlugin[] = [];
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }

  for (const name of entries) {
    const dir = path.join(root, name);
    const pkgFile = path.join(dir, 'package.json');
    if (!existsSync(pkgFile)) continue;

    let pkg: PluginManifest;
    try {
      pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as PluginManifest;
    } catch {
      continue;
    }

    const spec = pkg.codial;
    if (!spec?.client) continue;

    plugins.push({
      client: spec.client,
      title: spec.title ?? name,
      description: spec.description,
      dir,
      packageName: pkg.name,
      spec,
    });
  }

  return plugins;
}

/** 按 client 标识找插件。 */
export function findPlugin(repoRoot: string, client: string): CodialPlugin | undefined {
  return discoverPlugins(repoRoot).find((p) => p.client === client);
}

/** 内核包名（用于解析内核 CLI 路径）。 */
export const CORE_PACKAGE = '@dustporridge/codial-core';

/** 解析内核 CLI 的绝对路径（走 Node 模块解析，装成 npm 包也能找到）。 */
export function resolveCoreCli(): string | undefined {
  const dir = resolvePackageDir(CORE_PACKAGE);
  if (!dir) return undefined;
  const cli = path.join(dir, 'dist', 'cli', 'index.js');
  return existsSync(cli) ? cli : undefined;
}
