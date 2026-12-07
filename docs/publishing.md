# 发布指南

本仓库包含 4 个发布到 npm 的包，全部位于 `@dustporridge` scope 下。

| 包名 | 说明 | 依赖 |
| --- | --- | --- |
| `@dustporridge/codial-sdk` | 协议契约 + fetch 客户端（唯一真相源） | 无 |
| `@dustporridge/codial-core` | 内核 + CLI（bin: `codial`） | `codial-sdk` |
| `@dustporridge/codial-launcher` | 启动器（bin: `codial-launch`） | `codial-core` |
| `@dustporridge/codial-plugin-web` | Web 查看端 | `codial-sdk` |

## 前置条件

1. npm 账号已登录：`npm whoami` 应输出 `dustporridge`。
2. 账号已启用 2FA。当前配置为 **auth-and-writes**，意味着 `npm publish` 会要求输入一次性验证码（OTP）。
3. `@dustporridge` scope 权限可用。

## 发布顺序

依赖是单向的，必须按 **sdk → core → launcher → plugin/web** 的顺序发布，否则依赖方的安装会失败。

先构建：

```bash
npm install
npm run build
```

然后逐个发布：

```bash
npm publish -w @dustporridge/codial-sdk
npm publish -w @dustporridge/codial-core
npm publish -w @dustporridge/codial-launcher
npm publish -w @dustporridge/codial-plugin-web
```

每条命令都会提示输入 2FA 验证码（来自 npm 账号设置页或验证器 App）。

### 不想交互输入 OTP

如果 CI 或脚本里发布，用 granular access token 替代：

```bash
npm publish -w @dustporridge/codial-sdk --otp=123456
```

token 需在 npm 设置页创建时勾选 "Bypass 2FA"。

## 发布前检查

```bash
# 确认打包内容正确（不真正发布）
npm pack --dry-run -w @dustporridge/codial-sdk

# 确认版本号与已发布版本不冲突
npm view @dustporridge/codial-sdk versions
```

## 发布后验证

```bash
# 在一个干净目录里安装并使用
mkdir _verify && cd _verify
npm init -y
npm install @dustporridge/codial-launcher @dustporridge/codial-plugin-web
npx codial-launch web
```

## 迭代发布

版本号在各包的 `package.json` 里，需手动同步：

- `sdk/package.json`
- `core/package.json`
- `launcher/package.json`
- `plugin/web/package.json`

发布新版本时把版本号改成新的 semver（如 `0.1.1`），并检查依赖方依赖范围是否覆盖
（例如 `core` 依赖 `codial-sdk: ^0.1.0`，sdk 发 `0.2.0` 时 core 也要更新）。
