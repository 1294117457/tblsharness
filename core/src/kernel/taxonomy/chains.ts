import type {
  Chain,
  ChainLayer,
  ChainNode,
  CodeUnit,
  CrossCutMount,
  Entry,
  Layer,
  MethodEdge,
  MethodRef,
  Peripheral,
  PeripheralKind,
} from '../ir/index.js';
import { isCrossCut } from '../ir/index.js';
import type { Link } from '../ir/link.js';
import { DEFAULT_PROFILE_CONTEXT } from './profiles/index.js';
import type { ProfileContext } from './profiles/types.js';
import {
  buildMethodEdges,
  findEntryMethod,
  parseMethodId,
  toMethodRef,
} from './methodEdges.js';

/**
 * ★ 链路（Chain）—— 一个入口的纵向实现链路。
 *
 * ══════════════════════════════════════════════════════════════
 * 核心思想
 * ══════════════════════════════════════════════════════════════
 *
 *   后端三层：入口层 → 功能层 → 基础层
 *   前端两条：界面层 → 请求层
 *
 *   ★ 技术栈无关 —— 分层靠 `Role.layer`，不靠技术栈。
 *     Java 的 Service 和 Go 的 Service 都是 'function'。
 *
 *   ★ 跨栈链路 = 前端链路的末端（请求层出站调用）
 *              → 后端链路的起点（入口层）
 *
 * ★ 数据结构（PO / DTO / VO）**不占层** —— 它们是层间流动的载体。
 *   见 Chain.data。
 *
 * ★ 周边（Redis / MQ / 工具 / 配置）属于某一层，但不在纵向链上 ——
 *   它们是**被持有/引用**而不是被**调用**的。
 *   见 Chain.satellites（Peripheral）。
 */

// ════════════════════════════════════════════════════════════
// 层序
// ════════════════════════════════════════════════════════════

/**
 * ★ 层的推进顺序 —— 决定链路怎么排。
 *
 *   ★★★ v4：四分类模型 —— entry → function → foundation ★★★
 *
 *   后端：入口 → 功能 → 基础
 *   前端：入口（路由）→ 功能（页面/组件/store）→ 基础（api 客户端）
 *
 * ★ v3 里的 'ui' / 'request' 两条前端专用层已取消 ——
 *   原因：**前端和后端必须用同一套层名**才能横向对比。
 *
 *   前端页面 → 功能层（与后端 Service 对齐）
 *   前端 api.ts → 基础层·远程（与后端 Feign/Mapper 对齐）
 */
export const LAYER_ORDER: ChainLayer[] = ['entry', 'function', 'foundation'];

/** 层显示名。 */
export const LAYER_LABEL: Record<ChainLayer, string> = {
  entry: '入口层',
  function: '功能层',
  foundation: '基础层',
};

/**
 * ★ 数据结构的 kind —— 用于区分「契约」与「实体」。
 *
 *   两者都是 category='data'，只是流动区间不同：
 *     契约 —— 入口层 ↔ 功能层
 *     实体 —— 功能层 ↔ 基础层
 */
const CONTRACT_KINDS = new Set<CodeUnit['kind']>([
  'request',
  'response',
  'dto',
  'bo',
  'vo',
]);

/**
 * ★ 基础层细分 → 周边类型。
 *
 *   基础层的东西有两种形态：
 *     · 在主链路上（被调用）—— Mapper / Repository
 *     · 在周边（被持有）—— RedisClient / FeignClient / MQ Producer
 *
 *   后者不产生「下一跳」，硬塞进主链路会画出假边 —— 所以走 Peripheral。
 */
const FOUNDATION_TO_PERIPHERAL: Record<string, PeripheralKind> = {
  cache: 'cache',
  mq: 'mq',
  remote: 'remote',
  storage: 'other',
  sdk: 'other',
};

// ════════════════════════════════════════════════════════════
// 构建链路
// ════════════════════════════════════════════════════════════

/** 构建链路的输入。 */
export interface BuildChainsOptions {
  /** 关系边 */
  links: Link[];
  /** 入口列表 */
  entries: Entry[];
  /** 代码单元 */
  units: CodeUnit[];
  /**
   * ★★★ 方法级边 —— 可选，外部预先算好传入。
   *
   *   ★ 不传就内部算一遍（每次 scan 算一次，全局共享）。
   */
  methodEdges?: MethodEdge[];
  /**
   * ★★★ v9：实现类 id → 它被折叠进的接口 id。
   *
   *   ★ 用途：方法级边归一化 —— 实现类的方法改指接口，
   *     否则实现类被折叠后，边指向了不存在的节点。
   */
  ifaceByImpl?: Map<string, string>;
  /** 框架规则上下文（用于识别存储契约继承） */
  ctx?: ProfileContext;
}

/**
 * ★ 构建全部链路 —— 每个入口一条。
 */
