'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  collectReferences, rebuildIntegrity, writeIntegrity, readIntegrity,
} = require('../../src/store/integrity');

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeMeta(root, rel, meta) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(meta));
}

function writeFile(root, rel, content = Buffer.from([1])) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** 临时替换 fs.statSync（integrity.js 通过同一个 fs 模块对象调用），结束后恢复 */
function withPatchedStat(fn, body) {
  const saved = fs.statSync;
  fs.statSync = fn;
  try { return body(); } finally { fs.statSync = saved; }
}

// ---------- 计划 Step 1 的三个用例（原样） ----------

test('collectReferences reads v2 meta only and skips paths outside store', () => {
  const refs = collectReferences({
    schemaVersion: 2, section: 'feed', artifacts: { detail: 'detail.png' },
    files: [{ rel: '素材/a.jpg', kind: 'image' }, { rel: '', kind: 'image' }],
  });
  assert.deepEqual(refs.map((r) => r.rel), ['detail.png', '素材/a.jpg']);
  assert.deepEqual(collectReferences({ schemaVersion: 1, artifacts: { detail: 'detail.png' } }), []);
});

test('rebuildIntegrity counts missing refs, gives legacy no false alarm and writes readable cache', (t) => {
  const root = tmpDir(t, 'qz-int-');
  const runtime = path.join(root, 'runtime');
  const out = path.join(root, 'out');
  fs.mkdirSync(path.join(out, '2026/feed/f1/imgs'), { recursive: true });
  fs.writeFileSync(path.join(out, '2026/feed/f1/card.png'), Buffer.from([1]));
  fs.writeFileSync(path.join(out, '2026/feed/f1/imgs/001.jpg'), Buffer.from([1, 2]));
  writeMeta(out, '2026/feed/f1/meta.json', {
    schemaVersion: 2, section: 'feed', status: 'complete', completeness: 'complete',
    files: [{ rel: 'imgs/001.jpg', kind: 'image' }, { rel: 'imgs/002.jpg', kind: 'image' }],
    artifacts: { card: 'card.png', detail: null },
  });
  writeMeta(out, '2025/feed/old/meta.json', { schemaVersion: 1, section: 'feed', status: 'captured', artifacts: { detail: 'detail.png' } });
  const report = rebuildIntegrity({ storeRoot: out, runtimeDir: runtime, now: '2026-12-15T00:00:00Z' });
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.refs.total, 2);
  assert.equal(report.refs.missing, 1);
  assert.equal(report.refs.unverified, 0);
  assert.deepEqual(report.bySection.feed, { metas: 2, total: 2, missing: 1, unverified: 0, legacy: 1 });
  assert.equal(readIntegrity(runtime).refs.missing, 1);
});

test('readIntegrity returns null for corrupt cache', (t) => {
  const runtime = tmpDir(t, 'qz-int2-');
  fs.writeFileSync(path.join(runtime, 'integrity.json'), '{bad');
  assert.equal(readIntegrity(runtime), null);
});

// ---------- collectReferences：拒绝与接受 ----------

test('collectReferences 拒绝绝对路径、URL、穿越与控制字符', () => {
  const bad = [
    '', '/abs/path', '//evil.com/x', 'http://x/y', '../escape',
    'a/../../b', 'a\0b.jpg', 'C:\\win\\path', 'javascript:alert(1)',
    'data:image/png;base64,AAA', 'a/%2e%2e/b',
  ];
  for (const rel of bad) {
    const refs = collectReferences({ schemaVersion: 2, files: [{ rel, kind: 'image' }] });
    assert.deepEqual(refs, [], `应拒绝：${JSON.stringify(rel)}`);
  }
});

test('collectReferences 接受归档内相对引用并归一 ./ 前缀', () => {
  const refs = collectReferences({
    schemaVersion: 2,
    files: [
      { rel: '素材/a.jpg', kind: 'image' },
      { rel: './imgs/001.jpg', kind: 'image' },
      { rel: 'a/b/c.png', kind: 'image' },
    ],
  });
  assert.deepEqual(refs.map((r) => r.rel), ['素材/a.jpg', 'imgs/001.jpg', 'a/b/c.png']);
});

