'use strict';
// QZone 只读接口字段 -> 现有采集模型（item / detail / comment）。
const crypto = require('crypto');
const { parseTimeValue } = require('../util/time');
const { sanitizeUrl } = require('../util/url');
const { stripTags, unescapeHtml } = require('./feed-parse');

function normalizeContent(v) {
  let s = String(v == null ? '' : v).replace(/\r\n?/g, '\n');
  if (/<br\s*\/?>|<div[\s>]/i.test(s)) s = stripTags(s);
  else s = unescapeHtml(s);
  return s.split('\n').map((line) => line.replace(/[ \t]+$/g, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function cleanMentions(s) {
  return String(s || '').replace(/@\{uin:\d+,[^}]*\}/g, '');
}

function timeFromEpoch(sec, origin, fallbackText) {
  const n = Number(sec);
  if (Number.isFinite(n) && n > 0) return parseTimeValue(n, { origin });
  if (fallbackText != null && String(fallbackText).trim()) {
    return parseTimeValue(String(fallbackText).trim(), { origin });
  }
  return { at: null, raw: fallbackText == null ? null : String(fallbackText), precision: 'unknown', source: 'unknown', origin, assumed: false, referenceAt: null };
}

function apiComment(c, origin = 'comment') {
  const source = c || {};
  const content = normalizeContent(cleanMentions(source.content));
  const time = timeFromEpoch(source.create_time ?? source.created_time, origin, source.createTime2 || source.createTime);
  const issues = [];
  if (!time.at) {
    issues.push({ kind: 'comment_time_unknown', severity: 'warning', stage: 'detail', message: `评论时间缺失：${source.createTime2 || source.createTime || '空'}`, retryable: false });
  }
  const atRaw = source.createTime2 || source.createTime || (time.at ? String(time.raw || '') : null);
  const idBase = `api|${source.uin ?? ''}|${source.create_time ?? ''}|${source.content ?? ''}`;
  return {
    id: `cm_${crypto.createHash('sha1').update(idBase).digest('hex').slice(0, 14)}`,
    author: source.name || source.nickname || '',
    authorUin: source.uin ?? null,
    text: content,
    atRaw: atRaw || null,
    at: time.at,
    postedAt: time.at,
    time,
    issues,
    replies: (Array.isArray(source.list_3) ? source.list_3 : []).map((r) => apiComment(r, origin)),
  };
}

function normalizeImage(p) {
  if (!p) return null;
  if (typeof p === 'string') return { display: sanitizeUrl(p), source: p };
  const src = p.url1 || p.bigurl || p.smallurl || p.url || p.pic_id || '';
  return { display: sanitizeUrl(src), source: src };
}

function apiItem(m) {
  const src = m || {};
  const postedTime = timeFromEpoch(src.created_time, 'feed', src.createTime2 || src.createTime || src.createTime?.toString?.());
  const pics = (Array.isArray(src.pic) ? src.pic : []).map(normalizeImage).filter((x) => x && x.source);
  const feedVideos = (Array.isArray(src.video) ? src.video : []).filter(Boolean).map((v) => ({
    videoKey: v.video_id != null ? String(v.video_id) : null,
    sourceUrl: v.url3 || v.url2 || v.url1 || v.play_url || '',
    posterUrl: v.pic_url || v.cover || v.poster || null,
    albumVideoId: null, poster: null, issues: [],
  })).filter((v) => v.sourceUrl);
  return {
    feedId: String(src.tid || ''),
    uin: src.uin ?? null,
    author: null,
    text: normalizeContent(src.content),
    postedTime,
    postedAt: postedTime.at,
    postedAtRaw: src.createTime2 || src.createTime || (src.created_time != null ? String(src.created_time) : null),
    postedAtSource: postedTime.at ? 'api' : null,
    device: src.source_name || null,
    visibility: 'public',
    counts: {
      like: null,
      comment: Number(src.cmtnum) || 0,
      forward: Number(src.fwdnum) || 0,
      view: null,
    },
    imageUrls: pics.map((p) => p.display),
    imageSources: pics.map((p) => p.source),
    feedVideos,
    hasMore: Boolean(src.has_more_con),
  };
}

function apiDetail(m) {
  const src = m || {};
  const item = apiItem(src);
  const comments = (Array.isArray(src.commentlist) ? src.commentlist : []).map((c) => apiComment(c));
  const issues = [];
  const declaredComments = Number(src.cmtnum);
  const commentsTruncated = Number.isFinite(declaredComments) && declaredComments > comments.length;
  if (commentsTruncated) {
    issues.push({
      kind: 'comments_truncated', severity: 'blocking', stage: 'detail',
      message: `接口声明 ${declaredComments} 条评论，仅取到 ${comments.length} 条`,
      retryable: true,
    });
  }
  if (src.has_more_con) {
    issues.push({ kind: 'detail_body_truncated', severity: 'warning', stage: 'detail', message: '接口标记正文可能截断', retryable: false });
  }
  for (const c of comments) for (const i of c.issues) issues.push(i);
  return {
    ok: true,
    parsed: {
      text: item.text,
      postedTime: item.postedTime,
      postedAt: item.postedAt,
      postedAtRaw: item.postedAtRaw,
      postedAtSource: 'api',
      device: item.device,
      counts: item.counts,
      visibility: item.visibility,
      hasMore: item.hasMore,
    },
    comments,
    commentsState: commentsTruncated ? 'partial' : 'complete',
    issues,
    mismatch: false,
  };
}

module.exports = { normalizeContent, cleanMentions, timeFromEpoch, apiComment, apiItem, apiDetail };
