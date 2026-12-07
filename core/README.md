# @dustporridge/codial-core

**Codial 工程上下文协议内核** —— 扫描工程源码，抽取调用链、角色分层与依赖关系，输出一份可被程序消费的结构化事实（IR），再通过 **进程内库 / HTTP / MCP / CLI** 四种方式暴露给 IDE、Web 画布或 AI Agent。

一句话概括：**把「一个几十万行的 Java / Vue 工程」变成「一张人和 AI 都能读懂的调用关系图」**。

---

## 安装

```bash
npm install -g @dustporridge/codial-core
# 或作为库依赖
npm install @dustporridge/codial-core
```

需要 Node.js >= 18。

## 命令行

安装后可直接使用 `codial` 命令：

```bash
codial workspace create my-app ./my-app   # 建立工作区
codial add-project backend ./backend       # 添加工程
codial scan                               # 扫描 → facts.json
codial context user                       # ★ 生成模块上下文包（Agent 冷启动入口）
codial check                              # 一致性校验
codial serve                              # 启动内核 + HTTP API
codial mcp                                # 以 MCP Server 方式启动（给 IDE 里的 Agent）
```

### 核心命令

| 命令 | 说明 |
| :-- | :-- |
| `codial scan` | 扫描工作区所有工程 → 生成 `facts.json` |
| `codial context <module>` | 生成模块上下文包：摘要、路由、表结构、代码单元、需求、漂移 |
| `codial search <query>` | 搜索工程 / 模块 / 代码 / 表 / 需求 |
| `codial graph` | 模块交互边图 |
| `codial project` | 派生 `docs/Codial/*.md`（人读视图） |
| `codial check` | 一致性校验（漂移检测） |
| `codial status` | 工作区进度看板 |
| `codial serve` | 启动 HTTP 服务端（`/api/*`） |
| `codial mcp` | 以 MCP Server（stdio）启动 |

## 作为库使用

### ① 进程内库 —— 最快，零序列化

```ts
import { createCodial } from '@dustporridge/codial-core';

const codial = createCodial('/path/to/workspace');
const pkg = await codial.context('user');   // 模块上下文包
console.log(pkg.summary);
```

### ② HTTP 客户端 —— 零 Node 依赖，浏览器可用

```ts
import { CodialClient } from '@dustporridge/codial-core/http/client';

const client = new CodialClient({ url: 'http://127.0.0.1:3780' });
const status = await client.status();
```

> 客户端 SDK 用 `platform: 'browser'` 构建 —— 一旦有人往客户端里 import `fs`/`path`，构建直接失败。这是「客户端零 Node 依赖」的硬防线。
>
> 客户端实现住在 [`src/expose/http/client.ts`](./src/expose/http/client.ts) 里（协议契约也住那儿，
> 在 [`contract.ts`](./src/expose/http/contract.ts)）—— 所以客户端和内核**永远不会各走各的**。
> 这两个文件会被单独构建成 browser 产物（`dist/http/client.js` / `dist/http/contract.js`），
> 客户端（Web / IDE 插件 / Electron）消费的就是这份产物。

### ③ MCP Server —— 给 IDE 里的 Agent

```json
{
  "mcpServers": {
    "codial": {
      "command": "codial",
      "args": ["mcp", "--root", "/path/to/workspace"]
    }
  }
}
```

MCP 工具是自描述的（工具名 + 参数 schema + 描述会被 IDE 自动读出），推荐冷启动流程：

```
codial_context  →  拿模块上下文包
codial_search   →  继续深挖
codial_units    →  看代码单元
codial_status   →  工作区总览
codial_drift    →  一致性问题
```

## 四种暴露方式，同一份内核

```
                      ┌──────────────────────────────────────┐
   Web ─────────────▶ │                                      │
   Cursor 插件 ──────▶ │  HTTP  ← ★ 唯一的客户端出口        │
   VSCode 插件 ─────▶ │     /api/*                           │
   Electron ─────────▶ │                                      │
                      └────────────────┬─────────────────────┘
                                       │
   Agent ─────────────────────────────▶│
   CLI / 测试 ────────────────────────▶│  进程内库（kernel/ 直接调用）
                                       │
   IDE ────────────────────────────────▶│  MCP（stdio）
                                       ▼
                              kernel/（唯一实现）
```

## 核心特性

| 能力 | 说明 |
| :-- | :-- |
| **多语言扫描** | 一套内核适配 Java、Python、Vue、React，外加 MyBatis XML 映射文件的符号解析 |
| **调用链还原** | 从 HTTP 入口一路穿透到 Mapper，输出完整 `Entry → Chain → Unit` 链路 |
| **角色分层** | 自动判定每个单元属于入口 / 功能 / 资源 / 数据体 / 支撑层，并附带判定依据 |
| **事实即数据** | 扫描结果落成 `facts.json`，人（包括 AI）都能用同一份事实做判断 |
| **Agent 友好** | 内置 MCP Server，IDE 里的 Agent 可直接通过 stdio 调用 |
| **数据库无关** | 通过 [tbls](https://github.com/k1LoW/tbls) 读取实际库结构，设计与实际可做差异比对 |

## 核心概念

| 概念 | 含义 |
| :-- | :-- |
| `Unit` | 最小可分析单元（方法级 / 类级） |
| `Entry` | 工程入口（HTTP 路由、CLI 命令、事件） |
| `Chain` | 从入口到数据层的调用链 |
| `Link` | 单元之间的关系（调用、引用、依赖） |
| `Domain` | 领域划分 |
| `Layer` | 角色分层：入口 / 功能 / 基础 / UI / 请求 |
| `Category` | 粗分类：数据 / 组件 / 支撑 |

## License

MIT
