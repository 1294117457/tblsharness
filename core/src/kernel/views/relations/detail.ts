import type { RelationGranularity } from './granularity.js';

/**
 * ════════════════════════════════════════════════════════════
 * ★★★ v29：**显示开关（flags）** —— 「显示什么」的**自由组合**
 * ════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么从「档位」改成「开关」
    10| * ══════════════════════════════════════════════════════════════
 *
 *   旧设计（v16.2）：`detail` 是**五档枚举**
 *     chain / flow / dense / class / full
 *
 *   ★ 问题：**档位是加法的，组合是乘积的** ——
 *     用户想要的组合远不止五档：
 *       · 类框 + 数据体（不要支撑层）
 *       · 方法框 + 数据体 + 支撑层（不要辅助方法）
 *       · 类框 + 字段（数据体只显示字段，不显示方法）
 *
 *   ★ 用户原话（v29）：
 *     「关于数据体、基础设施、辅助方法、字段，
 *       都增加选择框在 rc-toolbar 让用户自由选择需要展示什么」
 *
 *   ★ 所以：`detail` 保留为**向后兼容的快捷档位**，
 *     新增 `flags` 位掩码 —— **真正的自由组合**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 四个独立开关（用户点名的四个）
    20| * ══════════════════════════════════════════════════════════════
 *
 *   data    —— 数据体（PO / VO / DTO / Request）
 *   support —— 基础设施 / 支撑层（util / converter / context）
 *   helper  —— 辅助方法（内部细节）
 *   fields  —— 字段（数据体的字段行）
 *
 * ★ 两个正交的形态轴（不属于这四个开关）：
 *   nodeKind —— 'method' 一个方法一个框 / 'class' 一个类一个框
 *   methodEdges —— 方法级边（连线标出「调了哪个方法」）
 */

/**
 * ★★★ v29：**显示开关组** —— 「画布上显示什么」。
 *
 * ★ 每项独立 —— 用户可以自由组合。
 */
export interface DetailFlags {
  /** ★ 节点形态 —— 'method' 一个方法一个框 / 'class' 一个类一个框 */
  nodeKind: 'method' | 'class';
  /** ★ 数据体（PO / VO / DTO / Request） */
  data: boolean;
  /** ★ 基础设施 / 支撑层（util / converter / context / 配置） */
  support: boolean;
  /** ★ 方法级边 —— 连线上标出「调了哪个方法」 */
  methodEdges: boolean;
  /**
   * ★ 辅助方法 —— 「内部细节，不是对外契约」。
   *
   * ★ **关掉 = 辅助方法完全不出现**（树和画布都看不到）。
   *   开 = 出现但**淡显**（和核心方法区分开）。
   */
  helper: boolean;
  /**
   * ★ 字段 —— 数据体框里的字段行。
   *
   * ★ 只控制**数据体框里字段行的显示** ——
   *   不影响方法行、不影响别的层。
   */
  fields: boolean;
  /**
   * ★★★ v30：**类去重** —— 「一个类只显示一次」。
   *
   * ★ 开启后：同一个类的所有方法合并成**一个类框**，
   *   框里列出链路上出现过的所有方法（中心方法实心高亮、
   *   链路上其它方法次级高亮、同文件其它方法灰显）。
   *   类内自引用记到 `selfRefs`（不画成「自己连自己」的边）。
   *
   * ★★★ v30：**已废弃** —— 现在**恒定合并** ★★★
   *
   *   ★ 用户原话：
   *     「不需要选择是否合并类的开关，
   *       就是一个类多个方法关联时，使用类内关联的形式显示」
   *
   *   ★ 这个字段**保留**是为了向后兼容：
   *     旧客户端传 `mergeClasses` 不至于 400，新内核忽略它的值。
   *   ★ 真正的行为由 `methodView.ts` 里的**无条件合并**决定。
   */
  mergeClasses: boolean;
}

