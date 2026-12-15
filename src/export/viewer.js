'use strict';

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtWhen(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function countOf(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

const CSS = `:root{
  color-scheme:light dark;
  --bg:#f4f2ec;
  --bg-soft:#eae7df;
  --surface:#fffdf8;
  --surface-2:#f8f6f0;
  --surface-translucent:rgba(255,253,248,.9);
  --ink:#1d2521;
  --muted:#68726d;
  --line:#ddd9cf;
  --placeholder:#e9e5dc;
  --accent:#2f6f5e;
  --accent-strong:#1f5647;
  --accent-soft:#e2efe9;
  --accent-2:#d67d45;
  --glow:rgba(47,111,94,.10);
  --shadow-sm:0 1px 2px rgba(31,45,38,.05);
  --shadow:0 14px 38px rgba(31,45,38,.08);
  --shadow-lg:0 28px 80px rgba(20,30,26,.25);
  --overlay:rgba(18,24,21,.55);
}
@media (prefers-color-scheme:dark){
  :root{
    --bg:#121615;
    --bg-soft:#1a201e;
    --surface:#1d2422;
    --surface-2:#242c29;
    --surface-translucent:rgba(29,36,34,.9);
    --ink:#e7ede9;
    --muted:#98a39d;
    --line:#313b37;
    --placeholder:#27312d;
    --accent:#7cc4ad;
    --accent-strong:#a7e2ce;
    --accent-soft:rgba(124,196,173,.14);
    --accent-2:#f0a66f;
    --glow:rgba(124,196,173,.08);
    --shadow-sm:0 1px 2px rgba(0,0,0,.3);
    --shadow:0 14px 38px rgba(0,0,0,.28);
    --shadow-lg:0 28px 80px rgba(0,0,0,.5);
    --overlay:rgba(0,0,0,.72);
  }
}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;
  min-height:100vh;
  background:radial-gradient(circle at 12% -4%,var(--glow),transparent 44%),var(--bg);
  color:var(--ink);
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  font-size:15px;
  line-height:1.65;
}
body.locked{overflow:hidden}
button,input,select{font:inherit;color:inherit}
button{cursor:pointer}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.page{max-width:1120px;margin:0 auto;padding:28px 20px 72px}
.hero{
  position:relative;
  overflow:hidden;
  padding:28px 30px;
  border:1px solid var(--line);
  border-radius:22px;
  background:var(--surface);
  box-shadow:var(--shadow);
}
.hero::before{
  content:"";
  position:absolute;
  inset:0 0 auto 0;
  height:4px;
  background:linear-gradient(90deg,var(--accent),var(--accent-2));
}
.eyebrow{
  color:var(--accent);
  font-size:11px;
  font-weight:750;
  letter-spacing:.17em;
  text-transform:uppercase;
}
h1{
  margin:8px 0 12px;
  font-size:clamp(25px,4vw,36px);
  line-height:1.2;
  letter-spacing:-.02em;
}
.hero-meta{
  display:flex;
  flex-wrap:wrap;
  gap:6px 20px;
  color:var(--muted);
  font-size:13px;
}
.hero-stats{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}
.stat{
  display:inline-flex;
  align-items:baseline;
  gap:5px;
  padding:6px 12px;
  border-radius:999px;
  background:var(--accent-soft);
  color:var(--accent-strong);
  font-size:13px;
  font-weight:600;
}
.stat b{font-size:15px}
.toolbar{
  position:sticky;
  top:12px;
  z-index:20;
  display:flex;
  align-items:center;
  flex-wrap:wrap;
  gap:10px 12px;
  margin:18px 0 22px;
  padding:11px;
  border:1px solid var(--line);
  border-radius:16px;
  background:var(--surface-translucent);
  box-shadow:var(--shadow-sm);
  backdrop-filter:blur(10px);
}
.tabs{
  display:flex;
  gap:3px;
  padding:4px;
  border-radius:12px;
  background:var(--bg-soft);
}
.tab{
  border:0;
  border-radius:9px;
  background:transparent;
  padding:8px 14px;
  color:var(--muted);
  font-size:14px;
  white-space:nowrap;
  transition:background .15s,color .15s,box-shadow .15s;
}
.tab:hover{color:var(--ink)}
.tab[aria-selected="true"]{
  background:var(--surface);
  color:var(--ink);
  font-weight:650;
  box-shadow:var(--shadow-sm);
}
.tab-count{
  display:inline-block;
  min-width:18px;
  margin-left:3px;
  color:var(--muted);
  font-size:11px;
  font-variant-numeric:tabular-nums;
}
.filters{
  display:flex;
  flex:1 1 300px;
  justify-content:flex-end;
  gap:8px;
  min-width:0;
}
.search-input,.year-select{
  height:38px;
  border:1px solid var(--line);
  border-radius:10px;
  background:var(--surface);
  padding:0 11px;
  outline:none;
  transition:border-color .15s,box-shadow .15s;
}
.search-input{flex:1 1 220px;min-width:0}
.year-select{flex:0 0 auto;padding-right:28px}
.search-input:focus,.year-select:focus{
  border-color:var(--accent);
  box-shadow:0 0 0 3px var(--accent-soft);
}
.card{
  border:1px solid var(--line);
  background:var(--surface);
  box-shadow:var(--shadow-sm);
  transition:transform .16s,border-color .16s,box-shadow .16s;
}
.card[role="button"]{cursor:pointer}
.card[role="button"]:hover,.card[role="button"]:focus-visible{
  transform:translateY(-2px);
  border-color:var(--accent);
  box-shadow:var(--shadow);
}
.feed-list{
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(340px,1fr));
  gap:14px;
}
.feed-card{
  display:flex;
  gap:15px;
  align-items:flex-start;
  padding:14px;
  border-radius:16px;
}
.thumb{
  position:relative;
  flex:0 0 112px;
  width:112px;
  height:112px;
  overflow:hidden;
  border-radius:12px;
  background:var(--placeholder);
}
.feed-body{
  display:flex;
  flex:1;
  flex-direction:column;
  gap:8px;
  min-width:0;
  min-height:112px;
}
.feed-text{
  margin:0;
  white-space:pre-wrap;
  overflow-wrap:anywhere;
  line-height:1.62;
  display:-webkit-box;
  overflow:hidden;
  -webkit-box-orient:vertical;
  -webkit-line-clamp:4;
}
.meta-row{
  display:flex;
  flex-wrap:wrap;
  gap:5px 10px;
  align-items:center;
  margin-top:auto;
  color:var(--muted);
  font-size:12px;
}
.meta-chip{
  display:inline-flex;
  align-items:center;
  max-width:100%;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}
.meta-chip + .meta-chip::before{content:"·";margin-right:10px;color:var(--line)}
.album-grid{
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(220px,1fr));
  gap:16px;
}
.album-card{overflow:hidden;border-radius:16px}
.album-cover{position:relative;width:100%;aspect-ratio:4/3;background:var(--placeholder)}
.album-info{padding:12px 14px 14px}
.album-name{
  margin:0 0 5px;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
  font-size:15px;
  font-weight:650;
}
.album-desc{
  margin:0 0 8px;
  color:var(--muted);
  font-size:13px;
  display:-webkit-box;
  overflow:hidden;
  -webkit-box-orient:vertical;
  -webkit-line-clamp:2;
}
.board-list{display:grid;gap:12px}
.board-card{
  display:flex;
  gap:14px;
  align-items:flex-start;
  padding:12px;
  border-radius:14px;
}
.board-card .thumb{flex-basis:116px;width:116px;height:88px;border-radius:10px}
.board-card .feed-body{min-height:88px}
.board-card .meta-row{margin-top:0}
.board-author{font-weight:650}
.empty{
  padding:46px 20px;
  border:1px dashed var(--line);
  border-radius:16px;
  background:var(--surface-2);
  color:var(--muted);
  text-align:center;
}
.empty strong{display:block;margin-bottom:5px;color:var(--ink);font-size:16px}
.empty p{margin:0;font-size:13px}
.empty.compact{padding:26px 16px}
.img-wrap{
  position:relative;
  display:flex;
  align-items:center;
  justify-content:center;
  width:100%;
  height:100%;
  overflow:hidden;
  background:var(--placeholder);
}
.img-wrap img{
  position:absolute;
  inset:0;
  display:block;
  width:100%;
  height:100%;
  object-fit:cover;
}
.img-wrap .placeholder{
  padding:8px;
  color:var(--muted);
  font-size:12px;
  line-height:1.5;
  text-align:center;
}
.img-wrap:not(.is-missing) .placeholder{display:none}
.img-wrap.is-missing img{display:none}
.overlay{
  position:fixed;
  inset:0;
  z-index:50;
  display:flex;
  align-items:flex-start;
  justify-content:center;
  padding:28px 16px;
  overflow-y:auto;
  background:var(--overlay);
}
.modal{
  position:relative;
  width:min(860px,100%);
  margin:auto;
  padding:26px;
  border:1px solid var(--line);
  border-radius:20px;
  background:var(--surface);
  box-shadow:var(--shadow-lg);
}
.icon-btn{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  width:34px;
  height:34px;
  border:1px solid var(--line);
  border-radius:999px;
  background:var(--surface);
  color:var(--ink);
  font-size:20px;
  line-height:1;
  transition:background .15s,border-color .15s;
}
.icon-btn:hover{background:var(--bg-soft);border-color:var(--accent)}
.modal-close{position:absolute;top:13px;right:13px;z-index:2}
.detail-head{padding-right:40px;margin-bottom:12px}
.detail-head .eyebrow{color:var(--accent-2)}
.modal-title{margin:4px 0 0;font-size:22px;line-height:1.35;letter-spacing:-.01em;overflow-wrap:anywhere}
.detail-chips{display:flex;flex-wrap:wrap;gap:5px 10px;margin:0 0 16px;color:var(--muted);font-size:12px}
.detail-chips .meta-chip + .meta-chip::before{content:"·";margin-right:10px;color:var(--line)}
.detail-shot,.gallery-item,.photo-item{
  position:relative;
  overflow:hidden;
  border:1px solid var(--line);
  background:var(--placeholder);
}
.detail-shot{
  width:100%;
  max-height:68vh;
  margin:0 0 16px;
  border-radius:14px;
  cursor:zoom-in;
}
.detail-shot .img-wrap{height:auto;min-height:120px;max-height:68vh}
.detail-shot .img-wrap img{position:static;width:auto;max-width:100%;height:auto;max-height:68vh;object-fit:contain}
.detail-text{
  margin:0 0 18px;
  white-space:pre-wrap;
  overflow-wrap:anywhere;
  font-size:16px;
  line-height:1.8;
}
.section-title{
  margin:22px 0 10px;
  padding-top:16px;
  border-top:1px solid var(--line);
  font-size:13px;
  font-weight:700;
  letter-spacing:.04em;
  color:var(--muted);
}
.gallery{
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(140px,1fr));
  gap:10px;
}
.gallery-item{aspect-ratio:1;border-radius:10px;cursor:zoom-in}
.gallery-item .img-wrap img,.photo-item .img-wrap img{object-fit:cover}
.photo-grid{
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(160px,1fr));
  gap:12px;
  margin-top:16px;
}
.photo-item{aspect-ratio:1;border-radius:12px;cursor:zoom-in}
.comment-list{margin-top:2px}
.comment{padding:10px 0;border-top:1px dashed var(--line);font-size:14px}
.comment:first-child{border-top:0;padding-top:2px}
.comment-top{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px}
.comment-author{font-weight:650}
.comment-time{color:var(--muted);font-size:12px}
.comment-text{margin-top:3px;white-space:pre-wrap;overflow-wrap:anywhere}
.lightbox{
  position:fixed;
  inset:0;
  z-index:90;
  display:flex;
  align-items:center;
  justify-content:center;
  background:rgba(8,10,9,.94);
  color:#f4f6f4;
}
.lb-stage{
  display:flex;
  align-items:center;
  justify-content:center;
  width:100%;
  height:100%;
  padding:54px 74px 58px;
}
.lb-content{display:flex;align-items:center;justify-content:center;max-width:100%;max-height:100%}
.lb-img{
  display:block;
  max-width:calc(100vw - 148px);
  max-height:calc(100vh - 112px);
  object-fit:contain;
  border-radius:6px;
  box-shadow:0 20px 70px rgba(0,0,0,.5);
}
.lb-missing{
  padding:28px 34px;
  border:1px dashed rgba(255,255,255,.28);
  border-radius:14px;
  color:rgba(255,255,255,.72);
  font-size:14px;
}
.lb-btn{
  position:absolute;
  z-index:2;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  width:44px;
  height:44px;
  border:1px solid rgba(255,255,255,.22);
  border-radius:999px;
  background:rgba(20,24,22,.72);
  color:#fff;
  font-size:26px;
  line-height:1;
}
.lb-btn:hover{background:rgba(255,255,255,.16)}
.lb-btn:disabled{opacity:.3;cursor:default}
.lb-close{top:16px;right:16px}
.lb-prev{left:16px;top:50%;margin-top:-22px}
.lb-next{right:16px;top:50%;margin-top:-22px}
.lb-count{
  position:absolute;
  left:50%;
  bottom:18px;
  transform:translateX(-50%);
  padding:4px 12px;
  border-radius:999px;
  background:rgba(20,24,22,.72);
  color:rgba(255,255,255,.86);
  font-size:12px;
  font-variant-numeric:tabular-nums;
  pointer-events:none;
}
@media (max-width:640px){
  .page{padding:14px 12px 44px}
  .hero{padding:20px 18px;border-radius:17px}
  .toolbar{top:6px;padding:9px;border-radius:14px}
  .tabs{width:100%}
  .tab{flex:1;padding:8px 6px;font-size:13px}
  .filters{flex-basis:100%;justify-content:stretch}
  .search-input{flex:1 1 auto}
  .feed-list{grid-template-columns:1fr}
  .feed-card{gap:12px;padding:12px}
  .thumb{flex-basis:88px;width:88px;height:88px}
  .feed-body{min-height:88px}
  .board-card{flex-direction:column}
  .board-card .thumb{width:100%;height:auto;aspect-ratio:16/9;flex-basis:auto}
  .board-card .feed-body{min-height:0}
  .overlay{padding:10px 8px}
  .modal{padding:20px 16px;border-radius:16px}
  .modal-title{font-size:19px}
  .gallery{grid-template-columns:repeat(auto-fill,minmax(112px,1fr))}
  .photo-grid{grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:8px}
  .lb-stage{padding:58px 12px 64px}
  .lb-btn{width:40px;height:40px;font-size:23px}
  .lb-prev{left:8px}
  .lb-next{right:8px}
  .lb-img{max-width:calc(100vw - 28px);max-height:calc(100vh - 126px)}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{transition:none!important;scroll-behavior:auto!important}
}`;

function viewerRuntime() {
  'use strict';
  const DATA = window.__QZ_DATA__ || {};
  const feed = Array.isArray(DATA.feed) ? DATA.feed : [];
  const albums = Array.isArray(DATA.albums) ? DATA.albums : [];
  const board = Array.isArray(DATA.board) ? DATA.board : [];
  const state = { tab: 'feed', query: '', year: 'all' };

  const $ = (id) => document.getElementById(id);
  const view = $('view');
  const qInput = $('q');
  const yearSelect = $('year');
  const modal = $('modal');
  const modalBody = $('modal-body');
  const modalClose = $('modal-close');
  const lightbox = $('lightbox');
  const lbContent = $('lb-content');
  const lbCount = $('lb-count');
  const tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
  let lbItems = [];
  let lbIndex = 0;

  function h(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function toInt(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string' && value.trim() === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function fmtTime(value) {
    if (!value) return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function yearOfValue(value) {
    if (!value) return '';
    const m = /^(\d{4})/.exec(String(value));
    if (m) return m[1];
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : String(d.getFullYear());
  }

  function itemYear(tab, item) {
    if (!item) return '';
    if (tab === 'album') return yearOfValue(item.createTime);
    return yearOfValue(item.postedAt) || yearOfValue(item.postedAtRaw);
  }

  function assetVal(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
      return assetVal(value.file) || assetVal(value.url) || assetVal(value.src) || null;
    }
    return null;
  }

  function imageList(value) {
    return Array.isArray(value) ? value.map(assetVal).filter(Boolean) : [];
  }

  function feedImages(item) {
    return imageList(item && item.assets ? item.assets.images : null);
  }

  function feedThumb(item) {
    const a = (item && item.assets) || {};
    return assetVal(a.card) || assetVal(a.detail) || feedImages(item)[0] || null;
  }

  function albumPhotos(item) {
    const list = item && item.assets && Array.isArray(item.assets.photos) ? item.assets.photos : [];
    return list.map(assetVal).filter(Boolean);
  }

  function commentsText(item) {
    const list = Array.isArray(item.comments) ? item.comments : [];
    return list.map((c) => {
      if (!c || typeof c !== 'object') return String(c || '');
      return [c.author, c.text].filter(Boolean).join(' ');
    }).join(' ');
  }

  function haystack(tab, item) {
    let parts;
    if (tab === 'feed') {
      parts = [item.text, item.device, item.postedAtRaw, item.id, item.feedId, commentsText(item)];
    } else if (tab === 'album') {
      parts = [item.name, item.desc, item.albumId, item.createTime, item.lastUpload];
    } else {
      parts = [item.text, item.author, item.authorUin, item.floor, item.postedAtRaw, item.id, item.commentId];
    }
    const hay = parts.filter((x) => x !== undefined && x !== null && x !== '').join(' ');
    return (DATA.title ? DATA.title + ' ' + hay : hay).toLowerCase();
  }

  function currentList() {
    return state.tab === 'feed' ? feed : state.tab === 'album' ? albums : board;
  }

  function filtered() {
    return currentList().filter((item) => {
      if (state.year !== 'all' && itemYear(state.tab, item) !== state.year) return false;
      if (state.query && haystack(state.tab, item).indexOf(state.query) < 0) return false;
      return true;
    });
  }

  function imgBox(src, alt) {
    const wrap = h('div', 'img-wrap');
    const ph = h('span', 'placeholder', src ? '图片缺失' : '暂无图片');
    wrap.appendChild(ph);
    if (src) {
      const img = h('img');
      img.alt = alt || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', function onError() {
        img.removeEventListener('error', onError);
        img.style.display = 'none';
        ph.textContent = '图片缺失';
        wrap.classList.add('is-missing');
      });
      img.src = src;
      wrap.appendChild(img);
    } else {
      wrap.classList.add('is-missing');
    }
    return wrap;
  }

  function chips(values) {
    const row = h('div', 'detail-chips');
    values.filter((v) => v !== undefined && v !== null && v !== '').forEach((v) => {
      row.appendChild(h('span', 'meta-chip', v));
    });
    return row;
  }

  function clickable(el, label, fn) {
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', label);
    el.addEventListener('click', fn);
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        fn(ev);
      }
    });
    return el;
  }

  function detailHead(eyebrow, title) {
    const head = h('div', 'detail-head');
    head.appendChild(h('div', 'eyebrow', eyebrow));
    const h2 = h('h2', 'modal-title', title);
    h2.id = 'modal-title';
    head.appendChild(h2);
    return head;
  }

  function feedCard(item) {
    const el = h('article', 'card feed-card');
    const thumb = h('div', 'thumb');
    thumb.appendChild(imgBox(feedThumb(item), '说说截图'));
    el.appendChild(thumb);

    const body = h('div', 'feed-body');
    body.appendChild(h('p', 'feed-text', item.text || '（无正文）'));

    const meta = h('div', 'meta-row');
    const when = item.postedAtRaw || fmtTime(item.postedAt);
    if (when) meta.appendChild(h('span', 'meta-chip', when));
    if (item.device) meta.appendChild(h('span', 'meta-chip', item.device));
    const comments = Array.isArray(item.comments) ? item.comments : [];
    const commentCount = comments.length || (item.counts ? toInt(item.counts.comment) : 0) || 0;
    if (commentCount) meta.appendChild(h('span', 'meta-chip', commentCount + ' 条评论'));
    const likes = item.counts ? toInt(item.counts.like) : null;
    if (likes) meta.appendChild(h('span', 'meta-chip', '赞 ' + likes));
    body.appendChild(meta);
    el.appendChild(body);

    return clickable(el, '查看说说详情', () => openFeed(item));
  }

  function albumCard(item) {
    const el = h('article', 'card album-card');
    const cover = h('div', 'album-cover');
    cover.appendChild(imgBox(assetVal(item.assets && item.assets.cover), item.name || '相册封面'));
    el.appendChild(cover);

    const info = h('div', 'album-info');
    info.appendChild(h('h3', 'album-name', item.name || '未命名相册'));
    if (item.desc) info.appendChild(h('p', 'album-desc', item.desc));
    const meta = h('div', 'meta-row');
    const photoCount = toInt(item.photoCount);
    meta.appendChild(h('span', 'meta-chip', (photoCount === null ? albumPhotos(item).length : photoCount) + ' 张照片'));
    const when = fmtTime(item.createTime);
    if (when) meta.appendChild(h('span', 'meta-chip', when));
    info.appendChild(meta);
    el.appendChild(info);

    return clickable(el, '打开相册 ' + (item.name || ''), () => openAlbum(item));
  }

  function boardCard(item) {
    const el = h('article', 'card board-card');
    const thumb = h('div', 'thumb');
    thumb.appendChild(imgBox(assetVal(item.assets && item.assets.card), '留言卡片'));
    el.appendChild(thumb);

    const body = h('div', 'feed-body');
    const top = h('div', 'meta-row');
    top.appendChild(h('span', 'board-author', item.author || '匿名'));
    if (item.floor !== undefined && item.floor !== null && item.floor !== '') {
      top.appendChild(h('span', 'meta-chip', '第 ' + item.floor + ' 楼'));
    }
    const when = item.postedAtRaw || fmtTime(item.postedAt);
    if (when) top.appendChild(h('span', 'meta-chip', when));
    if (item.authorUin) top.appendChild(h('span', 'meta-chip', 'QQ ' + item.authorUin));
    body.appendChild(top);
    body.appendChild(h('p', 'feed-text', item.text || '（无正文）'));
    el.appendChild(body);

    return clickable(el, '查看留言详情', () => openBoard(item));
  }

  function renderFeed(items) {
    const grid = h('div', 'feed-list');
    items.forEach((item) => grid.appendChild(feedCard(item)));
    view.appendChild(grid);
  }

  function renderAlbums(items) {
    const grid = h('div', 'album-grid');
    items.forEach((item) => grid.appendChild(albumCard(item)));
    view.appendChild(grid);
  }

  function renderBoard(items) {
    const list = h('div', 'board-list');
    items.forEach((item) => list.appendChild(boardCard(item)));
    view.appendChild(list);
  }

  function render() {
    clear(view);
    view.setAttribute('aria-labelledby', 'tab-' + state.tab);
    const items = filtered();
    if (!items.length) {
      const labels = { feed: '说说', album: '相册', board: '留言' };
      const hasFilter = Boolean(state.query) || state.year !== 'all';
      const empty = h('div', 'empty');
      empty.appendChild(h('strong', null, hasFilter ? '没有找到匹配的内容' : '还没有存档的' + labels[state.tab]));
      empty.appendChild(h('p', null, hasFilter ? '试试更换关键词或年份。' : '完成一次存档后，内容会出现在这里。'));
      view.appendChild(empty);
      return;
    }
    if (state.tab === 'feed') renderFeed(items);
    else if (state.tab === 'album') renderAlbums(items);
    else renderBoard(items);
  }

  function lockBody(on) {
    document.body.classList.toggle('locked', on);
  }

  function openModal(build) {
    clear(modalBody);
    build(modalBody);
    modal.hidden = false;
    lockBody(true);
    try { modalClose.focus({ preventScroll: true }); } catch (_) { modalClose.focus(); }
  }

  function closeModal() {
    if (modal.hidden) return;
    modal.hidden = true;
    clear(modalBody);
    if (lightbox.hidden) lockBody(false);
  }

  function openFeed(item) {
    openModal((root) => {
      const a = item.assets || {};
      const main = assetVal(a.detail) || assetVal(a.card) || null;
      const images = feedImages(item);
      const lb = [];
      if (main) lb.push({ src: main, alt: '说说截图' });
      images.forEach((src, i) => lb.push({ src: src, alt: '配图 ' + (i + 1) }));

      const when = item.postedAtRaw || fmtTime(item.postedAt);
      root.appendChild(detailHead('说说', '说说详情'));
      const counts = item.counts || {};
      const like = toInt(counts.like);
      const commentCount = toInt(counts.comment);
      const viewCount = toInt(counts.view);
      const commentLen = Array.isArray(item.comments) ? item.comments.length : 0;
      root.appendChild(chips([
        when,
        item.device ? '来自 ' + item.device : null,
        like !== null ? '赞 ' + like : null,
        (commentLen || commentCount) ? '评论 ' + (commentLen || commentCount) : null,
        viewCount !== null ? '浏览 ' + viewCount : null,
        item.privacy ? '可见范围：' + item.privacy : null,
      ]));

      if (main) {
        const shot = h('div', 'detail-shot');
        shot.appendChild(imgBox(main, '说说截图'));
        clickable(shot, '查看大图', () => openLightbox(lb, 0));
        root.appendChild(shot);
      }

      root.appendChild(h('div', 'detail-text', item.text || '（无正文）'));

      if (images.length) {
        root.appendChild(h('h3', 'section-title', '配图 ' + images.length));
        const gallery = h('div', 'gallery');
        images.forEach((src, i) => {
          const cell = h('div', 'gallery-item');
          cell.appendChild(imgBox(src, '配图 ' + (i + 1)));
          clickable(cell, '查看配图 ' + (i + 1), () => openLightbox(lb, i + (main ? 1 : 0)));
          gallery.appendChild(cell);
        });
        root.appendChild(gallery);
      }

      const comments = Array.isArray(item.comments) ? item.comments : [];
      if (comments.length) {
        root.appendChild(h('h3', 'section-title', '评论 ' + comments.length));
        const list = h('div', 'comment-list');
        comments.forEach((c) => {
          const cm = c && typeof c === 'object' ? c : { text: c };
          const row = h('div', 'comment');
          const top = h('div', 'comment-top');
          top.appendChild(h('span', 'comment-author', cm.author || '匿名'));
          const ct = cm.atRaw || cm.postedAtRaw || cm.postedAt || cm.at || cm.time;
          if (ct) top.appendChild(h('span', 'comment-time', ct));
          row.appendChild(top);
          row.appendChild(h('div', 'comment-text', cm.text || ''));
          list.appendChild(row);
        });
        root.appendChild(list);
      }
    });
  }

  function openAlbum(item) {
    openModal((root) => {
      const photos = albumPhotos(item);
      const cover = assetVal(item.assets && item.assets.cover);
      let entries;
      if (photos.length) {
        entries = photos.map((src, i) => ({ src: src, alt: '照片 ' + (i + 1) }));
      } else if (cover) {
        entries = [{ src: cover, alt: '相册封面' }];
      } else {
        entries = [];
      }
      const photoCount = toInt(item.photoCount);
      const when = fmtTime(item.createTime);
      root.appendChild(detailHead('相册', item.name || '未命名相册'));
      root.appendChild(chips([
        (photoCount === null ? photos.length : photoCount) + ' 张照片',
        when,
        item.lastUpload ? '最近上传 ' + fmtTime(item.lastUpload) : null,
      ]));
      if (item.desc) root.appendChild(h('p', 'detail-text', item.desc));
      if (!entries.length) {
        root.appendChild(h('div', 'empty compact', '这个相册没有保存照片'));
        return;
      }
      const grid = h('div', 'photo-grid');
      entries.forEach((entry, i) => {
        const cell = h('div', 'photo-item');
        cell.appendChild(imgBox(entry.src, entry.alt));
        clickable(cell, '查看' + entry.alt, () => openLightbox(entries, i));
        grid.appendChild(cell);
      });
      root.appendChild(grid);
    });
  }

  function openBoard(item) {
    openModal((root) => {
      const card = assetVal(item.assets && item.assets.card);
      const when = item.postedAtRaw || fmtTime(item.postedAt);
      root.appendChild(detailHead('留言板', (item.author || '匿名') + ' 的留言'));
      root.appendChild(chips([
        when,
        (item.floor !== undefined && item.floor !== null && item.floor !== '') ? '第 ' + item.floor + ' 楼' : null,
        item.authorUin ? 'QQ ' + item.authorUin : null,
      ]));
      if (card) {
        const shot = h('div', 'detail-shot');
        shot.appendChild(imgBox(card, '留言卡片'));
        clickable(shot, '查看大图', () => openLightbox([{ src: card, alt: '留言卡片' }], 0));
        root.appendChild(shot);
      }
      root.appendChild(h('div', 'detail-text', item.text || '（无正文）'));
    });
  }

  function openLightbox(items, index) {
    const list = (items || []).filter((x) => x && x.src);
    if (!list.length) return;
    lbItems = list;
    lbIndex = Math.max(0, Math.min(Number(index) || 0, list.length - 1));
    lightbox.hidden = false;
    lockBody(true);
    showLightbox();
  }

  function showLightbox() {
    const item = lbItems[lbIndex];
    if (!item) { closeLightbox(); return; }
    clear(lbContent);
    const img = h('img', 'lb-img');
    img.alt = item.alt || '';
    img.addEventListener('error', () => {
      if (!lbContent.contains(img)) return;
      const miss = h('div', 'lb-missing', '图片缺失或无法显示');
      clear(lbContent);
      lbContent.appendChild(miss);
    });
    img.src = item.src;
    lbContent.appendChild(img);
    lbCount.textContent = (lbIndex + 1) + ' / ' + lbItems.length;
    const multi = lbItems.length > 1;
    $('lb-prev').hidden = !multi;
    $('lb-next').hidden = !multi;
    $('lb-prev').disabled = !multi;
    $('lb-next').disabled = !multi;
  }

  function closeLightbox() {
    if (lightbox.hidden) return;
    lightbox.hidden = true;
    clear(lbContent);
    lbItems = [];
    lbIndex = 0;
    if (modal.hidden) lockBody(false);
  }

  function stepLightbox(delta) {
    if (lbItems.length < 2) return;
    lbIndex = (lbIndex + delta + lbItems.length) % lbItems.length;
    showLightbox();
  }

  function buildYearOptions() {
    const set = {};
    feed.forEach((item) => { const y = itemYear('feed', item); if (y) set[y] = true; });
    albums.forEach((item) => { const y = itemYear('album', item); if (y) set[y] = true; });
    board.forEach((item) => { const y = itemYear('board', item); if (y) set[y] = true; });
    const years = Object.keys(set).sort().reverse();
    clear(yearSelect);
    const all = h('option', null, '全部年份');
    all.value = 'all';
    yearSelect.appendChild(all);
    years.forEach((y) => {
      const opt = h('option', null, y + ' 年');
      opt.value = y;
      yearSelect.appendChild(opt);
    });
    yearSelect.value = 'all';
  }

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const next = tab.getAttribute('data-tab');
      if (!next || next === state.tab) return;
      state.tab = next;
      tabs.forEach((t) => t.setAttribute('aria-selected', t === tab ? 'true' : 'false'));
      render();
    });
  });

  qInput.addEventListener('input', () => {
    state.query = qInput.value.trim().toLowerCase();
    render();
  });

  yearSelect.addEventListener('change', () => {
    state.year = yearSelect.value || 'all';
    render();
  });

  modalClose.addEventListener('click', closeModal);
  modal.addEventListener('click', (ev) => { if (ev.target === modal) closeModal(); });

  $('lb-close').addEventListener('click', closeLightbox);
  $('lb-prev').addEventListener('click', () => stepLightbox(-1));
  $('lb-next').addEventListener('click', () => stepLightbox(1));
  lightbox.addEventListener('click', (ev) => {
    if (ev.target === lightbox || ev.target.classList.contains('lb-stage')) closeLightbox();
  });

  document.addEventListener('keydown', (ev) => {
    if (!lightbox.hidden) {
      if (ev.key === 'Escape') { ev.preventDefault(); closeLightbox(); }
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); stepLightbox(-1); }
      else if (ev.key === 'ArrowRight') { ev.preventDefault(); stepLightbox(1); }
      return;
    }
    if (!modal.hidden && ev.key === 'Escape') {
      ev.preventDefault();
      closeModal();
    }
  });

  buildYearOptions();
  render();
}

