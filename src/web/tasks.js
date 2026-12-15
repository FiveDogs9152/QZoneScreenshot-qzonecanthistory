'use strict';

const MAX_LOGS = 300;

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
            task.status = 'done';
            task.pct = 100;
            task.msg = task.msg || '完成';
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
