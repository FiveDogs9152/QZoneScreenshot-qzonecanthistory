'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { sanitizeUrl, isSafeHttpUrl, safeSegment, resolveInside, isSafeRelativeRef } = require('../../src/util/url');

test('sanitizeUrl keeps scheme/host/path and whitelisted query only', () => {
  // 真实 QZone 图片 URL 的路径段位于 query 中（`psb?/V.../1.jpg?...`），脱敏后按规格 §6.3
  // 只保留 pathname 与白名单参数，故 `/abc/1.jpg` 段被丢弃——这是有意的取舍：
  // 宁可丢路径线索，也不能泄漏 sk / x-signature 等签名参数。
  assert.equal(
    sanitizeUrl('https://photo.store.qq.com/psb?/abc/1.jpg?sk=SECRET&id=42&x-signature=abc#frag'),
    'https://photo.store.qq.com/psb?id=42',
  );
  // 裸 sk 参数：这是「签名参数被剥掉」的核心安全主张，必须单独验证
  assert.equal(sanitizeUrl('https://p.qq.com/a.jpg?sk=SECRET'), 'https://p.qq.com/a.jpg');
  assert.equal(sanitizeUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeUrl('data:text/html,<script>'), '');
  assert.equal(sanitizeUrl('not a url'), '');
  assert.equal(sanitizeUrl(''), '');
  assert.equal(sanitizeUrl(null), '');
});

test('sanitizeUrl drops credentials, hash and non-whitelisted params', () => {
  assert.equal(sanitizeUrl('https://user:pass@a.com/x'), 'https://a.com/x');
  assert.equal(sanitizeUrl('https://a.com/x?token=abc&uin=123#frag'), 'https://a.com/x?uin=123');
  assert.equal(sanitizeUrl('https://a.com/x?ID=7&PAGE=2'), 'https://a.com/x?ID=7&PAGE=2');
  assert.equal(sanitizeUrl('https://a.com'), 'https://a.com/');
});

test('sanitizeUrl never emits traversal segments in pathname', () => {
  // 裸 `..` 会被 WHATWG 在代码看到 pathname 之前归一化，无法验证 hasTraversal；
  // 用 %2f 阻断归一化，decode 后才是 `..`。
  assert.equal(sanitizeUrl('https://a.com/a/..%2f..%2fetc'), 'https://a.com/');
  const safe = sanitizeUrl('https://a.com/a/..%2f..%2fetc');
  assert.ok(!safe.includes('..'));
});

test('sanitizeUrl keeps http scheme and port, rejects malformed escapes', () => {
  assert.equal(sanitizeUrl('http://a.com/x?uin=7'), 'http://a.com/x?uin=7');
  assert.equal(sanitizeUrl('https://a.com:8443/x?id=1'), 'https://a.com:8443/x?id=1');
  assert.equal(sanitizeUrl('https://a.com/%zz?uin=1'), 'https://a.com/?uin=1');
});

