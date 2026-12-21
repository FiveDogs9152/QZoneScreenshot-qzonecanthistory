'use strict';
// 计划 Task 12：运行报告（唯一"这次跑成什么样"的权威来源）。
// capture 三态(execution/access/completeness) 是原始事实，status 是派生结论；
// 派生逻辑全部复用 core/status.js，避免 CLI/WebUI/导出各算一套。
const fs = require('fs');
const path = require('path');
const {
  sectionRecord, deriveCaptureStatus, deriveReportStatus, makeIssue,
} = require('./status');

const SECTIONS = ['feed', 'album', 'board'];

function createReport(init = {}) {
  const selected = Array.isArray(init.sections) ? init.sections : [];
  const sections = {};
  for (const name of SECTIONS) sections[name] = sectionRecord({ selected: selected.includes(name) });
  return {
    schemaVersion: 1,
    runId: init.runId || null,
    mode: init.mode || 'incremental',
    albumMode: init.albumMode || 'full',
    limit: Number(init.limit) || 0,
    startedAt: init.startedAt || new Date().toISOString(),
    finishedAt: null,
    status: 'unknown',
    capture: { execution: 'running', access: 'ok', completeness: 'unknown' },
    exportStatus: 'not_requested',
    stats: init.stats || {
      feed: 0, detail: 0, failed: 0, fullpageParts: 0,
      album: 0, board: 0, photos: 0, videos: 0, skipped: 0,
    },
    sections,
    issues: [],
    policy: init.policy || null,
    integrity: null,
    export: null,
    paths: init.paths || {},
    error: null,
  };
}

function pushIssue(report, issue) {
  if (!issue) return;
  const normalized = makeIssue(issue);
  if (normalized.section && report.sections[normalized.section]) {
    report.sections[normalized.section].issues.push(normalized);
  } else {
    report.issues.push(normalized);
  }
}

// mergeSection：分区结果合并（计划接口名 mergeSection，旧草稿写作 setSectionResult）。
function mergeSection(report, name, result = {}) {
  if (!report.sections[name]) report.sections[name] = sectionRecord({ selected: true });
  const s = report.sections[name];
  s.selected = true;
  if (result.execution) s.execution = result.execution;
  if (result.access) s.access = result.access;
  if (result.completeness) s.completeness = result.completeness;
  // 追加而不是覆盖：条目级 issue 在分区结果合并前就已逐条 push 进来了，
  // 覆盖会把"某条失败"擦掉，导致 partial 却没有原因。
  if (Array.isArray(result.issues)) s.issues.push(...result.issues.map((x) => makeIssue(x)));
  if (result.stopReason) s.stopReason = result.stopReason;
  if (result.declaredTotal != null) s.declaredTotal = result.declaredTotal;
  if (result.collected != null) s.collected = result.collected;
  if (result.declaredGap != null) s.declaredGap = result.declaredGap;
  return s;
}

function mergeExportResult(report, exp) {
  if (!exp) return report;
  if (exp.status) report.exportStatus = exp.status;
  else if (exp.ok === true) report.exportStatus = 'success';
  else if (exp.ok === false) report.exportStatus = 'failed';
  if (!report.export) report.export = { formats: {}, files: [], errors: [] };
  if (Array.isArray(exp.formats)) {
    for (const f of exp.formats) {
      if (typeof f === 'string') {
        report.export.formats[f] = { status: 'success' };
        continue;
      }
      if (!f || !f.format) continue;
      const status = f.status || (f.skipped ? 'skipped' : (f.message ? 'failed' : 'success'));
      report.export.formats[f.format] = {
        status,
        file: f.path || null,
        message: f.message || null,
        reason: f.reason || null,
      };
    }
  }
  if (Array.isArray(exp.files)) report.export.files.push(...exp.files);
  if (Array.isArray(exp.errors)) report.export.errors.push(...exp.errors);
  return report;
}

function finalizeReport(report, opts = {}) {
  report.captureStatus = opts.captureStatus || deriveCaptureStatus(report.capture);
  report.status = deriveReportStatus({
    capture: report.capture,
    exportStatus: report.exportStatus,
    sections: report.sections,
  });
  report.finishedAt = opts.finishedAt || new Date().toISOString();
  // 分区 issues 汇总到顶层，但保留 section 归属：导出/CLI 只读 report.issues 也不会漏。
  // 必须幂等——合并导出后会再 finalize 一次，不先剔掉上一轮的汇总就会翻倍。
  report.issues = [
    ...(Array.isArray(report.issues) ? report.issues : []).filter((i) => !i || i.fromSection !== true),
    ...Object.entries(report.sections || {}).flatMap(([name, s]) => (
      (s.issues || []).map((i) => ({ ...i, section: i.section || name, fromSection: true }))
    )),
  ];
  return report;
}

function writeReport(runtimeDir, report) {
  const dir = path.join(runtimeDir, '运行日志');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${report.runId || 'run'}.report.json`);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  report.paths = { ...(report.paths || {}), report: file };
  return file;
}

function readReport(runtimeDir, runId) {
  try {
    return JSON.parse(fs.readFileSync(path.join(runtimeDir, '运行日志', `${runId}.report.json`), 'utf8'));
  } catch (_) { return null; }
}

module.exports = {
  createReport, pushIssue, mergeSection, mergeExportResult, finalizeReport, writeReport, readReport,
  // 兼容计划早期草稿里的 setSectionResult 名字
  setSectionResult: mergeSection,
};
