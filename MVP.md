# Codial MVP · 工程上下文协议内核 + Web 查看端

本 MVP 包含：

- `core/`：**工作区内核**（扫描、事实层、边图、上下文包）+ **三种暴露方式**
  - `core/src/expose/http/index.ts` —— HTTP 服务端
  - `core/src/expose/http/client.ts` —— **客户端 SDK**（零 Node 依赖，所有客户端通用）
  - `core/src/expose/http/contract.ts` —— **协议契约**（客户端与服务端之间唯一的类型真相源）
- `plugin/web/`：浏览器查看端（工作区/工程/模块/绑定/漂移/交互矩阵）

## 发布形态：只有一个 npm 包

`@dustporridge/codial` —— 内核与 Web 客户端**打包在一起**（内核被内联进产物）：

- 用户装一个包就能跑，不需要额外装内核
- 客户端与内核版本天然一致（同一份产物）
- 每个客户端可以有自己的发布物（Web 包 / Codex 插件 / …），内核改动要重新发各客户端产物

## 架构：一个内核，一个出口

```
                        ┌──────────────────────────────────────┐
   Web 端 ────────────▶ │  @dustporridge/codial-core/http/client            │
   Cursor 插件 ───────▶ │   CodialClient（纯 fetch，零 Node 依赖）  │
   VSCode 插件 ───────▶ │   只认 HTTP 协议 /api/*              │
   Electron ──────────▶ │                                      │
                        └────────────────┬─────────────────────┘
                                         │  HTTP（唯一的序列化边界）
                        ┌────────────────▼─────────────────────┐
   Agent ────────────▶ │  @dustporridge/codial-core                       │
   CLI / 测试 ───────▶ │   ① 进程内库  ② HTTP 服务端  ③ MCP  │
                        └────────────────┬─────────────────────┘
                                         │
                                kernel/（唯一实现）
                     codial.ts · ir · scan · store
                     connection · views · util
```

**关键点**：客户端**只认协议**，不认内核实现。

- **一个出口** —— 所有客户端（Web / IDE 插件 / Electron）走同一套 `/api/*`
- **一份实现** —— 只有 `CodialClient` 一个类，没有「内核版 / 浏览器版」两份
- **零 Node 依赖** —— `client.ts` 用 `platform:'browser'` 构建，往里 import `fs`/`path` 直接构建失败
- **没有降级** —— 连不上就抛错，让调用方明确知道「内核没起」（要进程内能力就用 `createCodial`）

**类型不漂移的保证**：`core/test/ir-types.test.ts` 用「键集合相等」断言，
内核 IR 少改一个字段、协议契约多改一个字段，编译就会红。


所以「用哪种方式接入」不会影响能拿到多少能力。

---

## 0. 核心模型：IR v2（技术栈无关的工程分类）

> 一次重构的出发点：**分类不该跨工程乱合并，也不该绑死某一种语言/框架**。

### 0.1 三层概念

| 层 | 概念 | 含义 |
|---|---|---|
| 事实层 | `Unit`（代码单元） | 一个可定位的文件级单元（类 / 接口 / 组件 / 路由模块…） |
| 抓手工层 | `Entry`（入口） | 暴露给外部的抓手：HTTP / 前端路由 / RPC / MQ / CLI / 定时任务 |
| 链路层 | `Chain`（纵向链路） | 从入口往下展开的实现路径 + 周边单元 |

```
Entry(http/frontend-route/rpc/mq/cli…)   ← 抓手
  └─ Chain.layers[]            ← 纵向：entry → function → foundation
       └─ Chain.data[]          ← 数据结构：PO / DTO / VO（层间流动，不占层）
       └─ Chain.satellites[]    ← 周边：Redis 客户端 / 工具类 / MQ（属于某层但不在链上）
       └─ Chain.counterparts[]  ← 跨栈对应：前端路由 ↔ 后端接口

### 0.2 技术栈无关的 Role（v3）

`Side = 'java' | 'python' | 'vue'` 已删除，改为：

```ts
type Stack = string;   // 'vue' | 'react' | 'java' | 'python' | ...

// ★ v3：把「层」和「是什么」拆成两个正交维度
type Category = 'data' | 'component' | 'support';   // 这是什么
type Layer =
  | 'entry'       // 入口层：Controller / Router / CLI / MQ Consumer
  | 'function'    // 功能层：Service / UseCase / Handler
  | 'foundation'  // 基础层：Mapper / Repository / Redis / Feign / MQ / SDK
  | 'ui'          // 界面层（前端）
  | 'request';    // 请求层（前端）

