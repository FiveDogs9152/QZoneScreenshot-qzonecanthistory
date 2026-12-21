'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { captureAlbums, isoFromUnix } = require('../../src/capture/album');
const { walkStore } = require('../../src/export/store');
const { SEL } = require('../../src/probe/frames');
const paths = require('../../src/store/paths');

const UIN = '1000000001';
const CREATE_TIME = 1700000000;
const PHOTO_FRAME = SEL.frames.photo;
const ALBUM_HTML = `<div class="mod-album" data-id="alb1" data-name="测试相册" data-desc="" data-total="3" data-createtime="${CREATE_TIME}" data-priv="1" data-allowaccess="1"><img class="js-cover-img" src="https://qpic.cn/cover.jpg?a=1&amp;b=2"></div>`;

function makeLog() {
  return {
    infos: [],
    warns: [],
    info(msg, extra) { this.infos.push({ msg, extra }); },
    warn(msg, extra) { this.warns.push({ msg, extra }); },
  };
}

function photoHtml(urls) {
  return urls.map((u) => `<img src="${u}">`).join('');
}

function makeFrame(html, clickable = false) {
  return {
    url: () => `https://user.qzone.qq.com/${UIN}${PHOTO_FRAME}`,
    content: async () => html,
    evaluate: async () => (clickable
      ? { found: true, disabled: false, clicked: true }
      : { found: false, disabled: true, clicked: false }),
  };
}

function tempEntries(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => n.startsWith('.qz-photos-'));
}

function makeHarness(photoContents, failUrl, opts = {}) {
  let pageCall = 0;
  const listFrame = makeFrame(ALBUM_HTML);
  const listPage = {
    goto: async () => {},
    waitForTimeout: async () => {},
    frames: () => [listFrame],
  };
  const closed = [];
  const context = {
    async newPage() {
      const html = photoContents[pageCall] !== undefined ? photoContents[pageCall] : '';
      pageCall++;
      const frame = makeFrame(html, Boolean(opts.clickable));
      return {
        goto: async () => {},
        waitForTimeout: async () => {},
        frames: () => [frame],
        close: async () => { closed.push(pageCall); },
      };
    },
    request: {
      async get(url) {
        if (failUrl && url === failUrl) {
          return { ok: () => false, status: () => 500, body: async () => Buffer.alloc(0), headers: () => ({}) };
        }
        const body = Buffer.from(url.includes('cover') ? 'cover-bytes' : `img:${url}`);
        return { ok: () => true, status: () => 200, body: async () => body, headers: () => ({ 'content-type': 'image/jpeg' }) };
      },
    },
  };
  return { context, listPage, closed };
}

const CFG = {
  uin: UIN,
  slow: 0.01,
  timing: { navTimeout: 2000, scrollRoundPause: [0, 0] },
  urls: { album: 'https://user.qzone.qq.com/{uin}/photo' },
};

test('isoFromUnix formats fixed +08:00 regardless of local timezone', () => {
  assert.strictEqual(isoFromUnix(CREATE_TIME), '2023-11-15T06:13:20+08:00');
});

