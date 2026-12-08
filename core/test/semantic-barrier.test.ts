import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import { role, type CodeUnit, type Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { MethodEdge } from '../src/kernel/ir/index.js';
import {
  DETAIL_RULES,
  DETAIL_HINT,
  DETAIL_LABEL,
  detailFromLegacy,
} from '../src/kernel/views/relations/detail.js';
import {
  defaultBarrierOf,
  callerClassCount,
  unitFanout,
  BARRIER_FANOUT_THRESHOLD,
} from '../src/kernel/views/relations/methodPath.js';
import {
  findEdge,
  findEdgeWithMethod,
  hasOnChainMethod,
  onChainSiblings,
} from './helpers/mergeClasses.js';

/**
 * ★★★ v16.2：**语义屏障** + **显示层级** 回归测试。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 要回归的 bug（用户原话）
 * ══════════════════════════════════════════════════════════════
 *
 *   「当前我点击一个接口方法，会显示一堆 controller 和对应方法，
 *     然后点一个 service 方法，也会显一堆接口方法和基础层类和方法」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 根因（实测 Attribution_Analysis 工程）
 * ══════════════════════════════════════════════════════════════
 *
 *   选 `AgentChatController#chat` → BFS 走到 40 个方法，
 *   里面有 **7 个 AgentChatController 自己的方法**
 *   和 **7 个 AgentModelController 的方法**。
 *
 *   它们是**穿过共享工具类**进来的：
 *
 *     AgentChatController#chat
 *          └─→ UserContext#requireUserId      ← 共享静态上下文工具
 *                └─→ AgentChatController#conversations  ❌
 *                └─→ AgentModelController#list         ❌
 *                └─→ UserController#assignRole         ❌
 *
 *   `UserContext.requireUserId()` 被全工程 **13 个 controller 方法**调用 ——
 *   「谁调用了我」= 13 个 controller，于是**整个工程的 controller 都被拉进来**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 修复：语义屏障（semantic barrier）
 * ══════════════════════════════════════════════════════════════
 *
 *   共享横切设施 / 数据体 **可以走到，但不能穿过**：
 *   · 可以走到 —— 它是链路的一环，应该显示
 *   · 不能穿过 —— 否则会扇出到全工程
 */

// ══════════════════════════════════════════════════════════
// 夹具 —— 复刻 Attribution_Analysis 的形状
// ══════════════════════════════════════════════════════════

const CHAT_CTRL = 'p:java:com.x.AgentChatController';
const MODEL_CTRL = 'p:java:com.x.AgentModelController';
const USER_CTRL = 'p:java:com.x.UserController';
const SVC = 'p:java:com.x.AgentConversationService';
const CFG_SVC = 'p:java:com.x.AgentModelConfigService';
const MAPPER = 'p:java:com.x.AgentConversationMapper';
const CLIENT = 'p:java:com.x.AgentServiceClient';
/** ★ 共享静态上下文工具 —— 噪声的根源 */
const USER_CONTEXT = 'p:java:com.x.UserContext';
/** ★ 共享响应包装 —— 同样被所有 controller 调用 */
const API_RESPONSE = 'p:java:com.x.ApiResponse';
const REQ = 'p:java:com.x.AgentChatRequest';
const PO = 'p:java:com.x.AgentConversationPO';
/** ★ 工具类 —— 被调用但**不在链路**上（只做挂载点） */
const DATE_UTIL = 'p:java:com.x.DateUtils';

const mkUnit = (
  id: string,
  r: ReturnType<typeof role>,
  kind: string,
  methods: CodeUnit['methods'] = [],
): CodeUnit => ({
  id,
  projectId: 'p',
  stack: 'java',
  role: r,
  fqn: id.replace('p:java:', ''),
  file: `src/${id.split('.').pop()}.java`,
  kind,
  belong: 'primary',
  methods: methods.length ? methods : undefined,
});

const units: CodeUnit[] = [
  // ★ 入口层 —— 每个 controller 有多个方法
  mkUnit(CHAT_CTRL, role('entry'), 'controller', [
    { name: 'chat', params: [{ name: 'req', type: 'AgentChatRequest' }], returns: 'String' },
    { name: 'conversations', params: [], returns: 'List<AgentChatVO>' },
    { name: 'messages', params: [], returns: 'List<AgentChatVO>' },
    { name: 'delete', params: [{ name: 'id', type: 'Long' }], returns: 'void' },
  ]),
  mkUnit(MODEL_CTRL, role('entry'), 'controller', [
    { name: 'list', params: [], returns: 'List<ModelVO>' },
    { name: 'create', params: [], returns: 'ModelVO' },
    { name: 'update', params: [], returns: 'ModelVO' },
    { name: 'delete', params: [], returns: 'void' },
  ]),
  mkUnit(USER_CTRL, role('entry'), 'controller', [
    { name: 'assignRole', params: [], returns: 'void' },
  ]),
  // ★ 功能层
  mkUnit(SVC, role('function'), 'service', [
    {
      name: 'chat',
      params: [{ name: 'req', type: 'AgentChatRequest' }],
      returns: 'String',
      calls: [
        { target: 'requireUserId', receiver: 'UserContext', args: [] },
        { target: 'insertUserMessage', receiver: 'AgentConversationService', args: [] },
        // ★ 工具类 —— 不在链路上 → 支撑层挂载点
        { target: 'format', receiver: 'DateUtils', args: [] },
      ],
    },
    { name: 'insertUserMessage', params: [], returns: 'void' },
    { name: 'loadHistory', params: [], returns: 'List<AgentMessagePO>' },
  ]),
  mkUnit(CFG_SVC, role('function'), 'service', [
    { name: 'resolveForChat', params: [], returns: 'AgentModelConfig' },
  ]),
  // ★ 基础层
  mkUnit(MAPPER, role('foundation'), 'repository', [
    { name: 'insert', params: [], returns: 'int' },
    { name: 'updateById', params: [], returns: 'int' },
  ]),
  mkUnit(CLIENT, role('foundation'), 'client', [{ name: 'stream', params: [], returns: 'void' }]),
  // ★★★ 共享横切设施（无层支撑层）—— 噪声根源
  mkUnit(USER_CONTEXT, role('support'), 'support', [
    { name: 'requireUserId', params: [], returns: 'Integer' },
  ]),
  mkUnit(API_RESPONSE, role('support'), 'support', [{ name: 'ok', params: [], returns: 'Object' }]),
  // ★ 工具类 —— 不在链路上，但被 service 方法调用（→ 支撑层挂载点）
  mkUnit(DATE_UTIL, role('support'), 'support', [{ name: 'format', params: [], returns: 'String' }]),
  // ★ 数据体
  mkUnit(REQ, role('data'), 'dto', [
    { name: 'getMessage', params: [], returns: 'String' },
    { name: 'getConversationId', params: [], returns: 'Long' },
  ]),
  mkUnit(PO, role('data'), 'po', [
    { name: 'getId', params: [], returns: 'Long' },
    { name: 'setTitle', params: [], returns: 'void' },
  ]),
];

const entries: Entry[] = [
  {
    id: 'e-chat',
    projectId: 'p',
    stack: 'java',
    kind: 'http',
    label: 'POST /api/agent/chat',
    path: '/api/agent/chat',
    method: 'POST',
    ownerUnitId: CHAT_CTRL,
    handler: 'chat',
    directUnitIds: [],
  },
];

const links: Link[] = [];

/**
 * ★★★ 关键：方法级边 —— **共享工具被 13 个 controller 方法调用**。
 *
 *   这正是实测中噪声的来源。
 */
const methodEdges: MethodEdge[] = [
  { from: `${CHAT_CTRL}#chat`, to: `${SVC}#chat`, confidence: 0.9, via: 'resolved' },
  { from: `${CHAT_CTRL}#chat`, to: `${USER_CONTEXT}#requireUserId`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#chat`, to: `${SVC}#insertUserMessage`, confidence: 0.95, via: 'resolved' },
  { from: `${SVC}#chat`, to: `${CFG_SVC}#resolveForChat`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#chat`, to: `${CLIENT}#stream`, confidence: 0.8, via: 'resolved' },
  { from: `${SVC}#insertUserMessage`, to: `${MAPPER}#insert`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#loadHistory`, to: `${MAPPER}#updateById`, confidence: 0.9, via: 'resolved' },

  // ★★★ **扇出源** —— UserContext 被所有 controller 方法调用
  { from: `${CHAT_CTRL}#conversations`, to: `${USER_CONTEXT}#requireUserId`, confidence: 0.9, via: 'resolved' },
  { from: `${CHAT_CTRL}#messages`, to: `${USER_CONTEXT}#requireUserId`, confidence: 0.9, via: 'resolved' },
  { from: `${CHAT_CTRL}#delete`, to: `${USER_CONTEXT}#requireUserId`, confidence: 0.9, via: 'resolved' },
  { from: `${MODEL_CTRL}#list`, to: `${USER_CONTEXT}#requireUserId`, confidence: 0.9, via: 'resolved' },
  { from: `${MODEL_CTRL}#create`, to: `${USER_CONTEXT}#requireUserId`, confidence: 0.9, via: 'resolved' },
  { from: `${MODEL_CTRL}#update`, to: `${USER_CONTEXT}#requireUserId`, confidence: 0.9, via: 'resolved' },
  { from: `${MODEL_CTRL}#delete`, to: `${USER_CONTEXT}#requireUserId`, confidence: 0.9, via: 'resolved' },
  { from: `${USER_CTRL}#assignRole`, to: `${USER_CONTEXT}#requireUserId`, confidence: 0.9, via: 'resolved' },

  // ★ ApiResponse 同理 —— 所有 controller 都调
  { from: `${CHAT_CTRL}#conversations`, to: `${API_RESPONSE}#ok`, confidence: 0.9, via: 'resolved' },
  { from: `${MODEL_CTRL}#list`, to: `${API_RESPONSE}#ok`, confidence: 0.9, via: 'resolved' },

  // ★ 数据体的 getter/setter 被 service 调用
  { from: `${SVC}#chat`, to: `${REQ}#getMessage`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#insertUserMessage`, to: `${PO}#setTitle`, confidence: 0.9, via: 'resolved' },
];

const opts = { units, links, entries, chains: [], methodEdges, tables: [] };

// ══════════════════════════════════════════════════════════
// ① 语义屏障 —— BFS 不穿过共享横切设施
// ══════════════════════════════════════════════════════════

describe('★ v16.2 语义屏障 —— 不穿过共享横切设施', () => {
  it('★ 选 controller 方法 —— 不再拉进其它 controller 的方法', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★★ 核心回归：没有屏障时，这些全都会进来
    //   ★ v30：类去重后，节点是**类级**的 ——
    //     「拉进来」= 这个类出现在画布上。
    expect(ids).not.toContain(MODEL_CTRL);
    expect(ids).not.toContain(USER_CTRL);
  });

  it('★ 选 controller 方法 —— 不再拉进自己 Controller 的兄弟方法', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;

    // ★★ 核心回归：`conversations` / `messages` / `delete`
    //   都是通过 `UserContext` 扇进来的，不是 chat 真正调的
    //
    // ★ v30：它们不再是**独立的节点**，而是同一个类框里的**灰显槽位** ——
    //   所以判据从「没有这个节点」变成「这个方法**不在链路上**」。
    const node = v.nodes.find((n) => n.id === CHAT_CTRL)!;
    expect(node).toBeDefined();
    // ★ 兄弟方法都在框里（灰显占位）
    expect(onChainSiblings(node)).not.toContain('conversations');
    expect(onChainSiblings(node)).not.toContain('messages');
    expect(onChainSiblings(node)).not.toContain('delete');
    expect(hasOnChainMethod(v, CHAT_CTRL, 'conversations')).toBe(false);
    expect(hasOnChainMethod(v, CHAT_CTRL, 'messages')).toBe(false);
    expect(hasOnChainMethod(v, CHAT_CTRL, 'delete')).toBe(false);
  });

  it('★ 共享工具本身**仍然显示**（它是链路的一环）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const ids = v.nodes.map((n) => n.id);
    // ★ v30：共享工具也是一个**类框** —— `UserContext`
    expect(ids).toContain(USER_CONTEXT);
    // ★ 它的方法在框里，而且是**链路上**的
    expect(hasOnChainMethod(v, USER_CONTEXT, 'requireUserId')).toBe(true);
  });

  it('★ 共享工具被标记为 barrier（UI 画成淡色虚线框）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const node = v.nodes.find((n) => n.id === USER_CONTEXT);
    expect(node).toBeDefined();
    expect(node!.trunk).toBe('barrier');
  });

  it('★ 真正的链路环节标记为 chain', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const node = v.nodes.find((n) => n.id === SVC);
    expect(node).toBeDefined();
    expect(node!.trunk).toBe('chain');
  });

  it('★ 选 service 方法 —— 上游只有一个入口 controller', () => {
    const v = buildRelations(`${SVC}#chat`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★ 入口只有 AgentChatController#chat
    expect(ids).toContain(CHAT_CTRL);
    expect(hasOnChainMethod(v, CHAT_CTRL, 'chat')).toBe(true);
    // ★ 不该有别的 controller
    expect(ids).not.toContain(MODEL_CTRL);
    expect(ids).not.toContain(USER_CTRL);
    // ★ 自己的兄弟方法也不在链路上
    expect(hasOnChainMethod(v, CHAT_CTRL, 'conversations')).toBe(false);
  });

  it('★ 选 service 方法 —— 下游基础层仍然完整', () => {
    const v = buildRelations(`${SVC}#chat`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★ 屏障不能把「真实下游」也挡掉
    expect(ids).toContain(MAPPER);
    expect(ids).toContain(CLIENT);
    expect(ids).toContain(CFG_SVC);
    // ★ 方法级信息也还在
    expect(hasOnChainMethod(v, MAPPER, 'insert')).toBe(true);
    expect(hasOnChainMethod(v, CLIENT, 'stream')).toBe(true);
    expect(hasOnChainMethod(v, CFG_SVC, 'resolveForChat')).toBe(true);
  });

  it('★ v19：入口层方法**不再挂入口框**（路由串进副标题）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    // ★ v19 减法 —— 选的方法本身就是 handler，
    //   入口框和它说的是同一件事，**只保留方法框**。
    expect(v.entries).toHaveLength(0);

    // ★ 路由串并进方法框的副标题 —— 信息没丢
    //   ★ v30：框是**类框**，id 是类级的
    const center = v.nodes.find((n) => n.id === CHAT_CTRL)!;
    expect(center.sub).toContain('POST /api/agent/chat');
  });
});

// ══════════════════════════════════════════════════════════
// ①b 专属协作者不是屏障 —— 扇出度低时必须留在链路上
// ══════════════════════════════════════════════════════════

describe('★ v16.2 专属协作者 —— 低扇出时仍是链路一环', () => {
  it('★ 只被一个类调用的转换器 —— 留在链路上，不是 barrier', () => {
    // ★ 夹具里 AgentModelConfigService 只被 AgentConversationService 调用
    //   （扇出 1）→ 它是「专属协作者」，必须正常出现在链路上。
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const node = v.nodes.find((n) => n.id === CFG_SVC);

    expect(node).toBeDefined();
    // ★ 不是屏障
    expect(node!.trunk).not.toBe('barrier');
    // ★ 是链路的正常一环
    expect(node!.trunk).toBe('chain');
  });

  it('★ 专属协作者的下游也照样能走到（屏障没挡住）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const ids = v.nodes.map((n) => n.id);
    // ★ AgentModelConfigService → 它的方法在链路上
    expect(ids).toContain(CFG_SVC);
    expect(hasOnChainMethod(v, CFG_SVC, 'resolveForChat')).toBe(true);
    // ★ Client 也是低扇出的专属协作者
    expect(ids).toContain(CLIENT);
    expect(hasOnChainMethod(v, CLIENT, 'stream')).toBe(true);
  });
});

