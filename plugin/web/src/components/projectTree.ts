import type { CodeUnit, Entry, Role } from '../api/types';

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
 * ★ 五大分类。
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
 */
export type TreeCategory = 'entry' | 'function' | 'foundation' | 'data' | 'support';

/** 分类的显示名与顺序。 */
export const CATEGORY_META: {
  category: TreeCategory;
  label: string;
  hint: string;
  icon: string;
}[] = [
  {
    category: 'entry',
    label: '入口',
    hint: '对外暴露的抓手 —— 接口 / 路由 / CLI',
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
    category: 'data',
    label: '数据体',
    hint: '层间流动的载体 —— DTO / VO / PO + 对应的表',
    icon: '◇',
  },
  {
    category: 'support',
    label: '支撑层',
    hint: '横切支撑 —— 工具类 / 配置 / 公共组件',
    icon: '⬚',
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
  /** ★ 归属类型 —— 决定用哪种分组策略 */
  by: 'path' | 'package' | 'owner' | 'file' | 'unit';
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
  //   ★ 入口层单元不进树 —— 入口这一类展示的是「Entry」（对外的抓手），
  //     而不是「谁实现的它」。两者在「入口」分类下会重复。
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
  //   ★★★ 关键：判据必须用 `!u.role.layer`，**不能只看 category** ★★★
  //
  //   原因：基础层的 `category` 也是 `'support'`！
  //
  //     foundationRole() {
  //       return { category: 'support', layer: 'foundation', foundationKind: kind };
  //     }
  //
  //   ★ 只看 category 会把 142 个 Mapper 一起拉进支撑层 ❌
  //     `role.layer === undefined` 才是「真横切」——
  //     既不在三个链路层里，也不是数据体。
  const supportUnits = units.filter(
    (u) => u.role.category === 'support' && !u.role.layer && !isMergedImpl(u),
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
  // ① 入口 —— 按**承载文件**分组
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 一个 Controller / router 文件 = 一组相关接口。
  //     分组依据是 `Entry.ownerUnitId` —— 承载这个接口的代码单元。
  //
  //   ★ 项上带 `handler` —— 接口对应的方法名。
  //     光看 `GET /api/roles` 不知道是 `all()` 还是 `list()`。
  const entryItems: TreeItem[] = entries.map((e) => ({
    id: `entry:${e.id}`,
    kind: 'entry',
    label: e.label,
    sub: e.path,
    layer: 'entry',
    category: 'entry',
    handler: e.handler,
    // ★ v11：带上承载单元 —— 双击画布方法行时要靠它反查入口项
    ownerUnitId: e.ownerUnitId,
  }));

  const entryGroups = groupByOwnerUnit(entryItems, entries, unitById);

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
  //   ★ 支撑层保持按包分组 —— 工具类的方法是实现细节，
  //     列出来只是噪声（`TopN.query()` 这种对用户没有信息量）。
  const functionGroups = groupByUnit(functionUnits);
  const foundationGroups = groupByUnit(foundationUnits, 'foundation');

  // ══════════════════════════════════════════════════════════
  // ★ v10：支撑层 —— 按包分组（横切组件天然成包）
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 按包而不是按单元：
  //     `com.x.common.util` 下 10 个 Converter / Util 是一类东西，
  //     按单元分组会变成 10 个只含 1 项的组，没法看。
  //
  //   ★ 但 groupByPackage 会把 category 写成 'function'/'foundation' ——
  //     所以这里用**专用版**，强制 category='support'。
  const supportGroups = groupByPackage(supportUnits, 'support');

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

  return {
    projectId,
    categories: [
      {
        category: 'entry',
        label: '入口',
        hint: CATEGORY_META[0]!.hint,
        icon: CATEGORY_META[0]!.icon,
        groups: entryGroups,
        count: entryItems.length,
        tables: [],
      },
      {
        category: 'function',
        label: '功能',
        hint: CATEGORY_META[1]!.hint,
        icon: CATEGORY_META[1]!.icon,
        groups: functionGroups,
        count: functionUnits.length,
        tables: [],
      },
      {
        category: 'foundation',
        label: '基础设施',
        hint: CATEGORY_META[2]!.hint,
        icon: CATEGORY_META[2]!.icon,
        groups: foundationGroups,
        count: foundationUnits.length,
        tables: [],
      },
      {
        category: 'data',
        label: '数据体',
        hint: CATEGORY_META[3]!.hint,
        icon: CATEGORY_META[3]!.icon,
        groups: dataGroups,
        count: dataUnits.length + tableItems.length,
        tables: tableItems,
      },
      // ★ v10：支撑层 —— 第 5 个分类
      {
        category: 'support',
        label: '支撑层',
        hint: CATEGORY_META[4]!.hint,
        icon: CATEGORY_META[4]!.icon,
        groups: supportGroups,
        count: supportUnits.length,
        tables: [],
      },
    ],
  };
}

// ══════════════════════════════════════════════════════════
// 分组策略
// ══════════════════════════════════════════════════════════

/**
 * ★★★ 入口按**承载文件**分组 —— 一个 Controller / router 文件一组。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么按文件而不是按路径
 * ══════════════════════════════════════════════════════════════
 *
 *   按路径分组的两个硬伤：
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
 * ══════════════════════════════════════════════════════════════
 * 分组名怎么取
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 用 `displayName(unit)`：
 *     Java  → `RoleController`（fqn 末段）
 *     Python→ `router/config`（父目录 + 文件名，避开裸文件名）
 *
 *   ★ 组 id 用 **`owner:<unitId>`** 而不是显示名 ——
 *     因为显示名可能撞名（`quant/api/router/config.py` 和
 *     `materialize/api/router/config.py` 都显示成 `router/config`），
 *     但 unitId 永远唯一。
 */
function groupByOwnerUnit(
  items: TreeItem[],
  entries: Entry[],
  unitById: Map<string, CodeUnit>,
): TreeGroup[] {
  const groups = new Map<string, TreeGroup>();
  const order: string[] = [];

  // ★ entry.id → entry —— 用来取 ownerUnitId / handler
  const entryByItemId = new Map(entries.map((e) => [`entry:${e.id}`, e]));

  for (const item of items) {
    const entry = entryByItemId.get(item.id);
    const ownerId = entry?.ownerUnitId;

    // ★ 找不到承载单元 —— 兜底到「其它入口」组。
    //   宁可放一起，也不要臆造一个分组维度。
    const owner = ownerId ? unitById.get(ownerId) : undefined;
    const key = owner ? owner.id : '__other__';

    let g = groups.get(key);
    if (!g) {
      g = {
        id: owner ? `owner:${owner.id}` : 'owner:__other__',
        label: owner ? displayName(owner) : '其它入口',
        items: [],
        children: [],
        by: 'file',
      };
      groups.set(key, g);
      order.push(key);
    }
    g.items.push(item);
  }

  // ★ 组内排序 —— 按路径排，稳定的顺序才好找。
  //   ★ 二级键用 handler —— 同一路径下 `GET`/`POST` 挨着，
  //     顺序和代码里的方法顺序一致时更好读。
  for (const k of order) {
    groups.get(k)!.items.sort((a, b) => {
      const pa = a.sub ?? a.label;
      const pb = b.sub ?? b.label;
      const byPath = pa.localeCompare(pb);
      if (byPath !== 0) return byPath;
      return (a.handler ?? '').localeCompare(b.handler ?? '');
    });
  }

  return order.map((k) => groups.get(k)!);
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
      };
    });

    groups.push({
      id: `unit:${u.id}`,
      label: displayName(u),
      // ★ 组副标题 —— 「6 个方法」/ 文件路径
      sub: methods.length ? `${methods.length} 个方法` : u.file,
      items: methodItems,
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
 * ★ 按包路径分组 —— 相对「包根」分组。
 *
 *   `com/x/pool/service/PoolService.java` → `pool`
 *
 *   为什么按包：包就是**模块边界** —— 同包的单元属于同一块业务。
 *
 * ★★ 为什么要先算「包根」：
 *   所有单元共有的前缀（`com/attribution`）对分组没有区分度 ——
 *   跳掉它，每个组才只剩下真正有区分度的那几段。
 */
function groupByPackage(
  units: CodeUnit[],
  /**
   * ★ v10：强制指定分类。
   *
   * ★ 为什么要参数化：
   *   原来这个函数只服务基础层，category 是写死的
   *   `u.role.layer === 'foundation' ? 'foundation' : 'function'`。
   *
   *   现在支撑层也用它（按包分组）——
   *   但支撑层的 `role.layer` 是 `undefined`，
   *   会被那个三元表达式落到 `'function'` ❌
   *   → 支撑层的项会显示成「功能」分类，树的图标/颜色就错了。
   */
  category?: TreeCategory,
): TreeGroup[] {
  const groups = new Map<string, TreeGroup>();
  const order: string[] = [];

  // ── 包根 ──
  //   ★ 优先用 FQN —— Java 包名的权威来源。
  //   文件路径只是「物理位置」，MyBatis 的 XML
  //   （`resources/mapper/pool/XxxMapper.xml`）和 Java 类
  //   （`java/com/attribution/analysis/mapper/XxxMapper.java`）
  //   根本不在一个目录布局里 —— 只有 FQN 能把它们归到同一组。
  const allSegs = units.map((u) => packageSegmentsOf(u));
  const root = commonPackageRoot(allSegs);
  const rootLen = root.length;
  for (let i = 0; i < units.length; i++) {
    const u = units[i]!;
    const segs = allSegs[i]!;
    // ★ 去掉共有前缀
    const rel = segs.slice(rootLen);
    // ★ 相对路径的前 2 段作为组 —— 再深就没有区分度了
    const key = rel.slice(0, 2).join('/') || '(根)';
    let g = groups.get(key);
    if (!g) {
      g = { id: `pkg:${key}`, label: key, items: [], children: [], by: 'package' };
      groups.set(key, g);
      order.push(key);
    }
    g.items.push({
      id: u.id,
      kind: 'unit',
      label: displayName(u),
      sub: u.file,
      layer: u.role.layer,
      role: u.role,
      // ★ v10：分类由调用方指定（支撑层要显式传 'support'）
      category:
        category ??
        (u.role.layer === 'foundation' ? 'foundation' : 'function'),
    });

    // ══════════════════════════════════════════════════════════
    // ★★★ v11：基础层单元的**方法项** —— 紧跟在它后面
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（用户反馈）：
    //     「基础层的 Mapper 等，只显示对应的关联代码文件，
    //       没有显示关联的方法」
    //
    //     基础层走的是 `groupByPackage`（按包分组）——
    //     组里只有「单元项」，**方法一个都没有**。
    //
    //   ★ 解法：
    //     把方法项**追加在它所属单元的后面** ——
    //     同一个组里，`AgentConversationMapper` 后面跟着
    //     `selectList()` / `selectById()` / `updateById()` …
    //
    //   ★ 为什么追加而不是另开分组：
    //     基础层的分组语义是「包 = 一类资源」——
    //     打散到「按类分组」会破坏这个语义
    //     （`com.x.mapper` 一组 40 个 Mapper 挤在一起没法看）。
    //
  //   ★ 方法 id 用 `<unitId>#<methodName>` ——
  //     和画布上双击方法行传出来的 id 一致，
  //     所以「双击画布方法 → 树里定位到那个方法」能对上。
  }

  return order.map((k) => groups.get(k)!);
}

/**
 * ★ 数据体按**归属者**分组 —— 「谁用了我」。
 *
 *   归属者 = 引用了这个数据体的单元。
 *   没有归属者的 → 归到「未被引用」组。
 *
 *   ★ 这比按包分组更有用：
 *     「AgentConversationPO 被哪些东西用了」直接就是答案。
 */
function groupByOwner(
  units: CodeUnit[],
  ownersOf: Map<string, string[]>,
  unitById: Map<string, CodeUnit>,
  poToTable: Map<string, string>,
): TreeGroup[] {
  const groups = new Map<string, TreeGroup>();
  const order: string[] = [];

  for (const u of units) {
    const owners = ownersOf.get(u.id) ?? [];
    // ★ 归属者取第一个（功能层优先 —— 入口层太粗，基础层太细）
    const owner =
      owners.find((o) => unitById.get(o)?.role.layer === 'function') ??
      owners.find((o) => unitById.get(o)?.role.layer === 'entry') ??
      owners[0];

    const ownerUnit = owner ? unitById.get(owner) : undefined;
    const key = ownerUnit ? displayName(ownerUnit) : '未被引用';

    let g = groups.get(key);
    if (!g) {
      g = { id: `owner:${key}`, label: key, items: [], children: [], by: 'owner' };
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
    for (const m of u.methods ?? []) {
      const sig = signatureOf(m);
      g.items.push({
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

/**
 * ★ 从文件路径抽**包路径段**。
 *
 *   `attribution-agent/src/main/java/com/attribution/agent/service/AgentService.java`
 *   → `agent/service`
 *
 * ★★ 为什么要这么剥：
 *   原始路径有三层前缀，每层都需要单独处理：
 *
 *     ① 模块目录   `attribution-agent`  —— Maven module，工程的物理划分
 *     ② 源码根     `src/main/java`      —— 语言约定
 *     ③ 反向域名   `com/attribution`    —— 公司/组织约定
 *
 *   三层全剥掉，剩下的 `agent/service` 才是**业务域**。
 *   前缀留着的话分组标签会变成 `attribution-agent/com/attribution` ——
 *   每个组长得一样，等于没分组。
 *
 * ★ 剥法：
 *   · 源码根 —— 按已知模式精确匹配
 *   · 模块目录 —— 剥掉源码根后剩下的第一段（如果后面还有 ≥2 段）
 *   · 反向域名 —— 剥掉后如果头两段是 `xx/yy` 且 `xx` 段数 ≤2（像 com/org/net/io），
 *     就是域名，一并剥掉
 */
function packageSegments(file: string): string[] {
  const segs = file.replace(/\\/g, '/').split('/');
  // ★ 去掉文件名
  segs.pop();

  // ── 剥源码根 ──
  const ROOTS = [
    'src/main/java',
    'src/main/kotlin',
    'src/main/resources',
    'src/test/java',
    'src/test/kotlin',
    'src',
    'app',
    'lib',
    'packages',
  ];
  for (const root of ROOTS) {
    const parts = root.split('/');
    const idx = segs.findIndex((_s, i) => {
      if (i + parts.length > segs.length) return false;
      return parts.every((r, j) => segs[i + j] === r);
    });
    if (idx >= 0) {
      segs.splice(idx, parts.length);
      break;
    }
  }

  // ── MyBatis XML 的特殊布局 ──
  //   `src/main/resources/mapper/pool/PoolMemberMapper.xml`
  //   它**镜像** Java 包（`com/attribution/analysis/mapper`），
  //   但路径上是 `mapper/pool` —— 直接用会分错组。
  //   判据：路径里出现 `mapper` 且文件是 .xml → 认为是 MyBatis 映射文件。
  const isMyBatisXml = /\.xml$/i.test(file) && segs.includes('mapper');

  // ── 剥模块目录 ──
  //   剥完源码根后第一段常是模块名（`attribution-agent`）。
  //   只有当后面还剩 ≥2 段时才剥 —— 否则它就是唯一的域。
  if (segs.length >= 3) {
    segs.shift();
  }

  // ── 剥反向域名 ──
  //   `com/attribution/...` → 去掉 `com/attribution`
  //   判据：第 1 段是常见的顶级域前缀（com/org/net/io/cn/co/me），
  //        第 2 段长度 ≤ 20（不像业务包名那么长）。
  const stripped = isMyBatisXml ? segs : stripDomainPrefix(segs);
  segs.length = 0;
  segs.push(...stripped);

  // ★ 去掉最后的「技术栈层」段（java / kotlin / python / ts）
  const last = segs[segs.length - 1];
  if (last && ['java', 'kotlin', 'py', 'ts', 'js', 'tsx', 'jsx', 'go'].includes(last)) {
    segs.pop();
  }

  return segs.filter(Boolean);
}

/**
 * ★★★ 一个单元的包路径段 —— **优先用 FQN**。
 *
 *   Java：`com.attribution.analysis.mapper.PoolMemberMapper`
 *        → 剥掉类名 → `com/attribution/analysis/mapper`
 *
 *   ★ 为什么 FQN 优先：
 *     MyBatis 的 XML 映射文件和 Java 类**不在同一个目录布局**：
 *       Java: `java/com/attribution/analysis/mapper/PoolMemberMapper.java`
 *       XML : `resources/mapper/pool/PoolMemberMapper.xml`
 *     但它们是同一个东西 —— 只有 FQN 能把它们归到同一组。
 *
 *   非 Java（Python / 前端）—— FQN 不可靠，退回文件路径。
 */
function packageSegmentsOf(unit: CodeUnit): string[] {
  // ★ Java / Kotlin —— FQN 是权威
  if (unit.stack === 'java' || unit.stack === 'kotlin') {
    const parts = unit.fqn.split('.').filter(Boolean);
    // ★ 去掉最后一段（类名），剩下的是包
    parts.pop();
    if (parts.length) {
      // ★ 剥反向域名（com/attribution）
      const stripped = stripDomainPrefix(parts);
      if (stripped.length) return stripped;
    }
  }
  return packageSegments(unit.file);
}
/**
 * ★ 剥反向域名前缀 —— `com/attribution` → 空（后面接业务域）。
 *
 *   判据：第 1 段是顶级域前缀，第 2 段长度 ≤ 20。
 */
function stripDomainPrefix(parts: string[]): string[] {
  const DOMAIN_PREFIXES = ['com', 'org', 'net', 'io', 'cn', 'co', 'me', 'edu', 'gov'];
  const first = parts[0];
  const second = parts[1];
  if (
    first &&
    second &&
    DOMAIN_PREFIXES.includes(first.toLowerCase()) &&
    second.length <= 20 &&
    parts.length >= 3
  ) {
    return parts.slice(2);
  }
  return parts;
}

/**
 * ★★★ 找工程的「包根」—— 所有单元共有的那几段。
 *
 *   比如所有文件都在 `com/attribution/...` 下，
 *   那 `com/attribution` 就是根 —— 分组时应该跳过它，
 *   否则每个组的标签都长一个样：
 *     `attribution-stock/com/attribution`
 *     `attribution-auth/com/attribution`
 *   跳掉之后变成：
 *     `stock`
 *     `auth`
 *
 * ★ 只跳**所有单元都共有**的前缀 ——
 *   一旦某个段有人不在，就停在那儿（那才是真正的分界）。
 */
function commonPackageRoot(allSegments: string[][]): string[] {
  if (!allSegments.length) return [];
  const root: string[] = [];
  const first = allSegments[0]!;
  for (let i = 0; i < first.length; i++) {
    const seg = first[i]!;
    // ★ 所有人都要有这一段，且都一样
    if (!allSegments.every((s) => s[i] === seg)) break;
    root.push(seg);
  }
  // ★ 至少留一段 —— 全剥光了就等于没分组
  return root.length ? root : [];
}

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
