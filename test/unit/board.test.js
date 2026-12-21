'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBoard } = require('../../src/collect/board');

const HTML = '<div class="username"><a uin="123">张三</a></div>'
  + '<p class="tit"><span class="c_tx3 floor">第2楼</span><span class="c_tx3 mode_post">2026-11-3</span></p>'
  + '<div id="commentContentDiv_55" class="cont"><td>你好 &amp; 再见</td></div>';

test('parseBoard emits TimeValue day precision and unknown issue', () => {
  const rows = parseBoard(HTML, { referenceNow: '2026-11-06T09:00:00+08:00' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].commentId, '55');
  assert.equal(rows[0].author, '张三');
  assert.equal(rows[0].authorUin, '123');
  assert.equal(rows[0].floor, 2);
  assert.equal(rows[0].text, '你好 & 再见');
  assert.equal(rows[0].time.precision, 'day');
  assert.equal(rows[0].postedAt, '2026-11-03');
  assert.equal(rows[0].time.raw, '2026-11-3');
  assert.deepEqual(rows[0].issues, []);

  const bad = parseBoard(HTML.replace('2026-11-3', '某日'), { referenceNow: '2026-11-06T09:00:00+08:00' });
  assert.equal(bad[0].time.at, null);
  assert.equal(bad[0].postedAt, null);
  assert.ok(bad[0].issues.some((i) => i.kind === 'board_time_unknown'));
  assert.equal(bad[0].issues[0].severity, 'warning');
});

test('parseBoard skips template fragments and dedupes comment ids', () => {
  const tpl = '<div id="commentContentDiv_99" class="cont"><%=aItem%></div>';
  const rows = parseBoard(HTML + tpl + HTML);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].commentId, '55');
});
