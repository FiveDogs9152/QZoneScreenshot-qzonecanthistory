'use strict';
const fs = require('fs');
const path = require('path');
const { waitFrame, findFrame } = require('../probe/frames');
const { extractAlbumMedia, nextPageInfo } = require('../collect/album-media');
const { downloadMedia } = require('../core/media');
const { makeIssue } = require('../core/status');
const { CancelledError } = require('../core/recovery');
const { pause } = require('../collect/humanize');
const { safeSegment } = require('../util/url');

// 媒体暂存/提交的唯一实现点：照片、视频、封面共用一套 staging → 原子提交 → 回滚。
// 相册页翻页与媒体识别都在这里，避免在 album.js 里再复制一份分页循环。

function extFor(format, kind) {
  if (format === 'jpg') return '.jpg';
  if (format === 'mp4') return '.mp4';
  if (format === 'webm') return '.webm';
  if (format === 'mov') return '.mov';
  if (format === 'png') return '.png';
  if (format === 'webp') return '.webp';
  if (format === 'gif') return '.gif';
  if (format === 'heic') return '.heic';
  if (format === 'avif') return '.avif';
  return kind === 'video' ? '.bin' : '.img';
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

function stableSafe(id) {
  return safeSegment(String(id == null ? '' : id), 'vid').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'vid';
}

/** 在相册 frame 内查找下一页入口并点击；返回 { found, disabled, clicked } */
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
 * 旧照片链路：用 context.request.get 取整块 body 落盘。
 * 仅在调用方没有注入 downloadFetch 时使用（单测用文本假数据，过不了容器魔数校验）。
 */
async function fetchPhotoLegacy(context, url, photosDir, seq) {
  const res = await context.request.get(url, { timeout: 30000 });
  if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
  const body = await res.body();
  const headers = res.headers() || {};
  const ext = extFromContentType(headers['content-type']) || extFromUrl(url);
  fs.writeFileSync(path.join(photosDir, `${seq}${ext}`), body);
  return { bytes: body.length, ext };
}

/**
 * 打开相册页逐页采集照片、渐进视频与视频封面到 stageRoot/{photos,videos,posters}/。
 * 不直接写 dir；仅完整成功时由调用方 commitAlbumStage 提交。
 * 返回 { photos, videos, posters, issues, unknownMedia, failed, incomplete, cancelled, complete, stopReason, pages }。
 */
async function captureAlbumFull(context, cfg, album, dir, log, opts = {}) {
  const stageRoot = opts.stageRoot;
  if (!stageRoot) throw new Error('缺少相册暂存目录');
  for (const sub of ['photos', 'videos', 'posters']) fs.mkdirSync(path.join(stageRoot, sub), { recursive: true });

  const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : null;
  const stopNow = () => Boolean(shouldStop && shouldStop());
  const downloadFetch = typeof opts.downloadFetch === 'function' ? opts.downloadFetch : null;
  const fetchImpl = downloadFetch || globalThis.fetch;
  const maxPages = Number(process.env.QZ_ALBUM_MAX_PAGES) || 200;

  const photos = [];
  const videos = [];
  const posters = [];
  const issues = [];
  const seenPhotos = new Set();
  const seenVideos = new Set();
  const seenPosters = new Set();
  const seenUnknown = new Set();
  let failed = 0;
  let incomplete = false;
  let cancelled = false;
  let stopReason = 'end';
  let pageNo = 0;

  const newPage = await context.newPage();
  try {
    await newPage.goto(album.albumUrl, { waitUntil: 'domcontentloaded', timeout: cfg.timing.navTimeout });
    let frame = await waitFrame(newPage, 'photo', cfg.timing.navTimeout);
    await pause(cfg.timing.scrollRoundPause, cfg.slow);

    let lastSig = null;
    let unchanged = 0;

    for (pageNo = 1; pageNo <= maxPages; pageNo++) {
      if (stopNow()) { cancelled = true; stopReason = 'cancelled'; break; }
      let content;
      try {
        frame = findFrame(newPage, 'photo') || frame;
        content = await frame.content();
      } catch (e) {
        incomplete = true;
        stopReason = 'structure';
        log.warn('相册页读取失败', { albumId: album.albumId, page: pageNo, error: e.message });
        issues.push(makeIssue({
          stage: 'album', kind: 'page_structure', severity: 'blocking',
          message: `相册页读取失败：${e.message}`, retryable: false, albumId: album.albumId, section: 'album',
        }));
        break;
      }

      const media = extractAlbumMedia(content, { albumId: album.albumId });

      for (const u of media.unknownMedia) {
        if (seenUnknown.has(u.url)) continue;
        seenUnknown.add(u.url);
        issues.push(makeIssue({
          stage: 'album', kind: 'media_unsupported', severity: 'warning',
          message: `不支持的流媒体：${u.reason}`, retryable: false, albumId: album.albumId, section: 'album',
        }));
      }

      for (const p of media.photos) {
        if (seenPhotos.has(p.url)) continue;
        seenPhotos.add(p.url);
        if (stopNow()) { cancelled = true; stopReason = 'cancelled'; break; }
        const seq = String(photos.length + 1).padStart(3, '0');
        try {
          if (downloadFetch) {
            const tmp = path.join(stageRoot, 'photos', `${seq}.bin`);
            const r = await downloadMedia({ url: p.url, targetPath: tmp, kind: 'image', fetchImpl, shouldStop: shouldStop || undefined });
            if (!r.ok) throw Object.assign(new Error(r.message), { mediaKind: r.kind });
            const name = `${seq}${extFor(r.format, 'image')}`;
            fs.renameSync(tmp, path.join(stageRoot, 'photos', name));
            photos.push({ file: `photos/${name}`, sourceUrl: p.url, bytes: r.bytes, mime: r.mime });
          } else {
            const r = await fetchPhotoLegacy(context, p.url, path.join(stageRoot, 'photos'), seq);
            photos.push({ file: `photos/${seq}${r.ext}`, sourceUrl: p.url, bytes: r.bytes });
          }
        } catch (e) {
          if (e instanceof CancelledError || e.code === 'cancelled') { cancelled = true; stopReason = 'cancelled'; break; }
          failed++;
          log.warn('相册照片下载失败', { albumId: album.albumId, url: p.url, error: e.message });
          issues.push(makeIssue({
            stage: 'album', kind: e.mediaKind || 'download_invalid', severity: 'blocking',
            message: `照片下载失败：${e.message}`, retryable: true, albumId: album.albumId, section: 'album',
          }));
        }
      }
      if (cancelled) break;

      for (const v of media.videos) {
        if (seenVideos.has(v.videoKey)) continue;
        seenVideos.add(v.videoKey);
        if (stopNow()) { cancelled = true; stopReason = 'cancelled'; break; }
        const safe = stableSafe(v.videoKey);
        let posterFile = null;
        if (v.posterUrl && !seenPosters.has(v.posterUrl)) {
          seenPosters.add(v.posterUrl);
          const ptmp = path.join(stageRoot, 'posters', `${safe}.bin`);
          const pr = await downloadMedia({ url: v.posterUrl, targetPath: ptmp, kind: 'image', fetchImpl, shouldStop: shouldStop || undefined });
          if (pr.ok) {
            const pname = `${safe}${extFor(pr.format, 'image')}`;
            fs.renameSync(ptmp, path.join(stageRoot, 'posters', pname));
            posterFile = `posters/${pname}`;
            posters.push({ file: posterFile, sourceUrl: v.posterUrl, bytes: pr.bytes });
          } else {
            issues.push(makeIssue({
              stage: 'album', kind: pr.kind || 'download_invalid', severity: 'warning',
              message: `视频封面下载失败：${pr.message}`, retryable: true, albumId: album.albumId, section: 'album',
            }));
          }
        }
        const vtmp = path.join(stageRoot, 'videos', `${safe}.part`);
        const dl = await downloadMedia({
          url: v.url, targetPath: vtmp, kind: 'video', fetchImpl,
          shouldStop: shouldStop || undefined,
          timeoutMs: (cfg.timing.downloadTimeoutSec || 300) * 1000,
        });
        if (dl.ok) {
          const vname = `${safe}${extFor(dl.format, 'video')}`;
          fs.renameSync(vtmp, path.join(stageRoot, 'videos', vname));
          videos.push({
            videoId: v.videoKey, file: `videos/${vname}`, poster: posterFile,
            sourceUrl: v.url, bytes: dl.bytes, mime: dl.mime, format: dl.format,
          });
        } else {
          log.warn('相册视频下载失败', { albumId: album.albumId, videoKey: v.videoKey, error: dl.message });
          issues.push(makeIssue({
            stage: 'album', kind: dl.kind || 'download_invalid',
            severity: dl.kind === 'media_unsupported' ? 'warning' : 'blocking',
            message: `视频下载失败：${dl.message}`, retryable: dl.kind === 'network_error' || dl.kind === 'download_invalid',
            albumId: album.albumId, section: 'album',
          }));
        }
      }
      if (cancelled) break;

      const sig = media.photos.map((p) => p.url).join('\n') + '\n' + media.videos.map((v) => v.videoKey).join('\n');
      if (pageNo > 1) {
        if (sig === lastSig) {
          unchanged++;
          // 连续两次点击后集合都没变化，判定翻页失效，按不完整处理
          if (unchanged >= 2) { incomplete = true; stopReason = 'no_progress'; break; }
        } else {
          unchanged = 0;
        }
      }
      lastSig = sig;
      if (pageNo >= maxPages) { incomplete = true; stopReason = 'max_pages'; break; }

      const info = nextPageInfo(content);
      const nav = await clickNextPage(frame);
      if (!nav.found || nav.disabled || !nav.clicked) {
        if (info.hasNext) {
          incomplete = true;
          stopReason = 'page_stalled';
          log.warn('相册下一页不可用', { albumId: album.albumId, disabled: Boolean(nav.disabled) });
        }
        break;
      }
      await newPage.waitForTimeout(800 + Math.floor(Math.random() * 401));
    }
  } catch (e) {
    if (e instanceof CancelledError || (e && e.code === 'cancelled')) {
      cancelled = true;
      stopReason = 'cancelled';
    } else {
      incomplete = true;
      stopReason = 'error';
      log.warn('相册原图采集失败', { albumId: album.albumId, name: album.name, error: e.message, photos: photos.length });
      issues.push(makeIssue({
        stage: 'album', kind: e.code === 'blocked' ? 'waf_block' : 'unknown', severity: 'blocking',
        message: String(e.message || e), retryable: false, albumId: album.albumId, section: 'album',
      }));
    }
  } finally {
    await newPage.close().catch(() => {});
  }

  const complete = !cancelled && failed === 0 && !incomplete && issues.every((i) => i.severity !== 'blocking');
  return {
    photos, videos, posters, issues,
    unknownMedia: issues.filter((i) => i.kind === 'media_unsupported'),
    failed, incomplete, cancelled, complete, stopReason, pages: pageNo,
  };
}

/**
 * 把暂存媒体提交到 dir：先备份同名旧文件再替换，失败回滚已放置文件并恢复备份。
 * 仅提交 items 引用到的文件；prune 由调用方决定是否清理未引用旧文件。
 */
function commitAlbumStage(dir, stageRoot, items, log, albumId, prune) {
  const subs = ['photos', 'videos', 'posters'];
  const plan = [];
  for (const sub of subs) {
    const list = (items && items[sub]) || [];
    for (const f of list) {
      const rel = String((f && f.file) || '').replace(/\\/g, '/');
      if (!rel.startsWith(`${sub}/`)) continue;
      const name = rel.slice(sub.length + 1);
      if (!name || name.includes('/') || name === '.' || name === '..') continue;
      const src = path.join(stageRoot, sub, name);
      // 已提交/已丢弃的条目没有暂存文件，跳过而不是整体失败
      if (!fs.existsSync(src)) continue;
      plan.push({ src, dst: path.join(dir, sub, name), rel: `${sub}/${name}` });
    }
  }
  if (!plan.length) {
    if (typeof prune === 'function') prune(dir, items, log, albumId);
    return;
  }
  const backupDir = path.join(dir, `.qz-photos-backup-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const placed = [];
  const backups = [];
  let backupCreated = false;
  try {
    for (const f of plan) {
      fs.mkdirSync(path.dirname(f.dst), { recursive: true });
      if (fs.existsSync(f.dst)) {
        if (!backupCreated) { fs.mkdirSync(backupDir, { recursive: true }); backupCreated = true; }
        const b = path.join(backupDir, f.rel);
        fs.mkdirSync(path.dirname(b), { recursive: true });
        fs.copyFileSync(f.dst, b);
        backups.push({ b, dst: f.dst });
        fs.rmSync(f.dst, { force: true });
      }
      fs.renameSync(f.src, f.dst);
      placed.push(f);
    }
  } catch (e) {
    // 回滚：已放置的文件退回暂存区（保留数据供重试/部分提交），再恢复被覆盖的旧文件
    for (const f of placed) {
      try {
        fs.mkdirSync(path.dirname(f.src), { recursive: true });
        fs.renameSync(f.dst, f.src);
      } catch (_) {
        try { fs.rmSync(f.dst, { force: true }); } catch (_) { /* 回滚尽力而为 */ }
      }
    }
    for (const { b, dst } of backups) {
      try { fs.copyFileSync(b, dst); } catch (_) { /* 回滚尽力而为 */ }
    }
    throw e;
  } finally {
    if (backupCreated) {
      try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (_) { /* 备份目录清理尽力而为 */ }
    }
  }
  if (typeof prune === 'function') prune(dir, items, log, albumId);
}

module.exports = { captureAlbumFull, commitAlbumStage, clickNextPage, stableSafe, extFor };
