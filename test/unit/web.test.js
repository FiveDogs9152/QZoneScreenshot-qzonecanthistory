'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, startServer } = require('../../src/web/server');
const { createTaskManager } = require('../../src/web/tasks');
const settings = require('../../src/store/settings');

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const JPG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');

function put(root, rel, data) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(cond, timeout = 2000) {
  const deadline = Date.now() + timeout;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('等待条件超时');
    await sleep(5);
  }
}

/** 全合成 fixture：1 条说说、1 个相册、1 条留言，外加一个坏 meta 和一个根目录 secret 文件 */
function makeFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-web-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, 'runtime');
  const outRoot = path.join(root, 'out');
  fs.mkdirSync(outRoot, { recursive: true });

  const feedDir = 'out/2026/feed/f1';
  put(runtime, `${feedDir}/meta.json`, JSON.stringify({
    feedId: 'f1',
    uin: '123456',
    postedAt: '2026-11-03T06:09:00+08:00',
    postedAtRaw: '2026年11月3日 6:09',
    text: '合成测试说说',
    visibility: 'private',
    device: 'Test Phone',
    comments: [{ author: 'A', text: '评论' }],
    counts: { like: 1, comment: 1, view: null, forward: 0 },
    artifacts: { card: 'card.png', detail: 'detail.png' },
  }));
  put(runtime, `${feedDir}/card.png`, PNG);
  put(runtime, `${feedDir}/detail.png`, PNG);
  put(runtime, `${feedDir}/imgs/001.jpg`, JPG);
  put(runtime, 'out/2026/feed/broken/meta.json', '{oops');

  const albumDir = 'out/2025/album/a1';
  put(runtime, `${albumDir}/meta.json`, JSON.stringify({
    section: 'album',
    albumId: 'a1',
    name: '合成相册',
    photoCount: 2,
    createTime: '2025-01-02T00:00:00+08:00',
    photoMode: 'full',
    photos: [{ file: 'photos/001.jpg', sourceUrl: 'https://example.invalid/1.jpg', bytes: 4 }],
  }));
  put(runtime, `${albumDir}/cover.jpg`, JPG);
  put(runtime, `${albumDir}/photos/001.jpg`, JPG);

  const boardDir = 'out/2026/board/m99';
  put(runtime, `${boardDir}/meta.json`, JSON.stringify({
    section: 'board',
    commentId: '99',
    author: 'B',
    floor: 1,
    postedAt: '2026-10-01T10:00:00+08:00',
    text: '合成留言',
  }));
  put(runtime, `${boardDir}/card.png`, PNG);

  put(runtime, 'secret.txt', 'TOP-SECRET');
  return { root, runtime, outRoot };
}

async function listenServer(t, runtimeDir, outRoot, extra = {}) {
  const opts = { runtimeDir, token: 't', openReveal: false, ...extra };
  if (outRoot !== undefined) opts.outRoot = outRoot;
  const server = createServer(opts);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  });
  return { server, base, token: server.token };
}

async function setup(t) {
  const fx = makeFixture(t);
  const srv = await listenServer(t, fx.runtime, fx.outRoot);
  return { ...fx, ...srv };
}

async function reqJson(base, method, p, { token, body, headers } = {}) {
  const h = { ...(headers || {}) };
  if (token !== undefined) h['x-qz-token'] = token;
  let payload;
  if (body !== undefined) {
    h['content-type'] = h['content-type'] || 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(base + p, { method, headers: h, body: payload });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { /* 非 JSON 响应 */ }
  return { res, status: res.status, json, text, headers: res.headers };
}

function mediaPath(p, t = 't') {
  return `/api/media?t=${encodeURIComponent(t)}&p=${encodeURIComponent(p)}`;
}

async function waitTask(base, token, timeout = 5000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    const r = await reqJson(base, 'GET', '/api/status', { token });
    assert.strictEqual(r.status, 200);
    last = r.json.task;
    if (last && last.finishedAt && last.status !== 'running') return last;
    await sleep(25);
  }
  throw new Error('等待任务结束超时：' + JSON.stringify(last));
}

// ---------------------------------------------------------------------------
// 任务状态机
// ---------------------------------------------------------------------------

test('createTaskManager: start 立即返回 running 快照，完成后 done/pct100/默认「完成」', async () => {
  const m = createTaskManager();
  assert.deepStrictEqual(m.snapshot(), { status: 'idle' });
  assert.strictEqual(m.isRunning(), false);

  const first = m.start('export', async () => '结果');
  assert.strictEqual(first.status, 'running');
  assert.strictEqual(first.kind, 'export');
  assert.strictEqual(first.pct, 0);
  assert.strictEqual(first.msg, '');
  assert.deepStrictEqual(first.logs, []);
  assert.strictEqual(first.finishedAt, null);
  assert.strictEqual(first.error, null);
  assert.strictEqual(first.result, null);
  assert.strictEqual(typeof first.id, 'string');
  assert.ok(!Number.isNaN(Date.parse(first.startedAt)));
  assert.strictEqual(m.isRunning(), true);

  await waitFor(() => !m.isRunning());
  const done = m.snapshot();
  assert.strictEqual(done.status, 'done');
  assert.strictEqual(done.pct, 100);
  assert.strictEqual(done.msg, '完成');
  assert.strictEqual(done.result, '结果');
  assert.ok(!Number.isNaN(Date.parse(done.finishedAt)));
});

test('createTaskManager: 保留已 emit 的最后消息，emit 的 pct 四舍五入并夹在 0..100', async () => {
  const m = createTaskManager();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  m.start('capture', async ({ emit }) => {
    emit({ pct: 150.4, msg: '进度一' });
    await gate;
    emit({ pct: 33.6, msg: '进度二' });
    emit({ pct: -9 });
    return { ok: true };
  });
  await waitFor(() => m.snapshot().msg === '进度一');
  assert.strictEqual(m.snapshot().pct, 100);
  release();
  await waitFor(() => !m.isRunning());
  const done = m.snapshot();
  assert.strictEqual(done.status, 'done');
  assert.strictEqual(done.pct, 100);
  assert.strictEqual(done.msg, '进度二');
  assert.deepStrictEqual(done.result, { ok: true });

  const m2 = createTaskManager();
  let release2;
  const gate2 = new Promise((resolve) => { release2 = resolve; });
  m2.start('capture', async ({ emit }) => {
    emit({ pct: 33.6 });
    await gate2;
    return null;
  });
  await waitFor(() => m2.snapshot().pct === 34);
  release2();
  await waitFor(() => !m2.isRunning());
  assert.strictEqual(m2.snapshot().pct, 100);
  assert.strictEqual(m2.snapshot().msg, '完成');
  assert.strictEqual(m2.snapshot().result, null);
});

test('createTaskManager: 运行中再次 start 抛 BUSY（消息「已有任务正在运行」）', async () => {
  const m = createTaskManager();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  m.start('login', async () => { await gate; return 'a'; });
  assert.throws(
    () => m.start('export', async () => 'b'),
    (e) => e.code === 'BUSY' && e.message === '已有任务正在运行'
  );
  assert.strictEqual(m.snapshot().status, 'running');
  release();
  await waitFor(() => !m.isRunning());
  // 完成后可再次启动
  m.start('export', async () => 'c');
  await waitFor(() => !m.isRunning());
  assert.strictEqual(m.snapshot().result, 'c');
});

