# qzshot 产品化设计（2026-12-15）

## 1. 背景与目标

qzshot 现在是一套能跑但未产品化的 QQ 空间只读存档工具：需要手写 `config/local.json` 里的 QQ 号、CLI 参数繁多、产物藏在 `data/`、没有统一出口、相册只存封面。用户希望它成为一个「双击就能用、看一遍就会用」的本地工具：

- 零手写配置：双击启动后自动打开本地 WebUI，在 WebUI 里点「扫码登录」，弹出 Chrome 窗口扫码，自动识别 QQ 号并保存登录态。
- 命令行同样可用：`qzshot`、`qzshot web`、`qzshot login`、`qzshot logout`、`qzshot run`、`qzshot export`、`qzshot help`。
- 输出显眼、整齐、可读：所有成品放在工具目录旁的 `QQ空间存档/`；每次导出在总输出目录下**新创一个带简要时间戳的子文件夹**。
- 导出格式顺序固定为：**文件夹版 ZIP（第一位，默认唯一勾选）**、单文件 HTML、存档数据 JSON。文件夹版 ZIP 一次性完整打包（HTML 查看器 + 全部素材 + JSON 数据）。
- 相册默认下载全部信息与全部原图，并在执行前显示小字提示；可切换为仅封面+信息、仅信息。
- 删除全部开发期个人数据与探针脚本；不把用户数据混进交付物。
- 采用本地 WebUI + CLI + Windows 绿色包（`dist/qzshot/`），不引入 Docker、定时任务、多账号。

## 2. 已确认的决策

| 主题 | 决策 |
| --- | --- |
| 交互 | 本地 WebUI + CLI 子命令，无参数运行即启动 WebUI |
| 登录 | 弹出本机 Chrome，二维码扫码；自动识别 QQ 号；登录态存 cookie；不手写配置 |
| 输出位置 | 工具目录旁 `QQ空间存档/`，可在设置中修改 |
| 输出目录结构 | `QQ空间存档/<时间戳>/` 每次导出新建；总输出目录只放成品 |
| 工作数据 | `运行数据/`（断点、cookie、日志、原始素材、manifest），与成品分离 |
| 导出默认 | 顺序 zip → single → json；默认只勾 zip；可勾多项 |
| ZIP | 文件夹版一次性完整打包，查看器引用相对路径素材 |
| 单文件 | 单个 HTML，全部图片以 data URI 内嵌，可离线双击打开 |
| JSON | 结构化数据，路径相对 `存档/` 目录，便于以后扩展 CSV/Excel/TXT |
| 相册 | 默认 `full`（全部信息+全部原图）；`cover`（封面+信息）；`info`（仅信息） |
| 清理 | 永久删除 `data/`、`.dsh-progress/`、`docs/superpowers/_restore/`、`config/local.json` 与开发探针脚本 |
| 验证 | 只用合成/离线数据验证；不再对真实账号/真实空间做测试 |
| 打包 | Windows 绿色包 `dist/qzshot/` 自包含 node.exe、源码、WebUI、启动.bat、README.md、使用教程.md，不含用户数据 |

## 3. 非目标

- Docker、定时计划任务、多账号切换、云端同步。
- 调用 QZone 私有接口；仍保持浏览器会话内只读操作。
- 移动版 H5 截图观感；继续使用桌面网页版截图。
- 自动点赞、评论、发布等写操作。

## 4. 目录与路径

```
<发布根> = 绿色包 dist/qzshot/（存在 node.exe 或 启动.bat），源码根即工作区根
<发布根>/
  QQ空间存档/                    # 默认输出根（可在设置中改）
    <YYYY-MM-DD_HHmm>/           # 每次导出新建；重名追加 -2、-3
      QQ空间存档_文件夹版_<stamp>.zip
      QQ空间存档_单文件_<stamp>.html
      QQ空间存档_数据_<stamp>.json
  运行数据/
    cookies.json
    manifest.jsonl
    state.json
    settings.json
    profile/
    out/<年>/feed/<feedId>/...   # 原始采集素材（与旧 data/out 一致）
    out/<年>/album/<albumId>/cover.jpg, photos/*, meta.json
    out/<年>/board/m<commentId>/card.png, meta.json
    运行日志/<runId>.log.jsonl
```

关键模块：

