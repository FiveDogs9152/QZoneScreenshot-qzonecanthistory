'use strict';
const fs = require('fs');
const path = require('path');

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const CSS = `:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0 auto;padding:24px;font:15px/1.65 -apple-system,"Segoe UI",system-ui,"Microsoft YaHei",sans-serif;max-width:1040px}
h1{font-size:21px;margin:0 0 4px}
h2{font-size:15px;margin:26px 0 10px;opacity:.75;letter-spacing:.04em}
.sub{opacity:.6;font-size:13px;margin-bottom:14px}
nav{display:flex;gap:6px;margin:14px 0 6px;flex-wrap:wrap}
nav a{padding:6px 12px;border:1px solid #8884;border-radius:999px;font-size:14px}
nav a.on{background:#8882;font-weight:600}
input[type=search]{width:100%;padding:10px 12px;font-size:15px;border:1px solid #8884;border-radius:10px;background:transparent;color:inherit}
.year{margin:22px 0 8px;font-weight:600;opacity:.75;font-size:14px;letter-spacing:.04em}
article{display:flex;gap:12px;padding:10px;border:1px solid #8883;border-radius:12px;margin:8px 0;align-items:flex-start}
article img{width:112px;height:112px;object-fit:cover;border-radius:8px;background:#8882;flex:none}
article .m{min-width:0;flex:1}
article .t{white-space:pre-wrap;word-break:break-word}
article .k{opacity:.55;font-size:12px;margin-top:6px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px}
.alb{border:1px solid #8883;border-radius:12px;overflow:hidden}
.alb img{display:block;width:100%;height:130px;object-fit:cover;background:#8882}
.alb .n{padding:8px 10px;font-size:14px}
.alb .n span{display:block;opacity:.55;font-size:12px}
.msg{padding:10px;border:1px solid #8883;border-radius:12px;margin:8px 0;display:flex;gap:12px;align-items:flex-start}
.msg img{width:88px;border-radius:8px;flex:none;background:#8882}
.msg .t{white-space:pre-wrap;word-break:break-word}
a{color:inherit;text-decoration:none}
.empty{opacity:.5;padding:20px 0}
.hd{padding:18px;border:1px solid #8883;border-radius:14px}
.hd .row{opacity:.65;font-size:13px;margin-top:6px}
.shot{width:100%;border:1px solid #8883;border-radius:10px;margin:10px 0;background:#8881}
.cm{border-top:1px dashed #8884;padding:8px 0;font-size:14px}
.cm b{font-weight:600}
.cm i{opacity:.5;font-style:normal;font-size:12px;margin-left:8px}
.back{font-size:14px;opacity:.7}`;