// ══════════════════════════════════════════════════════════
// ② 屏障判据
// ══════════════════════════════════════════════════════════

describe('★ v16.2 屏障判据 —— defaultBarrierOf', () => {
  it('★ 有层的单元（入口/功能/基础）不是屏障', () => {
    expect(defaultBarrierOf(units.find((u) => u.id === CHAT_CTRL)!)).toBe(false);
    expect(defaultBarrierOf(units.find((u) => u.id === SVC)!)).toBe(false);
    expect(defaultBarrierOf(units.find((u) => u.id === MAPPER)!)).toBe(false);
  });

  it('★ 无层支撑层是屏障（共享横切设施）', () => {
    expect(defaultBarrierOf(units.find((u) => u.id === USER_CONTEXT)!)).toBe(true);
    expect(defaultBarrierOf(units.find((u) => u.id === API_RESPONSE)!)).toBe(true);
  });

  it('★ 无层数据体是屏障', () => {
    expect(defaultBarrierOf(units.find((u) => u.id === REQ)!)).toBe(true);
    expect(defaultBarrierOf(units.find((u) => u.id === PO)!)).toBe(true);
  });
});

// ══════════════════════════════════════════════════════════
// ② 扇出度 —— 单元级的最大扇出
// ══════════════════════════════════════════════════════════

