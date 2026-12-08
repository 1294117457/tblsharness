import type { MethodRef } from '../../ir/index.js';
import type { ClassSelfRef, RelationEdge, RelationMount, RelationNode } from '../relations.js';

/**
 * ════════════════════════════════════════════════════════════
 * ★★★ v29：**类去重** —— 「一个类只显示一次」
 * ════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 问题（用户原话）
    10| * ══════════════════════════════════════════════════════════════
 *
 *   「同时显示一个链路时，因为一个类中多个方法都有用到，
 *     类重复显示的情况，这个我想改为**类只显示一次**，
 *     对应所有用到的方法都高亮或者有所区分」
 *
 * ★ 真实场景：
 *
 *   链路上有 `PoolService#list` 和 `PoolService#memberCounts` ——
 *   两个**不同的方法**，但属于**同一个类**。
 *
 *   ★ v16~v28 的画布：一个方法一个框 →
 *     `PoolService` 这个类在画布上**出现了两次**，
 *     两个框都写着「PoolService」——
 *     用户看到的是「同一个类有两个框」，非常困惑 ❌
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v29 的做法
    20| * ══════════════════════════════════════════════════════════════
 *
 *   同一个类的**所有方法**合并成**一个类框**：
 *
 *     ┌────────────────────────────┐
 *     │ PoolService                │  ← 类名
 *     │ GET /api/pools             │  ← 路由串（副标题）
 *     │ ● list()      ← 中心方法    │  ← 实心高亮
 *     │ ◉ memberCounts()           │  ← 链路上出现（次级高亮）
 *     │   one()                    │  ← 同文件其它方法（灰显）
 *     └────────────────────────────┘
 *
 *   ★ 三个层次的高亮（用户的「有所区分」）：
 *     · `active`  = 中心方法        → **实心高亮**（当前焦点）
 *     · `onChain` = 链路上出现过的   → **次级高亮**（蓝色边框）
 *     · 无标记    = 同文件其它方法   → **灰显**
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 类内自引用（selfRefs）
    30| * ══════════════════════════════════════════════════════════════
 *
 *   类去重带来一个**副作用**：
 *   `PoolService#list → PoolService#memberCounts` 这条边
 *   聚合后变成「`PoolService` 连 `PoolService`」——
 *   **自己连自己**，视觉上等于消失 ❌
 *
 *   ★ 解法：内核把这类**自引用**单独记在节点的 `selfRefs` 上：
 *     `[{ from: 'list', to: 'memberCounts' }]`
 *
 * ★★★ v31：**结构化** —— 前端在类框**内部**画「主线 + 折返箭头」，
 *   直接从「list」那一行指到「memberCounts」那一行。
 *   （之前是字符串 `['list() → memberCounts()']`，
 *     只能当文字显示，画不出指向哪个槽位。）
 *
 *   ★ 语义：这是「类内部的协作」，不是「跨类的链路」。
 */

/**
 * ★★★ v29：**类去重的结果**。
 */
export interface MergeClassesResult {
  nodes: RelationNode[];
  edges: RelationEdge[];
  mounts: RelationMount[];
  /** ★ 方法 id → 类 id（供边 / 挂载点改写用） */
  methodToClass: Map<string, string>;
  /** ★ 中心节点（合并后的）—— 方法中心会变成类中心 */
  center?: RelationNode;
}

/**
 * ★★★ v29：把方法节点**按类合并**。
 *
 * @param nodes      全部节点（方法节点 + 类节点 + 入口节点）
 * @param edges      全部边
 * @param mounts     全部挂载点
 * @param classIdOf  方法 id → 类 id
 * @param centerId   中心节点 id（合并后要保持它是中心）
 */
