import { useCallback, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { useAppState } from '../state/context';
import { RelationPanel } from './RelationPanel';
import { UnitDetailPanel } from './UnitDetailPanel';
import {
  buildProjectTree,
  CATEGORY_META,
  type ProjectTree,
  type TreeGroup,
  type TreeItem,
} from './projectTree';

/**
 * ★★★ 合并视图 —— **工程树（左）+ 关联画布（右）**。
 *
 * ══════════════════════════════════════════════════════════════
 * v3 的结构
 * ══════════════════════════════════════════════════════════════
 *
 *   左边树：工程 → 四类
 *     ① 入口     —— 按路径分组
 *     ② 功能     —— 按包路径分组
 *     ③ 基础设施 —— 按包路径分组
 *     ④ 数据体   —— 按归属者分组（附带数据库表）
 *
 *   ★ 表不再是独立分类 —— 它归到**数据体**下面。
 *     因为表就是数据体在数据库侧的落地物。
 *
 *   右边：选中**任意**节点 → 显示它的关联。
 *     选入口 → 功能层 → 基础层 + 层间流动的数据体
 *     选基础层 → 功能层 → 入口层 + 关联的表
 *     选数据体 → 用到它的整条链路
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么树和看板要联动
 * ══════════════════════════════════════════════════════════════
 *
 *   树是「导航」，右边是「答案」。
 *   点任何一个点，右边都给完整的关联上下文 ——
 *   不需要先知道「该从哪个入口进去」。
 */
export function CombinedView(): React.ReactElement {
  const state = useAppState();

  /** 展开的节点 id 集合（折叠状态）。 */
  const [open, setOpen] = useState<Set<string>>(new Set());
  /** ★ 选中的节点 id —— 右侧显示它的关联 */
  const [selected, setSelected] = useState<string | null>(null);
  /** 选中的节点显示名 */
  const [selectedLabel, setSelectedLabel] = useState<string | undefined>();
  /** ★ 展开详情的单元 id —— 点看板方块时设置 */
  const [detailUnitId, setDetailUnitId] = useState<string | null>(null);
  /** ★ 详情面板的 DOM 引用 —— 展开后要滚到它那里 */
  const detailRef = useRef<HTMLDivElement | null>(null);
  /** ★ 被双击定位到的树节点 id —— 用于高亮 + 滚动 */
  const [revealed, setRevealed] = useState<string | null>(null);

  const toggle = (id: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** ★ 打开单元详情 —— 右侧抽屉滑出。 */
  const openUnit = (unitId: string) => {
    setDetailUnitId(unitId);
  };

  /** ★ 选中一个树节点 —— 右侧显示它的关联。 */
  const selectNode = (item: TreeItem) => {
    const picked = pickTreeTarget(item);
    setSelected(picked.centerId);
    setSelectedLabel(picked.label);
  };

  // ── 每个工程的树 ──
  const projects = useMemo(() => buildProjectTrees(state), [state]);

  /**
   * ★★★ 双击画布节点 / 方法 —— **在左边的树里展开并定位**。
   *
   *   不切换画布中心 —— 用户说的是「我要去看这个对象的原始出处」，
   *   不是「以它为中心重画关系」。两件事混在一起会让人失去方向感。
   *
   *   做的事：
   *     ① 展开工程 → 分类 → 分组 三层，让目标节点可见
   *     ② 高亮该节点
   *     ③ 滚动到它
   *
   *   ★★★ v11：支持**方法级**定位
   *
   *   双击画布上的方法行时，传进来的是 `<unitId>#<methodName>`。
   *   树里这个 id 对应两种东西：
   *     · 功能层/基础层的**方法项** —— id 正好是 `<unitId>#<methodName>`
   *     · 入口层的**接口项** —— id 是 `entry:<id>`，但它有 `handler`
   *       （哪个方法实现的）和 `ownerUnitId`（哪个类实现的）
   *
   *   ★ 所以要**两种方式都试**：
   *     ① 直接按 id 找（方法项）
   *     ② 按「单元 + 方法名」反查（入口项）
   */
  const revealInTree = useCallback(
    (nodeId: string) => {
      // ★★★ v11/v17：方法 id —— `<unitId>#<methodName>@<arity>`
      //
      //   ★ arity 必须在拆名字时剥掉 —— 否则 methodName 会变成
      //     `login@1`，和树里的 `handler`（只有方法名）对不上。
      const hash = nodeId.indexOf('#');
      const methodUnitId = hash > 0 ? nodeId.slice(0, hash) : null;
      const methodName = hash > 0 ? stripArity(nodeId.slice(hash + 1)) : null;

      // ★ 找到这个节点在哪个工程、哪个分类、哪个分组里
      for (const p of projects) {
        for (const cat of p.tree.categories) {
          for (const g of cat.groups) {
            // ★★★ v11：两种匹配方式
            //   ① 精确 id 匹配（方法项 / 单元项 / 入口项）
            //   ② 「同单元 + 同方法名」—— 入口项用它反查
            const hit = g.items.find((it) => {
              if (it.id === nodeId) return true;
              if (!methodUnitId || !methodName) return false;
              if (it.kind !== 'entry') return false;
              return it.ownerUnitId === methodUnitId && it.handler === methodName;
            });
            if (!hit) continue;

            const projectId = p.tree.projectId;
            const catId = `${projectId}:cat:${cat.category}`;
            const groupId = g.id;

            // ① 展开三层
            setOpen((prev) => {
              const next = new Set(prev);
              next.add(projectId);
              next.add(catId);
              next.add(groupId);
              return next;
            });

            // ② 高亮 —— 用**实际找到的**那个 id
            //   （入口反查时，找到的是 `entry:<id>`，不是 `<unitId>#<method>`）
            setRevealed(hit.id);

            // ③ 滚动到它 —— 等 DOM 渲染出来再滚
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                const el = document.querySelector<HTMLElement>(
                  `[data-node-id="${cssEscape(hit.id)}"]`,
                );
                el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              });
            });
            return;
          }
        }
      }
      // ★ 没在树里找到 —— 说明它是折叠出来的入口组，
      //   或者这个对象根本不在树里（比如表快照里的表）。
      //   那就只高亮，不做别的。
      setRevealed(nodeId);
    },
    [projects],
  );

