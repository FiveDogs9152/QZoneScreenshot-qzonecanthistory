'use strict';
const { waitFrame } = require('../probe/frames');
const { SEL } = require('../probe/frames');
const { hitCounts } = require('../probe/selectors');
const { parseFeedNodes } = require('./feed-parse');
const { scrollToEnd } = require('./scroller');
const { pause } = require('./humanize');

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

async function readCurrentPage(frame, cfg, log) {
  await expandAll(frame, cfg, log);
  const scrolled = await scrollToEnd(frame, cfg, log);
  await expandAll(frame, cfg, log);
  const html = await frame.content();
  return { items: parseFeedNodes(html), scrolled };
}

async function clickNext(frame, cfg, log) {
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
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(500);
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
 * onPage 返回 false 即停止翻页。
 */
async function collectFeed(page, cfg, log, opts = {}) {
  const frame = await waitFrame(page, 'mood', cfg.timing.navTimeout);
  const counts = await hitCounts(frame);
  log.info('列表自检', counts);
  if (!counts.item) {
    const err = new Error('说说列表 0 命中（页面结构可能改版）');
    err.exitCode = 20;
    throw err;
  }

  const maxPages = Number(process.env.QZ_MAX_PAGES) || opts.maxPages || 60;
  const items = [];
  const seen = new Set();
  let pageNo = 0;
  let info = await pageInfo(frame);
  log.info('列表信息', info);
  if (opts.onInfo) opts.onInfo(info);

  for (;;) {
    pageNo++;
    const { items: batch, scrolled } = await readCurrentPage(frame, cfg, log);
    const fresh = [];
    for (const it of batch) {
      if (seen.has(it.feedId)) continue;
      seen.add(it.feedId);
      fresh.push(it);
      items.push(it);
    }
    log.info('页完成', { page: pageNo, cursor: info.current, fresh: fresh.length, collected: items.length, total: info.total, height: scrolled.finalHeight });

    if (opts.onPage) {
      const keepGoing = await opts.onPage(fresh, frame, pageNo);
      if (keepGoing === false) { log.info('按指令提前结束翻页', { page: pageNo }); break; }
    }
    if (pageNo >= maxPages) { log.warn('达到最大页数', { maxPages }); break; }
    if (!(await clickNext(frame, cfg, log))) break;
    info = await pageInfo(frame);
  }

  log.info('列表采集完成', { pages: pageNo, items: items.length, total: info.total });
  return { frame, items, counts, pages: pageNo, declaredTotal: info.total };
}

module.exports = { collectFeed, expandAll, pageInfo, readCurrentPage };