describe('★ v16.2 扇出度 —— 单元级取最大值', () => {
  it('★ callerClassCount —— 按**类**去重（不是按方法）', () => {
    // ★ 同一个类的两个方法调用同一个方法 → 只算 1 个类
    const edges = [
      { from: 'A#x', to: 'T#m' },
      { from: 'A#y', to: 'T#m' },
      { from: 'B#z', to: 'T#m' },
    ];
    expect(callerClassCount('T#m', edges)).toBe(2);
  });

  it('★ unitFanout —— 取该单元**所有方法的最大值**', () => {
    // ★ 实测陷阱：UserContext 的 `set` 只有 1 个调用类，
    //   但 `requireUserId` 有 3 个 —— 必须取最大值。
    const uc = mkUnit('T', role('support'), 'support', [
      { name: 'set', params: [], returns: 'void' },
      { name: 'requireUserId', params: [], returns: 'Integer' },
    ]);
    const edges = [
      { from: 'A#x', to: 'T#set' },
      { from: 'B#y', to: 'T#set' },
      { from: 'A#p', to: 'T#requireUserId' },
      { from: 'B#q', to: 'T#requireUserId' },
      { from: 'C#r', to: 'T#requireUserId' },
    ];
    // ★ `requireUserId` 有 3 个调用类 → 单元扇出 = 3
    expect(callerClassCount('T#requireUserId', edges)).toBe(3);
    expect(unitFanout(uc, edges)).toBe(3);
  });

  it('★ 只被一个类调用的转换器 —— 扇出 1，不是公共设施', () => {
    const conv = mkUnit('C', role('support'), 'support', [
      { name: 'toVO', params: [], returns: 'PoolVO' },
    ]);
    const edges = [{ from: 'S#list', to: 'C#toVO' }];
    expect(unitFanout(conv, edges)).toBe(1);
    expect(unitFanout(conv, edges) >= BARRIER_FANOUT_THRESHOLD).toBe(false);
  });

  it('★ 阈值常量是 3', () => {
    expect(BARRIER_FANOUT_THRESHOLD).toBe(3);
  });
});

