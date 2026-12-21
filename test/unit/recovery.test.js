'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CancelledError, classifyFailure, jitter, RecoveryPolicy,
  createAbortContext, sleepAbortable, progressSnapshot,
} = require('../../src/core/recovery');
const { createLogger } = require('../../src/util/log');

// 注入式 sleep：记录调用参数，永不真实等待。
function recorderSleep() {
  const waits = [];
  const fn = async (ms) => { waits.push(ms); };
  fn.waits = waits;
  return fn;
}

const sortedKeys = (obj) => Object.keys(obj).sort();
const parseLogs = (logs) => logs.map((line) => JSON.parse(line));

// ---------------------------------------------------------------------------
// CancelledError
// ---------------------------------------------------------------------------

test('CancelledError is an Error subclass with name and code', () => {
  const e = new CancelledError();
  assert.ok(e instanceof Error);
  assert.equal(e.name, 'CancelledError');
  assert.equal(e.code, 'cancelled');
  assert.equal(e.message, '已停止');
  assert.equal(new CancelledError('自定义').message, '自定义');
});

// ---------------------------------------------------------------------------
// classifyFailure：规格 §5.1 表格逐条证据（A2）
// ---------------------------------------------------------------------------

test('classifyFailure: cancelled wins over everything', () => {
  assert.equal(classifyFailure({ error: new CancelledError() }), 'cancelled');
  assert.equal(classifyFailure({ code: 'cancelled' }), 'cancelled');
  assert.equal(classifyFailure({ error: { code: 'cancelled' } }), 'cancelled');
  // E17 优先级：cancelled 高于 login_required 的全部文本证据
  assert.equal(classifyFailure({ error: { code: 'cancelled' }, bodyText: '扫码登录' }), 'cancelled');
});

test('cancelled is recognized in both code casings (repo throws uppercase CANCELLED)', async () => {
  // 仓内既有取消码是大写：src/cli.js:381、src/session/login.js:15、src/core/capture.js:171、
  // src/web/server.js:492、src/web/tasks.js:81。只认小写会把真实停止判成 unknown → 退避重试 3 次。
  for (const code of ['cancelled', 'CANCELLED', 'Cancelled']) {
    assert.equal(classifyFailure({ code }), 'cancelled', code);
    assert.equal(classifyFailure({ error: { code } }), 'cancelled', code);
    const policy = new RecoveryPolicy({ sleep: async () => {}, maxAttempts: 3, logger: () => {} });
    await assert.rejects(
      () => policy.execute(async () => { throw Object.assign(new Error('已停止'), { code }); }, {}),
      (e) => e instanceof CancelledError && e.code === 'cancelled',
      code,
    );
  }
});

test('classifyFailure: waf_block evidence set', () => {
  // HTTP 501
  assert.equal(classifyFailure({ httpStatus: 501 }), 'waf_block');
  assert.equal(classifyFailure({ status: 501 }), 'waf_block');
  assert.equal(classifyFailure({ error: { status: 501 } }), 'waf_block');
  // URL 主机 waf.tencent.com
  assert.equal(classifyFailure({ url: 'https://waf.tencent.com/501.page' }), 'waf_block');
  // 标题 / 正文特征文本
  assert.equal(classifyFailure({ pageTitle: '501错误' }), 'waf_block');
  assert.equal(classifyFailure({ bodyText: '访问被拦截' }), 'waf_block');
  assert.equal(classifyFailure({ bodyText: '页面访问受限' }), 'waf_block');
  assert.equal(classifyFailure({ bodyText: '请求被拦截' }), 'waf_block');
  // E4 bodySample 别名
  assert.equal(classifyFailure({ bodySample: '访问被拦截' }), 'waf_block');
});

test('classifyFailure: blank_page evidence set', () => {
  assert.equal(classifyFailure({ url: 'about:blank' }), 'blank_page');
  assert.equal(classifyFailure({ error: { url: 'about:blank' } }), 'blank_page'); // E7
  assert.equal(classifyFailure({ code: 'BLANK_PAGE' }), 'blank_page');
  assert.equal(classifyFailure({ code: 'NAV_TIMEOUT' }), 'blank_page');
  // 导航超时 / 没有目标 frame / no target frame
  assert.equal(classifyFailure({ message: '导航超时' }), 'blank_page');
  assert.equal(classifyFailure({ message: '导航完成但没有目标 frame' }), 'blank_page');
  assert.equal(classifyFailure({ message: 'no target frame found' }), 'blank_page');
});

test('classifyFailure: login_required evidence set', () => {
  assert.equal(classifyFailure({ url: 'https://xui.ptlogin2.qq.com/cgi-bin/xlogin' }), 'login_required');
  assert.equal(classifyFailure({ url: 'https://graph.qq.com/xlogin' }), 'login_required'); // E16
  assert.equal(classifyFailure({ code: 'LOGIN_REQUIRED' }), 'login_required');
  assert.equal(classifyFailure({ message: 'LOGIN_REQUIRED' }), 'login_required');
  assert.equal(classifyFailure({ errorMessage: 'LOGIN_REQUIRED' }), 'login_required'); // E5
  assert.equal(classifyFailure({ bodyText: '请进入登录页' }), 'login_required'); // E2
  assert.equal(classifyFailure({ message: '页面出现扫码登录' }), 'login_required');
  assert.equal(classifyFailure({ bodyText: '登录态缺失' }), 'login_required');
});