test('createTaskManager: stop 置取消标志，work 完成后任务仍为 cancelled 且清空 stopFlag', async () => {
  const m = createTaskManager();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let seenStop = null;
  m.start('capture', async ({ emit, shouldStop }) => {
    emit({ pct: 30, msg: '进行中' });
    await gate;
    seenStop = shouldStop();
    return { done: true };
  });
  await waitFor(() => m.snapshot().msg === '进行中');
  const stopped = m.stop();
  assert.strictEqual(stopped.status, 'running');
  assert.strictEqual(m.snapshot().status, 'running');
  release();
  await waitFor(() => !m.isRunning());
  const task = m.snapshot();
  assert.strictEqual(seenStop, true);
  assert.strictEqual(task.status, 'cancelled');
  assert.strictEqual(task.error, null);
  assert.ok(!Number.isNaN(Date.parse(task.finishedAt)));
  assert.strictEqual(task.msg, '进行中');
  // finally 清 stopFlag： idle 时 stop 不改状态，新任务不继承取消标志
  assert.deepStrictEqual(m.stop().status, 'cancelled');
  m.start('export', async ({ shouldStop }) => ({ wasStopped: shouldStop() }));
  await waitFor(() => !m.isRunning());
  assert.strictEqual(m.snapshot().status, 'done');
  assert.deepStrictEqual(m.snapshot().result, { wasStopped: false });
});

test('createTaskManager: 无消息时 stop 取消的 msg 为「已停止」', async () => {
  const m = createTaskManager();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  m.start('export', async () => { await gate; return 'x'; });
  m.stop();
  release();
  await waitFor(() => !m.isRunning());
  const task = m.snapshot();
  assert.strictEqual(task.status, 'cancelled');
  assert.strictEqual(task.msg, '已停止');
  assert.strictEqual(task.error, null);
});

test('createTaskManager: 错误 code CANCELLED 或运行中 stop 后 reject 都进入 cancelled 且不记 error', async () => {
  const m = createTaskManager();
  m.start('capture', async ({ emit }) => {
    emit({ pct: 40, msg: '准备停止' });
    throw Object.assign(new Error('业务取消'), { code: 'CANCELLED' });
  });
  await waitFor(() => !m.isRunning());
  let task = m.snapshot();
  assert.strictEqual(task.status, 'cancelled');
  assert.strictEqual(task.error, null);
  assert.strictEqual(task.msg, '已停止');
  assert.strictEqual(task.result, null);
  assert.ok(task.finishedAt);

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  m.start('capture', async () => { await gate; throw new Error('浏览器已关闭'); });
  await sleep(5);
  m.stop();
  release();
  await waitFor(() => !m.isRunning());
  task = m.snapshot();
  assert.strictEqual(task.status, 'cancelled');
  assert.strictEqual(task.error, null);
  assert.strictEqual(task.msg, '已停止');

  // 停止后的 reject 不应影响下一次 start（stopFlag 已清）
  m.start('export', async () => 'next');
  await waitFor(() => !m.isRunning());
  task = m.snapshot();
  assert.strictEqual(task.status, 'done');
  assert.strictEqual(task.result, 'next');
});

test('createTaskManager: 同步 throw 与异步 reject 都进入 error，之后可重新启动', async () => {
  const m = createTaskManager();
  m.start('export', () => { throw new Error('同步坏了'); });
  await waitFor(() => !m.isRunning());
  let task = m.snapshot();
  assert.strictEqual(task.status, 'error');
  assert.strictEqual(task.error, '同步坏了');
  assert.strictEqual(task.msg, '失败：同步坏了');
  assert.strictEqual(task.result, null);
  assert.ok(task.finishedAt);
  assert.strictEqual(m.isRunning(), false);

  m.start('export', async () => { throw new Error('异步坏了'); });
  await waitFor(() => !m.isRunning());
  task = m.snapshot();
  assert.strictEqual(task.status, 'error');
  assert.strictEqual(task.error, '异步坏了');
  assert.strictEqual(task.msg, '失败：异步坏了');

  m.start('export', async () => '恢复');
  await waitFor(() => !m.isRunning());
  assert.strictEqual(m.snapshot().status, 'done');
  assert.strictEqual(m.snapshot().result, '恢复');
});

test('createTaskManager: 日志上限 300（保留最新），支持 p.log', async () => {
  const m = createTaskManager();
  m.start('capture', async ({ emit }) => {
    for (let i = 1; i <= 301; i++) emit({ msg: `步骤 ${i}` });
    return 'ok';
  });
  await waitFor(() => !m.isRunning());
  let task = m.snapshot();
  assert.strictEqual(task.logs.length, 300);
  assert.strictEqual(task.logs[0].msg, '步骤 2');
  assert.strictEqual(task.logs[299].msg, '步骤 301');
  assert.ok(task.logs.every((l) => typeof l.ts === 'string' && !Number.isNaN(Date.parse(l.ts))));

  const m2 = createTaskManager();
  m2.start('capture', async ({ emit }) => {
    for (let i = 1; i <= 299; i++) emit({ msg: `m${i}` });
    emit({ log: { ts: '2026-01-01T00:00:00.000Z', msg: '对象日志' } });
    emit({ log: '字符串日志' });
  });
  await waitFor(() => !m2.isRunning());
  task = m2.snapshot();
  assert.strictEqual(task.logs.length, 300);
  assert.strictEqual(task.logs[298].msg, '对象日志');
  assert.strictEqual(task.logs[298].ts, '2026-01-01T00:00:00.000Z');
  assert.strictEqual(task.logs[299].msg, '字符串日志');
  // p.log 只追加日志，不改变 msg（msg 保留最后一次 p.msg）
  assert.strictEqual(task.msg, 'm299');
});

test('createTaskManager: snapshot 是深拷贝，修改返回值不影响内部状态', async () => {
  const m = createTaskManager();
  m.start('export', async ({ emit }) => {
    emit({ pct: 10, msg: '日志一' });
    return { files: [{ name: 'a.zip', bytes: 1 }], nested: { x: 1 } };
  });
  await waitFor(() => !m.isRunning());
  const snap = m.snapshot();
  snap.status = 'hacked';
  snap.logs.push({ ts: 'x', msg: '注入' });
  snap.logs[0].msg = '被改';
  snap.result.nested.x = 999;
  snap.result.files.length = 0;
  const fresh = m.snapshot();
  assert.strictEqual(fresh.status, 'done');
  assert.strictEqual(fresh.logs.length, 1);
  assert.strictEqual(fresh.logs[0].msg, '日志一');
  assert.strictEqual(fresh.result.nested.x, 1);
  assert.strictEqual(fresh.result.files.length, 1);

  const idle = createTaskManager();
  const idleSnap = idle.snapshot();
  idleSnap.status = 'running';
  assert.strictEqual(idle.snapshot().status, 'idle');
});

