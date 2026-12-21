'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isProcessAlive, acquireRunLock, RequestGovernor } = require('../../src/core/governor');
const { CancelledError } = require('../../src/core/recovery');
const { createLogger } = require('../../src/util/log');

// 注入式 sleep：只记录，永不真实等待（本文件所有 sleep 都是这个）。
function recorderSleep() {
  const waits = [];
  const fn = async (ms) => { waits.push(ms); };
  fn.waits = waits;
  return fn;
}

function tmpDir(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), `qz-${tag}-`)); }

// 默认 logger 是 console：不需要验证日志的用例一律静音，避免污染测试输出。
const NO_LOG = { log() {} };

const lockOf = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeLock = (dir, body) => fs.writeFileSync(path.join(dir, 'run.lock'), body);

// 死锁回归护栏：真死锁时让用例在 1s 内失败，而不是挂住整个测试进程。
function guard(promise, ms = 1000) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ __timeout: true }), ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------------
// isProcessAlive（B3）
// ---------------------------------------------------------------------------

test('isProcessAlive: 本进程存活，不存在/非法 pid 判死', () => {
  assert.equal(isProcessAlive(process.pid), true);
  assert.equal(isProcessAlive(999999), false);   // 不存在
  assert.equal(isProcessAlive(-1), false);       // 负数
  assert.equal(isProcessAlive(0), false);        // 0 不是可判活的 pid（M2）
  assert.equal(isProcessAlive(NaN), false);      // 非有限数
  assert.equal(isProcessAlive('999999'), false); // 字符串数字：转换后判死
});

test('isProcessAlive: 字符串 pid 与数字 pid 等价（P2-1）', () => {
  assert.equal(isProcessAlive(String(process.pid)), true);
});

test('isProcessAlive: EPERM 视为存活（进程在但无权限）', () => {
  const realKill = process.kill;
  process.kill = () => { throw Object.assign(new Error('eperm'), { code: 'EPERM' }); };
  try {
    assert.equal(isProcessAlive(process.pid), true);
  } finally {
    process.kill = realKill;
  }
});

// ---------------------------------------------------------------------------
// acquireRunLock（B2）
// ---------------------------------------------------------------------------

test('run lock: 独占、释放后可用、锁体含 pid/startedAt/runId/token', () => {
  const dir = tmpDir('lock-excl');
  const l1 = acquireRunLock(dir, { runId: 'r1', pid: process.pid, now: 1000, staleMs: 60000 });
  const body = lockOf(l1.path);
  assert.equal(body.runId, 'r1');
  assert.equal(body.pid, process.pid);
  assert.equal(body.startedAt, 1000);
  assert.equal(typeof body.token, 'string');
  assert.ok(body.token.length > 0);

  assert.throws(
    () => acquireRunLock(dir, { runId: 'r2', pid: process.pid, now: 2000, staleMs: 60000 }),
    (e) => e.code === 'RUN_LOCKED' && e.lock && e.lock.runId === 'r1',
  );

  l1.release();
  assert.equal(fs.existsSync(l1.path), false);

  const l2 = acquireRunLock(dir, { runId: 'r3', pid: process.pid, now: 3000, staleMs: 60000 });
  assert.equal(lockOf(l2.path).runId, 'r3');
  l2.release();
});

test('run lock: pid 不存在时按陈旧锁回收', () => {
  const dir = tmpDir('lock-deadpid');
  writeLock(dir, JSON.stringify({ runId: 'old', pid: 999999, startedAt: 0, token: 'x' }));
  const l = acquireRunLock(dir, { runId: 'r4', pid: process.pid, now: 1000000, staleMs: 60000 });
  assert.equal(lockOf(l.path).runId, 'r4');
  l.release();
});

