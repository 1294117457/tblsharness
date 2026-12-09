import type { CodeUnit, Entry, Layer, MethodRef } from '../../ir/index.js';
import type { RelationDensity, RelationView } from '../relations.js';
import type { RelationEdge, RelationMount, RelationNode, RelationTrunk } from '../relations.js';
import { applyGranularity } from './granularity.js';
import type { RelationGranularity } from './granularity.js';
import { DETAIL_RULES, detailFromLegacy } from './detail.js';
import type { DetailFlags, RelationDetail } from './detail.js';
import { buildMethodMounts } from './mounts.js';
import { buildMethodPath, methodRefsOf, parseMethodId } from './methodPath.js';
import { mergeClasses } from './mergeClasses.js';
import { classIdOf } from './granularity.js';
import type { MethodPath } from './methodPath.js';
import { isRedundantEntryNode, optionalFieldsOf } from './common.js';
import { classifyMethodKind, type MethodKindContext } from '../../taxonomy/helper.js';

/**
 * ★★★ v16：**方法中心的关联视图** —— 「一个方法一个框」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 与 v14 的根本差异
 * ══════════════════════════════════════════════════════════════
 *
 *   v14：一个**类**一个框（`node.id = unitId`）
 *        → 同一个类的两个方法被折叠，链路断裂
 *
 *   v16：一个**方法**一个框（`node.id = <unitId>#<method>`）
 *        → `PoolService#list` 和 `PoolService#memberCounts` 是两个框，
 *          中间一条真实的方法调用边
 *
 * ★ 用户的原话：
 *     「我选择PoolController的list方法，我实际是想看list这个方法
 *       在对应链路上功能层、基础层关联的类和方法是那些」
 *
 *   ★ 「类**和方法**」—— 所以框必须是方法级的。
 */

/** 方法视图的构建参数。 */
export interface BuildMethodViewOptions {
  /** 中心方法 id（`<unitId>#<method>`） */
  centerMethodId: string;
  /** 全部代码单元 */
  units: CodeUnit[];
  /** 全局方法级边 */
  methodEdges: MethodEdgeLike[];
  /** 全部入口 */
  entries: Entry[];
  /** 信息密度 */
  density: RelationDensity;
  /** 是否显示旁挂依赖 */
  showInjected: boolean;
  /** 单元索引 */
  unitById: Map<string, CodeUnit>;
  /** 单元 id → 它出现在哪些链路上 */
  chainsOfUnit: Map<string, string[]>;
  /**
   * ★ 入口中心模式 —— 用户直接选了某个接口。
   *
   *   ★ 此时中心框是**入口框**，承载它的方法框降为 depth 1。
   */
  entryCenter?: {
    entryId: string;
    label: string;
    path?: string;
    ownerUnitId?: string;
    handler?: string;
  };
  /** 最多走几跳 */
  maxDepth?: number;
  /**
   * ★★★ v16：粒度 —— 「看清到哪一层」。
   *
   *   默认 `mixed` —— 方法框为主，混入少量类框（旁挂依赖）。
   */
  granularity?: RelationGranularity;
  /**
   * ★★★ v16.2：**显示层级** —— 「我要看多详细」。
   *
   *   ★ 新的一轴，取代「粒度 × 密度」两个正交开关。
   *   ★ 与 `density` / `granularity` 并存时，`detail` 优先。
   */
  detail?: RelationDetail;
  /**
   * ★★★ v29：**显示开关（位掩码）** —— 优先于 `detail`。
   */
  flags?: DetailFlags;
}

/** 方法边的最小结构（避免 import 循环）。 */
interface MethodEdgeLike {
  from: string;
  to: string;
  via: string;
  note?: string;
  confidence: number;
}

/**
 * ★★★ 构建方法中心的关联视图。
 */
