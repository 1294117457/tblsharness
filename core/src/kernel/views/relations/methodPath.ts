import type { CodeUnit, MethodEdge, MethodRef } from '../../ir/index.js';
import { isCrossCut } from '../../ir/index.js';

/**
 * ★ 层 → 层序（入口 0 / 功能 1 / 基础 2）。
 *
 * ★ 声明在文件**顶部** —— `buildMethodPath` 内部要用它，
 *   而 `const` 不会像函数声明那样被提升。
 */
const LAYER_RANK: Record<string, number> = {
  entry: 0,
  function: 1,
  foundation: 2,
};

/**
 * ★★★ v16：**方法级双向链路** —— 「以某个方法为中心，两头都走」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v16 要解决的核心问题
 * ══════════════════════════════════════════════════════════════
 *
 *   用户选 `PoolController#list`，想看到的是：
 *
 *     入口层  PoolController#list
 *          ↓
 *     功能层  PoolService#list
 *          ↓
 *     功能层  PoolService#memberCounts      ← 同一个类里的另一跳！
 *          ↓
 *     基础层  PoolMemberMapper#selectMemberCounts
 *
 *   ★ v14 的实现有两个致命问题：
 *
 *     ① **只走下游**（`outByFrom`）
 *        选功能层或基础层的方法时，看不到「哪个入口调了我」——
 *        而这恰恰是用户最常问的问题。
 *
 *     ② **按单元折叠**（`pathUnitIds` + `methodOfUnit`）
 *        一个类只保留**第一个**到达的方法 ——
 *        于是 `PoolService#list → PoolService#memberCounts` 这一跳
 *        被吞掉了，链路断在功能层。
 *
 *   ★ v16 的解法：
 *     · 节点 = **方法**（`<unitId>#<method>`），不再折叠到类
 *     · 遍历 = **双向**（上游 `inByMethod` + 下游 `outByFrom`）
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么必须是「双向」
 * ══════════════════════════════════════════════════════════════
 *
 *   用户的原话：
 *     「选择功能层或基础层方法时也是一样，
 *       核心是要能快速看选择的方法单元的入口、功能、基础的链路」
 *
 *   ★ 「入口」在上游，「基础」在下游 ——
 *     想同时看到两头，就必须双向。
 *
 *   ★ 但双向不等于「把整个连通分量都拉进来」——
 *     那又变成噪声了。所以有 `maxDepth` 和 `maxNodes` 两道闸。
 */

/** 方法级链路的溯源方向。 */
export type MethodDirection = 'down' | 'up';

/** 方法级链路的边 —— 带方向标记。 */
export interface MethodPathEdge {
  /** 源方法 id（`<unitId>#<method>`） */
  from: string;
  /** 目标方法 id */
  to: string;
  /** 边的依据 */
  via: MethodEdge['via'];
  /** 边的证据 */
  note?: string;
  /** ★ 相对中心的方向 */
  direction: MethodDirection;
  /** 置信度 */
  confidence: number;
}

/**
 * ★★★ 方法级链路结果。
 */
export interface MethodPath {
  /** 中心方法 id */
  centerMethodId: string;
  /**
   * ★★★ v26：**重定向来源** —— 「用户点的其实是辅助方法」。
   *
   *   ★ 场景（用户原话）：
   *     「点击某个辅助方法时，实际显示辅助方法关联的**核心方法的链路**」
   *
   *   ★ `QuantConfigService#listRows`（private 辅助方法）→
   *     实际显示的是 `listBars` / `listFactors` 的链路。
   *
   *   ★ 这个字段记录「原始请求的方法 id」，
   *     让 UI 能提示「你点的是辅助方法，这里是它的核心方法链路」。
   *
   *   undefined = 没发生重定向（用户点的就是核心方法）。
   */
  redirectedFrom?: string;
  /**
   * ★★★ v26：**重定向到的核心方法** —— 「实际作为中心的方法」。
   *
   *   ★ 辅助方法可能有**多个**核心调用者
   *     （`listRows` 被 `listBars` / `listFactors` / `listComputors` … 调）。
   *   ★ 这时选**最靠上游**的那个当唯一中心 ——
   *     否则同时展开 5 条链路，又变成噪声了。
   */
  effectiveCenterId?: string;
  /** 走到的所有方法 id（含中心） */
  methodIds: Set<string>;
  /** 方法 id → 距离中心的跳数 */
  depthOf: Map<string, number>;
  /** 方法 id → 相对中心的方向 */
  directionOf: Map<string, MethodDirection>;
  /** 路径上的边 */
  edges: MethodPathEdge[];
  /**
   * ★ 方法 id → 所属单元 id。
   *
   *   ★ 现在**一个方法一个节点**，
   *     所以这个映射是 1:1 的 —— 不再像 v14 那样一个单元只能有一个代表方法。
   */
  unitOf: Map<string, string>;
  /**
   * ★★★ v16.2：链路上的**屏障单元** id 集合。
   *
   *   ★ 这些单元是「共享横切设施 / 数据体」——
   *     它们在链路上，但**不是链路的业务环节**。
   *
   *   ★ UI 用它做视觉区分：
   *     比如画成「挂载点」样式，而不是「链路环节」样式。
   *     这样用户一眼能看出「这个是公共设施，不是这条链路的环节」。
   */
  barrierUnits: Set<string>;
  /** 参与计算的方法边（原始） */
  sourceEdges: MethodEdge[];
}

