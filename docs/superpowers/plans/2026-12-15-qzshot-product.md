# qzshot 产品化改造 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 本项目不是 git 仓库且系统规则禁止主动 commit，因此所有「提交」步骤替换为：与任务开始前快照/列出的文件清单核对，不执行 git 命令。

**Goal:** 把 qzshot 改造成零配置、可扫码登录、带完整本地 WebUI/CLI、默认产出文件夹版完整 ZIP（时间戳子文件夹）、删除全部个人数据的成熟本地工具。

**Architecture:** 运行数据（cookie/素材/日志/manifest/settings）放 `运行数据/`，成品只导出到工具旁 `QQ空间存档/<时间戳>/`。采集核心 `src/core/capture.js` 与导出引擎 `src/export/*` 被 CLI 和本地 HTTP WebUI（`src/web/*`）共同复用；查看器 HTML 为纯内联 CSS/JS，ZIP 由纯 Node 实现。

**Tech Stack:** Node.js ≥20（CommonJS）、playwright-core（沿用）、Node 内置 http/fs/zlib/crypto；前端为无构建原生 HTML/CSS/JS；测试用 Node 内置 `node:test` + `assert`，浏览器冒烟用本机 Chrome 无头模式。

**设计文档：** `docs/superpowers/specs/2026-12-15-qzshot-product-design.md`（已确认）。

---

## 文件结构总览

- 修改 `src/config.js`、`src/store/manifest.js`、`src/store/state.js`、`src/session/browser.js`、`src/session/login.js`、`src/collect/album.js`、`src/capture/album.js`、`src/cli.js`、`src/collect/feed.js`(仅必要处)、`scripts/build-dist.js`、`config/default.json`、`package.json`、`README.md`、`.gitignore`
- 新建 `src/store/settings.js`、`src/session/auth.js`、`src/collect/album-photos.js`、`src/core/capture.js`、`src/export/store.js`、`src/export/viewer.js`、`src/export/zip.js`、`src/export/single.js`、`src/export/index.js`、`src/util/open.js`、`src/web/tasks.js`、`src/web/server.js`、`src/web/public/index.html`、`src/web/public/app.js`、`src/web/public/style.css`、`使用教程.md`（由 `docs/使用教程.md` 移动后重写）
- 测试 `test/unit/config-settings.test.js`、`test/unit/login.test.js`、`test/unit/album-photos.test.js`、`test/unit/zip.test.js`、`test/unit/export.test.js`、`test/unit/web.test.js`、`test/ui-smoke.js`
- 删除 `data/`、`.dsh-progress/`、`docs/superpowers/_restore/`、`config/local.json`、旧计划/旧 spec、`scripts/` 探针文件

---

### Task 0: 清理个人数据与探针，移动教程（由 Lead 执行）

