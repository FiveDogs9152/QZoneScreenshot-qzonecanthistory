'use strict';
const { waitFrame } = require('../probe/frames');
const { SEL } = require('../probe/frames');
const { hitCounts } = require('../probe/selectors');
const { parseFeedNodes } = require('./feed-parse');
const { scrollToEnd } = require('./scroller');
const { pause } = require('./humanize');
const { makeIssue } = require('../core/status');
const { isCancelledCode } = require('../core/recovery');

async function expandAll(frame, cfg, log) {
  const n = await frame.evaluate((sel) => {
    let c = 0;
    document.querySelectorAll(sel.expand).forEach((a) => { try { a.click(); c++; } catch (_) {} });
    document.querySelectorAll(sel.content).forEach((p) => {
      if (p.dataset.qzExpanded) return;
      p.dataset.qzExpanded = '1';
      p.style.display = 'block';
      p.style.webkitLineClamp = 'unset';
    });
    return c;
  }, SEL.feed).catch(() => 0);
  if (n) log.debug('展开截断正文', { count: n });
  return n;
}

/** 当前页 + 分页器信息 */
async function pageInfo(frame) {
  return frame.evaluate(() => {
    const cur = document.querySelector('.mod_pagenav .current span');
    const next = document.querySelector('[id^="pager_next_"]');
    const txt = document.body.innerText || '';
    const m = /(\d+)\s*条说说/.exec(txt);
    return {
      current: cur ? cur.textContent.trim() : null,
      hasNext: Boolean(next),
      total: m ? Number(m[1]) : null,
    };
  }).catch(() => ({ current: null, hasNext: false, total: null }));
}

async function readCurrentPage(frame, cfg, log, opts = {}) {
  await expandAll(frame, cfg, log);
  const scrolled = await scrollToEnd(frame, cfg, log);
  await expandAll(frame, cfg, log);
  const html = await frame.content();
  return { items: parseFeedNodes(html, { referenceNow: opts.referenceNow }), scrolled };
}

async function clickNext(frame, cfg, log, opts = {}) {
  const shouldStop = opts.shouldStop || (() => false);
  const before = await frame.evaluate(() => {
    const c = document.querySelector('.mod_pagenav .current span');
    return c ? c.textContent.trim() : null;
  }).catch(() => null);
  const clicked = await frame.evaluate(() => {
    const n = document.querySelector('[id^="pager_next_"]');
    if (!n) return false;
    n.click();
    return true;
  }).catch(() => false);
  if (!clicked) return false;

  const page = frame.page();
  // 40 × 250ms = 10s 上限；每轮都响应取消，避免 Ctrl+C 后仍卡满 20 秒。
  for (let i = 0; i < 40; i++) {
    if (shouldStop()) throw Object.assign(new Error('已取消'), { code: 'cancelled' });
    await page.waitForTimeout(250);
    const cur = await frame.evaluate(() => {
      const c = document.querySelector('.mod_pagenav .current span');
      return c ? c.textContent.trim() : null;
    }).catch(() => null);
    if (cur && cur !== before) {
      await pause(cfg.timing.scrollRoundPause, cfg.slow);
      return true;
    }
  }
  if (log) log.warn('翻页超时', { before });
  return false;
}

/**
 * QQ 空间说说是「20 条/页 + 分页器」，滚动不会加载更多。
 * 因此必须逐页翻：解析当前页 → onPage(本页条目, frame, 页码) → 点下一页。
 * onPage 返回 false 即停止翻页（stopReason 取 opts.onPageStopReason，默认 'limit'）。
 *
 * 返回值里 complete 只在「自然到底」时为 true；其余停法都带 stopReason 与 issues，
 * 供上层把 section completeness 降级成 partial，而不是把「翻了 3 页就断」当成采完。
 */