- `src/config.js`：导出 `ROOT`、`RELEASE_ROOT`、`RUNTIME_DIR`、`DEFAULT_OUT_DIR`、`loadConfig`、`deepMerge`。当 `ROOT/..` 存在 `node.exe` 或 `启动.bat` 时 `RELEASE_ROOT = ROOT/..`，否则等于 `ROOT`。支持环境变量 `QZ_RUNTIME_DIR`、`QZ_OUT_DIR` 覆盖（供离线测试用）。
- `src/store/settings.js`：读写 `运行数据/settings.json`，默认值：
  `{ version:1, outputDir:null, account:{uin:null,loginAt:null}, albumMode:'full', slow:1, exportFormats:['zip'], autoExport:true }`。
  校验 `albumMode ∈ {full,cover,info}`、`exportFormats ⊆ {zip,single,json}` 且按规范顺序去重；`outputDir` 为 null 用 `DEFAULT_OUT_DIR`，相对路径相对 `RELEASE_ROOT` 解析。
- `src/session/browser.js`、`manifest.js`、`state.js`：数据路径从 `data/` 迁移到 `RUNTIME_DIR`。

## 5. 登录态

- `src/session/login.js`：`ensureLoggedIn(context, cfg, log, opts)` 不再要求 `cfg.uin`。
  - 入口 URL：有 `cfg.uin` 用 `cfg.urls.feed`，否则 `https://user.qzone.qq.com/`。
  - 轮询 `context.pages()`，URL 匹配 `user\.qzone\.qq\.com\/(\d{5,12})` 且 mood frame 存在且列表条目数 > 0 时视为成功，返回 `{ page, uin }`。
  - 提示日志：`未登录：请在弹出的 Chrome 窗口里扫码（登录后本进程会自动继续）`；支持 `opts.shouldStop()`；超时 `exitCode=10`。
- `src/session/auth.js`：`loginAndSave({ log, onProgress, shouldStop, runtimeDir })` 启动 headful 会话 → `ensureLoggedIn` → `saveCookies()` → `settings.save({ account:{ uin, loginAt } })` → 关浏览器，返回 `{ uin }`。`logout({runtimeDir})` 删 cookie 文件并清空 `account`。
- 登录成功后在仪表盘显示 QQ 号与登录时间；不再需要 `config/local.json`。

## 6. 采集

- 新 `src/core/capture.js`：`runCapture(opts)` 统一采集核心（旧 `src/cli.js` 内联逻辑迁入）。
  - `opts = { sections:['feed','album','board'], mode:'incremental'|'fresh'|'detail', limit, slow, albumMode, dryRun, shouldStop, onProgress, logger }`。
  - 返回 `{ stats:{feed, detail, failed, album, board, photos, fullpageParts}, stopped, logFile, uin }`。
  - `incremental`：跳过已存档（feed 需要 `status==='detailed'`，album/board 已存在跳过按建议实现）；`fresh`：重新采集；`detail`：只补说说详情。
  - 沿用旧采集流程与选择器，进度回调 `{pct,msg}`；抓取前和每条之间检查 `shouldStop()`；Ctrl+C/停止按钮触发后正常收尾，不抛未处理异常。
  - 采集素材写入 `RUNTIME_DIR/out`；manifest/运行日志写入 `RUNTIME_DIR`。
- 相册采集 `src/capture/album.js` 与新增 `src/collect/album-photos.js`：
  - `albumMode='info'`：只写 meta.json，不下载封面和照片。
  - `albumMode='cover'`：下载封面 + meta。
  - `albumMode='full'`（默认）：封面 + meta + 逐相册打开 `albumUrl`（把 `{uin}` 替换成 `cfg.uin`），在 photo frame 中提取图片 URL（优先 `data-origin-src`/`data-src`/`data-url`，否则 `src`，过滤头像/图标，去重），用 `context.request.get` 下载到 `photos/001.jpg...`；支持翻页（`#pager_next_` 或文本「下一页」），最多 `QZ_ALBUM_MAX_PAGES || 200` 页；结果写进 meta：`photos:[{file,sourceUrl,bytes}]`、`artifacts.photosDir`、`photoMode`。下载失败记录 warn 并继续。UI 说明这些选择器按当前页面结构运行期探测。
  - 抓取全量原图失败不会中断其它相册。
- 修正 `src/collect/album.js`：`albumUrl` 用实际 `uin` 生成，避免保留 `{uin}`。
- `src/capture/board.js` / `detail.js` / `feed.js` 保持现有行为，必要时接受 `shouldStop`/进度回调。

## 7. 归档数据与查看器

