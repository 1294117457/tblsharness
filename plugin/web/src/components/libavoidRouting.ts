import {
  init as elkLibavoidInit,
  routeEdges,
  type ElkEdge,
  type ElkGraph,
  type ElkNode,
  type ElkPoint,
  type ElkPort,
  type LibavoidRoutingOptions,
  type RouteResult,
} from '@mr_mint/elkjs-libavoid';

import {
  routeOrthogonal,
  type EdgeRoute,
  type Obstacle,
  type RouteNode,
} from './edgeRouting.js';

export type PortSide = 'NORTH' | 'SOUTH' | 'EAST' | 'WEST';
export type RoutingDirection = 'horizontal' | 'vertical';

export interface LibavoidNodeInput extends RouteNode {
  layer?: string;
  kind?: string;
  methods?: ReadonlyArray<{ name: string }>;
}

export interface LibavoidEdgeInput {
  from: string;
  to: string;
  kind: string;
  method?: {
    from: string;
    to: string;
  };
  label?: string;
}

export interface RoutedEdgeResult extends EdgeRoute {
  /** 中点所在主线段信息 —— 给标签避让 pass 沿线滑动使用 */
  midSeg?: {
    horizontal: boolean;
    length: number;
  };
}

export interface RouteCanvasOptions {
  wasmUrl?: string;
  /** `${nodeId}::${methodName}` -> offsetTop（由 DOM 测量得到） */
  rowTops?: Readonly<Record<string, number>>;
}

export interface EdgeLabelInput {
  key: string;
  label: string;
  route: RoutedEdgeResult;
}

const ARROW_GAP = 2;
const METHOD_ROW_H = 15;
const COORD_SHIFT_PAD = 64;
const PORT_EDGE_PAD = 8;
const PORT_MIN_SEP = 10;
const LABEL_OFFSET_Y = -6;
const LABEL_CHAR_W = 6.5;
const LABEL_PAD_X = 10;
const LABEL_BOX_H = 14;

/**
 * ★ 路由器参数设计理由：
 *   - `shapeBufferDistance: 3`：网格最小间隙为 `MOUNT_ROW_GAP = 8`，两侧各留 3px 后仍保留 2px 可通行走廊
 *   - `idealNudgingDistance: 6`：共线/共享通道的多条边自动拉开 6px 间距，彻底消除重线
 *   - `crossingPenalty: 50` + `segmentPenalty: 15`：优先选直连少折线，同时尽量绕开交叉
 *   - `portDirectionPenalty: 100`：强制从指定 Port 边垂直射出/射入，不从箱体内部横穿
 */
const LIBAVOID_ROUTER_OPTIONS: LibavoidRoutingOptions = {
  routingType: 'orthogonal',
  segmentPenalty: 15,
  crossingPenalty: 50,
  reverseDirectionPenalty: 25,
  portDirectionPenalty: 100,
  shapeBufferDistance: 3,
  idealNudgingDistance: 6,
  // ★ 端口已由 allocateSpreadPorts 按 10px 错开并贴合方法行，禁止 nudging 移动贴箱首尾段以免偏移方法行对位
  nudgeOrthogonalSegmentsConnectedToShapes: false,
  nudgeOrthogonalTouchingColinearSegments: true,
  performUnifyingNudgingPreprocessingStep: true,
  nudgeSharedPathsWithCommonEndPoint: true,
  selfLoopHandling: 'skip',
};

let readyPromise: Promise<void> | null = null;

/** 生成稳定边键 —— 路由计算与渲染查表共用同一映射规则 */
export function edgeKey(
  edge: Pick<LibavoidEdgeInput, 'from' | 'to' | 'kind'>,
  index: number,
): string {
  return `${index}:${edge.from}->${edge.to}:${edge.kind}`;
}

/**
 * 初始化 libavoid WASM 模块。
 *
 * - Node/Vitest 环境不传路径，由 `@mr_mint/elkjs-libavoid` 自动定位 `node_modules` 中的 WASM；
 * - 浏览器环境默认按当前 `document.baseURI` 解析 `./libavoid.wasm`，适配根路径和子目录反代。
 */
