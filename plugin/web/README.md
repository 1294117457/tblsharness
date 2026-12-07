# @dustporridge/codial

**Codial** —— 让开发者和 AI Agent 共用同一份工程事实：扫描工程、生成事实、查看关联图。

这是 Codial 的**完整发布物**：内核 + Web 客户端打包在一起。

```
dist/core/    内核（进程内库 / HTTP 服务端 / CLI / MCP）
dist/http/    browser 产物（客户端 SDK + 协议契约）
dist/web/     Web 界面
bin/codial.js 命令行入口
```

## 安装

```bash
npm install -g @dustporridge/codial
codial serve
```

打开 http://127.0.0.1:3780 就是 Web 界面。

## 开发

**日常开发都在这个目录下**（它既是客户端入口，也是打包入口）：

```bash
npm install

npm run dev          # ★ 一条命令：core 构建 → 内核 + vite + core 监听重建
npm run build        # ★ 打包：core 构建 → vite 构建 → 组合产物
npm run build:prod   # 生产打包（压缩、不带 sourcemap）
npm test
npm run typecheck
```

`npm run dev` 同时起三个进程：

| 进程 | 作用 | 地址 |
| :-- | :-- | :-- |
| 内核 | tsx 跑 `core/src` 源码，只提供 `/api` | http://127.0.0.1:3780 |
| vite | React 开发服务器（热更新），`/api` 代理到内核 | http://127.0.0.1:5199 |
| core watcher | 监听 `core/src` 改动 → 重建 `core/dist` → 触发 HMR | — |

## 它依赖什么

**不依赖独立发布的内核包** —— 内核在打包时被内联进 `dist/core/`。

- `dependencies` 只有 `fast-glob` / `zod` / `@modelcontextprotocol/sdk`
- 装完只有一个包，不需要额外装内核
- 客户端与内核版本天然一致（同一份产物，不会错配）

## 打包链

```
① core 构建        core/dist/
② vite 构建        plugin/web/dist/web/
③ 组合             plugin/web/dist/
                     ├ core/…   ①
                     ├ http/…   ① 的 browser 产物
                     └ web/…    ②
```

Web 消费的是 core 的**构建产物**（`core/dist/http/client.js`），不是源码 ——
这样客户端拿到的代码和用户最终装到 npm 上的是同一份。

## License

MIT