export function buildChains(options: BuildChainsOptions): Chain[] {
  const { links, entries, units, ifaceByImpl, ctx = DEFAULT_PROFILE_CONTEXT } = options;
  const unitById = new Map(units.map((u) => [u.id, u]));

  // 出向边索引：unit → 它引用的 unit
  const outEdges = new Map<string, Link[]>();
  for (const link of links) {
    if (link.kind !== 'code') continue;
    const arr = outEdges.get(link.from) ?? [];
    arr.push(link);
    outEdges.set(link.from, arr);
  }

  // 入向边索引：unit → 谁引用它（用于挂周边）
  const inEdges = new Map<string, Link[]>();
  for (const link of links) {
    if (link.kind !== 'code') continue;
    const arr = inEdges.get(link.to) ?? [];
    arr.push(link);
    inEdges.set(link.to, arr);
  }

  const chains: Chain[] = [];

  // ★★★ v5：方法级边 —— 全局算一次，所有链路共享。
  //
  //   ★ 为什么先算再按链过滤：
  //     方法边是「跨链路的」—— AuthService.login 可能被多个入口调。
  //     每条链路各算一遍会重复计算，且可能算出不一致的结果。
  const methodEdges =
    options.methodEdges ??
    buildMethodEdges({ units, links, ifaceByImpl }).edges;

  // ★ 方法边索引 —— 按起点方法分组
  const methodEdgesByFrom = new Map<string, MethodEdge[]>();
  for (const edge of methodEdges) {
    const arr = methodEdgesByFrom.get(edge.from) ?? [];
    arr.push(edge);
    methodEdgesByFrom.set(edge.from, arr);
  }

  // ★ 前端：路由 → 页面组件 的索引
  //   router 文件的 routes 里带 component 字段，
  //   链路的入口层应该从「这个路由的页面组件」出发，
  //   而不是从「路由表文件」出发 —— 否则所有路由的链路一模一样。
  const routeComponentIndex = buildRouteComponentIndex(units);

  // ══════════════════════════════════════════════════════════
  // ★★★ v10：出向边索引 —— 「我引用了谁」
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 为什么需要：
  //     `inEdges` 只有「谁引用我」的方向（link.to → links）。
  //     但挂载点要回答的是**反向**问题：
  //       「`NoticeMapper` 引用了 `Step4Converter`」
  //       「`NewsService` 把 `NoticePO` 交给了 `NoticeMapper`」
  //
  //   ★ 索引到**模块级**变量 —— `collectMounts` 里要反复查。
  //     每次 buildChains 重建（见下方 reset）。
  buildOutEdgeIndex(links, unitById);

  for (const entry of entries) {
    const owner = entry.ownerUnitId ? unitById.get(entry.ownerUnitId) : undefined;
    if (!owner) continue;

    // ★ 找这条路由对应的页面组件
    const routeComponent = findRouteComponent(owner, entry, routeComponentIndex, units);

    // ★ 沿引用边往下走，收集每一层的单元
    const visited = new Set<string>([owner.id]);
    const layerUnits = new Map<ChainLayer, CodeUnit[]>();
    /** ★ 数据结构 —— 层间流动的载体，不占层 */
    const dataUnits: CodeUnit[] = [];
    const push = (layer: ChainLayer, unit: CodeUnit) => {
      const arr = layerUnits.get(layer) ?? [];
      if (!arr.some((u) => u.id === unit.id)) arr.push(unit);
      layerUnits.set(layer, arr);
    };

    push('entry', owner);

    // ★ 前端：页面组件是「功能层」的第一站
    //   ★ v4：前端页面归功能层（与后端 Service 对齐）
    if (routeComponent) {
      visited.add(routeComponent.id);
      push('function', routeComponent);
    }

    // BFS：★ 6 层深 —— 真实链路是
    //   Controller(1) → Service(2) → ServiceImpl(3) → Mapper(4) → PO(5)
    //   原来限制 4 层，正好把 PO 切掉了。
    const seeds: CodeUnit[] = routeComponent ? [routeComponent] : [owner];
    // ★★★ 弱边计数 —— 记录到达该单元时已经连续经过了几条弱边。
    //   连续两条弱边 = 「装配点 → 它 import 的全部东西」→ 停。
    const weakRun = new Map<string, number>();
    let frontier = seeds;
    for (let depth = 0; depth < 6; depth++) {
      const next: CodeUnit[] = [];
      for (const unit of frontier) {
        // 当前单元的弱边计数
        const run = weakRun.get(unit.id) ?? 0;
        for (const link of outEdges.get(unit.id) ?? []) {
          const target = unitById.get(link.to);
          if (!target || visited.has(target.id)) continue;

          // ★★★ 边的「强度」分级 —— 防止链路被 import 撑爆。
          //
          //   问题：FastAPI 有两类「装配点」文件：
          //     ① dependencies.py —— 注入装配点，import 几乎所有 service
          //     ② registry.py    —— 注册表，import 几乎所有 service
          //   如果 import 边和注入边一样强，
          //   每条链路都会包含全部 service —— 链路就废了。
          //
          //   分级：
          //     强边（注入 / 字段注入 / 依赖提供）→ 正常展开
          //     弱边（import）                   → 连续 1 条后不再展开
          //
          //   即：允许「入口 --import--> 装配点」，
          //        但「装配点 --import--> 一堆业务」到不了。
          const weak = isWeakEdge(link);
          if (weak && run >= 1) continue;
          // ★ 弱边的下一跳，弱边计数 +1；强边则重置为 0
          const nextRun = weak ? run + 1 : 0;
          if (!weakRun.has(target.id)) weakRun.set(target.id, nextRun);

          visited.add(target.id);

          // ★★ 测试类不进链路 —— 它们是「验证」而不是「实现」。
          //   否则一个 Service 的测试类会被算成功能层单元。
          if (isTestUnit(target)) continue;

          // ★★ 数据结构（PO / DTO / VO / Entity）—— 不占层。
          //   它们是层与层之间流动的载体，不是链路上的实现步骤。
          if (target.role.category === 'data') {
            if (!dataUnits.some((u) => u.id === target.id)) dataUnits.push(target);
            next.push(target);
            continue;
          }

          const layer = target.role.layer;
          // ★ 旁挂类不进主链路 —— 但要记下来，供周边挂载用
          if (layer) push(layer, target);
          next.push(target);
        }
      }
      frontier = next;
      if (!frontier.length) break;
    }

    // ══════════════════════════════════════════════════════════
    // ★★★ v5：方法级绑定 —— 「这个文件在链路上代表哪个方法」
    // ══════════════════════════════════════════════════════════
    //
    //   思路：从入口方法出发，沿方法级边往下走，
    //   给每个链上的单元找到「它在这条链路上被调用的那个方法」。
    //
    //   找不到就退化为「文件级」—— 宁可少说，不要指错。

    // ★ 入口方法
    //
    // ★ v9：owner 可能是实现类 —— 归一化到接口
    //   （入口 owner 在折叠后要指向接口，否则画布上找不到）
    const ownerUnitId = ifaceByImpl?.get(owner.id) ?? owner.id;
    const entryMethodSig = findEntryMethod(owner, entry.handler, entry.path);
    const entryMethod = entryMethodSig
      ? toMethodRef(owner, entryMethodSig, {
          active: true,
          role: 'chain',
          order: indexOfMethod(owner, entryMethodSig.name),
        })
      : undefined;

    /** 单元 id → 该单元在链路上代表的方法 */
    const methodOfUnit = new Map<string, MethodRef>();

    if (entryMethod) {
      methodOfUnit.set(ownerUnitId, entryMethod);

      // ★ BFS —— 沿方法级边展开
      //
      //   ★ 只走**链路上已访问的单元** —— 防止方法级边把链外的东西拉进来。
      const methodQueue: { methodId: string; unitId: string }[] = [
        { methodId: entryMethod.id, unitId: ownerUnitId },
      ];
      const seenMethods = new Set<string>([entryMethod.id]);

      while (methodQueue.length) {
        const cur = methodQueue.shift()!;
        for (const edge of methodEdgesByFrom.get(cur.methodId) ?? []) {
          const parsed = parseMethodId(edge.to);
          if (!parsed) continue;

          // ★★★ v9：实现类 → 接口 的归一化
          //
          //   方法边已经归一化到接口上了，
          //   但链路上「访问过的单元」集合里可能记的是**实现类**
          //   （文件级链接走的是实现）。
          //
          //   ★ 两边都查：接口在 visited 里 → 用接口；
          //     否则看接口的实现类在不在 visited 里 → 也认。
          const ifaceId = ifaceByImpl?.get(parsed.unitId);
          const onChain =
            visited.has(parsed.unitId) ||
            (ifaceId !== undefined && visited.has(ifaceId));
          if (!onChain) continue;
          if (seenMethods.has(edge.to)) continue;
          seenMethods.add(edge.to);

          const targetUnit = unitById.get(parsed.unitId);
          if (!targetUnit) continue;
          const targetMethod = (targetUnit.methods ?? []).find((m) => m.name === parsed.name);
          // ★★★ v9：继承来的方法 —— 接口里没有声明
          //
          //   `NoticeMapper extends BaseMapper<NoticePO>` 是**空接口** ——
          //   `selectPage` / `selectList` 全都继承自 `BaseMapper`，
          //   接口里**一个声明都没有**。
          //
          //   ★ 所以 `targetMethod` 是 undefined —— 但这个方法**确实存在**
          //     （运行时由 MyBatis-Plus 提供）。
          //     不绑定的话，链路上的 Mapper 就永远是 `method=-`，
          //     而「功能层 → 基础层」这一跳也因为
          //     「两端都得有绑定方法」而被过滤掉。
          //
          //   ★ 绑定一个「合成的」方法引用 ——
          //     让 UI 能显示 `selectPage()`，并保留方法级连线。
          if (!targetMethod) {
            if (!isInheritedMethodTarget(targetUnit, ctx)) continue;
            // ★★★ v11：同样「先到先得」——
            //   一个 Mapper 上可能有多条继承方法边（insert / selectList / …），
            //   只保留**最短路径**上的那一个。
            const inheritUnitId = ifaceId ?? parsed.unitId;
            if (!methodOfUnit.has(inheritUnitId)) {
              methodOfUnit.set(
                inheritUnitId,
                {
                  id: edge.to,
                  name: parsed.name,
                  unitId: targetUnit.id,
                  signature: `${parsed.name}()`,
                  role: 'chain',
                  order: indexOfMethod(targetUnit, parsed.name),
                  active: false,
                },
              );
            }
            methodQueue.push({ methodId: edge.to, unitId: ifaceId ?? parsed.unitId });
            continue;
          }

          // ★ 归一化后的单元 id —— 折叠后要挂在接口上
          const unitId = ifaceId ?? parsed.unitId;
          // ★★★ v11：**先到先得** —— 不覆盖已有的绑定
          //
          //   ★ 为什么：
          //     BFS 是**按距离**展开的 —— 先到达的就是**最短路径**上的方法。
          //     那个才是「这个入口真正走的方法」。
          //
          //   ★ 实证（demo-workspace）：
          //     `POST /api/agent/chat` 这条链路上，
          //     `AgentConversationMapper` 有三条方法边：
          //       insert()    ← chat() 直接调
          //       selectOne() ← chat() → require() → selectOne()
          //       selectList()← 更远的路径
          //     旧实现是「后到覆盖」→ 绑到 `selectList` ❌
          //       （那不是这个接口真正走的路径）
          //     新实现是「先到先得」→ 绑到 `insert()` ✅
          if (!methodOfUnit.has(unitId)) {
            methodOfUnit.set(
              unitId,
              toMethodRef(targetUnit, targetMethod, {
                role: 'chain',
                order: indexOfMethod(targetUnit, targetMethod.name),
              }),
            );
          }
          methodQueue.push({ methodId: edge.to, unitId });
        }
      }
    }

    // 组装层节点
    const layers: ChainNode[] = [];
    // ★★★ v9：归一化后按 canonical id 去重
    //
    //   文件级 BFS 可能同时访问到**接口**和**实现**
    //   （两者之间有「实现」边）——
    //   归一化后它们都变成同一个接口 → 必须去重，
    //   否则画布上同一个类出现两个框。
    const seenCanonical = new Set<string>();

    // ★★★ v9：**方法路径优先**排序
    //
    //   ★ 问题（实测 demo-workspace）：
    //
    //     `AgentToolController` 注入了 **6 个** Service
    //     （stockInfo / kline / sentiment / sector / news / pool），
    //     但 `notices()` 这一个方法**只调 `NewsService`**。
    //
    //     ★ 文件级 BFS 会把 6 个 Service 全拉进功能层 ——
    //       于是画布上一堆 `method=-` 的噪声，
    //       用户分不清「哪个才是这个接口真正走的」。
    //
    //   ★ 解法：**方法路径上的单元排前面**。
    //     · 在方法路径上（methodOfUnit 里有）→ 排前，且带方法名
    //     · 不在方法路径上 → 排后（作为「同 Controller 的其它依赖」参考）
    //
    //   ★ 不删掉它们 —— 它们仍然是 Controller 的依赖，
    //     用户可能想看「这个 Controller 还用了谁」。
    //     只是**顺序**上让真正相关的前置。
    const methodPathUnits = new Set<string>();
    for (const [uid, ref] of methodOfUnit) {
      if (ref.role !== 'chain') continue;
      // ★ 归一化到接口 —— 方法路径上的单元在折叠后是接口
      methodPathUnits.add(ifaceByImpl?.get(uid) ?? uid);
    }

    for (const layer of LAYER_ORDER) {
      const unitsInLayer = layerUnits.get(layer);
      if (!unitsInLayer?.length) continue;
      // ★ 方法路径上的排前面
      const sorted = [...unitsInLayer].sort((a, b) => {
        const aOn = methodPathUnits.has(ifaceByImpl?.get(a.id) ?? a.id) ? 0 : 1;
        const bOn = methodPathUnits.has(ifaceByImpl?.get(b.id) ?? b.id) ? 0 : 1;
        if (aOn !== bOn) return aOn - bOn;
        return 0;
      });
      for (const unit of sorted) {
        const method = methodOfUnit.get(unit.id);

        // ★★★ v9：实现类 → 接口 的归一化
        //
        //   链路的层节点挂的是**实现类**（文件级 BFS 走的是实现），
        //   但实现类会被折叠掉 —— 画布上找不到这个节点。
        //
        //   ★ 所以这里改挂接口（接口已经拿到了实现的方法和依赖）。
        const canonicalId = ifaceByImpl?.get(unit.id) ?? unit.id;
        const canonical = canonicalId === unit.id ? unit : unitById.get(canonicalId);
        if (!canonical) continue;
        // ★ 去重 —— 同一个类只出一个框
        if (seenCanonical.has(canonicalId)) continue;
        seenCanonical.add(canonicalId);

        const canonicalMethod = method ?? methodOfUnit.get(canonicalId);
        layers.push({
          unitId: canonicalId,
          layer,
          label: displayName(canonical),
          file: canonical.file,
          next: (outEdges.get(unit.id) ?? [])
            .map((l) => ifaceByImpl?.get(l.to) ?? l.to)
            .filter((id) => visited.has(id) || ifaceByImpl?.has(id)),
          // ★ 方法维度
          method: canonicalMethod,
          // ★ 同文件的其它方法 —— 灰显占位
          //
          // ★ v8：带上 `order`（源文件里的位置）——
          //   UI 用它把高亮方法放回原位，切换接口时列表不重排。
          siblings: canonicalMethod
            ? (canonical.methods ?? [])
                .map((m, i) => ({ m, i }))
                .filter((x) => x.m.name !== canonicalMethod!.name)
                .map((x) => toMethodRef(canonical, x.m, { role: 'sibling', order: x.i }))
            : undefined,
        });
      }
    }

    // ★ 数据结构节点 —— 不占层，单独一组
    const data: ChainNode[] = dataUnits.map((unit) => ({
      unitId: unit.id,
      // ★ 数据结构没有层 —— 用 'entry' 占位仅为了让类型统一，
      //   UI 上不会按层渲染它们（见 buildColumns）。
      layer: 'entry' as ChainLayer,
      label: displayName(unit),
      file: unit.file,
      next: [],
    }));

    // ★ 周边 —— 通过入向引用关系挂上来
    const satellites = collectPeripherals(visited, unitById, inEdges);

    // ★★★ v10：横切挂载点 —— 「数据体 / 工具挂在链路的哪一段」
    //
    //   ★ 归一化表：链路上出现过的 id → canonical id（接口）
    //     因为挂载点的 host / from / to 必须是**画布上真实存在的节点 id**。
    const canonicalOf = new Map<string, string>();
    for (const id of visited) {
      canonicalOf.set(id, ifaceByImpl?.get(id) ?? id);
    }
    const mounts = collectMounts(visited, unitById, canonicalOf);

    // ★ 方法级边 —— 只收**两端都在链路上**的
    const chainMethodIds = new Set<string>([...methodOfUnit.values()].map((m) => m.id));
    const chainMethodEdges = methodEdges.filter(
      (e) => chainMethodIds.has(e.from) && chainMethodIds.has(e.to),
    );

    chains.push({
      id: entry.id,
      projectId: entry.projectId,
      stack: entry.stack,
      entryId: entry.id,
      label: entry.label,
      path: entry.path,
      method: entry.method,
      layers,
      data: data.length ? data : undefined,
      satellites,
      // ★ v10：横切挂载点
      mounts: mounts.length ? mounts : undefined,
      counterparts: entry.counterparts,
      // ★ 方法维度
      entryMethod,
      methodEdges: chainMethodEdges.length ? chainMethodEdges : undefined,
    });
  }

  return chains;
}