export function mergeClasses(args: {
  nodes: Map<string, RelationNode>;
  edges: RelationEdge[];
  mounts: RelationMount[];
  classIdOf: (methodId: string) => string;
  centerId: string;
}): MergeClassesResult {
  const { nodes, edges, mounts, classIdOf, centerId } = args;

  // ══════════════════════════════════════════════════════════
  // 1) 收集方法节点 —— 按类分桶
  // ══════════════════════════════════════════════════════════
  /** 类 id → 该类在链路上出现过的方法节点 */
  const methodsByClass = new Map<string, RelationNode[]>();
  /** 非方法节点（入口 / 类 / 表）—— 原样保留 */
  const passthrough: RelationNode[] = [];

  for (const n of nodes.values()) {
    if (n.kind !== 'method') {
      passthrough.push(n);
      continue;
    }
    const classId = classIdOf(n.id);
    const arr = methodsByClass.get(classId) ?? [];
    arr.push(n);
    methodsByClass.set(classId, arr);
  }

  // ★★★ v30：**统一合并** —— 单方法类也合成类框 ★★★
  //
  //   ★ 旧行为：单方法类**保持方法框**（id = `X#foo`）。
  //
  //   ★ 为什么现在要统一：
  //     ① **id 一致** —— 同一个类在画布上的 id 必须是同一个。
  //        旧行为下，多方法的类是 `X`，单方法的类是 `X#foo` ——
  //        双击定位的行为在两种框之间**不一致**（一个跳类、一个跳方法）。
  //     ② **前端不分叉** —— 前端不用判断「这是方法框还是类框」。
  //     ③ **视觉一致** —— 画布上所有框都是「类框」语义。
  //
  //   ★ 代价：单方法类无法双击直接跳到方法 ——
  //     但框内的**方法行可以单独双击**定位到方法
  //     （前端 `onMethodDoubleClick`），所以能力没丢。
  //
  //   ★ 注意：`singleMethodClasses` 已不再需要 ——
  //     保留它只是历史包袱，直接删掉。

  // ══════════════════════════════════════════════════════════
  // 2) 合并后的节点
  // ══════════════════════════════════════════════════════════
  const out = new Map<string, RelationNode>();
  /** 方法 id → 类 id */
  const methodToClass = new Map<string, string>();

  for (const n of passthrough) {
    out.set(n.id, n);
  }

  for (const [classId, list] of methodsByClass) {
    // ── 只有一个方法 —— **也合成类框**（统一语义）──
    if (list.length === 1) {
      const only = list[0]!;
      // ★★★ v31：防御 —— 同名方法不重复进 `siblings`
      //
      //   单方法类的 `only.siblings` 来自 `siblingsOf`，
      //   正常情况下已排除自己 —— 但那是「按 ref 名」排除的。
      //   万一 ref 缺失（`method` 为 undefined），这里再兜一道，
      //   保证「中心方法名」永远不会在 `siblings` 里再出现一次。
      const onlyName = only.method?.name;
      const onlySiblings = only.siblings?.filter((s) => s.name !== onlyName);
      out.set(classId, {
        ...only,
        id: classId,
        kind: 'unit',
        // ★ 中心方法保持 active
        method: only.method ? { ...only.method, active: true } : undefined,
        // ★ 同文件其它方法保留（它们在类框里灰显）
        siblings: onlySiblings && onlySiblings.length ? onlySiblings : undefined,
      });
      methodToClass.set(only.id, classId);
      continue;
    }

    // ── 多个方法 → 合成一个类框 ──
    //
    //   ★ 中心方法优先（`active === true`），
    //     没有的话取 depth 最浅的那个。
    const sorted = [...list].sort((a, b) => {
      const aa = a.method?.active ? 0 : 1;
      const ba = b.method?.active ? 0 : 1;
      if (aa !== ba) return aa - ba;
      const da = a.depth ?? 99;
      const db = b.depth ?? 99;
      if (da !== db) return da - db;
      return (a.method?.order ?? 0) - (b.method?.order ?? 0);
    });

    const primary = sorted[0]!;

    // ★ 合并方法列表 ——
    //   · 中心方法 → `method`（active）
    //   · 链路上其它方法 → `siblings` 且标 `onChain: true`
    //   · 各方法自带的 siblings（同文件其它方法）→ 追加，去重
    const siblings: MethodRef[] = [];
    const seenMethodNames = new Set<string>();

    // ★★★ v31：**中心方法名预占位** —— 修「同一个方法显示两遍」
    //
    //   ★ 问题（真实案例 · KlineService#list）：
    //
    //     链路上有 4 个**同类**方法节点：
    //       list / loadRatioMap / applyQfq / queryStockName
    //     （`list` 内部裸调用了那三个私有方法 →
    //       方法级边把它们拉进路径，`classIdOf` 全部映射到同一个类）
    //
    //     `siblingsOf` 排除的是「**自己那个** ref」——
    //       `loadRatioMap` 节点的 siblings 里**含 `list`**。
    //
    //     ★ 于是三段拼接时，`list` 会从**别的节点的 siblings** 里漏进来，
    //       最终 `method.list`（active）+ `siblings.list` → 画布上显示两遍。
    //
    //   ★ 解法：把**中心方法名**预先塞进去重集合 ——
    //     中心方法永远只出现在 `method` 槽位上，
    //     任何同名 sibling 都不该再进 `siblings`。
    //
    //   ★ 为什么不能只在最后过滤：
    //     `seenMethodNames` 是**累积**的 ——
    //     中心方法名若不预占位，`siblings` 里先出现的同名项
    //     会占掉位置，后面的真正「链路上方法」反而被挤掉。
    const primaryName = primary.method?.name;
    if (primaryName) seenMethodNames.add(primaryName);

    for (const m of sorted.slice(1)) {
      if (!m.method) continue;
      if (seenMethodNames.has(m.method.name)) continue;
      seenMethodNames.add(m.method.name);
      siblings.push({
        ...m.method,
        active: false,
        // ★★★ v29：**链路上出现过的方法** —— 次级高亮
        onChain: true,
      });
    }

    // ★ 中心方法自己的 siblings（同文件其它方法）→ 追加到末尾，灰显
    const primarySiblings = primary.siblings ?? [];
    for (const s of primarySiblings) {
      if (seenMethodNames.has(s.name)) continue;
      seenMethodNames.add(s.name);
      siblings.push({ ...s, active: false });
    }

    // ★ 其它方法的 siblings 也并进来（它们是同文件的其它方法）
    for (const m of sorted.slice(1)) {
      for (const s of m.siblings ?? []) {
        if (seenMethodNames.has(s.name)) continue;
        seenMethodNames.add(s.name);
        siblings.push({ ...s, active: false });
      }
    }

    // ★ 副标题 —— 合并路由串（多个方法可能各自有路由）
    const subs = new Set<string>();
    for (const m of sorted) {
      if (m.sub) subs.add(m.sub);
    }

    // ★ 类框节点
    const merged: RelationNode = {
      ...primary,
      id: classId,
      kind: 'unit',
      // ★ 类名
      label: primary.label,
      // ★ 副标题 —— 路由串（可能有多个）
      sub: subs.size ? [...subs].join('\n') : undefined,
      // ★ 中心方法
      method: primary.method ? { ...primary.method, active: true } : undefined,
      // ★ 同类其它方法（链路上出现过的 + 同文件其它）
      siblings: siblings.length ? siblings : undefined,
      // ★ 方向 / 深度 —— 取最浅的
      depth: Math.min(...list.map((m) => m.depth ?? 99)),
      direction: primary.direction,
      // ★ 类框不再是「方法节点」—— `trunk` 保持原样
    };

    out.set(classId, merged);

    // ★ 方法 id → 类 id（供边 / 挂载点改写）
    for (const m of list) methodToClass.set(m.id, classId);
  }

  // ══════════════════════════════════════════════════════════
  // 3) 边 —— 按类聚合，并抽出**自引用**
  // ══════════════════════════════════════════════════════════
  const outEdges: RelationEdge[] = [];
  const edgeKeys = new Set<string>();
  /** 类 id → 自引用描述列表 */
  const selfRefs = new Map<string, ClassSelfRef[]>();

  for (const e of edges) {
    const rawFrom = e.from;
    const rawTo = e.to;
    const from = methodToClass.get(rawFrom) ?? rawFrom;
    const to = methodToClass.get(rawTo) ?? rawTo;

    // ★ 端点必须都在新节点表里
    if (!out.has(from) || !out.has(to)) continue;

    // ── 自引用 ──
    if (from === to) {
      // ★ 类内自引用 —— 单独记下来，不画成边
      // ★★★ v31：**结构化** —— 记「谁调了谁」，前端才能画框内箭头
      const ref = selfRefOf(e, rawFrom, rawTo);
      if (ref) {
        const arr = selfRefs.get(from) ?? [];
        // ★ 去重 —— 同一对方法可能有多条边（不同 confidence）
        if (!arr.some((r) => r.from === ref.from && r.to === ref.to)) arr.push(ref);
        selfRefs.set(from, arr);
      }
      continue;
    }

    // ── 跨类边 ──
    //   ★ 方法级信息**保留**（`method: {from, to}`）——
    //     连线标签仍能显示「`foo() → bar()`」，信息不丢。
    const key = `${from}->${to}`;
    if (edgeKeys.has(key)) {
      // ★ 已有这条类边 —— 看看有没有**新的方法级**信息要补
      const existing = outEdges.find((x) => `${x.from}->${x.to}` === key);
      if (existing && !existing.method && e.method) {
        existing.method = e.method;
        existing.via = existing.via ?? e.via;
      }
      continue;
    }
    edgeKeys.add(key);
    outEdges.push({ ...e, from, to });
  }

  // ★ 把 selfRefs 挂到节点上
  for (const [classId, refs] of selfRefs) {
    const node = out.get(classId);
    if (!node) continue;
    node.selfRefs = refs;
  }

  // ══════════════════════════════════════════════════════════
  // 4) 挂载点 —— host / from / to 映射到类
  // ══════════════════════════════════════════════════════════
  const outMounts: RelationMount[] = [];
  const mountKeys = new Set<string>();
  for (const m of mounts) {
    const host = m.host ? (methodToClass.get(m.host) ?? m.host) : undefined;
    const from = m.from ? (methodToClass.get(m.from) ?? m.from) : undefined;
    const to = m.to ? (methodToClass.get(m.to) ?? m.to) : undefined;
    const key = `${m.unitId}|${host ?? ''}|${from ?? ''}|${to ?? ''}`;
    if (mountKeys.has(key)) continue;
    mountKeys.add(key);
    outMounts.push({ ...m, host, from, to });
  }

  // ══════════════════════════════════════════════════════════
  // 5) 中心节点 —— 合并后要指向新的中心
  // ══════════════════════════════════════════════════════════
  let center = out.get(centerId);
  if (!center) {
    // ★ 中心是方法 id → 映射到类 id
    const classId = methodToClass.get(centerId);
    center = classId ? out.get(classId) : undefined;
  }

  return {
    nodes: [...out.values()],
    edges: outEdges,
    mounts: outMounts,
    methodToClass,
    center,
  };
}

