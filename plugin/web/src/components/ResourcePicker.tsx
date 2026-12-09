import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import type { PickAnchor } from '@dustporridge/codial-core/http/contract';
import { api } from '../api/client';
import { useAppActions, useAppState } from '../state/context';

/** 计算触发按钮在屏幕上的锚点坐标，让系统弹窗尽量贴在按钮下方打开。 */
export function computeButtonAnchor(btn: Pick<HTMLButtonElement, 'getBoundingClientRect'> | null): PickAnchor | undefined {
  if (!btn || typeof window === 'undefined') return undefined;
  const rect = btn.getBoundingClientRect();
  if (!rect.width && !rect.height) return undefined;
  if (!Number.isFinite(window.screenX) || !Number.isFinite(window.screenY)) return undefined;
  // Windows 桌面浏览器顶部包含标题栏与地址栏，减去约 8px 底部窗口边框估算视口顶部 Y。
  const chromeTop =
    window.outerHeight > window.innerHeight
      ? Math.max(0, window.outerHeight - window.innerHeight - 8)
      : 0;
  return {
    x: Math.round(window.screenX + rect.left),
    y: Math.round(window.screenY + chromeTop + rect.bottom + 6),
  };
}

/**
 * ★★★ 资源选择器 —— 顶栏下拉框（工程 + 数据库）。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么从内容区搬到顶栏
 * ══════════════════════════════════════════════════════════════
 *
 * 原来「工程路径」「数据库连接」在**内容区顶部**（WorkspaceSettings），
 * 而工作区选择已经在**顶栏**（WorkspacePicker）。
 *
 * ★ 结果是两处半吊子：
 *   · 工程/数据库是**工作区级资源** —— 和工作区一样该在顶栏
 *   · 但它们散在内容区，每次切视图都要跟着滚
 *   · 而且内容区顶部被它们占着，工程树（真正的内容）被挤到下面
 *
 * ★ 现在统一：**顶栏一排下拉框**
 *
 *   [工作区 ▾] [工程 ▾] [数据库 ▾]
 *
 * 每个下拉框里都能直接增删改，不用展开面板。
 *
 * ══════════════════════════════════════════════════════════════
 * 交互约定（和工作区选择器一致）
 * ══════════════════════════════════════════════════════════════
 *
 *   1. 按钮显示**数量摘要**，点开是列表；
 *   2. 右侧「+」新建；
 *   3. 列表项显示名字，路径/端点放 title（悬停可见）；
 *   4. 悬停时右侧浮现操作按钮（删除 / 快照）。
 */
