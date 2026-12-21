'use strict';

const TZ_MS = 8 * 3600 * 1000;
const pad2 = (n) => String(n).padStart(2, '0');
const SITE_OFFSET = '+08:00';

function siteParts(date) {
  const d = new Date(date.getTime() + TZ_MS);
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(),
    h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(),
  };
}
function dateFromSite(y, mo, d, h = 0, mi = 0, s = 0) {
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s) - TZ_MS);
}
function siteIso(date, precision = 'second') {
  const p = siteParts(date);
  if (precision === 'day') return `${p.y}-${pad2(p.mo)}-${pad2(p.d)}`;
  if (precision === 'minute') return `${p.y}-${pad2(p.mo)}-${pad2(p.d)}T${pad2(p.h)}:${pad2(p.mi)}:00${SITE_OFFSET}`;
  return `${p.y}-${pad2(p.mo)}-${pad2(p.d)}T${pad2(p.h)}:${pad2(p.mi)}:${pad2(p.s)}${SITE_OFFSET}`;
}
function validYmd(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = dateFromSite(y, mo, d);
  const p = siteParts(dt);
  return p.y === y && p.mo === mo && p.d === d;
}
function refDate(referenceNow) {
  const d = referenceNow ? new Date(referenceNow) : new Date();
  return Number.isNaN(d.getTime()) ? new Date() : d;
}
function value(raw, at, precision, source, origin, opts = {}) {
  return {
    at, raw: raw == null ? null : String(raw), precision,
    source, origin: origin || 'unknown', assumed: Boolean(opts.assumed),
    referenceAt: opts.referenceAt || null,
  };
}
function floorMinute(date) {
  const d = new Date(date.getTime());
  d.setUTCSeconds(0, 0);
  return d;
}
function subtractWithAnchor(ref, ms) {
  return new Date(floorMinute(ref).getTime() - ms);
}

// 校验外部传入的 at 形状与日历有效性，并按形状回填 precision（对象直通不得零校验）
const AT_SHAPE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
function normalizeAt(at) {
  if (typeof at !== 'string') return null;
  const s = at.trim();
  const m = AT_SHAPE.exec(s);
  if (!m) return null;
  if (!validYmd(+m[1], +m[2], +m[3])) return null;
  if (m[4] !== undefined && (+m[4] > 23 || +m[5] > 59 || (m[6] !== undefined && +m[6] > 59))) return null;
  if (!Number.isFinite(new Date(s).getTime())) return null;
  if (m[4] === undefined) return { at: s, precision: 'day' };
  return { at: s, precision: m[6] === undefined ? 'minute' : 'second' };
}

