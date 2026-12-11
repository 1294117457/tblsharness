# Codial 当前工程实现总结与架构文档

> 本文档基于当前仓库源码（`core/`、`plugin/web/` 及根目录配置与脚本）整理，用于快速理解 **Codial** 的整体定位、模块职责、数据模型、扫描与分类流水线、协议暴露方式、Web 客户端实现及工程化现状。

---

## 1. 项目定位与整体架构

**Codial** 是一个面向多语言/跨端大型代码库的**工程理解内核与可视化分析工具**。它通过对工程源码和数据库结构的静态/快照分析，生成结构化、可被程序和 AI Agent 消费的工程事实（IR v4 / `facts.json` + 分类覆写 `overrides.json` + 统一规划 `plan.json`），再通过统一的协议注册表暴露给不同客户端（Web 画布、CLI、MCP Agent、未来 IDE 插件等）。

### 1.1 核心架构原则：「一个内核七层边界，单一协议契约，共享插件 Kit」

```mermaid
flowchart TB
  subgraph Clients["客户端层 plugin/*（共享 plugin/_kit 构建与开发热重载）"]
    Web["plugin/web\nWeb 可视化端（React + Vite）\n→ npm: @dustporridge/codial"]
    IDE["未来/外部 IDE 插件\n（VSCode / Cursor / Electron 等）"]
    Agent["AI Agent / IDE 助手"]
    Term["终端开发者"]
  end

  subgraph ProtocolAndExpose["协议与暴露层 core/src/protocol/ & expose/"]
    Registry["protocol/operations.ts & expose/registry.ts\n单一操作契约与 OperationRouter"]
    HTTP_Client["http/client.ts & contract.ts\n浏览器零依赖 SDK 与唯一协议契约"]
    HTTP_Server["http/index.ts & daemon.ts\nHTTP Server（/api/*）+ 实例发现"]
    MCP["mcp/index.ts\nMCP Server（stdio, 32 个工具）"]
    CLI["cli/index.ts & serve.ts\n命令行入口"]
  end

  subgraph ServicesAndHost["服务与宿主能力层 core/src/services/ & host/"]
    Services["Workspace / Database / Scan / Classification / Planning / View Services"]
    Host["HostCapabilities（host/node.ts 默认实现：picker / tbls / registry）"]
    Facade["kernel/codial.ts（Codial 薄门面）"]
  end

  subgraph EngineAndModel["纯引擎与模型层 core/src/engine/ & model/（零 Node 依赖）"]
    Engine["engine/{classify,graph,planning,views}/\n分类轨迹与队列、关系图、plan.json 规划、projectTree"]
    KernelLegacy["kernel/{scan,taxonomy,store,views}/\n多语言扫描器、规则包、持久化 Store"]
    Model["model/\n统一中间模型 IR（零外部依赖）"]
  end

  Web -->|同源或 Vite 代理 /api/*| HTTP_Client
  IDE -->|HTTP /api/*| HTTP_Client
  HTTP_Client -->|HTTP JSON| HTTP_Server
  Agent -->|stdio JSON-RPC| MCP
  Term -->|CLI 命令| CLI

  HTTP_Server & MCP & CLI --> Facade
  Facade --> Services & Host
  Services --> Engine & KernelLegacy
  Engine & KernelLegacy --> Model
```

关键架构约束：
1. **内核与客户端彻底解耦**：`core/src/kernel/` 不认识任何客户端（Web/IDE）；`core/src/expose/http/client.ts` 与 `contract.ts` 通过 `esbuild` 以 `platform: 'browser'` 编译，禁止引入 `fs`、`path` 等任何 Node 内建模块。
2. **协议契约编译期防漂移**：`core/src/expose/http/contract.ts` 是客户端与服务端之间唯一的 HTTP 类型真相源；`core/test/ir-types.test.ts` 通过 `SameKeys<A, B>` 校验内核 IR 与协议契约的键集合完全相等。
3. **单包内联发布策略**：仓库为 npm workspaces monorepo（`workspaces: ["core", "plugin/*"]`）。当前仅发布一个 npm 包 `@dustporridge/codial`（位于 `plugin/web/`）：打包时把 `core/dist/` 内联复制到 `plugin/web/dist/core/` 和 `dist/http/`，与 Vite 构建的 `dist/web/` 一起组成开箱即用的发布产物，保证客户端与内核版本天然一致。

---

## 2. 仓库目录结构