test('isSafeHttpUrl allows only http/https', () => {
  assert.equal(isSafeHttpUrl('https://example.com/a'), true);
  assert.equal(isSafeHttpUrl('http://example.com/a'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('file:///etc/passwd'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>'), false);
  assert.equal(isSafeHttpUrl('not a url'), false);
  // 规格 §6.3 只要求协议白名单，凭据不在此处判定（脱敏由 sanitizeUrl 负责）
  assert.equal(isSafeHttpUrl('https://user:pass@a.com/x'), true);
});

test('safeSegment removes separators and traversal; resolveInside rejects escapes', () => {
  const root = path.resolve('tmp-root-fixture');
  const safe = safeSegment('//../../evil');
  assert.ok(!safe.includes('/') && !safe.includes('\\') && !safe.includes('..'));
  assert.ok(path.resolve(root, safe).startsWith(root + path.sep));
  assert.equal(safeSegment('..', 'item'), 'item');
  assert.equal(safeSegment('.', 'item'), 'item');
  assert.equal(safeSegment('', 'item'), 'item');
  assert.equal(safeSegment(null, 'item'), 'item');
  assert.equal(safeSegment('C:\\Windows\\evil', 'item'), 'C__Windows_evil');
  assert.equal(resolveInside(root, 'a/b.txt'), path.join(root, 'a', 'b.txt'));
  assert.equal(resolveInside(root, ''), root);
  assert.equal(resolveInside(root, null), root);
  assert.throws(() => resolveInside(root, '../escape.txt'), (e) => e.code === 'BAD_PATH');
  assert.throws(() => resolveInside(root, 'C:/Windows/evil'), (e) => e.code === 'BAD_PATH');
  assert.equal(isSafeRelativeRef('素材/2026/说说/f1/配图/001.jpg'), true);
  assert.equal(isSafeRelativeRef('../secret'), false);
  assert.equal(isSafeRelativeRef('/abs/path'), false);
  assert.equal(isSafeRelativeRef('javascript:alert(1)'), false);
});

test('resolveInside rejects sibling directories sharing the base prefix', () => {
  const base = path.resolve('tmp-root-fixture');
  assert.throws(() => resolveInside(base, '../tmp-root-fixture-evil/pwn.txt'), (e) => e.code === 'BAD_PATH');
});

test('resolveInside rejects drive-relative and ADS segments', () => {
  const base = path.resolve('tmp-root-fixture');
  assert.throws(() => resolveInside(base, 'E:'), (e) => e.code === 'BAD_PATH');
  assert.throws(() => resolveInside(base, 'file.txt:zone'), (e) => e.code === 'BAD_PATH');
});

test('safeSegment is Windows-safe and keeps CJK', () => {
  assert.equal(safeSegment('说说 2026/01'), '说说 2026_01');
  assert.equal(safeSegment('a<b>c:d"e|f?g*h'), 'a_b_c_d_e_f_g_h');
  assert.equal(safeSegment('name.  '), 'name');
  assert.equal(safeSegment('CON'), '_CON');
  assert.equal(safeSegment('lpt1.txt'), '_lpt1.txt');
  assert.equal(safeSegment('CON .txt'), '_CON .txt');
  assert.equal(safeSegment('说说\u0000名'), '说说_名');
  assert.equal(safeSegment('素材'), '素材');
});

test('safeSegment sanitizes the fallback too', () => {
  assert.ok(!safeSegment('..', '../evil').includes('..'));
  assert.ok(!safeSegment('.', 'a/b').includes('/'));
  assert.ok(!safeSegment(null, 'C:\\x').includes('\\'));
  assert.equal(safeSegment('', 'CON').startsWith('_'), true);
});

test('safeSegment truncates by code point, not UTF-16 unit', () => {
  const long = safeSegment('😀'.repeat(200));
  assert.equal(Array.from(long).length, 120);
  assert.ok(!/[\uD800-\uDBFF]$/.test(long), '不得以孤立代理项结尾');
  const cjk = safeSegment('素'.repeat(200));
  assert.equal(Array.from(cjk).length, 120);
});

test('isSafeRelativeRef rejects windows drive letters, data URIs and protocol-relative refs', () => {
  assert.equal(isSafeRelativeRef('C:\\foo'), false);
  assert.equal(isSafeRelativeRef('C:/foo'), false);
  assert.equal(isSafeRelativeRef('data:text/html,<script>'), false);
  assert.equal(isSafeRelativeRef('//evil.com/x'), false);
  assert.equal(isSafeRelativeRef('\\\\evil\\share'), false);
  assert.equal(isSafeRelativeRef('a/../../b'), false);
  assert.equal(isSafeRelativeRef(''), false);
  assert.equal(isSafeRelativeRef('a\u0000b'), false);
  assert.equal(isSafeRelativeRef('a/b.jpg'), true);
});

test('isSafeRelativeRef rejects percent-encoded traversal', () => {
  for (const bad of ['%2e%2e/x', '..%2fx', '%2e%2e%5cx', 'a/%2e%2e/%2e%2e/b', '素材/%2e%2e/%2e%2e/%2e%2e/etc/passwd', '50%zz']) {
    assert.equal(isSafeRelativeRef(bad), false, bad);
  }
  assert.equal(isSafeRelativeRef('素材/2026/说说/f1/配图/001.jpg'), true);
  // NTFS 备用数据流：冒号在段内，resolveInside 的冒号守卫挡不到引用侧
  assert.equal(isSafeRelativeRef('素材/a.jpg:zone'), false);
});
