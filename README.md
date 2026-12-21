<p align="center">
  <img src="docs/assets/banner.svg" alt="qzshot - QQ 空间截图存档" width="100%">
</p>

<h1 align="center">qzshot · QQ 空间截图存档</h1>

<p align="center">
  把说说、相册与留言板，截成一座能离线翻阅的个人小档案馆。
</p>

<p align="center">
  <a href="https://github.com/FiveDogs9152/QZoneScreenshot-qzonecanthistory/releases/latest"><img src="https://img.shields.io/badge/release-v0.3.1-brightgreen?style=flat-square" alt="release"></a>
  <a href="https://github.com/FiveDogs9152/QZoneScreenshot-qzonecanthistory/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/CI-passing-brightgreen?style=flat-square" alt="CI"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D4?style=flat-square&logo=windows" alt="platform">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D24-339933?style=flat-square&logo=nodedotjs" alt="node">
  <img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="license">
</p>

最初目的：为解决其他QQ空间历史存档项目存档不全时间错乱而不好用，而直接做了一个直接拉取空间内容、截图的暴力存档方案工具

把**登录的** QQ 空间里的说说、相册、留言板，通过本机 Google Chrome 打开桌面网页版逐页截图并提取文字，存在本机，并导出成可离线浏览的成品。

- 纯本地运行：Node.js（>= 24）+ `playwright-core`，驱动系统已安装的 Google Chrome。
- 只读：不发布、不修改、不删除、不点赞评论；登录态下只读调用 QQ 空间同源说说 JSON 接口补全精确时间、完整正文与评论，不发送写操作。接口暂不可用时保留浏览器页面采集降级并给出警告。
- 保存页面可见的文字与图片（截图 / 配图 / 相册原图），以及能直链下载的相册视频与说说视频封面；`blob:`/MSE/HLS/DASH 这类流媒体无法下载，会记为 `media_unsupported`。
- 只面向自己账号的空间；不抓他人空间，不提供多账号。

