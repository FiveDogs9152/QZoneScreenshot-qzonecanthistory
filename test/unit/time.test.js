'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTimeValue, formatTimeValue, toEpoch, legacyTimeFields } = require('../../src/util/time');
const REF = '2026-11-06T06:25:47+08:00';

test('absolute date/time keeps precision and site offset', () => {
  const a = parseTimeValue('2026-11-3', { referenceNow: REF, origin: 'comment' });
  assert.equal(a.at, '2026-11-03');
  assert.equal(a.precision, 'day');
  assert.equal(a.source, 'absolute');
  assert.equal(a.assumed, false);
  const b = parseTimeValue('2026年11月3日 6:09', { referenceNow: REF, origin: 'list' });
  assert.equal(b.at, '2026-11-03T06:09:00+08:00');
  assert.equal(b.precision, 'minute');
  const c = parseTimeValue('2025/7/13 12:45:30', { referenceNow: REF, origin: 'detail' });
  assert.equal(c.at, '2025-07-13T12:45:30+08:00');
  assert.equal(c.precision, 'second');
});

test('relative times share page referenceNow and retain raw', () => {
  const cases = [
    ['今天 00:09', '2026-11-06T00:09:00+08:00', 'minute'],
    ['昨天 12:45', '2026-11-05T12:45:00+08:00', 'minute'],
    ['前天 12:45', '2026-11-04T12:45:00+08:00', 'minute'],
    ['刚刚', '2026-11-06T06:25:00+08:00', 'minute'],
    ['5分钟前', '2026-11-06T06:20:00+08:00', 'minute'],
    ['2小时前', '2026-11-06T04:25:00+08:00', 'minute'],
    ['3天前', '2026-11-03', 'day'],
  ];
  for (const [raw, at, precision] of cases) {
    const t = parseTimeValue(raw, { referenceNow: REF, origin: 'comment' });
    assert.equal(t.at, at, raw);
    assert.equal(t.precision, precision, raw);
    assert.equal(t.source, 'relative');
    assert.equal(t.raw, raw);
    assert.equal(t.referenceAt, REF);
  }
});

test('month-day infers year; future candidate rolls back one year; date-only stays day precision', () => {
  const ok = parseTimeValue('11月3日 6:09', { referenceNow: REF });
  assert.equal(ok.at, '2026-11-03T06:09:00+08:00');
  assert.equal(ok.assumed, true);
  const roll = parseTimeValue('12月31日', { referenceNow: REF });
  assert.equal(roll.at, '2025-12-31');
  assert.equal(roll.assumed, true);
});

test('standalone clock and unknown text yield at null without inventing dates', () => {
  for (const raw of ['12:45', '某天', '']) {
    const t = parseTimeValue(raw, { referenceNow: REF });
    assert.equal(t.at, null);
    assert.equal(t.precision, 'unknown');
    assert.equal(t.source, 'unknown');
  }
});

test('formatTimeValue uses date-only without 00:00, absolute display and unknown label', () => {
  assert.equal(formatTimeValue(parseTimeValue('2026-11-3', { referenceNow: REF })), '2026-11-03');
  const tv = parseTimeValue('2026-11-06T00:09:20+08:00', { referenceNow: REF });
  assert.equal(formatTimeValue(tv, { timeZone: 'Asia/Shanghai' }), '2026-11-06 00:09');
  assert.equal(formatTimeValue(tv, { seconds: true, timeZone: 'Asia/Shanghai' }), '2026-11-06 00:09:20');
  assert.equal(formatTimeValue(null), '时间未知');
});

test('toEpoch treats date-only as +08:00 midnight and epoch input preserves seconds', () => {
  assert.equal(toEpoch(parseTimeValue('2026-11-03')), Date.parse('2026-11-03T00:00:00+08:00'));
  const tv = parseTimeValue(1700000000, { origin: 'epoch' });
  assert.equal(tv.at, '2023-11-15T06:13:20+08:00');
  assert.equal(tv.precision, 'second');
  assert.equal(tv.source, 'epoch');
});

test('legacyTimeFields turns old date-only postedAt midnight into day precision', () => {
  const t = legacyTimeFields({ postedAt: '2026-11-03T00:00:00+08:00', postedAtRaw: '2026年11月3日' });
  assert.equal(t.at, '2026-11-03');
  assert.equal(t.precision, 'day');
  assert.equal(t.raw, '2026年11月3日');
  const u = legacyTimeFields({ postedAt: '2026-11-03T06:09:00+08:00', postedAtRaw: '2026年11月3日 6:09' });
  assert.equal(u.at, '2026-11-03T06:09:00+08:00');
  assert.equal(u.precision, 'minute');
});

