'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildZip, writeZip, readZip } = require('../../src/export/zip');

test('zip stores utf8 names and round-trips compressed files', () => {
  const entries = [
    { name: '存档/存档总览.html', data: Buffer.from('<html>你好</html>') },
    { name: '存档/素材/图片.txt', data: Buffer.from('a'.repeat(500)) },
  ];
  const zip = buildZip(entries);
  const back = readZip(zip);
  const get = (n) => (back.find ? back.find((e) => e.name === n) : back.get(n));
  assert.strictEqual(get('存档/存档总览.html').data.toString('utf8'), '<html>你好</html>');
  assert.strictEqual(get('存档/素材/图片.txt').data.toString('utf8'), 'a'.repeat(500));
});

test('zip keeps directory entries empty and writes a readable file', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-zip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.zip');
  writeZip(file, [
    { name: '存档/', data: Buffer.from('ignored') },
    { name: '存档/空.txt', data: Buffer.alloc(0) },
  ]);
  const entries = readZip(fs.readFileSync(file));
  const get = (n) => entries.find((e) => e.name === n);
  assert.ok(get('存档/'));
  assert.strictEqual(get('存档/').data.length, 0);
  assert.strictEqual(get('存档/空.txt').data.length, 0);
});

test('zip rejects unsafe entry names', (t) => {
  const badNames = [
    '../evil',
    '/abs',
    'C:\\x',
    'C:/x',
    'a/../../evil',
    'a\\..\\b',
    '',
    'bad\0name',
  ];
  for (const name of badNames) {
    assert.throws(
      () => buildZip([{ name, data: Buffer.from('x') }]),
      (err) => err instanceof Error && /ZIP 条目名/.test(err.message),
      `应拒绝非法条目名 ${JSON.stringify(name)}`,
    );
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-zip-bad-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'bad.zip');
  assert.throws(
    () => writeZip(file, [{ name: '../evil', data: Buffer.from('x') }]),
    /ZIP 条目名/,
  );
  assert.ok(!fs.existsSync(file));
});
