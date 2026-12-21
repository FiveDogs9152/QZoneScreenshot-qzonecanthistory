'use strict';

/**
 * 相册列表解析：QQ空间 photo v7 把全部元数据放在 .mod-album 的 data-* 属性上，
 * 比解析 DOM 文本稳得多。
 *   data-id            相册 id（用于目录名/详情 URL）
 *   data-name          相册名
 *   data-desc          描述
 *   data-total         照片数
 *   data-createtime    创建时间（Unix 秒）
 *   data-lastuploadtime 最后上传（Unix 秒）
 *   data-priv/allowaccess 权限
 * 封面图在 .js-cover-img[src]，带 &amp; 实体需反转义。
 */
function attr(tag, name) {
  const re = new RegExp(`\\b${name}="([^"]*)"`);
  const m = re.exec(tag);
  return m ? m[1] : null;
}

function unescapeHtml(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** 视频数：优先 data-video-total/data-video-count，否则回落到页面里的视频元素数 */
function videoCountOf(tag, tail) {
  const declared = Number(attr(tag, 'data-video-total') || attr(tag, 'data-video-count'));
  if (Number.isFinite(declared) && declared > 0) return declared;
  const m = /data-video-total="(\d+)"/.exec(tail);
  if (m) return Number(m[1]);
  return (tail.match(/<(?:video|div)[^>]*\bdata-video-(?:url|src)="[^"]+"/g) || []).length;
}

function parseAlbums(html, uin) {
  const out = [];
  const re = /<div\b[^>]*class="[^"]*\bmod-album\b[^"]*"[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const id = attr(tag, 'data-id');
    if (!id) continue;
    const name = unescapeHtml(attr(tag, 'data-name') || '');
    const desc = unescapeHtml(attr(tag, 'data-desc') || '');
    const total = Number(attr(tag, 'data-total') || 0);
    const tail = html.slice(m.index + tag.length, m.index + tag.length + 4000);
    const cover = /<img[^>]*class="[^"]*js-cover-img[^"]*"[^>]*src="([^"]+)"/.exec(tail);
    out.push({
      albumId: id,
      name,
      desc: desc && desc !== 'undefined' ? desc : '',
      photoCount: Number.isFinite(total) ? total : 0,
      videoCount: videoCountOf(tag, tail),
      createTime: Number(attr(tag, 'data-createtime')) || null,
      lastUpload: Number(attr(tag, 'data-lastuploadtime')) || null,
      privacy: attr(tag, 'data-priv'),
      allowAccess: attr(tag, 'data-allowaccess'),
      coverUrl: cover ? unescapeHtml(cover[1]) : null,
      albumUrl: `https://user.qzone.qq.com/${uin || '{uin}'}/photo/${id}`,
    });
  }
  const seen = new Set();
  return out.filter((a) => (seen.has(a.albumId) ? false : (seen.add(a.albumId), true)));
}

module.exports = { parseAlbums };