/** 链路构建参数。 */
export interface BuildMethodPathOptions {
  /** 中心方法 id（`<unitId>#<method>`） */
  centerMethodId: string;
  /** 全部代码单元 */
  units: CodeUnit[];
  /** 全局方法级边 */
  methodEdges: MethodEdge[];
  /** 最多走几跳（默认 4） */
  maxDepth?: number;
  /** 最多多少个方法节点（默认 40 —— 防爆炸） */
  maxNodes?: number;
  /**
   * ★ 是否走**上游**（默认 true）。
   *
   *   ★ 用户要「入口 → 功能 → 基础」的完整链路，所以默认开。
   */
  includeUpstream?: boolean;
  /**
   * ★ 是否走**下游**（默认 true）。
   */
  includeDownstream?: boolean;
  /**
   * ★ 层序 —— 用于决定**优先**走哪一头。
   *
   *   ★ 语义：链路应该是「入口 → 功能 → 基础」的**单向瀑布**，
   *     所以 BFS 时**先展开上游**（往入口方向），
   *     再展开下游 —— 保证有限节点预算优先给「上游入口」。
   */
  layerOf?: (unitId: string) => string | undefined;
  /**
   * ★★★ v16.2：**语义屏障** —— 「哪些单元可以作为 BFS 的中转站」。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 为什么需要这个（用户反馈：「点一个接口方法，会显示一堆 controller」）
   * ══════════════════════════════════════════════════════════════
   *
   *   实测根因（Attribution_Analysis 工程）：
   *
   *     选 `AgentChatController#chat` → BFS 走到 40 个方法，
   *     里面包含 **7 个 AgentChatController 自己的方法**
   *     和 **7 个 AgentModelController 的方法**。
   *
   *   ★ 它们是怎么进来的？**穿过了一个共享工具类**：
   *
   *       AgentChatController#chat
   *            └─→ UserContext#requireUserId     ← 共享静态上下文工具
   *                  └─→ AgentChatController#conversations   ❌
   *                  └─→ AgentModelController#list          ❌
   *                  └─→ UserController#assignRole          ❌
   *
   *     `UserContext.requireUserId()` 被**全工程 13 个 controller 方法**调用。
   *     BFS 走到它之后，「谁调了我」= 13 个 controller 方法 ——
   *     于是**整个工程的 controller 都被拉进来了**。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 语义屏障的原理
   * ══════════════════════════════════════════════════════════════
   *
   *   共享工具（`UserContext` / `ApiResponse` / `JwtAuthInterceptor` …）
   *   是**横切关注点**，不是链路的一环。
   *
   *   ★ 判据：**它不是「谁调用了我」意义上的上游** ——
   *     它被很多不相干的方法调用，说明它是**公共设施**。
   *
   *   ★ 所以：
   *     · 可以**走到**它（它是链路的一环，应该显示）
   *     · 但**不能穿过**它继续往上走
   *       （否则会扇出到全工程）
   *
   *   ★ 这与「数据体不展开」是同一个思路：
   *     **挂载点 ≠ 路径节点**。
   */
  isBarrier?: (unitId: string) => boolean;
  /**
   * ★★★ v26：**辅助方法重定向** —— 「点辅助方法 → 显示核心方法的链路」。
   *
   *   ★ 用户原话：
   *     「点击某个辅助方法时，实际显示辅助方法关联的**核心方法的链路**」
   *
   *   ★ 判定「谁是辅助方法」需要方法级边（看谁调了我），
   *     所以由调用方（`buildMethodView`）传进来：
   *     它已经有 `methodEdges` 和 `units` 了。
   *
   *   ★ 不传 = 不做重定向（保持原行为）。
   */
  helperKindOf?: (unitId: string, methodName: string) => 'core' | 'helper';
}

/**
 * ★★★ 默认的语义屏障判据 —— 「共享横切设施」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（按优先级）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **无层支撑层单元**（`role.category === 'support'` 且 `role.layer` 为空）
 *      —— `UserContext` / `ApiResponse` / `DateUtils` / `JwtAuthInterceptor`
 *      ★ 这些是**横切设施**，不是链路的业务环节。
 *
 *   ② **无层数据体单元**（`role.category === 'data'` 且 `role.layer` 为空）
 *      —— PO / VO / DTO
 *      ★ 数据体是**载体**，不是链路环节。
 *      ★ 它们本来就只做挂载点，不该成为 BFS 中转站。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么不用「调用者数量」来判定
 * ══════════════════════════════════════════════════════════════
 *
 *   一个更聪明的判据是「这个方法被多少个**不同类**调用」——
 *   超过阈值就说明它是公共设施。
 *
 *   ★ 但那需要先跑一遍统计，且阈值是拍脑袋的。
 *     用**层身份**判定更稳：
 *     「支撑层 / 数据体 / 无层」在架构上就是横切的东西，
 *     这是**分类系统已经给出的结论**，不该在 BFS 里重新猜。
 */
export function defaultBarrierOf(unit: CodeUnit): boolean {
  // ★ 有层的单元（entry / function / foundation）一定是链路环节 —— 不是屏障。
  if (unit.role.layer) return false;
  // ★ 无层的支撑层（util / converter / interceptor / context）—— 屏障。
  if (isCrossCut(unit.role)) return true;
  // ★ 无层的数据体（PO / VO / DTO）—— 屏障。
  if (unit.role.category === 'data') return true;
  return false;
}

