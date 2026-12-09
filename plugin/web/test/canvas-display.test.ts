import { describe, expect, it } from 'vitest';
import type { RelationNode } from '../src/api/types';
import {
  applyCanvasDisplayPreset,
  canDisableCategoryNodes,
  clampCanvasDisplayConfig,
  DEFAULT_CANVAS_DISPLAY_CONFIG,
  filterCanvasByDisplay,
  updateCategoryDisplayRule,
  type RawCanvasNodeItem,
} from '../src/components/canvasDisplay';
import { methodsOf } from '../src/components/RelationPanel';
import { layoutCanvas, type CanvasEdge, type CanvasMount } from '../src/components/RelationCanvas';

function makeRawNode(
  id: string,
  layer: string,
  opts: {
    kind?: RawCanvasNodeItem['kind'];
    methods?: { name: string; helper?: boolean; active?: boolean }[];
    fields?: { name: string; type: string; required?: boolean }[];
    selfRefs?: { from: string; to: string }[];
  } = {},
): RawCanvasNodeItem {
  const methods = opts.methods ?? [];
  const active = methods.find((m) => m.active) ?? methods[0];
  const siblings = active ? methods.filter((m) => m !== active) : [];
  const rawNode: RelationNode = {
    id,
    kind: opts.kind ?? 'unit',
    label: id,
    layer: layer === 'entry' || layer === 'function' || layer === 'foundation' ? layer : undefined,
    depth: 1,
    method: active
      ? {
          id: `${id}#${active.name}`,
          name: active.name,
          unitId: id,
          active: active.active,
          helper: active.helper,
        }
      : undefined,
    siblings: siblings.map((m) => ({
      id: `${id}#${m.name}`,
      name: m.name,
      unitId: id,
      helper: m.helper,
    })),
    fields: opts.fields,
    selfRefs: opts.selfRefs,
  };
  return {
    id,
    label: id,
    layer,
    kind: opts.kind ?? 'unit',
    fields: opts.fields,
    selfRefs: opts.selfRefs,
    rawNode,
  };
}

