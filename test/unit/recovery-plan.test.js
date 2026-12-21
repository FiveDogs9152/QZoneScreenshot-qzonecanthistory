'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildRetryPlan, loadRecoveryConfig } = require('../../src/core/recovery-plan');
const {
  createReport, mergeSection, mergeExportResult, finalizeReport, writeReport, readReport,
} = require('../../src/core/report');

function tmpRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'qz-retry-')); }

test('buildRetryPlan 只选未完整或有 blocking issue 的 v2 记录', () => {
  const root = tmpRoot();
  const put = (rel, meta) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(meta));
  };
  put('2026/feed/ok/meta.json', { schemaVersion: 2, section: 'feed', feedId: 'ok', completeness: 'complete', issues: [] });
  put('2026/feed/bad/meta.json', { schemaVersion: 2, section: 'feed', feedId: 'bad', completeness: 'partial', issues: [{ severity: 'blocking', kind: 'image_failed' }] });
  put('2026/feed/old/meta.json', { schemaVersion: 1, section: 'feed', feedId: 'old', status: 'detailed' });
  put('2026/album/a1/meta.json', { schemaVersion: 2, section: 'album', albumId: 'a1', completeness: 'partial', photos: [], videos: [], issues: [{ severity: 'warning', kind: 'video_missing' }] });
  put('2026/album/a2/meta.json', { schemaVersion: 2, section: 'album', albumId: 'a2', completeness: 'complete', issues: [] });

  const plan = buildRetryPlan(root, { sections: ['feed', 'album', 'board'] });
  assert.deepEqual(plan.feed.map((x) => x.feedId), ['bad']);
  assert.deepEqual(plan.album.map((x) => x.albumId), ['a1']);
  assert.deepEqual(plan.board, []);
  assert.deepEqual(plan.feed[0].reasons, ['image_failed']);
  // 只有 warning 且不完整的条目：reason 标 incomplete
  assert.deepEqual(plan.album[0].reasons, ['incomplete']);

  // 分区过滤
  const onlyAlbum = buildRetryPlan(root, { sections: ['album'] });
  assert.deepEqual(onlyAlbum.feed, []);
  assert.equal(onlyAlbum.album.length, 1);
});

test('loadRecoveryConfig 合并默认值、配置与已保存设置', () => {
  const cfg = { timing: { mediaPause: [100, 200] }, recovery: { maxAttempts: 5 } };
  const r = loadRecoveryConfig(cfg, { recovery: { consecutiveFailureLimit: 9 } });
  assert.equal(r.recovery.maxAttempts, 5);
  assert.equal(r.recovery.consecutiveFailureLimit, 9);
  assert.deepEqual(r.recovery.backoffMs, [2000, 6000]);
  assert.deepEqual(r.mediaPause, [100, 200]);
  assert.deepEqual(r.phasePause, [8000, 15000]);
  assert.equal(r.downloadTimeoutSec, 300);
});

test('report 由 capture 与 export 状态派生 complete / error', () => {
  const r = createReport({ runId: 'r1', mode: 'incremental', sections: ['feed'], startedAt: '2026-12-15T00:00:00Z' });
  r.capture = { execution: 'finished', access: 'ok', completeness: 'complete' };
  mergeExportResult(r, { status: 'success' });
  finalizeReport(r, { captureStatus: 'complete' });
  assert.equal(r.status, 'complete');

  const f = createReport({ runId: 'r2', mode: 'retry', sections: ['feed'], startedAt: '2026-12-15T00:00:00Z' });
  f.capture = { execution: 'finished', access: 'ok', completeness: 'complete' };
  mergeExportResult(f, { status: 'failed', errors: [{ format: 'zip', message: '磁盘满' }] });
  finalizeReport(f, { captureStatus: 'complete' });
  assert.equal(f.status, 'error');
  assert.equal(f.exportStatus, 'failed');
});

test('report 分区不完整时派生 partial，且 issues 汇总带 section', () => {
  const r = createReport({ runId: 'r3', sections: ['feed', 'album'] });
  mergeSection(r, 'feed', { execution: 'finished', completeness: 'complete', issues: [] });
  mergeSection(r, 'album', {
    execution: 'finished', completeness: 'partial', collected: 2, declaredTotal: 5,
    issues: [{ stage: 'album', kind: 'video_missing', severity: 'warning', message: '缺 3 个视频' }],
  });
  r.capture = { execution: 'finished', access: 'ok', completeness: 'partial' };
  finalizeReport(r, {});
  assert.equal(r.status, 'partial');
  assert.equal(r.sections.album.declaredGap, undefined);
  assert.equal(r.sections.album.collected, 2);
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].section, 'album');
});

test('writeReport / readReport 往返一致', () => {
  const dir = tmpRoot();
  const r = createReport({ runId: 'run-1', sections: ['feed'] });
  finalizeReport(r, {});
  const file = writeReport(dir, r);
  assert.ok(fs.existsSync(file));
  assert.equal(r.paths.report, file);
  const back = readReport(dir, 'run-1');
  assert.equal(back.runId, 'run-1');
  assert.equal(readReport(dir, 'missing'), null);
});