// ══════════════════════════════════════════════════════════
// ③ 显示层级（新的一轴）
// ══════════════════════════════════════════════════════════

describe('★ v16.2 显示层级 —— 四档定义', () => {
  it('★ 四档都有标签和说明', () => {
    for (const d of ['chain', 'flow', 'class', 'full'] as const) {
      expect(DETAIL_LABEL[d]).toBeTruthy();
      expect(DETAIL_HINT[d]).toBeTruthy();
      expect(DETAIL_RULES[d]).toBeDefined();
    }
  });

  it('★ chain —— 方法框，无数据体无支撑层', () => {
    expect(DETAIL_RULES.chain.nodeKind).toBe('method');
    expect(DETAIL_RULES.chain.data).toBe(false);
    expect(DETAIL_RULES.chain.support).toBe(false);
  });

  it('★ flow —— 方法框 + 数据体，无支撑层', () => {
    expect(DETAIL_RULES.flow.nodeKind).toBe('method');
    expect(DETAIL_RULES.flow.data).toBe(true);
    expect(DETAIL_RULES.flow.support).toBe(false);
  });

  it('★ class —— 类框，无数据体无支撑层', () => {
    expect(DETAIL_RULES.class.nodeKind).toBe('class');
    expect(DETAIL_RULES.class.data).toBe(false);
    expect(DETAIL_RULES.class.support).toBe(false);
  });

  it('★ full —— 类框 + 数据体 + 支撑层', () => {
    expect(DETAIL_RULES.full.nodeKind).toBe('class');
    expect(DETAIL_RULES.full.data).toBe(true);
    expect(DETAIL_RULES.full.support).toBe(true);
  });
});

