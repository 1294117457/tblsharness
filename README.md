# Codial

**Codial** 是一个面向大型代码库的**代码理解内核**。它扫描工程源码，抽取调用链、角色分层与依赖关系，输出一份可被程序消费的结构化事实（IR），再通过 HTTP / CLI / MCP 三种方式暴露给 IDE、Web 画布或 AI Agent 使用。

一句话概括：**把「一个几十万行的 Java / Vue 工程」变成「一张 AI 能读懂的调用关系图」**。

---

## 目录

- [核心特性](#核心特性)
- [工作原理](#工作原理)
- [架构](#架构)
- [安装](#安装)
- [快速开始](#快速开始)
- [命令行](#命令行)
- [作为库使用](#作为库使用)
- [支持的技术栈](#支持的技术栈)
- [开发](#开发)
- [文档](#文档)
- [License](#license)

---

## 核心特性

| 能力 | 说明 |
| :-- | :-- |
| **多语言扫描** | 一套内核适配 Java、Python、Vue、React，外加 MyBatis XML 映射文件的符号解析 |
| **调用链还原** | 从 HTTP 入口一路穿透到 Mapper，输出完整 `Entry → Chain → Unit` 链路 |
| **角色分层** | 自动判定每个单元属于入口 / 功能 / 资源 / 数据体 / 支撑层，并附带判定依据 |
| **事实即数据** | 扫描结果落成 `facts.json`，任何人（包括 AI）都能用同一份事实做判断 |
| **单一契约** | HTTP 是唯一的跨进程边界，Web、IDE 插件、Electron 共享同一套 `/api/*` |
| **Agent 友好** | 内置 MCP Server，IDE 里的 Agent 可直接通过 stdio 调用 |
| **数据库无关** | 通过 [tbls](https://github.com/k1LoW/tbls) 读取实际库结构，设计与实际可做差异比对 |

---

## 工作原理

```
    ┌───────────────┐
    │  源码工程目录  │  Java / Python / Vue / React / MyBatis XML
    └───────┬───────┘
            │ ① StackAdapter 扫描
            ▼
    ┌───────────────┐
    │   IR v2 事实   │  Unit（最小单元） / Entry（入口） / Chain（调用链）
    │   facts.json  │  Link（关系） / Domain（领域）
    └───────┬───────┘
            │ ② 角色分类 + 硬规则裁决
            ▼
    ┌───────────────┐
    │  视图 / 分类   │  分层图、关系图、领域视图、上下文包
    └───────┬───────┘
            │ ③ 统一暴露
            ▼
   ┌─────────┼─────────┬──────────┐
   ▼         ▼         ▼          ▼
 Web 画布  IDE 插件   MCP      CLI
```

**第 ① 步：扫描。** 每种语言由一个 `StackAdapter` 负责。适配器只做「词法级」的抽取——类、方法、注解、字段、路由声明——不理解业务，也不做判断。

**第 ② 步：分类。** 原始抽取出来的单元是「平的」。`taxonomy` 模块负责把它们归入角色，并应用硬规则裁决冲突（例如：Service / Mapper / Converter 无论被谁引用，都不能被判定为「数据体」）。每条判定都带 `held`（依据），方便复核。

**第 ③ 步：暴露。** 内核不关心谁在消费它。HTTP Server、CLI、MCP Server 都只是同一份内核之上的薄壳。

---

## 架构

```
┌──────────────────────────────────────────────────────────┐
│  客户端产物层（各自独立打包，自带内核副本）                  │
│                                                          │
│   plugin/web      Web 画布（React + Vite）                  │
│                   → npm: @dustporridge/codial               │
│   codial-cursor  Cursor / VSCode 插件                     │
└──────────────────────────┬───────────────────────────────┘
                           │ HTTP /api/*
┌──────────────────────────▼───────────────────────────────┐
│  接入层  core/src/expose                                  │
│                                                          │
│   http/      Server + Client + 契约（唯一跨进程边界）        │
│   cli/       命令行入口                                    │
│   mcp/       MCP Server（stdio，供 IDE Agent 调用）          │
└──────────────────────────┬───────────────────────────────┘
┌──────────────────────────▼───────────────────────────────┐
│  内核层  core/src/kernel                                  │
│                                                          │
│   scan/       多语言适配器 + 符号表 + 关系抽取                │
│   taxonomy/   角色分类、硬规则、领域划分                     │
│   store/      facts / links / domains / workspace 注册表     │
│   views/      分层图、关系图、上下文、漂移检查                │
│   connection/ 数据库连接配置与脱敏                          │
└──────────────────────────────────────────────────────────┘
```

**关键点：内核不认识任何客户端。**

每个客户端在打包时**消费内核的构建产物**（`core/dist/`），并把它**内联进自己的发布物**：

```
core/dist/  →  plugin/web/dist/core/     （内核副本）
core/dist/http/  →  plugin/web/dist/http/ （browser 产物：客户端 SDK + 契约）
vite 产物  →  plugin/web/dist/web/       （Web 界面）
```

于是：

- 用户装**一个** npm 包就能跑，不需要额外装内核
- 客户端与内核**版本天然一致**（同一份产物，不会错配）
- 内核**不需要**单独发 npm
- 每个客户端可以有自己的产品形态（Web 包 / Codex 插件 / …），互不影响

### 目录结构

| 路径 | 说明 |
| :-- | :-- |
| `core/` | 内核：扫描、分类、存储、视图、接入层（**唯一的构建产物源**） |
| `core/src/kernel/scan/` | 各语言适配器（`java.ts`、`python.ts`、`vue.ts`、`react.ts`、`mybatis.ts`） |
| `core/src/kernel/taxonomy/` | 角色分类与硬规则裁决 |
| `core/src/kernel/views/` | 关系图、分层、上下文生成 |
| `core/src/expose/http/` | HTTP 服务端 + 客户端 SDK + 协议契约 |
| `core/src/expose/cli/` | 命令行入口 |
| `core/src/expose/mcp/` | MCP Server |
| `plugin/web/` | Web 画布前端（**打包入口**，npm 发布物在这里） |
| `plugin/web/build.mjs` | 打包编排：core 构建 → vite 构建 → 组合产物 |
| `plugin/web/dev.mjs` | 开发编排：core 构建 → 内核 + vite + core 监听重建 |

---

## 安装

### 环境要求

- **Node.js ≥ 18**（开发建议使用最新 LTS）

### 安装

```bash
git clone https://github.com/dustporridge/codial.git
cd codial
npm install
```

这是一个 npm workspaces monorepo，`npm install` 会一次性安装全部子包依赖。

也可以直接从 npm 装（发布后）：

```bash
npm i -g @dustporridge/codial
codial --help
```

---

## 快速开始

### 1. 注册一个工作区

```bash
cd codial/core
npm run dev -- workspace create my-project /path/to/your/project
```

工作区就是一个「要分析的工程目录」。Codial 会在其中建立 `codial/` 目录存放扫描产物。

### 2. 扫描

```bash
npm run dev -- scan
```

扫描结果写入 `<工作区>/codial/facts.json`。该文件是**唯一的事实来源**——后续所有视图、报告、Agent 上下文都从它派生。

### 3. 起服务，打开画布

```bash
cd codial/plugin/web
npm run dev
```

这一条命令就够了：内核（API）+ Vite（前端热更新）一起起。

浏览器打开 http://127.0.0.1:5199 即可看到关系画布。

> 生产模式下只需要内核托管静态产物，一个端口搞定：
> ```bash
> cd codial/plugin/web
> npm run build        # 打包（core + Web 一起）
> node bin/codial.js serve
> # → http://127.0.0.1:3780
> ```

---

## 命令行

内核 CLI 名为 `codial`：

```bash
codial --help
```

### 工作区管理

| 命令 | 作用 |
| :-- | :-- |
| `codial workspace list` | 列出已注册的工作区 |
| `codial workspace add <name> <dir>` | 注册一个已有目录 |
| `codial workspace create <name> [dir]` | 新建默认工作区目录 + `codial/` 注册表 |
| `codial workspace remove <id\|dir>` | 注销 |
| `codial workspace use <id\|dir>` | 设为当前工作区 |

### 数据与视图

| 命令 | 作用 |
| :-- | :-- |
| `codial init` | 初始化当前目录的 `codial/` 注册表 |
| `codial add-project <id> <path> [--name <name>]` | 把一个子工程接入工作区（Monorepo 场景） |
| `codial remove-project <id>` | 移除子工程 |
| `codial scan` | 扫描并写入 `facts.json` |
| `codial graph` | 输出模块关系图 |
| `codial context <module>` | 生成供 Agent 消费的上下文包 |
| `codial project` | 生成 `docs/Codial/*.md` 形式的项目文档 |
| `codial check` | 运行一致性检查 |
| `codial status` | 查看工作区状态 |
| `codial search <query>` | 按名称 / 路径 / 角色搜索 |

### 服务

| 命令 | 作用 |
| :-- | :-- |
| `codial serve [--port 3780] [--static <dir>] [--no-static] [--allow-root <dir>]` | 启动内核 HTTP 服务 |
| `codial dev [--port 3780]` | 内核 + Vite 联动开发模式 |
| `codial mcp [--root <workspace>]` | 以 stdio 启动 MCP Server |

---

## 作为库使用

`@dustporridge/codial` 内联了内核，所以装这一个包就能用：

```typescript
import { createCodial } from '@dustporridge/codial';

// 第一个参数是工作区目录，默认取当前工作目录
const codial = createCodial('/path/to/project');

const facts = await codial.scan();   // 扫描 → 写入 facts.json，返回结构化事实
console.log(facts.units.length, facts.entries.length);
```

HTTP 客户端（零 Node 依赖，浏览器可用）：

```typescript
import { CodialClient } from '@dustporridge/codial/http/client';

const client = new CodialClient({ url: 'http://127.0.0.1:3780' });

await client.ping();                      // 健康检查
const workspaces = await client.workspaces();
const facts = await client.facts();
```

协议契约（类型）：

```typescript
import type { Entry, Chain, Facts } from '@dustporridge/codial/http/contract';
```

---

## 支持的技术栈

| 技术栈 | 适配器 | 覆盖内容 |
| :-- | :-- | :-- |
| Java | `core/src/kernel/scan/java.ts` | 类 / 接口 / 方法 / 注解 / 路由 / 字段、Spring 角色、MyBatis Mapper 接口 |
| MyBatis XML | `core/src/kernel/scan/mybatis.ts` | namespace、statement id、resultType、表名映射 |
| Python | `core/src/kernel/scan/python.ts` | 模块 / 函数 / 类、装饰器、类型标注 |
| Vue | `core/src/kernel/scan/vue.ts` | SFC 模板 / script / setup、路由、组合式函数 |
| React | `core/src/kernel/scan/react.ts` | 组件 / props / hooks、路由声明 |

角色识别对 Spring 生态有专门适配：`@RestController` / `@FeignClient` / `@Service` / `@Repository` / `@Configuration` 等注解，以及「按目录约定推断」（如 `task/` 下的 `service.py` 视为 Service）。

---

## 开发

### 常用脚本

**日常开发都在 `plugin/web/` 下**（它是唯一的客户端入口，也是打包入口）：

```bash
cd plugin/web

npm run dev          # ★ 一条命令：core 构建 → 内核 + vite + core 监听重建
npm run build        # ★ 打包：core 构建 → vite 构建 → 组合产物（= npm publish 的内容）
npm run build:prod   # 生产打包（压缩、不带 sourcemap）
npm test             # vitest
npm run typecheck    # tsc --noEmit
```

`npm run dev` 会同时起三个东西：

| 进程 | 作用 | 地址 |
| :-- | :-- | :-- |
| 内核 | tsx 跑 `core/src` 源码，只提供 `/api` | http://127.0.0.1:3780 |
| vite | React 开发服务器（热更新），把 `/api` 代理到内核 | http://127.0.0.1:5199 |
| core watcher | 监听 `core/src` 改动 → 重建 `core/dist` → vite 触发 HMR | — |

> **为什么需要 core watcher**：Web 消费的是 core 的**构建产物**（`core/dist/http/client.js`），
> 不是源码。改了契约/客户端而不重建，前端会安静地用旧产物 —— 最难查的一类问题。

在仓库根目录执行（转发到对应 workspace）：

| 脚本 | 作用 |
| :-- | :-- |
| `npm run build` | 构建 core → plugin/web（含产物组合） |
| `npm run build:core` | 只构建 core |
| `npm run build:web` | 只构建 plugin/web（会自动先构建 core） |
| `npm run test` | 运行全部单元测试 |
| `npm run typecheck` | 对全部子包做类型检查 |
| `npm run typecheck:test` | 对测试代码做类型检查 |
| `npm run clean` | 清理各包 `dist/` |

单包开发（以 core 为例）：

```bash
cd core
npm run dev -- serve --root <workspace>   # tsx 直接跑 TS，不用先 build
npm run dev:watch                          # 改代码自动重启
npm test                                   # vitest
```

### 代码规范

- **TypeScript strict**：所有子包开启 `strict`，提交前必须通过 `npm run typecheck`
- **注释用中文**：核心判定逻辑的注释解释「为什么」，而不是复述代码在做什么
- **测试先行**：分类规则、扫描解析等核心逻辑都有对应单测（`core/test/`、`plugin/web/test/`）
- **协议只有一份**：`core/src/expose/http/contract.ts` 是客户端与服务端之间唯一的类型真相源，
  `core/test/ir-types.test.ts` 用「键集合相等」断言内核 IR ↔ 契约，改一边不另一边就编译失败

---

## 文档

| 文档 | 内容 |
| :-- | :-- |
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | 当前工程架构、模块职责与实现总结 |
| [docs/01-静态分类体系与规则分层.md](./docs/01-静态分类体系与规则分层.md) | 第 1～2 层：基础通用规则与框架增强规则演进方案 |
| [docs/dev/静态分类模块开发文档.md](./docs/dev/静态分类模块开发文档.md) | 静态分类模块开发指南（通用引擎 + 插件化多框架扩展） |
| [docs/02-Agent二次强化分类方案.md](./docs/02-Agent二次强化分类方案.md) | 第 3 层：Agent 二次强化分类与持久化覆盖闭环 |
| [docs/03-意图规划与链路聚合模块化.md](./docs/03-意图规划与链路聚合模块化.md) | 第 4 层：开发者意图规划与链路聚合模块化方案 |
| [docs/04-四级单元知识绑定与研发追踪.md](./docs/04-四级单元知识绑定与研发追踪.md) | 方法 / 类 / 链路 / 模块绑定文档、Skill、进度与目标方案 |
| [docs/MVP.md](./docs/MVP.md) | IR v2 数据模型、角色分类规则、接入方式的设计说明 |
| [docs/方向.md](./docs/方向.md) | 方向判断与演进记录 |
| [docs/uml.md](./docs/uml.md) | UML 建模说明 |
| [docs/publishing.md](./docs/publishing.md) | `@dustporridge/codial` 发布指南 |
| `core/src/` 各模块头注释 | 详细的模块级设计说明 |

---

## License

[MIT](./LICENSE) © Codial Contributors