```text
codial/
├── package.json                  # npm workspaces 根配置（build / test / typecheck 脚本）
├── tsconfig.base.json            # 严格 TypeScript 基线配置（ES2022, strict: true）
├── README.md                     # 项目简介、CLI 用法与快速上手
├── docs/                         # ★ 工程架构、设计与演进文档目录
│   ├── ARCHITECTURE.md           # 当前工程实现总结与架构文档（本文档）
│   ├── 01-静态分类体系与规则分层.md   # 第 1～2 层：基础通用规则与框架增强规则方案
│   ├── 02-Agent二次强化分类方案.md    # 第 3 层：Agent 二次强化分类与覆盖持久化方案
│   ├── 03-意图规划与链路聚合模块化.md # 第 4 层：开发者意图规划与链路聚合模块化方案
│   ├── 04-四级单元知识绑定与研发追踪.md # 方法/类/链路/模块绑定文档、Skill 与进度方案
│   ├── MVP.md                    # IR v2/v3 早期架构设计与核心决策沉淀
│   ├── 方向.md                    # 分层模型与画布去重演进笔记（截至 v27）
│   ├── uml.md                    # UML 类图六类关系建模设想
│   ├── publishing.md             # @dustporridge/codial 发布指南
│   └── dev/                      # 内核各模块详细开发文档
│       └── 静态分类模块开发文档.md # 通用引擎 + 框架规则包架构与扩展示例（Spring/FastAPI/Go）
├── scripts/                      # 辅助验证脚本（check-relation-ui/pruning/tree-scroll 等）
│
├── core/                         # ★ 内核包 (@dustporridge/codial-core)
│   ├── build.mjs                 # esbuild 多入口打包 + tsc 类型声明 + CJS/ESM moduleDir 替换
│   ├── src/
│   │   ├── index.ts              # 进程内库导出入口
│   │   ├── model/                # ① Layer 1：统一 IR 模型（零外部/Node 依赖）
│   │   ├── engine/               # ② Layer 2：纯计算引擎（零 Node 依赖，由 architecture-layers.test.ts 守护）
│   │   │   ├── classify/         # 静态分类管道 + 判定轨迹/队列/覆写裁决（decisions.ts）
│   │   │   ├── graph/            # 链路与全局关系图构建
│   │   │   ├── planning/         # 粗分类聚类、架构检查、plan.json 迁移与投影（plan.ts）
│   │   │   └── views/            # 关联视图、UML、工程树视图（projectTree.ts）与派生文档
│   │   ├── host/                 # ④ Layer 4：宿主能力抽象（types.ts / node.ts）
│   │   ├── services/             # ⑤ Layer 5：6 个独立领域 Service（workspace/database/scan/classification/planning/view）
│   │   ├── protocol/             # ⑥ Layer 6：单一操作契约注册表（operations.ts）
│   │   ├── kernel/               # 内核实现（codial.ts 薄门面 + scan/ + taxonomy/ + store/{facts,link,override,chainOverride,plan,domain,requirement}Store）
│   │   └── expose/               # ⑦ Layer 7：对外暴露层（HTTP / OperationRouter / MCP / CLI）
│   ├── scripts/                  # 内核调试与校验脚本
│   └── test/                     # 57 个 Vitest 单元测试文件（含黄金快照、分层依赖守卫、链路覆写与视图预算测试）
│
└── plugin/                       # ★ 客户端插件目录
    ├── _kit/                     # 共享插件脚手架（codial-kit build/dev，支持 bundled / attached 模式与 tsx watch 热重载）
    └── web/                      # @dustporridge/codial（Web 客户端 + 完整发布包入口）
        ├── codial.plugin.mjs     # 插件声明（mode: bundled, staticOut: dist/web）
        ├── bin/codial.js         # 全局 CLI 入口（转发内核 CLI，serve 时自动注入 --static）
        ├── vite.config.ts        # Vite 配置（/api 代理至 127.0.0.1:3780，base: './'，含 libavoid.wasm 插件）
        ├── src/
        │   ├── App.tsx           # 顶栏选择器（含日/夜主题切换）+ 2 视图导航（工程分类/模块规划）+ MCP 配置弹窗 + 状态栏
        │   ├── api/              # client.ts（纯 CodialClient 封装）& types.ts（re-export contract）
        │   ├── state/            # context.ts / provider.tsx / reducer.ts / types.ts
        │   ├── components/       # CombinedView、DomainPanel、RelationPanel、UnitDetailPanel、mcpConfig 等
        │   └── styles/index.css  # 全局样式（[data-theme="light"|"dark"] 变量体系与画布交互样式）
        └── test/                 # 25 个 Vitest 单元测试文件
```

---

## 3. 核心数据模型（IR）与工作区持久化

### 3.1 技术栈无关的正交分类体系（`core/src/kernel/ir/index.ts`）

早期版本将层与载体混在同一个枚举中，当前实现拆分为两个正交维度，并统一前后端层名：

1. **`Category`（它是什么）**：
   - `component`：有行为的实现单元，占链路层位。
   - `data`：层间流动的数据载体（PO / DO / Entity / DTO / VO / BO / Request / Response），**不占层**。
   - `support`：横切支撑单元（工具类 / 配置 / AOP / 异常处理），**不占层**。
   - `unclassified`：**未分类**（宁缺毋滥原则：扫描期、拓扑修正期、方法汇总期都无法给出结论的单元归入此类，交给 Agent 二次划分）。
2. **`Layer`（在链路的哪一格）**——前后端共用三层：
   - `entry`：入口层（后端 Controller / Router / MQ Listener / Scheduled / 前端路由表）。
   - `function`：功能层（后端 Service / UseCase / Handler / 前端页面、组件、Store）。
   - `foundation`：基础层（访问外部资源的技术实现，细分 `foundationKind` 为 `storage` | `cache` | `mq` | `remote` | `sdk`；包含后端 Mapper / Repository / RedisClient / FeignClient 以及前端请求层 `api.ts`）。
3. **判定来源 `RoleSource`（可纠正性分级与权威排序 `ROLE_SOURCE_PRIORITY`）**：
   - `human`（60）与 `agent`（50）：人工与 Agent 二次确认覆盖，**静态分类管道全步骤严格保护，绝不覆写**；
   - `fact`（40）：框架强事实（路由注解 / 存储继承契约 / 出站契约 / 隐式入口 / 直接外部 IO），不可被低优先级规则推翻；
   - `structure`（35）：无命名猜测的客观代码结构事实（进程入口、异常/纯常量/枚举、事务控制边界、纯字段+访问器数据载体、无状态工具类）；
   - `graph`（25）：依赖拓扑、强边不动点传导、同工程继承/契约传播与全局拓扑形状（高扇入零出边下沉等）；
   - `framework-hint`（15）：`@Service` / `@Component` 等容器托管弱提示，可被 `fact` / `structure` / `graph` 更强证据替换；
   - （`name: 5` / `guess: 0` 仅作兼容枚举保留，已从分类管道中移除基于类名/文件名后缀的猜层规则）。
