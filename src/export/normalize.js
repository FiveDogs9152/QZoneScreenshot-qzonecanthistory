'use strict';
// 计划 Task 13：导出侧归一化。采集 meta 有两个世代（v1/v2），导出必须把两者
// 压成同一形状，否则查看器/单文件/JSON 各写一套分支。v1 统一标 completeness:'legacy'。
const { parseTimeValue, legacyTimeFields } = require('../util/time');
const { sanitizeUrl } = require('../util/url');

const URL_KEYS = new Set([
  'sourceUrl', 'coverUrl', 'posterUrl', 'posterSourceUrl', 'albumUrl', 'avatarUrl', 'videoUrl',
]);

function normalizeIssues(list) {
  return (Array.isArray(list) ? list : []).map((i) => {
    if (!i || typeof i !== 'object') {
      return { kind: 'unknown', severity: 'warning', message: String(i || ''), retryable: false };
    }
    return {
      kind: i.kind || 'unknown',
      severity: i.severity === 'blocking' ? 'blocking' : 'warning',
      message: i.message || '',
      stage: i.stage || null,
      itemId: i.itemId ?? null,
      retryable: Boolean(i.retryable),
    };
  });
}

function normalizeExportMeta(section, meta, opts = {}) {
  const legacy = !(Number.isInteger(meta.schemaVersion) && meta.schemaVersion >= 2);
  const rawTime = section === 'album'
    ? (meta.createTime || null)
    : (meta.postedAt || meta.postedAtRaw || null);
  // 规格 §7.2「旧数据迁移」：v0.2 的 postedAt 是补过零点的 `T00:00:00+08:00`，
  // 而 postedAtRaw 只有日期。直接读 postedAt 会把假的 00:00 当成真实时刻，
  // 所以 legacy 记录交给 legacyTimeFields 按 raw 优先还原日期精度。
  const time = (meta.postedTime && typeof meta.postedTime === 'object')
    ? meta.postedTime
    : (legacy && section !== 'album'
      ? legacyTimeFields(meta, { origin: 'legacy-export' })
      : parseTimeValue(rawTime, {
        referenceNow: opts.generatedAt || new Date().toISOString(),
        origin: legacy ? 'legacy-export' : section,
      }));
  return {
    legacy,
    completeness: legacy ? 'legacy' : (meta.completeness || 'unknown'),
    completenessRaw: meta.completeness || null,
    issues: normalizeIssues(meta.issues),
    time,
    postedAt: time.at,
  };
}

function normalizeComment(c, opts = {}) {
  if (!c || typeof c !== 'object') {
    return { id: null, author: '', text: String(c || ''), at: null, time: null, issues: [] };
  }
  let time = (c.time && typeof c.time === 'object')
    ? c.time
    : parseTimeValue(c.at || c.atRaw || c.postedAtRaw || null, {
      referenceNow: opts.generatedAt,
      origin: 'comment',
    });
  // 旧版本把只有日期的 atRaw 补成 T00:00:00+08:00；v0.3.1 还原为日精度，不再伪造零点。
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(c.atRaw || '').trim());
  if (dayOnly && typeof c.at === 'string' && /T00:00:00(?:\.000)?\+08:00$/.test(c.at)) {
    time = parseTimeValue(String(c.atRaw).trim(), { referenceNow: opts.generatedAt, origin: 'comment' });
  }
  if (time && time.precision === 'day' && time.at) {
    time = { ...time, at: String(time.at).slice(0, 10) };
  }
  return {
    id: c.id || null,
    author: c.author || '',
    authorUin: c.authorUin ?? null,
    text: c.text || '',
    atRaw: c.atRaw || time.raw || null,
    at: time.at,
    postedAt: time.at,
    time,
    issues: normalizeIssues(c.issues),
    replies: (Array.isArray(c.replies) ? c.replies : []).map((r) => normalizeComment(r, opts)),
  };
}

// 递归脱敏 URL 字段：签名参数（sk/xxx）必须从导出数据里消失。
// 只处理"名字命中白名单"的键，避免误伤正文里的普通字符串。
function sanitizeDeep(value, key) {
  if (typeof value === 'string') return URL_KEYS.has(key) ? sanitizeUrl(value) : value;
  if (Array.isArray(value)) return value.map((v) => sanitizeDeep(v));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeDeep(v, k);
    return out;
  }
  return value;
}

module.exports = { normalizeExportMeta, normalizeComment, normalizeIssues, sanitizeDeep, URL_KEYS };