export function ResourcePicker(): React.ReactElement {
  const state = useAppState();
  const actions = useAppActions();

  /** 哪个下拉展开着 —— 'project' | 'database' | null */
  const [open, setOpen] = useState<'project' | 'database' | null>(null);
  /** 正在打开系统目录选择器或提交添加。 */
  const [picking, setPicking] = useState(false);
  /** 仅当系统选择框不可用（如隔离桌面/无头环境）时才展开的单行路径输入兜底。 */
  const [manualOpen, setManualOpen] = useState(false);
  const [manualPath, setManualPath] = useState('');

  const rootRef = useRef<HTMLDivElement | null>(null);
  const addProjectBtnRef = useRef<HTMLButtonElement | null>(null);
  const manualInputRef = useRef<HTMLInputElement | null>(null);

  // ── 点外面关闭 ──
  useEffect(() => {
    if (!open && !manualOpen) return;
    const onDown = (e: MouseEvent): void => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(null);
        setManualOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setOpen(null);
        setManualOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, manualOpen]);

  useEffect(() => {
    if (!manualOpen) return;
    manualInputRef.current?.focus();
  }, [manualOpen]);

  // ── 添加工程（直接调起系统原生目录选择器，并定位到按钮下方）──
  const addProject = useCallback(async (): Promise<void> => {
    setPicking(true);
    setOpen(null);
    actions.reportError(null);
    try {
      const anchor = computeButtonAnchor(addProjectBtnRef.current);
      const result = await api.pickDirectory('选择工程目录', undefined, anchor);
      if (result.error) {
        actions.reportError(result.error);
        setManualOpen(true);
        return;
      }
      if (result.cancelled || !result.path) return;
      setManualOpen(false);
      await actions.addProject(result.path);
    } catch (e) {
      actions.reportError((e as Error).message);
      setManualOpen(true);
    } finally {
      setPicking(false);
    }
  }, [actions]);

  const submitManualPath = useCallback(async (): Promise<void> => {
    const target = manualPath.trim();
    if (!target || picking) return;
    setPicking(true);
    try {
      await api.addProject({ path: target });
      await actions.refresh();
      actions.reportError(null);
      setManualPath('');
      setManualOpen(false);
    } catch (e) {
      actions.reportError((e as Error).message);
    } finally {
      setPicking(false);
    }
  }, [manualPath, picking, actions]);

  const removeProject = useCallback(
    async (id: string, name: string): Promise<void> => {
      if (!window.confirm(`移除工程「${name}」？`)) return;
      try {
        await actions.removeProject(id);
      } catch (e) {
        actions.reportError((e as Error).message);
      }
    },
    [actions],
  );

  const removeDatabase = useCallback(
    async (id: string, name: string): Promise<void> => {
      if (!window.confirm(`移除数据库「${name}」？`)) return;
      try {
        await actions.removeDatabase(id);
      } catch (e) {
        actions.reportError((e as Error).message);
      }
    },
    [actions],
  );

  return (
    <div className="rs-picker" ref={rootRef}>
      {/* ══ 工程 ══ */}
      <div className="rs-group">
        <button
          className={`rs-picker-btn ${open === 'project' ? 'open' : ''}`}
          title="工程目录 —— 添加 / 移除"
          onClick={() => {
            setManualOpen(false);
            setOpen((v) => (v === 'project' ? null : 'project'));
          }}
        >
          <span className="rs-picker-icon">▤</span>
          <span className="rs-picker-name">工程 {state.projects.length}</span>
          <span className="rs-picker-caret">{open === 'project' ? '▴' : '▾'}</span>
        </button>
        <button
          ref={addProjectBtnRef}
          type="button"
          className="btn-icon rs-picker-add"
          title="添加工程目录"
          disabled={picking}
          onClick={() => void addProject()}
        >
          {picking ? '…' : '+'}
        </button>

        {manualOpen && (
          <div className="rs-inline-add">
            <input
              ref={manualInputRef}
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitManualPath();
                if (e.key === 'Escape') setManualOpen(false);
              }}
              placeholder="输入或粘贴工程目录路径，如 D:\work\app"
              disabled={picking}
            />
            <button
              type="button"
              className="btn primary"
              disabled={picking || !manualPath.trim()}
              onClick={() => void submitManualPath()}
            >
              添加
            </button>
            <button
              type="button"
              className="btn-icon sm"
              title="关闭"
              onClick={() => setManualOpen(false)}
            >
              ×
            </button>
          </div>
        )}

        {open === 'project' && (
          <ul className="rs-menu">
            {state.projects.length === 0 && <li className="rs-menu-empty">还没有工程目录</li>}
            {state.projects.map((p) => (
              <li key={p.id} className={`rs-menu-item ${p.exists ? '' : 'missing'}`} title={p.absolutePath}>
                <span className="rs-menu-name">
                  {p.name ?? p.id}
                  {p.stacks?.length ? <span className="rs-menu-sub">{p.stacks.join('/')}</span> : null}
                </span>
                <button
                  className="btn-icon sm rs-menu-del"
                  title="移除工程"
                  onClick={() => void removeProject(p.id, p.name ?? p.id)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ══ 数据库 ══ */}
      <div className="rs-group">
        <button
          className={`rs-picker-btn ${open === 'database' ? 'open' : ''}`}
          title="数据库连接 —— 添加 / 移除 / 快照"
          onClick={() => setOpen((v) => (v === 'database' ? null : 'database'))}
        >
          <span className="rs-picker-icon">⛁</span>
          <span className="rs-picker-name">数据库 {state.databases.length}</span>
          <span className="rs-picker-caret">{open === 'database' ? '▴' : '▾'}</span>
        </button>
        <button
          className="btn-icon rs-picker-add"
          title="添加数据库连接"
          onClick={() => {
            setOpen(null);
            actions.openModal({ kind: 'connection' });
          }}
        >
          +
        </button>

        {open === 'database' && (
          <ul className="rs-menu">
            {state.databases.length === 0 && <li className="rs-menu-empty">还没有数据库连接</li>}
            {state.databases.map((db) => (
              <li
                key={db.id}
                className="rs-menu-item"
                title={`${db.driver ?? ''}${db.endpoint ? ` · ${db.endpoint}` : ''}`}
              >
                <span className="rs-menu-name">
                  {db.name ?? db.id}
                  <span className="rs-menu-sub">
                    {db.driver ?? ''}
                    {db.defaultSchema ? ` / ${db.defaultSchema}` : ''}
                  </span>
                </span>
                <button
                  className="btn-icon sm rs-menu-del"
                  title="生成 tbls 快照"
                  onClick={() => void actions.snapshotDatabase(db.id)}
                >
                  ⟳
                </button>
                <button
                  className="btn-icon sm rs-menu-del"
                  title="移除数据库"
                  onClick={() => void removeDatabase(db.id, db.name ?? db.id)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