4. **方法级分类下沉（`MethodClassification`）**：
   - 最小判定单元从类下沉到方法（`unit.methodRoles`），状态分为 `resolved` | `provisional` | `unresolved` | `conflicted`。
   - 通过 `MethodVisibility`（`public` / `protected` / `private`，Python 以 `_` 前缀识别私有）和 `helper` 区分**核心方法**与**辅助方法**。
   - 辅助方法照常参与自身分类，但**不参与类级角色汇总投票**；类级角色由核心方法按 `METHOD_ROLE_WEIGHT`（`entry: 3`、`foundation: 3`、`function: 2`、`support: 1`）加权投票并生成 `roleSummary`。

### 3.2 核心实体模型

| 实体 | 说明 | 关键字段与标识格式 |
| :--- | :--- | :--- |
| **`CodeUnit`** | 代码单元（类/接口/模块/Vue或React文件） | `id` (`<projectId>:<stack>:<fqn>`)、`role`、`kind`、`methods`（含 `calls`、`visibility`、`internal`）、`fields`（含 `modifiers`）、`deps`（含 `via` 与 `final`）、`refs`、`touches`、`resourceUse`、`methodRoles`、`roleSummary`、`implementation`、`providers`、`tables`、`extraFiles` |
| **`Entry`** | 对外暴露的功能入口 | `id` (`<projectId>:<kind>:<key>`)、`kind` (`http` / `frontend-route` / `rpc` / `mq` / `schedule` / `cli` / `websocket` / `hook` / `other`)、`path`、`method`、`ownerUnitId`、`handler`、`counterparts` |
| **`Chain`** | 纵向实现链路 | `entryId`、`layers: ChainNode[]`、`entryMethod`、`methodEdges`、`data`（层间数据体）、`satellites: Peripheral[]`、`mounts: CrossCutMount[]`（`data` 流向边与 `support` 宿主挂载）、`counterparts` |
| **`MethodEdge`** | 全局方法级调用边 | `from` / `to` (`<unitId>#<methodName>` / 带 `@arity`)、`via` (`resolved` / `inferred` / `fallback`)、`confidence` (0.9 / 0.6 / 0.3)、`evidence` |
| **`Link`** | 单元级关系网 | `kind` (`http` / `table` / `code` / `project`)、`from`、`to`、`via`、`confidence`、`tableKey`、`note` |
| **`TaxonomyIndex`** | 多维度确定性粗分类 | 6 个维度：`cluster`（主维度，工程内链路聚类候选域）、`stack`、`module`、`layer`、`package`、`unclassified` |
| **`Domain` / `DomainView`** | Agent 与人确认的业务域 | 状态流转 `proposed` → `confirmed` / `rejected`；`DomainView` 聚合前端、后端、数据库表及跨链证据 |
| **`TableSnapshot`** | 数据库物理表快照（来自 `tbls`） | `db`、`key`、`schema`、`columns`（类型/主键/非空/唯一/注释）、`relations`（外键） |
| **`Facts`** | `codial/facts.json` 顶层容器 | 当前 `FACTS_VERSION = 4`，包含 `projects`、`modules`（由 `plan.json` 投影的只读视图）、`bindings`、`units`、`implSources`、`entries`、`chains`、`methodEdges`、`tables` |

### 3.3 工作区（一等抽象）与数据持久化布局

Codial 将**工作区目录**与**代码工程目录**分离（工作区只存元数据与产物，不复制源码，通过相对路径链接多个前后端/采集工程）：

- **全局级目录**（`~/.codial/`，可通过环境变量 `CODIAL_HOME` 覆盖）：
  - `workspaces.json`：已注册工作区列表、活跃工作区 ID 与排序顺序（`workspaceRegistry.ts`）。
  - `daemon.json`：本机运行的 HTTP 内核实例注册表（`pid`、`port`、`host`、`root`、`daemon.ts`）。
- **工作区目录**（`<workspace>/codial/`，见 `store/paths.ts`）：
  - `workspace.json`：工作区名称、关联工程列表 `projects[]`、数据库元数据 `databases[]`（不含密码）、模块路径配置（`config.ts`）。
  - `facts.json`：v4 事实层快照（`factsStore.ts`）。`modules` 降级为 `plan.json` 的只读投影。旧版本 `facts.json` 读取会抛出 `StaleFactsError`（HTTP 返回 `409 STALE_FACTS`），而扫描接口使用 `readTolerant()` 抢救语义字段避免重扫死锁。
  - `overrides.json`：Agent / 人工分类裁决持久化（`overrideStore.ts`），带 `unitFingerprint` 过期检测，全量重扫自动回放且不被静态规则覆盖。
  - `chainOverrides.json`：Agent 链路与关系补丁持久化（`chainOverrideStore.ts`），记录 `proposals` 与 `patches`（`add_edge` / `mute_edge` / `set_chain_role` / `bind_counterpart`），与只读静态 `facts.json` 分离且支持按提案/补丁整批回滚。
  - `plan.json`：统一规划真相（`planStore.ts`），合并原 `domains.json` 与语义模块字段；首次读取自动迁移旧版 `domains.json` 与 `facts.modules` 语义。
  - `links.json`：独立存储全量关系边，避免 `facts.json` 过大（`linkStore.ts`）。
  - `domains.json`：旧版领域文件（读取时由 `PlanStore` 自动迁移至 `plan.json`）。
  - `connections/<id>.json`：数据库密码或自定义 DSN 独立存储，权限收紧至 `0o600`（`connection/store.ts`）。
  - `db/<id>.json`：`tbls` 导出的数据库结构快照。
  - `requirements/`：以 Markdown + YAML frontmatter 管理的工程需求与 Agent 追加分析记录（`requirementStore.ts`）。
  - `docs/Codial/`（工作区根下）：`codial project` 命令派生的只读 Markdown 视图（`MODULES.md`、`STATUS.md`、`module/*.md`）。

---

## 4. `core` 内核实现详解

