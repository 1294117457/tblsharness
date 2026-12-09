import type { PickAnchor, PickResult } from '../expose/http/contract.js';

export interface DialogPickOptions {
  startDir?: string;
  title?: string;
  filter?: string;
  anchor?: PickAnchor;
}

/** 宿主原生对话框能力（本机桌面实现 vs 远程/无头降级实现）。 */
export interface DialogHost {
  available(): boolean;
  pickDirectory(options?: DialogPickOptions): Promise<PickResult>;
  pickFile(options?: DialogPickOptions): Promise<PickResult>;
}

/** 内核依赖的宿主能力集合。 */
export interface HostCapabilities {
  dialog: DialogHost;
}
