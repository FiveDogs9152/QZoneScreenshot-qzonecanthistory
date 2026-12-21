'use strict';
const { makeIssue } = require('./status');

// 规格 §5.2 第 4 条：等待/退避/冷却每 200–500ms 检查一次停止信号。
// 默认定时器与注入 sleep 都按同一步长分片，生产路径才能像注入路径一样及时响应取消。
const SLEEP_STEP_MS = 250;

class CancelledError extends Error {
  constructor(message = '已停止') { super(message); this.name = 'CancelledError'; this.code = 'cancelled'; }
}

// 仓内既有取消码是大写 CANCELLED（src/cli.js:381、src/session/login.js:15、
// src/core/capture.js:171、src/web/server.js:492、src/web/tasks.js:81），本模块用小写。
// 不统一就会把真实停止判成 unknown，进而按可重试退避 3 次。
function isCancelledCode(code) { return typeof code === 'string' && code.toLowerCase() === 'cancelled'; }

// createLogger 只有 info/warn/error/debug，没有 log；测试常注入 { log }。
// 两种形状都支持，否则生产环境的结构化日志会静默丢失。
function emitLog(logger, payload) {
  if (!logger) return;
  const s = JSON.stringify(payload);
  try {
    if (typeof logger.log === 'function') logger.log(s);
    else if (typeof logger.info === 'function') logger.info(s);
  } catch (_) { /* 日志失败不影响主流程 */ }
}

// 判定顺序即优先级，逐条短路。规格 §5.1 表格 + 计划的固定次序：
// cancelled > waf_block > blank_page > login_required > page_structure > page_stalled >
// network_error > selector_timeout > download_invalid > media_unsupported > media_missing >
// item_unavailable > disk_error > unknown。
// network_error 必须在 selector_timeout 之前，否则 ETIMEDOUT / 下载超时会被裸"超时"抢走；
// blank_page 必须在 selector_timeout 之前，否则"导航超时"会被抢走。
const WAF_TEXT_RE = /waf\.tencent\.com|501错误|访问被拦截|页面访问受限|请求被拦截|captcha/i;
const BLANK_TEXT_RE = /导航超时|没有目标\s*frame|no target frame/i;
const LOGIN_TEXT_RE = /LOGIN_REQUIRED|扫码登录|扫码提示|登录页|登录态缺失|login_page/i;
const LOGIN_URL_RE = /ptlogin2\.qq\.com|xlogin/i;
const STRUCTURE_TEXT_RE = /page_structure|结构未匹配|选择器\s*0\s*命中|frame 类型变化|结构自检失败/i;
const STALLED_TEXT_RE = /page_stalled|翻页停滞|页码与内容指纹未变化|内容指纹未变化/i;
const NETWORK_CODE_RE = /ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ERR_ABORTED|DOWNLOAD_TIMEOUT|net::/i;
const NETWORK_TEXT_RE = /连接失败|DNS|连接重置|下载超时|下载失败|网络错误|net::/i;
const TIMEOUT_TEXT_RE = /TimeoutError|timeout|selector_timeout|选择器超时|等待超时|超时/i;
const DOWNLOAD_INVALID_TEXT_RE = /DOWNLOAD_INVALID|download_invalid|内容类型不符|文件为空|容器校验失败|字节不完整|范围不完整/i;
const MEDIA_UNSUPPORTED_RE = /MEDIA_UNSUPPORTED|stream_unsupported|unsupported|MSE|HLS|DASH|分段流/i;
const MEDIA_MISSING_RE = /MEDIA_MISSING|media_missing/i;
const ITEM_UNAVAILABLE_TEXT_RE = /ITEM_UNAVAILABLE|item_is_deleted|已删除|权限不可见|不可见/i;
const DISK_RE = /ENOSPC|EACCES|EPERM|EROFS|EMFILE|ENFILE|ENOTDIR|ENAMETOOLONG|EISDIR/i;

function pickString(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') return String(value);
  }
  return '';
}

