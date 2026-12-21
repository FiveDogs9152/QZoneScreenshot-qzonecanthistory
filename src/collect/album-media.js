'use strict';
const crypto = require('crypto');

const CANDIDATE_ATTRS = ['data-origin-src', 'data-src', 'data-url', 'src'];
const PHOTO_HOST = /photo\.store\.qq\.com|qpic\.cn|photo\.qzone\.qq\.com/i;
const VIDEO_URL = /\.(?:mp4|webm|mov)(?:[?#]|$)/i;
const STREAM_URL = /\.(?:m3u8|mpd)(?:[?#]|$)|^blob:/i;
const EXCLUDE_SEGMENT = /^(?:avatar|face|icon|logo)s?$/i;
const EXCLUDE_NAME = /^(?:avatar|face|icon|logo)(?:[._-][^/]*)?$/i;

/** 只检查路径中的已知头像/图标目录段与末段文件名，不扫描查询串或路径中的 hash */
function isExcludedUrl(url) {
  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch (_) {
    pathname = String(url).split(/[?#]/)[0];
  }
  const segs = pathname.split('/').filter(Boolean);
  if (!segs.length) return false;
  for (let i = 0; i < segs.length - 1; i++) {
    if (EXCLUDE_SEGMENT.test(segs[i])) return true;
  }
  return EXCLUDE_NAME.test(segs[segs.length - 1]);
}

function attrValue(tag, name) {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
  const m = re.exec(tag);
  if (!m) return null;
  if (m[1] !== undefined) return m[1];
  if (m[2] !== undefined) return m[2];
  return m[3];
}

function normalizeUrl(raw) {
  let url = String(raw || '').replace(/&amp;/g, '&').trim();
  if (url.startsWith('//')) url = `https:${url}`;
  return url;
}

/** 视频稳定 id：优先页面给的原始 id，否则用 origin+pathname 的 sha1 前缀（忽略签名查询串） */
function stableVideoId(url, rawId) {
  const id = rawId == null ? '' : String(rawId).trim();
  if (id) return id;
  let pathOnly = String(url || '').split(/[?#]/)[0];
  try {
    const u = new URL(url);
    pathOnly = u.origin + u.pathname;
  } catch (_) { /* 非法 URL 退化为去查询串的原文 */ }
  return 'vid_' + crypto.createHash('sha1').update(pathOnly).digest('hex').slice(0, 16);
}

/** data-src 可能是 JSON 数组或逗号分隔的多地址 */
function parseUrlList(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      return Array.isArray(arr) ? arr.map(String) : [];
    } catch (_) {
      return [];
    }
  }
  if (s.includes(',') && !/^https?:\/\//i.test(s)) return s.split(',').map((x) => x.trim()).filter(Boolean);
  return [s];
}

/** 收集 <a>/<video> 元素及其内联内容（<video> 取自身标签，<a> 取到最近的 </a>） */
function scanMediaElements(html) {
  const s = String(html || '');
  const lower = s.toLowerCase();
  const out = [];
  const re = /<(a|video)\b[^>]*>/gi;
  let m;
  while ((m = re.exec(s))) {
    const name = m[1].toLowerCase();
    let inner = '';
    if (name === 'a') {
      const close = lower.indexOf('</a>', re.lastIndex);
      if (close !== -1) inner = s.slice(re.lastIndex, close);
    }
    out.push({ tag: m[0], inner });
  }
  return out;
}

/**
 * 从相册页 HTML 分离照片 / 渐进视频 / 不支持的流媒体。
 * 视频封面（<img> 或 video[poster]）不计入照片；头像与图标被排除。
 */
function extractAlbumMedia(html, opts = {}) {
  void opts;
  const s = String(html || '');
  const photos = [];
  const videos = [];
  const unknownMedia = [];
  const seenPhoto = new Set();
  const seenVideo = new Set();
  const seenUnknown = new Set();
  const posterUrls = new Set();

  for (const el of scanMediaElements(s)) {
    const href = attrValue(el.tag, 'href') || attrValue(el.tag, 'src')
      || attrValue(el.tag, 'data-url') || attrValue(el.tag, 'data-src');
    const rawId = attrValue(el.tag, 'data-vid') || attrValue(el.tag, 'vid');
    const posterTag = /<img\b[^>]*>/i.exec(el.inner);
    const poster = attrValue(el.tag, 'poster')
      || (posterTag ? (attrValue(posterTag[0], 'src') || attrValue(posterTag[0], 'data-src')) : null);
    const posterUrl = poster ? normalizeUrl(poster) : null;
    if (posterUrl && PHOTO_HOST.test(posterUrl)) posterUrls.add(posterUrl);

    for (const raw of parseUrlList(normalizeUrl(href))) {
      if (STREAM_URL.test(raw)) {
        if (!seenUnknown.has(raw)) {
          seenUnknown.add(raw);
          unknownMedia.push({ url: raw, reason: 'stream_unsupported' });
        }
        continue;
      }
      if (!VIDEO_URL.test(raw)) continue;
      const key = stableVideoId(raw, rawId);
      if (seenVideo.has(key)) continue;
      seenVideo.add(key);
      videos.push({ url: raw, posterUrl, videoKey: key });
    }
  }

  const tagRe = /<img\b[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(s))) {
    const tag = m[0];
    for (const name of CANDIDATE_ATTRS) {
      const raw = attrValue(tag, name);
      if (!raw) continue;
      const url = normalizeUrl(raw);
      if (!PHOTO_HOST.test(url)) continue;
      if (isExcludedUrl(url)) continue;
      if (posterUrls.has(url)) continue;
      if (!seenPhoto.has(url)) {
        seenPhoto.add(url);
        photos.push({ url });
      }
      break;
    }
  }

  return { photos, videos, unknownMedia };
}

/** 兼容旧接口：只返回照片 URL 数组 */
function extractPhotoUrls(html) {
  return extractAlbumMedia(html).photos.map((p) => p.url);
}

/** 检测相册页是否存在下一页入口（pager_next_* 任意元素，或文本含「下一页」的 <a>/<span>） */
function nextPageInfo(html) {
  const s = String(html || '');
  if (/\bid\s*=\s*["']pager_next_[^"']*["']/i.test(s)) return { hasNext: true };
  const tagRe = /<(a|span)\b[^>]*>[\s\S]*?<\/\1>/gi;
  let m;
  while ((m = tagRe.exec(s))) {
    const text = m[0].replace(/<[^>]*>/g, '').trim();
    if (/没有\s*下\s*一\s*页/.test(text)) continue;
    if (/下\s*一\s*页/.test(text)) return { hasNext: true };
  }
  return { hasNext: false };
}

module.exports = { extractAlbumMedia, extractPhotoUrls, nextPageInfo, stableVideoId };
