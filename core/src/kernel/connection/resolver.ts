import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * tbls 可执行文件的定位与版本探测 —— 移植自 codial-cursor/src/tbls。
 *
 * 定位顺序：
 *   1. 连接配置里的 tblsPath（绝对或相对工作区）
 *   2. 环境变量 CODIAL_TBLS_PATH
 *   3. 工作区下的 tbls/tbls(.exe)
 *   4. PATH 上的 tbls
 */

export interface TblsVersionInfo {
  ok: boolean;
  /** 语义化版本，如 `1.96.1` */
  version?: string;
  /** 原始首行输出，如 `tbls version 1.96.1` */
  raw?: string;
  /** 实际探测到的绝对路径 */
  resolvedPath?: string;
  reason?: 'notFound' | 'notAFile' | 'notOnPath' | 'notExecutable' | 'timeout';
  /** 已可安全展示的错误（不含秘密） */
  error?: string;
}

const VERSION_RE = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/;

function isPathLike(p: string): boolean {
  return p.includes('/') || p.includes('\\');
}

/** 通过 PATH 找到命令的绝对路径。 */
export async function whichTbls(name: string): Promise<string | undefined> {
  if (isPathLike(name)) return (await isFile(name)) ? path.resolve(name) : undefined;
  const finder = process.platform === 'win32' ? 'where' : 'which';
  const found = await new Promise<string | undefined>((resolve) => {
    execFile(finder, [name], { timeout: 10_000, windowsHide: true }, (err, stdout) => {
      if (err) {
        resolve(undefined);
        return;
      }
      const first = String(stdout)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
      resolve(first || undefined);
    });
  });
  if (found && isPathLike(found) && (await isFile(found))) return found;
  return undefined;
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function hasExecBit(file: string): Promise<boolean> {
  if (process.platform === 'win32') return true;
  try {
    return ((await stat(file)).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/**
 * 运行 `<tbls> --version` 并归一化结果。
 * 这是「这个 tbls 到底能不能跑」的唯一实现。
 */
export async function probeTblsVersion(
  tblsPath: string,
  options: { timeoutMs?: number } = {},
): Promise<TblsVersionInfo> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const input = (tblsPath ?? '').trim();
  if (!input) return { ok: false, reason: 'notFound', error: '没有指定 tbls 路径' };

  let target = input;
  if (!isPathLike(input)) {
    const onPath = await whichTbls(input);
    if (!onPath) {
      return {
        ok: false,
        reason: 'notOnPath',
        error: `系统的 PATH 里找不到 “${input}”。请在连接配置里指定它的完整路径。`,
      };
    }
    target = onPath;
  } else {
    let s;
    try {
      s = await stat(input);
    } catch {
      return { ok: false, reason: 'notFound', error: `找不到文件：${input}` };
    }
    if (!s.isFile()) return { ok: false, reason: 'notAFile', error: `这不是一个文件：${input}` };
    if (!(await hasExecBit(input))) {
      return { ok: false, reason: 'notExecutable', error: `文件不可执行（缺少执行权限）：${input}` };
    }
    target = path.resolve(input);
  }

  return new Promise<TblsVersionInfo>((resolve) => {
    execFile(
      target,
      ['--version'],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const raw = String(stdout ?? '').trim().split(/\r?\n/)[0]?.trim() ?? '';
        // tbls 1.9x 用 `tbls version`，较老版本接受 `--version`。
        if (err && /unknown flag/i.test(String(stderr ?? ''))) {
          execFile(
            target,
            ['version'],
            { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
            (err2, stdout2) => {
              const out2 = String(stdout2 ?? '').trim().split(/\r?\n/)[0]?.trim() ?? '';
              if (err2) {
                resolve({
                  ok: false,
                  reason: 'notExecutable',
                  resolvedPath: target,
                  error: `无法运行 ${target}：${String(err2.message).trim()}`,
                });
                return;
              }
              resolve({
                ok: true,
                raw: out2,
                version: VERSION_RE.exec(out2)?.[1],
                resolvedPath: target,
              });
            },
          );
          return;
        }
        if (err) {
          const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: string };
          if (e.code === 'ENOENT') {
            resolve({ ok: false, reason: 'notFound', resolvedPath: target, error: `找不到可执行文件：${target}` });
            return;
          }
          if (e.code === 'EACCES') {
            resolve({ ok: false, reason: 'notExecutable', resolvedPath: target, error: `没有权限执行：${target}` });
            return;
          }
          if (e.killed) {
            resolve({ ok: false, reason: 'timeout', resolvedPath: target, error: `运行 ${target} --version 超时` });
            return;
          }
          const detail = String(stderr ?? '').trim() || e.message;
          resolve({ ok: false, reason: 'notExecutable', resolvedPath: target, error: `无法运行 ${target}：${detail}` });
          return;
        }
        resolve({
          ok: true,
          raw: raw || String(stdout ?? '').trim(),
          version: VERSION_RE.exec(raw)?.[1],
          resolvedPath: target,
        });
      },
    );
  });
}

/** 定位可用的 tbls。找不到时抛错。 */
export async function resolveTblsPath(workspaceRoot: string, configured?: string): Promise<string> {
  const candidates: string[] = [];
  if (configured) {
    candidates.push(path.isAbsolute(configured) ? configured : path.resolve(workspaceRoot, configured));
  }
  if (process.env.CODIAL_TBLS_PATH) candidates.push(process.env.CODIAL_TBLS_PATH);
  candidates.push(path.join(workspaceRoot, 'tbls', 'tbls.exe'));
  candidates.push(path.join(workspaceRoot, 'tbls', 'tbls'));
  candidates.push('tbls');

  for (const candidate of candidates) {
    if (!isPathLike(candidate)) {
      const onPath = await whichTbls(candidate);
      if (onPath) return onPath;
      continue;
    }
    if (await isFile(candidate)) return path.resolve(candidate);
  }
  throw new Error(
    '找不到 tbls 可执行文件。请设置 CODIAL_TBLS_PATH，或把 tbls.exe 放到工作区的 tbls/ 目录，或在连接配置里指定 tblsPath。',
  );
}
