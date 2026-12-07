# codial-sdk

**Codial 客户端 SDK** —— 纯 `fetch` 实现，**零 Node 依赖**，浏览器 / Node / 任意客户端通用。

客户端只认 HTTP 协议，不认内核实现 —— 所以这个包可以在 Web、Electron、VSCode 插件、CI 脚本里直接用。

## 安装

```bash
npm install codial-sdk
```

## 使用

```ts
import { EcpClient, createClient } from 'codial-sdk';

const client = createClient('http://127.0.0.1:3780');

// 工作区总览
const status = await client.status();

// 模块上下文包（Agent 冷启动入口）
const pkg = await client.context('user');
console.log(pkg.summary, pkg.routes, pkg.units);

// 搜索
const hits = await client.search('userService');
```

### 协议契约（纯类型，零运行时）

```ts
import type { Entry, Chain, Unit } from 'codial-sdk/contract';
```

> 契约是客户端与服务端之间的**唯一真相源**。服务端和客户端都从它派生类型，因此协议变更会同时在两端暴露出来。

## 设计约束

- **零 Node 依赖** —— 用 `platform: 'browser'` 构建。一旦有人往客户端里 import `fs`/`path`，构建直接失败。
- **零运行时依赖** —— `dependencies` 为空，只用平台自带的 `fetch`。
- **纯 ESM** —— `import` / `require` 均可通过 `exports` 条件解析。

## 相关

- [`codial-core`](https://www.npmjs.com/package/codial-core) —— 内核 + CLI（`codial` / `ecp` 命令）
- 内核自带 HTTP 客户端：`codial-core/http/client`

## License

MIT