**Files:**
- Delete: `E:\Q\dsh_project\QZoneScreenshot\data\`、`E:\Q\dsh_project\QZoneScreenshot\.dsh-progress\`、`E:\Q\dsh_project\QZoneScreenshot\docs\superpowers\_restore\`、`E:\Q\dsh_project\QZoneScreenshot\config\local.json`、`E:\Q\dsh_project\QZoneScreenshot\docs\superpowers\plans\2026-11-06-qzone-screenshot-archive.md`、`E:\Q\dsh_project\QZoneScreenshot\docs\superpowers\specs\2026-11-06-qzone-screenshot-archive-design.md`
- Delete dev probes: `scripts/analyze.js analyze2.js detail-probe.js frame-probe.js make-fixture.js patch_spec.py probe-dom.js probe-frames.js procs.ps1 session-recon.js shot-archive.js spike.js`
- Move: `docs/使用教程.md` → `使用教程.md`（内容在 Task 7 重写）

- [ ] **Step 1:** 用 `ops_bash`(danger-full-access) 执行 `rm -rf data .dsh-progress docs/superpowers/_restore config/local.json scripts/{analyze.js,analyze2.js,detail-probe.js,frame-probe.js,make-fixture.js,patch_spec.py,probe-dom.js,probe-frames.js,procs.ps1,session-recon.js,shot-archive.js,spike.js}` 与旧 2026-11-06 文档。
- [ ] **Step 2:** `mv docs/使用教程.md 使用教程.md`；更新 `.gitignore`（移除 `data/`，加入 `QQ空间存档/`、`运行数据/`、`config/local.json`）。
- [ ] **Step 3:** 验证 `ls` 无个人数据目录；`Test-Path config/local.json` 为 False。

---

### Task 1: 运行路径、设置与底层 store 迁移

**Files:**
- Modify: `src/config.js`、`src/store/manifest.js`、`src/store/state.js`、`src/session/browser.js`
- Create: `src/store/settings.js`
- Test: `test/unit/config-settings.test.js`

**Interfaces:**
- `src/config.js` 导出 `{ loadConfig, deepMerge, ROOT, RELEASE_ROOT, RUNTIME_DIR, DEFAULT_OUT_DIR }`。`RELEASE_ROOT = (fs.existsSync(path.join(ROOT,'..','node.exe')) || fs.existsSync(path.join(ROOT,'..','启动.bat'))) ? path.resolve(ROOT,'..') : ROOT`。`RUNTIME_DIR = process.env.QZ_RUNTIME_DIR ? path.resolve(process.env.QZ_RUNTIME_DIR) : path.join(RELEASE_ROOT,'运行数据')`；`DEFAULT_OUT_DIR = process.env.QZ_OUT_DIR ? path.resolve(process.env.QZ_OUT_DIR) : path.join(RELEASE_ROOT,'QQ空间存档')`。删除 `loadConfig` 对 `config/local.json` 的读取（不再支持本地配置覆盖，仅保留 default + overrides + `QZ_UIN`）。
- `src/store/settings.js`：
```js
'use strict';
const fs = require('fs');
const path = require('path');
const { RUNTIME_DIR, RELEASE_ROOT, DEFAULT_OUT_DIR } = require('../config');
const FORMAT_ORDER = ['zip', 'single', 'json'];
const DEFAULTS = { version: 1, outputDir: null, account: { uin: null, loginAt: null }, albumMode: 'full', slow: 1, exportFormats: ['zip'], autoExport: true };
function file(runtimeDir = RUNTIME_DIR) { return path.join(runtimeDir, 'settings.json'); }
function normalizeFormats(list) { const picked = new Set((Array.isArray(list) ? list : []).filter((x) => FORMAT_ORDER.includes(x))); return FORMAT_ORDER.filter((x) => picked.has(x)); }
function normalize(input) {
  const s = { ...DEFAULTS, ...(input || {}) };
  s.account = { ...DEFAULTS.account, ...(input && input.account ? input.account : {}) };
  s.albumMode = ['full', 'cover', 'info'].includes(s.albumMode) ? s.albumMode : 'full';
  s.slow = Number.isFinite(Number(s.slow)) && Number(s.slow) > 0 ? Number(s.slow) : 1;
  s.exportFormats = normalizeFormats(s.exportFormats);
  if (!s.exportFormats.length) s.exportFormats = ['zip'];
  s.autoExport = s.autoExport !== false;
  s.outputDir = (typeof s.outputDir === 'string' && s.outputDir.trim()) ? s.outputDir.trim() : null;
  return s;
}
function load(runtimeDir = RUNTIME_DIR) { try { return normalize(JSON.parse(fs.readFileSync(file(runtimeDir), 'utf8'))); } catch (_) { return normalize({}); } }
function save(patch, runtimeDir = RUNTIME_DIR) { const next = normalize({ ...load(runtimeDir), ...patch }); fs.mkdirSync(runtimeDir, { recursive: true }); const f = file(runtimeDir); fs.writeFileSync(f + '.tmp', JSON.stringify(next, null, 2), 'utf8'); fs.renameSync(f + '.tmp', f); return next; }
function resolveOutDir(settings = load(), runtimeDir = RUNTIME_DIR) { const raw = settings && settings.outputDir; return raw ? path.resolve(RELEASE_ROOT, raw) : DEFAULT_OUT_DIR; }
function hasCookies(runtimeDir = RUNTIME_DIR) { return fs.existsSync(path.join(runtimeDir, 'cookies.json')); }
module.exports = { FORMAT_ORDER, DEFAULTS, file, normalize, normalizeFormats, load, save, resolveOutDir, hasCookies };
```
- `src/store/manifest.js`：`FILE = path.join(RUNTIME_DIR, 'manifest.jsonl')`（import RUNTIME_DIR）。
- `src/store/state.js`：`FILE = path.join(RUNTIME_DIR, 'state.json')`。
- `src/session/browser.js`：`DATA = RUNTIME_DIR`、`PROFILE = path.join(RUNTIME_DIR,'profile')`、`COOKIE_FILE = path.join(RUNTIME_DIR,'cookies.json')`；`saveCookies` 前 `fs.mkdirSync(RUNTIME_DIR,{recursive:true})`。

- [ ] **Step 1: 写测试** `test/unit/config-settings.test.js`（先写后失败）：
```js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const settings = require('../../src/store/settings');
test('defaults: zip only, album full, autoExport true', () => {
  const s = settings.normalize({});
  assert.deepStrictEqual(s.exportFormats, ['zip']);
  assert.strictEqual(s.albumMode, 'full');
  assert.strictEqual(s.autoExport, true);
});
test('normalizeFormats keeps canonical order and drops unknown', () => {
  assert.deepStrictEqual(settings.normalizeFormats(['json', 'bad', 'zip', 'single', 'zip']), ['zip', 'single', 'json']);
  assert.deepStrictEqual(settings.normalizeFormats([]), ['zip']);
  assert.throws(() => settings.normalizeFormats(null), TypeError); // 若实现选择宽松处理，可改为返回 ['zip'] 并同步此断言
});
test('save/load round trip in temp runtime dir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-settings-'));
  settings.save({ outputDir: 'D:/out', albumMode: 'cover', exportFormats: ['json', 'zip'] }, dir);
  const s = settings.load(dir);
  assert.strictEqual(s.outputDir, 'D:/out');
  assert.strictEqual(s.albumMode, 'cover');
  assert.deepStrictEqual(s.exportFormats, ['zip', 'json']);
  fs.rmSync(dir, { recursive: true, force: true });
});
test('resolveOutDir default and relative override', () => {
  const { RELEASE_ROOT, DEFAULT_OUT_DIR } = require('../../src/config');
  assert.strictEqual(settings.resolveOutDir(settings.normalize({}), os.tmpdir()), DEFAULT_OUT_DIR);
  assert.strictEqual(settings.resolveOutDir(settings.normalize({ outputDir: '相对目录' }), os.tmpdir()), path.resolve(RELEASE_ROOT, '相对目录'));
});
```
- [ ] **Step 2:** 运行 `node --test test/unit/config-settings.test.js`，确认因模块不存在失败。
- [ ] **Step 3:** 按上述接口实现/修改 5 个文件。注意 `normalizeFormats` 空数组返回 `['zip']` 的约定与 `normalize` 中保持一致（测试中的 `assert.throws` 若实现为宽松返回，则同步改为 `assert.deepStrictEqual(..., ['zip'])`）。
- [ ] **Step 4:** 再跑 `node --test test/unit/config-settings.test.js` 全部通过；`node -e "const c=require('./src/config'); console.log(c.RELEASE_ROOT,c.RUNTIME_DIR,c.DEFAULT_OUT_DIR)"` 输出指向工作区根下的 `运行数据`/`QQ空间存档`。
- [ ] **Step 5:** 核对无 git 操作，检查改动清单。

---

### Task 2: 扫码登录（无 uin）、认证封装、采集核心与相册全量原图

**Files:**
- Modify: `src/session/login.js`、`src/collect/album.js`、`src/capture/album.js`
- Create: `src/session/auth.js`、`src/collect/album-photos.js`、`src/core/capture.js`
- Test: `test/unit/login.test.js`、`test/unit/album-photos.test.js`

**Interfaces:**
- `src/session/login.js`：
  - 导出 `ensureLoggedIn(context, cfg, log, opts = {})` → 成功返回 `{ page, uin }`。入口：`cfg.uin ? cfg.urls.feed.replace('{uin}', cfg.uin) : 'https://user.qzone.qq.com/'`。
  - 循环遍历 `context.pages()`：`extractUin(url)` 返回 `\d{5,12}`；`findFrame(p,'mood')` 存在；`f.evaluate((sel)=>document.querySelectorAll(sel.item).length, SEL.feed) > 0`。每轮 `opts.shouldStop?.()` 为真则抛 `Object.assign(new Error('已停止'), { code:'CANCELLED' })`。超时抛 `Object.assign(new Error('登录超时'), { exitCode:10 })`。
  - 导出纯函数 `extractUin(url)`（测试用）。
- `src/session/auth.js`：
```js
async function loginAndSave({ log, onProgress, shouldStop, runtimeDir } = {}) {
  const cfg = loadConfig();
  const session = await openSession(cfg, { headless: false });
  try {
    onProgress?.({ pct: 10, msg: '等待扫码登录…' });
    const { uin } = await ensureLoggedIn(session.context, cfg, log, { shouldStop });
    const cookies = await session.saveCookies();
    const next = settings.save({ account: { uin, loginAt: nowIso() } }, runtimeDir);
    onProgress?.({ pct: 100, msg: `登录成功：QQ ${uin}` });
    return { uin, cookies, settings: next };
  } finally { await session.browser.close().catch(() => {}); }
}
function logout(runtimeDir) { const cookieFile = path.join(runtimeDir, 'cookies.json'); try { fs.rmSync(cookieFile, { force: true }); } catch (_) {} return settings.save({ account: { uin: null, loginAt: null } }, runtimeDir); }
module.exports = { loginAndSave, logout };
```
  （调用 `settings.save(patch, runtimeDir)` 时若 `runtimeDir` 为 undefined，使用默认参数。）
- `src/collect/album.js`：`parseAlbums(html, uin)` 或保留 `parseAlbums(html)` 但把 `albumUrl` 改为按需构造；`captureAlbums` 里用 `a.albumUrl.replace('{uin}', cfg.uin)` 前先确保 parse 返回模板串 `https://user.qzone.qq.com/{uin}/photo/${id}` 且 meta 用替换后的 URL；测试纯解析时断言 `albumUrl` 包含 `{uin}` 或传入 uin。推荐：`parseAlbums(html, uin)`，`albumUrl = \`https://user.qzone.qq.com/${uin || '{uin}'}/photo/${id}\``，`captureAlbums` 调 `parseAlbums(html, cfg.uin)`。
- `src/collect/album-photos.js` 纯解析 + 采集辅助：
```js
function extractPhotoUrls(html) // 从 <img ...> 取 data-origin-src/data-src/data-url/src 中第一个匹配 /photo\.store\.qq\.com|qpic\.cn|photo\.qzone\.qq\.com/ 且不带 avatar/face/icon/logo 的 URL；协议补全 https:；解码 &amp;；去重并保持顺序
function nextPageInfo(html) // 检测 #pager_next_ / 下一页 是否存在，返回 {hasNext:boolean}
module.exports = { extractPhotoUrls, nextPageInfo };
```
- `src/capture/album.js`：`async function captureAlbums(context, page, cfg, out, log, opts = {})`，`opts = { mode:'full'|'cover'|'info', shouldStop, onProgress }`：
  - 遍历相册，mode info 不下载 cover 不打开相册页；cover 下载 cover；full 下载 cover 后对每个相册调用 `captureAlbumPhotos(context, cfg, album, dir, log, opts)`。
  - `captureAlbumPhotos` 在本文件实现或由 `album-photos.js` 提供浏览器部分：new page → goto `album.albumUrl`（已替换 uin）→ `waitFrame(page,'photo',cfg.timing.navTimeout)` → pause → 最多 `Number(process.env.QZ_ALBUM_MAX_PAGES)||200` 页循环：`frame.content()` → `extractPhotoUrls` 过滤已下载 URL → 逐个 `context.request.get(url)` 下载到 `path.join(dir,'photos', pad3(index)+ext)`（ext 从 content-type 或 URL 推断，默认 `.jpg`）→ `nextPageInfo` 与 DOM 点击下一页（`#pager_next_` 或文本「下一页」的 a/span，`n.click()`，等待 800ms+ 或 current 变化）→ 无新图且无下一页则停。异常 warn 并继续。
  - meta 增加 `photoMode: mode`、`photos: [{ file:'photos/001.jpg', sourceUrl, bytes }]`、`artifacts: { cover, photosDir: photos.length ? 'photos' : null, meta:'meta.json' }`；info 模式 `artifacts.cover=null`。
  - 返回结果增加 `photos` 数量字段。
