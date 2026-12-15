'use strict';
const { findFrame } = require('../probe/frames');
const { SEL } = require('../probe/frames');

function extractUin(url) {
  const m = /user\.qzone\.qq\.com\/(\d{5,12})/.exec(String(url || ''));
  return m ? m[1] : null;
}

function samePath(a, b) {
  try { return new URL(a).pathname === new URL(b).pathname; } catch (_) { return false; }
}

function cancelledError() {
  return Object.assign(new Error('已停止'), { code: 'CANCELLED' });
}

async function ensureLoggedIn(context, cfg, log, opts = {}) {
  const url = cfg.uin ? cfg.urls.feed.replace('{uin}', cfg.uin) : 'https://user.qzone.qq.com/';
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: cfg.timing.navTimeout * 2 }).catch(() => {});

  const timeoutMs = opts.timeoutMs || 240000;
  const deadline = Date.now() + timeoutMs;
  const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : null;
  let announced = false;
  const redirected = new Set();

  while (Date.now() < deadline) {
    if (shouldStop && shouldStop()) throw cancelledError();
    for (const p of context.pages()) {
      const uin = extractUin(p.url());
      if (!uin) continue;
      const feedUrl = cfg.urls.feed.replace('{uin}', uin);
      // 扫码后 QQ 空间通常先落在个人主页（/uin），不一定加载说说 iframe。
      // 此时主动跳到说说页，让采集页与 iframe 就绪；每页只跳一次。
      if (!samePath(p.url(), feedUrl) && !redirected.has(p)) {
        redirected.add(p);
        if (typeof p.goto === 'function') {
          await p.goto(feedUrl, { waitUntil: 'domcontentloaded', timeout: cfg.timing.navTimeout * 2 }).catch(() => {});
        }
      }
      const f = findFrame(p, 'mood');
      if (!f) continue;
      let n = 0;
      try {
        n = await f.evaluate((sel) => document.querySelectorAll(sel.item).length, SEL.feed);
      } catch (_) { continue; } // 登录页会自己跳转，evaluate 可能被打断
      if (n > 0) {
        if (log && log.info) log.info('已登录', { uin, items: n });
        return { page: p, uin };
      }
    }
    if (!announced) {
      if (log && log.warn) log.warn('未登录：请在弹出的 Chrome 窗口里扫码（登录后本进程会自动继续）');
      announced = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (shouldStop && shouldStop()) throw cancelledError();
  }
  throw Object.assign(new Error('登录超时'), { exitCode: 10 });
}

module.exports = { ensureLoggedIn, extractUin };
