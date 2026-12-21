'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMeta } = require('../../src/capture/meta');

const ITEM = {
  feedId: 'f1', uin: '1', text: 'hi',
  postedTime: { at: '2026-11-03', raw: '2026年11月3日', precision: 'day', source: 'absolute', origin: 'feed-list', assumed: false, referenceAt: null },
  postedAtRaw: '2026年11月3日',
  imageUrls: [], feedVideos: [], counts: { like: 1, comment: 2 },
};

test('buildMeta v2 保留旧字段并补完整性/时间/issues/files', () => {
  const meta = buildMeta(ITEM, {
    uin: '1', dir: '/tmp/f1',
    files: { card: '/tmp/f1/card.png', detail: null },
    detail: { ok: false, kind: 'selector_timeout', error: 'boom' },
    comments: [], imageFiles: [], ua: 'UA', viewport: '1x1', chrome: '1',
  });
  assert.equal(meta.schemaVersion, 2);
  assert.equal(meta.postedTime.precision, 'day');
  assert.equal(meta.postedTime.origin, 'feed-list');
  assert.equal(meta.completeness, 'partial');
  assert.equal(meta.status, 'captured');
  assert.ok(Array.isArray(meta.issues));
  assert.ok(meta.issues.some((i) => i.kind === 'selector_timeout' || i.kind === 'detail_failed'));
  assert.equal(meta.files[0].rel, 'card.png');
  assert.equal(meta.files[0].kind, 'image');
  assert.equal(meta.flags.detailFallback, true);
});

test('buildMeta v2 详情成功即 complete 且时间源为 detail', () => {
  const meta = buildMeta(ITEM, {
    uin: '1', dir: '/tmp/f1',
    files: { card: '/tmp/f1/card.png', detail: '/tmp/f1/detail.png' },
    detail: {
      ok: true, mismatch: false, commentsState: 'complete',
      parsed: { text: '详情正文', postedAt: '2026-11-03', postedAtRaw: '2026年11月3日', counts: { like: 5 } },
      issues: [],
    },
    comments: [{ id: 'cm_1', text: 'x', time: { at: '2026-11-03' } }],
    imageFiles: [], ua: 'UA', viewport: '1x1', chrome: '1',
  });
  assert.equal(meta.completeness, 'complete');
  assert.equal(meta.postedAtSource, 'detail');
  assert.equal(meta.text, '详情正文');
  assert.equal(meta.counts.like, 5);
  assert.equal(meta.files.length, 2);
  assert.equal(meta.flags.detailFallback, false);
  assert.equal(meta.comments.length, 1);
});

test('buildMeta v2 视频与图片映射：URL 脱敏、相对路径不进目录外', () => {
  const meta = buildMeta({
    ...ITEM,
    imageUrls: ['https://photo.store.qq.com/a.jpg?id=7'],
    feedVideos: [{ videoKey: 'vid_1', sourceUrl: 'https://video.qq.com/x.mp4?sk=SECRET', posterUrl: 'https://photo.store.qq.com/p.jpg' }],
  }, {
    uin: '1', dir: '/tmp/f1',
    files: { card: '/tmp/f1/card.png', detail: null },
    detail: { ok: false, kind: 'detail_unavailable' },
    comments: [], imageFiles: ['/tmp/f1/imgs/01.jpg'], ua: 'UA', viewport: '1x1', chrome: '1',
  });
  assert.ok(!JSON.stringify(meta).includes('sk=SECRET'));
  assert.equal(meta.feedVideos[0].videoKey, 'vid_1');
  assert.equal(meta.images[0].file, 'imgs/01.jpg');
  assert.equal(meta.video.videoKey, 'vid_1');
  assert.ok(meta.files.some((f) => f.rel === 'imgs/01.jpg'));
});

test('buildMeta v2 目录外文件不产生相对路径', () => {
  const meta = buildMeta({ ...ITEM, imageUrls: ['https://photo.store.qq.com/a.jpg'] }, {
    uin: '1', dir: '/tmp/f1',
    files: { card: '/tmp/other/card.png', detail: null },
    detail: { ok: false }, comments: [], imageFiles: ['/tmp/elsewhere/01.jpg'],
    ua: 'UA', viewport: '1x1', chrome: '1',
  });
  assert.equal(meta.artifacts.card, null);
  assert.equal(meta.images.length, 1);
  assert.equal(meta.images[0].file, null);
  assert.equal(meta.files.length, 0);
});

test('buildMeta v2 评论时间未知只是 warning：保留告警但 completeness 仍 complete', () => {
  const meta = buildMeta(ITEM, {
    uin: '1', dir: '/tmp/f1',
    files: { card: '/tmp/f1/card.png', detail: '/tmp/f1/detail.png' },
    detail: {
      ok: true, parsed: { text: 'x' }, commentsState: 'partial',
      issues: [{ stage: 'detail', kind: 'comment_time_unknown', severity: 'warning', message: '评论时间未解析', attempts: 1, retryable: false }],
    },
    comments: [{ id: 'cm_1', text: 'y', time: { at: null } }],
    imageFiles: [], ua: 'UA', viewport: '1x1', chrome: '1',
  });
  assert.equal(meta.completeness, 'complete');
  assert.ok(meta.issues.some((i) => i.kind === 'comment_time_unknown' && i.severity === 'warning'));
  assert.equal(meta.commentsState, 'partial');
});

test('isDetailArchived 同时认 v2 completeness 与 v1 detailed，避免升级后重抓', () => {
  const { isDetailArchived, detailCompleteness } = require('../../src/capture/meta');
  assert.equal(isDetailArchived({ schemaVersion: 2, completeness: 'complete' }), true);
  assert.equal(isDetailArchived({ schemaVersion: 2, completeness: 'partial' }), false);
  assert.equal(isDetailArchived({ status: 'detailed' }), true);
  assert.equal(isDetailArchived({ status: 'captured' }), false);
  assert.equal(isDetailArchived(null), false);
  assert.equal(detailCompleteness({ ok: true, issues: [] }), 'complete');
  assert.equal(detailCompleteness({ ok: true, issues: [{ severity: 'warning' }] }), 'complete');
  assert.equal(detailCompleteness({ ok: true, issues: [{ severity: 'blocking' }] }), 'partial');
  assert.equal(detailCompleteness({ ok: false }), 'partial');
});
