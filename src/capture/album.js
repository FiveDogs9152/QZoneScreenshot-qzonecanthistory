'use strict';
const fs = require('fs');
const path = require('path');
const { waitFrame, findFrame } = require('../probe/frames');
const { parseAlbums } = require('../collect/album');
const { pause } = require('../collect/humanize');
const { ensureDir } = require('./shot');
const paths = require('../store/paths');
const settings = require('../store/settings');
const { nowIso } = require('../util/time');
const { sanitizeUrl } = require('../util/url');
const { makeIssue } = require('../core/status');
const { classifyFailure } = require('../core/recovery');
const { captureAlbumFull, commitAlbumStage } = require('./album-full');

const MODES = ['full', 'cover', 'info'];

function isoFromUnix(sec) {
  if (!sec) return nowIso();
  const d = new Date(Number(sec) * 1000 + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+08:00`;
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

/** 只清理 photos/videos/posters 下未被本次 meta 引用的普通文件，目录一律保留 */
function pruneAlbumFiles(dir, items, log, albumId) {
  const keep = new Set();
  for (const p of (items && items.photos) || []) {
    const rel = String((p && p.file) || '').replace(/\\/g, '/');
    if (rel.startsWith('photos/')) keep.add(rel);
  }
  for (const v of (items && items.videos) || []) {
    const rel = String((v && v.file) || '').replace(/\\/g, '/');
    if (rel.startsWith('videos/')) keep.add(rel);
    const poster = String((v && v.poster) || '').replace(/\\/g, '/');
    if (poster.startsWith('posters/')) keep.add(poster);
  }
  for (const p of (items && items.posters) || []) {
    const rel = String((p && p.file) || '').replace(/\\/g, '/');
    if (rel.startsWith('posters/')) keep.add(rel);
  }
  let removed = 0;
  for (const sub of ['photos', 'videos', 'posters']) {
    let entries;
    try {
      entries = fs.readdirSync(path.join(dir, sub), { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (keep.has(`${sub}/${ent.name}`)) continue;
      try {
        fs.rmSync(path.join(dir, sub, ent.name), { force: true });
        removed++;
      } catch (_) { /* 单个清理失败不阻塞相册存档 */ }
    }
  }
  if (removed > 0 && log && typeof log.warn === 'function') {
    log.warn('清理未引用的旧相册照片', { albumId, removed });
  }
  return removed;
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

/** 相册列表 → 每个相册一个目录：cover.jpg +（可选）photos/ videos/ posters/ + meta.json */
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
    let stageBaseDir = null;
    try {
      let bytes = 0;
      const photos = [];
      const videos = [];
      const posters = [];
      const issues = [];
      let cancelled = false;
      let failedCount = 0;
      let incomplete = false;
      let captureError = false;
      let complete = mode === 'full';

      if (mode !== 'info' && a.coverUrl) {
        bytes = await fetchTo(context, a.coverUrl, cover, log);
      }
      if (mode === 'full') {
        stageBaseDir = makeStagingDir(dir);
        const stageRoot = path.join(stageBaseDir, 'new-stage');
        fs.mkdirSync(stageRoot, { recursive: true });
        let captured;
        try {
          captured = await captureAlbumFull(context, cfg, { ...a, albumUrl }, dir, log, {
            stageRoot,
            shouldStop: stopNow,
            governor: opts.governor,
            policy: opts.policy,
            downloadFetch: opts.downloadFetch || cfg.downloadFetch,
          });
        } catch (e) {
          captureError = true;
          captured = {
            photos: [], videos: [], posters: [],
            issues: [makeIssue({
              stage: 'album', kind: classifyFailure({ error: e }), severity: 'blocking',
              message: String(e.message || e), retryable: false, albumId: a.albumId, section: 'album',
            })],
            failed: 0, incomplete: true, cancelled: stopNow(), complete: false, stopReason: 'error',
          };
        }
        photos.push(...(captured.photos || []));
        videos.push(...(captured.videos || []));
        posters.push(...(captured.posters || []));
        issues.push(...(captured.issues || []));
        cancelled = Boolean(captured.cancelled);
        failedCount = Number(captured.failed) || 0;
        incomplete = Boolean(captured.incomplete);
        complete = Boolean(captured.complete) && !cancelled && !captureError;
      }

      const metaFile = path.join(dir, 'meta.json');
      const oldMeta = readMetaFile(metaFile);
      const oldPhotos = oldMeta && Array.isArray(oldMeta.photos) ? oldMeta.photos : [];
      const oldVideos = oldMeta && Array.isArray(oldMeta.videos) ? oldMeta.videos : [];
      const oldPosters = oldMeta && Array.isArray(oldMeta.posters) ? oldMeta.posters : [];
      const hasOldMedia = oldPhotos.length > 0 || oldVideos.length > 0;

      if (mode === 'full' && complete) {
        try {
          commitAlbumStage(dir, stageBaseDir ? path.join(stageBaseDir, 'new-stage') : null, { photos, videos, posters }, log, a.albumId, pruneAlbumFiles);
        } catch (e) {
          captureError = true;
          complete = false;
          issues.push(makeIssue({
            stage: 'album', kind: 'disk_error', severity: 'blocking',
            message: `媒体提交失败：${e.message}`, retryable: false, albumId: a.albumId, section: 'album',
          }));
          log.warn('相册照片提交失败', { albumId: a.albumId, name: a.name, error: e.message });
        }
      }
      // 失败/取消/异常：有旧媒体引用则保留旧 meta 原样并丢弃暂存；无旧引用则提交本次已成功媒体作为部分结果，不清理其它旧文件
      const keepOldMeta = mode === 'full' && !complete && hasOldMedia;
      const partial = mode === 'full' && !complete && !keepOldMeta && (photos.length + videos.length) > 0;
      if (partial) {
        try {
          commitAlbumStage(dir, path.join(stageBaseDir, 'new-stage'), { photos, videos, posters }, log, a.albumId, null);
        } catch (e) {
          photos.length = 0;
          videos.length = 0;
          posters.length = 0;
          log.warn('相册照片提交失败', { albumId: a.albumId, name: a.name, error: e.message });
        }
      }
      // 非 full 模式不采集原图，但已有全量媒体引用要随新 meta 保留，避免查看器/导出丢失既有文件
      const preserveOldMedia = mode !== 'full' && hasOldMedia;
      const useOldRefs = preserveOldMedia || keepOldMeta;
      const photoRefs = useOldRefs ? oldPhotos : photos;
      const videoRefs = useOldRefs ? oldVideos : videos;
      const posterRefs = useOldRefs ? oldPosters : posters;
      let meta;
      if (keepOldMeta) {
        meta = oldMeta;
      } else {
        meta = {
          schemaVersion: 2,
          section: 'album', albumId: a.albumId, uin: cfg.uin, name: a.name, desc: a.desc,
          photoCount: a.photoCount, videoCount: Number(a.videoCount || 0), privacy: a.privacy, allowAccess: a.allowAccess,
          createTime: isoFromUnix(a.createTime), lastUpload: a.lastUpload ? isoFromUnix(a.lastUpload) : null,
          coverUrl: a.coverUrl ? sanitizeUrl(a.coverUrl) : null, albumUrl,
          capturedAt: nowIso(),
          albumMode: mode,
          // 兼容旧读取方（store/viewer 的 v1 分支按 photoMode 判定）
          photoMode: preserveOldMedia ? (oldMeta.photoMode || 'full') : mode,
          photos: photoRefs,
          videos: videoRefs,
          posters: posterRefs,
          artifacts: {
            cover: bytes ? 'cover.jpg' : null,
            photosDir: photoRefs.length ? 'photos' : null,
            videosDir: videoRefs.length ? 'videos' : null,
            postersDir: posterRefs.length ? 'posters' : null,
            meta: 'meta.json',
          },
          integrity: {
            complete,
            photoMissing: failedCount,
            videoMissing: Math.max(0, Number(a.videoCount || 0) - videoRefs.length),
          },
          completeness: complete ? 'complete' : 'partial',
          issues,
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
          albumId: a.albumId, cancelled, failed: failedCount, error: captureError,
          incomplete, keptOldMeta: keepOldMeta, photos: photos.length, videos: videos.length,
        });
      }
      results.push({
        albumId: a.albumId, dir, bytes, photoCount: a.photoCount, videoCount: Number(a.videoCount || 0),
        name: a.name, photos: photoRefs.length, videos: videoRefs.length, complete,
        issues: issues || [],
      });
      log.info('相册已存档', { name: a.name, photos: photoRefs.length, videos: videoRefs.length, coverBytes: bytes });
      if (opts.onProgress) {
        opts.onProgress({ pct: Math.round((results.length / Math.max(albums.length, 1)) * 100), msg: `相册已存档：${a.name}` });
      }
      if (cancelled) break;
    } catch (e) {
      log.warn('相册存档失败', { albumId: a.albumId, name: a.name, error: e.message });
      results.push({
        albumId: a.albumId, dir: null, bytes: 0, photoCount: a.photoCount || 0,
        videoCount: Number(a.videoCount || 0), name: a.name, photos: 0, videos: 0, complete: false,
        issues: [{
          stage: 'album', kind: e.code || 'album_failed', severity: 'blocking',
          message: e.message, retryable: true, albumId: a.albumId,
        }],
      });
    } finally {
      if (stageBaseDir) {
        try {
          fs.rmSync(stageBaseDir, { recursive: true, force: true });
        } catch (e) {
          log.warn('相册暂存目录清理失败', { albumId: a.albumId, dir: stageBaseDir, error: e.message });
        }
      }
    }
  }
  return results;
}

module.exports = { captureAlbums, isoFromUnix, pruneAlbumFiles };
