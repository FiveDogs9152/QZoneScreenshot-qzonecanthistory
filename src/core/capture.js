'use strict';
const fs = require('fs');
const path = require('path');
const { loadConfig, RUNTIME_DIR } = require('../config');
const { createLogger } = require('../util/log');
const { nowIso, dateStamp, yearOf, parseTimeValue } = require('../util/time');
const { openSession } = require('../session/browser');
const { ensureLoggedIn } = require('../session/login');
const { collectFeed } = require('../collect/feed');
const api = require('../qzone/api');
const { apiItem, apiDetail } = require('../collect/qzone-normalize');
const { shotItem, shotFullpage, ensureDir } = require('../capture/shot');
const { captureDetail } = require('../capture/detail');
const { buildMeta, isDetailArchived, detailCompleteness } = require('../capture/meta');
const { captureAlbums } = require('../capture/album');
const { captureBoard } = require('../capture/board');
const paths = require('../store/paths');
const manifest = require('../store/manifest');
const state = require('../store/state');
const settings = require('../store/settings');
const { acquireRunLock, RequestGovernor } = require('./governor');
const { RecoveryPolicy, CancelledError } = require('./recovery');
const { buildRetryPlan, loadRecoveryConfig } = require('./recovery-plan');
const {
  createReport, mergeSection, finalizeReport, writeReport, pushIssue,
} = require('./report');
const { downloadMedia } = require('./media');
const { sanitizeUrl } = require('../util/url');

const ALL_SECTIONS = ['feed', 'album', 'board'];
const MODES = ['incremental', 'fresh', 'detail', 'retry'];
const ALBUM_MODES = ['full', 'cover', 'info'];