test('collectReferences 覆盖 meta v2 全部媒体字段并去重', () => {
  const refs = collectReferences({
    schemaVersion: 2,
    section: 'album',
    artifacts: { cover: 'cover.jpg', detail: null },
    cover: 'cover.jpg',
    files: [{ rel: 'photos/001.jpg', kind: 'image' }],
    photos: [{ file: 'photos/001.jpg' }, { file: 'photos/002.jpg' }],
    videos: [{ file: 'videos/001.mp4', poster: 'posters/001.jpg' }],
    feedVideos: [{ poster: 'videos/001-poster.jpg' }],
  });
  assert.deepEqual(refs.map((r) => r.rel), [
    'cover.jpg', 'photos/001.jpg', 'photos/002.jpg',
    'videos/001.mp4', 'posters/001.jpg', 'videos/001-poster.jpg',
  ]);
  assert.equal(refs.find((r) => r.rel === 'videos/001.mp4').kind, 'video');
  assert.equal(refs.find((r) => r.rel === 'videos/001-poster.jpg').kind, 'image');
});

// ---------- rebuildIntegrity：缺失 / 未核实 / 空文件 ----------

test('空文件算 missing 且 issue message 为「引用文件为空」', (t) => {
  const out = tmpDir(t, 'qz-int-empty-');
  writeFile(out, '2026/feed/f1/imgs/001.jpg', Buffer.from([1]));
  writeFile(out, '2026/feed/f1/imgs/002.jpg', Buffer.alloc(0));
  writeMeta(out, '2026/feed/f1/meta.json', {
    schemaVersion: 2, section: 'feed',
    files: [{ rel: 'imgs/001.jpg', kind: 'image' }, { rel: 'imgs/002.jpg', kind: 'image' }],
  });
  const report = rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' });
  assert.equal(report.refs.total, 2);
  assert.equal(report.refs.missing, 1);
  assert.equal(report.refs.unverified, 0);
  const issue = report.issues.find((i) => i.rel === 'imgs/002.jpg');
  assert.equal(issue.message, '引用文件为空');
  assert.equal(issue.severity, 'warning');
  assert.equal(issue.kind, 'integrity_ref');
  assert.equal(issue.section, 'feed');
  assert.equal(issue.meta, '2026/feed/f1/meta.json');
});

test('EACCES 算 unverified 而不是 missing', (t) => {
  const out = tmpDir(t, 'qz-int-eacces-');
  writeMeta(out, '2026/feed/f1/meta.json', {
    schemaVersion: 2, section: 'feed', files: [{ rel: 'imgs/001.jpg', kind: 'image' }],
  });
  const report = withPatchedStat(
    () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); },
    () => rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' }),
  );
  assert.equal(report.refs.total, 1);
  assert.equal(report.refs.missing, 0);
  assert.equal(report.refs.unverified, 1);
  assert.equal(report.bySection.feed.unverified, 1);
  assert.equal(report.issues[0].message, '引用文件未核实');
});

test('ENOTDIR 算 missing', (t) => {
  const out = tmpDir(t, 'qz-int-enotdir-');
  writeFile(out, '2026/feed/f1/notadir', Buffer.from([1]));
  writeMeta(out, '2026/feed/f1/meta.json', {
    schemaVersion: 2, section: 'feed', files: [{ rel: 'notadir/x.jpg', kind: 'image' }],
  });
  const report = withPatchedStat(
    () => { throw Object.assign(new Error('not a dir'), { code: 'ENOTDIR' }); },
    () => rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' }),
  );
  assert.equal(report.refs.missing, 1);
  assert.equal(report.refs.unverified, 0);
  assert.equal(report.issues[0].message, '引用文件缺失');
});