- `src/core/capture.js`：
```js
async function runCapture(opts = {}) {
  // opts: { sections=['feed','album','board'], mode='incremental'|'fresh'|'detail', limit, slow, albumMode, dryRun, shouldStop, onProgress, logger }
  // 1) loadConfig, settings.load; sections normalized; mode default 'incremental'
  // 2) createLogger(path.join(RUNTIME_DIR,'运行日志'), runId)
  // 3) openSession(cfg,{ephemeral:false}); ensureLoggedIn(context,cfg,log,{shouldStop}); cfg.uin=uin; saveCookies; settings.save({account:{uin,loginAt}})
  // 4) feed: 复用旧 cli.js 中 captureOne / downloadImages / fullpage / collectFeed(onPage) 逻辑；
  //    incremental 跳过已 detailed 的 feed；fresh 不跳过；detail 只补详情（不重截 card，不重下载图）；limit 计数；
  //    每页 onPage 检查 shouldStop 返回 false；进度 onProgress({pct: 0..100, msg})
  // 5) album: captureAlbums(context, page, cfg, out, log, {mode: albumMode || settings.albumMode, shouldStop, onProgress});
  //    写 manifest（section:'album', feedId: albumId, ...）
  // 6) board: captureBoard(context, page, cfg, out, log) 包一层 shouldStop 检查；写 manifest
  // 7) state.finishRun；返回 { stats, stopped, logFile, uin }
  // finally: browser.close()
}
module.exports = { runCapture };
```
  - 所有路径使用 `RUNTIME_DIR`：out=`path.join(RUNTIME_DIR,'out')`、runDir=`path.join(RUNTIME_DIR,'运行日志')`。manifest.rec.dir 用 `path.relative(RUNTIME_DIR, dir)`。不使用旧 `data/archive` 生成逻辑。
  - `downloadImages` 从旧 cli.js 迁移。
  - `shouldStop` 后返回 `stopped:true` 且正常 finish，不抛错。
  - 采集前检查 sections；`dryRun` 只打印将产生路径不写文件。
- 旧 `src/cli.js` 此时暂不要求可用（Task 4 重写），但 `node -e "require('./src/core/capture'); require('./src/session/auth')"` 必须无语法错误。

- [ ] **Step 1: 写测试** `test/unit/login.test.js`：
```js
const test = require('node:test'); const assert = require('node:assert');
const { extractUin } = require('../../src/session/login');
test('extractUin from qzone urls', () => {
  assert.strictEqual(extractUin('https://user.qzone.qq.com/123456789/311'), '123456789');
  assert.strictEqual(extractUin('https://user.qzone.qq.com/123456789'), '123456789');
  assert.strictEqual(extractUin('https://i.qq.com/'), null);
});
```
`test/unit/album-photos.test.js`：
```js
const test = require('node:test'); const assert = require('node:assert');
const { extractPhotoUrls, nextPageInfo } = require('../../src/collect/album-photos');
test('extractPhotoUrls prefers origin src and dedupes', () => {
  const html = `<img class="avatar" src="https://qpic.cn/avatar.png"><img data-origin-src="//photo.store.qq.com/psb?/abc/1.jpg" src="https://photo.store.qq.com/small.jpg"><img src="https://photo.store.qq.com/psb?/abc/1.jpg"><img src="https://qpic.cn/icon.png">`;
  assert.deepStrictEqual(extractPhotoUrls(html), ['https://photo.store.qq.com/psb?/abc/1.jpg']);
});
test('nextPageInfo detects pager', () => {
  assert.deepStrictEqual(nextPageInfo('<div class="mod_pagenav"><a id="pager_next_1">下一页</a></div>'), { hasNext: true });
  assert.deepStrictEqual(nextPageInfo('<div>没有下一页了</div>'), { hasNext: false });
});
```
（如 `extractPhotoUrls` 过滤 `icon.png` 依赖关键词 `icon`/`avatar`，实现应保证测试中的 `qpic.cn/icon.png` 被过滤。）
- [ ] **Step 2:** 运行 `node --test test/unit/login.test.js test/unit/album-photos.test.js` 确认失败（模块/导出不存在）。
- [ ] **Step 3:** 实现上述文件。`src/capture/album.js` 可引用 `album-photos.js` 的纯函数；浏览器操作自行实现。
- [ ] **Step 4:** 再跑测试通过；`node -e "require('./src/session/auth'); require('./src/core/capture'); require('./src/capture/album'); console.log('ok')"` 输出 ok。
- [ ] **Step 5:** 自检：`grep -rn "data/" src` 无残留硬编码（除注释）。

---

### Task 3: 导出引擎（数据汇总、查看器、ZIP、单文件、JSON、时间戳文件夹）

**Files:**
- Create: `src/export/store.js`、`src/export/viewer.js`、`src/export/zip.js`、`src/export/single.js`、`src/export/index.js`
- Test: `test/unit/zip.test.js`、`test/unit/export.test.js`

**Interfaces:**

1) `src/export/store.js`：
```js
function walkStore(runtimeDir, opts = {}) // 返回 { data, files }
```
- 扫描 `path.join(runtimeDir,'out')` 下的年份目录（/^\d{4}$/）与 `feed|album|board` 子目录；每个条目目录读 `meta.json`，缺 meta 或坏 JSON 跳过并 `opts.onWarn?.(msg)`。
- 目标路径生成规则（目标相对 `存档/`，不带前导斜杠，`/` 分隔）：
  - feed 基础 `素材/${year}/说说/${feedId}`：存在 `card.png` → `卡片.png`；存在 `detail.png` → `详情.png`；`imgs/` 下除 `poster.jpg` 外的文件（没有其它图但 poster.jpg 存在时也收 poster.jpg）→ `配图/${name}`；`meta.json` → `资料.json`。`files.push({source:abs, target})`。
  - album 基础 `素材/${year}/相册/${albumId}`：`cover.jpg` → `封面.jpg`；`photos/*` → `照片/${name}`；`meta.json` → `资料.json`。
  - board 基础 `素材/${year}/留言板/m${commentId}`（目录名为 `m<commentId>` 则直接用目录名）：`card.png` → `卡片.png`；`meta.json` → `资料.json`。