test('run lock: startedAt 未超时但 pid 已死，也按陈旧锁回收（pid 判活独立生效）', () => {
  const dir = tmpDir('lock-deadpid-fresh');
  const now = 1000000;
  // now - startedAt = 1000 < staleMs 60000：时间上不陈旧，只有 pid 判死能救。
  writeLock(dir, JSON.stringify({ runId: 'old', pid: 999999, startedAt: now - 1000, token: 'x' }));
  const l = acquireRunLock(dir, { runId: 'r4b', pid: process.pid, now, staleMs: 60000 });
  assert.equal(lockOf(l.path).runId, 'r4b');
  l.release();
});

test('run lock: 超时按陈旧锁回收（pid 仍活着也算陈旧）', () => {
  const dir = tmpDir('lock-timeout');
  writeLock(dir, JSON.stringify({ runId: 'old', pid: process.pid, startedAt: 1000, token: 'x' }));
  const l = acquireRunLock(dir, { runId: 'r5', pid: process.pid, now: 1000 + 60000 + 1, staleMs: 60000 });
  assert.equal(lockOf(l.path).runId, 'r5');
  l.release();
});

test('run lock: 锁文件是非法 JSON 时按陈旧锁回收（B2.1）', () => {
  const dir = tmpDir('lock-corrupt');
  writeLock(dir, '{bad json');
  const l = acquireRunLock(dir, { runId: 'r6', pid: process.pid, now: 5000, staleMs: 60000 });
  assert.equal(lockOf(l.path).runId, 'r6');
  l.release();
});

test('run lock: startedAt 在未来（时钟回拨）时不误回收（B2.2）', () => {
  const dir = tmpDir('lock-future');
  writeLock(dir, JSON.stringify({ runId: 'future', pid: process.pid, startedAt: 10 ** 9, token: 'x' }));
  // now - startedAt 为负，永不超过 staleMs；pid 活着 → 不算陈旧。
  assert.throws(
    () => acquireRunLock(dir, { runId: 'r7', pid: process.pid, now: 1000, staleMs: 1 }),
    (e) => e.code === 'RUN_LOCKED' && e.lock && e.lock.runId === 'future',
  );
  assert.equal(lockOf(path.join(dir, 'run.lock')).runId, 'future'); // 原锁未被破坏
});

test('run lock: release 幂等，且不删别人的锁（B2.3）', () => {
  const dir = tmpDir('lock-idem');
  const l1 = acquireRunLock(dir, { runId: 'r1', pid: process.pid, now: 1000 });
  l1.release();
  assert.doesNotThrow(() => l1.release());          // 第二次调用不抛
  assert.doesNotThrow(() => l1.release());

  const dir2 = tmpDir('lock-owner');
  const a = acquireRunLock(dir2, { runId: 'a', pid: process.pid, now: 1000 });
  fs.unlinkSync(a.path);                            // 模拟 a 的锁被回收
  const b = acquireRunLock(dir2, { runId: 'b', pid: process.pid, now: 2000 });
  a.release();                                      // a 已不是属主：不得删 b 的锁
  assert.ok(fs.existsSync(b.path));
  assert.equal(lockOf(b.path).runId, 'b');
  b.release();
  assert.equal(fs.existsSync(b.path), false);
});

test('run lock: staleMs 为负/0/非有限值时退回默认，不回收活锁（P1-1）', () => {
  for (const staleMs of [-1, 0, NaN, Infinity, 'abc', null]) {
    const dir = tmpDir('lock-neg');
    writeLock(dir, JSON.stringify({ runId: 'live', pid: process.pid, startedAt: 0, token: 'x' }));
    assert.throws(
      () => acquireRunLock(dir, { runId: 'r', pid: process.pid, now: 1000, staleMs }),
      (e) => e.code === 'RUN_LOCKED' && e.lock && e.lock.runId === 'live',
      `staleMs=${String(staleMs)} 不应回收活锁`,
    );
    assert.equal(lockOf(path.join(dir, 'run.lock')).runId, 'live');
  }
});