/**
 * ★★★ v29：**位掩码** —— 把开关组压成一个字符串（走 HTTP 查询参数）。
 *
 * ★ 编码：每个开关一个词，用 `|` 连接。
 *   `method|data|support|helper|fields`
 *
 * ★ 为什么用词而不是布尔数组：
 *   URL 友好、短、可读 —— `?detail=method|data|fields` 一眼看懂。
 *
 * ★★★ v29 修正：**关掉的开关也要编码**（前缀 `-`） ★★★
 *
 *   原来的编码只写「开着的」——
 *   于是 `helper: false` 编码后是空，
 *   解码回来又变成默认的 `true` —— **不可逆** ❌
 *
 *   现在的编码是**完整快照**：
 *     `method|data|-support|-helper|fields`
 *     → 每个开关都出现（关的带 `-` 前缀）
 *
 *   ★ 为什么要完整快照：
 *     前端把开关状态原样传给后端，
 *     如果编码丢了「关」的信息，
 *     用户明明关了辅助方法，后端却按「开」处理。
 */
export type DetailFlagToken =
  | 'method'
  | 'class'
  | 'data'
  | 'support'
  | 'methodEdges'
  | 'helper'
  | 'fields'
  | 'mergeClasses';

/** ★ 所有开关的默认值 —— 「标准」那一档。 */
export const DEFAULT_DETAIL_FLAGS: DetailFlags = {
  nodeKind: 'method',
  data: true,
  support: false,
  methodEdges: false,
  helper: true,
  fields: true,
  // ★★★ v30：类去重**恒定生效** —— 这个值只是兼容占位
  mergeClasses: true,
};

/**
 * ★★★ v29：开关组 → 位掩码字符串（**完整快照**）。
 *
 *   `method|data|-support|-helper|fields|-methodEdges|-mergeClasses`
 *
 *   ★ 每个开关都出现 —— 关的带 `-` 前缀。
 */
export function flagsToQuery(flags: DetailFlags): string {
  const parts: string[] = [flags.nodeKind];
  parts.push(flags.data ? 'data' : '-data');
  parts.push(flags.support ? 'support' : '-support');
  parts.push(flags.methodEdges ? 'methodEdges' : '-methodEdges');
  parts.push(flags.helper ? 'helper' : '-helper');
  parts.push(flags.fields ? 'fields' : '-fields');
  parts.push(flags.mergeClasses ? 'mergeClasses' : '-mergeClasses');
  return parts.join('|');
}

/**
 * ★★★ v29：位掩码字符串 → 开关组。
 *
 * ★ 支持两种写法：
 *   ① 完整快照（`flagsToQuery` 产出的）：
 *      `method|data|-support|-helper|fields`
 *      —— `-` 前缀 = 明确关闭
 *   ② 简写（老客户端 / 手写）：
 *      `method|data|support`
 *      —— 只列出「开着的」，没列的 = 默认值
 *
 * ★ 解析不出任何已知开关时返回 undefined —— 让调用方回落旧逻辑。
 */
export function flagsFromQuery(raw: string): DetailFlags | undefined {
  if (!raw) return undefined;
  const parts = raw
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return undefined;

  const flags: DetailFlags = { ...DEFAULT_DETAIL_FLAGS };
  let matched = false;

  for (const rawPart of parts) {
    // ★ 拆出「负号前缀」和「开关名」
    const off = rawPart.startsWith('-');
    const p = off ? rawPart.slice(1) : rawPart;

    switch (p) {
      case 'method':
        flags.nodeKind = 'method';
        matched = true;
        break;
      case 'class':
        flags.nodeKind = 'class';
        matched = true;
        break;
      case 'data':
        flags.data = !off;
        matched = true;
        break;
      case 'support':
        flags.support = !off;
        matched = true;
        break;
      case 'methodEdges':
        flags.methodEdges = !off;
        matched = true;
        break;
      case 'helper':
        flags.helper = !off;
        matched = true;
        break;
      case 'fields':
        flags.fields = !off;
        matched = true;
        break;
      case 'mergeClasses':
        flags.mergeClasses = !off;
        matched = true;
        break;
      default:
        // ★ 未知开关 —— 忽略（不认得就不改）
        break;
    }
  }
  return matched ? flags : undefined;
}