- 数据 `assets` 中的路径与上述 target 对应：feed.assets={card,detail,images:[...],meta}（不存在为 null/[]）；album.assets={cover,photos:[{file:'素材/.../照片/xxx', sourceUrl, bytes}], meta}；board.assets={card,meta}。
- feed 记录：`{ id: meta.feedId || dirName, feedId, postedAt: meta.postedAt, postedAtRaw, text, device, counts: meta.counts||{}, privacy: meta.privacy ?? null, uin: meta.uin||null, comments: meta.comments||[], assets }`。
- album 记录：`{ albumId: meta.albumId || dirName, name, desc, photoCount, privacy, allowAccess, createTime, lastUpload, photoMode: meta.photoMode||'cover', photos: meta.photos||[], assets }`。
- board 记录：`{ id: dirName, commentId: meta.commentId || dirName.replace(/^m/,''), author, authorUin, floor, postedAt, postedAtRaw, text, assets }`。
- 排序：feed 按 `postedAt || postedAtRaw` 倒序（解析失败放最后）；board、album 同理（album 用 `createTime`）。
- data = `{ schema:1, title: opts.title || '我的 QQ 空间存档', generatedAt: opts.generatedAt || new Date().toISOString(), account: { uin: opts.uin || first meta.uin || null }, counts:{feed,album,board}, feed, albums, board }`。

2) `src/export/zip.js`：
- 导出 `buildZip(entries)`、`writeZip(file, entries)`、测试用 `readZip(buffer)`。
- `entries: [{ name:'存档/存档总览.html'|'存档/' (目录以 / 结尾), data: Buffer }]`；UTF-8 文件名标志 `0x0800`；使用 `zlib.deflateRawSync(data)`（compress method 8），CRC32 实现；默认 DOS 时间可用当前时间或固定 `1980-01-01`；正确写 local header、central directory、EOCD（含 ZIP64 不需要）。`readZip(buf)` 解析 central directory 并用 `zlib.inflateRawSync` 解出条目，返回 Map/数组供测试。

3) `src/export/viewer.js`：
- 导出 `renderViewerHtml(data)`（data 的 assets 已被解析成最终 URL/占位）。返回 `<!doctype html>` 完整 HTML；所有 CSS/JS 内联；数据 `<script>window.__QZ_DATA__ = ${JSON.stringify(data).replace(/</g,'\\u003c')}</script>`；标题用 `data.title` 转义。
- 功能：顶部 header（标题/账号/生成时间/计数）；tabs 说说/相册/留言板；搜索输入（匹配正文、评论、设备、标题、作者、相册名、留言）；年份选择（来自 postedAt/createTime 前 4 位）；说说列表（缩略图用 assets.card || assets.detail || assets.images[0]，正文、时间、设备、评论数；点击打开 modal/detail：大图、完整正文、评论列表、配图画廊）；相册卡片（封面 + 名称 + 照片数 + 时间；点开照片网格，支持 lightbox 上一张/下一张/关闭/ESC）；留言板列表（卡片图与正文信息）；空状态；缺失图片显示灰块占位（onerror 隐藏或替换）；键盘 ESC 关闭；响应式布局；`prefers-color-scheme: dark` 主题；对所有插入文本用转义函数，不拼接未转义数据。
- 不要引用任何外部 URL（字体/CDN/脚本）。

4) `src/export/single.js`：
- `buildSingleHtml(data, files)`：建 `map = new Map(files.map(f => [f.target, f.source]))`；深拷贝 data 后递归遍历 assets 字段，将每个素材路径（target 形如 `素材/...`）替换为 `data:<mime>;base64,<...>`（mime 按 png/jpg/jpeg/webp/gif/svg 映射，未知默认 application/octet-stream；文件不存在保留 null/占位）；对 `photos[].file` 同样替换；然后 `renderViewerHtml(resolved)`。注意 JSON 中 `photos[].sourceUrl` 保留原地址。
- 若文件中 JS 内联数据包含 `</script>` 已由 renderViewerHtml 的 `\u003c` 替换处理。

5) `src/export/index.js`：
```js
async function exportArchive({ runtimeDir, outRoot, formats, title, now, log } = {}) // 返回 { folder, stamp, formats, files:[{format, path, bytes}], counts }
```
- `runtimeDir` 默认 `RUNTIME_DIR`；`outRoot` 默认 `settings.resolveOutDir(settings.load(runtimeDir), runtimeDir)`；`formats` 缺省 `settings.load(runtimeDir).exportFormats`；通过 `settings.normalizeFormats`，空→`['zip']`；若传入 formats 含非法项（非 string/不在集合）抛错。
- 时间戳：本地时间 `YYYY-MM-DD_HHmm`（可注入 `now` 为 Date 供测试）；输出子目录 `<outRoot>/<stamp>`，若已存在或非空（用 `fs.mkdirSync(candidate)` 捕获 EEXIST 递归）追加 `-2`、`-3`。每次调用一定新建目录。
- `walkStore(runtimeDir,{title,generatedAt:now.toISOString()})`；`counts` 全为 0 时抛 `Object.assign(new Error('没有可导出的存档数据，请先开始存档'), { code:'EMPTY' })`。
- zip：系统临时目录 `fs.mkdtempSync(path.join(os.tmpdir(),'qzshot-export-'))` 下建 `存档/`：写 `存档总览.html`（`renderViewerHtml(data)`，assets 仍旧是 `素材/...` 相对路径）、复制 `files` 到 `存档/<target>`、写 `存档/存档数据.json`（`JSON.stringify(data,null,2)`）；entries 含 `存档/` 目录；`writeZip(path.join(outSub, \`QQ空间存档_文件夹版_${stamp}.zip\`))`；finally 删除临时目录。
- single：`buildSingleHtml(data, files)` → `QQ空间存档_单文件_${stamp}.html`。
- json：写 `QQ空间存档_数据_${stamp}.json`（`JSON.stringify(data,null,2)`）。
- 返回 `files` 数组包含绝对路径、bytes、format。确保输出目录只有成品文件（无临时残留）。

