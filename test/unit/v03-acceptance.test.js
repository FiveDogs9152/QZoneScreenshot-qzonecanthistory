'use strict';
// 规格 §11.1 的跨模块验收：合成 runtime → walkStore → 三种格式导出 → 逐项核对。
// 单模块细节各有专门测试，这里只验证「拼起来还成立」：同一份数据在 ZIP、JSON、
// 单文件 HTML 里计数一致、URL 已脱敏、路径都在归档目录内、旧档不误报未完整。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { walkStore } = require('../../src/export/store');
const { exportArchive } = require('../../src/export/index');
const { readZip } = require('../../src/export/zip');

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const MP4 = Buffer.from('00000018667479706d703432', 'hex');
const NOW = new Date(2026, 10, 6, 11, 30, 0);

function put(root, rel, data) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
}

// 一份包含「v2 完整说说 + v2 未完整说说 + 相册视频 + 旧 schema 留言」的最小归档。
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-accept-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, 'runtime');

  put(runtime, 'out/2026/feed/f2/meta.json', {
    schemaVersion: 2, section: 'feed', feedId: 'f2', uin: '123456', text: '未完整的说说',
    postedTime: { at: '2026-11-03T06:09:00+08:00', raw: '2026年11月3日 6:09', precision: 'minute', source: 'absolute', origin: 'feed-list', assumed: false, referenceAt: null },
    completeness: 'partial',
    issues: [{ stage: 'detail', kind: 'selector_timeout', severity: 'blocking', message: '详情超时', retryable: true }],
    comments: [{ id: 'c1', author: '甲', text: '评论', time: { at: '2026-11-03T07:00:00+08:00', raw: '11月3日 7:00', precision: 'minute', source: 'absolute', origin: 'comment', assumed: true, referenceAt: null } }],
    artifacts: { card: 'card.png' },
  });
  put(runtime, 'out/2026/feed/f2/card.png', PNG);

  put(runtime, 'out/2026/feed/f1/meta.json', {
    schemaVersion: 2, section: 'feed', feedId: 'f1', uin: '123456', text: '完整的说说',
    postedTime: { at: '2026-11-05T00:09:00+08:00', raw: '今天 00:09', precision: 'minute', source: 'relative', origin: 'feed-list', assumed: false, referenceAt: '2026-11-06T06:25:47+08:00' },
    completeness: 'complete', issues: [], comments: [],
    feedVideos: [{ videoKey: 'v1', poster: 'videos/1.jpg', sourceUrl: 'https://video.qq.com/a.mp4?sk=SECRET&id=7' }],
    artifacts: { card: 'card.png' },
  });
  put(runtime, 'out/2026/feed/f1/card.png', PNG);
  put(runtime, 'out/2026/feed/f1/videos/1.jpg', PNG);

  put(runtime, 'out/2025/album/a1/meta.json', {
    schemaVersion: 2, section: 'album', albumId: 'a1', name: '相册一',
    createTime: '2025-07-13T03:54:00.000Z',
    photos: [{ photoId: 'p1', file: 'photos/p1.jpg', sourceUrl: 'https://photo.store.qq.com/psb?/x/p1.jpg?sk=SIG' }],
    videos: [{ videoId: 'v1', file: 'videos/v1.mp4', poster: 'posters/p1.jpg', sourceUrl: 'https://video.qq.com/x.mp4?sk=SIG', bytes: MP4.length }],
    completeness: 'complete', issues: [],
  });
  put(runtime, 'out/2025/album/a1/photos/p1.jpg', PNG);
  put(runtime, 'out/2025/album/a1/videos/v1.mp4', MP4);
  put(runtime, 'out/2025/album/a1/posters/p1.jpg', PNG);

  // 旧 schema（无 schemaVersion）：只能得到 legacy，不能报"未完整"。
  put(runtime, 'out/2024/board/m1/meta.json', {
    section: 'board', commentId: '1', author: '乙', text: '旧留言', postedAtRaw: '2024-01-02',
  });

  return { root, runtime, outRoot: path.join(root, 'exports') };
}