test('full album capture prunes only after complete success and keeps old meta/photos on failure or cancel', async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-album-out-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const urls = [
    'https://photo.store.qq.com/psb?/abc/1.jpg',
    'https://photo.store.qq.com/psb?/abc/2.jpg',
    'https://photo.store.qq.com/psb?/abc/3.jpg',
  ];
  const iso = isoFromUnix(CREATE_TIME);
  const dir = paths.albumDir(out, iso, 'alb1');
  const photosDir = path.join(dir, 'photos');
  const metaFile = path.join(dir, 'meta.json');

  const first = makeHarness([photoHtml(urls)]);
  const log1 = makeLog();
  const r1 = await captureAlbums(first.context, first.listPage, CFG, out, log1, { mode: 'full' });
  assert.strictEqual(r1.length, 1);
  assert.strictEqual(r1[0].photos, 3);
  assert.deepStrictEqual(fs.readdirSync(photosDir).sort(), ['001.jpg', '002.jpg', '003.jpg']);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '001.jpg'), 'utf8'), `img:${urls[0]}`);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '002.jpg'), 'utf8'), `img:${urls[1]}`);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '003.jpg'), 'utf8'), `img:${urls[2]}`);
  assert.deepStrictEqual(tempEntries(dir), []);
  const meta1 = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  assert.deepStrictEqual(meta1.photos.map((p) => p.file), ['photos/001.jpg', 'photos/002.jpg', 'photos/003.jpg']);
  assert.strictEqual(meta1.artifacts.cover, 'cover.jpg');
  assert.strictEqual(meta1.artifacts.photosDir, 'photos');
  assert.strictEqual(meta1.artifacts.meta, 'meta.json');
  assert.strictEqual(meta1.photoMode, 'full');
  assert.strictEqual(first.closed.length, 1);
  const metaRaw1 = fs.readFileSync(metaFile, 'utf8');

  // 模拟上一次遗留文件与子目录；第二次第 2 张下载失败：暂存文件不提交，旧 meta 和全部旧原图字节保持不变
  fs.writeFileSync(path.join(photosDir, 'stale.jpg'), 'old');
  fs.mkdirSync(path.join(photosDir, 'keepdir'));
  fs.writeFileSync(path.join(photosDir, 'keepdir', 'note.txt'), 'keep');
  const second = makeHarness([photoHtml(urls)], urls[1]);
  const log2 = makeLog();
  const r2 = await captureAlbums(second.context, second.listPage, CFG, out, log2, { mode: 'full' });
  assert.strictEqual(r2.length, 1);
  assert.strictEqual(r2[0].photos, 3);
  assert.strictEqual(fs.readFileSync(metaFile, 'utf8'), metaRaw1);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(metaFile, 'utf8')).photos.map((p) => p.file),
    ['photos/001.jpg', 'photos/002.jpg', 'photos/003.jpg']);
  assert.deepStrictEqual(fs.readdirSync(photosDir).filter((n) => n !== 'keepdir').sort(),
    ['001.jpg', '002.jpg', '003.jpg', 'stale.jpg']);
  // 第三次原本会写进 002.jpg 的照片必须留在暂存区并被丢弃，不能覆盖旧 002.jpg
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '001.jpg'), 'utf8'), `img:${urls[0]}`);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '002.jpg'), 'utf8'), `img:${urls[1]}`);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '003.jpg'), 'utf8'), `img:${urls[2]}`);
  assert.strictEqual(fs.existsSync(path.join(photosDir, 'keepdir', 'note.txt')), true);
  assert.deepStrictEqual(tempEntries(dir), []);
  assert.ok(log2.warns.some((w) => w.msg === '相册照片下载失败'));
  assert.ok(log2.warns.some((w) => w.msg === '相册原图采集未完整完成，保留旧 meta 与旧照片引用，不清理旧文件'
    && w.extra.failed === 1 && w.extra.keptOldMeta === true && w.extra.cancelled === false));
  assert.strictEqual(log2.warns.some((w) => w.msg === '清理未引用的旧相册照片'), false);
  assert.strictEqual(second.closed.length, 1);

  // 取消：同样保留旧 meta 与旧文件
  let stopCalls = 0;
  const cancelled = makeHarness([photoHtml(urls)]);
  const logCancel = makeLog();
  const rCancel = await captureAlbums(cancelled.context, cancelled.listPage, CFG, out, logCancel, {
    mode: 'full',
    shouldStop: () => { stopCalls++; return stopCalls >= 2; },
  });
  assert.strictEqual(rCancel.length, 1);
  assert.strictEqual(rCancel[0].photos, 3);
  assert.strictEqual(fs.readFileSync(metaFile, 'utf8'), metaRaw1);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '002.jpg'), 'utf8'), `img:${urls[1]}`);
  assert.strictEqual(fs.existsSync(path.join(photosDir, '003.jpg')), true);
  assert.deepStrictEqual(tempEntries(dir), []);
  assert.ok(logCancel.warns.some((w) => w.msg === '相册原图采集未完整完成，保留旧 meta 与旧照片引用，不清理旧文件'
    && w.extra.cancelled === true && w.extra.keptOldMeta === true));
  assert.strictEqual(logCancel.warns.some((w) => w.msg === '清理未引用的旧相册照片'), false);

  // 第三次完整成功且换成新列表：才用暂存文件替换 001/002 并清理旧文件
  const newUrls = [
    'https://photo.store.qq.com/psb?/new/one.jpg',
    'https://photo.store.qq.com/psb?/new/two.jpg',
  ];
  const third = makeHarness([photoHtml(newUrls)]);
  const log3 = makeLog();
  const r3 = await captureAlbums(third.context, third.listPage, CFG, out, log3, { mode: 'full' });
  assert.strictEqual(r3.length, 1);
  assert.strictEqual(r3[0].photos, 2);
  const meta3 = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  assert.deepStrictEqual(meta3.photos.map((p) => p.file), ['photos/001.jpg', 'photos/002.jpg']);
  assert.deepStrictEqual(meta3.photos.map((p) => p.sourceUrl), newUrls);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '001.jpg'), 'utf8'), `img:${newUrls[0]}`);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '002.jpg'), 'utf8'), `img:${newUrls[1]}`);
  const entries3 = fs.readdirSync(photosDir, { withFileTypes: true });
  assert.deepStrictEqual(entries3.filter((e) => e.isFile()).map((e) => e.name).sort(), ['001.jpg', '002.jpg']);
  assert.strictEqual(entries3.some((e) => e.isDirectory() && e.name === 'keepdir'), true);
  assert.strictEqual(fs.existsSync(path.join(photosDir, '003.jpg')), false);
  assert.strictEqual(fs.existsSync(path.join(photosDir, 'stale.jpg')), false);
  assert.deepStrictEqual(tempEntries(dir), []);
  assert.ok(log3.warns.some((w) => w.msg === '清理未引用的旧相册照片' && w.extra.removed === 2));
  assert.strictEqual(third.closed.length, 1);
});