export function initLibavoid(wasmUrl?: string): Promise<void> {
  if (readyPromise) return readyPromise;
  const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);
  const resolvedUrl =
    wasmUrl ??
    (!isNode && typeof document !== 'undefined'
      ? new URL('./libavoid.wasm', document.baseURI).href
      : undefined);

  readyPromise = elkLibavoidInit(resolvedUrl).catch((err) => {
    // ★ 初始化失败时不锁死缓存，避免瞬时网络抖动后无法重试
    readyPromise = null;
    throw err;
  });
  return readyPromise;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function isMountLayer(layer?: string): boolean {
  return layer === 'data' || layer === 'support';
}

function hasVerticalObstacleBetween(
  a: LibavoidNodeInput,
  b: LibavoidNodeInput,
  allNodes: ReadonlyArray<LibavoidNodeInput>,
): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x + a.w, b.x + b.w);
  const upperBottom = Math.min(a.y + a.h, b.y + b.h);
  const lowerTop = Math.max(a.y, b.y);
  if (lowerTop <= upperBottom) return false;

  for (const n of allNodes) {
    if (n.id === a.id || n.id === b.id) continue;
    const xOverlap = n.x < maxX - 2 && n.x + n.w > minX + 2;
    const yBetween = n.y + n.h > upperBottom - 2 && n.y < lowerTop + 2;
    if (xOverlap && yBetween) return true;
  }
  return false;
}

function hasHorizontalObstacleBetween(
  a: LibavoidNodeInput,
  b: LibavoidNodeInput,
  allNodes: ReadonlyArray<LibavoidNodeInput>,
): boolean {
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y + a.h, b.y + b.h);
  const leftRight = Math.min(a.x + a.w, b.x + b.w);
  const rightLeft = Math.max(a.x, b.x);
  if (rightLeft <= leftRight) return false;

  for (const n of allNodes) {
    if (n.id === a.id || n.id === b.id) continue;
    const yOverlap = n.y < maxY - 2 && n.y + n.h > minY + 2;
    const xBetween = n.x + n.w > leftRight - 2 && n.x < rightLeft + 2;
    if (yOverlap && xBetween) return true;
  }
  return false;
}

/**
 * 为一条边选择源端与目标端最合理的连线侧：
 * - 主干节点在横向模式走 EAST/WEST，纵向模式走 SOUTH/NORTH；反向边直接从对侧直出直入，不再绕大圈
 * - 数据体 / 支撑层挂载框与主干正交分离：横向模式走 NORTH/SOUTH，纵向模式走 WEST/EAST，避免挤占主干通道
 * - 同列（或同行）连线若中间隔了兄弟节点，则改从侧翼出/入以避让障碍
 */
export function choosePortSides(
  a: LibavoidNodeInput,
  b: LibavoidNodeInput,
  allNodes: ReadonlyArray<LibavoidNodeInput>,
  direction: RoutingDirection,
): { aSide: PortSide; bSide: PortSide } {
  const horizGapAB = b.x - (a.x + a.w);
  const horizGapBA = a.x - (b.x + b.w);
  const vertGapAB = b.y - (a.y + a.h);
  const vertGapBA = a.y - (b.y + b.h);
  const aCenterX = a.x + a.w / 2;
  const aCenterY = a.y + a.h / 2;
  const bCenterX = b.x + b.w / 2;
  const bCenterY = b.y + b.h / 2;

  const involvesMount = isMountLayer(a.layer) || isMountLayer(b.layer);
  const sameMountLayer = isMountLayer(a.layer) && a.layer === b.layer;

  if (direction === 'horizontal') {
    if (involvesMount && !sameMountLayer) {
      if (vertGapBA >= -2) return { aSide: 'NORTH', bSide: 'SOUTH' };
      if (vertGapAB >= -2) return { aSide: 'SOUTH', bSide: 'NORTH' };
    }
    if (horizGapAB >= -4) return { aSide: 'EAST', bSide: 'WEST' };
    if (horizGapBA >= -4) return { aSide: 'WEST', bSide: 'EAST' };

    if (hasVerticalObstacleBetween(a, b, allNodes)) {
      return { aSide: 'EAST', bSide: 'EAST' };
    }
    return bCenterY >= aCenterY
      ? { aSide: 'SOUTH', bSide: 'NORTH' }
      : { aSide: 'NORTH', bSide: 'SOUTH' };
  }

  if (involvesMount && !sameMountLayer) {
    if (horizGapBA >= -2) return { aSide: 'WEST', bSide: 'EAST' };
    if (horizGapAB >= -2) return { aSide: 'EAST', bSide: 'WEST' };
  }
  if (vertGapAB >= -4) return { aSide: 'SOUTH', bSide: 'NORTH' };
  if (vertGapBA >= -4) return { aSide: 'NORTH', bSide: 'SOUTH' };

  if (hasHorizontalObstacleBetween(a, b, allNodes)) {
    return { aSide: 'SOUTH', bSide: 'SOUTH' };
  }
  return bCenterX >= aCenterX
    ? { aSide: 'EAST', bSide: 'WEST' }
    : { aSide: 'WEST', bSide: 'EAST' };
}

