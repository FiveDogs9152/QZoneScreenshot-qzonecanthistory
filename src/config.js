'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RELEASE_ROOT = (fs.existsSync(path.join(ROOT, '..', 'node.exe')) || fs.existsSync(path.join(ROOT, '..', '启动.bat'))) ? path.resolve(ROOT, '..') : ROOT;
const RUNTIME_DIR = process.env.QZ_RUNTIME_DIR ? path.resolve(process.env.QZ_RUNTIME_DIR) : path.join(RELEASE_ROOT, '运行数据');
const DEFAULT_OUT_DIR = process.env.QZ_OUT_DIR ? path.resolve(process.env.QZ_OUT_DIR) : path.join(RELEASE_ROOT, 'QQ空间存档');

function deepMerge(a, b) {
  const out = Array.isArray(a) ? a.slice() : { ...a };
  for (const [k, v] of Object.entries(b || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && a && typeof a[k] === 'object' && !Array.isArray(a[k])) {
      out[k] = deepMerge(a[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function loadConfig(overrides) {
  const def = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'default.json'), 'utf8'));
  let cfg = def;
  if (overrides) cfg = deepMerge(cfg, overrides);
  if (process.env.QZ_UIN) cfg.uin = process.env.QZ_UIN;
  return cfg;
}

module.exports = { loadConfig, deepMerge, ROOT, RELEASE_ROOT, RUNTIME_DIR, DEFAULT_OUT_DIR };
