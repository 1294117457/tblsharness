import type { CodeUnit, Entry, Role } from '../../model/index.js';

/**
 * ★★★ 工程树模型 —— 「一个工程里的四类东西」。
 *
 * ══════════════════════════════════════════════════════════════
 * 核心模型（v3）
 * ══════════════════════════════════════════════════════════════
 *
 *   一个工程 = 四类实体：
 *
 *     ① 入口     —— 对外暴露的抓手（HTTP / 路由 / RPC / CLI）
 *     ② 功能     —— Service / UseCase / Handler
 *     ③ 基础设施 —— Mapper / Repository / Redis / Feign / MQ / SDK
 *     ④ 数据体   —— DTO / VO / BO / PO / Entity / Request / Response
 *
 *   ★ 「表」不再是独立分类 —— 它归到**数据体**下面。
 *     表是数据体的**数据库侧落地物**：
 *       PO（代码侧的数据体）──映射──→ 表（数据库侧的数据体）
 *     把它们放在同一个分类下，才看得见「这个 PO 对应哪张表」。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么用「分类 + 归属」两层
 * ══════════════════════════════════════════════════════════════
 *
 *   光有分类不够 —— 「入口」这个分类下有几百个接口，
 *   直接平铺根本没法看。
 *
 *   所以：
 *     分类（category）→ 决定大类
 *     归属（group）    → 决定分类内怎么再分
 *
 *   入口层按**承载文件**分（RoleController → 它的 6 个接口）——
 *     因为一个 Controller / router 文件就是**一组相关接口的代码实体**。
 *   功能层 / 基础设施层按**包路径**分（com.x.pool → …）——
 *     因为包就是模块边界。
 *   数据体按**归属者**分（谁用它）——
 *     因为「这个 PO 被谁用」比「这个 PO 在哪个包」更有信息量。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★ v6：入口层为什么改成「按文件」而不是「按路径」
 * ══════════════════════════════════════════════════════════════
 *
 *   路径分组有两个硬伤：
 *
 *   ① **同一个文件被劈成多组**
 *      `RoleController` 的 6 个接口：
 *        GET    /api/roles                  → /api
 *        PATCH  /api/roles/{id}            → /api
 *        GET    /api/roles/{id}/permissions → /api/roles   ← 分家了
 *      用户想「看 RoleController 有哪些接口」→ 做不到。
 *
 *   ② **不同文件混在同一组**
 *      FastAPI 的 `quant/api/router/config.py`（18 个接口）、
 *      `materialize/api/router/dist.py` … 全落在 `/api/quant` 一组里，
 *      因为它们共享路径前缀。路径前缀 ≠ 代码归属。
 *
 *   ★ 按文件分组后，四层的分组依据**全部是代码实体** ——
 *     包（功能/基础层）、归属者（数据体）、文件（入口层）。
 *     树和画布能对上：画布上折叠出来的框 = 树里的分组。
 */

/**
 * ★ 六大分类。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v10：3 个链路层 + 2 个横切域
 * ══════════════════════════════════════════════════════════════
 *
 *   三个**链路层**（纵向）：
 *     entry      —— 对外契约
 *     function   —— 业务编排
 *     foundation —— 资源访问
 *
 *   两个**横切域**（横向挂载到链路上）：
 *     data       —— 层间流动的载体
 *     support    —— 工具 / 配置 / 横切组件
 *
 * ★ 为什么「支撑层」要独立成第 5 个目录：
 *   之前它**完全不可见**（`projectTree.ts` 显式排除）——
 *   `Step4Converter` / `TopN` / 各 `*Config` 这些
 *   用户只能从链路详情里间接看到。
 *
 *   ★ 现在它有自己的位置：既不属于三个链路层中的任何一层，
 *     又确实是工程的一部分 —— 独立成目录最诚实。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v25：新增 **未分类**
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 为什么需要：
 *     用户原话「如果有存在可能分类不准的，不应该随意分类，
 *       而是增加一个未分类目录，专门收纳分类规则无法分类的对象或者类等、
 *       后续让 agent 来分类划分而不是乱分类，宁缺毋滥」
 *
 *   ★ 它是**诚实的空位**：
 *     前面五个目录是「我们确定知道的」，
 *     未分类是「我们不知道的」——
 *     把「不知道」显式呈现，比塞进某个目录更有价值。
 */
export type TreeCategory =
  | 'entry'
  | 'function'
  | 'foundation'
  | 'data'
  | 'support'
  | 'unclassified';

/**
 * ★ 分类的显示名与顺序。
 *
 * ★★★ v23：**数据体挪到最后** ★★★
 *
 *   顺序：入口 → 功能 → 基础设施 → 支撑层 → 数据体
 *
 *   ★ 为什么数据体垫底：
 *     它是**层间流动的载体**，不是链路上的一个环节。
 *     前四个分类是「工程由哪些层构成」（纵向的分工），
 *     数据体是「层与层之间传什么」（横向的载体）——
 *     放在最后才符合「先看骨架、再看数据」的阅读顺序。
 *
 * ★★★ v25：**未分类放在数据体之前** ★★★
 *
 *   ★ 为什么它排在数据体前面：
 *     数据体是「已知的、确定的」——
 *     PO/VO/DTO 我们很清楚它们是什么。
 *     未分类是「不确定的、需要人来定」——
 *     它更需要用户的注意力。
 *
 *   ★ 这张表是**顺序的唯一事实源** ——
 *     `buildProjectTree` 的分类数组按它生成，
 *     不再另写一份顺序（v22 及之前两处各写一份，改一处漏一处）。
 */