/**
 * ════════════════════════════════════════════════════════════
 * ★★★ v16.2：**显示层级（detail）** —— 「显示多少细节」
 * ════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么和「粒度（granularity）」是两个轴
    10| * ══════════════════════════════════════════════════════════════
 *
 *   用户的原话：
 *     「这里方法级的关联和类级的关联都是有需要的，
 *       但是要有开关可以区分让我自由选择」
 *
 *   ★ **粒度**（`granularity.ts`）回答：「**看清到哪一层**」
 *     method 方法级 / class 类级 / mixed 混合
 *     —— 门控**节点粒度**本身。
 *
    20| *   ★ **显示层级**（本文件）回答：「**显示多少**信息」
 *     chain / flow / class / full
 *     —— 门控**附带的细节**：数据体、支撑层、挂载点。
 *
 *   两个轴**正交**：
 *     粒度管「主干画到多细」，显示层级管「旁边挂多少东西」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 五档的语义
    30| * ══════════════════════════════════════════════════════════════
 *
 *   chain —— **纯链路**
 *     只有方法框 + 入口框。没有任何挂载点。
 *     ★ 最干净 —— 「就给我这条调用链」。
 *
 *   flow —— **数据流**
 *     方法框 + **数据体**挂载点（参数/返回值里的 DTO / PO / VO）。
 *     ★ 不挂支撑层 —— 工具类不是数据流的一环。
 *
 *   class —— **类级**
 *     类节点（方法聚进类框）+ 数据体挂载点。
 *     ★ 没有支撑层挂载点。
 *
 *   dense —— **密集**
 *     方法节点（仍是一个方法一个框）+ 数据体 + 支撑层挂载点。
 *     ★ 与 `full` 的区别只在**节点形态**：
 *       `full`  → 类框（方法聚进类框）
 *       `dense` → 方法框（保留方法级精度），但挂载点一样全。
 *
 *   full —— **完整**
 *     类节点 + 数据体 + 支撑层挂载点。
 *     ★ 信息最全，也最吵。
 */
export type RelationDetail = 'chain' | 'flow' | 'dense' | 'class' | 'full';

/**
 * ★★★ v16.2：显示层级门控表。
 *
 * ★ `nodeKind` —— 这一档的**节点形态**：
 *   'method' → 一个方法一个框
 *   'class'  → 一个类一个框（方法聚进类框）
 *
 * ★★★ v29：新增 `helper` / `fields` / `mergeClasses` 三个开关。
 */
export const DETAIL_RULES: Record<
  RelationDetail,
  {
    nodeKind: 'method' | 'class';
    data: boolean;
    support: boolean;
    methodEdges: boolean;
    /** ★ v29：辅助方法是否出现 */
    helper: boolean;
    /** ★ v29：字段是否出现 */
    fields: boolean;
    /** ★ v29：类去重是否生效 */
    mergeClasses: boolean;
  }
> = {
  // ★ 纯链路 —— 方法框，什么都不挂
  chain: {
    nodeKind: 'method',
    data: false,
    support: false,
    methodEdges: false,
    helper: true,
    fields: true,
    mergeClasses: false,
  },
  // ★ 数据流 —— 方法框 + 数据体，不挂支撑层
  flow: {
    nodeKind: 'method',
    data: true,
    support: false,
    methodEdges: false,
    helper: true,
    fields: true,
    mergeClasses: false,
  },
  // ★ 类级 —— 类框，什么都不挂
  class: {
    nodeKind: 'class',
    data: false,
    support: false,
    methodEdges: false,
    helper: true,
    fields: true,
    mergeClasses: false,
  },
  // ★ 密集 —— 方法框，但挂载点全要（数据体 + 支撑层）
  dense: {
    nodeKind: 'method',
    data: true,
    support: true,
    methodEdges: true,
    helper: true,
    fields: true,
    mergeClasses: false,
  },
  // ★ 完整 —— 类框 + 数据体 + 支撑层 + 方法级边
  full: {
    nodeKind: 'class',
    data: true,
    support: true,
    methodEdges: true,
    helper: true,
    fields: true,
    mergeClasses: false,
  },
};

/**
 * ★ 显示层级的显示名。
 */
export const DETAIL_LABEL: Record<RelationDetail, string> = {
  chain: '纯链路',
  flow: '数据流',
  dense: '密集',
  class: '类级',
  full: '完整',
};

/**
 * ★ 显示层级的提示文案。
 */
export const DETAIL_HINT: Record<RelationDetail, string> = {
  chain: '只显示调用链路本身 —— 方法框与入口框，不挂任何数据体/工具',
  flow: '调用链路 + 数据体挂载点（参数与返回值里的 DTO / PO / VO）',
  dense: '调用链路 + 数据体 + 工具，但仍然一个方法一个框',
  class: '按类聚合 —— 方法聚进类框，另挂数据体',
  full: '信息最全 —— 类框 + 数据体 + 支撑层工具',
};

