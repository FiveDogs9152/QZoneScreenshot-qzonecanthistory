'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { extractUin, ensureLoggedIn } = require('../../src/session/login');
const { logout } = require('../../src/session/auth');
const settings = require('../../src/store/settings');
const { SEL } = require('../../src/probe/frames');

const WARN_TEXT = '未登录：请在弹出的 Chrome 窗口里扫码（登录后本进程会自动继续）';
const CFG = { uin: '', urls: { feed: 'https://user.qzone.qq.com/{uin}/311' }, timing: { navTimeout: 1000 } };

function makeLog() {
  return {
    infos: [],
    warns: [],
    info(msg, extra) { this.infos.push({ msg, extra }); },
    warn(msg, extra) { this.warns.push({ msg, extra }); },
  };
}

function fakeContext(pages) {
  const opened = {
    gotoCalls: [],
    async goto(url) { this.gotoCalls.push(url); },
    async waitForTimeout() {},
    url: () => 'about:blank',
    frames: () => [],
  };
  return {
    opened,
    pages: () => [opened, ...pages],
    async newPage() { return opened; },
  };
}

function fakeLoggedInPage(uin, itemCount) {
  const moodUrl = `https://user.qzone.qq.com/${uin}${SEL.frames.mood}`;
  const frame = {
    url: () => moodUrl,
    evaluate: async () => itemCount,
  };
  return {
    url: () => `https://user.qzone.qq.com/${uin}/311`,
    frames: () => [frame],
  };
}

test('extractUin from qzone user urls', () => {
  assert.strictEqual(extractUin('https://user.qzone.qq.com/1000000001/311'), '1000000001');
  assert.strictEqual(extractUin('https://user.qzone.qq.com/1000000001'), '1000000001');
  assert.strictEqual(extractUin('https://user.qzone.qq.com/1000000001/photo/abc?x=1'), '1000000001');
  assert.strictEqual(extractUin('http://user.qzone.qq.com/12345/'), '12345');
});

test('extractUin returns null for non-matching urls', () => {
  assert.strictEqual(extractUin('https://user.qzone.qq.com/'), null);
  assert.strictEqual(extractUin('https://user.qzone.qq.com/1234/311'), null);
  assert.strictEqual(extractUin('https://i.qq.com/'), null);
  assert.strictEqual(extractUin('https://qzone.qq.com/123456'), null);
  assert.strictEqual(extractUin(''), null);
  assert.strictEqual(extractUin(null), null);
  assert.strictEqual(extractUin(undefined), null);
});

test('ensureLoggedIn returns { page, uin } once a logged-in mood frame appears', async () => {
  const logged = fakeLoggedInPage('1000000001', 3);
  const ctx = fakeContext([logged]);
  const log = makeLog();
  const cfg = { ...CFG, uin: '111111' };
  const r = await ensureLoggedIn(ctx, cfg, log);
  assert.strictEqual(r.page, logged);
  assert.strictEqual(r.uin, '1000000001');
  assert.strictEqual(ctx.opened.gotoCalls[0], 'https://user.qzone.qq.com/111111/311');
  assert.strictEqual(log.warns.length, 0);
});

test('ensureLoggedIn without uin opens user.qzone.qq.com and discovers uin', async () => {
  const logged = fakeLoggedInPage('1000000001', 1);
  const ctx = fakeContext([logged]);
  const log = makeLog();
  const r = await ensureLoggedIn(ctx, CFG, log);
  assert.strictEqual(r.uin, '1000000001');
  assert.strictEqual(ctx.opened.gotoCalls[0], 'https://user.qzone.qq.com/');
});

test('ensureLoggedIn redirects from logged-in profile page to mood feed when feed iframe is absent', async () => {
  let current = 'https://user.qzone.qq.com/1000000001';
  let gotoCalls = 0;
  const moodUrl = `https://user.qzone.qq.com/1000000001${SEL.frames.mood}`;
  const frame = {
    url: () => moodUrl,
    evaluate: async () => 1,
  };
  const home = {
    url: () => current,
    frames: () => (current.endsWith('/311') ? [frame] : []),
    async goto(url) { gotoCalls++; current = url; },
  };
  const ctx = fakeContext([home]);
  const log = makeLog();
  const r = await ensureLoggedIn(ctx, CFG, log);
  assert.strictEqual(gotoCalls, 1);
  assert.strictEqual(current, 'https://user.qzone.qq.com/1000000001/311');
  assert.strictEqual(r.uin, '1000000001');
});

test('ensureLoggedIn throws CANCELLED when shouldStop is true', async () => {
  const ctx = fakeContext([]);
  const log = makeLog();
  await assert.rejects(
    () => ensureLoggedIn(ctx, CFG, log, { shouldStop: () => true }),
    (e) => e.message === '已停止' && e.code === 'CANCELLED',
  );
});

test('ensureLoggedIn times out with exitCode 10 and logs the scan hint', async () => {
  const ctx = fakeContext([]);
  const log = makeLog();
  await assert.rejects(
    () => ensureLoggedIn(ctx, CFG, log, { timeoutMs: 30 }),
    (e) => e.message === '登录超时' && e.exitCode === 10,
  );
  assert.deepStrictEqual(log.warns.map((w) => w.msg), [WARN_TEXT]);
});

test('logout removes cookies.json and clears account in runtimeDir', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-login-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'cookies.json'), '[]', 'utf8');
  settings.save({ account: { uin: '1000000001', loginAt: '2026-12-15T00:00:00.000Z' } }, dir);

  const next = logout(dir);
  assert.strictEqual(fs.existsSync(path.join(dir, 'cookies.json')), false);
  assert.deepStrictEqual(next.account, { uin: null, loginAt: null, verifiedAt: null });
  assert.deepStrictEqual(settings.load(dir).account, { uin: null, loginAt: null, verifiedAt: null });
});