function parseTimeValue(raw, opts = {}) {
  const origin = opts.origin || 'unknown';
  const ref = refDate(opts.referenceNow);
  if (raw && typeof raw === 'object' && !(raw instanceof Date)) {
    const rawText = raw.raw == null ? null : String(raw.raw);
    const norm = raw.at == null ? null : normalizeAt(raw.at);
    if (raw.at == null || norm) {
      return {
        at: norm ? norm.at : null,
        raw: rawText,
        precision: norm ? norm.precision : 'unknown',
        source: raw.source || 'unknown',
        origin: raw.origin || origin,
        assumed: Boolean(raw.assumed),
        referenceAt: raw.referenceAt || null,
      };
    }
    return value(rawText, null, 'unknown', 'unknown', origin);
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const d = new Date(raw * 1000);
    if (Number.isNaN(d.getTime())) return value('', null, 'unknown', 'unknown', origin);
    return value('', siteIso(d, 'second'), 'second', 'epoch', origin);
  }
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return value('', null, 'unknown', 'unknown', origin);
    return value(raw.toISOString(), siteIso(raw, 'second'), 'second', 'epoch', origin);
  }
  const text = raw == null ? '' : String(raw).trim();
  if (!text) return value('', null, 'unknown', 'unknown', origin);
  const refIso = siteIso(ref, 'second');

  // 1. 绝对日期/时间（ISO、斜杠、点或中文）
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/.exec(text);
  if (m && validYmd(+m[1], +m[2], +m[3])) {
    const y = +m[1], mo = +m[2], d = +m[3];
    if (m[4] === undefined) return value(text, `${y}-${pad2(mo)}-${pad2(d)}`, 'day', 'absolute', origin);
    const h = +m[4], mi = +m[5], s = m[6] === undefined ? 0 : +m[6];
    const precision = m[6] === undefined ? 'minute' : 'second';
    const zone = m[7];
    const iso = `${y}-${pad2(mo)}-${pad2(d)}T${pad2(h)}:${pad2(mi)}:${pad2(s)}${zone || SITE_OFFSET}`;
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return value(text, null, 'unknown', 'unknown', origin);
    return value(text, siteIso(dt, precision), precision, 'absolute', origin);
  }
  m = /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
  if (m && validYmd(+m[1], +m[2], +m[3])) {
    const y = +m[1], mo = +m[2], d = +m[3];
    if (m[4] === undefined) return value(text, `${y}-${pad2(mo)}-${pad2(d)}`, 'day', 'absolute', origin);
    const s = m[6] === undefined ? 0 : +m[6];
    const precision = m[6] === undefined ? 'minute' : 'second';
    return value(text, siteIso(dateFromSite(y, mo, d, +m[4], +m[5], s), precision), precision, 'absolute', origin);
  }

  // 2. 相对表达
  if (/^(刚刚|刚才)$/.test(text)) {
    const dt = floorMinute(ref);
    return value(text, siteIso(dt, 'minute'), 'minute', 'relative', origin, { referenceAt: refIso });
  }
  m = /^(\d+)\s*(分钟|小时)前$/.exec(text);
  if (m) {
    const ms = Number(m[1]) * (m[2] === '小时' ? 3600e3 : 60e3);
    const dt = subtractWithAnchor(ref, ms);
    if (!Number.isFinite(dt.getTime())) return value(text, null, 'unknown', 'unknown', origin);
    return value(text, siteIso(dt, 'minute'), 'minute', 'relative', origin, { referenceAt: refIso });
  }
  m = /^(\d+)\s*天前(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (m) {
    const p = siteParts(ref);
    const base = dateFromSite(p.y, p.mo, p.d);
    const day = new Date(base.getTime() - Number(m[1]) * 86400e3);
    if (!Number.isFinite(day.getTime())) return value(text, null, 'unknown', 'unknown', origin);
    const dp = siteParts(day);
    if (m[2] === undefined) return value(text, siteIso(day, 'day'), 'day', 'relative', origin, { referenceAt: refIso });
    const dt = dateFromSite(dp.y, dp.mo, dp.d, +m[2], +m[3], m[4] === undefined ? 0 : +m[4]);
    if (!Number.isFinite(dt.getTime())) return value(text, null, 'unknown', 'unknown', origin);
    const precision = m[4] === undefined ? 'minute' : 'second';
    return value(text, siteIso(dt, precision), precision, 'relative', origin, { referenceAt: refIso });
  }
  m = /^(今天|昨天|前天)\s*(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (m) {
    const delta = { 今天: 0, 昨天: 1, 前天: 2 }[m[1]];
    const p = siteParts(ref);
    const day = new Date(dateFromSite(p.y, p.mo, p.d).getTime() - delta * 86400e3);
    if (!Number.isFinite(day.getTime())) return value(text, null, 'unknown', 'unknown', origin);
    const dp = siteParts(day);
    const dt = dateFromSite(dp.y, dp.mo, dp.d, +m[2], +m[3], m[4] === undefined ? 0 : +m[4]);
    if (!Number.isFinite(dt.getTime())) return value(text, null, 'unknown', 'unknown', origin);
    const precision = m[4] === undefined ? 'minute' : 'second';
    return value(text, siteIso(dt, precision), precision, 'relative', origin, { referenceAt: refIso });
  }

  // 3. 无年份的 M月D日：按参考年推断，候选日期晚于参考日期则回退一年
  m = /^(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
  if (m) {
    const rp = siteParts(ref);
    const refDay = dateFromSite(rp.y, rp.mo, rp.d).getTime();
    let y = rp.y;
    const mo = +m[1], d = +m[2];
    if (!validYmd(y, mo, d)) return value(text, null, 'unknown', 'unknown', origin);
    const precision = m[3] === undefined ? 'day' : (m[5] === undefined ? 'minute' : 'second');
    const build = (yy) => (m[3] === undefined
      ? `${yy}-${pad2(mo)}-${pad2(d)}`
      : siteIso(dateFromSite(yy, mo, d, +m[3], +m[4], m[5] === undefined ? 0 : +m[5]), precision));
    let at = build(y);
    if (dateFromSite(y, mo, d).getTime() > refDay) {
      y -= 1;
      if (!validYmd(y, mo, d)) return value(text, null, 'unknown', 'unknown', origin);
      at = build(y);
    }
    return value(text, at, precision, 'relative', origin, { assumed: true, referenceAt: refIso });
  }

  // 4. 单独时刻缺日期锚点：保留原文，返回未知
  return value(text, null, 'unknown', 'unknown', origin);
}

function timeToDate(input) {
  const v = parseTimeValue(input);
  if (!v || !v.at) return null;
  const ms = v.precision === 'day' ? Date.parse(`${v.at}T00:00:00+08:00`) : Date.parse(v.at);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function formatParts(d, timeZone) {
  if (timeZone) {
    try {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      });
      const obj = {};
      for (const p of fmt.formatToParts(d)) obj[p.type] = p.value;
      return { y: obj.year, mo: obj.month, d: obj.day, h: obj.hour === '24' ? '00' : obj.hour, mi: obj.minute, s: obj.second };
    } catch {
      // 非法时区不抛，回退站点时区 +08:00
    }
  }
  const p = siteParts(d);
  return { y: String(p.y), mo: pad2(p.mo), d: pad2(p.d), h: pad2(p.h), mi: pad2(p.mi), s: pad2(p.s) };
}

function formatTimeValue(value, opts = {}) {
  const v = parseTimeValue(value);
  if (!v || !v.at) return '时间未知';
  if (v.precision === 'day') return String(v.at).slice(0, 10);
  const d = timeToDate(v);
  if (!d) return '时间未知';
  const parts = formatParts(d, opts.timeZone);
  const base = `${parts.y}-${parts.mo}-${parts.d} ${parts.h}:${parts.mi}`;
  // 规格 §7.1/§7.4：保留秒精度但默认只显示到分钟，调用方显式要求 seconds 时才带秒
  return opts.seconds ? `${base}:${parts.s}` : base;
}

function toEpoch(value) {
  const d = timeToDate(value);
  return d ? d.getTime() : null;
}

// 供导出层迁移 v0.2 旧 meta 使用（Task 13 接入）
function legacyTimeFields(record = {}, opts = {}) {
  const origin = record.postedAtSource || opts.origin || 'unknown';
  if (record.postedTime && typeof record.postedTime === 'object') return parseTimeValue(record.postedTime, { origin });
  const raw = record.postedAtRaw != null ? String(record.postedAtRaw) : null;
  const at = record.postedAt != null ? String(record.postedAt) : null;
  const hasClock = raw ? /\d{1,2}:\d{2}/.test(raw) : false;
  if (raw) {
    const parsed = parseTimeValue(raw, { origin });
    if (parsed.at) {
      if (!hasClock && parsed.precision === 'minute' && /T00:00:00\+08:00$/.test(parsed.at)) {
        return { ...parsed, at: parsed.at.slice(0, 10), precision: 'day' };
      }
      return parsed;
    }
  }
  if (at) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return value(raw, at, 'day', 'absolute', origin);
    if (!hasClock && raw && /T00:00:00\+08:00$/.test(at)) {
      return value(raw, at.slice(0, 10), 'day', 'absolute', origin);
    }
    const dt = new Date(at);
    if (!Number.isNaN(dt.getTime())) {
      const precision = /T\d{2}:\d{2}:\d{2}/.test(at) ? 'second' : 'minute';
      return value(raw || at, siteIso(dt, precision), precision, 'absolute', origin);
    }
  }
  return value(raw, null, 'unknown', 'unknown', origin);
}

function parseCnDateTime(raw, opts) { return parseTimeValue(raw, opts).at; }
const parseAnyDateTime = parseCnDateTime;
function yearOf(iso) { const m = /^(\d{4})/.exec(String(iso || '')); return m ? m[1] : null; }
function dateStamp(iso) { const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(iso || '')); return m ? m[1] : String(iso || '').slice(0, 10); }
function nowIso() { return new Date().toISOString(); }

module.exports = {
  parseTimeValue, formatTimeValue, toEpoch, legacyTimeFields,
  parseCnDateTime, parseAnyDateTime, yearOf, dateStamp, nowIso,
};