async function collectFeed(page, cfg, log, opts = {}) {
  const shouldStop = opts.shouldStop || (() => false);
  const issues = [];
  const addIssue = (kind, severity, message, extra = {}) =>
    issues.push(makeIssue({ stage: 'feed', kind, severity, message, retryable: false, ...extra }));

  // 单测注入入口：__testPages 提供每页条目与分页器信息，完全不碰浏览器。
  const injected = Array.isArray(opts.__testPages) ? opts.__testPages : null;
  const frame = injected ? null : await waitFrame(page, 'mood', cfg.timing.navTimeout);
  let counts = null;
  if (!injected) {
    counts = await hitCounts(frame);
    log.info('列表自检', counts);
    if (!counts.item) {
      const err = new Error('说说列表 0 命中（页面结构可能改版）');
      err.code = 'PAGE_STRUCTURE';
      err.exitCode = 20;
      throw err;
    }
  }

  const maxPages = Number(process.env.QZ_MAX_PAGES) || opts.maxPages || 60;
  const items = [];
  const seen = new Set();
  let pageNo = 0;
  const emptyInfo = { current: null, hasNext: false, total: null };
  let info = injected ? ((injected[0] && injected[0].info) || emptyInfo) : await pageInfo(frame);
  log.info('列表信息', info);
  if (opts.onInfo) opts.onInfo(info);

  let stopReason = 'end';
  let consecutiveEmpty = 0;
  // 只在首页 DOM 里出现「N 条说说」，后续页取不到；记住首个非空值，否则差额会丢。
  // 必须显式判 null：Number(null) === 0 会把「页面未声明」误读成「声明 0 条」。
  const asTotal = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  let declaredSeen = asTotal(info && info.total);

  for (;;) {
    if (shouldStop()) { stopReason = 'cancelled'; break; }
    pageNo++;

    let batch;
    let scrolled = { finalHeight: null };
    if (injected) {
      const slot = injected[pageNo - 1];
      if (!slot) { stopReason = 'end'; pageNo--; break; }
      batch = slot.items || [];
      info = slot.info || info;
    } else {
      const read = await readCurrentPage(frame, cfg, log, opts);
      batch = read.items;
      scrolled = read.scrolled;
      info = await pageInfo(frame).catch(() => info);
    }
    if (declaredSeen == null) declaredSeen = asTotal(info && info.total);

    const fresh = [];
    for (const it of batch) {
      if (seen.has(it.feedId)) continue;
      seen.add(it.feedId);
      fresh.push(it);
      items.push(it);
    }

    // 翻页「成功」但内容没变 = 分页器假点击，靠连续两页无新增判定停摆。
    // 用 fresh 而非「整页签名相同」判：整页重复与整页为空都要算停摆。
    consecutiveEmpty = fresh.length === 0 ? consecutiveEmpty + 1 : 0;

    log.info('页完成', {
      page: pageNo, cursor: info.current, fresh: fresh.length,
      collected: items.length, total: info.total, height: scrolled.finalHeight,
    });

    if (opts.onPage) {
      let keepGoing;
      try {
        keepGoing = await opts.onPage(fresh, frame, pageNo, info);
      } catch (e) {
        if (isCancelledCode(e && e.code)) { stopReason = 'cancelled'; break; }
        if (e && e.code === 'blocked') {
          stopReason = 'blocked';
          addIssue('waf_block', 'blocking', '采集被阻断', { code: 'blocked' });
          break;
        }
        if (e && e.access === 'login_required') {
          stopReason = 'login_required';
          addIssue('login_required', 'blocking', '登录失效');
          break;
        }
        if (e && e.code === 'PAGE_STRUCTURE') {
          stopReason = 'structure';
          addIssue('page_structure', 'blocking', String(e.message || '页面结构变化'));
          break;
        }
        stopReason = 'error';
        addIssue('unknown', 'blocking', String((e && e.message) || e));
        break;
      }
      if (keepGoing === false) {
        stopReason = opts.onPageStopReason || 'limit';
        break;
      }
    }

    // 整页重复（翻页后内容一字未变）与连续两页全空都算没有新条目。
    if (batch.length > 0 && fresh.length === 0) {
      stopReason = 'no_progress';
      addIssue('page_stalled', 'warning', '翻页后整页无新条目');
      break;
    }
    if (consecutiveEmpty >= 2) {
      stopReason = 'no_progress';
      addIssue('page_stalled', 'warning', '连续两页无新条目');
      break;
    }
    if (opts.limit && items.length >= opts.limit) { stopReason = 'limit'; break; }
    if (!info.hasNext) { stopReason = 'end'; break; }
    if (pageNo >= maxPages) {
      stopReason = 'max_pages';
      addIssue('max_pages', 'warning', '达到最大页数');
      break;
    }

    let nextOk = false;
    try {
      if (injected) nextOk = Boolean(injected[pageNo]);
      else if (opts.governor) nextOk = await opts.governor.run('feed.next', () => clickNext(frame, cfg, log, opts));
      else nextOk = await clickNext(frame, cfg, log, opts);
    } catch (e) {
      if (isCancelledCode(e && e.code)) { stopReason = 'cancelled'; break; }
      if (e && e.code === 'blocked') {
        stopReason = 'blocked';
        addIssue('waf_block', 'blocking', '翻页被阻断', { code: 'blocked' });
        break;
      }
      stopReason = 'error';
      addIssue('unknown', 'blocking', String((e && e.message) || e));
      break;
    }
    if (!nextOk) {
      stopReason = 'page_stalled';
      addIssue('page_stalled', 'warning', '翻页入口点击后未切换');
      break;
    }
  }

  const declaredTotal = declaredSeen;
  const declaredGap = declaredTotal != null && items.length < declaredTotal ? declaredTotal - items.length : 0;
  if (declaredGap > 0) {
    addIssue('feed_declared_gap', 'warning', `页面声明 ${declaredTotal} 条，采集到 ${items.length} 条`, { gap: declaredGap });
  }
  const complete = stopReason === 'end';
  log.info('列表采集完成', { pages: pageNo, items: items.length, total: declaredTotal, stopReason, declaredGap });
  return { frame, items, counts, pages: pageNo, declaredTotal, complete, stopReason, declaredGap, issues };
}

module.exports = { collectFeed, expandAll, pageInfo, readCurrentPage };