- [ ] **Step 1: 写测试** `test/unit/zip.test.js`：
```js
const test = require('node:test'); const assert = require('node:assert'); const path = require('node:path');
const { buildZip, writeZip, readZip } = require('../../src/export/zip');
test('zip stores utf8 names and round-trips compressed files', () => {
  const entries = [{ name: '存档/存档总览.html', data: Buffer.from('<html>你好</html>') }, { name: '存档/素材/图片.txt', data: Buffer.from('a'.repeat(500)) }];
  const zip = buildZip(entries); const back = readZip(zip);
  const get = (n) => (back.find ? back.find((e) => e.name === n) : back.get(n));
  assert.strictEqual(get('存档/存档总览.html').data.toString('utf8'), '<html>你好</html>');
  assert.strictEqual(get('存档/素材/图片.txt').data.toString('utf8'), 'a'.repeat(500));
});
```
`test/unit/export.test.js`：在 `os.tmpdir()` 建合成 runtime：
- `out/2026/feed/f1/meta.json` + `card.png`(写极小 PNG 字节 `Buffer.from('89504e470d0a1a0a','hex')` 即可，不要求真可解码) + `detail.png` + `imgs/001.jpg` + `imgs/poster.jpg`；meta `{feedId:'f1',uin:'123456',postedAt:'2026-11-03T06:09:00+08:00',postedAtRaw:'2026年11月3日 6:09',text:'测试说说',device:'Test Phone',comments:[{author:'A',text:'评论'}],counts:{like:1,comment:1,view:null,forward:0},artifacts:{card:'card.png',detail:'detail.png'}}`
- `out/2025/album/a1/meta.json` + `cover.jpg` + `photos/001.jpg`；meta `{section:'album',albumId:'a1',name:'相册一',photoCount:2,createTime:'2025-01-02T00:00:00+08:00',photoMode:'full',photos:[{file:'photos/001.jpg',sourceUrl:'https://x/1.jpg',bytes:4}]}`
- `out/2026/board/m99/meta.json` + `card.png`；meta `{section:'board',commentId:'99',author:'B',floor:1,postedAt:'2026-10-01T10:00:00+08:00',text:'留言'}`
测试用例：
  1. `walkStore` 计数 `{feed:1,album:1,board:1}`，assets 路径符合命名（`素材/2026/说说/f1/卡片.png` 等），files.target 唯一。
  2. 默认 options（不传 formats）导出到指定 `outRoot` 临时目录：只产生一个 `YYYY-MM-DD_HHmm` 子目录，里面只有一个 `.zip`；`readZip` 含 `存档/存档总览.html`、`存档/存档数据.json`、`存档/素材/2026/说说/f1/卡片.png`、相册照片、留言板卡片；内层 JSON 解析 counts 正确；HTML 含 `window.__QZ_DATA__` 且不含 `http://`/`https://` 的 CDN `<script src`。
  3. 同一 `now` 第二次导出生成 `stamp-2` 子目录（不覆盖旧文件）。
  4. `formats:['single','json','zip']` 生成 3 个文件，文件名含 stamp；单文件 HTML 含 `data:image/png;base64,`（或 jpg），且不包含 `素材/2026/说说/f1/卡片.png` 作为 img src（素材已内嵌）；JSON parse 后 `feed[0].text === '测试说说'`。
  5. 空 runtime 抛错 code 'EMPTY'。
- [ ] **Step 2:** 先运行两个测试确认失败。
- [ ] **Step 3:** 实现 `store.js`、`zip.js`、`viewer.js`、`single.js`、`index.js`。
- [ ] **Step 4:** `node --test test/unit/zip.test.js test/unit/export.test.js` 全通过；手动查看生成的 `存档总览.html` 片段确认无外部引用。
- [ ] **Step 5:** 自检 assets 路径一致性（data 中路径 === files.target === zip 内路径去掉 `存档/`）。

---

### Task 4: 重写 CLI 与打开工具

**Files:**
- Create: `src/util/open.js`
- Modify: `src/cli.js`（整体重写）、`package.json`（scripts 增加 `test`：`node --test test/unit/`）
- Test: `test/unit/cli.test.js`（或包含在 export/web 测试内）

**Interfaces:**
- `src/util/open.js`：
```js
function openPath(target) // win32: spawn('explorer.exe',[target],{detached:true,stdio:'ignore'}).unref(); darwin: spawn('open',[target]); else spawn('xdg-open',[target])
function openUrl(url) // win32: spawn('cmd',['/c','start','',url],{detached:true,stdio:'ignore',windowsHide:true}).unref(); 其它同 openPath(url)
module.exports = { openPath, openUrl };
```
- `src/cli.js`：
  - `#!/usr/bin/env node`、`'use strict'`；`USAGE` 包含 spec §9 全部命令（中文）。
  - 命令分派 `argv[0]`；无参数或 `web|start` → `cmdWeb(rest)`；`login|logout|run|export|help|--help|-h|--version`；未知命令打印帮助并 exit 40。
  - `parseFlags(rest)` 通用，支持 `--key value` 与 `--flag`；未知 flag 抛中文错误。
  - `cmdWeb`: `const { startServer } = require('./web/server'); const s = await startServer({ port, open: !noOpen, openFn: openUrl }); console.log('控制台已启动：'+s.url); console.log('按 Ctrl+C 退出'); await new Promise(()=>{});` 进程 SIGINT 时 `s.close()` 后 exit 0。
  - `cmdLogin`: `createLogger(path.join(RUNTIME_DIR,'运行日志'), 'login-'+Date.now()); const r = await loginAndSave({ log, onProgress: ({msg})=>console.log(msg) }); console.log(\`登录成功：QQ ${r.uin}\`); return 0;` 若 `--ephemeral` 则 loginAndSave 传 ephemeral 参数（auth 支持 `ephemeral`，为真时 openSession 传 `ephemeral:true` 且不保存 cookie/账号？——设计：ephemeral 只登录不落盘，返回 uin 后退出；实现为 loginAndSave({ephemeral:true}) 跳过 saveCookies 和 settings.save）。
  - `cmdLogout`: `logout(RUNTIME_DIR); console.log('已清除登录态'); return 0;`
  - `cmdRun`: 用 settings 默认值，解析 `--section`（单个或逗号分隔合法值 feed/album/board/all）、`--mode`、`--limit`、`--slow`、`--album-mode`、`--no-export`；生成 logger；`onProgress` 打印 `[pct%] msg`；`let stopping=false; process.on('SIGINT', ()=>{ if(stopping) process.exit(130); stopping=true; console.log('正在停止…'); });` `runCapture({...opts, shouldStop:()=>stopping})`；若 `stopped` 打印 `已停止` return 130；若未 dryRun 且未 noExport 且 settings.autoExport → `exportArchive({formats: settings.exportFormats})`，打印 `已导出：<folder>` 与文件列表；打印统计。
  - `cmdExport`: 解析 `--formats`（逗号分隔，校验 zip/single/json），默认 `settings.load(RUNTIME_DIR).exportFormats`；调用 `exportArchive`；打印每个输出文件路径和大小；成功 0；`EMPTY` 错误打印中文提示返回 40（或 1）；错误码映射 exitCode||40。
  - 顶层 `main().then(code=>process.exit(code||0)).catch(err=>{...console.error('失败: '+msg); process.exit(err.exitCode || (err.code==='CANCELLED'?130:40));})`；识别浏览器关闭错误给出友好提示（沿用旧逻辑）。
- `package.json` scripts：`{ "start":"node src/cli.js", "test":"node --test test/unit/", "dist":"node scripts/build-dist.js" }`；版本可改为 `0.2.0`。

- [ ] **Step 1:** 用合成 runtime + 环境变量运行导出端到端测试（可在 `test/unit/export.test.js` 增加 spawn CLI：`QZ_RUNTIME_DIR=<tmp> QZ_OUT_DIR=<tmpOut> node src/cli.js export`，断言 stdout 含 `已导出`、输出目录有 zip；`node src/cli.js --help` stdout 含 `login`、`logout`、`run`、`export`、`web`）。
- [ ] **Step 2:** 先运行测试失败（CLI 仍旧）。
- [ ] **Step 3:** 实现 `open.js` 与 `cli.js` 重写、package.json。
- [ ] **Step 4:** 运行 `node --test test/unit/`（不包含需要真实网络的路径）全通过；`node src/cli.js --help` 与 `node src/cli.js export --formats zip`（临时目录）输出正常。
- [ ] **Step 5:** 确认 `src/cli.js` 不含 `data/` 硬编码与个人 uin。

---

### Task 5: WebUI 服务端（HTTP API + 任务状态机）

**Files:**
- Create: `src/web/tasks.js`、`src/web/server.js`
- Test: `test/unit/web.test.js`