test('classifyFailure: page_structure evidence set', () => {
  assert.equal(classifyFailure({ code: 'PAGE_STRUCTURE' }), 'page_structure');
  assert.equal(classifyFailure({ message: 'page_structure' }), 'page_structure'); // E8
  assert.equal(classifyFailure({ message: 'feed 结构未匹配' }), 'page_structure');
  assert.equal(classifyFailure({ message: '选择器 0 命中' }), 'page_structure');
  assert.equal(classifyFailure({ message: 'frame 类型变化' }), 'page_structure');
  assert.equal(classifyFailure({ message: '列表结构自检失败' }), 'page_structure');
});

test('classifyFailure: page_stalled evidence set', () => {
  assert.equal(classifyFailure({ code: 'PAGE_STALLED' }), 'page_stalled');
  assert.equal(classifyFailure({ message: 'page_stalled' }), 'page_stalled');
  assert.equal(classifyFailure({ message: '翻页停滞' }), 'page_stalled');
  assert.equal(classifyFailure({ message: '页码与内容指纹未变化' }), 'page_stalled');
  assert.equal(classifyFailure({ message: '内容指纹未变化' }), 'page_stalled');
});

test('classifyFailure: network_error evidence set', () => {
  for (const code of ['ETIMEDOUT', 'ENOTFOUND', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ERR_ABORTED', 'DOWNLOAD_TIMEOUT']) {
    assert.equal(classifyFailure({ code }), 'network_error', `code ${code}`);
  }
  assert.equal(classifyFailure({ message: 'net::ERR_ABORTED' }), 'network_error');
  assert.equal(classifyFailure({ message: '连接失败' }), 'network_error');
  assert.equal(classifyFailure({ message: 'DNS 解析失败' }), 'network_error');
  assert.equal(classifyFailure({ message: '连接重置' }), 'network_error');
  assert.equal(classifyFailure({ message: '下载超时' }), 'network_error');
  assert.equal(classifyFailure({ message: '下载失败' }), 'network_error');
});

test('classifyFailure: selector_timeout evidence set (only without network evidence)', () => {
  assert.equal(classifyFailure({ errorName: 'TimeoutError' }), 'selector_timeout'); // E6
  assert.equal(classifyFailure({ name: 'TimeoutError' }), 'selector_timeout');
  assert.equal(classifyFailure({ code: 'SELECTOR_TIMEOUT' }), 'selector_timeout');
  assert.equal(classifyFailure({ message: '选择器超时' }), 'selector_timeout');
  assert.equal(classifyFailure({ message: '等待超时' }), 'selector_timeout');
  // E1：网络码在场时不允许被裸"超时"抢走
  assert.equal(classifyFailure({ code: 'ETIMEDOUT', message: '超时' }), 'network_error');
});

test('classifyFailure: download_invalid evidence set', () => {
  assert.equal(classifyFailure({ code: 'DOWNLOAD_INVALID' }), 'download_invalid');
  assert.equal(classifyFailure({ httpStatus: 206, incomplete: true }), 'download_invalid');
  assert.equal(classifyFailure({ status: 206, truncated: true }), 'download_invalid');
  assert.equal(classifyFailure({ message: '内容类型不符' }), 'download_invalid');
  assert.equal(classifyFailure({ message: '文件为空' }), 'download_invalid');
  assert.equal(classifyFailure({ message: '容器校验失败' }), 'download_invalid');
  assert.equal(classifyFailure({ message: '字节不完整' }), 'download_invalid');
  assert.equal(classifyFailure({ message: '范围不完整' }), 'download_invalid');
});

test('classifyFailure: media_unsupported evidence set', () => {
  assert.equal(classifyFailure({ url: 'blob:https://h5.qzone.qq.com/abc' }), 'media_unsupported');
  assert.equal(classifyFailure({ message: 'MSE 无直链' }), 'media_unsupported');
  assert.equal(classifyFailure({ message: 'HLS 分段' }), 'media_unsupported');
  assert.equal(classifyFailure({ message: 'DASH 清单' }), 'media_unsupported');
  assert.equal(classifyFailure({ message: '分段流无法合并' }), 'media_unsupported');
  assert.equal(classifyFailure({ message: 'stream_unsupported' }), 'media_unsupported');
  assert.equal(classifyFailure({ message: 'unsupported' }), 'media_unsupported'); // E9
  assert.equal(classifyFailure({ code: 'MEDIA_UNSUPPORTED' }), 'media_unsupported');
});

test('classifyFailure: media_missing evidence set', () => {
  assert.equal(classifyFailure({ code: 'MEDIA_MISSING' }), 'media_missing');
  assert.equal(classifyFailure({ message: 'media_missing' }), 'media_missing'); // E10
});

test('classifyFailure: item_unavailable evidence set', () => {
  assert.equal(classifyFailure({ status: 404 }), 'item_unavailable');
  assert.equal(classifyFailure({ httpStatus: 410 }), 'item_unavailable');
  assert.equal(classifyFailure({ code: 'ITEM_UNAVAILABLE' }), 'item_unavailable');
  assert.equal(classifyFailure({ message: 'item_is_deleted' }), 'item_unavailable'); // E12
  assert.equal(classifyFailure({ message: '说说已删除' }), 'item_unavailable');
  assert.equal(classifyFailure({ message: '权限不可见' }), 'item_unavailable');
  assert.equal(classifyFailure({ message: '该内容不可见' }), 'item_unavailable');
});

test('classifyFailure: disk_error evidence set', () => {
  assert.equal(classifyFailure({ code: 'ENOSPC' }), 'disk_error');
  assert.equal(classifyFailure({ code: 'EACCES' }), 'disk_error');
  assert.equal(classifyFailure({ code: 'EPERM' }), 'disk_error'); // E11
  assert.equal(classifyFailure({ code: 'EROFS' }), 'disk_error');
  assert.equal(classifyFailure({ message: 'ENOSPC: no space left on device' }), 'disk_error');
});

test('classifyFailure: unknown fallback', () => {
  assert.equal(classifyFailure({}), 'unknown');
  assert.equal(classifyFailure({ code: 'SOMETHING_ELSE' }), 'unknown');
});

// ---------------------------------------------------------------------------
// A3：403 不再单独判 WAF
// ---------------------------------------------------------------------------

test('classifyFailure: 403 alone is item_unavailable, 403 + WAF DOM text is waf_block', () => {
  assert.equal(classifyFailure({ status: 403, bodyText: '访问被拦截' }), 'waf_block');
  assert.equal(classifyFailure({ status: 403 }), 'item_unavailable');
  assert.equal(classifyFailure({ httpStatus: 403, pageTitle: '页面访问受限' }), 'waf_block');
  assert.equal(classifyFailure({ status: 501 }), 'waf_block');
  // 403 落 item_unavailable 后不再消耗全局冷却配额
  const policy = makePolicy();
  return policy.execute(async () => { throw Object.assign(new Error('forbidden'), { status: 403 }); }, { stage: 'detail' })
    .then((res) => {
      assert.equal(res.kind, 'item_unavailable');
      assert.equal(res.blocked, undefined);
      assert.equal(policy.snapshot().cooldownCount, 0);
    });
});

// ---------------------------------------------------------------------------
// B3：入参归零
// ---------------------------------------------------------------------------

test('classifyFailure tolerates null, undefined, string and number inputs', () => {
  assert.equal(classifyFailure(null), 'unknown');
  assert.equal(classifyFailure(undefined), 'unknown');
  assert.equal(classifyFailure('x'), 'unknown');
  assert.equal(classifyFailure(0), 'unknown');
  assert.equal(classifyFailure(), 'unknown');
});

// ---------------------------------------------------------------------------
// 完整优先级链（E19–E21）
// ---------------------------------------------------------------------------

test('classifyFailure priority: cancelled > waf_block > blank_page > login_required', () => {
  assert.equal(classifyFailure({ error: { code: 'cancelled' }, status: 501 }), 'cancelled');
  // waf_block 在 blank_page 之前（A3 修正后仍需 DOM 证据，故用 501 + about:blank 组合）
  assert.equal(classifyFailure({ status: 501, url: 'about:blank' }), 'waf_block');
  assert.equal(classifyFailure({ url: 'about:blank', status: 403 }), 'blank_page');
  // waf_block 在 login_required 之前
  assert.equal(classifyFailure({ status: 501, code: 'LOGIN_REQUIRED' }), 'waf_block');
});

test('classifyFailure priority: blank_page > page_structure > page_stalled', () => {
  assert.equal(classifyFailure({ code: 'BLANK_PAGE', message: '结构未匹配' }), 'blank_page');
  assert.equal(classifyFailure({ code: 'PAGE_STRUCTURE', message: '翻页停滞' }), 'page_structure');
});

test('classifyFailure priority: page_stalled > network > selector_timeout', () => {
  assert.equal(classifyFailure({ code: 'PAGE_STALLED', message: '超时' }), 'page_stalled');
  assert.equal(classifyFailure({ code: 'ETIMEDOUT', message: '等待超时' }), 'network_error');
  assert.equal(classifyFailure({ message: '等待超时', code: 'SELECTOR_TIMEOUT' }), 'selector_timeout');
});

test('classifyFailure priority: selector_timeout > download_invalid > media_unsupported > media_missing', () => {
  assert.equal(classifyFailure({ message: '等待超时', code: 'DOWNLOAD_INVALID' }), 'selector_timeout');
  assert.equal(classifyFailure({ code: 'DOWNLOAD_INVALID', message: 'unsupported' }), 'download_invalid');
  assert.equal(classifyFailure({ code: 'MEDIA_UNSUPPORTED', message: 'media_missing' }), 'media_unsupported');
  assert.equal(classifyFailure({ code: 'ENOSPC', message: 'media_missing' }), 'media_missing'); // E18
});

test('classifyFailure priority: media_missing > item_unavailable > disk_error > unknown', () => {
  assert.equal(classifyFailure({ code: 'ITEM_UNAVAILABLE', status: 404 }), 'item_unavailable'); // E20
  assert.equal(classifyFailure({ code: 'ENOSPC', message: 'download_invalid' }), 'download_invalid');
  assert.equal(classifyFailure({ code: 'ITEM_UNAVAILABLE' }), 'item_unavailable');
  assert.equal(classifyFailure({ code: 'WHATEVER' }), 'unknown');
});

// ---------------------------------------------------------------------------
// C1：jitter 只加不减
// ---------------------------------------------------------------------------

test('jitter adds 0–20% (lower bound is base)', () => {
  assert.equal(jitter(100, 0.2, () => 0), 100);
  assert.equal(jitter(100, 0.2, () => 1), 120);
  assert.equal(jitter(100, 0.2, () => 0.5), 110);
  assert.equal(jitter(0, 0.2, () => 0.5), 0);
  assert.equal(jitter(3000, 0.2, () => 0.25), 3150);
});

// ---------------------------------------------------------------------------
// RecoveryPolicy 构造与边界
// ---------------------------------------------------------------------------

test('RecoveryPolicy clamps maxAttempts and fills defaults', () => {
  assert.equal(new RecoveryPolicy({ maxAttempts: 1 }).maxAttempts, 1);
  assert.equal(new RecoveryPolicy({ maxAttempts: 0 }).maxAttempts, 1);
  assert.equal(new RecoveryPolicy({ maxAttempts: -5 }).maxAttempts, 1);
  const d = new RecoveryPolicy();
  assert.equal(d.maxAttempts, 3);
  assert.deepEqual(d.backoffMs, [2000, 6000]);
  assert.deepEqual(d.cooldownsSec, [30, 120, 300]);
  assert.equal(d.jitterRatio, 0.2);
  assert.equal(d.maxGlobalCooldowns, 3);
  assert.equal(d.consecutiveFailureLimit, 5);
  assert.equal(d.isBlocked(), false);
  assert.equal(d.blockedReason, null);
});

// ---------------------------------------------------------------------------
// applyCooldown
// ---------------------------------------------------------------------------

test('applyCooldown advances index, saturates at last value, then throws cooldown_limit', async () => {
  const sleep = recorderSleep();
  const policy = new RecoveryPolicy({
    cooldownsSec: [10, 20, 30], maxGlobalCooldowns: 4, jitterRatio: 0.2,
    sleep, random: () => 0,
  });
  await policy.applyCooldown('waf_block');
  await policy.applyCooldown('waf_block');
  await policy.applyCooldown('waf_block');
  await policy.applyCooldown('waf_block'); // 索引饱和在最后一个值
  assert.deepEqual(sleep.waits, [10000, 20000, 30000, 30000]);
  assert.equal(policy.snapshot().cooldownCount, 4);
  await assert.rejects(() => policy.applyCooldown('waf_block'), (e) => e.reason === 'cooldown_limit');
  assert.equal(policy.isBlocked(), true);
  assert.equal(policy.blockedReason, 'cooldown_limit');
});

test('applyCooldown quota never resets after a success', async () => {
  const sleep = recorderSleep();
  const policy = new RecoveryPolicy({ cooldownsSec: [10, 20], maxGlobalCooldowns: 2, sleep, random: () => 0 });
  await policy.applyCooldown('waf_block');
  await policy.execute(async () => 'ok', {}); // 成功操作不重置冷却计数
  await policy.applyCooldown('waf_block');
  await assert.rejects(() => policy.applyCooldown('waf_block'), (e) => e.reason === 'cooldown_limit');
  assert.deepEqual(sleep.waits, [10000, 20000]);
});

test('applyCooldown honours both jitter bounds (random 0 and 1)', async () => {
  const low = makePolicy({ cooldownsSec: [10], jitterRatio: 0.2, random: () => 0 });
  await low.applyCooldown('waf_block');
  assert.deepEqual(low.sleepRecorder.waits, [10000]);

  const high = makePolicy({ cooldownsSec: [10], jitterRatio: 0.2, random: () => 1 });
  await high.applyCooldown('waf_block');
  assert.deepEqual(high.sleepRecorder.waits, [12000]);
});

test('applyCooldown actually awaits sleep', async () => {
  const policy = makePolicy({ cooldownsSec: [1] });
  const waitMs = await policy.applyCooldown('waf_block');
  assert.ok(waitMs > 0);
  assert.notEqual(policy.sleepRecorder.waits.length, 0);
});

test('applyCooldown is cancellable while waiting (A1 timing)', async () => {
  // 走真实 sleepAbortable（生产路径）：300s 冷却必须在 500ms 内被取消打断。
  let stop = false;
  const policy = new RecoveryPolicy({
    cooldownsSec: [300], jitterRatio: 0, random: () => 0, shouldStop: () => stop,
    logger: { log: () => {} },
  });
  const keepalive = setInterval(() => {}, 50);
  const start = Date.now();
  try {
    setTimeout(() => { stop = true; }, 30);
    await assert.rejects(() => policy.applyCooldown('waf_block'), (e) => e instanceof CancelledError);
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 500, `cooldown cancellation took ${elapsed}ms`);
  } finally {
    clearInterval(keepalive);
  }
});

