'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeIssue, sectionRecord, deriveCaptureStatus, deriveReportStatus, taskStateFromReport,
} = require('../../src/core/status');

test('deriveCaptureStatus follows documented priority', () => {
  assert.equal(deriveCaptureStatus({ execution: 'error', access: 'blocked', completeness: 'complete' }), 'error');
  assert.equal(deriveCaptureStatus({ execution: 'finished', access: 'login_required', completeness: 'partial' }), 'login_required');
  assert.equal(deriveCaptureStatus({ execution: 'finished', access: 'blocked', completeness: 'partial' }), 'blocked');
  assert.equal(deriveCaptureStatus({ execution: 'stopped', access: 'ok', completeness: 'partial' }), 'stopped');
  assert.equal(deriveCaptureStatus({ execution: 'finished', access: 'ok', completeness: 'partial' }), 'partial');
  assert.equal(deriveCaptureStatus({ execution: 'finished', access: 'ok', completeness: 'complete' }), 'complete');
  assert.equal(deriveCaptureStatus({ execution: 'not_started', access: 'ok', completeness: 'unknown' }), 'unknown');
});

test('deriveReportStatus is orthogonal to capture and export failure wins', () => {
  assert.equal(deriveReportStatus({ capture: { execution: 'finished', access: 'ok', completeness: 'complete' }, exportStatus: 'failed' }), 'error');
  assert.equal(deriveReportStatus({ capture: { execution: 'finished', access: 'ok', completeness: 'partial' }, exportStatus: 'failed' }), 'error');
  assert.equal(deriveReportStatus({ capture: { execution: 'finished', access: 'ok', completeness: 'complete' }, exportStatus: 'partial' }), 'partial');
  assert.equal(deriveReportStatus({
    capture: { execution: 'finished', access: 'ok', completeness: 'complete' }, exportStatus: 'success',
    sections: { feed: { selected: true, execution: 'finished', completeness: 'partial' } },
  }), 'partial');
  assert.equal(deriveReportStatus({ capture: { execution: 'finished', access: 'ok', completeness: 'complete' }, exportStatus: 'success' }), 'complete');
  assert.equal(deriveReportStatus({ capture: { execution: 'finished', access: 'ok', completeness: 'complete' }, exportStatus: 'not_requested' }), 'complete');
});

test('blocked and login_required outrank export failure; export failure outranks success', () => {
  assert.equal(deriveReportStatus({ capture: { execution: 'finished', access: 'blocked', completeness: 'partial' }, exportStatus: 'failed' }), 'blocked');
  assert.equal(deriveReportStatus({ capture: { execution: 'finished', access: 'login_required', completeness: 'partial' }, exportStatus: 'failed' }), 'login_required');
  assert.equal(deriveReportStatus({ capture: { execution: 'stopped', access: 'ok', completeness: 'partial' }, exportStatus: 'failed' }), 'stopped');
  assert.equal(deriveReportStatus({ capture: { execution: 'error', access: 'ok', completeness: 'unknown' }, exportStatus: 'failed' }), 'error');
});

test('section selection gates stage-level downgrade', () => {
  // M1: 未选中阶段不得影响报告状态
  assert.equal(deriveReportStatus({
    capture: { execution: 'finished', access: 'ok', completeness: 'complete' }, exportStatus: 'success',
    sections: { feed: { selected: false, completeness: 'partial', execution: 'stopped' } },
  }), 'complete');
  // M3: selected 阶段的 stopped / error 使报告 partial
  assert.equal(deriveReportStatus({
    capture: { execution: 'finished', access: 'ok', completeness: 'complete' }, exportStatus: 'success',
    sections: { feed: { selected: true, execution: 'stopped' } },
  }), 'partial');
  assert.equal(deriveReportStatus({
    capture: { execution: 'finished', access: 'ok', completeness: 'complete' }, exportStatus: 'success',
    sections: { feed: { selected: true, execution: 'error' } },
  }), 'partial');
});

test('sectionRecord separates unselected from empty finished and task mapping includes new states', () => {
  const off = sectionRecord();
  assert.deepEqual({ selected: off.selected, execution: off.execution, completeness: off.completeness }, { selected: false, execution: 'not_started', completeness: 'unknown' });
  const empty = sectionRecord({ selected: true, execution: 'finished', completeness: 'complete' });
  assert.equal(empty.execution, 'finished');
  assert.equal(deriveCaptureStatus(empty), 'complete');
  assert.deepEqual(['complete', 'partial', 'blocked', 'login_required', 'stopped', 'error'].map(taskStateFromReport),
    ['done', 'partial', 'blocked', 'login_required', 'stopped', 'error']);
  const issue = makeIssue({ stage: 'detail', kind: 'selector_timeout', message: '重试耗尽', attempts: 3, retryable: true });
  assert.equal(issue.severity, 'blocking');
  assert.equal(issue.attempts, 3);
  assert.equal(issue.retryable, true);
  assert.equal(makeIssue({ stage: 'x' }).attempts, 1);
  assert.equal(makeIssue({ stage: 'x', attempts: 0 }).attempts, 0);
  assert.equal(makeIssue({ stage: 'x', attempts: null }).attempts, 1);
  assert.equal(makeIssue({ stage: 'x', attempts: [] }).attempts, 1);
  assert.equal(makeIssue({ stage: 'x', attempts: '' }).attempts, 1);
  assert.equal(makeIssue({ stage: 'x', attempts: -3 }).attempts, 0);
  assert.equal(makeIssue({ stage: 'x', attempts: 2.7 }).attempts, 2);
  assert.equal(makeIssue({ stage: 'x', attempts: 'abc' }).attempts, 1);
  assert.equal(deriveCaptureStatus({ execution: 'not_started', completeness: 'complete' }), 'unknown');
  // M7: blocked 必须优先于 stopped
  assert.equal(deriveCaptureStatus({ execution: 'stopped', access: 'blocked', completeness: 'partial' }), 'blocked');
  assert.equal(taskStateFromReport('unknown'), 'error');
});