export const CATEGORY_META: {
  category: TreeCategory;
  label: string;
  hint: string;
  icon: string;
}[] = [
  {
    category: 'entry',
    label: '入口',
    hint: '对外暴露的抓手 —— Controller / router 的方法',
    icon: '⇥',
  },
  {
    category: 'function',
    label: '功能',
    hint: '业务实现 —— Service / UseCase / Handler',
    icon: '◆',
  },
  {
    category: 'foundation',
    label: '基础设施',
    hint: '外部资源访问 —— Mapper / Redis / Feign / MQ',
    icon: '▣',
  },
  {
    category: 'support',
    label: '支撑层',
    hint: '横切支撑 —— 工具类 / 配置 / 公共组件',
    icon: '⬚',
  },
  {
    category: 'unclassified',
    label: '未分类',
    hint: '规则判不出层归属 —— 等 Agent 结合工程设计二次规划',
    icon: '?',
  },
  {
    category: 'data',
    label: '数据体',
    hint: '层间流动的载体 —— DTO / VO / PO + 对应的表',
    icon: '◇',
  },
];

/** 分类的显示名。 */
export function categoryLabel(c: TreeCategory): string {
  return CATEGORY_META.find((m) => m.category === c)?.label ?? c;
}

/** 一个可点击的树节点。 */
export interface TreeItem {
  /** 全局唯一 id —— 与 unitId / entryId / 表 key 同构 */
  id: string;
  /** 节点种类 */
  kind: 'entry' | 'unit' | 'table' | 'method';
  /** 显示名 */
  label: string;
  /** 副标题（文件路径 / 方法数 / 列数） */
  sub?: string;
  /** ★ 分层身份 */
  layer?: string;
  /** 细粒度角色 */
  role?: Role;
  /** 所属分类 */
  category: TreeCategory;
  /** 表 key（表节点） */
  tableKey?: string;
  /** 该节点关联的表 key（PO 节点用） */
  mapsToTable?: string;
  /**
   * ★★★ 承载这个接口的**方法名** —— 「这个接口是哪个方法实现的」。
   *
   *   ★ 入口项专用 —— 一个 Controller 里有多个接口方法，
   *     光看路由串不知道对应哪个方法（`GET /api/roles` → `all`？`list`？）。
   *
   *   ★ 数据来自 `Entry.handler` —— 内核扫描时已抽好。
   */
  handler?: string;
  /**
   * ★★★ v11：承载这个入口的**单元 id** —— 「这个接口是哪个类的哪个方法实现的」。
   *
   *   ★ 用途：画布上双击**方法行**时，要能在树里定位到对应的入口项。
   *     入口项的 id 是 `entry:<id>`，和画布的方法 id（`<unitId>#<method>`）对不上 ——
   *     所以要靠「同一个单元 + 同一个方法名」反查。
   */
  ownerUnitId?: string;
  /**
   * ★★★ 方法级签名 —— 「list(RoleQuery): List<RoleVO>」。
   *
   *   ★ 功能层的方法项专用 —— UML 类图里方法框要显示签名。
   */
  signature?: string;
  /**
   * ★★★ 方法的返回值类型 —— UML 类图里方法框的返回类型。
   */
  returns?: string;
  /**
   * ★★★ 这个方法所属的单元 id —— 「方法项 → 单元」。
   *
   *   ★ 点击方法项时用它回到单元详情。
   */
  unitId?: string;
  /**
   * ★★★ v26：**这是辅助方法吗** —— 「它是内部细节，不是对外契约」。
   *
   *   ★ 用户原话：
   *     「工程目录和画布中对应类中的方法**显示效果也不同**」
   *
   *   ★ 树里用它把辅助方法**淡显**，
   *     和核心方法（正常亮度）在视觉上分开。
   */
  helper?: boolean;
}

/** 树里的一个分组（可折叠）。 */
export interface TreeGroup {
  /** 分组 id —— 用于折叠状态 */
  id: string;
  /** 分组显示名 */
  label: string;
  /** 分组里的节点 */
  items: TreeItem[];
  /** 子分组 */
  children: TreeGroup[];
  /**
   * ★ 归属类型 —— 决定用哪种分组策略。
   *
   * ★ v22：`'package'` 已删 ——
   *   按包分组曾服务基础层（v11 前）和支撑层（v22 前），
   *   现在这两层都改成了 `'unit'`（一个类一组，组内列方法），
   *   所以这个值没人再产生了。
   */
  by: 'path' | 'owner' | 'file' | 'unit';
  /**
   * ★★★ 分组的副标题 —— 「6 个方法」「3 个类」。
   *
   *   ★ 功能层按类分组时用 —— 让用户一眼看出这个组有多大。
   */
  sub?: string;
}

/** 一个分类的完整内容。 */
export interface TreeCategoryNode {
  category: TreeCategory;
  label: string;
  hint: string;
  icon: string;
  /** 分组树 */
  groups: TreeGroup[];
  /** 该分类的节点总数 */
  count: number;
  /** 该分类涉及的所有表 */
  tables: TreeItem[];
}

/** ★ 工程的完整四分类树。 */
export interface ProjectTree {
  projectId: string;
  categories: TreeCategoryNode[];
}

// ══════════════════════════════════════════════════════════
// 构建
// ══════════════════════════════════════════════════════════

/** 构建工程树所需的输入。 */
export interface BuildTreeOptions {
  projectId: string;
  units: CodeUnit[];
  entries: Entry[];
  /** ★ 表快照 —— 给表节点补列数 */
  tables?: { key: string; columns?: unknown[] }[];
  /** ★ 引用关系 —— 用来给数据体找「归属者」 */
  links?: { from: string; to: string; kind: string }[];
}

/**
 * ★★★ 构建工程树。
 */