- 新 `src/export/store.js`：`walkStore(runtimeDir)` 遍历 `out/<年>/{feed,album,board}` 读取 `meta.json` 与文件，返回 `{ data, files }`：
  - `files: [{ source:绝对路径, target:'素材/...' }]`
  - `data`：`{ schema:1, title, generatedAt, account:{uin}, counts, feed:[], albums:[], board:[] }`
  - 导出内目标路径规则（相对 `存档/`）：
    - 说说：`素材/<年>/说说/<feedId>/{卡片.png, 详情.png, 配图/<原文件名>, 资料.json}`
    - 相册：`素材/<年>/相册/<albumId>/{封面.jpg, 照片/<原文件名>, 资料.json}`
    - 留言板：`素材/<年>/留言板/m<commentId>/{卡片.png, 资料.json}`
  - feed 记录含：id/feedId、postedAt、postedAtRaw、text、device、counts、privacy/private、uin、comments、assets{card,detail,images[],meta}。
  - album 记录含：albumId、name、desc、photoCount、privacy、createTime、lastUpload、photoMode、assets{cover,photos[],meta}。
  - board 记录含：commentId、id、author、authorUin、floor、postedAt、postedAtRaw、text、assets{card,meta}。
  - 按时间倒序排列（无时间放最后）；无 meta 的目录跳过并记录警告。
- 新 `src/export/viewer.js`：`renderViewerHtml(data)` 生成完整、现代、离线可用的单页查看器 HTML（内联 CSS/JS，无外部资源）：
  - 顶部：标题、账号、生成时间、各类型数量；标签页 说说 / 相册 / 留言板；搜索框；年份筛选。
  - 说说列表卡片：缩略图（优先卡片图）、正文、时间/设备/评论数；点击打开详情面板（大图、完整正文、评论列表、配图画廊，支持 lightbox）。
  - 相册：相册卡片 + 封面；点开显示照片网格与 lightbox。
  - 留言板：卡片截图 + 作者/楼层/时间/正文。
  - 全部文本做 HTML 转义；图片缺失时显示占位而不是破图；响应式、支持系统深色模式。数据以 `window.__QZ_DATA__` 内联，`<` 转义为 `\u003c`。
- 新 `src/export/zip.js`：纯 Node 实现 `buildZip(entries)`（entries: `{name, data:Buffer}`）→ Buffer，支持目录项、UTF-8 文件名、Deflate 压缩（`zlib.deflateRawSync`）、CRC32 与 DOS 时间；`writeZip(file, entries)`。同时提供仅供测试的 `readZip(buffer)` 或使用系统解压验证。
- 新 `src/export/single.js`：`buildSingleHtml(data, files, title)` 把 data 中每个 `assets` 路径按 `files.target → files.source` 读文件转成 data URI（按扩展名给 MIME，如 png/jpg/webp/gif），再调用 `renderViewerHtml`；不产生外部依赖文件。
- 新 `src/export/index.js`：`exportArchive({ runtimeDir, outRoot, formats, title, now, log })`
  - `formats` 规范顺序 `['zip','single','json']`；缺省取 settings.exportFormats，仍缺省 `['zip']`；非法值报错。
  - 无数据时抛错 `没有可导出的存档数据，请先开始存档`（code `EMPTY`）。
  - 生成简要时间戳（本地时间 `YYYY-MM-DD_HHmm`），在 `outRoot` 下 `mkdir` 新目录，重名加 `-2`、`-3`；目录已存在且为空也顺延避免混用。
  - zip：在系统临时目录建 `存档/`，写入 `存档总览.html`（文件夹模式，assets 保持 `素材/...` 相对路径）、`存档/素材/...`（复制 files）、`存档/存档数据.json`；打包为 `QQ空间存档_文件夹版_<stamp>.zip`，删除临时目录。
  - single：写 `QQ空间存档_单文件_<stamp>.html`。
  - json：写 `QQ空间存档_数据_<stamp>.json`（与 zip 内数据一致）。
  - 返回 `{ folder, stamp, formats, files:[{path,bytes,format}], counts }`。
- 导出选择顺序与默认：始终按 `[zip, single, json]` 展示；只有 zip 默认勾选。服务器负责把用户勾选格式规范排序。

## 8. 采集→导出流程

- WebUI「开始存档」和 CLI `run` 完成采集后，如果 settings.autoExport 为真（默认 true），自动调用 `exportArchive`，格式取 settings.exportFormats（默认 `['zip']`），在任务结果里显示输出文件夹并允许点击打开。
- WebUI「导出」页可对已有存档手动导出，默认勾选 zip，可同时勾选单文件/JSON。
- 任何导出都在总输出目录新建时间戳子文件夹；总输出目录只包含成品。