function renderViewerHtml(data) {
  const d = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const title = d.title || '我的 QQ 空间存档';
  const counts = d.counts && typeof d.counts === 'object' ? d.counts : {};
  const feedCount = countOf(counts.feed, Array.isArray(d.feed) ? d.feed.length : 0);
  const albumCount = countOf(counts.album, Array.isArray(d.albums) ? d.albums.length : 0);
  const boardCount = countOf(counts.board, Array.isArray(d.board) ? d.board.length : 0);
  const uin = d.account && d.account.uin != null && d.account.uin !== '' ? String(d.account.uin) : null;
  const generated = fmtWhen(d.generatedAt);
  const json = JSON.stringify(d)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main class="page">
  <header class="hero">
    <div class="eyebrow">QQ空间 · 离线存档</div>
    <h1>${esc(title)}</h1>
    <div class="hero-meta">
      <span>账号：${esc(uin || '未记录')}</span>
      <span>生成时间：${esc(generated || '未知')}</span>
      <span>离线可用 · 无需联网</span>
    </div>
    <div class="hero-stats">
      <span class="stat"><b>${feedCount}</b>条说说</span>
      <span class="stat"><b>${albumCount}</b>个相册</span>
      <span class="stat"><b>${boardCount}</b>条留言</span>
    </div>
  </header>

  <section class="toolbar" aria-label="筛选与切换">
    <div class="tabs" role="tablist" aria-label="内容分类">
      <button class="tab" type="button" role="tab" id="tab-feed" data-tab="feed" aria-selected="true" aria-controls="view">说说<span class="tab-count">${feedCount}</span></button>
      <button class="tab" type="button" role="tab" id="tab-album" data-tab="album" aria-selected="false" aria-controls="view">相册<span class="tab-count">${albumCount}</span></button>
      <button class="tab" type="button" role="tab" id="tab-board" data-tab="board" aria-selected="false" aria-controls="view">留言板<span class="tab-count">${boardCount}</span></button>
    </div>
    <div class="filters">
      <input class="search-input" id="q" type="search" placeholder="搜索正文、评论、设备、作者、相册、留言" aria-label="搜索内容" autocomplete="off">
      <select class="year-select" id="year" aria-label="按年份筛选"><option value="all">全部年份</option></select>
    </div>
  </section>

  <section id="view" role="tabpanel" aria-labelledby="tab-feed"></section>
</main>

<div class="overlay" id="modal" hidden>
  <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <button class="icon-btn modal-close" id="modal-close" type="button" aria-label="关闭详情">×</button>
    <div id="modal-body"></div>
  </div>
</div>

<div class="lightbox" id="lightbox" hidden role="dialog" aria-modal="true" aria-label="图片预览">
  <button class="lb-btn lb-close" id="lb-close" type="button" aria-label="关闭图片预览">×</button>
  <button class="lb-btn lb-prev" id="lb-prev" type="button" aria-label="上一张">‹</button>
  <button class="lb-btn lb-next" id="lb-next" type="button" aria-label="下一张">›</button>
  <div class="lb-stage"><div class="lb-content" id="lb-content"></div></div>
  <div class="lb-count" id="lb-count"></div>
</div>

<script>window.__QZ_DATA__ = ${json};</script>
<script>(${viewerRuntime.toString()})();</script>
</body>
</html>
`;
}

module.exports = { renderViewerHtml, esc };
