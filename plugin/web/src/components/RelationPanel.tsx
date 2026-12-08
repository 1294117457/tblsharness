import { useEffect, useMemo, useState } from 'react';
import type React from 'react';
import type { RelationDensity, RelationNode, RelationView } from '../api/types';
import { api } from '../api/client';
import { RelationCanvas, type CanvasDirection, type CanvasMount } from './RelationCanvas';

/**
 * ★★★ v10/v17：节点的画布层身份 —— 数据体层 vs 支撑层要分开。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要这个函数
 * ══════════════════════════════════════════════════════════════
 *
 *   支撑层单元的 `role.layer` 是 `undefined`（它不属于三个链路层），
 *   但 `role.category` 是 `'support'`。
 *
 *   旧写法 `n.layer ?? (n.kind === 'table' ? 'table' : 'data')` 会把
 *   支撑层也归成 `'data'` → 画布上工具和数据体视觉上分不开。
 *
 * ★ v17：基础层的 category 改成了 'component' ——
 *   所以「支撑层」现在可以单靠 category 判定，不用再排除基础层。
 *
 * ★ 三种情况：
 *   ① 有 layer                → 三个链路层之一（entry/function/foundation）
 *   ② category='data'        → 'data'
 *   ③ category='support'      → 'support'（横切：工具 / 配置）
 *   ④ 表节点                  → 'table'
 *
 * ★★★ v28：补上 **未分类** ★★★
 *
 *   `category='unclassified'` 的单元**不能**塞进 'data' ——
 *   那是「规则判不出层归属」的东西，和「PO/VO/DTO」完全是两回事。
 *   混在一起会让人以为「它是数据体」，其实它只是「我们还不知道它是什么」。
 */
function canvasLayerOf(n: RelationNode): string {
  if (n.layer) return n.layer;
  if (n.kind === 'table') return 'table';
  if (n.role?.category === 'support') return 'support';
  if (n.role?.category === 'unclassified') return 'unclassified';
  return 'data';
}

/**
 * ★★★ v12：从方法签名里抽出**参数部分**。
 *
 *   `chat(AgentChatRequest, String): void` → `AgentChatRequest, String`
 *
 *   ★ 为什么单独抽：
 *     画布上 `name` 已经单独渲染了（`chat`），
 *     再显示整串签名就重复 —— 只补上「参数」这一段。
 *
 *   ★ 这一段正是用户要的关键信息：
 *     「入口层的方法 create(DTO) 里的 DTO 到底是哪个类」。
 */
function paramsOf(signature?: string): string | undefined {
  if (!signature) return undefined;
  const open = signature.indexOf('(');
  if (open < 0) return undefined;
  const close = signature.lastIndexOf(')');
  if (close < open) return undefined;
  const inner = signature.slice(open + 1, close).trim();
  // ★ 空参数列表（`()void`）→ 不显示
  return inner || undefined;
}

/**
 * ★★★ v31：**类框里的方法列表** —— 「同一个方法只显示一遍」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 问题（真实案例 · KlineService#list）
 * ══════════════════════════════════════════════════════════════
 *
 *   画布上的类框里，`list` 出现了**两次**：
 *
 *     ┌────────────────────────────┐
 *     │ KlineService                │
 *     │ ● list()      ← method 槽位 │
 *     │   ...                       │
 *     │   list()      ← ❌ 又来了    │
 *     └────────────────────────────┘
 *
 *   ★ 根因（内核侧）：
 *     `list` 内部裸调用了 `loadRatioMap` / `applyQfq` / `queryStockName`
 *     → 这三个方法**也在链路上** → 各自成为一个方法节点；
 *     合并成类框时，`list` 从**别的节点的 siblings** 里漏了进来。
 *
 *   ★ 这里做**前端兜底**：
 *     内核已修（`mergeClasses.ts` 预占位中心方法名、
 *     `methodView.ts` 排除同类链路上方法），
 *     但前端**不依赖内核版本** ——
 *     老 facts / 老内核产出的数据也能正确显示。
 *
 * ★ 参数
 *   · `showHelper` —— 辅助方法开关（关掉 = 辅助方法完全不出现）
 */