interface Role {
  category: Category;
  layer?: Layer;              // category='data' 时为 undefined
  foundationKind?: 'storage' | 'cache' | 'mq' | 'remote' | 'sdk';
  supportKind?: 'util' | 'config' | 'unknown';
}
```

★ **三层主结构（后端）**：入口层 → 功能层 → 基础层。
  基础层 = 访问外部资源的技术实现（DB / 缓存 / MQ / 外部服务 / SDK）——
  与 DDD 的 Infrastructure 语义一致，但「基础层」描述的是**位置**，不要求懂 DDD。

★ **PO / DTO / VO 不占层** —— 它们是**层与层之间流动的数据载体**。
  就像函数参数从一个函数流向另一个函数，参数本身不是「一层」。

前端技术栈由 `FRONTEND_STACKS` 集合判定（vue / react / angular / svelte / solid / next / nuxt），
后端不做语言假设 —— Java、Python、Go 走同一条链路模型。

### 0.3 StackAdapter：每种框架一个适配器

```
scan/
├── adapter.ts     ← StackAdapter 接口 + ScanContext + RawEntry
├── java.ts        ← Spring：@RestController / @Service / @Repository / Mapper
├── python.ts      ← FastAPI：APIRouter / def / SQL
├── vue.ts         ← Vue3：router / 组件 / api 请求
├── react.ts       ← React：router / 组件 / hooks
└── links.ts       ← 跨单元关系：http / code / table
```

新增框架只需实现 `StackAdapter`（`detect` / `scan`），不触碰分类逻辑。

### 0.4 分类：按工程切分，不跨工程合并

`buildCandidateDomains` 的规则：

1. **先按工程分组**，绝不跨工程 union-find。
2. 只用**实现层单元**参与聚类：`function` / `foundation` / `ui`。
   （横切类 / 数据结构不参与，避免整个后端塌成 1 个域、或碎成 100+ 个小域。）
3. 合并信号：共享实现单元 → 共享表 → 表名前缀。
4. 通用前缀（`api` / `v1` / 路径参数）不参与域命名。

结果：每个工程独立给出「粗分类」候选域，前端 / 后端 / 采集器各自成树。

---

## 0.7 ★ 合并视图（Web 主视图）

> Web 端主视图是**左树 + 右看板** —— 扫描结果的唯一真相源。

### 布局

```
┌──────────────────────────┬────────────────────────────────────┐
│  工程树（左，可折叠）      │  链路看板（右）                     │
├──────────────────────────┼────────────────────────────────────┤
│ ▾ backend 后端·Java       │  POST /api/auth/login              │
│   ▸ 接口 (128)            │  3 层 · 5 PO                       │
│     ▸ /api (128)          │  ┌────────┬────────┬──────────┐   │
│       ▸ /auth (10)        │  │接口层  │业务层  │持久层    │   │
│         POST login ★      │  │Auth    │Auth    │User      │   │
│         POST logout       │  │Control │Service │Mapper    │   │
│         GET  me           │  │        │Jwt     │  └UserPO │   │
│       ▸ /pools (12)       │  └────────┴────────┴──────────┘   │
│   ▸ 表 (57)               │                                    │
└──────────────────────────┴────────────────────────────────────┘
```

### 为什么合并

之前是「工程概要」（树内原地展开）+「分层矩阵」（整页替换）两个视图，
但它们**数据源完全一样**（`state.chains`），只有外壳不同 ——
而且连 PO 归属算法都抄了两份。

合并后：

| 收益 | 说明 |
|---|---|
| **少一个 tab** | 视图从 7 个减到 6 个 |
| **只有一份分层逻辑** | `chainModel.ts` → `buildColumns()` 是唯一实现 |
| **树与看板同时可见** | 边看接口清单边看链路，不用来回切 |

### 树的层次

只做「**工程内部的整理**」—— 按路径、按表。
**业务域的二次分类留给 Agent**（内核已有 `domains` / `taxonomy` 雏形）。

```
▸ backend  后端 · Java · 422 单元 · 128 入口 · 57 表
  ├─ 接口 (128)           ← 按 URL 路径分组（主抓手）
  ├─ 表 (57)
  └─ 扫描问题 (N)         ← 扫描出错时才有（见下）

