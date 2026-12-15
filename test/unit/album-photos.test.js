'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractPhotoUrls, nextPageInfo } = require('../../src/collect/album-photos');

test('extractPhotoUrls prefers origin src, completes protocol, decodes &amp; and dedupes', () => {
  const html = [
    '<img class="avatar" src="https://qpic.cn/avatar.png">',
    '<img data-origin-src="//photo.store.qq.com/psb?/abc/1.jpg" src="https://photo.store.qq.com/small.jpg">',
    '<img src="https://photo.store.qq.com/psb?/abc/1.jpg">',
    '<img src="https://qpic.cn/icon.png">',
  ].join('');
  assert.deepStrictEqual(extractPhotoUrls(html), ['https://photo.store.qq.com/psb?/abc/1.jpg']);
});

test('extractPhotoUrls decodes &amp;, trims and keeps absolute https urls', () => {
  const html = [
    '<img src="https://qpic.cn/photo/a.jpg?x=1&amp;y=2">',
    '<img data-src="  //photo.qzone.qq.com/b.png?m=1&amp;n=2  ">',
    '<img data-url="https://photo.store.qq.com/c.webp">',
  ].join('');
  assert.deepStrictEqual(extractPhotoUrls(html), [
    'https://qpic.cn/photo/a.jpg?x=1&y=2',
    'https://photo.qzone.qq.com/b.png?m=1&n=2',
    'https://photo.store.qq.com/c.webp',
  ]);
});

test('extractPhotoUrls follows attribute order data-origin-src > data-src > data-url > src', () => {
  const all = '<img data-origin-src="https://qpic.cn/origin.jpg" data-src="https://qpic.cn/s.jpg" data-url="https://qpic.cn/u.jpg" src="https://qpic.cn/src.jpg">';
  assert.deepStrictEqual(extractPhotoUrls(all), ['https://qpic.cn/origin.jpg']);

  const skipHost = '<img data-origin-src="https://example.com/nope.jpg" data-src="https://qpic.cn/s.jpg" src="https://qpic.cn/src.jpg">';
  assert.deepStrictEqual(extractPhotoUrls(skipHost), ['https://qpic.cn/s.jpg']);

  const skipBad = '<img data-origin-src="https://qpic.cn/avatar/1.jpg" src="https://qpic.cn/src.jpg">';
  assert.deepStrictEqual(extractPhotoUrls(skipBad), ['https://qpic.cn/src.jpg']);

  const dataUrl = '<img data-url="https://qpic.cn/u.jpg" src="https://qpic.cn/src.jpg">';
  assert.deepStrictEqual(extractPhotoUrls(dataUrl), ['https://qpic.cn/u.jpg']);
});

test('extractPhotoUrls filters avatar/face/icon/logo and non-photo hosts', () => {
  const html = [
    '<img src="https://qpic.cn/avatar.png">',
    '<img src="https://qpic.cn/face.png">',
    '<img src="https://qpic.cn/icon.png">',
    '<img src="https://qpic.cn/logo.png">',
    '<img src="https://example.com/pic.jpg">',
    '<img src="https://qpic.cn/real.jpg">',
  ].join('');
  assert.deepStrictEqual(extractPhotoUrls(html), ['https://qpic.cn/real.jpg']);
  assert.deepStrictEqual(extractPhotoUrls(''), []);
  assert.deepStrictEqual(extractPhotoUrls(null), []);
  assert.deepStrictEqual(extractPhotoUrls(undefined), []);
});

test('nextPageInfo detects pager_next id', () => {
  assert.deepStrictEqual(nextPageInfo('<div class="mod_pagenav"><a id="pager_next_1">下一页</a></div>'), { hasNext: true });
  assert.deepStrictEqual(nextPageInfo("<span id='pager_next_2'></span>"), { hasNext: true });
});

test('nextPageInfo detects anchors and spans containing 下一页, including whitespace', () => {
  assert.deepStrictEqual(nextPageInfo('<div class="pager"><a class="btn" href="#">下一页</a></div>'), { hasNext: true });
  assert.deepStrictEqual(nextPageInfo('<a href="/photo/2"><span>下 一 页</span></a>'), { hasNext: true });
  assert.deepStrictEqual(nextPageInfo('<a\n href="/photo/2"\n class="next">\n  下一页\n</a>'), { hasNext: true });
  assert.deepStrictEqual(nextPageInfo('<span>下一页</span>'), { hasNext: true });
  assert.deepStrictEqual(nextPageInfo('<span class="next">下 一 页</span>'), { hasNext: true });
});

test('extractPhotoUrls does not exclude photos whose hash/query contains Face or Icon', () => {
  const html = [
    '<img src="https://photo.store.qq.com/psb?/V10/FaceHash.jpg">',
    '<img src="https://photo.store.qq.com/psb?/abc/Iconic_photo.jpg">',
    '<img src="https://qpic.cn/psb/FaceHash.jpg">',
    '<img src="https://qpic.cn/avatar.png">',
    '<img src="https://qpic.cn/icon.png">',
  ].join('');
  assert.deepStrictEqual(extractPhotoUrls(html), [
    'https://photo.store.qq.com/psb?/V10/FaceHash.jpg',
    'https://photo.store.qq.com/psb?/abc/Iconic_photo.jpg',
    'https://qpic.cn/psb/FaceHash.jpg',
  ]);
});

test('nextPageInfo returns false for plain text without a clickable element', () => {
  assert.deepStrictEqual(nextPageInfo('<div>没有下一页了</div>'), { hasNext: false });
  assert.deepStrictEqual(nextPageInfo('下一页'), { hasNext: false });
  assert.deepStrictEqual(nextPageInfo('<span>没有下一页了</span>'), { hasNext: false });
  assert.deepStrictEqual(nextPageInfo('<span>上一页</span>'), { hasNext: false });
  assert.deepStrictEqual(nextPageInfo('<a href="#">上一页</a>'), { hasNext: false });
  assert.deepStrictEqual(nextPageInfo(''), { hasNext: false });
  assert.deepStrictEqual(nextPageInfo(null), { hasNext: false });
});