test('run lock: 回收陈旧锁时写 lock_reclaimed 诊断日志（P1-2）', () => {
  const dir = tmpDir('lock-log');
  const lines = [];
  const logger = { log: (line) => lines.push(JSON.parse(line)) };
  writeLock(dir, JSON.stringify({ runId: 'stale-1', pid: 999999, startedAt: 700, token: 'x' }));
  const l = acquireRunLock(dir, { runId: 'r', pid: process.pid, now: 1000, staleMs: 60000, logger });
  assert.equal(lockOf(l.path).runId, 'r');
  l.release();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].event, 'lock_reclaimed');
  assert.equal(lines[0].staleRunId, 'stale-1');
  assert.equal(lines[0].stalePid, 999999);
  assert.equal(lines[0].startedAt, 700);
  assert.equal(lines[0].reason, 'pid_dead');
});

test('run lock: 超时回收的 reason 为 timeout（P1-2）', () => {
  const dir = tmpDir('lock-log-timeout');
  const lines = [];
  writeLock(dir, JSON.stringify({ runId: 'old', pid: process.pid, startedAt: 1000, token: 'x' }));
  const l = acquireRunLock(dir, {
    runId: 'r', pid: process.pid, now: 1000 + 60000 + 1, staleMs: 60000,
    logger: { log: (line) => lines.push(JSON.parse(line)) },
  });
  l.release();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].event, 'lock_reclaimed');
  assert.equal(lines[0].reason, 'timeout');
});

test('run lock: pid 存活且未超时时不产生 reclaim 日志（P1-2 负向）', () => {
  const dir = tmpDir('lock-log-none');
  const lines = [];
  writeLock(dir, JSON.stringify({ runId: 'live', pid: process.pid, startedAt: 1000, token: 'x' }));
  assert.throws(
    () => acquireRunLock(dir, {
      runId: 'r', pid: process.pid, now: 2000, staleMs: 60000,
      logger: { log: (line) => lines.push(JSON.parse(line)) },
    }),
    (e) => e.code === 'RUN_LOCKED',
  );
  assert.deepEqual(lines, []);
});

test('run lock: 字符串 pid 不被判死（P2-1）', () => {
  const dir = tmpDir('lock-strpid');
  writeLock(dir, JSON.stringify({ runId: 'live', pid: String(process.pid), startedAt: 1000, token: 'x' }));
  assert.throws(
    () => acquireRunLock(dir, { runId: 'r', pid: process.pid, now: 2000, staleMs: 60000 }),
    (e) => e.code === 'RUN_LOCKED' && e.lock && e.lock.runId === 'live',
  );
  assert.equal(lockOf(path.join(dir, 'run.lock')).runId, 'live');
});

test('run lock: 空 runtimeDir 抛 TypeError，不在 cwd 写锁（P3-4）', () => {
  const stray = path.resolve('run.lock');
  fs.rmSync(stray, { force: true });   // 清掉历史 bug 留下的脏锁
  for (const bad of ['', null, undefined, 42, {}]) {
    assert.throws(() => acquireRunLock(bad, { runId: 'r', pid: process.pid }), TypeError);
  }
  assert.equal(fs.existsSync(stray), false);
});

test('run lock: 循环耗尽时报 RUN_LOCKED 且 lock 为 null（P3-5）', () => {
  const dir = tmpDir('lock-exhaust');
  const realUnlink = fs.unlinkSync;
  // 锁始终"陈旧"、unlink 每次都"成功"（但文件仍在）→ 两次尝试都 continue → 落到循环外。
  writeLock(dir, '{bad json');
  fs.unlinkSync = () => {};
  try {
    assert.throws(
      () => acquireRunLock(dir, { runId: 'r', pid: process.pid, now: 5000, staleMs: 60000 }),
      (e) => e.code === 'RUN_LOCKED' && Object.prototype.hasOwnProperty.call(e, 'lock') && e.lock === null,
    );
  } finally {
    fs.unlinkSync = realUnlink;
  }
});

// ---------------------------------------------------------------------------
// RequestGovernor.run：严格串行（A2 / A3 / B4）
// ---------------------------------------------------------------------------

