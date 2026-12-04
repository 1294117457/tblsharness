import type { CodeUnit, Chain } from '../ir/index.js';
import type { Link } from '../ir/link.js';

/**
 * ★★★ v9：接口 / 实现 的**物理折叠** —— 让功能层不再翻倍。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 问题
 * ══════════════════════════════════════════════════════════════
 *
 *   `implMerge.ts` 已经把实现类的**方法和依赖**并进了接口，
 *   但实现类**本身仍然留在 units 列表里**（只是打个 `note` 标记）。
 *
 *   后果（实测 demo-workspace，入口 `notices` 的链路上）：
 *
 *     功能层节点 18 个
 *       ├── PoolService        ← 接口
 *       ├── PoolServiceImpl    ← 实现（**重复**）
 *       ├── NewsService        ← 接口
 *       ├── NewsServiceImpl    ← 实现（**重复**）
 *       └── ...共 9 对
 *
 *   ★ 9 个真实的业务类，在画布上占了 18 个框。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 方案
 * ══════════════════════════════════════════════════════════════
 *
 *   把实现类**从 units 里移走**，并把它的引用**全部改指接口**：
 *
 *     · links 里的边   —— impl → X  改写成 iface → X
 *     · chains 里的节点 —— impl    改写成 iface
 *     · entries 的 owner —— impl   改写成 iface
 *
 *   ★ 实现信息不丢 —— 接口的 `implementation` 字段仍指向实现单元，
 *     而且实现单元会**另存**到 `implSources` 里（供 UI 跳转看源码）。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么「改指」而不是「删边」
 * ══════════════════════════════════════════════════════════════
 *
 *   Controller 调的是接口，实现类只是接口背后的实现。
 *   改指之后，图上就是 `Controller → NewsService`，
 *   这正是用户脑子里的调用链。
 */

/** 折叠的结果。 */
export interface FoldResult {
  /** 折叠掉的实现类 id → 它被折叠进的接口 id */
  ifaceByImpl: Map<string, string>;
  /** 幸存下来的单元（不含实现类） */
  units: CodeUnit[];
  /** 实现类的原始信息 —— 想看源码时用 */
  implSources: Map<string, CodeUnit>;
}

/**
 * ★★★ 把实现类折叠进接口。
 *
 * @param units 全部单元
 * @param links 关系边（原地改写）
 * @param chains 链路（原地改写）
 * @param ifaceByImpl 实现 id → 接口 id
 */
export function foldImplsIntoInterfaces(
  units: CodeUnit[],
  links: Link[],
  chains: Chain[],
  ifaceByImpl: Map<string, string>,
): FoldResult {
  // ★ 没有要折叠的 —— 原样返回
  if (ifaceByImpl.size === 0) {
    return { ifaceByImpl, units, implSources: new Map() };
  }

  /** 实现 id → 接口 id（只保留接口还在的） */
  const valid = new Map<string, string>();
  for (const [implId, ifaceId] of ifaceByImpl) {
    if (units.some((u) => u.id === ifaceId) && units.some((u) => u.id === implId)) {
      valid.set(implId, ifaceId);
    }
  }
  if (valid.size === 0) {
    return { ifaceByImpl, units, implSources: new Map() };
  }

  // ── 1. 实现类的原始信息另存 ──
  const implSources = new Map<string, CodeUnit>();
  for (const implId of valid.keys()) {
    const impl = units.find((u) => u.id === implId);
    if (impl) implSources.set(implId, { ...impl });
  }

  // ── 2. 关系边改指 ──
  //
  //   ★ `impl → iface`（实现边）要**保留**，但两端都改成自己指向自己？
  //   不行 —— 那是一条自环，没有意义。
  //   ★ 正确做法：实现边直接**删掉** ——
  //   实现关系已经由接口的 `implementation` 字段表达了。
  //
  for (let i = links.length - 1; i >= 0; i--) {
    const l = links[i]!;
    const fromImpl = valid.get(l.from);
    const toImpl = valid.get(l.to);

    // ★ 实现边（impl ↔ iface）—— 删掉
    if ((fromImpl && fromImpl === l.to) || (toImpl && toImpl === l.from)) {
      links.splice(i, 1);
      continue;
    }

    if (fromImpl) l.from = fromImpl;
    if (toImpl) l.to = toImpl;
  }

  // ── 3. 链路里的节点改指 ──
  for (const chain of chains) {
    for (const node of chain.layers) {
      const target = valid.get(node.unitId);
      if (target) node.unitId = target;
    }
    // ★ 链路里的 `next`（下一跳单元 id）也要改指
    for (const node of chain.layers) {
      if (!node.next) continue;
      node.next = node.next.map((id: string) => valid.get(id) ?? id);
    }
  }

  // ── 4. 幸存单元 ──
  const survivors = units.filter((u) => !valid.has(u.id));

  return { ifaceByImpl: valid, units: survivors, implSources };
}

/**
 * ★★★ 把入口的 owner 改指到接口。
 *
 * ★ Controller 通常直接实现接口（不经过 Impl），
 *   但有些工程里 Controller 注入的是 Service 接口 ——
 *   入口的 owner 可能指向一个实现类。
 */
export function redirectEntryOwners(
  entries: { id: string; ownerUnitId?: string }[],
  ifaceByImpl: Map<string, string>,
): void {
  for (const e of entries) {
    if (!e.ownerUnitId) continue;
    const target = ifaceByImpl.get(e.ownerUnitId);
    if (target) e.ownerUnitId = target;
  }
}
