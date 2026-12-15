# 贡献指南

感谢你愿意改进 qzshot。提交改动前，请先阅读以下约定。

## 开发环境

- Windows 10 / 11
- Node.js **>= 24**（单元测试使用 `--test-isolation=none`，需要 Node 24 的行为）
- 本机已安装 Google Chrome（运行真实采集时需要）
- 依赖安装：`npm install`

## 常用命令

```bash
npm test                 # 单元测试（81 项）
node test/ui-smoke.js    # 前端静态/契约冒烟（48 项）
npm run dist             # 构建 Windows 绿色包到 dist/qzshot/
node src/cli.js --help   # CLI 帮助
```

## 代码约定

- 源码为 CommonJS（`require` / `module.exports`），不使用 TypeScript 构建步骤。
- 纯函数（解析、导出、路径规整）优先写成可单测模块，测试放在 `test/unit/`。
- 单元测试中**禁止**启动真实 Chrome、`child_process`、子进程或访问真实 QZone；请使用临时目录与合成夹具。
- 不要提交 `运行数据/`、`QQ空间存档/`、`dist/`、`node_modules/`、`config/local.json`、Cookie、日志或真实账号标识。
- 涉及界面或 CLI 行为变化时，同步更新 `README.md` 与 `使用教程.md`，并在 `CHANGELOG.md` 记录。
- 保持 Web 服务只监听 `127.0.0.1`，不要移除 API 令牌校验或媒体路径限制。

## 提交流程

1. 从 `main` 创建分支。
2. 完成改动与测试，运行上面的三条验证命令。
3. 提交前确认 `git status` 不包含个人运行数据。
4. 提交 Pull Request，说明变更内容、测试结果与受影响页面。

## 发布流程（维护者）

- 更新 `package.json` 版本号与 `CHANGELOG.md`。
- 提交并打标签：`git tag v0.2.0 && git push origin v0.2.0`。
- 推送标签后，`.github/workflows/release.yml` 会重新测试、构建绿色包、生成 `SHA256SUMS.txt` 并发布 GitHub Release。
