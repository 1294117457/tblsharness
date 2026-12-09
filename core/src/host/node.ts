import { pickDirectory, pickFile } from '../kernel/util/picker.js';
import type { DialogHost, DialogPickOptions, HostCapabilities } from './types.js';

/** Node 本机桌面宿主实现。 */
export function createNodeDialogHost(): DialogHost {
  return {
    available: () => true,
    pickDirectory: (options?: DialogPickOptions) => pickDirectory(options),
    pickFile: (options?: DialogPickOptions) => pickFile(options),
  };
}

/** 无头 / 远程宿主实现：明确告知客户端不可弹窗，避免阻塞。 */
export function createHeadlessDialogHost(
  reason = '当前宿主运行在无界面环境，请直接输入目录或文件路径。',
): DialogHost {
  return {
    available: () => false,
    pickDirectory: async () => ({ cancelled: false, error: reason }),
    pickFile: async () => ({ cancelled: false, error: reason }),
  };
}

export function createNodeHost(): HostCapabilities {
  return {
    dialog: createNodeDialogHost(),
  };
}

export function createHeadlessHost(reason?: string): HostCapabilities {
  return {
    dialog: createHeadlessDialogHost(reason),
  };
}