// ---------------------------------------------------------------------------
// execute 返回契约
// ---------------------------------------------------------------------------

function makePolicy(extra = {}) {
  const sleep = recorderSleep();
  const logs = [];
  const policy = new RecoveryPolicy({
    maxAttempts: 3, backoffMs: [100, 300], jitterRatio: 0.2,
    cooldownsSec: [10, 20, 30], maxGlobalCooldowns: 3, consecutiveFailureLimit: 5,
    sleep, random: () => 0, logger: { log: (...a) => logs.push(a.join(' ')) },
    ...extra,
  });
  policy.sleepRecorder = sleep;
  policy.logs = logs;
  return policy;
}

test('execute returns success shape on first attempt', async () => {
  const policy = makePolicy();
  const res = await policy.execute(async () => 'done', { stage: 'detail' });
  assert.deepEqual(sortedKeys(res), ['attempts', 'issue', 'kind', 'ok', 'value']);
  assert.deepEqual(res, { ok: true, value: 'done', attempts: 1, kind: null, issue: null });
  assert.deepEqual(policy.sleepRecorder.waits, []);
});

test('execute retries retryable timeout then succeeds on 3rd attempt with 2 backoffs', async () => {
  const policy = makePolicy();
  let n = 0;
  const res = await policy.execute(async () => {
    n += 1;
    if (n < 3) throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    return 'done';
  }, { stage: 'detail', section: 'feed', itemId: 'f1' });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 3);
  assert.equal(res.value, 'done');
  assert.deepEqual(policy.sleepRecorder.waits, [100, 300]);
});

