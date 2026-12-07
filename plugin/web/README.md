# @dustporridge/codial-plugin-web

**Codial Web 查看端** —— 在浏览器里查看工程现状：事实、调用链、关联关系、分类。

这是一个 **Codial 插件**：它在 `package.json` 里声明自己怎么被启动器拉起，内核负责托管它的构建产物。

## 安装

一般不用单独装 —— 启动器会自己发现它：

```bash
npm install -g @dustporridge/codial-launcher
codial start web
```

也可以作为库/依赖引入。

## 开发

```bash
npm install
npm run dev        # Vite dev server（默认 5199），/api 代理到 127.0.0.1:3780
npm run build      # 构建到 dist/（内核托管的就是它）
```

开发模式下内核只提供 `/api`，前端走 Vite 的 dev server（带热更新）：

```bash
codial start web --dev
```

## 它依赖什么

只有 [`@dustporridge/codial-sdk`](../sdk) —— **不依赖内核**。

- SDK 是纯 `fetch`、零 Node 依赖的客户端
- 协议契约（类型真相源）也在 SDK 里
- 所以这个包很小，装它不会拖进内核那套依赖树

## License

MIT
