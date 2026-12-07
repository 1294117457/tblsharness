import { createContext, useContext } from 'react';
import type { AppState, AppActions } from './types';

/**
 * 全局状态 —— React Context + useReducer。
 *
 * ★ 为什么不用 zustand / redux：
 *   状态规模不大（一个工作区的快照），Context + useReducer 足够，
 *   而且少一层依赖，Web 端能直接被 @dustporridge/codial-core serve 托管。
 *   真到了需要跨组件高频更新时再换。
 */

export const StateContext = createContext<AppState | null>(null);
export const ActionsContext = createContext<AppActions | null>(null);

/** 取状态。 */
export function useAppState(): AppState {
  const state = useContext(StateContext);
  if (!state) throw new Error('useAppState 必须在 <AppProvider> 内使用');
  return state;
}

/** 取动作。 */
export function useAppActions(): AppActions {
  const actions = useContext(ActionsContext);
  if (!actions) throw new Error('useAppActions 必须在 <AppProvider> 内使用');
  return actions;
}