/**
 * ★★★ 弱边判定 —— 「只是 import，不算真依赖」。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么要有这个
 * ══════════════════════════════════════════════════════════════
 *
 * FastAPI 项目里几乎都有一个 `dependencies.py` —— **依赖装配点**。
 * 它 import 了该项目里几乎所有的 service / repo：
 *
 *     from context.collector.service.adj_factor import adj_factor_service
 *     from context.collector.service.daily_kline import daily_kline_service
 *     ... （几十个）
 *
 * 如果 import 边和注入边一样强，那么
 *   每一个接口的链路都会包含全部 service —— 链路就废了。
 *
 * ★ 强弱语义
 *
 *   强边（真依赖）：
 *     '字段注入'   Spring  private final XxxService svc;
 *     '参数注入'   Spring  public void f(XxxService svc)
 *     '依赖注入'   Python  svc: XxxService = Depends(...)
 *     '依赖提供'   Python  def get_x() -> XxxService
 *
 *   弱边（只是引用）：
 *     'import'     只是把类型拿进来，可能根本没用
 *
 * ★ 判定依据是 `Link.note` —— adapter 抽引用时写下的注入方式。
 */
function isWeakEdge(link: Link): boolean {
  const note = link.note ?? '';
  return note === 'import' || note === '继承' || note === '泛型实参';
}