test('真实 ENOTDIR（中间路径是文件）也归 missing', (t) => {
  const out = tmpDir(t, 'qz-int-enotdir2-');
  writeFile(out, '2026/feed/f1/notadir', Buffer.from([1]));
  writeMeta(out, '2026/feed/f1/meta.json', {
    schemaVersion: 2, section: 'feed', files: [{ rel: 'notadir/x.jpg', kind: 'image' }],
  });
  const report = rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' });
  assert.equal(report.refs.missing, 1);
  assert.equal(report.refs.unverified, 0);
});

// ---------- rebuildIntegrity：section 兜底 / 损坏 meta / 缺 storeRoot ----------

test('未知 section 归入 feed 并产生 meta_section_unknown warning', (t) => {
  const out = tmpDir(t, 'qz-int-section-');
  writeFile(out, 'x/weird/001.jpg');
  writeMeta(out, 'x/weird/meta.json', {
    schemaVersion: 2, section: 'mystery', files: [{ rel: '001.jpg', kind: 'image' }],
  });
  const report = rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' });
  assert.equal(report.bySection.feed.metas, 1);
  assert.equal(report.bySection.feed.total, 1);
  assert.equal(report.bySection.album.metas, 0);
  const issue = report.issues.find((i) => i.kind === 'meta_section_unknown');
  assert.ok(issue, '必须有 meta_section_unknown issue');
  assert.equal(issue.severity, 'warning');
  assert.equal(issue.section, 'feed');
});

test('损坏的 meta.json 被跳过，不计入 metas 也不抛', (t) => {
  const out = tmpDir(t, 'qz-int-bad-');
  writeMeta(out, '2026/feed/ok/meta.json', {
    schemaVersion: 2, section: 'feed', files: [{ rel: 'a.jpg', kind: 'image' }],
  });
  writeFile(out, '2026/feed/ok/a.jpg');
  fs.mkdirSync(path.join(out, '2026/feed/broken'), { recursive: true });
  fs.writeFileSync(path.join(out, '2026/feed/broken/meta.json'), '{bad');
  const report = rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' });
  assert.equal(report.bySection.feed.metas, 1);
  assert.equal(report.refs.total, 1);
});

test('meta.json 是合法 JSON 但非对象（数字/数组）时跳过', (t) => {
  const out = tmpDir(t, 'qz-int-nonobj-meta-');
  writeFile(out, '2026/feed/num/001.jpg');
  fs.writeFileSync(path.join(out, '2026/feed/num/meta.json'), '42');
  fs.mkdirSync(path.join(out, '2026/feed/arr'), { recursive: true });
  fs.writeFileSync(path.join(out, '2026/feed/arr/meta.json'), '[1,2]');
  const report = rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' });
  assert.equal(report.bySection.feed.metas, 0);
  assert.equal(report.refs.total, 0);
});

test('storeRoot 不存在返回空报告且不抛', () => {
  const missing = path.join(os.tmpdir(), 'qz-int-does-not-exist-xyz');
  const report = rebuildIntegrity({ storeRoot: missing, now: '2026-12-15T00:00:00Z' });
  assert.equal(report.refs.total, 0);
  assert.equal(report.refs.missing, 0);
  assert.deepEqual(report.bySection.feed, { metas: 0, total: 0, missing: 0, unverified: 0, legacy: 0 });
  assert.deepEqual(report.issues, []);
});

// ---------- 边界：不 stat storeRoot 之外的文件 ----------

test('越出 storeRoot 的引用不触发 stat', (t) => {
  const out = tmpDir(t, 'qz-int-escape-');
  writeMeta(out, '2026/feed/f1/meta.json', {
    schemaVersion: 2, section: 'feed',
    files: [{ rel: '../../etc/passwd', kind: 'image' }, { rel: '/etc/passwd', kind: 'image' }],
  });
  let statCalls = 0;
  const report = withPatchedStat(
    () => { statCalls += 1; throw Object.assign(new Error('should not stat'), { code: 'ENOENT' }); },
    () => rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' }),
  );
  assert.equal(statCalls, 0, '越界引用不得 stat');
  assert.equal(report.refs.total, 0);
});

