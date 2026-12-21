'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { exitCodeForReport, taskStatusFromReport, mergeRunExport } = require('../../src/core/exit-code');
const { createTaskManager } = require('../../src/web/tasks');

const r = (x) => ({
  capture: { execution: 'finished', access: 'ok', completeness: 'complete' },
  exportStatus: 'not_requested',
  status: 'complete',
  ...x,
});

test('exit codes follow precedence', () => {
  assert.equal(exitCodeForReport(r({})), 0);
  assert.equal(exitCodeForReport(r({ exportStatus: 'partial', status: 'partial' })), 21);
  assert.equal(exitCodeForReport(r({ status: 'partial' })), 21);
  assert.equal(exitCodeForReport(r({ status: 'error' })), 40);
  // 数字以规格 §10 为准：10 登录超时、20 结构停止、30 访问阻断、40 本地错误。
  assert.equal(exitCodeForReport(r({ status: 'stopped' })), 20);
  assert.equal(exitCodeForReport(r({ status: 'blocked' })), 30);
  assert.equal(exitCodeForReport(r({ status: 'login_required' })), 10);
  assert.equal(exitCodeForReport({ status: 'stopped', cancelled: true }), 130);
  // 本地错误/导出失败优先于"需要人介入"的原因
  assert.equal(exitCodeForReport(r({ status: 'blocked', exportStatus: 'failed' })), 40);
  // 没有 status 但导出失败：没产物就是没跑成
  assert.equal(exitCodeForReport({ exportStatus: 'failed' }), 40);
  assert.equal(exitCodeForReport(null), 0);
});

test('taskStatusFromReport maps status and defaults to complete', () => {
  assert.equal(taskStatusFromReport({ status: 'partial' }), 'partial');
  assert.equal(taskStatusFromReport({ status: 'login_required' }), 'login_required');
  assert.equal(taskStatusFromReport({ status: 'complete' }), 'done');
  assert.equal(taskStatusFromReport({ status: 'unknown' }), 'done');
  assert.equal(taskStatusFromReport(null), 'done');
});

test('mergeRunExport recomputes status from export result', () => {
  const report = r({ exportStatus: 'not_requested', status: 'complete' });
  mergeRunExport(report, {
    status: 'partial',
    formatResults: [
      { format: 'zip', status: 'success', path: 'a.zip' },
      { format: 'single', status: 'skipped', reason: 'single_media_over_limit' },
    ],
  });
  assert.equal(report.export.formats.zip.status, 'success');
  assert.equal(report.export.formats.single.status, 'skipped');
  assert.equal(report.exportStatus, 'partial');
  assert.equal(report.status, 'partial', '合并导出后必须重新派生 status');
});

test('task manager picks report status instead of done for partial', async () => {
  const m = createTaskManager();
  m.start('capture', async () => ({ report: { status: 'partial' } }));
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(m.snapshot().status, 'partial');
  assert.equal(m.snapshot().msg, '完成，但存在未完整项');
});

test('task manager reports done for a complete report and for no report', async () => {
  const m = createTaskManager();
  m.start('capture', async () => 'plain');
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(m.snapshot().status, 'done');

  const m2 = createTaskManager();
  m2.start('capture', async () => ({ report: { status: 'complete' } }));
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(m2.snapshot().status, 'done');
});

// 规格 §4.4：任务对象透出 phase / cooldownUntil / reportSummary / exportStatus。
test('task manager exposes phase, cooldownUntil and reportSummary', async () => {
  const m = createTaskManager();
  let emitRef = null;
  m.start('capture', async ({ emit }) => {
    emitRef = emit;
    emit({ phase: 'cooldown', cooldownUntil: '2026-12-16T06:30:00.000Z', msg: '冷却 30 秒' });
    return {
      report: {
        status: 'partial',
        exportStatus: 'success',
        issues: [{ severity: 'blocking', section: 'feed', code: 'feed_partial_items', message: '3 条详情未完整' }],
        sections: {
          feed: { selected: true, completeness: 'partial', issues: [{ severity: 'blocking' }] },
          album: { selected: false, completeness: 'unknown', issues: [] },
        },
      },
    };
  });
  await new Promise((res) => setTimeout(res, 20));
  const s = m.snapshot();
  assert.equal(s.status, 'partial');
  assert.equal(s.phase, 'finished', '结束时 phase 归位，别把冷却中的状态留在已结束任务上');
  assert.equal(s.cooldownUntil, null, '冷却结束必须清掉倒计时，否则面板会一直倒数');
  assert.equal(s.exportStatus, 'success');
  assert.ok(s.reportSummary, '任务页靠 reportSummary 显示未完整原因');
  assert.equal(s.reportSummary.blocking, 1);
  assert.equal(s.reportSummary.sections.length, 1, '只列已选分区');
  assert.equal(s.reportSummary.sections[0].label, '说说');
  assert.equal(s.reportSummary.reasons[0].message, '3 条详情未完整');
  assert.ok(emitRef, 'work 应当拿到 emit');
});

test('task manager keeps cooldownUntil while cooling', async () => {
  const m = createTaskManager();
  let release = null;
  const gate = new Promise((res) => { release = res; });
  m.start('capture', async ({ emit }) => {
    emit({ phase: 'cooldown', cooldownUntil: '2026-12-16T06:30:00.000Z', msg: '冷却中' });
    await gate;
    return { report: { status: 'complete' } };
  });
  await new Promise((res) => setTimeout(res, 20));
  const live = m.snapshot();
  assert.equal(live.status, 'running');
  assert.equal(live.phase, 'cooldown');
  assert.equal(live.cooldownUntil, '2026-12-16T06:30:00.000Z');
  release();
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(m.snapshot().cooldownUntil, null);
});