/**
 * ★★★ v16.2：**扇出度** —— 「这个方法被多少个**不同的类**调用」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要这个
 * ══════════════════════════════════════════════════════════════
 *
 *   光看「层身份」不够 ——
 *   `UserContext`（共享上下文）和 `PoolConverter`（转换器）
 *   **都是无层支撑层**，但语义完全不同：
 *
 *     UserContext   —— 被 13 个**不相干**的 controller 调用
 *                      → 公共设施 → 屏障（不能穿过）
 *
 *     PoolConverter —— 只被 `PoolService` 调用
 *                      → 链路的**一环** → 不是屏障
 *
 *   ★ 判据：**调用者的类多样性**。
 *     被多个**不同类**调用 → 公共设施。
 *     只被一个类调用 → 专属协作者，是链路环节。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 阈值为什么是 3
 * ══════════════════════════════════════════════════════════════
 *
 *   2 个不同类调用 —— 还可能是「正常的公共工具」（比如两个 Service 共用一个 Util）
 *   3 个及以上 —— 几乎必然是**横切设施**
 *
 *   ★ 这是一个**启发式**，不是硬结论 ——
 *     所以它只用来决定「要不要**穿过**这个节点继续走」，
 *     不影响「要不要**显示**这个节点」。
 *     判断错了最多是多显示几个节点，不会丢掉链路。
 */
export const BARRIER_FANOUT_THRESHOLD = 3;

/**
 * ★ 计算「一个方法被多少个**不同的类**调用」。
 *
 * ★★★ v17：按「单元 + 方法名」匹配，不比 arity ★★★
 *
 *   ★ 为什么不能比完整 id：
 *     调用方传进来的 id 带 arity（`#save@1`），
 *     而这里按方法枚举构造的 id 未必带（继承方法、参数名不同的重载）——
 *     比完整 id 会漏掉真实的调用关系。
 *
 *   ★ 方法名 + 单元已经足够定位「哪个类的哪个方法」——
 *     arity 只用于**区分重载**，不用于**识别调用**。
 *
 * @param methodId 被检查的方法 id（`<unitId>#<method>@<arity>`）
 * @param edges    全局方法级边
 * @returns 调用者的类数量（去重）
 */
export function callerClassCount(
  methodId: string,
  edges: { from: string; to: string }[],
): number {
  const target = splitMethodId(methodId);
  if (!target) return 0;

  const callers = new Set<string>();
  for (const e of edges) {
    const src = splitMethodId(e.to);
    if (!src) continue;
    if (src.unitId !== target.unitId || src.name !== target.name) continue;
    const at = e.from.lastIndexOf('#');
    if (at <= 0) continue;
    callers.add(e.from.slice(0, at));
  }
  return callers.size;
}

/**
 * ★ 拆方法 id —— 只取「单元 + 方法名」，忽略 arity。
 */
function splitMethodId(id: string): { unitId: string; name: string } | null {
  const at = id.lastIndexOf('#');
  if (at <= 0) return null;
  const unitId = id.slice(0, at);
  const rest = id.slice(at + 1);
  const amp = rest.lastIndexOf('@');
  const name = amp === -1 ? rest : rest.slice(0, amp);
  if (!unitId || !name) return null;
  return { unitId, name };
}

/**
 * ★★★ 计算「一个**单元**的扇出度」—— 它的方法最多被几个不同的类调用。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么按单元取**最大值**，而不是取第一个方法
 * ══════════════════════════════════════════════════════════════
 *
 *   实测（Attribution_Analysis 工程）：
 *
 *     UserContext 的方法及各自扇出：
 *       set           → 1 个调用类
 *       get           → 1 个调用类
 *       require       → 1 个调用类
 *       requireUserId → **3 个调用类**  ← 噪声的真正来源
 *       clear         → 1 个调用类
 *
 *   ★ 如果只取「第一个方法」（`set`），扇出只有 1 —— 判据失效，
 *     屏障不生效，13 个 controller 方法照样被拉进来。
 *
 *   ★ 取**最大值**才是对的：
 *     只要这个单元的**任何一个方法**被 3+ 个类调用，
 *     它就是公共设施 → 屏障。
 *
 *   ★ 这也符合直觉：
 *     「这个类是不是公共设施」=「它最容易被共享的那个方法有多共享」。
 */
export function unitFanout(unit: CodeUnit, edges: { from: string; to: string }[]): number {
  let max = 0;
  for (const m of unit.methods ?? []) {
    const n = callerClassCount(`${unit.id}#${m.name}@${m.params?.length ?? 0}`, edges);
    if (n > max) max = n;
  }
  return max;
}

/**
 * ★★★ 解析方法 id —— `<unitId>#<method>@<arity>`。
 *
 * ★★★ v17：统一到 `ir/methodId.ts`（单一事实源）。
 *
 * ★ 注意这里用 `lastIndexOf('#')` 而不是 `indexOf('#')` ——
 *   方法名里理论上不会有 `#`，但用 last 更稳。
 */
export function parseMethodId(methodId: string): { unitId: string; name: string; arity: number } | null {
  const at = methodId.lastIndexOf('#');
  if (at <= 0) return null;
  const unitId = methodId.slice(0, at);
  const rest = methodId.slice(at + 1);
  if (!rest) return null;
  const amp = rest.lastIndexOf('@');
  if (amp === -1) return { unitId, name: rest, arity: -1 };
  const name = rest.slice(0, amp);
  const arity = Number(rest.slice(amp + 1));
  if (!name || !Number.isFinite(arity)) return null;
  return { unitId, name, arity };
}

/**
 * ★★★ 构造方法 id —— `<unitId>#<method>`。
 *
 * ★ v17：arity **不参与 id** —— id 要保持可读。
 *   需要参数个数时读 `MethodRef.arity`。
 */
export function methodIdOf(unitId: string, methodName: string): string {
  return `${unitId}#${methodName}`;
}

