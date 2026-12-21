'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { collectFeed } = require('../../src/collect/feed');
const { parseFeedNodes } = require('../../src/collect/feed-parse');

const cfg = { timing: { scrollRoundPause: 0, scrollStep: 1, scrollMaxRounds: 1, maxScrollRounds: 1, navTimeout: 1000 }, slow: 1 };
const log = { info() {}, warn() {}, debug() {}, error() {} };

function page(tids) {
  const lis = tids.map((t) => `<li class="feed" data-tid="${t}"><div class="content">${t}</div><a class="goDetail" title="2026-11-03"></a></li>`).join('');
  return parseFeedNodes(`<ol id="msgList">${lis}</ol>`);
}

test('collectFeed 达到 maxPages 时 incomplete 并报 declaredGap', async () => {
  const res = await collectFeed(null, cfg, log, {
    maxPages: 1,
    __testPages: [{ items: page(['1']), info: { current: '1', hasNext: true, total: 3 } }],
  });
  assert.equal(res.stopReason, 'max_pages');
  assert.equal(res.complete, false);
  assert.equal(res.declaredTotal, 3);
  assert.equal(res.declaredGap, 2);
  assert.ok(res.issues.some((i) => i.kind === 'max_pages'));
  assert.ok(res.issues.some((i) => i.kind === 'feed_declared_gap' && i.gap === 2));
});

test('collectFeed 自然到底为 complete 且无 gap', async () => {
  const res = await collectFeed(null, cfg, log, {
    maxPages: 3,
    __testPages: [{ items: page(['2']), info: { current: '1', hasNext: false, total: null } }],
  });
  assert.equal(res.stopReason, 'end');
  assert.equal(res.complete, true);
  assert.equal(res.declaredTotal, null);
  assert.equal(res.declaredGap, 0);
  assert.deepEqual(res.issues, []);
});

test('collectFeed 连续两页无新增判 no_progress', async () => {
  const same = page(['3']);
  const res = await collectFeed(null, cfg, log, {
    maxPages: 10,
    __testPages: [
      { items: same, info: { current: '1', hasNext: true, total: null } },
      { items: same, info: { current: '2', hasNext: true, total: null } },
    ],
  });
  assert.equal(res.stopReason, 'no_progress');
  assert.equal(res.complete, false);
  assert.equal(res.items.length, 1);
  assert.ok(res.issues.some((i) => i.kind === 'page_stalled'));
});

test('collectFeed 跨页去重', async () => {
  const res = await collectFeed(null, cfg, log, {
    maxPages: 5,
    __testPages: [
      { items: page(['a', 'b']), info: { current: '1', hasNext: true, total: null } },
      { items: page(['b', 'c']), info: { current: '2', hasNext: false, total: null } },
    ],
  });
  assert.deepEqual(res.items.map((x) => x.feedId), ['a', 'b', 'c']);
  assert.equal(res.pages, 2);
  assert.equal(res.stopReason, 'end');
});

test('collectFeed onPage 返回 false 时按 limit 停止', async () => {
  const res = await collectFeed(null, cfg, log, {
    maxPages: 10,
    __testPages: [
      { items: page(['a']), info: { current: '1', hasNext: true, total: 10 } },
      { items: page(['b']), info: { current: '2', hasNext: true, total: 10 } },
    ],
    onPage: async (batch, frame, pageNo) => pageNo < 2,
  });
  assert.equal(res.stopReason, 'limit');
  assert.equal(res.items.length, 2);
});

test('collectFeed onPage 抛取消时 stopReason 为 cancelled', async () => {
  const res = await collectFeed(null, cfg, log, {
    maxPages: 10,
    __testPages: [{ items: page(['a']), info: { current: '1', hasNext: true, total: 10 } }],
    onPage: async () => { throw Object.assign(new Error('x'), { code: 'cancelled' }); },
  });
  assert.equal(res.stopReason, 'cancelled');
  assert.equal(res.complete, false);
});

test('collectFeed onPage 抛 WAF 时 stopReason 为 blocked 且带 blocking issue', async () => {
  const res = await collectFeed(null, cfg, log, {
    maxPages: 10,
    __testPages: [{ items: page(['a']), info: { current: '1', hasNext: true, total: 10 } }],
    onPage: async () => { throw Object.assign(new Error('waf'), { code: 'blocked' }); },
  });
  assert.equal(res.stopReason, 'blocked');
  assert.ok(res.issues.some((i) => i.kind === 'waf_block' && i.severity === 'blocking'));
});

test('collectFeed shouldStop 立即取消', async () => {
  const res = await collectFeed(null, cfg, log, {
    maxPages: 10,
    shouldStop: () => true,
    __testPages: [{ items: page(['a']), info: { current: '1', hasNext: true, total: 10 } }],
  });
  assert.equal(res.stopReason, 'cancelled');
  assert.equal(res.items.length, 0);
});

test('collectFeed 不注入时列表 0 命中抛 PAGE_STRUCTURE', async () => {
  const { SEL } = require('../../src/probe/frames');
  const frag = SEL.frames.mood;
  const frame = {
    url: () => 'https://user.qzone.qq.com/1/mood' + frag,
    evaluate: async () => ({}),
    content: async () => '',
  };
  const fakePage = { frames: () => [frame], waitForTimeout: async () => {} };
  await assert.rejects(
    () => collectFeed(fakePage, cfg, log, { maxPages: 1 }),
    (e) => e.code === 'PAGE_STRUCTURE' && e.exitCode === 20,
  );
});

test('collectFeed declaredTotal 取首页声明值，翻页后页面不再显示也不丢', async () => {
  const res = await collectFeed(null, cfg, log, {
    maxPages: 10,
    __testPages: [
      { items: page(['a']), info: { current: '1', hasNext: true, total: 5 } },
      { items: page(['b']), info: { current: '2', hasNext: false, total: null } },
    ],
  });
  assert.equal(res.declaredTotal, 5);
  assert.equal(res.declaredGap, 3);
  assert.ok(res.issues.some((i) => i.kind === 'feed_declared_gap' && i.gap === 3));
});

test('collectFeed opts.limit 达到条目上限即停并标 limit', async () => {
  const res = await collectFeed(null, cfg, log, {
    maxPages: 10,
    limit: 2,
    __testPages: [
      { items: page(['a', 'b']), info: { current: '1', hasNext: true, total: 9 } },
      { items: page(['c']), info: { current: '2', hasNext: true, total: 9 } },
    ],
  });
  assert.equal(res.stopReason, 'limit');
  assert.equal(res.items.length, 2);
});
