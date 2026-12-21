'use strict';

// 离线查看器：一个自包含 HTML。三条硬规则（规格 §6.4）：
// 1) 数据走 `<script type="application/json">`，不用 JS 字面量——正文里出现
//    `</script>` 会直接截断文档，JSON 里转义成 \u003c 才安全。
// 2) 运行时只用 createElement/textContent/setAttribute，绝不用 innerHTML——
//    存档内容来自第三方页面，等于不可信输入。
// 3) 媒体 src 只放行归档相对路径与 data:/api 白名单，链接只放行 http(s)。

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const count = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const CSS = `
[hidden]{display:none!important}
:root{color-scheme:light dark;--bg:#eef0f4;--card:#fff;--ink:#17202a;--muted:#667085;--line:#dde2ea;--accent:#2f6fdf;--soft:#eef4ff;--warn:#b54708;--warnbg:#fff5e6;--overlay:rgba(8,12,20,.72)}
@media(prefers-color-scheme:dark){:root{--bg:#11151b;--card:#1a2028;--ink:#e9eef5;--muted:#98a2b3;--line:#2a3340;--accent:#7aa7ff;--soft:#1b2942;--warn:#fdb022;--warnbg:#3a2a0d;--overlay:rgba(0,0,0,.82)}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;line-height:1.65}
button,input,select{font:inherit;color:inherit}button{cursor:pointer}
.page{max-width:960px;margin:0 auto;padding:20px 14px 64px}
header.top{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:16px 18px;background:var(--card);border:1px solid var(--line);border-radius:16px}
header.top h1{font-size:20px;margin:0}.meta{color:var(--muted);font-size:12px}.tabs{display:flex;gap:6px;flex-wrap:wrap}
.tab,.mode-btn,.pill{border:1px solid var(--line);background:var(--card);border-radius:999px;padding:6px 12px;font-size:13px}.tab[aria-selected="true"],.mode-btn[aria-pressed="true"]{background:var(--accent);color:#fff;border-color:var(--accent)}
.toolbar{position:sticky;top:8px;z-index:10;display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:12px 0;padding:10px;background:var(--card);border:1px solid var(--line);border-radius:14px}
.search{flex:1 1 200px;min-width:140px;padding:8px 10px;border:1px solid var(--line);border-radius:10px;background:var(--bg)}.year{padding:8px;border:1px solid var(--line);border-radius:10px;background:var(--bg)}
.list{display:grid;gap:12px}.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px;display:flex;gap:12px}.card.click{cursor:pointer}.avatar{width:40px;height:40px;flex:0 0 40px;border-radius:50%;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700}.body{flex:1;min-width:0}.author{font-weight:700}.text{white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0}.chips{display:flex;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--muted)}.badge{display:inline-block;padding:1px 8px;border-radius:999px;background:var(--warnbg);color:var(--warn);font-size:12px}
.photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px;margin-top:10px}.photos img,.thumb img,.shot img,.lv img{width:100%;height:100%;object-fit:cover;display:block;border-radius:10px}.photos figure{margin:0;aspect-ratio:1;background:var(--line);border-radius:10px;overflow:hidden}.thumb{width:84px;height:84px;flex:0 0 84px;background:var(--line);border-radius:10px;overflow:hidden}
video{width:100%;max-height:70vh;background:#000;border-radius:12px;display:block;margin-top:8px}.shot{margin-top:10px;border-radius:10px;overflow:hidden;border:1px solid var(--line)}summary{cursor:pointer;color:var(--muted);font-size:13px}
.comments{margin-top:10px;border-top:1px solid var(--line);padding-top:8px}.comment{padding:7px 0;border-bottom:1px dashed var(--line);font-size:14px}.comment:last-child{border-bottom:0}.ctime{color:var(--muted);font-size:12px;margin-left:6px}.reply{margin-left:18px;padding-left:10px;border-left:2px solid var(--line);margin-top:6px}.empty{padding:36px;text-align:center;color:var(--muted)}
.overlay{position:fixed;inset:0;z-index:80;background:var(--overlay);overflow:auto;padding:18px 10px}.sheet{max-width:760px;margin:0 auto;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px}.sheet-head{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px}.close{border:0;background:transparent;font-size:28px;line-height:1}
.lightbox{position:fixed;inset:0;z-index:120;background:#000d;display:flex;align-items:center;justify-content:center;padding:20px}.lightbox img{max-width:100%;max-height:100%;object-fit:contain}.lb-close{position:fixed;top:12px;right:12px;color:#fff;background:#0008;border:0;border-radius:999px;width:40px;height:40px;font-size:24px}
@media(max-width:600px){.page{padding:10px 8px 44px}header.top{align-items:flex-start;flex-direction:column}.card{padding:12px}.compact .thumb{display:none}}
`;