export function buildProjectTree(options: BuildTreeOptions): ProjectTree {
  const { projectId, units, entries } = options;
  const tables = options.tables ?? [];

  // ── 分类 ──
  //   ★★★ v19：入口层单元**进树**了 ★★★
  //
  //   入口分类现在和功能层、基础层**同构**：
  //   一组 = 一个 Controller，组内 = 它的方法。
  //
  //   ★ v19 之前：入口层单元被排除，入口分类只展示 `Entry`（接口路由）——
  //     于是「选中 Controller 的某一个方法」在树上根本做不到。
  //
  // ★★★ v7：排除「已被合并进接口的实现类」 ★★★
  //
  //   Spring 的 `RoleServiceImpl` 已经并进 `RoleService` 了
  //   （内核 implMerge.ts）—— 再显示一遍就是重复。
  //   UML 类图讲究「一个类一个框」。
  //
  //   ★ 判据：实现类的 `note` 被内核标成了「已合并进接口 X」。
  const isMergedImpl = (u: CodeUnit): boolean =>
    u.note?.startsWith('已合并进接口') === true;

  // ★ v19：入口层单元 —— Controller / router
  const entryUnits = units.filter(
    (u) => u.role.layer === 'entry' && !isMergedImpl(u),
  );
  const functionUnits = units.filter(
    (u) => u.role.layer === 'function' && !isMergedImpl(u),
  );
  const foundationUnits = units.filter(
    (u) => u.role.layer === 'foundation' && !isMergedImpl(u),
  );
  const dataUnits = units.filter((u) => u.role.category === 'data');

  // ══════════════════════════════════════════════════════════
  // ★★★ v10：支撑层 —— 横切域，独立成第 5 个分类
  // ══════════════════════════════════════════════════════════
  //
  //   之前支撑层**完全不可见**（显式排除在树外）——
  //   `Step4Converter` / `TopN` / 各 `*Config` 只能从链路详情间接看到。
  //
  // ★★★ v17：判据简化 ★★★
  //
  //   之前必须用 `category === 'support' && !u.role.layer`（双重否定）——
  //   因为基础层的 category 也是 `'support'`：
  //
  //     foundationRole() {
  //       return { category: 'support', layer: 'foundation', ... };  // ← 旧
  //     }
  //
  //   ★ 现在基础层的 category 改成了 `'component'`：
  //
  //     foundationRole() {
  //       return { category: 'component', layer: 'foundation', ... }; // ← 新
  //     }
  //
  //   所以 `category === 'support'` 一个条件就是「真横切」——
  //   142 个 Mapper 不会再被误拉进支撑层。
  const supportUnits = units.filter(
    (u) => u.role.category === 'support' && !u.role.layer && !isMergedImpl(u),
  );

  // ══════════════════════════════════════════════════════════
  // ★★★ v25：**未分类** —— 规则判不出层归属的单元
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 为什么单独一个目录：
  //     用户原话「宁缺毋滥」——
  //     判不出的单元**不该被塞进任何一个已有分类**，
  //     它们应该诚实地待在一个「待定」目录里，
  //     等 Agent 结合工程设计 + 人类意图二次规划。
  //
  //   ★ 它在树上是**可见的**（不是隐藏）：
  //     「这个工程里有个东西，但我们不知道它在哪一层」——
  //     这个信息本身对用户有价值。
  const unclassifiedUnits = units.filter(
    (u) => u.role.category === 'unclassified' && !isMergedImpl(u),
  );

  // ── 表 ──
  const tableKeys = new Set<string>();
  for (const u of units) {
    for (const t of u.tables ?? []) tableKeys.add(t.key);
  }
  for (const t of tables) tableKeys.add(t.key);

  const tableItems: TreeItem[] = [...tableKeys].sort().map((key) => {
    const snap = tables.find((t) => t.key === key);
    return {
      id: `table:${key}`,
      kind: 'table',
      label: key,
      sub: snap?.columns?.length ? `${snap.columns.length} 列` : '未取到列',
      category: 'data',
      tableKey: key,
    };
  });

  // ★ PO → 表 的映射 —— 「这个数据体落到哪张表」
  const poToTable = new Map<string, string>();
  for (const u of dataUnits) {
    const t = u.tables?.[0];
    if (t?.key) poToTable.set(u.id, t.key);
  }

  // ── 数据体的归属者 ──
  //   「谁用了我」比「我在哪个包」更有信息量。
  const ownersOf = new Map<string, string[]>();
  for (const link of options.links ?? []) {
    if (link.kind !== 'code') continue;
    const arr = ownersOf.get(link.to) ?? [];
    if (!arr.includes(link.from)) arr.push(link.from);
    ownersOf.set(link.to, arr);
  }

  const unitById = new Map(units.map((u) => [u.id, u]));

  // ══════════════════════════════════════════════════════════
  // ① 入口 —— **与功能层 / 基础层同构**：一组 = 一个 Controller，组内 = 方法
  // ══════════════════════════════════════════════════════════
  //
  //   ★★★ v19：不再单独列「接口路由」项 ★★★
  //
  //   入口分类现在和功能层、基础层是**同一个模子**：
  //
  //     入口
  //     ▸ RoleController          (6 个方法)
  //         all()          ← GET  /api/roles
  //         create()       ← POST /api/roles
  //
  //   ★ 路由串并进方法的**副标题** —— 信息没丢，只是从
  //     「一个独立的项」变成「方法的注解」。
  const entryGroups = groupEntryUnits(entryUnits, entries, unitById);

  // ══════════════════════════════════════════════════════════
  // ② 功能层 —— 按**类**分组，组内列方法（UML 类图）
  // ③ 基础设施 —— 按包路径分组
  // ══════════════════════════════════════════════════════════
  //
  // ★ v7：功能层改成「一个类一组，组内列方法」
  //
  //   为什么：
  //     按包路径分组时，`service/` 下的所有 Service 挤进一组，
  //     用户点开只能看到一串类名，**看不到这个 Service 有什么方法**。
  //
  //     而 UML 类图的核心就是「类框里列方法」——
  //     用户要问的问题是「RoleService 有哪些方法」，
  //     不是「RoleService 在哪个包」。
  //
  //   新结构：
  //     功能层
  //     ▸ RoleService          (6 个方法)
  //         list()   → RoleMapper
  //         create() → RoleMapper
  //     ▸ UserService          (5 个方法)
  //
  //
  // ★★★ v11：基础层也改成「一个类一组，组内列方法」
  //
  //   ★ 为什么（用户反馈）：
  //     「基础层的 Mapper 等，只显示对应的关联代码文件，
  //       没有显示关联的方法」
  //
  //   ★ 之前基础层走 `groupByPackage`（按包分组）——
  //     一个包 40 个 Mapper 挤在一组，**方法一个都看不到**。
  //
  //   ★ 现在和功能层统一成「类」为粒度：
  //     基础设施
  //     ▸ AgentConversationMapper      (17 个方法)
  //         selectList()
  //         selectById()
  //         updateById()
  //     ▸ RoleMapper                    (17 个方法)
  //
  //   ★ v22：支撑层也改成「一个类一组，组内列方法」
  //     —— 和入口 / 功能 / 基础层**完全同构**（见下）。
  //
  //   ★ v11 时的理由是「工具类的方法是实现细节，列出来只是噪声」——
  //     但那个前提（只按包分组、只列类名）已经不成立了。
  //     支撑层横切全工程，「有哪些能力」正是它的核心信息。
  const functionGroups = groupByUnit(functionUnits);
  const foundationGroups = groupByUnit(foundationUnits, 'foundation');

  // ★★★ v22：支撑层改成「一个类一组，组内列方法」 ★★★
  //
  //   ★ 之前（v10）：支撑层走 `groupByPackage`（按包分组）——
  //     组里只有「单元项」，**方法一个都没有**。
  //
  //     支撑层
  //     ▸ collect/util            ← 包
  //         TimeSpecResolver      ← 类（只有类名）
  //         CollectorCall         ← 类（只有类名）
  //
  //   ★ 问题（用户反馈）：
  //     「当前支持层为什么都是显示对应目录有什么类呢，
  //       应该最终选中是支撑类的方法吧，类似入口层那样」
  //
  //     ★ 支撑层是**横切工具** —— 它的价值在于
  //       「有哪些能力（方法）」，
  //       而不只是「有哪些类名」。
  //       类名只是索引，方法才是内容。
  //
  //   ★ 现在（v22）：和入口 / 功能 / 基础层**完全同构**——
  //     支撑层
  //     ▸ TimeSpecResolver       (3 个方法)
  //         resolve()
  //         parse()
  //     ▸ CollectorCall          (1 个方法)
  //         invoke()
  //
  //   ★ **没有方法的类也要显示**：
  //     支撑层里有大量「只有类型定义 / 注解 / 配置」的单元
  //     （`*Config` / `*Test` / `*Naming`）——
  //     它们没有方法，但**依然是一个有用的横切组件**，
  //     隐藏了就等于「这个工程里有个东西，但看不见」。
  //     `groupByUnit` 天然支持：
  //     没有方法的单元 → 只显示类名 + 文件路径，不列空的方法区。
  const supportGroups = groupByUnit(supportUnits, 'support');

  // ══════════════════════════════════════════════════════════
  // ⑤ 未分类 —— 按单元分组（等 Agent 二次规划）
  // ══════════════════════════════════════════════════════════
  const unclassifiedGroups = groupByUnit(unclassifiedUnits, 'unclassified');

  // ══════════════════════════════════════════════════════════
  // ④ 数据体 —— 按归属者分组，附带表
  // ══════════════════════════════════════════════════════════
  const dataGroups = groupByOwner(dataUnits, ownersOf, unitById, poToTable);
  // ★ 表挂在数据体分类下 —— 「表不再单独分类」
  if (tableItems.length) {
    dataGroups.push({
      id: 'data:tables',
      label: '数据库表',
      items: tableItems,
      children: [],
      by: 'owner',
    });
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v23：分类顺序 —— **按 `CATEGORY_META` 生成**
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 顺序：入口 → 功能 → 基础设施 → 支撑层 → 数据体
  //     （数据体垫底 —— 它是「层间流动的载体」，不是链路上的环节）
  //
  //   ★ 为什么要从 `CATEGORY_META` 生成：
  //     v22 及之前，这里写死了五个字面量对象，
  //     还用 `CATEGORY_META[0]!.hint` 这种**下标**去取 icon / hint ——
  //     ★ 一旦调整 `CATEGORY_META` 的顺序，
  //       这里的 `CATEGORY_META[3]` 就指向了别的分类 ❌
  //       （icon 和 hint 会张冠李戴，而 label 还是写死的 —— 三者不一致）
  //
  //     改成「按 category 查表」+「顺序由表决定」——
  //     以后要调顺序，只改 `CATEGORY_META` 一处。
  const groupsOf = new Map<TreeCategory, TreeGroup[]>([
    ['entry', entryGroups],
    ['function', functionGroups],
    ['foundation', foundationGroups],
    ['support', supportGroups],
    ['unclassified', unclassifiedGroups],
    ['data', dataGroups],
  ]);
  const countOf = new Map<TreeCategory, number>([
    ['entry', entryUnits.length],
    ['function', functionUnits.length],
    ['foundation', foundationUnits.length],
    ['support', supportUnits.length],
    ['unclassified', unclassifiedUnits.length],
    // ★ 数据体的计数 = 数据体单元 + 表（表归在数据体下）
    ['data', dataUnits.length + tableItems.length],
  ]);
  const tablesOf = new Map<TreeCategory, TreeItem[]>([['data', tableItems]]);

  return {
    projectId,
    categories: CATEGORY_META.map((meta) => ({
      category: meta.category,
      label: meta.label,
      hint: meta.hint,
      icon: meta.icon,
      groups: groupsOf.get(meta.category) ?? [],
      // ★ v19：计数口径与其它三层统一 —— 数**单元**的个数
      count: countOf.get(meta.category) ?? 0,
      tables: tablesOf.get(meta.category) ?? [],
    })),
  };
}

// ══════════════════════════════════════════════════════════
// 分组策略
// ══════════════════════════════════════════════════════════

/**
 * ★★★ v19：入口层 —— **与功能层 / 基础层同构**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 目标形状（三个链路层统一）
 * ══════════════════════════════════════════════════════════════
 *
 *   入口
 *   ▸ RoleController          (6 个方法)
 *       all()          ← GET  /api/roles
 *       create()       ← POST /api/roles
 *       update()       ← PATCH /api/roles/{id}
 *
 *   功能
 *   ▸ RoleService             (5 个方法)
 *       list()
 *       create()
 *
 *   基础设施
 *   ▸ RoleMapper              (17 个方法)
 *       selectById()
 *
 *   ★★ 三个链路层现在是**同一个模子**：一组 = 一个类，组内 = 方法。
 *      用户在哪个层都是同一种操作：展开一个类 → 点一个方法 → 看它的链路。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么去掉「接口路由」项（做减法）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **重复**
 *      一个接口 = 一个路由 + 一个 handler 方法。
 *      列表里同时出现「GET /api/roles」和「all()」——
 *      说的是**同一件事**，只是两种写法。
 *
 *   ② **不是可选项**
 *      路由项的 id 是 `entry:<id>`，点它走的是**入口中心**（类级 BFS），
 *      方法项的 id 是 `<unitId>#<method>`，点它走**方法级 BFS**。
 *      用户想「看这个方法怎么走的」，方法项才是对的入口。
 *
 *   ③ **信息没丢**
 *      路由串并进方法的**副标题**：
 *        `all()` 的副标题 = `GET /api/roles`（有路由时）
 *        `all()` 的副标题 = `all(RoleQuery): RoleVO`（无路由时）
 *
 *      ★ 路由信息**没被丢弃**，只是从「一个独立的项」变成「方法的注解」。
 *        这跟功能层把签名放在副标题里是同一个套路。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 分组依据不变：承载文件
 * ══════════════════════════════════════════════════════════════
 *
 *   按路径分组的两个硬伤（老问题，至今仍然成立）：
 *
 *   ① **同一个文件被劈成多组**
 *      `RoleController` 的 6 个接口：
 *        GET    /api/roles                  → /api
 *        PATCH  /api/roles/{id}            → /api
 *        GET    /api/roles/{id}/permissions → /api/roles   ← 分家了
 *      用户想「看 RoleController 有哪些接口」→ 做不到。
 *
 *   ② **不同文件混在同一组**
 *      FastAPI 的 `quant/api/router/config.py`（18 个接口）、
 *      `materialize/api/router/config.py` … 全落在 `/api/quant` 一组里，
 *      因为它们共享路径前缀。路径前缀 ≠ 代码归属。
 *
 *   ★ 分组名用 `displayName(unit)`：
 *     Java  → `RoleController`（fqn 末段）
 *     Python→ `router/config`（父目录 + 文件名，避开裸文件名）
 *
 *   ★ 组 id 用 **`owner:<unitId>`** 而不是显示名 ——
 *     因为显示名可能撞名（`quant/api/router/config.py` 和
 *     `materialize/api/router/config.py` 都显示成 `router/config`），
 *     但 unitId 永远唯一。
 *
 * @param entryUnits 入口层单元（承载 Controller / router）
 * @param entries    全部入口 —— 用来把路由串挂到方法上
 * @param unitById   单元索引
 */
function groupEntryUnits(
  entryUnits: CodeUnit[],
  entries: Entry[],
  unitById: Map<string, CodeUnit>,
): TreeGroup[] {
  const groups = new Map<string, TreeGroup>();
  const order: string[] = [];

  // ── ① 建立「单元 + 方法 → 它实现的路由」的索引 ──
  //
  //   ★ 键是「单元 id + 方法名」——
  //     一个 Controller 里可能有多个接口指向**同一个**方法
  //     （比如 `@GetMapping` 和 `@PostMapping` 挂在同一个方法上），
  //     所以路由可能是**多条**。
  const routesOf = new Map<string, string[]>();
  for (const e of entries) {
    if (!e.ownerUnitId || !e.handler) continue;
    const key = `${e.ownerUnitId}#${e.handler}`;
    const arr = routesOf.get(key) ?? [];
    arr.push(e.label);
    routesOf.set(key, arr);
  }

  for (const owner of entryUnits) {
    const methods = owner.methods ?? [];

    // ── 方法项 ──
    const methodItems: TreeItem[] = methods.map((m) => {
      // ★ 路由串 —— 有几个就都列出来
      const routes = routesOf.get(`${owner.id}#${m.name}`) ?? [];
      const sig = signatureOf(m);

      return {
        // ★★★ v17：方法 id 用**可读形式**（`<unitId>#<name>`）
        //   内核按 id 里有没有 `#` 判断走哪套 BFS ——
        //   带 `#` → 方法级（精准），不带 → 类级（整个类的引用）。
        id: `${owner.id}#${m.name}`,
        kind: 'method' as const,
        label: `${m.name}()`,
        // ★★★ v19：副标题 = **路由串**（有的话），否则用签名
        //
        //   ★ 路由信息没丢 —— 只是从「独立的项」变成「方法的注解」。
        //   ★ 没有路由的方法（比如私有的辅助方法）用签名，
        //     和功能层 / 基础层的口径保持一致。
        sub: routes.length ? routes.join('  ·  ') : sig,
        signature: sig,
        returns: m.returns,
        layer: owner.role.layer,
        role: owner.role,
        category: 'entry',
        // ★★★ v26：辅助方法标记（和功能层 / 基础层同口径）
        helper: m.visibility === 'private' || m.internal === true ? true : undefined,
        unitId: owner.id,
      };
    });

    groups.set(owner.id, {
      id: `owner:${owner.id}`,
      label: displayName(owner),
      // ★ 组副标题 —— 「6 个方法」/ 文件路径（与功能层、基础层同口径）
      sub: methods.length ? `${methods.length} 个方法` : owner.file,
      // ★★★ v32：**类项排第一** —— 它的 id 不带 `#`，
      //   内核会走**类级** BFS，能画出 UML 的类关系。
      //   （方法项带 `#`，走方法级。）
      items: [
        {
          id: owner.id,
          kind: 'unit' as const,
          label: displayName(owner),
          sub: '类视图 —— 继承 / 实现 / 组合 / 聚合',
          layer: owner.role.layer,
          role: owner.role,
          category: 'entry' as const,
          unitId: owner.id,
        },
        ...methodItems,
      ],
      children: [],
      by: 'file',
    });
    order.push(owner.id);
  }

  // ══════════════════════════════════════════════════════════
  // ② 兜底组 —— **找不到承载单元**的入口
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 这些接口的实现类没被扫到（或不是同一个工程）——
  //     路由串对用户仍有价值（至少知道有这么个对外接口），
  //     所以保留成组，但**只列路由串**，不假装有方法。
  const orphanEntries = entries.filter(
    (e) => !e.ownerUnitId || !unitById.has(e.ownerUnitId),
  );
  if (orphanEntries.length) {
    groups.set('__other__', {
      id: 'owner:__other__',
      label: '其它入口',
      sub: `${orphanEntries.length} 个接口`,
      items: orphanEntries.map((e) => ({
        id: `entry:${e.id}`,
        kind: 'entry' as const,
        label: e.label,
        sub: e.path,
        layer: 'entry',
        category: 'entry' as const,
        handler: e.handler,
        ownerUnitId: e.ownerUnitId,
      })),
      children: [],
      by: 'file',
    });
    order.push('__other__');
  }

  // ★ 按类名排序 —— 顺序稳定才好找
  const sorted = [...order].sort((a, b) => {
    // ★ 兜底组永远排最后
    if (a === '__other__') return 1;
    if (b === '__other__') return -1;
    return groups.get(a)!.label.localeCompare(groups.get(b)!.label);
  });

  return sorted.map((k) => groups.get(k)!);
}


/**
 * ★★★ 功能层按**类**分组 —— 组内列方法（UML 类图）。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么功能层要这样改
 * ══════════════════════════════════════════════════════════════
 *
 *   旧的按包路径分组有两个问题：
 *
 *   ① **看不到方法**
 *      `service/` 下的所有 Service 挤进一组，
 *      点开只有一串类名 —— 用户问「RoleService 有哪些方法」答不上来。
 *
 *   ② **粒度不对**
 *      UML 类图的基本单位是**类**，不是包。
 *      一个包里有 8 个类 = 8 个类框，不是 1 个大框。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 新结构
 * ══════════════════════════════════════════════════════════════
 *
 *   功能层
 *   ▸ RoleService              (6 个方法)
 *       list()                  → RoleMapper
 *       create()                → RoleMapper
 *   ▸ UserService              (5 个方法)
 *       ...
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 「类」怎么定
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 直接用 `unit` —— 一个单元 = 一个类。
 *     内核已经把「接口 + 实现」合并了（implMerge.ts），
 *     所以这里看到的 `RoleService` 是**合并后**的接口，
 *     它的 `methods` 已经包含实现类的方法体 ✅
 *
 *   ★ 没有方法的单元（比如纯接口、抽象基类）→ 只显示类名，
 *     不列空的方法区。
 */
function groupByUnit(units: CodeUnit[], category: TreeCategory = 'function'): TreeGroup[] {
  const groups: TreeGroup[] = [];

  for (const u of units) {
    const methods = u.methods ?? [];

    // ── 方法项 ──
    const methodItems: TreeItem[] = methods.map((m) => {
      const sig = signatureOf(m);
      return {
        // ★★★ v17：方法 id 用**可读形式**（`<unitId>#<name>`）
        //   与关联视图的节点 id 一致 —— 「双击画布方法 → 树里定位」才能对上。
        //   ★ 事实层（facts.json）仍用严格 id（带 arity）。
        id: `${u.id}#${m.name}`,
        kind: 'method' as const,
        label: `${m.name}()`,
        // ★ 签名 —— UML 方法框的形态
        sub: sig,
        signature: sig,
        returns: m.returns,
        layer: u.role.layer,
        role: u.role,
        category,
        unitId: u.id,
        // ★★★ v26：**辅助方法标记** —— 「它是内部细节，不是对外契约」
        //
        //   ★ 用户原话：
        //     「工程目录和画布中对应类中的方法**显示效果也不同**」
        //
        //   ★ 树里用它把辅助方法**淡显**，
        //     和核心方法（正常亮度）在视觉上分开。
        //
        //   ★ 判据（两条都算）：
        //     ① `visibility === 'private'` —— 语法事实
        //     ② `internal === true` —— 接口/实现合并后挂上来的实现细节
        //
        //   ★ web 插件不 import 内核实现，用这两层最稳的判据。
        helper: m.visibility === 'private' || m.internal === true ? true : undefined,
      };
    });

    // ── ★★★ v32：**类级项**（UML 类图的入口）★★★
    //
    //   ★ 为什么必须有它：
    //     UML 的**类关系**（继承 / 实现 / 组合 / 聚合）
    //     描述的是**类与类之间**的静态结构 ——
    //     它只有以**类**为中心时才画得出来。
    //
    //     ★ 之前树里**只有方法项**（`<unitId>#<method>`）——
    //       用户点任何东西都是「方法级」中心，
    //       类关系边**永远画不出来** ❌
    //
    //   ★ 这个项的 id 就是 `unitId`（**不带 `#`**）——
    //     内核按 id 里有没有 `#` 判断走哪套 BFS，
    //     不带 → 类级 ✅
    const classItem: TreeItem = {
      id: u.id,
      kind: 'unit' as const,
      label: displayName(u),
      // ★ 副标题 —— 明确告诉用户点它会看到什么
      sub: '类视图 —— 继承 / 实现 / 组合 / 聚合',
      layer: u.role.layer,
      role: u.role,
      category,
      unitId: u.id,
    };

    groups.push({
      id: `unit:${u.id}`,
      label: displayName(u),
      // ★ 组副标题 —— 「6 个方法」/ 文件路径
      sub: methods.length ? `${methods.length} 个方法` : u.file,
      // ★★★ v32：**类项排第一** —— 它是这一组的「本体」，
      //   方法是它的细节。UML 类图就是从类出发的。
      items: [classItem, ...methodItems],
      children: [],
      by: 'unit',
    });
  }
  // ★ 按类名排序 —— 顺序稳定才好找
  groups.sort((a, b) => a.label.localeCompare(b.label));

  return groups;
}

/**
 * ★ 方法签名 —— `list(RoleQuery): List<RoleVO>`。
 *
 * ★ 没有参数时省略括号里的内容 —— `init()`。
 */
function signatureOf(m: { name: string; params?: { name: string; type: string }[]; returns?: string }): string {
  const params = (m.params ?? []).map((p) => p.type || p.name).join(', ');
  const ret = m.returns ? `: ${m.returns}` : '';
  return `${m.name}(${params})${ret}`;
}

/**
 * ═══════════════════════════════════════════════════════════════════════
 * ★★★ v21：**访问器方法**（getter / setter）识别
 * ═══════════════════════════════════════════════════════════════════════
 *
 * ★ 用户原话：
 *   「数据体中……其中还会显示一些 setter 和 getter 方法，这里去掉」
 *
 * ★ 为什么数据体的 getter/setter 是噪声：
 *
 *   `AgentChatRequest` 有 3 个字段，扫描出 6 个方法：
 *     getConversationId / setConversationId
 *     getMessage        / setMessage
 *     getModelConfigId  / setModelConfigId
 *
 *   ★ 这 6 个方法**没有信息量** ——
 *     它们就是那 3 个字段的读写包装（Lombok `@Data` 自动生成的）。
 *
 *   ★ 而**字段**本身才是信息 ——
 *     `conversationId: String` / `message: String (必填)` / `modelConfigId: Long`
 *     字段名 + 类型 + 是否必填，比 6 个 getter/setter 有用得多。
 *
 * ★ 实测规模（demo-workspace）：
 *   数据体单元 269 个，方法 3947 个 —— 其中绝大多数是 getter/setter。
 *   按名字统计：`getSymbol` 74 次、`setSymbol` 74 次、
 *                `getName` 71 次、`setName` 71 次……
 *
 * ★ 判据 —— **名字**匹配 JavaBean 规范：
 *   · `getXxx`  —— 无参 + 返回值非 void
 *   · `setXxx`  —— 恰好 1 个参数 + 返回 void
 *   · `isXxx`  —— 无参 + 返回 boolean
 *
 *   ★ 为什么要**加上签名约束**，不能只看名字：
 *     `getDataSource()`（真·查询方法）也长得像 getter，
 *     但它有业务含义 —— 拿掉会丢信息。
 *     ★ 靠「无参 + 返回值类型」把它和真正的 getter 区分开。
 *
 * ★ 与内核的同名函数保持一致 ——
 *   `kernel/views/relations/common.ts` 里有一份**完全相同**的拷贝。
 *   （web 插件不 import 内核的实现 —— 复制一份而不是跨包依赖，
 *     理由同 `displayName` / `methodRefOf`。）
 */
function isAccessorMethod(m: {
  name: string;
  params?: { name: string; type: string }[];
  returns?: string;
}): boolean {
  const name = m.name;
  const params = m.params ?? [];
  const ret = m.returns ?? '';

  // ★ getter —— `getXxx()` 无参，返回值不是 void
  if (/^get[A-Z_]/.test(name)) {
    return params.length === 0 && ret !== '' && ret !== 'void';
  }
  // ★ setter —— `setXxx(...)` 恰好一个参数，返回 void
  if (/^set[A-Z_]/.test(name)) {
    return params.length === 1 && ret === 'void';
  }
  // ★ boolean getter —— `isXxx()` 无参，返回 boolean
  //
  // ★ 注意 **Boolean（装箱）也要算** ——
  //   Java 的 `boolean isDefault` 字段，Lombok 生成的是
  //   `Boolean isIsDefault()`（返回装箱类型），
  //   只认小写 `boolean` 会漏掉它。
  if (/^is[A-Z_]/.test(name)) {
    return params.length === 0 && (ret === 'boolean' || ret === 'Boolean');
  }
  return false;
}

/**
 * ★ 数据体按**归属者**分组 —— 「谁用了我」。
 *
 *   归属者 = 引用了这个数据体的单元。
 *   没有归属者的 → 归到「未被引用」组。
 *
 *   ★ 这比按包分组更有用：
 *     「AgentConversationPO 被哪些东西用了」直接就是答案。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v17：组标题带「引用」后缀 + 同名归属者不撞组
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 标题带「引用」后缀
 *
 *     `RoleService`  →  `RoleService 引用`
 *
 *     ★ 为什么：
 *       这一组里装的是「**RoleService 引用的数据体**」——
 *       但标题只写 `RoleService`，用户会以为
 *       「RoleService 是个数据体」——
 *       尤其它和功能层分类里的 `RoleService` 组**长得一模一样**。
 *
 *     ★ 副标题带上归属者的**层** —— `基础层` / `功能层` / `入口层`。
 *       这样「这组是 Mapper 引用的数据体」一眼可见。
 *
 *   ② 同名归属者不撞组
 *
 *     `backendA:UserService` 和 `backendB:UserService`
 *     都显示成 `UserService` —— 旧实现按显示名分组，
 *     两个工程的数据体会**合并成一组** ❌
 *
 *     ★ 现在按 **owner unitId** 分组（显示名只用于展示）。
 */
function groupByOwner(
  units: CodeUnit[],
  ownersOf: Map<string, string[]>,
  unitById: Map<string, CodeUnit>,
  poToTable: Map<string, string>,
): TreeGroup[] {
  const groups = new Map<string, TreeGroup>();
  const order: string[] = [];

  /**
   * ★ 层的中文名 —— 副标题用它说明「这组是哪个层的归属者引用的」。
   */
  const layerLabelOf = (u: CodeUnit): string => {
    if (u.role.layer === 'entry') return '入口层';
    if (u.role.layer === 'function') return '功能层';
    if (u.role.layer === 'foundation') return '基础层';
    if (u.role.category === 'support') return '支撑层';
    // ★★★ v25：未分类 —— 明确标注，不含糊
    if (u.role.category === 'unclassified') return '未分类';
    return '数据体';
  };

  for (const u of units) {
    const owners = ownersOf.get(u.id) ?? [];
    // ★ 归属者取第一个（功能层优先 —— 入口层太粗，基础层太细）
    const owner =
      owners.find((o) => unitById.get(o)?.role.layer === 'function') ??
      owners.find((o) => unitById.get(o)?.role.layer === 'entry') ??
      owners[0];

    const ownerUnit = owner ? unitById.get(owner) : undefined;

    // ★★★ v17：分组 key 用 **owner unitId** —— 不是显示名 ★★★
    //   同名归属者（不同工程的 `UserService`）必须分成两组。
    const key = ownerUnit ? ownerUnit.id : '__unreferenced__';

    let g = groups.get(key);
    if (!g) {
      g = {
        id: ownerUnit ? `owner:${ownerUnit.id}` : 'owner:__unreferenced__',
        // ★ 标题带「引用」后缀 —— 别让用户误以为归属者自己是数据体
        label: ownerUnit ? `${displayName(ownerUnit)} 引用` : '未被引用',
        // ★ 副标题说明归属者的层
        sub: ownerUnit ? layerLabelOf(ownerUnit) : undefined,
        items: [],
        children: [],
        by: 'owner',
      };
      groups.set(key, g);
      order.push(key);
    }

    const table = poToTable.get(u.id);
    g.items.push({
      id: u.id,
      kind: 'unit',
      label: displayName(u),
      sub: u.file,
      role: u.role,
      category: 'data',
      mapsToTable: table,
    });

    // ══════════════════════════════════════════════════════════
    // ★★★ v12：数据体的**方法项**
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（用户反馈）：
    //     「存在某些功能层的比如 AgentModelRuntime 和基础层的 Mapper 等，
    //       只显示对应的关联代码文件，没有显示关联的方法」
    //
    //     数据体分类走的是 `groupByOwner`（按归属者分组）——
    //     原来只塞「单元项」，**方法一个都没有**。
    //     `AgentModelRuntime`（Lombok @Data 的 POJO，有 18 个 getter/setter）
    //     在树上就只是一个光秃秃的文件名。
    //
    //   ★ 解法：
    //     把方法项**追加在它所属单元的后面** ——
    //     和功能层 / 基础层的 `groupByUnit` 口径一致，
    //     所以「双击画布方法 → 树里定位」在数据体上也对得上。
    //
    //   ★ 为什么不用 groupByUnit 那种「一个类一组」：
    //     数据体的分组语义是「**谁用了我**」（按归属者）——
    //     换成按类分组会破坏这个语义
    //     （`AgentConversationService` 组里塞满了各种 PO，
    //      每个 PO 自己再开一组，层级就深了）。
    //
    //   ★★★ v21：**getter / setter 不进树** ★★★
    //
    //     数据体的 getter/setter 就是字段的读写包装，
    //     一个都没有信息量 —— 而字段本身才是信息。
    //     所以这里**只留有业务含义的方法**。
    for (const m of u.methods ?? []) {
      // ★★★ v21：访问器方法（getter/setter）—— **跳过** ★★★
      if (isAccessorMethod(m)) continue;

      const sig = signatureOf(m);
      g.items.push({
        // ★★★ v17：方法 id 用可读形式（与关联视图一致）
        id: `${u.id}#${m.name}`,
        kind: 'method',
        label: `${m.name}()`,
        sub: sig,
        signature: sig,
        returns: m.returns,
        role: u.role,
        category: 'data',
        unitId: u.id,
      });
    }
  }

  for (const k of order) {
    // ★ 排序：单元在前、同类方法按源文件顺序跟随
    groups.get(k)!.items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'unit' ? -1 : 1;
      if (a.kind === 'method' && b.kind === 'method') {
        return a.label.localeCompare(b.label);
      }
      return a.label.localeCompare(b.label);
    });
  }

  return order.map((k) => groups.get(k)!);
}