test('execute exhausts retries and marks issue retryable', async () => {
  const policy = makePolicy();
  const res = await policy.execute(async () => {
    throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  }, { stage: 'detail', section: 'feed', itemId: 'f1' });
  assert.deepEqual(sortedKeys(res), ['attempts', 'issue', 'kind', 'ok', 'overLimit']);
  assert.equal(res.ok, false);
  assert.equal(res.kind, 'selector_timeout');
  assert.equal(res.attempts, 3);
  assert.equal(res.issue.retryable, true);
  assert.equal(res.issue.attempts, 3);
  assert.equal(res.issue.kind, 'selector_timeout');
  assert.equal(res.issue.stage, 'detail');
  assert.equal(res.issue.section, 'feed');
  assert.equal(res.issue.itemId, 'f1');
  assert.equal(res.overLimit, false);
  assert.deepEqual(policy.sleepRecorder.waits, [100, 300]);
});

test('execute honours backoff cap when maxAttempts exceeds backoffMs length', async () => {
  const policy = makePolicy({ maxAttempts: 5, backoffMs: [100, 300] });
  const res = await policy.execute(async () => { throw new Error('boom'); }, { stage: 'detail' });
  assert.equal(res.ok, false);
  assert.equal(res.attempts, 5);
  assert.deepEqual(policy.sleepRecorder.waits, [100, 300, 300, 300]);
});