function page({ title, body, script, active }) {
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
<script src="data.js"></script>
<nav><a href="index.html" class="${active === 'feed' ? 'on' : ''}">说说</a><a href="album.html" class="${active === 'album' ? 'on' : ''}">相册</a><a href="album.html#board" class="${active === 'board' ? 'on' : ''}">留言板</a></nav>
<body>
${body}
${script || ''}
`;
}

const relOf = (dir) => String(dir || '').replace(/\\/g, '/').replace(/^data\/out\//, '');

/** UTC ISO → 本地 «2026-11-06 07:29»，跟正文里的中文日期放在一起更自然 */
function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 组装归档数据（一个对象，供 index/item/album/board 共用） */
function buildData(records, opts = {}) {
  const feed = records.filter((r) => (r.section || 'feed') === 'feed').map((r) => {
    const meta = (opts.metas || {})[r.feedId] || null;
    return {
      id: r.feedId,
      y: String(r.postedAt || '').slice(0, 4),
      at: r.postedAt || null,
      atRaw: r.postedAtRaw || null,
      text: r.text || '',
      device: r.device || null,
      like: r.like ?? null,
      comment: r.comment ?? null,
      dir: relOf(r.dir),
      status: r.status || null,
      m: meta ? {
        counts: meta.counts, visibility: meta.visibility, comments: meta.comments || [],
        images: (meta.images || []).map((im) => ({ file: im.file || null, url: im.url || null })),
        flags: meta.flags || {}, artifacts: meta.artifacts || {},
      } : null,
    };
  }).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));

  const albums = records.filter((r) => r.section === 'album').map((r) => ({
    id: r.feedId, name: r.text || '', dir: relOf(r.dir), photos: r.photoCount ?? null, at: r.postedAt || null,
  }));

  const board = records.filter((r) => r.section === 'board').map((r) => ({
    id: r.feedId, author: r.author || '', text: r.text || '', at: r.postedAt || '', dir: relOf(r.dir),
  })).sort((a, b) => String(b.at).localeCompare(String(a.at)));

  return { generatedAt: fmtTime(opts.generatedAt), title: opts.title || '我的 QQ 空间存档', feed, albums, board };
}

function buildSearchIndex(data) {
  return data.feed.map((x) => ({
    id: x.id, y: x.y, at: x.at, atRaw: x.atRaw, text: x.text, device: x.device,
    like: x.like, comment: x.comment,
    comments: (x.m && x.m.comments ? x.m.comments : []).map((c) => `${c.author}: ${c.text}`),
  }));
}

function buildIndex(data) {
  const body = `<h1>${esc(data.title)}</h1>
<div class="sub">说说 ${data.feed.length} 条 · 相册 ${data.albums.length} 个 · 留言 ${data.board.length} 条 · 离线可用 · 生成于 ${esc(data.generatedAt)}</div>
<input type="search" id="q" placeholder="搜索正文 / 设备 / 评论 / 年份" autocomplete="off">
<div id="list"></div>`;

  const script = `<script>
(function(){
  var QZ = window.QZ_DATA || {feed:[]};
  var list = document.getElementById('list'), q = document.getElementById('q');
  function card(x){
    var imgs = (x.m && x.m.images) || [];
    var thumb = imgs.length && imgs[0].file ? '<img loading="lazy" src="../out/' + x.dir + '/imgs/' + imgs[0].file + '" onerror="this.remove()">' : '';
    return '<article>' + thumb
      + '<div class="m"><a href="item.html?f=' + encodeURIComponent(x.id) + '"><div class="t">'
      + (x.text || '（无正文）').slice(0,240).replace(/[&<>]/g, function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;'}[c]})
      + '</div></a><div class="k">' + (x.atRaw || '') + (x.device ? ' · ' + x.device : '')
      + (x.comment ? ' · ' + x.comment + ' 条评论' : '') + '</div></div></article>';
  }
  function render(f){
    var out = '', seen = {};
    QZ.feed.filter(function(x){
      if (!f) return true;
      var hay = (x.text + ' ' + (x.device || '') + ' ' + x.y + ' ' + ((x.m && x.m.comments) || []).map(function(c){return c.text}).join(' ')).toLowerCase();
      return hay.indexOf(f) >= 0;
    }).forEach(function(x){
      if (!seen[x.y]) { seen[x.y] = 1; out += '<div class="year">' + x.y + '</div>'; }
      out += card(x);
    });
    list.innerHTML = out || '<div class="empty">没有匹配的条目</div>';
  }
  render('');
  q.addEventListener('input', function(){ render(q.value.trim().toLowerCase()); });
})();
</script>`;
  return page({ title: data.title, body, script, active: 'feed' });
}

function buildItem() {
  const body = `<div id="one"></div><p class="back"><a href="index.html">← 返回列表</a></p>`;
  const script = `<script>
(function(){
  var QZ = window.QZ_DATA || {feed:[]};
  var id = new URLSearchParams(location.search).get('f');
  var x = QZ.feed.filter(function(v){ return v.id === id; })[0];
  var box = document.getElementById('one');
  if (!x) { box.innerHTML = '<div class="empty">找不到该条目：' + (id || '') + '</div>'; return; }
  var h = '<div class="hd"><div class="t">' + (x.text || '（无正文）').replace(/[&<>]/g, function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;'}[c]}) + '</div>'
    + '<div class="row">' + (x.atRaw || '') + ' · ' + (x.at || '') + (x.device ? ' · 来自 ' + x.device : '')
    + (x.m && x.m.counts ? ' · 赞 ' + (x.m.counts.like ?? '-') + ' · 评论 ' + (x.m.counts.comment ?? '-') : '') + '</div></div>';
  if (x.m && x.m.artifacts && x.m.artifacts.detail) h += '<img class="shot" src="../out/' + x.dir + '/detail.png">';
  else if (x.m && x.m.artifacts && x.m.artifacts.card) h += '<img class="shot" src="../out/' + x.dir + '/card.png">';
  (x.m && x.m.images || []).forEach(function(im, i){
    if (im.file) h += '<img class="shot" src="../out/' + x.dir + '/imgs/' + im.file + '" alt="配图 ' + (i+1) + '">';
  });
  var cs = (x.m && x.m.comments) || [];
  if (cs.length) {
    h += '<h2>评论 ' + cs.length + '</h2>';
    cs.forEach(function(c){
      h += '<div class="cm"><b>' + (c.author || '') + '</b><i>' + (c.atRaw || '') + '</i><div class="t">'
        + (c.text || '').replace(/[&<>]/g, function(ch){return {'&':'&amp;','<':'&lt;','>':'&gt;'}[ch]}) + '</div></div>';
    });
  }
  h += '<p class="back"><a href="../out/' + x.dir + '/card.png">原始卡片截图</a> · <a href="../out/' + x.dir + '/meta.json">meta.json</a></p>';
  box.innerHTML = h;
})();
</script>`;
  return page({ title: '条目详情', body, script, active: 'feed' });
}

function buildAlbumPage(data) {
  const body = `<h1>相册与留言板</h1>
<div class="sub">相册 ${data.albums.length} 个 · 留言 ${data.board.length} 条</div>
<h2>相册</h2><div class="grid" id="alb"></div>
<h2 id="board">留言板</h2><div id="msgs"></div>`;
  const script = `<script>
(function(){
  var QZ = window.QZ_DATA || {albums:[],board:[]};
  document.getElementById('alb').innerHTML = QZ.albums.length ? QZ.albums.map(function(a){
    return '<div class="alb"><img loading="lazy" src="../out/' + a.dir + '/cover.jpg" onerror="this.style.visibility=\\'hidden\\'">'
      + '<div class="n">' + (a.name || '未命名') + '<span>' + (a.photos ?? '?') + ' 张 · ' + (a.at || '').slice(0,10) + '</span></div></div>';
  }).join('') : '<div class="empty">没有相册</div>';
  document.getElementById('msgs').innerHTML = QZ.board.length ? QZ.board.map(function(m){
    return '<div class="msg"><img loading="lazy" src="../out/' + m.dir + '/card.png" onerror="this.style.visibility=\\'hidden\\'">'
      + '<div><div class="t">' + (m.text || '').replace(/[&<>]/g, function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;'}[c]})
      + '</div><div class="k" style="opacity:.55;font-size:12px">' + (m.author || '') + ' · ' + (m.at || '').slice(0,16) + '</div></div></div>';
  }).join('') : '<div class="empty">没有留言</div>';
})();
</script>`;
  return page({ title: '相册与留言板', body, script, active: 'album' });
}

function dedupe(records) {
  const m = new Map();
  for (const r of records) {
    if (!r || !r.feedId) continue;
    const key = `${r.section || 'feed'}:${r.feedId}`;
    m.set(key, { ...(m.get(key) || {}), ...r });
  }
  return [...m.values()];
}

/** 读取 meta.json 汇总成 metas 表（feedId → meta） */
function loadMetas(records) {
  const metas = {};
  for (const r of records) {
    if ((r.section || 'feed') !== 'feed') continue;
    const p = path.join(require('../config').ROOT, r.dir || '', 'meta.json');
    try { metas[r.feedId] = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { /* 缺 meta 不影响列表 */ }
  }
  return metas;
}

function writeArchive(dir, records, opts = {}) {
  const list = dedupe(records);
  const metas = opts.metas || loadMetas(list);
  const data = buildData(list, { ...opts, metas });
  fs.mkdirSync(dir, { recursive: true });
  const dataObj = { ...data, k: undefined };
  fs.writeFileSync(path.join(dir, 'data.js'),
    `window.QZ_DATA = ${JSON.stringify(dataObj)};\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'index.html'), buildIndex(data), 'utf8');
  fs.writeFileSync(path.join(dir, 'item.html'), buildItem(), 'utf8');
  fs.writeFileSync(path.join(dir, 'album.html'), buildAlbumPage(data), 'utf8');
  fs.writeFileSync(path.join(dir, 'search-index.json'),
    JSON.stringify(buildSearchIndex(data), null, 2), 'utf8');
  return {
    index: path.join(dir, 'index.html'), count: data.feed.length,
    albums: data.albums.length, board: data.board.length,
  };
}

module.exports = { buildIndex, buildSearchIndex, buildData, writeArchive, dedupe, page, esc };