test('run: 严格串行，两个任务各计一次 actions', async () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG });
  const order = [];
  const p1 = gov.run('a', async () => {
    order.push('a-start');
    await new Promise((r) => setTimeout(r, 10));
    order.push('a-end');
    return 1;
  });
  const p2 = gov.run('b', async () => { order.push('b-start'); return 2; });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start']);
  assert.deepEqual([r1, r2], [1, 2]);
  assert.equal(gov.stats.actions, 2);
});

test('run: 外部并发调用严格串行，运行中的任务不被插队（P0-1）', async () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG });
  const order = [];
  const p1 = gov.run('a', async () => {
    order.push('a-start');
    await new Promise((r) => setTimeout(r, 30));
    order.push('a-end');
  });
  await new Promise((r) => setTimeout(r, 10));   // 确保 a 已在运行
  const p2 = gov.run('b', async () => { order.push('b-start'); order.push('b-end'); });
  await guard(Promise.all([p1, p2]));
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
});

test('run: 任务永不 settle 时后续 run 仍排队，不就地插队（P0-2）', async () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG });
  gov.run('hung', () => new Promise(() => {}));   // 永不 resolve，且无人 await
  await new Promise((r) => setTimeout(r, 20));    // 确保 hung 已开始执行
  let ran = false;
  const after = gov.run('after', async () => { ran = true; return 'after'; });
  const raced = await guard(after, 100);
  assert.deepEqual(raced, { __timeout: true }, '挂起任务占用队列时 after 不得就地执行');
  assert.equal(ran, false);
});

test('run: 任务失败后返回的 promise reject，后续任务仍执行（A3）', async () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG });
  const boom = new Error('boom');
  const p1 = gov.run('a', async () => { throw boom; });
  const p2 = gov.run('b', async () => 'ok-b');
  await assert.rejects(p1, (e) => e === boom);
  assert.equal(await p2, 'ok-b');
  assert.equal(gov.stats.actions, 2); // 失败的任务也计了
});

test('run: shouldStop 为真时抛 CancelledError 且不入队不计 actions（A2）', async () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG, shouldStop: () => true });
  let called = false;
  await assert.rejects(
    gov.run('a', async () => { called = true; }),
    (e) => e instanceof CancelledError && e.code === 'cancelled',
  );
  assert.equal(called, false);
  assert.equal(gov.stats.actions, 0);
});

test('run: policy 已阻断时拒绝执行', async () => {
  const gov = new RequestGovernor({
    sleep: recorderSleep(),
    logger: NO_LOG,
    policy: { isBlocked: () => true, blockedReason: 'cooldown_limit' },
  });
  await assert.rejects(gov.run('a', async () => 'nope'), (e) => e.code === 'blocked');
  assert.equal(gov.stats.actions, 0);
});

test('run: 嵌套调用不申请自身，不死锁（B4）', async () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG });
  const outer = await guard(gov.run('outer', async () => {
    const inner = await gov.run('inner', async () => 'inner-value');
    const inner2 = await gov.run('inner2', async () => 'v2');
    return `outer+${inner}+${inner2}`;
  }));
  assert.deepEqual(outer, 'outer+inner-value+v2');
});

test('run: 嵌套 run 立即返回，不死锁且足够快（P0-1）', async () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG });
  const started = Date.now();
  const out = await guard(gov.run('outer', async () => 'outer+' + await gov.run('inner', async () => 'inner')));
  assert.equal(out, 'outer+inner');
  assert.ok(Date.now() - started < 50, `嵌套应 0ms 返回，实际 ${Date.now() - started}ms`);
});

test('run: 非函数 task 抛 TypeError，不入队（M26）', () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG });
  for (const bad of [undefined, null, 42, 'x', {}]) {
    assert.throws(() => gov.run('a', bad), TypeError);
  }
  assert.equal(gov.stats.actions, 0);
});

test('run: 任务失败时写 run_error 诊断日志，带 label 与 runId（P3-2）', async () => {
  const lines = [];
  const gov = new RequestGovernor({
    sleep: recorderSleep(),
    logger: { log: (line) => lines.push(JSON.parse(line)) },
    runId: 'run-7',
  });
  await assert.rejects(gov.run('fetch-detail', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].event, 'run_error');
  assert.equal(lines[0].label, 'fetch-detail');
  assert.equal(lines[0].runId, 'run-7');
});

