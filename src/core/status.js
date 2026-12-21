'use strict';

const EXECUTIONS = ['not_started', 'running', 'finished', 'stopped', 'error'];
const ACCESS_STATES = ['ok', 'blocked', 'login_required'];
const SECTION_COMPLETENESS = ['complete', 'partial', 'unknown'];
const ITEM_COMPLETENESS = ['complete', 'partial', 'failed', 'unavailable', 'legacy'];
const SEVERITIES = ['blocking', 'warning'];

function makeIssue(input = {}) {
  const pick = (list, value, fallback) => (list.includes(value) ? value : fallback);
  return {
    stage: String(input.stage || 'unknown'),
    kind: String(input.kind || 'unknown'),
    severity: pick(SEVERITIES, input.severity, 'blocking'),
    message: String(input.message || ''),
    attempts: (input.attempts == null || input.attempts === '' || Array.isArray(input.attempts))
      ? 1
      : (Number.isFinite(Number(input.attempts)) ? Math.max(0, Math.floor(Number(input.attempts))) : 1),
    retryable: Boolean(input.retryable),
    at: input.at || new Date().toISOString(),
    ...(input.section ? { section: input.section } : {}),
    ...(input.itemId != null ? { itemId: input.itemId } : {}),
    ...(input.albumId != null ? { albumId: input.albumId } : {}),
    ...(input.code ? { code: input.code } : {}),
    ...(input.gap != null ? { gap: input.gap } : {}),
  };
}

function sectionRecord(init = {}) {
  const pick = (list, value, fallback) => (list.includes(value) ? value : fallback);
  const issues = Array.isArray(init.issues) ? init.issues.map((x) => makeIssue(x)) : [];
  return {
    ...init,
    selected: init.selected === true,
    execution: pick(EXECUTIONS, init.execution, 'not_started'),
    access: pick(ACCESS_STATES, init.access, 'ok'),
    completeness: pick(SECTION_COMPLETENESS, init.completeness, 'unknown'),
    issues,
  };
}

// 优先级：error > login_required > blocked > stopped > partial > complete > unknown。
// 越靠前的状态越"可行动"且越不可恢复：进程级错误压倒一切；登录失效与 WAF 阻断是
// 需要用户介入的原因，必须先于"采到多少"暴露，否则用户只看到 partial 却不知为何停。
function deriveCaptureStatus(capture = {}) {
  if (capture.execution === 'error') return 'error';
  if (capture.access === 'login_required') return 'login_required';
  if (capture.access === 'blocked') return 'blocked';
  if (capture.execution === 'stopped') return 'stopped';
  if (capture.completeness === 'partial') return 'partial';
  if (capture.execution === 'finished' && capture.completeness === 'complete') return 'complete';
  return 'unknown';
}

function deriveReportStatus({ capture = {}, exportStatus = 'not_requested', sections = {} } = {}) {
  const captured = deriveCaptureStatus(capture);
  // login_required / blocked 先于 exportStatus='failed'：这两者是用户可行动的根因
  // （重新登录、解除限制），对应计划退出码 10 优先于导出失败的 40；反之若让 failed
  // 抢先，就会把"访问被阻断"降级成笼统的 error。
  if (captured === 'error') return 'error';
  if (captured === 'login_required') return 'login_required';
  if (captured === 'blocked') return 'blocked';
  if (captured === 'stopped') return 'stopped';
  // 采集本身成功/部分成功时，导出失败仍必须报 error：没有可用产物就是失败。
  if (exportStatus === 'failed') return 'error';
  if (captured === 'partial') return 'partial';
  const stagePartial = Object.values(sections).some((s) => s && s.selected && (
    s.completeness === 'partial' || s.execution === 'stopped' || s.execution === 'error'
  ));
  if (stagePartial || exportStatus === 'partial') return 'partial';
  if (captured === 'complete' && (exportStatus === 'success' || exportStatus === 'not_requested')) return 'complete';
  return 'unknown';
}

function taskStateFromReport(status) {
  return {
    complete: 'done', partial: 'partial', blocked: 'blocked',
    login_required: 'login_required', stopped: 'stopped', error: 'error', unknown: 'error',
  }[status] || 'error';
}

module.exports = {
  EXECUTIONS, ACCESS_STATES, SECTION_COMPLETENESS, ITEM_COMPLETENESS, SEVERITIES,
  makeIssue, sectionRecord, deriveCaptureStatus, deriveReportStatus, taskStateFromReport,
};
