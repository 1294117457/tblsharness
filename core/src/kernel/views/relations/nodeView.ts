import type { CodeUnit, Entry, MethodRef } from '../../ir/index.js';
import type { RelationNode } from '../relations.js';
import {
  displayName,
  indexOfMethod,
  methodRefOf,
  parseMethodIdOf,
  tableKeyOf,
  type CenterContext,
} from './common.js';

/**
 * ★★★ v16：**节点解析** —— 「一个 id 到底是什么节点」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么单独成模块
 * ══════════════════════════════════════════════════════════════
 *
 *   `resolveCenter` / `resolveNode` 是**纯解析** —— 输入 id + 索引，
 *   输出节点或 null。它们不碰图算法（BFS / 挂载 / 分组）。
 *
 *   ★ 拆出来之后：
 *     · 主流程 `buildRelations` 只剩「编排」
 *     · 解析逻辑可以独立单测
 *     · 未来加新的 id 形态（比如「领域模块」）
 *       只需要改这一个文件
 */

/**
 * ★ 解析中心节点。
 *
 * ★ id 的四种形态：
 *   `entry:<entryId>` → 入口
 *   `table:<key>`     → 表
 *   `db:<key>`        → 表（关系层用的形态）
 *   `<unitId>#<method>` → **方法**（v14）
 *   其它              → 代码单元
 */
export function resolveCenter(centerId: string, ctx: CenterContext): RelationNode | null {
  // ★ 表中心 —— 两种 id 形态都认：
  //   `table:<key>`  前端选的
  //   `db:<key>`     关系层写出来的（links 里的表边用的是这个）
  const tableKey = tableKeyOf(centerId);
  if (tableKey !== null) {
    const snap = ctx.tableByKey.get(tableKey);
    // ★ 表必须有依据 —— 要么 tbls 快照里有结构，
    //   要么关系层里确实有指向它的边。
    //   否则返回 null（点一个不存在的表得到空视图，看起来像 bug）。
    const known = snap !== undefined || (ctx.tableKeysFromLinks?.has(tableKey) ?? false);
    if (!known) return null;
    return {
      id: `table:${tableKey}`,
      kind: 'table',
      label: tableKey,
      tableKey,
      depth: 0,
      columnCount: snap?.columns?.length ?? 0,
    };
  }

  if (centerId.startsWith('entry:')) {
    const entryId = centerId.slice('entry:'.length);
    const entry = ctx.entryById.get(entryId);
    if (!entry) return null;
    // ★★★ v6：带上**承载文件** —— 承载这个接口的 Controller / router 文件。
    //
    //   ★ 用途有二：
    //     ① UI 头部显示「RoleController」而不是冗余的路由串
    //     ② 画布按文件折叠入口时用它做分组 key
    const owner = entry.ownerUnitId ? ctx.unitById.get(entry.ownerUnitId) : undefined;
    return {
      id: centerId,
      kind: 'entry',
      label: entry.label,
      file: owner?.file,
      depth: 0,
      layer: 'entry',
      chainIds: [entryId],
    };
  }

  // ★★★ v14：**方法中心** —— `<unitId>#<methodName>`
  //
  //   ★ 中心节点的 id 仍然是**单元 id**（画布上框还是那个类），
  //     但带上「中心方法是哪个」——
  //     方法级视图用它决定「路径从哪开始」。
  //
  //   ★ 解析不出来（比如方法名不存在）→ 返回 null，
  //     上层会回退到文件级 BFS。
  const methodParsed = parseMethodIdOf(centerId);
  if (methodParsed) {
    const unit = ctx.unitById.get(methodParsed.unitId);
    if (!unit) return null;
    const sig = (unit.methods ?? []).find((m) => m.name === methodParsed.name);
    // ★ 方法名对不上（方法被重命名 / 扫描结果过期）→
    //   **降级成类级中心**，而不是整页 404。
    //   用户至少还能看到那个类的关联。
    return {
      id: unit.id,
      kind: 'unit',
      label: displayName(unit),
      file: unit.file,
      depth: 0,
      layer: unit.role.layer,
      role: unit.role,
      chainIds: ctx.chainsOfUnit.get(unit.id),
      ...(sig
        ? {
            method: methodRefOf(unit, sig, {
              role: 'chain' as const,
              order: indexOfMethod(unit, sig.name),
              active: true,
            }),
          }
        : {}),
    };
  }

  const unit = ctx.unitById.get(centerId);
  if (!unit) return null;
  // ★ v5：方法维度 —— 中心单元在链路上代表哪个方法
  const unitChainIds = ctx.chainsOfUnit.get(unit.id);
  const info = ctx.methodInfoOf?.(unit.id, unitChainIds);
  return {
    id: unit.id,
    kind: 'unit',
    label: displayName(unit),
    file: unit.file,
    depth: 0,
    layer: unit.role.layer,
    role: unit.role,
    chainIds: unitChainIds,
    method: info?.method,
    siblings: info?.siblings,
  };
}

/**
 * ★ 解析一个邻居节点。
 *
 * ★ 三种可能：
 *   · 代码单元（id 直接命中）
 *   · 入口（id 直接命中 entries）
 *   · 表（`table:<key>`）—— 表边的另一端
 */
export function resolveNode(id: string, ctx: CenterContext): RelationNode | null {
  const unit = ctx.unitById.get(id);
  if (unit) {
    // ★ v5：方法维度 —— 这个单元在链路上代表哪个方法
    const chainIds = ctx.chainsOfUnit.get(unit.id);
    const info = ctx.methodInfoOf?.(unit.id, chainIds);
    return {
      id: unit.id,
      kind: 'unit',
      label: displayName(unit),
      file: unit.file,
      depth: 0,
      layer: unit.role.layer,
      role: unit.role,
      chainIds,
      method: info?.method,
      siblings: info?.siblings,
    };
  }

  const entry = ctx.entryById.get(id);
  if (entry) {
    // ★ v6：带上承载文件 —— 画布按文件折叠入口时用它做 key
    const entryOwner = entry.ownerUnitId ? ctx.unitById.get(entry.ownerUnitId) : undefined;
    return {
      id: `entry:${entry.id}`,
      kind: 'entry',
      label: entry.label,
      file: entryOwner?.file,
      depth: 0,
      layer: 'entry',
      chainIds: [entry.id],
    };
  }

  // ★ 表节点 —— 表边的终点用的是 `table:<key>` / `db:<key>` 两种形态，
  //   统一归一成 `table:<key>`。
  const tableKey = tableKeyOf(id);
  if (tableKey !== null) {
    const snap = ctx.tableByKey.get(tableKey);
    return {
      id: `table:${tableKey}`,
      kind: 'table',
      label: tableKey,
      tableKey,
      depth: 0,
      columnCount: snap?.columns?.length ?? 0,
    };
  }

  return null;
}

/** ★ 只用到的类型重导出 —— 方便调用方一处导入。 */
export type { CenterContext, CodeUnit, Entry, MethodRef };