describe('五分类画布显示控制与过滤', () => {
  it('主干三层默认全部保留且不可隐藏，数据体与支撑层可以直接关闭', () => {
    let cfg = DEFAULT_CANVAS_DISPLAY_CONFIG;
    expect(cfg.entry.nodes).toBe(true);
    expect(cfg.function.nodes).toBe(true);
    expect(cfg.foundation.nodes).toBe(true);
    expect(cfg.data.nodes).toBe(true);
    expect(cfg.support.nodes).toBe(false);

    expect(canDisableCategoryNodes(cfg, 'entry')).toBe(false);
    expect(canDisableCategoryNodes(cfg, 'function')).toBe(false);
    expect(canDisableCategoryNodes(cfg, 'foundation')).toBe(false);
    expect(canDisableCategoryNodes(cfg, 'data')).toBe(true);
    expect(canDisableCategoryNodes(cfg, 'support')).toBe(true);

    // 尝试隐藏主干三层时应被忽略，三层保持显示
    cfg = updateCategoryDisplayRule(cfg, 'entry', { nodes: false });
    cfg = updateCategoryDisplayRule(cfg, 'function', { nodes: false });
    cfg = updateCategoryDisplayRule(cfg, 'foundation', { nodes: false });
    expect(cfg.entry.nodes).toBe(true);
    expect(cfg.function.nodes).toBe(true);
    expect(cfg.foundation.nodes).toBe(true);

    // 数据体与支撑层可直接不显示
    cfg = updateCategoryDisplayRule(cfg, 'data', { nodes: false });
    cfg = updateCategoryDisplayRule(cfg, 'support', { nodes: false });
    expect(cfg.data.nodes).toBe(false);
    expect(cfg.support.nodes).toBe(false);

    // 从持久化读取异常数据时，主干三层全部兜底恢复保留
    const recovered = clampCanvasDisplayConfig({
      entry: { nodes: false },
      function: { nodes: false },
      foundation: { nodes: false },
      data: { nodes: false },
    });
    expect(recovered.entry.nodes).toBe(true);
    expect(recovered.function.nodes).toBe(true);
    expect(recovered.foundation.nodes).toBe(true);
    expect(recovered.data.nodes).toBe(false);
  });

  it('按五种分类独立控制字段、方法与辅助方法，并支持预设切换', () => {
    const nodes: RawCanvasNodeItem[] = [
      makeRawNode('PoolController', 'entry', {
        methods: [{ name: 'list', active: true }, { name: 'parseQuery', helper: true }],
        fields: [{ name: 'poolService', type: 'PoolService', required: true }],
      }),
      makeRawNode('PoolService', 'function', {
        methods: [{ name: 'list', active: true }, { name: 'normalize', helper: true }],
        fields: [{ name: 'mapper', type: 'PoolMapper', required: true }],
        selfRefs: [{ from: 'list', to: 'normalize' }],
      }),
      makeRawNode('PoolMapper', 'foundation', {
        methods: [{ name: 'selectPage', active: true }, { name: 'countRows', helper: true }],
        fields: [{ name: 'sqlHelper', type: 'SqlHelper' }],
      }),
      makeRawNode('PoolPO', 'data', {
        methods: [{ name: 'getId' }],
        fields: [{ name: 'id', type: 'Long', required: true }],
      }),
    ];
    const edges: CanvasEdge[] = [
      { from: 'PoolController', to: 'PoolService', kind: 'code', label: 'list()' },
      { from: 'PoolService', to: 'PoolMapper', kind: 'code', label: 'selectPage()' },
    ];
    const mounts: CanvasMount[] = [
      { unitId: 'PoolPO', domain: 'data', from: 'PoolService', to: 'PoolMapper', fromMethod: 'list' },
    ];

    let cfg = updateCategoryDisplayRule(DEFAULT_CANVAS_DISPLAY_CONFIG, 'function', {
      fields: true,
      helper: false,
    });
    cfg = updateCategoryDisplayRule(cfg, 'foundation', { methods: false });

    const out = filterCanvasByDisplay({
      nodes,
      edges,
      mounts,
      focusId: 'PoolController',
      display: cfg,
      buildMethods: methodsOf,
    });

    const ctrl = out.nodes.find((n) => n.id === 'PoolController')!;
    const svc = out.nodes.find((n) => n.id === 'PoolService')!;
    const mapper = out.nodes.find((n) => n.id === 'PoolMapper')!;
    const po = out.nodes.find((n) => n.id === 'PoolPO')!;

    expect(ctrl.fields).toBeUndefined();
    expect(ctrl.methods?.map((m) => m.name)).toEqual(['list', 'parseQuery']);

    expect(svc.fields).toEqual([{ name: 'mapper', type: 'PoolMapper', required: true }]);
    expect(svc.methods?.map((m) => m.name)).toEqual(['list']);

    expect(mapper.methods).toEqual([]);
    expect(mapper.selfRefs).toBeUndefined();
    expect(out.edges.some((e) => e.from === 'PoolService' && e.to === 'PoolMapper')).toBe(true);

    expect(po.fields).toEqual([{ name: 'id', type: 'Long', required: true }]);
    expect(po.methods).toEqual([]);

    // 仅类结构预设：所有可见节点收起字段与方法，主干节点与数据体仍完整保留
    const structureCfg = applyCanvasDisplayPreset(cfg, 'structure');
    const compact = filterCanvasByDisplay({
      nodes,
      edges,
      mounts,
      focusId: 'PoolController',
      display: structureCfg,
      buildMethods: methodsOf,
    });
    expect(compact.nodes).toHaveLength(4);
    for (const n of compact.nodes) {
      expect(n.methods).toEqual([]);
      expect(n.fields).toBeUndefined();
    }
    const layout = layoutCanvas(compact.nodes, compact.edges, 'horizontal', compact.mounts);
    expect(layout.nodes.find((n) => n.id === 'PoolMapper')?.h).toBe(52);
    expect(layout.nodes.find((n) => n.id === 'PoolPO')?.h).toBe(34);
  });

  it('关闭数据体与支撑层节点后保留全部主干三层，并移除对应挂载节点与边', () => {
    const nodes: RawCanvasNodeItem[] = [
      makeRawNode('PoolController', 'entry', { methods: [{ name: 'list', active: true }] }),
      makeRawNode('PoolService', 'function', { methods: [{ name: 'list', active: true }] }),
      makeRawNode('PoolMapper', 'foundation', { methods: [{ name: 'selectPage', active: true }] }),
      makeRawNode('PoolConverter', 'support', { methods: [{ name: 'toVO' }] }),
      makeRawNode('PoolPO', 'data', { fields: [{ name: 'id', type: 'Long', required: true }] }),
      makeRawNode('table:t_pool', 'table', { kind: 'table' }),
    ];
    const edges: CanvasEdge[] = [
      { from: 'PoolController', to: 'PoolService', kind: 'code' },
      { from: 'PoolService', to: 'PoolMapper', kind: 'code' },
      { from: 'PoolMapper', to: 'table:t_pool', kind: 'table' },
    ];
    const mounts: CanvasMount[] = [
      { unitId: 'PoolPO', domain: 'data', from: 'PoolService', to: 'PoolMapper', fromMethod: 'list' },
      { unitId: 'PoolConverter', domain: 'support', host: 'PoolService', hostMethod: 'list' },
    ];

    let cfg = updateCategoryDisplayRule(DEFAULT_CANVAS_DISPLAY_CONFIG, 'data', { nodes: false });
    cfg = updateCategoryDisplayRule(cfg, 'support', { nodes: false });

    const out = filterCanvasByDisplay({
      nodes,
      edges,
      mounts,
      focusId: 'PoolController',
      display: cfg,
      buildMethods: methodsOf,
    });

    const ids = out.nodes.map((n) => n.id);
    expect(ids).toEqual(['PoolController', 'PoolService', 'PoolMapper', 'table:t_pool']);
    expect(out.mounts).toEqual([]);
    expect(out.edges).toHaveLength(3);
  });

  it('单框中心模式下即使关闭数据体/支撑层总开关，仍保留中心节点不白屏', () => {
    const nodes: RawCanvasNodeItem[] = [
      makeRawNode('PoolPO', 'data', {
        fields: [{ name: 'id', type: 'Long', required: true }],
      }),
    ];
    const cfg = updateCategoryDisplayRule(DEFAULT_CANVAS_DISPLAY_CONFIG, 'data', {
      nodes: false,
      fields: true,
    });
    const out = filterCanvasByDisplay({
      nodes,
      edges: [],
      mounts: [],
      focusId: 'PoolPO',
      display: cfg,
      buildMethods: methodsOf,
    });
    expect(out.nodes.map((n) => n.id)).toEqual(['PoolPO']);
    expect(out.nodes[0]?.fields).toEqual([{ name: 'id', type: 'Long', required: true }]);
  });
});