/**
 * ★★★ 构建方法级**双向**链路。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 与 v14 的差异（这是本次重构的重点）
 * ══════════════════════════════════════════════════════════════
 *
 *   | 维度        | v14                    | v16                      |
 *   |-------------|------------------------|--------------------------|
 *   | 节点粒度    | 单元（类）             | **方法**                 |
 *   | 遍历方向    | 只下游                 | **双向**（上游 + 下游）  |
 *   | 同类多方法  | 折叠成第一个 ❌         | 各自成节点 ✅            |
 *   | 降级边      | 排除                   | 排除（`fallback` 不算）  |
 *
 * @returns 链路；中心方法不存在时返回 undefined
 */
export function buildMethodPath(options: BuildMethodPathOptions): MethodPath | undefined {
  const {
    centerMethodId,
    units,
    methodEdges,
    maxDepth = 4,
    maxNodes = 40,
    includeUpstream = true,
    includeDownstream = true,
  } = options;

  const parsed = parseMethodId(centerMethodId);
  if (!parsed) return undefined;

  const unitById = new Map(units.map((u) => [u.id, u]));
  if (!unitById.has(parsed.unitId)) return undefined;

  // ══════════════════════════════════════════════════════════
  // 1) 建双向索引
  // ══════════════════════════════════════════════════════════
  //
  //   ★ `outByFrom` —— 这个方法调了谁（下游）
  //   ★ `inByMethod` —— 谁调了这个方法（上游）
  //
  //   ★ 关键：**按方法 id 索引，不是按单元索引** ——
  //     这正是 v14 折叠掉「同类的第二个方法」的根因。
  //
  // ★★★ v17：索引用**可读 id** ★★★
  //   方法 id 全局统一为 `<unitId>#<method>` —— 事实层、视图层一致，
  //   所以索引和 BFS 用同一个 key，不会出现「索引查不到」。
  const outByFrom = new Map<string, MethodEdge[]>();
  const inByMethod = new Map<string, MethodEdge[]>();

  for (const e of methodEdges) {
    // ★ 排除文件级降级边 —— 那是「猜的」，不是「真走的」
    if (e.via === 'fallback') continue;
    const outArr = outByFrom.get(e.from) ?? [];
    outArr.push(e);
    outByFrom.set(e.from, outArr);
    const inArr = inByMethod.get(e.to) ?? [];
    inArr.push(e);
    inByMethod.set(e.to, inArr);
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v23：**调用者层序索引** —— 「每个单元被哪些层的单元调用」
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 用途：给**无层单元**（支撑层 / 数据体）算出「有效层序」。
  //
  //     `PoolConverter` 的 role 里没有 `layer`，
  //     但它在链路上的真实位置由「谁调它」决定 ——
  //     被 `PoolService`（功能层）调 → 有效层序 = 1。
  //
  //   ★ 没有这个索引，上游剪枝对无层单元**完全失效**。
  const callerRanks = new Map<string, number[]>();
  for (const e of methodEdges) {
    if (e.via === 'fallback') continue;
    const caller = splitMethodId(e.from);
    const callee = splitMethodId(e.to);
    if (!caller || !callee) continue;
    const callerUnit = unitById.get(caller.unitId);
    if (!callerUnit?.role.layer) continue;
    const arr = callerRanks.get(callee.unitId) ?? [];
    arr.push(LAYER_RANK[callerUnit.role.layer]!);
    callerRanks.set(callee.unitId, arr);
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v26：**辅助方法重定向** —— 「点辅助方法 → 显示核心方法的链路」
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 用户原话：
  //     「点击某个辅助方法时，实际显示辅助方法关联的**核心方法的链路**」
  //
  //   ★ 真实案例（QuantConfigService）：
  //
  //     private listRows(...)      ← 用户点的（辅助方法）
  //       ↑ 被调
  //     public listBars()         ← 核心方法（对外契约）
  //       ↓ 调
  //     QuantClient#configBars    ← 基础层·远程
  //
  //   ★ 点 `listRows` 时想看的是下面那条链，
  //     而不是 `listRows` 自己那个「拆信封」的小链路。
  //
  //   ★★★ 为什么选「最靠上游」的那个核心方法当唯一中心 ★★★
  //
  //     `listRows` 被 5 个核心方法调用：
  //       listBars / listFactors / listComputors
  //       listBarFactors / listFactorComputors
  //
  //     ★ 全部展开 → 同时显示 5 条链路 → 又变成噪声了 ❌
  //     ★ 只选一个 → 用户可能点开的是「不是我关心的那条」⚠️
  //
  //   ★ 解法：选**层序最靠上游**的那个
  //     （`LAYER_RANK` 越小 = 越靠入口）。
  //     这样链路的「上端」始终连着入口层，符合「入口→功能→基础」的直觉。
  //
  //   ★ 全部核心调用者**层序相同**时（比如都在功能层），
  //     取**方法 id 字典序最小**的 —— 保证稳定、可复现。
  const redirectedFrom = options.helperKindOf
    ? resolveHelperRedirect({
        centerMethodId,
        parsed,
        unitById,
        methodEdges,
        helperKindOf: options.helperKindOf,
        callerRanks,
      })
    : undefined;

  // ★ 实际作为 BFS 起点的中心
  const effectiveCenterId = redirectedFrom?.effectiveCenterId ?? centerMethodId;
  const effectiveParsed = redirectedFrom
    ? parseMethodId(effectiveCenterId)!
    : parsed;

  // ══════════════════════════════════════════════════════════
  // 2) BFS —— 双向 + 语义屏障
  // ══════════════════════════════════════════════════════════
  //
  //   ★★★ v16.2 关键改动：**屏障不作为中转站** ★★★
  //
  //   屏障单元（共享横切设施 / 数据体）可以**被走到** ——
  //   它是链路的一环，应该显示；
  //   但**不能从它继续展开** ——
  //   否则「谁调用了 UserContext.requireUserId」
  //   会把全工程 13 个 controller 方法都拉进来。
  const methodIds = new Set<string>([effectiveCenterId]);
  const depthOf = new Map<string, number>([[effectiveCenterId, 0]]);
  const directionOf = new Map<string, MethodDirection>([[effectiveCenterId, 'down']]);
  const unitOf = new Map<string, string>([[effectiveCenterId, effectiveParsed.unitId]]);
  const edges: MethodPathEdge[] = [];
  const seenEdgeKeys = new Set<string>();

  /** ★ 屏障单元 id 集合 —— 这些单元「只进不出」。 */
  const barrierUnits = new Set<string>();

  /**
   * ★★★ v16.2：**扇出感知的屏障判定**。
   *
   *   ★ 无层支撑层（`UserContext` / `PoolConverter` …）要**再看一层**：
   *
   *     被 ≥3 个**不同的类**调用 → 公共设施 → **屏障**（不能穿过）
   *     只被 1~2 个类调用     → 专属协作者 → **不是屏障**（是链路一环）
   *
   *   ★ 数据体（PO / VO / DTO）**永远**是屏障 ——
   *     它们本来就只做挂载点，不是链路环节。
   *
   *   ★ 为什么要按**类**去重而不是按方法：
   *     `UserContext.requireUserId` 被 13 个 controller 的 13 个**方法**调用，
   *     但那是 3 个 controller **类** —— 类去重后仍然 ≥3，判据成立。
   */
  const isBarrierUnit = (unitId: string): boolean => {
    const u = unitById.get(unitId);
    if (!u) return false;
    // ★ 有层的单元永远不是屏障
    if (u.role.layer) return false;
    // ★ 数据体永远是屏障
    if (u.role.category === 'data') return true;
    // ★ 无层支撑层 —— 看扇出度（取该单元**所有方法的最大值**）
    if (!isCrossCut(u.role)) return false;
    return unitFanout(u, methodEdges) >= BARRIER_FANOUT_THRESHOLD;
  };

/**
 * ★★★ v23：**有效层序** —— 「这个单元在链路上算哪一层」。
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么不能直接用 `role.layer`
 * ══════════════════════════════════════════════════════════════
 *
 *   实测（PoolController#list）：
 *
 *     `PoolConverter`（转换器）的 role 是
 *       { category: 'support', supportKind: 'util' }  —— **没有 layer**
 *
 *   但它**在链路的功能层和基础层之间** ——
 *     `PoolService#list → PoolConverter#toVO`（转换）
 *     `PoolConverter#toVO → StockPoolPO#getId`（取数据）
 *
 *   ★ 如果「没有层」= 不可比较，
 *     那 `PoolConverter` 的上游剪枝就**完全失效** ——
 *     于是 `PoolService` 的 7 个兄弟方法
 *     （`#create` / `#one` / `#patch` …）全被拉进来。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 解法：**有效层序 = 自身层序，或它最常被调用的那一层**
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 无层单元（支撑层 / 数据体）在链路里的位置，
 *     由「**谁调它**」决定 —— 这才是它在链路上的真实位置。
 *
 *     `PoolConverter#toVO` 被 `PoolService`（功能层）调
 *       → 它的有效层序 = 功能层(1)
 *       → 上游剪枝时，调用者必须是入口层(0) ——
 *         `PoolService#create`（同层）被剪掉 ✅
 *
 *   ★ 判据用「调用它的单元的**最小层序**」——
 *     取最靠上游的那个（最保守：最容易被剪）。
 */
function effectiveRank(
  unitId: string,
  unitById: Map<string, CodeUnit>,
  callerRanks: Map<string, number[]>,
): number | undefined {
  const unit = unitById.get(unitId);
  if (!unit) return undefined;
  // ★ 自己有层 → 直接用
  if (unit.role.layer) return LAYER_RANK[unit.role.layer];

  // ★ 无层 → 看「谁调它」
  const callers = callerRanks.get(unitId);
  if (callers?.length) {
    // ★ 取**最小**层序（最上游的那个调用者）
    return Math.min(...callers);
  }
  return undefined;
}

/**
 * ★★★ v23：**上游遍历的「兄弟剪枝」** —— 「谁调了我」的收窄判据。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 病根（实测 PoolController#list）
 * ══════════════════════════════════════════════════════════════
 *
 *   `PoolService#list` 被 9 个方法调用：
 *     PoolController#list / AgentToolController#pools
 *     PoolService#create / #one / #patch / #members / #memo
 *     PoolService#bySymbol / #opOne
 *
 *   ★ 后面 7 个是 **PoolService 自己的兄弟方法** ——
 *     它们和 `#list` **在同一层**（功能层），
 *     只是碰巧也调了同一个转换器 `PoolConverter#toVO`。
 *
 *   ★ 上游 BFS 走到 `PoolConverter#toVO`（depth 2）时，
 *     它的**上游**是那 9 个调用者 ——
 *     于是 7 个兄弟方法全被拉进来，depth=3。
 *
 *   ★ 结果：用户选 `PoolController#list`，
 *     画布上出现 `PoolService#create` / `#one` / `#patch` /
 *     `#members` / `#memo` / `#bySymbol` / `#opOne` ——
 *     **正是用户抱怨的「一堆功能层的 service」**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 修法：上游只走「**跨层**」的调用者
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 判据：调用者的**有效层序**必须比被调方法**更靠上游**。
 *     入口层(entry=0) → 功能层(function=1) → 基础层(foundation=2)
 *
 *   ★ 为什么这样对：
 *     「谁调了我」在**链路语义**上指的是
 *     「**上游那条链路**上谁调了我」——
 *     兄弟方法（同一个类里的另一个方法）不在链路上，
 *     它们只是「同一个协作者的其他使用者」。
 *
 *   ★ 同层调用仍然要**保留**（比如 `PoolService#list → #memberCounts`）：
 *     那是**下游**的同层调用，属于「这条链路走了哪条路」——
 *     下游不受此剪枝影响。
 *
 * ★ 例外：**同单元**的调用（`PoolService#list → PoolService#memberCounts`）
 *   —— 那是「同类自调用」，是链路的真实一环，
 *   必须保留（走的是**下游**方向，不受上游剪枝影响）。
 */
function isUpstreamWorthy(
  callerRank: number | undefined,
  calleeRank: number | undefined,
  sameUnit: boolean,
): boolean {
  // ★ 同类自调用 —— 永远保留（链路的真实一环）
  if (sameUnit) return true;

  // ★ 调用者没有层（纯数据体 / 未知）→ 不作为上游
  if (callerRank === undefined) return false;
  // ★ 被调方法没有层 → 不做剪枝（横切设施的调用者都可能有意义）
  if (calleeRank === undefined) return true;

  // ★ **跨层**才算上游 —— 同层（兄弟方法）剪掉
  return callerRank < calleeRank;
}

/**
 * ★ 展开一个方向。
 *
 * @param edgesOf 当前方法的方法级边
 * @param pick    边指向的**相邻方法**（下游取 `to`，上游取 `from`）
 * @param dir     方向
 */
  /**
   * ★★★ v17：方法 id → **可读形式**（剥掉 arity 后缀）。
   *
   * ══════════════════════════════════════════════════════════════
   * ★ 为什么关联视图要用可读 id
   * ══════════════════════════════════════════════════════════════
   *
   *   事实层的方法 id 是**严格形式**：`<unitId>#<name>@<arity>`
   *   （解决重载冲突）。
   *
   *   ★ 但关联视图是**展示层** —— 它的节点 id 会出现在：
   *     · UI 的 React key
   *     · 「双击画布方法 → 树里定位」的锚点
   *     · 边的 from / to
   *
   *   ★ 在这里统一剥掉 arity 有两个好处：
   *     ① 视图层的 id 一眼能读懂（`PoolService#list` 而不是 `PoolService#list@1`）
   *     ② 与树里的方法项 id 保持一致 —— 定位才能对上
   *
   *   ★ 严格 id 仍然存在于**事实层**（`facts.json` 的 `methodEdges`），
   *     需要精确引用时用那一层。
   */
  const expand = (
    edgesOf: MethodEdge[],
    pick: (e: MethodEdge) => string,
    dir: MethodDirection,
    depth: number,
  ): void => {
    if (depth >= maxDepth) return;
    if (methodIds.size >= maxNodes) return;

    for (const e of edgesOf) {
      if (methodIds.size >= maxNodes) return;
      const neighborId = pick(e);
      const np = parseMethodId(neighborId);
      if (!np) continue;
      // ★ 目标单元必须真实存在 —— 否则是悬空边
      if (!unitById.has(np.unitId)) continue;
      if (methodIds.has(neighborId)) continue;

      // ★★★ v23：**数据体方法不进路径** ★★★
      //
      //   ★ 数据体（PO / VO / DTO / Request）的方法**永远不作为方法节点出现**
      //     （它们只做挂载点）——
      //     所以把它们收进路径**毫无收益**，却要占 `maxNodes` 预算。
      //
      //   ★ 实测代价（PoolController#list）：
      //     `PoolQuery` / `PoolVO` / `StockPoolPO` 的 getter/setter
      //     一口气吃掉 25+ 个节点配额，
      //     结果 `PoolMemberMapper#selectMemberCounts`（真正的第 3 跳）
      //     **被挤掉了** —— 用户看不到「这个接口最终查了哪张表」。
      //
      //   ★ 修法：数据体单元的方法**不进路径**。
      //     它们的信息由挂载点（`buildMethodMounts`）承载 ——
      //     「哪个方法带了哪个 DTO」照样能看到。
      //
      //   ★ 注意：这里**必须**在 `methodIds.add` 之前判断 ——
      //     否则它们先占了预算再被删掉，预算已经被浪费了。
      if (unitById.get(np.unitId)?.role.category === 'data') continue;

      // ★★★ v23：**上游兄弟剪枝** ★★★
      //
      //   上游方向（`dir === 'up'`）时，调用者必须**跨层**
      //   才值得拉进来 ——
      //
      //   ★ 否则「`PoolService#list` 的调用者」里
      //     那 7 个 **PoolService 自己的兄弟方法**
      //     （`#create` / `#one` / `#patch` …）
      //     会因为「都调了 `PoolConverter#toVO`」而被一起拉进来。
      //
      //   ★ 这正是用户抱怨的「一堆功能层的 service」。
      //
      //   ★ 下游方向不受影响 —— 同类自调用
      //     （`PoolService#list → PoolService#memberCounts`）
      //     是链路的真实一环，必须保留。
      if (dir === 'up') {
        const caller = splitMethodId(e.from);
        const callee = splitMethodId(e.to);
        const sameUnit = !!caller && !!callee && caller.unitId === callee.unitId;
        const callerRank = caller
          ? effectiveRank(caller.unitId, unitById, callerRanks)
          : undefined;
        const calleeRank = callee
          ? effectiveRank(callee.unitId, unitById, callerRanks)
          : undefined;
        if (!isUpstreamWorthy(callerRank, calleeRank, sameUnit)) continue;
      }

      methodIds.add(neighborId);
      depthOf.set(neighborId, depth + 1);
      directionOf.set(neighborId, dir);
      unitOf.set(neighborId, np.unitId);
      // ★ 标记屏障 —— 它可以显示，但不再往下展开。
      if (isBarrierUnit(np.unitId)) barrierUnits.add(np.unitId);

      const key = `${e.from}->${e.to}`;
      if (!seenEdgeKeys.has(key)) {
        seenEdgeKeys.add(key);
        edges.push({
          from: e.from,
          to: e.to,
          via: e.via,
          note: e.evidence,
          direction: dir,
          confidence: e.confidence,
        });
      }
    }
  };

  let frontier: string[] = [effectiveCenterId];
  let depth = 0;
  while (frontier.length && depth < maxDepth) {
    const next: string[] = [];
    for (const cur of frontier) {
      // ★★★ v16.2：**屏障不展开** ★★★
      //   当前方法所在的单元是屏障（共享横切设施 / 数据体）——
      //   它自己是链路上的一环（已显示），
      //   但**不能从它继续往上/往下走**。
      const curUnitId = unitOf.get(cur);
      if (curUnitId && barrierUnits.has(curUnitId)) continue;

      // ★★★ v23：**方向纯净** —— 上游链只往上，下游链只往下 ★★★
      //
      //   ★ 问题（用户原话：「当我选择 PoolController 的 list 方法时，
      //     会显示那么多功能层的 service」）：
      //
      //     旧 BFS 让**每个**前沿节点同时向上下两个方向展开：
      //
      //       PoolController#list
      //          └─ down → PoolConverter#toVO        (d=2)
      //                     └─ up → PoolService#create  (d=3)  ❌ 兄弟方法
      //                     └─ up → PoolService#one     (d=3)  ❌ 兄弟方法
      //                     └─ up → PoolService#patch   (d=3)  ❌ 兄弟方法
      //
      //     ★ 「先往下走到转换器，再从转换器往回走」——
      //       凡是调过这个转换器的**其它**方法，全被拉进来。
      //
      //   ★ 解法：**一个节点只沿它到达的方向继续走**。
      //     · 走**上游**到的节点 → 只继续往上
      //     · 走**下游**到的节点 → 只继续往下
      //     · 中心节点 → 两头都走（它是链路的原点）
      //
      //   ★ 这样「上游链」永远是入口方向的一条直线，
      //     「下游链」永远是基础方向的一条直线 —— 不会交叉污染。
      const curDir = directionOf.get(cur) ?? 'down';

      // ★ 上游优先 —— 链路的语义是「入口 → 功能 → 基础」的瀑布，
      //   有限预算要优先保证「这个方法是被谁调的」可见。
      if (includeUpstream && (curDir === 'up' || cur === effectiveCenterId)) {
        expand(inByMethod.get(cur) ?? [], (e) => e.from, 'up', depth);
      }
      if (includeDownstream && (curDir === 'down' || cur === effectiveCenterId)) {
        expand(outByFrom.get(cur) ?? [], (e) => e.to, 'down', depth);
      }
    }
    // 收集下一层
    const seen = new Set(frontier);
    for (const [mid, d] of depthOf) {
      if (d === depth + 1 && !seen.has(mid)) next.push(mid);
    }
    frontier = next;
    depth++;
  }

  return {
    centerMethodId,
    // ★★★ v26：重定向信息 —— 「你点的是辅助方法，这是它的核心方法链路」
    redirectedFrom: redirectedFrom?.redirectedFrom,
    effectiveCenterId: redirectedFrom?.effectiveCenterId,
    methodIds,
    depthOf,
    directionOf,
    edges,
    unitOf,
    barrierUnits,
    sourceEdges: methodEdges,
  };
}

/**
 * ★★★ v26：**辅助方法 → 核心方法** 的中心重定向。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 流程
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 中心方法是不是辅助方法？ —— 不是 → 不重定向
 *   ② 找它的**核心调用者**（调了它的核心方法）
 *   ③ 在核心调用者里选**层序最靠上游**的那个当新中心
 *      —— 同层序时取方法 id 字典序最小（稳定、可复现）
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么选「最靠上游」的那个
 * ══════════════════════════════════════════════════════════════
 *
 *   `listRows` 被 5 个核心方法调用，全在功能层。
 *   ★ 全展开 → 5 条链路 → 噪声 ❌
 *   ★ 选一个 → 至少有一条「完整」的链（入口→功能→基础）✅
 *
 *   ★ 层序用 `LAYER_RANK`（entry=0 / function=1 / foundation=2）：
 *     如果某个核心调用者在**入口层**（比如 Controller 里的私有方法），
 *     选它 → 链路能一路走到入口。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 兜底
 * ══════════════════════════════════════════════════════════════
 *
 *   找不到核心调用者（孤儿辅助方法）→ **不重定向**，
 *   仍然按原方法建链 —— 宁可显示原样，也不要空画布。
 */
function resolveHelperRedirect(args: {
  centerMethodId: string;
  parsed: { unitId: string; name: string; arity: number };
  unitById: Map<string, CodeUnit>;
  methodEdges: MethodEdge[];
  helperKindOf: (unitId: string, methodName: string) => 'core' | 'helper';
  callerRanks: Map<string, number[]>;
}): { redirectedFrom: string; effectiveCenterId: string } | undefined {
  const { centerMethodId, parsed, unitById, methodEdges, helperKindOf, callerRanks } = args;

  // ── ① 是不是辅助方法？ ──
  if (helperKindOf(parsed.unitId, parsed.name) !== 'helper') return undefined;

  // ── ② 找核心调用者 ──
  const coreCallers = new Map<string, string>(); // methodId → unitId
  for (const e of methodEdges) {
    if (e.via === 'fallback') continue;

    const callee = splitMethodId(e.to);
    if (!callee || callee.unitId !== parsed.unitId || callee.name !== parsed.name) {
      continue;
    }

    const caller = splitMethodId(e.from);
    if (!caller) continue;
    // ★ 调辅助方法的人不能也是辅助方法（往上再找一层）
    if (helperKindOf(caller.unitId, caller.name) !== 'core') continue;

    coreCallers.set(`${caller.unitId}#${caller.name}`, caller.unitId);
  }

  if (coreCallers.size === 0) return undefined;

  // ── ③ 选「最靠上游」的那个 ──
  //
  //   ★ 层序：自己有层 → 用自己的；
  //     无层（支撑层）→ 用「谁调它」推出来的有效层序。
  const rankOf = (unitId: string): number => {
    const u = unitById.get(unitId);
    if (u?.role.layer) return LAYER_RANK[u.role.layer]!;
    const ranks = callerRanks.get(unitId);
    return ranks?.length ? Math.min(...ranks) : Number.MAX_SAFE_INTEGER;
  };

  const sorted = [...coreCallers.keys()].sort((a, b) => {
    const ra = rankOf(coreCallers.get(a)!);
    const rb = rankOf(coreCallers.get(b)!);
    if (ra !== rb) return ra - rb;
    // ★ 同层序 → 字典序（稳定）
    return a.localeCompare(b);
  });

  const effectiveCenterId = sorted[0]!;

  // ★ 兜底：如果重定向到的就是自己（不该发生，但保险）
  if (effectiveCenterId === centerMethodId) return undefined;

  return { redirectedFrom: centerMethodId, effectiveCenterId };
}

/**
 * ★★★ 把方法级链路压成**方法引用**（给 UI 显示签名）。
 *
 * @param path     方法级链路
 * @param unitById 单元索引
 * @param helperKindOf 辅助方法判定 —— 给链路上每个方法打 `helper` 标记
 * @returns method id → MethodRef
 */
export function methodRefsOf(
  path: MethodPath,
  unitById: Map<string, CodeUnit>,
  /**
   * ★★★ v30：**辅助方法判定** —— 链路上每个方法都要标。
   *
   * ★ 为什么必须在这里标：
   *   用户诉求是「根据调用关系链路，
   *     区分入口、功能、持久层中的**辅助方法和核心方法**」——
   *   链路上出现过的辅助方法（比如 `listRows`）
   *   在画布上也必须能看出它是辅助方法。
   *
   * ★ v30 之前的问题：
   *   `buildRef` 不带 `helper` 字段 →
   *   链路上方法合并进类框后（onChain 槽位）**丢了** helper 标记，
   *   只有「同文件其它方法」（灰显槽位）还带着 ——
   *   于是链路上恰好是最该区分的那批方法区分不出来 ❌
   */
  helperKindOf?: (unitId: string, methodName: string) => 'core' | 'helper',
): Map<string, MethodRef> {
  const out = new Map<string, MethodRef>();
  for (const mid of path.methodIds) {
    const parsed = parseMethodId(mid);
    if (!parsed) continue;
    const unit = unitById.get(parsed.unitId);
    if (!unit) continue;
    const sig = (unit.methods ?? []).find((m) => m.name === parsed.name);
    out.set(
      mid,
      buildRef(
        unit,
        sig ?? { name: parsed.name, params: [] },
        // ★★★ v26：active = **实际中心**
        //
        //   ★ 辅助方法被重定向时，
        //     真正的高亮是「核心方法」而不是用户点的那个辅助方法。
        mid === (path.effectiveCenterId ?? path.centerMethodId),
        // ★★★ v30：辅助方法标记
        helperKindOf?.(parsed.unitId, parsed.name) === 'helper' || undefined,
      ),
    );
  }
  return out;
}

/**
 * ★ 构造方法引用。
 */
function buildRef(
  unit: CodeUnit,
  sig: MethodSigLike,
  active: boolean,
  /** ★★★ v30：辅助方法标记 */
  helper?: boolean,
): MethodRef {
  const params = sig.params ?? [];
  const signature = `${sig.name}(${params.map((p) => `${p.type} ${p.name}`).join(', ')})${
    sig.returns ? `: ${sig.returns}` : ''
  }`;
  return {
    // ★★★ v17：视图层的 id 用**可读形式**（与 path.methodIds 一致） ★★★
    //
    //   事实层用严格 id（带 arity），视图层剥掉 ——
    //   否则 `refs.get(mid)` 查不到（`#list` vs `#list@0`），
    //   方法框会丢失签名信息。
    id: `${unit.id}#${sig.name}`,
    name: sig.name,
    unitId: unit.id,
    arity: params.length,
    signature,
    order: (unit.methods ?? []).findIndex((m) => m.name === sig.name),
    role: 'chain',
    active,
    // ★★★ v30：辅助方法标记 —— 链路上也要区分核心/辅助
    helper,
  };
}

/** 方法签名（局部简化类型）。 */
interface MethodSigLike {
  name: string;
  params?: { name: string; type: string }[];
  returns?: string;
}
