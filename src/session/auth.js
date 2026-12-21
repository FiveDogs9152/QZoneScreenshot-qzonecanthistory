'use strict';
const fs = require('fs');
const path = require('path');
const { loadConfig, RUNTIME_DIR } = require('../config');
const { createLogger } = require('../util/log');
const { nowIso, dateStamp } = require('../util/time');
const { openSession } = require('./browser');
const { ensureLoggedIn } = require('./login');
const settings = require('../store/settings');
const api = require('../qzone/api');

function defaultLogger(runtimeDir) {
  const runId = `${dateStamp(nowIso())}-login-${String(Date.now()).slice(-6)}`;
  return createLogger(path.join(runtimeDir || RUNTIME_DIR, '运行日志'), runId);
}

async function loginAndSave({ log, onProgress, shouldStop, runtimeDir, ephemeral, deps = {} } = {}) {
  const dir = runtimeDir || RUNTIME_DIR;
  const logger = log || defaultLogger(dir);
  const cfg = loadConfig();
  const isEphemeral = Boolean(ephemeral);
  const openFn = typeof deps.openSession === 'function' ? deps.openSession : openSession;
  const loginFn = typeof deps.ensureLoggedIn === 'function' ? deps.ensureLoggedIn : ensureLoggedIn;
  const verifyFn = typeof deps.verifySession === 'function' ? deps.verifySession : api.verifySession;
  const settingsObj = deps.settings || settings;
  // 扫码/密码登录永远使用干净上下文：不注入可能已过期的旧 cookie，也不需要用户先手动退出。
  const session = await openFn(cfg, { headless: false, ephemeral: isEphemeral, runtimeDir: dir, ignoreCookies: true });
  try {
    if (onProgress) onProgress({ pct: 10, msg: '等待扫码登录…' });
    const { uin } = await loginFn(session.context, cfg, logger, { shouldStop });

    let cookies = 0;
    let next = null;
    let verified = null;
    if (!isEphemeral) {
      cookies = await session.saveCookies(dir);
      try {
        verified = await verifyFn({ runtimeDir: dir, uin, timeoutMs: 5000 });
      } catch (e) {
        verified = { valid: null, reason: 'network', error: e.message };
      }
      if (verified && verified.valid === false) {
        logger.warn('登录后校验失败', { reason: verified.reason || null, apiCode: verified.apiCode || null });
        try { fs.rmSync(path.join(dir, 'cookies.json'), { force: true }); } catch (_) { /* 清理失败不掩盖校验错误 */ }
        throw Object.assign(new Error('登录态校验失败，请重新扫码'), { code: 'LOGIN_REQUIRED', exitCode: 11 });
      }
      const patch = { account: { uin, loginAt: nowIso(), verifiedAt: verified && verified.valid === true ? nowIso() : null } };
      next = settingsObj.save(patch, dir);
    }
    const warning = verified && verified.valid === null ? '登录状态暂时无法联网校验' : null;
    if (onProgress) onProgress({ pct: 100, msg: warning ? `登录成功：QQ ${uin}（${warning}）` : `登录成功：QQ ${uin}` });
    return { uin, cookies, settings: next, verified: Boolean(verified && verified.valid === true), warning };
  } finally {
    await session.browser.close().catch(() => {});
  }
}

function logout(runtimeDir) {
  const dir = runtimeDir || RUNTIME_DIR;
  try {
    fs.rmSync(path.join(dir, 'cookies.json'), { force: true });
  } catch (_) { /* 删不掉 cookie 文件不阻塞退出登录 */ }
  return settings.save({ account: { uin: null, loginAt: null, verifiedAt: null } }, dir);
}

module.exports = { loginAndSave, logout };