describe('★ v16.2 显示层级 —— 旧参数映射', () => {
  it('★ granularity=class + density=compact → class', () => {
    expect(detailFromLegacy('compact', 'class')).toBe('class');
  });

  it('★ granularity=class + density=full → full', () => {
    expect(detailFromLegacy('full', 'class')).toBe('full');
  });

  it('★ granularity=method + density=compact → chain', () => {
    expect(detailFromLegacy('compact', 'method')).toBe('chain');
  });

  it('★ granularity=method + density=standard → flow', () => {
    expect(detailFromLegacy('standard', 'method')).toBe('flow');
  });

  it('★ granularity=method + density=full → full', () => {
    expect(detailFromLegacy('full', 'method')).toBe('full');
  });

  it('★ granularity=mixed + density=standard → flow', () => {
    expect(detailFromLegacy('standard', 'mixed')).toBe('flow');
  });
});

// ══════════════════════════════════════════════════════════
// ④ 显示层级 —— 各档的实际效果
// ══════════════════════════════════════════════════════════

describe('★ v16.2 显示层级 —— 各档实际效果', () => {
  it('★ chain 档 —— 类节点，且无挂载点（无数据体/支撑层）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, { ...opts, detail: 'chain' })!;
    // ★★★ v30：类去重**无条件生效** —— 画布上的框恒定是**类框**
    //   （`kind === 'unit'`），不再是「一个方法一个框」。
    expect(v.nodes.every((n) => n.kind === 'unit')).toBe(true);
    expect(v.mounts ?? []).toHaveLength(0);
  });

  it('★ flow 档 —— 类节点 + 数据体挂载点', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, { ...opts, detail: 'flow' })!;
    const mounts = v.mounts ?? [];
    // ★★★ v28：数据体挂载对象也作为**类框**出现 ★★★
    //   （没有它 → 画布上数据体既没有框、也没有连线）
    // ★★★ v30：类去重**无条件生效** —— 所有框都是**类框**，
    //   不再区分「方法框」和「类框」。
    expect(v.nodes.every((n) => n.kind === 'unit')).toBe(true);
    expect(mounts.length).toBeGreaterThan(0);
    // ★ 只有数据体，没有支撑层
    expect(mounts.some((m) => m.domain === 'data')).toBe(true);
    expect(mounts.some((m) => m.domain === 'support')).toBe(false);
    // ★ 节点和挂载**成对**
    for (const m of mounts) {
      expect(v.nodes.some((n) => n.id === m.unitId)).toBe(true);
    }
  });

  it('★ class 档 —— 类节点（方法聚进类框）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, { ...opts, detail: 'class' })!;
    expect(v.nodes.some((n) => n.kind === 'unit')).toBe(true);
    // ★ 类档没有挂载点
    expect(v.mounts ?? []).toHaveLength(0);
  });

  it('★ full 档 —— 类节点 + 数据体 + 支撑层', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, { ...opts, detail: 'full' })!;
    expect(v.nodes.some((n) => n.kind === 'unit')).toBe(true);
    const mounts = v.mounts ?? [];
    expect(mounts.some((m) => m.domain === 'data')).toBe(true);
    expect(mounts.some((m) => m.domain === 'support')).toBe(true);
  });

  it('★ 屏障规则在所有档位都生效（class 档也不该拉进别的 controller）', () => {
    for (const detail of ['chain', 'flow', 'class', 'full'] as const) {
      const v = buildRelations(`${CHAT_CTRL}#chat`, { ...opts, detail })!;
      const ids = v.nodes.map((n) => n.id);
      // ★ v30：类去重后，节点是类级的 ——
      //   别的 controller 整个**类**都不该出现在画布上。
      expect(ids).not.toContain(MODEL_CTRL);
      expect(ids).not.toContain(USER_CTRL);
    }
  });
});