## 9. CLI

`src/cli.js` 重写，零手写配置：

```
用法: qzshot [命令] [选项]
  qzshot / qzshot web [--port N] [--no-open]   启动本地 WebUI（默认自动打开浏览器）
  qzshot login [--ephemeral]                    弹出 Chrome 扫码，自动识别并保存 QQ 号
  qzshot logout                                 清除已保存登录态
  qzshot run [--section all|feed|album|board] [--mode incremental|fresh|detail]
             [--limit N] [--slow 倍率] [--album-mode full|cover|info] [--no-export]
  qzshot export [--formats zip,single,json]     导出已有存档（默认 settings，再默认 zip）
  qzshot help | --help | -h                     显示帮助
  qzshot --version
```

- 无参数 → `web`；`login/run/export` 复用核心模块；按 Ctrl+C 设置取消标志，等待收尾。
- `web` 由 `src/web/server.js` 启动，绑定 127.0.0.1，随机端口（或 `--port`），随机 token，自动打开 `http://127.0.0.1:<port>/?token=<token>`（`--no-open` 不开）。
- 退出码：0 成功、10 登录超时/未登录、20 页面结构异常、30 连续失败、40 其他错误、130 用户中断或已停止；打印清晰中文错误。

## 10. WebUI

- 后端 `src/web/server.js`（纯 Node `http`，无框架依赖）+ `src/web/tasks.js` 任务状态机：
  - 单任务互斥：同一时间只允许 login/capture/export 中的一个；运行中再次请求返回 409。
  - 任务状态：`{id, kind:'login'|'capture'|'export', status:'idle'|'running'|'done'|'error'|'cancelled', pct, msg, logs:[], startedAt, finishedAt, error, result}`；`POST /api/stop` 置取消标志。
  - API（除静态资源外都要 `X-QZ-Token`，媒体接口用查询参数 `t`）：
    - `GET /api/status`：account、hasCookies、task、counts、outputDir。
    - `GET/POST /api/settings`：读取/修改 outputDir、albumMode、slow、exportFormats、autoExport。
    - `POST /api/login`、`POST /api/logout`。
    - `POST /api/run`：body `{sections, mode, limit, slow, albumMode, autoExport}`，启动 `runCapture`，完成后按 settings 自动导出；进度 0–90 采集、90–100 导出；返回任务。
    - `POST /api/stop`。
    - `POST /api/export`：body `{formats}`，默认 settings.exportFormats/zip，启动导出任务，返回任务；完成后可在 `/api/status` 的 result 看到文件夹。
    - `GET /api/archive`：基于 `walkStore` 返回 web 展示用数据，素材路径换成 `/api/media?t=<token>&p=<相对 runtimeDir 路径>`。
    - `GET /api/media?t=...&p=...`：安全返回 `runtimeDir/out` 内文件，拒绝路径穿越；正确 MIME。
    - `GET /api/history`：列出输出根下带时间戳的导出文件夹及文件、大小、时间（按时间倒序），以及最近运行日志概要。
    - `POST /api/reveal`：body `{which:'output'|'runtime'}`，在系统文件管理器中打开对应目录（Windows explorer，macOS open，Linux xdg-open）。
  - 静态资源：`/` 返回 `src/web/public/index.html`，`/app.js`、`/style.css`。测试可注入 `{ runtimeDir, outRoot, openReveal:false }` 或用环境变量。
- 前端 `src/web/public/{index.html,app.js,style.css}`：无构建步骤的原生 JS SPA，中文界面，左侧导航 9 项：
  1. 仪表盘（账号/登录态、数据量、最近任务、快捷按钮、输出目录）
  2. 登录（状态、扫码登录按钮、退出登录）
  3. 开始存档（分区多选、模式、条数、速度、相册选项含默认全量原图及小字提示、开始按钮）
  4. 任务（当前进度条、状态、日志、停止按钮）
  5. 浏览存档（说说/相册/留言板标签、搜索、卡片和详情、lightbox）
  6. 导出（三个复选框固定顺序：文件夹版 ZIP（默认勾选，独立完整打包）/单文件 HTML/存档数据 JSON；开始导出；导出结果路径与打开文件夹）
  7. 设置（输出目录、相册默认策略、默认速度、自动导出、保存、打开输出/运行目录）
  8. 历史与日志（导出历史、最近运行记录）
  9. 帮助（快速上手 5 步、常见问题、格式说明）
  - 顶部显示当前任务状态小条；轮询 `/api/status`（运行时 1s，空闲 5s）；token 从 URL `?token=` 读取并保存在 sessionStorage 供 API 头与会话使用；不使用外部 CDN/字体/图标库，图标用内联 SVG 或字符。
  - 视觉：干净现代、卡片式、响应式、支持深色模式；避免花哨渐变。

