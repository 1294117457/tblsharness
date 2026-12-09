import type React from 'react';
import { useAppState } from '../../state/context';
import { ConnectionModal } from './ConnectionModal';

/**
 * 模态框路由 —— 按状态分发到具体表单。
 *
 * ★ 刻意保留这层壳而不是每个按钮自带一个 Modal，
 *   因为以后还会加「创建工作区」「新建模块」之类的弹窗，统一从这出。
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
