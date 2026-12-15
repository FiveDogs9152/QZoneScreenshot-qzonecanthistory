'use strict';
const fs = require('fs');
const path = require('path');
const { loadConfig, RUNTIME_DIR } = require('../config');
const { createLogger } = require('../util/log');
const { nowIso, dateStamp, yearOf } = require('../util/time');
const { openSession } = require('../session/browser');
const { ensureLoggedIn } = require('../session/login');
const { collectFeed } = require('../collect/feed');
const { shotItem, shotFullpage, ensureDir } = require('../capture/shot');
const { captureDetail } = require('../capture/detail');
const { buildMeta } = require('../capture/meta');
const { captureAlbums } = require('../capture/album');
const { captureBoard } = require('../capture/board');
const paths = require('../store/paths');
const manifest = require('../store/manifest');
const state = require('../store/state');
const settings = require('../store/settings');

const ALL_SECTIONS = ['feed', 'album', 'board'];
const MODES = ['incremental', 'fresh', 'detail'];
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

function relRuntime(dir) {
  return path.relative(RUNTIME_DIR, dir).replace(/\\/g, '/');
}

async function downloadImages(context, urls, dir, log) {
  const files = [];
  if (!urls.length) return files;
  ensureDir(path.join(dir, 'x'));
  for (let i = 0; i < urls.length; i++) {
    const file = path.join(dir, String(i + 1).padStart(3, '0') + '.jpg');
    try {
      const res = await context.request.get(urls[i], { timeout: 30000 });
      if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
      fs.writeFileSync(file, await res.body());
      files.push(file);
      if (i === 0) fs.copyFileSync(file, path.join(dir, 'poster.jpg'));
    } catch (e) {
      log.warn('配图下载失败', { url: urls[i], error: e.message });
      files.push(null);
    }
  }
  return files;
}