▸ 数据库  tbls 快照 · 20 表
  ├─ 全部表 (20)          ← 可展开看列名 / 类型 / 主键
  └─ 未被代码引用 (2)      ← ★ 库里有、代码没写
```

★ **不做过度分类** —— 实现单元和模块不占树的位置。
   它们的信息已经**内嵌在链路看板里**（看板的每一列就是一层实现单元），
   再单独列一遍是重复。

★ **「数据库」在树的最外层**，不在某个工程下 ——
   表是**跨工程**的资源（后端 ORM、采集器 SQL 都可能写同一张表），
   挂在工程下会重复。

### 扫描问题是什么

**扫描过程中的错误** —— 不是业务错误，是「这个文件我没读懂」。

来源（`kernel/scan/index.ts`）：

| 场景 | 产生的错误 |
|---|---|
| 工程目录不存在 | `目录不存在：<绝对路径>` |
| 读文件失败 | `<相对路径>: <错误信息>` |
| **适配器抛异常** | `<相对路径>: <异常信息>` |

★ 最多记 20 条（防止爆炸），挂在对应工程下。

**用途**：它是**扫描器的自检信号** —— 告诉你「这个工程的扫描结果不完整」。

一个真实的例子（2026-12-01 修复）：

```
attribution-stock/src/main/resources/mapper/stock/StockInfoMapper.xml:
  String.prototype.matchAll called with a non-global RegExp argument
```

MyBatis 适配器有 3 个正则漏了 `g` 标志，而 `matchAll` 要求全局正则 ——
所以这 8 个 Mapper XML **整个文件扫描失败**，它们的表和 Mapper 单元
静默地从结果里消失了。

修复后：单元 802 → 810，表 56 → 57，扫描问题归零，
`SectorIndexMapper` 等 Mapper 重新出现在链路的持久层里。

★ 所以「扫描问题」不是可有可无的装饰 —— 它是发现扫描器 bug 的唯一线索。

### 数据库（tbls 快照）

**表结构是 tbls 的职责，不是代码扫描的。**

代码扫描只能从 ORM 注解 / SQL 里反解出**表名**（`stock_pools`），
**列名 / 类型 / 主键 / 外键**必须连库才知道 —— 所以内核引入了 tbls。

```
codial/connections/<id>.json   ← 凭据（密码只在这）
codial/db/<id>.json             ← tbls 快照（表结构）
codial/facts.json               ← 事实层（tables 字段汇入这里）
```

#### 数据流

```
连接配置 ──→ tbls out -t json ──→ codial/db/<id>.json ──→ facts.tables
                （连库扫描）        （快照，含列）        （统一入口）
```

★ **两条链独立**：
- 快照刷新（`POST /api/databases/:id/snapshot`）**不必**重扫代码
- 代码扫描（`POST /api/scan`）**不必**重连数据库

两者都只改自己那部分 —— 快照刷新完立刻同步 `facts.tables`，
不用等下一次全量扫描。

#### 表名对齐（关键）

tbls 导出的表名**带 schema 前缀**（`public.stock_pools`），
代码扫描出的是**短名**（`stock_pools`）—— 对不上，列信息就关联不上。

`normalizeTables()` 负责剥前缀：

```ts
const prefix = schema ? `${schema}.` : '';
const key = prefix && fullName.startsWith(prefix)
  ? fullName.slice(prefix.length)
  : fullName;
```

#### API

| 端点 | 作用 |
|---|---|
| `GET /api/tables` | 全部表（含列） |
| `GET /api/tables?dbId=xxx` | 按库过滤 |
| `GET /api/tables?key=xxx` | 按表名查 |
| `POST /api/connections/test` | 测试连接（真跑一次 tbls） |
| `POST /api/connections/save` | 保存连接（含凭据） |
| `POST /api/databases/:id/snapshot` | ★ 刷新快照（连库扫表） |
| `GET /api/databases/:id/snapshot` | 读最近一次快照 |

#### Web 端呈现

树的最外层多了一个**「数据库」**节点（跨工程，因为表是共享资源）：

```
▸ 数据库  tbls 快照 · 20 表
  ├─ 全部表 (20)          ← 每张表可展开看列
  │   └ stock_pools  postgres  13 列
  │       ├ 列        类型              约束
  │       ├ id        integer            NOT NULL
  │       ├ name      varchar(64)        NOT NULL
  │       └ ...
  └─ 未被代码引用 (2)     ← ★ 库里有、代码没写 —— 漏迁移 / 僵尸表
