import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * 包定位 —— 把「包名」解析成磁盘路径。
 *
 * ★ 为什么必须有这一层：
 *   开发时插件在 `plugin/web/`（仓库内），发布后插件在
 *   `node_modules/@dustporridge/codial-plugin-web/`（npm 装出来的）。
 *   两种布局的目录结构完全不同，靠拼相对路径（`../plugin/web`）
 *   只能在一半场景下work —— 装成 npm 包后必然找不到。
 *
 *   所以：**一律走 Node 的模块解析**（createRequire.resolve），
 *   它对「仓库内 workspaces」和「已发布的 node_modules」都成立。
 */

const require_ = createRequire(import.meta.url);

/**
 * 解析一个包的安装目录。
 *
 * @param packageName 包名，如 `@dustporridge/codial-plugin-web`
 * @returns 包根目录；解析不到返回 undefined
 */
export function resolvePackageDir(packageName: string): string | undefined {
  try {
    // 走 package.json 导出（各包都声明了 "./package.json"）
    const manifest = require_.resolve(`${packageName}/package.json`);
    return path.dirname(manifest);
  } catch {
    return undefined;
  }
}

/** 解析一个包内的某个子路径（相对包根）。 */
export function resolvePackageFile(packageName: string, relative: string): string | undefined {
  const dir = resolvePackageDir(packageName);
  if (!dir) return undefined;
  const target = path.join(dir, relative);
  return existsSync(target) ? target : undefined;
}

/**
 * 在 node_modules 里扫描「带 codial 插件声明」的包。
 *
 * ★ 为什么扫目录而不是硬编码包名列表：
 *   插件是开放的 —— 任何人可以发一个自己的 Codial 客户端包。
 *   扫描能自动发现它们；硬编码列表会把生态锁死。
 *
 * @param fromDir 从哪一级开始找 node_modules（通常是启动器自己的安装目录）
 */
export function scanInstalledPlugins(fromDir: string): Array<{ dir: string; manifest: PluginManifest }> {
  const found: Array<{ dir: string; manifest: PluginManifest }> = [];
  const seen = new Set<string>();

  let current = path.resolve(fromDir);
  for (let depth = 0; depth < 6; depth++) {
    const nodeModules = path.join(current, 'node_modules');
    if (existsSync(nodeModules)) {
      for (const entry of readdirSync(nodeModules)) {
        if (entry === '.bin' || entry === '.package-lock.json') continue;

        const entryPath = path.join(nodeModules, entry);
        let names: string[];
        if (entry.startsWith('@')) {
          // scope 目录 → 里面的每一层才是包
          let scoped: string[] = [];
          try {
            scoped = readdirSync(entryPath);
          } catch {
            continue;
          }
          names = scoped.map((n) => `${entry}/${n}`);
        } else {
          names = [entry];
        }

        for (const name of names) {
          const pkgDir = path.join(nodeModules, name);
          if (seen.has(pkgDir)) continue;
          const manifest = readPluginManifest(pkgDir);
          if (manifest?.codial?.client) {
            seen.add(pkgDir);
            found.push({ dir: pkgDir, manifest });
          }
        }
      }
    }

    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return found;
}

/** 插件包声明。 */
export interface PluginManifest {
  name?: string;
  codial?: {
    client: string;
    title?: string;
    description?: string;
    dev?: {
      command: string;
      args?: string[];
      cwd?: string;
      env?: Record<string, string>;
      url?: string;
      port?: number;
    };
    prod?: { staticDir?: string };
  };
}

/** 读一个目录下的 package.json，解析出插件声明。 */
export function readPluginManifest(dir: string): PluginManifest | undefined {
  const pkgFile = path.join(dir, 'package.json');
  if (!existsSync(pkgFile)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(pkgFile, 'utf8')) as PluginManifest;
    return parsed.codial?.client ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** 目录是不是一个包（含 package.json）。 */
export function isPackageDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}
