import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * 包定位 —— 把包名解析成磁盘路径。
 *
 * ★ 与 launcher/src/resolve.ts 同构，但 core 不依赖 launcher
 *   （依赖方向：launcher → core），所以这里放一份最小实现。
 *
 * ★ 为什么要它：
 *   开发时插件在 `plugin/web/`（仓库内），发布后在
 *   `node_modules/@dustporridge/codial-plugin-web/`。
 *   硬拼相对路径只在一半场景下成立，所以一律走 Node 模块解析。
 */

const require_ = createRequire(import.meta.url);

/** 解析一个包的安装目录；解析不到返回 undefined。 */
export function resolvePackageDir(packageName: string): string | undefined {
  try {
    const manifest = require_.resolve(`${packageName}/package.json`);
    return path.dirname(manifest);
  } catch {
    // 兜底：某些包没导出 ./package.json，退回找目录
    try {
      const entry = require_.resolve(packageName);
      let dir = path.dirname(entry);
      for (let i = 0; i < 4; i++) {
        if (existsSync(path.join(dir, 'package.json'))) return dir;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }
}