test('full capture without old photos commits only successful staged files on failure and keeps other files', async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-album-partial-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const urls = [
    'https://photo.store.qq.com/psb?/abc/1.jpg',
    'https://photo.store.qq.com/psb?/abc/2.jpg',
    'https://photo.store.qq.com/psb?/abc/3.jpg',
  ];
  const dir = paths.albumDir(out, isoFromUnix(CREATE_TIME), 'alb1');
  const photosDir = path.join(dir, 'photos');
  const metaFile = path.join(dir, 'meta.json');
  fs.mkdirSync(photosDir, { recursive: true });
  fs.writeFileSync(path.join(photosDir, 'stale.jpg'), 'keep');

  const fixture = makeHarness([photoHtml(urls)], urls[1]);
  const log = makeLog();
  const results = await captureAlbums(fixture.context, fixture.listPage, CFG, out, log, { mode: 'full' });
  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].photos, 2);
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  assert.strictEqual(meta.photoMode, 'full');
  assert.deepStrictEqual(meta.photos.map((p) => p.file), ['photos/001.jpg', 'photos/002.jpg']);
  assert.deepStrictEqual(meta.photos.map((p) => p.sourceUrl), [urls[0], urls[2]]);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '001.jpg'), 'utf8'), `img:${urls[0]}`);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '002.jpg'), 'utf8'), `img:${urls[2]}`);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, 'stale.jpg'), 'utf8'), 'keep');
  assert.deepStrictEqual(tempEntries(dir), []);
  assert.ok(log.warns.some((w) => w.msg === '相册原图采集未完整完成，已按部分结果处理，不清理旧文件'
    && w.extra.keptOldMeta === false && w.extra.failed === 1));
});