> **第一次使用？** 直接下载 [Releases](https://github.com/FiveDogs9152/QZoneScreenshot-qzonecanthistory/releases/latest) 里的 Windows 绿色包，解压后双击 `启动.bat`，不用安装 Node、不用手写配置。
> 面向最终用户的零基础步骤见 [使用教程.md](使用教程.md)。本文档偏开发/项目视角。

---

## 界面预览

<p align="center">
  <img src="docs/assets/screenshot-dashboard.png" alt="仪表盘" width="49%">
  <img src="docs/assets/screenshot-archive.png" alt="浏览存档" width="49%">
</p>
<p align="center"><sub>以上截图均由合成数据生成，不含任何真实 QQ 账号或空间内容</sub></p>

---

## 功能清单

- **WebUI 9 页**：仪表盘、登录、开始存档、任务、浏览存档、导出、设置、历史与日志、帮助。
- **CLI**：`web` / `login` / `logout` / `run` / `export` / `help` / `--version`，与 WebUI 共用同一套核心逻辑。
- **自动识别 QQ 号**：扫码登录成功后从登录态自动提取 QQ 号并写入设置，首次使用**不需要手填**。
- **说说存档**：优先用只读接口翻完列表与详情元数据（精确到秒的发帖/评论时间、换行正文、完整评论与嵌套回复），逐条保存卡片截图、详情页截图、配图、点赞/评论数、设备/可见性等元数据。
- **相册存档**：相册资料、封面；默认（`full`）再逐页提取并下载**全部原图**，可选仅封面（`cover`）或仅信息（`info`）。
- **留言板存档**：每条留言卡片截图 + 文字/作者/楼层/时间等元数据。
- **三种采集模式**：`incremental` 增量存档（跳过已完整存档项）、`fresh` 重新采集全部、`detail` 只补说说详情。
- **三种导出**：文件夹版 ZIP（默认）、单文件 HTML（图片 data URI 内嵌）、存档数据 JSON（仅结构化数据）。
- **离线查看器**：ZIP 内 `存档/存档总览.html` 或单文件 HTML，无需联网/登录，支持说说/相册/留言板、搜索、年份筛选、详情、大图灯箱。
- **Windows 绿色包**：`npm run dist` 生成 `dist/qzshot/`，内置 Node 与依赖，双击 `启动.bat` 即用，只需系统 Chrome。
- **本地安全基线**：Web 服务只监听 `127.0.0.1`，URL `?token=` + 请求头 `X-QZ-Token` 鉴权，媒体接口防目录穿越与符号链接逃逸。

---

## 快速开始

环境要求：

- Windows 10/11，已安装 **Google Chrome**（不内置浏览器）。
- 源码开发：**Node.js >= 24**（本机用 v24.12.0 验证；`package.json` 的 `engines.node` 为 `>=24`）。

### 下载绿色版（推荐，零配置）

1. 打开 [最新 Release](https://github.com/FiveDogs9152/QZoneScreenshot-qzonecanthistory/releases/latest)。
2. 下载 `qzshot-v0.3.1-win-x64.zip`（同页提供 `SHA256SUMS.txt` 供校验）。
3. 解压整个 `qzshot` 文件夹到任意位置（不要只拖出 `启动.bat`）。
4. 双击 **`启动.bat`**：会打开控制台窗口并自动打开浏览器进入本地 WebUI。
5. 首次在「登录」页点「扫码登录」，用手机 QQ 扫弹出的 Chrome 窗口里的二维码。
6. 到「开始存档」页选分区/模式，点「开始存档」，在「任务」页看进度；到「浏览存档」页离线翻看，到「导出」页生成 ZIP / 单文件 HTML / JSON。

绿色包不需要另装 Node；整个 `qzshot` 文件夹可整体移动/复制，运行数据与输出都保存在包内。
本机只需已安装 Google Chrome。

### 本地构建绿色包

```bash
npm install        # 首次开发需要
npm run dist       # 生成 dist/qzshot/
```

然后到 `dist\qzshot\` 双击 **`启动.bat`**。打包内容与自检项见[打包说明](#打包说明npm-run-dist)。

### 从源码运行

```bash
npm install
npm start                              # = node src/cli.js，默认启动 WebUI 并自动开浏览器
node src/cli.js web --no-open --port 0 # 指定端口/不开浏览器
node src/cli.js --help
npm test                               # 单元测试（Node >= 24，--test-isolation=none）
node test/ui-smoke.js                  # 前端静态/契约 + vm 冒烟（48 项）
```

源码运行时，默认 `运行数据/` 与 `QQ空间存档/` 在项目根目录下；绿色包运行时则在 `dist/qzshot/` 发布根下（判定规则见 `src/config.js` 的 `RELEASE_ROOT`）。

---

## 目录结构

```
QZoneScreenshot/
  package.json               npm 脚本：start / test / dist；唯一依赖 playwright-core
  config/
    default.json             默认配置（只读此文件，不使用 local.json）
  src/
    config.js                配置加载、RELEASE_ROOT / RUNTIME_DIR / DEFAULT_OUT_DIR
    cli.js                   CLI 入口：参数解析、子命令、退出码
    core/capture.js          runCapture：登录 → 说说/详情/相册/留言 → 统计与状态
    session/
      browser.js             启动系统 Chrome（持久 profile 或临时会话）
      login.js               打开登录页、等扫码、解析 QQ 号（超时退出码 10）
      auth.js                loginAndSave / logout（cookies + settings 账号）
    probe/
      frames.js              定位 mood/photo/detail 等 iframe
      selectors.js           各分区选择器（读取 probe/sets/*.json）
    collect/
      feed.js                说说列表滚动/翻页收集（0 命中退出码 20）
      feed-parse.js          说说条目解析
      album.js / album-photos.js   相册列表解析、原图 URL 提取与下一页探测
      board.js               留言列表收集与翻页
      scroller.js / humanize.js    滚动、拟人停顿
    capture/
      shot.js                卡片截图、整页截图、滚动拼接
      detail.js              详情页截图与解析（评论、正文等）
      album.js               相册抓取：封面、原图暂存/提交/回滚/清理、相册策略
      board.js               留言卡片截图
      meta.js                组装 meta.json（截图/配图/评论/环境信息）
    store/
      paths.js               out/<年>/feed|album|board 目录与文件名
      manifest.js            manifest.jsonl 追加与索引（增量判断）
      state.js               state.json 最近运行统计
      settings.js            settings.json 默认值/校验/原子保存、resolveOutDir
    export/
      store.js               walkStore：扫描 RUNTIME_DIR/out → 统一 JSON 数据 + 文件清单
      viewer.js              离线查看器 HTML（CSS/JS 内联，素材用相对路径）
      zip.js                 纯 Node ZIP 写入（UTF-8 文件名、目录项、安全路径校验）
      single.js              单文件 HTML 生成（素材转 data URI 内嵌）
      index.js               exportArchive：时间戳目录、zip/single/json、失败回滚
    web/
      server.js              本地 HTTP 服务、token 鉴权、API、媒体防穿越
      tasks.js               单任务状态机（running/done/error/cancelled，日志上限 300）
      public/                前端：index.html / app.js / style.css（零外链、无构建步骤）
    archive/html.js          早期 HTML 输出辅助（当前 CLI/WebUI 导出走 export/ 模块）
    util/                    open.js（系统打开 URL/文件夹）、log.js、time.js、retry.js、hash.js
  scripts/
    build-dist.js            打 Windows 绿色包 dist/qzshot
  test/
    unit/*.test.js           node:test 单元测试（9 个文件，共 81 项）
    ui-smoke.js              前端静态/契约 + vm 沙箱冒烟（48 项）
  docs/superpowers/          设计与计划（specs / plans）
  README.md                  本文件
  使用教程.md                零基础用户教程
  dist/qzshot/               打包产物（已被 .gitignore 忽略）
```

---

## 工作流程

```
CLI / WebUI
   │
   ├─ login  ──▶ Chrome（playwright-core，系统 Chrome）打开 QQ 空间登录页
   │             扫码 → 解析 QQ 号 → 保存 cookies.json + settings.account
   │
   ├─ run    ──▶ runCapture
   │             1) 需要时确保已登录（注入 cookies；无登录态则弹出扫码）
   │             2) 说说：收集列表 → 每条截卡片图/详情图 → 下载配图 → meta.json → manifest.jsonl
   │                · incremental：已 detailed（且详情图存在或状态为 detailed）的条目跳过
   │                · fresh：不跳过
   │                · detail：只补详情截图并合并已有 meta（不重截卡片、不重下配图）
   │             3) 相册：解析相册列表 → 封面 →（full）逐页提取原图到暂存目录 → 原子提交/回滚
   │             4) 留言板：收集留言 → 卡片截图 + meta
   │             5) 写 state.json（最近一次运行统计）、运行日志、onProgress 进度
   │
   └─ export ──▶ exportArchive
                 1) walkStore 扫描 RUNTIME_DIR/out/<年>/... 汇总数据
                 2) 输出目录下新建时间戳子文件夹（重名加 -2、-3…）
                 3) 按需生成：文件夹版 ZIP、单文件 HTML、数据 JSON
                 4) 返回 {folder, stamp, formats, files:[{format,path,bytes}], counts}
```

### 关键设计

- **iframe 选择器**：QQ 空间主体内容（说说/相册/详情等）在 iframe 中，`src/probe/frames.js` 按 `probe/sets/*.json` 定位 frame 后再用选择器解析；页面改版可能 0 命中（说说列表 0 命中退出码 20）。
- **分页与滚动**：说说通过滚动加载 + 列表分页收集；相册原图逐页点击「下一页」（`pager_next_*` 或文本「下一页」）并对比每页 URL 集合判断是否翻页失效，失效/读取异常按「不完整」处理；`QZ_MAX_PAGES`、`QZ_ALBUM_MAX_PAGES` 控制最大页数。
- **卡片截图**：每条说说截卡片图，详情单独打开截详情图；留言截卡片图；整页截图按 `capture.types` 开启。
- **相册原图暂存/提交/回滚/清理**：
  - 原图先下载到相册目录下的 `.qz-photos-stage-*` 暂存目录，不直接写 `photos/`；
  - 完整成功时提交：旧同名文件先备份，失败回滚已放置文件与备份，最后清理暂存与备份目录，并清理 `photos/` 中未被本次 meta 引用的旧文件；
  - 失败/取消/翻页不完整：若以前有旧照片引用则保留旧 meta 原样、丢弃暂存；否则提交本次已成功照片作为部分结果，不清理其它旧文件；记录警告并继续后续相册；
  - 非 `full` 模式不抓原图，但保留旧原图引用，避免查看器/导出丢图。
- **详情空评论保留**：补详情时若详情页未解析出评论（空数组/未解析），保留 meta 里已有评论并记 `commentsKept` 警告，避免用空数据覆盖旧评论。
- **总进度映射**：核心 `runCapture` 各分区有自己的 0–100 进度，按分区数均分为区间并封顶 99，全部完成给 100；Web 任务的采集阶段再映射到 2%–90%（`2 + pct * 0.88`），之后自动导出到 100%；CLI 直接打印核心进度 `[pct%] msg`。
- **导出规范顺序**：格式顺序固定为 `zip → single → json`（`FORMAT_ORDER`），无论传入顺序如何都会规范化；全部格式生成到同一个时间戳文件夹，任一步失败则删除该文件夹再抛出，不留下半成品。
- **日志与状态**：每次运行写 `运行数据/运行日志/<runId>.log.jsonl`；最近运行统计写 `state.json`；导出/登录不会覆盖已有断点。

---

## WebUI（9 页）

| 页面 | 作用 |
| --- | --- |
| 仪表盘 | 登录状态/QQ 号、已存档数量、当前任务概览、快捷入口（扫码登录、开始存档、打开输出文件夹等） |
| 登录 | 「扫码登录」（弹出 Chrome 扫码，自动识别 QQ 号并保存登录态）与「退出登录」 |
| 开始存档 | 勾选说说/相册/留言板；采集模式（增量/重采全部/只补说说详情）；条数上限；采集速度 slow；相册策略（默认 full 全部信息+全部原图，带占空间小字提示）；自动导出 ZIP 开关；开始存档 |
| 任务 | 实时进度条/百分比/当前步骤/日志；停止任务；完成后显示结果与导出文件，可打开输出文件夹 |
| 浏览存档 | 说说/相册/留言板三个标签、搜索、详情弹窗、图片灯箱；相册可看照片；只读已采集数据 |
| 导出 | 选择 zip/single/json（默认只勾 zip）；说明输出结构；开始导出；打开输出文件夹 |
| 设置 | 输出目录 outputDir（留空恢复默认）、默认相册策略、采集速度 slow、自动导出开关；当前生效设置；打开输出文件夹/运行数据目录 |
| 历史与日志 | 导出历史（最多最近 100 个时间戳文件夹及文件/大小）、最近运行记录（最近 5 个日志文件） |
| 帮助 | 快速上手 5 步、三种导出格式、相册策略说明、FAQ、已知限制 |

### 访问令牌与媒体规则

- `startServer({port=0, open=true, token?})` 仅监听 `127.0.0.1`；默认端口 `0`（系统分配随机空闲端口），默认 token 为随机 16 字节 hex。
- 启动后打印并自动打开 `http://127.0.0.1:<port>/?token=<token>`。
- 前端把 `?token=` 存入当前标签页 `sessionStorage`（键 `qz_token`），同标签页刷新沿用；不写 `localStorage`，无内联脚本、无外链。
- 所有 `/api/*`（`/api/media` 除外）要求请求头 `X-QZ-Token` 与 token 一致，否则 `401 {"error":{"code":"UNAUTHORIZED",...}}`。
- `/api/media?t=<token>&p=<相对路径>`：token 用 `t` 查询参数；`p` 为相对 `RUNTIME_DIR` 的路径，必须位于 `RUNTIME_DIR/out` 下；拒绝 NUL、`..`、目录、越界路径，并用 `realpath` 二次校验防符号链接逃逸；只允许普通文件；按扩展名设置 MIME（png/jpeg/webp/gif/svg/html/txt/json，其余 octet-stream）；html/svg 响应带 `Content-Security-Policy: sandbox`，并带 `X-Content-Type-Options: nosniff`、`Cache-Control: private, max-age=60`。
- 静态文件仅 `/`、`/app.js`、`/style.css`（无 token 也可取，页面本身不含数据）；`/api/archive` 返回的数据中素材路径被替换成带 token 的 `/api/media` 地址，**不向前端暴露绝对路径**。
- `/api/reveal` 仅打开两个目录：输出目录（`which: output`）或运行数据目录（`which: runtime`）。
- 单任务互斥：同时只允许一个运行中的登录/采集/导出任务，重复提交返回 `409 BUSY`；停止接口 `POST /api/stop`。

API 一览：`GET /api/status`、`GET/POST /api/settings`、`POST /api/login`、`POST /api/logout`、`POST /api/run`、`POST /api/stop`、`POST /api/export`、`GET /api/archive`、`GET /api/media`、`GET /api/history`、`POST /api/reveal`。

---

## CLI 参考

入口：`src/cli.js`（命令名 `qzshot`；源码 `node src/cli.js`，绿色包 `启动.bat`）。

```
qzshot [无参数]                        启动 WebUI 并自动打开浏览器（同 web）
qzshot web [--port N] [--no-open] [--token 令牌]
qzshot start [--port N] [--no-open] [--token 令牌]      web 的别名
qzshot login [--ephemeral]
qzshot logout
qzshot run [--section all|feed|album|board]
           [--mode incremental|fresh|detail]
           [--limit N] [--slow 倍率]
           [--album-mode full|cover|info] [--no-export]
qzshot export [--formats zip,single,json]
qzshot help | --help | -h
qzshot --version | -v
```

- 布尔选项（`--no-open`、`--ephemeral`、`--no-export`）无需取值；取值选项支持 `--key value` 与 `--key=value`。
- `--section` 支持逗号分隔或重复多次；默认 `all`。`--mode` 默认 `incremental`。`--limit` 为正整数；`--slow` 为正数（默认取 `settings.slow`）；`--album-mode` 默认取 `settings.albumMode`。
- `run` 默认采集后若 `settings.autoExport` 为真，则按 `settings.exportFormats` 自动导出；`--no-export` 跳过自动导出。`Ctrl+C` 第一次请求停止（已采集数据保留，退出码 130），第二次立即退出。
- `export` 未给 `--formats` 时使用 `settings.exportFormats`（默认 `["zip"]`）。
- `web --token` 可自定义访问令牌（仅本次进程有效）；`--port 0` 为随机端口。
- `login --ephemeral` 使用临时会话扫码，不保存 cookies 与账号信息。

退出码（`src/core/exit-code.js` 统一派生，按优先级首项命中即用）：

| 退出码 | 含义 |
| --- | --- |
| `0` | 全部已选分区完整，导出成功或未要求导出 |
| `10` | 需要重新登录（登录超时、登录态失效） |
| `20` | 页面结构异常导致已选阶段停止（含说说列表 0 命中） |
| `21` | 有未完整项，或某个导出格式被跳过（如单文件媒体超限） |
| `30` | 访问被阻断（WAF 冷却耗尽）、浏览器关闭或连续失败达到上限 |
| `40` | 本地错误、参数/未知命令/非法取值、导出失败、没有可导出的存档 |
| `130` | 用户停止/取消（`Ctrl+C` 或 WebUI 停止） |

优先级：`130 > 40 > 10 > 30 > 20 > 21 > 0`。采集未完整但导出失败报 `40`；采集未完整而导出成功报 `21`。

示例：

```bash
node src/cli.js web --port 0
node src/cli.js login
node src/cli.js run --section feed --limit 20 --slow 2
node src/cli.js run --section album --album-mode cover
node src/cli.js run --mode detail --section feed
node src/cli.js export --formats zip,single,json
node src/cli.js logout
```

---

## 配置与环境变量

### `config/default.json`

程序**只读取** `config/default.json`，不再读取 `config/local.json`。当前字段：

| 字段 | 用途 |
| --- | --- |
| `uin` | 默认 QQ 号，默认空字符串 `""`（实际由登录自动识别；可用环境变量 `QZ_UIN` 覆盖） |
| `urls` | 说说/相册/留言板入口 URL 模板（`{uin}` 占位） |
| `timing` | 拟人停顿与超时：`slow`、滚动停顿区间、详情停顿、长休息、鼠标移动、`imageWait`、`navTimeout` 等 |
| `capture` | 截图参数：`segmentHeight`、`maxSegments`、`detailSplitAbove`、`types`（`card`/`fullpage`/`imgs`/`detail`） |
| `retry` | 单条重试次数 `item`、退避 `backoff`、连续失败上限 `consecutiveFailLimit` |
| `archive` | 导出数据标题 `title`、缩略图宽度 `thumbWidth` |

> 已移除未使用的 `detailUrlTemplates`、`desktop`、`mobile` 字段；页面探测用的选择器集在 `src/probe/sets/desktop.json`、`mobile.json` 中，独立于默认配置。

### 环境变量

| 变量 | 作用 | 读取位置 |
| --- | --- | --- |
| `QZ_RUNTIME_DIR` | 覆盖运行数据目录（默认为 `RELEASE_ROOT/运行数据`） | `src/config.js`（模块加载时读取） |
| `QZ_OUT_DIR` | 覆盖默认输出根目录（默认为 `RELEASE_ROOT/QQ空间存档`） | `src/config.js`（模块加载时读取） |
| `QZ_UIN` | 指定默认 QQ 号（覆盖 `config/default.json` 的 `uin`） | `src/config.js` 的 `loadConfig()` |
| `QZ_MAX_PAGES` | 说说/留言列表最大页数（默认说说 60、留言 50） | `src/collect/feed.js`、`src/capture/board.js` |
| `QZ_ALBUM_MAX_PAGES` | 相册原图最大页数（默认 200） | `src/capture/album.js` |

设置（输出目录、默认相册策略、slow、自动导出、账号、默认导出格式）保存在 `RUNTIME_DIR/settings.json`，WebUI「设置」页保存时写入。

---

## 运行数据与输出格式

### `RUNTIME_DIR`（默认 `运行数据/` 或绿色包根下 `运行数据/`）

```
运行数据/
  cookies.json            登录态（敏感）
  profile/                Chrome 持久用户资料目录
  manifest.jsonl          采集条目索引（feed/album/board，增量判断用）
  state.json              最近一次运行记录：{ cursor: { feed }, lastRun: { startedAt, finishedAt, ...stats }, schemaVersion: 1 }
  settings.json           用户设置
  out/
    <年>/
      feed/<feedId>/      card.png、detail.png、imgs/NNN.jpg（含 poster.jpg）、meta.json
      album/<albumId>/    cover.jpg、photos/NNN.jpg、meta.json（含 .qz-photos-stage-* 临时目录，成功/失败后清理）
      board/m<commentId>/ card.png、meta.json
  运行日志/
    <runId>.log.jsonl     采集日志（login 任务为 login-<时间>.log.jsonl）
```

### 设置默认值（`src/store/settings.js`）

```json
{
  "version": 1,
  "outputDir": null,
  "account": { "uin": null, "loginAt": null },
  "albumMode": "full",
  "slow": 1,
  "exportFormats": ["zip"],
  "autoExport": true
}
```

- `albumMode` 仅接受 `full` / `cover` / `info`，非法值回落 `full`；`slow` 必须为正数，否则回落 `1`；`exportFormats` 按 `zip → single → json` 规范化并过滤非法值，空则回落 `["zip"]`；`outputDir` 去空白为空时存 `null`（默认目录）。
- 输出目录解析：`null` → `DEFAULT_OUT_DIR`；绝对路径原样 `path.resolve`；相对路径相对 `RELEASE_ROOT`。
- WebUI 设置页可编辑输出目录、默认相册策略、采集速度、自动导出；`exportFormats` 可通过 API/直接写 `settings.json` 设置（WebUI 导出页每次勾选的格式不写回设置）。

### 导出命名与时间戳

- 时间戳按**本地时间**格式化为 `YYYY-MM-DD_HHmm`（如 `2026-12-15_1030`）。
- 每次导出在输出根目录下新建 `<stamp>` 文件夹；已存在则依次尝试 `<stamp>-2`、`<stamp>-3`……。
- 成品文件名（`src/export/index.js`）：
  - `QQ空间存档_文件夹版_<stamp>.zip`
  - `QQ空间存档_单文件_<stamp>.html`
  - `QQ空间存档_数据_<stamp>.json`
- 生成顺序固定 `zip → single → json`；任一格式失败会删除本次的整个时间戳文件夹。

### 文件夹版 ZIP 结构

```
存档/
  存档总览.html           离线查看器（CSS/JS 内联；素材用相对路径 素材/...）
  存档数据.json           与数据 JSON 格式相同（schema:1）
  素材/<年>/说说/<feedId>/卡片.png | 详情.png | 配图/<名> | 资料.json
  素材/<年>/相册/<albumId>/封面.jpg | 照片/<名> | 资料.json
  素材/<年>/留言板/<commentId>/卡片.png | 资料.json
```

- ZIP 由 `src/export/zip.js` 纯 Node 实现（UTF-8 文件名、保留目录项、安全路径校验），不依赖外部压缩工具。
- 查看器 `存档/存档总览.html` 由 `src/export/viewer.js` 生成；解压后直接双击即可离线浏览。
- 相册 `资料.json` 中 `photoMode` 为 `full` / `cover` / `info`；导出时 `assets.photos` 是实际存在的图片目标路径数组 `[{file, sourceUrl, bytes}]`；非 full 且无旧图时为空数组。

### 数据 JSON / `存档数据.json` schema（schema: 1）

```jsonc
{
  "schema": 1,
  "title": "我的 QQ 空间存档",            // 来自 config.archive.title
  "generatedAt": "2026-12-15T02:30:00.000Z",
  "account": { "uin": "123456789" },        // 取 walkStore 首个非空 meta.uin；占位示例
  "counts": { "feed": 0, "album": 0, "board": 0 },
  "feed": [
    {
      "id": "<feedId>", "feedId": "<feedId>",
      "postedAt": "ISO 时间或 null", "postedAtRaw": "页面原始时间文案",
      "text": "说说正文", "device": "设备或 null",
      "counts": { "like": 0, "comment": 0 },  // 来自 meta.counts
      "privacy": "private | public | 原值 | null",
      "uin": "发布者 QQ（占位示例）",
      "comments": [ { "author": "…", "text": "…", "postedAt": "…" } ],
      "assets": {
        "card": "素材/2026/说说/<feedId>/卡片.png",
        "detail": "素材/2026/说说/<feedId>/详情.png",   // 无详情时为 null
        "images": ["素材/2026/说说/<feedId>/配图/001.jpg"],
        "meta": "素材/2026/说说/<feedId>/资料.json"
      }
    }
  ],
  "albums": [
    {
      "albumId": "<albumId>", "name": "相册名", "desc": "描述或 null",
      "photoCount": 10, "privacy": "…", "allowAccess": "…",
      "createTime": "ISO 时间", "lastUpload": "ISO 时间或 null",
      "photoMode": "full",
      "photos": [ { "file": "photos/001.jpg", "sourceUrl": "…", "bytes": 12345 } ],
      "assets": {
        "cover": "素材/2026/相册/<albumId>/封面.jpg",     // 无封面时为 null
        "photos": [ { "file": "素材/2026/相册/<albumId>/照片/001.jpg", "sourceUrl": "…", "bytes": 12345 } ],
        "meta": "素材/2026/相册/<albumId>/资料.json"
      }
    }
  ],
  "board": [
    {
      "id": "m<commentId>", "commentId": "<commentId>",
      "author": "…", "authorUin": "…", "floor": 1,
      "postedAt": "…", "postedAtRaw": "…", "text": "…",
      "assets": {
        "card": "素材/2026/留言板/m<commentId>/卡片.png",
        "meta": "素材/2026/留言板/m<commentId>/资料.json"
      }
    }
  ]
}
```

- 排序：`feed`、`board` 按 `postedAt || postedAtRaw` 倒序；`albums` 按 `createTime` 倒序；缺时间的排最后。
- `assets` 路径相对于 `存档/` 目录（文件夹版）；单文件 HTML 导出时这些素材会被替换为 data URI 内嵌。
- 没有任何可导出条目时 `exportArchive` 抛出 `EMPTY`（CLI 退出码 40，Web 任务 error）。
- 不直接生成 CSV/Excel/TXT；可基于这份 JSON 自行转换。

---

## 测试与验证

```bash
npm test                                  # = node --test --test-isolation=none test/unit/*.test.js
node test/ui-smoke.js                     # 前端静态/契约 + vm 检查（48 项）
npm run dist                              # 重新生成 dist/qzshot
```

- **Node >= 24**：使用内置 `node:test`，`--test-isolation=none` 让测试在当前进程运行（避免依赖子进程隔离；本机环境禁止 Node 内 `child_process` 启动浏览器/子进程，因此单元测试不启动真实 Chrome，也不访问真实网络/账号）。
- 单元测试覆盖（`test/unit/` 9 个文件）：`cli.test.js`、`config-settings.test.js`、`runtime-dir.test.js`、`login.test.js`、`album-photos.test.js`、`album-capture.test.js`、`export.test.js`、`zip.test.js`、`web.test.js`；全部使用合成数据和临时目录、mock Playwright/请求对象，**不访问真实 QQ 空间**。当前基线：**81 pass / 0 fail**。
- `test/ui-smoke.js`：检查 `index.html`/`app.js`/`style.css` 的静态契约（无外链、无内联事件、无 eval/import、token 只存 sessionStorage 等）以及 vm 中的纯函数与渲染逻辑；**不做真实浏览器启动**。当前基线：**48 passed / 0 failed**。
- 未覆盖的真实风险（需真实账号/Chrome 环境人工验证）：
  - 真实 QQ 空间页面的选择器与 iframe 结构（改版即可能失效）；
  - 相册原图运行期探测与翻页；
  - 前端在真实 Chrome 中的交互端到端流程（可在真实 Chrome 打开 WebUI 手动验证）；
  - 扫码登录全过程。

验证绿色包（不启动浏览器/网络）：

```bash
node --check scripts/build-dist.js
npm run dist
dist/qzshot/node.exe dist/qzshot/app/src/cli.js --help
dist/qzshot/node.exe dist/qzshot/app/src/cli.js --version
```

构建脚本会自检关键文件是否存在、敏感/开发目录是否误入，并打印文件数与总大小。

---

## 打包说明（`npm run dist`）

```bash
npm install
npm run dist     # = node scripts/build-dist.js
```

产物 `dist/qzshot/`：

```
dist/qzshot/
  node.exe                 当前 Node 可执行文件（process.execPath，构建时 Node >= 24）
  启动.bat                 CRLF / UTF-8 无 BOM；chcp 65001；cd /d "%~dp0app"；"%~dp0node.exe" src\cli.js %*
  说明.txt                 CRLF / UTF-8 无 BOM；最终用户快速说明
  app/
    src/                   完整源码（含 web/public/index.html、app.js、style.css）
    config/default.json    仅默认配置
    package.json
    README.md
    使用教程.md
    node_modules/playwright-core/   唯一运行时依赖整包（含 driver）
```

- 构建前会 `rmSync` 整个 `dist/qzshot`，确保旧源码、旧 `config/local.json`、旧数据不残留。
- 构建后自检：必须存在 `node.exe`、`启动.bat`、`说明.txt`、`app/src/cli.js`、`app/src/web/public/{index.html,app.js,style.css}`、`app/config/default.json`、`app/README.md`、`app/使用教程.md`、`app/node_modules/playwright-core/package.json`；**绝不能存在** `app/config/local.json`、`app/test`、`app/scripts`、`app/docs`、`app/data`、`app/运行数据`、`app/QQ空间存档`。
- **不打包**：`config/local.json`、`test/`、`scripts/`、`docs/superpowers/`、其它 `node_modules` 包、运行数据、`QQ空间存档/`、`data/`、`.dsh-progress/`、`dist/` 本身；`docs/assets/` 仅随 README 作为展示图复制。
- `启动.bat` 运行 `node.exe src\cli.js %*`；无参数即启动 WebUI 并自动打开浏览器；退出码非 0 时打印退出码；结束前 `pause` 防止双击闪退。
- 大小：当前构建 **165 个文件，约 99.5 MB**（其中 `node.exe` 约 86 MB，其余为 playwright-core 与源码/文档）。
- 绿色包要求：Windows + 已安装 Google Chrome；不需要另装 Node（包内 Node 24，满足 `engines.node >= 24`）；当前唯一运行时依赖为 `playwright-core`。
- 常见构建错误：缺少 `node_modules/playwright-core` 时会提示先执行 `npm install`；缺少必需的源码/文档文件时直接报错退出（退出码 1）。

---

## 已知限制与隐私清理

### 已知限制

- 仅只读存档；仅桌面网页版 QQ 空间。相册视频与说说视频封面可下载，流媒体（`blob:`/MSE/HLS/DASH）不能。
- 选择器与相册原图依赖运行期真实页面结构，改版后可能漏抓/失败（会记录警告，不会伪造数据）。
- 不提供 Docker、定时任务、多账号、云同步；导出仅 `zip` / `single` / `json`。
- 前端未做真实浏览器自动化 e2e（当前环境限制）。

### 数据敏感性与清理

- **敏感文件**：`运行数据/cookies.json`、`运行数据/profile/`、`运行数据/manifest.jsonl`、`运行数据/state.json`、`运行数据/settings.json`、`运行数据/out/`（含真实 QQ 号与你的空间内容）。这些路径已在 `.gitignore` 中排除；**不要提交到版本库、不要发给别人、不要打进绿色包**。
- 仓库与绿色包中不应出现真实 QQ 号或 cookie 文件；文档示例用占位符（如 `你的QQ号`、`123456789`）。
- 清空 `运行数据/` 可重置登录态、设置、增量断点与原始素材（**会丢失未导出的原始采集与断点**，已导出成品在 `QQ空间存档/` 不受影响）。
- 只退出登录：WebUI「登录」页「退出登录」或 `qzshot logout`（删除 `cookies.json` 并清空 `settings.account`）。
- 清理输出：删除 `QQ空间存档/` 下不需要的时间戳文件夹，或清空整个 `QQ空间存档/`。
- 绿色包整体移动/复制即可迁移；若设置过绝对路径输出目录，移动后到「设置」页确认或留空恢复默认。
- 构建后确认 `dist/qzshot/app/config/` 只包含 `default.json`（无 `local.json`）；绿色包内不应有 `运行数据/`、`QQ空间存档/`、`data/`、测试或 cookie 文件。

---

## 参与贡献与发布

- [CONTRIBUTING.md](CONTRIBUTING.md)：开发环境、测试命令、代码约定与发布流程。
- [SECURITY.md](SECURITY.md)：本地数据保护、Web 服务安全边界与漏洞报告方式。
- [CHANGELOG.md](CHANGELOG.md)：版本更新记录。
- [LICENSE](LICENSE)：MIT License。

### 自动化

- `.github/workflows/ci.yml`：每次向 `main` 推送或提交 PR 时，在 `windows-latest` 上运行 `npm ci`、`npm test`、`node test/ui-smoke.js`、`npm run dist`，并冒烟测试绿色包 CLI。
- `.github/workflows/release.yml`：推送 `v*` 标签后自动重新测试、构建绿色包、压缩为 `dist/qzshot-v<版本>-win-x64.zip`、生成 `SHA256SUMS.txt`，并发布 GitHub Release。

手动发布时，在本地构建并上传资产即可：

```bash
npm test
node test/ui-smoke.js
npm run dist
# 将 dist/qzshot 压缩为 dist/qzshot-v0.3.1-win-x64.zip，并生成 SHA256SUMS.txt
```