function classifyFailure(raw) {
  // 入参归零：字符串/数字/null/undefined 一律当空对象，避免 TypeError。
  const input = raw && typeof raw === 'object' ? raw : {};
  const err = input.error && typeof input.error === 'object' ? input.error : {};

  const msg = pickString(err.message, input.message, err.errorMessage, input.errorMessage);
  const code = pickString(err.code, input.code);
  const name = pickString(err.name, input.name, err.errorName, input.errorName);
  const status = Number(pickString(input.status, input.httpStatus, err.status, err.httpStatus)) || 0;
  const url = pickString(input.url, err.url);
  const body = pickString(input.bodyText, input.bodySample, err.bodyText, err.bodySample);
  const title = pickString(input.pageTitle, err.pageTitle);
  const dom = `${body} ${title} ${url}`;
  const text = `${code} ${msg}`;

  if (err instanceof CancelledError || isCancelledCode(code)) return 'cancelled';
  // 规格 §5.1 只列 501；403 单独出现是"权限不可见"，不能升级成全局 WAF 冷却。
  // 403 只有同时带 DOM 层 WAF 特征（正文/标题/URL 命中）才算 waf_block。
  if (status === 501 || WAF_TEXT_RE.test(dom)) return 'waf_block';
  if (code === 'BLANK_PAGE' || code === 'NAV_TIMEOUT' || /^about:blank/i.test(url) || BLANK_TEXT_RE.test(msg)) return 'blank_page';
  if (LOGIN_TEXT_RE.test(text) || LOGIN_TEXT_RE.test(dom) || LOGIN_URL_RE.test(url)) return 'login_required';
  if (code === 'PAGE_STRUCTURE' || STRUCTURE_TEXT_RE.test(text)) return 'page_structure';
  if (code === 'PAGE_STALLED' || STALLED_TEXT_RE.test(text)) return 'page_stalled';
  if (NETWORK_CODE_RE.test(code) || NETWORK_CODE_RE.test(msg) || NETWORK_TEXT_RE.test(text)) return 'network_error';
  if (code === 'SELECTOR_TIMEOUT' || TIMEOUT_TEXT_RE.test(name) || TIMEOUT_TEXT_RE.test(msg)) return 'selector_timeout';
  if (code === 'DOWNLOAD_INVALID' || DOWNLOAD_INVALID_TEXT_RE.test(text)
    || (status === 206 && (input.incomplete === true || input.truncated === true || input.partial === true))) return 'download_invalid';
  if (code === 'MEDIA_UNSUPPORTED' || /^blob:/i.test(url) || MEDIA_UNSUPPORTED_RE.test(text)) return 'media_unsupported';
  if (code === 'MEDIA_MISSING' || MEDIA_MISSING_RE.test(text)) return 'media_missing';
  if (status === 404 || status === 410 || status === 403 || code === 'ITEM_UNAVAILABLE'
    || ITEM_UNAVAILABLE_TEXT_RE.test(text)) return 'item_unavailable';
  if (DISK_RE.test(code) || DISK_RE.test(msg)) return 'disk_error';
  return 'unknown';
}

// 规格 §5.2 第 1 条：每次"加" 0–20% 随机抖动 → 区间 [base, 1.2·base]。
function jitter(baseMs, ratio, random) {
  if (!baseMs) return 0;
  return Math.max(0, Math.round(baseMs * (1 + random() * ratio)));
}

async function sleepAbortable(ms, shouldStop, sleepImpl) {
  if (shouldStop && shouldStop()) throw new CancelledError();
  if (!ms || ms <= 0) return;
  const total = Number(ms);
  let waited = 0;
  while (waited < total) {
    if (shouldStop && shouldStop()) throw new CancelledError();
    const chunk = Math.min(SLEEP_STEP_MS, total - waited);
    if (typeof sleepImpl === 'function') {
      await sleepImpl(chunk);
    } else {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, chunk);
        if (timer.unref) timer.unref();
      });
    }
    waited += chunk;
  }
  if (shouldStop && shouldStop()) throw new CancelledError();
}