test('execute passes 1-based attempt numbers to the task', async () => {
  const policy = makePolicy();
  const seen = [];
  await policy.execute(async (attempt) => {
    seen.push(attempt);
    throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  }, { stage: 'detail' });
  assert.deepEqual(seen, [1, 2, 3]);
});

test('execute reports overLimit at consecutiveFailureLimit', async () => {
  const policy = makePolicy({ maxAttempts: 1, consecutiveFailureLimit: 1 });
  const res = await policy.execute(async () => { throw new Error('boom'); }, { stage: 'detail' });
  assert.equal(res.ok, false);
  assert.equal(res.overLimit, true);
});

test('execute stops immediately on non-retryable media_unsupported', async () => {
  const policy = makePolicy();
  let n = 0;
  const res = await policy.execute(async () => {
    n += 1;
    throw Object.assign(new Error('unsupported'), { code: 'MEDIA_UNSUPPORTED' });
  }, { stage: 'media' });
  assert.deepEqual(sortedKeys(res), ['attempts', 'issue', 'kind', 'ok']);
  assert.equal(res.ok, false);
  assert.equal(res.kind, 'media_unsupported');
  assert.equal(res.attempts, 1);
  assert.equal(n, 1);
  assert.equal(res.issue.retryable, false);
  assert.deepEqual(policy.sleepRecorder.waits, []);
});

test('execute stops immediately on non-retryable media_missing and page_structure', async () => {
  const policy = makePolicy();
  const missing = await policy.execute(async () => {
    throw Object.assign(new Error('gone'), { code: 'MEDIA_MISSING' });
  }, { stage: 'media' });
  assert.equal(missing.kind, 'media_missing');
  assert.equal(missing.attempts, 1);
  assert.equal(missing.issue.retryable, false);
  const structure = await policy.execute(async () => {
    throw Object.assign(new Error('结构未匹配'), { code: 'PAGE_STRUCTURE' });
  }, { stage: 'page' });
  assert.equal(structure.kind, 'page_structure');
  assert.equal(structure.attempts, 1);
  assert.deepEqual(policy.sleepRecorder.waits, []);
});

test('execute retries blank_page and page_stalled (spec retryable kinds)', async () => {
  const policy = makePolicy();
  let n = 0;
  const res = await policy.execute(async () => {
    n += 1;
    if (n === 1) throw Object.assign(new Error('about:blank'), { code: 'BLANK_PAGE' });
    if (n === 2) throw Object.assign(new Error('page_stalled'), { code: 'PAGE_STALLED' });
    return 'ok';
  }, { stage: 'page' });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 3);
  assert.deepEqual(policy.sleepRecorder.waits, [100, 300]);
});

test('execute returns login_required access after a single attempt', async () => {
  const policy = makePolicy();
  let n = 0;
  const res = await policy.execute(async () => {
    n += 1;
    throw Object.assign(new Error('login'), { code: 'LOGIN_REQUIRED' });
  }, { stage: 'page' });
  assert.deepEqual(sortedKeys(res), ['access', 'attempts', 'issue', 'kind', 'ok']);
  assert.equal(res.ok, false);
  assert.equal(res.access, 'login_required');
  assert.equal(res.kind, 'login_required');
  assert.equal(res.attempts, 1);
  assert.equal(n, 1);
  assert.equal(res.issue.retryable, false);
  assert.deepEqual(policy.sleepRecorder.waits, []);
});

