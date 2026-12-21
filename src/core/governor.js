'use strict';
// 规格 §5.3：单一节奏控制器与运行锁。
//
// 职责边界（规格 §5.3「控制边界」）：
// - Governor 只调度"主动发起"的动作（导航、点击、滚动、单个媒体下载），
//   不干预浏览器对 CSS/JS/字体/iframe 的正常并行加载。
// - 采集函数本身不持有锁；叶子动作由外层调度，Governor 内部不再嵌套申请自身
//   （run 内部再调 run 直接就地执行，见 _als，防死锁）。
// - 「所有页面加载前做登录态/WAF/空白页检查；导航失败后关闭旧页面再重试」属于
//   runCapture 编排层（计划 Task 12），不在本模块实现，本模块不碰页面。
//
// 运行锁契约：acquireRunLock() 返回的 release() 必须由调用方在 finally 中调用。
// runCapture 内的申请/释放接线属计划 Task 12，本模块只保证契约完备。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { CancelledError, sleepAbortable, isCancelledCode } = require('./recovery');

const DEFAULT_STALE_MS = 6 * 3600 * 1000;

// 规格 §5.3「节奏分离」：条目间 detailPause、媒体间 mediaPause、阶段间 phasePause。
// 兼容计划早期草稿的 itemPause 写法（指条目间停顿），待计划落地后清理。
const PAUSE_MAP = { item: 'detailPause', media: 'mediaPause', phase: 'phasePause' };
const PAUSE_ALIAS = { detailPause: 'itemPause' };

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

function isProcessAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    // EPERM = 进程存在但无权限发信号，仍算存活。
    return e.code === 'EPERM';
  }
}

function acquireRunLock(runtimeDir, opts = {}) {
  if (!runtimeDir || typeof runtimeDir !== 'string') throw new TypeError('runtimeDir is required');
  const dir = path.resolve(runtimeDir);
  fs.mkdirSync(dir, { recursive: true });
  const lockPath = path.join(dir, 'run.lock');
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  // staleMs <= 0 会让任何锁立即"超时"，把活锁误回收 → 两个进程同时跑。只接受正有限数。
  const staleMs = Number.isFinite(opts.staleMs) && opts.staleMs > 0 ? opts.staleMs : DEFAULT_STALE_MS;
  const token = crypto.randomBytes(8).toString('hex');
  const pid = Number.isFinite(opts.pid) ? opts.pid : process.pid;
  const runId = opts.runId || token;
  const body = JSON.stringify({ runId, pid, startedAt: now, token });

  // 第一次尝试：原子创建；EEXIST 时判定是否陈旧，陈旧则回收后重试一次。
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeSync(fd, body);
      } finally {
        fs.closeSync(fd);
      }
      let released = false;
      return {
        path: lockPath,
        token,
        release() {
          if (released) return;
          released = true;
          try {
            // 只删自己持有的锁：锁被回收后可能已被别人重建。
            const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
            if (cur && cur.token === token) fs.unlinkSync(lockPath);
          } catch (_) { /* 锁已不存在或不可读：无需释放 */ }
        },
      };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let info = null;
      try { info = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch (_) { info = null; }
      // 损坏的锁文件（非法 JSON）解析为 null → 按陈旧锁回收。
      const started = info && Number.isFinite(info.startedAt) ? info.startedAt : 0;
      const alive = Boolean(info) && isProcessAlive(info.pid);
      // startedAt 在未来（时钟回拨）时 now - started 为负，不会超过 staleMs：
      // 只要 pid 还活着就不算陈旧，这是正确行为。
      const stale = !info || now - started > staleMs || !alive;
      if (stale) {
        try {
          fs.unlinkSync(lockPath);
          // 规格 §5.3：陈旧锁回收必须留诊断日志。
          emitLog(opts.logger, {
            event: 'lock_reclaimed',
            staleRunId: (info && info.runId) || null,
            stalePid: (info && info.pid) || null,
            startedAt: started,
            reason: alive ? 'timeout' : 'pid_dead',
          });
          continue;
        } catch (_) { /* 回收竞争失败：下面报 RUN_LOCKED */ }
      }
      throw Object.assign(new Error(`已有采集任务在运行（${(info && info.runId) || 'unknown'}）`), {
        code: 'RUN_LOCKED',
        lock: info,
      });
    }
  }
  throw Object.assign(new Error('运行锁获取失败'), { code: 'RUN_LOCKED', lock: null });
}