/* ═══════════════════════════════════════════════════════════════════════
 * ★★★ v22：**按包分组的逻辑整体删除**
 *
 *   ★ 为什么删：
 *     groupByPackage 原本服务**基础层**和**支撑层**，
 *     但 v11（基础层）和 v22（支撑层）先后把这两层都改成了
 *     「一个类一组，组内列方法」（groupByUnit）——
 *     于是这个函数（及其辅助函数）彻底没人用了。
 * *
 *   ★ 一并删掉的辅助函数（同样只服务于按包分组）：
 *     · packageSegments    —— 从文件路径抽包路径段
 *     · packageSegmentsOf  —— 单元 → 包路径段（FQN 优先）
 *     · stripDomainPrefix  —— 剥反向域名（com/attribution）
 *     · commonPackageRoot  —— 找所有单元共有的前缀
 * *
 *   ★ 如果以后某个层要恢复按包分组，从 git 历史里取回这一段即可。
 * ═══════════════════════════════════════════════════════════════════════ */

/**
 * ★ 单元显示名 —— 与内核 displayName 保持一致。
 */

export function displayName(unit: CodeUnit): string {
  if (unit.stack !== 'python') {
    return unit.fqn.split('.').pop() ?? unit.fqn;
  }
  const parts = unit.file.split('/').filter(Boolean);
  const file = parts[parts.length - 1] ?? unit.file;
  const name = file.replace(/\.py$/, '');
  const parent = parts.length >= 2 ? parts[parts.length - 2] : undefined;
  if (!parent || parent === '__init__' || parent === 'src') return name;
  return `${parent}/${name}`;
}
