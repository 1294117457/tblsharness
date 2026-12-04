import fg from 'fast-glob';

/**
 * 文件遍历（fast-glob 封装）。
 *
 * ★ 扫描器的性能主要取决于这里 —— 增量扫描时靠 mtime 缓存跳过未变文件。
 */

/** 遍历选项。 */
export interface GlobOptions {
  /** 根目录（绝对路径） */
  cwd: string;
  /** include glob 列表 */
  include: string[];
  /** exclude glob 列表 */
  exclude?: string[];
  /** 只返回文件 */
  onlyFiles?: boolean;
}

/**
 * 列出匹配的文件。
 * @returns 相对 cwd 的路径（正斜杠）
 */
export async function listFiles(options: GlobOptions): Promise<string[]> {
  if (!options.include.length) return [];
  const entries = await fg(options.include, {
    cwd: options.cwd,
    ignore: options.exclude ?? [],
    onlyFiles: options.onlyFiles ?? true,
    dot: false,
    followSymbolicLinks: false,
    suppressErrors: true,
  });
  return entries.map((e) => e.split('\\').join('/')).sort();
}

/** 读文件（不存在返回 undefined）。 */
export async function readIfExists(file: string): Promise<string | undefined> {
  const fs = await import('node:fs/promises');
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}
