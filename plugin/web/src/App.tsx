import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { api } from './api/client';
import type { ProfileMeta } from '@dustporridge/codial-core/http/contract';
import { useAppActions, useAppState } from './state/context';
import type { ViewMode } from './state/types';
import { WorkspacePicker } from './components/WorkspacePicker';
import { ResourcePicker } from './components/ResourcePicker';
import { CombinedView } from './components/CombinedView';
import { DomainPanel } from './components/DomainPanel';
import { ModalHost } from './components/modals/ModalHost';
import { buildMcpConfigJson, type McpLaunchMode, type McpScopeMode } from './components/mcpConfig';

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
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileList, setProfileList] = useState<ProfileMeta[]>([]);
  const [profileState, setProfileState] = useState<{
    genericOnly: boolean;
    enabled: Record<string, boolean>;
  }>({ genericOnly: false, enabled: {} });
  const profileRef = useRef<HTMLDivElement | null>(null);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [mcpMode, setMcpMode] = useState<McpLaunchMode>('npx');
  const [mcpScope, setMcpScope] = useState<McpScopeMode>('global');
  const [mcpCopied, setMcpCopied] = useState(false);
  const mcpRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!mcpOpen) return;
    const onDown = (e: PointerEvent) => {
      if (mcpRef.current && !mcpRef.current.contains(e.target as Node)) {
        setMcpOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [mcpOpen]);

  const mcpJson = buildMcpConfigJson(
    state.current?.root,
    state.current?.workspace?.name,
    mcpMode,
    state.current ? mcpScope : 'global',
  );

  const copyMcpConfig = async () => {
    if (!mcpJson) return;
    try {
      await navigator.clipboard.writeText(mcpJson);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = mcpJson;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setMcpCopied(true);
    window.setTimeout(() => setMcpCopied(false), 1800);
  };

  useEffect(() => {
    if (!profileOpen) return;
    api
      .profiles()
      .then((res) => {
        setProfileList(res.available);
        setProfileState({
          genericOnly: Boolean(res.active.genericOnly),
          enabled: res.active.enabled ?? {},
        });
      })
      .catch(() => {});
    const onDown = (e: PointerEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [profileOpen]);

  const applyAndRescanProfiles = async () => {
    await api.saveProfiles(profileState);
    setProfileOpen(false);
    await actions.scan();
  };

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
    { id: 'combined', label: '工程分类' },
    { id: 'plan', label: '模块规划' },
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
            <div className="rp-display-menu" ref={mcpRef}>
              <button
                type="button"
                className="btn"
                title="生成通用 MCP 配置并一键复制给 Agent"
                onClick={() => setMcpOpen((v) => !v)}
              >
                MCP ▾
              </button>
              {mcpOpen && (
                <div
                  className="rp-display-popover"
                  style={{ right: 0, left: 'auto', width: 380, maxWidth: '90vw' }}
                  role="dialog"
                  aria-label="MCP 配置"
                >
                  <div className="rp-dp-head">
                    <span className="rp-dp-title">MCP 配置</span>
                    <span className="rp-dp-note">
                      {mcpScope === 'workspace' && state.current?.workspace?.name
                        ? `锁定：${state.current.workspace.name}`
                        : '全局通用（可在对话中切换工作区）'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 10px' }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className={`btn sm ${mcpScope === 'global' ? 'primary' : ''}`}
                        onClick={() => {
                          setMcpScope('global');
                          setMcpCopied(false);
                        }}
                      >
                        全局通用（推荐）
                      </button>
                      <button
                        type="button"
                        className={`btn sm ${mcpScope === 'workspace' ? 'primary' : ''}`}
                        disabled={!state.current}
                        onClick={() => {
                          setMcpScope('workspace');
                          setMcpCopied(false);
                        }}
                      >
                        锁定当前工作区
                      </button>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {(
                        [
                          { id: 'npx', label: 'npx (通用)' },
                          { id: 'npx-win', label: 'npx.cmd (Win)' },
                          { id: 'global', label: 'codial (全局)' },
                        ] as { id: McpLaunchMode; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`btn sm ${mcpMode === opt.id ? 'primary' : ''}`}
                          onClick={() => {
                            setMcpMode(opt.id);
                            setMcpCopied(false);
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <pre
                      style={{
                        margin: 0,
                        padding: '8px 10px',
                        borderRadius: 6,
                        fontSize: 11,
                        lineHeight: 1.45,
                        overflowX: 'auto',
                        background: 'var(--bg-subtle, rgba(127,127,127,0.08))',
                        border: '1px solid var(--border, rgba(127,127,127,0.2))',
                        userSelect: 'all',
                      }}
                    >
                      {mcpJson}
                    </pre>
                    <button
                      type="button"
                      className="btn primary"
                      style={{ width: '100%' }}
                      onClick={() => void copyMcpConfig()}
                    >
                      {mcpCopied ? '已复制 ✓' : '一键复制 MCP 配置'}
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="rp-display-menu" ref={profileRef}>
              <button
                type="button"
                className="btn"
                title="开关基础通用规则与各框架增强规则（如 Spring / FastAPI）"
                onClick={() => setProfileOpen((v) => !v)}
              >
                规则包 ▾
              </button>
              {profileOpen && (
                <div
                  className="rp-display-popover"
                  style={{ right: 0, left: 'auto', minWidth: 260 }}
                  role="dialog"
                  aria-label="扫描规则包开关"
                >
                  <div className="rp-dp-head">
                    <span className="rp-dp-title">分类规则包</span>
                    <span className="rp-dp-note">基础通用始终开启</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        checked={profileState.genericOnly}
                        onChange={(e) =>
                          setProfileState((prev) => ({
                            ...prev,
                            genericOnly: e.target.checked,
                          }))
                        }
                      />
                      <span>仅基础通用（关闭全部框架增强）</span>
                    </label>
                    {profileList
                      .filter((p) => !p.generic)
                      .map((p) => {
                        const checked =
                          profileState.enabled[p.id] ?? !profileState.genericOnly;
                        return (
                          <label
                            key={p.id}
                            style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setProfileState((prev) => ({
                                  ...prev,
                                  enabled: { ...prev.enabled, [p.id]: e.target.checked },
                                }))
                              }
                            />
                            <span>
                              {p.label} ({p.id})
                            </span>
                          </label>
                        );
                      })}
                  </div>
                  <div className="rp-dp-foot" style={{ justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={state.scanning}
                      onClick={() => void applyAndRescanProfiles()}
                    >
                      应用并重扫
                    </button>
                  </div>
                </div>
              )}
            </div>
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
          {state.view === 'plan' && <DomainPanel />}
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