// 规格 §5.1 表格的"可重试"列：blank_page 与 page_stalled 可重试（计划把它们当成不可重试，
// 与规格冲突，此处按规格）。media_missing 不可重试（计划误列入可重试）。
const RETRYABLE = new Set(['selector_timeout', 'network_error', 'download_invalid', 'blank_page', 'page_stalled', 'unknown']);
// 规格 §5.2 第 6 条列出的 7 个。waf_block 由独立分支拦截，不进集合。
const NON_RETRYABLE = new Set(['login_required', 'disk_error', 'page_structure', 'item_unavailable', 'media_unsupported', 'media_missing', 'cancelled']);

const BLOCKING_KINDS = new Set(['waf_block', 'login_required', 'page_structure', 'disk_error', 'page_stalled']);
function severityFor(kind) { return BLOCKING_KINDS.has(kind) ? 'blocking' : 'warning'; }

class RecoveryPolicy {
  constructor(opts = {}) {
    this.maxAttempts = Number.isFinite(Number(opts.maxAttempts)) ? Math.max(1, Number(opts.maxAttempts)) : 3;
    this.backoffMs = Array.isArray(opts.backoffMs) && opts.backoffMs.length ? opts.backoffMs.map(Number) : [2000, 6000];
    this.jitterRatio = Number.isFinite(Number(opts.jitterRatio)) ? Number(opts.jitterRatio) : 0.2;
    this.cooldownsSec = Array.isArray(opts.cooldownsSec) && opts.cooldownsSec.length ? opts.cooldownsSec.map(Number) : [30, 120, 300];
    this.maxGlobalCooldowns = Number.isFinite(Number(opts.maxGlobalCooldowns)) ? Number(opts.maxGlobalCooldowns) : 3;
    this.consecutiveFailureLimit = Number.isFinite(Number(opts.consecutiveFailureLimit)) ? Number(opts.consecutiveFailureLimit) : 5;
    this.sleep = opts.sleep || sleepAbortable;
    this.random = opts.random || Math.random;
    this.logger = opts.logger || console;
    this.onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
    this.shouldStop = opts.shouldStop || (() => false);
    this._cooldownCount = 0;
    this._blockedReason = null;
    this._consecutiveFailures = 0;
  }

  isBlocked() { return Boolean(this._blockedReason); }
  get blockedReason() { return this._blockedReason; }

  inspect(error, ctx = {}) { return classifyFailure({ error, ...ctx }); }

  // 规格 §5.2 第 3 条：consecutiveFailureLimit 是"当前阶段连续失败次数"，未限定 kind。
  // 只有 cancelled 不算失败（它不是失败，是用户主动停止）。
  noteOutcome(kind, ok) {
    if (ok) { this._consecutiveFailures = 0; return; }
    if (kind === 'cancelled') return;
    this._consecutiveFailures += 1;
  }

  async applyCooldown(kind = 'waf_block', meta = {}) {
    if (this._cooldownCount >= this.maxGlobalCooldowns) {
      this._blockedReason = 'cooldown_limit';
      throw Object.assign(new Error('冷却次数已达上限'), { reason: 'cooldown_limit', kind, meta });
    }
    const idx = Math.min(this._cooldownCount, this.cooldownsSec.length - 1);
    this._cooldownCount += 1;
    const waitMs = jitter(this.cooldownsSec[idx] * 1000, this.jitterRatio, this.random);
    const until = new Date(Date.now() + waitMs).toISOString();
    this._log({ event: 'cooldown_start', phase: 'cooldown', kind, cooldownIndex: this._cooldownCount, waitMs, cooldownUntil: until, ...meta });
    await this.sleep(waitMs, this.shouldStop);
    this._log({ event: 'cooldown_end', phase: 'cooldown', kind, cooldownIndex: this._cooldownCount, waitMs, cooldownUntil: until, ...meta });
    return waitMs;
  }