### 4.1 统一门面：`Codial`（`core/src/kernel/codial.ts`）

所有接入层（HTTP、MCP、CLI、进程内调用）均通过 `createCodial(workspaceDir)` 获取 `Codial` 实例，不直接调用内部零散模块。`Codial` 提供：
- **工作区与工程生命周期**：`listRegisteredWorkspaces`、`createWorkspace`、`registerWorkspace`、`renameWorkspace`、`unregisterWorkspace`、`reorderWorkspaces`、`init`、`addProject`、`removeProject`、`listWorkspaceProjects`。
- **扫描与事实读取**：`scan`、`facts`、`links`、`linksOf`、`listUnits`、`listModules`、`listBindings`、`status`、`search`。
- **数据库快照与驱动**：`drivers`、`connectionInfo`、`testConnection`、`saveConnection`、`saveDatabase`、`removeDatabase`、`snapshotDatabase`、`databaseSnapshot`、`tables`、`tblsStatus`。
- **视图与分类**：`taxonomy`、`taxonomyGroups`、`taxonomyGroup`、`listDomains`、`domainIndex`、`domainView`、`proposeDomains`、`applyDomains`、`unitDetail`、`relations`、`graph`、`context`。
- **协作、派生与原生交互**：`updateSemantics`、`confirmModule`、`mergeModules`、`splitModule`、`assignUnit`、`listRequirements`、`createRequirement`、`updateRequirement`、`appendAnalysis`、`project`、`check`、`listDirectories`、`pickDirectory`、`pickFile`。

### 4.2 多语言扫描与两阶段流水线（`core/src/kernel/scan/`）

`StackAdapter` 接口（`adapter.ts`）定义了统一适配器契约：`scan()`、`findEntries()`、`classifySatellite?()`、`extractRefs?()`、`extractParamTypes?()`。当前内置 5 个适配器（Phase 0 正则/词法版）：

| 适配器 | 文件 | 识别与抽取范围 |
| :--- | :--- | :--- |
| **Java / Spring** | `java.ts` + `java/*`（9 个子模块） | 类/接口/方法签名与可见性、`UnitSignals`（注解/方法注解/超类/修饰符/导入列表）、`@RestController` / `@Service` / `@Mapper` / `@FeignClient` 等注解、`@GetMapping` 等路由、字段/构造/参数注入 `deps`（记录 `final` 修饰符以区分 UML 组合/聚合）、方法体 `calls` 与实参、资源使用画像、Lombok 访问器与 MyBatis-Plus `BaseMapper` 继承方法合成 |
| **MyBatis XML** | `mybatis.ts` | `needsSymbolTable: true`，读取 `*Mapper.xml` / `.mapper.xml`，结合阶段 1 Java 符号表解析 `resultType` / `resultMap` 到表名与 statement 方法 |
| **Python / FastAPI** | `python.ts` + `python/*`（4 个子模块） | `@router.get/post/...`、`APIRouter`、`UnitSignals`（方法级装饰器/基类/导入/`__main__`/事务上下文）、Pydantic `BaseModel`、SQLAlchemy `DeclarativeBase`（排除 `*ServiceBase` 等业务基类）与 `__tablename__`、`async def`、`_` 私有方法、`Depends(...)` 与 `__init__` 注入 `deps`、相对导入与导入符号裸函数调用抽取、直接/持有资源检测；`links.ts` 与 `methodEdges.ts` 支持完整 FQN 与相对导入精确匹配；`mounts.ts` 支持嵌套泛型（如 `Result<List<T>>`）与联合类型拆包挂载 |
| **Vue** | `vue.ts` + `frontend.ts` | `.vue` / `.ts`（显式排除 Next.js App Router 文件）、Vue Router 路由表、模板组件引用、出站 `api.ts` 调用（自动拼接 `baseUrl`）、TS 导出函数级调用 |
| **React / Next.js** | `react.ts` + `frontend.ts` | `.tsx` / `.jsx` 及 React 相关 `.ts`、`createBrowserRouter` / `<Route>` 路由表、Next.js App Router（`app/**/route.ts` / `page.tsx`）、出站 HTTP 请求与组件引用 |

**`scanWorkspace()`（`scan/index.ts`）完整执行流水线：**

```mermaid
flowchart TD
  S0["0. 并行扫描各工程（错误隔离，每工程最多记 20 条错误）"]
  S1a["阶段 1a: 优先扫描前端 client.ts 提取 baseUrl"]
  S1["阶段 1: 常规适配器扫描 (Java / Python / Vue / React) → 填充 SymbolTable"]
  S2["阶段 2: 依赖符号表的适配器扫描 (MyBatis XML)"]
  S3["阶段 3: adapter.findEntries() 抽取 RawEntry 合并至 CodeUnit.routes"]
  M1["合并同 ID 重复单元 + buildLinks() + mergeInterfaceImpls() + Provider 解析"]
  PC["createProfileContext() 自动激活通用 IO 与框架规则包"]
  P2["Step 2: applyStructuralClassification() 结构事实与强注解分类"]
  P3["Step 3: computeTouches() 计算类级外部资源触达画像"]
  P4["Step 4: applyRoleRefinement() 强依赖图不动点传播"]
  P5["Step 5: applyInheritanceRoles() 同工程继承与接口契约传播"]
  P6["Step 6: applyTopologyShapeRules() 高扇入工具 / 隐式入口 / 伪入口复核"]
  HM["matchHttpRoutes() 跨工程匹配 + buildEntries() 汇总全工作区入口"]
  MR["classifyMethods() + applyMethodClassification() 方法级分类与加权汇总"]
  UN["Step 7: settleUnclassified() 未决结算为 unclassified（留待 Agent 二次分类）"]
  ME["buildMethodEdges() + buildChains() + foldImplsIntoInterfaces()"]

  S0 --> S1a --> S1 --> S2 --> S3 --> M1 --> PC --> P2 --> P3 --> P4 --> P5 --> P6 --> HM --> MR --> UN --> ME
```

