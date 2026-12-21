'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { captureAlbumFull, commitAlbumStage, stableSafe } = require('../../src/capture/album-full');
const { SEL } = require('../../src/probe/frames');

const UIN = '1000000001';
const PHOTO_FRAME = SEL.frames.photo;

// 真实魔数，过 downloadMedia 的容器嗅探
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 0x11)]);
const MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom', 'latin1'),
  Buffer.alloc(32, 0x22),
]);

function makeLog() {
  return {
    infos: [], warns: [],
    info(msg, extra) { this.infos.push({ msg, extra }); },
    warn(msg, extra) { this.warns.push({ msg, extra }); },
  };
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

function makeContext(html, opts = {}) {
  const closed = [];
  const context = {
    async newPage() {
      const frame = makeFrame(html, Boolean(opts.clickable));
      return {
        goto: async () => {},
        waitForTimeout: async () => {},
        frames: () => [frame],
        close: async () => { closed.push(1); },
      };
    },
  };
  return { context, closed };
}

function bytesFetch(map) {
  return async (url) => {
    if (map[url] === undefined) {
      return { ok: false, status: 404, headers: new Map([['content-type', 'text/html']]), arrayBuffer: async () => Buffer.alloc(0), body: null };
    }
    const body = map[url];
    return {
      ok: true,
      status: 200,
      headers: new Map([['content-type', url.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg']]),
      arrayBuffer: async () => body,
      body: null,
    };
  };
}

const CFG = {
  uin: UIN,
  slow: 0.01,
  timing: { navTimeout: 2000, scrollRoundPause: [0, 0] },
};

function stageOf(dir) {
  const stage = path.join(dir, 'stage');
  fs.mkdirSync(stage, { recursive: true });
  return stage;
}

test('captureAlbumFull downloads photos, progressive video and poster into stage', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-full-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const photoA = 'https://photo.store.qq.com/psb?/a/1.jpg';
  const photoB = 'https://photo.store.qq.com/psb?/a/2.jpg';
  const videoUrl = 'https://video.qq.com/v/abc.mp4';
  const posterUrl = 'https://photo.store.qq.com/psb?/poster/p.jpg';
  const html = [
    `<img src="${photoA}">`,
    `<img src="${photoB}">`,
    `<video src="${videoUrl}" poster="${posterUrl}"></video>`,
    '<a href="https://video.qq.com/live/x.m3u8">直播</a>',
    `<img src="https://photo.store.qq.com/avatar/a.jpg">`,
  ].join('');

  const { context, closed } = makeContext(html);
  const stageRoot = stageOf(dir);
  const r = await captureAlbumFull(context, CFG, { albumId: 'a1', albumUrl: 'https://x/photo/a1', name: 'x' }, dir, makeLog(), {
    stageRoot,
    downloadFetch: bytesFetch({ [photoA]: JPEG, [photoB]: JPEG, [videoUrl]: MP4, [posterUrl]: JPEG }),
  });

  assert.deepStrictEqual(r.photos.map((p) => p.file), ['photos/001.jpg', 'photos/002.jpg']);
  assert.strictEqual(r.videos.length, 1);
  assert.match(r.videos[0].file, /^videos\/vid_[0-9a-f]{16}\.mp4$/);
  assert.strictEqual(r.videos[0].poster, r.posters[0].file);
  assert.match(r.posters[0].file, /^posters\/vid_[0-9a-f]{16}\.jpg$/);
  assert.strictEqual(r.complete, true); // 只有 media_unsupported warning，没有 blocking
  assert.ok(r.unknownMedia.length >= 1);
  assert.strictEqual(r.failed, 0);
  assert.strictEqual(r.cancelled, false);
  assert.strictEqual(r.issues.every((i) => i.severity !== 'blocking'), true);
  assert.strictEqual(closed.length, 1);
});

test('captureAlbumFull marks blocking issue and not complete when a photo fails', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-full-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const okUrl = 'https://photo.store.qq.com/psb?/a/1.jpg';
  const badUrl = 'https://photo.store.qq.com/psb?/a/missing.jpg';
  const { context } = makeContext(`<img src="${okUrl}"><img src="${badUrl}">`);
  const r = await captureAlbumFull(context, CFG, { albumId: 'a1', albumUrl: 'https://x/photo/a1' }, dir, makeLog(), {
    stageRoot: stageOf(dir),
    downloadFetch: bytesFetch({ [okUrl]: JPEG }),
  });
  assert.strictEqual(r.photos.length, 1);
  assert.strictEqual(r.failed, 1);
  assert.strictEqual(r.complete, false);
  assert.ok(r.issues.some((i) => i.severity === 'blocking' && i.retryable === true));
});

test('captureAlbumFull stops on shouldStop and reports cancelled', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-full-cancel-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const u1 = 'https://photo.store.qq.com/psb?/a/1.jpg';
  const u2 = 'https://photo.store.qq.com/psb?/a/2.jpg';
  const { context } = makeContext(`<img src="${u1}"><img src="${u2}">`);
  let calls = 0;
  const r = await captureAlbumFull(context, CFG, { albumId: 'a1', albumUrl: 'https://x/photo/a1' }, dir, makeLog(), {
    stageRoot: stageOf(dir),
    downloadFetch: bytesFetch({ [u1]: JPEG, [u2]: JPEG }),
    shouldStop: () => { calls++; return calls >= 2; },
  });
  assert.strictEqual(r.cancelled, true);
  assert.strictEqual(r.stopReason, 'cancelled');
  assert.strictEqual(r.complete, false);
});

test('commitAlbumStage places media and rolls back on failure', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-commit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stageRoot = stageOf(dir);
  fs.mkdirSync(path.join(stageRoot, 'photos'), { recursive: true });
  fs.writeFileSync(path.join(stageRoot, 'photos', '001.jpg'), 'new1');

  // 目标位置被同名目录占住 → rename 失败 → 回滚
  fs.mkdirSync(path.join(dir, 'photos', '002.jpg'), { recursive: true });
  fs.writeFileSync(path.join(stageRoot, 'photos', '002.jpg'), 'new2');

  const items = {
    photos: [{ file: 'photos/001.jpg' }, { file: 'photos/002.jpg' }],
    videos: [], posters: [],
  };
  assert.throws(() => commitAlbumStage(dir, stageRoot, items, makeLog(), 'a1', null));
  assert.strictEqual(fs.existsSync(path.join(dir, 'photos', '001.jpg')), false);

  // 去掉障碍后应成功落盘并调用 prune
  fs.rmSync(path.join(dir, 'photos', '002.jpg'), { recursive: true, force: true });
  let pruned = 0;
  commitAlbumStage(dir, stageRoot, items, makeLog(), 'a1', () => { pruned++; });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'photos', '001.jpg'), 'utf8'), 'new1');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'photos', '002.jpg'), 'utf8'), 'new2');
  assert.strictEqual(pruned, 1);
});

test('stableSafe keeps ids filesystem-safe', () => {
  const evil = stableSafe('../../evil');
  assert.strictEqual(evil.includes('/'), false);
  assert.strictEqual(evil.includes('\\'), false);
  assert.strictEqual(evil.includes('..'), false);
  assert.strictEqual(stableSafe('vid_abc123'), 'vid_abc123');
  assert.strictEqual(stableSafe(''), 'vid');
});