/**
 * ★★★ v29：档位 → 开关组。
 *
 * ★ 让旧的五档也能映射到新的自由组合开关。
 */
export function flagsFromDetail(detail: RelationDetail): DetailFlags {
  const r = DETAIL_RULES[detail];
  return {
    nodeKind: r.nodeKind,
    data: r.data,
    support: r.support,
    methodEdges: r.methodEdges,
    helper: r.helper,
    fields: r.fields,
    mergeClasses: r.mergeClasses,
  };
}

/**
 * ★★★ v29：开关组 → 档位（取最接近的一档）。
 *
 * ★ 用途：老客户端只认五档 —— 前端算出开关组后，
 *   顺便给出一个「最接近的档位」用于兼容 / 展示。
 */
export function detailFromFlags(flags: DetailFlags): RelationDetail {
  if (flags.nodeKind === 'class') {
    if (flags.data && flags.support && flags.methodEdges) return 'full';
    if (!flags.data && !flags.support) return 'class';
    return 'full';
  }
  if (!flags.data && !flags.support) return 'chain';
  if (flags.data && flags.support && flags.methodEdges) return 'dense';
  if (flags.data) return 'flow';
  return 'flow';
}

/**
 * ★★★ v16.2：从旧的「密度（density）」推导出「显示层级（detail）」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么要有这个转换
    130| * ══════════════════════════════════════════════════════════════
 *
 *   v16 之前只有一个轴：**密度**
 *     compact / standard / full
 *
 *   ★ v16 拆成两个轴后，老的密度值需要一个**明确**的映射 ——
 *     否则「用户上次选的 standard」会悄悄变成别的东西。
 *
 * ★ 映射表
 *
 *   granularity=method:
 *     compact  → chain   （精简 = 只要链路）
 *     standard → flow    （标准 = 链路 + 数据体）
 *     full     → full    （完整 = 全要）
 *
   140| *   granularity=class:
 *     compact  → class   （类框，什么都不挂）
 *     standard → class   （类框）
 *     full     → full    （类框 + 数据体 + 支撑层）
 *
 *   ★ 注意 granularity 的优先级**高于** density ——
 *     因为「节点形态」（方法框 / 类框）是更根本的一层。
 *     density 只决定**挂多少东西**。
 */
export function detailFromLegacy(
  density: 'compact' | 'standard' | 'full',
  granularity: RelationGranularity = 'mixed',
): RelationDetail {
  // ★ 类级粒度 —— 节点是类框
  if (granularity === 'class') {
    return density === 'full' ? 'full' : 'class';
  }
  // ★ 方法级粒度 —— 节点是方法框
  if (granularity === 'method') {
    if (density === 'compact') return 'chain';
    if (density === 'full') return 'full';
    return 'flow';
  }
  // ★ 混合粒度（默认）—— 节点是方法框
  //
  //   ★★★ v24 修正：`full` 在 **mixed** 下 → **`dense`** ★★★
  //
  //   ★ v16 的语义：`density='full'` = 「数据体 + 支撑层挂载点全要」，
  //     而**节点形态**由 `granularity` 单独决定（mixed → 方法框）。
  //     v16 测试 `density:'full'` 断言 `${CONVERTER}#toVO` 是**节点** ——
  //     也就是「方法框 + 全部挂载点」= `dense`。
  //
  //   ★ v16.2 引入 `detail` 时把 mixed 也映射成了 `'full'`（= 类框），
  //     于是「方法框」悄悄变成「类框」—— 这是**语义漂移**：
  //     只传 `density:'full'` 的老调用方，拿到的节点 id 全变了
  //     （`X#toVO` → `X`）。
  //
  //   ★ 现在三档各自明确：
  //     method + full → `full`  （类框 + 全挂载）—— v16.2 显式断言，保持不变
  //     mixed  + full → `dense` （方法框 + 全挂载）—— v16 语义
  //     class  + full → `full`  （类框 + 全挂载）
  if (density === 'compact') return 'chain';
  if (density === 'full') return 'dense';
  return 'flow';
}
