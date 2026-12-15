'use strict';
const fs = require('fs');
const path = require('path');
const { waitFrame, findFrame } = require('../probe/frames');
const { parseAlbums } = require('../collect/album');
const { extractPhotoUrls, nextPageInfo } = require('../collect/album-photos');
const { pause } = require('../collect/humanize');
const { ensureDir } = require('./shot');
const paths = require('../store/paths');
const settings = require('../store/settings');
const { nowIso } = require('../util/time');

const MODES = ['full', 'cover', 'info'];

function isoFromUnix(sec) {
  if (!sec) return nowIso();
  const d = new Date(Number(sec) * 1000 + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+08:00`;
}

/** 只清理 photos/ 下未被本次 meta.photos 引用的普通文件，返回清理数量 */
function pruneAlbumPhotos(dir, photos, log, albumId) {
  const photosDir = path.join(dir, 'photos');
  let entries;
  try {
    entries = fs.readdirSync(photosDir, { withFileTypes: true });
  } catch (_) {
    return 0;
  }
  const keep = new Set();
  for (const p of photos || []) {
    const rel = String((p && p.file) || '').replace(/\\/g, '/');
    if (!rel.startsWith('photos/')) continue;
    const base = rel.slice('photos/'.length);
    if (base && !base.includes('/')) keep.add(base);
  }
  let removed = 0;
  for (const ent of entries) {
    if (!ent.isFile() || keep.has(ent.name)) continue;
    try {
      fs.rmSync(path.join(photosDir, ent.name), { force: true });
      removed++;
    } catch (_) { /* 单个清理失败不阻塞相册存档 */ }
  }
  if (removed > 0 && log && typeof log.warn === 'function') {
    log.warn('清理未引用的旧相册照片', { albumId, removed });
  }
  return removed;
}

function readMetaFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function makeStagingDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const stage = path.join(dir, `.qz-photos-stage-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(stage, { recursive: true });
  return stage;
}

/**
 * 把暂存原图提交到 photos/：先备份同名旧文件再替换，失败时回滚已放置文件并恢复备份。
 * 仅在需要清理时按 photos 引用清理旧文件；临时备份目录置于相册目录下，不进入 photos/。
 */
function commitStagedPhotos(dir, stageDir, photos, log, albumId, prune) {
  const photosDir = path.join(dir, 'photos');
  const backupDir = path.join(dir, `.qz-photos-backup-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const names = [];
  for (const p of photos || []) {
    const rel = String((p && p.file) || '').replace(/\\\\/g, '/');
    if (!rel.startsWith('photos/')) continue;
    const name = rel.slice('photos/'.length);
    if (!name || name.includes('/') || name === '.' || name === '..') continue;
    names.push(name);
  }
  if (!names.length) {
    if (prune) pruneAlbumPhotos(dir, photos, log, albumId);
    return;
  }
  fs.mkdirSync(photosDir, { recursive: true });
  const placed = [];
  const backups = [];
  let backupCreated = false;
  try {
    for (const name of names) {
      const src = path.join(stageDir, name);
      const dst = path.join(photosDir, name);
      if (!fs.existsSync(src)) throw new Error(`暂存照片缺失：${name}`);
      if (fs.existsSync(dst)) {
        if (!backupCreated) {
          fs.mkdirSync(backupDir, { recursive: true });
          backupCreated = true;
        }
        fs.copyFileSync(dst, path.join(backupDir, name));
        backups.push(name);
        fs.rmSync(dst, { force: true });
      }
      fs.renameSync(src, dst);
      placed.push(name);
    }
  } catch (e) {
    for (const name of placed) {
      try { fs.rmSync(path.join(photosDir, name), { force: true }); } catch (_) { /* 回滚尽力而为 */ }
    }
    for (const name of backups) {
      try { fs.copyFileSync(path.join(backupDir, name), path.join(photosDir, name)); } catch (_) { /* 回滚尽力而为 */ }
    }
    throw e;
  } finally {
    if (backupCreated) {
      try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (_) { /* 备份目录清理尽力而为 */ }
    }
  }
  if (prune) pruneAlbumPhotos(dir, photos, log, albumId);
}

async function fetchTo(context, url, file, log) {
  try {
    const res = await context.request.get(url, { timeout: 30000 });
    if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
    ensureDir(file);
    fs.writeFileSync(file, await res.body());
    return fs.statSync(file).size;
  } catch (e) {
    log.warn('封面下载失败', { url, error: e.message });
    return 0;
  }
}

function extFromContentType(ct) {
  const type = String(ct || '').toLowerCase();
  if (type.includes('jpeg') || type.includes('jpg')) return '.jpg';
  if (type.includes('png')) return '.png';
  if (type.includes('webp')) return '.webp';
  if (type.includes('gif')) return '.gif';
  return null;
}

function extFromUrl(url) {
  try {
    const m = /\.(jpe?g|png|webp|gif)$/i.exec(new URL(url).pathname);
    if (m) return m[1].toLowerCase() === 'jpeg' ? '.jpg' : `.${m[1].toLowerCase()}`;
  } catch (_) { /* 非法 URL 走默认扩展名 */ }
  return '.jpg';
}

/** 在相册 frame 内查找下一页入口并点击（pager_next_* 任意元素，或文本含「下一页」的 a/span）；返回 { found, disabled, clicked } */
async function clickNextPage(frame) {
  return frame.evaluate(() => {
    const norm = (s) => String(s || '').replace(/\s+/g, '');
    const isNext = (node) => {
      const text = norm(node.textContent);
      return text.includes('下一页') && !text.includes('没有下一页');
    };
    const byId = document.querySelector('[id^="pager_next_"]');
    const byText = Array.from(document.querySelectorAll('a')).find(isNext)
      || Array.from(document.querySelectorAll('span')).find(isNext);
    const el = byId || byText || null;
    if (!el) return { found: false, disabled: true, clicked: false };
    const cls = `${el.className || ''} ${(el.parentElement && el.parentElement.className) || ''}`;
    const style = String(el.getAttribute('style') || '');
    const disabled = /\bdisabled?\b/i.test(cls)
      || el.getAttribute('aria-disabled') === 'true'
      || /display\s*:\s*none|visibility\s*:\s*hidden|pointer-events\s*:\s*none/i.test(style);
    if (disabled) return { found: true, disabled: true, clicked: false };
    el.click();
    return { found: true, disabled: false, clicked: true };
  }).catch(() => ({ found: false, disabled: true, clicked: false }));
}

/**
 * 打开单个相册页，逐页提取照片 URL 并下载原图到 opts.stagingDir 暂存目录（不直接写 photos/）。
 * photos 由调用方传入并原地累积；仅完整成功后由调用方提交暂存文件。
 * 返回 { photos: [{ file, sourceUrl, bytes }], cancelled, failed, incomplete }。
 * failed 为下载失败张数；incomplete 表示翻页读取/下一页入口异常，二者任一为真都表示本次不是完整成功。
 */
async function captureAlbumPhotos(context, cfg, album, dir, photos, log, opts = {}) {
  const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : null;
  const stopNow = () => Boolean(shouldStop && shouldStop());
  const maxPages = Number(process.env.QZ_ALBUM_MAX_PAGES) || 200;
  const stageDir = opts.stagingDir;
  if (!stageDir) throw new Error('缺少原图暂存目录');
  const seen = new Set();
  let cancelled = false;
  let failed = 0;
  let incomplete = false;

  const newPage = await context.newPage();
  try {
    await newPage.goto(album.albumUrl, { waitUntil: 'domcontentloaded', timeout: cfg.timing.navTimeout });
    let frame = await waitFrame(newPage, 'photo', cfg.timing.navTimeout);
    await pause(cfg.timing.scrollRoundPause, cfg.slow);

    let lastSig = null;
    let unchanged = 0;

    for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
      if (stopNow()) { cancelled = true; break; }
      let content;
      try {
        frame = findFrame(newPage, 'photo') || frame;
        content = await frame.content();
      } catch (e) {
        incomplete = true;
        log.warn('相册页读取失败', { albumId: album.albumId, page: pageNo, error: e.message });
        break;
      }
      const urls = extractPhotoUrls(content);
      const fresh = urls.filter((u) => !seen.has(u));

      for (const url of fresh) {
        seen.add(url);
        if (stopNow()) { cancelled = true; break; }
        try {
          const res = await context.request.get(url, { timeout: 30000 });
          if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
          const body = await res.body();
          const headers = res.headers() || {};
          const ext = extFromContentType(headers['content-type']) || extFromUrl(url);
          const name = `${String(photos.length + 1).padStart(3, '0')}${ext}`;
          const file = path.join(stageDir, name);
          fs.writeFileSync(file, body);
          photos.push({ file: `photos/${name}`, sourceUrl: url, bytes: body.length });
        } catch (e) {
          failed++;
          log.warn('相册照片下载失败', { albumId: album.albumId, url, error: e.message });
        }
      }
      if (cancelled) break;

      const sig = urls.join('\n');
      if (pageNo > 1) {
        if (sig === lastSig) {
          unchanged++;
          if (unchanged >= 2) {
            incomplete = true; // 连续两次点击后 URL 集合都没变化，判定翻页失效，按不完整处理
            break;
          }
        } else {
          unchanged = 0;
        }
      }
      lastSig = sig;
      if (pageNo >= maxPages) break;

      const info = nextPageInfo(content);
      const nav = await clickNextPage(frame);
      if (!nav.found || nav.disabled || !nav.clicked) {
        if (info.hasNext) {
          incomplete = true;
          log.warn('相册下一页不可用', { albumId: album.albumId, disabled: Boolean(nav.disabled) });
        }
        break;
      }
      await newPage.waitForTimeout(800 + Math.floor(Math.random() * 401));
    }
  } finally {
    await newPage.close().catch(() => {});
  }
  return { photos, cancelled, failed, incomplete };
}

/** 相册列表 → 每个相册一个目录：cover.jpg +（可选）photos/ + meta.json */
async function captureAlbums(context, page, cfg, out, log, opts = {}) {
  const configured = opts.mode || settings.load().albumMode || 'full';
  const mode = MODES.includes(configured) ? configured : 'full';
  const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : null;
  const stopNow = () => Boolean(shouldStop && shouldStop());

  const url = cfg.urls.album.replace('{uin}', cfg.uin);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: cfg.timing.navTimeout });
  const frame = await waitFrame(page, 'photo', cfg.timing.navTimeout);
  await pause(cfg.timing.scrollRoundPause, cfg.slow);
  const albums = parseAlbums(await frame.content(), cfg.uin);
  log.info('相册列表', { count: albums.length, names: albums.map((a) => a.name).slice(0, 8), mode });

  const results = [];
  for (const a of albums) {
    if (stopNow()) break;
    const iso = isoFromUnix(a.createTime);
    const dir = paths.albumDir(out, iso, a.albumId);
    const cover = path.join(dir, 'cover.jpg');
    const albumUrl = a.albumUrl.replace('{uin}', cfg.uin);
    let stageDir = null;
    try {
      let bytes = 0;
      const photos = [];
      let cancelled = false;
      let photoFailed = false;
      let photoFailedCount = 0;
      let photoIncomplete = false;
      let photoError = false;

      if (mode !== 'info' && a.coverUrl) {
        bytes = await fetchTo(context, a.coverUrl, cover, log);
      }
      if (mode === 'full') {
        stageDir = makeStagingDir(dir);
        try {
          const r = await captureAlbumPhotos(context, cfg, { ...a, albumUrl }, dir, photos, log, { ...opts, stagingDir: stageDir });
          cancelled = Boolean(r.cancelled);
          photoFailedCount = Number(r.failed) || 0;
          photoFailed = photoFailedCount > 0;
          photoIncomplete = Boolean(r.incomplete);
        } catch (e) {
          photoError = true;
          // 原图阶段失败时暂存结果按下方不完整逻辑处理，继续写 meta
          log.warn('相册原图采集失败', { albumId: a.albumId, name: a.name, error: e.message, photos: photos.length });
        }
      }

      const metaFile = path.join(dir, 'meta.json');
      const oldMeta = readMetaFile(metaFile);
      const oldPhotos = oldMeta && Array.isArray(oldMeta.photos) ? oldMeta.photos : [];
      let complete = mode === 'full' && !cancelled && !photoFailed && !photoIncomplete && !photoError;
      // full 完整成功：暂存文件提交并覆盖/清理旧原图；提交失败会回滚旧文件并降级为不完整
      if (mode === 'full' && complete) {
        try {
          commitStagedPhotos(dir, stageDir, photos, log, a.albumId, true);
        } catch (e) {
          photoError = true;
          complete = false;
          log.warn('相册照片提交失败', { albumId: a.albumId, name: a.name, error: e.message });
        }
      }
      // 失败/取消/异常：有旧照片引用则保留旧 meta 原样并丢弃暂存；无旧引用则提交本次已成功照片作为部分结果，不清理其它旧文件
      const keepOldMeta = mode === 'full' && !complete && oldPhotos.length > 0;
      if (mode === 'full' && !complete && !keepOldMeta && photos.length > 0) {
        try {
          commitStagedPhotos(dir, stageDir, photos, log, a.albumId, false);
        } catch (e) {
          photos.length = 0;
          log.warn('相册照片提交失败', { albumId: a.albumId, name: a.name, error: e.message });
        }
      }
      // 非 full 模式不采集原图，但已有全量照片引用要随新 meta 保留，避免查看器/导出丢失既有原图
      const preserveOldPhotos = mode !== 'full' && oldPhotos.length > 0;
      let meta;
      if (keepOldMeta) {
        meta = oldMeta;
      } else {
        meta = {
          section: 'album', albumId: a.albumId, uin: cfg.uin, name: a.name, desc: a.desc,
          photoCount: a.photoCount, privacy: a.privacy, allowAccess: a.allowAccess,
          createTime: isoFromUnix(a.createTime), lastUpload: a.lastUpload ? isoFromUnix(a.lastUpload) : null,
          coverUrl: a.coverUrl, albumUrl,
          capturedAt: nowIso(),
          photoMode: preserveOldPhotos ? (oldMeta.photoMode || 'full') : mode,
          photos: preserveOldPhotos ? oldPhotos : photos,
          artifacts: {
            cover: bytes ? 'cover.jpg' : null,
            photosDir: preserveOldPhotos || photos.length ? 'photos' : null,
            meta: 'meta.json',
          },
          env: { ua: cfg._ua || null, viewport: '1440x900', dpr: 1 },
        };
        ensureDir(metaFile);
        fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2), 'utf8');
      }
      if (!complete && mode === 'full') {
        const msg = keepOldMeta
          ? '相册原图采集未完整完成，保留旧 meta 与旧照片引用，不清理旧文件'
          : '相册原图采集未完整完成，已按部分结果处理，不清理旧文件';
        log.warn(msg, {
          albumId: a.albumId, cancelled, failed: photoFailedCount, error: photoError, incomplete: photoIncomplete,
          keptOldMeta: keepOldMeta, photos: photos.length,
        });
      }
      const photoRefs = keepOldMeta || preserveOldPhotos ? oldPhotos : photos;
      results.push({ albumId: a.albumId, dir, bytes, photoCount: a.photoCount, name: a.name, photos: photoRefs.length });
      log.info('相册已存档', { name: a.name, photos: photoRefs.length, coverBytes: bytes });
      if (opts.onProgress) {
        opts.onProgress({ pct: Math.round((results.length / Math.max(albums.length, 1)) * 100), msg: `相册已存档：${a.name}` });
      }
      if (cancelled) break;
    } catch (e) {
      log.warn('相册存档失败', { albumId: a.albumId, name: a.name, error: e.message });
    } finally {
      if (stageDir) {
        try {
          fs.rmSync(stageDir, { recursive: true, force: true });
        } catch (e) {
          log.warn('相册暂存目录清理失败', { albumId: a.albumId, dir: stageDir, error: e.message });
        }
      }
    }
  }
  return results;
}

module.exports = { captureAlbums, isoFromUnix };
