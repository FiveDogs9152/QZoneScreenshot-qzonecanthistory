'use strict';
/**
 * 从 iframe 内的说说列表 HTML 解析条目。
 * 结构实测见 spec §6.1：<ol id="msgList"><li class="feed" data-tid=...>…
 */
const { parseCnDateTime } = require('../util/time');

const ITEM_OPEN = /<li\b(?=[^>]*class="[^"]*\bfeed\b)[^>]*>/g;

function unescapeHtml(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}
function stripTags(s) { return unescapeHtml(String(s).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim(); }

function attrIn(tag, name) {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag || '');
  return m ? unescapeHtml(m[1]) : null;
}
function firstTagByClass(html, cls) {
  const re = new RegExp(`<([a-zA-Z][\\w-]*)\\b[^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*>`, 'i');
  const m = re.exec(html);
  return m ? m[0] : null;
}
function innerByClass(html, cls) {
  const open = firstTagByClass(html, cls);
  if (!open) return null;
  const start = html.indexOf(open) + open.length;
  const tagName = /^<([a-zA-Z][\w-]*)/.exec(open)[1].toLowerCase();
  const closeRe = new RegExp(`</${tagName}>`, 'i');
  const rest = html.slice(start);
  const m = closeRe.exec(rest);
  return m ? rest.slice(0, m.index) : rest;
}

function parseOne(html) {
  const openTag = ITEM_OPEN.exec('') || null; // 占位，避免 lastIndex 复用问题
  void openTag;
  const self = /^<li\b[^>]*>/.exec(html)[0];
  const feedId = attrIn(self, 'data-tid');
  const uin = attrIn(self, 'data-uin');

  const textRaw = innerByClass(html, 'content');
  const text = textRaw == null ? '' : stripTags(textRaw);

  const authorRaw = innerByClass(html, 'qz_311_author');
  const author = authorRaw == null ? null : stripTags(authorRaw);

  const timeTag = firstTagByClass(html, 'goDetail');
  const postedAtRaw = timeTag ? attrIn(timeTag, 'title') : null;
  const postedAt = parseCnDateTime(postedAtRaw);

  const devTag = firstTagByClass(html, 'custom-tail');
  let device = null;
  if (devTag) device = attrIn(devTag, 'title') || stripTags(innerByClass(html, 'custom-tail'));

  const maskTag = firstTagByClass(html, 'private_show');
  let visibility = 'public';
  if (maskTag && !/\bnone\b/.test(attrIn(maskTag, 'class') || '')) visibility = 'private';

  // 列表里的 .feed_like 是模板默认值（实测全是 4917 且 display:none），不可信 → null
  const likeTag = firstTagByClass(html, 'feed_like');
  let like = null;
  if (likeTag && !/display\s*:\s*none/i.test(attrIn(likeTag, 'style') || '')) {
    const likeRaw = innerByClass(html, 'feed_like');
    const n = likeRaw ? /(\d+)/.exec(stripTags(likeRaw)) : null;
    like = n ? Number(n[1]) : 0;
  }
  const cm = /评论\s*\((\d+)\)/.exec(html);
  const comment = cm ? Number(cm[1]) : 0;

  // 只在「正文/配图」区域找图：comments 里也有 img（rel="comment_photo"），不能算成说说配图
  const cutAt = ['class="box_extra', 'class="mod_comment', 'class="comments_content']
    .map((k) => html.indexOf(k)).filter((i) => i > 0);
  const mediaHtml = cutAt.length ? html.slice(0, Math.min(...cutAt)) : html;
  const imageUrls = [];
  const imgRe = /<img\b[^>]*src="([^"]*photo\.store\.qq\.com[^"]*)"/g;
  let im; while ((im = imgRe.exec(mediaHtml))) imageUrls.push(unescapeHtml(im[1]));
  const uniqImages = [...new Set(imageUrls)];

  const hasMore = /class="[^"]*has_more_con\b/.test(html);

  return {
    feedId, uin, author, text,
    postedAtRaw, postedAt,
    postedAtSource: postedAt ? 'list-absolute' : null,
    device, visibility,
    counts: { like, comment, forward: 0, view: null },
    imageUrls: uniqImages,
    hasMore,
  };
}

function sliceItems(html) {
  const starts = [];
  ITEM_OPEN.lastIndex = 0;
  let m;
  while ((m = ITEM_OPEN.exec(html))) starts.push({ at: m.index, end: m.index + m[0].length });
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i].at;
    const to = i + 1 < starts.length ? starts[i + 1].at : html.indexOf('</ol>', from) > 0 ? html.indexOf('</ol>', from) : html.length;
    out.push(html.slice(from, to));
  }
  return out;
}

function parseFeedNodes(html) {
  return sliceItems(String(html || '')).map(parseOne).filter((x) => x.feedId);
}

module.exports = { parseFeedNodes, sliceItems, stripTags, unescapeHtml };
