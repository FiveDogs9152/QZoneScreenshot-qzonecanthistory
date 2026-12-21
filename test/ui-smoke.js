'use strict';
/*
 * qzshot WebUI 静态 / 契约冒烟测试。
 *
 * 说明：本脚本只用 Node 内置模块（fs / path / vm）读取 src/web/public 下的前端文件并做断言；
 * 不启动浏览器（Playwright/Chrome）、不 spawn 子进程、不启动或访问服务器、不写任何文件、不访问网络。
 * 纯函数（esc / mediaUrl / checkAttr / selectedAttr / humanSize 等）通过 vm 在隔离上下文里执行验证，
 * 整个 app.js 只做语法解析（等价 node --check）而不执行。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'src', 'web', 'public');
const readPublic = (name) => fs.readFileSync(path.join(PUBLIC_DIR, name), 'utf8');

const html = readPublic('index.html');
const js = readPublic('app.js');
const css = readPublic('style.css');

/* 外部 URL 协议正则：用 h + ttps? 拼接，避免测试文件自身出现外链字面量。 */
const URL_SCHEME_RE = /h(?:ttps?):\/\//;
const PROTOCOL_RELATIVE_RE = /(?:src|href)\s*=\s*["']\/\//;

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    const detail = fn();
    passed += 1;
    console.log('PASS ' + name + (detail ? ' — ' + detail : ''));
  } catch (err) {
    failures.push({ name: name, err: err });
    console.log('FAIL ' + name + ' — ' + (err && err.message ? err.message : String(err)));
  }
}

function ok(cond, msg) {
  if (!cond) throw new Error(msg || '断言失败');
}

function eq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error((msg || '值不匹配') + '：期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual));
  }
}

function includes(haystack, needle, msg) {
  if (haystack.indexOf(needle) === -1) throw new Error((msg || '缺少必需内容') + '：' + needle);
}

function notIncludes(haystack, needle, msg) {
  if (haystack.indexOf(needle) !== -1) throw new Error((msg || '出现不应有的内容') + '：' + needle);
}

function countMatches(str, re) {
  const g = new RegExp(re.source, re.flags.indexOf('g') === -1 ? re.flags + 'g' : re.flags);
  const m = str.match(g);
  return m ? m.length : 0;
}

function sliceBetween(src, startMarker, endMarker, label) {
  const s = src.indexOf(startMarker);
  if (s === -1) throw new Error('找不到起始标记：' + startMarker + '（' + label + '）');
  const e = src.indexOf(endMarker, s + startMarker.length);
  if (e === -1) throw new Error('找不到结束标记：' + endMarker + '（' + label + '）');
  return src.slice(s, e);
}

console.log('qzshot UI smoke — 静态/契约冒烟（不启动浏览器、不启动服务器、不 spawn 子进程）');
console.log('');

/* ------------------------------------------------------------------ *
 * 1. index.html
 * ------------------------------------------------------------------ */

check('index.html：doctype / lang / charset / viewport / title 符合要求', () => {
  ok(/^<!doctype html>/i.test(html.trim()), '缺少 <!doctype html>');
  includes(html, '<html lang="zh-CN">');
  includes(html, '<meta charset="utf-8">');
  ok(/<meta name="viewport" content="width=device-width,\s*initial-scale=1[^"]*">/.test(html), '缺少 viewport meta');
  includes(html, '<title>qzshot · QQ空间存档</title>');
  return '标题与编码声明齐全';
});

