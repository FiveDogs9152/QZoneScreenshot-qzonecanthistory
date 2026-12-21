'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../../src/qzone/api');

function gtkBig(s) {
  let h = 5381n;
  for (let i = 0; i < s.length; i += 1) h = (h * 33n + BigInt(s.charCodeAt(i))) & 0xffffffffn;
  return Number(h & 0x7fffffffn);
}

test('gTk matches QZone hash and ignores empty', () => {
  assert.strictEqual(api.gTk(''), 5381);
  for (const s of ['abc', 'p_skey-123456', '很长的一段cookie值🙂']) {
    assert.strictEqual(api.gTk(s), gtkBig(s), s);
  }
});

test('parseJsonp accepts JSON/JSONP and rejects garbage', () => {
  assert.deepStrictEqual(api.parseJsonp('{"code":0,"x":1}'), { code: 0, x: 1 });
  assert.deepStrictEqual(api.parseJsonp('_preloadCallback({"code":0,"x":1});'), { code: 0, x: 1 });
  assert.throws(() => api.parseJsonp(''), (e) => e.code === 'API_BAD_RESPONSE');
  assert.throws(() => api.parseJsonp('not json'), (e) => e.code === 'API_BAD_RESPONSE');
});

test('cookieHeader filters unrelated cookies', () => {
  const cookies = { p_skey: 'A', uin: 'o123', bad: 'x', __Q_w_s_x: 'y' };
  assert.strictEqual(api.cookieHeader(cookies), 'p_skey=A; uin=o123; __Q_w_s_x=y');
});

test('requestJsonp passes g_tk, callback and throws API_ERROR with authLikely', async () => {
  let seen = '';
  const data = await api.requestJsonp('https://example.test/api', { uin: '1', tid: '2' }, {
    cookies: { p_skey: 'k' },
    transport: async (url) => { seen = url; return { text: 'cb({"code":0,"ok":1})' }; },
  });
  assert.equal(data.ok, 1);
  const u = new URL(seen);
  assert.equal(u.searchParams.get('g_tk'), String(api.gTk('k')));
  assert.equal(u.searchParams.get('callback'), '_preloadCallback');
  assert.equal(u.searchParams.get('format'), 'jsonp');
  assert.equal(u.searchParams.get('uin'), '1');

  await assert.rejects(
    () => api.requestJsonp('https://example.test/api', {}, {
      transport: async () => ({ text: '{"code":-10000,"message":"请登录"}' }),
    }),
    (e) => e.code === 'API_ERROR' && e.apiCode === -10000 && e.authLikely === true,
  );
});

test('fetchFeedIndex paginates, dedupes and reports completion', async () => {
  const pages = [];
  const transport = async (url) => {
    const u = new URL(url);
    const pos = Number(u.searchParams.get('pos'));
    pages.push(pos);
    if (pos === 0) return { text: '{"code":0,"total":3,"msglist":[{"tid":"a"},{"tid":"b"}]}' };
    return { text: '{"code":0,"total":3,"msglist":[{"tid":"b"},{"tid":"c"}]}' };
  };
  const r = await api.fetchFeedIndex('123', { cookies: { p_skey: 'k' }, transport, delayMs: 0 });
  assert.deepStrictEqual(pages, [0, 2]);
  assert.deepStrictEqual(r.items.map((x) => x.tid), ['a', 'b', 'c']);
  assert.equal(r.total, 3);
  assert.equal(r.pages, 2);
  assert.equal(r.complete, true);
});

test('fetchFeedDetail keeps fetching until declared comment count', async () => {
  const positions = [];
  const transport = async (url) => {
    const u = new URL(url);
    const pos = Number(u.searchParams.get('pos'));
    positions.push(pos);
    if (pos === 0) return { text: '{"code":0,"cmtnum":3,"commentlist":[{"uin":1,"create_time":100,"content":"a"}]}' };
    if (pos === 1) return { text: '{"code":0,"cmtnum":3,"commentlist":[{"uin":2,"create_time":101,"content":"b"}]}' };
    return { text: '{"code":0,"cmtnum":3,"commentlist":[{"uin":3,"create_time":102,"content":"c"}]}' };
  };
  const r = await api.fetchFeedDetail('123', 'tid1', { cookies: { p_skey: 'k' }, transport });
  assert.deepStrictEqual(positions, [0, 1, 2]);
  assert.deepStrictEqual(r.commentlist.map((c) => c.content), ['a', 'b', 'c']);
});

test('verifySession handles missing, valid, auth-invalid and upstream-unknown sessions', async () => {
  assert.deepStrictEqual(await api.verifySession({ cookies: {} }), { valid: false, reason: 'missing_session' });
  assert.deepStrictEqual(await api.verifySession({ cookies: { uin: 'o1' } }), { valid: false, reason: 'missing_session' });

  const ok = await api.verifySession({ cookies: { p_skey: 'k', p_uin: 'o123' }, transport: async () => ({ text: '{"code":0,"total":1}' }) });
  assert.deepStrictEqual(ok, { valid: true, uin: '123' });

  const bad = await api.verifySession({ cookies: { p_skey: 'k', p_uin: 'o123' }, transport: async () => ({ text: '{"code":-10000,"message":"请登录"}' }) });
  assert.equal(bad.valid, false);
  assert.equal(bad.reason, 'invalid_session');
  assert.equal(bad.apiCode, -10000);

  const unknown = await api.verifySession({ cookies: { p_skey: 'k', p_uin: 'o123' }, transport: async () => ({ text: '{"code":-10004,"message":"参数错误"}' }) });
  assert.equal(unknown.valid, null);
  assert.equal(unknown.reason, 'upstream_error');
});
