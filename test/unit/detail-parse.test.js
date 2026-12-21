'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseComments, assessDetailPage } = require('../../src/capture/detail');

const COMMENT_HTML = fs.readFileSync(path.join(__dirname, '../fixtures/detail/comments-2025.html'), 'utf8');

test('parseComments 产出稳定 id、相对/绝对时间与缺时间告警', () => {
  const a = parseComments(COMMENT_HTML, { feedId: 'f1', referenceNow: '2026-11-06T06:25:47+08:00' });
  const b = parseComments(COMMENT_HTML, { feedId: 'f1', referenceNow: '2026-11-06T06:25:47+08:00' });
  assert.equal(a.length, b.length);
  assert.deepEqual(a.map((c) => c.id), b.map((c) => c.id));
  assert.equal(a[0].time.at, '2026-11-03');
  assert.equal(a[0].time.precision, 'day');
  assert.ok(a.some((c) => c.time.at === '2026-11-05T12:45:00+08:00'));
  assert.ok(a.some((c) => c.time.at === null && c.issues.length > 0));
});

test('parseComments 过滤噪声文本且无 comments_item 时返回空数组', () => {
  const a = parseComments(COMMENT_HTML, { feedId: 'f1' });
  assert.ok(!a.some((c) => c.text === '回复'));
  assert.deepEqual(parseComments('<div>nothing</div>'), []);
});

test('parseComments 时间未知的评论带 comment_time_unknown 告警', () => {
  const a = parseComments(COMMENT_HTML, { feedId: 'f1' });
  const unknown = a.find((c) => c.at === null);
  assert.ok(unknown);
  assert.ok(unknown.issues.some((i) => i.kind === 'comment_time_unknown' && i.severity === 'warning'));
  assert.equal(unknown.issues[0].stage, 'detail');
});

test('assessDetailPage 按 URL/状态分类访问阻断', () => {
  assert.equal(assessDetailPage({ url: 'https://user.qzone.qq.com/1/mood/x', status: 0 }).ok, true);
  const login = assessDetailPage({ url: 'https://user.qzone.qq.com/1/mood/x', status: 200, bodyText: '扫码登录' });
  assert.equal(login.ok, false);
  assert.equal(login.kind, 'login_required');
  assert.equal(login.code, 'LOGIN_REQUIRED');
  const waf = assessDetailPage({ url: 'https://user.qzone.qq.com/1/mood/x', status: 501 });
  assert.equal(waf.ok, false);
  assert.equal(waf.kind, 'waf_block');
  const blank = assessDetailPage({ url: 'about:blank', status: 0 });
  assert.equal(blank.ok, false);
  assert.equal(blank.kind, 'blank_page');
});