test('full capture rolls back replaced photos when committing staged files fails mid-way', async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-album-rollback-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const urls = [
    'https://photo.store.qq.com/psb?/abc/1.jpg',
    'https://photo.store.qq.com/psb?/abc/2.jpg',
  ];
  const dir = paths.albumDir(out, isoFromUnix(CREATE_TIME), 'alb1');
  const photosDir = path.join(dir, 'photos');
  const metaFile = path.join(dir, 'meta.json');
  const first = makeHarness([photoHtml(urls)]);
  await captureAlbums(first.context, first.listPage, CFG, out, makeLog(), { mode: 'full' });
  const metaRaw = fs.readFileSync(metaFile, 'utf8');
  // 预先占住第 3 个目标文件名目录，令本次 3 张照片提交在最后一步失败，验证前两张已替换文件回滚
  fs.mkdirSync(path.join(photosDir, '003.jpg'));

  const newUrls = [
    'https://photo.store.qq.com/psb?/new/one.jpg',
    'https://photo.store.qq.com/psb?/new/two.jpg',
    'https://photo.store.qq.com/psb?/new/three.jpg',
  ];
  const second = makeHarness([photoHtml(newUrls)]);
  const log = makeLog();
  const results = await captureAlbums(second.context, second.listPage, CFG, out, log, { mode: 'full' });
  assert.strictEqual(results[0].photos, 2);
  assert.strictEqual(fs.readFileSync(metaFile, 'utf8'), metaRaw);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '001.jpg'), 'utf8'), `img:${urls[0]}`);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '002.jpg'), 'utf8'), `img:${urls[1]}`);
  assert.deepStrictEqual(tempEntries(dir), []);
  assert.ok(log.warns.some((w) => w.msg === '相册照片提交失败'));
  assert.ok(log.warns.some((w) => w.msg === '相册原图采集未完整完成，保留旧 meta 与旧照片引用，不清理旧文件'
    && w.extra.error === true && w.extra.keptOldMeta === true));
});

test('full capture marks repeated unchanged photo pages as incomplete and keeps old meta', async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-album-unchanged-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const urls = ['https://photo.store.qq.com/psb?/abc/1.jpg'];
  const dir = paths.albumDir(out, isoFromUnix(CREATE_TIME), 'alb1');
  const metaFile = path.join(dir, 'meta.json');
  const photosDir = path.join(dir, 'photos');

  const first = makeHarness([photoHtml(urls)]);
  await captureAlbums(first.context, first.listPage, CFG, out, makeLog(), { mode: 'full' });
  const metaRaw = fs.readFileSync(metaFile, 'utf8');

  const repeat = makeHarness([photoHtml(urls)], null, { clickable: true });
  const log = makeLog();
  const results = await captureAlbums(repeat.context, repeat.listPage, CFG, out, log, { mode: 'full' });
  assert.strictEqual(results[0].photos, 1);
  assert.strictEqual(fs.readFileSync(metaFile, 'utf8'), metaRaw);
  assert.strictEqual(fs.readFileSync(path.join(photosDir, '001.jpg'), 'utf8'), `img:${urls[0]}`);
  assert.deepStrictEqual(tempEntries(dir), []);
  assert.ok(log.warns.some((w) => w.msg === '相册原图采集未完整完成，保留旧 meta 与旧照片引用，不清理旧文件'
    && w.extra.incomplete === true && w.extra.keptOldMeta === true));
});

