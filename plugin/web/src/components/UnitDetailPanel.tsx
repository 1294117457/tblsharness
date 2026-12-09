import { useEffect, useState } from 'react';
import type React from 'react';
import { api } from '../api/client';
import type { FieldRow, UnitDetail } from '../api/types';
import { roleClass, roleLabel } from './chainModel';

/**
 * ★★★ 单元详情面板 —— 「点开一个类，看清它到底是什么」。
 *
 * ══════════════════════════════════════════════════════════════
 * 解决什么
 *
 *   看板画的是**骨架**（层 → 方块）。点一个方块想知道
 *   「这个类有哪些方法、入参是什么、字段长什么样」时，
 *   以前什么都看不到 —— 数据在 facts.json 里躺着，前端没接。
 *
 *   这个面板把 `GET /api/units/:id` 的结果摊开：
 *     · 方法表（入参 / 出参 / 注解 / 调了谁）
 *     · 字段表（PO / DTO）
 *     · 上下游引用
 *     · ★ PO ↔ 数据库列 对照（最容易出 bug 的地方）
 *
 * ★ 设计原则：**只读、就地展开、不跳页**。
 *   用户的注意力在当前链路上，不该被弹窗打断。
 */

// ══════════════════════════════════════════════════════════
// 主面板
// ══════════════════════════════════════════════════════════

