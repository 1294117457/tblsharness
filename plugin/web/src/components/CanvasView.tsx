import { useMemo } from 'react';
import type React from 'react';
import { useAppState } from '../state/context';

/**
 * 工作区画布 —— 工程的全局鸟瞰。
 *
 * ★ v2：画的是**链路**而不是「随便 4 个类名」。
 *   每个工程一列，列里是它的候选域（业务域），
 *   候选域里是链路条数 —— 直接看出「哪个工程实现了多少功能」。
 *
 *   跨工程的对应关系（前端路由 ≡ 后端接口）用虚线标注在两端。
 */
export function CanvasView(): React.ReactElement {
  const state = useAppState();

  // ★ 跨栈对应关系 —— 前端路由 ≡ 后端接口
  //   用于在画布上把「同一功能的两个实现」连起来。
  const crossPairs = useMemo(() => {
    const entryById = new Map(state.entries.map((e) => [e.id, e]));
    const out: { from: string; to: string; label: string }[] = [];
    const seen = new Set<string>();
    for (const chain of state.chains) {
      for (const cp of chain.counterparts ?? []) {
        const other = entryById.get(cp);
        if (!other) continue;
        // 只画跨工程的方向，避免重复
        if (chain.projectId === other.projectId) continue;
        const toChain = state.chains.find((c) => c.entryId === cp);
        if (!toChain) continue;
        const key = [chain.id, toChain.id].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          from: `p:${chain.projectId}`,
          to: `p:${toChain.projectId}`,
          label: `${chain.label} ↔ ${toChain.label}`,
        });
      }
    }
    return out;
  }, [state.chains, state.entries]);

  // ── 节点：工程 + 数据库 ──
  const nodes = useMemo(() => {
    const list: {
      id: string;
      title: string;
      sub: string;
      kind: 'frontend' | 'backend' | 'db' | 'other';
      lines: string[];
    }[] = [];

    const clusters = (state.taxonomy?.groups ?? []).filter((g) => g.dimension === 'cluster');

    for (const p of state.projects) {
      const units = state.units.filter((u) => u.projectId === p.id);
      const chains = state.chains.filter((c) => c.projectId === p.id);
      const entries = state.entries.filter((e) => e.projectId === p.id);
      const tables = new Set<string>();
      for (const u of units) for (const t of u.tables ?? []) tables.add(t.key);

      const isFrontend = units.some((u) => u.stack === 'vue' || u.stack === 'react');
      const projectClusters = clusters.filter((c) => c.projectId === p.id);

      list.push({
        id: `p:${p.id}`,
        title: p.name ?? p.id,
        sub: `${units.length} 单元 · ${entries.length} 入口 · ${chains.length} 链路 · ${tables.size} 表`,
        kind: isFrontend ? 'frontend' : 'backend',
        lines: [
          ...projectClusters
            .slice(0, 4)
            .map((c) => `${c.label} (${c.chainIds?.length ?? 0} 链路)`),
          ...(tables.size
            ? [`表: ${[...tables].slice(0, 3).join(', ')}${tables.size > 3 ? ' …' : ''}`]
            : []),
        ],
      });
    }

    for (const db of state.databases) {
      const snap = state.snapshots[db.id];
      const tableCount = snap?.tables?.length ?? db.tableCount ?? 0;
      list.push({
        id: `d:${db.id}`,
        title: db.name ?? db.id,
        sub: `${db.driver ?? 'unknown'} · ${tableCount} 表`,
        kind: 'db',
        lines: (snap?.tables ?? []).slice(0, 5).map((t) => t.key),
      });
    }

    return list;
  }, [state.projects, state.units, state.chains, state.entries, state.taxonomy, state.databases, state.snapshots]);

  // ── 关系边（http / table）──
  const edges = useMemo(() => {
    const projectOfUnit = new Map<string, string>();
    for (const u of state.units) projectOfUnit.set(u.id, u.projectId);

    const out: { from: string; to: string; label: string; kind: string }[] = [];

    for (const l of state.links) {
      if (l.kind !== 'http') continue;
      const fromProj = projectOfUnit.get(l.from);
      const toProj = projectOfUnit.get(l.to);
      if (!fromProj || !toProj || fromProj === toProj) continue;
      out.push({ from: `p:${fromProj}`, to: `p:${toProj}`, label: l.via ?? '', kind: 'http' });
    }

    for (const l of state.links) {
      if (l.kind !== 'table' || !l.tableKey) continue;
      const fromProj = projectOfUnit.get(l.from);
      if (!fromProj) continue;
      const db = state.databases.find((d) => l.to.includes(d.id));
      if (!db) continue;
      out.push({ from: `p:${fromProj}`, to: `d:${db.id}`, label: l.tableKey, kind: 'table' });
    }

    // ★ 跨栈对应 —— 前端路由 ≡ 后端接口（counterparts）
    for (const e of crossPairs) {
      out.push({ from: e.from, to: e.to, label: e.label, kind: 'cross' });
    }
    return out;
  }, [state.links, state.units, state.databases, crossPairs]);

  if (nodes.length === 0) {
    return <div className="empty">画布为空 —— 先添加工程并扫描</div>;
  }

  const positions = new Map<string, { x: number; y: number }>();
  const colWidth = 340;
  const colGap = 90;
  const rowHeight = 130;

  const columns: Record<string, number> = { frontend: 0, backend: 1, db: 2, other: 1 };
  const perColumn = new Map<number, number>();
  for (const n of nodes) {
    const col = columns[n.kind];
    const row = perColumn.get(col) ?? 0;
    perColumn.set(col, row + 1);
    positions.set(n.id, { x: 40 + col * (colWidth + colGap), y: 30 + row * rowHeight });
  }

  const maxY = Math.max(...[...positions.values()].map((p) => p.y), 300) + 140;
  const maxX = Math.max(...[...positions.values()].map((p) => p.x), 400) + colWidth + 40;

  return (
    <div className="canvas-wrap">
      <svg className="canvas-edges" width={maxX} height={maxY}>
        {edges.map((e, i) => {
          const a = positions.get(e.from);
          const b = positions.get(e.to);
          if (!a || !b) return null;
          const x1 = a.x + colWidth;
          const y1 = a.y + 34;
          const x2 = b.x;
          const y2 = b.y + 34;
          return (
            <g key={i}>
              <path
                d={`M ${x1} ${y1} C ${x1 + 50} ${y1}, ${x2 - 50} ${y2}, ${x2} ${y2}`}
                className={`edge ${e.kind}`}
              />
              <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 4} className="edge-label">
                {e.label}
              </text>
            </g>
          );
        })}
      </svg>

      <div className="canvas-nodes" style={{ width: maxX, height: maxY }}>
        {nodes.map((n) => {
          const pos = positions.get(n.id)!;
          return (
            <div
              key={n.id}
              className={`canvas-node ${n.kind}`}
              style={{ left: pos.x, top: pos.y, width: colWidth }}
            >
              <div className="cn-title">{n.title}</div>
              <div className="cn-sub">{n.sub}</div>
              <div className="cn-lines">
                {n.lines.map((l, i) => (
                  <span key={i}>{l}</span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