test('execute returns blocked for waf_block after one cooldown', async () => {
  const policy = makePolicy();
  let n = 0;
  const res = await policy.execute(async () => {
    n += 1;
    throw Object.assign(new Error('waf'), { status: 501 });
  }, { stage: 'page', section: 'feed' });
  assert.deepEqual(sortedKeys(res), ['access', 'attempts', 'blocked', 'issue', 'kind', 'ok']);
  assert.equal(res.ok, false);
  assert.equal(res.access, 'blocked');
  assert.equal(res.blocked, true);
  assert.equal(res.kind, 'waf_block');
  assert.equal(res.attempts, 1);
  assert.equal(n, 1);
  assert.deepEqual(policy.sleepRecorder.waits, [10000]); // 冷却 cooldownsSec[0] 而非退避
  assert.equal(policy.snapshot().cooldownCount, 1);
});

test('execute returns blocked after cooldown_limit is reached', async () => {
  const policy = makePolicy({ maxGlobalCooldowns: 1 });
  await policy.execute(async () => { throw Object.assign(new Error('waf'), { status: 501 }); }, { stage: 'page' });
  const second = await policy.execute(async () => { throw Object.assign(new Error('waf'), { status: 501 }); }, { stage: 'page' });
  assert.equal(second.blocked, true);
  assert.equal(second.access, 'blocked');
  assert.equal(second.issue.retryable, false); // F2：冷却不是可重试错误
  assert.equal(policy.isBlocked(), true);
});

test('execute does not retry when maxAttempts is 1', async () => {
  const policy = makePolicy({ maxAttempts: 1 });
  let n = 0;
  const res = await policy.execute(async () => {
    n += 1;
    throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  }, { stage: 'detail' });
  assert.equal(n, 1);
  assert.equal(res.attempts, 1);
  assert.equal(res.ok, false);
  assert.deepEqual(policy.sleepRecorder.waits, []);
});

test('execute rethrows CancelledError without consuming a retry', async () => {
  const policy = makePolicy();
  let n = 0;
  await assert.rejects(() => policy.execute(async () => {
    n += 1;
    throw new CancelledError();
  }, {}), CancelledError);
  assert.equal(n, 1);
  assert.deepEqual(policy.sleepRecorder.waits, []);
});

test('execute rethrows cancellation signalled by code and by shouldStop', async () => {
  const policy = makePolicy();
  await assert.rejects(() => policy.execute(async () => {
    throw Object.assign(new Error('stop'), { code: 'cancelled' });
  }, {}), (e) => {
    assert.ok(e instanceof CancelledError); // 归一化为 CancelledError 实例
    return true;
  });

  const stopped = makePolicy({ shouldStop: () => true });
  await assert.rejects(() => stopped.execute(async () => 'never', {}), CancelledError);
  assert.deepEqual(stopped.sleepRecorder.waits, []);
});

test('execute throws TypeError for a non-function task (F1)', async () => {
  const policy = makePolicy();
  await assert.rejects(async () => policy.execute(null), /task is not a function/);
  await assert.rejects(async () => policy.execute('nope'), TypeError);
  await assert.rejects(async () => policy.execute(), TypeError);
});

test('execute cancels during WAF cooldown and rethrows (D2)', async () => {
  // 真实 sleepAbortable：冷却期间停止 → sleep 抛 CancelledError → e.reason !== 'cooldown_limit' → 重抛。
  let stop = false;
  const policy = new RecoveryPolicy({
    maxAttempts: 3, backoffMs: [100, 300], cooldownsSec: [10000], jitterRatio: 0,
    random: () => 0, shouldStop: () => stop, logger: { log: () => {} },
  });
  const keepalive = setInterval(() => {}, 50);
  try {
    const start = Date.now();
    const pr = policy.execute(async () => { throw Object.assign(new Error('w'), { status: 501 }); }, { stage: 'page' });
    setTimeout(() => { stop = true; }, 30);
    await assert.rejects(() => pr, (e) => e instanceof CancelledError);
    assert.ok(Date.now() - start < 500, `execute cooldown cancellation took ${Date.now() - start}ms`);
  } finally {
    clearInterval(keepalive);
  }
  assert.equal(policy.isBlocked(), false);
});

// ---------------------------------------------------------------------------
// RETRYABLE / NON_RETRYABLE 成员逐个验证（E22 / E23）
// ---------------------------------------------------------------------------

// 每个 kind 用规格里真实的识别证据构造，避免"码名相同但正则不匹配"的假通过。
const KIND_EVIDENCE = {
  blank_page: { code: 'BLANK_PAGE' },
  page_stalled: { code: 'PAGE_STALLED' },
  selector_timeout: { code: 'SELECTOR_TIMEOUT' },
  network_error: { code: 'ETIMEDOUT' },
  download_invalid: { code: 'DOWNLOAD_INVALID' },
  unknown: {},
  login_required: { code: 'LOGIN_REQUIRED' },
  disk_error: { code: 'ENOSPC' },
  page_structure: { code: 'PAGE_STRUCTURE' },
  item_unavailable: { code: 'ITEM_UNAVAILABLE' },
  media_unsupported: { code: 'MEDIA_UNSUPPORTED' },
  media_missing: { code: 'MEDIA_MISSING' },
  cancelled: { code: 'cancelled' },
};

function failWith(kind) {
  return Object.assign(new Error(kind), KIND_EVIDENCE[kind]);
}

