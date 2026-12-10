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

## 2. 现有能力与演进缺口

当前工程已打通**单元/方法级分类覆写**的读写闭环，但**链路与关系增强层**及源码按需上下文读取尚待补齐：

| 环节 | 当前状态（已落地） | 下一步缺口（待建设） |
| :--- | :--- | :--- |
| **分类队列与可解释性** | [mcp/index.ts](file:///d:/codes/tblsharness/codial/core/src/expose/mcp/index.ts) 已提供 `codial_classify_queue`（未分类/低置信/方法冲突/覆写过期队列）与 `codial_classify_explain`（判定轨迹） | 缺少按需读取指定单元/方法源码片段的 `codial_unit_source`，Agent 判断多态、MQ、动态路由时仍需自行翻文件 |
| **独立覆写持久化** | [overrideStore.ts](file:///d:/codes/tblsharness/codial/core/src/kernel/store/overrideStore.ts) 已实现 `codial/overrides.json` 独立持久化，重扫自动回放不丢失 | 仅覆盖“节点/方法角色”，**缺少独立的“链路与关系补丁层”**（`chainOverrides.json`），无法持久化隐式补边或噪音边屏蔽 |
| **MCP 写回与撤销** | 已注册 `codial_classify_units`（支持 `unitId` + 可选 `method` 级角色写入）与 `codial_classify_revert`（按目标撤销） | 缺少面向边与链路的 `codial_chain_propose` / `codial_chain_apply` / `codial_chain_revert` 及差异对比 `codial_overlay_diff` |

---

## 3. 详细技术方案

### 3.1 唯一静态真相源与可撤销分层模型

为保证**随时可撤销**且**唯一真相源不偏移**，静态扫描事实与 Agent 增强数据必须严格分离：

```text
Layer 0（唯一静态真相源）: codial/facts.json
  └─ 只由 scan() 写入：源码真实存在的类、方法、字段与静态调用边，Agent 禁止直接篡改。

Layer 1（单元/方法分类覆写）: codial/overrides.json  [已落地]
  └─ 记录 unitId / method 级的角色修正、置信度、reason、evidence 与源码指纹。

Layer 2（链路与关系增强补丁）: codial/chainOverrides.json  [待建设]
  └─ 记录 Agent/人工补充的隐式调用边、降级/屏蔽的噪音边、主链/旁挂界定与 patchId/batchId。

最终呈现 = Layer 0 ⊕ Layer 1 ⊕ Layer 2（Web 画布支持在“纯静态基准”与“Agent 增强”之间切换对比）
```

### 3.2 Agent 强化颗粒度与操作边界

明确“**修正语义与关系，不伪造源码结构**”的原则：

| 颗粒度 | 允许 Agent 做什么（写入独立增强层） | 不允许做什么（守住静态真相边界） |
| :--- | :--- | :--- |
| **类内方法 / 字段** | 修正方法级角色（如静态 `conflicted` / `helper` 修正为 `entry` / `function` / `foundation`），补充业务摘要与语义标签 | **禁止凭空增删或重命名方法/字段**（设计态重构建议归入任务/提案，不覆盖当前代码事实） |
| **类间关系（Edge）** | • **隐式补边（Add Edge）**：接口多态绑定（`Service` → `Impl`）、Spring Event/MQ 异步链路、策略路由分发、动态 URL 匹配<br>• **噪音降级（Mute Edge）**：公共工具类或拦截器造成的无关扩散边标记为 `noise/weak`，不参与主链展开<br>• **边语义标注**：同步调用 / 异步消息 / 跨服务 RPC | 不删除 `facts.json` 中的静态引用事实，只通过增强层标记屏蔽/降级，确保随时可撤销恢复 |
| **链路级（Chain）** | 补全中间节点后重连断链；界定链路核心主干 vs 旁挂支撑（satellites）；绑定前后端 `counterparts` 与链路职责说明 | — |

### 3.3 `scanWorkspace()` 流水线合并点

```mermaid
flowchart LR
  Scan["1. 各语言适配器扫描"] --> Refine["2. refineRoles 依赖拓扑修正"]
  Refine --> MethodCls["3. applyMethodClassification 方法投票"]
  MethodCls --> Uncls["4. settleUnclassified 结算未分类"]
  Uncls --> ApplyOverride["5. ★ 合并 overrides.json\n(human > 未漂移 agent > 静态强事实)"]
  ApplyOverride --> Chains["6. buildChains + 合并 chainOverrides.json\n(补边/降噪后重建完整调用链)"]
```

- **必须在 `buildChains()` 之前合并分类覆写，并在链路构建阶段应用关系补丁**：一旦中间单元从 `unclassified` 修正为 `function`/`foundation` 并补上隐式边，即可立即接通 `entry → function → foundation` 主链路，同时压制无关扩散边；
- **防误覆盖与漂移检测**：重扫后若目标源码签名或哈希变化，在 [check.ts](file:///d:/codes/tblsharness/codial/core/src/kernel/views/check.ts) 的 `runDriftRules()` 中告警提示复核，且 `human` 显式锁定优先级始终最高。

### 3.4 MCP / HTTP 能力闭环（现状与新增规划）

1. **分类增强（已落地）**：
   - `codial_classify_queue` / `codial_classify_explain`：获取待精分类队列与静态+覆写判定轨迹；
   - `codial_classify_units` / `codial_classify_revert`：批量写入或撤销单元/方法级角色裁决。
2. **源码上下文与链路增强（下一步新增）**：
   - `codial_unit_source`（读）：按需返回指定单元或方法的源码片段与上下游调用摘要；
   - `codial_chain_propose` / `codial_chain_apply` / `codial_chain_revert`（写）：以「草稿提案 → 确认生效 → 按 `patchId`/`batchId` 撤销」方式管理隐式补边、噪音边屏蔽与主次节点界定；
   - `codial_overlay_diff`（读）：输出当前 Agent 增强层与纯静态基准之间的差异清单，供人工 Review 与一键回滚。
3. **Web 端微调与证据查看**：
   - 在详情抽屉中对比展示静态推断理由 vs Agent 裁决理由，支持一键确认或纠偏锁定为 `'human'`，并支持画布切换“纯静态 / 增强后”视图。
