import { describe, expect, it } from 'vitest';
import { buildRelations } from '../src/kernel/views/relations.js';
import {
  classifyMethodKind,
  coreMethodsOfHelper,
  type MethodKindContext,
} from '../src/kernel/taxonomy/helper.js';
import {
  classifyMethods,
  applyMethodClassification,
  summarizeMethodRoles,
} from '../src/kernel/taxonomy/methodRoles.js';
import { createProfileContext } from '../src/kernel/taxonomy/profiles/index.js';
import { buildTypeIndex } from '../src/kernel/taxonomy/methodEdges.js';
import { mergeInterfaceImpls } from '../src/kernel/taxonomy/implMerge.js';
import { role, type CodeUnit, type Entry, type MethodEdge } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import {
  findEdge,
  findEdgeWithMethod,
  hasOnChainMethod,
  methodNamesOf,
} from './helpers/mergeClasses.js';

/**
 * ════════════════════════════════════════════════════════════
 * ★★★ v26：**核心方法 vs 辅助方法**
 * ════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 用户的需求（原文）
 * ══════════════════════════════════════════════════════════════
 *
 *   「可以说，根据调用关系链路，首先区分入口、功能、持久层中的
 *     **辅助方法**和**核心方法**，工程目录和画布中对应类中的方法显示效果也不同，
 *     然后点击某个辅助方法时，实际显示**辅助方法关联的核心方法的链路**」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 复刻的真实案例（Attribution_Analysis · QuantConfigService）
 * ══════════════════════════════════════════════════════════════
 *
 *   ```java
 *   @Override                                        ← 核心方法（对外契约）
 *   public List<Map<String, Object>> listBars() {
 *     return listRows(() -> quantClient.configBars(), "configBars");
 *   }                                                ← ↑ 辅助方法（内部细节）
 *
 *   private List<Map<String, Object>> listRows(...) { ... }
 *   ```
 *
 * ★ 要回归的四件事：
 *   ① `private` 方法被识别为辅助方法
 *   ② 辅助方法**不参与**类级汇总投票
 *   ③ 点辅助方法 → 画布显示**核心方法的链路**
 *   ④ 树 / 画布能区分核心与辅助方法
 */

// ══════════════════════════════════════════════════════════
// 夹具
// ══════════════════════════════════════════════════════════

const CTRL = 'p:java:com.x.QuantConfigController';
const SVC = 'p:java:com.x.QuantConfigService';
const CLIENT = 'p:java:com.x.QuantClient';
const CALL = 'p:java:com.x.QuantCall';

/**
 * ★ Service —— 接口 + 实现合并后的形态。
 *
 * ★ 关键：4 个 private 辅助方法 + 2 个 public 核心方法。
 */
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
  // ── 入口层 ──
  mkUnit(CTRL, role('entry'), 'controller', [
    {
      name: 'listBars',
      params: [],
      returns: 'List<Map<String,Object>>',
      annotations: ['GetMapping'],
      calls: [{ target: 'listBars', receiver: 'QuantConfigService', args: [] }],
    },
  ]),
  // ── 功能层 —— 2 个核心方法 + 4 个 private 辅助方法 ──
  //   ★ roleSource='fact' —— 真实扫描里 `@Service` 就是**注解事实**
  //     （`roleOfClass` → 规则包 → `role('function', 'fact')`）。
  mkUnit(SVC, role('function', 'fact'), 'service', [
    {
      name: 'listBars',
      params: [],
      returns: 'List<Map<String,Object>>',
      visibility: 'public',
      calls: [
        { target: 'listRows', receiver: undefined, owner: undefined, self: true, args: [] },
        { target: 'configBars', receiver: 'QuantClient', args: [] },
      ],
    },
    {
      name: 'listFactors',
      params: [],
      returns: 'List<Map<String,Object>>',
      visibility: 'public',
      calls: [
        { target: 'listRows', receiver: undefined, owner: undefined, self: true, args: [] },
        { target: 'configFactors', receiver: 'QuantClient', args: [] },
      ],
    },
    // ★ 4 个 private 辅助方法 —— 它们不表达「这个类在做什么」
    {
      name: 'listRows',
      params: [],
      returns: 'List<Map<String,Object>>',
      visibility: 'private',
      calls: [{ target: 'invoke', receiver: 'QuantCall', args: [] }],
    },
    {
      name: 'saveOne',
      params: [],
      returns: 'Map<String,Object>',
      visibility: 'private',
      calls: [{ target: 'invoke', receiver: 'QuantCall', args: [] }],
    },
    {
      name: 'invokeVoid',
      params: [],
      returns: 'void',
      visibility: 'private',
      calls: [{ target: 'invoke', receiver: 'QuantCall', args: [] }],
    },
    {
      name: 'blankToNull',
      params: [],
      returns: 'String',
      visibility: 'private',
    },
  ]),
  // ── 基础层·远程（@FeignClient）──
  mkUnit(CLIENT, role('foundation', 'storage'), 'class', [
    { name: 'configBars', params: [], returns: 'Map<String,Object>', visibility: 'public' },
    { name: 'configFactors', params: [], returns: 'Map<String,Object>', visibility: 'public' },
  ]),
  // ── 支撑层 ──
  mkUnit(CALL, role('support'), 'support', [
    { name: 'invoke', params: [], returns: 'Map<String,Object>', visibility: 'public' },
  ]),
];

