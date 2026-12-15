'use strict';

const CANDIDATE_ATTRS = ['data-origin-src', 'data-src', 'data-url', 'src'];
const PHOTO_HOST = /photo\.store\.qq\.com|qpic\.cn|photo\.qzone\.qq\.com/i;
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

/** 从 <img> 提取相册照片 URL：按候选属性顺序取第一个合法且非头像/图标的地址，去重保序 */
function extractPhotoUrls(html) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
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
      if (!seen.has(url)) {
        seen.add(url);
        out.push(url);
      }
      break;
    }
  }
  return out;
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

module.exports = { extractPhotoUrls, nextPageInfo };
