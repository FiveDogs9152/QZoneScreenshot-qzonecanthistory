'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loginAndSave } = require('../../src/session/auth');
const settings = require('../../src/store/settings');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-auth-verify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const log = { info() {}, warn() {}, debug() {}, error() {} };
function deps(verify) {
  const state = { opts: null };
  return {
    state,
    deps: {
      openSession: async (cfg, opts) => {
        state.opts = opts;
        return {
          context: {}, browser: { close: async () => {} },
          saveCookies: async (dir) => { fs.writeFileSync(path.join(dir, 'cookies.json'), '[]'); return 2; },
        };
      },
      ensureLoggedIn: async () => ({ uin: '1000000001' }),
      verifySession: verify,
    },
  };
}

test('loginAndSave uses clean context, verifies and records verifiedAt', async (t) => {
  const dir = tmpDir(t);
  const d = deps(async () => ({ valid: true, uin: '1000000001' }));
  const r = await loginAndSave({ log, runtimeDir: dir, deps: d.deps });
  assert.equal(d.state.opts.ignoreCookies, true);
  assert.equal(r.verified, true);
  assert.ok(r.settings.account.verifiedAt);
  assert.ok(fs.existsSync(path.join(dir, 'cookies.json')));
});

test('loginAndSave rejects verified-invalid session, removes cookies and saves no account', async (t) => {
  const dir = tmpDir(t);
  const d = deps(async () => ({ valid: false, reason: 'invalid_session' }));
  await assert.rejects(
    () => loginAndSave({ log, runtimeDir: dir, deps: d.deps }),
    (e) => e.code === 'LOGIN_REQUIRED' && e.exitCode === 11,
  );
  assert.equal(fs.existsSync(path.join(dir, 'cookies.json')), false);
  assert.equal(settings.load(dir).account.uin, null);
});

test('loginAndSave preserves session when verification is temporarily unavailable', async (t) => {
  const dir = tmpDir(t);
  const d = deps(async () => ({ valid: null, reason: 'network' }));
  const r = await loginAndSave({ log, runtimeDir: dir, deps: d.deps });
  assert.equal(r.verified, false);
  assert.ok(r.warning.includes('暂时无法联网校验'));
  assert.ok(fs.existsSync(path.join(dir, 'cookies.json')));
  assert.equal(r.settings.account.uin, '1000000001');
  assert.equal(r.settings.account.verifiedAt, null);
});