/**
 * ★★★ v17：剥掉方法 id 里的 arity 后缀。
 *
 *   `login@1` → `login`
 *
 * ★ 为什么要剥：
 *   树里的入口项只有 `handler`（方法名，没有 arity）。
 *   如果不剥，`methodName` 会变成 `login@1`，跟 handler 对不上 ——
 *   「双击画布方法 → 树里定位」就失效了。
 */
function stripArity(name: string): string {
  const at = name.lastIndexOf('@');
  if (at === -1) return name;
  const tail = name.slice(at + 1);
  // ★ 只在尾巴是纯数字时才剥 —— 方法名本身可能带 `@`
  if (!/^\d+$/.test(tail)) return name;
  return name.slice(0, at);
}

  if (projects.length === 0) {
    return (
      <div className="empty">
        {state.loading ? '正在加载…' : '还没有工程 —— 先添加工程并扫描'}
      </div>
    );
  }

  return (
    <div className="combined">
      {/* ══════════════════════════════════════════════════════════
          左：工程树
          ══════════════════════════════════════════════════════════ */}
      <div className="combined-tree">
        {projects.map((p) => (
          <ProjectBranch
            key={p.tree.projectId}
            project={p}
            open={open}
            toggle={toggle}
            selected={selected}
            revealed={revealed}
            onSelect={selectNode}
          />
        ))}
      </div>

      {/* ══════════════════════════════════════════════════════════
          右：关联面板
          ══════════════════════════════════════════════════════════ */}
      <div className="combined-board">
        <RelationPanel
          centerId={selected}
          centerLabel={selectedLabel}
          onSelectNode={(id) => {
            setSelected(id);
            setSelectedLabel(undefined);
          }}
          onOpenUnit={openUnit}
          onRevealInTree={revealInTree}
        />
      </div>

      {/* ══════════════════════════════════════════════════════════
          ★ 单元详情 —— **右侧抽屉**

          注意：里面不能再套 <button>（PO 子项是可点的），
          所以用 div + role="dialog"。
          ══════════════════════════════════════════════════════════ */}
      {detailUnitId && (
        <div className="udp-drawer" role="dialog" aria-label="单元详情">
          <div ref={detailRef}>
            <UnitDetailPanel unitId={detailUnitId} onClose={() => setDetailUnitId(null)} />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * ★★★ v18：选中树节点时，**传什么 id 给内核**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么要抽出来
 * ══════════════════════════════════════════════════════════════
 *
 *   这是一个**纯函数**（没有 React 状态），可单测 ——
 *   而它决定了画布展示的是「一条链路」还是「整个类的引用」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 核心规则：方法项要传**方法 id**，不是单元 id
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 老行为（v7）：`centerId = item.unitId`
 *     —— 传给内核的是**单元 id**（`PoolController`，不带 `#`）。
 *     内核据此判定「这是类级中心」→ 走**类级 BFS**（文件级引用边）→
 *     把这个 Controller 的**所有**引用单元都拉进来。
 *
 *   ★★ 用户的原话：
 *     「当前我选中一个 controller 的一个方法，
 *       会显示这个 controller 所有方法关联的 service」
 *
 *     —— 正是这个 bug：点 list()，collect() 调的 service 也冒出来了。
 *
 *   ★ 新行为：`centerId = item.id`（`PoolController#list`）
 *     —— 内核识别到 `#` → 走**方法级 BFS**（方法级调用边）→
 *     只显示这个方法真正走过的链路。
 *
 *   ★ 兼容性：内核在方法 id 解析不出来时会自动降级回类级，
 *     所以老数据（方法不存在 / 扫描过期）也不会 404。
 *
 * @param item 树节点
 * @returns 传给内核的中心 id + 显示名
 */
export function pickTreeTarget(item: TreeItem): { centerId: string; label: string } {
  // ★ 方法项 —— 用**方法 id**（带 `#`）
  if (item.kind === 'method' && item.id.includes('#')) {
    return {
      centerId: item.id,
      label: `${item.label}  ·  ${item.sub ?? ''}`.trim(),
    };
  }
  // ★ 其它（单元 / 入口 / 表）—— 用它自己的 id
  return { centerId: item.id, label: item.label };
}

// ══════════════════════════════════════════════════════════
// 数据聚合
// ══════════════════════════════════════════════════════════

/** 一个工程在树里的全部内容。 */
interface ProjectNode {
  id: string;
  name: string;
  stacks: string[];
  path?: string;
  unitCount: number;
  tree: ProjectTree;
  errors?: string[];
}

function buildProjectTrees(state: ReturnType<typeof useAppState>): ProjectNode[] {
  const units = state.units ?? [];
  const entries = state.entries ?? [];
  const statusProjects = state.status?.projects ?? [];

  // ── 工程元信息 ──
  const metaById = new Map<string, { name?: string; stacks: string[]; path?: string }>();
  for (const p of state.projects ?? []) {
    metaById.set(p.id, {
      name: p.name,
      stacks: p.stacks ?? [],
      path: p.absolutePath ?? p.path,
    });
  }
  for (const p of statusProjects) {
    const prev = metaById.get(p.id);
    metaById.set(p.id, {
      name: prev?.name ?? p.id,
      stacks: prev?.stacks ?? [],
      path: prev?.path,
    });
  }

  const projectIds = new Set<string>([
    ...metaById.keys(),
    ...units.map((u) => u.projectId),
    ...entries.map((e) => e.projectId),
  ]);

  const out: ProjectNode[] = [];
  for (const id of projectIds) {
    const meta = metaById.get(id);
    const pUnits = units.filter((u) => u.projectId === id);
    const pEntries = entries.filter((e) => e.projectId === id);
    const pStatus = statusProjects.find((p) => p.id === id);

    const tree = buildProjectTree({
      projectId: id,
      units: pUnits,
      entries: pEntries,
      tables: state.tables ?? [],
      links: state.links ?? [],
    });

    out.push({
      id,
      name: meta?.name || id,
      stacks: meta?.stacks.length
        ? meta.stacks
        : [...new Set(pUnits.map((u) => u.stack))],
      path: meta?.path,
      unitCount: pStatus?.unitCount ?? pUnits.length,
      tree,
      errors: pStatus?.errors,
    });
  }

  // 排序：单元多的在前
  return out.sort((a, b) => b.unitCount - a.unitCount);
}

// ══════════════════════════════════════════════════════════
// 左：工程树
// ══════════════════════════════════════════════════════════

interface ProjectBranchProps {
  project: ProjectNode;
  open: Set<string>;
  toggle: (id: string) => void;
  selected: string | null;
  /** ★ 被双击定位到的节点 —— 临时高亮 */
  revealed: string | null;
  onSelect: (item: TreeItem) => void;
}

function ProjectBranch({
  project,
  open,
  toggle,
  selected,
  revealed,
  onSelect,
}: ProjectBranchProps): React.ReactElement {
  const p = project;
  const isOpen = open.has(p.id);
  const stackLabel = p.stacks.map(stackName).join(' / ') || '未知技术栈';

  return (
    <section className="cb-project">
      {/* ★ 用 button —— 键盘可达，自动化也能定位
          ★ title 挂绝对路径 —— 路径是「偶尔要看」的信息 */}
      <button
        type="button"
        className="cb-root"
        title={p.path ? `${p.name} — ${p.path}` : p.name}
        aria-expanded={isOpen}
        onClick={() => toggle(p.id)}
      >
        <span className="cb-caret">{isOpen ? '▾' : '▸'}</span>
        <span className="cb-root-name">{p.name}</span>
        <span className="cb-root-stack">{stackLabel}</span>
        <span className="cb-root-stats">{p.unitCount} 单元</span>
      </button>

      {isOpen && (
        <div className="cb-children">
          {/* ── 四类 ── */}
          {p.tree.categories.map((cat) => (
            <CategoryBranch
              key={cat.category}
              projectId={p.id}
              category={cat}
              open={open}
              toggle={toggle}
              selected={selected}
              revealed={revealed}
              onSelect={onSelect}
            />
          ))}

          {/* ── 扫描问题 ── */}
          {p.errors && p.errors.length > 0 && (
            <Group
              id={`${p.id}:errors`}
              label="扫描问题"
              count={p.errors.length}
              open={open}
              toggle={toggle}
            >
              {open.has(`${p.id}:errors`) && (
                <ul className="cb-errors">
                  {p.errors.map((err, i) => (
                    <li key={i} className="cb-error">
                      {err}
                    </li>
                  ))}
                </ul>
              )}
            </Group>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * ★ 分类分支 —— 一类（入口 / 功能 / 基础设施 / 数据体）。
 */
function CategoryBranch({
  projectId,
  category,
  open,
  toggle,
  selected,
  revealed,
  onSelect,
}: {
  projectId: string;
  category: ProjectTree['categories'][number];
  open: Set<string>;
  toggle: (id: string) => void;
  selected: string | null;
  revealed: string | null;
  onSelect: (item: TreeItem) => void;
}): React.ReactElement {
  const id = `${projectId}:cat:${category.category}`;
  const isOpen = open.has(id);
  const meta = CATEGORY_META.find((m) => m.category === category.category)!;

  return (
    <div className="cb-branch">
      <button
        type="button"
        className="cb-branch-head"
        aria-expanded={isOpen}
        onClick={() => toggle(id)}
        title={meta.hint}
      >
        <span className="cb-caret">{isOpen ? '▾' : '▸'}</span>
        <span className={`cb-cat-icon cat-${category.category}`}>{meta.icon}</span>
        <span className="cb-branch-label">{category.label}</span>
        <span className="cb-branch-count">{category.count}</span>
      </button>

      {isOpen && (
        <div className="cb-branch-body">
          {category.groups.length === 0 && <div className="ov-none">这一类没有内容</div>}
          {category.groups.map((g) => (
            <GroupBranch
              key={g.id}
              group={g}
              open={open}
              toggle={toggle}
              selected={selected}
              revealed={revealed}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * ★ 分组分支 —— 路径组 / 包组 / 归属组。
 */
function GroupBranch({
  group,
  open,
  toggle,
  selected,
  revealed,
  onSelect,
}: {
  group: TreeGroup;
  open: Set<string>;
  toggle: (id: string) => void;
  selected: string | null;
  revealed: string | null;
  onSelect: (item: TreeItem) => void;
}): React.ReactElement {
  const isOpen = open.has(group.id);

  return (
    <div className="cb-group">
      <button
        type="button"
        className="cb-group-head"
        aria-expanded={isOpen}
        onClick={() => toggle(group.id)}
        title={group.sub ? `${group.label} —— ${group.sub}` : group.label}
      >
        <span className="cb-caret">{isOpen ? '▾' : '▸'}</span>
        <span className="cb-group-name">{group.label}</span>
        {/* ★★★ v7：组副标题 —— 「6 个方法」
            ★ 让用户一眼看出这个组有多大。 */}
        {group.sub && <span className="cb-group-sub">{group.sub}</span>}
        <span className="cb-group-count">{group.items.length}</span>
      </button>

      {isOpen && (
        <div className="cb-group-body">
          {group.items.length === 0 && <div className="ov-none">这一组没有内容</div>}
          {group.items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              selected={selected === item.id}
              revealed={revealed === item.id}
              onSelect={() => onSelect(item)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * ★ 一个树节点行 —— 点它 → 右侧显示关联。
 */
function ItemRow({
  item,
  selected,
  revealed,
  onSelect,
}: {
  item: TreeItem;
  selected: boolean;
  /** ★ 被双击定位到 —— 临时高亮（比 selected 更醒目） */
  revealed: boolean;
  onSelect: () => void;
}): React.ReactElement {
  return (
    <button
      type="button"
      // ★ data-node-id —— 双击画布后要靠它定位到这个节点
      data-node-id={item.id}
      className={`cb-item ${selected ? 'selected' : ''} ${revealed ? 'revealed' : ''} cat-${
        item.category
      } ${item.kind === 'method' ? 'cb-item-method' : ''} ${
        // ★★★ v32：**类项** —— 一个类一个框（UML 的本体）
        item.kind === 'unit' ? 'cb-item-class' : ''
      } ${
        // ★★★ v26：辅助方法 —— 淡显，和核心方法区分开
        item.helper ? 'cb-item-helper' : ''
      }`}
      onClick={onSelect}
      title={
        item.kind === 'method'
          ? `${item.sub ?? item.label}  —— 属于 ${item.unitId ?? ''}${
              // ★ 辅助方法额外说明 —— 让用户知道点它会看到什么
              item.helper ? '（辅助方法 · 点击显示核心方法的链路）' : ''
            }`
          : item.handler
            ? `${item.sub ?? item.label}  →  ${item.handler}()`
            : (item.sub ?? item.label)
      }
    >
      <span className="cb-item-label">{item.label}</span>
      {item.kind === 'table' && <span className="cb-item-tag">表</span>}
      {/* ★★★ v32：**类项标记** —— 告诉用户「点它看类级视图」。 */}
      {item.kind === 'unit' && <span className="cb-item-tag cb-item-tag-class">类</span>}
      {item.mapsToTable && <span className="cb-item-tag">→ {item.mapsToTable}</span>}
      {/* ★★★ 入口项 —— 显示承载它的方法名。
          ★ 一个 Controller 里有多个接口方法，光看路由串不知道是哪个方法。 */}
      {item.kind === 'entry' && item.handler && (
        <span className="cb-item-handler">{item.handler}()</span>
      )}
      {item.kind === 'entry' && item.sub && (
        <span className="cb-item-path">{item.sub}</span>
      )}
      {/* ★★★ v7：方法项 —— 显示参数与返回类型（UML 方法框的形态）
          ★ label 已经是 `list()`，这里补 `RoleQuery` 和返回类型。 */}
      {item.kind === 'method' && item.signature && (
        <span className="cb-item-signature">{item.signature}</span>
      )}
      {item.kind === 'method' && item.returns && (
        <span className="cb-item-returns">→ {item.returns}</span>
      )}
      {/* ★★★ v26：辅助方法 —— 加个「内部」标记 */}
      {item.helper && <span className="cb-item-tag">内部</span>}
    </button>
  );
}

/** 一级分组（扫描问题等）。 */
function Group({
  id,
  label,
  count,
  open,
  toggle,
  children,
}: {
  id: string;
  label: string;
  count: number;
  open: Set<string>;
  toggle: (id: string) => void;
  children: React.ReactNode;
}): React.ReactElement {
  const isOpen = open.has(id);
  return (
    <div className="cb-branch">
      <button
        type="button"
        className="cb-branch-head"
        aria-expanded={isOpen}
        onClick={() => toggle(id)}
      >
        <span className="cb-caret">{isOpen ? '▾' : '▸'}</span>
        <span className="cb-branch-label">{label}</span>
        <span className="cb-branch-count">{count}</span>
      </button>
      {isOpen && <div className="cb-branch-body">{children}</div>}
    </div>
  );
}

// ══════════════════════════════════════════════════════════
// 辅助
// ══════════════════════════════════════════════════════════

/** 技术栈显示名。 */
function stackName(stack: string): string {
  const map: Record<string, string> = {
    java: 'Java',
    python: 'Python',
    vue: 'Vue',
    react: 'React',
    angular: 'Angular',
    svelte: 'Svelte',
    next: 'Next.js',
    nuxt: 'Nuxt',
    go: 'Go',
    node: 'Node.js',
  };
  return map[stack] ?? stack;
}

/**
 * ★ 转义 CSS 选择器里的特殊字符。
 *
 *   节点 id 里带 `:`（`table:agent_conversations`）、`/`、空格 ——
 *   直接拼进属性选择器会选不中，甚至让选择器语法出错。
 *
 *   优先用原生 `CSS.escape`（浏览器全都支持），
 *   拿不到时退回一个保守的手写实现。
 */
function cssEscape(value: string): string {
  const native = (globalThis as { CSS?: { escape?: (v: string) => string } }).CSS?.escape;
  if (typeof native === 'function') return native(value);

  // ★ 兜底 —— 只转义在属性选择器里真正有危险的字符
  return value.replace(/["'\\\]\[]/g, '\\$&').replace(/:/g, '\\:');
}
