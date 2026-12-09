import { useEffect, useState } from 'react';
import type React from 'react';
import { useAppActions, useAppState } from './state/context';
import type { ViewMode } from './state/types';
import { WorkspacePicker } from './components/WorkspacePicker';
import { ResourcePicker } from './components/ResourcePicker';
import { CombinedView } from './components/CombinedView';
import { CanvasView } from './components/CanvasView';
import { DomainPanel } from './components/DomainPanel';
import { LinksPanel } from './components/LinksPanel';
import { DriftPanel, ModulesPanel } from './components/Panels';
import { ModalHost } from './components/modals/ModalHost';

/**
 * 主界面 —— 顶栏（工作区 / 工程 / 数据库 + 视图切换）+ 主内容区。
 *
 * ★ 布局变化（v4）：
 *   原来左侧有个固定侧边栏（工作区列表 + 工程 + 数据库）。
 *   现在：
 *     · 工作区切换 → 顶栏下拉框（WorkspacePicker）
 *     · 工程 / 数据库 → 顶栏下拉框（ResourcePicker）★★★
 *     · 侧边栏 → 去掉（工程树已经在 CombinedView 左边了）
 *
 * ★★ 为什么把工程/数据库也搬到顶栏 ★★
 *   它们和工作区是**同一级别的资源**（工作区级配置），
 *   散在内容区会：
 *     · 每切一次视图都被它们挤在下面
 *     · 和「工程树」这个真正的内容抢位置
 *   统一成一排下拉框后，顶栏就是「资源选择区」，内容区纯粹是「内容」。
 */
type ThemeMode = 'light' | 'dark';

function readInitialTheme(): ThemeMode {
  if (typeof document !== 'undefined') {
    const preset = document.documentElement.dataset.theme;
    if (preset === 'dark' || preset === 'light') return preset;
  }
  try {
    const saved = window.localStorage.getItem('codial-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // 忽略受限存储环境错误
  }
  return 'light';
}

export function App(): React.ReactElement {
  const state = useAppState();
  const actions = useAppActions();
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('codial-theme', theme);
    } catch {
      // 忽略受限存储环境错误
    }
  }, [theme]);

  const toggleTheme = (): void => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  const views: { id: ViewMode; label: string }[] = [
    { id: 'combined', label: '工程' },
    { id: 'canvas', label: '画布' },
    { id: 'domains', label: '领域' },
    { id: 'links', label: '关系' },
    { id: 'modules', label: '模块' },
    { id: 'drift', label: '漂移' },
  ];

  return (
    <div className="app">
      <main className="main">
        <header className="topbar">
          {/* ── 工作区选择 ── */}
          <WorkspacePicker />

          {/* ── 工程 / 数据库选择 ── */}
          <ResourcePicker />

          <nav className="tabs">
            {views.map((v) => (
              <button
                key={v.id}
                className={`tab ${state.view === v.id ? 'active' : ''}`}
                onClick={() => actions.setView(v.id)}
              >
                {v.label}
              </button>
            ))}
          </nav>
          <div className="topbar-right">
            {state.loading && !state.scanning && <span className="loading">加载中…</span>}
            {state.scanning && <span className="loading">扫描中…</span>}
            <button
              type="button"
              className="btn theme-toggle"
              title={theme === 'light' ? '切换到夜间模式' : '切换到日间模式'}
              aria-label={theme === 'light' ? '切换到夜间模式' : '切换到日间模式'}
              onClick={toggleTheme}
            >
              {theme === 'light' ? '🌙 夜间' : '☀ 日间'}
            </button>
            <button
              className="btn primary"
              disabled={state.scanning}
              title="用当前的扫描规则重新扫描整个工作区"
              onClick={() => void actions.scan()}
            >
              {state.scanning ? '扫描中…' : '重新扫描'}
            </button>
          </div>
        </header>

        {state.error && (
          <div className="error-bar">
            <span>{state.error}</span>
            <button
              type="button"
              className="btn-icon sm"
              title="关闭错误提示"
              onClick={() => actions.reportError(null)}
            >
              ×
            </button>
          </div>
        )}

        <div className="content">
          {state.view === 'combined' && <CombinedView />}
          {state.view === 'canvas' && <CanvasView />}
          {state.view === 'domains' && <DomainPanel />}
          {state.view === 'links' && <LinksPanel />}
          {state.view === 'modules' && <ModulesPanel />}
          {state.view === 'drift' && <DriftPanel />}
        </div>

        {state.status && (
          <footer className="statusbar">
            <span>{state.status.totals.projects} 工程</span>
            <span>{state.status.totals.units} 单元</span>
            <span>{state.status.totals.routes} 路由</span>
            <span>{state.status.totals.tables} 表</span>
            <span>{state.links.length} 关系边</span>
            {state.scannedAt && <span>扫描于 {formatTime(state.scannedAt)}</span>}
            {state.status.projects.some((p) => p.errors?.length) && (
              <span className="warn">
                {state.status.projects.filter((p) => p.errors?.length).length} 个工程有扫描错误
              </span>
            )}
          </footer>
        )}
      </main>

      <ModalHost />
    </div>
  );
}

/** 把 ISO 时间戳格式化成「今天 15:04」这样的短串。 */
function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number): string => String(n).padStart(2, '0');
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return sameDay ? `今天 ${time}` : `${d.getMonth() + 1}-${d.getDate()} ${time}`;
}