check('index.html：只加载本机 /style.css 与 /app.js（defer）', () => {
  includes(html, '<link rel="stylesheet" href="/style.css">');
  includes(html, '<script src="/app.js" defer></script>');
  eq(countMatches(html, /<script\b/g), 1, '只应有 1 个 <script>');
  eq(countMatches(html, /<link\b/g), 1, '只应有 1 个 <link>');
  ok(!/<script[^>]+src=["'](?!\/app\.js["'])/.test(html), '出现非 /app.js 的脚本');
  ok(!/<link[^>]+href=["'](?!\/style\.css["'])/.test(html), '出现非 /style.css 的样式表');
  ok(!/<style\b/i.test(html), '不应有内联 <style>');
  return '2 个本机资源';
});

check('index.html：零外部 URL / 协议相对地址 / 内联事件', () => {
  ok(!URL_SCHEME_RE.test(html), 'index.html 含外部 URL 协议');
  ok(!PROTOCOL_RELATIVE_RE.test(html), 'index.html 含协议相对地址');
  ok(!/\son[a-z]+\s*=/i.test(html), 'index.html 不应有内联事件');
  return '无外链、无 CDN/字体/图标库';
});

check('index.html：body 只含 #app、本地 /app.js 脚本与可选 noscript，完全由 JS 渲染', () => {
  const m = html.match(/<body>([\s\S]*?)<\/body>/);
  ok(m, '缺少 <body>');
  const rest = m[1]
    .replace(/<div id="app"><\/div>/, '')
    .replace(/<script src="\/app\.js" defer><\/script>/, '')
    .replace(/<noscript>[\s\S]*?<\/noscript>/, '')
    .trim();
  eq(rest, '', 'body 中存在 #app / noscript 之外的内容');
  includes(m[1], '<div id="app"></div>');
  return 'body 仅 #app + noscript';
});

/* ------------------------------------------------------------------ *
 * 2. app.js 语法与基本形态
 * ------------------------------------------------------------------ */

check('app.js：语法解析通过（等价 node --check，不执行）', () => {
  new vm.Script(js, { filename: 'src/web/public/app.js' });
  return 'vm.Script 解析成功';
});

check('app.js：单文件原生 JS（use strict、无 import/export、无 eval/new Function、无 __QZ_DATA__）', () => {
  includes(js, "'use strict';");
  ok(!/(^|\n)\s*import\s/.test(js), '不应有 import 语句');
  ok(!/(^|\n)\s*export\s/.test(js), '不应有 export 语句');
  ok(!/[^A-Za-z0-9_$]eval\s*\(/.test(js), '不应使用 eval');
  ok(!/\bnew\s+Function\b/.test(js), '不应使用 new Function');
  notIncludes(js, 'window.__QZ_DATA__');
  notIncludes(js, 'document.write');
  ok(!URL_SCHEME_RE.test(js), 'app.js 不应出现任何外部 URL 协议');
  ok(!PROTOCOL_RELATIVE_RE.test(js), 'app.js 不应出现协议相对资源地址');
  return '无构建依赖、无外部资源';
});

/* ------------------------------------------------------------------ *
 * 3. 纯函数 vm 验证（esc / mediaUrl / checkAttr / selectedAttr / 格式化）
 * ------------------------------------------------------------------ */

const helpersStart = js.indexOf('function esc(value) {');
const helpersEnd = js.indexOf('function loadingBox(');
ok(helpersStart !== -1 && helpersEnd > helpersStart, '找不到纯函数区块（esc … loadingBox）');
const helperNames = ['esc', 'checkAttr', 'selectedAttr', 'toCount', 'clampPct', 'fmtTime', 'whenOf', 'whenOrUnknown', 'humanSize', 'baseName', 'mediaUrl', 'mediaInner', 'albumModeLabel', 'formatLabel', 'taskStatusLabel', 'taskKindLabel'];
const sandbox = {};
sandbox.URLSearchParams = URLSearchParams;
vm.createContext(sandbox);
vm.runInContext(
  js.slice(helpersStart, helpersEnd) + '\n;globalThis.__uiHelpers = { ' + helperNames.join(', ') + ' };',
  sandbox,
  { timeout: 1000 }
);
const H = sandbox.__uiHelpers;

check('esc()：HTML 特殊字符全部转义，阻断标签/属性注入', () => {
  eq(H.esc('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  eq(H.esc("a'b&c"), 'a&#39;b&amp;c');
  eq(H.esc('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  eq(H.esc(null), '');
  eq(H.esc(undefined), '');
  eq(H.esc(0), '0');
  return '5 组样例';
});

check('mediaUrl()：只接受带 t 与 p 参数的 /api/media?，拒绝 javascript:/外部 URL/缺参', () => {
  const good = '/api/media?t=tok-123&p=' + encodeURIComponent('capture/feed/a.jpg');
  eq(H.mediaUrl(good), good, '合法媒体 URL 应原样返回');
  const good2 = '/api/media?p=albums%2F1%2Fcover.jpg&t=abc';
  eq(H.mediaUrl(good2), good2, '参数顺序不同也应接受');
  eq(H.mediaUrl('javascript:alert(1)'), '', '应拒绝 javascript:');
  eq(H.mediaUrl('  javascript:alert(1)'), '', '应拒绝带空白前缀的 javascript:');
  eq(H.mediaUrl('data:image/png;base64,AAAA'), '', '应拒绝 data:');
  eq(H.mediaUrl('h' + 'ttps://evil.example/x.jpg'), '', '应拒绝外部 URL');
  eq(H.mediaUrl('//evil.example/x.jpg'), '', '应拒绝协议相对 URL');
  eq(H.mediaUrl('/api/media?t=abc'), '', '缺少 p 参数应拒绝');
  eq(H.mediaUrl('/api/media?p=feed/a.jpg'), '', '缺少 t 参数应拒绝');
  eq(H.mediaUrl('/api/media?token=abc&p=x'), '', '参数名不是 t 应拒绝');
  eq(H.mediaUrl('/api/media/feed/a.jpg'), '', '非查询式媒体地址应拒绝');
  eq(H.mediaUrl('/api/other?token=abc&p=x'), '', '非 /api/media? 前缀应拒绝');
  eq(H.mediaUrl(null), '', 'null 应返回空串');
  eq(H.mediaUrl(123), '', '非字符串应返回空串');
  return '14 组样例';
});

check('checkAttr()/selectedAttr()：复选框默认 checked 与 select 默认 selected 逻辑正确', () => {
  eq(H.checkAttr(['zip'], 'zip'), ' checked');
  eq(H.checkAttr(['zip'], 'single'), '');
  eq(H.checkAttr([], 'zip'), '');
  eq(H.checkAttr(null, 'zip'), '');
  eq(H.selectedAttr('full', 'full'), ' selected');
  eq(H.selectedAttr('cover', 'full'), '');
  eq(H.selectedAttr('info', 'info'), ' selected');
  return '默认选中 helpers 通过';
});

check('格式化函数：humanSize / clampPct / fmtTime / whenOf / albumModeLabel / taskStatusLabel', () => {
  eq(H.humanSize(0), '0 B');
  eq(H.humanSize(1023), '1023 B');
  eq(H.humanSize(1024), '1.00 KB');
  eq(H.humanSize(1536), '1.50 KB');
  eq(H.humanSize(10 * 1024 * 1024), '10.0 MB');
  eq(H.humanSize(150 * 1024 * 1024), '150 MB');
  eq(H.humanSize(-1), '—');
  eq(H.humanSize('abc'), '—');
  eq(H.clampPct(-5), 0);
  eq(H.clampPct(150), 100);
  eq(H.clampPct('55.6'), 56);
  eq(H.clampPct('x'), 0);
  eq(H.fmtTime(null), '');
  eq(H.fmtTime('not a date'), '');
  const iso = '2026-12-15T02:38:10+08:00';
  ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(H.fmtTime(iso)), 'fmtTime 默认格式应为 YYYY-MM-DD HH:mm');
  ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(H.fmtTime(iso, true)), 'fmtTime(seconds) 格式应为 YYYY-MM-DD HH:mm:ss');
  eq(H.whenOf({ postedAt: null, postedAtRaw: '2023-05-01 12:00' }, 'postedAt', 'postedAtRaw'), '2023-05-01 12:00');
  eq(H.whenOf({ postedAt: '', postedAtRaw: '' }, 'postedAt', 'postedAtRaw'), '');
  eq(H.whenOrUnknown('2026-11-03 14:09'), '2026-11-03 14:09');
  eq(H.whenOrUnknown(''), '时间未知');
  eq(H.whenOrUnknown('', '昨天 12:30'), '昨天 12:30');
  eq(H.whenOrUnknown(null, null), '时间未知');
  eq(H.albumModeLabel('full'), '全部信息 + 全部原图');
  eq(H.albumModeLabel('cover'), '仅封面 + 信息');
  eq(H.albumModeLabel('info'), '仅信息');
  eq(H.taskStatusLabel('running'), '运行中');
  eq(H.taskStatusLabel('done'), '完成');
  eq(H.taskStatusLabel('complete'), '完成');
  eq(H.taskStatusLabel('partial'), '未完整');
  eq(H.taskStatusLabel('blocked'), '访问受限');
  eq(H.taskStatusLabel('login_required'), '需要登录');
  eq(H.taskStatusLabel('stopped'), '已停止');
  eq(H.taskStatusLabel('error'), '失败');
  eq(H.taskStatusLabel('cancelled'), '已停止');
  eq(H.taskStatusLabel('idle'), '空闲');
  eq(H.formatLabel('zip'), '文件夹版 ZIP');
  eq(H.formatLabel('single'), '单文件 HTML');
  eq(H.formatLabel('json'), '存档数据 JSON');
  return '大小/百分比/时间/标签映射通过';
});

check('mediaInner()：图片带 onerror 占位与 lazy 加载，URL 经过 esc', () => {
  const url = '/api/media?token=t&p=x"onerror="alert(1)';
  const out = H.mediaInner(url, '封面');
  includes(out, 'class="media-fallback"');
  includes(out, '图片缺失');
  includes(out, 'onerror="qzImgError(this)"');
  includes(out, 'loading="lazy"');
  ok(out.indexOf('"onerror="alert(1)') === -1, '属性注入未被转义');
  includes(out, '&quot;onerror=&quot;alert(1)');
  return '占位 + 转义通过';
});

/* ------------------------------------------------------------------ *
 * 4. 页面定义 / 路由 / 导航
 * ------------------------------------------------------------------ */

const PAGE_DEFS = [
  ['dashboard', '仪表盘'],
  ['login', '登录'],
  ['capture', '开始存档'],
  ['task', '任务'],
  ['archive', '浏览存档'],
  ['export', '导出'],
  ['settings', '设置'],
  ['history', '历史与日志'],
  ['help', '帮助'],
];

check('页面定义：PAGES 恰有 9 项（id + 中文标题），并渲染为 data-page 导航', () => {
  const pagesSrc = sliceBetween(js, 'const PAGES = [', '];', 'PAGES');
  for (const [id, title] of PAGE_DEFS) {
    includes(pagesSrc, "{ id: '" + id + "', title: '" + title + "' }");
  }
  eq(countMatches(pagesSrc, /\{ id: '[a-z]+', title: '[^']+' \}/g), 9, 'PAGES 应有 9 项');
  includes(js, 'data-page="${p.id}"');
  includes(js, 'data-page="${p.id}"');
  includes(js, 'class="nav-item"');
  return '9 个页面 / 9 个侧边栏项';
});

check('路由：hash 路由、默认 dashboard、刷新保留页面（hashchange + location.hash）', () => {
  includes(js, 'function currentPageFromHash()');
  includes(js, "String(location.hash || '').match(/^#\\/([a-z]+)/)");
  includes(js, "return 'dashboard';");
  includes(js, "location.hash = '#/' + page;");
  includes(js, "window.addEventListener('hashchange', route);");
  includes(js, 'href="#/${p.id}"');
  return '#/page + hashchange';
});

check('侧边栏/顶栏：激活态 active、当前页标题、任务运行中顶部状态条与跳转按钮', () => {
  includes(js, "items[i].classList.toggle('active', active);");
  includes(js, "if (active) items[i].setAttribute('aria-current', 'page');");
  includes(js, "const titleEl = document.getElementById('page-title');");
  includes(js, "document.title = meta.title + ' · qzshot';");
  includes(js, "chip.href = '#/task';");
  includes(js, "text.textContent = '任务运行中 ' + pct + '%';");
  includes(js, "if (!task || task.status !== 'running') return;");
  includes(js, 'id="task-chip"');
  return 'active + 标题 + 状态 chip';
});

/* ------------------------------------------------------------------ *
 * 5. Token / API 客户端 / 401 / 错误处理 / 轮询
 * ------------------------------------------------------------------ */

check('token：resolveToken(location.search)（sessionStorage 读写均有 try/catch）→ X-QZ-Token 请求头 → /api/media 校验', () => {
  includes(js, 'function resolveToken(search) {');
  includes(js, "try { stored = sessionStorage.getItem('qz_token') || ''; } catch (_) { stored = ''; }");
  includes(js, "try { sessionStorage.setItem('qz_token', value); } catch (_) {");
  includes(js, "const value = new URLSearchParams(search).get('token') || stored || '';");
  includes(js, 'const token = resolveToken(location.search);');
  /* 不再存在未保护的 sessionStorage 直接调用 */
  const sessLines = js.split('\n').filter((line) => /sessionStorage\.(getItem|setItem)\s*\(/.test(line));
  ok(sessLines.length >= 2, '应保留 sessionStorage 读写');
  for (const line of sessLines) {
    ok(/try\s*\{.*sessionStorage\.(getItem|setItem)\s*\(.*\}\s*catch\s*\(_\s*\)/.test(line), 'sessionStorage 调用必须包在 try/catch 内：' + line.trim());
  }
  includes(js, "const headers = { 'X-QZ-Token': token };");
  includes(js, "headers['Content-Type'] = 'application/json';");
  includes(js, "'/api/media?'");
  includes(js, 'if (!params.get(\'t\') || !params.get(\'p\')) return \'\';');
  includes(js, "if (!token) {");
  includes(js, "renderAuthScreen('missing');");
  return '查询参数优先，会话级保存';
});

check('token 运行时（vm）：sessionStorage 抛错（隐私模式）时仍用 URL token；正常时 URL 优先并读写 qz_token', () => {
  const start = js.indexOf('function resolveToken(search) {');
  const end = js.indexOf('const token = resolveToken(location.search);', start);
  ok(start !== -1 && end > start, '找不到 resolveToken 片段');
  const run = (storage, search) => {
    const sb = { URLSearchParams: URLSearchParams, sessionStorage: storage };
    vm.createContext(sb);
    vm.runInContext(js.slice(start, end) + '\n;globalThis.__out = resolveToken(' + JSON.stringify(search) + ');', sb, { timeout: 1000 });
    return sb.__out;
  };
  const throwing = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('SecurityError'); },
  };
  eq(run(throwing, '?token=url-tok'), 'url-tok', '存储不可用时仍应使用 URL token');
  eq(run(throwing, ''), '', '存储不可用且无 URL token 时应返回空串');
  const mem = {
    store: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this.store, k) ? this.store[k] : null; },
    setItem(k, v) { this.store[k] = String(v); },
  };
  eq(run(mem, '?token=first'), 'first');
  eq(mem.store.qz_token, 'first', 'URL token 应写入 sessionStorage');
  eq(run(mem, ''), 'first', '无 URL token 时应读取 sessionStorage 中的 qz_token');
  eq(run(mem, '?token=second'), 'second', '新 URL token 应优先并覆盖存储');
  eq(mem.store.qz_token, 'second');
  return '异常兜底 2 组 + 正常路径 5 组断言';
});

check('API 客户端：所有端点 / 方法 / 请求体与现有后端契约一致', () => {
  const calls = [
    "api('GET', '/api/status')",
    "api('GET', '/api/settings')",
    "api('POST', '/api/settings', patch)",
    "api('POST', '/api/login', {})",
    "api('POST', '/api/logout', {})",
    "api('POST', '/api/run', body)",
    "api('POST', '/api/stop', {})",
    "api('POST', '/api/export', { formats: formats })",
    "api('GET', '/api/archive')",
    "api('GET', '/api/history')",
    "api('POST', '/api/reveal', { which: w })",
  ];
  for (const c of calls) includes(js, c, '缺少 API 调用');
  for (const ep of ['/api/status', '/api/settings', '/api/login', '/api/logout', '/api/run', '/api/stop', '/api/export', '/api/archive', '/api/history', '/api/reveal', '/api/media?']) {
    includes(js, ep, '缺少端点');
  }
  includes(js, "const w = which === 'runtime' ? 'runtime' : 'output';");
  includes(js, "const body = { sections: sections, mode: mode, limit: limit, slow: slow, albumMode: albumMode, autoExport: !!f.autoExport };");
  includes(js, 'function api(method, path, body)');
  return '11 个调用点 + /api/media';
});

check('401 处理：中文提示、停止轮询、只进入一次鉴权失败屏（不重复弹窗）', () => {
  includes(js, 'if (res.status === 401) {');
  includes(js, "'token 无效或已过期，请重新打开控制台");
  includes(js, 'authErr.isAuth = true;');
  includes(js, 'enterAuthFailure();');
  includes(js, 'if (state.authFailed) return;');
  includes(js, "renderAuthScreen('invalid');");
  includes(js, '缺少访问令牌');
  includes(js, '访问令牌无效');
  const enterSrc = sliceBetween(js, 'function enterAuthFailure()', 'function renderAuthScreen(', 'enterAuthFailure');
  includes(enterSrc, 'if (state.authFailed) return;');
  includes(enterSrc, 'clearTimeout(pollTimer);');
  includes(enterSrc, 'pollTimer = null;');
  return '单次失败屏 + 停表';
});

check('错误处理：统一提取 body.error.message 或 HTTP 状态；网络错误给中文提示；不暴露堆栈', () => {
  includes(js, 'data.error && typeof data.error.message === \'string\'');
  includes(js, "'请求失败（HTTP ' + res.status + '）'");
  includes(js, "'无法连接本地 qzshot 服务，请确认程序仍在运行。'");
  includes(js, 'function toastError(e, fallback)');
  includes(js, "el.setAttribute('role', kind === 'error' ? 'alert' : 'status');");
  ok(!/\.stack\b/.test(js), '前端不应读取/显示堆栈');
  return 'error.message 优先，其次 HTTP 状态';
});

check('轮询：运行中 1s / 空闲 5s，防定时器叠加，页面隐藏暂停，任务结束失效缓存', () => {
  const pollSrc = sliceBetween(js, 'function schedulePoll()', 'function loadStatus()', 'schedulePoll');
  includes(pollSrc, 'if (pollTimer) clearTimeout(pollTimer);');
  includes(pollSrc, 'if (state.authFailed || document.hidden) return;');
  includes(pollSrc, 'const delay = isTaskRunning() ? 1000 : 5000;');
  includes(js, 'if (statusInFlight) return statusInFlight;');
  includes(js, 'function handleVisibility()');
  includes(js, 'if (document.hidden) {');
  includes(js, "document.addEventListener('visibilitychange', handleVisibility);");
  const changeSrc = sliceBetween(js, 'function handleStatusChange(prev, next)', 'function draftFromSettings(', 'handleStatusChange');
  includes(changeSrc, 'state.archiveDirty = true;');
  includes(changeSrc, 'state.historyDirty = true;');
  includes(changeSrc, 'if (wasRunning && !nowRunning) {');
  includes(js, 'if (statusInFlight) return statusInFlight;');
  return '1s/5s + 单一定时器 + 隐藏暂停';
});

check('轮询不会重置导出勾选或正在填写的表单（导出页仅刷新运行提示与按钮）', () => {
  const refreshSrc = sliceBetween(js, 'function refreshPageLive()', 'function updateLiveControls()', 'refreshPageLive');
  includes(refreshSrc, "else updateLiveControls();");
  ok(!/renderExportPage|renderPage\(\)\s*;?\s*}\s*$/.test(refreshSrc.replace("else if (state.page === 'login') renderPage();", '')), '轮询不应重绘导出表单');
  includes(refreshSrc, "else if (state.page === 'task') updateTaskLive();");
  includes(js, 'exportChecked: DEFAULT_EXPORT_FORMATS.slice(),');
  eq(countMatches(js, /state\.exportChecked\s*=\s*picked;/g), 1, '导出勾选状态仅由 DOM 同步写入');
  includes(js, 'function syncExportFromDom()');
  includes(js, 'if (!state.settingsDraft) state.settingsDraft = draftFromSettings(s);');
  return '表单状态保留';
});

/* ------------------------------------------------------------------ *
 * 6. 导出页契约（DOM 顺序 / 默认仅 zip / 请求体）
 * ------------------------------------------------------------------ */

function renderFormatInputs(formSlice, checkedFormats) {
  const re = /<input type="checkbox" name="format" value="(zip|single|json)"[^>]*>/g;
  const raw = formSlice.match(re) || [];
  const rendered = raw.map((tag) => ({
    raw: tag,
    html: tag.replace(/\$\{checkAttr\(checked, '([a-z]+)'\)\}/g, (m, fmt) => H.checkAttr(checkedFormats, fmt)),
  }));
  return rendered;
}

check('导出页：格式复选框 DOM 顺序固定为 zip → single → json，标签与说明齐全', () => {
  const formSlice = sliceBetween(js, 'id="export-form"', '</form>', 'export form');
  const inputs = renderFormatInputs(formSlice, ['zip']);
  eq(inputs.length, 3, '应有 3 个格式复选框');
  const values = inputs.map((x) => (x.raw.match(/value="([a-z]+)"/) || [])[1]);
  eq(values.join(','), 'zip,single,json', 'DOM 顺序必须为 zip,single,json');
  includes(formSlice, '文件夹版 ZIP');
  includes(formSlice, '默认，一次性完整打包');
  includes(formSlice, '单文件 HTML');
  includes(formSlice, '存档数据 JSON');
  ok(formSlice.indexOf('文件夹版 ZIP') < formSlice.indexOf('单文件 HTML'), '标签顺序 zip 应在 single 前');
  ok(formSlice.indexOf('单文件 HTML') < formSlice.indexOf('存档数据 JSON'), '标签顺序 single 应在 json 前');
  for (const fmt of ['zip', 'single', 'json']) {
    const one = inputs.find((x) => x.raw.indexOf('value="' + fmt + '"') !== -1);
    ok(one, '缺少格式 ' + fmt);
    notIncludes(one.raw, ' checked', '模板不应硬编码 checked');
    includes(one.raw, "${checkAttr(checked, '" + fmt + "')}");
  }
  return values.join(' → ');
});

check('导出页：初始只勾选 zip（DEFAULT_EXPORT_FORMATS=[zip]），其余两项默认不勾选', () => {
  includes(js, "const DEFAULT_EXPORT_FORMATS = ['zip'];");
  const formSlice = sliceBetween(js, 'id="export-form"', '</form>', 'export form');
  const inputs = renderFormatInputs(formSlice, ['zip']);
  const checkedFlags = inputs.map((x) => /\schecked(?=[\s>])/.test(x.html));
  eq(JSON.stringify(checkedFlags), JSON.stringify([true, false, false]), '初始勾选状态应为 [true,false,false]');
  includes(js, 'const checked = state.exportChecked || DEFAULT_EXPORT_FORMATS.slice();');
  return '仅 zip 默认勾选';
});

check('导出页：按 DOM 顺序读取勾选格式，未勾选提示，POST /api/export {formats} 成功切任务页', () => {
  const exportSrc = sliceBetween(js, 'async function doStartExport(btn)', 'function renderSettingsPage(', 'doStartExport');
  includes(exportSrc, "const boxes = forms.querySelectorAll('input[name=\"format\"]');");
  includes(exportSrc, 'for (let i = 0; i < boxes.length; i++) if (boxes[i].checked) formats.push(boxes[i].value);');
  includes(exportSrc, "if (!formats.length) {");
  includes(exportSrc, "toast('请至少勾选一种导出格式。', 'error');");
  includes(exportSrc, "api('POST', '/api/export', { formats: formats })");
  includes(exportSrc, "go('task');");
  includes(js, "data-action=\"start-export\" data-running-disable");
  includes(js, '每次导出都会在总输出目录下新建一个时间戳子文件夹');
  return 'DOM 顺序 + 非空校验 + 202 task 处理';
});

/* ------------------------------------------------------------------ *
 * 7. 开始存档页契约
 * ------------------------------------------------------------------ */

check('存档页：内容默认全选（feed/album/board），模式增量/fresh/detail 可选', () => {
  const formSlice = sliceBetween(js, 'id="capture-form"', '</form>', 'capture form');
  includes(js, "sections: ['feed', 'album', 'board'],");
  includes(js, "mode: 'incremental',");
  for (const s of ['feed', 'album', 'board']) {
    includes(formSlice, 'value="' + s + '"${checkAttr(f.sections, \'' + s + '\')}');
  }
  eq(countMatches(formSlice, /data-field="sections"/g), 3, '应有 3 个内容复选框');
  const modeSel = sliceBetween(formSlice, '<select data-field="mode">', '</select>', 'mode select');
  for (const [val, text] of [['incremental', '增量存档'], ['fresh', '重新采集全部'], ['detail', '只补说说详情']]) {
    includes(modeSel, 'value="' + val + '"');
    includes(modeSel, text);
  }
  includes(js, '条数上限必须是正整数；留空表示不限。');
  includes(js, "if (!/^\\d+$/.test(limitText) || parseInt(limitText, 10) <= 0) {");
  includes(js, 'limit = parseInt(limitText, 10);');
  includes(js, "采集速度（slow）必须是正数。");
  includes(js, "const slow = slowNum;");
  includes(js, 'autoExport: !!f.autoExport');
  return '3 项默认全选 + 模式/条数/速度校验';
});

check('存档页：相册策略默认 full（全部信息 + 全部原图），提示文案仅在相册+full 时显示', () => {
  includes(js, "albumMode: 'full',");
  const formSlice = sliceBetween(js, 'id="capture-form"', '</form>', 'capture form');
  const albumSel = sliceBetween(formSlice, '<select data-field="albumMode">', '</select>', 'albumMode select');
  const rendered = albumSel.replace(/\$\{selectedAttr\(f\.albumMode, '([a-z]+)'\)\}/g, (m, v) => H.selectedAttr('full', v));
  ok(/<option value="full" selected>/.test(rendered), 'full 选项应默认 selected');
  ok(!/<option value="cover" selected>/.test(rendered), 'cover 不应默认 selected');
  ok(!/<option value="info" selected>/.test(rendered), 'info 不应默认 selected');
  includes(albumSel, '全部信息 + 全部原图（默认）');
  includes(albumSel, '仅封面 + 信息');
  includes(albumSel, '仅信息');
  const hint = '默认下载相册全部原图，占空间较多；可切换为仅封面或仅信息。';
  includes(formSlice, hint);
  includes(formSlice, 'id="album-hint"');
  includes(formSlice, "f.sections.indexOf('album') !== -1 && f.albumMode === 'full'");
  const hintSrc = sliceBetween(js, 'function updateAlbumHint()', 'function renderDashboardPage(', 'updateAlbumHint');
  includes(hintSrc, 'hint.hidden = !(f.sections.indexOf(\'album\') !== -1 && f.albumMode === \'full\');');
  return '默认 full + 条件提示';
});

check('存档页：POST /api/run 请求体字段为 {sections, mode, limit, slow, albumMode, autoExport}，成功切任务页', () => {
  const capSrc = sliceBetween(js, 'async function doStartCapture(btn)', 'function renderTaskPage(', 'doStartCapture');
  includes(capSrc, "const body = { sections: sections, mode: mode, limit: limit, slow: slow, albumMode: albumMode, autoExport: !!f.autoExport };");
  includes(capSrc, "api('POST', '/api/run', body)");
  includes(capSrc, "if (!sections.length) {");
  includes(capSrc, "go('task');");
  includes(capSrc, 'autoExport: !!f.autoExport');
  return '请求体字段与后端 /api/run 对齐';
});

/* ------------------------------------------------------------------ *
 * 8. 其余页面的数据字段与交互
 * ------------------------------------------------------------------ */

check('仪表盘：账号状态、counts.feed/album/board、outputDir、最近任务、四个快捷入口 + reveal output', () => {
  const dashSrc = sliceBetween(js, 'function updateDashboardLive()', 'function renderLoginPage(', 'dashboard');
  includes(dashSrc, '已登录 QQ');
  includes(dashSrc, '未登录');
  includes(dashSrc, 'counts.feed');
  includes(dashSrc, 'counts.album');
  includes(dashSrc, 'counts.board');
  includes(dashSrc, 's.outputDir');
  includes(dashSrc, 's.loggedIn');
  includes(dashSrc, 'acct.uin');
  includes(dashSrc, 'data-action="reveal" data-which="output"');
  includes(dashSrc, 'href="#/login"');
  includes(dashSrc, 'href="#/capture"');
  includes(dashSrc, 'href="#/export"');
  includes(dashSrc, '打开输出文件夹');
  includes(dashSrc, '扫码登录');
  includes(dashSrc, '开始存档');
  includes(dashSrc, '手动导出');
  return '计数/账号/快捷操作对齐 GET /api/status';
});

check('登录页：扫码登录 POST /api/login、退出登录 POST /api/logout、运行中禁用、提示文案', () => {
  const loginSrc = sliceBetween(js, 'function renderLoginPage(host)', 'function doLogout(', 'login');
  includes(loginSrc, '将弹出 Chrome 窗口，请用手机 QQ 扫码');
  includes(loginSrc, '扫码登录');
  includes(loginSrc, '退出登录');
  includes(loginSrc, 'data-running-disable');
  includes(loginSrc, '任务正在运行');
  includes(loginSrc, '按钮会被禁用');
  const doLoginSrc = sliceBetween(js, 'async function doLogin(btn)', 'async function doLogout(btn)', 'doLogin');
  includes(doLoginSrc, "api('POST', '/api/login', {})");
  includes(doLoginSrc, "go('task');");
  includes(doLoginSrc, 'if (state.busy.login || isTaskRunning()) return;');
  const doLogoutSrc = sliceBetween(js, 'async function doLogout(btn)', 'function renderCapturePage(', 'doLogout');
  includes(doLogoutSrc, "api('POST', '/api/logout', {})");
  includes(doLogoutSrc, "toast('已退出登录。', 'success');");
  includes(doLogoutSrc, 'await loadStatus();');
  return '登录/退出按钮与状态刷新';
});

check('任务页：进度百分比、状态中文映射、日志自动滚底、停止 POST /api/stop、结果显示导出文件夹与 reveal', () => {
  const taskSrc = sliceBetween(js, 'function taskResultHtml(task)', 'async function doStopTask(', 'task page');
  includes(taskSrc, 'clampPct(task.pct)');
  includes(taskSrc, 'taskStatusLabel(status)');
  includes(taskSrc, 'aria-valuenow="${pct}"');
  includes(taskSrc, 'style="width:${pct}%"');
  includes(taskSrc, 'Array.isArray(task.logs) ? task.logs : []');
  includes(taskSrc, "const prevLogBox = document.getElementById('task-logs');");
  includes(taskSrc, 'const stickLogBottom = !prevLogBox || (prevLogBox.scrollHeight - prevLogBox.scrollTop - prevLogBox.clientHeight < 24);');
  includes(taskSrc, 'if (box) box.scrollTop = stickLogBottom ? box.scrollHeight : prevLogTop;');
  includes(taskSrc, 'data-action="stop-task"');
  includes(taskSrc, '停止任务');
  includes(taskSrc, 'data-action="reveal" data-which="output"');
  includes(taskSrc, '导出文件夹');
  includes(taskSrc, "if (task.kind === 'capture') {");
  includes(taskSrc, 'r.export');
  includes(taskSrc, 'r.folder');
  includes(taskSrc, 'exp.folder');
  includes(taskSrc, 'exp.files');
  includes(taskSrc, 'task.kind === \'export\'');
  includes(taskSrc, 'task.error');
  includes(taskSrc, '当前没有任务');
  const stopSrc = sliceBetween(js, 'async function doStopTask(btn)', 'function feedMediaParts(', 'doStopTask');
  includes(stopSrc, "api('POST', '/api/stop', {})");
  includes(stopSrc, 'stopRequested');
  return '进度/日志/停止/结果展示';
});

// 规格 §11.1「查看器/WebUI 冒烟」：新状态、冷却倒计时、重试未完整项入口与导出失败提示。
check('任务页：新状态提示、冷却倒计时、重试未完整项入口、导出失败提示', () => {
  const taskSrc = sliceBetween(js, 'function taskResultHtml(task)', 'async function doStopTask(', 'task page');
  // 非 complete 终态都要有对应文案，不能让用户只看到一个徽标
  includes(taskSrc, "status === 'blocked'");
  includes(taskSrc, "status === 'login_required'");
  includes(taskSrc, "status === 'stopped'");
  includes(taskSrc, 'WAF 冷却次数已用尽');
  includes(taskSrc, '登录态失效');
  // 冷却倒计时
  includes(js, 'function cooldownRemainSec(until)');
  includes(taskSrc, 'cooldownRemainSec(task.cooldownUntil)');
  includes(taskSrc, 'cooldown-sec');
  // 重试未完整项
  includes(taskSrc, 'data-action="retry-incomplete"');
  includes(taskSrc, '重试未完整项');
  includes(js, 'async function doRetryIncomplete(btn)');
  includes(js, "mode: 'retry'");
  // 报告摘要与导出失败提示
  includes(taskSrc, 'task.reportSummary');
  includes(taskSrc, '未完整摘要');
  includes(taskSrc, "summary.exportStatus === 'failed'");
  includes(taskSrc, '导出失败');
  // partial 也要显示结果（产物可用），不能只在 done 时显示
  includes(taskSrc, 'isTaskFinished(status) ? taskResultHtml(task)');
  return '新状态/冷却/重试/导出失败';
});

check('浏览存档：GET /api/archive 数据形状 {data} 与 feed/albums/board/assets 字段对齐', () => {  includes(js, "api('GET', '/api/archive')");
  const loadSrc = sliceBetween(js, 'function loadArchive()', 'function loadHistory()', 'loadArchive');
  includes(loadSrc, 'const data = resp && resp.data && typeof resp.data === \'object\' ? resp.data : {};');
  includes(loadSrc, 'feed: Array.isArray(data.feed) ? data.feed : [],');
  includes(loadSrc, 'albums: Array.isArray(data.albums) ? data.albums : [],');
  includes(loadSrc, 'board: Array.isArray(data.board) ? data.board : [],');
  includes(loadSrc, 'counts: data.counts && typeof data.counts === \'object\' ? data.counts : {},');
  includes(loadSrc, 'generatedAt: data.generatedAt || \'\',');
  const partsSrc = sliceBetween(js, 'function feedMediaParts(item)', 'function haystack(list)', 'mediaParts');
  includes(partsSrc, 'Array.isArray(a.images) ? a.images : []');
  includes(partsSrc, 'mediaUrl(a.detail) || mediaUrl(a.card)');
  includes(partsSrc, 'mediaUrl(p && typeof p === \'object\' ? p.file : p)');
  includes(partsSrc, 'mediaUrl(a.cover)');
  includes(js, 'const thumb = mediaUrl(a.card) || mediaUrl(a.detail);');
  includes(js, 'const shot = mediaUrl(a.card);');
  includes(js, 'Array.isArray(item.comments) ? item.comments : []');
  includes(js, 'item.photoCount');
  includes(js, 'item.createTime');
  includes(js, 'item.lastUpload');
  includes(js, 'item.desc');
  includes(js, 'item.author');
  includes(js, 'item.floor');
  includes(js, 'item.postedAtRaw');
  includes(js, 'item.device');
  includes(js, 'counts.like');
  includes(js, '暂无图片');
  includes(js, '暂无封面');
  includes(js, '暂无截图');
  return 'assets.card/detail/images/cover/photos[].file';
});

check('浏览存档：tabs 说说/相册/留言板、客户端搜索防抖、空状态引导去开始存档、只读展示', () => {
  includes(js, "const ARCHIVE_TABS = [");
  includes(js, "{ id: 'feed', title: '说说' },");
  includes(js, "{ id: 'albums', title: '相册' },");
  includes(js, "{ id: 'board', title: '留言板' },");
  includes(js, 'data-action="archive-tab"');
  includes(js, 'id="archive-search"');
  includes(js, 'setTimeout(function () {');
  includes(js, '}, 180);');
  includes(js, 'function feedHaystack(item)');
  includes(js, 'function albumHaystack(item)');
  includes(js, 'function boardHaystack(item)');
  includes(js, '没有找到匹配的内容');
  includes(js, 'data-action="clear-search"');
  includes(js, '去开始存档');
  includes(js, 'href="#/capture"');
  includes(js, '查看详情与评论');
  includes(js, '查看照片');
  ok(!/\bfetch\([^)]*method:\s*['"](POST|PUT|DELETE|PATCH)/.test(js), '存档页面不应有写操作');
  return '3 tabs + 搜索 + 空状态';
});

check('详情模态框与 Lightbox：ESC/遮罩关闭、左右键切换、前后按钮、图片 contain 样式', () => {
  includes(js, 'function openModal(type, item)');
  includes(js, 'class="modal-overlay" data-action="modal-backdrop"');
  includes(js, 'role="dialog" aria-modal="true"');
  includes(js, 'data-action="close-modal"');
  includes(js, 'if (e.target === el) closeModal();');
  includes(js, "if (e.key === 'Escape') {");
  includes(js, "if (e.key === 'Tab') {");
  includes(js, 'function trapFocus(e, scope)');
  includes(js, "trapFocus(e, document.querySelector('#lightbox-root .lightbox'));");
  includes(js, 'const dlg = scope || document.querySelector(\'#modal-root .modal\');');
  includes(js, 'function renderLightbox()');
  includes(js, 'data-action="lightbox-backdrop"');
  includes(js, 'data-action="lb-close"');
  includes(js, 'data-action="lb-prev"');
  includes(js, 'data-action="lb-next"');
  includes(js, 'if (e.key === \'ArrowLeft\') {');
  includes(js, 'if (e.key === \'ArrowRight\') {');
  includes(js, 'lb.index = (lb.index + delta + lb.images.length) % lb.images.length;');
  includes(js, 'data-action="open-lightbox"');
  includes(js, 'class="lb-counter"');
  includes(css, '.lightbox {');
  includes(css, '.lb-frame > img {');
  includes(css, 'object-fit: contain;');
  includes(css, '.modal-overlay {');
  includes(css, '.modal {');
  return '模态框 + Lightbox 交互';
});

check('设置页：outputDir / albumMode / slow / autoExport 字段、defaults.outputDir 占位、最小 patch 提交、reveal output/runtime', () => {
  const setSrc = sliceBetween(js, 'function renderSettingsPage(host)', 'function showSettingsFormError(', 'settings page');
  includes(setSrc, 'data-settings-field="outputDir"');
  includes(setSrc, 'data-settings-field="albumMode"');
  includes(setSrc, 'data-settings-field="slow"');
  includes(setSrc, 'data-settings-field="autoExport"');
  includes(js, 'state.settingsDefaults = resp && resp.defaults');
  includes(setSrc, 'defs.outputDir');
  includes(setSrc, '留空恢复默认');
  includes(setSrc, 'data-action="reveal" data-which="output"');
  includes(setSrc, 'data-action="reveal" data-which="runtime"');
  includes(setSrc, '打开输出文件夹');
  includes(setSrc, '打开运行数据目录');
  includes(js, 'state.settingsDefaults = resp && resp.defaults');
  includes(js, 'resp.formatOrder');
  const saveSrc = sliceBetween(js, 'async function doSaveSettings(btn)', 'function renderHistoryPage(', 'doSaveSettings');
  includes(saveSrc, 'const patch = {};');
  includes(saveSrc, "if (nextOut !== savedOut) patch.outputDir = nextOut === '' ? null : nextOut;");
  includes(saveSrc, 'if (nextAlbum !== s.albumMode) patch.albumMode = nextAlbum;');
  includes(saveSrc, 'if (nextSlow !== s.slow) patch.slow = nextSlow;');
  includes(saveSrc, 'if (!!d.autoExport !== !!s.autoExport) patch.autoExport = !!d.autoExport;');
  includes(saveSrc, "api('POST', '/api/settings', patch)");
  includes(saveSrc, "toast('设置已保存。', 'success');");
  includes(saveSrc, 'loadStatus()');
  return '四字段 + patch 仅提交修改项';
});

check('历史与日志：GET /api/history → folders（name/mtime/files[].name/bytes）与 recentRuns，刷新按钮与空状态', () => {
  const histSrc = sliceBetween(js, 'function renderHistoryPage(host)', 'function renderHelpPage(', 'history page');
  includes(histSrc, 'state.history.folders');
  includes(histSrc, 'state.history.recentRuns');
  includes(histSrc, 'f.mtime');
  includes(histSrc, 'Array.isArray(f.files)');
  includes(histSrc, 'x.name');
  includes(histSrc, 'humanSize(x.bytes)');
  includes(histSrc, 'data-action="copy-path"');
  includes(histSrc, '复制路径');
  includes(histSrc, 'data-action="refresh-history"');
  includes(histSrc, '刷新');
  includes(histSrc, '还没有导出记录');
  includes(histSrc, '去导出');
  includes(histSrc, '导出文件夹');
  includes(histSrc, '时间');
  includes(histSrc, '文件');
  includes(js, "api('GET', '/api/history')");
  return 'folders/recentRuns/复制路径/刷新';
});

/* ------------------------------------------------------------------ *
 * 9. 帮助页
 * ------------------------------------------------------------------ */

check('帮助页：快速上手 5 步、三种导出格式、相册策略、FAQ 5 项、已知限制 4 项', () => {
  const helpSrc = sliceBetween(js, 'function renderHelpPage(host)', 'function commentHtml(', 'help page');
  includes(helpSrc, '快速上手 5 步');
  const olMatch = helpSrc.match(/<ol class="steps">([\s\S]*?)<\/ol>/);
  ok(olMatch, '缺少快速上手步骤列表');
  eq(countMatches(olMatch[1], /<li>/g), 5, '快速上手应为 5 步');
  includes(helpSrc, '三种导出格式');
  includes(helpSrc, '存档总览.html');
  includes(helpSrc, '单文件 HTML');
  includes(helpSrc, '存档数据 JSON');
  includes(helpSrc, '相册策略说明');
  includes(helpSrc, '全部信息 + 全部原图');
  includes(helpSrc, '仅封面 + 信息');
  includes(helpSrc, '仅信息');
  includes(helpSrc, '常见问题（FAQ）');
  const summaries = helpSrc.match(/<details class="faq-item"><summary>([^<]+)<\/summary>/g) || [];
  eq(summaries.length, 5, 'FAQ 应有 5 项');
  for (const q of ['二维码在哪里？', '登录态过期怎么办？', '导出文件在哪里？', '绿色包可以移动吗？', '空间占用大吗？']) {
    includes(helpSrc, '<summary>' + q + '</summary>');
  }
  includes(helpSrc, '已知限制');
  includes(helpSrc, '只读存档');
  includes(helpSrc, '不是手机版观感');
  includes(helpSrc, '相册原图抓取依赖页面结构');
  includes(helpSrc, '未提供 Docker 与定时任务');
  return '5 步 + 3 格式 + 5 FAQ + 4 限制';
});

/* ------------------------------------------------------------------ *
 * 9b. 回归修复：搜索后原始下标 / 按钮禁用条件 / 设置默认值 / 输出目录 / 文案
 * ------------------------------------------------------------------ */

check('回归：搜索/截断后卡片 data-index 仍为原始下标（rawIndex），点击按原始下标取数', () => {
  includes(js, 'function buildArchiveEntries(rawList, q, haystackFn) {');
  includes(js, 'out.push({ item: item, rawIndex: i });');
  includes(js, "const haystackFn = tab === 'feed' ? feedHaystack : tab === 'albums' ? albumHaystack : boardHaystack;");
  includes(js, 'const filtered = buildArchiveEntries(rawList, q, haystackFn);');
  includes(js, "if (tab === 'feed') return feedCardHtml(entry.item, entry.rawIndex);");
  includes(js, "if (tab === 'albums') return albumCardHtml(entry.item, entry.rawIndex);");
  includes(js, 'return boardCardHtml(entry.item, entry.rawIndex);');
  notIncludes(js, 'shown.map(function (item, index) {');
  includes(js, 'data-action="open-feed" data-index="${index}"');
  includes(js, 'data-action="open-album" data-index="${index}"');
  includes(js, 'data-action="open-board" data-index="${index}"');
  const clickSrc = sliceBetween(js, "case 'open-feed': {", "case 'open-lightbox': {", 'archive click');
  includes(clickSrc, 'state.archive && Number.isInteger(i) ? state.archive.feed[i] : null');
  includes(clickSrc, 'state.archive && Number.isInteger(i) ? state.archive.albums[i] : null');
  includes(clickSrc, 'state.archive && Number.isInteger(i) ? state.archive.board[i] : null');
  return 'rawIndex 写入 data-index 并与点击取数对齐';
});

check('回归运行时（vm）：buildArchiveEntries 搜索 / 空值 / 前 300 截断均保留原始下标', () => {
  const start = js.indexOf('function buildArchiveEntries(rawList, q, haystackFn) {');
  const end = js.indexOf('function renderArchivePage(host) {', start);
  ok(start !== -1 && end > start, '找不到 buildArchiveEntries 片段');
  const sb = {};
  vm.createContext(sb);
  vm.runInContext(js.slice(start, end) + '\n;globalThis.__f = buildArchiveEntries;', sb, { timeout: 1000 });
  const f = sb.__f;
  const raw = [
    { id: 0, text: 'alpha one' },
    { id: 1, text: 'beta two' },
    null,
    { id: 3, text: 'needle here' },
    { id: 4, text: 'alpha three' },
  ];
  const hay = (it) => String(it.text).toLowerCase();
  const all = f(raw, '', hay);
  eq(all.length, 4, '应跳过 null 项');
  eq(all.map((e) => e.rawIndex).join(','), '0,1,3,4', '无搜索时 rawIndex 应为原始下标');
  const hit = f(raw, 'needle', hay);
  eq(hit.length, 1);
  eq(hit[0].rawIndex, 3, '搜索命中项应保留原始下标 3');
  eq(raw[hit[0].rawIndex], hit[0].item, 'rawIndex 回查原始数组应得到同一条目');
  eq(f(raw, 'alpha', hay).map((e) => e.rawIndex).join(','), '0,4');
  const big = [];
  for (let i = 0; i < 305; i++) big.push({ id: i, text: i === 300 || i === 304 ? 'target' : 'x' });
  const shown = f(big, '', hay).slice(0, 300);
  eq(shown.length, 300);
  eq(shown[299].rawIndex, 299, '未过滤截断时 rawIndex 应等于显示位置');
  eq(shown[299].item, big[299]);
  const bigHit = f(big, 'target', hay);
  eq(bigHit.map((e) => e.rawIndex).join(','), '300,304', '搜索命中时 rawIndex 应保持 300/304（不因截断错位）');
  eq(bigHit.map((e) => big[e.rawIndex].id).join(','), '300,304', '按 rawIndex 回查应得到原始条目');
  return '全量 / 搜索 / 空值 / 305 条截断 9 组断言';
});

check('回归：按钮禁用条件分离（data-static-disabled + data-running-disable + is-busy），busy 结束/轮询不会解锁静态禁用按钮', () => {
  includes(js, 'function computeBtnDisabled(btn) {');
  includes(js, "const staticOff = typeof btn.hasAttribute === 'function' && btn.hasAttribute('data-static-disabled');");
  includes(js, "const runOff = typeof btn.hasAttribute === 'function' && btn.hasAttribute('data-running-disable') && isTaskRunning();");
  includes(js, 'btn.disabled = computeBtnDisabled(btn);');
  includes(js, "const btns = document.querySelectorAll('[data-running-disable], [data-static-disabled]');");
  includes(js, 'b.disabled = computeBtnDisabled(b);');
  notIncludes(js, 'b.disabled = running;');
  notIncludes(js, "btn.disabled = (btn.hasAttribute('data-running-disable') && isTaskRunning()) || false;");
  const busySrc = sliceBetween(js, 'function setBtnBusy(btn, busy, busyText)', 'function api(method, path, body)', 'setBtnBusy');
  includes(busySrc, 'syncBtnDisabled(btn);');
  const loginSrc = sliceBetween(js, 'function renderLoginPage(host)', 'async function doLogin(btn)', 'login page');
  includes(loginSrc, "data-action=\"login\" data-running-disable${busyLogout ? ' data-static-disabled' : ''}");
  includes(loginSrc, "data-action=\"logout\" data-running-disable${(!loggedIn || busyLogin || busyLogout) ? ' data-static-disabled' : ''}");
  includes(loginSrc, "${running || busyLogin || busyLogout || !loggedIn ? 'disabled' : ''}");
  const revealSrc = sliceBetween(js, 'async function doReveal(which, btn)', 'async function copyText(text)', 'doReveal');
  includes(revealSrc, 'if (btn) syncBtnDisabled(btn);');
  return '静态条件 + 运行条件 + busy 统一计算';
});

check('回归运行时（vm）：未登录 logout 在空闲/运行/busy 结束后始终 disabled；运行中按钮仅在任务结束后恢复', () => {
  const start = js.indexOf('function computeBtnDisabled(btn) {');
  const end = js.indexOf('function setBtnBusy(btn, busy, busyText) {', start);
  ok(start !== -1 && end > start, '找不到 computeBtnDisabled / syncBtnDisabled 片段');
  const flag = { running: false };
  const sb = { isTaskRunning: () => flag.running };
  vm.createContext(sb);
  vm.runInContext(js.slice(start, end) + '\n;globalThis.__c = computeBtnDisabled; globalThis.__s = syncBtnDisabled;', sb, { timeout: 1000 });
  const make = (attrs) => {
    const b = {
      disabled: false,
      isConnected: true,
      busy: false,
      attrs: Object.assign({}, attrs),
      hasAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n); },
    };
    b.classList = { contains(c) { return c === 'is-busy' && !!b.busy; } };
    return b;
  };
  const logout = make({ 'data-running-disable': '', 'data-static-disabled': '' });
  flag.running = false; sb.__s(logout); eq(logout.disabled, true, '空闲时未登录 logout 应 disabled');
  flag.running = true; sb.__s(logout); eq(logout.disabled, true, '运行中未登录 logout 应 disabled');
  flag.running = false; sb.__s(logout); eq(logout.disabled, true, '任务结束后未登录 logout 仍应 disabled（不得被解锁）');
  logout.busy = true; sb.__s(logout); eq(logout.disabled, true, 'busy 中 logout 应 disabled');
  logout.busy = false; sb.__s(logout); eq(logout.disabled, true, 'busy 结束后未登录 logout 仍应 disabled');
  const login = make({ 'data-running-disable': '' });
  flag.running = false; sb.__s(login); eq(login.disabled, false, '未运行时 login 应可用');
  flag.running = true; sb.__s(login); eq(login.disabled, true, '运行中 login 应 disabled');
  flag.running = false; sb.__s(login); eq(login.disabled, false, '任务结束后 login 应恢复可用');
  const startBtn = make({ 'data-running-disable': '' });
  flag.running = true; sb.__s(startBtn); eq(startBtn.disabled, true, '运行中开始存档/导出按钮应 disabled');
  flag.running = false; sb.__s(startBtn); eq(startBtn.disabled, false, '空闲后开始存档/导出按钮应恢复');
  const revert = make({ 'data-static-disabled': '' });
  flag.running = false; sb.__s(revert); eq(revert.disabled, true, '仅静态禁用的按钮空闲时也应 disabled');
  const busyBtn = make({ 'data-running-disable': '' });
  busyBtn.busy = true; sb.__s(busyBtn); eq(busyBtn.disabled, true, 'is-busy 时 compute 应返回 disabled');
  const plain = make({});
  sb.__s(plain); eq(plain.disabled, false, '无禁用属性按钮应可用');
  flag.running = true; sb.__s(plain); eq(plain.disabled, false, '无 data-running-disable 的按钮不受运行中影响');
  return 'logout / login / start / static / busy / plain 共 14 组断言';
});

check('回归：采集默认值仅在设置加载成功后固化；保存后同步；采集页输出目录与 autoExport 文案对齐', () => {
  const applySrc = sliceBetween(js, 'function applyCaptureDefaults() {', 'function loadSettings() {', 'applyCaptureDefaults');
  includes(applySrc, "if (!state.settings || typeof state.settings !== 'object') return;");
  includes(applySrc, 'state.captureDefaultsApplied = true;');
  const loadSrc = sliceBetween(js, 'function loadSettings() {', 'function loadArchive(', 'loadSettings');
  const okPart = loadSrc.slice(0, loadSrc.indexOf('}).catch(function (e) {'));
  includes(okPart, 'applyCaptureDefaults();');
  const catchPart = sliceBetween(loadSrc, '}).catch(function (e) {', '}).then(function (result) {', 'loadSettings catch');
  notIncludes(catchPart, 'applyCaptureDefaults()', '设置加载失败时不应固化采集默认值');
  const saveSrc = sliceBetween(js, 'async function doSaveSettings(btn)', 'function renderHistoryPage(', 'doSaveSettings');
  includes(saveSrc, 'state.captureDefaultsApplied = false;');
  includes(saveSrc, 'applyCaptureDefaults();');
  const capSrc = sliceBetween(js, 'function renderCapturePage(host)', 'async function doStartCapture(btn)', 'capture page');
  includes(capSrc, "const savedOut = state.settings && typeof state.settings.outputDir === 'string' ? state.settings.outputDir.trim() : '';");
  includes(capSrc, "const defOut = savedOut || (typeof defs.outputDir === 'string' && defs.outputDir ? defs.outputDir : '');");
  includes(capSrc, "esc(defOut || '（默认目录）')");
  includes(js, '<b>采集完成后按导出设置自动导出</b>');
  notIncludes(js, '采集完成后自动导出（ZIP）');
  return '成功才固化 / 失败不固化 / 保存后同步 / 输出目录 savedOut || defaults / 文案对齐';
});

check('回归运行时（vm）：applyCaptureDefaults 在 settings 为 null 时不固化，加载成功后应用 autoExport=false，保存后再次同步', () => {
  const start = js.indexOf('function applyCaptureDefaults() {');
  const end = js.indexOf('function loadSettings() {', start);
  ok(start !== -1 && end > start, '找不到 applyCaptureDefaults 片段');
  const state = {
    settings: null,
    captureDefaultsApplied: false,
    captureForm: { sections: ['feed', 'album', 'board'], mode: 'incremental', limit: '', slow: '1', albumMode: 'full', autoExport: true },
  };
  const sb = { state };
  vm.createContext(sb);
  vm.runInContext(js.slice(start, end) + '\n;globalThis.__apply = applyCaptureDefaults;', sb, { timeout: 1000 });
  sb.__apply();
  eq(state.captureDefaultsApplied, false, 'settings 为 null 时不应标记已应用');
  eq(state.captureForm.autoExport, true, '未加载设置时不改写表单');
  state.settings = { slow: 2.5, albumMode: 'cover', autoExport: false };
  sb.__apply();
  eq(state.captureDefaultsApplied, true, 'settings 为对象时应标记已应用');
  eq(state.captureForm.slow, '2.5');
  eq(state.captureForm.albumMode, 'cover');
  eq(state.captureForm.autoExport, false, '应应用用户保存的 autoExport=false');
  state.settings = { slow: 3, albumMode: 'info', autoExport: true };
  sb.__apply();
  eq(state.captureForm.autoExport, false, '已固化后不应被后续重复调用覆盖');
  eq(state.captureForm.slow, '2.5', '已固化后 slow 也不应被覆盖');
  state.settings = { slow: 4, albumMode: 'cover', autoExport: true };
  state.captureDefaultsApplied = false; // 对应 doSaveSettings 保存成功后的同步
  sb.__apply();
  eq(state.captureForm.autoExport, true, '保存后重置标志应同步最新设置');
  eq(state.captureForm.albumMode, 'cover');
  eq(state.captureForm.slow, '4');
  return 'null 不固化 / 加载成功应用 / 重复调用不覆盖 / 保存后同步';
});

/* ------------------------------------------------------------------ *
 * 10. XSS / DOM 安全
 * ------------------------------------------------------------------ */

check('XSS：所有 innerHTML 赋值均为模板字面量或空串，无 +=、无 insertAdjacentHTML/outerHTML', () => {
  ok(!/\.innerHTML\s*\+=/.test(js), '不应有 innerHTML += 拼接');
  const bad = [];
  const re = /\.innerHTML\s*=\s*/g;
  let m;
  while ((m = re.exec(js))) {
    const ch = js.charAt(re.lastIndex);
    if (ch !== '`' && ch !== "'") bad.push(js.slice(m.index, m.index + 48));
  }
  ok(bad.length === 0, '存在不以模板字面量或空串开头的 innerHTML 赋值：' + bad.join(' | '));
  notIncludes(js, 'insertAdjacentHTML');
  notIncludes(js, 'outerHTML');
  notIncludes(js, 'document.write');
  const innerHtmlCount = countMatches(js, /\.innerHTML\s*=/g);
  ok(innerHtmlCount >= 25, 'innerHTML 赋值点数量异常：' + innerHtmlCount);
  return innerHtmlCount + ' 处 innerHTML 赋值，均经模板 + esc 或 textContent';
});

check('XSS：esc() 被大量使用，动态文本（正文/评论/作者/相册名/路径/错误/日志）均经 esc；toast/标题用 textContent', () => {
  const escCount = countMatches(js, /\besc\(/g);
  ok(escCount >= 60, 'esc() 使用次数过少：' + escCount);
  includes(js, 'textEl.textContent = text;');
  includes(js, "text.textContent = '任务运行中 ' + pct + '%';");
  includes(js, 'if (titleEl) titleEl.textContent = meta.title;');
  for (const snippet of [
    '<p class="feed-text">${esc(item.text || \'\')}</p>',
    '<h3 class="card-title">${esc(item.name || \'未命名相册\')}</h3>',
    '<span class="meta-chip">${esc(item.author || \'匿名\')}</span>',
    '<p class="comment-text">${esc(cm.text == null ? \'\' : cm.text)}</p>',
    '<span class="log-msg">${esc(e.msg == null ? \'\' : e.msg)}</span>',
    '<code class="path">${esc(folder || \'（未返回文件夹路径）\')}</code>',
    '<span class="file-name">${esc(x.name || \'\')}</span>',
    '${esc(item.device)}',
    "const author = cm.author || cm.name || '匿名';",
    '${esc(author)}',
    '${esc(task.error || task.msg || \'未知错误\')}',
  ]) {
    includes(js, snippet, '动态文本未经 esc');
  }
  return escCount + ' 处 esc() 调用';
});

check('占位图：img 统一带 onerror="qzImgError(this)"，失败后显示 .media-fallback 占位文案', () => {
  includes(js, 'onerror="qzImgError(this)"');
  includes(js, 'window.qzImgError = function (img)');
  includes(js, "img.classList.add('img-broken');");
  includes(js, '图片缺失');
  includes(css, '.media-frame > img.img-broken');
  includes(css, '.media-fallback');
  includes(js, 'class="media-fallback"');
  return 'onerror + 占位样式';
});

check('安全：新增内联事件仅 onerror 占位；无 localStorage 存 token；sessionStorage 键为 qz_token', () => {
  const inlineHandlers = js.match(/\son[a-z]+\s*=\s*"[^"]*"/g) || [];
  eq(inlineHandlers.map((s) => s.trim()).join('|'), 'onerror="qzImgError(this)"', '仅允许 onerror 占位内联事件');
  notIncludes(js, 'localStorage');
  includes(js, "sessionStorage.getItem('qz_token')");
  includes(js, "sessionStorage.setItem('qz_token', value)");
  return '内联事件白名单 + sessionStorage';
});

/* ------------------------------------------------------------------ *
 * 11. style.css
 * ------------------------------------------------------------------ */

check('style.css：系统字体栈、CSS 变量、prefers-color-scheme 深色、prefers-reduced-motion', () => {
  includes(css, 'font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;');
  includes(css, ':root {');
  includes(css, '--bg:');
  includes(css, '--accent:');
  includes(css, '@media (prefers-color-scheme: dark) {');
  includes(css, '@media (prefers-reduced-motion: reduce) {');
  ok(!URL_SCHEME_RE.test(css), 'style.css 不应含外部 URL');
  ok(!/url\s*\(/i.test(css), 'style.css 不应使用 url() 外部资源');
  ok(!/@import\b/i.test(css), 'style.css 不应使用 @import');
  return '变量 + 深色 + 零外链';
});

check('style.css：响应式 @media（<900px 侧边栏折叠为横向导航）与布局/组件类齐全', () => {
  includes(css, '@media (max-width: 899px) {');
  const mediaSrc = sliceBetween(css, '@media (max-width: 899px)', '@media (max-width: 560px)', 'responsive');
  includes(mediaSrc, '.sidebar {');
  includes(mediaSrc, 'position: sticky;');
  includes(mediaSrc, 'flex-direction: row;');
  includes(mediaSrc, 'overflow-x: auto;');
  includes(mediaSrc, '.nav-item {');
  for (const cls of [
    '.layout', '.sidebar', '.brand', '.nav', '.nav-item', '.nav-item.active', '.side-foot', '.topbar', '.page-title',
    '.task-chip', '.task-chip-bar', '.card', '.btn', '.btn-primary', '.btn-danger', '.btn-ghost', '.btn-sm', '.btn-lg',
    '.btn:disabled', '.icon-btn', '.alert', '.alert-error', '.alert-warn', '.alert-info', '.alert-success',
    '.state-box', '.spinner', '.empty-state', '.empty-icon', '.toast-root', '.toast', '.toast-error', '.toast-success',
    '.form-grid', '.field', '.field-label', '.hint', '.hint-warn', '.check-grid', '.check-card', '.check-row',
    '.check-main', '.check-sub', '.tip-list', '.welcome-card', '.welcome-title', '.stat-grid', '.stat-card', '.stat-value',
    '.two-col', '.meta-row', '.meta-chip', '.badge', '.badge-running', '.badge-done', '.badge-error', '.badge-cancelled',
    '.progress', '.progress-bar', '.quick-grid', '.quick-btn', '.task-card', '.task-head', '.result-box', '.file-list',
    '.log-card', '.log-box', '.log-line', '.log-ts', '.log-msg', '.toolbar', '.tabs', '.tab', '.tab.active', '.tab-count',
    '.search-input', '.media-frame', '.media-fallback', '.feed-list', '.feed-card', '.thumb', '.card-body', '.feed-text',
    '.card-more', '.album-grid', '.album-card', '.cover', '.card-title', '.board-list', '.board-card', '.board-shot',
    '.kv-row', '.kv-key', '.kv-val', '.table-wrap', '.table', '.file-chip', '.run-list', '.run-item', '.steps',
    '.faq-item', '.modal-overlay', '.modal', '.modal-head', '.modal-body', '.detail-media', '.detail-text',
    '.comment-list', '.comment', '.gallery-grid', '.photo-grid', '.photo-item', '.lightbox', '.lb-stage', '.lb-frame',
    '.lb-close', '.lb-nav', '.lb-prev', '.lb-next', '.lb-counter', '.auth-screen', '.auth-card',
  ]) {
    includes(css, cls, '缺少样式类');
  }
  includes(css, 'body.modal-open');
  includes(css, 'body.lightbox-open');
  includes(css, '[hidden]');
  return '响应式 + 组件类';
});

/* ------------------------------------------------------------------ *
 * 汇总
 * ------------------------------------------------------------------ */

console.log('');
console.log('SUMMARY: ' + passed + ' passed, ' + failures.length + ' failed');
if (failures.length) {
  console.log('Failed checks:');
  for (const f of failures) console.log(' - ' + f.name + ' :: ' + (f.err && f.err.stack ? f.err.stack : String(f.err)));
  process.exitCode = 1;
}
