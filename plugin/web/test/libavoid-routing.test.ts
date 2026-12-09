import { describe, expect, it } from 'vitest';

import {
  edgeDisplayLabel,
  edgeMarkerId,
  edgeSemantics,
  layoutCanvas,
  resolveHighlightedNodeIds,
  type CanvasEdge,
  type CanvasMount,
} from '../src/components/RelationCanvas';
import {
  choosePortSides,
  edgeKey,
  routeWithLibavoid,
  spreadEdgeLabels,
  type LibavoidEdgeInput,
  type LibavoidNodeInput,
} from '../src/components/libavoidRouting';

interface Pt {
  x: number;
  y: number;
}

type Seg = [number, number, number, number];

function parsePath(d: string): Pt[] {
  const pts: Pt[] = [];
  const re = /([ML])\s*(-?[\d.]+)\s+(-?[\d.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) {
    pts.push({ x: Number(m[2]), y: Number(m[3]) });
  }
  return pts;
}

function segmentsOf(d: string): Seg[] {
  const pts = parsePath(d);
  const segs: Seg[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    segs.push([pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y]);
  }
  return segs;
}

function assertAllOrthogonal(d: string): void {
  const segs = segmentsOf(d);
  expect(segs.length).toBeGreaterThan(0);
  for (const [x1, y1, x2, y2] of segs) {
    const dx = Math.abs(x2 - x1);
    const dy = Math.abs(y2 - y1);
    expect(dx < 0.25 || dy < 0.25).toBe(true);
  }
}

/** 判定轴对齐线段是否真正横穿矩形内部（不含纯贴边） */
function segCutsRectInterior([x1, y1, x2, y2]: Seg, r: LibavoidNodeInput): boolean {
  const margin = 0.5;
  const rx1 = r.x + margin;
  const ry1 = r.y + margin;
  const rx2 = r.x + r.w - margin;
  const ry2 = r.y + r.h - margin;

  if (Math.abs(y1 - y2) < 0.25) {
    if (y1 <= ry1 || y1 >= ry2) return false;
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    return maxX > rx1 && minX < rx2;
  }
  if (Math.abs(x1 - x2) < 0.25) {
    if (x1 <= rx1 || x1 >= rx2) return false;
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    return maxY > ry1 && minY < ry2;
  }
  return false;
}

/** 判定两条不同边是否存在共线重叠段 */
function segmentsOverlap(a: Seg, b: Seg): boolean {
  const aHoriz = Math.abs(a[1] - a[3]) < 0.25;
  const bHoriz = Math.abs(b[1] - b[3]) < 0.25;
  if (aHoriz && bHoriz && Math.abs(a[1] - b[1]) < 0.5) {
    const aMin = Math.min(a[0], a[2]);
    const aMax = Math.max(a[0], a[2]);
    const bMin = Math.min(b[0], b[2]);
    const bMax = Math.max(b[0], b[2]);
    return Math.min(aMax, bMax) - Math.max(aMin, bMin) > 2;
  }
  const aVert = Math.abs(a[0] - a[2]) < 0.25;
  const bVert = Math.abs(b[0] - b[2]) < 0.25;
  if (aVert && bVert && Math.abs(a[0] - b[0]) < 0.5) {
    const aMin = Math.min(a[1], a[3]);
    const aMax = Math.max(a[1], a[3]);
    const bMin = Math.min(b[1], b[3]);
    const bMax = Math.max(b[1], b[3]);
    return Math.min(aMax, bMax) - Math.max(aMin, bMin) > 2;
  }
  return false;
}

describe('libavoid orthogonal routing', () => {
  it('routes parallel edges from one source without overlapping ports or corridor segments', async () => {
    const nodes: LibavoidNodeInput[] = [
      { id: 'svc', x: 100, y: 120, w: 190, h: 90, layer: 'function' },
      { id: 'repo1', x: 470, y: 40, w: 190, h: 52, layer: 'foundation' },
      { id: 'repo2', x: 470, y: 130, w: 190, h: 52, layer: 'foundation' },
      { id: 'repo3', x: 470, y: 220, w: 190, h: 52, layer: 'foundation' },
    ];
    const edges: LibavoidEdgeInput[] = [
      { from: 'svc', to: 'repo1', kind: 'composition' },
      { from: 'svc', to: 'repo2', kind: 'composition' },
      { from: 'svc', to: 'repo3', kind: 'composition' },
    ];

    const routes = await routeWithLibavoid(nodes, edges, 'horizontal');
    expect(routes.size).toBe(3);

    const startsY: number[] = [];
    const allSegs: Seg[][] = [];
    edges.forEach((e, i) => {
      const r = routes.get(edgeKey(e, i));
      expect(r).toBeDefined();
      assertAllOrthogonal(r!.d);
      const pts = parsePath(r!.d);
      startsY.push(pts[0]!.y);
      expect(Math.abs(pts[0]!.x - (100 + 190))).toBeLessThan(1.5);
      expect(Math.abs(r!.tip.x - 470)).toBeLessThan(1.5);
      expect(Math.abs(r!.angle)).toBeLessThan(0.1);
      allSegs.push(segmentsOf(r!.d));
    });

    // ★ 同侧起点发散，严格递增、无重合
    expect(startsY[1] - startsY[0]).toBeGreaterThanOrEqual(8);
    expect(startsY[2] - startsY[1]).toBeGreaterThanOrEqual(8);

    // ★ 三条线在中间通道没有任何共线重合段
    for (let i = 0; i < allSegs.length; i++) {
      for (let j = i + 1; j < allSegs.length; j++) {
        for (const s1 of allSegs[i]!) {
          for (const s2 of allSegs[j]!) {
            expect(segmentsOverlap(s1, s2)).toBe(false);
          }
        }
      }
    }
  });

  it('aligns outgoing ports to measured method rowTops when available', async () => {
    const nodes: LibavoidNodeInput[] = [
      {
        id: 'ctrl',
        x: 60,
        y: 80,
        w: 190,
        h: 120,
        layer: 'entry',
        methods: [{ name: 'create' }, { name: 'list' }],
      },
      { id: 'svcA', x: 430, y: 80, w: 190, h: 52, layer: 'function' },
      { id: 'svcB', x: 430, y: 170, w: 190, h: 52, layer: 'function' },
    ];
    const edges: LibavoidEdgeInput[] = [
      {
        from: 'ctrl',
        to: 'svcB',
        kind: 'association',
        method: { from: 'list', to: 'findAll' },
      },
      {
        from: 'ctrl',
        to: 'svcA',
        kind: 'association',
        method: { from: 'create', to: 'insert' },
      },
    ];
    const rowTops = {
      'ctrl::create': 52,
      'ctrl::list': 92,
    };

    const routes = await routeWithLibavoid(nodes, edges, 'horizontal', { rowTops });
    const listPts = parsePath(routes.get(edgeKey(edges[0]!, 0))!.d);
    const createPts = parsePath(routes.get(edgeKey(edges[1]!, 1))!.d);

    // create 行 top=52 (80+52+7.5=139.5)，list 行 top=92 (80+92+7.5=179.5)
    expect(createPts[0]!.y).toBeCloseTo(80 + 52 + 7.5, 0);
    expect(listPts[0]!.y).toBeCloseTo(80 + 92 + 7.5, 0);
  });

  it('handles negative y coordinates for data mounts and avoids obstacle nodes', async () => {
    const nodes: LibavoidNodeInput[] = [
      { id: 'ctrl', x: 100, y: 80, w: 190, h: 60, layer: 'entry' },
      { id: 'blocker', x: 260, y: -50, w: 156, h: 34, layer: 'data' },
      { id: 'dto', x: 117, y: -120, w: 156, h: 34, layer: 'data' },
      { id: 'sup', x: 117, y: 210, w: 156, h: 34, layer: 'support' },
    ];
    // 把一个阻碍框横在 ctrl 正上方、dto 正下方
    nodes[1] = { id: 'blocker', x: 117, y: -30, w: 156, h: 34, layer: 'data' };

    const edges: LibavoidEdgeInput[] = [
      { from: 'ctrl', to: 'dto', kind: 'code', label: 'chat(Req)' },
      { from: 'ctrl', to: 'sup', kind: 'composition' },
    ];

    const routes = await routeWithLibavoid(nodes, edges, 'horizontal');
    const rDto = routes.get(edgeKey(edges[0]!, 0))!;
    const rSup = routes.get(edgeKey(edges[1]!, 1))!;

    assertAllOrthogonal(rDto.d);
    assertAllOrthogonal(rSup.d);

    // dto 路径必须绕开 blocker，不能穿矩形内部
    for (const seg of segmentsOf(rDto.d)) {
      expect(segCutsRectInterior(seg, nodes[1]!)).toBe(false);
    }
    // sup 在正下方，应当从下方朝上进入 / 或从上方朝下进入 sup（tip.y ≈ 210）
    expect(rSup.tip.y).toBeCloseTo(210, 0);
    expect(rSup.angle).toBeCloseTo(Math.PI / 2, 1);
  });

  it('routes backward trunk edges cleanly out WEST into EAST and avoids same-column middle sibling', async () => {
    const nodes: LibavoidNodeInput[] = [
      { id: 'entry', x: 80, y: 80, w: 190, h: 52, layer: 'entry' },
      { id: 'svcTop', x: 450, y: 40, w: 190, h: 52, layer: 'function' },
      { id: 'svcMid', x: 450, y: 120, w: 190, h: 52, layer: 'function' },
      { id: 'svcBot', x: 450, y: 200, w: 190, h: 52, layer: 'function' },
    ];
    const edges: LibavoidEdgeInput[] = [
      // 反向边：svcMid -> entry
      { from: 'svcMid', to: 'entry', kind: 'association' },
      // 同列跨过 svcMid：svcTop -> svcBot
      { from: 'svcTop', to: 'svcBot', kind: 'code' },
    ];

    const backwardSides = choosePortSides(nodes[2]!, nodes[0]!, nodes, 'horizontal');
    expect(backwardSides).toEqual({ aSide: 'WEST', bSide: 'EAST' });

    const sameColSides = choosePortSides(nodes[1]!, nodes[3]!, nodes, 'horizontal');
    expect(sameColSides).toEqual({ aSide: 'EAST', bSide: 'EAST' });

    const routes = await routeWithLibavoid(nodes, edges, 'horizontal');
    const rBack = routes.get(edgeKey(edges[0]!, 0))!;
    const rCol = routes.get(edgeKey(edges[1]!, 1))!;

    assertAllOrthogonal(rBack.d);
    assertAllOrthogonal(rCol.d);

    const backPts = parsePath(rBack.d);
    expect(backPts[0]!.x).toBeCloseTo(450, 0);
    expect(rBack.tip.x).toBeCloseTo(80 + 190, 0);
    expect(Math.abs(Math.abs(rBack.angle) - Math.PI)).toBeLessThan(0.1);

    for (const seg of segmentsOf(rCol.d)) {
      expect(segCutsRectInterior(seg, nodes[2]!)).toBe(false);
    }
  });

  it('supports tight 8px MOUNT_ROW_GAP corridors and vertical layout direction', async () => {
    const nodes: LibavoidNodeInput[] = [
      { id: 'mTop', x: 100, y: -120, w: 156, h: 34, layer: 'data' },
      { id: 'mBot', x: 100, y: -78, w: 156, h: 34, layer: 'data' }, // -120+34=-86 -> 8px gap to -78
      { id: 'svc', x: 83, y: 40, w: 190, h: 52, layer: 'function' },
    ];
    const edges: LibavoidEdgeInput[] = [{ from: 'svc', to: 'mTop', kind: 'code' }];

    const hRoutes = await routeWithLibavoid(nodes, edges, 'horizontal');
    const hr = hRoutes.get(edgeKey(edges[0]!, 0))!;
    assertAllOrthogonal(hr.d);
    for (const seg of segmentsOf(hr.d)) {
      expect(segCutsRectInterior(seg, nodes[1]!)).toBe(false);
    }

    const vNodes: LibavoidNodeInput[] = [
      { id: 'vEntry', x: 200, y: 40, w: 190, h: 52, layer: 'entry' },
      { id: 'vSvc', x: 200, y: 260, w: 190, h: 52, layer: 'function' },
      { id: 'vData', x: -20, y: 268, w: 156, h: 34, layer: 'data' },
    ];
    const vEdges: LibavoidEdgeInput[] = [
      { from: 'vEntry', to: 'vSvc', kind: 'code' },
      { from: 'vSvc', to: 'vData', kind: 'code' },
    ];

    const vRoutes = await routeWithLibavoid(vNodes, vEdges, 'vertical');
    const vr0 = vRoutes.get(edgeKey(vEdges[0]!, 0))!;
    const vr1 = vRoutes.get(edgeKey(vEdges[1]!, 1))!;
    assertAllOrthogonal(vr0.d);
    assertAllOrthogonal(vr1.d);
    expect(vr0.angle).toBeCloseTo(Math.PI / 2, 1);
    expect(Math.abs(Math.abs(vr1.angle) - Math.PI)).toBeLessThan(0.1);
  });

  it('spreads colliding labels on parallel edges so label bounding boxes do not overlap', () => {
    const items = [
      {
        key: '0:a->b:code',
        label: 'findById()',
        route: {
          d: 'M 200 100 L 400 100',
          mid: { x: 300, y: 100 },
          tip: { x: 400, y: 100 },
          angle: 0,
          midSeg: { horizontal: true, length: 200 },
        },
      },
      {
        key: '1:a->c:code',
        label: 'saveOrder()',
        route: {
          d: 'M 200 106 L 400 106',
          mid: { x: 300, y: 106 },
          tip: { x: 400, y: 106 },
          angle: 0,
          midSeg: { horizontal: true, length: 200 },
        },
      },
      {
        key: '2:a->d:code',
        label: 'deleteById()',
        route: {
          d: 'M 200 112 L 400 112',
          mid: { x: 300, y: 112 },
          tip: { x: 400, y: 112 },
          angle: 0,
          midSeg: { horizontal: true, length: 200 },
        },
      },
    ];

    const placed = spreadEdgeLabels(items);
    const boxes = items.map((item) => {
      const pos = placed.get(item.key)!;
      const w = Math.max(24, item.label.length * 6.5 + 10);
      return {
        left: pos.x - w / 2,
        right: pos.x + w / 2,
        top: pos.y - 10,
        bottom: pos.y + 4,
      };
    });

    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlaps = !(
          a.right <= b.left ||
          a.left >= b.right ||
          a.bottom <= b.top ||
          a.top >= b.bottom
        );
        expect(overlaps).toBe(false);
      }
    }
  });

  it('routes a realistic multi-layer layoutCanvas graph without overlapping edges or cutting nodes', async () => {
    const rawNodes = [
      { id: 'ctrl', label: 'OrderCtrl', layer: 'entry', kind: 'unit' as const },
      { id: 'svcA', label: 'OrderSvc', layer: 'function', kind: 'unit' as const },
      { id: 'svcB', label: 'UserSvc', layer: 'function', kind: 'unit' as const },
      { id: 'svcC', label: 'PaySvc', layer: 'function', kind: 'unit' as const },
      { id: 'mapper', label: 'OrderMapper', layer: 'foundation', kind: 'unit' as const },
      { id: 'payCli', label: 'PayClient', layer: 'foundation', kind: 'unit' as const },
      { id: 'tbl', label: 't_order', layer: 'table', kind: 'table' as const },
      { id: 'dtoCmd', label: 'OrderCmd', layer: 'data', kind: 'unit' as const },
      { id: 'dtoVo', label: 'OrderVO', layer: 'data', kind: 'unit' as const },
      { id: 'supCalc', label: 'PriceCalc', layer: 'support', kind: 'unit' as const },
      { id: 'supId', label: 'IdGen', layer: 'support', kind: 'unit' as const },
    ];
    const rawEdges: CanvasEdge[] = [
      { from: 'ctrl', to: 'svcA', kind: 'composition', method: { from: 'create', to: 'createOrder' } },
      { from: 'ctrl', to: 'svcB', kind: 'association', method: { from: 'list', to: 'findUser' } },
      { from: 'ctrl', to: 'svcC', kind: 'association', method: { from: 'detail', to: 'queryPay' } },
      { from: 'svcA', to: 'svcC', kind: 'association', method: { from: 'createOrder', to: 'preparePay' } },
      { from: 'svcA', to: 'mapper', kind: 'composition', method: { from: 'createOrder', to: 'insert' } },
      { from: 'svcB', to: 'mapper', kind: 'association', method: { from: 'findUser', to: 'selectByUser' } },
      { from: 'svcC', to: 'payCli', kind: 'composition', method: { from: 'queryPay', to: 'charge' } },
      { from: 'mapper', to: 'tbl', kind: 'code' },
      { from: 'ctrl', to: 'dtoCmd', kind: 'code', label: 'create' },
      { from: 'svcA', to: 'dtoVo', kind: 'code', label: 'createOrder' },
      { from: 'svcA', to: 'supCalc', kind: 'composition' },
      { from: 'svcC', to: 'supId', kind: 'composition' },
    ];
    const mounts: CanvasMount[] = [
      { unitId: 'dtoCmd', domain: 'data', from: 'ctrl', to: 'svcA', via: '入参' },
      { unitId: 'dtoVo', domain: 'data', from: 'svcA', to: 'mapper', via: '返回' },
      { unitId: 'supCalc', domain: 'support', host: 'svcA', via: '引用' },
      { unitId: 'supId', domain: 'support', host: 'svcC', via: '引用' },
    ];

    for (const dir of ['horizontal', 'vertical'] as const) {
      const laid = layoutCanvas(rawNodes, rawEdges, dir, mounts);
      // ★ ctrl 与 dtoCmd 同时存在静态 code 边与 mount 挂载，应去重合并成 1 条 data 边（保留标签 create）
      const ctrlDtoEdges = laid.edges.filter(
        (e) =>
          (e.from === 'ctrl' && e.to === 'dtoCmd') ||
          (e.from === 'dtoCmd' && e.to === 'ctrl'),
      );
      expect(ctrlDtoEdges).toHaveLength(1);
      expect(ctrlDtoEdges[0]!.kind).toBe('data');
      expect(edgeDisplayLabel(ctrlDtoEdges[0]!)).toBe('create()');

      const routes = await routeWithLibavoid(laid.nodes, laid.edges, dir);
      expect(routes.size).toBe(laid.edges.length);

      const segGroups: Seg[][] = [];
      laid.edges.forEach((e, i) => {
        const key = edgeKey(e, i);
        const r = routes.get(key);
        expect(r).toBeDefined();
        assertAllOrthogonal(r!.d);
        const segs = segmentsOf(r!.d);
        for (const n of laid.nodes) {
          if (n.id === e.from || n.id === e.to) continue;
          for (const seg of segs) {
            expect(segCutsRectInterior(seg, n)).toBe(false);
          }
        }
        segGroups.push(segs);
      });

      for (let i = 0; i < segGroups.length; i++) {
        for (let j = i + 1; j < segGroups.length; j++) {
          for (const s1 of segGroups[i]!) {
            for (const s2 of segGroups[j]!) {
              expect(segmentsOverlap(s1, s2)).toBe(false);
            }
          }
        }
      }
    }
  });

  it('deduplicates bi-directional and repeated node-data edges into a single merged edge', () => {
    const rawNodes = [
      { id: 'ctrl', label: 'OrderCtrl', layer: 'entry', kind: 'unit' as const },
      { id: 'svc', label: 'OrderSvc', layer: 'function', kind: 'unit' as const },
      { id: 'dto', label: 'OrderDTO', layer: 'data', kind: 'unit' as const },
      { id: 'conv', label: 'OrderConv', layer: 'support', kind: 'unit' as const },
    ];
    const mounts: CanvasMount[] = [
      // ① 同一节点同时作为入参上游 & 返回下游引用同一 DTO，且跨多个方法
      { unitId: 'dto', domain: 'data', from: 'ctrl', to: 'ctrl', fromMethod: 'create', toMethod: 'detail' },
      { unitId: 'dto', domain: 'data', to: 'ctrl', toMethod: 'list' },
      // ② ctrl -> dto -> svc（跨不同主干节点的两端）应各自保持 1 条
      { unitId: 'dto', domain: 'data', from: 'ctrl', to: 'svc', fromMethod: 'create', toMethod: 'handle' },
      // ③ 同一支撑节点被同一宿主多个方法调用时合并为 1 条
      { unitId: 'conv', domain: 'support', host: 'svc', hostMethod: 'handle' },
      { unitId: 'conv', domain: 'support', host: 'svc', hostMethod: 'export' },
    ];
    const rawEdges: CanvasEdge[] = [
      { from: 'ctrl', to: 'dto', kind: 'code' },
      { from: 'svc', to: 'conv', kind: 'code' },
    ];

    const laid = layoutCanvas(rawNodes, rawEdges, 'horizontal', mounts);
    const betweenCtrlDto = laid.edges.filter(
      (e) =>
        (e.from === 'ctrl' && e.to === 'dto') ||
        (e.from === 'dto' && e.to === 'ctrl'),
    );
    expect(betweenCtrlDto).toHaveLength(1);
    expect(betweenCtrlDto[0]!.from).toBe('ctrl');
    expect(betweenCtrlDto[0]!.to).toBe('dto');
    expect(betweenCtrlDto[0]!.kind).toBe('data');
    expect(edgeDisplayLabel(betweenCtrlDto[0]!)).toBe('create() / detail() / list()');

    // 不同主干节点 svc 与 dto 间仍保留 1 条流动边
    const betweenSvcDto = laid.edges.filter(
      (e) =>
        (e.from === 'svc' && e.to === 'dto') ||
        (e.from === 'dto' && e.to === 'svc'),
    );
    expect(betweenSvcDto).toHaveLength(1);

    const betweenSvcConv = laid.edges.filter(
      (e) =>
        (e.from === 'svc' && e.to === 'conv') ||
        (e.from === 'conv' && e.to === 'svc'),
    );
    expect(betweenSvcConv).toHaveLength(1);
    expect(betweenSvcConv[0]!.kind).toBe('mount');
    expect(edgeDisplayLabel(betweenSvcConv[0]!)).toBe('handle() / export()');
  });

  it('colors edges by active initiator layer and picks matching arrowheads', () => {
    // controller -> service：蓝 (entry)
    expect(edgeSemantics('code', 'function', 'entry')).toBe('entry');
    expect(edgeMarkerId('code', 'entry')).toBe('rc-arrow-solid-entry');

    // controller -> data：蓝 (entry)
    expect(edgeSemantics('data', 'data', 'entry')).toBe('entry');
    expect(edgeMarkerId('data', 'entry')).toBeUndefined();

    // data -> controller（被动数据体指向入口）：仍取主动方 entry 蓝
    expect(edgeSemantics('data', 'entry', 'data')).toBe('entry');

    // service -> foundation / support / data：红 (function)
    expect(edgeSemantics('association', 'foundation', 'function')).toBe('function');
    expect(edgeMarkerId('association', 'function')).toBe('rc-arrow-solid-function');
    expect(edgeSemantics('mount', 'support', 'function')).toBe('function');
    expect(edgeSemantics('data', 'data', 'function')).toBe('function');

    // foundation -> table：黄 (foundation)
    expect(edgeSemantics('table', 'table', 'foundation')).toBe('foundation');

    // data -> data（两端皆被动）：绿 (data)
    expect(edgeSemantics('extends', 'data', 'data')).toBe('data');
    expect(edgeMarkerId('extends', 'data')).toBe('rc-arrow-hollow-data');
  });

  it('highlights both endpoint nodes when an edge is selected', () => {
    expect([...resolveHighlightedNodeIds(null, null)]).toEqual([]);
    expect([...resolveHighlightedNodeIds('ctrl', null)]).toEqual(['ctrl']);
    expect([
      ...resolveHighlightedNodeIds(null, { from: 'ctrl', to: 'svc' }),
    ]).toEqual(['ctrl', 'svc']);
  });
});