```

★ **「未被代码引用」是个高价值信号** —— 它同时指向两种问题：
- 迁移脚本写了表但代码还没用（正常，处于开发中间态）
- 表已废弃但没删（僵尸表，需要清理）

工程下的「表」分支也会显示**列数**，能展开看列 ——
代码扫描的表名和 tbls 快照对不上时，就只有表名没有列。

### 路径分组的规则

**最后一段是接口名，不是分组** —— 这是让树不塌的关键。

```
/api/auth/login  →  api / auth / login
                    └──┴──┘  └─┬─┘
                    分组     接口名
```

所以 `/api/auth` 这一组下面直接挂着 `login` / `logout` / `me` 等接口，
而不是变成一堆只挂一个接口的单节点组。

| 规则 | 说明 |
|---|---|
| **最多 3 层分组** | 超过的段折叠进接口名（`forgot-password/send-code`） |
| **浅路径工程平铺** | 超过一半的接口只有 1 段 → 不分组，直接按首段平铺 |
| **★ 用「多数」判定深浅** | 不能用「最长路径」—— 前端偶有 `/pool/{param}` 会误判成深路径工程 |

实际效果：

| 工程 | 结果 |
|---|---|
| 后端（Java） | `/api` → `/auth`(10) `/pools`(12) `/roles`(3) … 嵌套分组 |
| 前端（Vue） | `/home`(2) `/pool`(2) `/login`(1) `/stock-panel`(1) … 平铺 |

## 0.8 ★ 接口为根（分层链路）

> 后端的抓手是**请求接口** —— 不是「一堆实现单元」。

### 问题

上一版把 414 个后端实现单元平铺成「按角色分层」的列表：

```
primary 328: support AgentServiceClient, controller AgentChatController, …
```

角色分层解决不了「这个功能是怎么实现的」。用户真正想知道的是：
**点一个接口，看它怎么一路走到数据库。**

### 形态

**横向 = 层**，**纵向 = 该层在这条链路上的实现**：

```
┌────────────────┬──────────────────────┬──────────────────────┐
│    入口层       │       功能层          │       基础层          │
├────────────────┼──────────────────────┼──────────────────────┤
│AgentChatCtrl   │AgentConversationSvc  │AgentConversationMapper│
│                │AgentConversationSvcI │                      │
│                │AgentModelConfigSvc   │AgentMessageMapper    │
│                │AgentModelRuntime     │                      │
└────────────────┴──────────────────────┴──────────────────────┘
   ↕ 数据结构（层间流动，不占层）：AgentChatRequest / AgentConversationPO …
│                │AgentModelConfigSvc   │AgentMessageMapper    │
│                │AgentModelRuntime     │  └ AgentMessagePO    │
└────────────────┴──────────────────────┴──────────────────────┘
```

★ **PO / DTO 不占层** —— 它们是层与层之间流动的数据载体，
不是链路上的独立实现步骤。
### 两种技术栈，两种依赖语法

链路能往下走，靠的是**引用关系**。但两种技术栈表达依赖的语法完全不同：

| 技术栈 | 依赖语法 | 抽取位置 |
|---|---|---|
| Spring | `private final XxxService svc;` | `java.ts` → `extractJavaRefs` |
| FastAPI | `svc: XxxService = Depends(get_x)` | `python.ts` → `extractPythonRefs` |
| FastAPI | `await cancel_task(id)`（直接调用） | `python.ts` → 同上 |

★ adapter 把各自的语法**翻译成统一的 `refs`**，
`buildChains` 只认 refs，不关心它从哪来 —— **核心与技术栈无关**。

### 边的强弱（防链路被 import 撑爆）

FastAPI 项目里几乎都有一个 `dependencies.py`（依赖装配点）和
`registry.py`（注册表），它们 import 了几乎所有 service。

如果 import 边和注入边一样强，**每条链路都会包含全部 service** —— 链路就废了。

所以引用分强弱：

| 强度 | note | 展开规则 |
|---|---|---|
| 强 | `字段注入` `参数注入` `依赖注入` `依赖提供` `调用` | 正常展开 |
| 弱 | `import` `继承` `泛型实参` | **连续 1 条后不再展开** |

即：允许「入口 →import→ 装配点」，但「装配点 →import→ 一堆业务」到不了。

### 角色修正（看关系定层）

扫描时只能看单元自己的形态（注解 / 类名 / 目录名），
但很多单元自己什么都不说：

```python
# collector/src/context/collector/task/service.py
#   - 没有 @Service 注解（Python 没有）
#   - 文件名不叫 service.py（在 task/ 目录下）
#   - 没有 Depends（它是**被**依赖的）
#   → 扫描时只能判成 support
```

但它**显然**是业务层 —— 因为 router 直接 import 并调用它的函数。

所以加了第二层判定：**看谁在引用我**（`taxonomy/roles.ts`）：

| 调用方所在层 | 我是什么 |
|---|---|
| 入口层 | 功能层 |
| 功能层 | 功能层 / 基础层（看是否访问表） |
| 基础层 | 数据结构 |

★ **形态优先，位置兜底** —— 只有形态判不出（`supportKind='unknown'`）时才用位置。
★ **只认强边** —— import 不算。
★ **排除异常 / 上下文持有者** —— `BusinessException` / `CurrentUser` 被谁引用都还是支撑类。

### 分层链路的形态

| 视图 | 看什么 |
|---|---|
| **合并视图**（左树 + 右看板） | 一个接口的完整链路 —— 看**深度** |
| **看板的横向分列** | 层与层的横向对比 —— 看**广度** |

矩阵适合回答：「哪些接口共用同一个 Service？哪个 Mapper 被多少接口用？」

### ① 进程内库（Agent / CLI 首选）

零端口、零序列化，直接拿对象：

```ts
import { createCodial } from '@dustporridge/codial-core';

