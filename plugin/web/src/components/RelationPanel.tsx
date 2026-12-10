import { useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import type { RelationNode, RelationView } from '../api/types';
import { api } from '../api/client';
import { RelationCanvas, type CanvasDirection, type CanvasMount } from './RelationCanvas';
import {
  applyCanvasDisplayPreset,
  CANVAS_DISPLAY_CATEGORIES,
  CANVAS_DISPLAY_PRESETS,
  canDisableCategoryNodes,
  filterCanvasByDisplay,
  readInitialCanvasDisplay,
  saveCanvasDisplay,
  updateCategoryDisplayRule,
  type CanvasDisplayConfig,
} from './canvasDisplay';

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
  const [scope, setScope] = useState<'core' | 'impact'>('core');
  const [direction, setDirection] = useState<CanvasDirection>('horizontal');

  useEffect(() => {
    setScope('core');
  }, [centerId]);
  /** 五分类画布显示控制（节点 / 字段 / 方法 / 辅助方法），持久化至 localStorage */
  const [display, setDisplay] = useState<CanvasDisplayConfig>(readInitialCanvasDisplay);
  const [displayOpen, setDisplayOpen] = useState(false);
  const displayMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    saveCanvasDisplay(display);
  }, [display]);

  useEffect(() => {
    if (!displayOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (displayMenuRef.current && !displayMenuRef.current.contains(e.target as Node)) {
        setDisplayOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDisplayOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [displayOpen]);

  // ── 拉数据（仅挂载域节点开关变化或切换中心时重拉；细节裁剪在前端零延迟完成）──
  useEffect(() => {
    if (!centerId) {
      setView(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .relations(
        centerId,
        'standard',
        false,
        undefined,
        {
          nodeKind: 'class',
          data: display.data.nodes,
          support: display.support.nodes,
          methodEdges: false,
          helper: true,
          fields: true,
          mergeClasses: true,
        },
        scope,
      )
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
  }, [centerId, display.data.nodes, display.support.nodes, scope]);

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

    const rawNodes = [...visible, ...collapsedNodes].map((n) => ({
      id: n.id,
      label: n.label,
      layer: canvasLayerOf(n),
      kind: n.kind,
      sub: n.sub ?? n.file ?? (n.kind === 'table' ? `${n.columnCount ?? 0} 列` : undefined),
      fields: n.fields?.map((f) => ({
        name: f.name,
        type: f.type,
        required: f.required,
        comment: f.comment,
      })),
      selfRefs: n.selfRefs,
      rawNode: n,
    }));

    const mappedEdges = view.edges
      .map((e) => ({
        from: collapsedTo.get(e.from) ?? e.from,
        to: collapsedTo.get(e.to) ?? e.to,
        kind: e.kind,
        method: e.method,
        via: e.via,
      }))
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
      );

    const mappedMounts: CanvasMount[] = (view.mounts ?? []).map((m) => ({
      unitId: collapsedTo.get(m.unitId) ?? m.unitId,
      domain: m.domain,
      host: m.host ? (collapsedTo.get(m.host) ?? m.host) : undefined,
      from: m.from ? (collapsedTo.get(m.from) ?? m.from) : undefined,
      to: m.to ? (collapsedTo.get(m.to) ?? m.to) : undefined,
      kind: m.kind,
      via: m.via,
      fromMethod: m.fromMethod,
      toMethod: m.toMethod,
      hostMethod: m.hostMethod,
    }));

    return filterCanvasByDisplay({
      nodes: rawNodes,
      edges: mappedEdges,
      mounts: mappedMounts,
      focusId: collapsedTo.get(view.center.id) ?? view.center.id,
      display,
      buildMethods: methodsOf,
    });
  }, [view, display]);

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
          {((view.relatedChains?.some((c) => !c.core)) || scope === 'impact') && (
            <div className="rp-mode" title="切换只看当前核心主链或展开全部跨模块关联链路">
              <button
                type="button"
                className={`rp-mode-btn ${scope === 'core' ? 'active' : ''}`}
                onClick={() => setScope('core')}
              >
                核心主链
              </button>
              <button
                type="button"
                className={`rp-mode-btn ${scope === 'impact' ? 'active' : ''}`}
                onClick={() => setScope('impact')}
              >
                全部关联
                {(() => {
                  const extra = view.relatedChains?.filter((c) => !c.core).length ?? 0;
                  return extra > 0 ? ` (+${extra})` : '';
                })()}
              </button>
            </div>
          )}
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
              <div className="rp-display-menu" ref={displayMenuRef}>
                <button
                  type="button"
                  className={`rp-display-trigger ${displayOpen ? 'open' : ''}`}
                  aria-expanded={displayOpen}
                  aria-haspopup="dialog"
                  onClick={() => setDisplayOpen((prev) => !prev)}
                  title="配置五种分类的节点、属性字段、方法与辅助方法显示"
                >
                  <span className="rp-display-dots" aria-hidden="true">
                    {CANVAS_DISPLAY_CATEGORIES.map(({ key }) => (
                      <i
                        key={key}
                        className={`rp-cat-dot rc-cat-${key} ${display[key].nodes ? 'on' : ''}`}
                      />
                    ))}
                  </span>
                  <span>显示</span>
                  <span className="rp-display-count">
                    {CANVAS_DISPLAY_CATEGORIES.filter(({ key }) => display[key].nodes).length}/
                    {CANVAS_DISPLAY_CATEGORIES.length}
                  </span>
                  <span className="rp-display-caret" aria-hidden="true">
                    {displayOpen ? '▴' : '▾'}
                  </span>
                </button>

                {displayOpen && (
                  <div
                    className="rp-display-popover"
                    role="dialog"
                    aria-label="画布显示配置"
                  >
                    <div className="rp-dp-head">
                      <span className="rp-dp-title">显示设置</span>
                      <span className="rp-dp-note">主干三层默认保留</span>
                    </div>

                    <div className="rp-dp-grid">
                      <div className="rp-dp-row rp-dp-cols">
                        <span>分类</span>
                        <span title="是否在画布中展示该分类节点">节点</span>
                        <span title="是否展示类内属性字段 / 注入依赖成员">字段</span>
                        <span title="是否展示类内方法列表">方法</span>
                        <span title="是否展示辅助方法（需开启方法）">辅助</span>
                      </div>

                      {CANVAS_DISPLAY_CATEGORIES.map(({ key, label, hint }) => {
                        const rule = display[key];
                        const canHideNodes = canDisableCategoryNodes(display, key);
                        return (
                          <div
                            key={key}
                            className={`rp-dp-row ${rule.nodes ? '' : 'is-off'}`}
                          >
                            <span className="rp-dp-cat" title={hint}>
                              <i className={`rp-cat-dot rc-cat-${key} on`} />
                              <span>{label}</span>
                            </span>

                            <label
                              className="rp-dp-cell"
                              title={
                                !canHideNodes
                                  ? '入口层、功能层、基础层默认保留显示'
                                  : `显示或隐藏${label}节点`
                              }
                            >
                              <input
                                type="checkbox"
                                checked={rule.nodes}
                                disabled={!canHideNodes}
                                onChange={(e) =>
                                  setDisplay((prev) =>
                                    updateCategoryDisplayRule(prev, key, {
                                      nodes: e.target.checked,
                                    }),
                                  )
                                }
                              />
                            </label>

                            <label
                              className="rp-dp-cell"
                              title={`显示或隐藏${label}的属性字段`}
                            >
                              <input
                                type="checkbox"
                                checked={rule.fields}
                                disabled={!rule.nodes}
                                onChange={(e) =>
                                  setDisplay((prev) =>
                                    updateCategoryDisplayRule(prev, key, {
                                      fields: e.target.checked,
                                    }),
                                  )
                                }
                              />
                            </label>

                            <label
                              className="rp-dp-cell"
                              title={`显示或隐藏${label}的方法列表`}
                            >
                              <input
                                type="checkbox"
                                checked={rule.methods}
                                disabled={!rule.nodes}
                                onChange={(e) =>
                                  setDisplay((prev) =>
                                    updateCategoryDisplayRule(prev, key, {
                                      methods: e.target.checked,
                                    }),
                                  )
                                }
                              />
                            </label>

                            <label
                              className="rp-dp-cell"
                              title={
                                !rule.methods
                                  ? '需先开启方法列表'
                                  : `显示或隐藏${label}的辅助方法`
                              }
                            >
                              <input
                                type="checkbox"
                                checked={rule.methods && rule.helper}
                                disabled={!rule.nodes || !rule.methods}
                                onChange={(e) =>
                                  setDisplay((prev) =>
                                    updateCategoryDisplayRule(prev, key, {
                                      helper: e.target.checked,
                                    }),
                                  )
                                }
                              />
                            </label>
                          </div>
                        );
                      })}
                    </div>

                    <div className="rp-dp-foot">
                      <div className="rp-dp-presets">
                        {CANVAS_DISPLAY_PRESETS.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className="rp-dp-preset"
                            title={p.hint}
                            onClick={() =>
                              setDisplay((prev) => applyCanvasDisplayPreset(prev, p.id))
                            }
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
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