export function methodsOf(
  n: RelationNode,
  showHelper = true,
): {
  id: string;
  name: string;
  active: boolean;
  signature?: string;
  params?: string;
  order?: number;
  helper?: boolean;
  onChain?: boolean;
  selfRefTarget?: boolean;
}[] {
  // ★★★ v31：**被框内箭头指向的方法名** ——
  //   `selfRefs` 记的是「谁调了谁」（`{from, to}`），
  //   这里把**终点**（`to`）收集起来，给对应的方法行打标记。
  const selfRefTargets = new Set<string>((n.selfRefs ?? []).map((r) => r.to));

  const active = n.method
    ? [
        {
          id: n.method.id,
          name: n.method.name,
          active: true,
          signature: n.method.signature,
          // ★★★ v12：参数摘要内联显示
          params: paramsOf(n.method.signature),
          // ★ v8：源文件里的位置 —— 高亮方法放回原位
          order: n.method.order,
          // ★★★ v26：辅助方法标记
          helper: n.method.helper,
          // ★★★ v31：中心方法自己被指向（自调用）时也标记
          selfRefTarget: selfRefTargets.has(n.method.name),
        },
      ]
    : [];

  const siblings = (n.siblings ?? [])
    // ★★★ v31：**同名去重** —— 同一个方法不显示两遍
    //
    //   ★ 中心方法已经在 `method` 槽位里了，
    //     siblings 里再出现同名方法就是重复 ❌
    .filter((s) => s.name !== n.method?.name)
    // ★★★ v29：辅助方法开关 —— 关掉 = 辅助方法完全不出现
    .filter((s) => showHelper || !s.helper)
    .map((s) => ({
      id: s.id,
      name: s.name,
      active: false,
      signature: s.signature,
      // ★★★ v12：参数摘要内联显示
      params: paramsOf(s.signature),
      // ★ v8：源文件里的位置
      order: s.order,
      // ★★★ v26：辅助方法标记 —— UI 据此淡显
      helper: s.helper,
      // ★★★ v30：**链路上出现过的方法** —— 次级高亮
      //
      //   ★ 内核合并类框时打的标记 ——
      //     合并前它是「方法节点」，合并后是「类框里的一个槽位」。
      onChain: s.onChain,
      // ★★★ v31：**被框内箭头指向** —— 「中心方法直接调了它」
      selfRefTarget: selfRefTargets.has(s.name),
    }));

  return [...active, ...siblings];
}

/**
 * ★★★ 关联面板 —— 「选中任意一个点，看它连着什么」。
 *
 * ══════════════════════════════════════════════════════════════
 * 核心能力
 * ══════════════════════════════════════════════════════════════
 *
 *   选中什么都能看：
 *     · 一个入口   → 它的功能层 → 功能层的基础层 → 层间流动的数据体
 *     · 一个功能层 → 它的入口层 + 它的基础层 + 相关数据体
 *     · 一个基础层 → 它的功能层 → 功能层的入口层 + 相关的表
 *     · 一个数据体 → 用到它的入口 / 功能 / 基础层的整条链路
 *
 * ══════════════════════════════════════════════════════════════
 * 两种呈现
 * ══════════════════════════════════════════════════════════════
 *
 *   画布  —— 网状关系，可缩放，可换方向（横向 / 纵向）
 *   分组  —— 按层摊开成列表，方便精读
 *
 *   两者用同一份数据 —— 切换不重新请求。
 */

/** 呈现方式。 */
type PanelMode = 'canvas' | 'groups';

/**
 * ★★★ v12：信息密度的三档。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么是「密度」而不是「跳数」
 * ══════════════════════════════════════════════════════════════
 *
 *   主干三层（入口 → 功能 → 基础）现在是**无条件全展开**的，
 *   所以「1 跳 / 2 跳 / 3 跳」这个隐喻已经名不副实 ——
 *   用户看主干永远全量，跳数实际只控制外围邻居。
 *
 *   密度改按**信息类别**门控，节点和线成对出现/消失：
 *
 *     精简 —— 只画主干三层 + 方法签名（`create(AgentChatRequest)`）
 *             数据体和支撑层**整体不出现**
 *     标准 —— 再加上数据体 + 数据流转线
 *     完整 —— 再加上支撑层 + 全部挂载线
 *
 *   ★ 底线：主干三层任何密度都不减 —— 那是「链路完整性」。
 */
const DENSITY_OPTIONS: { value: RelationDensity; label: string; hint: string }[] = [
  {
    value: 'compact',
    label: '精简',
    hint: '精简 —— 只看主干三层和关键方法签名，不显示数据体和支撑层',
  },
  {
    value: 'standard',
    label: '标准',
    hint: '标准 —— 主干三层 + 数据体 + 数据流转线',
  },
  {
    value: 'full',
    label: '完整',
    hint: '完整 —— 再加上支撑层和全部挂载线，能看到完整的影响面',
  },
];