// ---------------------------------------------------------------------------
// HTTP：静态资源、鉴权
// ---------------------------------------------------------------------------

test('GET /api/status: 无 token 401，带 token 200 且字段完整；counts 来自合成 fixture', async (t) => {
  const s = await setup(t);

  let r = await reqJson(s.base, 'GET', '/api/status');
  assert.strictEqual(r.status, 401);
  assert.deepStrictEqual(r.json, { error: { code: 'UNAUTHORIZED', message: 'token 无效' } });
  assert.match(r.headers.get('content-type'), /application\/json/);
  assert.strictEqual(r.headers.get('cache-control'), 'no-store');

  r = await reqJson(s.base, 'GET', '/api/status', { token: 'wrong' });
  assert.strictEqual(r.status, 401);

  r = await reqJson(s.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.loggedIn, false);
  assert.deepStrictEqual(r.json.account, { uin: null, loginAt: null });
  assert.strictEqual(r.json.hasCookies, false);
  assert.deepStrictEqual(r.json.task, { status: 'idle' });
  assert.strictEqual(r.json.outputDir, s.outRoot);
  assert.deepStrictEqual(r.json.counts, { feed: 1, album: 1, board: 1 });
  assert.strictEqual(r.headers.get('cache-control'), 'no-store');

  // 未知 API：带 token 404，不带 token 401；错误方法 405
  r = await reqJson(s.base, 'GET', '/api/nope', { token: 't' });
  assert.strictEqual(r.status, 404);
  assert.strictEqual(r.json.error.code, 'NOT_FOUND');
  r = await reqJson(s.base, 'GET', '/api/nope');
  assert.strictEqual(r.status, 401);
  r = await reqJson(s.base, 'DELETE', '/api/status', { token: 't' });
  assert.strictEqual(r.status, 405);
  assert.ok(r.json.error && r.json.error.code === 'METHOD_NOT_ALLOWED');

  // idle 时 stop 返回当前快照 200
  r = await reqJson(s.base, 'POST', '/api/stop', { token: 't' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.task.status, 'idle');
});

test('静态资源：/、/app.js、/style.css 正常返回，未知路径与穿越请求 404', async (t) => {
  const s = await setup(t);

  let res = await fetch(s.base + '/');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'text/html; charset=utf-8');
  const html = await res.text();
  assert.match(html, /<!doctype html>/i);

  res = await fetch(s.base + '/app.js');
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript; charset=utf-8/);
  const js = await res.text();
  assert.ok(js.trim().length > 0, 'app.js 不应为空');

  res = await fetch(s.base + '/style.css');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'text/css; charset=utf-8');
  const css = await res.text();
  assert.ok(css.trim().length > 0, 'style.css 不应为空');

  for (const p of [
    '/nope.txt',
    '/index.html',
    '/app.js/extra',
    '/server.js',
    '/%2e%2e/package.json',
    '/..%2f..%2fpackage.json',
    '/app.js/..%2f..%2fpackage.json',
  ]) {
    res = await fetch(s.base + p);
    await res.text();
    assert.notStrictEqual(res.status, 200, `应拒绝 ${p}`);
  }

  // favicon 不鉴权也不要求存在
  res = await fetch(s.base + '/favicon.ico');
  await res.text();
  assert.ok([200, 204, 404].includes(res.status));
});

// ---------------------------------------------------------------------------
// 媒体接口
// ---------------------------------------------------------------------------