test('run: 取消不写 run_error，只有真实故障才记（取消噪声）', async () => {
  const lines = [];
  const gov = new RequestGovernor({
    sleep: recorderSleep(),
    logger: { log: (line) => lines.push(JSON.parse(line)) },
  });
  // 用户停止时每个在飞叶子都会抛 CancelledError，逐条记日志会刷掉真实故障。
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(gov.run(`leaf-${i}`, async () => { throw new CancelledError(); }));
  }
  // 仓内既有大写 CANCELLED（cli.js:381 等），同样不能算故障。
  await assert.rejects(gov.run('upper', async () => {
    const e = new Error('已停止'); e.code = 'CANCELLED'; throw e;
  }));
  assert.equal(lines.length, 0, '取消不得产生 run_error');

  const err = new Error('boom'); err.code = 'ETIMEDOUT';
  await assert.rejects(gov.run('dl', async () => { throw err; }));
  assert.equal(lines.length, 1, '真实故障仍须记录');
  assert.equal(lines[0].code, 'ETIMEDOUT');
});

test('run: 嵌套任务抛错会透出，外层仍可捕获继续', async () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG });
  const out = await guard(gov.run('outer', async () => {
    let caught = null;
    try { await gov.run('inner', async () => { throw new Error('inner-boom'); }); } catch (e) { caught = e.message; }
    return caught;
  }));
  assert.equal(out, 'inner-boom');
});

test('run: 串行队列在嵌套之后仍然有效（外部任务不插队）', async () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG });
  const order = [];
  const p1 = gov.run('a', async () => {
    order.push('a-start');
    await gov.run('a-inner', async () => { order.push('a-inner'); });
    await new Promise((r) => setTimeout(r, 5));
    order.push('a-end');
  });
  const p2 = gov.run('b', async () => { order.push('b'); });
  await guard(Promise.all([p1, p2]));
  assert.deepEqual(order, ['a-start', 'a-inner', 'a-end', 'b']);
});

// ---------------------------------------------------------------------------
// pause：节奏分离（A1 / B5–B9）
// ---------------------------------------------------------------------------

test('pause: item/media/phase 三类区间分别命中 detailPause/mediaPause/phasePause', async () => {
  const sleep = recorderSleep();
  const gov = new RequestGovernor({
    timing: { detailPause: [100, 200], mediaPause: [300, 400], phasePause: [500, 600] },
    random: () => 0.5,
    sleep,
    logger: NO_LOG,
  });
  assert.equal(await gov.pause('item'), 150);
  assert.equal(await gov.pause('media'), 350);
  assert.equal(await gov.pause('phase'), 550);
  assert.deepEqual(sleep.waits, [150, 350, 550]);
});

test('pause: itemPause 作为 detailPause 的别名，两者都命中同一区间（A1）', async () => {
  const sleepA = recorderSleep();
  const govA = new RequestGovernor({ timing: { detailPause: [100, 200] }, random: () => 0.5, sleep: sleepA, logger: NO_LOG });
  const sleepB = recorderSleep();
  const govB = new RequestGovernor({ timing: { itemPause: [100, 200] }, random: () => 0.5, sleep: sleepB, logger: NO_LOG });
  assert.equal(await govA.pause('item'), 150);
  assert.equal(await govB.pause('item'), 150);
  assert.deepEqual(sleepA.waits, [150]);
  assert.deepEqual(sleepB.waits, [150]);
});

test('pause: detailPause 与 itemPause 同时存在时 detailPause 优先（A1）', async () => {
  const sleep = recorderSleep();
  const gov = new RequestGovernor({
    timing: { detailPause: [100, 100], itemPause: [900, 900] },
    random: () => 0.5,
    sleep,
  });
  assert.equal(await gov.pause('item'), 100);
  assert.deepEqual(sleep.waits, [100]);
});