export function buildMethodView(options: BuildMethodViewOptions): RelationView | undefined {
  const {
    centerMethodId,
    units,
    methodEdges,
    entries,
    density,
    showInjected,
    unitById,
    chainsOfUnit,
    entryCenter,
    maxDepth = 4,
  } = options;

  // ══════════════════════════════════════════════════════════
  // 0) 显示层级 —— 决定「节点粒度 + 是否显示数据体/支撑层」
  // ══════════════════════════════════════════════════════════
  //
  //   ★ v16.2：新的一轴（`detail`）取代「粒度 × 密度」。
  //     旧的 `density` / `granularity` 仍然接受（向后兼容），
  //     通过 `detailFromLegacy` 映射过来。
  const detail: RelationDetail =
    options.detail ??
    detailFromLegacy(density ?? 'standard', options.granularity ?? 'mixed');
  // ★★★ v29：**显示开关组** —— `flags` 优先于 `detail` 档位。
  const rules: DetailFlags = options.flags ?? {
    nodeKind: DETAIL_RULES[detail].nodeKind,
    data: DETAIL_RULES[detail].data,
    support: DETAIL_RULES[detail].support,
    methodEdges: DETAIL_RULES[detail].methodEdges,
    helper: DETAIL_RULES[detail].helper,
    fields: DETAIL_RULES[detail].fields,
    mergeClasses: DETAIL_RULES[detail].mergeClasses,
  };

  // ══════════════════════════════════════════════════════════
  // 1) 方法级双向链路
  // ══════════════════════════════════════════════════════════
  //
  //   ★★★ v26：**辅助方法重定向** —— 「点辅助方法 → 显示核心方法的链路」
  //
  //   ★ 用户原话：
  //     「点击某个辅助方法时，实际显示辅助方法关联的**核心方法的链路**」
  //
  //   ★ 判定「谁是辅助方法」需要方法级边 ——
  //     这里正好有 `methodEdges` 和 `units`。
  const helperCtx: MethodKindContext = { units, methodEdges: methodEdges as never };

  /** 判定一个方法是核心还是辅助。 */
  const helperKindOf = (unitId: string, methodName: string): 'core' | 'helper' => {
    const unit = unitById.get(unitId);
    if (!unit) return 'core';
    const sig = (unit.methods ?? []).find((m) => m.name === methodName);
    if (!sig) return 'core';
    return classifyMethodKind(sig, unit, helperCtx);
  };

  const path = buildMethodPath({
    centerMethodId,
    units,
    methodEdges: methodEdges as never,
    maxDepth,
    helperKindOf,
  });
  if (!path) return undefined;

  // ★★★ v16：中心方法必须**真的存在**。
  //
  //   否则（扫描过期 / 方法改名）中心框会指向一个不存在的方法，
  //   画布上出现一个空框 —— 不如退回文件级 BFS。
  const centerParsedEarly = parseMethodId(centerMethodId);
  const centerUnitEarly = centerParsedEarly ? unitById.get(centerParsedEarly.unitId) : undefined;
  if (
    !centerParsedEarly ||
    !centerUnitEarly ||
    !(centerUnitEarly.methods ?? []).some((m) => m.name === centerParsedEarly.name)
  ) {
    return undefined;
  }

  // ★★★ v30：**辅助方法标记** —— 链路上每个方法都要标 ★★★
  //
  //   ★ 之前 `buildRef` 不带 helper 字段 ——
  //     链路上出现过的辅助方法（合并进类框后成为 onChain 槽位）
  //     **丢了** helper 标记，只有灰显槽位还带着 ❌
  //   ★ 而链路上那批方法恰恰是用户最需要区分的
  //     （「根据调用关系链路，区分辅助方法和核心方法」）。
  const refs = methodRefsOf(path, unitById, helperKindOf);

  // ══════════════════════════════════════════════════════════
  // 2) 节点 —— 一个方法一个框
  // ══════════════════════════════════════════════════════════
  //
  //   ★ v16.2：门控改由「显示层级」（`rules`）决定：
  //     chain / flow —— 方法框
  //     class / full —— 类框（由 `applyGranularity` 转换）
  //
  //   ★ 注意：**数据体和支撑层永远不作为方法节点出现** ——
  //     它们是挂载点（`buildMethodMounts`）。
  //     否则 PO/VO 的 getter/setter 会把画布淹掉。
  const nodes = new Map<string, RelationNode>();
  const edges: RelationEdge[] = [];
  const edgeKeys = new Set<string>();

  // ★ v16.2：支撑层显示门控 —— 由 `rules.support` 决定（见下面的挂载点过滤）。

  // 按 depth 排序，保证中心在前
  const sortedMethodIds = [...path.methodIds].sort((a, b) => {
    const da = path.depthOf.get(a) ?? 99;
    const db = path.depthOf.get(b) ?? 99;
    if (da !== db) return da - db;
    return a.localeCompare(b);
  });

  // ★★★ v19：路由串索引 —— 「单元 + 方法名 → 路由串」★★★
  //
  //   ★ 为什么需要：
  //     v19 减法后，入口层的**方法框**不再额外挂一个入口框 ——
  //     路由信息如果没地方放，就丢了。
  //
  //   ★ 放哪儿：方法框的**副标题**。
  //     方法框的 label 是**类名**（`PoolController`），
  //     副标题正好补上「这个方法对外暴露的是 `GET /api/pools`」。
  //
  //   ★ 键用「单元 id + 方法名」——
  //     路径上的方法 id 可能带 arity（`#list@2`），
  //     而 entry.handler 只有方法名 —— 按方法名才对得上。
  const routeOf = new Map<string, string[]>();
  for (const e of entries) {
    if (!e.ownerUnitId || !e.handler) continue;
    const key = `${e.ownerUnitId}#${e.handler}`;
    const arr = routeOf.get(key) ?? [];
    arr.push(e.label);
    routeOf.set(key, arr);
  }

  // ★★★ v31：**同类链路上方法名索引** —— 「这个类在链路上出现过哪些方法」
  //
  //   ★ 用途：`siblingsOf` 排除「同类的链路上方法」——
  //     它们已经由 `onChain` 槽位承载了，
  //     再作为「同文件其它方法」灰显一遍就是重复。
  //
  //   ★ 真实案例（KlineService#list）：
  //     `list` 内部裸调用 `loadRatioMap` / `applyQfq` / `queryStockName`
  //     → 这三个方法也在链路上 → 它们各自成为方法节点。
  //     而 `loadRatioMap` 节点的 siblings 里含 `list`
  //     （`siblingsOf` 只排除「自己那个 ref」）——
  //     合并成类框时 `list` 会漏进 `siblings` → 显示两遍。
  const chainNamesOf = new Map<string, Set<string>>();
  for (const mid of path.methodIds) {
    const unitId = path.unitOf.get(mid);
    if (!unitId) continue;
    const name = parseMethodId(mid)?.name;
    if (!name) continue;
    const set = chainNamesOf.get(unitId) ?? new Set<string>();
    set.add(name);
    chainNamesOf.set(unitId, set);
  }

  for (const mid of sortedMethodIds) {
    const unitId = path.unitOf.get(mid);
    if (!unitId) continue;
    const unit = unitById.get(unitId);
    if (!unit) continue;

    // ★ 支撑层的方法节点 —— **它在链路上就画出来**
    //
    //   ★ 理由：支撑层单元如果在**方法路径上**，
    //     它就是「这个方法走了哪条路」的一部分 ——
    //     比如 `PoolConverter#toVO` 被 `PoolService#list` 调用，
    //     它就是链路的一环，必须画出来。
    //
    //   ★ 但如果这个支撑层是**屏障**（共享横切设施），
    //     它只是「环境」，画成「挂载点」样式更准确 ——
    //     标记在 `trunk` 上，UI 画成淡色虚线框。
    //
    //   ★ 注意：`foundationRole()` 造出来的基础层单元，
    //     `category` 也是 `'support'`（只是多一个 `layer`）——
    //     所以必须用 `!role.layer` 区分「真正的支撑层」。
    //
    // ★ 数据体 —— 永远不作为方法节点（只做挂载点）
    if (unit.role.category === 'data') continue;

    const ref = refs.get(mid);
    // ★ v16.2：这个方法所在的单元是不是「屏障」（共享横切设施 / 数据体）
    const isBarrier = path.barrierUnits.has(unitId);

    // ★★★ v19：方法框的副标题 —— 路由串 ★★★
    //
    //   ★ 入口层的方法框会显示「这个方法对外暴露的路由」——
    //     替代了被删掉的入口框，信息不丢。
    //
    //   ★ 只有入口层的方法才有路由串；
    //     其它层的副标题留空（方法框里已经有方法行了）。
    const methodName = parseMethodId(mid)?.name ?? ref?.name;
    const routes = methodName
      ? (routeOf.get(`${unitId}#${methodName}`) ?? [])
      : [];

    nodes.set(mid, {
      id: mid,
      // ★ v16：方法节点 —— UI 靠这个 kind 区分「类框」和「方法框」
      kind: 'method',
      label: unitName(unit),
      file: unit.file,
      // ★ v19：路由串 —— 入口层方法框显示「对外暴露什么」
      sub: routes.length ? routes.join('  ·  ') : undefined,
      layer: unit.role.layer,
      role: unit.role,
      // ★ v18：入口中心模式 —— **所有**方法框都比入口框深一层。
      //
      //   ★ 之前是 `entryCenter && !isCenter` —— 把 BFS 根（handler 方法）
      //     排除在外，于是它留在 depth 0，和入口框**同一层**。
      //     画布上「接口」和「实现它的方法」并排 —— 拓扑不对。
      //
      //   ★ 正确：入口框 depth 0，handler 方法 depth 1，它下游 depth 2、3…
      depth: (path.depthOf.get(mid) ?? 0) + (entryCenter ? 1 : 0),
      chainIds: chainsOfUnit.get(unitId),
      method: ref,
      // ★ v16.2：所属类的显示名 —— UI 展示「类包含着方法」用
      classLabel: unitName(unit),
      // ★ 同单元的其它方法 —— 供 UI 下拉切换，不作为节点
      //
      //   ★★★ v26：传入 `helperKindOf` —— 辅助方法标上 `helper: true`，
      //     UI 据此区分显示效果（淡显 / 折叠到「内部方法」）。
      //
      //   ★★★ v31：传入 `chainNamesOf` —— 排除**同类的链路上方法**。
      //
      //   ★ 为什么（真实案例 · KlineService#list）：
      //     `list` 内部裸调用了 `loadRatioMap` / `applyQfq` / `queryStockName`
      //     → 这三个方法**也在链路上** → 它们各自成为方法节点。
      //     而 `loadRatioMap` 节点的 siblings 里**含 `list`**
      //     （`siblingsOf` 只排除「自己那个 ref」）——
      //     合并成类框时 `list` 会从别的节点的 siblings 里漏进来，
      //     于是 `method.list` + `siblings.list` → 显示两遍。
      //
      //   ★ 解法：同类的**链路上方法**不作为「同文件其它方法」灰显 ——
      //     它们已经由 `onChain` 槽位承载了。
      siblings: siblingsOf(unit, ref, helperKindOf, chainNamesOf.get(unitId)),
      // ★ v16.2：屏障节点标成 'injected' 之外的第三态 ——
      //   'chain'    = 链路的业务环节
      //   'barrier'  = 共享横切设施（环境，不是环节）
      trunk: isBarrier ? 'barrier' : 'chain',
      // ★ 相对中心的方向 —— 上游（被谁调）/ 下游（调了谁）
      direction: path.directionOf.get(mid) ?? 'down',
    });
  }

  // ══════════════════════════════════════════════════════════
  // 3) 方法级边 —— 「A.foo() 调了 B.bar()」
  // ══════════════════════════════════════════════════════════
  for (const e of path.edges) {
    if (!nodes.has(e.from) || !nodes.has(e.to)) continue;
    const from = parseMethodId(e.from);
    const to = parseMethodId(e.to);
    if (!from || !to) continue;

    const key = `${e.from}->${e.to}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);

    edges.push({
      from: e.from,
      to: e.to,
      kind: 'code',
      via: `${from.name}() → ${to.name}()`,
      direction: path.directionOf.get(e.to) === 'up' ? 'in' : 'out',
      method: { from: from.name, to: to.name },
    });
  }

  // ══════════════════════════════════════════════════════════
  // 4) 入口 —— 路径上**任何**方法是某个接口的 handler？
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 用户选 `PoolController#list` 时 ——
  //     它正是 `GET /api/pools` 的 handler。
  //     把入口接进来，画布上就是「接口 → 方法 → 链路」。
  //
  //   ★★★ v16 修复：**不再只看中心方法** ★★★
  //
  //     旧实现只匹配 `centerMethodId` —— 于是：
  //       选 `PoolService#list`  →  上游走到了 `PoolController#list`
  //                               但入口框没接进来 ❌
  //       选 `PoolMemberMapper#selectMemberCounts`
  //                             →  上游走到了 Controller，仍没有入口框 ❌
  //
  //     ★ 用户诉求：
  //       「选择功能层或基础层方法时也是一样，
  //         核心是要能快速看选择的方法单元的入口、功能、基础的链路」
  //
  //     ★ 解法：**遍历路径上的每一个方法**，
  //       只要它是某个 Entry 的 handler，就把那个入口接进来。
  //       入口框连到**真正的 handler 方法**（不是中心）——
  //       这样「入口 → Controller#list → Service#list → Mapper」的
  //       拓扑才是正确的。
  //   ★★★ v19 减法：入口层的方法**不再额外挂一个入口框** ★★★
  //
  //   ★ 用户原话：
  //     「我选择一个方法，右侧显示了
  //       `rc-node rc-layer-entry method focus highlight`
  //       和 `rc-node rc-layer-entry entry`，去掉后者，只要前者就好了」
  //
  //   ★ 问题（减法前）：
  //     选中 `PoolController#list`（入口层方法）时，画布上有**两个框**：
  //       · `GET /api/pools`  （kind='entry'）    ← 入口框
  //       · `PoolController` （kind='method'）  ← 方法框
  //     两个框说的是**同一件事** —— 「这个接口由这个方法实现」。
  //
  //   ★ 为什么方法框就足够了：
  //     ① 路由串已经进了**方法的副标题**（v19 树侧减法）——
  //        方法框里也能拿到（`node.method`）。
  //     ② 方法框是**可点的**（能双击回树、能定位），
  //        入口框只是个静态壳。
  //     ③ 用户选的就是「这个方法」—— 他要的是**方法级**的链路，
  //        入口框在 depth 1，会把方法框往下挤一层。
  //
  //   ★★ 判据 ★★（v27 改判据）
  //     「这个入口的**承载单元**在画布上有没有方法框」→
  //       有 → 入口框是冗余的，不建。
  //
  //   ★ v27 为什么改判据：
  //     v19 的判据是「路径上的这个 handler 方法 **就是中心方法**」，
  //     于是只在「选入口层方法」时才跳过。
  //
  //     ★ 用户新诉求（v27）：
  //       「我从入口层选择某个方法也不会有多余 entry 框，
  //         就是持久层和功能层」——
  //       选功能层/持久层方法时，上游的 `Controller#list` 是**另一个**方法，
  //       老判据不命中 → 画布上多出「GET /api/pools」入口框，
  //       和入口层的 Controller 方法框**挤在同一列**，
  //       两个框说的是**同一件事** —— 「这个接口由这个方法实现」。
  //
  //     ★ 新判据：只要**承载单元已有方法框**，入口框就冗余。
  //       ① 选入口层方法   → 承载单元 = 中心所在单元 → 跳过 ✅
  //       ② 选功能层方法   → 承载单元（Controller）在链路上有方法框 → 跳过 ✅
  //       ③ 选持久层方法   → 同上 → 跳过 ✅
  //
  //   ★ 路由信息不丢 —— v19 已把路由串并进方法框的 `sub`。
  //
  //   ★ 但**其它**路径上的方法若是某个接口的 handler，
  //     而它的承载单元**没有**方法框（罕见：handler 不在路径上），
  //     那个入口框**仍然要保留** —— 那是唯一能看到路由的地方。

  for (const entry of entries) {
    if (!entry.ownerUnitId || !entry.handler) continue;

    // ★ 找出路径上「充当这个入口 handler」的方法
    //
    // ★★★ v17：按「单元 + 方法名」找，不按完整 id 找 ★★★
    //   路径上的方法 id 带 arity（`#list@2`），
    //   而 entry.handler 只有方法名 —— 比完整 id 会找不到。
    const handlerMethodId = findNodeByUnitAndName(nodes, entry.ownerUnitId, entry.handler);
    if (!handlerMethodId) continue;

    // ★★★ v27：承载单元已有节点 → **跳过入口框** ★★★
    //
    //   ★ 判据换成「承载单元有没有节点」——
    //     而不是「中心方法是不是这个 handler」。
    //
    //   ★ 这样三种视角统一：
    //     入口层 / 功能层 / 持久层 —— 都不再出现多余的入口框。
    //
    //   ★ 路由串不丢 —— v19 已把它并进方法框的 `sub`。
    if (isRedundantEntryNode(nodes.values(), entry, { entryCenter })) {
      continue;
    }

    const entryNodeId = `entry:${entry.id}`;
    if (!nodes.has(entryNodeId)) {
      const entryOwner = unitById.get(entry.ownerUnitId);
      nodes.set(entryNodeId, {
        id: entryNodeId,
        kind: 'entry',
        label: entry.label,
        file: entryOwner?.file,
        // ★ v18：入口中心模式 —— 入口框 depth 0（它是中心）；
        //   否则 depth 1（它是链路上游的邻居）。
        depth: entryCenter ? 0 : 1,
        layer: 'entry',
        chainIds: [],
        trunk: 'chain',
      });
    }

    // ★ 入口 → handler 方法 —— 方向是「进来」
    const key = `${entryNodeId}->${handlerMethodId}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    edges.push({
      from: entryNodeId,
      to: handlerMethodId,
      kind: 'http',
      via: entry.path,
      direction: 'in',
      method: { from: entry.handler, to: entry.handler },
    });
  }

  // ══════════════════════════════════════════════════════════
  // 5) 挂载点 —— 数据体 / 支撑层
  // ══════════════════════════════════════════════════════════
  const methodMounts = buildMethodMounts({
    methodIds: path.methodIds,
    unitOf: path.unitOf,
    units,
    unitById,
    // ★ 链路上已有的单元不再重复挂载（支撑层会作为节点出现）
    pathUnitIds: new Set(path.unitOf.values()),
  });

  // ★ v16.2：显示层级门控 ——
  //   chain —— 不显示挂载点
  //   flow  —— 数据体
  //   class —— 不显示挂载点
  //   full  —— 数据体 + 支撑层
  const visibleMounts = methodMounts.filter((m) => {
    if (m.domain === 'support') return rules.support;
    return rules.data;
  });

  const mounts: RelationMount[] = visibleMounts.map((m) => ({
    unitId: m.unitId,
    domain: m.domain,
    host: m.hostMethod,
    from: m.fromMethod,
    to: m.toMethod,
    kind: m.kind,
    via: m.via,
    hostMethod: m.hostMethod,
    fromMethod: m.fromMethod,
    toMethod: m.toMethod,
  }));

  // ══════════════════════════════════════════════════════════
  // ★★★ v28：**把挂载对象补进节点表**
  // ══════════════════════════════════════════════════════════
  //
  // ★ 为什么需要这一步：
  //   `buildMethodMounts` 算出了数据体 / 支撑层的 `unitId`
  //   （`AgentChatRequest` / `AgentConversationConverter`），
  //   但**数据体的方法**被有意排除出节点表（见上），
  //   而支撑层只有「在方法路径上」时才有方法节点。
  //
  //   ★ 少了这一步 → `unitId` 在 `nodes` 里找不到
  //     → 前端 `positions.has(m.unitId)` 为 false
  //     → **数据体既没有框、也没有连线**，挂载信息全丢。
  //
  // ★ 类级路径早就做了同样的事（`relations.ts` 的「补进视图」段），
  //   方法级路径漏了 —— 两边行为不一致。
  //
  // ★ 补进来的是**类框**（kind='unit'），不是方法框：
  //   数据体的 getter/setter 会把画布淹掉（这正是被排除的原因）。
  for (const m of visibleMounts) {
    if (nodes.has(m.unitId)) continue;
    const unit = unitById.get(m.unitId);
    if (!unit) continue;
    nodes.set(m.unitId, {
      id: unit.id,
      kind: 'unit',
      label: unitName(unit),
      file: unit.file,
      // ★ 数据体 / 支撑层不占主干层 —— `role.layer` 是 undefined
      layer: unit.role.layer,
      role: unit.role,
      // ★ 挂在链路下面 —— 比链路上任何一环都浅一档
      depth: (path.depthOf.get(m.hostMethod ?? m.fromMethod ?? '') ?? 1) + 1,
      chainIds: chainsOfUnit.get(unit.id),
      // ★ 数据体显示**字段**，主干/支撑层同时回落成员依赖投影
      fields: rules.fields ? optionalFieldsOf(unit) : undefined,
      // ★ 挂载对象是**横切**的 —— 不是链路的一个环节
      trunk: 'barrier',
    });
  }

  // ══════════════════════════════════════════════════════════
  // 6) 中心节点
  // ══════════════════════════════════════════════════════════
  const centerParsed = parseMethodId(centerMethodId);
  const centerUnit = unitById.get(centerParsed?.unitId ?? '');

  // ★★★ v18：入口中心 —— 中心框是**入口框**（标路由串）★★★
  //
  //   ★ 用户直接选了某个接口（`entry:<id>`）时：
  //     中心框 = 入口框（`POST /api/pools`），
  //     handler 方法框挂在它下面（depth 1）。
  //
  //   ★ 为什么不让入口框和 Controller 框合并（v8 的做法）：
  //     方法级视图里每个方法一个框 —— 合并会把「这个接口由哪个方法实现」
  //     这个信息抹掉。而入口框**有独立信息量**（路由串、方法名、HTTP 动词）。
  //
  //   ★ 入口 → handler 的边 —— 方向是「进来」。
  let center: RelationNode;
  if (entryCenter) {
    const entryNodeId = `entry:${entryCenter.entryId}`;
    const entryOwner = entryCenter.ownerUnitId
      ? unitById.get(entryCenter.ownerUnitId)
      : undefined;

    center = {
      id: entryNodeId,
      kind: 'entry',
      label: entryCenter.label,
      file: entryOwner?.file,
      layer: 'entry',
      depth: 0,
      chainIds: [],
      trunk: 'chain',
      // ★ 入口框不带方法 —— 方法在下面的 handler 框上
    };

    // ★ 入口框也放进 nodes —— 它是画布上的一个真实节点
    //
    //   ★ 注意：step 4 可能已经建过这个节点了（路径上的 handler 恰好是它）——
    //     那时建的是 depth 1；入口中心模式下它应该是 depth 0（中心）。
    //     所以这里**更新**而不是跳过。
    const existing = nodes.get(entryNodeId);
    nodes.set(entryNodeId, {
      ...center,
      depth: 0,
      ...(existing ? { file: existing.file ?? center.file } : {}),
    });

    // ★ 入口 → handler 方法
    //
    //   ★ handler 方法**一定在路径上**（它是 BFS 的起点），
    //     所以这条边的两端都在画布上。
    const handlerId = entryCenter.ownerUnitId
      ? `${entryCenter.ownerUnitId}#${entryCenter.handler}`
      : undefined;
    if (handlerId && nodes.has(handlerId)) {
      const edgeKey = `${entryNodeId}->${handlerId}`;
      if (!edgeKeys.has(edgeKey)) {
        edgeKeys.add(edgeKey);
        edges.push({
          from: entryNodeId,
          to: handlerId,
          kind: 'http',
          via: entryCenter.path,
          direction: 'in',
          method: {
            from: entryCenter.handler ?? '',
            to: entryCenter.handler ?? '',
          },
        });
      }
    }
  } else {
    // ★★★ v26：中心框用**实际中心**（可能是重定向后的核心方法）
    //
    //   ★ 用户点的是辅助方法 `listRows`，
    //     但画布中心应该是 `listBars`（它俩在同一个类框里，
    //     高亮的是 listBars）。
    const effectiveId = path.effectiveCenterId ?? centerMethodId;
    const effectiveParsed = parseMethodId(effectiveId);
    const effectiveUnit = effectiveParsed
      ? unitById.get(effectiveParsed.unitId)
      : centerUnit;

    center = {
      id: effectiveId,
      kind: 'method',
      label: effectiveUnit ? unitName(effectiveUnit) : effectiveId,
      file: effectiveUnit?.file,
      layer: effectiveUnit?.role.layer,
      role: effectiveUnit?.role,
      depth: 0,
      method: refs.get(effectiveId),
      trunk: 'chain',
      direction: 'down',
    };
  }

  // ══════════════════════════════════════════════════════════
  // 7) 旁挂依赖（showInjected）—— 「注入了但这个方法没调」
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 默认**不显示** —— 那正是用户抱怨的噪声源。
  //   ★ 打开开关时，作为「injected」节点挂在宿主旁边，
  //     明确标出「它不在方法路径上」。
  if (showInjected && rules.nodeKind === 'method') {
    addInjectedNodes({
      path,
      units,
      unitById,
      nodes,
      edges,
      edgeKeys,
      chainsOfUnit,
    });
  }

  // ══════════════════════════════════════════════════════════
  // 9) 显示层级 —— 「看清到哪一层」
  // ══════════════════════════════════════════════════════════
  //
  //   ★ v16.2：`detail` 档位直接决定节点粒度 ——
  //     chain / flow → 方法框
  //     class / full → 类框（方法聚在框里）
  //
  //   ★ 旧的 `granularity` 参数仍然支持（映射已在上游完成）。
  //
  // ★★★ v29：**类去重** —— 「一个类只显示一次」 ★★★
  //
  //   ★ 用户原话：
  //     「同时显示一个链路时，因为一个类中多个方法都有用到，
  //       类重复显示的情况，这个我想改为类只显示一次，
  //       对应所有用到的方法都高亮或者有所区分」
  //
  //   ★ 合并后：
  //     · 一个类的所有方法 → **一个类框**
  //     · 框里：中心方法（active）+ 链路上其它方法（onChain）+ 同文件其它方法
  //     · 类内自引用 → 记到 `selfRefs`（不画成「自己连自己」的边）
  //
  //   ★ 为什么放在 `applyGranularity` **之前**：
  //     `applyGranularity` 的 class 分支做的是「方法框 → 类框」的转换，
  //     但它**丢掉了方法级区分**（哪些方法在链路上）。
  //     我们先合并（保留信息），再走 `applyGranularity` 的 method/class 分支。
  //   ★ 我们先合并（保留信息），再走 `applyGranularity` 的 method/class 分支。
  // ══════════════════════════════════════════════════════════
  // ★★★ v30：**类去重** —— 「一个类只显示一次」 ★★★
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 用户原话：
  //     「不需要选择是否合并类的开关，
  //       就是一个类多个方法关联时，使用类内关联的形式显示」
  //
  //   ★ **无条件合并** —— 不再是开关：
  //     同一个类的所有方法 → **一个类框**，
  //     框里区分三种方法：
  //       · `active`  = 中心方法      → 实心高亮
  //       · `onChain` = 链路上出现过的 → 次级高亮
  //       · 无标记    = 同文件其它方法 → 灰显
  //
  //   ★ 合并后的**副作用**（类内自引用）：
  //     `PoolService#list → PoolService#memberCounts` 聚合后变成
  //     「PoolService 连 PoolService」——自己连自己，视觉上等于消失 ❌
  //     所以内核把它抽到 `selfRefs`，前端渲染成类框里的一行。
  const merged = mergeClasses({
    nodes,
    edges,
    mounts,
    classIdOf,
    centerId: center.id,
  });

  // ★★★ v29：**辅助方法开关** —— 关掉 = 辅助方法完全不出现 ★★★
  //
  //   ★ 用户原话：
  //     「复选框关掉 = 辅助方法完全不出现（树和画布都看不到）；
  //       开 = 出现但淡显（现在的行为）」
  //
  //   ★ 这里只管**画布节点里的方法列表**（`siblings`）——
  //     树侧由前端过滤（见 plugin/web 的 projectTree）。
  //   ★ 链路上的**辅助方法节点**本身不受影响 ——
  //     它是链路的真实一环，删掉会断链。
  const shaped = applyGranularity({
    nodes: new Map(merged.nodes.map((n) => [n.id, n])),
    edges: merged.edges,
    mounts: merged.mounts,
    center: merged.center ?? center,
    // ★★★ v30：**固定走 mixed** —— 「原样返回」 ★★★
    //
    //   ★ 为什么不能走 'class'：
    //     `applyGranularity` 的 class 分支会**再做一次聚合**，
    //     而且它追加 `siblings` 时用的是 `n.method`（**原始引用**）——
    //     `onChain` 标记和 `selfRefs` **全都会丢** ❌
    //
    //   ★ 为什么不能走 'method'：
    //     method 分支会剔除「纯类节点」（`kind === 'unit'` 且没有 method）——
    //     而合并后的类框**有** `method`（中心方法），所以它能活下来；
    //     但挂载对象（数据体）也是 `kind === 'unit'` 且无 method ——
    //     它靠 `mountUnitIds` 豁免，也没问题。
    //     ★ 但它会**额外过滤边**（只保留两端都在的）——
    //       合并后已经保证两端都在，白过滤一遍，且语义不明确。
    //
    //   ★ mixed 分支 = **原样返回** —— 零损耗 ✅
    //     合并的语义已经由 `mergeClasses` 完全实现了。
    granularity: 'mixed',
  });
  // ★★★ v29：**辅助方法过滤** —— 关掉就不出现在方法列表里 ★★★
  const filteredNodes = rules.helper
    ? shaped.nodes
    : shaped.nodes.map((n) => ({
        ...n,
        // ★ 只过滤**灰显的辅助方法**（siblings）——
        //   中心方法 / 链路上其它方法不受影响（它们是链路的一环）。
        siblings: n.siblings?.filter((s) => !s.helper),
      }));

  // ★ 为所有类框节点补齐属性字段（data 取 unit.fields，主干/支撑层回落 unit.deps）
  const nodesWithFields = rules.fields
    ? filteredNodes.map((n) => {
        if (n.kind !== 'unit' || n.fields !== undefined) return n;
        const unit = unitById.get(n.id);
        const fields = unit ? optionalFieldsOf(unit) : undefined;
        return fields ? { ...n, fields } : n;
      })
    : filteredNodes;

  const centerWithFields =
    nodesWithFields.find((n) => n.id === shaped.center.id) ?? shaped.center;

  return {
    center: centerWithFields,
    nodes: nodesWithFields.sort(byDepthThenLabel),
    edges: shaped.edges,
    groups: buildGroups(nodesWithFields),
    tables: [],
    entries: nodesWithFields.filter((n) => n.kind === 'entry'),
    mounts: shaped.mounts,
  };
}

/**
 * ★★★ 旁挂依赖节点 —— 「注入了但这个方法没调」。
 *
 * ★ 判据（三道过滤，与 v14 一致但改成**方法级**）：
 *   ① 来源限业务单元（功能层 / 基础层）——
 *      入口层不算（Controller 引用面太宽）
 *   ② 一跳 —— 不往下传染
 *   ③ 目标不要数据体 —— 用户问的是「依赖谁」，不是「有哪些 DTO」
 */
function addInjectedNodes(args: {
  path: MethodPath;
  units: CodeUnit[];
  unitById: Map<string, CodeUnit>;
  nodes: Map<string, RelationNode>;
  edges: RelationEdge[];
  edgeKeys: Set<string>;
  chainsOfUnit: Map<string, string[]>;
}): void {
  const { path, units, unitById, nodes, edges, edgeKeys, chainsOfUnit } = args;

  // ★ 链路上出现过的单元
  const onPath = new Set(path.unitOf.values());

  // ★ 业务单元 —— 链路上功能层 / 基础层的单元
  const businessUnits = [...path.methodIds]
    .map((mid) => path.unitOf.get(mid))
    .filter((id): id is string => !!id)
    .filter((id) => {
      const u = unitById.get(id);
      return u?.role.layer === 'function' || u?.role.layer === 'foundation';
    });

  // ★ 收集「被业务单元直接依赖、但不在链路上」的单元
  const injected = new Map<string, Set<string>>();
  for (const bu of businessUnits) {
    const unit = unitById.get(bu);
    if (!unit) continue;
    for (const dep of unit.deps ?? []) {
      const target = resolveDepUnit(dep.typeName, units, unitById, bu);
      if (!target) continue;
      if (onPath.has(target.id)) continue;
      if (target.role.category === 'data') continue;
      const hosts = injected.get(target.id) ?? new Set<string>();
      hosts.add(bu);
      injected.set(target.id, hosts);
    }
  }

  for (const [targetId, hosts] of injected) {
    const target = unitById.get(targetId);
    if (!target) continue;
    // ★ 旁挂依赖用**类级** id（不是方法级）——
    //   它本来就不在方法路径上，没有「具体哪个方法」。
    //   ★ 方法节点 id 都带 `#`，所以不会和类 id 撞。
    if (nodes.has(targetId)) continue;

    nodes.set(targetId, {
      id: targetId,
      kind: 'unit',
      label: unitName(target),
      file: target.file,
      layer: target.role.layer,
      role: target.role,
      depth: 2,
      chainIds: chainsOfUnit.get(targetId),
      // ★ 明确标出「它不在方法路径上」
      trunk: 'injected' as RelationTrunk,
    });

    // ★ 挂到宿主上 —— 挂到宿主**在链路上的那个方法**，
    //   否则边会指向一个不存在的节点（悬空）。
    for (const host of hosts) {
      const hostMethod = [...path.methodIds].find((mid) => path.unitOf.get(mid) === host);
      if (!hostMethod) continue;
      const key = `${targetId}->${hostMethod}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edges.push({
        from: targetId,
        to: hostMethod,
        kind: 'code',
        via: '旁挂依赖（未出现在方法路径上）',
        direction: 'in',
      });
      break;
    }
  }
}

/** 按依赖类型名找单元。 */
function resolveDepUnit(
  typeName: string,
  units: CodeUnit[],
  unitById: Map<string, CodeUnit>,
  fromUnitId: string,
): CodeUnit | undefined {
  if (!typeName) return undefined;
  const simple = typeName.replace(/<.*$/, '').split('.').pop() ?? typeName;
  if (!simple) return undefined;
  const fromUnit = unitById.get(fromUnitId);
  for (const u of units) {
    if (u.fqn.split('.').pop() !== simple) continue;
    if (!fromUnit || u.projectId === fromUnit.projectId) return u;
  }
  for (const u of units) {
    if (u.fqn.split('.').pop() === simple) return u;
  }
  return undefined;
}

/**
 * ★ 同单元的其它方法 —— 供 UI 下拉切换。
 *
 * ★★★ v26：**区分核心方法 / 辅助方法** ★★★
 *
 *   ★ 用户原话：
 *     「工程目录和画布中对应类中的方法**显示效果也不同**」
 *
 *   ★ 辅助方法标上 `helper: true`，
 *     让 UI 能把它画成淡显 / 加「内部」标记 / 折叠到单独分组。
 *
 *   ★ 判据由调用方传入（`helperKindOf`）——
 *     它需要方法级边（看谁调了我），而 `siblingsOf` 自己没有。
 */
function siblingsOf(
  unit: CodeUnit,
  ref: MethodRef | undefined,
  helperKindOf?: (unitId: string, methodName: string) => 'core' | 'helper',
  /**
   * ★★★ v31：**同类的链路上方法名** —— 排除用。
   *
   * ★ 为什么需要（真实案例 · KlineService#list）：
   *   `list` 内部裸调用了 `loadRatioMap` / `applyQfq` / `queryStockName`
   *   → 这三个方法**也在链路上** → 各自成为一个方法节点。
   *   而 `loadRatioMap` 节点的 siblings 里**含 `list`**
   *   （`siblingsOf` 只排除「自己那个 ref」）——
   *   合并成类框时 `list` 会从别的节点的 siblings 里漏进来，
   *   最终 `method.list`（active）+ `siblings.list` → **同一个方法显示两遍**。
   *
   * ★ 解法：同类的**链路上方法**不作为「同文件其它方法」灰显 ——
   *   它们已经由 `onChain` 槽位承载了，灰显一遍就是重复。
   */
  chainNames?: Set<string>,
): MethodRef[] | undefined {
  const methods = unit.methods ?? [];
  if (methods.length <= 1) return undefined;
  const out: MethodRef[] = [];
  methods.forEach((m, i) => {
    // ★ 排除自己那个 ref
    if (m.name === ref?.name) return;
    // ★★★ v31：排除**同类的链路上方法** —— 它们由 onChain 槽位承载
    if (chainNames?.has(m.name)) return;
    const arity = m.params?.length ?? 0;
    const isHelper = helperKindOf?.(unit.id, m.name) === 'helper';
    out.push({
      // ★★★ v17：视图层 id 用可读形式（与 path.methodIds 一致）
      id: `${unit.id}#${m.name}`,
      name: m.name,
      unitId: unit.id,
      arity,
      signature: `${m.name}(${(m.params ?? []).map((p) => `${p.type} ${p.name}`).join(', ')})${
        m.returns ? `: ${m.returns}` : ''
      }`,
      order: i,
      role: 'sibling',
      // ★★★ v26：辅助方法标记 —— UI 靠它区分显示效果
      helper: isHelper || undefined,
    });
  });
  return out.length ? out : undefined;
}