function normalizeMethodName(raw: string): string {
  const withoutParams = raw.replace(/\([^)]*\)$/, '');
  const afterHash = withoutParams.split('#').pop() ?? withoutParams;
  return (afterHash.split(':').pop() ?? afterHash).trim();
}

function resolveMethodRowOffset(
  node: LibavoidNodeInput,
  side: PortSide,
  rawCandidate: string | undefined,
  rowTops?: Readonly<Record<string, number>>,
): number | undefined {
  if (!rawCandidate || !rowTops) return undefined;
  if (side !== 'EAST' && side !== 'WEST') return undefined;

  const normalized = normalizeMethodName(rawCandidate);
  const candidates = normalized === rawCandidate ? [rawCandidate] : [rawCandidate, normalized];
  for (const name of candidates) {
    const top = rowTops[`${node.id}::${name}`];
    if (top !== undefined) {
      return top + METHOD_ROW_H / 2;
    }
  }
  return undefined;
}

interface PortRequest {
  portId: string;
  edgeIndex: number;
  side: PortSide;
  sideLength: number;
  sideOrigin: number;
  preferredOffset: number | undefined;
  oppositeAnchor: number;
}

/**
 * 对同一节点同一侧上的多个端口执行最小间距避让。
 *
 * - 若端口携带方法行坐标，则在贴近原坐标的同时把重合点按目标顺序错开；
 * - 若端口无固定坐标（普通类框边缘），则围绕侧边中点做对称均匀分布。
 */
function spreadSideOffsets(requests: ReadonlyArray<PortRequest>): number[] {
  const n = requests.length;
  if (n === 0) return [];
  const sideLen = requests[0].sideLength;
  const pad = Math.min(PORT_EDGE_PAD, sideLen * 0.2);
  const minPos = pad;
  const maxPos = Math.max(pad, sideLen - pad);

  if (n === 1) {
    const pref = requests[0].preferredOffset;
    return [pref !== undefined ? clamp(pref, minPos, maxPos) : sideLen / 2];
  }

  const avail = Math.max(0, maxPos - minPos);
  const sep = Math.min(PORT_MIN_SEP, avail / (n - 1));
  const hasAnyPreferred = requests.some((r) => r.preferredOffset !== undefined);

  if (!hasAnyPreferred) {
    const span = (n - 1) * sep;
    const start = clamp(sideLen / 2 - span / 2, minPos, Math.max(minPos, maxPos - span));
    return requests.map((_, i) => start + i * sep);
  }

  // ★ 同一方法行若连出多条边，先围绕该方法行中心预错开，避免单调往一侧挤压
  const baseTargets = requests.map((r) =>
    clamp(r.preferredOffset ?? r.oppositeAnchor - r.sideOrigin, minPos, maxPos),
  );
  const positions = [...baseTargets];
  let runStart = 0;
  while (runStart < n) {
    let runEnd = runStart + 1;
    while (runEnd < n && Math.abs(baseTargets[runEnd] - baseTargets[runStart]) < 1) {
      runEnd += 1;
    }
    const count = runEnd - runStart;
    if (count > 1) {
      const center = baseTargets[runStart];
      const runSpan = (count - 1) * sep;
      for (let i = 0; i < count; i++) {
        positions[runStart + i] = clamp(center - runSpan / 2 + i * sep, minPos, maxPos);
      }
    }
    runStart = runEnd;
  }

  // ★ 正反向等距松弛，保证严格单调递增且不越出 [minPos, maxPos]
  positions[0] = clamp(positions[0], minPos, maxPos);
  for (let i = 1; i < n; i++) {
    positions[i] = Math.max(positions[i], positions[i - 1] + sep);
  }
  positions[n - 1] = Math.min(positions[n - 1], maxPos);
  for (let i = n - 2; i >= 0; i--) {
    positions[i] = Math.min(positions[i], positions[i + 1] - sep);
  }
  positions[0] = Math.max(positions[0], minPos);
  for (let i = 1; i < n; i++) {
    positions[i] = Math.max(positions[i], positions[i - 1] + sep);
  }

  return positions;
}

