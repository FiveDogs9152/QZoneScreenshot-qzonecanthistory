'use strict';
const fs = require('fs');
const path = require('path');
const { loadConfig, RUNTIME_DIR } = require('../config');
const { createLogger } = require('../util/log');
const { nowIso, dateStamp } = require('../util/time');
const { openSession } = require('./browser');
const { ensureLoggedIn } = require('./login');
const settings = require('../store/settings');

function defaultLogger(runtimeDir) {
  const runId = `${dateStamp(nowIso())}-login-${String(Date.now()).slice(-6)}`;
  return createLogger(path.join(runtimeDir || RUNTIME_DIR, '运行日志'), runId);
}

async function loginAndSave({ log, onProgress, shouldStop, runtimeDir, ephemeral } = {}) {
  const dir = runtimeDir || RUNTIME_DIR;
  const logger = log || defaultLogger(dir);
  const cfg = loadConfig();
  const isEphemeral = Boolean(ephemeral);
  const session = await openSession(cfg, { headless: false, ephemeral: isEphemeral, runtimeDir: dir });
  try {
    if (onProgress) onProgress({ pct: 10, msg: '等待扫码登录…' });
    const { uin } = await ensureLoggedIn(session.context, cfg, logger, { shouldStop });

    let cookies = 0;
    let next = null;
    if (!isEphemeral) {
      cookies = await session.saveCookies(dir);
      const patch = { account: { uin, loginAt: nowIso() } };
      next = runtimeDir === undefined ? settings.save(patch) : settings.save(patch, dir);
    }
    if (onProgress) onProgress({ pct: 100, msg: `登录成功：QQ ${uin}` });
    return { uin, cookies, settings: next };
  } finally {
    await session.browser.close().catch(() => {});
  }
}

function logout(runtimeDir) {
  const dir = runtimeDir || RUNTIME_DIR;
  try {
    fs.rmSync(path.join(dir, 'cookies.json'), { force: true });
  } catch (_) { /* 删不掉 cookie 文件不阻塞退出登录 */ }
  return settings.save({ account: { uin: null, loginAt: null } }, dir);
}

module.exports = { loginAndSave, logout };
