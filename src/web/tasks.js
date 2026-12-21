'use strict';

const MAX_LOGS = 300;

const SECTION_LABEL = { feed: '说说', album: '相册', board: '留言板' };

/**
 * 任务页只想要"哪块没齐、几条原因"，不想让前端翻整份 report。
 * 规格 §4.4：任务对象透出 reportSummary。
 */
function summarizeReport(report) {
  if (!report || typeof report !== 'object') return null;
  const sections = [];
  for (const name of ['feed', 'album', 'board']) {
    const s = report.sections && report.sections[name];
    if (!s || !s.selected) continue;
    const issues = Array.isArray(s.issues) ? s.issues : [];
    sections.push({
      name,
      label: SECTION_LABEL[name] || name,
      completeness: s.completeness || 'unknown',
      blocking: issues.filter((i) => i && i.severity === 'blocking').length,
      warning: issues.filter((i) => i && i.severity === 'warning').length,
    });
  }
  const all = Array.isArray(report.issues) ? report.issues : [];
  const blocking = all.filter((i) => i && i.severity === 'blocking');
  return {
    status: report.status || 'unknown',
    exportStatus: report.exportStatus || 'not_requested',
    sections,
    blocking: blocking.length,
    warning: all.filter((i) => i && i.severity === 'warning').length,
    // 只带前 5 条，够任务页显示原因摘要；完整清单在报告 JSON 里。
    reasons: blocking.slice(0, 5).map((i) => ({
      section: i.section || null,
      code: i.code || null,
      message: i.message || '',
    })),
  };
}

function createTaskManager() {
  let current = { status: 'idle' };
  let stopFlag = false;

  function isRunning() {
    return current.status === 'running';
  }

  function snapshot() {
    return JSON.parse(JSON.stringify(current));
  }

  function start(kind, work) {
    if (isRunning()) {
      const e = new Error('已有任务正在运行');
      e.code = 'BUSY';
      throw e;
    }
    stopFlag = false;
    current = {
      id: Date.now().toString(36),
      kind,
      status: 'running',
      pct: 0,
      msg: '',
      // 规格 §4.4：任务对象同时透出 phase / cooldownUntil / reportSummary / exportStatus
      phase: 'running',
      cooldownUntil: null,
      reportSummary: null,
      exportStatus: null,
      logs: [],
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      result: null,
    };
    const task = current;

    const pushLog = (entry) => {
      task.logs.push(entry);
      while (task.logs.length > MAX_LOGS) task.logs.shift();
    };

    const emit = (p) => {
      if (!p || typeof p !== 'object') return;
      // 迟到的回调（任务已结束或已切换）不再改状态
      if (task !== current || task.status !== 'running') return;
      if (p.pct != null) {
        const n = Number(p.pct);
        if (Number.isFinite(n)) task.pct = Math.max(0, Math.min(100, Math.round(n)));
      }
      if (p.msg) {
        task.msg = String(p.msg);
        pushLog({ ts: new Date().toISOString(), msg: task.msg });
      }
      if (p.phase) task.phase = String(p.phase);
      if (p.cooldownUntil !== undefined) task.cooldownUntil = p.cooldownUntil || null;
      if (p.reportSummary !== undefined) task.reportSummary = p.reportSummary || null;
      if (p.exportStatus !== undefined) task.exportStatus = p.exportStatus || null;
      if (p.log) {
        if (typeof p.log === 'string') {
          pushLog({ ts: new Date().toISOString(), msg: p.log });
        } else if (typeof p.log === 'object' && p.log.msg) {
          pushLog({ ts: p.log.ts || new Date().toISOString(), msg: String(p.log.msg) });
        }
      }
    };

    Promise.resolve()
      .then(() => work({ emit, shouldStop: () => stopFlag }))
      .then(
        (result) => {
          task.result = result || null;
          if (stopFlag) {
            task.status = 'cancelled';
            task.msg = task.msg || '已停止';
          } else {
            // 计划 Task 15：任务状态跟随运行报告，不再一律 done。
            // 采到一半（partial）却显示 done，用户会以为归档完整。
            const { taskStatusFromReport } = require('../core/exit-code');
            // 没有报告的老调用方保持 'done'，别为了统一状态把旧测试/旧 UI 全打穿。
            const derived = result && result.report ? taskStatusFromReport(result.report) : 'done';
            task.status = derived;
            task.pct = 100;
            task.phase = 'finished';
            task.cooldownUntil = null;
            if (result && result.report) {
              // 报告摘要是任务页"未完整原因"的唯一来源，别让前端去翻整份 report。
              task.reportSummary = summarizeReport(result.report);
              task.exportStatus = result.report.exportStatus || null;
            }
            task.msg = task.msg || ({
              complete: '完成',
              done: '完成',
              partial: '完成，但存在未完整项',
              blocked: '访问受限',
              stopped: '已停止',
              login_required: '需要登录',
              error: '失败',
            }[derived] || '完成');
          }
          task.finishedAt = new Date().toISOString();
          stopFlag = false;
        },
        (err) => {
          const cancelled = stopFlag || Boolean(err && err.code === 'CANCELLED');
          task.status = cancelled ? 'cancelled' : 'error';
          task.error = cancelled ? null : String((err && err.message) || err);
          task.msg = cancelled ? '已停止' : `失败：${task.error}`;
          task.finishedAt = new Date().toISOString();
          stopFlag = false;
        }
      );

    return snapshot();
  }

  function stop() {
    if (isRunning()) stopFlag = true;
    return snapshot();
  }

  return { start, stop, isRunning, snapshot };
}

module.exports = { createTaskManager };
