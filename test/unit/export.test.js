'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { walkStore } = require('../../src/export/store');
const { renderViewerHtml } = require('../../src/export/viewer');
const { readZip } = require('../../src/export/zip');
const { exportArchive } = require('../../src/export/index');

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const JPG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const NOW = new Date(2026, 10, 6, 11, 30, 0);

function put(root, rel, data) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

function makeFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-export-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, 'runtime');
  const outRoot = path.join(root, 'out');
  fs.mkdirSync(outRoot, { recursive: true });

  const feedDir = 'out/2026/feed/f1';
  put(runtime, `${feedDir}/meta.json`, JSON.stringify({
    feedId: 'f1',
    uin: '123456',
    postedAt: '2026-11-03T06:09:00+08:00',
    postedAtRaw: '2026年11月3日 6:09',
    text: '测试说说',
    visibility: 'private',
    device: 'Test Phone',
    comments: [{ author: 'A', text: '评论' }],
    counts: { like: 1, comment: 1, view: null, forward: 0 },
    artifacts: { card: 'card.png', detail: 'detail.png' },
  }));
  put(runtime, `${feedDir}/card.png`, PNG);
  put(runtime, `${feedDir}/detail.png`, PNG);
  put(runtime, `${feedDir}/imgs/001.jpg`, JPG);
  put(runtime, `${feedDir}/imgs/poster.jpg`, JPG);
  put(runtime, 'out/2026/feed/broken/meta.json', '{oops');

  const albumDir = 'out/2025/album/a1';
  put(runtime, `${albumDir}/meta.json`, JSON.stringify({
    section: 'album',
    albumId: 'a1',
    name: '相册一',
    photoCount: 2,
    createTime: '2025-01-02T00:00:00+08:00',
    photoMode: 'full',
    photos: [{ file: 'photos/001.jpg', sourceUrl: 'https://x/1.jpg', bytes: 4 }],
  }));
  put(runtime, `${albumDir}/cover.jpg`, JPG);
  put(runtime, `${albumDir}/photos/001.jpg`, JPG);

  const boardDir = 'out/2026/board/m99';
  put(runtime, `${boardDir}/meta.json`, JSON.stringify({
    section: 'board',
    commentId: '99',
    author: 'B',
    floor: 1,
    postedAt: '2026-10-01T10:00:00+08:00',
    text: '留言',
  }));
  put(runtime, `${boardDir}/card.png`, PNG);

  return { root, runtime, outRoot };
}

function entriesOfZip(file) {
  return readZip(fs.readFileSync(file));
}

test('walkStore summarises synthetic archive and maps assets to unique targets', (t) => {
  const { runtime } = makeFixture(t);
  const warnings = [];
  const { data, files } = walkStore(runtime, {
    title: '测试存档',
    generatedAt: '2026-11-06T03:30:00.000Z',
    onWarn: (msg) => warnings.push(msg),
  });

  assert.strictEqual(data.schema, 1);
  assert.strictEqual(data.title, '测试存档');
  assert.strictEqual(data.generatedAt, '2026-11-06T03:30:00.000Z');
  assert.deepStrictEqual(data.account, { uin: '123456' });
  assert.deepStrictEqual(data.counts, { feed: 1, album: 1, board: 1 });
  assert.ok(warnings.length >= 1, '坏 meta 应触发警告');

  const feed = data.feed[0];
  assert.strictEqual(feed.id, 'f1');
  assert.strictEqual(feed.feedId, 'f1');
  assert.strictEqual(feed.text, '测试说说');
  assert.strictEqual(feed.privacy, 'private', '采集写入的 visibility 应映射为说说隐私');
  assert.strictEqual(feed.postedAt, '2026-11-03T06:09:00+08:00');
  assert.strictEqual(feed.assets.card, '素材/2026/说说/f1/卡片.png');
  assert.strictEqual(feed.assets.detail, '素材/2026/说说/f1/详情.png');
  assert.deepStrictEqual(feed.assets.images, ['素材/2026/说说/f1/配图/001.jpg']);
  assert.strictEqual(feed.assets.meta, '素材/2026/说说/f1/资料.json');
  assert.strictEqual(feed.counts.like, 1);
  assert.strictEqual(feed.comments[0].text, '评论');

  const album = data.albums[0];
  assert.strictEqual(album.albumId, 'a1');
  assert.strictEqual(album.name, '相册一');
  assert.strictEqual(album.photoMode, 'full');
  assert.strictEqual(album.assets.cover, '素材/2025/相册/a1/封面.jpg');
  assert.strictEqual(album.assets.meta, '素材/2025/相册/a1/资料.json');
  assert.deepStrictEqual(album.assets.photos, [{
    file: '素材/2025/相册/a1/照片/001.jpg',
    sourceUrl: 'https://x/1.jpg',
    bytes: JPG.length,
  }]);

  const board = data.board[0];
  assert.strictEqual(board.id, 'm99');
  assert.strictEqual(board.commentId, '99');
  assert.strictEqual(board.author, 'B');
  assert.strictEqual(board.text, '留言');
  assert.strictEqual(board.assets.card, '素材/2026/留言板/m99/卡片.png');
  assert.strictEqual(board.assets.meta, '素材/2026/留言板/m99/资料.json');

  const targets = files.map((f) => f.target);
  assert.strictEqual(new Set(targets).size, targets.length);
  assert.strictEqual(files.length, 9);
  for (const f of files) {
    assert.ok(f.target.startsWith('素材/'));
    assert.ok(!f.target.startsWith('/'));
    assert.ok(!f.target.includes('\\'));
    assert.ok(fs.existsSync(f.source));
  }
  assert.ok(!targets.includes('素材/2026/说说/f1/配图/poster.jpg'));
  assert.ok(targets.includes('素材/2026/说说/f1/配图/001.jpg'));
});