test('RETRYABLE members each consume all attempts', async () => {
  for (const kind of ['blank_page', 'page_stalled', 'selector_timeout', 'network_error', 'download_invalid', 'unknown']) {
    const policy = makePolicy();
    const res = await policy.execute(async () => { throw failWith(kind); }, { stage: 'detail' });
    assert.equal(res.ok, false, kind);
    assert.equal(res.kind, kind, `${kind} classified as itself`);
    assert.equal(res.attempts, 3, `${kind} should retry 3 times`);
    assert.equal(res.issue.retryable, true, `${kind} retryable`);
  }
});

test('NON_RETRYABLE members each stop after one attempt', async () => {
  for (const kind of ['login_required', 'disk_error', 'page_structure', 'item_unavailable', 'media_unsupported', 'media_missing']) {
    const policy = makePolicy();
    const res = await policy.execute(async () => { throw failWith(kind); }, { stage: 'detail' });
    assert.equal(res.ok, false, kind);
    assert.equal(res.kind, kind, `${kind} classified as itself`);
    assert.equal(res.attempts, 1, `${kind} should not retry`);
    assert.equal(res.issue.retryable, false, `${kind} not retryable`);
  }
  // cancelled 在 NON_RETRYABLE 中，但以抛异常收尾
  const policy = makePolicy();
  await assert.rejects(() => policy.execute(async () => { throw failWith('cancelled'); }, {}), CancelledError);
});

// ---------------------------------------------------------------------------
// C3：consecutiveFailureLimit 不限 kind
// ---------------------------------------------------------------------------

test('noteOutcome counts every failure kind except cancelled', () => {
  const policy = makePolicy();
  policy.noteOutcome('selector_timeout', false);
  policy.noteOutcome('network_error', false);
  assert.equal(policy.snapshot().consecutiveFailures, 2);
  policy.noteOutcome('media_unsupported', false);
  assert.equal(policy.snapshot().consecutiveFailures, 3); // 非可重试 kind 也计数
  policy.noteOutcome('cancelled', false);
  assert.equal(policy.snapshot().consecutiveFailures, 3); // cancelled 不计数
  policy.noteOutcome('selector_timeout', true);
  assert.equal(policy.snapshot().consecutiveFailures, 0);
});

test('execute success resets consecutive failures', async () => {
  const policy = makePolicy();
  policy.noteOutcome('selector_timeout', false);
  assert.equal(policy.snapshot().consecutiveFailures, 1);
  await policy.execute(async () => 'ok', {});
  assert.equal(policy.snapshot().consecutiveFailures, 0);
});

// ---------------------------------------------------------------------------
// C4：severity 按 kind 分级
// ---------------------------------------------------------------------------

test('execute assigns severity per kind', async () => {
  const policy = makePolicy();
  const blocking = await policy.execute(async () => {
    throw Object.assign(new Error('结构未匹配'), { code: 'PAGE_STRUCTURE' });
  }, { stage: 'page' });
  assert.equal(blocking.issue.severity, 'blocking');

  const warning = await policy.execute(async () => {
    throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  }, { stage: 'detail' });
  assert.equal(warning.issue.severity, 'warning');
  assert.notEqual(blocking.issue.severity, warning.issue.severity);
});

// ---------------------------------------------------------------------------
// inspect ctx 透传
// ---------------------------------------------------------------------------

test('inspect passes ctx through to classifyFailure', () => {
  const policy = makePolicy();
  assert.equal(policy.inspect(Object.assign(new Error('x'), { status: 501 }), { stage: 'page' }), 'waf_block');
  assert.equal(policy.inspect(new Error('x'), { status: 404 }), 'item_unavailable');
  assert.equal(policy.inspect(new Error('x')), 'unknown');
});

// ---------------------------------------------------------------------------
// D3：结构化日志事件
// ---------------------------------------------------------------------------

test('execute logs retry events with waitMs and attempt', async () => {
  const policy = makePolicy();
  await policy.execute(async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); }, { stage: 'detail' });
  const logs = parseLogs(policy.logs);
  const retries = logs.filter((l) => l.event === 'retry');
  assert.equal(retries.length, 2);
  assert.equal(retries[0].phase, 'retry_wait');
  assert.equal(retries[0].kind, 'selector_timeout');
  assert.equal(retries[0].attempt, 1);
  assert.equal(retries[0].waitMs, 100);
  assert.equal(retries[1].attempt, 2);
  assert.equal(retries[1].waitMs, 300);
});

test('applyCooldown logs cooldown_start and cooldown_end with the real waitMs', async () => {
  const policy = makePolicy({ cooldownsSec: [10] });
  const waitMs = await policy.applyCooldown('waf_block', { stage: 'page' });
  const logs = parseLogs(policy.logs);
  const start = logs.find((l) => l.event === 'cooldown_start');
  const end = logs.find((l) => l.event === 'cooldown_end');
  assert.ok(start && end);
  assert.equal(start.waitMs, waitMs);
  assert.equal(end.waitMs, waitMs);
  assert.equal(start.kind, 'waf_block');
  assert.equal(start.stage, 'page');
  assert.equal(start.phase, 'cooldown'); // 兼容字段保留
  assert.ok(logs.indexOf(start) < logs.indexOf(end));
});

