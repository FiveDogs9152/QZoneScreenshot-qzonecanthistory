'use strict';
// 计划 Task 12：重试计划构建 + 恢复配置合并。
// 只挑 schemaVersion>=2 且未完整/有 blocking issue 的条目；legacy(v1) 记录一律跳过，
// 因为 v1 没有 completeness/issues 字段，无法判断"缺什么"，重试它等于全量重采。
const fs = require('fs');
const path = require('path');

const DEFAULT_RECOVERY = {
  maxAttempts: 3,
  backoffMs: [2000, 6000],
  jitterRatio: 0.2,
  cooldownsSec: [30, 120, 300],
  maxGlobalCooldowns: 3,
  consecutiveFailureLimit: 5,
};

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function walkMeta(dir, out = []) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of ents) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkMeta(full, out);
    else if (e.isFile() && e.name === 'meta.json') out.push(full);
  }
  return out;
}

function sectionOf(meta) {
  if (meta.section === 'album') return 'album';
  if (meta.section === 'board') return 'board';
  return 'feed';
}

const KEY_FIELD = { feed: 'feedId', album: 'albumId', board: 'commentId' };

function sourceKeyFor(kind, item) {
  if (kind === 'feed') return String(item.feedId || item.id || '');
  if (kind === 'album') return String(item.albumId || item.id || '');
  return String(item.commentId || item.id || '');
}

function isBlockingIssue(i) { return Boolean(i) && i.severity === 'blocking'; }

function buildRetryPlan(storeRoot, opts = {}) {
  const wanted = new Set(
    Array.isArray(opts.sections) && opts.sections.length ? opts.sections : ['feed', 'album', 'board'],
  );
  const plan = { feed: [], album: [], board: [] };
  for (const metaFile of walkMeta(path.resolve(storeRoot))) {
    const meta = readJson(metaFile);
    if (!meta || !Number.isInteger(meta.schemaVersion) || meta.schemaVersion < 2) continue;
    const kind = sectionOf(meta);
    if (!wanted.has(kind)) continue;
    const id = sourceKeyFor(kind, meta);
    if (!id) continue;
    const issues = Array.isArray(meta.issues) ? meta.issues : [];
    const incomplete = meta.completeness !== 'complete';
    const blocking = issues.filter(isBlockingIssue);
    if (!incomplete && !blocking.length) continue;
    const reasons = blocking.map((i) => i.kind);
    if (incomplete && !blocking.length) reasons.push('incomplete');
    plan[kind].push({
      [KEY_FIELD[kind]]: id,
      metaPath: metaFile,
      dir: path.dirname(metaFile),
      reasons,
    });
  }
  return plan;
}

function loadRecoveryConfig(cfg = {}, saved = {}) {
  const timing = cfg.timing || {};
  const savedRec = (saved && saved.recovery) || {};
  return {
    recovery: { ...DEFAULT_RECOVERY, ...(cfg.recovery || {}), ...savedRec },
    mediaPause: timing.mediaPause || [800, 2000],
    phasePause: timing.phasePause || [8000, 15000],
    downloadTimeoutSec: timing.downloadTimeoutSec || 300,
  };
}

module.exports = { buildRetryPlan, loadRecoveryConfig, sourceKeyFor, walkMeta, readJson, DEFAULT_RECOVERY };
