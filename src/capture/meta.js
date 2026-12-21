'use strict';
const path = require('path');
const { nowIso, parseTimeValue } = require('../util/time');
const { sanitizeUrl } = require('../util/url');
const { makeIssue } = require('../core/status');

/** 目录内相对路径；目录外返回 null，避免把绝对路径写进 meta。 */
function rel(p, from) {
  if (!p) return null;
  const relPath = path.relative(from, p).replace(/\\/g, '/');
  return relPath.startsWith('../') || relPath === '..' ? null : relPath;
}

/** 详情结果的完整性口径：成功且无 blocking issue 才算 complete。 */
function detailCompleteness(detail) {
  if (!detail || !detail.ok) return 'partial';
  const blocking = (detail.issues || []).some((i) => i && i.severity === 'blocking');
  return blocking ? 'partial' : 'complete';
}

/**
 * 「这条是否已经存过详情」的唯一判据。v2 看 completeness，v1 旧记录看 status==='detailed'，
 * 两个读法都必须认，否则升级后老存档会被整批重抓。
 */
function isDetailArchived(meta) {
  if (!meta || typeof meta !== 'object') return false;
  if (meta.schemaVersion === 2) return meta.completeness === 'complete';
  return meta.status === 'detailed' || meta.status === 'complete';
}

/**
 * meta.json v2。详情解析优先于列表字段；completeness 只看 blocking issue，
 * warning（如评论时间未知）不降级，符合规格 §6。
 */
function buildMeta(item, ctx = {}) {
  const d = ctx.detail && ctx.detail.ok ? ctx.detail.parsed : null;
  const postedTime = parseTimeValue(
    (d && d.postedTime) || item.postedTime || item.postedAtRaw || null,
    { origin: 'feed' },
  );
  const postedAt = postedTime.at;
  const postedAtRaw = (d && d.postedAtRaw) || item.postedAtRaw || null;
  const postedAtSource = (d && d.postedAt) ? (d.postedAtSource || 'detail') : (item.postedAtSource || null);

  const images = (item.imageUrls || []).map((url, i) => ({
    url: sanitizeUrl(url),
    file: ctx.imageFiles && ctx.imageFiles[i] ? rel(ctx.imageFiles[i], ctx.dir) : null,
    w: null, h: null, bytes: null,
  }));

  const files = [];
  const push = (p, kind) => { const r = rel(p, ctx.dir); if (r) files.push({ rel: r, kind }); };
  push(ctx.files && ctx.files.card, 'image');
  push(ctx.files && ctx.files.detail, 'image');
  for (const img of images) if (img.file) files.push({ rel: img.file, kind: 'image' });

  const feedVideos = (item.feedVideos || []).map((v) => ({
    videoKey: v.videoKey || null,
    sourceUrl: sanitizeUrl(v.sourceUrl),
    posterUrl: sanitizeUrl(v.posterUrl),
    albumVideoId: null, poster: null, issues: [],
  }));

  const issues = [];
  if (ctx.detail && !ctx.detail.ok) {
    issues.push(makeIssue({
      stage: 'detail',
      kind: ctx.detail.kind || 'detail_failed',
      severity: 'blocking',
      message: String(ctx.detail.error || '详情未完成'),
      attempts: ctx.detail.attempts || 1,
      retryable: true,
    }));
  }
  for (const i of (ctx.detail && ctx.detail.issues) || []) if (i && i.severity) issues.push(makeIssue(i));
  // 配图/视频下载失败同样是 blocking：图片缺了这条就不是"完整存档"，
  // 只记在 issues 里而不降级 completeness，重试模式就永远捞不到它。
  for (const i of (ctx.imageIssues || [])) if (i && i.severity) issues.push(makeIssue(i));

  const hasDetail = Boolean(ctx.detail && ctx.detail.ok);
  const hasBlocking = issues.some((i) => i.severity === 'blocking');
  const completeness = hasBlocking ? 'partial' : detailCompleteness(ctx.detail);
  const status = completeness === 'complete' ? 'complete' : (hasDetail ? 'partial' : 'captured');

  return {
    schemaVersion: 2,
    feedId: item.feedId,
    section: 'feed',
    uin: item.uin || ctx.uin || null,
    status,
    completeness,
    capturedAt: nowIso(),
    postedAt, postedAtRaw, postedAtSource, postedTime,
    text: (d && d.text) || item.text || '',
    images,
    video: feedVideos[0] || null,
    feedVideos,
    counts: {
      like: (d && d.counts ? d.counts.like : item.counts && item.counts.like) ?? null,
      comment: (d && d.counts && d.counts.comment != null ? d.counts.comment : (item.counts && item.counts.comment)) || 0,
      forward: (d && d.counts && d.counts.forward != null ? d.counts.forward : (item.counts && item.counts.forward)) || 0,
      view: (d && d.counts && d.counts.view != null ? d.counts.view : null),
    },
    visibility: (d && d.visibility) || item.visibility || null,
    device: (d && d.device) || item.device || null,
    location: null,
    likes: [],
    comments: ctx.comments || [],
    commentsState: ctx.detail && ctx.detail.commentsState ? ctx.detail.commentsState : 'complete',
    issues,
    files,
    repost: null,
    artifacts: {
      card: rel(ctx.files && ctx.files.card, ctx.dir),
      detail: rel(ctx.files && ctx.files.detail, ctx.dir),
      meta: 'meta.json',
    },
    env: {
      ua: ctx.ua || null,
      viewport: ctx.viewport || null,
      dpr: ctx.dpr ?? null,
      colorScheme: null,
      chrome: ctx.chrome || null,
    },
    flags: {
      expanded: Boolean(item.hasMore),
      imagesIncomplete: (item.imageUrls || []).length === 0 && images.some((x) => !x.file),
      detailMismatch: Boolean(ctx.detail && ctx.detail.mismatch),
      segmented: false,
      detailFallback: !hasDetail,
    },
  };
}

module.exports = { buildMeta, rel, detailCompleteness, isDetailArchived };