test('applyCooldown: 真实 createLogger 落盘，结构化事件不丢（P1-3 API 漂移）', async () => {  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-rec-log-'));
  const logger = createLogger(dir, 'r1');
  const policy = new RecoveryPolicy({
    cooldownsSec: [1], jitterRatio: 0, random: () => 0,
    sleep: async () => {}, logger,
  });
  await policy.applyCooldown('waf_block', { stage: 'feed' });
  const recs = fs.readFileSync(logger.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const events = recs.map((r) => JSON.parse(r.msg).event);
  assert.ok(events.includes('cooldown_start'), `实际事件: ${events.join(',')}`);
  assert.ok(events.includes('cooldown_end'));
});

// 规格 §4.4/§5.4：冷却要能透到任务面板，日志文件不够——必须走 onEvent。
test('applyCooldown forwards cooldownUntil to onEvent for the task panel', async () => {
  const seen = [];
  const policy = new RecoveryPolicy({
    cooldownsSec: [10], jitterRatio: 0, random: () => 0,
    sleep: async () => {}, logger: { info() {} },
    onEvent: (ev) => seen.push(ev),
  });
  const before = Date.now();
  const waitMs = await policy.applyCooldown('waf_block', { stage: 'feed' });
  const start = seen.find((e) => e.event === 'cooldown_start');
  const end = seen.find((e) => e.event === 'cooldown_end');
  assert.ok(start && end, '开始/结束都要转发');
  assert.equal(start.waitMs, waitMs);
  assert.equal(start.stage, 'feed');
  // 绝对时间，前端按本地时钟倒计时；允许几秒误差
  const until = Date.parse(start.cooldownUntil);
  assert.ok(Number.isFinite(until), 'cooldownUntil 必须是可解析的 ISO 时间');
  assert.ok(Math.abs(until - (before + waitMs)) < 5000);
  assert.equal(end.cooldownUntil, start.cooldownUntil, '结束时也带同一个目标时间，方便前端对齐');
});

test('onEvent 抛错不影响冷却流程', async () => {
  const policy = new RecoveryPolicy({
    cooldownsSec: [1], jitterRatio: 0, random: () => 0,
    sleep: async () => {}, logger: { info() {} },
    onEvent: () => { throw new Error('面板挂了'); },
  });
  assert.equal(await policy.applyCooldown('waf_block', {}), 1000);
});

// ---------------------------------------------------------------------------
// sleepAbortable
// ---------------------------------------------------------------------------

test('sleepAbortable throws immediately when already stopped', async () => {
  await assert.rejects(() => sleepAbortable(5000, () => true), CancelledError);
  await assert.rejects(() => sleepAbortable(0, () => true), CancelledError);
});

test('sleepAbortable returns at once for ms <= 0 without scheduling', async () => {
  const chunks = [];
  assert.equal(await sleepAbortable(0, () => false, async (ms) => { chunks.push(ms); }), undefined);
  assert.equal(await sleepAbortable(-5, () => false, async (ms) => { chunks.push(ms); }), undefined);
  assert.equal(await sleepAbortable(undefined, () => false, async (ms) => { chunks.push(ms); }), undefined);
  assert.deepEqual(chunks, []);
});

test('sleepAbortable slices injected sleep into 250ms chunks', async () => {
  const chunks = [];
  await sleepAbortable(600, () => false, async (ms) => { chunks.push(ms); });
  assert.deepEqual(chunks, [250, 250, 100]);
});

test('sleepAbortable checks shouldStop between chunks', async () => {
  const chunks = [];
  let stop = false;
  await assert.rejects(() => sleepAbortable(1000, () => stop, async (ms) => {
    chunks.push(ms);
    stop = true;
  }), CancelledError);
  assert.deepEqual(chunks, [250]);
});

test('sleepAbortable default path is cancellable within 500ms (A1)', async () => {
  const start = Date.now();
  let stop = false;
  // keepalive 必须在 finally 里清：断言失败时若残留 interval，测试进程会挂住不退出。
  const keepalive = setInterval(() => {}, 50);
  try {
    const p = sleepAbortable(3000, () => stop);
    setTimeout(() => { stop = true; }, 30);
    await assert.rejects(() => p, (e) => e instanceof CancelledError);
  } finally {
    clearInterval(keepalive);
  }
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 500, `cancellation took ${elapsed}ms`);
  assert.ok(elapsed >= 200, `should wait at least one 250ms slice, took ${elapsed}ms`);
});

test('sleepAbortable default timer resolves and rejects on short waits', async () => {
  assert.equal(await sleepAbortable(5, () => false), undefined);
  let stop = false;
  const pending = sleepAbortable(10, () => stop);
  stop = true;
  await assert.rejects(() => pending, CancelledError);
});

// ---------------------------------------------------------------------------
// createAbortContext / progressSnapshot
// ---------------------------------------------------------------------------

test('createAbortContext exposes stopped and throwIfStopped', () => {
  const open = createAbortContext(() => false);
  assert.equal(open.stopped(), false);
  assert.equal(open.throwIfStopped(), undefined);

  const closed = createAbortContext(() => true);
  assert.equal(closed.stopped(), true);
  assert.throws(() => closed.throwIfStopped(), CancelledError);

  const none = createAbortContext();
  assert.equal(none.stopped(), false);
  assert.equal(none.throwIfStopped(), undefined);
});

test('progressSnapshot reads a policy snapshot and tolerates junk', () => {
  const policy = makePolicy();
  assert.deepEqual(progressSnapshot(policy), {
    cooldownCount: 0, blocked: false, blockedReason: null, consecutiveFailures: 0,
  });
  assert.deepEqual(progressSnapshot(), {});
  assert.deepEqual(progressSnapshot({}), {});
});
