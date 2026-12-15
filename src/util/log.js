'use strict';
const fs = require('fs');
const path = require('path');

function createLogger(runDir, runId) {
  const file = runDir ? path.join(runDir, `${runId || 'run'}.log.jsonl`) : null;
  if (file) fs.mkdirSync(runDir, { recursive: true });
  const write = (level, msg, extra) => {
    const rec = { ts: new Date().toISOString(), level, msg, ...(extra || {}) };
    const line = level === 'error' ? 'ERR ' : level === 'warn' ? 'WARN' : '   ';
    const tail = extra && Object.keys(extra).length ? ' ' + JSON.stringify(extra) : '';
    console.log(`[${rec.ts.slice(11, 19)}] ${line} ${msg}${tail}`);
    if (file) { try { fs.appendFileSync(file, JSON.stringify(rec) + '\n'); } catch (_) {} }
  };
  return {
    debug: (m, e) => write('debug', m, e),
    info: (m, e) => write('info', m, e),
    warn: (m, e) => write('warn', m, e),
    error: (m, e) => write('error', m, e),
    file,
  };
}
module.exports = { createLogger };