test('pause: detailPause 畸形（非数组元素）时仍回落到 itemPause（P3-3）', async () => {
  const sleep = recorderSleep();
  const gov = new RequestGovernor({
    timing: { detailPause: [100, 'abc'], itemPause: [900, 900] },
    random: () => 0.5,
    sleep,
    logger: NO_LOG,
  });
  // 畸形 detailPause 不算"有配置"，应走别名；否则会静默取 [0,0] 变成不停顿。
  assert.equal(await gov.pause('item'), 900);
  assert.deepEqual(sleep.waits, [900]);
});

test('pause: random 0 取下界，random 1 取上界（B9）', async () => {
  const low = new RequestGovernor({ timing: { detailPause: [100, 200] }, random: () => 0, sleep: recorderSleep(), logger: NO_LOG });
  const high = new RequestGovernor({ timing: { detailPause: [100, 200] }, random: () => 1, sleep: recorderSleep(), logger: NO_LOG });
  assert.equal(await low.pause('item'), 100);
  assert.equal(await high.pause('item'), 200);
});

test('pause: _pick 是闭区间，[100,101] 取中值 0.5 得 101（M13）', async () => {
  const mid = new RequestGovernor({ timing: { detailPause: [100, 101] }, random: () => 0.5, sleep: recorderSleep(), logger: NO_LOG });
  assert.equal(await mid.pause('item'), 101);        // Math.round(100.5) = 101
  const low = new RequestGovernor({ timing: { detailPause: [100, 101] }, random: () => 0, sleep: recorderSleep(), logger: NO_LOG });
  assert.equal(await low.pause('item'), 100);
});

test('pause: 反向区间 [200,100] 被归一为 [100,200]（M8）', async () => {
  const low = new RequestGovernor({ timing: { detailPause: [200, 100] }, random: () => 0, sleep: recorderSleep(), logger: NO_LOG });
  assert.equal(await low.pause('item'), 100);
  const high = new RequestGovernor({ timing: { detailPause: [200, 100] }, random: () => 1, sleep: recorderSleep(), logger: NO_LOG });
  assert.equal(await high.pause('item'), 200);
});

test('pause: ms 为 0 时不调用 sleep（B6）', async () => {
  const sleep = recorderSleep();
  const gov = new RequestGovernor({ timing: { detailPause: [0, 0] }, random: () => 0.5, sleep, logger: NO_LOG });
  assert.equal(await gov.pause('item'), 0);
  assert.deepEqual(sleep.waits, []);
});

test('pause: 未知 kind 返回 0 且不 sleep（B7）', async () => {
  const sleep = recorderSleep();
  const gov = new RequestGovernor({ timing: { detailPause: [100, 200] }, random: () => 0.5, sleep, logger: NO_LOG });
  assert.equal(await gov.pause('unknown-kind'), 0);
  assert.equal(await gov.pause(), 0);
  assert.deepEqual(sleep.waits, []);
});

test('pause: 取消信号透出 CancelledError（B5）', async () => {
  const gov = new RequestGovernor({
    timing: { detailPause: [100, 200] },
    random: () => 0.5,
    logger: NO_LOG,
    // 注入的 sleep 按契约检查第二参 shouldStop
    sleep: async (ms, shouldStop) => { if (shouldStop()) throw new CancelledError(); },
    shouldStop: () => true,
  });
  await assert.rejects(gov.pause('item'), (e) => e instanceof CancelledError && e.code === 'cancelled');
});

test('pause: 缺配置时区间按 0 处理，不崩不睡', async () => {
  const sleep = recorderSleep();
  const gov = new RequestGovernor({ sleep, random: () => 0.5, logger: NO_LOG });
  assert.equal(await gov.pause('item'), 0);
  assert.equal(await gov.pause('media'), 0);
  assert.equal(await gov.pause('phase'), 0);
  assert.deepEqual(sleep.waits, []);
});