test('walkStore normalizes board asset paths to m<commentId> and zip paths match', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-board-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, 'runtime');
  const outRoot = path.join(root, 'out');
  fs.mkdirSync(outRoot, { recursive: true });
  put(runtime, 'out/2026/board/notm/meta.json', JSON.stringify({
    section: 'board',
    commentId: '77',
    author: 'C',
    floor: 2,
    postedAt: '2026-10-02T10:00:00+08:00',
    postedAtRaw: '2026年10月2日 10:00',
    text: '非 m 前缀目录留言',
  }));
  put(runtime, 'out/2026/board/notm/card.png', PNG);

  const { data, files } = walkStore(runtime);
  assert.deepStrictEqual(data.counts, { feed: 0, album: 0, board: 1 });
  const board = data.board[0];
  assert.strictEqual(board.id, 'notm');
  assert.strictEqual(board.commentId, '77');
  assert.strictEqual(board.assets.card, '素材/2026/留言板/m77/卡片.png');
  assert.strictEqual(board.assets.meta, '素材/2026/留言板/m77/资料.json');
  assert.deepStrictEqual(
    files.map((f) => f.target).sort(),
    ['素材/2026/留言板/m77/卡片.png', '素材/2026/留言板/m77/资料.json'],
  );

  const res = await exportArchive({ runtimeDir: runtime, outRoot, now: NOW });
  const entries = entriesOfZip(res.files[0].path);
  const names = entries.map((e) => e.name);
  assert.ok(names.includes('存档/素材/2026/留言板/m77/卡片.png'));
  assert.ok(names.includes('存档/素材/2026/留言板/m77/资料.json'));
  assert.ok(!names.some((n) => n.includes('/notm/')));
  const inner = JSON.parse(entries.find((e) => e.name === '存档/存档数据.json').data.toString('utf8'));
  assert.strictEqual(inner.board[0].assets.card, '素材/2026/留言板/m77/卡片.png');
  assert.strictEqual(inner.board[0].assets.meta, '素材/2026/留言板/m77/资料.json');
});