const entries: Entry[] = [
  {
    id: 'e-bars',
    projectId: 'p',
    stack: 'java',
    kind: 'http',
    label: 'GET /api/quant/bars',
    path: '/api/quant/bars',
    method: 'GET',
    ownerUnitId: CTRL,
    handler: 'listBars',
    directUnitIds: [],
  },
];

const links: Link[] = [
  { from: CTRL, to: SVC, kind: 'code', confidence: 1 },
  { from: SVC, to: CLIENT, kind: 'code', confidence: 1 },
  { from: SVC, to: CALL, kind: 'code', confidence: 1 },
];

/**
 * ★ 方法级边 —— 复刻真实扫描结果。
 *
 * ★ 关键：
 *   · `listBars` → `listRows` 是**同类调用**（`self: true`）
 *   · `listBars` → `configBars` 是**调远程客户端**（真实链路末端）
 */
const methodEdges: MethodEdge[] = [
  { from: `${CTRL}#listBars`, to: `${SVC}#listBars`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#listBars`, to: `${SVC}#listRows`, confidence: 0.95, via: 'resolved' },
  { from: `${SVC}#listFactors`, to: `${SVC}#listRows`, confidence: 0.95, via: 'resolved' },
  { from: `${SVC}#listBars`, to: `${CLIENT}#configBars`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#listFactors`, to: `${CLIENT}#configFactors`, confidence: 0.9, via: 'resolved' },
  { from: `${SVC}#listRows`, to: `${CALL}#invoke`, confidence: 0.9, via: 'resolved' },
];

const opts = { units, links, entries, chains: [], methodEdges, tables: [] };

const kindCtx: MethodKindContext = { units, methodEdges };

// ══════════════════════════════════════════════════════════
// ① 核心 / 辅助 判定
// ══════════════════════════════════════════════════════════

describe('★ v26 核心方法 vs 辅助方法 —— 判定', () => {
  const svc = units.find((u) => u.id === SVC)!;

  it('★ private 方法 → 辅助方法', () => {
    const listRows = svc.methods!.find((m) => m.name === 'listRows')!;
    expect(classifyMethodKind(listRows, svc, kindCtx)).toBe('helper');
  });

  it('★ public 方法 → 核心方法', () => {
    const listBars = svc.methods!.find((m) => m.name === 'listBars')!;
    expect(classifyMethodKind(listBars, svc, kindCtx)).toBe('core');
  });

  it('★ 带注解的 private 方法 → 核心方法（Spring 允许 private handler）', () => {
    const ctrl = units.find((u) => u.id === CTRL)!;
    const handler = ctrl.methods!.find((m) => m.name === 'listBars')!;
    //   ★ 模拟一个 private 的 handler 方法
    const privateHandler = { ...handler, visibility: 'private' as const };
    expect(classifyMethodKind(privateHandler, ctrl, kindCtx)).toBe('core');
  });

  it('★ 带 @SuppressWarnings 的 private 方法 → **仍是辅助方法**', () => {
    //   ★ 真实案例（QuantConfigServiceImpl）：
    //
    //     @SuppressWarnings("unchecked")
    //     private List<Map<String, Object>> listRows(...) { ... }
    //
    //   ★ `@SuppressWarnings` 是**编译器提示**（关警告），
    //     不是**行为声明** —— 不影响方法的角色。
    //   ★ 一刀切「任何注解 → 核心」会把它漏掉 ❌
    const svc = units.find((u) => u.id === SVC)!;
    const withSuppress = {
      name: 'listRows',
      params: [],
      returns: 'List<Map<String,Object>>',
      visibility: 'private' as const,
      annotations: ['SuppressWarnings'],
    };
    expect(classifyMethodKind(withSuppress, svc, kindCtx)).toBe('helper');
  });

  it('★ 带 @Transactional 的 private 方法 → 核心方法（行为性注解）', () => {
    const svc = units.find((u) => u.id === SVC)!;
    const withTransactional = {
      name: 'listRows',
      params: [],
      returns: 'void',
      visibility: 'private' as const,
      annotations: ['Transactional'],
    };
    expect(classifyMethodKind(withTransactional, svc, kindCtx)).toBe('core');
  });

  it('★ 接口上的方法 → 全是核心方法（哪怕是 private）', () => {
    const iface: CodeUnit = {
      ...svc,
      kind: 'interface',
      methods: [{ name: 'x', params: [], visibility: 'private' }],
    };
    const x = iface.methods![0]!;
    expect(classifyMethodKind(x, iface, kindCtx)).toBe('core');
  });

  it('★ 没有可见性信息的方法 → 核心方法（保守：宁缺毋滥）', () => {
    const noVis = { name: 'unknown', params: [] };
    expect(classifyMethodKind(noVis, svc, kindCtx)).toBe('core');
  });

  it('★ protected 但只被同类调用 → 辅助方法（拓扑判据）', () => {
    //   ★ 一个 protected 方法，只被自己类里的方法调，外面没人调
    //     → 它对外**不暴露** → 是「本类专用」的内部细节 → 辅助方法
    const local: CodeUnit = {
      ...svc,
      methods: [
        { name: 'caller', params: [], visibility: 'public' },
        { name: 'onlyLocal', params: [], visibility: 'protected' },
      ],
    };
    const localCtx: MethodKindContext = {
      units: [local],
      methodEdges: [
        { from: `${local.id}#caller`, to: `${local.id}#onlyLocal`, confidence: 0.95, via: 'resolved' },
      ],
    };
    const onlyLocal = local.methods![1]!;
    expect(classifyMethodKind(onlyLocal, local, localCtx)).toBe('helper');
  });

  it('★ public 只被同类调用 → **仍是核心方法**（宁缺毋滥）', () => {
    //   ★ 真实反例（PoolService#memberCounts）：
    //     它是 `public`（对外承诺），只是当前工程里没人从外面调。
    //     判成辅助方法 → 点它会重定向走，中心不再是它 ❌
    const local: CodeUnit = {
      ...svc,
      methods: [
        { name: 'caller', params: [], visibility: 'public' },
        { name: 'publicButLocalOnly', params: [], visibility: 'public' },
      ],
    };
    const localCtx: MethodKindContext = {
      units: [local],
      methodEdges: [
        { from: `${local.id}#caller`, to: `${local.id}#publicButLocalOnly`, confidence: 0.95, via: 'resolved' },
      ],
    };
    const target = local.methods![1]!;
    expect(classifyMethodKind(target, local, localCtx)).toBe('core');
  });
});

// ══════════════════════════════════════════════════════════
// ② 辅助方法 → 核心方法 的映射
// ══════════════════════════════════════════════════════════

describe('★ v26 辅助方法 → 关联的核心方法', () => {
  const svc = units.find((u) => u.id === SVC)!;

  it('★ listRows 的核心调用者是 listBars / listFactors', () => {
    const listRows = svc.methods!.find((m) => m.name === 'listRows')!;
    const cores = coreMethodsOfHelper(listRows, svc, kindCtx);
    expect(cores.sort()).toEqual([`${SVC}#listBars`, `${SVC}#listFactors`].sort());
  });

  it('★ 孤儿辅助方法 → 没有核心调用者（调用方要回退）', () => {
    const blankToNull = svc.methods!.find((m) => m.name === 'blankToNull')!;
    expect(coreMethodsOfHelper(blankToNull, svc, kindCtx)).toEqual([]);
  });
});

// ══════════════════════════════════════════════════════════
// ③ 辅助方法不参与类级汇总投票
// ══════════════════════════════════════════════════════════

describe('★ v26 辅助方法不参与类级汇总投票', () => {
  it('★ private 辅助方法**照样分类**，但标上 helper', () => {
    const profileCtx = createProfileContext(['java']);
    const roles = classifyMethods({
      units,
      entries,
      ctx: profileCtx,
      index: buildTypeIndex(units),
    });
    const svcRoles = roles.get(SVC)!;

    // ★ 核心方法在表里
    expect(svcRoles['listBars']).toBeDefined();
    expect(svcRoles['listFactors']).toBeDefined();

    // ★ ★ private 辅助方法**也在**表里 ——
    //   「分类照做」—— 它是什么层，仍然是有效信息
    expect(svcRoles['listRows']).toBeDefined();
    expect(svcRoles['saveOne']).toBeDefined();
    expect(svcRoles['invokeVoid']).toBeDefined();
    expect(svcRoles['blankToNull']).toBeDefined();

    // ★ 但都标上了 `helper: true`
    expect(svcRoles['listRows']!.helper).toBe(true);
    expect(svcRoles['saveOne']!.helper).toBe(true);
    expect(svcRoles['invokeVoid']!.helper).toBe(true);
    expect(svcRoles['blankToNull']!.helper).toBe(true);

    // ★ 核心方法**不带** helper 标记
    expect(svcRoles['listBars']!.helper).toBeUndefined();
    expect(svcRoles['listFactors']!.helper).toBeUndefined();
  });

  it('★ 辅助方法判成什么层，仍然是有效信息', () => {
    const profileCtx = createProfileContext(['java']);
    const roles = classifyMethods({
      units,
      entries,
      ctx: profileCtx,
      index: buildTypeIndex(units),
    });
    const svcRoles = roles.get(SVC)!;

    // ★ `listRows` 只调支撑层工具（QuantCall）→ 判成支撑层·纯计算
    expect(svcRoles['listRows']!.layer).toBeUndefined();
    expect(svcRoles['listRows']!.supportKind).toBe('util');
  });

  it('★ 汇总投票时跳过辅助方法 —— 类层位不被拉偏', () => {
    const profileCtx = createProfileContext(['java']);
    const roles = classifyMethods({
      units,
      entries,
      ctx: profileCtx,
      index: buildTypeIndex(units),
    });
    const svcRoles = roles.get(SVC)!;

    // ★ 直接调汇总 —— 辅助方法不贡献分数
    const { summary } = summarizeMethodRoles(svcRoles);

    // ★ 类判成功能层（由 listBars / listFactors 决定，不是由 helper 决定）
    expect(summary.dominant).toBe('function');
  });

  it('★ 辅助方法不贡献分数 —— 平票场景不会被带偏', () => {
    //   ★ 构造一个危险场景：
    //     1 个 public 方法（**直接**操作资源 → 基础层，权重 3）
    //     + 3 个 private 纯计算 helper（支撑层，权重 1×3 = 3）
    //   ★ 不排除 helper → 平票 → 可能判成支撑层 ❌
    //   ★ 排除 helper → 基础层独赢 ✅
    //
    //   ★ 注：`save` 要判成基础层必须**直接**碰框架资源
    //     （RedisTemplate 之类）——
    //     仅仅「调用 Mapper」会判成功能层（Fix B 的语义）。
    const risky: CodeUnit[] = [
      mkUnit(SVC, role('function'), 'service', [
        {
          name: 'save',
          params: [],
          returns: 'void',
          visibility: 'public',
          calls: [{ target: 'opsForValue', receiver: 'RedisTemplate', args: [] }],
        },
      ]),
      mkUnit('p:java:com.x.Helpers', role('support'), 'support', [
        { name: 'h1', params: [], visibility: 'private' },
        { name: 'h2', params: [], visibility: 'private' },
        { name: 'h3', params: [], visibility: 'private' },
      ]),
    ];
    const profileCtx = createProfileContext(['java']);
    const roles = classifyMethods({
      units: risky,
      entries: [],
      ctx: profileCtx,
      index: buildTypeIndex(risky),
    });
    const svcRoles = roles.get(SVC)!;

    // ★ 3 个 helper 都判成支撑层·纯计算（零资源、零业务依赖）
    const helpers = roles.get('p:java:com.x.Helpers')!;
    expect(helpers['h1']!.supportKind).toBe('util');
    expect(helpers['h1']!.helper).toBe(true);

    // ★ ★ 核心回归：helper 不投票 → 类判成**基础层**
    const { summary } = summarizeMethodRoles(svcRoles);
    expect(summary.dominant).toBe('foundation');
  });

  it('★ 入口 handler（带注解）即使 private 也参与分类', () => {
    const profileCtx = createProfileContext(['java']);
    const roles = classifyMethods({
      units,
      entries,
      ctx: profileCtx,
      index: buildTypeIndex(units),
    });
    // ★ 入口 handler 通过 entryHandlers 判定，不受 visibility 影响
    expect(roles.get(CTRL)!['listBars']).toBeDefined();
    expect(roles.get(CTRL)!['listBars']!.helper).toBeUndefined();
  });
});

// ══════════════════════════════════════════════════════════
// ④ 点辅助方法 → 显示核心方法的链路
// ══════════════════════════════════════════════════════════

describe('★ v26 点辅助方法 → 显示核心方法的链路', () => {
  it('★ 点 listRows → 中心变成核心方法 listBars', () => {
    const v = buildRelations(`${SVC}#listRows`, opts)!;
    expect(v).not.toBeNull();

    // ★ 中心不再是辅助方法
    //   ★ v30：中心是**类框** —— id 是类级的
    expect(v.center.id).toBe(SVC);
    expect(v.center.method?.name).toBe('listBars');
    expect(v.center.method?.active).toBe(true);
  });

  it('★ 点 listRows → 链路包含基础层（QuantClient#configBars）', () => {
    const v = buildRelations(`${SVC}#listRows`, opts)!;
    const ids = v.nodes.map((n) => n.id);

    // ★ ★ 核心回归：
    //   原本点 listRows 只看到 `listRows → QuantCall#invoke`（支撑层），
    //   现在应该看到完整链路 `listBars → QuantClient#configBars`（基础层）
    expect(ids).toContain(SVC);
    expect(ids).toContain(CLIENT);
    // ★ 方法级信息也在 —— `listBars` 和 `configBars` 都在链路上
    expect(hasOnChainMethod(v, SVC, 'listBars')).toBe(true);
    expect(hasOnChainMethod(v, CLIENT, 'configBars')).toBe(true);
    // ★ 边 `SVC → CLIENT` 上带着方法信息
    const edge = findEdgeWithMethod(v, SVC, CLIENT, 'listBars', 'configBars');
    expect(edge).toBeDefined();
  });

  it('★ 点 listRows → 链路上游能连到入口层', () => {
    const v = buildRelations(`${SVC}#listRows`, opts)!;
    const ids = v.nodes.map((n) => n.id);
    expect(ids).toContain(CTRL);
    expect(hasOnChainMethod(v, CTRL, 'listBars')).toBe(true);
    // ★ 上游的边也在
    expect(findEdge(v, CTRL, SVC)).toBeDefined();
  });

  it('★ 点核心方法 listBars → **不发生**重定向', () => {
    const v = buildRelations(`${SVC}#listBars`, opts)!;
    // ★ v30：中心是**类框** —— id 是类级的
    expect(v.center.id).toBe(SVC);
    expect(v.center.method?.name).toBe('listBars');
    expect(v.center.method?.active).toBe(true);
  });

  it('★ 孤儿辅助方法（没人调）→ 不重定向，仍显示自己', () => {
    const v = buildRelations(`${SVC}#blankToNull`, opts)!;
    // ★ v30：中心是**类框** —— id 是类级的
    expect(v.center.id).toBe(SVC);
    // ★ 但中心方法仍是**它自己**（没有重定向到核心方法）
    expect(v.center.method?.name).toBe('blankToNull');
    expect(v.center.method?.active).toBe(true);
  });

  it('★ 入口 handler 点它 → 不重定向', () => {
    const v = buildRelations(`${CTRL}#listBars`, opts)!;
    expect(v.center.id).toBe(CTRL);
    expect(v.center.method?.name).toBe('listBars');
  });
});

// ══════════════════════════════════════════════════════════
// ⑥ 接口 / 实现合并 —— 契约 vs 实现细节
// ══════════════════════════════════════════════════════════

describe('★ v26 接口/实现合并 —— 契约 vs 实现细节', () => {
  it('★ 合并后实现独有的方法标上 internal', () => {
    //   ★ 真实形状：
    //     interface QuantConfigService { List<...> listBars(); }
    //     class QuantConfigServiceImpl implements QuantConfigService {
    //       public  List<...> listBars()     { ... }
    //       private List<...> listRows(...)  { ... }   ← 实现细节
    //     }
    const iface = mkUnit('p:java:com.x.MergeSvc', role('function'), 'interface', [
      { name: 'listBars', params: [], returns: 'List<Object>', visibility: 'public' },
    ]);
    const impl = mkUnit('p:java:com.x.MergeSvcImpl', role('function'), 'class', [
      { name: 'listBars', params: [], returns: 'List<Object>', visibility: 'public' },
      { name: 'listRows', params: [], returns: 'List<Object>', visibility: 'private' },
    ]);

    const merged = mergeInterfaceImpls([iface, impl], []);

    expect(merged.mergedIfaceIds.has(iface.id)).toBe(true);
    const methods = iface.methods!;
    const listBars = methods.find((m) => m.name === 'listBars')!;
    const listRows = methods.find((m) => m.name === 'listRows')!;

    // ★ 契约 —— 接口声明了 → 不是实现细节
    expect(listBars.internal).toBeUndefined();
    // ★ ★ 实现细节 —— 实现独有 → 标上 internal
    expect(listRows.internal).toBe(true);
    // ★ 可见性保留（不能因为合并就丢）
    expect(listRows.visibility).toBe('private');
  });

  it('★ 合并后接口上的实现细节仍能识别为辅助方法', () => {
    const iface = mkUnit('p:java:com.x.MergeSvc2', role('function'), 'interface', [
      { name: 'listBars', params: [], returns: 'List<Object>', visibility: 'public' },
    ]);
    const impl = mkUnit('p:java:com.x.MergeSvc2Impl', role('function'), 'class', [
      { name: 'listBars', params: [], returns: 'List<Object>', visibility: 'public' },
      { name: 'listRows', params: [], returns: 'List<Object>', visibility: 'private' },
    ]);

    mergeInterfaceImpls([iface, impl], []);

    const ctx: MethodKindContext = { units: [iface], methodEdges: [] };
    const listBars = iface.methods!.find((m) => m.name === 'listBars')!;
    const listRows = iface.methods!.find((m) => m.name === 'listRows')!;

    // ★ 接口自己的契约 → 核心方法
    expect(classifyMethodKind(listBars, iface, ctx)).toBe('core');
    // ★ ★ 合并上来的 private 实现细节 → 辅助方法
    expect(classifyMethodKind(listRows, iface, ctx)).toBe('helper');
  });
});

describe('★ v26 呈现层区分核心 / 辅助方法', () => {
  it('★ 同框兄弟方法里，辅助方法带 helper 标记', () => {
    const v = buildRelations(`${SVC}#listBars`, opts)!;
    // ★ v30：框是**类框** —— id 是类级的
    const node = v.nodes.find((n) => n.id === SVC)!;

    const siblings = node.siblings ?? [];
    const listFactors = siblings.find((s) => s.name === 'listFactors');
    const saveOne = siblings.find((s) => s.name === 'saveOne');
    const invokeVoid = siblings.find((s) => s.name === 'invokeVoid');
    const blankToNull = siblings.find((s) => s.name === 'blankToNull');

    // ★ 辅助方法标记（灰显的同文件私有方法）
    expect(saveOne?.helper).toBe(true);
    expect(invokeVoid?.helper).toBe(true);
    expect(blankToNull?.helper).toBe(true);
    // ★ 核心方法不带标记
    expect(listFactors?.helper).toBeUndefined();

    // ★ `listRows` 是**链路上**的辅助方法 —— 合并后它是框里的
    //   一个「链路上」槽位（不是灰显槽位）
    expect(hasOnChainMethod(v, SVC, 'listRows')).toBe(true);
    // ★★★ v30：链路上槽位**也**保留 helper 标记 ★★★
    //   （之前 `buildRef` 不带 helper 字段，链路上恰恰丢了这个信息 ❌）
    const listRows = siblings.find((s) => s.name === 'listRows');
    expect(listRows?.helper).toBe(true);
    // ★ 它同时是「链路上」的 —— 两个标记可以共存
    expect(listRows?.onChain).toBe(true);
  });

  it('★ 灰显槽位里的辅助方法（listRows）仍带 helper 标记', () => {
    // ★ 以**孤儿**辅助方法为中心 → `listRows` 不在链路上，
    //   于是它回到「同文件其它方法」的灰显槽位 ——
    //   这时 helper 标记必须还在。
    const v = buildRelations(`${SVC}#blankToNull`, opts)!;
    const node = v.nodes.find((n) => n.id === SVC)!;

    const siblings = node.siblings ?? [];
    const listRows = siblings.find((s) => s.name === 'listRows');
    const listFactors = siblings.find((s) => s.name === 'listFactors');

    // ★ 辅助方法标记
    expect(listRows?.helper).toBe(true);
    // ★ 核心方法不带标记
    expect(listFactors?.helper).toBeUndefined();
  });

  it('★ 重定向后，中心方法被标为 active', () => {
    const v = buildRelations(`${SVC}#listRows`, opts)!;
    expect(v.center.method?.active).toBe(true);
    expect(v.center.method?.name).toBe('listBars');
  });

  it('★ v30：被点的方法以**槽位**形式留在同一个类框里', () => {
    const v = buildRelations(`${SVC}#listRows`, opts)!;
    const node = v.nodes.find((n) => n.id === SVC)!;

    // ★ 整个类只有**一个**框 —— 方法不再是独立节点
    expect(v.nodes.filter((n) => n.id === SVC)).toHaveLength(1);
    expect(v.nodes.some((n) => n.id.includes('#'))).toBe(false);

    // ★ 用户点的 `listRows` 变成框里的一个**槽位**（链路上）
    expect(hasOnChainMethod(v, SVC, 'listRows')).toBe(true);
    // ★ 框里既有中心方法，也有被点的方法，还有同文件的其它方法
    const names = methodNamesOf(node);
    expect(names).toContain('listBars');
    expect(names).toContain('listRows');
    expect(names).toContain('blankToNull');
  });
});
