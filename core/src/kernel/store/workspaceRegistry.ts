import fs from 'node:fs/promises';
import path from 'node:path';
import type { WorkspaceConfig } from '../ir/index.js';

/**
 * 工作区注册表 —— 管理“多个工作区”。
 *
 * 工作区本体放在各自独立目录（codial/workspace.json），
 * 注册表只记录这些工作区的绝对路径，供 CLI/Web 枚举和切换。
 */

export const WORKSPACE_INDEX_VERSION = 1;

export interface WorkspaceRecord {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  lastOpenedAt?: string;
}

export interface WorkspaceIndex {
  version: 1;
  workspaces: WorkspaceRecord[];
  activeId?: string;
}

/** 默认空注册表。 */
export function defaultWorkspaceIndex(): WorkspaceIndex {
  return { version: 1, workspaces: [], activeId: undefined };
}

/** 由目录名生成稳定 id（同名加序号）。 */
export function createWorkspaceId(name: string, existing: WorkspaceRecord[]): string {
  const base = (name || 'workspace')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-|-$/g, '') || 'workspace';
  const ids = new Set(existing.map((w) => w.id));
  let id = base;
  let n = 2;
  while (ids.has(id)) id = `${base}-${n++}`;
  return id;
}

/** 读注册表（不存在返回空）。 */
export async function readWorkspaceIndex(file: string): Promise<WorkspaceIndex> {
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as WorkspaceIndex;
    if (parsed.version !== WORKSPACE_INDEX_VERSION || !Array.isArray(parsed.workspaces)) {
      throw new Error('workspaces.json 版本不兼容或格式错误');
    }
    return parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return defaultWorkspaceIndex();
    throw err;
  }
}

/** 写注册表（原子写）。 */
export async function writeWorkspaceIndex(file: string, index: WorkspaceIndex): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, file);
}

/** 注册一个工作区目录（幂等）。 */
export async function registerWorkspace(
  indexFile: string,
  root: string,
  name?: string,
): Promise<WorkspaceIndex> {
  const index = await readWorkspaceIndex(indexFile);
  const abs = path.resolve(root);
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat?.isDirectory()) throw new Error(`工作区目录不存在：${abs}`);
  let config: WorkspaceConfig | undefined;
  try {
    config = JSON.parse(await fs.readFile(path.join(abs, 'codial', 'workspace.json'), 'utf8')) as WorkspaceConfig;
  } catch { /* 未初始化也可以先注册 */ }
  const displayName = name ?? config?.name ?? path.basename(abs);
  const existing = index.workspaces.find((w) => path.resolve(w.path) === abs);
  if (existing) {
    existing.name = displayName;
    return index;
  }
  const record: WorkspaceRecord = {
    id: createWorkspaceId(displayName, index.workspaces),
    name: displayName,
    path: abs,
    createdAt: new Date().toISOString(),
  };
  index.workspaces.push(record);
  index.activeId = record.id;
  await writeWorkspaceIndex(indexFile, index);
  return index;
}

/** 修改工作区注册信息（当前支持 name/path）。 */
export async function updateWorkspace(
  indexFile: string,
  id: string,
  patch: { name?: string; path?: string },
): Promise<WorkspaceIndex> {
  const index = await readWorkspaceIndex(indexFile);
  const record = index.workspaces.find((w) => w.id === id || path.resolve(w.path) === path.resolve(id));
  if (!record) throw new Error(`工作区未注册：${id}`);
  if (patch.name?.trim()) record.name = patch.name.trim();
  if (patch.path?.trim()) {
    const abs = path.resolve(patch.path);
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat?.isDirectory()) throw new Error(`工作区目录不存在：${abs}`);
    record.path = abs;
  }
  await writeWorkspaceIndex(indexFile, index);
  return index;
}

/** 注销一个工作区（不删除目录）。 */
export async function unregisterWorkspace(indexFile: string, idOrPath: string): Promise<WorkspaceIndex> {
  const index = await readWorkspaceIndex(indexFile);
  const before = index.workspaces.length;
  index.workspaces = index.workspaces.filter(
    (w) => w.id !== idOrPath && path.resolve(w.path) !== path.resolve(idOrPath),
  );
  if (index.workspaces.length === before) throw new Error(`工作区未注册：${idOrPath}`);
  if (index.activeId && !index.workspaces.some((w) => w.id === index.activeId)) {
    index.activeId = index.workspaces[0]?.id;
  }
  await writeWorkspaceIndex(indexFile, index);
  return index;
}

/** 标记最近打开。 */
export async function touchWorkspace(indexFile: string, root: string): Promise<WorkspaceIndex> {
  const index = await readWorkspaceIndex(indexFile);
  const abs = path.resolve(root);
  const record = index.workspaces.find((w) => path.resolve(w.path) === abs);
  if (!record) return index;
  record.lastOpenedAt = new Date().toISOString();
  index.activeId = record.id;
  await writeWorkspaceIndex(indexFile, index);
  return index;
}

/**
 * 重排工作区顺序（拖拽排序）。
 *
 * ★ 语义：`ids` 是**完整的新顺序**（前端拖拽后算出来的）。
 *   只给「移动了哪几个」是不够的 —— 那样无法表达位置。
 *
 * ★ 容错：
 *   - 忽略未知 id（注册表可能已被别的进程改过）；
 *   - 保留没出现在 `ids` 里的工作区，追加到末尾
 *     （不能静默丢掉 —— 那是数据丢失）。
 */
export async function reorderWorkspaces(
  indexFile: string,
  ids: string[],
): Promise<WorkspaceIndex> {
  const index = await readWorkspaceIndex(indexFile);
  const byId = new Map(index.workspaces.map((w) => [w.id, w]));

  const ordered: WorkspaceRecord[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const record = byId.get(id);
    if (!record || seen.has(id)) continue; // 未知或重复 → 跳过
    seen.add(id);
    ordered.push(record);
  }
  // ★ 没被拖拽提到的（理论上不该有）追加到末尾，别丢。
  for (const w of index.workspaces) {
    if (!seen.has(w.id)) ordered.push(w);
  }

  index.workspaces = ordered;
  await writeWorkspaceIndex(indexFile, index);
  return index;
}
