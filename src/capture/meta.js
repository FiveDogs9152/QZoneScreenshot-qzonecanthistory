'use strict';
const path = require('path');
const { nowIso } = require('../util/time');

function rel(p, from) {
  return p ? path.relative(from, p).replace(/\\/g, '/') : null;
}

/**
 * 按 spec §5.1 组装 meta.json。
 * 详情页解析结果（detail.parsed）优先于列表页字段；取不到一律 null。
 */
function buildMeta(item, ctx) {
  const d = ctx.detail && ctx.detail.ok ? ctx.detail.parsed : null;
  const postedAt = (d && d.postedAt) || item.postedAt || null;
  const postedAtRaw = (d && d.postedAtRaw) || item.postedAtRaw || null;
  const postedAtSource = (d && d.postedAt) ? 'detail' : (item.postedAtSource || null);
  const images = (item.imageUrls || []).map((url, i) => ({
    url,
    file: ctx.imageFiles && ctx.imageFiles[i] ? rel(ctx.imageFiles[i], ctx.dir) : null,
    w: null, h: null, bytes: null,
  }));

  return {
    feedId: item.feedId,
    section: 'feed',
    uin: item.uin || ctx.uin || null,
    status: ctx.status || 'captured',
    capturedAt: nowIso(),
    postedAt,
    postedAtRaw,
    postedAtSource,
    text: (d && d.text) || item.text || '',
    images,
    video: null,
    counts: {
      like: (d && d.counts ? d.counts.like : item.counts.like) ?? null,
      comment: (item.counts && item.counts.comment) || 0,
      forward: 0,
      view: null,
    },
    visibility: (d && d.visibility) || item.visibility || null,
    device: (d && d.device) || item.device || null,
    location: null,
    likes: [],
    comments: ctx.comments || [],
    repost: null,
    artifacts: {
      card: ctx.files.card ? rel(ctx.files.card, ctx.dir) : null,
      detail: ctx.files.detail ? rel(ctx.files.detail, ctx.dir) : null,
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
      detailFallback: Boolean(ctx.detail && !ctx.detail.ok),
    },
  };
}

module.exports = { buildMeta, rel };