test('default export writes one timestamped folder with a single zip', async (t) => {
  const { runtime, outRoot } = makeFixture(t);
  const res = await exportArchive({ runtimeDir: runtime, outRoot, title: '我的测试存档', now: NOW });

  assert.deepStrictEqual(res.formats, ['zip']);
  assert.strictEqual(res.stamp, '2026-11-06_1130');
  assert.strictEqual(res.folder, path.join(outRoot, res.stamp));
  assert.deepStrictEqual(res.counts, { feed: 1, album: 1, board: 1 });
  assert.strictEqual(res.files.length, 1);
  assert.deepStrictEqual(fs.readdirSync(outRoot), [res.stamp]);
  assert.deepStrictEqual(fs.readdirSync(res.folder), [`QQ空间存档_文件夹版_${res.stamp}.zip`]);
  assert.strictEqual(res.files[0].format, 'zip');
  assert.strictEqual(path.basename(res.files[0].path), `QQ空间存档_文件夹版_${res.stamp}.zip`);
  assert.strictEqual(res.files[0].bytes, fs.statSync(res.files[0].path).size);

  const entries = entriesOfZip(res.files[0].path);
  const get = (name) => entries.find((e) => e.name === name);
  assert.ok(get('存档/'));
  for (const name of [
    '存档/存档总览.html',
    '存档/存档数据.json',
    '存档/素材/2026/说说/f1/卡片.png',
    '存档/素材/2026/说说/f1/详情.png',
    '存档/素材/2026/说说/f1/配图/001.jpg',
    '存档/素材/2026/说说/f1/资料.json',
    '存档/素材/2025/相册/a1/封面.jpg',
    '存档/素材/2025/相册/a1/照片/001.jpg',
    '存档/素材/2026/留言板/m99/卡片.png',
  ]) {
    assert.ok(get(name), `zip 应包含 ${name}`);
  }
  assert.ok(!get('存档/素材/2026/说说/f1/配图/poster.jpg'));

  const inner = JSON.parse(get('存档/存档数据.json').data.toString('utf8'));
  assert.deepStrictEqual(inner.counts, { feed: 1, album: 1, board: 1 });
  assert.strictEqual(inner.feed[0].text, '测试说说');
  assert.strictEqual(inner.albums[0].name, '相册一');

  const html = get('存档/存档总览.html').data.toString('utf8');
  assert.match(html, /^<!doctype html>/i);
  assert.ok(html.includes('window.__QZ_DATA__'));
  assert.ok(html.includes('素材/2026/说说/f1/卡片.png'));
  assert.ok(!/<script[^>]+\bsrc\s*=/i.test(html));
  assert.ok(!/<link[^>]+\bhref\s*=/i.test(html));
});

test('second export with the same now gets a -2 folder without overwriting', async (t) => {
  const { runtime, outRoot } = makeFixture(t);
  const first = await exportArchive({ runtimeDir: runtime, outRoot, now: NOW });
  const second = await exportArchive({ runtimeDir: runtime, outRoot, now: NOW });

  assert.strictEqual(first.stamp, '2026-11-06_1130');
  assert.strictEqual(second.stamp, '2026-11-06_1130-2');
  assert.notStrictEqual(first.folder, second.folder);
  assert.ok(fs.existsSync(first.files[0].path));
  assert.ok(fs.existsSync(second.files[0].path));
  assert.deepStrictEqual(fs.readdirSync(outRoot).sort(), [first.stamp, second.stamp].sort());
});

test('all formats export zip, single-file html and json in canonical order', async (t) => {
  const { runtime, outRoot } = makeFixture(t);
  const res = await exportArchive({
    runtimeDir: runtime,
    outRoot,
    formats: ['single', 'json', 'zip'],
    now: NOW,
  });

  assert.deepStrictEqual(res.formats, ['zip', 'single', 'json']);
  assert.strictEqual(res.files.length, 3);
  assert.deepStrictEqual(res.files.map((f) => f.format), ['zip', 'single', 'json']);
  assert.deepStrictEqual(
    fs.readdirSync(res.folder).sort(),
    res.files.map((f) => path.basename(f.path)).sort(),
  );
  for (const f of res.files) {
    assert.ok(path.isAbsolute(f.path));
    assert.ok(path.basename(f.path).includes(res.stamp));
    assert.strictEqual(f.bytes, fs.statSync(f.path).size);
  }
  const byFormat = Object.fromEntries(res.files.map((f) => [f.format, f.path]));
  assert.strictEqual(
    path.basename(byFormat.zip),
    `QQ空间存档_文件夹版_${res.stamp}.zip`,
  );
  assert.strictEqual(
    path.basename(byFormat.single),
    `QQ空间存档_单文件_${res.stamp}.html`,
  );
  assert.strictEqual(
    path.basename(byFormat.json),
    `QQ空间存档_数据_${res.stamp}.json`,
  );

  const html = fs.readFileSync(byFormat.single, 'utf8');
  assert.match(html, /data:image\/png;base64,/);
  assert.match(html, /data:image\/jpeg;base64,/);
  assert.ok(html.includes('https://x/1.jpg'), '单文件仍保留 photos[].sourceUrl');
  assert.ok(!html.includes('素材/2026/说说/f1/卡片.png'));
  assert.ok(!html.includes('data:application/json'), '单文件不内嵌资料.json');
  assert.ok(html.includes('素材/2026/说说/f1/资料.json'), '单文件保留资料路径');
  assert.ok(html.includes('window.__QZ_DATA__'));
  assert.ok(!/<script[^>]+\bsrc\s*=/i.test(html));
  assert.strictEqual((html.match(/<script\b/gi) || []).length, 2);

  const data = JSON.parse(fs.readFileSync(byFormat.json, 'utf8'));
  assert.strictEqual(data.feed[0].text, '测试说说');
  assert.deepStrictEqual(data.counts, { feed: 1, album: 1, board: 1 });
});

