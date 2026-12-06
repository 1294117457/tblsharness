import { describe, expect, it } from 'vitest';
import { buildProjectTree } from '../src/components/projectTree';
import type { CodeUnit, Entry } from '../src/api/types';

/**
 * ★★★ v26：**核心方法 vs 辅助方法** —— 工程目录里的区分
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 用户的需求（原文）：
 *   「首先区分入口、功能、持久层中的**辅助方法**和**核心方法**，
 *     工程目录和画布中对应类中的方法**显示效果也不同**」
 *
 * ★ 树里怎么区分：
 *   · 核心方法 → 正常亮度
 *   · 辅助方法 → 标上 `helper: true`（UI 据此淡显 + 打「内部」标记）
 *
 * ★ 判据用 `visibility === 'private'` ——
 *   这是**语法事实**（源码里写着的），
 *   web 插件不 import 内核实现，用这层最稳的判据。
 */

const controller = {
  id: 'backend:java:QuantConfigController',
  projectId: 'backend',
  stack: 'java',
  role: { category: 'component', layer: 'entry', roleSource: 'fact' },
  fqn: 'com.x.QuantConfigController',
  file: 'src/QuantConfigController.java',
  kind: 'controller',
  belong: 'primary',
  methods: [
    {
      name: 'listBars',
      params: [],
      returns: 'List<Map<String,Object>>',
      visibility: 'public',
      annotations: ['GetMapping'],
    },
  ],
} as unknown as CodeUnit;

/**
 * ★ 功能层 —— 2 个 public 核心方法 + 3 个 private 辅助方法。
 *
 * ★ 复刻 QuantConfigService 的真实形态。
 */
const service = {
  id: 'backend:java:QuantConfigService',
  projectId: 'backend',
  stack: 'java',
  role: { category: 'component', layer: 'function', roleSource: 'fact' },
  fqn: 'com.x.QuantConfigService',
  file: 'src/QuantConfigService.java',
  kind: 'service',
  belong: 'primary',
  methods: [
    { name: 'listBars', params: [], returns: 'List<Map<String,Object>>', visibility: 'public' },
    { name: 'listFactors', params: [], returns: 'List<Map<String,Object>>', visibility: 'public' },
    { name: 'listRows', params: [], returns: 'List<Map<String,Object>>', visibility: 'private' },
    { name: 'saveOne', params: [], returns: 'Map<String,Object>', visibility: 'private' },
    { name: 'blankToNull', params: [], returns: 'String', visibility: 'private' },
  ],
} as unknown as CodeUnit;

const mapper = {
  id: 'backend:java:QuantClient',
  projectId: 'backend',
  stack: 'java',
  role: { category: 'component', layer: 'foundation', foundationKind: 'remote', roleSource: 'fact' },
  fqn: 'com.x.QuantClient',
  file: 'src/QuantClient.java',
  kind: 'class',
  belong: 'primary',
  methods: [
    { name: 'configBars', params: [], returns: 'Map<String,Object>', visibility: 'public' },
  ],
} as unknown as CodeUnit;

const entries = [
  {
    id: 'e-bars',
    projectId: 'backend',
    stack: 'java',
    kind: 'http',
    label: 'GET /api/quant/bars',
    path: '/api/quant/bars',
    method: 'GET',
    ownerUnitId: controller.id,
    handler: 'listBars',
    directUnitIds: [],
  },
] as unknown as Entry[];

const units = [controller, service, mapper];

const tree = buildProjectTree({ projectId: 'backend', units, entries });

/** 找到某个分类里某个组的方法项。 */
function methodItemOf(category: string, groupLabel: string, methodLabel: string) {
  const cat = tree.categories.find((c) => c.category === category)!;
  const group = cat.groups.find((g) => g.label === groupLabel)!;
  return group.items.find((i) => i.label === methodLabel);
}

describe('★ v26 树 —— 核心方法 / 辅助方法区分', () => {
  it('★ 功能层：private 方法标上 helper', () => {
    expect(methodItemOf('function', 'QuantConfigService', 'listRows()')?.helper).toBe(true);
    expect(methodItemOf('function', 'QuantConfigService', 'saveOne()')?.helper).toBe(true);
    expect(methodItemOf('function', 'QuantConfigService', 'blankToNull()')?.helper).toBe(true);
  });

  it('★ 功能层：public 方法**不带** helper 标记', () => {
    expect(methodItemOf('function', 'QuantConfigService', 'listBars()')?.helper).toBeUndefined();
    expect(methodItemOf('function', 'QuantConfigService', 'listFactors()')?.helper).toBeUndefined();
  });

  it('★ 基础层：public 方法不带 helper 标记', () => {
    expect(methodItemOf('foundation', 'QuantClient', 'configBars()')?.helper).toBeUndefined();
  });

  it('★ 入口层：handler 方法不带 helper 标记', () => {
    expect(methodItemOf('entry', 'QuantConfigController', 'listBars()')?.helper).toBeUndefined();
  });

  it('★ 没有 visibility 信息的老数据 → 不标 helper（保守）', () => {
    const legacy = {
      ...service,
      id: 'backend:java:LegacyService',
      fqn: 'com.x.LegacyService',
      methods: [{ name: 'doIt', params: [], returns: 'void' }],
    } as unknown as CodeUnit;

    const legacyTree = buildProjectTree({
      projectId: 'backend',
      units: [legacy],
      entries: [],
    });
    const cat = legacyTree.categories.find((c) => c.category === 'function')!;
    const group = cat.groups.find((g) => g.label === 'LegacyService')!;
    expect(group.items[0]!.helper).toBeUndefined();
  });

  it('★ 辅助方法仍然出现在树里（不隐藏）', () => {
    //   ★ 「宁缺毋滥」：辅助方法只是**显示效果**不同，
    //     不是被藏起来 —— 它仍然是工程的一部分。
    const cat = tree.categories.find((c) => c.category === 'function')!;
    const group = cat.groups.find((g) => g.label === 'QuantConfigService')!;
    const labels = group.items.map((i) => i.label);
    expect(labels).toContain('listRows()');
    expect(labels).toContain('listBars()');
  });
});
