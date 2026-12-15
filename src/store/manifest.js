'use strict';
const fs = require('fs');
const path = require('path');
const { RUNTIME_DIR } = require('../config');

const FILE = path.join(RUNTIME_DIR, 'manifest.jsonl');

function append(rec) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.appendFileSync(FILE, JSON.stringify(rec) + '\n', 'utf8');
}

function readAll(onBad) {
  if (!fs.existsSync(FILE)) return [];
  const out = [];
  for (const line of fs.readFileSync(FILE, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch (e) { if (onBad) onBad(e, line); }
  }
  return out;
}

/** feedId → 最后一条记录（状态以最后一条为准） */
function index(onBad) {
  const m = new Map();
  for (const rec of readAll(onBad)) {
    if (!rec || !rec.feedId) continue;
    const key = rec.feedId;
    const prev = m.get(key);
    m.set(key, prev ? { ...prev, ...rec } : rec);
  }
  return m;
}

module.exports = { append, readAll, index, FILE };
