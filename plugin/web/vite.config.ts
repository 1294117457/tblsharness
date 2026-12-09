import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const require = createRequire(import.meta.url);

/**
 * 把 `libavoid-js` 自带的 `libavoid.wasm` 暴露给 dev 服务器与最终 `dist/web/` 产物：
 * 既避免深层子路径 import 被 package exports 拦下，也确保 `base: './'` 下总能同级取到 WASM。
 */
function libavoidWasmPlugin(): Plugin {
  const wasmPath = path.join(path.dirname(require.resolve('libavoid-js')), 'libavoid.wasm');
  return {
    name: 'codial-libavoid-wasm',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqPath = (req.url ?? '').split('?')[0];
        if (!reqPath.endsWith('/libavoid.wasm') && reqPath !== 'libavoid.wasm') {
          next();
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/wasm');
        fs.createReadStream(wasmPath).pipe(res);
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'libavoid.wasm',
        source: fs.readFileSync(wasmPath),
      });
    },
  };
}

/**
 * Web 端构建配置。
 *
 * ★ Web 消费的是 **core 的构建产物**，通过包导出映射解析：
 *   @dustporridge/codial-core/http/client   →  core/dist/http/client.js
 *     （browser 构建，零 Node 依赖）
 *   @dustporridge/codial-core/http/contract →  core/dist/http/contract.js
 *     （协议契约）
 *
 * ★ 为什么走包名而不是相对路径：
 *   产物的实际路径由 core 的 package.json `exports` 决定（.js 和 .d.ts
 *   分别落在不同目录）。走包名让 TS 和 Vite 用同一套解析规则，
 *   路径只有一处真相 —— 改 core 的输出布局时，Web 侧不用动。
 *
 * ★ 构建顺序由 plugin/web/build.mjs 保证（它会先确保 core 已构建）。
 */
export default defineConfig({
  root: '.',
  // ★ 必须相对路径 —— 内核可能把 Web 托管在任意子路径下（反代 / 子目录部署）。
  base: './',
  plugins: [react(), libavoidWasmPlugin()],
  build: {
    // ★ 输出到 dist/web/ —— 与 core 的产物并列，互不覆盖。
    //   最终布局：
    //     dist/core/…   内核
    //     dist/http/…   内核的 browser 产物（客户端 SDK + 契约）
    //     dist/web/…   本包的 Web 界面
    outDir: 'dist/web',
    emptyOutDir: true,
  },
  server: {
    port: 5199,
    proxy: {
      '/api': 'http://127.0.0.1:3780',
    },
  },
});