test('acceptance: one synthetic runtime survives zip + json + single with consistent counts', async (t) => {
  const { runtime, outRoot } = fixture(t);
  const res = await exportArchive({ runtimeDir: runtime, outRoot, formats: ['zip', 'single', 'json'], now: NOW });

  assert.equal(res.status, 'success');
  assert.deepEqual(res.formats, ['zip', 'single', 'json']);
  assert.equal(res.counts.feed, 2);
  assert.equal(res.counts.album, 1);
  assert.equal(res.counts.board, 1);
  // 三种格式都真的落盘了，且都在同一个时间戳目录里
  for (const r of res.formatResults) {
    assert.equal(r.status, 'success', `${r.format} 应成功`);
    assert.ok(fs.existsSync(r.path), `${r.format} 文件应存在`);
    assert.equal(path.dirname(r.path), res.folder);
  }

  const zipEntry = res.formatResults.find((r) => r.format === 'zip');
  const entries = readZip(fs.readFileSync(zipEntry.path));
  const names = entries.map((e) => e.name);
  for (const must of [
    '存档/存档总览.html',
    '存档/存档数据.json',
    '存档/素材/2026/说说/f1/视频封面/1.jpg',
    '存档/素材/2025/相册/a1/照片/p1.jpg',
    '存档/素材/2025/相册/a1/视频/v1.mp4',
    '存档/素材/2025/相册/a1/视频封面/p1.jpg',
  ]) {
    assert.ok(names.includes(must), `ZIP 缺少 ${must}`);
  }
  // 所有 ZIP 条目都必须落在 存档/ 之下，没有 ../ 逃逸
  for (const n of names) {
    assert.equal(n.startsWith('存档/'), true, `越界条目 ${n}`);
    assert.equal(n.includes('..'), false, `非法条目 ${n}`);
  }

  const jsonEntry = res.formatResults.find((r) => r.format === 'json');
  const data = JSON.parse(fs.readFileSync(jsonEntry.path, 'utf8'));
  assert.equal(data.schema, 2);
  assert.deepEqual(data.counts, { feed: 2, album: 1, board: 1 });
  // 排序：时间倒序，11-05 在 11-03 前面
  assert.deepEqual(data.feed.map((f) => f.feedId), ['f1', 'f2']);
  assert.equal(data.feed[0].postedAt, '2026-11-05T00:09:00+08:00');
  assert.equal(data.feed[0].postedTime.source, 'relative');
  assert.equal(data.feed[0].postedTime.referenceAt, '2026-11-06T06:25:47+08:00');
  assert.equal(data.feed[1].completeness, 'partial');
  assert.equal(data.board[0].completeness, 'legacy');
  assert.equal(data.albums[0].createTimeInfo.precision, 'second');
  assert.equal(data.albums[0].assets.videos[0].file, '素材/2025/相册/a1/视频/v1.mp4');

  // 脱敏：签名参数在 JSON 与 HTML 里都不能出现
  const jsonText = fs.readFileSync(jsonEntry.path, 'utf8');
  assert.equal(jsonText.includes('sk='), false);
  const singleEntry = res.formatResults.find((r) => r.format === 'single');
  const html = fs.readFileSync(singleEntry.path, 'utf8');
  assert.equal(html.includes('sk='), false);
  assert.ok(html.includes('id="qz-data"'));
  assert.equal(/https?:\/\/(?!video\.qq\.com|photo\.store\.qq\.com)/.test(html), false, '不应出现外链资源');
});

test('acceptance: legacy-only archive exports and never claims incomplete', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-accept-old-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, 'runtime');
  put(runtime, 'out/2024/feed/old/meta.json', {
    feedId: 'old', postedAt: '2024-01-02T00:00:00+08:00', postedAtRaw: '2024-01-02', text: '旧说说',
    comments: [{ author: 'A', text: '旧评论', atRaw: '2024-01-03' }],
  });

  const { data } = walkStore(runtime, { generatedAt: '2026-12-15T00:00:00.000Z' });
  assert.equal(data.feed[0].completeness, 'legacy');
  // 日期-only 的旧数据不补 00:00
  assert.equal(data.feed[0].postedAt, '2024-01-02');
  assert.equal(data.feed[0].postedTime.precision, 'day');
  assert.equal(data.feed[0].comments[0].time.precision, 'day');

  const res = await exportArchive({ runtimeDir: runtime, outRoot: path.join(root, 'exports'), formats: ['zip'], now: NOW });
  assert.equal(res.status, 'success');
  assert.equal(res.counts.feed, 1);
});

test('acceptance: single over limit is skipped while zip still succeeds', async (t) => {
  const { runtime, outRoot } = fixture(t);
  // 上限来自 settings（与 CLI/Web 同一条路径），1MB 上限必然让单文件超限，但 ZIP 不该被连坐
  put(runtime, 'settings.json', { exportFormats: ['zip', 'single'], export: { singleMaxMediaMB: 1 } });
  put(runtime, 'out/2026/feed/f1/imgs/big.jpg', Buffer.alloc(2 * 1024 * 1024));
  const res = await exportArchive({ runtimeDir: runtime, outRoot, formats: ['zip', 'single'], now: NOW });
  const single = res.formatResults.find((r) => r.format === 'single');
  const zip = res.formatResults.find((r) => r.format === 'zip');
  assert.equal(zip.status, 'success');
  assert.equal(single.status, 'skipped');
  assert.equal(single.reason, 'single_media_over_limit');
  assert.equal(res.status, 'partial');
  assert.ok(fs.existsSync(res.folder), '有成功格式时目录必须保留');
});
