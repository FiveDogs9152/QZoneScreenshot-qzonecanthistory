'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractAlbumMedia, stableVideoId } = require('../../src/collect/album-media');

const HTML = `
<div class="item"><img data-src="https://photo.store.qq.com/avatar/me.jpg"></div>
<div class="item"><img data-src="https://photo.store.qq.com/p/001.jpg?sk=S1"></div>
<a href="https://video.qq.com/v1.mp4?sk=S2" data-vid="ABC123"><img src="https://photo.store.qq.com/p/poster1.jpg?sk=S3"></a>
<video src="https://video.qq.com/v2.webm" data-vid="DEF456" poster="https://photo.store.qq.com/p/poster2.jpg"></video>
<a href="https://video.qq.com/stream.m3u8">stream</a>
`;

test('extractAlbumMedia separates photos, videos and unknown media, drops avatars and video posters from photos', () => {
  const r = extractAlbumMedia(HTML, { albumId: 'a1' });
  assert.deepEqual(r.photos.map((p) => p.url.split('?')[0]), ['https://photo.store.qq.com/p/001.jpg']);
  assert.equal(r.videos.length, 2);
  assert.equal(r.videos[0].videoKey, 'ABC123');
  assert.equal(r.videos[0].posterUrl.includes('poster1.jpg'), true);
  assert.equal(r.videos[1].posterUrl.includes('poster2.jpg'), true);
  assert.ok(r.unknownMedia.some((x) => x.url.includes('.m3u8')));
  assert.equal(r.unknownMedia[0].reason, 'stream_unsupported');
});

test('extractAlbumMedia dedupes by videoKey and keeps photos without posters', () => {
  const r = extractAlbumMedia(`
    <img src="https://photo.store.qq.com/p/a.jpg">
    <a href="https://video.qq.com/x.mp4?sk=1" data-vid="K1">v</a>
    <a href="https://video.qq.com/x.mp4?sk=2" data-vid="K1">v</a>
    <video src="https://video.qq.com/y.mp4"></video>
  `);
  assert.deepEqual(r.photos.map((p) => p.url), ['https://photo.store.qq.com/p/a.jpg']);
  assert.equal(r.videos.length, 2);
  assert.equal(r.videos[1].posterUrl, null);
});

test('stableVideoId falls back to path hash and ignores query signatures', () => {
  assert.equal(stableVideoId('https://video.qq.com/a.mp4?sk=1'), stableVideoId('https://video.qq.com/a.mp4?sk=2'));
  assert.equal(stableVideoId('https://video.qq.com/a.mp4', 'RAW_9'), 'RAW_9');
  assert.match(stableVideoId('https://video.qq.com/a.mp4'), /^vid_[a-f0-9]{16}$/);
});

test('extractAlbumMedia handles empty input', () => {
  assert.deepEqual(extractAlbumMedia(''), { photos: [], videos: [], unknownMedia: [] });
  assert.deepEqual(extractAlbumMedia(null), { photos: [], videos: [], unknownMedia: [] });
});