### 4.3 规则包、分层静态分类与聚类引擎（`core/src/kernel/taxonomy/`）

- **通用引擎 + 可开关框架规则包（`profiles/`）**：静态分类引擎（`structure.ts`、`touches.ts`、`roles.ts`、`inheritance.ts`、`topologyShape.ts`、`methodRoles.ts`、`chains.ts`）零框架硬编码，仅通过 `ProfileContext` 消费规则；`listProfiles()` 暴露全部内置规则包元信息，`detectProjectProfiles()` / `activateProfiles()` 支持按 `ProfileSelection`（`genericOnly` 关闭全部非通用框架增强，`enabled[id]` 单独开关如 `spring: false`）在 `config.profiles` 或单次 `scan({ profiles })` 中动态启用/停用规则包（见 [静态分类模块开发文档.md](./dev/静态分类模块开发文档.md)）：
  - `generic-io`（`generic: true`, `priority: 0`）：跨语言通用标准库/外部资源 IO 规则（Java / Python / Node / TS 的 JDBC、MyBatis、SQLAlchemy、Redis、Kafka/RabbitMQ、HttpClient/OkHttp/httpx/axios 等）。
  - `spring`（`priority: 10`）：`@RestController` / `@Controller` / `@Repository` / `@FeignClient` / `@Configuration` / `@Aspect` 等强事实注解，以及 `@Service` / `@Component` 容器弱提示（`framework-hint`）、`@Transactional` 事务边界和隐式入口注解（`@KafkaListener` / `@Scheduled` / `@EventListener`）。
  - `mybatis-plus`（`priority: 15`）：`@Mapper` 注解与 `BaseMapper` / `BaseMapperPlus` / `IService` 等存储契约识别。
  - `fastapi`（`priority: 10`）：FastAPI/Starlette 路由装饰器、`BaseModel`/`DeclarativeBase`、`Depends` 注入及 Celery/on_event 隐式入口与事务上下文。
  - `vue-react`（`priority: 10`）：前端 `axios` / `ofetch` / `ky` 等远端调用库与前端生态信号。
- **七步静态分类流水线**：依次执行结构与注解（`structure.ts`）、外部 IO 触达（`touches.ts`）、强依赖图不动点传播（`roles.ts`）、同工程继承传播（`inheritance.ts`）、全局拓扑形状复核（`topologyShape.ts`）、方法级分类与核心方法加权投票（`methodRoles.ts` + `helper.ts`），最终由 `unclassified.ts` 将仍无充分证据的单元结算为 `unclassified`，严格避免基于类名/文件名的猜测。
- **辅助方法识别（`helper.ts`）**：双信号判定 `core` vs `helper`——语法事实（`private` / Python `_` 前缀 + 无行为性注解，排除 `@SuppressWarnings`/`@Override` 等非行为注解）结合拓扑事实（仅被同类调用），同时强制保留入口 handler、有外部调用者的非私有方法以及接口契约方法为核心方法。
- **架构铁律检测（`architecture.ts`）**：维护跨语言 `IO_LIBRARIES` 清单与 `CORE_ZERO_IO_RULES`，检查纯计算层（如 `core/`）是否违规引入 IO 依赖。
- **粗分类与候选域聚类（`taxonomy/index.ts` & `domains.ts`）**：
  - `cluster`（主维度）：**仅在单工程内部**对链路做连通分量聚类（信号强度：共享 `function`/`foundation` 实现单元 → 共享表 → 表名前缀），绝不跨工程混合，跨工程语义由 `counterparts` 表达；附带三端覆盖率 `coverage`（frontend / backend / database）与置信度 `confidence`。
  - 其余 5 个正交证据维度：`stack`、`module`、`layer`（直接读取 `CodeUnit.role` 保证与事实层同源）、`package`、`unclassified`。

### 4.4 数据库接入与 `tbls` 集成（`core/src/kernel/connection/`）

- 支持 8 种连接驱动（`profile.ts`）：`postgres`、`mysql`、`mariadb`、`sqlserver`、`sqlite`、`clickhouse`、`redshift`、`custom`。
- 通过外部二进制 `tbls`（按 连接配置 `tblsPath` → `CODIAL_TBLS_PATH` → `<workspace>/tbls/tbls.exe` → `PATH` 顺序定位）执行 `tbls out -t json --sort`，通过环境变量 `TBLS_DSN` 传入连接串避免命令行泄漏。
- 导出快照写入 `codial/db/<id>.json` 并通过 `normalizeTables()` 剥离默认 schema 前缀以对齐代码表名；数据库快照刷新与代码扫描是**两条独立链路**，互不阻塞。

### 4.5 视图计算引擎（`core/src/kernel/views/` & `domain/`）