function normalizeSections(input) {
  if (input == null || input === '' || input === 'all') return ALL_SECTIONS.slice();
  const rawList = Array.isArray(input) ? input : String(input).split(',');
  const list = rawList
    .map((s) => (typeof s === 'string' ? s.trim() : s))
    .filter((s) => s !== '' && s != null);
  if (!list.length) return ALL_SECTIONS.slice();
  if (list.includes('all')) return ALL_SECTIONS.slice();
  const invalid = list.filter((s) => !ALL_SECTIONS.includes(s));
  if (invalid.length) {
    throw Object.assign(
      new Error(`无效的 sections：${invalid.join('、')}（可选值：feed、album、board、all）`),
      { exitCode: 40 },
    );
  }
  return ALL_SECTIONS.filter((s) => list.includes(s));
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function writeJson(file, data) {
  ensureDir(file);
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function relRuntime(dir, runtimeDir = RUNTIME_DIR) {
  return path.relative(runtimeDir, dir).replace(/\\/g, '/');
}

// 分区结论：列表翻完还不够——只要本分区攒下了 blocking issue（某条截图/配图挂了），
// 结论就必须是 partial，否则报告会说 complete 而用户少了东西。
function sectionCompleteness(report, name, listComplete) {
  const sec = report.sections[name];
  const blocking = Boolean(sec && (sec.issues || []).some((i) => i.severity === 'blocking'));
  return listComplete && !blocking ? 'complete' : 'partial';
}

// 每张配图都是一个独立"叶子动作"：走 policy 重试、走 governor 排队与 mediaPause。
// 单张失败不再整体中断——记 blocking issue，files 位置留 null 保持序号对齐。
async function downloadImages(context, urls, dir, log, opts = {}) {
  const files = [];
  const issues = [];
  if (!urls.length) return { files, issues };
  ensureDir(path.join(dir, 'x'));
  for (let i = 0; i < urls.length; i++) {
    if (opts.shouldStop && opts.shouldStop()) throw new CancelledError();
    const file = path.join(dir, String(i + 1).padStart(3, '0') + '.jpg');
    const task = async () => {
      const r = await downloadMedia({
        url: urls[i],
        targetPath: file,
        kind: 'image',
        fetchImpl: opts.fetchImpl || globalThis.fetch,
        timeoutMs: (opts.downloadTimeoutSec || 300) * 1000,
        shouldStop: opts.shouldStop,
      });
      if (!r.ok) {
        throw Object.assign(new Error(r.message), {
          code: r.kind === 'media_missing' ? 'MEDIA_MISSING' : 'DOWNLOAD_INVALID',
          kind: r.kind,
        });
      }
      return r;
    };
    try {
      const r = opts.policy
        ? await opts.policy.execute(task, { stage: 'feed-media', section: 'feed', itemId: opts.itemId })
        : { ok: true, value: await task() };
      if (r.ok) {
        files.push(file);
        if (files.filter(Boolean).length === 1) fs.copyFileSync(file, path.join(dir, 'poster.jpg'));
      } else {
        files.push(null);
        if (r.issue) issues.push(r.issue);
        log.warn('配图下载失败', { url: sanitizeUrl(urls[i]), kind: r.kind });
      }
    } catch (e) {
      if (e instanceof CancelledError || e.code === 'cancelled') throw e;
      files.push(null);
      issues.push({
        stage: 'feed-media', kind: e.kind || e.code || 'unknown',
        message: e.message, severity: 'blocking', retryable: true,
      });
      log.warn('配图下载失败', { url: sanitizeUrl(urls[i]), error: e.message });
    }
    if (opts.governor) await opts.governor.pause('media', { section: 'feed', itemId: opts.itemId });
  }
  return { files, issues };
}

async function runCapture(opts = {}) {
  const deps = opts.deps || {};
  const runtimeDir = opts.runtimeDir || RUNTIME_DIR;
  const doOpenSession = deps.openSession || openSession;
  const doEnsureLoggedIn = deps.ensureLoggedIn || ensureLoggedIn;
  const apiClient = deps.api || api;
  const doCaptureDetail = deps.captureDetail || captureDetail;
  const doShotItem = deps.shotItem || shotItem;
  const doShotFullpage = deps.shotFullpage || shotFullpage;
  const doDownloadImages = deps.downloadImages || downloadImages;
  const out = path.join(runtimeDir, 'out');
  const runDir = path.join(runtimeDir, '运行日志');

  const saved = settings.load(runtimeDir);
  const cfg = loadConfig();
  cfg.uin = opts.uin || saved.account.uin || cfg.uin || '';
  const slowRaw = Number(opts.slow);
  cfg.slow = Number.isFinite(slowRaw) && slowRaw > 0 ? slowRaw : (saved.slow || 1);
  const mode = MODES.includes(opts.mode) ? opts.mode : 'incremental';
  const sections = normalizeSections(opts.sections);
  const albumModeRaw = opts.albumMode || saved.albumMode || 'full';
  const albumMode = ALBUM_MODES.includes(albumModeRaw) ? albumModeRaw : 'full';
  const limitRaw = Number(opts.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 0;

  const stats = { feed: 0, detail: 0, failed: 0, fullpageParts: 0, album: 0, board: 0, photos: 0, skipped: 0 };
  let stopped = false;
  let cookies = 0;
  const sectionErrors = [];

  if (opts.dryRun) {
    // dry-run 只打印计划：不创建 logger、日志目录或任何文件，也不启动浏览器
    const iso = nowIso();
    const plan = {
      uin: cfg.uin || null,
      sections,
      mode,
      albumMode,
      limit,
      feedRoot: sections.includes('feed') ? paths.feedRoot(out, iso) : null,
      albumRoot: sections.includes('album') ? paths.albumRoot(out, iso) : null,
      boardRoot: sections.includes('board') ? path.join(out, String(yearOf(iso)), 'board') : null,
    };
    console.log('[dry-run] 仅打印计划，不启动浏览器、不创建日志或写入文件');
    for (const [key, value] of Object.entries(plan)) {
      const shown = value === null ? 'null' : (typeof value === 'string' ? value : JSON.stringify(value));
      console.log(`[dry-run] ${key}: ${shown}`);
    }
    if (typeof opts.onProgress === 'function') opts.onProgress({ pct: 100, msg: 'dry-run 完成' });
    return { stats, stopped, logFile: null, uin: cfg.uin, sectionErrors: [] };
  }

  const runId = dateStamp(nowIso()) + '-' + String(Date.now()).slice(-6);
  const log = opts.logger || createLogger(runDir, runId);
  const logFile = log.file || null;
  log.info('启动', { uin: cfg.uin || null, sections, mode, albumMode, limit, out });

  // 恢复参数：默认值 ← config/default.json ← 用户已保存设置，逐层覆盖。
  const recCfg = loadRecoveryConfig(cfg, saved);
  cfg.timing = { ...cfg.timing, mediaPause: recCfg.mediaPause, phasePause: recCfg.phasePause, downloadTimeoutSec: recCfg.downloadTimeoutSec };
  cfg.recovery = recCfg.recovery;

  // 单实例锁：第二个进程直接失败，避免两个浏览器同时翻同一份列表。
  let lock = null;
  try {
    lock = acquireRunLock(runtimeDir, { runId });
  } catch (e) {
    if (e && e.code === 'RUN_LOCKED') {
      log.error('已有采集在运行', { runId, owner: (e.lock && e.lock.runId) || null });
      throw Object.assign(e, { exitCode: 90 });
    }
    throw e;
  }

  const shouldStopEarly = typeof opts.shouldStop === 'function' ? opts.shouldStop : null;
  const policy = new RecoveryPolicy({
    ...cfg.recovery,
    logger: log,
    // 结构化事件（cooldown_start/end、retry）透给调用方，WebUI 靠它做倒计时。
    onEvent: typeof opts.onEvent === 'function' ? opts.onEvent : null,
    shouldStop: () => Boolean(shouldStopEarly && shouldStopEarly()),
  });
  const governor = new RequestGovernor({
    timing: cfg.timing,
    policy,
    logger: log,
    runId,
    shouldStop: () => Boolean(shouldStopEarly && shouldStopEarly()),
  });
  const report = createReport({
    runId, mode, sections, albumMode, limit,
    startedAt: nowIso(),
    stats,
    paths: { out, log: logFile },
  });

  const st = state.load(runtimeDir);
  st.lastRun = { startedAt: nowIso() };
  state.save(st, runtimeDir);
  if (typeof opts.onProgress === 'function') opts.onProgress({ pct: 0, msg: '准备采集…' });

  let session;
  try {
    session = await doOpenSession(cfg, { headless: false, ephemeral: false, runtimeDir });
  } catch (e) {
    const message = (e && e.message) || String(e);
    log.error('浏览器启动失败', { error: message });
    state.finishRun(state.load(runtimeDir), { ...stats, cookies: 0, stopped, error: message }, runtimeDir);
    // 锁在 openSession 之前就拿到了，这条提前返回的路径必须自己释放，
    // 否则浏览器一崩，下次运行会一直被 RUN_LOCKED 挡住。
    if (lock && typeof lock.release === 'function') {
      try { lock.release(); } catch (_) { /* 释放失败不掩盖原始错误 */ }
    }
    throw e;
  }
  const context = session.context;
  log.info('浏览器已启动', { injectedCookies: session.injected, chrome: session.browser.version() });

  try {
    const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : null;
    const stopNow = () => Boolean(shouldStop && shouldStop());
    let lastPct = 0;
    const progress = (pct, msg) => {
      const n = Number(pct);
      if (Number.isFinite(n)) lastPct = Math.max(lastPct, Math.min(100, Math.max(0, n)));
      if (typeof opts.onProgress === 'function') opts.onProgress({ pct: lastPct, msg });
    };
    const stageSections = mode === 'detail'
      ? sections.filter((s) => s === 'feed')
      : sections.filter((s) => ALL_SECTIONS.includes(s));
    const stageSize = stageSections.length ? 100 / stageSections.length : 100;
    const stageProgress = (stage) => (pctOrObj, maybeMsg) => {
      const idx = stageSections.indexOf(stage);
      if (idx < 0) return;
      const isObj = pctOrObj && typeof pctOrObj === 'object';
      const raw = Number(isObj ? pctOrObj.pct : pctOrObj);
      const msg = isObj ? pctOrObj.msg : maybeMsg;
      const fraction = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 0;
      // 每个分区占一个区间并封顶 99，最终完成时再统一给 100
      const mapped = Math.min(99, Math.round(idx * stageSize + (stageSize * fraction) / 100));
      progress(mapped, msg);
    };
    const feedProgress = stageProgress('feed');
    const albumProgress = stageProgress('album');

    let login = null;
    try {
      login = await doEnsureLoggedIn(context, cfg, log, { shouldStop });
    } catch (e) {
      if (e && e.code === 'CANCELLED') {
        stopped = true;
        log.info('已按请求停止');
      } else {
        throw e;
      }
    }

    if (login) {
      cfg.uin = login.uin;
      const page = login.page;
      await page.bringToFront().catch(() => {});
      cookies = await session.saveCookies(runtimeDir);
      settings.save({ account: { uin: cfg.uin, loginAt: nowIso() } }, runtimeDir);
      log.info(`已登录 QQ ${cfg.uin}`);
      const env = {
        ua: await page.evaluate(() => navigator.userAgent),
        viewport: '1440x900', dpr: 1, chrome: session.browser.version(),
      };
      cfg._ua = env.ua;
      const apiCtx = { runtimeDir, cookies: api.cookiesFromRuntime(runtimeDir) };

      // 只读接口补全精确时间、完整正文换行、评论及回复；失败时保留 DOM 结果并加 warning。
      async function enrichDetailWithApi(it, base) {
        if (!apiCtx.cookies || !Object.keys(apiCtx.cookies).length) return base;
        try {
          const raw = await apiClient.fetchFeedDetail(cfg.uin, it.feedId, { ...apiCtx, shouldStop: stopNow });
          const d = apiDetail(raw);
          const keepIssues = (base && Array.isArray(base.issues) ? base.issues : [])
            .filter((i) => i && i.kind !== 'comment_time_unknown' && i.kind !== 'detail_parse_failed');
          return {
            ...(base || {}),
            parsed: d.parsed,
            comments: d.comments,
            commentsState: d.commentsState || 'complete',
            mismatch: false,
            issues: [...keepIssues, ...d.issues],
            apiEnriched: true,
          };
        } catch (e) {
          if (e && (e.code === 'CANCELLED' || e.code === 'cancelled')) throw e;
          log.warn('只读API详情失败，保留页面解析', { feedId: it.feedId, error: e.message });
          return {
            ...(base || {}),
            issues: [...((base && base.issues) || []), {
              kind: 'api_detail_failed', severity: 'warning', stage: 'detail',
              message: `只读API详情失败：${e.message}`, retryable: false,
            }],
          };
        }
      }

      const isDetailedArchived = (it, prev, requireDetailFile) => {
        const iso = it.postedAt || nowIso();
        const detailFile = paths.detailShot(out, iso, it.feedId);
        const hasFile = (m) => isDetailArchived(m) && (!requireDetailFile || fs.existsSync(detailFile));
        if (hasFile(prev)) return true;
        return hasFile(readJson(paths.metaFile(out, iso, it.feedId)));
      };

      /** 单条：详情 → 卡片 → 配图 → meta → manifest。必须在所在页仍显示时调用。 */
      async function captureOne(it, frame, existingDetailMode = false) {
        const iso = it.postedAt || nowIso();
        const dir = paths.feedDir(out, iso, it.feedId);
        const cardFile = paths.cardShot(out, iso, it.feedId);
        const detailFile = paths.detailShot(out, iso, it.feedId);
        const imgDir = paths.imgsDir(out, iso, it.feedId);
        const metaFile = paths.metaFile(out, iso, it.feedId);

        let detail = null;
        const prevMeta = existingDetailMode ? readJson(metaFile) : null;
        if (existingDetailMode && isDetailArchived(prevMeta) && fs.existsSync(detailFile)) {
          // 保留已有详情，不重开详情页
          detail = { ok: true, parsed: null, comments: prevMeta.comments || [], mismatch: false };
        } else {
          detail = await doCaptureDetail(context, cfg, it, detailFile, log);
          detail = await enrichDetailWithApi(it, detail);
          if (detail.ok) stats.detail++; else stats.failed++;
        }

        if (frame) await doShotItem(frame, it.feedId, cardFile, log);
        else if (detail && detail.ok && fs.existsSync(detailFile)) {
          try { fs.mkdirSync(path.dirname(cardFile), { recursive: true }); fs.copyFileSync(detailFile, cardFile); } catch (_) {}
        }
        // 用 imageSources（含签名原始 URL）下载；imageUrls 是脱敏后的展示用串，签名已剥离。
        const imgSources = it.imageSources || it.imageUrls || [];
        const dl = (cfg.capture.types.includes('imgs') && imgSources.length)
          ? await doDownloadImages(context, imgSources, imgDir, log, {
            policy, governor, shouldStop: stopNow, itemId: it.feedId,
            downloadTimeoutSec: cfg.timing.downloadTimeoutSec,
          })
          : { files: [], issues: [] };
        const imageFiles = dl.files;
        const meta = buildMeta(it, {
          uin: cfg.uin, dir,
          files: {
            card: cardFile,
            detail: detail && detail.ok ? detailFile : null,
          },
          detail, comments: (detail && detail.comments) || [], imageFiles,
          imageIssues: dl.issues,
          ua: env.ua, viewport: env.viewport, dpr: env.dpr, chrome: env.chrome,
        });
        for (const i of meta.issues) pushIssue(report, i);
        writeJson(metaFile, meta);
        manifest.append({
          feedId: it.feedId, section: 'feed', status: meta.status,
          postedAt: meta.postedAt, postedAtRaw: meta.postedAtRaw, text: (meta.text || '').slice(0, 200),
          device: meta.device, like: meta.counts.like, comment: meta.counts.comment,
          dir: relRuntime(dir, runtimeDir), capturedAt: meta.capturedAt,
        });
        stats.feed++;
        log.info('已存档', { feedId: it.feedId, postedAt: meta.postedAtRaw, detail: Boolean(detail && detail.ok) });
        return meta;
      }

      /** 补详情模式：只截 detail.png，合并已有 meta（不重截 card、不下载配图）。 */
      async function captureDetailOnly(it, idx) {
        const iso = it.postedAt || nowIso();
        const dir = paths.feedDir(out, iso, it.feedId);
        const detailFile = paths.detailShot(out, iso, it.feedId);
        const metaFile = paths.metaFile(out, iso, it.feedId);
        const detail = await enrichDetailWithApi(it, await doCaptureDetail(context, cfg, it, detailFile, log));
        if (!detail.ok) {
          stats.failed++;
          return false;
        }
        const existing = readJson(metaFile);
        let meta;
        if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
          meta = existing;
          const d = detail.parsed || null;
          if (d) {
            if (d.postedTime) {
              meta.postedTime = parseTimeValue(d.postedTime, { origin: 'feed' });
              meta.postedAt = meta.postedTime.at;
              meta.postedAtSource = d.postedAtSource || 'detail';
            } else if (d.postedAt) { meta.postedAt = d.postedAt; meta.postedAtSource = 'detail'; }
            if (d.postedAtRaw) meta.postedAtRaw = d.postedAtRaw;
            if (d.text) meta.text = d.text;
            if (d.device) meta.device = d.device;
            if (d.visibility) meta.visibility = d.visibility;
            if (d.counts) {
              const counts = { ...(meta.counts || {}) };
              if (d.counts.like != null) counts.like = d.counts.like;
              if (Number.isFinite(Number(d.counts.comment)) && Number(d.counts.comment) > 0) counts.comment = Number(d.counts.comment);
              if (d.counts.forward != null) counts.forward = d.counts.forward;
              if (d.counts.view != null) counts.view = d.counts.view;
              meta.counts = counts;
            }
          }
          meta.flags = {
            ...(meta.flags || {}),
            expanded: d && d.hasMore != null ? Boolean(d.hasMore) : Boolean(meta.flags && meta.flags.expanded),
            detailMismatch: Boolean(detail.mismatch),
            detailFallback: false,
          };
          meta.artifacts = { ...(meta.artifacts || {}), detail: 'detail.png' };
          const prevComments = Array.isArray(meta.comments) ? meta.comments : [];
          if (Array.isArray(detail.comments) && detail.comments.length > 0) {
            meta.comments = detail.comments;
            meta.flags.commentsKept = false;
          } else {
            // 详情页未解析出评论（空数组/undefined）时保留已有评论，避免数据丢失
            meta.comments = prevComments;
            meta.flags.commentsKept = prevComments.length > 0;
            log.warn('详情页未解析到评论，保留已有评论', { feedId: it.feedId, kept: prevComments.length });
          }
          meta.schemaVersion = 2;
          if (detail.commentsState) meta.commentsState = detail.commentsState;
          if (Array.isArray(detail.issues) && detail.issues.length) {
            const keep = (Array.isArray(meta.issues) ? meta.issues : []).filter((i) => i && i.kind !== 'comment_time_unknown');
            meta.issues = [...keep, ...detail.issues];
          }
          meta.completeness = detailCompleteness(detail);
          meta.status = meta.completeness === 'complete' ? 'complete' : 'partial';
        } else {
          const cardFile = paths.cardShot(out, iso, it.feedId);
          meta = buildMeta(it, {
            uin: cfg.uin, dir,
            files: { card: fs.existsSync(cardFile) ? cardFile : null, detail: detailFile },
            detail, comments: detail.comments || [], imageFiles: [],
            ua: env.ua, viewport: env.viewport, dpr: env.dpr, chrome: env.chrome,
          });
        }
        writeJson(metaFile, meta);
        manifest.append({
          feedId: it.feedId, section: 'feed', status: meta.status,
          postedAt: meta.postedAt ?? null, postedAtRaw: meta.postedAtRaw ?? null,
          text: (meta.text || '').slice(0, 200),
          device: meta.device ?? null,
          like: meta.counts ? meta.counts.like : null,
          comment: meta.counts ? meta.counts.comment : null,
          dir: relRuntime(dir, runtimeDir), capturedAt: nowIso(),
        });
        stats.detail++;
        idx.set(it.feedId, { status: 'complete' });
        log.info('详情已存档', { feedId: it.feedId, postedAt: meta.postedAtRaw ?? null, comments: (detail.comments || []).length });
        return true;
      }

      // 只读接口索引优先；接口不可用时退回浏览器列表 DOM 采集。
      async function scanFeed(page, handlers = {}) {
        try {
          const apiRes = await apiClient.fetchFeedIndex(cfg.uin, {
            ...apiCtx, shouldStop: stopNow,
            onPage: (info) => { if (typeof handlers.onInfo === 'function') handlers.onInfo({ total: info.total, collected: info.collected }); },
          });
          const items = apiRes.items.map(apiItem).filter((x) => x.feedId);
          const declaredTotal = Number(apiRes.total) || items.length;
          const declaredGap = Math.max(0, declaredTotal - items.length);
          let keepGoing = true;
          if (items.length && typeof handlers.onPage === 'function') keepGoing = await handlers.onPage(items, null, 1);
          const stopReason = stopNow() ? 'cancelled' : (keepGoing === false ? 'limit' : 'end');
          const complete = stopReason === 'end' && declaredGap === 0;
          const issues = declaredGap > 0 ? [{
            stage: 'feed', kind: 'feed_declared_gap', severity: 'blocking', retryable: true,
            message: `接口声明 ${declaredTotal} 条，采集到 ${items.length} 条`,
          }] : [];
          log.info('只读接口列表完成', { items: items.length, declaredTotal, pages: apiRes.pages, declaredGap });
          return { items, pages: apiRes.pages, declaredTotal, complete, stopReason, declaredGap, issues, source: 'api' };
        } catch (e) {
          if (e && (e.code === 'CANCELLED' || e.code === 'cancelled')) {
            return { items: [], pages: 0, declaredTotal: 0, complete: false, stopReason: 'cancelled', declaredGap: 0, issues: [] };
          }
          log.warn('只读API列表失败，降级浏览器列表', { error: e.message, code: e.code || null });
        }
        const res = await collectFeed(page, cfg, log, handlers);
        return { ...res, source: 'dom', issues: [...(res.issues || []), { stage: 'feed', kind: 'feed_api_fallback', severity: 'warning', message: '只读API失败，已降级浏览器列表', retryable: true }] };
      }

      if (sections.includes('feed')) {
        const idx = manifest.index((e) => log.warn('manifest 坏行', { error: e.message }), runtimeDir);
        let processed = 0;
        let consecFail = 0;
        let declaredTotal = 0;
        // retry 模式：先算一次重试计划，翻页时只处理计划里的条目。
        // 计划在整轮开始前固定，避免边采边改导致"越修越多"。
        const retryPlan = mode === 'retry'
          ? buildRetryPlan(out, { sections: ['feed'] })
          : null;
        const retryIds = retryPlan ? new Set(retryPlan.feed.map((x) => x.feedId)) : null;
        if (retryPlan) {
          log.info('重试计划', { feed: retryPlan.feed.length, album: retryPlan.album.length, board: retryPlan.board.length });
        }

        if (mode === 'detail') {
          feedProgress(0, '开始扫描列表（补详情）');
          const res = await scanFeed(page, {
            onInfo: (info) => { declaredTotal = info.total || 0; },
            onPage: async (batch, frame, pageNo) => {
              if (stopNow()) { stopped = true; return false; }
              if (limit && processed >= limit) return false;
              for (const it of batch) {
                if (stopNow()) { stopped = true; return false; }
                if (limit && processed >= limit) return false;
                if (retryIds && !retryIds.has(it.feedId)) { stats.skipped++; continue; }
                if (isDetailedArchived(it, idx.get(it.feedId), true)) { stats.skipped++; continue; }
                processed++;
                try {
                  await captureDetailOnly(it, idx);
                } catch (e) {
                  stats.failed++;
                  log.error('补详情失败', { feedId: it.feedId, error: e.message });
                }
                feedProgress(
                  declaredTotal ? Math.min(100, Math.round((processed / declaredTotal) * 100)) : 0,
                  `已补详情 ${processed}${declaredTotal ? '/' + declaredTotal : ''} 条（第 ${pageNo} 页）`,
                );
              }
              return true;
            },
          });
          log.info('本次处理', { listed: res.items.length, declaredTotal: res.declaredTotal, pages: res.pages, done: processed });
          mergeSection(report, 'feed', {
            execution: res.stopReason === 'cancelled' ? 'stopped' : 'finished',
            access: res.stopReason === 'blocked' ? 'blocked'
              : (res.stopReason === 'login_required' ? 'login_required' : 'ok'),
            completeness: sectionCompleteness(report, 'feed', res.complete && !res.declaredGap),
            stopReason: res.stopReason,
            declaredTotal: res.declaredTotal,
            collected: res.items.length,
            declaredGap: res.declaredGap,
            issues: res.issues || [],
          });
        } else {
          feedProgress(0, '开始扫描列表');
          const res = await scanFeed(page, {
            onInfo: (info) => { declaredTotal = info.total || 0; },
            onPage: async (batch, frame, pageNo) => {
              if (stopNow()) { stopped = true; return false; }
              if (limit && processed >= limit) return false;
              if (cfg.capture.types.includes('fullpage')) {
                const file = paths.fullpage(out, nowIso(), pageNo);
                try {
                  const r = await doShotFullpage(page, file, log);
                  stats.fullpageParts++;
                  log.info('整页截图完成', { part: pageNo, file: path.basename(file), ...r });
                } catch (e) {
                  log.warn('整页截图失败', { part: pageNo, error: e.message });
                }
              }
              for (const it of batch) {
                if (stopNow()) { stopped = true; return false; }
                if (limit && processed >= limit) return false;
                if (retryIds && !retryIds.has(it.feedId)) { stats.skipped++; continue; }
                if (mode === 'incremental' && isDetailedArchived(it, idx.get(it.feedId), false)) {
                  stats.skipped++;
                  continue;
                }
                processed++;
                try {
                  // captureOne 本身不重试（它是复合动作：详情+卡片+配图），
                  // 叶子级重试已在 captureDetail/downloadImages/shotItem 内部各自完成。
                  const meta = await governor.run(`feed.item:${it.feedId}`, () => captureOne(it, frame));
                  consecFail = 0;
                  idx.set(it.feedId, { status: meta.status });
                  await governor.pause('item', { section: 'feed', itemId: it.feedId });
                  feedProgress(
                    declaredTotal ? Math.min(100, Math.round((processed / declaredTotal) * 100)) : 0,
                    `已存档 ${processed}${declaredTotal ? '/' + declaredTotal : ''} 条（第 ${pageNo} 页）`,
                  );
                } catch (e) {
                  if (e instanceof CancelledError || e.code === 'cancelled') { stopped = true; return false; }
                  consecFail++;
                  stats.failed++;
                  pushIssue(report, {
                    stage: 'feed', kind: e.code || 'item_failed', severity: 'blocking',
                    message: e.message, retryable: true, section: 'feed', itemId: it.feedId,
                  });
                  log.error('条目失败', { feedId: it.feedId, error: e.message, consecFail });
                  if (consecFail >= cfg.retry.consecutiveFailLimit) {
                    throw Object.assign(new Error(`连续失败 ${consecFail} 次，停止`), { exitCode: 30 });
                  }
                }
              }
              return true;
            },
          });
          log.info('本次处理', { listed: res.items.length, declaredTotal: res.declaredTotal, pages: res.pages, done: processed });
          mergeSection(report, 'feed', {
            execution: res.stopReason === 'cancelled' ? 'stopped' : 'finished',
            access: res.stopReason === 'blocked' ? 'blocked'
              : (res.stopReason === 'login_required' ? 'login_required' : 'ok'),
            // retry 模式只跑子集，列表翻完不代表"全部条目都齐"，故按采集到的条目判定。
            completeness: sectionCompleteness(report, 'feed', res.complete && !res.declaredGap),
            stopReason: res.stopReason,
            declaredTotal: res.declaredTotal,
            collected: res.items.length,
            declaredGap: res.declaredGap,
            issues: res.issues || [],
          });
        }
        if (stopNow()) stopped = true;
      }

      if (!stopped && mode !== 'detail' && sections.includes('album')) {
        if (governor) await governor.pause('phase', { section: 'album' });
        try {
          // 相册内部 0–100 进度映射到所属分段并保持单调
          const albums = await captureAlbums(context, page, cfg, out, log, {
            mode: albumMode, shouldStop, onProgress: albumProgress,
            policy, governor,
          });
          for (const a of albums) {
            manifest.append({
              feedId: a.albumId, section: 'album', status: 'captured',
              postedAt: null, postedAtRaw: null, text: a.name,
              dir: relRuntime(a.dir, runtimeDir), capturedAt: nowIso(),
              photoCount: a.photoCount, photos: a.photos,
            });
          }
          stats.album += albums.length;
          stats.photos += albums.reduce((n, a) => n + (Number(a.photos) || 0), 0);
          stats.videos += albums.reduce((n, a) => n + (Number(a.videos) || 0), 0);
          const albumIssues = albums.flatMap((a) => a.issues || []);
          for (const i of albumIssues) pushIssue(report, { ...i, section: 'album' });
          mergeSection(report, 'album', {
            execution: 'finished',
            completeness: albumIssues.some((i) => i.severity === 'blocking') ? 'partial' : 'complete',
            collected: albums.length,
            issues: albumIssues,
          });
        } catch (e) {
          if (e instanceof CancelledError || e.code === 'cancelled') { stopped = true; throw e; }
          sectionErrors.push(`album: ${e.message}`);
          log.error('相册分区失败', { error: e.message });
          mergeSection(report, 'album', {
            execution: 'error',
            access: e.code === 'blocked' ? 'blocked' : 'ok',
            completeness: 'partial',
            issues: [{
              stage: 'album', kind: e.code || 'album_failed',
              severity: 'blocking', message: e.message, retryable: true,
            }],
          });
        }
        if (stopNow()) stopped = true;
      }

      if (!stopped && mode !== 'detail' && sections.includes('board')) {
        if (governor) await governor.pause('phase', { section: 'board' });
        try {
          const msgs = await captureBoard(context, page, cfg, out, log, { shouldStop, policy, governor });
          for (const m of msgs) {
            manifest.append({
              feedId: `m${m.commentId}`, section: 'board', status: 'captured',
              postedAt: m.postedAt, postedAtRaw: null, text: (m.text || '').slice(0, 200),
              dir: relRuntime(m.dir, runtimeDir), capturedAt: nowIso(), author: m.author,
            });
          }
          stats.board += msgs.length;
          const boardMeta = msgs.meta || { completeness: 'complete', issues: [] };
          for (const i of boardMeta.issues || []) pushIssue(report, { ...i, section: 'board' });
          mergeSection(report, 'board', {
            execution: 'finished',
            completeness: boardMeta.completeness || 'complete',
            collected: msgs.length,
            issues: boardMeta.issues || [],
          });
        } catch (e) {
          if (e instanceof CancelledError || e.code === 'cancelled') { stopped = true; throw e; }
          sectionErrors.push(`board: ${e.message}`);
          log.error('留言分区失败', { error: e.message });
          mergeSection(report, 'board', {
            execution: 'error',
            access: e.code === 'blocked' ? 'blocked' : 'ok',
            completeness: 'partial',
            issues: [{
              stage: 'board', kind: e.code || 'board_failed',
              severity: 'blocking', message: e.message, retryable: true,
            }],
          });
        }
        if (stopNow()) stopped = true;
      }
    }

    if (login && !stopped) cookies = await session.saveCookies(runtimeDir);
    state.finishRun(state.load(runtimeDir), {
      ...stats, cookies, stopped,
      ...(sectionErrors.length ? { errors: sectionErrors } : {}),
    }, runtimeDir);
    // 采集侧三态：执行是否走完 / 访问是否被挡 / 内容是否齐。
    const anyBlocked = Object.values(report.sections).some((s) => s.selected && s.access === 'blocked');
    const anyLogin = Object.values(report.sections).some((s) => s.selected && s.access === 'login_required');
    const allComplete = Object.values(report.sections)
      .filter((s) => s.selected)
      .every((s) => s.completeness === 'complete' && s.execution === 'finished');
    report.capture = {
      execution: stopped ? 'stopped' : 'finished',
      access: anyLogin ? 'login_required' : (anyBlocked ? 'blocked' : 'ok'),
      completeness: allComplete ? 'complete' : 'partial',
    };
    report.stats = { ...stats };
    finalizeReport(report, {});
    const reportFile = writeReport(runtimeDir, report);
    log.info('运行报告已写入', { file: path.basename(reportFile), status: report.status });
    if (stopped) {
      log.info('已停止', stats);
      progress(lastPct, '已停止');
    } else {
      log.info('完成', stats);
      progress(100, `完成：说说 ${stats.feed} 条，详情 ${stats.detail} 条，相册 ${stats.album} 个，留言 ${stats.board} 条`);
    }
    return {
      stats, stopped, logFile, uin: cfg.uin, sectionErrors,
      report, reportFile, status: report.status,
      issues: report.issues, policy: policy.snapshot(),
    };
  } catch (e) {
    const message = (e && e.message) || String(e);
    log.error('采集失败', { error: message });
    try {
      state.finishRun(state.load(runtimeDir), {
        ...stats, cookies, stopped, error: message,
        ...(sectionErrors.length ? { errors: sectionErrors } : {}),
      }, runtimeDir);
    } catch (_) { /* 状态记录失败不掩盖原始错误 */ }
    // 失败也要留报告：否则"为什么挂了"只剩一行日志。
    try {
      const cancelled = e instanceof CancelledError || e.code === 'cancelled';
      report.capture = {
        execution: cancelled ? 'stopped' : 'error',
        access: policy.isBlocked() ? 'blocked' : 'ok',
        completeness: 'partial',
      };
      report.stats = { ...stats };
      report.error = { message, code: e.code || null };
      finalizeReport(report, {});
      writeReport(runtimeDir, report);
    } catch (_) { /* 报告写入失败不掩盖原始错误 */ }
    throw e;
  } finally {
    if (lock && typeof lock.release === 'function') {
      try { lock.release(); } catch (_) { /* 释放失败不掩盖原始错误 */ }
    }
    await session.browser.close().catch(() => {});
  }
}

module.exports = { runCapture };
