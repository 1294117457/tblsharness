/**
 * 声明一个 Codial 客户端插件配置。
 *
 * - `mode: 'bundled'`  —— 独立发行包（如 Web / Electron），构建时内联 core 产物与 CLI 入口
 * - `mode: 'attached'` —— 宿主扩展（如 VSCode / Cursor），仅消费 protocol/http SDK，复用本机内核服务
 *
 * @param {object} config
 */
export function definePlugin(config) {
  if (!config || typeof config !== 'object') {
    throw new Error('[codial-kit] definePlugin 需要传入配置对象');
  }
  const mode = config.mode ?? 'bundled';
  if (mode !== 'bundled' && mode !== 'attached') {
    throw new Error(`[codial-kit] 不支持的插件模式：${String(mode)}`);
  }
  return {
    name: config.name ?? 'codial-plugin',
    mode,
    corePort: config.corePort ?? Number(process.env.CODIAL_PORT ?? 3780),
    ui: config.ui ?? null,
    bin: config.bin ?? false,
  };
}