test('viewer escapes title and embedded JSON, with no external resources', () => {
  const html = renderViewerHtml({
    title: 'A <b> & "x" </script>',
    generatedAt: '2026-11-06T03:30:00.000Z',
    account: { uin: '123456' },
    counts: { feed: 1, album: 0, board: 0 },
    feed: [{ id: 'x', text: '</script><script>alert(1)</script>', assets: {} }],
    albums: [],
    board: [],
  });
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('<title>A &lt;b&gt; &amp; &quot;x&quot; &lt;/script&gt;</title>'));
  assert.ok(html.includes('\\u003c/script>'));
  assert.ok(!html.includes('</script><script>alert(1)'));
  assert.ok(!/<script[^>]+\bsrc\s*=/i.test(html));
  assert.ok(!/<link[^>]+\bhref\s*=/i.test(html));
  assert.ok(!/https?:\/\//i.test(html));
});

test('empty archive throws EMPTY; empty formats defaults to zip and invalid formats throw', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-export-edge-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const emptyRuntime = path.join(root, 'empty-runtime');
  const outRoot = path.join(root, 'out');
  fs.mkdirSync(emptyRuntime, { recursive: true });
  fs.mkdirSync(outRoot, { recursive: true });

  await assert.rejects(
    () => exportArchive({ runtimeDir: emptyRuntime, outRoot, now: NOW }),
    (err) => err && err.code === 'EMPTY' && err.message === '没有可导出的存档数据，请先开始存档',
  );
  assert.deepStrictEqual(fs.readdirSync(outRoot), []);

  const fixture = makeFixture(t);
  await assert.rejects(
    () => exportArchive({ runtimeDir: fixture.runtime, outRoot, formats: ['pdf'], now: NOW }),
    /导出格式/,
  );
  await assert.rejects(
    () => exportArchive({ runtimeDir: fixture.runtime, outRoot, formats: [123], now: NOW }),
    /导出格式/,
  );
  await assert.rejects(
    () => exportArchive({ runtimeDir: fixture.runtime, outRoot, formats: 'zip', now: NOW }),
    /导出格式/,
  );

  const res = await exportArchive({ runtimeDir: fixture.runtime, outRoot, formats: [], now: NOW });
  assert.deepStrictEqual(res.formats, ['zip']);
  assert.strictEqual(res.files.length, 1);
  assert.strictEqual(res.files[0].format, 'zip');
});

test('malicious board commentId is sanitized without breaking export', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-export-malicious-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, 'runtime');
  const outRoot = path.join(root, 'out');
  fs.mkdirSync(outRoot, { recursive: true });
  put(runtime, 'out/2026/board/m1/meta.json', JSON.stringify({
    section: 'board',
    commentId: '//../../../../evil',
    author: 'X',
    floor: 1,
    postedAt: '2026-10-01T10:00:00+08:00',
    text: '恶意路径',
  }));
  put(runtime, 'out/2026/board/m1/card.png', PNG);

  const warnings = [];
  const { data, files } = walkStore(runtime, { onWarn: (msg) => warnings.push(msg) });
  assert.deepStrictEqual(data.counts, { feed: 0, album: 0, board: 1 });
  const board = data.board[0];
  assert.strictEqual(board.id, 'm1');
  assert.strictEqual(board.commentId, '__.._.._.._.._evil');
  assert.strictEqual(board.assets.card, '素材/2026/留言板/m__.._.._.._.._evil/卡片.png');
  assert.strictEqual(board.assets.meta, '素材/2026/留言板/m__.._.._.._.._evil/资料.json');
  assert.ok(warnings.some((m) => m.includes('commentId')));
  for (const f of files) {
    assert.ok(!f.target.startsWith('/'));
    assert.ok(!f.target.includes('\\'));
    assert.ok(!f.target.split('/').includes('..'));
  }

  const res = await exportArchive({ runtimeDir: runtime, outRoot, now: NOW });
  const entries = entriesOfZip(res.files[0].path);
  const names = entries.map((e) => e.name);
  assert.ok(names.every((n) => !n.split('/').includes('..') && !n.includes('\\')));
  assert.ok(names.includes(`存档/${board.assets.card}`));
  assert.ok(names.includes(`存档/${board.assets.meta}`));
  assert.ok(names.includes('存档/存档总览.html'));
  assert.ok(!fs.existsSync(path.join(root, 'evil')));
});

