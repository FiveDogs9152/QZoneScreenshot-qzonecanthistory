'use strict';
const fs = require('fs');
const path = require('path');
const { deepMerge, RUNTIME_DIR, RELEASE_ROOT, DEFAULT_OUT_DIR } = require('../config');

const FORMAT_ORDER = ['zip', 'single', 'json'];
const DEFAULTS = {
  version: 1,
  outputDir: null,
  account: { uin: null, loginAt: null },
  albumMode: 'full',
  slow: 1,
  exportFormats: ['zip'],
  autoExport: true,
  recovery: {
    maxAttempts: 3,
    backoffMs: [2000, 6000],
    jitterRatio: 0.2,
    cooldownsSec: [30, 120, 300],
    maxGlobalCooldowns: 3,
    consecutiveFailureLimit: 5,
  },
  export: { singleMaxMediaMB: 200 },
};

function file(runtimeDir = RUNTIME_DIR) {
  return path.join(runtimeDir, 'settings.json');
}

function normalizeFormats(list) {
  if (!Array.isArray(list)) return ['zip'];
  const picked = new Set(list.filter((x) => FORMAT_ORDER.includes(x)));
  const out = FORMAT_ORDER.filter((x) => picked.has(x));
  return out.length ? out : ['zip'];
}

function normalize(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const s = { ...DEFAULTS, ...src };
  s.account = {
    ...DEFAULTS.account,
    ...(src.account && typeof src.account === 'object' && !Array.isArray(src.account) ? src.account : {}),
  };
  s.albumMode = ['full', 'cover', 'info'].includes(s.albumMode) ? s.albumMode : 'full';
  s.slow = Number.isFinite(Number(s.slow)) && Number(s.slow) > 0 ? Number(s.slow) : 1;
  s.exportFormats = normalizeFormats(s.exportFormats);
  s.autoExport = s.autoExport !== false;
  s.outputDir = (typeof s.outputDir === 'string' && s.outputDir.trim()) ? s.outputDir.trim() : null;
  // recovery/export 是嵌套对象：浅合并会让旧用户设置整体丢失默认键，必须逐层合并。
  s.recovery = { ...DEFAULTS.recovery, ...(src.recovery && typeof src.recovery === 'object' ? src.recovery : {}) };
  s.export = { ...DEFAULTS.export, ...(src.export && typeof src.export === 'object' ? src.export : {}) };
  return s;
}

function load(runtimeDir = RUNTIME_DIR) {
  try {
    return normalize(JSON.parse(fs.readFileSync(file(runtimeDir), 'utf8')));
  } catch (_) {
    return normalize({});
  }
}

function save(patch, runtimeDir = RUNTIME_DIR) {
  const next = normalize(deepMerge(load(runtimeDir), patch || {}));
  fs.mkdirSync(runtimeDir, { recursive: true });
  const target = file(runtimeDir);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, target);
  return next;
}

function resolveOutDir(settings = load(), runtimeDir = RUNTIME_DIR) {
  void runtimeDir;
  const raw = settings && typeof settings.outputDir === 'string' ? settings.outputDir.trim() : '';
  if (!raw) return DEFAULT_OUT_DIR;
  return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(RELEASE_ROOT, raw);
}

function hasCookies(runtimeDir = RUNTIME_DIR) {
  return fs.existsSync(path.join(runtimeDir, 'cookies.json'));
}

module.exports = { FORMAT_ORDER, DEFAULTS, file, normalize, normalizeFormats, load, save, resolveOutDir, hasCookies };