test('collectReferences 归一化后再由 resolveInside 兜底：合法引用正常解析', (t) => {
  // 纵深防御：normalizeRef 已拦下全部穿越输入，resolveInside 对合法 rel 只做边界确认，
  // 两者串联后引用仍落在 storeRoot 内。越界语义本身由 test/unit/url.test.js 覆盖。
  const out = tmpDir(t, 'qz-int-bound-store-');
  writeMeta(out, '2026/feed/f1/meta.json', {
    schemaVersion: 2, section: 'feed', files: [{ rel: 'imgs/001.jpg', kind: 'image' }],
  });
  writeFile(out, '2026/feed/f1/imgs/001.jpg');
  const report = rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' });
  assert.equal(report.refs.missing, 0, '合法引用必须落在 storeRoot 内并被 stat');
});

// ---------- writeIntegrity / readIntegrity ----------

test('引用指向目录而非文件算 missing', (t) => {
  const out = tmpDir(t, 'qz-int-dir-');
  fs.mkdirSync(path.join(out, '2026/feed/f1/imgs/001.jpg'), { recursive: true });
  writeMeta(out, '2026/feed/f1/meta.json', {
    schemaVersion: 2, section: 'feed', files: [{ rel: 'imgs/001.jpg', kind: 'image' }],
  });
  const report = rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' });
  assert.equal(report.refs.missing, 1);
  assert.equal(report.issues[0].message, '引用文件缺失');
});

test('readIntegrity 对合法 JSON 但非对象返回 null', (t) => {
  const runtime = tmpDir(t, 'qz-int-nonobj-');
  fs.writeFileSync(path.join(runtime, 'integrity.json'), '123');
  assert.equal(readIntegrity(runtime), null);
});

test('writeIntegrity 自动创建目录并可被 readIntegrity 读回', (t) => {
  const root = tmpDir(t, 'qz-int-write-');
  const runtime = path.join(root, 'a/b/c');
  const report = { schemaVersion: 1, generatedAt: '2026-12-15T00:00:00Z', refs: { total: 0, missing: 0, unverified: 0 }, bySection: {}, issues: [] };
  writeIntegrity(runtime, report);
  assert.deepEqual(readIntegrity(runtime), report);
});

test('readIntegrity 对不存在目录返回 null', (t) => {
  const root = tmpDir(t, 'qz-int-read-');
  assert.equal(readIntegrity(path.join(root, 'nope')), null);
});

test('now 注入生效：generatedAt 等于传入值', (t) => {
  const out = tmpDir(t, 'qz-int-now-');
  const report = rebuildIntegrity({ storeRoot: out, now: '2026-12-15T01:02:03Z' });
  assert.equal(report.generatedAt, '2026-12-15T01:02:03Z');
  const auto = rebuildIntegrity({ storeRoot: out });
  assert.match(auto.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
});

// ---------- 相册布局（规格 §6.3）：引用基准是 meta.json 所在目录 ----------

test('相册 meta 的 cover/photos/videos/posters 按 meta.json 同级目录解析', (t) => {
  const out = tmpDir(t, 'qz-int-album-');
  const base = '2026/album/A1';
  writeFile(out, `${base}/cover.jpg`);
  writeFile(out, `${base}/photos/001.jpg`);
  writeFile(out, `${base}/videos/001.mp4`, Buffer.from([1, 2, 3]));
  writeFile(out, `${base}/posters/001.jpg`);
  writeMeta(out, `${base}/meta.json`, {
    schemaVersion: 2, section: 'album', albumId: 'A1', albumMode: 'full',
    artifacts: { cover: 'cover.jpg', photosDir: 'photos', videosDir: 'videos', postersDir: 'posters', meta: 'meta.json' },
    photos: [{ file: 'photos/001.jpg' }],
    videos: [{ file: 'videos/001.mp4', poster: 'posters/001.jpg' }],
  });
  const report = rebuildIntegrity({ storeRoot: out, now: '2026-12-15T00:00:00Z' });
  assert.deepEqual(report.bySection.album, { metas: 1, total: 4, missing: 0, unverified: 0, legacy: 0 });
  assert.deepEqual(report.issues, []);
});