interface EndpointSpec {
  sourcePortId: string;
  targetPortId: string;
  sourceSide: PortSide;
  targetSide: PortSide;
}

function buildPortsAndEndpoints(
  nodes: ReadonlyArray<LibavoidNodeInput>,
  edges: ReadonlyArray<LibavoidEdgeInput>,
  nodeMap: ReadonlyMap<string, LibavoidNodeInput>,
  direction: RoutingDirection,
  rowTops?: Readonly<Record<string, number>>,
): {
  nodePorts: Map<string, ElkPort[]>;
  edgeEndpoints: Map<number, EndpointSpec>;
} {
  const groups = new Map<string, PortRequest[]>();
  const edgeEndpoints = new Map<number, EndpointSpec>();

  const sideMetric = (
    node: LibavoidNodeInput,
    side: PortSide,
  ): { origin: number; length: number } =>
    side === 'EAST' || side === 'WEST'
      ? { origin: node.y, length: Math.max(1, node.h) }
      : { origin: node.x, length: Math.max(1, node.w) };

  const oppositeCenterAlongSide = (other: LibavoidNodeInput, side: PortSide): number =>
    side === 'EAST' || side === 'WEST' ? other.y + other.h / 2 : other.x + other.w / 2;

  edges.forEach((edge, i) => {
    const a = nodeMap.get(edge.from);
    const b = nodeMap.get(edge.to);
    if (!a || !b || a.id === b.id) return;

    const { aSide, bSide } = choosePortSides(a, b, nodes, direction);
    const sourcePortId = `p:${i}:src`;
    const targetPortId = `p:${i}:dst`;
    edgeEndpoints.set(i, {
      sourcePortId,
      targetPortId,
      sourceSide: aSide,
      targetSide: bSide,
    });

    const aPref = resolveMethodRowOffset(a, aSide, edge.method?.from ?? edge.label, rowTops);
    const bPref = resolveMethodRowOffset(b, bSide, edge.method?.to, rowTops);

    const aMetric = sideMetric(a, aSide);
    const bMetric = sideMetric(b, bSide);
    const aOppAnchor = bPref !== undefined && (bSide === 'EAST' || bSide === 'WEST') && (aSide === 'EAST' || aSide === 'WEST')
      ? b.y + bPref
      : oppositeCenterAlongSide(b, aSide);
    const bOppAnchor = aPref !== undefined && (aSide === 'EAST' || aSide === 'WEST') && (bSide === 'EAST' || bSide === 'WEST')
      ? a.y + aPref
      : oppositeCenterAlongSide(a, bSide);

    const aGroupKey = `${a.id}::${aSide}`;
    const aList = groups.get(aGroupKey) ?? [];
    aList.push({
      portId: sourcePortId,
      edgeIndex: i,
      side: aSide,
      sideLength: aMetric.length,
      sideOrigin: aMetric.origin,
      preferredOffset: aPref,
      oppositeAnchor: aOppAnchor,
    });
    groups.set(aGroupKey, aList);

    const bGroupKey = `${b.id}::${bSide}`;
    const bList = groups.get(bGroupKey) ?? [];
    bList.push({
      portId: targetPortId,
      edgeIndex: i,
      side: bSide,
      sideLength: bMetric.length,
      sideOrigin: bMetric.origin,
      preferredOffset: bPref,
      oppositeAnchor: bOppAnchor,
    });
    groups.set(bGroupKey, bList);
  });

  const nodePorts = new Map<string, ElkPort[]>();
  for (const [groupKey, list] of groups.entries()) {
    const splitIdx = groupKey.lastIndexOf('::');
    const nodeId = groupKey.slice(0, splitIdx);
    const node = nodeMap.get(nodeId);
    if (!node) continue;

    // ★ 按目标方位（或方法行位置）排序，减少刚出框就交叉的情况
    list.sort((lhs, rhs) => {
      const lKey =
        lhs.preferredOffset !== undefined
          ? lhs.preferredOffset
          : lhs.oppositeAnchor - lhs.sideOrigin;
      const rKey =
        rhs.preferredOffset !== undefined
          ? rhs.preferredOffset
          : rhs.oppositeAnchor - rhs.sideOrigin;
      if (Math.abs(lKey - rKey) > 0.5) return lKey - rKey;
      if (Math.abs(lhs.oppositeAnchor - rhs.oppositeAnchor) > 0.5) {
        return lhs.oppositeAnchor - rhs.oppositeAnchor;
      }
      return lhs.edgeIndex - rhs.edgeIndex;
    });

    const offsets = spreadSideOffsets(list);
    const portsForNode = nodePorts.get(nodeId) ?? [];
    const nw = Math.max(1, node.w);
    const nh = Math.max(1, node.h);

    list.forEach((req, idx) => {
      const offset = offsets[idx];
      let px = 0;
      let py = 0;
      switch (req.side) {
        case 'NORTH':
          px = offset;
          py = 0;
          break;
        case 'SOUTH':
          px = offset;
          py = nh;
          break;
        case 'WEST':
          px = 0;
          py = offset;
          break;
        case 'EAST':
          px = nw;
          py = offset;
          break;
      }
      portsForNode.push({
        id: req.portId,
        x: px,
        y: py,
        width: 0,
        height: 0,
        properties: { 'port.side': req.side },
      });
    });

    nodePorts.set(nodeId, portsForNode);
  }

  return { nodePorts, edgeEndpoints };
}