async function runCapture(opts = {}) {
  const out = path.join(RUNTIME_DIR, 'out');
  const runDir = path.join(RUNTIME_DIR, '运行日志');

  const saved = settings.load();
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

  const st = state.load();
  st.lastRun = { startedAt: nowIso() };
  state.save(st);
  if (typeof opts.onProgress === 'function') opts.onProgress({ pct: 0, msg: '准备采集…' });

  let session;
  try {
    session = await openSession(cfg, { headless: false, ephemeral: false, runtimeDir: RUNTIME_DIR });
  } catch (e) {
    const message = (e && e.message) || String(e);
    log.error('浏览器启动失败', { error: message });
    state.finishRun(state.load(), { ...stats, cookies: 0, stopped, error: message });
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
      login = await ensureLoggedIn(context, cfg, log, { shouldStop });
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
      cookies = await session.saveCookies(RUNTIME_DIR);
      settings.save({ account: { uin: cfg.uin, loginAt: nowIso() } });
      log.info(`已登录 QQ ${cfg.uin}`);
      const env = {
        ua: await page.evaluate(() => navigator.userAgent),
        viewport: '1440x900', dpr: 1, chrome: session.browser.version(),
      };
      cfg._ua = env.ua;

      const isDetailedArchived = (it, prev, requireDetailFile) => {
        const iso = it.postedAt || nowIso();
        const detailFile = paths.detailShot(out, iso, it.feedId);
        if (prev && prev.status === 'detailed' && (!requireDetailFile || fs.existsSync(detailFile))) return true;
        const meta = readJson(paths.metaFile(out, iso, it.feedId));
        return Boolean(meta && meta.status === 'detailed' && fs.existsSync(detailFile));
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
        if (existingDetailMode && prevMeta && prevMeta.status === 'detailed' && fs.existsSync(detailFile)) {
          // 保留已有详情，不重开详情页
          detail = { ok: true, parsed: null, comments: prevMeta.comments || [], mismatch: false };
        } else {
          detail = await captureDetail(context, cfg, it, detailFile, log);
          if (detail.ok) stats.detail++; else stats.failed++;
        }

        await shotItem(frame, it.feedId, cardFile, log);
        const imageFiles = (cfg.capture.types.includes('imgs') && it.imageUrls.length)
          ? await downloadImages(context, it.imageUrls, imgDir, log) : [];
        const meta = buildMeta(it, {
          uin: cfg.uin, dir,
          files: {
            card: cardFile,
            detail: detail && detail.ok ? detailFile : null,
          },
          detail, comments: (detail && detail.comments) || [], imageFiles,
          ua: env.ua, viewport: env.viewport, dpr: env.dpr, chrome: env.chrome,
          status: detail && detail.ok ? 'detailed' : 'captured',
        });
        writeJson(metaFile, meta);
        manifest.append({
          feedId: it.feedId, section: 'feed', status: meta.status,
          postedAt: meta.postedAt, postedAtRaw: meta.postedAtRaw, text: (meta.text || '').slice(0, 200),
          device: meta.device, like: meta.counts.like, comment: meta.counts.comment,
          dir: relRuntime(dir), capturedAt: meta.capturedAt,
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
        const detail = await captureDetail(context, cfg, it, detailFile, log);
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
            if (d.postedAt) { meta.postedAt = d.postedAt; meta.postedAtSource = 'detail'; }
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
          meta.status = 'detailed';
        } else {
          const cardFile = paths.cardShot(out, iso, it.feedId);
          meta = buildMeta(it, {
            uin: cfg.uin, dir,
            files: { card: fs.existsSync(cardFile) ? cardFile : null, detail: detailFile },
            detail, comments: detail.comments || [], imageFiles: [],
            ua: env.ua, viewport: env.viewport, dpr: env.dpr, chrome: env.chrome,
            status: 'detailed',
          });
        }
        writeJson(metaFile, meta);
        manifest.append({
          feedId: it.feedId, section: 'feed', status: 'detailed',
          postedAt: meta.postedAt ?? null, postedAtRaw: meta.postedAtRaw ?? null,
          text: (meta.text || '').slice(0, 200),
          device: meta.device ?? null,
          like: meta.counts ? meta.counts.like : null,
          comment: meta.counts ? meta.counts.comment : null,
          dir: relRuntime(dir), capturedAt: nowIso(),
        });
        stats.detail++;
        idx.set(it.feedId, { status: 'detailed' });
        log.info('详情已存档', { feedId: it.feedId, postedAt: meta.postedAtRaw ?? null, comments: (detail.comments || []).length });
        return true;
      }

      if (sections.includes('feed')) {
        const idx = manifest.index((e) => log.warn('manifest 坏行', { error: e.message }));
        let processed = 0;
        let consecFail = 0;
        let declaredTotal = 0;

        if (mode === 'detail') {
          feedProgress(0, '开始扫描列表（补详情）');
          const res = await collectFeed(page, cfg, log, {
            onInfo: (info) => { declaredTotal = info.total || 0; },
            onPage: async (batch, frame, pageNo) => {
              if (stopNow()) { stopped = true; return false; }
              if (limit && processed >= limit) return false;
              for (const it of batch) {
                if (stopNow()) { stopped = true; return false; }
                if (limit && processed >= limit) return false;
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
        } else {
          feedProgress(0, '开始扫描列表');
          const res = await collectFeed(page, cfg, log, {
            onInfo: (info) => { declaredTotal = info.total || 0; },
            onPage: async (batch, frame, pageNo) => {
              if (stopNow()) { stopped = true; return false; }
              if (limit && processed >= limit) return false;
              if (cfg.capture.types.includes('fullpage')) {
                const file = paths.fullpage(out, nowIso(), pageNo);
                try {
                  const r = await shotFullpage(page, file, log);
                  stats.fullpageParts++;
                  log.info('整页截图完成', { part: pageNo, file: path.basename(file), ...r });
                } catch (e) {
                  log.warn('整页截图失败', { part: pageNo, error: e.message });
                }
              }
              for (const it of batch) {
                if (stopNow()) { stopped = true; return false; }
                if (limit && processed >= limit) return false;
                if (mode === 'incremental' && isDetailedArchived(it, idx.get(it.feedId), false)) {
                  stats.skipped++;
                  continue;
                }
                processed++;
                try {
                  const meta = await captureOne(it, frame);
                  consecFail = 0;
                  idx.set(it.feedId, { status: meta.status });
                  feedProgress(
                    declaredTotal ? Math.min(100, Math.round((processed / declaredTotal) * 100)) : 0,
                    `已存档 ${processed}${declaredTotal ? '/' + declaredTotal : ''} 条（第 ${pageNo} 页）`,
                  );
                } catch (e) {
                  consecFail++;
                  stats.failed++;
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
        }
        if (stopNow()) stopped = true;
      }

      if (!stopped && mode !== 'detail' && sections.includes('album')) {
        try {
          // 相册内部 0–100 进度映射到所属分段并保持单调
          const albums = await captureAlbums(context, page, cfg, out, log, {
            mode: albumMode, shouldStop, onProgress: albumProgress,
          });
          for (const a of albums) {
            manifest.append({
              feedId: a.albumId, section: 'album', status: 'captured',
              postedAt: null, postedAtRaw: null, text: a.name,
              dir: relRuntime(a.dir), capturedAt: nowIso(),
              photoCount: a.photoCount, photos: a.photos,
            });
          }
          stats.album += albums.length;
          stats.photos += albums.reduce((n, a) => n + (Number(a.photos) || 0), 0);
        } catch (e) {
          sectionErrors.push(`album: ${e.message}`);
          log.error('相册分区失败', { error: e.message });
        }
        if (stopNow()) stopped = true;
      }

      if (!stopped && mode !== 'detail' && sections.includes('board')) {
        try {
          const msgs = await captureBoard(context, page, cfg, out, log, { shouldStop });
          for (const m of msgs) {
            manifest.append({
              feedId: `m${m.commentId}`, section: 'board', status: 'captured',
              postedAt: m.postedAt, postedAtRaw: null, text: (m.text || '').slice(0, 200),
              dir: relRuntime(m.dir), capturedAt: nowIso(), author: m.author,
            });
          }
          stats.board += msgs.length;
        } catch (e) {
          sectionErrors.push(`board: ${e.message}`);
          log.error('留言分区失败', { error: e.message });
        }
        if (stopNow()) stopped = true;
      }
    }

    if (login && !stopped) cookies = await session.saveCookies(RUNTIME_DIR);
    state.finishRun(state.load(), {
      ...stats, cookies, stopped,
      ...(sectionErrors.length ? { errors: sectionErrors } : {}),
    });
    if (stopped) {
      log.info('已停止', stats);
      progress(lastPct, '已停止');
    } else {
      log.info('完成', stats);
      progress(100, `完成：说说 ${stats.feed} 条，详情 ${stats.detail} 条，相册 ${stats.album} 个，留言 ${stats.board} 条`);
    }
    return { stats, stopped, logFile, uin: cfg.uin, sectionErrors };
  } catch (e) {
    const message = (e && e.message) || String(e);
    log.error('采集失败', { error: message });
    try {
      state.finishRun(state.load(), {
        ...stats, cookies, stopped, error: message,
        ...(sectionErrors.length ? { errors: sectionErrors } : {}),
      });
    } catch (_) { /* 状态记录失败不掩盖原始错误 */ }
    throw e;
  } finally {
    await session.browser.close().catch(() => {});
  }
}

module.exports = { runCapture };