  _log(payload) {
    emitLog(this.logger, payload);
    // 规格 §4.4/§5.4：冷却必须能透到任务面板（倒计时），日志文件不够。
    if (typeof this.onEvent === 'function') {
      try { this.onEvent(payload); } catch (_) { /* 事件转发失败不影响采集 */ }
    }
  }

  async execute(task, ctx = {}) {
    if (typeof task !== 'function') throw new TypeError('task is not a function');
    let lastKind = null;
    let attempts = 0;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      attempts = attempt;
      if (this.shouldStop && this.shouldStop()) throw new CancelledError();
      try {
        const value = await task(attempt);
        this.noteOutcome(lastKind, true);
        return { ok: true, value, attempts, kind: null, issue: null };
      } catch (error) {
        if (error instanceof CancelledError || (error && isCancelledCode(error.code))) {
          throw error instanceof CancelledError ? error : new CancelledError(error && error.message);
        }
        const kind = this.inspect(error, ctx);
        lastKind = kind;
        const message = String((error && error.message) || kind);
        const baseIssue = {
          stage: ctx.stage, kind, message, attempts, section: ctx.section,
          itemId: ctx.itemId, albumId: ctx.albumId, severity: severityFor(kind),
        };

        if (kind === 'cancelled') throw new CancelledError(message);
        if (kind === 'login_required') {
          this.noteOutcome(kind, false);
          return { ok: false, attempts, kind, access: 'login_required', issue: makeIssue({ ...baseIssue, retryable: false }) };
        }
        if (kind === 'waf_block') {
          this.noteOutcome(kind, false);
          let waitMs = 0;
          try {
            waitMs = await this.applyCooldown(kind, { stage: ctx.stage, section: ctx.section });
          } catch (e) {
            if (e && e.reason === 'cooldown_limit') {
              return {
                ok: false, attempts, kind, access: 'blocked',
                issue: makeIssue({ ...baseIssue, message: '触发 WAF，冷却后仍未恢复或次数耗尽', retryable: false }),
                blocked: true,
              };
            }
            throw e;
          }
          return {
            ok: false, attempts, kind, access: 'blocked',
            issue: makeIssue({ ...baseIssue, message: `触发 WAF，冷却 ${waitMs}ms 后停止，等待用户确认再继续`, retryable: false }),
            blocked: true,
          };
        }
        if (NON_RETRYABLE.has(kind)) {
          this.noteOutcome(kind, false);
          return { ok: false, attempts, kind, issue: makeIssue({ ...baseIssue, retryable: false }) };
        }

        // 可重试：还有配额则退避后重试
        if (attempt < this.maxAttempts) {
          const base = this.backoffMs[Math.min(attempt - 1, this.backoffMs.length - 1)] || 1000;
          const waitMs = jitter(base, this.jitterRatio, this.random);
          this._log({ event: 'retry', phase: 'retry_wait', stage: ctx.stage, kind, attempt, waitMs });
          await this.sleep(waitMs, this.shouldStop);
          continue;
        }
        this.noteOutcome(kind, false);
        const overLimit = this._consecutiveFailures >= this.consecutiveFailureLimit;
        return {
          ok: false, attempts, kind,
          issue: makeIssue({ ...baseIssue, retryable: true }),
          overLimit,
        };
      }
    }
  }

  snapshot() {
    return {
      cooldownCount: this._cooldownCount,
      blocked: this.isBlocked(),
      blockedReason: this.blockedReason,
      consecutiveFailures: this._consecutiveFailures,
    };
  }
}

function createAbortContext(shouldStop) {
  return {
    stopped: () => Boolean(shouldStop && shouldStop()),
    throwIfStopped() { if (shouldStop && shouldStop()) throw new CancelledError(); },
  };
}

function progressSnapshot(policy) { return policy && policy.snapshot ? policy.snapshot() : {}; }

module.exports = {
  CancelledError, classifyFailure, jitter, RecoveryPolicy,
  createAbortContext, sleepAbortable, progressSnapshot, emitLog, isCancelledCode,
};