function simplifyOrthogonalPolyline(raw: ReadonlyArray<ElkPoint>): ElkPoint[] {
  const deduped: ElkPoint[] = [];
  for (const pt of raw) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 0.05) {
      deduped.push({ x: pt.x, y: pt.y });
    }
  }
  if (deduped.length <= 2) return deduped;

  let changed = true;
  let pts = deduped;
  while (changed && pts.length > 2) {
    changed = false;
    const next: ElkPoint[] = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = next[next.length - 1];
      const b = pts[i];
      const c = pts[i + 1];
      const collinearX = Math.abs(a.x - b.x) < 0.05 && Math.abs(b.x - c.x) < 0.05;
      const collinearY = Math.abs(a.y - b.y) < 0.05 && Math.abs(b.y - c.y) < 0.05;
      if (collinearX || collinearY) {
        changed = true;
        continue;
      }
      next.push(b);
    }
    next.push(pts[pts.length - 1]);
    pts = next;
  }
  return pts;
}

function routeResultToEdgeRoute(
  res: RouteResult,
  offsetX: number,
  offsetY: number,
): RoutedEdgeResult {
  const shifted: ElkPoint[] = [res.sourcePoint, ...res.bendPoints, res.targetPoint].map((p) => ({
    x: p.x - offsetX,
    y: p.y - offsetY,
  }));
  const pts = simplifyOrthogonalPolyline(shifted);

  if (pts.length < 2) {
    const p = pts[0] ?? { x: 0, y: 0 };
    return {
      d: `M ${round1(p.x)} ${round1(p.y)}`,
      mid: { x: p.x, y: p.y },
      tip: { x: p.x, y: p.y },
      angle: 0,
    };
  }

  const tip = { ...pts[pts.length - 1] };
  const prev = pts[pts.length - 2];
  const lastDx = tip.x - prev.x;
  const lastDy = tip.y - prev.y;
  const lastLen = Math.hypot(lastDx, lastDy);
  const angle = lastLen > 1e-6 ? Math.atan2(lastDy, lastDx) : 0;

  // ★ 终点回退 ARROW_GAP（2px），保留 >= 0.5px 末段切线以保证 markerEnd 箭头朝向精确
  if (lastLen > 0.5) {
    const pull = Math.min(ARROW_GAP, lastLen - 0.5);
    const ratio = pull / lastLen;
    pts[pts.length - 1] = {
      x: tip.x - lastDx * ratio,
      y: tip.y - lastDy * ratio,
    };
  }

  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    segLens.push(len);
    totalLen += len;
  }

  let mid = {
    x: (pts[0].x + pts[pts.length - 1].x) / 2,
    y: (pts[0].y + pts[pts.length - 1].y) / 2,
  };
  let midSeg: RoutedEdgeResult['midSeg'];

  if (totalLen > 1e-6) {
    let target = totalLen / 2;
    for (let i = 0; i < segLens.length; i++) {
      const len = segLens[i];
      if (target <= len || i === segLens.length - 1) {
        const t = len > 1e-6 ? clamp(target / len, 0, 1) : 0.5;
        const a = pts[i];
        const b = pts[i + 1];
        mid = {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
        };
        midSeg = {
          horizontal: Math.abs(b.x - a.x) >= Math.abs(b.y - a.y),
          length: len,
        };
        break;
      }
      target -= len;
    }
  }

  const d = pts
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${round1(p.x)} ${round1(p.y)}`)
    .join(' ');

  return { d, mid, tip, angle, midSeg };
}

function fallbackRoute(
  edge: LibavoidEdgeInput,
  nodeMap: ReadonlyMap<string, LibavoidNodeInput>,
  nodes: ReadonlyArray<LibavoidNodeInput>,
  direction: RoutingDirection,
): RoutedEdgeResult | null {
  const a = nodeMap.get(edge.from);
  const b = nodeMap.get(edge.to);
  if (!a || !b) return null;
  const obstacles: Obstacle[] = [];
  for (const n of nodes) {
    if (n.id === a.id || n.id === b.id) continue;
    obstacles.push({ x: n.x, y: n.y, w: n.w, h: n.h });
  }
  return routeOrthogonal(a, b, 0, direction, obstacles);
}

/**
 * 使用 libavoid 为当前画布批量计算正交避障路由，并发散端口避免连线重叠。
 *
 * - 将整体坐标系平移至正象限（规避 data 挂载区负 y 带来的坐标边界异常）
 * - 任一单边未返回结果或 WASM 异常时自动降级到 `routeOrthogonal`
 */
export async function routeWithLibavoid(
  nodes: ReadonlyArray<LibavoidNodeInput>,
  edges: ReadonlyArray<LibavoidEdgeInput>,
  direction: RoutingDirection,
  options: RouteCanvasOptions = {},
): Promise<Map<string, RoutedEdgeResult>> {
  const result = new Map<string, RoutedEdgeResult>();
  if (edges.length === 0) return result;

  const nodeMap = new Map<string, LibavoidNodeInput>();
  let minX = 0;
  let minY = 0;
  for (const n of nodes) {
    nodeMap.set(n.id, n);
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
  }

  const offsetX = COORD_SHIFT_PAD - minX;
  const offsetY = COORD_SHIFT_PAD - minY;

  const { nodePorts, edgeEndpoints } = buildPortsAndEndpoints(
    nodes,
    edges,
    nodeMap,
    direction,
    options.rowTops,
  );

  const elkChildren: ElkNode[] = nodes.map((n) => ({
    id: n.id,
    x: n.x + offsetX,
    y: n.y + offsetY,
    width: Math.max(1, n.w),
    height: Math.max(1, n.h),
    ports: nodePorts.get(n.id),
  }));

  const elkEdges: ElkEdge[] = [];
  edges.forEach((edge, i) => {
    const ep = edgeEndpoints.get(i);
    if (!ep) return;
    elkEdges.push({
      id: edgeKey(edge, i),
      source: edge.from,
      target: edge.to,
      sourcePort: ep.sourcePortId,
      targetPort: ep.targetPortId,
    });
  });

  if (elkEdges.length === 0) {
    edges.forEach((edge, i) => {
      const fb = fallbackRoute(edge, nodeMap, nodes, direction);
      if (fb) result.set(edgeKey(edge, i), fb);
    });
    return result;
  }

  const graph: ElkGraph = {
    id: 'root',
    children: elkChildren,
    edges: elkEdges,
  };

  let routed: Map<string, RouteResult>;
  try {
    await initLibavoid(options.wasmUrl);
    routed = await routeEdges(graph, LIBAVOID_ROUTER_OPTIONS);
  } catch {
    edges.forEach((edge, i) => {
      const fb = fallbackRoute(edge, nodeMap, nodes, direction);
      if (fb) result.set(edgeKey(edge, i), fb);
    });
    return result;
  }

  edges.forEach((edge, i) => {
    const key = edgeKey(edge, i);
    const rr = routed.get(key);
    if (rr) {
      result.set(key, routeResultToEdgeRoute(rr, offsetX, offsetY));
      return;
    }
    const fb = fallbackRoute(edge, nodeMap, nodes, direction);
    if (fb) result.set(key, fb);
  });

  return result;
}

interface LabelBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function labelBoxAt(x: number, y: number, width: number): LabelBox {
  return {
    left: x - width / 2,
    right: x + width / 2,
    top: y - 10,
    bottom: y + 4,
  };
}

function boxesOverlap(a: LabelBox, b: LabelBox, margin: number): boolean {
  return !(
    a.right + margin <= b.left ||
    a.left >= b.right + margin ||
    a.bottom + margin <= b.top ||
    a.top >= b.bottom + margin
  );
}

/**
 * 为带标签的边做二次错位排布，避免平行邻近边的文字叠在一起：
 * 1. 先尝试沿边自身主线段左右（或上下）滑动，让标签仍贴近各自所属的线；
 * 2. 若线段过短仍碰撞，再做最小幅度法向偏移。
 */
export function spreadEdgeLabels(
  items: ReadonlyArray<EdgeLabelInput>,
  obstacles: ReadonlyArray<RouteNode> = [],
): Map<string, { x: number; y: number }> {
  const placed = new Map<string, { x: number; y: number }>();
  if (items.length === 0) return placed;

  const nodeBoxes: LabelBox[] = obstacles.map((n) => ({
    left: n.x,
    top: n.y,
    right: n.x + n.w,
    bottom: n.y + n.h,
  }));

  const sorted = [...items].sort((lhs, rhs) => {
    const dy = lhs.route.mid.y - rhs.route.mid.y;
    if (Math.abs(dy) > 1) return dy;
    return lhs.route.mid.x - rhs.route.mid.x;
  });

  const occupied: LabelBox[] = [];

  for (const item of sorted) {
    const width = Math.max(24, item.label.length * LABEL_CHAR_W + LABEL_PAD_X);
    const baseX = item.route.mid.x;
    const baseY = item.route.mid.y + LABEL_OFFSET_Y;

    const candidates: Array<{ x: number; y: number }> = [{ x: baseX, y: baseY }];

    const seg = item.route.midSeg;
    if (seg) {
      if (seg.horizontal) {
        const maxSlide = Math.max(0, seg.length * 0.36 - width * 0.35);
        for (const step of [28, -28, 56, -56, 84, -84]) {
          if (Math.abs(step) <= maxSlide) {
            candidates.push({ x: baseX + step, y: baseY });
          }
        }
      } else {
        const maxSlide = Math.max(0, seg.length * 0.36 - LABEL_BOX_H * 0.5);
        for (const step of [-16, 16, -32, 32]) {
          if (Math.abs(step) <= maxSlide) {
            candidates.push({ x: baseX, y: baseY + step });
          }
        }
      }
    }

    for (const dy of [-14, 18, -28, 32, -42, 46]) {
      candidates.push({ x: baseX, y: baseY + dy });
    }

    let chosen = candidates[0];
    let foundClean = false;

    for (const cand of candidates) {
      const box = labelBoxAt(cand.x, cand.y, width);
      const hitsLabel = occupied.some((o) => boxesOverlap(box, o, 3));
      const hitsNode = nodeBoxes.some((n) => boxesOverlap(box, n, 2));
      if (!hitsLabel && !hitsNode) {
        chosen = cand;
        foundClean = true;
        break;
      }
    }

    if (!foundClean) {
      for (const cand of candidates) {
        const box = labelBoxAt(cand.x, cand.y, width);
        if (!occupied.some((o) => boxesOverlap(box, o, 3))) {
          chosen = cand;
          break;
        }
      }
    }

    placed.set(item.key, chosen);
    occupied.push(labelBoxAt(chosen.x, chosen.y, width));
  }

  return placed;
}
