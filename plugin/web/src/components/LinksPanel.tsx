import { useMemo, useState } from 'react';
import type React from 'react';
import { useAppState } from '../state/context';
import type { LinkKind } from '../api/types';

/**
 * 关系边面板 —— 贯穿前后端数据库的连接线。
 *
 * ★ 按 kind 分组展示：
 *   http  前端 api.ts → 后端 Controller
 *   table 代码 → 数据库表
 *   code  代码 → 代码
 */
export function LinksPanel(): React.ReactElement {
  const state = useAppState();
  const [filter, setFilter] = useState<LinkKind | 'all'>('all');

  const byKind = useMemo(() => {
    const map = new Map<LinkKind, number>();
    for (const l of state.links) map.set(l.kind, (map.get(l.kind) ?? 0) + 1);
    return map;
  }, [state.links]);

  const filtered = useMemo(
    () => (filter === 'all' ? state.links : state.links.filter((l) => l.kind === filter)),
    [state.links, filter],
  );

  if (state.links.length === 0) {
    return <div className="empty">没有关系边 —— 先运行一次扫描</div>;
  }

  return (
    <div className="links-panel">
      <div className="filter-bar">
        <button
          className={`chip-btn ${filter === 'all' ? 'active' : ''}`}
          onClick={() => setFilter('all')}
        >
          全部 {state.links.length}
        </button>
        {(['http', 'table', 'code'] as LinkKind[]).map((k) => (
          <button
            key={k}
            className={`chip-btn ${filter === k ? 'active' : ''}`}
            onClick={() => setFilter(k)}
            disabled={!byKind.get(k)}
          >
            {k} {byKind.get(k) ?? 0}
          </button>
        ))}
      </div>

      <div className="link-list">
        {filtered.slice(0, 300).map((l, i) => (
          <div key={i} className={`link-row kind-${l.kind}`}>
            <span className="link-from" title={l.fromFile ?? l.from}>
              {short(l.fromFile ?? l.from)}
            </span>
            <span className="link-arrow">→</span>
            <span className="link-to" title={l.toFile ?? l.to}>
              {short(l.toFile ?? l.to)}
            </span>
            {l.via && <code className="link-via">{l.via}</code>}
            <span className="conf">{(l.confidence * 100).toFixed(0)}%</span>
          </div>
        ))}
        {filtered.length > 300 && (
          <div className="empty-hint">只显示前 300 条（共 {filtered.length}）</div>
        )}
      </div>
    </div>
  );
}

/** 缩短路径（保留最后两段）。 */
function short(p: string): string {
  const parts = p.split('/');
  return parts.length <= 2 ? p : `…/${parts.slice(-2).join('/')}`;
}
