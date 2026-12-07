# 发布指南

本仓库**只发布一个 npm 包**：`@dustporridge/codial`。

| 包名 | 说明 | 内容 |
| --- | --- | --- |
| `@dustporridge/codial` | Codial 完整产品（内核 + Web 客户端） | `bin/codial.js`、`dist/core/`、`dist/http/`、`dist/web/` |

## 为什么只有一个包

每个客户端产物**自带一份内核副本**（打包时把 `core/dist` 内联进去）：

```
core/dist/       →  dist/core/     内核（进程内库 / HTTP 服务端 / CLI / MCP）
core/dist/http/  →  dist/http/     browser 产物（客户端 SDK + 协议契约）
vite 产物         →  dist/web/      Web 界面
```

于是：

- 用户装**一个**包就能跑，不需要额外装内核
- 客户端与内核**版本天然一致**（同一份产物，不会错配）
- 内核**不需要**单独发 npm —— 也就不存在「先发 core 还是先发 web」的顺序问题
- 别的客户端（Codex 插件等）可以按同样的方式各发一个包，彼此独立

## 前置条件

1. npm 账号已登录：`npm whoami` 应输出 `dustporridge`。
2. 账号已启用 2FA。当前配置为 **auth-and-writes**，意味着 `npm publish` 会要求输入一次性验证码（OTP）。
3. `@dustporridge` scope 权限可用。

## 发布

**在 `plugin/web/` 下执行**（它是打包入口）：

```bash
cd plugin/web
npm run build:prod     # core 构建 → vite 构建 → 组合产物
npm publish
```

`npm publish` 会自动触发 `prepack`（= `npm run build --prod`），所以直接 `npm publish` 也可以。

每条命令都会提示输入 2FA 验证码（来自 npm 账号设置页或验证器 App）。

### 不想交互输入 OTP

如果 CI 或脚本里发布，用 granular access token 替代：

```bash
npm publish --otp=123456
```

token 需在 npm 设置页创建时勾选 "Bypass 2FA"。

## 发布前检查

```bash
cd plugin/web

# 确认打包内容正确（不真正发布）
npm pack --dry-run

# 确认产物结构
#   dist/core/…   内核
#   dist/http/…   客户端 SDK + 契约
#   dist/web/…    Web 界面
#   bin/codial.js 命令行入口
npm run build && ls -R dist | head -40

# 确认版本号与已发布版本不冲突
npm view @dustporridge/codial versions
```

## 发布后验证

**在干净目录里装一个真实用户的环境**：

```bash
mkdir _verify && cd _verify
npm init -y
npm install @dustporridge/codial

# 起服务（bin 会自动注入 --static 指向内置的 Web 产物）
npx codial serve --port 3780
```

然后验证三个地址都返回 200：

```bash
curl -I http://127.0.0.1:3780/api/health   # 内核 API
curl -I http://127.0.0.1:3780/              # Web 界面
```

> 注意：`@dustporridge/codial` 的 `dependencies` 只有 `fast-glob` / `zod` / `@modelcontextprotocol/sdk`，
> **没有**内核包 —— 内核已经内联进产物了。装完只有一个包，这是预期行为。

## 迭代发布

版本号在 `plugin/web/package.json` 里，需手动改成新的 semver（如 `0.1.1`）。

由于内核是内联的，改了 `core/` 里的代码也要**重新发布这个包**才会生效 —— 这就是「内核改动要重新发所有客户端产物」的代价。
