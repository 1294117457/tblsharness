import {
  FRONTEND_STACKS,
  type CodeUnit,
  type Entry,
  type EntryKind,
  type HttpMethod,
  type Stack,
} from '../ir/index.js';
import type { Link } from '../ir/link.js';
import { routePathsMatch } from '../scan/frontend.js';

/**
 * ★ 入口（Entry）—— 分类的核心抓手。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要这一层
 * ══════════════════════════════════════════════════════════════
 *
 * `CodeUnit` 是**文件级**的：
 *   - `AgentModelController.java` = 1 个单元，但它有 6 个接口
 *   - `src/features/agent/api.ts` = 1 个单元，但它有 12 个调用
 *
 * 分类要围绕「一个对外功能点」展开，所以需要**入口级**的实体：
 *   - `GET /api/agent/models` = 1 个 Entry
 *   - `/agent/models`（前端路由）= 1 个 Entry
 *
 * ★ 跨技术栈统一就发生在这里：
 *   前端路由 ≡ 后端接口 —— kind 都是 'http'，
 *   但通过**归一化路径 + HTTP 方法**能对上（routePathsMatch）。
 *   它们构成 `counterparts` 关系 —— 「同一个功能的两个实现」。
 *
 * ★ 数据来源：adapter.findEntries 的结果已合并回 CodeUnit.routes，
 *   所以这里只读 units —— 保证 units 和 entries 永远一致。
 */

// ════════════════════════════════════════════════════════════
// 构建入口
// ════════════════════════════════════════════════════════════

/** 构建入口的输入。 */
export interface BuildEntriesOptions {
  /** 关系边（用于跨栈对齐） */
  links?: Link[];
}

/**
 * ★ 从代码单元构建入口。
 *
 *   1. 前端 router 文件 → 每个路由定义一个 'frontend-route' 入口
 *   2. 后端 Controller / router 文件 → 每个 HTTP 方法一个 'http' 入口
 *   3. 用路径匹配做跨栈对齐 → 填 `counterparts`
 */
export function buildEntries(units: CodeUnit[], options: BuildEntriesOptions = {}): Entry[] {
  const entries: Entry[] = [];
  const byId = new Map<string, Entry>();

  for (const unit of units) {
    // ★ 只有入口层的单元才产出入口。
    //   数据结构（category='data'）没有 layer，直接排除。
    if (unit.role.layer !== 'entry') continue;
    if (!unit.routes?.length) continue;

    // ★ 前端路由 vs 后端接口 —— 靠技术栈区分 kind
    const isFrontend = FRONTEND_STACKS.has(unit.stack);
    const kind: EntryKind = isFrontend ? 'frontend-route' : 'http';

    for (const route of unit.routes) {
      if (!route.path) continue;
      const entry = makeEntry({
        projectId: unit.projectId,
        stack: unit.stack,
        kind,
        label: isFrontend ? route.path : `${route.method} ${route.path}`,
        path: route.path,
        method: route.method,
        ownerUnitId: unit.id,
        // ★ 方法名 —— 方法级链路的锚点
        handler: route.handler,
        permission: route.permission,
        meta: unit.meta,
      });
      if (!entry) continue;
      entries.push(entry);
      byId.set(entry.id, entry);
    }
  }

  // ── 跨栈对齐 ──
  linkCounterparts(entries, byId, options.links ?? []);

  return entries;
}

/** 构建单个入口。 */
function makeEntry(input: {
  projectId: string;
  stack: Stack;
  kind: EntryKind;
  label: string;
  path?: string;
  method?: HttpMethod;
  ownerUnitId?: string;
  handler?: string;
  permission?: string;
  meta?: Record<string, string>;
}): Entry | undefined {
  if (!input.path) return undefined;
  return {
    id: `${input.projectId}:${input.kind}:${input.method ?? 'GET'} ${input.path}`,
    projectId: input.projectId,
    stack: input.stack,
    kind: input.kind,
    label: input.label,
    path: input.path,
    method: input.method,
    ownerUnitId: input.ownerUnitId,
    handler: input.handler,
    directUnitIds: input.ownerUnitId ? [input.ownerUnitId] : [],
    permission: input.permission,
    meta: input.meta,
  };
}

/**
 * ★ 跨栈对齐 —— 用路径把前端路由和后端接口连起来。
 *
 *   前端 `/agent/models`  ←→  后端 `GET /api/agent/models`
 *
 *   结果写进双方的 `counterparts`。
 */
function linkCounterparts(entries: Entry[], byId: Map<string, Entry>, links: Link[]): void {
  // 索引：路径+方法 → 入口
  const byPath = new Map<string, Entry[]>();
  for (const entry of entries) {
    if (!entry.path || !entry.method) continue;
    const key = `${entry.method} ${entry.path}`;
    const arr = byPath.get(key) ?? [];
    arr.push(entry);
    byPath.set(key, arr);
  }

  // 遍历所有路径组合做宽松匹配
  const keys = [...byPath.keys()];
  for (const keyA of keys) {
    const groupA = byPath.get(keyA)!;
    const [methodA, pathA] = splitKey(keyA);
    for (const keyB of keys) {
      if (keyA === keyB) continue;
      const [methodB, pathB] = splitKey(keyB);
      if (methodA !== methodB) continue;
      if (!routePathsMatch(pathA, pathB)) continue;

      const groupB = byPath.get(keyB)!;
      for (const a of groupA) {
        for (const b of groupB) {
          // 只在不同技术栈之间建立对应（同栈不同工程不算）
          if (a.projectId === b.projectId) continue;
          if (a.stack === b.stack) continue;
          a.counterparts = [...new Set([...(a.counterparts ?? []), b.id])];
          b.counterparts = [...new Set([...(b.counterparts ?? []), a.id])];
        }
      }
    }
  }

  // HTTP 边也能提供对应证据（更精确 —— 路径完全一致）
  for (const link of links) {
    if (link.kind !== 'http') continue;
    const fe = byId.get(link.from);
    const be = byId.get(link.to);
    if (fe && be) {
      fe.counterparts = [...new Set([...(fe.counterparts ?? []), be.id])];
      be.counterparts = [...new Set([...(be.counterparts ?? []), fe.id])];
    }
  }
}

/** 拆 `METHOD path` 键。 */
function splitKey(key: string): [string, string] {
  const idx = key.indexOf(' ');
  return [key.slice(0, idx), key.slice(idx + 1)];
}

// ════════════════════════════════════════════════════════════
// 查询辅助
// ════════════════════════════════════════════════════════════

/** 入口 id 生成（与 makeEntry 保持一致）。 */
export function entryId(
  projectId: string,
  kind: EntryKind,
  method: string,
  path: string,
): string {
  return `${projectId}:${kind}:${method} ${path}`;
}

/** 按工程分组的入口。 */
export function groupEntriesByProject(entries: Entry[]): Map<string, Entry[]> {
  const map = new Map<string, Entry[]>();
  for (const entry of entries) {
    const arr = map.get(entry.projectId) ?? [];
    arr.push(entry);
    map.set(entry.projectId, arr);
  }
  return map;
}

/**
 * ★ 入口的种类画像 —— 一个域里有哪些种类的入口。
 */
export function entryKindBreakdown(entries: Entry[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const entry of entries) {
    out[entry.kind] = (out[entry.kind] ?? 0) + 1;
  }
  return out;
}

/**
 * @deprecated 用 `entryKindBreakdown` —— 入口维度已从「角色」改为「种类」。
 */
export const entryRoleBreakdown = entryKindBreakdown;
