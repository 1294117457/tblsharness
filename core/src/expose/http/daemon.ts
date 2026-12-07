import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

/**
 * 本机服务注册表 —— 服务发现的落盘实现。
 *
 * ★ 为什么用文件而不是 mDNS / 配置中心：
 *   - 零配置、零网络协议、跨平台天然可用；
 *   - 客户端找不到时可以直接降级为「进程内库调用」，
 *     所以「服务没起」永远不会导致「工具不能用」；
 *   - 同机多工作区 → 多实例，按 root 匹配即可。
 *
 * 文件位置：~/.codial/daemon.json（可用 CODIAL_HOME 覆盖）
 */

export const DAEMON_INDEX_VERSION = 1;

/** 一个活着的内核
 * 实例。 */
export interface DaemonInstance {
  /** 实例 id（随机短串） */
  id: string;
  /** 进程 id（用于判断是不是还活着） */
  pid: number;
  /** 监听端口 */
  port: number;
  /** 监听地址 */
  host: string;
  /** 服务的工作区目录 */
  root: string;
  /** 工作区显示名 */
  name?: string;
  /** 启动时间 */
  startedAt: string;
}

export interface DaemonIndex {
  version: 1;
  instances: DaemonInstance[];
}

/** 注册表文件路径。 */
export function daemonIndexFile(): string {
  const home = process.env.CODIAL_HOME
    ? path.resolve(process.env.CODIAL_HOME)
    : path.join(os.homedir(), '.codial');
  return path.join(home, 'daemon.json');
}

/** 空注册表。 */
export function defaultDaemonIndex(): DaemonIndex {
  return { version: DAEMON_INDEX_VERSION, instances: [] };
}

/** 读注册表（不存在返回空）。 */
export async function readDaemonIndex(file = daemonIndexFile()): Promise<DaemonIndex> {
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as DaemonIndex;
    if (parsed.version !== DAEMON_INDEX_VERSION || !Array.isArray(parsed.instances)) {
      return defaultDaemonIndex();
    }
    return parsed;
  } catch {
    return defaultDaemonIndex();
  }
}

/** 写注册表（原子写）。 */
export async function writeDaemonIndex(index: DaemonIndex, file = daemonIndexFile()): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, file);
}

/**
 * 注册一个实例。
 *
 * 同一端口重复注册 → 覆盖（重启场景）。
 */
export async function registerInstance(
  instance: Omit<DaemonInstance, 'startedAt'> & { startedAt?: string },
  file = daemonIndexFile(),
): Promise<DaemonIndex> {
  const index = await readDaemonIndex(file);
  const record: DaemonInstance = {
    ...instance,
    startedAt: instance.startedAt ?? new Date().toISOString(),
  };
  const idx = index.instances.findIndex((i) => i.port === record.port);
  if (idx >= 0) index.instances[idx] = record;
  else index.instances.push(record);
  await writeDaemonIndex(index, file);
  return index;
}

/** 注销一个实例（按 id 或端口）。 */
export async function unregisterInstance(
  idOrPort: string | number,
  file = daemonIndexFile(),
): Promise<DaemonIndex> {
  const index = await readDaemonIndex(file);
  index.instances = index.instances.filter(
    (i) => i.id !== idOrPort && i.port !== Number(idOrPort),
  );
  await writeDaemonIndex(index, file);
  return index;
}

/** 清理掉已经死掉的实例（pid 不在了）。 */
export async function pruneDeadInstances(file = daemonIndexFile()): Promise<DaemonIndex> {
  const index = await readDaemonIndex(file);
  const before = index.instances.length;
  index.instances = index.instances.filter((i) => isProcessAlive(i.pid));
  if (index.instances.length !== before) await writeDaemonIndex(index, file);
  return index;
}

/** 进程是否还活着。 */
export function isProcessAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    // signal 0 只做权限/存在性检查，不真的发信号
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM 说明进程存在但当前用户无权发信号
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 生成实例 id。 */
export function createInstanceId(): string {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * ★ 路径归一化比较 —— 判断「是不是同一个工作区」。
 *
 *   注册表里存的是 resolve 过的绝对路径（Windows 上是反斜杠），
 *   而调用方传的可能是 'd:/work/xxx' 这种正斜杠写法。
 *   不归一就会白白错过已经跑着的实例 —— 功能对，但多起了一份内核。
 *
 *   ★ 住在 daemon.ts 而不是 client.ts ——
 *     它用 node:path，客户端 SDK 必须零 Node 依赖。
 */
export function samePath(a: string, b: string): boolean {
  if (!a || !b) return false;
  const norm = (p: string) => {
    const abs = path.resolve(p);
    // Windows 下 path.resolve 已经统一成反斜杠；再把尾部分隔符去掉
    return abs.replace(/[\\/]+$/, '').toLowerCase();
  };
  return norm(a) === norm(b);
}