test('info and cover modes keep archived photos/ files and meta references without pruning', async (t) => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-album-rt-'));
  t.after(() => fs.rmSync(runtimeDir, { recursive: true, force: true }));
  const out = path.join(runtimeDir, 'out');
  fs.mkdirSync(out, { recursive: true });
  const urls = [
    'https://photo.store.qq.com/psb?/abc/1.jpg',
    'https://photo.store.qq.com/psb?/abc/2.jpg',
    'https://photo.store.qq.com/psb?/abc/3.jpg',
  ];
  const iso = isoFromUnix(CREATE_TIME);
  const dir = paths.albumDir(out, iso, 'alb1');
  const photosDir = path.join(dir, 'photos');
  const metaFile = path.join(dir, 'meta.json');

  const full = makeHarness([photoHtml(urls)]);
  await captureAlbums(full.context, full.listPage, CFG, out, makeLog(), { mode: 'full' });
  const filesBefore = fs.readdirSync(photosDir).sort();
  assert.deepStrictEqual(filesBefore, ['001.jpg', '002.jpg', '003.jpg']);
  const fullMeta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  const oldPhotos = fullMeta.photos;
  assert.deepStrictEqual(oldPhotos.map((p) => p.sourceUrl), urls);

  const info = makeHarness([]);
  const logInfo = makeLog();
  const rInfo = await captureAlbums(info.context, info.listPage, CFG, out, logInfo, { mode: 'info' });
  assert.strictEqual(rInfo.length, 1);
  assert.strictEqual(rInfo[0].photos, 3);
  const metaInfo = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  assert.strictEqual(metaInfo.photoMode, 'full');
  assert.deepStrictEqual(metaInfo.photos, oldPhotos);
  assert.strictEqual(metaInfo.artifacts.photosDir, 'photos');
  assert.strictEqual(metaInfo.name, '测试相册');
  assert.ok(metaInfo.capturedAt);
  assert.deepStrictEqual(fs.readdirSync(photosDir).sort(), filesBefore);
  assert.strictEqual(logInfo.warns.some((w) => w.msg === '清理未引用的旧相册照片'), false);
  assert.strictEqual(info.closed.length, 0);

  const cover = makeHarness([]);
  const logCover = makeLog();
  const rCover = await captureAlbums(cover.context, cover.listPage, CFG, out, logCover, { mode: 'cover' });
  assert.strictEqual(rCover.length, 1);
  assert.strictEqual(rCover[0].photos, 3);
  assert.ok(rCover[0].bytes > 0);
  const metaCover = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  assert.strictEqual(metaCover.photoMode, 'full');
  assert.deepStrictEqual(metaCover.photos, oldPhotos);
  assert.strictEqual(metaCover.artifacts.photosDir, 'photos');
  assert.strictEqual(fs.existsSync(path.join(dir, 'cover.jpg')), true);
  assert.deepStrictEqual(fs.readdirSync(photosDir).sort(), filesBefore);
  assert.strictEqual(logCover.warns.some((w) => w.msg === '清理未引用的旧相册照片'), false);
  assert.strictEqual(cover.closed.length, 0);

  // 导出索引仍能通过 meta.photos 找到 3 张原图及其 sourceUrl
  const { data, files } = walkStore(runtimeDir);
  assert.strictEqual(data.albums.length, 1);
  const exported = data.albums[0];
  assert.strictEqual(exported.photos.length, 3);
  // 导出侧会脱敏 URL（QZone 把路径放在 query 里，sk 等签名参数必须丢掉），
  // 这里只断言"3 张原图仍可定位"，不要求保留原始签名链接。
  assert.strictEqual(exported.photos.every((p) => p.sourceUrl.startsWith('https://photo.store.qq.com/psb')), true);
  assert.strictEqual(exported.assets.photos.length, 3);
  assert.strictEqual(exported.assets.photos.every((p) => p.sourceUrl.startsWith('https://photo.store.qq.com/psb')), true);
  assert.strictEqual(files.filter((f) => f.source && f.source.includes(`${path.sep}photos${path.sep}`)).length, 3);

  // 无旧照片时行为不变：info/cover 仍写空 photos 与 photosDir=null
  const freshOut = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-album-fresh-'));
  t.after(() => fs.rmSync(freshOut, { recursive: true, force: true }));
  const freshInfo = makeHarness([]);
  const rFresh = await captureAlbums(freshInfo.context, freshInfo.listPage, CFG, freshOut, makeLog(), { mode: 'info' });
  assert.strictEqual(rFresh.length, 1);
  assert.strictEqual(rFresh[0].photos, 0);
  const freshMeta = JSON.parse(fs.readFileSync(path.join(paths.albumDir(freshOut, iso, 'alb1'), 'meta.json'), 'utf8'));
  assert.strictEqual(freshMeta.photoMode, 'info');
  assert.deepStrictEqual(freshMeta.photos, []);
  assert.strictEqual(freshMeta.artifacts.photosDir, null);
});