- **关联视图 `buildRelations`（`views/relations.ts` + `views/relations/*`）**：
  - 支持以**任意实体**为中心：`entry:<id>`（入口）、`table:<key>` / `db:<key>`（表）、`<unitId>`（代码单元）、`<unitId>#<method>`（方法中心）。
  - **方法级双向 BFS（`methodPath.ts` & `methodView.ts`）**：同时向上游追踪入口、向下游追踪持久层/表；遇到 `UserContext` 等高扇入横切工具时触发**语义屏障**（`barrier`，只进不出防止图爆炸）；点击辅助方法时自动**重定向**至最上游核心调用者链路。
  - **恒定类合并去重与类内自引用（`mergeClasses.ts`）**：同一个类在链路上出现的多个方法合并为单一类框，通过 `active`（焦点）、`onChain`（链上涉及）、普通灰显（同文件邻居）三级区分；类内方法互调收拢为结构化 `selfRefs: { from, to }[]`。
  - **数据体与支撑层单框中心**：选中数据体时仅展示自身与字段列表（剥离 getter/setter 访问器）；选中支撑层时仅展示自身与业务方法。
  - **显示控制与属性字段投影**：同时支持传统 5 档 `RelationDetail`（`chain` / `flow` / `dense` / `class` / `full`）以及自由组合的 `DetailFlags` 位掩码（`nodeKind: 'method' | 'class'`、`data`、`support`、`methodEdges`、`helper`、`fields`），通过 `?detail=method|data|-support|...` 双向无损编解码；`views/relations/common.ts` 通过 `unitFieldsOf` 在保持数据体 `unit.fields` 的同时，为非数据体单元自动从类成员依赖 `unit.deps`（持有/字段注入/构造注入）投影属性字段。
  - **UML 六类标准关系推导（`deriveUmlEdges`）**：当处于类级形态时，基于 `refs`（继承/实现）、`implementation`（实现类 → 接口）与 `deps`（`via === '持有'` 且 `final` → `composition` 组合；非 `final` → `aggregation` 聚合；注入/参数 → `code` 依赖）输出 `extends` / `implements` / `composition` / `aggregation` / `association` / `code` 六类标准边及 `table` / `http` 边。
- **单元详情 `buildUnitDetail`（`unitDetail.ts`）**：汇总上下游 `Link`、引用解析、关联表及 **PO 字段 ↔ 数据库列自动对照**（`exact` / `normalized` / `suffix` / `loose` 四级匹配，标出 `codeOnly`、`dbOnly` 与 `typeMismatch`）。
- **其余视图**：`buildContext`（Agent 冷启动单模块上下文包）、`buildGraph`（模块依赖矩阵）、`runDriftRules`（`table.orphan`、`table.duplicate.primary`、`table.unclaimed`、`module.no.summary`、`module.no.paths`、`project.missing` 漂移规则）、`buildDomainView`（领域前后端+表三合一）、`renderViews`（Markdown 文档派生）。

---

## 5. `expose` 多方式接入层（`core/src/expose/`）

| 暴露方式 | 入口文件 | 核心机制与能力 |
| :--- | :--- | :--- |
| **① 进程内库** | `core/src/index.ts` | 导出 `createCodial`、`Codial`、全部 IR 类型及底层算法函数；构建为 `dist/index.js` (ESM) 与 `dist/index.cjs` (CJS)，通过构建期 `moduleDirPlugin` 分别注入 `import.meta.url` 与 `__dirname` 实现无警告双格式兼容。 |
| **② HTTP Server & Client SDK** | `core/src/expose/http/index.ts`<br>`client.ts`、`contract.ts`、`daemon.ts` | 提供 `/api/*` 完整 REST 接口（健康检查、多工作区管理与排序、工程增删与 `~`/工作区根路径 `.` 支持、规则包查询与配置 `GET/POST /api/profiles`、扫描及 `profiles` 透传、units/entries/chains/links/tables/taxonomy/domains/relations/unitDetail/context/drift/search、数据库连接测试与快照、目录浏览与原生目录/文件选择器）；静态文件托管支持 `.wasm`（`application/wasm`）等 MIME 类型；无活跃工作区时内容接口返回安全空壳，facts 过期返回 `409 STALE_FACTS`。`CodialClient` 纯 `fetch` 零 Node 依赖，提供 `profiles()` / `saveProfiles()` 等方法，支持按请求覆盖 `timeout`（原生选择框放宽至 `190_000` ms）并内置 `firstHealthy` / `discover` 实例探活。 |
| **③ MCP Server** | `core/src/expose/mcp/index.ts` | 基于 `@modelcontextprotocol/sdk` + `zod` 的 stdio 服务，共注册 **32 个工具**：覆盖上下文与事实读取（`codial_context`、`codial_status`、`codial_modules`、`codial_units`、`codial_unit_source`、`codial_search`、`codial_facts`、`codial_graph`、`codial_drift`、`codial_tables`、`codial_requirements`）、分类队列与单元/链路 Overlay（`codial_taxonomy`、`codial_group`、`codial_entries`、`codial_chains`、`codial_links`、`codial_classify_queue`、`codial_classify_explain`、`codial_classify_units`、`codial_classify_revert`、`codial_overlay_diff`、`codial_chain_propose`、`codial_chain_apply`、`codial_chain_revert`）、领域与模块规划（`codial_domains`、`codial_domain_view`、`codial_propose_domains`、`codial_apply_domains`、`codial_plan_get`、`codial_plan_propose`、`codial_plan_apply`）及重扫（`codial_scan`）。 |
| **④ CLI** | `core/src/expose/cli/index.ts`<br>`serve.ts` | 提供 `codial` 命令：工作区管理（`workspace list/add/create/remove/use`）、工程管理（`init`/`add-project`/`remove-project`）、分析（`scan`/`graph`/`context`/`project`/`check`/`status`/`search`）与服务启动（`serve`/`dev`/`mcp`），支持 `--port`、`--static`、`--no-static`、`--allow-root`。 |

---

## 6. `plugin` 客户端实现与扩展机制（当前实现：`plugin/web/`）

### 6.1 `plugin/web` 架构与状态管理

`plugin/web` 是目前仓库中完整实现的客户端与唯一 npm 发布包入口（`@dustporridge/codial`）：
- **通信与类型绑定**：`src/api/client.ts` 实例化 `new CodialClient({ url: '' })`（开发环境通过 Vite proxy 将 `/api` 转发到 `127.0.0.1:3780`；生产环境由内核静态托管同源访问），`src/api/types.ts` 直接从 `@dustporridge/codial-core/http/contract` re-export 类型。
- **全局状态流**：`src/state/provider.tsx` + `reducer.ts` 统一维护工作区列表、当前工作区、工程、数据库、快照、单元、入口、链路、关系边、表结构、粗分类、领域与 UI 折叠/视图状态，通过 `refresh()` 并发拉齐全部事实数据。

