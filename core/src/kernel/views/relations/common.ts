import type { CodeUnit, Entry, FieldSig, MethodRef, MethodSig } from '../../ir/index.js';
import type { RelationNode } from '../relations.js';

/**
 * ★★★ v16：**关联视图的共享工具** —— 从 `relations.ts` 拆出来的纯函数。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么拆
 * ══════════════════════════════════════════════════════════════
 *
 *   `relations.ts` 一度长到 2000+ 行，混杂了四类东西：
 *
 *     ① 类型契约（`RelationNode` / `RelationView` / ...）
 *     ② 主流程（`buildRelations`）
 *     ③ 节点解析（`resolveCenter` / `resolveNode`）
 *     ④ 纯工具（id 解析、签名格式化、类型匹配）
 *
 *   ★ ④ 是**纯函数** —— 不依赖任何上下文，只依赖入参。
 *     它们被 ③ 和主流程共用，放在同一个文件里会让两边都变长。
 *
 *   ★ 所以拆到这里 —— 变成可单测、可复用的纯函数模块。
 */

/**
 * ★ id 里的表名 —— 认两种前缀。
 *
 *   `table:<key>`  —— 前端选节点时用
 *   `db:<key>`     —— 关系层（links）写出来的表边终点
 *
 *   两种形态都归一到**裸表名**。
 */
export function tableKeyOf(id: string): string | null {
  if (id.startsWith('table:')) return id.slice('table:'.length);
  if (id.startsWith('db:')) return id.slice('db:'.length);
  return null;
}

/**
 * ★ 归一化表 id —— `db:<key>` → `table:<key>`，其它原样返回。
 *
 *   关系层写表边时用的是 `db:<key>`，
 *   而节点 id 统一用 `table:<key>` —— 两边必须对齐才能比。
 */
export function normalizeTableId(id: string): string {
  const key = tableKeyOf(id);
  return key === null ? id : `table:${key}`;
}

/**
 * ★ 拆方法 id —— `<unitId>#<methodName>@<arity>` → `{ unitId, name, arity }`。
 *
 * ★★★ v17：统一到 `ir/methodId.ts` —— 方法 id 是跨模块契约，
 *   不能每个文件各写一份（改一处漏一处就会「边指向不存在的方法」）。
 *
 * ★ 老 id（无 `@`）返回 `arity: -1` —— 兼容 v2 事实层。
 */
export { methodId, parseMethodId as parseMethodIdOf } from '../../ir/methodId.js';

/**
 * ★★★ v12：找出「哪个方法的参数用到了这个数据体」。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么要有这个
 * ══════════════════════════════════════════════════════════════
 *
 *   用户的原话：
 *   「入口层的方法比如 create(DTO) 中还要显示对应 DTO 是什么，
 *     然后一条线路在画布中链接对应的 DTO 的 UNIT 对象」
 *
 *   光有「Service → DTO → Mapper」的位置线，
 *   用户看不出「**哪个方法**把这个 DTO 带进来的」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（保守 —— 宁可不给，不给错的）
 * ══════════════════════════════════════════════════════════════
 *
 *   1. 方法的**参数类型**里出现了这个数据体的**简单名**
 *      （`AgentChatRequest` ← 参数 `AgentChatRequest request`）
 *   2. 或者方法的**返回类型**就是它
 *      （`list(): AgentConversationVO`）
 *
 *   ★ 不猜「大概是用到了」——
 *     猜错的话线上会指向一个不相干的方法，比不标更糟。
 */
export function methodUsingType(
  unit: CodeUnit | undefined,
  dataUnitId: string,
  unitById: Map<string, CodeUnit>,
): string | undefined {
  if (!unit) return undefined;
  const dataUnit = unitById.get(dataUnitId);
  if (!dataUnit) return undefined;
  const simple = simpleNameOf(dataUnit.fqn ?? dataUnit.id);
  if (!simple) return undefined;

  for (const m of unit.methods ?? []) {
    // ★ 参数命中
    for (const p of m.params ?? []) {
      const t = p.type ?? '';
      if (!t) continue;
      // ★ 类型里出现这个简单名（`List<AgentChatRequest>` 也算）
      if (new RegExp(`\\b${escapeRegExp(simple)}\\b`).test(t)) return m.name;
    }
    // ★ 返回类型命中
    const ret = m.returns ?? '';
    if (ret && new RegExp(`\\b${escapeRegExp(simple)}\\b`).test(ret)) return m.name;
  }
  return undefined;
}

/**
 * ★★★ v12：找出「宿主是哪个方法用到了这个支撑对象」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 支撑层的判据和数据体不一样
 * ══════════════════════════════════════════════════════════════
 *
 *   数据体 —— 看**参数类型**（`create(AgentChatRequest)`）
 *   支撑层 —— 看**方法体里的调用**（`list()` 调了 `converter.toVOList()`）
 *
 *   ★ 保守判据：
 *     方法的 `calls` 里，接收者类型命中这个支撑对象的简单名。
 *
 * @param unit 宿主单元
 * @param supportUnitId 支撑对象 id
 * @param unitById 单元索引
 * @returns 方法名；找不到返回 undefined
 */
