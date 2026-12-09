# 02 · Agent 二次强化分类方案

> 本文档对应 Codial 分类架构中的 **第 3 层（Agent 强化分类）**：由 AI Agent 读取第 1～2 层静态扫描与分类结果（尤其是 `unclassified` 与低置信/冲突单元），在工程全局语义下完成高精度二次分类，并持久化沉淀以抵抗重复扫描覆盖。

---

## 1. 定位与核心要求

第 1～2 层静态规则受限于局部正则、跨文件多态或开发者不规范命名，必然存在两类遗留问题：
1. **判不出（`unclassified`）**：无框架注解、命名不规范或缺乏显式强边线索的类与函数；
2. **低置信或冲突（`provisional` / `conflicted` / 弱规则推断）**：例如贴了 `@Service` 但内部只封装 Redis，或者混合职责类投票平票。

第 3 层的设计目标是：
- **准确率高、无明显常识性错误**：Agent 结合类代码结构、上下游调用链上下文给出高可信裁决；
- **可审计、可追溯**：每次裁决记录 `rationale`（原因）与 `evidence`（证据）；
- **可持久化、不因重扫丢失**：独立于 `facts.json` 存储，重扫源码后自动合并且能识别源码变更漂移；
- **能修复调用链路**：二次分类必须生效在**链路与候选域生成之前**，把静态期因为没定层而断开的调用链重新接通。

---

## 2. 现有能力与关键断层

当前工程已为第 3 层预留了“未分类出口”，但**写回与重用闭环尚未打通**：

| 环节 | 当前状态 | 存在缺口 |
| :--- | :--- | :--- |
| **未分类归集** | [unclassified.ts](file:///d:/codes/tblsharness/codial/core/src/kernel/taxonomy/unclassified.ts) 已将无结论单元统一结算为 `unclassified`，左侧工程树单独展示「待二次分类」目录 | 缺少专门面向 Agent 的未分类上下文打包工具（含上下游边与冲突方法摘要） |
| **持久化覆盖** | [factsStore.ts](file:///d:/codes/tblsharness/codial/core/src/kernel/store/factsStore.ts) 仅对 `ModuleFact` 的 `SEMANTIC_FIELDS` 做重扫保留 | **`CodeUnit.role`、`methodRoles`、`roleSummary` 在 `scan()` 时会被全量覆盖**；[codial.ts](file:///d:/codes/tblsharness/codial/core/src/kernel/codial.ts#L1021-L1036) 的 `assignUnit()` 只改 `moduleId`，不改 `role` |
| **MCP 写回通道** | [mcp/index.ts](file:///d:/codes/tblsharness/codial/core/src/expose/mcp/index.ts) 注册的 20 个工具中可写接口仅有领域提案/应用与重扫 | **缺少 Agent 修正单元/方法角色的工具**，导致 Agent 看完 `unclassified` 后无法写回系统 |

---

## 3. 详细技术方案

### 3.1 新增独立分类覆盖存储：`codial/classifications.json`

在工作区 `<workspace>/codial/` 下增加与 `facts.json` 平级的持久化文件，专用于存储 Agent 与人工确认的角色覆盖：

```text
RoleOverrideEntry:
  - targetType: 'unit' | 'method'
  - targetId:   '<unitId>' | '<unitId>#<methodName>'
  - role:       Role                  // roleSource = 'agent' | 'human'
  - confirmedBy: 'agent' | 'human'
  - confidence:  number               // 0 ~ 1
  - rationale:   string               // 分类理由（为什么分到该层/分类）
  - evidence:    string[]             // 关键源码行/调用链路证据
  - sourceHash:  string               // 裁决时目标源码/签名摘要，用于漂移探测
  - updatedAt:   string
```

### 3.2 `scanWorkspace()` 流水线合并点

```mermaid
flowchart LR
  Scan["1. 各语言适配器扫描"] --> Refine["2. refineRoles 依赖拓扑修正"]
  Refine --> MethodCls["3. applyMethodClassification 方法投票"]
  MethodCls --> Uncls["4. settleUnclassified 结算未分类"]
  Uncls --> ApplyOverride["5. ★ 合并 classifications.json\n(human > 未漂移 agent > 静态强事实)"]
  ApplyOverride --> Chains["6. buildChains + buildCandidateDomains\n(补全层位后自动接通原断链)"]
```

- **必须在 `buildChains()` 与 `buildCandidateDomains()` 之前合并**：一旦某个中间单元从 `unclassified` 被 Agent 修正为 `function` 或 `foundation`，`buildChains()` 就能立刻将其串入 `entry → function → foundation` 完整调用链；
- **防误覆盖与漂移检测**：若重扫后发现目标单元方法签名或代码体 `sourceHash` 发生实质变化，在 [check.ts](file:///d:/codes/tblsharness/codial/core/src/kernel/views/check.ts) 的 `runDriftRules()` 中报出 `classification.drifted`，提醒 Agent 或开发者复核（`human` 显式锁定优先级始终最高）。

### 3.3 新增 MCP / HTTP 工具与防错校验

1. **`codial_unclassified`（读）**：
   - 查询当前工作区所有 `unclassified` 单元，同时可筛选出 `methodRoles` 存在 `conflicted` / `provisional` 或仅由弱命名推断的存疑单元；
   - 自动附带每个单元的上下游强调用边（谁调它 / 它调谁）、访问表名与核心方法签名，减少 Agent 盲翻全量文件。
2. **`codial_classify_units`（写）**：
   - 支持批量传入单元或方法级角色修正（及对应的 `rationale` / `evidence`），可选写入提案草稿或直接应用并触发轻量重算（`buildChains` + `buildCandidateDomains`）；
   - **内置防明显错误护栏（Invariant Checks）**：
     - 单元上存在入站业务 `Route` 时，禁止被误标为 `data`；
     - 纯数据字段载体（无方法或仅访问器）禁止被误标为 `entry`；
     - `category === 'component'` 时必须同时给出合法 `layer`（`entry | function | foundation`）。
3. **Web 端微调与证据查看**：
   - 在左侧工程树「待二次分类」或详情抽屉 `UnitDetailPanel` 中展示静态推断理由 vs Agent 二次裁决理由，支持开发者一键确认或手动纠偏锁定为 `'human'`。
