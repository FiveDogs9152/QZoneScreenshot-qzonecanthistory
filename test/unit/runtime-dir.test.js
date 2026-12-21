'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const settings = require('../../src/store/settings');
const { RUNTIME_DIR } = require('../../src/config');

const browserPath = require.resolve('../../src/session/browser');
const loginPath = require.resolve('../../src/session/login');
const authPath = require.resolve('../../src/session/auth');
const pwPath = require.resolve('playwright-core', { paths: [path.dirname(browserPath)] });

/** 临时替换 require.cache 中的模块，结束后恢复；null 表示删除缓存以便重新加载 */
async function withMockedRequire(overrides, fn) {
  const saved = new Map();
  for (const [id, mod] of Object.entries(overrides)) {
    saved.set(id, require.cache[id]);
    if (mod === null) delete require.cache[id];
    else require.cache[id] = { id, filename: id, loaded: true, exports: mod };
  }
  try {
    return await fn();
  } finally {
    for (const [id, prev] of saved) {
      if (prev) require.cache[id] = prev;
      else delete require.cache[id];
    }
  }
}

test('openSession/saveCookies use runtimeDir for cookies, profile and injection', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-runtime-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = { added: [], closed: 0 };
  const cookie = { name: 'sid', value: 'v', domain: 'user.qzone.qq.com', path: '/' };
  const chromium = {
    async launch() {
      return {
        version: () => 'fake-chrome/1.0',
        async newContext() {
          return {
            cookies: async () => [cookie],
            addCookies: async (list) => { state.added.push(...list); },
          };
        },
        close: async () => { state.closed++; },
      };
    },
  };

  await withMockedRequire({ [pwPath]: { chromium }, [browserPath]: null }, async () => {
    const browser = require(browserPath);
    const s1 = await browser.openSession({}, { headless: false, ephemeral: false, runtimeDir: dir });
    assert.ok(fs.existsSync(path.join(dir, 'profile')));
    assert.strictEqual(fs.existsSync(path.join(dir, 'cookies.json')), false);
    assert.strictEqual(await s1.saveCookies(), 1);
    const cookieFile = path.join(dir, 'cookies.json');
    assert.ok(fs.existsSync(cookieFile));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(cookieFile, 'utf8')), [cookie]);
    assert.strictEqual(settings.hasCookies(dir), true);
    await s1.browser.close();

    const s2 = await browser.openSession({}, { runtimeDir: dir });
    assert.strictEqual(s2.injected, 1);
    assert.deepStrictEqual(state.added, [cookie]);
    assert.strictEqual(await s2.saveCookies(dir), 1);
    await s2.browser.close();
    assert.strictEqual(state.closed, 2);
  });

  const browserReal = require(browserPath);
  assert.strictEqual(browserReal.COOKIE_FILE, path.join(RUNTIME_DIR, 'cookies.json'));
  assert.strictEqual(browserReal.PROFILE, path.join(RUNTIME_DIR, 'profile'));
  assert.strictEqual(browserReal.DATA, RUNTIME_DIR);
});

test('loginAndSave writes cookies/settings into runtimeDir, logout deletes them, ephemeral writes none', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-auth-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-auth-ephemeral-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  });

  let openOpts = null;
  let saveDir = null;
  let saveCalls = 0;
  let closeCalls = 0;
  let loginArgs = null;
  const fakeBrowser = {
    async openSession(cfg, opts) {
      openOpts = opts;
      return {
        injected: 0,
        context: {},
        browser: { version: () => 'fake-chrome', close: async () => { closeCalls++; } },
        async saveCookies(d) {
          saveCalls++;
          saveDir = d;
          fs.mkdirSync(d, { recursive: true });
          fs.writeFileSync(path.join(d, 'cookies.json'), '[]', 'utf8');
          return 2;
        },
      };
    },
  };
  const fakeLogin = {
    async ensureLoggedIn(ctx, cfg, log, opts) {
      loginArgs = { ctx, cfg, log, opts };
      return { uin: '1000000001', page: { fake: true } };
    },
  };
  const log = { info() {}, warn() {}, debug() {}, error() {} };

  await withMockedRequire({ [browserPath]: fakeBrowser, [loginPath]: fakeLogin, [authPath]: null }, async () => {
    const auth = require(authPath);
    const progress = [];
    let verifyCalls = 0;
    const r = await auth.loginAndSave({
      log, runtimeDir: dir, onProgress: (p) => progress.push(p),
      deps: { verifySession: async () => { verifyCalls++; return { valid: true, uin: '1000000001' }; } },
    });
    assert.strictEqual(openOpts.runtimeDir, dir);
    assert.strictEqual(openOpts.ephemeral, false);
    assert.strictEqual(openOpts.headless, false);
    assert.strictEqual(openOpts.ignoreCookies, true, '扫码登录必须使用干净上下文');
    assert.strictEqual(verifyCalls, 1);
    assert.strictEqual(saveCalls, 1);
    assert.strictEqual(saveDir, dir);
    assert.strictEqual(closeCalls, 1);
    assert.ok(loginArgs && loginArgs.log === log && loginArgs.opts.shouldStop === undefined);
    assert.ok(fs.existsSync(path.join(dir, 'cookies.json')));
    assert.ok(fs.existsSync(path.join(dir, 'settings.json')));
    assert.strictEqual(settings.load(dir).account.uin, '1000000001');
    assert.strictEqual(r.uin, '1000000001');
    assert.strictEqual(r.cookies, 2);
    assert.strictEqual(r.settings.account.uin, '1000000001');
    assert.strictEqual(r.verified, true);
    assert.ok(r.settings.account.verifiedAt);
    assert.deepStrictEqual(progress, [
      { pct: 10, msg: '等待扫码登录…' },
      { pct: 100, msg: '登录成功：QQ 1000000001' },
    ]);

    const next = auth.logout(dir);
    assert.strictEqual(fs.existsSync(path.join(dir, 'cookies.json')), false);
    assert.deepStrictEqual(next.account, { uin: null, loginAt: null, verifiedAt: null });
    assert.deepStrictEqual(settings.load(dir).account, { uin: null, loginAt: null, verifiedAt: null });

    saveCalls = 0;
    saveDir = null;
    closeCalls = 0;
    const r2 = await auth.loginAndSave({ log, runtimeDir: dir2, ephemeral: true });
    assert.strictEqual(openOpts.runtimeDir, dir2);
    assert.strictEqual(openOpts.ephemeral, true);
    assert.strictEqual(saveCalls, 0);
    assert.strictEqual(saveDir, null);
    assert.strictEqual(closeCalls, 1);
    assert.strictEqual(fs.existsSync(path.join(dir2, 'cookies.json')), false);
    assert.strictEqual(fs.existsSync(path.join(dir2, 'settings.json')), false);
    assert.strictEqual(r2.cookies, 0);
    assert.strictEqual(r2.settings, null);
  });
});