test('pause: 畸形区间不崩且返回有限数字（B8）', async () => {
  const cases = [
    { detailPause: [100] },              // 长度 1
    { detailPause: 'x' },                // 不是数组
    { detailPause: [100, 'abc'] },       // 上界非数字
    { detailPause: null },
    { detailPause: [NaN, NaN] },
    { detailPause: [200, 100] },         // 反向区间
  ];
  for (const timing of cases) {
    const sleep = recorderSleep();
    const gov = new RequestGovernor({ timing, random: () => 0.5, sleep, logger: NO_LOG });
    const ms = await gov.pause('item');
    assert.equal(typeof ms, 'number');
    assert.ok(Number.isFinite(ms), `区间 ${JSON.stringify(timing)} 应返回有限数字，实际 ${ms}`);
    assert.ok(ms >= 0, `区间 ${JSON.stringify(timing)} 不应为负，实际 ${ms}`);
    for (const w of sleep.waits) assert.ok(Number.isFinite(w) && w > 0);
  }
});

test('pause: 结构化日志记录 kind 与 waitMs，且不带同义 phase（P3-1）', async () => {
  const lines = [];
  const gov = new RequestGovernor({
    timing: { detailPause: [100, 200] },
    random: () => 0.5,
    sleep: recorderSleep(),
    logger: { log: (line) => lines.push(JSON.parse(line)) },
  });
  assert.equal(await gov.pause('item', { stage: 'feed' }), 150);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].event, 'pause');
  assert.equal(lines[0].kind, 'item');
  assert.equal(lines[0].waitMs, 150);
  assert.equal(lines[0].stage, 'feed');
  assert.equal('phase' in lines[0], false, 'phase 语义是采集阶段，不能与 event 同义');

  const broken = new RequestGovernor({
    timing: { detailPause: [100, 100] },
    random: () => 0.5,
    sleep: recorderSleep(),
    logger: { log: () => { throw new Error('logger down'); } },
  });
  assert.equal(await broken.pause('item'), 100);
});

test('pause: 真实 createLogger 落盘（P1-3 API 漂移）', async () => {
  const dir = tmpDir('pause-log');
  const logger = createLogger(dir, 'r1');
  const gov = new RequestGovernor({
    timing: { detailPause: [10, 10] },
    random: () => 0,
    sleep: async () => {},
    logger,
  });
  assert.equal(await gov.pause('item'), 10);
  // createLogger 把 payload 塞进 msg 字段，按 JSONL 解析才能看到结构化事件。
  const recs = fs.readFileSync(logger.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(recs.length, 1);
  const payload = JSON.parse(recs[0].msg);
  assert.equal(payload.event, 'pause');
  assert.equal(payload.waitMs, 10);
});

test('pause: 不注入 sleep 时走默认路径，真实等待 ~1ms（L99）', async () => {
  const gov = new RequestGovernor({ timing: { detailPause: [1, 1] }, random: () => 0, logger: NO_LOG });
  const started = Date.now();
  assert.equal(await gov.pause('item'), 1);
  assert.ok(Date.now() - started >= 0);
});

// ---------------------------------------------------------------------------
// snapshot（B10）
// ---------------------------------------------------------------------------

test('snapshot: 无 policy 时只有 actions（cooldowns 已删，P2-2）', () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG });
  gov.stats.actions = 3;
  assert.deepEqual(gov.snapshot(), { actions: 3 });
  assert.equal('cooldowns' in gov.snapshot(), false);
});

test('snapshot: 有 policy 时合并两边，policy 的同名键覆盖 stats', () => {
  const gov = new RequestGovernor({
    sleep: recorderSleep(),
    policy: { snapshot: () => ({ cooldownCount: 2, blocked: false, actions: 99 }) },
  });
  gov.stats.actions = 3;
  const snap = gov.snapshot();
  assert.equal(snap.cooldownCount, 2);
  assert.equal(snap.blocked, false);
  assert.equal(snap.actions, 99); // 合并语义：policy 覆盖
});

test('snapshot: policy 没有 snapshot 方法时退回 stats', () => {
  const gov = new RequestGovernor({ sleep: recorderSleep(), logger: NO_LOG, policy: { isBlocked: () => false } });
  assert.deepEqual(gov.snapshot(), { actions: 0 });
});
