'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { RUNTIME_DIR } = require('../config');

const DATA = RUNTIME_DIR;
const PROFILE = path.join(RUNTIME_DIR, 'profile');
const COOKIE_FILE = path.join(RUNTIME_DIR, 'cookies.json');

function resolveRuntimeDir(runtimeDir) {
  return runtimeDir || RUNTIME_DIR;
}

function cookieFileFor(runtimeDir) {
  return path.join(resolveRuntimeDir(runtimeDir), 'cookies.json');
}

async function openSession(cfg, opts = {}) {
  const runtimeDir = resolveRuntimeDir(opts.runtimeDir);
  const profileDir = path.join(runtimeDir, 'profile');
  const cookieFile = cookieFileFor(runtimeDir);
  fs.mkdirSync(profileDir, { recursive: true });
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: opts.headless === true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });

  let injected = 0;
  if (!opts.ephemeral && !opts.ignoreCookies && fs.existsSync(cookieFile)) {
    try {
      const cookies = JSON.parse(fs.readFileSync(cookieFile, 'utf8'));
      if (Array.isArray(cookies) && cookies.length) { await context.addCookies(cookies); injected = cookies.length; }
    } catch (_) { /* 坏文件忽略，走扫码 */ }
  }

  const saveCookies = async (targetRuntimeDir) => {
    const dir = targetRuntimeDir || runtimeDir;
    const file = cookieFileFor(dir);
    const cookies = await context.cookies();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cookies, null, 2), 'utf8');
    return cookies.length;
  };

  return { browser, context, saveCookies, injected };
}

module.exports = { openSession, DATA, PROFILE, COOKIE_FILE };