export function UnitDetailPanel({
  unitId,
  onClose,
}: {
  unitId: string;
  onClose: () => void;
}): React.ReactElement {
  const [detail, setDetail] = useState<UnitDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingRole, setSavingRole] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    api
      .unitDetail(unitId)
      .then((d) => {
        if (alive) setDetail(d);
      })
      .catch((e: Error) => {
        if (alive) setError(e.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [unitId]);

  if (loading && !detail) {
    return (
      <div className="udp udp-loading">
        <span className="loading">正在加载单元详情…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="udp udp-error">
        <span className="udp-error-msg">{error}</span>
        <button className="btn" onClick={onClose}>
          关闭
        </button>
      </div>
    );
  }

  if (!detail) return <div className="udp" />;

  const { unit, upstream, downstream, comparisons, refs } = detail;
  const methods = unit.methods ?? [];
  const fields = unit.fields ?? [];
  const hasOverride = unit.role.roleSource === 'human' || unit.role.roleSource === 'agent';

  const currentRoleKey =
    unit.role.category === 'component' && unit.role.layer ? unit.role.layer : unit.role.category;

  const handleRoleChange = async (nextKey: string) => {
    const nextRole =
      nextKey === 'entry' || nextKey === 'function' || nextKey === 'foundation'
        ? { category: 'component' as const, layer: nextKey }
        : { category: nextKey as 'data' | 'support' | 'unclassified' };
    setSavingRole(true);
    try {
      await api.classifyUnits([
        {
          target: { unitId: unit.id },
          role: nextRole,
          source: 'human',
          step: 'human:ui-override',
          reason: 'Web UI 人工调整分类',
          evidence: [{ kind: 'override', value: `manual:${nextKey}`, file: unit.file }],
          confidence: 1,
        },
      ]);
      const refreshed = await api.unitDetail(unitId);
      setDetail(refreshed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSavingRole(false);
    }
  };

  const handleRevertRole = async () => {
    setSavingRole(true);
    try {
      await api.revertClassification([{ unitId: unit.id }]);
      const refreshed = await api.unitDetail(unitId);
      setDetail(refreshed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSavingRole(false);
    }
  };

  return (
    <div className="udp">
      {/* ── 头部：它是谁 ── */}
      <header className="udp-head">
        <div className="udp-head-main">
          <span className={`udp-role role-${roleClass(unit.role)}`}>{roleLabel(unit.role)}</span>
          <select
            className="udp-role-select"
            aria-label="调整分类"
            value={currentRoleKey}
            disabled={savingRole}
            onChange={(e) => void handleRoleChange(e.target.value)}
            title="人工覆写该单元的层级分类（写入 codial/overrides.json）"
          >
            <option value="entry">入口层 (entry)</option>
            <option value="function">功能层 (function)</option>
            <option value="foundation">基础层 (foundation)</option>
            <option value="data">数据体 (data)</option>
            <option value="support">支撑层 (support)</option>
            <option value="unclassified">未分类 (unclassified)</option>
          </select>
          {hasOverride && (
            <button
              className="btn"
              disabled={savingRole}
              onClick={() => void handleRevertRole()}
              title="撤销人工/Agent 覆写（下次重扫恢复静态判定）"
            >
              撤销覆写
            </button>
          )}
          <h3 className="udp-title" title={unit.fqn}>
            {simpleName(unit.fqn)}
          </h3>
          <span className="udp-fqn" title={unit.fqn}>
            {unit.fqn}
          </span>
        </div>
        <div className="udp-head-side">
          <span className="udp-file" title={unit.file}>
            {unit.file}
          </span>
          <button className="btn" onClick={onClose} title="收起">
            ✕
          </button>
        </div>
      </header>

      {/* ── 方法表 ── */}
      {methods.length > 0 && (
        <section className="udp-section">
          <h4 className="udp-section-title">
            方法 <span className="udp-count">{methods.length}</span>
          </h4>
          <div className="udp-methods">
            {methods.map((m, i) => (
              <MethodRow key={`${m.name}-${i}`} method={m} />
            ))}
          </div>
        </section>
      )}

      {/* ── 字段表 ── */}
      {fields.length > 0 && (
        <section className="udp-section">
          <h4 className="udp-section-title">
            字段 <span className="udp-count">{fields.length}</span>
            {isEntity(unit) && <span className="udp-hint">（实体类 —— 下面会和数据库列对照）</span>}
          </h4>
          <table className="udp-table">
            <thead>
              <tr>
                <th>名字</th>
                <th>类型</th>
                <th>必填</th>
                <th>注释</th>
              </tr>
            </thead>
            <tbody>
              {fields.map((f, i) => (
                <tr key={`${f.name}-${i}`}>
                  <td className="udp-td-name">{f.name}</td>
                  <td className="udp-td-type">{f.type}</td>
                  <td className="udp-td-req">{f.required ? '✓' : ''}</td>
                  <td className="udp-td-comment">{f.comment ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {/* ── ★ PO ↔ 数据库列 对照 ── */}
      {comparisons.length > 0 && (
        <section className="udp-section">
          <h4 className="udp-section-title">
            ★ 字段对照（代码 ↔ 数据库）
            <span className="udp-count">{comparisons.length} 表</span>
          </h4>
          {comparisons.map((c) => (
            <FieldComparison key={c.key} cmp={c} />
          ))}
        </section>
      )}

      {/* ── 上下游引用 ── */}
      {(upstream.length > 0 || downstream.length > 0 || refs.length > 0) && (
        <section className="udp-section">
          <h4 className="udp-section-title">引用关系</h4>
          <div className="udp-refs">
            {upstream.length > 0 && (
              <RefGroup title="上游（谁引用了它）" kind="up" items={upstream} />
            )}
            {downstream.length > 0 && (
              <RefGroup title="下游（它引用了谁）" kind="down" items={downstream} />
            )}
          </div>
          {refs.length > 0 && (
            <details className="udp-refs-details">
              <summary>源码级引用清单（{refs.length}）</summary>
              <ul className="udp-ref-list">
                {refs.map((r, i) => (
                  <li key={i}>
                    <span className={`udp-ref-kind kind-${r.kind}`}>{r.kind}</span>
                    <span className="udp-ref-target" title={r.target}>
                      {r.resolved?.fqn ?? r.target}
                    </span>
                    {r.note && <span className="udp-ref-note">{r.note}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      {/* ── 关联表 ── */}
      {detail.tables.length > 0 && (
        <section className="udp-section">
          <h4 className="udp-section-title">
            关联表 <span className="udp-count">{detail.tables.length}</span>
          </h4>
          <ul className="udp-table-list">
            {detail.tables.map((t) => (
              <li key={`${t.db ?? ''}:${t.key}`}>
                <span className="udp-table-key">{t.key}</span>
                {t.schema && <span className="udp-table-schema">{t.schema}</span>}
                <span className="udp-table-cols">{t.columns?.length ?? 0} 列</span>
                {t.usedBy && t.usedBy.length > 0 && (
                  <span className="udp-table-used" title={t.usedBy.join('\n')}>
                    {t.usedBy.length} 处引用
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// ══════════════════════════════════════════════════════════
// 方法行
// ══════════════════════════════════════════════════════════

function MethodRow({ method }: { method: NonNullable<UnitDetail['unit']['methods']>[number] }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const params = method.params ?? [];
  const calls = method.calls ?? [];
  const annotations = method.annotations ?? [];
  const hasDetail = calls.length > 0 || annotations.length > 0;

  return (
    <div className={`udp-method${open ? ' open' : ''}`}>
      <div
        className="udp-method-head"
        onClick={() => hasDetail && setOpen((v) => !v)}
      >
        <span className={`udp-method-name${method.async ? ' async' : ''}`}>{method.name}</span>
        <span className="udp-method-params">
          {params.length === 0 ? (
            <span className="dim-hint">无参</span>
          ) : (
            params.map((p, i) => (
              <span key={i} className="udp-param">
                {p.name}
                <span className="udp-param-type">: {p.type}</span>
                {p.annotations && p.annotations.length > 0 && (
                  <span className="udp-param-ann"> @{p.annotations.join(' @')}</span>
                )}
                {p.default !== undefined && (
                  <span className="udp-param-default"> = {p.default}</span>
                )}
              </span>
            ))
          )}
        </span>
        {method.returns && <span className="udp-method-returns">→ {method.returns}</span>}
        {hasDetail && <span className="udp-caret">{open ? '▾' : '▸'}</span>}
      </div>

      {open && (
        <div className="udp-method-body">
          {annotations.length > 0 && (
            <div className="udp-anns">
              {annotations.map((a, i) => (
                <code key={i} className="udp-ann">
                  @{a}
                </code>
              ))}
            </div>
          )}
          {calls.length > 0 && (
            <div className="udp-calls">
              <span className="udp-calls-label">调用了</span>
              {calls.map((c, i) => (
                <span key={i} className="udp-call" title={c.raw ?? c.target}>
                  <span className="udp-call-owner">{c.owner ? `${c.owner}.` : ''}</span>
                  {c.target}
                  {c.receiver && <span className="udp-call-recv">→ {c.receiver}</span>}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ══════════════════════════════════════════════════════════
// ★ 字段对照（代码 ↔ 数据库列）
// ══════════════════════════════════════════════════════════

function FieldComparison({ cmp }: { cmp: import('../api/types').TableFieldComparison }): React.ReactElement {
  const issues =
    cmp.typeMismatch.length + cmp.codeOnly.length + cmp.dbOnly.length;

  return (
    <div className="udp-cmp">
      <div className="udp-cmp-head">
        <span className="udp-cmp-table">{cmp.key}</span>
        {cmp.schema && <span className="udp-cmp-schema">{cmp.schema}</span>}
        <span className="udp-cmp-stats">
          {cmp.matched.length} 对上
          {cmp.typeMismatch.length > 0 && (
            <span className="warn"> · {cmp.typeMismatch.length} 类型不符</span>
          )}
          {cmp.codeOnly.length > 0 && (
            <span className="warn"> · {cmp.codeOnly.length} 代码多</span>
          )}
          {cmp.dbOnly.length > 0 && (
            <span className="warn"> · {cmp.dbOnly.length} 库多</span>
          )}
        </span>
      </div>

      {issues === 0 ? (
        <div className="udp-cmp-ok">✓ 字段完全一致</div>
      ) : (
        <table className="udp-cmp-table">
          <thead>
            <tr>
              <th>代码字段</th>
              <th>类型</th>
              <th>数据库列</th>
              <th>类型</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {cmp.matched.map((m) => {
              const bad = cmp.typeMismatch.find((t) => t.code.name === m.name);
              return (
                <tr key={m.name} className={bad ? 'row-bad' : 'row-ok'}>
                  <td className="udp-td-name">{m.name}</td>
                  <td className="udp-td-type">{m.type ?? ''}</td>
                  <td className="udp-td-name">{m.matched}</td>
                  <td className="udp-td-type">{bad?.db.type ?? ''}</td>
                  <td className="udp-td-status">
                    {bad ? (
                      <span className="badge-bad" title="代码类型和数据库列类型对不上">
                        类型不符
                      </span>
                    ) : m.matchBy === 'exact' ? (
                      <span className="badge-ok">精确</span>
                    ) : (
                      <span className="badge-soft" title={`匹配依据：${m.matchBy}`}>
                        {m.matchBy}
                        {m.confidence !== undefined && ` ${(m.confidence * 100).toFixed(0)}%`}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
            {cmp.codeOnly.map((f) => (
              <tr key={`co-${f.name}`} className="row-missing">
                <td className="udp-td-name">{f.name}</td>
                <td className="udp-td-type">{f.type ?? ''}</td>
                <td className="udp-td-name dim-hint">（数据库没有）</td>
                <td />
                <td className="udp-td-status">
                  <span className="badge-bad">代码多</span>
                </td>
              </tr>
            ))}
            {cmp.dbOnly.map((f) => (
              <tr key={`do-${f.name}`} className="row-missing">
                <td className="udp-td-name dim-hint">（代码没有）</td>
                <td />
                <td className="udp-td-name">{f.name}</td>
                <td className="udp-td-type">{f.type ?? ''}</td>
                <td className="udp-td-status">
                  <span className="badge-bad">库多</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ══════════════════════════════════════════════════════════
// 引用组
// ══════════════════════════════════════════════════════════

function RefGroup({
  title,
  kind,
  items,
}: {
  title: string;
  kind: 'up' | 'down';
  items: import('../api/types').Link[];
}): React.ReactElement {
  return (
    <div className="udp-ref-group">
      <div className="udp-ref-group-title">
        {title} <span className="udp-count">{items.length}</span>
      </div>
      <ul className="udp-ref-list">
        {items.map((l, i) => (
          <li key={i}>
            <span className={`udp-link-kind kind-${l.kind}`}>{l.kind}</span>
            <span className="udp-ref-target" title={kind === 'up' ? l.fromFile : l.toFile}>
              {shortName(kind === 'up' ? l.from : l.to)}
            </span>
            {l.via && <span className="udp-ref-note">{l.via}</span>}
            <span className="udp-ref-conf">{(l.confidence * 100).toFixed(0)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ══════════════════════════════════════════════════════════
// 辅助
// ══════════════════════════════════════════════════════════

/**
 * ★ 是实体类吗 —— 该和数据库列对照的那种。
 *
 *   ★ 判据是 **kind**（内容），不是 role（位置）：
 *     「是不是映射到数据库表的数据结构」是内容问题。
 */
function isEntity(unit: UnitDetail['unit']): boolean {
  return ['po', 'entity', 'row', 'do', 'record'].includes(unit.kind);
}

/** fqn 末段。 */
function simpleName(fqn: string): string {
  const parts = fqn.split('.');
  return parts[parts.length - 1] ?? fqn;
}

/** id 末段。 */
function shortName(id: string): string {
  const parts = id.split(':');
  return parts[parts.length - 1] ?? id;
}

/** 未使用的类型守卫（避免 noUnusedLocals 报错）。 */
export type { FieldRow };
