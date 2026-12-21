'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { walkStore } = require('../../src/export/store');
const { buildSingleHtml } = require('../../src/export/single');

function put(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof obj === 'string' || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj));
}

test('walkStore emits schema 2, video fields, legacy completeness and sanitized URLs', () => {
  const rt = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-exp-'));
  const out = path.join(rt, 'out');
  const feedDir = path.join(out, '2026/feed/f1');
  put(path.join(feedDir, 'meta.json'), {
    schemaVersion: 2, section: 'feed', feedId: 'f1', uin: '1', text: 'hi',
    postedTime: { at: '2026-11-03T06:09:00+08:00', raw: '2026-11-03', precision: 'minute', source: 'absolute', origin: 'feed-list', assumed: false, referenceAt: null },
    completeness: 'partial',
    issues: [{ kind: 'detail_failed', severity: 'blocking', message: 'x' }],
    comments: [],
    feedVideos: [{ videoKey: 'v1', poster: 'videos/1.jpg', sourceUrl: 'https://video.qq.com/a.mp4?sk=SECRET' }],
    artifacts: { card: 'card.png', detail: 'detail.png' },
  });
  put(path.join(feedDir, 'videos/1.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const albumDir = path.join(out, '2025/album/a1');
  fs.mkdirSync(path.join(albumDir, 'videos'), { recursive: true });
  put(path.join(albumDir, 'meta.json'), {
    schemaVersion: 2, section: 'album', albumId: 'a1', name: 'A',
    createTime: '2025-07-13T03:54:00.000Z', photos: [],
    videos: [{ videoId: 'v1', file: 'videos/v1.mp4', poster: 'posters/p1.jpg', sourceUrl: 'https://video.qq.com/x.mp4?sk=S', bytes: 4 }],
    completeness: 'complete', issues: [],
  });
  fs.writeFileSync(path.join(albumDir, 'videos/v1.mp4'), Buffer.from('fake'));
  put(path.join(albumDir, 'posters/p1.jpg'), Buffer.from('img'));

  put(path.join(out, '2024/board/m1/meta.json'), { schemaVersion: 1, section: 'board', commentId: '1', author: 'b', text: 'old', postedAtRaw: '2024-01-02' });

  const { data, files } = walkStore(rt, { title: 'T', generatedAt: '2026-12-15T00:00:00.000Z' });

  assert.equal(data.schema, 2);
  assert.equal(data.feed[0].completeness, 'partial');
  assert.equal(data.feed[0].postedAt, '2026-11-03T06:09:00+08:00');
  assert.equal(data.feed[0].assets.videoPosters.length, 1);
  assert.equal(data.feed[0].feedVideos[0].sourceUrl, 'https://video.qq.com/a.mp4');
  assert.equal(data.albums[0].assets.videos[0].file.startsWith('素材/'), true);
  assert.equal(data.albums[0].assets.videos[0].poster, '素材/2025/相册/a1/视频封面/p1.jpg');
  assert.equal(data.board[0].completeness, 'legacy');
  // 视频封面必须真的进了 files 清单，否则 ZIP/单文件会引用一个不存在的路径
  assert.ok(files.some((f) => f.target === '素材/2026/说说/f1/视频封面/1.jpg'));
  assert.ok(files.some((f) => f.target === '素材/2025/相册/a1/视频/v1.mp4'));
});

test('single HTML rejects above media limit without side effects', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qz-single-')), 'a.bin');
  fs.writeFileSync(f, Buffer.alloc(2048));
  const data = { schema: 2, title: 't', feed: [{ id: '1', text: 'x', assets: { images: ['素材/a.jpg'] } }], albums: [], board: [] };
  const files = [{ target: '素材/a.jpg', source: f }];
  assert.throws(() => buildSingleHtml(data, files, { maxMediaBytes: 1024 }), (e) => e.code === 'SINGLE_MEDIA_OVER_LIMIT');
  assert.ok(String(buildSingleHtml(data, files, { maxMediaBytes: 4096 })).includes('data:image/jpeg;base64,'));
});