/**
 * ★★★ v32：**节点形态** —— 方法级 / 类级。
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 为什么要有这一轴
 * ══════════════════════════════════════════════════════════════
 *
 *   UML 的**类关系**（继承 / 实现 / 组合 / 聚合）
 *   描述的是**类与类之间**的静态结构 ——
 *   它只在「一个框 = 一个类」时才有意义。
 *
 *   · 方法级：一个框 = 一个方法
 *     → 「这个方法继承自谁」根本无从表达 ❌
 *   · 类级：一个框 = 一个类
 *     → 「子类 → 父类」「整体 → 部分」直接就是连线 ✅
 *
 * ★ 所以想看 UML 类图，必须切到「类级」。
 */
const NODE_KIND_OPTIONS: { value: 'method' | 'class'; label: string; hint: string }[] = [
  {
    value: 'method',
    label: '方法',
    hint: '方法级 —— 一个方法一个框，看调用链路和数据流',
  },
  {
    value: 'class',
    label: '类',
    hint: '类级 —— 一个类一个框，能画出 UML 的继承 / 实现 / 组合 / 聚合',
  },
];

/**
 * ★★★ v29：**显示开关** —— 「显示什么」的**自由组合**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么不用「密度」那一档就够了
 * ══════════════════════════════════════════════════════════════
 *
 *   密度是**加法**的（compact ⊂ standard ⊂ full），
 *   但用户真正想要的组合**不成链**：
 *     · 类框 + 数据体（不要支撑层）      → standard 没有
 *     · 方法框 + 数据体 + 支撑层（不要辅助方法） → full 塞太多
 *     · 类框 + 数据体 + 字段（不要方法行）      → 没有这样的档
 *
 *   ★ 用户原话（v29）：
 *     「关于数据体、基础设施、辅助方法、字段，
 *       都增加选择框在 rc-toolbar 让用户自由选择需要展示什么」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 分工：哪些走后端，哪些纯前端
 * ══════════════════════════════════════════════════════════════
 *
 *   后端（要重新算图）：
 *     · 数据体       data          —— 影响挂载点集合
 *     · 基础设施/支撑层 support     —— 影响挂载点集合
 *
 *   纯前端（后端算了但可以不画）：
 *     · 辅助方法     helper        —— 只影响方法列表的淡显/隐藏
 *     · 字段         fields        —— 只影响数据体框里的字段行
 *
 *   ★ 前端那两个**不重新请求** —— 响应更快。
 *     改成 state，在 `canvasData` 里过滤。
 */
const DISPLAY_TOGGLES: {
  key: 'data' | 'support' | 'helper' | 'fields';
  label: string;
  hint: string;
  /** ★ 是否需要重新请求后端 */
  server: boolean;
}[] = [
  {
    key: 'data',
    label: '数据体',
    hint: '数据体 —— PO / VO / DTO / Request（层间流动的数据）',
    server: true,
  },
  {
    key: 'support',
    label: '基础设施',
    hint: '基础设施 —— 工具类 / 转换器 / 上下文 / 配置（横切支撑）',
    server: true,
  },
  {
    key: 'helper',
    label: '辅助方法',
    hint: '辅助方法 —— 内部细节方法（关掉 = 完全不出现）',
    server: false,
  },
  {
    key: 'fields',
    label: '字段',
    hint: '字段 —— 数据体框里的字段列表',
    server: false,
  },
];

export interface RelationPanelProps {
  /** ★ 中心节点 id —— 单元 id / `entry:<id>` / `table:<key>` */
  centerId: string | null;
  /** 中心节点的显示名（树里点过来的） */
  centerLabel?: string;
  /** 点击邻居节点 —— **切换画布中心**（只在「分组」列表里用） */
  onSelectNode: (id: string) => void;
  /** 打开单元详情 */
  onOpenUnit: (unitId: string) => void;
  /**
   * ★ 双击画布节点 —— 让左边的树展开定位到这个对象。
   *
   *   不切换画布中心 —— 展开是「去看原始出处」，
   *   和「以它为中心重画关系」是两件不同的事。
   */
  onRevealInTree?: (id: string) => void;
}