/**
 * ★ 路由 → 页面组件 的索引。
 *
 *   key = `${projectId}:${path}` → 组件路径
 *
 *   数据来自 CodeUnit.routes[].component —— 前端适配器抽的。
 */
function buildRouteComponentIndex(units: CodeUnit[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const unit of units) {
    for (const route of unit.routes ?? []) {
      if (!route.component) continue;
      const key = `${unit.projectId}:${route.method ?? 'GET'} ${route.path}`;
      if (!index.has(key)) index.set(key, route.component);
    }
  }
  return index;
}

/**
 * ★ 找到这条路由对应的页面组件单元。
 *
 *   1. 直接按「路径 + 方法」查索引
 *   2. 查不到就在同工程内按组件路径匹配文件
 */
function findRouteComponent(
  owner: CodeUnit,
  entry: Entry,
  index: Map<string, string>,
  units?: CodeUnit[],
): CodeUnit | undefined {
  const key = `${entry.projectId}:${entry.method ?? 'GET'} ${entry.path}`;
  const spec = index.get(key);
  if (!spec) return undefined;

  // 在 owner 同工程内找对应文件
  const candidates = units ?? [];
  for (const unit of candidates) {
    if (unit.projectId !== owner.projectId) continue;
    if (unit.file.endsWith(spec.replace(/^\.\//, ''))) return unit;
    if (unit.file.endsWith(spec.replace(/^@\//, 'src/'))) return unit;
  }
  return undefined;
}

/**
 * ★ 收集周边单元。
 *
 *   规则：被链路内单元**引用**、但自己不在链路里的单元
 *        （RedisClient、工具类、MQ Producer、配置…）。
 *
 * ★ 与旧实现的区别：
 *   现在每个周边都带 `layer` —— 它属于哪一层是明确的
 *   （RedisClient 属于基础层，Util 属于横切）。
 *
 * 一个周边被多条链路引用时会出现在多条上 —— 这是事实，UI 上可以按 unitId 去重。
 */function collectPeripherals(
  chainUnitIds: Set<string>,
  unitById: Map<string, CodeUnit>,
  inEdges: Map<string, Link[]>,
): Peripheral[] {
  const peripherals = new Map<string, Peripheral>();

  for (const unitId of chainUnitIds) {
    for (const link of inEdges.get(unitId) ?? []) {
      const source = unitById.get(link.from);
      if (!source) continue;
      if (chainUnitIds.has(source.id)) continue;

      // ★ 只有「不占层」的角色才算周边。
      //   基础层的 RedisClient / FeignClient 有 layer='foundation'，
      //   它们**也在主链路**上（被调用时），只有被纯引用时才是周边。
      const kind = peripheralKind(source);
      if (!kind) continue;
      if (peripherals.has(source.id)) continue;

      peripherals.set(source.id, {
        unitId: source.id,
        // ★ 周边所属的层 —— 横切类（工具/配置）不属于任何一层
        layer: source.role.layer,
        kind,
        via: link.via ?? '引用',
      });
    }
  }

  return [...peripherals.values()];
}

/**
 * ★ 周边类型判定 —— 返回 undefined 表示「不是周边」。
 *
 *   判据：
 *     1. 数据结构（category='data'）不算周边 —— 它们是流转的载体
 *     2. 基础层的细分类型（cache / mq / remote）算周边
 *     3. 横切类（util / config）算周边
 *
 *   ★ 测试类不算周边 —— 它们是「验证」而不是「参与」。
 *     否则每条链路都会挂上一堆 Test 类，看板上全是噪声。
 */
function peripheralKind(unit: CodeUnit): PeripheralKind | undefined {
  if (unit.role.category === 'data') return undefined;
  // ★ 测试类 —— 不是链路的参与者
  if (isTestUnit(unit)) return undefined;

  // 基础层带细分 → 直接用细分当周边类型
  if (unit.role.foundationKind) {
    return FOUNDATION_TO_PERIPHERAL[unit.role.foundationKind] ?? 'other';
  }

  // ★ 没有细分的横切类 —— 按 kind 猜（工具 / 配置）
  if (!isCrossCut(unit.role)) return undefined;
  if (unit.kind === 'config') return 'config';
  return 'util';
}

/**
 * ★ 是不是测试类。
 *
 *   判据：路径里有 test / spec，或类名以 Test / Tests / Spec 结尾。
 */
function isTestUnit(unit: CodeUnit): boolean {
  const f = unit.file.replace(/\\/g, '/');
  if (/\/test(s)?\//i.test(f) || /\/__tests__\//i.test(f)) return true;
  if (/\.(test|spec)\.[jt]sx?$/.test(f)) return true;
  return /(Test|Tests|Spec|Specs|IT)$/.test(unit.fqn.split('.').pop() ?? '');
}

/**
 * ★★★ v10：收集**横切挂载点** —— 「数据体 / 工具挂在链路的哪一段」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要（和 `satellites` 的区别）
 * ══════════════════════════════════════════════════════════════
 *
 *   `satellites` 说：「`Step4Converter` 被这条链路引用了」
 *   `mounts` 说：「`Step4Converter` 挂在 **`NoticeMapper`** 身上」
 *
 *   ★ 前者回答「链路上有什么」，后者回答「**挂在哪**」——
 *     后者才是画布布局需要的。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 两种挂载形态
 * ══════════════════════════════════════════════════════════════
 *
 *   **支撑层**（工具 / 配置）—— 旁挂在**调用者**身上：
 *
 *     { domain: 'support', host: 'NoticeMapper', unitId: 'Step4Converter' }
 *
 *   **数据体**（PO / DTO / VO）—— 挂在**两节点之间**：
 *
 *     { domain: 'data', from: 'NewsService', to: 'NoticeMapper', unitId: 'NoticePO' }
 *
 *   ★ 数据体的挂载点怎么找：
 *     数据体是**被传递**的 —— 「A 把 NoticePO 交给了 B」。
 *     证据有两条：
 *       ① A 的方法返回值/参数类型里有它
 *       ② A 引用了它（import / 字段 / 方法签名）
 *     两条都指向链路上不同的节点 → 它在 A 和 B 之间流动。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 归一化
 * ══════════════════════════════════════════════════════════════
 *
 *   挂载点的 host / from / to 必须是**画布上真实存在的节点 id** ——
 *   所以实现类要归一化到接口（`canonicalOf`）。
 */
function collectMounts(
  chainUnitIds: Set<string>,
  unitById: Map<string, CodeUnit>,
  canonicalOf: Map<string, string>,
): CrossCutMount[] {
  const mounts: CrossCutMount[] = [];
  const seen = new Set<string>();

  // ══════════════════════════════════════════════════════════
  // ① 支撑层 —— 旁挂在**引用它**的链路节点上
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 遍历「链路节点 → 它引用的东西」的方向：
  //     `NoticeMapper` 引用了 `Step4Converter` → Converter 挂在 Mapper 上。
  //
  //   ★ 注意方向：这里用的是**出向**关系（链内节点 → 链外工具），
  //     而 `collectPeripherals` 用的是**入向**（链外工具 → 链内节点）。
  //     两者是同一条边的两端 —— 语义不同：
  //       peripherals = 「谁引用了它」（被引用者视角）
  //       mounts      = 「它挂在谁身上」（挂载者视角）
  for (const unitId of chainUnitIds) {
    const hostId = canonicalOf.get(unitId) ?? unitId;
    for (const link of outEdgesOf(unitId)) {
      const target = link.unit;
      // ★ 只挂「横切」的单元 —— 数据体走下面的 ②
      if (!isCrossCut(target.role)) continue;
      if (isTestUnit(target)) continue;

      const key = `support:${hostId}:${target.id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      mounts.push({
        unitId: target.id,
        domain: 'support',
        host: hostId,
        kind: target.role.supportKind ?? (target.kind === 'config' ? 'config' : 'util'),
        via: link.via,
        confidence: link.confidence,
      });
    }
  }

  // ══════════════════════════════════════════════════════════
  // ② 数据体 —— 挂在**两节点之间**
  // ══════════════════════════════════════════════════════════
  //
  //   ★★★ 关键：数据体的流动是**有方向**的 ★★★
  //
  //   真实链路是「从上往下传」：
  //
  //     入口层 --(Request/Response)--> 功能层 --(PO)--> 基础层
  //
  //   ★ 所以挂载点必须**顺着层序**，
  //     不能是「任意两个碰它的节点」——
  //     否则 `AgentConversationConverter`（基础层的 Mapper）
  //     会和 `AgentConversationService`（功能层）来回配对，
  //     产生一堆无意义的双向挂载。
  //
  //   ★ 判据：
  //     from 的层序 < to 的层序（严格向下）
  //     且两者都**直接**引用这个数据体
  //
  //   ★★★★ v28：**单边挂载** ★★★★
  //
  //   ★ 真实数据里大量数据体**只有一边**：
  //     · 入参 DTO —— 入口把它交给功能层，但功能层**不再往下传**
  //       （`PoolCreateRequest` 就是这样：Service 收到就建 PO，不再往下带 DTO）
  //     · 返回包装 —— `ApiResponse<T>` 只在**出口**出现
  //
  //   ★ 旧实现：`if (!toId) continue` —— 找不到下游就**整条丢掉**。
  //     而节点还在（类级 BFS 按 links 拉进来的）——
  //     于是画布上出现「有框、无线、不知道挂哪」的孤儿 ❌
  //     孤儿兜底会把它们甩到画布**最尾巴**，跟链路完全脱节。
  //
  //   ★ 现在：找不到下游 → 发**单边**挂载（`from` 有、`to` 空），
  //     画布把它横切挂在 `from` 所在那一段的上方 ✅
  for (const unitId of chainUnitIds) {
    const fromId = canonicalOf.get(unitId) ?? unitId;
    const fromUnit = unitById.get(fromId);
    if (!fromUnit) continue;
    const fromLayer = layerRankOf(fromUnit);
    if (fromLayer < 0) continue;

    for (const link of outEdgesOf(unitId)) {
      const data = link.unit;
      if (data.role.category !== 'data') continue;
      if (isTestUnit(data)) continue;

      // ★ 找「层序更靠下、且也引用它」的节点
      const toId = findDownstreamToucher(
        data.id,
        chainUnitIds,
        canonicalOf,
        unitById,
        fromLayer,
      );

      // ★ v28：找不到下游 → 单边挂载（只挂在上游那一段）
      //
      //   ★ 判据「这层是不是最靠上的引用者」——
      //     同一个 DTO 可能被多层引用（比如入口 + 功能层都引它），
      //     那就只让**最靠上**的那层当 from，
      //     否则会重复出好几条单边挂载。
      const key = toId
        ? `data:${fromId}:${toId}:${data.id}`
        : `data:solo:${fromId}:${data.id}`;
      if (seen.has(key)) continue;

      // ★ 单边时 —— 只有「它是最靠上的引用者」才发这一条
      if (!toId && !isTopmostToucher(data.id, chainUnitIds, canonicalOf, unitById, fromId)) {
        continue;
      }
      seen.add(key);

      mounts.push({
        unitId: data.id,
        domain: 'data',
        from: fromId,
        // ★ 单边挂载 —— `to` 留空，画布会画单边线
        to: toId,
        kind: data.kind,
        via: link.via,
        confidence: link.confidence,
      });
    }
  }

  return mounts;
}

/**
 * ★★★★ v28：这个数据体是不是**最靠上**的引用者。
 *
 * ★ 用途：
 *   单边挂载时，多个层可能都引用同一个 DTO
 *   （入口层把它当入参，功能层也 import 它）。
 *   只让最靠上的那层发单边挂载 —— 否则同一个框会挂好几次。
 *
 * ★ 判据：链路上**没有**层序比它更靠上、且也引用它的节点。
 */
function isTopmostToucher(
  dataId: string,
  chainUnitIds: Set<string>,
  canonicalOf: Map<string, string>,
  unitById: Map<string, CodeUnit>,
  selfId: string,
): boolean {
  const self = unitById.get(selfId);
  if (!self) return true;
  const selfRank = layerRankOf(self);
  if (selfRank < 0) return true;

  for (const unitId of chainUnitIds) {
    const canonical = canonicalOf.get(unitId) ?? unitId;
    if (canonical === selfId) continue;
    const target = unitById.get(canonical);
    if (!target) continue;
    const rank = layerRankOf(target);
    if (rank < 0) continue;
    // ★ 必须比 self 更靠上
    if (rank >= selfRank) continue;
    const outs = OUT_EDGES.get(unitId) ?? [];
    if (!outs.some((o) => o.unit.id === dataId)) continue;
    // ★ 找到了更靠上的引用者 —— self 不是最靠上的
    return false;
  }
  return true;
}

/**
 * ★ 层序 —— 用于「数据往哪流」。
 *
 *   ★ 返回 -1 表示「不占层」（横切 / 数据体本身）。
 */
function layerRankOf(unit: CodeUnit): number {
  switch (unit.role.layer) {
    case 'entry':
      return 0;
    case 'function':
      return 1;
    case 'foundation':
      return 2;
    default:
      return -1;
  }
}

/**
 * ★ 找「层序更靠下、且也引用这个数据体」的链路节点。
 *
 * ★ 严格向下 —— 保证数据流的单向性。
 */
function findDownstreamToucher(
  dataId: string,
  chainUnitIds: Set<string>,
  canonicalOf: Map<string, string>,
  unitById: Map<string, CodeUnit>,
  fromLayer: number,
): string | undefined {
  let best: { id: string; rank: number } | undefined;
  for (const unitId of chainUnitIds) {
    const canonical = canonicalOf.get(unitId) ?? unitId;
    const target = unitById.get(canonical);
    if (!target) continue;
    const rank = layerRankOf(target);
    // ★ 必须严格靠下
    if (rank <= fromLayer) continue;
    const outs = OUT_EDGES.get(unitId) ?? [];
    if (!outs.some((o) => o.unit.id === dataId)) continue;
    // ★ 取**最近**的那一层（流动一般是相邻层）
    if (!best || rank < best.rank) best = { id: canonical, rank };
  }
  return best?.id;
}

/**
 * ★★★ v10：重建出向边索引。
 *
 * ★ 全局重建（而不是增量）——
 *   保证 `buildChains` 多次调用之间不会残留上一次的状态。
 */
function buildOutEdgeIndex(links: Link[], unitById: Map<string, CodeUnit>): void {
  OUT_EDGES.clear();
  for (const link of links) {
    if (link.kind !== 'code') continue;
    const target = unitById.get(link.to);
    if (!target) continue;
    const arr = OUT_EDGES.get(link.from) ?? [];
    arr.push({
      unit: target,
      via: link.via ?? '引用',
      confidence: link.confidence,
    });
    OUT_EDGES.set(link.from, arr);
  }
}

/**
 * ★ 取出「这个单元引用了哪些链外单元」。
 */
function outEdgesOf(
  unitId: string,
): { unit: CodeUnit; via: string; confidence?: number }[] {
  return OUT_EDGES.get(unitId) ?? [];
}

/**
 * ★ 出向边索引 —— 全局缓存（每次 buildChains 重置）。
 *
 * ★ 为什么用模块级 Map：
 *   `collectMounts` 要做「我引用了谁」的反查，
 *   而 `inEdges` 只有「谁引用我」的方向。
 */
const OUT_EDGES = new Map<
  string,
  { unit: CodeUnit; via: string; confidence?: number }[]
>();
/**
 * 单元显示名。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ Python 需要特殊处理
 * ══════════════════════════════════════════════════════════════
 *
 * Python 单元是**文件级**的 —— 一个文件一个单元。
 * 它的 fqn 是路径转的点分形式：
 *   src/context/collector/task/service.py → src.context.collector.task.service
 *
 * 直接取最后一段会得到 `service` —— 但项目里
 * `service.py` / `services.py` / `task/service.py` 都叫 service，
 * 区分度不够。
 *
 * ★ 取**文件名**（带扩展名去掉）更有信息量：
 *   service.py → service
 *   a.py       → a
 *
 * 等等 —— 还是不够。真正有区分度的是**路径末两段**：
 *   task/service.py → task/service
 *
 * ★ 折中：Python 取「父目录/文件名」，
 *   Java 保持「类名」（Java 的类名本身就是最好的标识）。
 */
export function displayName(unit: CodeUnit): string {
  // ★ Java / 前端 —— fqn 末段就是类名 / 组件名
  if (unit.stack !== 'python') {
    return unit.fqn.split('.').pop() ?? unit.fqn;
  }
  // ★ Python —— 用「父目录/文件名」
  const parts = unit.file.split('/').filter(Boolean);
  const file = parts[parts.length - 1] ?? unit.file;
  const name = file.replace(/\.py$/, '');
  const parent = parts.length >= 2 ? parts[parts.length - 2] : undefined;
  if (!parent || parent === '__init__' || parent === 'src') return name;
  return `${parent}/${name}`;
}

// ════════════════════════════════════════════════════════════
// 查询辅助
// ════════════════════════════════════════════════════════════

/**
 * ★ 某个方法在源文件里的位置（0 起）。
 *
 * ★ 用途：UI 把高亮方法**放回原位** —— 切换接口时列表不重排。
 *   找不到就返回 undefined（UI 退化成「高亮的排最前」）。
 */
function indexOfMethod(unit: CodeUnit, name: string): number | undefined {
  const idx = (unit.methods ?? []).findIndex((m) => m.name === name);
  return idx === -1 ? undefined : idx;
}

/**
 * ★★★ v9：这个单元是不是「方法继承来的」候选。
 *
 * ★ 场景（MyBatis-Plus）：
 *
 *   ```java
 *   @Mapper
 *   public interface NoticeMapper extends BaseMapper<NoticePO> {}
 *   ```
 *
 *   接口**空无一物** —— `selectPage` / `selectList` / `selectById`
 *   全部继承自 `BaseMapper`，接口里没有声明。
 *
 *   ★ 但这些方法**确实存在**（运行时由 MyBatis-Plus 提供）——
 *     所以链路要能绑定它们，UI 才不会显示 `method=-`。
 *
 * ★ 判据：
 *   · `kind === 'repository'` —— 持久层
 *   · 简单名以 `Mapper` / `Dao` 结尾
 *   · 且 refs 里有 `BaseMapper` / `BaseMapperPlus` 的继承
 */
function isInheritedMethodTarget(
  unit: CodeUnit,
  ctx: ProfileContext = DEFAULT_PROFILE_CONTEXT,
): boolean {
  if (unit.kind === 'repository') return true;
  if (unit.role.layer === 'foundation' && unit.role.foundationKind === 'storage' && unit.role.roleSource === 'fact') {
    return true;
  }
  const superTypes = [
    ...(unit.signals?.superTypes ?? []),
    ...(unit.refs ?? [])
      .filter((r) => r.note === '继承')
      .map((r) => r.target.split('.').pop() ?? r.target),
  ];
  return Boolean(superTypes.length && ctx.storageContract(superTypes));
}

/** 按工程分组链路。 */
export function groupChainsByProject(chains: Chain[]): Map<string, Chain[]> {
  const map = new Map<string, Chain[]>();
  for (const chain of chains) {
    const arr = map.get(chain.projectId) ?? [];
    arr.push(chain);
    map.set(chain.projectId, arr);
  }
  return map;
}

/**
 * ★ 链路统计 —— 画布视图和候选域都要用。
 */
export interface ChainStats {
  /** 链路数 */
  chainCount: number;
  /** 各层单元数 */
  layerCounts: Record<ChainLayer, number>;
  /** 周边数 */
  peripheralCount: number;
  /** 有跨栈对应的链路数 */
  crossStackCount: number;
}

/** 统计一批链路。 */
export function statsOf(chains: Chain[]): ChainStats {
  const layerCounts = emptyLayerCounts();
  let peripheralCount = 0;
  let crossStackCount = 0;
  for (const chain of chains) {
    for (const node of chain.layers) layerCounts[node.layer]++;
    peripheralCount += chain.satellites.length;
    if (chain.counterparts?.length) crossStackCount++;
  }
  return { chainCount: chains.length, layerCounts, peripheralCount, crossStackCount };
}

/** 空的层计数表。 */
export function emptyLayerCounts(): Record<ChainLayer, number> {
  return {
    entry: 0,
    function: 0,
    foundation: 0,
  };
}

/**
 * ★ 判断一个层是不是「后端三层」之一。
 */
export function isCoreLayer(layer: Layer): boolean {
  return layer === 'entry' || layer === 'function' || layer === 'foundation';
}

/**
 * @deprecated 保留兼容 —— 数据结构的 kind 集合。
 */
export const CONTRACT_KIND_SET = CONTRACT_KINDS;