/**
 * ★ 自引用（结构化） —— 「谁调了谁」。
 *
 * ★ 优先用边上的 `method` 信息；
 *   没有就从 id 里拆方法名。
 *
 * ★★★ v31：返回 `{ from, to }`（结构化）——
 *   前端要把它映射到类框里**具体的方法行**，
 *   才能在框内画「主线 + 折返箭头」。
 *   返回字符串的话前端只知道「有个调用」，画不出指向谁。
 */
function selfRefOf(e: RelationEdge, rawFrom: string, rawTo: string): ClassSelfRef | undefined {
  if (e.method?.from && e.method?.to) {
    return { from: e.method.from, to: e.method.to };
  }
  const fromName = methodNameOf(rawFrom);
  const toName = methodNameOf(rawTo);
  if (!fromName || !toName) return undefined;
  return { from: fromName, to: toName };
}

/**
 * ★ 自引用的文字描述 —— `list() → memberCounts()`。
 *
 * ★★★ v31：**仅用于调试 / 日志**——
 *   渲染已经改成画箭头了，不再需要这个字符串。
 */
export function selfRefDesc(ref: ClassSelfRef): string {
  return `${ref.from}() → ${ref.to}()`;
}

/** 方法 id → 方法名（`X#list` → `list`）。 */
function methodNameOf(id: string): string | undefined {
  const idx = id.lastIndexOf('#');
  if (idx < 0) return undefined;
  const rest = id.slice(idx + 1);
  const amp = rest.lastIndexOf('@');
  return amp === -1 ? rest : rest.slice(0, amp);
}
