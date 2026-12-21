'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stripTags } = require('../../src/collect/feed-parse');
const { normalizeComment, normalizeExportMeta } = require('../../src/export/normalize');

test('stripTags preserves line breaks instead of gluing lines with spaces', () => {
  assert.equal(stripTags('第一行<br>第二行<br/>第三行'), '第一行\n第二行\n第三行');
  assert.equal(stripTags('<div>甲</div><div>乙&nbsp;丙</div>'), '甲\n乙 丙');
  assert.equal(stripTags('  空格\t\t保留  \n\n\n\n多行  '), '空格 保留\n\n多行');
});

test('normalizeComment restores day precision for legacy midnight timestamps', () => {
  const c = normalizeComment({ author: 'A', text: '旧评论', atRaw: '2026-12-12', at: '2026-12-12T00:00:00+08:00' });
  assert.equal(c.time.precision, 'day');
  assert.equal(c.time.at, '2026-12-12');
  assert.equal(c.atRaw, '2026-12-12');
});

test('normalizeComment keeps real midnight comments and recursive replies', () => {
  const realMidnight = normalizeComment({ atRaw: '2026-12-12 00:00:00', at: '2026-12-12T00:00:00+08:00' });
  assert.notEqual(realMidnight.time.precision, 'day');
  const c = normalizeComment({
    author: 'A', text: '父', atRaw: '2026-12-12',
    replies: [{ author: 'B', text: '子', atRaw: '2026-12-13', time: { at: '2026-12-13T00:00:00+08:00', precision: 'day' } }],
  });
  assert.equal(c.replies.length, 1);
  assert.equal(c.replies[0].text, '子');
  assert.equal(c.replies[0].time.precision, 'day');
  assert.equal(c.replies[0].time.at, '2026-12-13');
});

test('normalizeExportMeta restores day precision for legacy feed timestamps', () => {
  const out = normalizeExportMeta('feed', { postedAt: '2026-12-12T00:00:00+08:00', postedAtRaw: '2026-12-12' });
  assert.equal(out.legacy, true);
  assert.equal(out.time.precision, 'day');
  assert.equal(out.time.at, '2026-12-12');
});
