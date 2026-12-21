'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseOne, parseFeedNodes } = require('../../src/collect/feed-parse');

const FEED = fs.readFileSync(path.join(__dirname, '../fixtures/feed/feed-page-2026.html'), 'utf8');

test('parseOne 返回 TimeValue、feedVideos 与脱敏后的 imageUrls', () => {
  const item = parseOne(FEED, { referenceNow: '2026-11-06T09:00:00+08:00' });
  assert.equal(item.feedId, 'F1ABC');
  assert.equal(item.postedTime.precision, 'day');
  assert.equal(item.postedTime.at, '2026-11-03');
  assert.equal(item.postedTime.origin, 'feed-list');
  assert.equal(item.postedAt, '2026-11-03');
  assert.equal(item.postedAtSource, 'feed-list');
  assert.ok(item.feedVideos.length >= 1);
  assert.ok(item.feedVideos.every((v) => v.videoKey && v.sourceUrl));
  assert.ok(item.imageUrls.every((u) => !u.includes('sk=')));
  assert.ok(item.imageSources.every((u) => typeof u === 'string'));
  // 展示用已脱敏，下载用保留签名
  assert.ok(item.imageSources.some((u) => u.includes('sk=')));
});

test('parseOne 视频保留签名源地址但视频键稳定', () => {
  const html = '<li class="feed" data-tid="tid1" data-uin="1"><div class="content">hi</div><a class="goDetail" title="2026年11月3日"></a><div class="video"><a href="https://video.qq.com/x.mp4?sk=SECRET" data-vid="VID123"><img src="https://photo.store.qq.com/p.jpg?sk=SECRET"></a></div></li>';
  const item = parseOne(html, { referenceNow: '2026-11-06T09:00:00+08:00' });
  assert.equal(item.feedVideos.length, 1);
  assert.equal(item.feedVideos[0].videoKey, 'VID123');
  assert.equal(item.feedVideos[0].sourceUrl, 'https://video.qq.com/x.mp4?sk=SECRET');
  assert.equal(item.feedVideos[0].posterUrl, 'https://photo.store.qq.com/p.jpg?sk=SECRET');
});

test('parseOne 对无 data-vid 的视频派生稳定键，且重复 URL 只留一条', () => {
  const html = '<li class="feed" data-tid="tid2"><div class="content">x</div><a href="https://video.qq.com/a.mp4">1</a><a href="https://video.qq.com/a.mp4">2</a></li>';
  const a = parseOne(html, {});
  const b = parseOne(html, {});
  assert.equal(a.feedVideos.length, 1);
  assert.match(a.feedVideos[0].videoKey, /^url_[0-9a-f]{16}$/);
  assert.equal(a.feedVideos[0].videoKey, b.feedVideos[0].videoKey);
});

test('parseOne 不把普通外链当视频', () => {
  const html = '<li class="feed" data-tid="tid3"><div class="content">x</div><a href="https://example.com/page.html">link</a></li>';
  assert.deepEqual(parseOne(html, {}).feedVideos, []);
});

test('parseOne 对无法解析的时间给出 unknown 而非猜测', () => {
  const html = '<li class="feed" data-tid="tid4"><div class="content">x</div><a class="goDetail" title="某个时间"></a></li>';
  const item = parseOne(html, { referenceNow: '2026-11-06T09:00:00+08:00' });
  assert.equal(item.postedAt, null);
  assert.equal(item.postedTime.precision, 'unknown');
  assert.equal(item.postedAtSource, null);
});

test('parseOne 相对时间按 referenceNow 解析', () => {
  const html = '<li class="feed" data-tid="tid5"><div class="content">x</div><a class="goDetail" title="3小时前"></a></li>';
  const item = parseOne(html, { referenceNow: '2026-11-06T09:00:00+08:00' });
  assert.equal(item.postedTime.at, '2026-11-06T06:00:00+08:00');
  assert.equal(item.postedTime.precision, 'minute');
  assert.equal(item.postedTime.source, 'relative');
  assert.equal(item.postedTime.assumed, false);
});

test('parseFeedNodes 透传 opts 到每个条目', () => {
  const html = '<ol id="msgList">' + FEED + '<li class="feed" data-tid="F2"><div class="content">b</div><a class="goDetail" title="2026年11月2日"></a></li></ol>';
  const items = parseFeedNodes(html, { referenceNow: '2026-11-06T09:00:00+08:00' });
  assert.equal(items.length, 2);
  assert.equal(items[0].postedAtSource, 'feed-list');
  assert.equal(items[1].postedAt, '2026-11-02');
});