### 6.2 界面视图与核心可视化实现

顶栏（`App.tsx`）集成工作区选择器（`WorkspacePicker`，支持新建、切换、移除及 HTML5 拖拽重排）、工程/数据库资源下拉管理（`ResourcePicker` + `ConnectionModal`）、日/夜主题切换（`data-theme` 持久化至 `localStorage('codial-theme')`，默认日间模式）、可关闭错误条（`.error-bar`）、规则包开关弹层（`规则包 ▾`，支持一键切换「仅基础通用」或单独开关 `spring` / `mybatis-plus` / `fastapi` / `vue-react` 并应用重扫）、工作区专属 MCP 配置弹层（`MCP ▾` + `mcpConfig.ts`，支持 `npx` / `npx.cmd` / `codial` 三种启动模式及一键复制 JSON）及全量重扫按钮。其中添加工程 `+` 直接调用系统原生目录选择框（`picker.ts` 支持 Windows 下 UTF-8 编码、按钮屏幕锚点 `PickAnchor` 就近定位、任务栏显示、置顶焦点激活与 `WinSta0\Default` 桌面会话预检）；当后端处于隔离桌面（如 `WinSta0\exebox-*`）或无头环境无法弹窗时快速报错，并在 `+` 下方自动展开单行路径输入兜底。主体精简为 2 个主视图：**工程分类**（`CombinedView`）与**模块规划**（`DomainPanel`）：

1. **工程分类（`CombinedView` = 左树 + 右关系画布 + 详情抽屉）**：
   - **左侧工程树（`projectTree.ts`）**：按工程组织为 6 个顺序固定的目录——**入口**（按承载文件分组）、**功能**（按包路径分组）、**基础设施**（按包路径分组）、**支撑层**（按包路径分组）、**待二次分类**（`unclassified`）、**数据体**（按归属者分组并关联数据库表）。支持方法级节点展示、辅助方法样式区分与显隐控制，以及画布双击反向展开高亮滚动定位（`revealInTree`）。
   - **右侧关系面板与画布（`RelationPanel.tsx` + `canvasDisplay.ts` + `RelationCanvas.tsx` + `libavoidRouting.ts` + `edgeRouting.ts`）**：
     - 头部支持「画布 / 分组」视图切换；工具栏保留缩放重置、布局方向（横向 / 纵向）及精简后的「**显示**」矩阵弹层（移除原「密度」与「形态」分段开关，偏好持久化至 `localStorage('codial-canvas-display')`）：针对**入口层 / 功能层 / 基础层 / 支撑层 / 数据体**五种分类，主干三层默认保留节点，支撑层与数据体可直接不显示（单框中心节点豁免）；五类均可独立控制卡片内的**属性字段 / 方法列表 / 辅助方法**显隐，并提供「标准链路 / 仅类结构 / 全部展开」快捷预设。
     - **主题、节点与连线视觉体系**：日间模式采用白卡基调 + 左侧层色边框（夜间采用深色护眼卡），节点单击按自身所属层色整卡高亮；连线与 SVG 箭头颜色（`TONED_UML_MARKERS` + CSS 变量）以**主动依赖方所在层**为主体（`data`/`table` 被动端自动取主动代码端），并与线型（UML 实线、`code` 短虚线、`data` 点划线、`mount` 圆点线）严格正交。
     - **交互与联动高亮**：支持以鼠标光标为锚点的滚轮缩放与画布拖拽平移；支持 12px 透明命中热区的连线悬浮加粗发光置顶，单击连线同时高亮两端关联节点并淡化非关联元素；类框内区分中心方法（实心高亮）、链上涉及方法（次级高亮）、普通邻居（灰显）与辅助方法（淡显斜体），并通过 SVG 在框内绘制结构化类内自引用折返箭头（`selfRefs`）。
     - **节点合并与正交避障布线（`libavoidRouting.ts` + `edgeRouting.ts`）**：`layoutCanvas` 将同节点↔同数据体/同支撑节点的冗余或往返挂载收敛为单边并合并方法标签；连线路由异步调用 `@mr_mint/elkjs-libavoid`（`libavoid` WASM）实现避障与中间平行线段分离，配合端口按对端坐标发散与 `rowTops` 方法行对齐、`spreadEdgeLabels` 标签防碰撞，并保留 `edgeRouting.ts` 作为首帧/异常同步降级兜底；`vite.config.ts` 内置 `libavoidWasmPlugin` 在 dev/prod 下暴露 `libavoid.wasm`。
   - **单元详情抽屉（`UnitDetailPanel.tsx`）**：点击详情时滑出只读面板，展示方法签名、字段表、上下游引用及 PO↔数据库列对照结果。
2. **模块规划（`DomainPanel.tsx`）**：管理已确认业务域与待应用提案，并展示三栏（前端 / 后端 / 数据库）及跨链证据（原有工作区画布、关系边、模块面板与漂移面板已收拢或转由模块规划与详情抽屉承载）。

### 6.3 面向多客户端插件的适配方式

尽管当前仓库 `plugin/` 下仅落地了 `plugin/web/`，但整个工程的边界已为多客户端预留了明确接入路径：
- **IDE / 桌面端插件（VSCode / Cursor / Electron）**：直接依赖 `@dustporridge/codial-core/http/client` 与 `@dustporridge/codial-core/http/contract`，连接 `codial serve --no-static` 暴露的 `127.0.0.1:3780`（或通过 `daemon.json` 发现端口）；打包时可参照 `plugin/web/build.mjs` 将 `core/dist` 内联进插件发布物。
- **AI Agent 客户端（Cursor / Claude Code / Antigravity 等）**：通过 `codial mcp --root <workspace>`（或 Web 顶栏 `MCP ▾` 一键复制配置）以 stdio 方式接入 32 个自描述 MCP 工具，利用 `codial_classify_queue`、`codial_unit_source`、`codial_classify_units`、`codial_chain_propose/apply/revert` 与 `codial_plan_propose/apply` 完成静态分类纠偏、链路补全与模块规划闭环。