const codial = createCodial('./demo-workspace');
const pkg = await codial.context('account');   // ← 上下文包，Agent 冷启动
```

### ② HTTP（Web / Cursor 插件 / 任何客户端）

```bash
npm run dev -- serve --root ./demo-workspace --no-static
#                                   ↑ 纯 API 模式：不托管前端静态文件
```

```ts
// @dustporridge/codial-core/http/client —— 浏览器 / Node / IDE / Electron 通用
import { CodialClient } from '@dustporridge/codial-core/http/client';

const client = new CodialClient({ url: 'http://127.0.0.1:3780' });
const pkg = await client.context('account');

// 浏览器里用相对路径（同源 / Vite proxy）
const web = new CodialClient({ url: '' });   // → /api/xxx
```

**服务发现**：内核启动时写入 `~/.codial/daemon.json`（含 pid / port / root）。
客户端**不读注册表**（浏览器读不到），而是探活一组候选地址：

```ts
const client = await CodialClient.firstHealthy([
  'http://127.0.0.1:3780',
  'http://127.0.0.1:3781',
]);
```

**没有降级** —— 连不上就抛错。

```ts
// 想要「连不上也能用」？那是另一条明确的路：进程内库
import { createCodial } from '@dustporridge/codial-core';
const codial = createCodial('./demo-workspace');
```

这样「客户端只有一种形态」是硬保证：不会出现「同一份代码在浏览器里走 HTTP、
在 Node 里走进程内，两边行为悄悄不一样」的情况。

### ③ MCP（IDE 里直接给 Agent 用）

```bash
codial mcp --root ./demo-workspace
```

Cursor / Claude Code 的 MCP 配置：

```json
{
  "mcpServers": {
    "codial": {
      "command": "node",
      "args": ["./core/dist/cli/index.js", "mcp"],
      "env": { "CODIAL_HOME": "./demo-workspace/.codial-home" }
    }
  }
}
```

内置 11 个工具：

| 工具 | 用途 |
|---|---|
| `codial_context` | ★ Agent 冷启动：模块上下文包 |
| `codial_status` | 工作区总览 |
| `codial_modules` | 模块列表 |
| `codial_units` | 代码单元查询（可按关键字过滤） |
| `codial_search` | 跨工程/模块/代码/表/需求搜索 |
| `codial_facts` | 完整事实层 |
| `codial_graph` | 模块交互边图 |
| `codial_drift` | 一致性校验（漂移） |
| `codial_tables` | 数据库表结构（tbls 快照） |
| `codial_requirements` | 需求列表 |
| `codial_taxonomy` | ★ 候选域（粗分类主产出）——业务域候选清单 |
| `codial_group` | 分组详情（深入某个候选域/维度分组） |
| `codial_links` | 关系边（前端↔后端、代码↔表） |
| `codial_domains` | 已确认的领域划分 |
| `codial_domain_view` | 领域三合一视图（前端/后端/数据库 + 跨链） |
| `codial_propose_domains` | 提交领域提案（只写草稿） |
| `codial_apply_domains` | 提交领域划分（生效） |
| `codial_scan` | 重新扫描（只写派生文件） |

## 0.5 候选域（可选视角，不是主视图）

候选域的职责**不是**「把代码分得更细」，而是：

> 把一个工程里的几百个代码单元，收敛成几个**可讨论的业务域候选**。

实现方式：以 `Entry` / `Chain` 为骨架做**连通分量**。

| 合并信号 | 强度 | 含义 |
|---|---|---|
| 共享实现单元 | 强 | 两条链路共用同一批业务/持久/实体单元 |
| 共享表 | 强 | 两个单元操作同一份数据 = 同一个业务实体 |
| 表名前缀 | 中 | `agent_*` / `fundamental_*` 通常是同一业务域 |
| 跨栈 HTTP | 弱 | 前端 route 与后端 endpoint 是同一功能 |

**粒度边界**：聚类只在**单个工程内**进行。前端工程给前端的域，后端工程给后端的域，
采集器工程给采集器的域 —— 不再出现「所有工程的候选域混在一起」。

在 Web 端，候选域挂在对应工程下作为一个**可选分组**，不占据主轴 ——
主轴是「合并视图」的工程树（见 0.7）。

每个候选域带三个关键信息：

- `coverage` — 前端 / 后端 / 表 的覆盖数 → **找缺口**（只有前端没后端？）
- `internalLinkCount` — 组内边数 → **判断可靠度**（边多 = 联系紧密）
- `confidence` — 边的密度 + 边强度 + 覆盖完整度

其余维度（技术栈 / 工程模块 / 分层 / 包路径）保留为**证据来源**，
用来解释「为什么这样分」，但默认折叠 —— 它们本质是目录树的复述，不是分类。

### 0.6 视图清单

| 视图 | 看什么 |
|---|---|
| **合并视图** | 左树（工程 → 接口路径分组 / 实现单元 / 模块 / 表）+ 右看板（分层链路） |
| **画布视图** | 工程节点 + 数据库节点 + 关系边（HTTP / 表 / 跨栈对应） |
| **领域 / 关系 / 模块 / 漂移** | 各自的专题视图 |

合并视图适合「精读某条链路」，看板的横向分列适合「横向对比层与层」，
画布适合「看全局拓扑」。

## 0. 启动

### 开发模式（两个终端，前端热更新）

**终端 A — 内核（纯 API，不托管前端）**

```bat
cd .\core
npm install
npm run dev -- serve --root .\demo-workspace --no-static
```

`npm run dev` 走 `tsx` 直接跑 TS 源码，**改完就生效，不用 build**。
`--no-static` 让内核只提供 `/api/*`，不托管 Web 的构建产物 —— 这样内核才是纯后端，
未来 Cursor 插件 / 别的客户端接的是同一个 3780。

**终端 B — Web**

```bat
cd .\plugin\web
npm install
npm run dev
```

访问 **http://127.0.0.1:5199**。

`vite.config.ts` 已把 `/api` 代理到 `http://127.0.0.1:3780`，所以内核要先起来，Web 才拿得到数据。

### 日常使用（一条命令）

```bat
cd .\core
npm run build
npm start
```

零参数即可：自动定位「最近打开的工作区」+ 自动找到 Web 构建产物。
访问 **http://127.0.0.1:3780**。

### 参数说明

| 参数 | 说明 |
|---|---|
| `--root <dir>` | 工作区目录；不传则取注册表里「最近打开的」 |
| `--port <n>` | 监听端口，默认 3780 |
| `--no-static` | ★ 纯 API 模式：不托管任何静态文件（开发时用） |
| `--static <dir>` | 由内核托管的静态文件目录；不传则自动探测 Web 的 `dist` |
| `--allow-root <dir>` | 工作区目录白名单；不传则允许任意存在的目录 |

环境变量：

- `CODIAL_TBLS_PATH` — tbls 可执行文件路径（不设则查 PATH 和工作区下的 `tbls/`）
- `CODIAL_HOME` — 工作区注册表 + 服务注册表目录（默认 `~/.codial`）

### 两种模式对比

| 模式 | 内核 | Web | 访问地址 | 何时用 |
|---|---|---|---|---|
| 两个终端 | 3780（`--no-static` 纯 API） | 5199 (Vite) | http://127.0.0.1:5199 | 改前端代码，要热更新 |
| 单进程 | 3780（内核托管 dist） | 内核托管 | http://127.0.0.1:3780 | 日常使用 / 给别人看 |

### 三种客户端接同一个内核

```bat
# 内核（一次就够，所有客户端共用）
cd codial/core && npm run dev -- serve --root .\demo-workspace --no-static
```

| 客户端 | 怎么接 | 代码 |
|---|---|---|
| Web | Vite proxy `/api` → 3780 | `new CodialClient({ url: '' })` |
| Cursor 插件 | 直连 3780 | `new CodialClient({ url: 'http://127.0.0.1:3780' })` |
| VSCode 插件 | 直连 3780 | 同上 |
| 别的客户端 | 直连 3780 | 同上 |

客户端 SDK 零 Node 依赖，装到哪都能跑。

## 1. 构建

```bash
cd codial/core
npm install
npm run build
npm test
npm run typecheck:test        # ★ 类型不漂移守卫（内核 IR ↔ 客户端类型）

cd ../client
npm install
npm run build

cd ../plugin/web
npm install
npm run build
```

### 目录结构

```
codial/core/src/
├── kernel/                    ← 内核实现（与暴露方式无关）
│   ├── codial.ts             ← 门面：对外唯一 API
│   ├── ir/                    ← 数据模型（Unit / Entry / Chain / Facts / Route…）
│   ├── scan/                  ← 静态扫描（adapter 接口 + java/python/vue/react + links）
│   ├── taxonomy/              ← 分类（entries / chains / cluster / domains）
│   ├── store/                 ← 持久化（paths / config / facts / requirements / 注册表）
│   ├── connection/            ← 数据库领域（profile / store / tbls / resolver）
│   ├── views/                 ← Facts → 视图（graph / context / check / render）
│   └── util/                  ← 无状态工具（glob / frontmatter / hash / picker）
├── expose/                    ← 三种暴露方式（共用 kernel）
│   ├── http/                  ← ② HTTP
│   │   ├── index.ts           ←    服务端（路由 + 静态托管）
│   │   ├── client.ts          ← ★  客户端 SDK（纯 fetch，零 Node 依赖）
│   │   ├── contract.ts        ← ★  协议契约（客户端与服务端之间唯一的类型真相源）
│   │   └── daemon.ts          ←    服务注册表（落盘，服务发现）
│   ├── mcp/                   ← ③ MCP Server
│   └── cli/                   ← CLI（也是客户端之一）
└── index.ts                   ← 对外 re-export

codial/plugin/web/src/       ← Web 客户端（依赖 @dustporridge/codial-core/http/client）
├── api/
│   ├── client.ts             ← 薄适配层（方法名对齐组件习惯）
│   └── types.ts              ← 直接 re-export @dustporridge/codial-core/http/contract 的类型
└── components/               ← UI
```

构建产物：

```
core/dist/index.js       ① 进程内库（ESM）
core/dist/index.cjs      ① 进程内库（CJS）
core/dist/http/          ② HTTP 服务端
core/dist/mcp/           ③ MCP Server
core/dist/cli/           CLI 可执行文件

client/dist/index.js     客户端 SDK（ESM，浏览器 / Node 通用）
client/dist/index.d.ts   客户端类型契约
```

## 2. 创建工作区（可多个）

工作区是独立目录，只存 `codial/`，不放代码本身。内核维护一个**全局工作区注册表**（默认 `~/.codial/workspaces.json`，可用 `CODIAL_HOME` 覆盖），可注册任意多个工作区。

```bash
Codial=node ./core/dist/cli/index.js

# 创建并注册一个工作区
mkdir D:/workspaces/project-a
$Codial workspace add project-a D:/workspaces/project-a
$Codial workspace list                 # 列出全部工作区
$Codial workspace use project-a        # 设为最近打开

# 初始化该工作区（切换到该目录后）
cd D:/workspaces/project-a
$Codial init
$Codial add-project frontend D:/code/frontend --name 前端
$Codial add-project backend D:/code/backend --name 后端
$Codial add-project collector D:/code/collector --name 采集器
```

同一个内核进程可同时看到多个工作区。Web 端「工作区管理」可注册/切换/注销工作区；「工程管理」在当前工作区里添加/移除工程目录。`workspace remove` 只注销，不删除目录与 `codial/` 数据。

也可以直接编辑 `codial/workspace.json`。工程路径存相对工作区的路径，工作区可以整体拷走。

## 3. 扫描

```bash
node .../dist/cli/index.js scan
```

产出 `codial/facts.json`：

- `projects[]`：各工程扫描统计（单元数、入口数、错误）
- `units[]`：所有代码单元，id 形如 `backend:java:com.x.UserService`
- `entries[]`：入口（前端 route / 后端 endpoint），含 `counterparts` 跨栈对应
- `chains[]`：纵向链路（`layers` / `data` / `satellites`）
- `modules[]`：按领域聚合的单元/路由/表
- `bindings[]`：Agent/人确认过的归属，跨扫描保留
- 跨工程 HTTP 匹配：前端 `api.ts` 的调用会关联到后端 Controller

扫描器：Java Spring、Python FastAPI、Vue3、React。
每个技术栈一个 `StackAdapter`，通过 `detect()` 自动识别并路由。

## 4. 启动 Web 查看端

```bash
node .../dist/cli/index.js serve \
  --port 3780 \
  --static ./plugin/web/dist
```

浏览器打开：<http://127.0.0.1:3780>

Web 交互模型：

- **左侧**：工作区管理树
  - 新增工作区（目录选择器）
  - 切换工作区
  - 修改名称/目录
  - 删除注册（不删除目录）
- **顶部**：当前工作区操作
  - 添加/移除工程目录（目录选择器）
  - 添加/编辑/删除数据库连接（连接表单）
  - 扫描工作区、初始化
- **右侧内容区**
  - 合并视图：**左树**（工程 → 接口路径分组 / 表）
    + **右看板**（选中接口的分层链路）
  - 画布视图：工作区节点 + 工程节点 + 数据库节点的 Connections 画布
  - 领域 / 关系 / 模块 / 漂移标签页

## 4.1 数据库连接与 tbls 快照

连接方式与 `codial-cursor` 扩展保持一致：驱动列表、按驱动渲染表单、按驱动拼 DSN、加密默认值、测试连接后保存。

**支持的驱动**：PostgreSQL、MySQL、MariaDB、SQL Server、SQLite、ClickHouse、Amazon Redshift、自定义连接串。

**凭据不进 `workspace.json`**：

- `codial/workspace.json` 只存 `driver` / `endpoint` / `defaultSchema` / 过滤条件
- 密码和自定义 DSN 存在 `codial/connections/<id>.json`（权限 600）

```json
{
  "databases": [{
    "id": "biz",
    "name": "PostgreSQL · orders",
    "driver": "postgres",
    "endpoint": "db.local:5432/orders",
    "defaultSchema": "public",
    "exclude": ["*_tmp"]
  }]
}
```

在 Web 上点「＋ 数据库连接」会打开表单：选驱动 → 填字段（主机/端口/库名/用户/密码/SSL）→ 「测试连接」会真的跑一次 tbls → 「保存并同步」写入凭据并生成快照。

内核执行：

```bash
tbls out -t json --sort
```

DSN 通过 `TBLS_DSN` 环境变量传入（命令行参数对同机器所有进程可见）。

快照写入 `codial/db/<db-id>.json`，供树形与画布视图展示。

**tbls 定位顺序**：

1. 连接配置里的 `tblsPath`
2. 环境变量 `CODIAL_TBLS_PATH`
3. 工作区下的 `tbls/tbls.exe`
4. PATH 上的 `tbls`

版本探测兼容 `tbls version` 与 `tbls --version` 两种形式（tbls 1.96 用前者）。

## 5. Agent 上下文

```bash
node .../dist/cli/index.js context auth
```

或 Web 模块详情里点「复制 JSON 给 Agent」。

确认归属（跨扫描保留）：

```ts
await codial.confirmModule({
  moduleId: 'account',
  unitId: 'frontend:vue:src/features/auth/ChangePasswordView',
  reason: '该页面只处理账户信息修改',
  evidence: ['GET /api/account/profile ← 页面调用'],
  confirmedBy: 'agent',
});
```

## 6. 已知边界（MVP）

- 扫描器是正则版，Phase 1 会替换为 tree-sitter / compiler-sfc
- 模块归属的命名约定推导是弱证据（`confidence=0.6`），需要 Agent 裁决
- `tbls` 数据库快照尚未接入（`facts.tables` 暂时为空，代码里的表引用已提取）
- 扫描缓存/增量尚未实现
