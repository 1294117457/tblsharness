import { useCallback, useEffect, useMemo, useReducer } from 'react';
import type { ReactNode } from 'react';
import type React from 'react';
import { api } from '../api/client';
import type { TaxonomyIndex } from '../api/types';
import { ActionsContext, StateContext } from './context';
import { initialState, reducer } from './reducer';
import type { Action } from './reducer';
import type { AppActions } from './types';

/**
 * 应用容器 —— 提供状态与动作。
 *
 * ★ 所有数据加载都收敛在 refresh() 里：
 *   一次拉齐当前工作区的全部视图所需数据，避免各处零散请求。
 */
export function AppProvider({ children }: { children: ReactNode }): React.ReactElement {
  const [state, dispatch] = useReducer(reducer, initialState);

  const dispatchSafe = useCallback((action: Action) => {
    dispatch(action);
  }, []);

  /** 拉取当前工作区的全部数据。 */
  const refresh = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!options?.silent) dispatchSafe({ type: 'loading', value: true });
    try {
      const [
        workspaces,
        current,
        projects,
        databases,
        status,
        units,
        modules,
        drifts,
        links,
        entries,
        chains,
        tables,
        taxonomy,
        domains,
      ] = await Promise.all([
        api.listWorkspaces(),
        api.currentWorkspace().catch(() => null),
        api.listProjects().catch(() => []),
        api.listDatabases().catch(() => []),
        api.status().catch(() => null),
        api.units().catch(() => []),
        api.modules().catch(() => []),
        api.drift().catch(() => []),
        api.links().catch(() => []),
        api.entries().catch(() => []),
        api.chains().catch(() => []),
        // ★ 表结构（含列名）—— 来自 tbls 快照，没有快照时是空数组
        api.tables().catch(() => []),
        api.taxonomyAll().catch(() => null),
        api.domains().catch(() => null),
      ]);

      dispatchSafe({ type: 'workspaces', items: workspaces });
      dispatchSafe({ type: 'current', value: current });
      dispatchSafe({ type: 'projects', items: projects });
      dispatchSafe({ type: 'databases', items: databases });
      dispatchSafe({ type: 'status', value: status });
      dispatchSafe({ type: 'units', items: units });
      dispatchSafe({ type: 'modules', items: modules });
      dispatchSafe({ type: 'drifts', items: drifts });
      dispatchSafe({ type: 'links', items: links });
      dispatchSafe({ type: 'entries', items: entries });
      dispatchSafe({ type: 'chains', items: chains });
      dispatchSafe({ type: 'tables', items: tables });
      dispatchSafe({
        type: 'taxonomy',
        // ★ 不要 cast 成 never —— 那会让下游所有推断退化成 any。
        value: taxonomy && 'groups' in taxonomy ? (taxonomy as TaxonomyIndex) : null,
      });
      dispatchSafe({ type: 'domains', value: domains });
      dispatchSafe({ type: 'error', message: null });
    } catch (err) {
      dispatchSafe({ type: 'error', message: (err as Error).message });
    } finally {
      if (!options?.silent) dispatchSafe({ type: 'loading', value: false });
    }
  }, [dispatchSafe]);

  // 首次加载
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 订阅服务端 SSE：MCP 或外部进程更新工作区产物时，静默刷新前端视图
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/events');
    const onChanged = () => {
      void refresh({ silent: true });
    };
    es.addEventListener('workspace-changed', onChanged);
    return () => {
      es.removeEventListener('workspace-changed', onChanged);
      es.close();
    };
  }, [refresh]);

  // 驱动列表（连接表单要用）
  useEffect(() => {
    api
      .drivers()
      .then((items) => dispatchSafe({ type: 'drivers', items }))
      .catch(() => undefined);
  }, [dispatchSafe]);

  const actions = useMemo<AppActions>(() => {
    const withError = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
        dispatchSafe({ type: 'error', message: null });
      } catch (err) {
        dispatchSafe({ type: 'error', message: (err as Error).message });
      }
    };

    return {
      refresh,

      setView: (view) => dispatchSafe({ type: 'view', view }),
      selectGroup: (id) => dispatchSafe({ type: 'selectGroup', id }),
      selectDomain: (id) => dispatchSafe({ type: 'selectDomain', id }),
      openModal: (modal) => dispatchSafe({ type: 'modal', modal }),
      closeModal: () => dispatchSafe({ type: 'modal', modal: null }),
      toggleCollapse: (id) => dispatchSafe({ type: 'toggleCollapse', id }),
      reportError: (message) => dispatchSafe({ type: 'error', message }),

      switchWorkspace: (root) =>
        withError(async () => {
          await api.openWorkspace(root);
          await refresh();
        }),
      createWorkspace: (root, name) =>
        withError(async () => {
          await api.createWorkspace({ root, name });
          await refresh();
        }),
      renameWorkspace: (id, name) =>
        withError(async () => {
          await api.renameWorkspace(id, name);
          await refresh();
        }),
      removeWorkspace: (id) =>
        withError(async () => {
          await api.removeWorkspace(id);
          await refresh();
        }),
      reorderWorkspaces: (ids) =>
        withError(async () => {
          await api.reorderWorkspaces(ids);
          await refresh();
        }),

      addProject: (path, name) =>
        withError(async () => {
          await api.addProject({ path, name: name || undefined });
          await refresh();
        }),
      removeProject: (id) =>
        withError(async () => {
          await api.removeProject(id);
          await refresh();
        }),

      saveDatabase: (body) =>
        withError(async () => {
          await api.saveDatabase(body);
          await refresh();
        }),
      removeDatabase: (id) =>
        withError(async () => {
          await api.removeDatabase(id);
          await refresh();
        }),
      snapshotDatabase: (id) =>
        withError(async () => {
          const snap = await api.snapshotDatabase(id);
          dispatchSafe({ type: 'snapshot', id, value: snap });
          await refresh();
        }),

      proposeDomains: (domains) =>
        withError(async () => {
          await api.proposeDomains(domains);
          await refresh();
        }),
      applyDomains: () =>
        withError(async () => {
          await api.applyDomains('human');
          await refresh();
        }),

      scan: () =>
        withError(async () => {
          // ★ 扫描可能耗时数秒（整工作区重扫），单独一个状态位，
          //   免得和普通加载的「加载中…」混淆。
          dispatchSafe({ type: 'scanning', value: true });
          try {
            const facts = await api.scan();
            dispatchSafe({ type: 'scannedAt', value: facts.generatedAt });
            await refresh();
          } finally {
            dispatchSafe({ type: 'scanning', value: false });
          }
        }),
    };
  }, [refresh, dispatchSafe]);

  return (
    <StateContext.Provider value={state}>
      <ActionsContext.Provider value={actions}>{children}</ActionsContext.Provider>
    </StateContext.Provider>
  );
}
