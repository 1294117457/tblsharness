import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * 插件注册表 —— 扫描 `plugin` 目录下各子包的 `package.json`，读出每个客户端的「怎么起」。
 *
 * ★ 为什么要有这一层：
 *   启动器不能硬编码「有哪些客户端」—— 那是内核/启动器的反向依赖。
 *   插件自己声明自己怎么起，launcher 只负责读声明 + 执行。
 *
 * ★ 插件契约（package.json 里的 `harness` 字段）：
 *
 *   {
 *     "harness": {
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
 */

/** 插件在 package.json 里声明的启动方式。 */
export interface HarnessPluginSpec {
  /** 客户端标识 —— `harness start web` 用它匹配 */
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
  staticDir: string;
}

/** 一个已发现的插件。 */
export interface HarnessPlugin {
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
  spec: HarnessPluginSpec;
}

/** 插件根目录（`harness/plugin/`）。 */
export function pluginRoot(repoRoot: string): string {
  return path.join(repoRoot, 'plugin');
}

/**
 * 扫描插件目录，返回全部客户端。
 *
 * ★ 只认带 `harness.client` 字段的 package.json ——
 *   plugin/ 下的其它目录（比如共享的样例）会被自动跳过。
 */
export function discoverPlugins(repoRoot: string): HarnessPlugin[] {
  const root = pluginRoot(repoRoot);
  if (!existsSync(root)) return [];

  const plugins: HarnessPlugin[] = [];
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }

  for (const name of entries) {
    const dir = path.join(root, name);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const pkgFile = path.join(dir, 'package.json');
    if (!existsSync(pkgFile)) continue;

    let pkg: { name?: string; harness?: HarnessPluginSpec };
    try {
      pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
    } catch {
      continue;
    }

    const spec = pkg.harness;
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

  // 按 client 排序，保证输出稳定
  plugins.sort((a, b) => a.client.localeCompare(b.client));
  return plugins;
}

/** 按 client 标识找插件。 */
export function findPlugin(repoRoot: string, client: string): HarnessPlugin | undefined {
  return discoverPlugins(repoRoot).find((p) => p.client === client);
}