**Interfaces:**

- `src/web/tasks.js`：
```js
function createTaskManager() {
  let current = { status: 'idle' }; let stopFlag = false;
  function isRunning(){ return current.status === 'running'; }
  function start(kind, work) {
    if (isRunning()) { const e = new Error('已有任务正在运行'); e.code = 'BUSY'; throw e; }
    stopFlag = false;
    current = { id: Date.now().toString(36), kind, status: 'running', pct: 0, msg: '', logs: [], startedAt: new Date().toISOString(), finishedAt: null, error: null, result: null };
    const emit = (p) => { if (p.pct != null) current.pct = Math.max(0, Math.min(100, Math.round(p.pct))); if (p.msg) { current.msg = p.msg; current.logs.push({ ts: new Date().toISOString(), msg: p.msg }); if (current.logs.length > 300) current.logs.shift(); } if (p.log) current.logs.push(p.log); };
    Promise.resolve().then(() => work({ emit, shouldStop: () => stopFlag })).then((result) => { current.result = result || null; if (stopFlag) { current.status = 'cancelled'; current.msg = current.msg || '已停止'; } else { current.status = 'done'; current.pct = 100; current.msg = current.msg || '完成'; } }, (err) => { const cancelled = stopFlag || (err && err.code === 'CANCELLED'); current.status = cancelled ? 'cancelled' : 'error'; current.error = cancelled ? null : String(err && err.message || err); current.msg = cancelled ? '已停止' : ('失败：' + current.error); }).finally(() => { current.finishedAt = new Date().toISOString(); stopFlag = false; });
    return snapshot();
  }
  function stop(){ if (isRunning()) stopFlag = true; return snapshot(); }
  function snapshot(){ return JSON.parse(JSON.stringify(current)); }
  return { start, stop, isRunning, snapshot };
}
module.exports = { createTaskManager };
```
- `src/web/server.js`：
```js
function createServer(opts = {}) // opts: { runtimeDir=RUNTIME_DIR, outRoot, token=randomBytes(16).toString('hex'), openReveal=true }
function startServer(opts = {}) // 调 createServer({...opts, port})，listen 127.0.0.1；返回 Promise<{ url, port, token, close }>
```
  - `createServer` 返回 `http.Server`（测试可 listen(0)）。内部 `runtimeDir`、`outRoot` 变量；`manager = createTaskManager()`；logger 到 `path.join(runtimeDir,'运行日志')`（mkdir）。
  - 静态：`GET /`（query token 可忽略校验）、`/app.js`、`/style.css` 从 `path.join(__dirname,'public')`；拒绝 `..`；Content-Type 正确；其它 404。
  - token 校验：除 `/`、`/app.js`、`/style.css`、`/favicon.ico`、`/api/media` 外，所有 `/api/*` 需要 `x-qz-token === token`，否则 401 `{error:{code:'UNAUTHORIZED',message:'token 无效'}}`。`/api/media` 需 `?t=token` 且 `p` 合法。测试 helper 可读闭包 token（createServer 返回值上挂 `token` 属性或 `server.token = token`）。
  - JSON body 解析（limit 1MB），错误 400。
  - `GET /api/status` → `{ loggedIn: Boolean(account.uin && settings.hasCookies(runtimeDir)), account, hasCookies: settings.hasCookies(runtimeDir), task: manager.snapshot(), outputDir: settings.resolveOutDir(settings.load(runtimeDir), runtimeDir), counts: {feed,album,board} }`（counts 用 walkStore，坏 meta 忽略）。注意 settings.resolveOutDir 的相对路径基准需可传 outRoot override：若 opts.outRoot 提供，则 outputDir = opts.outRoot。
  - `GET /api/settings` → `{ settings: settings.load(runtimeDir), defaults: { ...settings.DEFAULTS, outputDir: outputDirDefault }, formatOrder: settings.FORMAT_ORDER }`。
  - `POST /api/settings` body 可含 { outputDir, albumMode, slow, exportFormats, autoExport }；校验合法值；`settings.save(patch, runtimeDir)`；返回 `{settings}`。
  - `POST /api/login` → busy 409；`manager.start('login', async ({emit, shouldStop}) => { const r = await auth.loginAndSave({ log: fileLogger, onProgress: emit, shouldStop }); emit({pct:100,msg:'登录成功'}); return r; })`；返回 202 `{task: snapshot}`。
  - `POST /api/logout`：若 running 返回 409 在忙碌；否则 `auth.logout(runtimeDir)`，返回 `{ok:true}`。
  - `POST /api/run` body：`sections`（数组或 all，默认 `['feed','album','board']`）、`mode`（默认 incremental）、`limit`（可选数字）、`slow`、`albumMode`（默认 settings.albumMode）、`autoExport`（boolean 默认 settings.autoExport）；启动任务：`emit({pct:2,msg:'准备采集…'})`；`const stats = await runCapture({ ...opts, onProgress: ({pct,msg}) => emit({pct: Math.round(pct*0.9), msg}), shouldStop, logger })`；`emit({pct:90,msg:'采集完成'})`；若 autoExport 且 !stopped → `const exp = await exportArchive({ runtimeDir, outRoot: effectiveOutRoot, formats: settings.load(runtimeDir).exportFormats, log: logger }); emit({pct:100,msg:'已导出：'+path.basename(exp.folder)})`；返回 `{stats, export: exp||null}`。若 `shouldStop()` 在完成后为真仍可返回 stopped；runCapture 已处理。注意 runCapture 内部登录超时等错误会冒泡到任务状态 error。
  - `POST /api/stop` → `manager.stop()`，返回 `{task: snapshot}`。
  - `POST /api/export`：body `{formats}`（缺省 settings.exportFormats 再缺省 ['zip']；非法返回 400）；busy 409；任务：`emit({pct:5,msg:'正在整理存档…'})`；`const exp = await exportArchive({ runtimeDir, outRoot: effectiveOutRoot, formats, log: logger })`；`emit({pct:100,msg:'导出完成：'+path.basename(exp.folder)})`；返回 `{task}`。
  - `GET /api/archive`：`const {data, files} = walkStore(runtimeDir)`；构造 web data：copy data，assets 路径替换为 `/api/media?t=${token}&p=${encodeURIComponent(path.relative(runtimeDir, sourceAbs).split(path.sep).join('/'))}`（按 files target→source 映射）；未找到素材保留 null；返回 `{data: webData}`。
  - `GET /api/media`：校验 `t===token`；`p` 解码；解析 `path.resolve(runtimeDir, p)`，必须位于 `path.resolve(runtimeDir,'out') + path.sep` 下；必须是存在文件；按扩展名 MIME（png/jpg/jpeg/webp/gif/svg/html/txt/json）返回 200 及 `Cache-Control: private, max-age=60`；否则 400/403/404。
  - `GET /api/history`：扫描 effectiveOutRoot 直接子目录（名匹配时间戳）按 mtime 倒序，每个返回 `{name, path, mtime, files:[{name, bytes}]}`；总上限 100。另返回 `recentRuns`：读取 `runtimeDir/运行日志` 最新 5 个 `.log.jsonl` 的首尾或摘要 `{name, mtime}`（无需解析全部）。
  - `POST /api/reveal` body `{which}` `output`→effectiveOutRoot（mkdir 确保存在），`runtime`→runtimeDir；`opts.openReveal!==false` 时 `openPath(dir)`；返回 `{ok:true, path}`。
  - 所有错误统一 `sendJson(res, status, {error:{code,message}})`；`BUSY`→409；未处理异常 500 且打印日志，不崩溃。
  - `startServer({ port=0, open=true, openFn=openUrl, ...opts })`：createServer({...opts, token})；listen(0,'127.0.0.1') 拿端口；url=`http://127.0.0.1:${port}/?token=${token}`；若 open 调 `openFn(url)`；返回 `{url, port, token, server, close:()=>new Promise(r=>server.close(r))}`。`port` 传 0 自动。CLI 调用此函数。