// ══════════════════════════════════════════════════════════
// ⑤ 类上下文 —— 「显示的是方法对应的类包含着方法」
// ══════════════════════════════════════════════════════════

describe('★ v16.2 类上下文 —— 方法节点带 classLabel', () => {
  it('★ 类节点带 classLabel（所属类名）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    // ★ v30：框是**类框**，id 是类级的
    const node = v.nodes.find((n) => n.id === SVC);
    expect(node).toBeDefined();
    expect(node!.classLabel).toBe('AgentConversationService');
    // ★ 中心方法仍在 `method` 上
    expect(node!.method?.name).toBe('chat');
  });

  it('★ classLabel 和 label 一致（label 就是类名）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const node = v.nodes.find((n) => n.id === SVC);
    expect(node!.classLabel).toBe(node!.label);
  });
});

// ══════════════════════════════════════════════════════════
// ⑥ v30：**类去重** —— 一个类一个框，方法进槽位
// ══════════════════════════════════════════════════════════

describe('★ v30 类去重 —— 一个类一个框，方法进槽位', () => {
  it('★ 同类的两个方法合并成**一个**节点（不再两个框）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★★ 核心断言：`AgentConversationService` 只有一个框
    expect(ids.filter((id) => id === SVC)).toHaveLength(1);
    // ★ 节点 id 是**类级**的 —— 不带 `#`
    expect(ids.some((id) => id.includes('#'))).toBe(false);
  });

  it('★ 同类的两个方法合并进**同一个框的两个槽位**', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const node = v.nodes.find((n) => n.id === SVC)!;
    expect(node).toBeDefined();

    // ★ 中心方法 `chat` 在 `method` 上（带 active）
    expect(node.method?.name).toBe('chat');
    expect(node.method?.active).toBe(true);
    // ★ 链路上出现过的 `insertUserMessage` 是兄弟槽位（带 onChain）
    expect(hasOnChainMethod(v, SVC, 'insertUserMessage')).toBe(true);
    expect(onChainSiblings(node)).toContain('insertUserMessage');
    // ★ 同文件的其它方法（`loadHistory`）灰显 —— 不在链路上
    expect(hasOnChainMethod(v, SVC, 'loadHistory')).toBe(false);
  });

  it('★ 类内自调用记到 selfRefs（不画成「自己连自己」的边）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const node = v.nodes.find((n) => n.id === SVC)!;

    // ★ `chat() → insertUserMessage()` 是类内协作
    // ★★★ v31：**结构化** —— `{ from, to }`
    expect(node.selfRefs).toBeDefined();
    expect(node.selfRefs!.some((r) => r.from === 'chat' && r.to === 'insertUserMessage')).toBe(
      true,
    );
    // ★ 不存在「自己连自己」的边
    expect(findEdge(v, SVC, SVC)).toBeUndefined();
  });

  it('★ 跨类边保留**方法级信息**（`from` / `to`）', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;

    // ★ `AgentConversationService → AgentConversationMapper`
    //   边上带着「哪个方法调的、调的哪个方法」
    const edge = findEdgeWithMethod(v, SVC, MAPPER, 'insertUserMessage', 'insert');
    expect(edge).toBeDefined();
    expect(edge!.method).toEqual({ from: 'insertUserMessage', to: 'insert' });
  });

  it('★ 类的**不同方法**合并后，同一个类对只保留**第一条**方法级信息', () => {
    const v = buildRelations(`${CHAT_CTRL}#chat`, opts)!;
    const edge = findEdge(v, CHAT_CTRL, SVC);

    expect(edge).toBeDefined();
    // ★ 端点是**类 id**
    expect(edge!.from).toBe(CHAT_CTRL);
    expect(edge!.to).toBe(SVC);
    // ★ 边只带一条方法级信息
    expect(edge!.method).toBeDefined();
  });
});