export function methodCallingType(
  unit: CodeUnit | undefined,
  supportUnitId: string,
  unitById: Map<string, CodeUnit>,
): string | undefined {
  if (!unit) return undefined;
  const supportUnit = unitById.get(supportUnitId);
  if (!supportUnit) return undefined;
  const simple = simpleNameOf(supportUnit.fqn ?? supportUnit.id);
  if (!simple) return undefined;

  for (const m of unit.methods ?? []) {
    for (const c of m.calls ?? []) {
      // ★ 接收者类型命中
      if (c.receiver && new RegExp(`\\b${escapeRegExp(simple)}\\b`).test(c.receiver)) {
        return m.name;
      }
      // ★ 或者调用原串里提到了它（`AgentConversationConverter.toVOList()`）
      if (c.raw && new RegExp(`\\b${escapeRegExp(simple)}\\b`).test(c.raw)) {
        return m.name;
      }
    }
  }
  return undefined;
}

/** ★ 正则转义 —— 类名里可能有 `$`（内部类）。 */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** ★ 取简单名 —— `com.x.AgentChatRequest` → `AgentChatRequest`。 */
export function simpleNameOf(fqn: string): string | undefined {
  const seg = fqn.split('.').pop();
  return seg?.trim() || undefined;
}

/** ★ 排序 —— 先按名。 */
export function byLabel(a: RelationNode, b: RelationNode): number {
  return a.label.localeCompare(b.label);
}

/**
 * ★ 方法签名摘要 —— `list(RoleQuery): List<RoleVO>`。
 *
 *   与 taxonomy/methodEdges.ts 的 methodSignature 保持一致
 *   （复制一份，理由同 displayName —— views 层不依赖 taxonomy 层）。
 */
export function methodSignatureOf(m: MethodSig): string {
  const params = (m.params ?? []).map((p) => p.type || p.name).join(', ');
  const ret = m.returns ? `: ${m.returns}` : '';
  return `${m.name}(${params})${ret}`;
}

/**
 * ★ 把单元里的方法签名转成 `MethodRef`。
 *
 *   方法 id 用 `<unitId>#<methodName>` ——
 *   和画布上双击方法行传出来的 id 完全一致，
 *   所以「双击画布方法 → 树里定位到那个方法」能对上。
 */
export function methodRefOf(
  unit: CodeUnit,
  m: MethodSig,
  opts: { role?: MethodRef['role']; order?: number; active?: boolean } = {},
): MethodRef {
  const arity = m.params?.length ?? 0;
  return {
    // ★★★ v17：视图层的 id 用**可读形式**（`<unitId>#<name>`） ★★★
    //   与方法级链路（path.methodIds）的 id 保持一致 ——
    //   否则 `refs.get(mid)` 查不到，方法框丢签名。
    //   ★ 事实层（facts.json 的 methodEdges）仍用严格 id（带 arity）。
    id: `${unit.id}#${m.name}`,
    name: m.name,
    unitId: unit.id,
    arity,
    signature: methodSignatureOf(m),
    order: opts.order,
    role: opts.role,
    active: opts.active,
  };
}

/**
 * ★ 方法在源文件里的位置（0 起）。
 *
 *   UI 用它把高亮方法**放回原位** —— 切换接口时列表不重排。
 *   与 taxonomy/chains.ts 的 indexOfMethod 保持一致。
 */