- [ ] **Step 1:** 写 `test/unit/web.test.js`（`node:test`）：
  - 用合成 runtime（复用 export 测试的 fixture 构造方式，独立函数）；
  - `const server = createServer({ runtimeDir, outRoot, token:'t' })`；`listen(0,'127.0.0.1')`；用 `http`/`fetch` 访问；
  - 断言：无 token `GET /api/status` 401；带 `x-qz-token:t` 200 且 counts 为合成数量、task.status 'idle'、outputDir === outRoot；
  - `GET /` 200 返回含 `<!doctype html>`；`/app.js` 200；`/api/media?t=t&p=out/2026/feed/f1/card.png` 200 且返回 PNG 字节；`/api/media?t=t&p=../secret.txt` 403/400；
  - `POST /api/settings` 修改 albumMode/exportFormats 后 GET 回读生效；
  - `POST /api/export` `{}` → 202；轮询 `GET /api/status` 直到 task.status !== 'running'（超时 5s）→ 'done'，task.result.files 长度 1 且 `.zip`，outRoot 下出现时间戳新目录；
  - `POST /api/export` `{formats:['json','zip']}` 再导出 → result 2 个文件且顺序规范 `['zip','json']`；
  - `POST /api/export {formats:['bad']}` 400；`GET /api/archive` 200 且 data.feed[0].assets.card 以 `/api/media?` 开头；
  - `GET /api/history` 返回至少 2 个导出文件夹；
  - 结束后 close server、删除临时目录。
- [ ] **Step 2:** 运行 `node --test test/unit/web.test.js` 先失败。
- [ ] **Step 3:** 实现 `tasks.js`、`server.js`（参考 spec §10 与上述接口）。`server.js` 顶部 require：`settings, walkStore, exportArchive, runCapture, auth, settings, openPath, openUrl`；注意 `createServer` 测试不需要真实浏览器/网络：worker 中 require 的模块不会启动浏览器。
- [ ] **Step 4:** 运行测试全通过；`node -e "require('./src/web/server')"` 无错。
- [ ] **Step 5:** 用 `node src/cli.js web --no-open --port 0` 启动并 curl `/api/status`（不带 token 401，带 token 200），Ctrl+C 退出；不调用 run/login。

---

### Task 6: WebUI 前端 SPA（9 个导航页）

**Files:**
- Create: `src/web/public/index.html`、`src/web/public/app.js`、`src/web/public/style.css`
- Test: `test/ui-smoke.js`（可选，无头 Chrome 对本地合成服务；若环境不允许可改为静态断言脚本）

**Interfaces / 要求：**
- `index.html`：`<meta charset="utf-8">`、viewport、title `qzshot · QQ空间存档`；链接 `/style.css`、`<script src="/app.js" defer></script>`；仅 `<div id="app">`（JS 渲染全部视图），不引入任何外部资源。
- `app.js`：
  - Token：`const token = new URLSearchParams(location.search).get('token') || sessionStorage.getItem('qz_token') || ''; if (token) sessionStorage.setItem('qz_token', token);` 所有 API `fetch(path, { headers: { 'X-QZ-Token': token, ...(body?{'Content-Type':'application/json'}:{}) }, body: body?JSON.stringify(body):undefined })`；401 时显示错误提示。
  - 状态：`state = { page:'dashboard', status:null, settings:null, archive:null, history:null, taskTimer:null }`；路由可用 hash（`#/dashboard` 等）便于刷新保留；导航 9 项与 spec 一致，图标可用内联 SVG/emoji 字符；每项 `data-page`。
  - 轮询：`loadStatus()` 拉 `/api/status`；任务 running 时 1s 刷新，否则 5s 空闲定时；到 done/error 时刷新仪表盘计数/history。
  - 页面实现：
    - 仪表盘：账号/登录状态（已登录 QQ xxxx / 未登录）、计数（说说/相册/留言板）、输出目录、最近任务状态、快捷按钮（扫码登录→login 页、开始存档→capture 页、手动导出→export 页、打开输出文件夹→reveal output）。
    - 登录：状态 + 大按钮「扫码登录」→ POST `/api/login` → 切到任务页显示进度；提示“将弹出 Chrome 窗口，请用手机 QQ 扫码”；「退出登录」→ POST `/api/logout`。
    - 开始存档：复选框 说说/相册/留言板（默认全选）；模式 select 增量存档 incremental / 重新采集全部 fresh / 只补说说详情 detail；条数 input（空=不限）；速度 select/数字（默认1）；相册策略 select：`full`「全部信息 + 全部原图（默认）」/`cover`「仅封面 + 信息」/`info`「仅信息」；当 album 选项勾选且策略为 full 时显示小字提示：`默认下载相册全部原图，占空间较多；可切换为仅封面或仅信息。`；开始按钮 POST `/api/run` → 任务页；运行中禁用。
    - 任务：进度条、百分比、状态文字、日志滚动区（最新在下）、停止按钮（running 时可用）POST `/api/stop`；完成时若 result.export 显示导出文件夹和「打开输出文件夹」；失败显示错误。
    - 浏览存档：GET `/api/archive`；tabs 说说/相册/留言板；搜索框；卡片/网格；说说点击打开详情 modal（图片、正文、评论、配图）；相册点击打开照片网格 + lightbox；留言板卡片；素材 URL 来自数据；空状态引导去开始存档。
    - 导出：复选框固定顺序（HTML 中顺序）：`zip` 文件夹版 ZIP（第一位，`checked`，旁注「默认，一次性完整打包」）、`single` 单文件 HTML、`json` 存档数据 JSON；初始只勾 zip。按钮「开始导出」→ POST `/api/export` body `{formats}`（按 DOM 顺序读取勾选）→ 任务页/或在该页显示结果（切任务页）。说明：每次导出在总输出目录新建时间戳子文件夹。
    - 设置：表单 outputDir（placeholder 默认路径）、albumMode、slow、autoExport checkbox、保存 POST `/api/settings`；按钮打开输出文件夹/运行数据目录（POST `/api/reveal`）。
    - 历史与日志：GET `/api/history`，导出文件夹表格（名称/时间/文件列表/大小），最近运行记录；按钮刷新。
    - 帮助：快速上手 5 步、三种导出格式说明、相册策略说明、FAQ（二维码在哪里、登录态过期、导出文件在哪、绿色包移动、空间占用）、已知限制（仅只读、非手机版观感、相册原图抓取依赖页面结构、未提供 Docker/定时）。
  - 渲染安全：所有来自 API 的数据用 `esc()` 转义后插入 innerHTML 或使用 textContent；图片 URL 已由服务器生成（/api/media）并 token；src 拼接安全。
  - 顶部条：当前页面标题 + 小型任务状态（运行中显示进度与跳转任务页按钮）。
