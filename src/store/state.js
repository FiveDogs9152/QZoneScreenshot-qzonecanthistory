'use strict';
const fs = require('fs');
const path = require('path');
const { RUNTIME_DIR } = require('../config');

const FILE = path.join(RUNTIME_DIR, 'state.json');
const EMPTY = { cursor: { feed: null }, lastRun: null, schemaVersion: 1 };

function load() {
  try {
    if (!fs.existsSync(FILE)) return { ...EMPTY };
    return { ...EMPTY, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch (_) { return { ...EMPTY }; }
}

function save(state) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
  return state;
}

function finishRun(state, patch) {
  state.lastRun = { startedAt: state.lastRun && state.lastRun.startedAt, finishedAt: new Date().toISOString(), ...patch };
  return save(state);
}

module.exports = { load, save, finishRun, FILE };
