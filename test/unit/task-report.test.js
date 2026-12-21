'use strict';
// 计划 Task 15：任务状态与运行报告的接线（CLI/Web 共用同一套派生逻辑）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createReport, mergeSection, finalizeReport } = require('../../src/core/report');
const { exitCodeForReport, taskStatusFromReport } = require('../../src/core/exit-code');

function makeReport() {
  const r = createReport({ runId: 'r1', sections: ['feed', 'album', 'board'] });
  r.capture = { execution: 'finished', access: 'ok', completeness: 'complete' };
  return r;
}

test('finalizeReport is idempotent for section issues', () => {
  // 合并导出会再 finalize 一次；不幂等会让 issue 翻倍，partial 原因变成一堆重复。
  const r = makeReport();
  mergeSection(r, 'feed', { completeness: 'partial', issues: [{ stage: 'feed', kind: 'x', message: '一' }] });
  finalizeReport(r, {});
  const first = r.issues.length;
  finalizeReport(r, {});
  assert.equal(r.issues.length, first, '重复 finalize 不应累加');
  assert.equal(r.issues[0].section, 'feed', '顶层汇总必须保留 section 归属');
});

test('partial capture yields exit 21 and task partial', () => {
  const r = makeReport();
  r.capture = { execution: 'finished', access: 'ok', completeness: 'partial' };
  mergeSection(r, 'album', { completeness: 'partial' });
  finalizeReport(r, {});
  assert.equal(r.status, 'partial');
  assert.equal(exitCodeForReport(r), 21);
  assert.equal(taskStatusFromReport(r), 'partial');
});

test('login_required outranks blocked and export failure', () => {
  const r = makeReport();
  r.capture = { execution: 'finished', access: 'login_required', completeness: 'partial' };
  r.exportStatus = 'failed';
  finalizeReport(r, {});
  assert.equal(r.status, 'login_required');
  // 导出失败=没有产物，先于"需要登录"报 40
  assert.equal(exitCodeForReport(r), 40);
});

test('blocked capture yields exit 30', () => {
  const r = makeReport();
  r.capture = { execution: 'finished', access: 'blocked', completeness: 'partial' };
  finalizeReport(r, {});
  assert.equal(r.status, 'blocked');
  assert.equal(exitCodeForReport(r), 30);
});

test('cancelled flag beats everything', () => {
  const r = makeReport();
  r.status = 'blocked';
  r.cancelled = true;
  assert.equal(exitCodeForReport(r), 130);
});