class RequestGovernor {
  constructor(opts = {}) {
    this.timing = opts.timing || {};
    this.policy = opts.policy || null;
    this.random = opts.random || Math.random;
    this.logger = opts.logger || console;
    this.sleep = opts.sleep || ((ms, shouldStop) => sleepAbortable(ms, shouldStop));
    this.shouldStop = opts.shouldStop || (() => false);
    this.runId = opts.runId || null;
    this.stats = { actions: 0 };
    this._chain = Promise.resolve();
    // 标记"当前调用栈来自已入队任务"：只有这类内层 run 才就地执行（防死锁）。
    // 不能用实例级计数器——那会把外部并发调用误判成嵌套，串行直接失效。
    this._als = new AsyncLocalStorage();
  }

  // 取 [lo, hi]；畸形输入退回 fallback，且保证有限、非负、lo <= hi。
  // 长度不足、非数组、非数字统一落到 Number() → NaN → fallback 这一条路径。
  _range(key, fallback = [0, 0]) {
    const raw = this.timing ? this.timing[key] : undefined;
    if (!Array.isArray(raw)) return fallback;
    const a = Number(raw[0]);
    const b = Number(raw[1]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return fallback;
    return [Math.max(0, Math.min(a, b)), Math.max(0, Math.max(a, b))];
  }

  _hasTiming(key) {
    // 直接判断"是否有可用配置"，不再借 _range(key, null) 的返回值做副作用探测。
    // 元素非数字视为不可用：否则畸形 detailPause 会挡住 itemPause 别名，静默变成不停顿。
    const raw = this.timing ? this.timing[key] : undefined;
    if (!Array.isArray(raw)) return false;
    return Number.isFinite(Number(raw[0])) && Number.isFinite(Number(raw[1]));
  }

  // detailPause 优先，缺失时回落到别名 itemPause。
  _pauseKey(kind) {
    const key = PAUSE_MAP[kind];
    if (!key) return null;
    if (this._hasTiming(key)) return key;
    const alias = PAUSE_ALIAS[key];
    if (alias && this._hasTiming(alias)) return alias;
    return key;
  }

  _pick(key, fallback = [0, 0]) {
    const [lo, hi] = this._range(key, fallback);
    // 闭区间 [lo, hi]：random→1 取到 hi（Math.round 而非 Math.floor）。
    return Math.round(lo + this.random() * (hi - lo));
  }

  run(label, task) {
    if (typeof task !== 'function') throw new TypeError('task is not a function');
    const execute = async () => {
      if (this.shouldStop()) throw new CancelledError();
      if (this.policy && this.policy.isBlocked()) {
        throw Object.assign(new Error('采集已被暂停'), {
          code: 'blocked',
          reason: this.policy.blockedReason,
        });
      }
      this.stats.actions += 1;
      try {
        return await task();
      } catch (err) {
        // 取消不是错误：用户停止时每个在飞叶子都会抛 CancelledError，
        // 逐条记 run_error 只会把真实故障刷掉。
        if (!(err instanceof CancelledError) && !(err && isCancelledCode(err.code))) {
          emitLog(this.logger, {
            event: 'run_error',
            label,
            runId: this.runId,
            code: (err && err.code) || null,
            message: (err && err.message) || String(err),
          });
        }
        throw err;
      }
    };
    // 已在某个入队任务内：叶子动作就地执行，避免等自己占着的 _chain。
    if (this._als.getStore() === this) return execute();
    // _chain 只会是已吞掉错误的 promise（见下一行），所以无需再传 reject 处理器。
    const p = this._chain.then(() => this._als.run(this, execute));
    this._chain = p.catch(() => {}); // 失败不打断链，后续任务照常排队
    return p;
  }

  async pause(kind, meta = {}) {
    const key = this._pauseKey(kind);
    if (!key) return 0;
    const ms = this._pick(key, [0, 0]);
    if (ms > 0) {
      emitLog(this.logger, { event: 'pause', kind, waitMs: ms, ...meta });
      await this.sleep(ms, this.shouldStop);
    }
    return ms;
  }

  snapshot() {
    const base = { ...this.stats };
    // policy 状态优先，stats 为兜底；policy 若含同名键会覆盖。
    return { ...base, ...(this.policy && this.policy.snapshot ? this.policy.snapshot() : {}) };
  }
}

module.exports = { isProcessAlive, acquireRunLock, RequestGovernor, emitLog };
