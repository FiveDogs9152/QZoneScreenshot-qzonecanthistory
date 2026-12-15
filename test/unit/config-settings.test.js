'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const settings = require('../../src/store/settings');
const config = require('../../src/config');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('defaults: zip only, album full, autoExport true', () => {
  const s = settings.normalize({});
  assert.deepStrictEqual(s.exportFormats, ['zip']);
  assert.strictEqual(s.albumMode, 'full');
  assert.strictEqual(s.autoExport, true);
  assert.deepStrictEqual(s.account, { uin: null, loginAt: null });
  assert.strictEqual(s.outputDir, null);
});

test('normalizeFormats keeps canonical order and is lenient on empty/invalid input', () => {
  assert.deepStrictEqual(settings.normalizeFormats(['json', 'bad', 'zip', 'single', 'zip']), ['zip', 'single', 'json']);
  assert.deepStrictEqual(settings.normalizeFormats([]), ['zip']);
  assert.deepStrictEqual(settings.normalizeFormats(['bad']), ['zip']);
  assert.deepStrictEqual(settings.normalizeFormats(null), ['zip']);
  assert.deepStrictEqual(settings.normalizeFormats('zip'), ['zip']);
});

test('normalize sanitizes fields and merges account', () => {
  const s = settings.normalize({
    outputDir: '  存到别处  ',
    account: { uin: '123456' },
    albumMode: 'weird',
    slow: 0,
    exportFormats: ['json', 'nope'],
    autoExport: false,
  });
  assert.strictEqual(s.outputDir, '存到别处');
  assert.deepStrictEqual(s.account, { uin: '123456', loginAt: null });
  assert.strictEqual(s.albumMode, 'full');
  assert.strictEqual(s.slow, 1);
  assert.deepStrictEqual(s.exportFormats, ['json']);
  assert.strictEqual(s.autoExport, false);
  assert.strictEqual(settings.normalize({ slow: 2, albumMode: 'info' }).slow, 2);
  assert.strictEqual(settings.normalize({ slow: 2, albumMode: 'info' }).albumMode, 'info');
  assert.strictEqual(settings.normalize({ outputDir: '   ' }).outputDir, null);
});

test('save/load round trip in temp runtime dir', (t) => {
  const dir = tempDir(t);
  const saved = settings.save({
    outputDir: ' D:/out ',
    albumMode: 'cover',
    slow: 2,
    exportFormats: ['json', 'zip'],
    autoExport: false,
    account: { uin: '123456' },
  }, dir);

  assert.strictEqual(settings.file(dir), path.join(dir, 'settings.json'));
  assert.strictEqual(saved.outputDir, 'D:/out');
  assert.strictEqual(saved.albumMode, 'cover');
  assert.deepStrictEqual(saved.account, { uin: '123456', loginAt: null });
  const loaded = settings.load(dir);
  assert.deepStrictEqual(loaded, saved);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(settings.file(dir), 'utf8')), saved);
  assert.strictEqual(fs.existsSync(`${settings.file(dir)}.tmp`), false);

  const next = settings.save({ account: { loginAt: '2026-12-15T00:00:00.000Z' } }, dir);
  assert.deepStrictEqual(next.account, { uin: '123456', loginAt: '2026-12-15T00:00:00.000Z' });
  assert.strictEqual(next.albumMode, 'cover');
  assert.deepStrictEqual(settings.load(dir), next);
});

test('load falls back to defaults when missing or corrupt', (t) => {
  const dir = tempDir(t);
  assert.deepStrictEqual(settings.load(dir), settings.normalize({}));
  fs.writeFileSync(settings.file(dir), '{broken', 'utf8');
  assert.deepStrictEqual(settings.load(dir), settings.normalize({}));
});

test('hasCookies checks only the runtime dir', (t) => {
  const dir = tempDir(t);
  assert.strictEqual(settings.hasCookies(dir), false);
  fs.writeFileSync(path.join(dir, 'cookies.json'), '[]', 'utf8');
  assert.strictEqual(settings.hasCookies(dir), true);
});

test('resolveOutDir default and relative override', (t) => {
  const dir = tempDir(t);
  assert.strictEqual(settings.resolveOutDir(settings.normalize({}), dir), config.DEFAULT_OUT_DIR);
  assert.strictEqual(
    settings.resolveOutDir(settings.normalize({ outputDir: '相对目录' }), dir),
    path.resolve(config.RELEASE_ROOT, '相对目录'),
  );
  const abs = path.join(dir, 'absolute-out');
  assert.strictEqual(
    settings.resolveOutDir(settings.normalize({ outputDir: abs }), dir),
    path.resolve(abs),
  );
});