/**
 * ★★★ v17：在节点集合里按「单元 + 方法名」找节点 id。
 *
 * ★ 为什么需要：
 *   方法 id 现在带 arity（`<unitId>#<name>@<arity>`），
 *   而很多地方手上只有「单元 id + 方法名」（入口的 `entry.handler`、
 *   树里的方法项、`Entry.ownerUnitId`）——
 *   比完整 id 会找不到。
 *
 * ★ 优先匹配**完全相等**的名字；重载时取第一个（arity 不参与识别）。
 */
function findNodeByUnitAndName(
  nodes: Map<string, RelationNode>,
  unitId: string,
  name: string,
): string | undefined {
  const prefix = `${unitId}#`;
  for (const id of nodes.keys()) {
    if (!id.startsWith(prefix)) continue;
    const rest = id.slice(prefix.length);
    const amp = rest.lastIndexOf('@');
    const mname = amp === -1 ? rest : rest.slice(0, amp);
    if (mname === name) return id;
  }
  return undefined;
}

/** 单元显示名。 */
function unitName(unit: CodeUnit): string {
  return unit.fqn.split('.').pop() ?? unit.fqn;
}

/** 按层归拢节点。 */
function buildGroups(nodes: RelationNode[]): RelationView['groups'] {
  const LAYERS: { layer: Layer; label: string }[] = [
    { layer: 'entry', label: '入口层' },
    { layer: 'function', label: '功能层' },
    { layer: 'foundation', label: '基础层' },
  ];
  const groups: RelationView['groups'] = [];

  for (const { layer, label } of LAYERS) {
    const items = nodes.filter((n) => n.layer === layer && n.kind !== 'entry');
    if (items.length) groups.push({ layer, label, nodes: items });
  }
  const entries = nodes.filter((n) => n.kind === 'entry');
  if (entries.length) groups.push({ layer: 'entry', label: '入口', nodes: entries });
  const others = nodes.filter((n) => !n.layer && n.kind !== 'entry');
  if (others.length) groups.push({ label: '其它', nodes: others });

  return groups;
}

/** 排序 —— 先按 depth，再按 label。 */
function byDepthThenLabel(a: RelationNode, b: RelationNode): number {
  if (a.depth !== b.depth) return a.depth - b.depth;
  return a.label.localeCompare(b.label);
}
