'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { exportArchive } = require('../../src/export');

function put(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof obj === 'string' || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj));
}

function makeRuntime(t) {
  const rt = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-fmt-'));
  t.after(() => fs.rmSync(rt, { recursive: true, force: true }));
  const feedDir = path.join(rt, 'out/2026/feed/f1');
  put(path.join(feedDir, 'meta.json'), {
    schemaVersion: 2, section: 'feed', feedId: 'f1', uin: '1', text: 'hi',
    postedTime: { at: '2026-11-03T06:09:00+08:00', raw: '2026-11-03', precision: 'minute', source: 'absolute', origin: 'feed-list', assumed: false, referenceAt: null },
    completeness: 'complete', issues: [], comments: [],
  });
  put(path.join(feedDir, 'card.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return { rt, outRoot: path.join(rt, 'exports') };
}

test('single format over limit is skipped while zip still succeeds', async (t) => {
  const { rt, outRoot } = makeRuntime(t);
  // 2MB 图片 + 上限 1MB：单文件必须 skipped，ZIP 不受影响
  put(path.join(rt, 'out/2026/feed/f1/imgs/big.jpg'), Buffer.alloc(2 * 1024 * 1024));
  fs.writeFileSync(path.join(rt, 'settings.json'), JSON.stringify({
    exportFormats: ['zip', 'single', 'json'],
    export: { singleMaxMediaMB: 1 },
  }));

  const r = await exportArchive({ runtimeDir: rt, outRoot, formats: ['zip', 'single', 'json'], now: '2026-12-15T10:00:00+08:00' });

  const byFormat = Object.fromEntries(r.formatResults.map((x) => [x.format, x]));
  assert.equal(byFormat.zip.status, 'success');
  assert.equal(byFormat.single.status, 'skipped');
  assert.equal(byFormat.single.reason, 'single_media_over_limit');
  assert.equal(byFormat.json.status, 'success');
  assert.equal(r.status, 'partial');
  // 成功的产物必须还在盘上，且没有留下单文件的半成品
  assert.ok(fs.existsSync(byFormat.zip.path));
  assert.ok(fs.existsSync(byFormat.json.path));
  assert.deepStrictEqual(fs.readdirSync(r.folder).filter((n) => n.includes('单文件')), []);
});

test('formatResults reports success when every format works', async (t) => {
  const { rt, outRoot } = makeRuntime(t);
  const r = await exportArchive({ runtimeDir: rt, outRoot, formats: ['zip', 'single', 'json'], now: '2026-12-15T10:00:00+08:00' });
  assert.deepStrictEqual(r.formatResults.map((x) => [x.format, x.status]), [
    ['zip', 'success'], ['single', 'success'], ['json', 'success'],
  ]);
  assert.equal(r.status, 'success');
  assert.equal(r.files.length, 3);
});