function runtime() {
  'use strict';
  var DATA = {};
  try { DATA = JSON.parse(document.getElementById('qz-data').textContent || '{}'); } catch (_) { DATA = {}; }
  var feed = Array.isArray(DATA.feed) ? DATA.feed : [];
  var albums = Array.isArray(DATA.albums) ? DATA.albums : [];
  var board = Array.isArray(DATA.board) ? DATA.board : [];
  var state = { tab: 'feed', mode: 'stream', query: '', year: 'all' };
  var $ = function (id) { return document.getElementById(id); };
  var view = $('view'), q = $('q'), yearSel = $('year'), modal = $('modal'), sheet = $('sheet'), lb = $('lightbox');

  function h(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function num(v) { if (v === null || v === undefined || v === '') return null; var n = Number(v); return Number.isFinite(n) ? n : null; }
  function pad(n) { return String(n).padStart(2, '0'); }

  function fmtTime(tv, fallback) {
    if (tv && typeof tv === 'object') {
      if (tv.precision === 'day') {
        var day = tv.at ? String(tv.at).trim() : (tv.raw ? String(tv.raw).trim() : '');
        if (/^\d{4}-\d{1,2}-\d{1,2}/.test(day)) {
          var dp = day.slice(0, 10).split('-');
          return dp[0] + '-' + pad(dp[1]) + '-' + pad(dp[2]);
        }
        return day || '时间未知';
      }
      if (tv.at) {
        var d = new Date(tv.at);
        if (!isNaN(d.getTime())) {
          return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
            + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
        }
        return String(tv.at);
      }
      if (tv.raw) return String(tv.raw);
      return '时间未知';
    }
    if (fallback) {
      var s = String(fallback).trim();
      if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) { var p = s.split('-'); return p[0] + '-' + pad(p[1]) + '-' + pad(p[2]); }
      return s;
    }
    return '时间未知';
  }

  // 媒体门：只认归档内相对路径、data: 图片/视频、同源媒体接口。
  // 其余（javascript:、http 外链、协议相对）一律返回 null，调用方渲染占位。
  function safeMedia(v) {
    if (v && typeof v === 'object') v = v.file || v.src || v.url;
    if (typeof v !== 'string') return null;
    if (v.indexOf('素材/') === 0 || v.indexOf('data:image/') === 0
      || v.indexOf('data:video/') === 0 || v.indexOf('/api/media?') === 0) return v;
    return null;
  }
  function mediaList(v) {
    return Array.isArray(v) ? v.map(safeMedia).filter(Boolean) : (safeMedia(v) ? [safeMedia(v)] : []);
  }
  function addLink(parent, url, text) {
    if (typeof url !== 'string') return;
    try { var u = new URL(url); if (u.protocol !== 'http:' && u.protocol !== 'https:') return; } catch (_) { return; }
    var a = h('a', null, text || url);
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    parent.appendChild(a);
  }
  function image(src, alt, cls) {
    var box = h('figure', cls || '');
    var s = safeMedia(src);
    if (!s) { box.appendChild(h('span', 'meta', '图片缺失')); return box; }
    var img = h('img');
    img.loading = 'lazy'; img.decoding = 'async'; img.alt = alt || ''; img.src = s;
    img.addEventListener('error', function () { box.classList.add('missing'); });
    img.addEventListener('click', function (e) { e.stopPropagation(); openLightbox(s); });
    box.appendChild(img);
    return box;
  }
  function videoBox(v) {
    var file = safeMedia(v && v.file);
    if (!file) return null;
    var el = document.createElement('video');
    el.controls = true; el.preload = 'metadata'; el.playsInline = true;
    var poster = safeMedia(v && v.poster);
    if (poster) el.poster = poster;
    var source = document.createElement('source');
    source.src = file;
    source.type = (v && v.mime) || (file.indexOf('.webm') > 0 ? 'video/webm' : 'video/mp4');
    el.appendChild(source);
    el.appendChild(h('span', 'meta', '当前浏览器不支持播放该视频'));
    return el;
  }
  function badge(item) {
    var out = [];
    if (item && item.completeness === 'partial') out.push({ text: '未完整', cls: 'badge' });
    var issues = Array.isArray(item && item.issues) ? item.issues : [];
    var warn = issues.filter(function (i) { return i && i.severity !== 'blocking'; }).length;
    if (warn) out.push({ text: '提示 ' + warn, cls: 'badge' });
    return out;
  }
  function chips(parent, list) {
    var row = h('div', 'chips');
    list.forEach(function (x) {
      if (x !== null && x !== undefined && x !== '') row.appendChild(h('span', null, x));
    });
    parent.appendChild(row);
  }
  function commentsBlock(parent, item) {
    var list = Array.isArray(item.comments) ? item.comments : [];
    if (!list.length && item.commentsState !== 'partial') return;
    var wrap = h('div', 'comments');
    if (item.commentsState === 'partial') wrap.appendChild(h('div', 'badge', '评论可能不完整'));
    function renderComment(c, box) {
      var cm = c && typeof c === 'object' ? c : { text: c };
      var row = h('div', 'comment');
      row.appendChild(h('strong', null, cm.author || '匿名'));
      row.appendChild(h('span', 'ctime', fmtTime(cm.time, cm.atRaw || cm.postedAtRaw || cm.postedAt)));
      row.appendChild(h('div', 'text', cm.text || ''));
      box.appendChild(row);
      var replies = Array.isArray(cm.replies) ? cm.replies : [];
      if (replies.length) {
        var replyBox = h('div', 'reply');
        replies.forEach(function (r) { renderComment(r, replyBox); });
        box.appendChild(replyBox);
      }
    }
    list.forEach(function (c) { renderComment(c, wrap); });
    parent.appendChild(wrap);
  }

  function feedBody(root, item, detail) {
    var a = item.assets || {};
    var head = h('div', 'card');
    if (!detail) head.classList.add('click');
    var avatar = h('div', 'avatar', (item.author || '我').slice(0, 1));
    head.appendChild(avatar);
    var body = h('div', 'body');
    var top = h('div');
    top.appendChild(h('span', 'author', item.author || (item.uin ? 'QQ ' + item.uin : '我')));
    badge(item).forEach(function (b) { top.appendChild(h('span', b.cls, b.text)); });
    body.appendChild(top);
    body.appendChild(h('div', 'text', item.text || '（无正文）'));

    var imgs = mediaList(a.images);
    var vids = mediaList(a.videos);
    var posters = mediaList(a.videoPosters);
    if (imgs.length || vids.length || posters.length) {
      var grid = h('div', 'photos');
      imgs.forEach(function (src, i) { grid.appendChild(image(src, '配图 ' + (i + 1))); });
      vids.forEach(function (file) {
        var found = (Array.isArray(item.videos) ? item.videos : []).find(function (x) {
          return safeMedia(x && x.file) === file;
        }) || { file: file };
        var box = h('figure');
        var el = videoBox(found);
        if (el) box.appendChild(el);
        grid.appendChild(box);
      });
      posters.forEach(function (src, i) { grid.appendChild(image(src, '视频封面 ' + (i + 1))); });
      body.appendChild(grid);
    }

    if (detail) {
      var shot = safeMedia(a.detail) || safeMedia(a.card);
      if (shot) {
        var det = document.createElement('details');
        var sum = document.createElement('summary');
        sum.textContent = '原始截图';
        var wrap = h('div', 'shot');
        wrap.appendChild(image(shot, '说说原始截图'));
        det.appendChild(sum);
        det.appendChild(wrap);
        body.appendChild(det);
      }
      commentsBlock(body, item);
    }

    var meta = [];
    meta.push(fmtTime(item.postedTime, item.postedAt || item.postedAtRaw));
    if (item.device) meta.push('来自 ' + item.device);
    var cc = num(item.counts && item.counts.comment);
    if (cc !== null || (item.comments || []).length) {
      meta.push('评论 ' + ((item.comments || []).length || cc));
    }
    chips(body, meta);
    head.appendChild(body);
    if (!detail) {
      head.addEventListener('click', function () {
        location.hash = '#/feed/' + encodeURIComponent(item.feedId || item.id || '');
        openRoute();
      });
    }
    root.appendChild(head);
  }

  function renderFeed(list) {
    var wrap = h('div', 'list' + (state.mode === 'compact' ? ' compact' : ''));
    list.forEach(function (item) {
      if (state.mode !== 'compact') { feedBody(wrap, item, false); return; }
      var card = h('div', 'card click');
      var a = item.assets || {};
      var thumb = safeMedia(a.card) || safeMedia(a.detail) || mediaList(a.images)[0];
      if (thumb) card.appendChild(image(thumb, '缩略图', 'thumb'));
      var body = h('div', 'body');
      body.appendChild(h('div', 'text', item.text || '（无正文）'));
      badge(item).forEach(function (b) { body.appendChild(h('span', b.cls, b.text)); });
      chips(body, [fmtTime(item.postedTime, item.postedAt || item.postedAtRaw), item.device ? '来自 ' + item.device : null]);
      card.appendChild(body);
      card.addEventListener('click', function () {
        location.hash = '#/feed/' + encodeURIComponent(item.feedId || item.id || '');
        openRoute();
      });
      wrap.appendChild(card);
    });
    view.appendChild(wrap);
  }

  function albumCard(item, root) {
    var a = item.assets || {};
    var card = h('div', 'card click');
    var thumb = safeMedia(a.cover) || mediaList(a.photos)[0];
    if (thumb) card.appendChild(image(thumb, '相册封面', 'thumb'));
    var body = h('div', 'body');
    body.appendChild(h('div', 'author', item.name || '未命名相册'));
    var pc = num(item.photoCount);
    var vids = (a.videos || []).length;
    chips(body, [
      (pc === null ? mediaList(a.photos).length : pc) + ' 张',
      vids ? vids + ' 个视频' : null,
      fmtTime(item.createTimeInfo, item.createTime),
      item.desc || null,
    ]);
    badge(item).forEach(function (b) { body.appendChild(h('span', b.cls, b.text)); });
    card.appendChild(body);
    card.addEventListener('click', function () {
      location.hash = '#/album/' + encodeURIComponent(item.albumId || '');
      openRoute();
    });
    root.appendChild(card);
  }
  function renderAlbums(list) {
    var wrap = h('div', 'list' + (state.mode === 'compact' ? ' compact' : ''));
    list.forEach(function (it) { albumCard(it, wrap); });
    view.appendChild(wrap);
  }

  function renderBoard(list) {
    var wrap = h('div', 'list' + (state.mode === 'compact' ? ' compact' : ''));
    list.forEach(function (it) {
      var card = h('div', 'card click');
      var shot = safeMedia(it.assets && it.assets.card);
      if (shot) card.appendChild(image(shot, '留言卡片', 'thumb'));
      var body = h('div', 'body');
      body.appendChild(h('div', 'author', it.author || '匿名'));
      body.appendChild(h('div', 'text', it.text || '（无文字）'));
      badge(it).forEach(function (b) { body.appendChild(h('span', b.cls, b.text)); });
      chips(body, [fmtTime(it.postedTime, it.postedAt || it.postedAtRaw), it.floor ? '第 ' + it.floor + ' 楼' : null]);
      card.appendChild(body);
      card.addEventListener('click', function () {
        location.hash = '#/board/' + encodeURIComponent(it.commentId || it.id || '');
        openRoute();
      });
      wrap.appendChild(card);
    });
    view.appendChild(wrap);
  }

  function yearOf(item) {
    var t = (item && (item.postedAt || item.createTime || '')) || '';
    var m = /^(\d{4})/.exec(String(t));
    return m ? m[1] : '';
  }
  function current() { return state.tab === 'feed' ? feed : state.tab === 'album' ? albums : board; }
  function filtered() {
    return current().filter(function (it) {
      if (state.year !== 'all' && yearOf(it) !== state.year) return false;
      if (!state.query) return true;
      return JSON.stringify(it).toLowerCase().indexOf(state.query) >= 0;
    });
  }
  function render() {
    clear(view);
    view.setAttribute('aria-labelledby', 'tab-' + state.tab);
    var list = filtered();
    if (!list.length) { view.appendChild(h('div', 'empty', '没有找到内容')); return; }
    if (state.tab === 'feed') renderFeed(list);
    else if (state.tab === 'album') renderAlbums(list);
    else renderBoard(list);
  }

  function openModal(build) {
    clear(sheet);
    build(sheet);
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    modal.hidden = true;
    clear(sheet);
    document.body.style.overflow = '';
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }
  function sheetHead(root, text) {
    var head = h('div', 'sheet-head');
    head.appendChild(h('strong', null, text));
    var close = h('button', 'close', '×');
    close.setAttribute('aria-label', '关闭');
    close.addEventListener('click', closeModal);
    head.appendChild(close);
    root.appendChild(head);
  }
  function openFeed(item) {
    openModal(function (root) {
      sheetHead(root, '说说详情');
      feedBody(root, item, true);
    });
  }
  function openAlbum(item) {
    openModal(function (root) {
      sheetHead(root, item.name || '相册');
      var a = item.assets || {};
      badge(item).forEach(function (b) { root.appendChild(h('span', b.cls, b.text)); });
      chips(root, [
        (num(item.photoCount) !== null ? item.photoCount : mediaList(a.photos).length) + ' 张照片',
        fmtTime(item.createTimeInfo, item.createTime),
        item.desc || null,
      ]);
      var grid = h('div', 'photos');
      mediaList(a.photos).forEach(function (src, i) { grid.appendChild(image(src, '照片 ' + (i + 1))); });
      root.appendChild(grid);
      var assetsV = Array.isArray(a.videos) ? a.videos : [];
      var metaV = Array.isArray(item.videos) ? item.videos : [];
      (assetsV.length ? assetsV : metaV).forEach(function (v) {
        var el = videoBox(v);
        if (!el) return;
        var fig = h('div');
        fig.appendChild(el);
        root.appendChild(fig);
      });
      var posters = mediaList(a.videoPosters);
      if (posters.length) {
        var pg = h('div', 'photos');
        posters.forEach(function (src, i) { pg.appendChild(image(src, '视频封面 ' + (i + 1))); });
        root.appendChild(pg);
      }
    });
  }
  function openBoard(item) {
    openModal(function (root) {
      sheetHead(root, item.author || '留言');
      chips(root, [fmtTime(item.postedTime, item.postedAt || item.postedAtRaw), item.floor ? '第 ' + item.floor + ' 楼' : null]);
      var shot = safeMedia(item.assets && item.assets.card);
      if (shot) {
        var box = h('div', 'shot');
        box.appendChild(image(shot, '留言卡片'));
        root.appendChild(box);
      }
      root.appendChild(h('div', 'text', item.text || '（无文字）'));
    });
  }
  function openLightbox(src) {
    clear(lb);
    var img = h('img');
    img.src = src; img.alt = '';
    lb.appendChild(img);
    var close = h('button', 'lb-close', '×');
    close.setAttribute('aria-label', '关闭');
    close.addEventListener('click', function () { lb.hidden = true; clear(lb); });
    lb.appendChild(close);
    lb.hidden = false;
  }
  function openRoute() {
    var parts = String(location.hash || '').replace(/^#\/?/, '').split('/');
    if (parts.length < 2) { closeModal(); return; }
    var kind = parts[0];
    var id = decodeURIComponent(parts.slice(1).join('/'));
    if (kind === 'feed') {
      var f = feed.find(function (x) { return String(x.feedId || x.id) === id; });
      if (f) return openFeed(f);
    }
    if (kind === 'album') {
      var a = albums.find(function (x) { return String(x.albumId) === id; });
      if (a) return openAlbum(a);
    }
    if (kind === 'board') {
      var b = board.find(function (x) { return String(x.commentId || x.id) === id; });
      if (b) return openBoard(b);
    }
  }
  function buildYearOptions() {
    var set = {};
    feed.concat(albums, board).forEach(function (it) { var y = yearOf(it); if (y) set[y] = true; });
    clear(yearSel);
    var all = h('option', null, '全部年份');
    all.value = 'all';
    yearSel.appendChild(all);
    Object.keys(set).sort().reverse().forEach(function (y) {
      var o = h('option', null, y + ' 年');
      o.value = y;
      yearSel.appendChild(o);
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (btn) {
    btn.addEventListener('click', function () {
      state.tab = btn.getAttribute('data-tab');
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
        b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
      });
      render();
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-mode]'), function (btn) {
    btn.addEventListener('click', function () {
      state.mode = btn.getAttribute('data-mode');
      Array.prototype.forEach.call(document.querySelectorAll('.mode-btn'), function (b) {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      render();
    });
  });
  q.addEventListener('input', function () { state.query = q.value.trim().toLowerCase(); render(); });
  yearSel.addEventListener('change', function () { state.year = yearSel.value || 'all'; render(); });
  modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
  lb.addEventListener('click', function (e) { if (e.target === lb) { lb.hidden = true; clear(lb); } });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!lb.hidden) { lb.hidden = true; clear(lb); }
    else if (!modal.hidden) closeModal();
  });
  window.addEventListener('hashchange', openRoute);

  buildYearOptions();
  render();
  openRoute();
}

function renderViewerHtml(data) {
  const d = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const title = d.title || '我的 QQ 空间存档';
  const counts = d.counts || {};
  const feedCount = count(counts.feed, Array.isArray(d.feed) ? d.feed.length : 0);
  const albumCount = count(counts.album, Array.isArray(d.albums) ? d.albums.length : 0);
  const boardCount = count(counts.board, Array.isArray(d.board) ? d.board.length : 0);
  const uin = d.account && d.account.uin != null && d.account.uin !== '' ? String(d.account.uin) : null;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${esc(title)}</title><style>${CSS}</style></head>
<body><main class="page">
<header class="top"><div><h1>${esc(title)}</h1><div class="meta">${uin ? '账号：' + esc(uin) + ' · ' : ''}离线可用 · 无需联网</div></div>
<div class="tabs" role="tablist">
<button class="tab" type="button" role="tab" id="tab-feed" data-tab="feed" aria-selected="true" aria-controls="view">说说 ${feedCount}</button>
<button class="tab" type="button" role="tab" id="tab-album" data-tab="album" aria-selected="false" aria-controls="view">相册 ${albumCount}</button>
<button class="tab" type="button" role="tab" id="tab-board" data-tab="board" aria-selected="false" aria-controls="view">留言板 ${boardCount}</button>
</div></header>
<section class="toolbar"><button class="mode-btn" type="button" data-mode="stream" aria-pressed="true">空间信息流</button><button class="mode-btn" type="button" data-mode="compact" aria-pressed="false">简洁档案</button>
<input class="search" id="q" type="search" placeholder="搜索正文 / 设备 / 评论 / 相册 / 留言" autocomplete="off"><select class="year" id="year" aria-label="按年份筛选"></select></section>
<section id="view" role="tabpanel" aria-labelledby="tab-feed"></section>
</main>
<div class="overlay" id="modal" hidden><div class="sheet" id="sheet" role="dialog" aria-modal="true"></div></div>
<div class="lightbox" id="lightbox" hidden role="dialog" aria-modal="true" aria-label="图片预览"></div>
<script type="application/json" id="qz-data">${safeJson(d)}</script>
<script>(${runtime.toString()})();</script>
</body></html>`;
}

module.exports = { renderViewerHtml };
