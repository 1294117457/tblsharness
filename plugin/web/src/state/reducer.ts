import type { AppState, ViewMode } from './types';

/** 状态变更动作。 */
export type Action =
  | { type: 'loading'; value: boolean }
  | { type: 'scanning'; value: boolean }
  | { type: 'scannedAt'; value: string | undefined }
  | { type: 'error'; message: string | null }
  | { type: 'view'; view: ViewMode }
  | { type: 'selectGroup'; id: string | null }
  | { type: 'selectDomain'; id: string | null }
  | { type: 'modal'; modal: AppState['modal'] }
  | { type: 'toggleCollapse'; id: string }
  | { type: 'workspaces'; items: AppState['workspaces'] }
  | { type: 'current'; value: AppState['current'] }
  | { type: 'projects'; items: AppState['projects'] }
  | { type: 'databases'; items: AppState['databases'] }
  | { type: 'snapshot'; id: string; value: AppState['snapshots'][string] }
  | { type: 'status'; value: AppState['status'] }
  | { type: 'units'; items: AppState['units'] }
  | { type: 'modules'; items: AppState['modules'] }
  | { type: 'drifts'; items: AppState['drifts'] }
  | { type: 'links'; items: AppState['links'] }
  | { type: 'entries'; items: AppState['entries'] }
  | { type: 'chains'; items: AppState['chains'] }
  | { type: 'tables'; items: AppState['tables'] }
  | { type: 'taxonomy'; value: AppState['taxonomy'] }
  | { type: 'domains'; value: AppState['domains'] }
  | { type: 'domainView'; value: AppState['domainView'] }
  | { type: 'drivers'; items: AppState['drivers'] };

/** 初始状态。 */
export const initialState: AppState = {
  workspaces: [],
  current: null,
  projects: [],
  databases: [],
  snapshots: {},
  status: null,
  units: [],
  modules: [],
  drifts: [],
  links: [],
  entries: [],
  chains: [],
  tables: [],
  taxonomy: null,
  domains: null,
  domainView: null,
  drivers: [],
  view: 'combined',
  selectedGroupId: null,
  selectedDomainId: null,
  modal: null,
  loading: false,
  scanning: false,
  error: null,
  collapsed: {},
};

/** 归约器。 */
export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'loading':
      return { ...state, loading: action.value };
    case 'scanning':
      return { ...state, scanning: action.value };
    case 'scannedAt':
      return { ...state, scannedAt: action.value };
    case 'error':
      return { ...state, error: action.message };
    case 'view':
      return { ...state, view: action.view };
    case 'selectGroup':
      return { ...state, selectedGroupId: action.id };
    case 'selectDomain':
      return { ...state, selectedDomainId: action.id };
    case 'modal':
      return { ...state, modal: action.modal };
    case 'toggleCollapse':
      return {
        ...state,
        collapsed: { ...state.collapsed, [action.id]: !state.collapsed[action.id] },
      };
    case 'workspaces':
      return { ...state, workspaces: asArray(action.items) };
    case 'current':
      return { ...state, current: action.value };
    case 'projects':
      return { ...state, projects: asArray(action.items) };
    case 'databases':
      return { ...state, databases: asArray(action.items) };
    case 'snapshot':
      return { ...state, snapshots: { ...state.snapshots, [action.id]: action.value } };
    case 'status':
      return { ...state, status: action.value };
    case 'units':
      return { ...state, units: asArray(action.items) };
    case 'modules':
      return { ...state, modules: asArray(action.items) };
    case 'drifts':
      return { ...state, drifts: asArray(action.items) };
    case 'links':
      return { ...state, links: asArray(action.items) };
    case 'entries':
      return { ...state, entries: asArray(action.items) };
    case 'chains':
      return { ...state, chains: asArray(action.items) };
    case 'tables':
      return { ...state, tables: asArray(action.items) };
    case 'taxonomy':
      return { ...state, taxonomy: action.value };
    case 'domains':
      return { ...state, domains: action.value };
    case 'domainView':
      return { ...state, domainView: action.value };
    case 'drivers':
      return { ...state, drivers: asArray(action.items) };
    default:
      return state;
  }
}

/**
 * ★ 防御性取值 —— 后端返回形状变了也别让整个页面崩掉。
 *
 *   内核的 /api/drivers 返回 { drivers: [...] }，若客户端误当数组用，
 *   就会在 drivers.map 上炸掉、整棵 React 树被卸载 → 白屏。
 *   这里统一兜底成空数组，问题最多是「列表空」，不会白屏。
 */
export function asArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === 'object') {
    // 形如 { drivers: [...] } / { items: [...] } / { data: [...] }
    for (const key of ['drivers', 'items', 'data', 'results'] as const) {
      const inner = (value as Record<string, unknown>)[key];
      if (Array.isArray(inner)) return inner as T[];
    }
  }
  return [];
}
