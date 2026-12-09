import { definePlugin } from '../_kit/index.mjs';

export default definePlugin({
  name: '@dustporridge/codial',
  mode: 'bundled',
  corePort: 3780,
  ui: {
    kind: 'vite',
    config: './vite.config.ts',
    outDir: 'dist/web',
    host: '127.0.0.1',
    port: 5199,
  },
  bin: './bin/codial.js',
});
