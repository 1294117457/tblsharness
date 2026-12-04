import type React from 'react';
import { useAppState } from '../state/context';

/** 模块面板 —— 业务模块（人 / Agent 写的语义层）。 */
export function ModulesPanel(): React.ReactElement {
  const state = useAppState();

  if (state.modules.length === 0) {
    return <div className="empty">还没有模块</div>;
  }

  return (
    <div className="modules-panel">
      {state.modules.map((m) => (
        <section key={m.id} className="module-card">
          <header>
            <h3>{m.name ?? m.id}</h3>
            <span className={`pill ${m.status ?? 'idle'}`}>{m.status ?? 'unknown'}</span>
          </header>
          {m.summary ? <p>{m.summary}</p> : <p className="dim">暂无语义摘要</p>}
          {m.purpose && <p className="purpose">{m.purpose}</p>}
          <div className="module-stats">
            <span>{m.codeUnits?.length ?? 0} 单元</span>
            <span>{m.routes?.length ?? 0} 路由</span>
            <span>{m.tables?.length ?? 0} 表</span>
            {m.owner && <span>@{m.owner}</span>}
          </div>
          {m.next && <div className="next">下一步：{m.next}</div>}
          {m.tables && m.tables.length > 0 && (
            <div className="chips">
              {m.tables.slice(0, 12).map((t) => (
                <span key={t.key} className="chip table">
                  {t.key}
                </span>
              ))}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

/** 漂移面板 —— 一致性检查结果。 */
export function DriftPanel(): React.ReactElement {
  const state = useAppState();

  if (state.drifts.length === 0) {
    return <div className="empty">没有发现问题 —— 工程现状是一致的</div>;
  }

  return (
    <div className="drift-panel">
      {state.drifts.map((d, i) => (
        <div key={i} className={`drift-row sev-${d.severity}`}>
          <span className="drift-sev">{d.severity}</span>
          <span className="drift-rule">{d.rule}</span>
          <span className="drift-detail">{d.detail}</span>
          {d.hint && <span className="drift-hint">{d.hint}</span>}
        </div>
      ))}
    </div>
  );
}