export function indexOfMethod(unit: CodeUnit, name: string): number {
  const idx = (unit.methods ?? []).findIndex((m) => m.name === name);
  return idx === -1 ? 0 : idx;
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
 * ★ 与 web 插件的同名函数保持一致 ——
 *   `plugin/web/src/components/projectTree.ts` 里有一份**完全相同**的拷贝。
 *   （web 插件不 import 内核的实现 —— 复制一份而不是跨包依赖，
 *     理由同 `displayName` / `methodRefOf`。）
 */
export function isAccessorMethod(m: {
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
 * ★ 单元显示名。
 *
 *   ★ Java → 简单类名（`com.x.PoolService` → `PoolService`）
 *   ★ Python → 文件名（`src/api/router.py` → `router`）
 *
 *   与 taxonomy 层的 displayName 保持一致
 *   （复制一份，理由同上 —— views 层不依赖 taxonomy 层）。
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

/**
 * ★★★ v27：**入口框冗余判定** —— 「承载单元已有节点就别再立入口框」。
 *
 * ═══════════════════════════════════════════════════════════════════════
 * ★ 为什么要有这个
 *
 *   用户的原话（v27）：
 *     「实际只需要显示 `rc-node rc-layer-entry method`，
 *       而 `rc-node rc-layer-entry entry` 这个去掉就好了」
 *
 *   ★ 画布上「入口框（路由串）」和「承载它的 Controller 方法框」
 *     说的是**同一件事** ——「这个接口由这个方法实现」。
 *     两个框挤在入口层同一列，是纯粹的冗余。
 *
 *   ★ 路由信息**不丢** —— v19 已经把路由串并进方法框的 `sub`：
 *
 *       `routeOf` 索引 → 方法节点的 `sub: routes.join('  ·  ')`
 *
 * ═══════════════════════════════════════════════════════════════════════
 * ★ 判据
 *
 *   入口的**承载单元**（`entry.ownerUnitId`）在画布上已经有节点 → 入口框冗余。
 *
 *   ★ 为什么用「有没有节点」而不是「中心方法是不是这个 handler」：
 *
 *     v19 的判据是「中心方法 == 这个入口的 handler」——
 *       只在「选入口层方法」时才命中。
 *       选功能层/持久层方法时，上游的 `Controller#list` 是**另一个**方法，
 *       老判据不命中 → 多出入口框 ❌
 *
 *     v27 换成「承载单元有没有节点」——
 *       入口层 / 功能层 / 持久层**三种视角统一** ✅
 *
 *   ★ 唯一例外：**入口中心模式**（用户主动点了某个接口）。
 *     那时入口框是**中心**，是唯一承载路由串的地方 —— 必须保留。
 */
export function isRedundantEntryNode(
  nodes: Iterable<RelationNode>,
  entry: Entry,
  opts: { entryCenter?: unknown } = {},
): boolean {
  // ★ 入口中心模式 —— 入口框是中心，不算冗余
  if (opts.entryCenter) return false;

  const ownerUnitId = entry.ownerUnitId;
  if (!ownerUnitId) return false;

  for (const n of nodes) {
    if (n.kind !== 'method' && n.kind !== 'unit') continue;
    // ★ 方法节点的 id 是 `<unitId>#<method>` —— 要取前缀
    const nodeUnitId = n.kind === 'method' ? methodUnitIdOf(n.id) : n.id;
    // ★ 承载单元**已经有节点** → 入口框冗余
    if (nodeUnitId === ownerUnitId) return true;
  }
  return false;
}

/**
 * ★ 方法 id → 所属单元 id —— `PoolService#list` → `PoolService`。
 *
 *   方法 id 的格式是 `<unitId>#<method>`（可能带 `@arity`），
 *   而 `unitId` 本身不含 `#` —— 取**最后一个** `#` 之前的部分。
 */
function methodUnitIdOf(methodId: string): string {
  const idx = methodId.lastIndexOf('#');
  return idx < 0 ? methodId : methodId.slice(0, idx);
}

/**
 * 提取单元用于画布展示的属性字段：
 * 1) 优先使用 facts 层已采样的 unit.fields（数据体 PO/DTO/VO 等）；
 * 2) 非数据体单元从类级成员依赖 unit.deps（持有/字段注入/构造注入）投影成字段。
 */
export function unitFieldsOf(unit: CodeUnit): FieldSig[] {
  if (unit.fields?.length) return unit.fields;
  const deps = unit.deps ?? [];
  if (!deps.length) return [];

  const out: FieldSig[] = [];
  const seen = new Set<string>();
  for (const dep of deps) {
    if (
      dep.via !== '持有' &&
      dep.via !== '字段注入' &&
      dep.via !== '构造注入'
    ) {
      continue;
    }
    const type = dep.typeName?.trim();
    if (!type) continue;
    const rawName = dep.name?.trim();
    const name = rawName || `${type.charAt(0).toLowerCase()}${type.slice(1)}`;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      type,
      required: Boolean(dep.final),
      comment: dep.via,
    });
  }
  return out;
}

/** 非空时返回节点字段列表，空时返回 undefined 避免冗余载荷。 */
export function optionalFieldsOf(unit: CodeUnit): FieldSig[] | undefined {
  const fields = unitFieldsOf(unit);
  return fields.length ? fields : undefined;
}

/**
 * ★ 解析中心节点所需的上下文。
 */
export interface CenterContext {
  unitById: Map<string, CodeUnit>;
  entryById: Map<string, Entry>;
  tableByKey: Map<string, { key: string; columns?: unknown[] }>;
  chainsOfUnit: Map<string, string[]>;
  entryOfChain: Map<string, string>;
  /** ★ 表边的表名 —— 没有 tbls 快照时的兜底 */
  tableKeysFromLinks?: Set<string>;
  /** ★ v5：方法信息查找 */
  methodInfoOf?: (
    unitId: string,
    chainIds: string[] | undefined,
  ) => { method?: MethodRef; siblings?: MethodRef[] } | undefined;
}
