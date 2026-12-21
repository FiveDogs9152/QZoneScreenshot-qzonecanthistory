'use strict';
const fs = require('fs');
const path = require('path');
const { RUNTIME_DIR } = require('../config');

const FILE = path.join(RUNTIME_DIR, 'state.json');
const EMPTY = { cursor: { feed: null }, lastRun: null, schemaVersion: 1 };

function file(runtimeDir = RUNTIME_DIR) {
  return path.join(runtimeDir, 'state.json');
}

function load(runtimeDir = RUNTIME_DIR) {
  const target = file(runtimeDir);
  try {
    if (!fs.existsSync(target)) return { ...EMPTY };
    return { ...EMPTY, ...JSON.parse(fs.readFileSync(target, 'utf8')) };
  } catch (_) { return { ...EMPTY }; }
}

function save(state, runtimeDir = RUNTIME_DIR) {
  const target = file(runtimeDir);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, target);
  return state;
}

function finishRun(state, patch, runtimeDir = RUNTIME_DIR) {
  state.lastRun = { startedAt: state.lastRun && state.lastRun.startedAt, finishedAt: new Date().toISOString(), ...patch };
  return save(state, runtimeDir);
}

module.exports = { load, save, finishRun, file, FILE };
