# @dustporridge/codial-launcher

**Codial 启动器** —— 一条命令拉起内核 + 指定客户端。

`codial start web` 做的事：起内核（HTTP 服务端）→ 轮询 `/api/health` 确认它活着 → 起 Web 客户端 → 把内核地址注入给客户端（客户端不需要知道端口是多少）。

## 安装

```bash
npm install -g @dustporridge/codial-launcher
```

需要 Node.js >= 18。

## 使用

```bash
codial list                          # 列出所有可用客户端
codial start                         # 只起内核
codial start web                     # 起内核 + Web 查看端
codial web                           # ★ 等价于 codial start web（start 可省略）
codial start web --dev               # 开发模式：内核只提供 /api，前端走 Vite（热更新）
codial start web --port 4000         # 指定内核端口
codial start web --root ../my-ws     # 指定工作区目录
codial start web --host 0.0.0.0      # 指定 host
codial start web --allow-root D:/a   # 工作区白名单（可重复）
```

### 两种模式

| 模式 | 内核 | 客户端 | 端口 |
| :-- | :-- | :-- | :-- |
| **prod**（默认） | 托管客户端的构建产物 | 无独立进程 | 1 个 |
| **dev**（`--dev`） | 只提供 `/api` | 自己的 dev server（热更新） | 2 个 |

## 客户端从哪来

启动器**不硬编码**有哪些客户端 —— 它扫两处：

1. 仓库内的 `plugin/*` 目录（monorepo 开发态）
2. `node_modules` 里带 `codial.client` 声明的包（npm 安装态）

所以**第三方可以自己发一个 Codial 客户端包**，启动器会自动发现它。

插件在 `package.json` 里声明自己怎么起：

```json
{
  "codial": {
    "client": "web",
    "title": "Web 查看端",
    "dev":  { "command": "npm", "args": ["run", "dev"], "url": "http://127.0.0.1:5199" },
    "prod": { "staticDir": "dist" }
  }
}
```

## 相关

- [`@dustporridge/codial-core`](../core) —— 内核 + CLI（`codial` 命令）
- [`@dustporridge/codial-sdk`](../sdk) —— 客户端 SDK + 协议契约
- [`@dustporridge/codial-plugin-web`](../plugin/web) —— 官方 Web 查看端

## License

MIT