test('GET /api/media: 正确返回合成 PNG 字节与响应头，token/p 校验与路径穿越全部拒绝', async (t) => {
  const s = await setup(t);

  let res = await fetch(s.base + mediaPath('out/2026/feed/f1/card.png'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'image/png');
  assert.strictEqual(res.headers.get('cache-control'), 'private, max-age=60');
  assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(res.headers.get('x-qz-token'), null);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(PNG));

  // 其它 MIME
  res = await fetch(s.base + mediaPath('out/2026/feed/f1/meta.json'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'application/json; charset=utf-8');
  const meta = await res.json();
  assert.strictEqual(meta.feedId, 'f1');

  res = await fetch(s.base + mediaPath('out/2025/album/a1/cover.jpg'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'image/jpeg');
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(JPG));

  // 错 token / 无 t / 只在 header 里带 token 都拒绝
  res = await fetch(s.base + mediaPath('out/2026/feed/f1/card.png', 'bad'));
  assert.strictEqual(res.status, 401);
  await res.text();
  res = await fetch(s.base + '/api/media?p=' + encodeURIComponent('out/2026/feed/f1/card.png'));
  assert.strictEqual(res.status, 401);
  await res.text();
  res = await fetch(s.base + '/api/media?p=' + encodeURIComponent('out/2026/feed/f1/card.png'), {
    headers: { 'x-qz-token': 't' },
  });
  assert.strictEqual(res.status, 401);
  await res.text();

  // p 为空
  res = await fetch(s.base + '/api/media?t=t');
  assert.strictEqual(res.status, 400);
  await res.text();
  res = await fetch(s.base + '/api/media?t=t&p=');
  assert.strictEqual(res.status, 400);
  await res.text();

  const denied = [
    '../secret.txt',
    'out/../secret.txt',
    'out/2026/../../secret.txt',
    '..%2fsecret.txt',
    s.runtime + path.sep + 'secret.txt', // 绝对路径
    path.join(s.runtime, 'out'), // out 目录本身
    'out',
    'out/2026/feed/f1', // 目录
    'out/2026',
  ];
  for (const p of denied) {
    res = await fetch(s.base + '/api/media?t=t&p=' + encodeURIComponent(p));
    const text = await res.text();
    assert.ok([400, 403].includes(res.status), `应拒绝 p=${p}，实际 ${res.status}`);
    assert.ok(!text.includes('TOP-SECRET'), `不应泄露 secret 内容（p=${p}）`);
  }

  // p 含 NUL 字符也拒绝
  res = await fetch(s.base + '/api/media?t=t&p=' + encodeURIComponent('out/2026/feed/f1/card.png' + String.fromCharCode(0)));
  assert.strictEqual(res.status, 403);
  assert.strictEqual((await res.json()).error.code, 'FORBIDDEN');

  // 不存在的文件 404
  res = await fetch(s.base + mediaPath('out/2026/feed/f1/missing.png'));
  assert.strictEqual(res.status, 404);
  await res.text();
});

// ---------------------------------------------------------------------------
// 设置接口
// ---------------------------------------------------------------------------

test('GET/POST /api/settings: 默认值、局部更新、格式规范化、回读', async (t) => {
  const s = await setup(t);

  let r = await reqJson(s.base, 'GET', '/api/settings', { token: 't' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.formatOrder, ['zip', 'single', 'json']);
  assert.ok(r.json.defaults && typeof r.json.defaults === 'object');
  for (const k of ['albumMode', 'slow', 'exportFormats', 'autoExport']) assert.ok(k in r.json.defaults, `defaults.${k}`);
  assert.strictEqual(r.json.defaults.outputDir, s.outRoot);
  assert.strictEqual(r.json.settings.albumMode, 'full');
  assert.strictEqual(r.json.settings.slow, 1);
  assert.deepStrictEqual(r.json.settings.exportFormats, ['zip']);
  assert.strictEqual(r.json.settings.autoExport, true);
  assert.strictEqual(r.json.settings.outputDir, null);

  const customOut = path.join(s.root, 'my-output');
  r = await reqJson(s.base, 'POST', '/api/settings', {
    token: 't',
    body: { albumMode: 'cover', exportFormats: ['json', 'zip'], autoExport: false, slow: 2.5, outputDir: customOut },
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.settings.albumMode, 'cover');
  assert.deepStrictEqual(r.json.settings.exportFormats, ['zip', 'json']);
  assert.strictEqual(r.json.settings.autoExport, false);
  assert.strictEqual(r.json.settings.slow, 2.5);
  assert.strictEqual(r.json.settings.outputDir, customOut);

  r = await reqJson(s.base, 'GET', '/api/settings', { token: 't' });
  assert.strictEqual(r.json.settings.albumMode, 'cover');
  assert.deepStrictEqual(r.json.settings.exportFormats, ['zip', 'json']);
  assert.strictEqual(r.json.settings.autoExport, false);
  assert.strictEqual(r.json.settings.slow, 2.5);
  assert.strictEqual(r.json.settings.outputDir, customOut);

  // 只更新出现的键
  r = await reqJson(s.base, 'POST', '/api/settings', { token: 't', body: { albumMode: 'full' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.settings.albumMode, 'full');
  assert.deepStrictEqual(r.json.settings.exportFormats, ['zip', 'json']);
  assert.strictEqual(r.json.settings.autoExport, false);
  assert.strictEqual(r.json.settings.slow, 2.5);
  assert.strictEqual(r.json.settings.outputDir, customOut);

  // 显式 outRoot 覆盖仍在状态接口生效；outputDir 只影响设置值
  r = await reqJson(s.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.json.outputDir, s.outRoot);

  // 非法值 400 且不改写
  const invalid = [
    { albumMode: 'bad' },
    { slow: 0 },
    { slow: -2 },
    { slow: '2' },
    { exportFormats: [] },
    { exportFormats: ['bad'] },
    { exportFormats: ['zip', 'bad'] },
    { exportFormats: 'zip' },
    { autoExport: 'no' },
    { outputDir: 123 },
    { outputDir: 'bad' + String.fromCharCode(0) + 'path' }, // 含 NUL 字符
  ];
  for (const body of invalid) {
    r = await reqJson(s.base, 'POST', '/api/settings', { token: 't', body });
    assert.strictEqual(r.status, 400, `应拒绝 ${JSON.stringify(body)}`);
    assert.ok(r.json && r.json.error && r.json.error.message, '应返回中文错误信息');
  }
  const after = await reqJson(s.base, 'GET', '/api/settings', { token: 't' });
  assert.strictEqual(after.json.settings.albumMode, 'full');
  assert.deepStrictEqual(after.json.settings.exportFormats, ['zip', 'json']);
  assert.strictEqual(after.json.settings.autoExport, false);
  assert.strictEqual(after.json.settings.slow, 2.5);
  assert.strictEqual(after.json.settings.outputDir, customOut);

  // 空串/空白 outputDir 恢复默认(null)
  r = await reqJson(s.base, 'POST', '/api/settings', { token: 't', body: { outputDir: '   ' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.settings.outputDir, null);

  // 坏 JSON / 非对象 body
  for (const raw of ['{oops', '[1,2]', '"text"', '123']) {
    r = await reqJson(s.base, 'POST', '/api/settings', { token: 't', body: raw });
    assert.strictEqual(r.status, 400, `应拒绝 body=${raw}`);
    assert.ok(r.json && r.json.error && r.json.error.message);
  }
});

test('GET /api/status 的 outputDir 在未提供 outRoot 时随 settings.outputDir 立即变化', async (t) => {
  const fx = makeFixture(t);
  const srv = await listenServer(t, fx.runtime, undefined); // 不传 outRoot
  const customOut = path.join(fx.root, 'custom-out');
  const defaultDir = settings.resolveOutDir(settings.DEFAULTS, fx.runtime);

  let r = await reqJson(srv.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.outputDir, defaultDir);

  r = await reqJson(srv.base, 'GET', '/api/settings', { token: 't' });
  assert.strictEqual(r.json.defaults.outputDir, defaultDir);

  r = await reqJson(srv.base, 'POST', '/api/settings', { token: 't', body: { outputDir: customOut } });
  assert.strictEqual(r.status, 200);
  r = await reqJson(srv.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.json.outputDir, path.resolve(customOut));

  // defaults 不随当前设置变化
  r = await reqJson(srv.base, 'GET', '/api/settings', { token: 't' });
  assert.strictEqual(r.json.defaults.outputDir, defaultDir);
  assert.strictEqual(r.json.settings.outputDir, customOut);
});

// ---------------------------------------------------------------------------
// 导出任务、归档映射、历史
// ---------------------------------------------------------------------------

test('POST /api/export: 缺省导出 zip，多格式按 zip,single,json 规范化，任务轮询到 done', async (t) => {
  const s = await setup(t);

  let r = await reqJson(s.base, 'POST', '/api/export', { token: 't', body: { formats: ['bad'] } });
  assert.strictEqual(r.status, 400);
  assert.ok(r.json.error && r.json.error.message);
  r = await reqJson(s.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.json.task.status, 'idle');

  // 第一次：缺省取 settings.exportFormats（默认 ['zip']）
  r = await reqJson(s.base, 'POST', '/api/export', { token: 't', body: {} });
  assert.strictEqual(r.status, 202);
  assert.strictEqual(r.json.task.status, 'running');
  assert.strictEqual(r.json.task.kind, 'export');
  assert.ok(r.json.task.id);
  const task1 = await waitTask(s.base, 't');
  assert.strictEqual(task1.status, 'done', task1.error || '');
  assert.strictEqual(task1.pct, 100);
  assert.strictEqual(task1.error, null);
  assert.ok(task1.msg.startsWith('导出完成：'), task1.msg);
  assert.ok(task1.finishedAt);
  assert.ok(Array.isArray(task1.logs) && task1.logs.length > 0);
  assert.deepStrictEqual(task1.result.formats, ['zip']);
  assert.strictEqual(task1.result.files.length, 1);
  assert.strictEqual(task1.result.files[0].format, 'zip');
  assert.ok(task1.result.files[0].path.endsWith('.zip'));
  assert.ok(task1.result.files[0].bytes > 0);
  assert.deepStrictEqual(task1.result.counts, { feed: 1, album: 1, board: 1 });
  assert.ok(fs.existsSync(task1.result.files[0].path));
  assert.ok(task1.result.folder.startsWith(s.outRoot + path.sep));
  const stamp1 = path.basename(task1.result.folder);
  assert.match(stamp1, /^\d{4}-\d{2}-\d{2}_\d{4}(-\d+)?$/);
  // outRoot 下出现时间戳新目录
  const dirs = fs.readdirSync(s.outRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  assert.deepStrictEqual(dirs, [stamp1]);

  // 第二次：['json','zip'] 规范化为 ['zip','json']，生成新目录
  r = await reqJson(s.base, 'POST', '/api/export', { token: 't', body: { formats: ['json', 'zip'] } });
  assert.strictEqual(r.status, 202);
  const task2 = await waitTask(s.base, 't');
  assert.strictEqual(task2.kind, 'export');
  assert.strictEqual(task2.status, 'done', task2.error || '');
  assert.deepStrictEqual(task2.result.formats, ['zip', 'json']);
  assert.deepStrictEqual(task2.result.files.map((f) => f.format), ['zip', 'json']);
  assert.strictEqual(task2.result.files.length, 2);
  assert.ok(task2.result.files[1].path.endsWith('.json'));
  assert.notStrictEqual(task2.result.folder, task1.result.folder);
  assert.ok(fs.existsSync(task2.result.folder));
  assert.strictEqual(task2.result.folder.startsWith(s.outRoot + path.sep), true);

  // 自定义设置后，缺省 formats 取 settings.exportFormats
  r = await reqJson(s.base, 'POST', '/api/settings', { token: 't', body: { exportFormats: ['json'] } });
  assert.strictEqual(r.status, 200);
  r = await reqJson(s.base, 'POST', '/api/export', { token: 't', body: {} });
  assert.strictEqual(r.status, 202);
  const task3 = await waitTask(s.base, 't');
  assert.strictEqual(task3.status, 'done', task3.error || '');
  assert.deepStrictEqual(task3.result.formats, ['json']);
  assert.strictEqual(task3.result.files.length, 1);
  assert.strictEqual(task3.result.files[0].format, 'json');

  // 空数组/非数组/未知格式都 400
  for (const formats of [[], ['zip', 'x'], 42, {}, '']) {
    r = await reqJson(s.base, 'POST', '/api/export', { token: 't', body: { formats } });
    assert.strictEqual(r.status, 400, `应拒绝 formats=${JSON.stringify(formats)}`);
    assert.ok(r.json.error && r.json.error.message);
  }
});

test('GET /api/archive: assets 映射为 /api/media URL，可回取合成 PNG，且不泄露绝对路径', async (t) => {
  const s = await setup(t);
  const r = await reqJson(s.base, 'GET', '/api/archive', { token: 't' });
  assert.strictEqual(r.status, 200);
  const { data } = r.json;
  assert.strictEqual(data.schema, 2);
  assert.deepStrictEqual(data.counts, { feed: 1, album: 1, board: 1 });
  assert.strictEqual(data.feed.length, 1);
  assert.strictEqual(data.albums.length, 1);
  assert.strictEqual(data.board.length, 1);

  const feed = data.feed[0];
  assert.strictEqual(feed.text, '合成测试说说');
  for (const key of ['card', 'detail', 'meta']) {
    assert.ok(typeof feed.assets[key] === 'string' && feed.assets[key].startsWith('/api/media?'), `feed.assets.${key}`);
  }
  assert.ok(Array.isArray(feed.assets.images) && feed.assets.images.length === 1);
  assert.ok(feed.assets.images[0].startsWith('/api/media?'));

  const album = data.albums[0];
  assert.ok(album.assets.cover.startsWith('/api/media?'));
  assert.ok(album.assets.meta.startsWith('/api/media?'));
  assert.ok(album.assets.photos.length === 1);
  assert.ok(album.assets.photos[0].file.startsWith('/api/media?'));
  assert.strictEqual(album.assets.photos[0].bytes, JPG.length);
  assert.strictEqual(album.assets.photos[0].sourceUrl, 'https://example.invalid/1.jpg');

  const board = data.board[0];
  assert.ok(board.assets.card.startsWith('/api/media?'));
  assert.ok(board.assets.meta.startsWith('/api/media?'));

  // 映射后的 query 参数：t=token、p=相对 runtimeDir 的 / 分隔路径
  const cardUrl = new URL(feed.assets.card, 'http://127.0.0.1');
  assert.strictEqual(cardUrl.searchParams.get('t'), 't');
  assert.strictEqual(cardUrl.searchParams.get('p'), 'out/2026/feed/f1/card.png');

  // 不泄露绝对路径或原导出目标路径
  const text = JSON.stringify(data);
  assert.ok(!text.includes(s.runtime), 'data 不应包含运行目录绝对路径');
  assert.ok(!text.includes(s.root.replace(/\\/g, '\\\\')), 'data 不应包含临时目录绝对路径');
  assert.ok(!text.includes('素材/'), 'data 不应保留导出目标路径');
  assert.ok(!text.includes('secret.txt'));

  // 用返回的 URL 回取素材
  let mediaRes = await fetch(s.base + feed.assets.card);
  assert.strictEqual(mediaRes.status, 200);
  assert.strictEqual(mediaRes.headers.get('content-type'), 'image/png');
  assert.ok(Buffer.from(await mediaRes.arrayBuffer()).equals(PNG));

  mediaRes = await fetch(s.base + album.assets.photos[0].file);
  assert.strictEqual(mediaRes.status, 200);
  assert.strictEqual(mediaRes.headers.get('content-type'), 'image/jpeg');
  assert.ok(Buffer.from(await mediaRes.arrayBuffer()).equals(JPG));

  mediaRes = await fetch(s.base + feed.assets.meta);
  assert.strictEqual(mediaRes.status, 200);
  assert.strictEqual((await mediaRes.json()).feedId, 'f1');
});

test('GET /api/history: 导出文件夹按 mtime 倒序、文件大小、忽略子目录；recentRuns 最新 5 个', async (t) => {
  const s = await setup(t);
  for (const formats of [['zip'], ['json']]) {
    const r = await reqJson(s.base, 'POST', '/api/export', { token: 't', body: { formats } });
    assert.strictEqual(r.status, 202);
    const task = await waitTask(s.base, 't');
    assert.strictEqual(task.status, 'done', task.error || '');
  }

  let r = await reqJson(s.base, 'GET', '/api/history', { token: 't' });
  assert.strictEqual(r.status, 200);
  const folders = r.json.folders;
  const recentRuns = r.json.recentRuns;
  assert.strictEqual(folders.length, 2);
  for (const f of folders) {
    assert.match(f.name, /^\d{4}-\d{2}-\d{2}_\d{4}(-\d+)?$/);
    assert.strictEqual(f.path, path.join(s.outRoot, f.name));
    assert.ok(!Number.isNaN(Date.parse(f.mtime)));
    assert.ok(Array.isArray(f.files) && f.files.length >= 1);
    for (const file of f.files) {
      assert.strictEqual(typeof file.name, 'string');
      assert.ok(Number.isInteger(file.bytes) && file.bytes > 0);
      assert.deepStrictEqual(Object.keys(file).sort(), ['bytes', 'name']);
    }
    assert.deepStrictEqual(Object.keys(f).sort(), ['files', 'mtime', 'name', 'path']);
  }
  for (let i = 1; i < folders.length; i++) {
    assert.ok(Date.parse(folders[i - 1].mtime) >= Date.parse(folders[i].mtime), '应按 mtime 倒序');
  }

  // recentRuns：来自导出任务写出的 .log.jsonl
  assert.ok(Array.isArray(recentRuns) && recentRuns.length >= 1 && recentRuns.length <= 5);
  for (const run of recentRuns) {
    assert.match(run.name, /\.log\.jsonl$/);
    assert.ok(!Number.isNaN(Date.parse(run.mtime)));
    assert.deepStrictEqual(Object.keys(run).sort(), ['mtime', 'name']);
  }

  // 忽略非成品目录与非一层文件
  fs.mkdirSync(path.join(s.outRoot, 'not-a-run'), { recursive: true });
  fs.writeFileSync(path.join(s.outRoot, 'note.txt'), 'x');
  fs.mkdirSync(path.join(folders[0].path, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(folders[0].path, 'nested', 'nested.txt'), 'x');
  r = await reqJson(s.base, 'GET', '/api/history', { token: 't' });
  assert.strictEqual(r.json.folders.length, 2);
  const f0 = r.json.folders.find((x) => x.name === folders[0].name);
  assert.ok(f0, '原导出文件夹仍在');
  assert.ok(f0.files.every((x) => x.name !== 'nested.txt' && x.name !== 'nested'));

  // recentRuns 只取最新 5 个 .log.jsonl
  const logDir = path.join(s.runtime, '运行日志');
  fs.mkdirSync(logDir, { recursive: true });
  for (let i = 1; i <= 7; i++) {
    const file = path.join(logDir, `dummy-run-${i}.log.jsonl`);
    fs.writeFileSync(file, '');
    const at = new Date(Date.now() + i * 1000);
    fs.utimesSync(file, at, at);
  }
  fs.writeFileSync(path.join(logDir, 'ignore.txt'), 'x');
  r = await reqJson(s.base, 'GET', '/api/history', { token: 't' });
  assert.deepStrictEqual(r.json.recentRuns.map((x) => x.name), [
    'dummy-run-7.log.jsonl',
    'dummy-run-6.log.jsonl',
    'dummy-run-5.log.jsonl',
    'dummy-run-4.log.jsonl',
    'dummy-run-3.log.jsonl',
  ]);
  assert.strictEqual(r.json.folders.length, 2);
});

test('空存档：status/archive/history 不报错；导出任务 error 且中文 message；history 缺省目录返回空', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-web-empty-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, 'runtime');
  const outRoot = path.join(root, 'out');
  fs.mkdirSync(runtime, { recursive: true });
  const s = await listenServer(t, runtime, outRoot);

  let r = await reqJson(s.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.counts, { feed: 0, album: 0, board: 0 });
  assert.strictEqual(r.json.loggedIn, false);

  r = await reqJson(s.base, 'GET', '/api/archive', { token: 't' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.data.counts, { feed: 0, album: 0, board: 0 });
  assert.deepStrictEqual(r.json.data.feed, []);
  assert.deepStrictEqual(r.json.data.albums, []);
  assert.deepStrictEqual(r.json.data.board, []);

  r = await reqJson(s.base, 'GET', '/api/history', { token: 't' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json, { folders: [], recentRuns: [] });

  r = await reqJson(s.base, 'POST', '/api/export', { token: 't', body: {} });
  assert.strictEqual(r.status, 202);
  const task = await waitTask(s.base, 't');
  assert.strictEqual(task.kind, 'export');
  assert.strictEqual(task.status, 'error');
  assert.strictEqual(task.pct, 5, '应保留失败前已上报的进度 5');
  assert.ok(task.error && task.error.includes('没有可导出的存档数据'), String(task.error));
  assert.ok(task.msg.startsWith('失败：'), task.msg);
  assert.strictEqual(task.result, null);
  assert.ok(task.finishedAt);
  assert.strictEqual(fs.existsSync(outRoot), false, 'EMPTY 时不应创建输出目录');

  // error 之后不再占用任务锁，下一次合法的导出任务可以重新开始
  r = await reqJson(s.base, 'POST', '/api/export', { token: 't', body: {} });
  assert.strictEqual(r.status, 202);
  const again = await waitTask(s.base, 't');
  assert.strictEqual(again.status, 'error');
});

// ---------------------------------------------------------------------------
// 登录态 / 登出 / reveal / 参数校验 / 大请求体
// ---------------------------------------------------------------------------

test('GET /api/status 登录态与 POST /api/logout（仅本地合成 cookie 文件）', async (t) => {
  const fx = makeFixture(t);
  const srv = await listenServer(t, fx.runtime, fx.outRoot, {
    verifySession: async ({ runtimeDir }) => ({
      valid: fs.existsSync(path.join(runtimeDir, 'cookies.json')), uin: '123456',
    }),
  });
  const s = { ...fx, ...srv };
  let r = await reqJson(s.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.json.loggedIn, false);
  assert.strictEqual(r.json.hasCookies, false);

  // 合成登录态：settings.account + cookies.json
  settings.save({ account: { uin: '123456', loginAt: '2026-12-01T00:00:00.000Z' } }, s.runtime);
  fs.writeFileSync(path.join(s.runtime, 'cookies.json'), '[]', 'utf8');
  r = await reqJson(s.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.json.loggedIn, true);
  assert.strictEqual(r.json.hasCookies, true);
  assert.strictEqual(r.json.sessionState, 'valid');
  assert.strictEqual(r.json.account.uin, '123456');
  // 设置保存/读取保留 account
  r = await reqJson(s.base, 'POST', '/api/settings', { token: 't', body: { albumMode: 'cover' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.settings.account.uin, '123456');

  r = await reqJson(s.base, 'POST', '/api/logout', { token: 't' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json, { ok: true });
  assert.strictEqual(fs.existsSync(path.join(s.runtime, 'cookies.json')), false);
  r = await reqJson(s.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.json.loggedIn, false);
  assert.strictEqual(r.json.hasCookies, false);
  assert.strictEqual(r.json.account.uin, null);

  // 无 token 401
  r = await reqJson(s.base, 'POST', '/api/logout', { token: 'bad' });
  assert.strictEqual(r.status, 401);
});

test('POST /api/reveal: 校验 which、自动创建目录，openReveal:false 不打开系统窗口', async (t) => {
  const fx = makeFixture(t);
  const missingOut = path.join(fx.root, 'fresh', 'out-dir');
  const s = await listenServer(t, fx.runtime, missingOut);

  let r = await reqJson(s.base, 'POST', '/api/reveal', { token: 't', body: { which: 'bad' } });
  assert.strictEqual(r.status, 400);
  assert.ok(r.json.error && r.json.error.message);
  r = await reqJson(s.base, 'POST', '/api/reveal', { token: 't', body: {} });
  assert.strictEqual(r.status, 400);

  r = await reqJson(s.base, 'POST', '/api/reveal', { token: 't', body: { which: 'output' } });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json, { ok: true, path: missingOut });
  assert.strictEqual(fs.existsSync(missingOut), true, 'reveal output 应创建缺失的输出目录');

  r = await reqJson(s.base, 'POST', '/api/reveal', { token: 't', body: { which: 'runtime' } });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json, { ok: true, path: fx.runtime });
  assert.strictEqual(fs.existsSync(fx.runtime), true);

  r = await reqJson(s.base, 'POST', '/api/reveal', { body: { which: 'output' } });
  assert.strictEqual(r.status, 401);
});

test('POST /api/run: 参数非法 400 且不启动任务（不触发真实采集）', async (t) => {
  const s = await setup(t);
  const bad = [
    { sections: ['nope'] },
    { sections: 'feed' },
    { sections: [] },
    { sections: ['feed', 1] },
    { mode: 'bad' },
    { limit: 0 },
    { limit: -1 },
    { limit: 1.5 },
    { limit: '10' },
    { slow: 0 },
    { slow: -1 },
    { slow: '2' },
    { albumMode: 'bad' },
    { autoExport: 'yes' },
  ];
  for (const body of bad) {
    const r = await reqJson(s.base, 'POST', '/api/run', { token: 't', body });
    assert.strictEqual(r.status, 400, `应拒绝 ${JSON.stringify(body)}`);
    assert.ok(r.json && r.json.error && r.json.error.message, '应返回中文错误信息');
  }
  const r = await reqJson(s.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.json.task.status, 'idle', '非法请求不应启动任务');

  // 无 token 401
  const unauth = await reqJson(s.base, 'POST', '/api/run', { body: {} });
  assert.strictEqual(unauth.status, 401);
});

test('POST /api/run: 显式 autoExport=true 覆盖已保存的 autoExport=false 并导出（注入 stub，不启动浏览器）', async (t) => {
  const fx = makeFixture(t);
  settings.save({ autoExport: false, exportFormats: ['json', 'zip'] }, fx.runtime);
  const calls = { run: [], export: [] };
  const stubRun = async (opts) => {
    calls.run.push(opts);
    opts.onProgress({ pct: 50, msg: 'stub 采集中' });
    return {
      stats: { feed: 2, album: 0, board: 0 },
      stopped: false,
      sectionErrors: ['board: 合成分区错误'],
      logFile: null,
      uin: '123456',
    };
  };
  const stubExport = async (opts) => {
    calls.export.push(opts);
    return {
      folder: path.join(fx.outRoot, '2026-12-15_0102'),
      stamp: '2026-12-15_0102',
      formats: opts.formats,
      files: [{
        format: 'zip',
        path: path.join(fx.outRoot, '2026-12-15_0102', 'QQ空间存档_文件夹版_2026-12-15_0102.zip'),
        bytes: 10,
      }],
      counts: { feed: 2, album: 0, board: 0 },
    };
  };
  const s = await listenServer(t, fx.runtime, fx.outRoot, { runFn: stubRun, exportFn: stubExport });

  // 已保存 autoExport=false，但请求显式 true → 必须导出
  let r = await reqJson(s.base, 'POST', '/api/run', {
    token: 't',
    body: { sections: ['feed'], autoExport: true, slow: 2, limit: 3, albumMode: 'cover' },
  });
  assert.strictEqual(r.status, 202);
  assert.strictEqual(r.json.task.status, 'running');
  assert.strictEqual(r.json.task.kind, 'capture');

  const task = await waitTask(s.base, 't');
  assert.strictEqual(task.kind, 'capture');
  assert.strictEqual(task.status, 'done', task.error || '');
  assert.strictEqual(task.pct, 100);
  assert.strictEqual(task.error, null);
  assert.strictEqual(task.msg, '已导出：2026-12-15_0102');
  assert.ok(task.finishedAt);
  assert.deepStrictEqual(task.result, {
    stats: { feed: 2, album: 0, board: 0 },
    export: {
      folder: path.join(fx.outRoot, '2026-12-15_0102'),
      stamp: '2026-12-15_0102',
      formats: ['zip', 'json'],
      files: [{
        format: 'zip',
        path: path.join(fx.outRoot, '2026-12-15_0102', 'QQ空间存档_文件夹版_2026-12-15_0102.zip'),
        bytes: 10,
      }],
      counts: { feed: 2, album: 0, board: 0 },
    },
    sectionErrors: ['board: 合成分区错误'],
    stopped: false,
  });

  // runCapture 收到请求参数与注入的 logger/onProgress/shouldStop
  assert.strictEqual(calls.run.length, 1);
  const runOpts = calls.run[0];
  assert.deepStrictEqual(runOpts.sections, ['feed']);
  assert.strictEqual(runOpts.mode, 'incremental');
  assert.strictEqual(runOpts.limit, 3);
  assert.strictEqual(runOpts.slow, 2);
  assert.strictEqual(runOpts.albumMode, 'cover');
  assert.strictEqual(typeof runOpts.logger.info, 'function');
  assert.strictEqual(typeof runOpts.onProgress, 'function');
  assert.strictEqual(typeof runOpts.shouldStop, 'function');
  assert.strictEqual(runOpts.shouldStop(), false);

  // exportArchive 收到最新 settings 的导出格式（规范化为 ['zip','json']）与同一 logger
  assert.strictEqual(calls.export.length, 1);
  const exportOpts = calls.export[0];
  assert.deepStrictEqual(exportOpts.formats, ['zip', 'json']);
  assert.strictEqual(exportOpts.runtimeDir, fx.runtime);
  assert.strictEqual(exportOpts.outRoot, fx.outRoot);
  assert.strictEqual(exportOpts.log, runOpts.logger);

  // 进度映射消息：2 → 46（2+50/100*88）→ 90 → 100；最终保留导出消息
  const msgs = task.logs.map((x) => x.msg);
  for (const m of ['准备采集…', 'stub 采集中', '采集完成', '已导出：2026-12-15_0102']) {
    assert.ok(msgs.includes(m), `日志应包含「${m}」`);
  }
  assert.deepStrictEqual(msgs, ['准备采集…', 'stub 采集中', '采集完成', '已导出：2026-12-15_0102']);

  // 请求的临时 autoExport 不写回保存的设置
  const saved = settings.load(fx.runtime);
  assert.strictEqual(saved.autoExport, false);
  assert.deepStrictEqual(saved.exportFormats, ['zip', 'json']);
});

test('POST /api/run: 显式 autoExport=false 与缺省取已保存 false 都不导出（注入 stub）', async (t) => {
  const fx = makeFixture(t);
  const calls = { run: [], export: [] };
  const stubRun = async (opts) => {
    calls.run.push(opts);
    opts.onProgress({ pct: 100, msg: 'stub 完成' });
    return { stats: { feed: 1 }, stopped: false, sectionErrors: [] };
  };
  const stubExport = async (opts) => {
    calls.export.push(opts);
    throw new Error('本次不应触发导出');
  };
  const s = await listenServer(t, fx.runtime, fx.outRoot, { runFn: stubRun, exportFn: stubExport });

  // 保存设置 autoExport 默认 true，但请求显式 false → 不导出
  let r = await reqJson(s.base, 'POST', '/api/run', { token: 't', body: { sections: 'all', autoExport: false } });
  assert.strictEqual(r.status, 202);
  let task = await waitTask(s.base, 't');
  assert.strictEqual(task.status, 'done', task.error || '');
  assert.strictEqual(calls.run.length, 1);
  assert.strictEqual(calls.export.length, 0, '显式 autoExport=false 不应导出');
  assert.strictEqual(task.msg, '采集完成');
  assert.strictEqual(task.pct, 100);
  assert.deepStrictEqual(task.result, { stats: { feed: 1 }, export: null, sectionErrors: [], stopped: false });
  assert.deepStrictEqual(calls.run[0].sections, ['feed', 'album', 'board']);
  assert.strictEqual(calls.run[0].mode, 'incremental');
  assert.strictEqual(calls.run[0].limit, null);
  assert.strictEqual(calls.run[0].slow, 1);
  assert.strictEqual(calls.run[0].albumMode, 'full');

  // 保存 autoExport=false 后，请求缺省 autoExport → 取 settings 的 false，不导出
  r = await reqJson(s.base, 'POST', '/api/settings', { token: 't', body: { autoExport: false, slow: 1.5 } });
  assert.strictEqual(r.status, 200);
  r = await reqJson(s.base, 'POST', '/api/run', { token: 't', body: { sections: ['album'] } });
  assert.strictEqual(r.status, 202);
  task = await waitTask(s.base, 't');
  assert.strictEqual(task.status, 'done', task.error || '');
  assert.strictEqual(calls.run.length, 2);
  assert.strictEqual(calls.export.length, 0, '缺省取已保存 autoExport=false 不应导出');
  assert.strictEqual(task.result.export, null);
  assert.strictEqual(task.msg, '采集完成');
  assert.deepStrictEqual(calls.run[1].sections, ['album']);
  assert.strictEqual(calls.run[1].slow, 1.5);
});

test('POST /api/run: stub 返回 stopped → 任务 cancelled 且不导出；stub 抛错 → 任务 error', async (t) => {
  const fx = makeFixture(t);
  let exportCalls = 0;
  let mode = 'stopped';
  const stubRun = async (opts) => {
    if (mode === 'stopped') {
      opts.onProgress({ pct: 100, msg: '已停止' });
      return { stats: { feed: 2 }, stopped: true, sectionErrors: [] };
    }
    throw Object.assign(new Error('登录已超时'), { exitCode: 10 });
  };
  const stubExport = async () => { exportCalls += 1; return { folder: path.join(fx.outRoot, 'never') }; };
  const s = await listenServer(t, fx.runtime, fx.outRoot, { runFn: stubRun, exportFn: stubExport });

  let r = await reqJson(s.base, 'POST', '/api/run', { token: 't', body: { autoExport: true } });
  assert.strictEqual(r.status, 202);
  let task = await waitTask(s.base, 't');
  assert.strictEqual(task.status, 'cancelled');
  assert.strictEqual(task.error, null);
  assert.strictEqual(task.msg, '已停止');
  assert.strictEqual(task.result, null);
  assert.ok(task.finishedAt);
  assert.strictEqual(exportCalls, 0, 'stopped 不应触发自动导出');

  mode = 'error';
  r = await reqJson(s.base, 'POST', '/api/run', { token: 't', body: { autoExport: true } });
  assert.strictEqual(r.status, 202);
  task = await waitTask(s.base, 't');
  assert.strictEqual(task.status, 'error');
  assert.strictEqual(task.error, '登录已超时');
  assert.strictEqual(task.msg, '失败：登录已超时');
  assert.strictEqual(task.result, null);
  assert.ok(task.finishedAt);
  assert.strictEqual(exportCalls, 0, '采集抛错不应触发自动导出');
});

test('请求体超过 1MB 返回 413 JSON；IO 异常返回 500 JSON 且服务继续可用', async (t) => {
  const s = await setup(t);
  const big = JSON.stringify({ outputDir: 'x'.repeat(1024 * 1024 + 64) });
  let r = await reqJson(s.base, 'POST', '/api/settings', { token: 't', body: big });
  assert.strictEqual(r.status, 413);
  assert.strictEqual(r.json.error.code, 'PAYLOAD_TOO_LARGE');
  assert.ok(r.json.error.message);
  // 超限请求没有改写设置
  r = await reqJson(s.base, 'GET', '/api/settings', { token: 't' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.settings.outputDir, null);

  // IO 异常（输出目录位于一个普通文件之下，无法 mkdir）→ 500 JSON，服务继续可用
  const fx2 = makeFixture(t);
  const srv2 = await listenServer(t, fx2.runtime, undefined);
  const blocker = path.join(fx2.root, 'blocker');
  fs.writeFileSync(blocker, 'x');
  r = await reqJson(srv2.base, 'POST', '/api/settings', {
    token: 't',
    body: { outputDir: path.join(blocker, 'sub') },
  });
  assert.strictEqual(r.status, 200);
  r = await reqJson(srv2.base, 'POST', '/api/reveal', { token: 't', body: { which: 'output' } });
  assert.strictEqual(r.status, 500);
  assert.strictEqual(r.json.error.code, 'MKDIR_FAILED');
  assert.ok(r.json.error.message);
  r = await reqJson(srv2.base, 'GET', '/api/status', { token: 't' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.counts, { feed: 1, album: 1, board: 1 });
});

test('startServer: 仅监听 127.0.0.1，返回 {url,port,token,server,close}，openFn 行为可控', async (t) => {
  const fx = makeFixture(t);
  let opened = '';
  const s = await startServer({
    runtimeDir: fx.runtime,
    outRoot: fx.outRoot,
    port: 0,
    open: true,
    openFn: (u) => { opened = u; },
  });
  t.after(async () => { try { await s.close(); } catch (_) { /* 已关闭 */ } });

  assert.match(s.token, /^[0-9a-f]{32}$/);
  assert.ok(Number.isInteger(s.port) && s.port > 0);
  assert.strictEqual(s.server.address().address, '127.0.0.1');
  assert.strictEqual(s.url, `http://127.0.0.1:${s.port}/?token=${s.token}`);
  assert.strictEqual(opened, s.url);
  assert.strictEqual(s.server.token, s.token);

  let res = await fetch(s.url);
  assert.strictEqual(res.status, 200);
  assert.match(await res.text(), /<!doctype html>/i);
  res = await fetch(`http://127.0.0.1:${s.port}/api/status`, { headers: { 'x-qz-token': s.token } });
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.outputDir, fx.outRoot);
  assert.deepStrictEqual(body.counts, { feed: 1, album: 1, board: 1 });

  await s.close();
  assert.strictEqual(s.server.listening, false);
  await s.close(); // 重复 close 仍 resolve

  // open:false 不调用 openFn
  let called = false;
  const s2 = await startServer({
    runtimeDir: fx.runtime,
    outRoot: fx.outRoot,
    open: false,
    openFn: () => { called = true; },
  });
  assert.strictEqual(called, false);
  assert.ok(s2.port > 0);
  await s2.close();

  // openFn 同步抛错不阻止服务可用
  const s3 = await startServer({
    runtimeDir: fx.runtime,
    outRoot: fx.outRoot,
    open: true,
    openFn: () => { throw new Error('打开失败（合成）'); },
  });
  res = await fetch(s3.url);
  assert.strictEqual(res.status, 200);
  await res.text();
  await s3.close();

  // 无效端口 reject
  await assert.rejects(() => startServer({ runtimeDir: fx.runtime, outRoot: fx.outRoot, port: 70000, open: false }));
});