---

## 7. 构建、开发与测试验证体系

### 7.1 构建与开发工作流

- **开发环境启动（`plugin/web/dev.mjs`）**：`npm run dev` 在 `plugin/web` 下同时启动 3 个子进程：
  1. 先构建 `core/dist/`；
  2. 用 `tsx` 直接运行 `core/src/expose/cli/index.ts serve --no-static`（端口 `3780`，改内核源码即时生效）；
  3. 启动 `core/build.mjs --watch`（监听契约与 SDK 变化重建 `core/dist` 触发前端 HMR）及 `vite`（端口 `5199`，代理 `/api` 到 `3780`）。
- **生产打包（`plugin/web/build.mjs` & `core/build.mjs`）**：`npm run build:prod` 清理旧 sourcemap，打包压缩 `core/dist/`、`plugin/web/dist/web/` 并组合成单包产物，通过 `bin/codial.js` 自动注入 `--static dist/web`。

### 7.2 测试与质量守卫资产

仓库包含 **82 个 Vitest 单元测试文件**与多个独立校验脚本：

- **`core/test/`（57 个测试文件）**：
  - 协议与架构守卫：`ir-types.test.ts`（`SameKeys` 类型契约检查）、`contract.test.ts`、`expose.test.ts`、`client.test.ts`、`daemon.test.ts`、`stale-facts-deadlock.test.ts`、`picker.test.ts`。
  - 扫描与分类引擎：`scan.test.ts`、`java-scan.test.ts`、`java-deps-v32.test.ts`、`link.test.ts`、`taxonomy.test.ts`、`taxonomy-hard-rules-v27.test.ts`、`classification-v2-architecture.test.ts`、`framework-rule-wiring.test.ts`、`profile-toggle.test.ts`、`spring-layering.test.ts`、`spring-impl-chain.test.ts`、`core-helper-methods.test.ts`、`data-purity.test.ts`、`direction-purity.test.ts`、`dependency-injection.test.ts`。
  - 链路、关系视图与数据库：`method-chain.test.ts`、`method-center.test.ts`、`method-scope.test.ts`、`method-scope-e2e.test.ts`、`intra-class-calls.test.ts`、`nested-calls.test.ts`、`relations.test.ts`、`granularity.test.ts`、`detail-flags.test.ts`、`merge-classes-v30.test.ts`、`duplicate-method-name-v31.test.ts`、`entry-merge.test.ts`、`entry-node-dedup.test.ts`、`entry-node-unify-v27.test.ts`、`semantic-barrier.test.ts`、`service-foundation-regression.test.ts`、`uml-relations-v32.test.ts`、`unitDetail.test.ts`、`tbls-tables.test.ts`、`connection.test.ts`、`cluster.test.ts`、`core.test.ts`、`add-project.test.ts`、`workspace-create.test.ts`、`workspace-delete.test.ts`、`chain-overlay.test.ts`。
- **`plugin/web/test/`（25 个测试文件）**：
  - 工程树分组与交互：`tree-shape.test.ts`、`entry-grouping.test.ts`、`function-layer-grouping.test.ts`、`support-layer-grouping.test.ts`、`data-body-grouping.test.ts`、`data-body-accessors.test.ts`、`unclassified-grouping.test.ts`、`helper-methods-tree.test.ts`、`method-selection.test.ts`、`reducer.test.ts`、`resource-picker.test.ts`、`mcp-config.test.ts`。
  - 画布布局、边路由与交互：`canvas-v29-layout.test.ts`、`canvas-v35-grid-layout.test.ts`、`canvas-trunk-mounts.test.ts`、`canvas-display.test.ts`、`canvas-selfref-arrows-v31.test.ts`、`methods-selfref-target-v31.test.ts`、`duplicate-method-name-v31.test.ts`、`edge-routing-v32.test.ts`、`edge-arrow-approach-v33.test.ts`、`edge-routing-v34.test.ts`、`edge-routing-v35-entry-lane.test.ts`、`libavoid-routing.test.ts`、`debug2.test.ts`。

---

## 8. 当前实现边界与现状说明

1. **静态扫描器处于正则/词法阶段（Phase 0）**：Java/Python/Vue/React 适配器目前基于正则表达式与词法剥离实现，尚未切换为 tree-sitter 或语言原生 AST；动态派发、反射或复杂泛型链会按设计降级为 `inferred` / `fallback` 或落入 `unclassified` 交由 Agent 处理。
2. **客户端落地范围**：仓库内目前仅实现 `plugin/web/` 客户端；文档与注释中提到的 Cursor/VSCode 插件（如 `codial-cursor`）及 Electron 宿主属于通过 HTTP 契约对接的独立客户端形态，源码不在本仓库内。
3. **画布布局与路由依赖现状**：节点布局继续由 `RelationCanvas.tsx` 中的 `layoutCanvas()`（六区主干+挂载网格）承担；连线路由已通过 `libavoidRouting.ts` 正式接入 `@mr_mint/elkjs-libavoid`（`libavoid` WASM）并保留 `edgeRouting.ts` 作为同步降级兜底；`plugin/web/package.json` 中同时声明的 `elkjs` 依赖用于后续自动排版扩展预留，当前尚未启用。
4. **早期模块编码细节**：`core/src/kernel/views/render.ts` 与 `core/src/kernel/views/check.ts` 内部部分早期字符串/注释存在字符编码占位符（`?`）残留。
