'use strict';
const CN = /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}):(\d{2}))?$/;

function parseCnDateTime(raw) {
  const m = CN.exec(String(raw || '').trim());
  if (!m) return null;
  const [, y, mo, d, hh, mm] = m;
  const p = (n) => String(n).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)}T${p(hh || 0)}:${p(mm || 0)}:00+08:00`;
}
function yearOf(iso) { return Number(String(iso).slice(0, 4)); }
function dateStamp(iso) { return String(iso).slice(0, 10); }
function nowIso() { return new Date().toISOString(); }

const LOOSE = /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:[ T]?(\d{1,2}):(\d{2}))?$/;

/** 兼容 `2026-11-3`、`2025-07-13 12:45`、`2026年11月3日 6:09` */
function parseAnyDateTime(raw) {
  const s = String(raw || '').trim();
  const cn = parseCnDateTime(s);
  if (cn) return cn;
  const m = LOOSE.exec(s);
  if (!m) return null;
  const [, y, mo, d, hh, mm] = m;
  const p = (n) => String(n).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)}T${p(hh || 0)}:${p(mm || 0)}:00+08:00`;
}

module.exports = { parseCnDateTime, parseAnyDateTime, yearOf, dateStamp, nowIso };