## 11. 清理与打包

- 删除：`data/`、`.dsh-progress/`、`docs/superpowers/_restore/`、`config/local.json`、旧 `docs/superpowers/plans/2026-11-06-*.md`、旧 spec；`scripts/` 下开发探针（保留并更新 `build-dist.js`）。
- 移动：`docs/使用教程.md` → 根 `使用教程.md`，重写面向最终用户的中文教程（安装/双击启动/扫码登录/开始存档/相册选项/导出三种格式/输出位置/命令行/绿色包/常见问题/已知限制）。
- 重写 `README.md`：项目是什么、能做什么、截图/流程、快速开始、CLI、输出结构、数据与目录、开发与测试、限制。
- `scripts/build-dist.js`：清理并重建 `dist/qzshot/`：node.exe（本机 Node ≥20）、`app/`（package.json、src、config/default.json、node_modules/playwright-core、README.md、使用教程.md）、`启动.bat`、`说明.txt`。不复制 `运行数据/`、`QQ空间存档/`、`config/local.json`、`scripts/` 开发探针。启动.bat：`chcp 65001`，`cd /d "%~dp0app"`，`"%~dp0node.exe" src/cli.js`（无参数 → WebUI）。
- `config/default.json`：删除无用 `detailUrlTemplates`、`mobile`、`desktop` 等未使用配置（保留实际用到的字段：uin、urls、timing、capture、retry、archive）。
- `.gitignore`：加入 `QQ空间存档/`、`运行数据/`、`config/local.json`。

## 12. 验证（只用合成数据）

- 单元/离线检查放 `test/`，全部使用合成 fixture（极小的假 PNG/JPEG 字节、假 meta），测试结束不写入用户数据：
  - settings 默认值与校验、路径解析（`RELEASE_ROOT` 判定、环境变量覆盖）。
  - ZIP：写→读回条目、UTF-8 文件名、内容一致；用系统解压或测试 helper 校验。
  - walkStore + 导出：合成 `运行数据/out/2026/{feed,album,board}`，默认导出只生成 zip；zip 内含 `存档/存档总览.html`、`存档/存档数据.json`、`存档/素材/...`；勾选全部生成 3 个文件且位于同一个新时间戳文件夹；第二次导出生成新文件夹；单文件 HTML 无外部素材引用且含 data URI；JSON 可解析且计数正确。
  - 登录检测：纯函数/模拟 URL 检测，不发真实网络请求。
  - CLI `--help` 文本包含全部子命令；`export` 对合成 runtime 运行成功。
  - WebUI 冒烟：启动 server（随机端口、临时 runtime），带 token 请求 `/`、`/api/status`、`/api/archive`、`/api/export`（合成数据）、路径穿越拒绝；可用无头浏览器（playwright-core，指向本地 server）截图/检查 9 个导航项、导出默认勾选项顺序、相册默认 full 与提示文字；随后删除测试产物。
  - 打包后检查 `dist/qzshot/` 包含 node.exe、启动.bat、app/src、app/node_modules/playwright-core、使用教程.md、README.md，且不含 `data/`、`运行数据/`、`QQ空间存档/`、`config/local.json`、`test/`。
- 不做任何真实 QZone 网络/账号测试。

## 13. 验收标准

1. 双击绿色包 `启动.bat` 自动打开本地 WebUI（带 token），9 个导航页可用；无配置也能进入登录页点扫码登录。
2. 导出页固定顺序，默认只勾「文件夹版 ZIP」，该选项在第一位；每次导出生成 `QQ空间存档/<时间戳>/` 新目录，内含带时间戳的完整 ZIP（查看器 HTML + 全部素材 + 数据 JSON）。
3. 单文件 HTML 可脱离文件夹离线打开，图片全部内嵌；JSON 导出可选。
4. 相册默认 `full`，开始前页面显示小字提示；可切换 `cover`/`info`。
5. CLI 全部子命令可用，无参数进入 WebUI，`login` 无需手填 QQ 号。
6. 工作区无个人数据、无探针脚本；教程位于根目录 `使用教程.md`；README 完整。
7. 离线测试与 WebUI 合成冒烟全部通过；`dist/qzshot/` 重建完成且干净。