test('legacy exports stay available for existing callers', () => {
  const { parseCnDateTime, parseAnyDateTime, yearOf, dateStamp, nowIso } = require('../../src/util/time');
  assert.equal(parseCnDateTime('2026年11月3日 6:09'), '2026-11-03T06:09:00+08:00');
  assert.equal(parseCnDateTime('12:45'), null);
  assert.equal(parseAnyDateTime('2025/7/13 12:45'), '2025-07-13T12:45:00+08:00');
  assert.equal(yearOf('2026-11-03'), '2026');
  assert.equal(dateStamp('2026-11-03T06:09:00+08:00'), '2026-11-03');
  assert.match(nowIso(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('invalid calendar dates are rejected, not passed through', () => {
  for (const raw of ['2026-13-45', '2026-02-30', '2026年13月45日', '13月1日 6:09', '11月31日', '2月29日', '2024-13-01', '2026-00-10', '2026-01-32']) {
    assert.equal(parseTimeValue(raw, { referenceNow: REF }).at, null, raw);
  }
  assert.equal(parseTimeValue('2024-02-29').at, '2024-02-29');
  assert.equal(parseTimeValue('2000-02-29').at, '2000-02-29');
  assert.equal(parseTimeValue('1900-02-29').at, null);
  assert.equal(parseTimeValue('2月29日', { referenceNow: '2024-01-01T00:00:00+08:00' }).at, null);
  assert.equal(parseTimeValue('2月29日', { referenceNow: '2024-03-01T00:00:00+08:00' }).at, '2024-02-29');
});

test('object input is normalized, not echoed', () => {
  assert.equal(parseTimeValue({ at: '2026-11-03', precision: 'day' }).at, '2026-11-03');
  assert.equal(parseTimeValue({ at: '2026-11-03', precision: 'day' }).raw, null);
  assert.equal(parseTimeValue({ at: null }).precision, 'unknown');
  assert.equal(parseTimeValue({ at: 123 }).at, null);
  assert.equal(parseTimeValue({ at: 'not-a-date', precision: 'day' }).at, null);
  assert.equal(parseTimeValue({ at: '2026-11-03', precision: 'second' }).precision, 'day');
  assert.equal(legacyTimeFields({ postedTime: { at: '2026-11-03', precision: 'day' } }).at, '2026-11-03');
});

test('Date instance is treated as epoch seconds precision', () => {
  const t = parseTimeValue(new Date('2026-11-03T00:00:00Z'));
  assert.equal(t.at, '2026-11-03T08:00:00+08:00');
  assert.equal(t.source, 'epoch');
  assert.equal(parseTimeValue(new Date('invalid')).at, null);
});

test('formatTimeValue degrades instead of throwing on malformed value', () => {
  assert.equal(formatTimeValue({ at: 'not-a-date', precision: 'minute' }), '时间未知');
  assert.equal(formatTimeValue({ at: '2026-13-45', precision: 'day' }), '时间未知');
  assert.equal(formatTimeValue({ at: null }), '时间未知');
  assert.doesNotThrow(() => formatTimeValue(parseTimeValue('2026-11-06T00:09:20+08:00'), { timeZone: 'Mars/Olympus' }));
});

test('legacyTimeFields collapses a clockless raw that floors to site midnight', () => {
  assert.equal(legacyTimeFields({ postedAtRaw: 'GARBAGE', postedAt: '2026-11-03T00:00:00+08:00' }).at, '2026-11-03');
  assert.equal(legacyTimeFields({ postedAtRaw: '约 12:45 发布', postedAt: '2026-11-03T00:00:00+08:00' }).at, '2026-11-03T00:00:00+08:00');
  assert.equal(legacyTimeFields({ postedAt: '2026-11-03', postedAtSource: 'comment' }).origin, 'comment');
});

test('malformed referenceNow degrades to now, never NaN', () => {
  assert.doesNotMatch(String(parseTimeValue('刚刚', { referenceNow: 'garbage' }).at), /NaN/);
  assert.doesNotMatch(String(parseTimeValue('3天前', { referenceNow: 'garbage' }).at), /NaN/);
});

test('oversized relative offsets yield null instead of NaN dates', () => {
  assert.equal(parseTimeValue('999999999天前', { referenceNow: REF }).at, null);
  assert.equal(parseTimeValue('99999999999999分钟前', { referenceNow: REF }).at, null);
  assert.equal(formatTimeValue(parseTimeValue('999999999天前', { referenceNow: REF })), '时间未知');
});

test('same-day candidate does not roll back a year', () => {
  assert.equal(parseTimeValue('11月3日 6:09', { referenceNow: '2026-11-03T06:00:00+08:00' }).at, '2026-11-03T06:09:00+08:00');
  assert.equal(parseTimeValue('11月3日 23:59', { referenceNow: '2026-11-03T00:00:01+08:00' }).at, '2026-11-03T23:59:00+08:00');
});

test('trailing page noise after month-day is tolerated', () => {
  assert.equal(parseTimeValue('11月3日 6:09 来自iPhone', { referenceNow: REF }).at, '2026-11-03T06:09:00+08:00');
  assert.equal(parseTimeValue('2026年11月3日 6:09 来自iPhone', { referenceNow: REF }).at, '2026-11-03T06:09:00+08:00');
});

test('timeToDate honors day precision when precision is unknown', () => {
  assert.equal(toEpoch({ at: '2026-11-03', precision: 'unknown' }), Date.parse('2026-11-03T00:00:00+08:00'));
});