export function RelationPanel({
  centerId,
  centerLabel,
  onSelectNode,
  onOpenUnit,
  onRevealInTree,
}: RelationPanelProps): React.ReactElement {
  const [view, setView] = useState<RelationView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<PanelMode>('canvas');
  const [direction, setDirection] = useState<CanvasDirection>('horizontal');
  /**
   * ★★★ v12：信息密度 —— 取代原来的「展开几跳」。
   *
   *   ★ 为什么换：
   *     主干三层现在是**无条件全展开**的（中心在功能层/基础层时
   *     会自动拉出整条链路），所以「1 跳 / 2 跳 / 3 跳」这个隐喻
   *     已经名不副实 —— 用户看主干永远全量，
   *     跳数实际只控制外围邻居。
   *
   *   ★ 密度按**信息类别**门控，节点和线成对出现/消失：
   *     compact  精简 —— 主干三层 + 方法签名
   *     standard 标准 —— 再加上数据体 + 数据流转线
   *     full     完整 —— 再加上支撑层 + 全部挂载线
   */
  const [density, setDensity] = useState<RelationDensity>('standard');
  /**
   * ★★★ v29：**显示开关** —— 「显示什么」的**自由组合**。
   *
   *   ★ 分两档，理由是**代价不同**：
   *     · `data` / `support` —— 影响**图的形状**（挂了哪些点）
   *       → 必须重新请求后端
   *     · `helper` / `fields` —— 只影响**框里画什么**
   *       → 纯前端过滤，响应更快
   *
   *   ★ 默认值和内核的 `DEFAULT_DETAIL_FLAGS` 对齐 ——
   *     数据体开、支撑层关、辅助方法开、字段开。
   */
  const [toggles, setToggles] = useState({
    data: true,
    support: false,
    helper: true,
    fields: true,
  });
  /**
   * ★★★ v32：**节点形态** —— 方法级 还是 类级。
   * ══════════════════════════════════════════════════════════════
   *
   * ★ 为什么必须有这个开关：
   *   UML 的**类关系**（继承 / 实现 / 组合 / 聚合）只在**类级**视图里
   *   才有意义 ——
   *     · 方法级视图：每个框是一个**方法**，
   *       「这个方法继承自谁」根本无从表达 ❌
   *     · 类级视图：每个框是一个**类**，
   *       「子类 → 父类」「整体 → 部分」直接就是连线 ✅
   *
   * ★ 默认值：`method` —— 保持既有行为不变。
   *   用户想看 UML 类图时切到 `class`。
   */
  const [nodeKind, setNodeKind] = useState<'method' | 'class'>('method');
  // ★★★ v12：原 `highlighted` 状态已移除 ——
  //   高亮信息条被删掉后，面板层不再需要知道「谁被高亮了」。
  //   画布内部自己维护高亮状态。

  // ── 拉数据 ──
  useEffect(() => {
    if (!centerId) {
      setView(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .relations(centerId, density, false, undefined, {
        // ★★★ v32：节点形态跟着用户选择走 ——
        //   `class` 才能画 UML 的继承 / 组合 / 聚合。
        nodeKind,
        data: toggles.data,
        support: toggles.support,
        methodEdges: false,
        helper: toggles.helper,
        fields: toggles.fields,
        // ★★★ v30：**类去重无条件生效** ★★★
        //
        //   ★ 内核 v30 起**恒定合并**（不再有开关）——
        //     这里仍然传 `true` 是为了**兼容旧内核**：
        //     前端可能连着一个还没升级的内核。
        mergeClasses: true,
      })
      .then((v) => {
        if (!cancelled) setView(v);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [centerId, density, toggles.data, toggles.support, nodeKind]);

  // ── 画布数据 ──
  const canvasData = useMemo(() => {
    if (!view) return { nodes: [], edges: [], mounts: [] as CanvasMount[] };

    // ★★★ 入口折叠 —— 数量太多时按**承载文件**归拢。
    //
    //   一个 Service 可能出现在几十条链路上（几十个接口共用它）。
    //   把它们平铺在画布上，别的层全被挤没了 ——
    //   但它们其实是「同一个 Controller 的接口」。
    //
    //   ★ v6：折叠依据从「路径前缀」改成「承载文件」——
    //     和左边树的分组**对齐**，画布上折叠出来的框 = 树里的组。
    //
    //   ★ 折叠框标签：`GET/POST RoleController`（原来 `GET/POST /api/pools/*`）
    const entryNodes = view.nodes.filter((n) => n.kind === 'entry');

    /**
     * ★ 按承载文件分组。
     *
     *   `RelationNode` 上没有 `ownerUnitId` —— 但入口节点的
     *   `file` 字段会带上承载文件路径（内核 v6 起补上），用它做 key。
     */
    const groupEntries = (): Map<string, typeof entryNodes> => {
      const map = new Map<string, typeof entryNodes>();
      for (const e of entryNodes) {
        // ★ 没有 file 的入口（理论上不该有）→ 退化成按 label 分组
        const key = e.file ?? `~${e.label}`;
        const arr = map.get(key) ?? [];
        arr.push(e);
        map.set(key, arr);
      }
      return map;
    };

    const byFile = groupEntries();
    const collapseEntries = entryNodes.length > 1 && byFile.size < entryNodes.length;

    /** 被折叠掉的入口 id → 折叠节点的 id */
    const collapsedTo = new Map<string, string>();
    const collapsedNodes: typeof view.nodes = [];
    if (collapseEntries) {
      for (const [file, list] of byFile) {
        const id = `entrygroup:${file}`;
        for (const e of list) collapsedTo.set(e.id, id);
        const methods = [...new Set(list.map((e) => e.label.split(' ')[0]).filter(Boolean))];
        // ★ 组名 = 文件名（去目录、去扩展名）
        const name = file.startsWith('~') ? (list[0]?.label ?? '入口') : fileNameOf(file);
        collapsedNodes.push({
          ...list[0]!,
          id,
          label: `${methods.join('/')} ${name}`,
          // ★ 没有 file 字段 —— 用它装副标题（渲染层读它当副标题）
          file: `${list.length} 个入口`,
        });
      }
    }

    // ★ 被折叠掉的入口不再单独出现
    const visible = view.nodes.filter(
      (n) => !(collapseEntries && n.kind === 'entry' && collapsedTo.has(n.id)),
    );

    return {
      nodes: [...visible, ...collapsedNodes].map((n) => ({
        id: n.id,
        label: n.label,
        // ★★★ v10：层身份 —— 数据体层和支撑层要分开 ★★★
        //
        //   原来：`n.layer ?? (n.kind === 'table' ? 'table' : 'data')`
        //   → 支撑层（layer=undefined, category=support）也被当成 'data'，
        //     画布上工具和数据体长得一模一样 ❌
        //
        //   现在按 role 精确区分：
        //     category='data'                    → 'data'
        //     category='support' && !layer        → 'support'
        //     category='support' && layer=foundation → 'foundation'
        layer: canvasLayerOf(n),
        kind: n.kind,
        // ★ v8：内核给的 `sub` 优先 —— 承载入口的 Controller
        //   会在里面叠上路由串（`文件\n← GET /api/xxx`）。
        sub: n.sub ?? n.file ?? (n.kind === 'table' ? `${n.columnCount ?? 0} 列` : undefined),
        // ★★★ v5：方法维度 —— 文件框里列方法
        //
        //   · active   —— 链路上那个方法（高亮）
        //   · siblings —— 同文件其它方法（灰显占位）
        methods: methodsOf(n, toggles.helper),
        // ★★★ v21：**字段** —— 数据体框里显示的字段 ★★★
        //
        //   ★ 只有数据体单元有字段 —— 其它层为 undefined。
        //   ★ 数据体中心模式下（内核只给一个框），
        //     这个框显示的就是「这个数据体长什么样」。
        // ★★★ v29：**字段开关** —— 关掉 = 数据体框只显示类名 ★★★
        fields: toggles.fields
          ? n.fields?.map((f) => ({
              name: f.name,
              type: f.type,
              required: f.required,
              comment: f.comment,
            }))
          : undefined,
        // ★★★ v31：**类内关联** —— 结构化，前端画框内箭头 ★★★
        //
        //   ★ 内核合并成类框后，
        //     `PoolService#list → PoolService#memberCounts` 这条边
        //     聚合后变成「自己连自己」——
        //     所以内核把它抽出来记在这里。
        //   ★ 结构化（`{from, to}`）才能画箭头指向具体方法行。
        selfRefs: n.selfRefs,
      })),
      edges: view.edges
        // ★ 指向被折叠入口的边 → 改指折叠节点
        .map((e) => ({
          from: collapsedTo.get(e.from) ?? e.from,
          to: collapsedTo.get(e.to) ?? e.to,
          kind: e.kind,
          // ★★★ v9：方法级边 —— 「A.foo() 调了 B.bar()」
          //
          //   ★ 功能层 → 基础层的连线上标出具体方法 ——
          //     用户才能回答「这个 Service 方法最终调了 Mapper 的哪个方法」。
          method: e.method,
          via: e.via,
        }))
        // ★ 折叠后可能重复 → 去重
        //
        // ★ v9：方法级边**不按 (from,to) 去重** ——
        //   同一个 Service 方法可能调 Mapper 的**多个**方法
        //   （`selectPage` / `selectCount`），
        //   按 (from,to) 去重会把它们合并掉，只剩一个。
        //   所以方法级的去重键要带上方法名。
        //
        // ★★★ v32：**去重键要带上 `kind`** ★★★
        //   UML 关系边和链路边**语义完全不同** ——
        //     `A extends B`（继承）vs `A calls B`（调用）
        //   两者都是 `A->B`，按 (from,to) 去重会把继承边吃掉 ❌
        .filter(
          (e, i, arr) =>
            arr.findIndex(
              (x) =>
                x.from === e.from &&
                x.to === e.to &&
                x.kind === e.kind &&
                (x.method?.from ?? '') === (e.method?.from ?? '') &&
                (x.method?.to ?? '') === (e.method?.to ?? ''),
            ) === i,
        ),
      // ★★★ v10：横切挂载点 —— 传给画布做「主干 + 挂载」布局
      //
      //   ★ 挂载点里的 host / from / to 也要跟着入口折叠改写 ——
      //     否则挂载会指向已经被折叠掉的入口节点。
      mounts: (view.mounts ?? []).map((m) => ({
        unitId: collapsedTo.get(m.unitId) ?? m.unitId,
        domain: m.domain,
        host: m.host ? (collapsedTo.get(m.host) ?? m.host) : undefined,
        from: m.from ? (collapsedTo.get(m.from) ?? m.from) : undefined,
        to: m.to ? (collapsedTo.get(m.to) ?? m.to) : undefined,
        kind: m.kind,
        via: m.via,
        // ★★★ v12：带上「哪个方法用到了这个数据体」
        fromMethod: m.fromMethod,
        toMethod: m.toMethod,
        // ★★★ v12：支撑层 —— 宿主里哪个方法用到了它
        hostMethod: m.hostMethod,
      })),
    };
  }, [view, toggles.helper, toggles.fields]);

  if (!centerId) {
    return (
      <div className="cb-board-empty">
        <div className="cb-board-empty-icon">◫</div>
        <p>在左边选一个东西</p>
        <p className="dim-hint">
          选<strong>入口</strong>看它的功能层和基础层；
          选<strong>功能</strong>看它的入口和基础层；
          选<strong>基础设施</strong>看它的上层链路；
          选<strong>数据体</strong>看用到它的整条链路。
        </p>
      </div>
    );
  }

  if (loading && !view) {
    return <div className="empty">正在计算关联…</div>;
  }

  if (error) {
    return <div className="error-bar">{error}</div>;
  }

  if (!view) {
    return <div className="empty">没有关联信息</div>;
  }

  return (
    <div className="rp-panel">
      {/* ══════════════════════════════════════════════════════════
          头部 —— 中心节点 + 切换
          ══════════════════════════════════════════════════════════ */}
      <header className="rp-head">
        <div className="rp-head-main">
          <span className={`rp-kind ${view.center.kind}`}>
            {view.center.kind === 'entry' ? '入口' : view.center.kind === 'table' ? '表' : '单元'}
          </span>
          {/* ★★★ v6：入口中心显示**承载它的文件**，不显示路由串。
              *
              *   ★ 路由串（`POST /api/roles`）在左边树里已经有了，
              *     头部再显示一次是冗余的。
              *   ★ 真正想看的是「这个接口在哪个文件里」→ `RoleController`。
              *   ★ 路由串降级成副标题 —— 想看时还在，但不抢主位。
              */}
          {view.center.kind === 'entry' && view.center.file ? (
            <>
              <h3 className="rp-title">{fileNameOf(view.center.file)}</h3>
              <span className="rp-file" title={view.center.file}>
                {view.center.label}
              </span>
            </>
          ) : (
            <>
              <h3 className="rp-title">{centerLabel ?? view.center.label}</h3>
              {view.center.file && <span className="rp-file">{view.center.file}</span>}
            </>
          )}
        </div>

        {/* ══════════════════════════════════════════════════════════
            ★★★ v12：统计 —— **合并进头部**
            ══════════════════════════════════════════════════════════
            ★ 原来统计是头部下面单独一行 —— 垂直空间被白白吃掉，
              画布就矮一截。现在塞进头部，和标题、模式切换排一行。
            ★ 用 `margin-left: auto` 把它推到中间偏右，
              右边再留给「画布 / 分组」切换。
            */}
        <div className="rp-stats">
          <span>{view.nodes.length} 个关联节点</span>
          <span>{view.edges.length} 条关系</span>
          {view.entries.length > 0 && <span>{view.entries.length} 个入口</span>}
          {view.tables.length > 0 && <span>{view.tables.length} 张表</span>}
        </div>

        <div className="rp-actions">
          {/* ★★★ 展开深度 —— 一个显式的、带标签的分段控件。
              *
              *   为什么不用下拉框：跳数是最常调的一个参数，
              *   下拉框每次都要点开再看一眼，太慢。
              *   为什么带「跳」字和 tooltip：光看数字不知道是什么。
              *
              *   语义：
              *     1 跳 = 直接邻居（谁直接调用它 / 它直接调用谁）
              *     2 跳 = 邻居的邻居（完整的上游链路或下游链路）
              *     3 跳 = 再往外一层（跨模块的大范围影响面）
              *
              *   ★★ v4：它**不在这一行**了 —— 挪进了画布的工具栏，
              *       和缩放 / 方向排在同一行（它们是同一组「视图控制」）。
              *       这里只留「画布 / 分组」的模式切换。 */}
          <div className="rp-mode">
            <button
              type="button"
              className={`rp-mode-btn ${mode === 'canvas' ? 'active' : ''}`}
              onClick={() => setMode('canvas')}
            >
              画布
            </button>
            <button
              type="button"
              className={`rp-mode-btn ${mode === 'groups' ? 'active' : ''}`}
              onClick={() => setMode('groups')}
            >
              分组
            </button>
          </div>
        </div>
      </header>

      {/* ══════════════════════════════════════════════════════════
          ★★★ v12：移除「高亮信息条」和「操作提示」
          ══════════════════════════════════════════════════════════
          ★ 高亮条 —— 画布上被单击的节点**已经**明显高亮（橙色描边），
            再加一条文字条是重复表达，还白占一行高度。
          ★ 操作提示 —— 常驻一行纯噪声。交互本身不难猜；
            「高亮方法 = 链路上调用的」这类解释，
            放进节点的 title 提示里（鼠标悬停就能看到）就够了。
          ══════════════════════════════════════════════════════════ */}

      {/* ══════════════════════════════════════════════════════════
          主体
          ══════════════════════════════════════════════════════════ */}
      {mode === 'canvas' ? (
        <RelationCanvas
          nodes={canvasData.nodes}
          edges={canvasData.edges}
          mounts={canvasData.mounts}
          focusId={view.center.id}
          /* ★★★ v12：高亮状态**移出面板层** ——
             高亮条被移除后，面板不再需要知道「谁被高亮了」；
             画布内部自己维护高亮（`RelationCanvas.highlighted`）。 */
          onRevealInTree={onRevealInTree}
          direction={direction}
          onDirectionChange={setDirection}
          /* ★★★ v12：密度控件 —— 挂进画布工具栏，和缩放 / 方向同一行 */
          toolbarExtra={
            <div className="rp-toolbar-extras">
              {/* ══════════════════════════════════════════════════════
                  ★★★ v29：**显示开关** —— 「显示什么」的自由选择
                  ══════════════════════════════════════════════════════
                  ★ 用户原话：
                    「关于数据体、基础设施、辅助方法、字段，
                      都增加选择框在 rc-toolbar 让用户自由选择需要展示什么」

                  ★ 用**复选框**而不是分段按钮 ——
                    这些是**互相独立**的开关，不是互斥档位。
                    分段按钮表达不出「数据体开 + 支撑层关」这种组合。

                  ★ 分成两组，中间用分隔线隔开 ——
                    组内是**同类**的：
                      · 左边 = 密度（信息量档位）
                      · 右边 = 内容开关（要显示哪些东西）
                  */}
              <div className="rp-density" role="group" aria-label="信息密度">
                <span className="rp-density-label">密度</span>
                {DENSITY_OPTIONS.map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    className={`rp-density-btn ${density === d.value ? 'active' : ''}`}
                    onClick={() => setDensity(d.value)}
                    aria-pressed={density === d.value}
                    title={d.hint}
                  >
                    {d.label}
                  </button>
                ))}
              </div>

              <span className="rc-sep" />

              {/* ══════════════════════════════════════════════════════
                  ★★★ v32：**节点形态** —— 方法级 / 类级
                  ══════════════════════════════════════════════════════
                  ★ 为什么单独一个分段按钮（而不是塞进「显示」复选框）：
                    这是**互斥的两档**，用分段按钮表达最直观。

                  ★ 关键价值：
                    「类级」才能画出 UML 的**类关系** ——
                    继承 / 实现 / 组合 / 聚合。
                    方法级视图里每个框是一个方法，
                    「这个方法继承自谁」无从表达 ❌
               */}
              <div className="rp-density" role="group" aria-label="节点形态">
                <span className="rp-density-label">形态</span>
                {NODE_KIND_OPTIONS.map((k) => (
                  <button
                    key={k.value}
                    type="button"
                    className={`rp-density-btn ${nodeKind === k.value ? 'active' : ''}`}
                    onClick={() => setNodeKind(k.value)}
                    aria-pressed={nodeKind === k.value}
                    title={k.hint}
                  >
                    {k.label}
                  </button>
                ))}
              </div>

              <span className="rc-sep" />

              <div className="rp-toggles" role="group" aria-label="显示内容">
                <span className="rp-toggles-label">显示</span>
                {DISPLAY_TOGGLES.map((t) => (
                  <label
                    key={t.key}
                    className={`rp-toggle ${toggles[t.key] ? 'on' : ''}`}
                    title={t.hint}
                  >
                    <input
                      type="checkbox"
                      checked={toggles[t.key]}
                      onChange={(e) =>
                        setToggles((prev) => ({ ...prev, [t.key]: e.target.checked }))
                      }
                    />
                    <span>{t.label}</span>
                  </label>
                ))}
              </div>
            </div>
          }
        />
      ) : (
        <div className="rp-groups">
          {view.groups.map((g) => (
            <section key={g.label} className="rp-group">
              <div className="rp-group-head">
                <span className={`rp-group-label rp-layer-${g.layer ?? 'data'}`}>{g.label}</span>
                <span className="rp-group-count">{g.nodes.length}</span>
              </div>
              <div className="rp-group-body">
                {g.nodes.map((n) => (
                  <div
                    key={n.id}
                    className={`rp-item rp-layer-${n.layer ?? 'data'}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      // ★ 单元节点 → 打开详情；入口 / 表 → 换中心
                      if (n.kind === 'unit') onOpenUnit(n.id);
                      else onSelectNode(n.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (n.kind === 'unit') onOpenUnit(n.id);
                        else onSelectNode(n.id);
                      }
                    }}
                    title={n.file ?? n.label}
                  >
                    <span className="rp-item-label">{n.label}</span>
                    <span className="rp-item-meta">
                      {n.kind === 'table' ? `${n.columnCount ?? 0} 列` : n.file?.split('/').pop()}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}

          {/* ★ 表单独列出 —— 数据体的落地物 */}
          {view.tables.length > 0 && (
            <section className="rp-group">
              <div className="rp-group-head">
                <span className="rp-group-label rp-layer-table">表</span>
                <span className="rp-group-count">{view.tables.length}</span>
              </div>
              <div className="rp-group-body">
                {view.tables.map((t) => (
                  <div
                    key={t.id}
                    className="rp-item rp-layer-table"
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelectNode(t.id)}
                    title={`${t.tableKey} —— ${t.columnCount ?? 0} 列`}
                  >
                    <span className="rp-item-label">{t.label}</span>
                    <span className="rp-item-meta">{t.columnCount ?? 0} 列</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {view.groups.length === 0 && view.tables.length === 0 && (
            <div className="ov-none">这个节点没有其它关联</div>
          )}
        </div>
      )}
    </div>
  );
}

// ══════════════════════════════════════════════════════════
// 辅助
// ══════════════════════════════════════════════════════════

/**
 * ★ 文件路径 → 文件名（去目录、去扩展名）。
 *
 *   `attribution-auth/src/main/java/.../RoleController.java`
 *     → `RoleController`
 *   `src/context/bar/api/router/config.py`
 *     → `config`
 */
function fileNameOf(file: string): string {
  const parts = file.replace(/\\/g, '/').split('/');
  const last = parts[parts.length - 1] ?? file;
  return last.replace(/\.[^.]+$/, '') || last;
}
