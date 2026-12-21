'use strict';
// 计划 Task 15：status → 退出码/任务状态的唯一查表。
// 退出码含义以规格 §10 为准（也是 login.js / feed.js / README 一直在用的那套）：
// 10 登录超时、20 页面结构异常、30 访问阻断、40 本地错误、21 未完整、130 取消。
const EXIT = {
  cancelled: 130,
  error: 40,
  login_required: 10,
  blocked: 30,
  stopped: 20,
  partial: 21,
  complete: 0,
};

// 优先级（首项命中即用，规格 §10）：
//   130 用户停止/取消
//   40  本地错误、非法参数或导出失败
//   10  需要重新登录
//   30  WAF 冷却耗尽/访问阻断
//   20  页面结构异常导致已选阶段停止
//   21  未完整项或跳过格式
//   0   全部完整
// 40 排在 10/30 前面是因为"进程自己挂了"比"需要人去登录"更先决定这次运行没有产物。
function exitCodeForReport(report) {
  const r = report || {};
  if (r.cancelled || (r.capture && r.capture.execution === 'stopped' && r.stopReason === 'cancelled')) {
    return EXIT.cancelled;
  }
  const status = r.status || '';
  if (status === 'error' || r.exportStatus === 'failed') return EXIT.error;
  if (status === 'login_required') return EXIT.login_required;
  if (status === 'blocked') return EXIT.blocked;
  if (status === 'stopped') return EXIT.stopped;
  if (status === 'partial' || r.exportStatus === 'partial') return EXIT.partial;
  return EXIT.complete;
}

// done 仅对应 report.status==='complete'；其余状态原样透出给任务面板。
function taskStatusFromReport(report) {
  const st = report && report.status;
  if (st === 'complete') return 'done';
  if (['partial', 'blocked', 'stopped', 'login_required', 'error'].includes(st)) return st;
  return 'done';
}

// 导出发生在采集之后，report 已 finalize 过一次；合并后必须重新派生 status，
// 否则 report.status 会停在导出前的 complete。
function mergeRunExport(report, exp) {
  if (!report) return report;
  const { mergeExportResult, finalizeReport } = require('./report');
  if (exp && Array.isArray(exp.formatResults)) {
    mergeExportResult(report, {
      status: exp.status,
      formats: exp.formatResults.map((f) => ({
        format: f.format, status: f.status, path: f.path, message: f.message || f.reason,
      })),
    });
  } else if (exp) mergeExportResult(report, exp);
  finalizeReport(report, {});
  return report;
}

module.exports = { EXIT, exitCodeForReport, taskStatusFromReport, mergeRunExport };
