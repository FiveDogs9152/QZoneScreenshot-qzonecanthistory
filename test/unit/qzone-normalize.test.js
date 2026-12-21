'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeContent, cleanMentions, apiComment, apiItem, apiDetail } = require('../../src/collect/qzone-normalize');

const T = Date.UTC(2026, 11, 16, 6, 49, 6) / 1000; // 2026-12-16 14:49:06 +08:00

test('normalizeContent preserves newlines and entities, removes mention syntax', () => {
  assert.equal(normalizeContent('第一行<br>第二行&nbsp;尾'), '第一行\n第二行 尾');
  assert.equal(normalizeContent('第一行\n\n\n\n第二行'), '第一行\n\n第二行');
  assert.equal(cleanMentions('@{uin:123,nick:小明}你好'), '你好');
});

test('apiItem maps exact second timestamp and media/counts', () => {
  const item = apiItem({
    tid: 'abc', content: '行1\n行2', created_time: T, source_name: 'Phone', uin: 10001,
    cmtnum: '4', fwdnum: 2,
    pic: [{ url1: 'https://example.test/1.jpg' }, { bigurl: 'https://example.test/2.jpg' }],
    video: [{ video_id: 'v1', url3: 'https://example.test/v.mp4', pic_url: 'https://example.test/p.jpg' }],
  });
  assert.equal(item.feedId, 'abc');
  assert.equal(item.postedTime.precision, 'second');
  assert.equal(item.postedAt, '2026-12-16T14:49:06+08:00');
  assert.equal(item.text, '行1\n行2');
  assert.equal(item.device, 'Phone');
  assert.equal(item.counts.comment, 4);
  assert.equal(item.counts.forward, 2);
  assert.equal(item.imageSources.length, 2);
  assert.equal(item.feedVideos[0].videoKey, 'v1');
  assert.equal(item.feedVideos[0].posterUrl, 'https://example.test/p.jpg');
});

test('apiComment keeps exact comment times, newlines and nested replies', () => {
  const c = apiComment({
    uin: 1, name: 'A', content: '第一行<br>第二行', create_time: T, createTime: '12月16日 14:49',
    list_3: [{ uin: 2, name: 'B', content: '回复', create_time: T + 60 }],
  });
  assert.equal(c.text, '第一行\n第二行');
  assert.equal(c.time.precision, 'second');
  assert.equal(c.at, '2026-12-16T14:49:06+08:00');
  assert.equal(c.atRaw, '12月16日 14:49');
  assert.equal(c.replies.length, 1);
  assert.equal(c.replies[0].text, '回复');
  assert.equal(c.replies[0].at, '2026-12-16T14:50:06+08:00');
  assert.deepEqual(c.issues, []);
});

test('apiComment flags missing time only when neither epoch nor text exists', () => {
  const c = apiComment({ uin: 1, content: 'x' });
  assert.equal(c.time.at, null);
  assert.ok(c.issues.some((i) => i.kind === 'comment_time_unknown'));
});

test('apiDetail returns parsed fields, comments and truncation warning', () => {
  const d = apiDetail({
    tid: 't', content: '正文', created_time: T, commentlist: [{ uin: 1, content: 'c', create_time: T }], has_more_con: 1,
  });
  assert.equal(d.ok, true);
  assert.equal(d.parsed.postedAt, '2026-12-16T14:49:06+08:00');
  assert.equal(d.parsed.postedAtSource, 'api');
  assert.equal(d.comments.length, 1);
  assert.equal(d.commentsState, 'complete');
  assert.ok(d.issues.some((i) => i.kind === 'detail_body_truncated'));
});

test('apiDetail marks comments partial when fewer than declared are returned', () => {
  const d = apiDetail({
    tid: 't', content: '正文', created_time: T, cmtnum: 3,
    commentlist: [{ uin: 1, content: 'c', create_time: T }],
  });
  assert.equal(d.commentsState, 'partial');
  assert.ok(d.issues.some((i) => i.kind === 'comments_truncated' && i.severity === 'blocking'));
});
