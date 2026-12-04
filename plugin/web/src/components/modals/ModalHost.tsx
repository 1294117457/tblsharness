import type React from 'react';
import { useAppState } from '../../state/context';
import { ConnectionModal } from './ConnectionModal';

/**
 * 模态框路由 —— 按状态分发到具体表单。
 *
 * ★ 新建工作区 / 新增工程 不走模态框：
 *   - 新建工作区：直接建默认工作区 + 行内改名（见 Sidebar）
 *   - 新增工程：直接调系统原生目录选择框（见 Sidebar）
 */
export function ModalHost(): React.ReactElement | null {
  const state = useAppState();
  const modal = state.modal;
  if (!modal) return null;

  switch (modal.kind) {
    case 'connection':
      return <ConnectionModal id={modal.id} />;
    default:
      return null;
  }
}