- `style.css`：现代干净风格（系统字体栈、浅色/深色变量、卡片圆角与细边框、侧边栏导航、激活态、响应式 <900px 折叠顶部横向导航、进度条、表格、modal/lightbox、按钮主次样式），不使用外部字体/图标库。
- [ ] **Step 1:** 写界面骨架与全部页面渲染逻辑。
- [ ] **Step 2:** 启动本地合成 server：创建临时 runtime 合成 fixture 与 outRoot，`node -e` 启动 createServer 监听 127.0.0.1:0，打印 URL；用环境变量或小脚本。写 `test/ui-smoke.js` 用 `playwright-core` `chromium.launch({channel:'chrome', headless:true})` 打开 `http://127.0.0.1:<port>/?token=t`：断言 `nav [data-page]` 数量 ≥ 9 且包含文字 仪表盘/登录/开始存档/任务/浏览存档/导出/设置/历史与日志/帮助；切到导出页断言 checkbox 顺序为 zip,single,json 且仅 zip checked；切到开始存档页断言相册 select 值为 full 且页面文本含「默认下载相册全部原图」；切到浏览存档断言合成 feed 文本出现；可截图保存到临时目录并删除；停止 server。若本机无 Chrome 可运行 `channel` 替代？优先沿用现有 Playwright 用法（channel:'chrome'）。
- [ ] **Step 3:** 运行 `node test/ui-smoke.js` 通过；检查 console 无未捕获错误。
- [ ] **Step 4:** 手动静态检查：所有 9 页可达、无外链、导出默认仅 zip、相册默认 full 与提示文字、token 头逻辑。
- [ ] **Step 5:** 确认未启动真实 QZone 访问（测试只请求本地 127.0.0.1）。

---

### Task 7: 打包、文档与最终验证

**Files:**
- Modify: `scripts/build-dist.js`、`config/default.json`、`package.json`、`.gitignore`
- Rewrite: `使用教程.md`（根）、`README.md`
- Test: 全量离线验证 + 绿色包结构检查

**Interfaces / 细节：**
- `scripts/build-dist.js`：重建 `dist/qzshot/`：删除旧 dist 目标；复制：
  - 本机 Node 可执行文件与同目录 DLL/辅助文件（现有实现已有，沿用并保证 node.exe 存在）；
  - `app/`：`package.json`、`config/default.json`（不复制 local.json）、`src/` 全部（含 `web/public`）、`node_modules/playwright-core`、`README.md`、`使用教程.md`（从根复制）；
  - `启动.bat`：
    ```bat
    @echo off
    chcp 65001 >nul
    cd /d "%~dp0app"
    "%~dp0node.exe" src\cli.js
    pause
    ```
  - `说明.txt`：说明双击 `启动.bat`，扫码登录；输出在 `QQ空间存档\<时间戳>\`；运行数据在 `运行数据\`；不需要安装 Node。
  - **不复制**：`test/`、`scripts/`、`node_modules` 其余包、`运行数据/`、`QQ空间存档/`、`config/local.json`、`.dsh-progress/`、`docs/`。
  - 确保复制后 `dist/qzshot/app/src/web/public/{index.html,app.js,style.css}` 存在；构建结束打印文件数与大小。
- `config/default.json`：保留 `uin:"", urls, timing, capture, retry, archive`；删除 `detailUrlTemplates`、`desktop`、`mobile`（未使用）；`capture.types` 保持。`loadConfig` 不再读 local.json。
- `使用教程.md`（根，简体中文，直白完整）：
  - qzshot 是什么、能做什么（说说/相册/留言板、离线查看、三种导出）；
  - 绿色包使用：解压→双击 `启动.bat`→自动打开控制台（http://127.0.0.1:端口/?token=...）；
  - 首次使用 5 步：扫码登录（Chrome 窗口里手机 QQ 扫码，自动识别 QQ 号）→ 开始存档（勾分区、选模式、相册默认全量原图及提示）→ 看任务进度 → 浏览存档 → 导出（默认只勾文件夹版 ZIP）；
  - 导出格式与输出结构：`QQ空间存档/<YYYY-MM-DD_HHmm>/QQ空间存档_文件夹版_<stamp>.zip`（含 `存档/存档总览.html`、`存档/素材/...`、`存档/存档数据.json`）、单文件 HTML、数据 JSON；如何打开查看器（解压 ZIP 后双击 `存档/存档总览.html`，或直接双击单文件 HTML）；
  - 相册策略：默认全部原图（占空间）、仅封面+信息、仅信息；
  - 命令行用法（所有子命令与选项、示例）；
  - 目录说明（`QQ空间存档/` 成品、`运行数据/` 工作数据、设置输出目录）；
  - 登录态/退出登录/过期重登；绿色包可整体移动；换电脑自带数据可复制 `运行数据/`；
  - 常见问题（二维码在哪、登录后没反应、页面结构改版、相册原图抓取说明/失败项、杀软对 Chrome 自动化的误报、空间占用、备份建议）；
  - 已知限制（只读存档、桌面网页版截图、原始页面结构依赖选择器、相册原图抓取按运行期页面结构探测、导出暂只有 zip/single/json，JSON 可扩展 CSV/Excel/TXT）。
- `README.md`（简体中文，开发/项目视角）：项目简介、功能清单、快速开始（绿色包/源码）、目录结构、工作流程、CLI 参考、输出与数据格式（ZIP 结构、JSON schema、设置默认值）、WebUI 页面说明、测试与验证（`npm test`、`node test/ui-smoke.js`，仅合成数据，无真实网络测试）、打包（`npm run dist`）、配置（config/default.json、环境变量 QZ_RUNTIME_DIR/QZ_OUT_DIR/QZ_MAX_PAGES/QZ_ALBUM_MAX_PAGES）、已知限制、清理/隐私说明。
- 测试与验证：
  - [ ] `npm test`（`node --test test/unit/`）全部通过；`node test/ui-smoke.js` 通过。
  - [ ] 对合成 runtime 依次运行 CLI：`login` 不测试真实网络（只测 help/logout）、`export` 三种格式、`qzshot --help`。
  - [ ] `npm run dist`；检查 `dist/qzshot/node.exe`、`启动.bat`、`说明.txt`、`app/src/cli.js`、`app/src/web/public/index.html`、`app/node_modules/playwright-core`、`app/README.md`、`app/使用教程.md` 存在；`dist/qzshot/app/config/local.json`、`dist/qzshot/app/test`、`dist/qzshot/app/运行数据`、`dist/qzshot/app/QQ空间存档` 不存在（或为不含个人数据的空占位）。
  - [ ] 扫描整个工作区与 dist 确认无真实 QQ 号（如 `123456789`）、无 `data/`、无 `.dsh-progress`、无 cookie 文件；`grep -rn "123456789" . --exclude-dir=node_modules --exclude-dir=dist` 为空。
  - [ ] 删除测试生成的临时目录（只删除 os.tmpdir 下自己建的临时目录，不删用户目录）。
- [ ] **Step 1-3:** 重写 build-dist、config/default.json、README、使用教程。
- [ ] **Step 4:** 全量运行 `npm test`、UI 冒烟、构建、dist 检查与个人数据扫描；修复所有失败后再复跑。
- [ ] **Step 5:** 最终自检：不使用 git commit/push；不启动真实账号采集。

---

## 自检清单（写完计划后执行）

- [x] Spec §1-§13 每项均有对应 Task（CLI→T4，登录→T2, Web→T5/6，导出→T3，采集+相册→T2，清理→T0/T7，打包文档→T7）。
- [x] 无 TBD/TODO 占位步骤；接口名、字段名、默认值在各 Task 间一致。
- [x] 默认顺序与规则：`FORMAT_ORDER=['zip','single','json']`、默认 `['zip']`、相册 `albumMode='full'`、导出新建 `<stamp>` 子目录（重名 `-2`）。
- [x] 全部测试仅使用合成的临时数据；无真实 QZone 网络请求/账号测试。
