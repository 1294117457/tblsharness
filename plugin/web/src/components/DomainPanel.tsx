import { useEffect, useState } from 'react';
import type React from 'react';
import { api } from '../api/client';
import { useAppActions, useAppState } from '../state/context';
import type { DomainView as DomainViewModel } from '../api/types';

/**
 * 领域视图 —— 前端 / 后端 / 数据库 三合一。
 *
 * ★ 这是「贯穿」的落地：
 *   左边选领域，右边看它在三层分别落在哪些文件、哪些表，
 *   以及前端→后端→表 的跨链证据。
 */
export function DomainPanel(): React.ReactElement {
  const state = useAppState();
  const actions = useAppActions();
  const [view, setView] = useState<DomainViewModel | null>(null);
  const [loading, setLoading] = useState(false);

  const domains = state.domains?.domains ?? [];
  const proposals = state.domains?.proposals ?? [];

  // 选中领域 → 拉视图
  useEffect(() => {
    const id = state.selectedDomainId;
    if (!id) {
      setView(null);
      return;
    }
    setLoading(true);
    api
      .domainView(id)
      .then(setView)
      .catch(() => setView(null))
      .finally(() => setLoading(false));
  }, [state.selectedDomainId, state.domains]);

  return (
    <div className="domain-panel">
      <div className="domain-list">
        <div className="group-head">
          <span>领域 ({domains.length})</span>
        </div>
        {domains.length === 0 && (
          <div className="empty-hint">
            还没有领域划分。让 Agent 用 <code>codial_taxonomy</code> + <code>codial_links</code> 规划，
            再用 <code>codial_propose_domains</code> 提交。
          </div>
        )}
        {domains.map((d) => (
          <button
            key={d.id}
            className={`domain-item ${state.selectedDomainId === d.id ? 'active' : ''}`}
            onClick={() => actions.selectDomain(d.id)}
          >
            <span className="domain-name">{d.name ?? d.id}</span>
            <span className={`pill ${d.status}`}>{d.status}</span>
            <span className="domain-meta">{d.members.length} 单元</span>
          </button>
        ))}

        {proposals.length > 0 && (
          <>
            <div className="group-head">
              <span>待确认提案 ({proposals.length})</span>
              <button className="btn-sm" onClick={() => void actions.applyDomains()}>
                全部应用
              </button>
            </div>
            {proposals.map((d) => (
              <div key={d.id} className="domain-item proposal">
                <span className="domain-name">{d.name ?? d.id}</span>
                <span className={`pill ${d.status}`}>{d.status}</span>
                <span className="domain-meta">{d.members.length} 单元</span>
                {d.rationale && <p className="rationale">{d.rationale}</p>}
              </div>
            ))}
          </>
        )}
      </div>

      <div className="domain-detail">
        {loading && <div className="empty">加载中…</div>}
        {!loading && !view && (
          <div className="empty">选择一个领域，查看它贯穿前端、后端、数据库的全貌</div>
        )}
        {view && !loading && <DomainDetail view={view} />}
      </div>
    </div>
  );
}

/** 领域详情。 */
function DomainDetail({ view }: { view: DomainViewModel }): React.ReactElement {
  return (
    <div className="domain-detail-inner">
      <header className="domain-head">
        <h2>
          {view.name ?? view.domain}
          <span className={`pill ${view.status ?? 'unknown'}`}>{view.status ?? 'unknown'}</span>
        </h2>
        {view.summary && <p className="domain-summary">{view.summary}</p>}
        {view.rationale && (
          <p className="rationale">
            <b>划分理由：</b>
            {view.rationale}
          </p>
        )}
        <div className="domain-stats">
          <span>{view.stats.units} 单元</span>
          <span>{view.stats.frontendFiles} 前端文件</span>
          <span>{view.stats.backendFiles} 后端文件</span>
          <span>{view.stats.tables} 表</span>
          <span>{view.stats.chains} 跨链</span>
        </div>
      </header>

      {/* ── 三层并排 ── */}
      <div className="trio">
        <section className="trio-col frontend">
          <h4>前端</h4>
          <ul>
            {view.frontend.files.map((f) => (
              <li key={f} title={f}>
                {f}
              </li>
            ))}
            {view.frontend.files.length === 0 && <li className="dim">（无）</li>}
          </ul>
          {view.frontend.routes.length > 0 && (
            <div className="routes">
              {view.frontend.routes.map((r) => (
                <code key={`${r.method} ${r.path}`}>
                  {r.method} {r.path}
                </code>
              ))}
            </div>
          )}
        </section>

        <section className="trio-col backend">
          <h4>后端</h4>
          <ul>
            {view.backend.files.map((f) => (
              <li key={f} title={f}>
                {f}
              </li>
            ))}
            {view.backend.files.length === 0 && <li className="dim">（无）</li>}
          </ul>
          {view.backend.routes.length > 0 && (
            <div className="routes">
              {view.backend.routes.map((r) => (
                <code key={`${r.method} ${r.path}`}>
                  {r.method} {r.path}
                </code>
              ))}
            </div>
          )}
        </section>

        <section className="trio-col database">
          <h4>数据库</h4>
          <ul>
            {view.database.tables.map((t) => (
              <li key={t.key}>
                <b>{t.key}</b>
                {t.schema && <span className="dim"> ({t.schema})</span>}
                {t.columns && <span className="dim"> · {t.columns.length} 列</span>}
                {t.usedBy && t.usedBy.length > 1 && (
                  <span className="shared" title={t.usedBy.join('\n')}>
                    共享 {t.usedBy.length}
                  </span>
                )}
              </li>
            ))}
            {view.database.tables.length === 0 && <li className="dim">（无）</li>}
          </ul>
        </section>
      </div>

      {/* ── 跨链证据 ── */}
      {view.chains.length > 0 && (
        <section className="chains">
          <h4>跨链证据 ({view.chains.length})</h4>
          <div className="chain-list">
            {view.chains.map((c, i) => (
              <div key={i} className="chain">
                <code className="chain-route">
                  {c.method} {c.path}
                </code>
                <span className="chain-flow">
                  <span className="node fe">{short(c.frontend)}</span>
                  <span className="arrow">→</span>
                  <span className="node be">{short(c.backend)}</span>
                  {c.tables && c.tables.length > 0 && (
                    <>
                      <span className="arrow">→</span>
                      <span className="node db">{c.tables.join(', ')}</span>
                    </>
                  )}
                </span>
                <span className="conf">{(c.confidence * 100).toFixed(0)}%</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── 其它侧 ── */}
      {view.others?.map((o) => (
        <section key={o.stack} className="others">
          <h4>{o.stack}</h4>
          <ul>
            {o.files.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** 缩短单元 id（去掉工程前缀和 side）。 */
function short(unitId?: string): string {
  if (!unitId) return '?';
  const parts = unitId.split(':');
  return parts[parts.length - 1] ?? unitId;
}
