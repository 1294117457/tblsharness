import type { FrameworkProfile } from '../types.js';

/**
 * Vue / React 前端框架增强规则包。
 *
 * 识别前端 HTTP 客户端库（如 axios / ofetch / ky）与框架生命周期信号。
 */
export const vueReactProfile: FrameworkProfile = {
  id: 'vue-react',
  label: 'Vue / React Frontend',
  stacks: ['vue', 'react', 'ts', 'js'],
  priority: 10,
  detector: {
    stacks: ['vue', 'react'],
    importPrefixes: ['vue', 'pinia', 'react', 'vue-router', 'react-router-dom', 'next'],
  },
  ioLibraries: {
    axios: 'remote',
    ofetch: 'remote',
    ky: 'remote',
    got: 'remote',
    undici: 'remote',
  },
};