test('walkStore avoids target collisions when different dirs share feedId or albumId', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-export-collision-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, 'runtime');

  put(runtime, 'out/2026/feed/first/meta.json', JSON.stringify({
    feedId: 'same',
    postedAt: '2026-01-02T00:00:00+08:00',
    text: '第一条',
  }));
  put(runtime, 'out/2026/feed/first/card.png', PNG);
  put(runtime, 'out/2026/feed/second/meta.json', JSON.stringify({
    feedId: 'same',
    postedAt: '2026-01-01T00:00:00+08:00',
    text: '第二条',
  }));
  put(runtime, 'out/2026/feed/second/card.png', PNG);
  put(runtime, 'out/2026/feed/second/detail.png', PNG);

  for (const [dir, name, time] of [['a1', '相册一', '2026-01-02T00:00:00+08:00'], ['a2', '相册二', '2026-01-01T00:00:00+08:00']]) {
    put(runtime, `out/2026/album/${dir}/meta.json`, JSON.stringify({
      section: 'album',
      albumId: 'same',
      name,
      createTime: time,
      photos: [{ file: 'photos/001.jpg' }],
    }));
    put(runtime, `out/2026/album/${dir}/cover.jpg`, JPG);
    put(runtime, `out/2026/album/${dir}/photos/001.jpg`, JPG);
  }

  const warnings = [];
  const { data, files } = walkStore(runtime, { onWarn: (msg) => warnings.push(msg) });
  assert.deepStrictEqual(data.counts, { feed: 2, album: 2, board: 0 });
  const targets = files.map((f) => f.target);
  assert.strictEqual(new Set(targets).size, targets.length, 'files.target 必须唯一');
  assert.ok(warnings.filter((m) => m.includes('冲突')).length >= 2, '冲突应触发 onWarn');

  const feedByText = Object.fromEntries(data.feed.map((f) => [f.text, f]));
  assert.strictEqual(feedByText['第一条'].assets.card, '素材/2026/说说/same/卡片.png');
  assert.strictEqual(feedByText['第二条'].assets.card, '素材/2026/说说/second/卡片.png');
  assert.strictEqual(feedByText['第二条'].assets.detail, '素材/2026/说说/second/详情.png');
  for (const f of data.feed) {
    for (const t of [f.assets.card, f.assets.detail, f.assets.meta, ...f.assets.images]) {
      if (t) assert.ok(targets.includes(t), `assets 路径应在 files 中：${t}`);
    }
  }

  const albumTargets = data.albums.flatMap((a) => [
    a.assets.cover,
    a.assets.meta,
    ...a.assets.photos.map((p) => p.file),
  ]).filter(Boolean).sort();
  assert.deepStrictEqual(albumTargets, [
    '素材/2026/相册/a2/封面.jpg',
    '素材/2026/相册/a2/照片/001.jpg',
    '素材/2026/相册/a2/资料.json',
    '素材/2026/相册/same/封面.jpg',
    '素材/2026/相册/same/照片/001.jpg',
    '素材/2026/相册/same/资料.json',
  ].sort());
});

test('export removes its output folder when JSON serialization fails', async (t) => {
  const { runtime, outRoot } = makeFixture(t);
  const orig = JSON.stringify;
  JSON.stringify = function (value, ...args) {
    if (value && typeof value === 'object' && !Array.isArray(value) && value.schema === 1) {
      throw new Error('模拟序列化失败');
    }
    return orig.call(JSON, value, ...args);
  };
  try {
    await assert.rejects(
      () => exportArchive({ runtimeDir: runtime, outRoot, now: NOW }),
      /模拟序列化失败/,
    );
  } finally {
    JSON.stringify = orig;
  }
  assert.deepStrictEqual(fs.readdirSync(outRoot), []);
});
