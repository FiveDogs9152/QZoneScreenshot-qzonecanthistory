'use strict';
const path = require('path');

// 本模块只做「URL 脱敏 + 本地路径安全」两件事。
// `isSafeRelativeRef` 仅校验**本地相对引用**（`素材/...` 这类归档内路径）：
// 它对 data: URI 与 `/api/media?...` 返回 false 是**正确**的，不是缺陷。
// 查看器媒体门（允许集为 `素材/...`、`data:image/...`、`data:video/...`、`/api/media?...`）
// 由 `src/export/viewer.js` 的 `safeMedia()` 负责，不要用本函数替代它。
// `isSafeRelativeRef` 与 `safeSegment` 必须成对使用：落盘名需保证不含 `%`
// （含裸 `%` 的文件名会被 isSafeRelativeRef 判为非法引用，属有意的 fail-closed）。

const SAFE_QUERY_KEYS = new Set(['id', 'uin', 'tid', 'fid', 'page']);
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_SEGMENT_CHARS = 120;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const CONTROL_CHARS_G = /[\u0000-\u001f\u007f]/g;

// 规格 §6.3：只保留 scheme://host/path + 白名单参数，丢弃 hash、凭据与签名参数。
// 真实 QZone 图片 URL 形如 `https://photo.store.qq.com/psb?/V.../1.jpg?sk=...`，
// 路径段其实在 query 里，脱敏后只留 pathname 与白名单参数——宁可丢路径线索，
// 也不泄漏 sk / x-signature。
// 百分号编码的 `..`（`/a/..%2f..%2fetc`）不会被 WHATWG 归一化，必须自己解码后判定。
function hasTraversal(pathname) {
  let p;
  try { p = decodeURIComponent(pathname); } catch (_) { return true; }
  return p.split('/').some((seg) => seg === '..');
}

function sanitizeUrl(input) {
  if (input == null || input === '') return '';
  let u;
  try { u = new URL(String(input)); } catch (_) { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  const q = new URLSearchParams();
  for (const [key, value] of u.searchParams) {
    if (SAFE_QUERY_KEYS.has(key.toLowerCase())) q.append(key, value);
  }
  const qs = q.toString();
  const pn = hasTraversal(u.pathname) ? '/' : u.pathname;
  // u.host 不含 user:pass@ 凭据
  return `${u.protocol}//${u.host}${pn}${qs ? `?${qs}` : ''}`;
}

function isSafeHttpUrl(input) {
  try {
    const u = new URL(String(input));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (_) { return false; }
}

function trimTrailing(s) {
  return s.replace(/[. ]+$/, '');
}

// 跨平台（Windows 为主）安全路径段：去分隔符、禁用字符、`..`、结尾点/空格、
// 保留设备名；保留中文与 BMP 内字符，截断按码点而非 UTF-16 单元。
// 返回 '' 表示该值不可用（调用方决定是否退回 fallback）。
function sanitizeSegment(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (s === '.' || s === '..') return ''; // 纯穿越段直接作废，交给 fallback
  s = s
    .replace(CONTROL_CHARS_G, '_')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/[\\/]/g, '_')
    .replace(/\.\./g, '_');
  s = trimTrailing(s.trim());
  if (!s || s === '.' || s === '..') return '';
  s = trimTrailing(Array.from(s).slice(0, MAX_SEGMENT_CHARS).join(''));
  if (!s || s === '.' || s === '..') return '';
  // 'CON .txt' 这类带尾随空格的设备名也要挡住
  return RESERVED_NAMES.test(s.split('.')[0].trimEnd()) ? `_${s}` : s;
}

function safeSegment(value, fallback = 'item') {
  const primary = sanitizeSegment(value);
  if (primary) return primary;
  // fallback 同样要过消毒管线：能返回 '../evil' 的 safeSegment 没有守住边界
  return sanitizeSegment(fallback) || 'item';
}

function resolveInside(root, relativePath) {
  const base = path.resolve(root);
  const parts = String(relativePath == null ? '' : relativePath)
    .replace(/\\/g, '/').split('/').filter(Boolean);
  // 盘符/ADS 流名一律拒绝，避免依赖 path.resolve 的「驱动器相对」语义
  if (parts.some((part) => part.includes(':'))) {
    throw Object.assign(new Error(`非法路径：${relativePath}`), { code: 'BAD_PATH' });
  }
  const full = path.resolve(base, ...parts);
  // base 本身是盘符根（'E:\\'）时不能重复追加分隔符，否则前缀恒不匹配
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  if (full !== base && !full.startsWith(prefix)) {
    throw Object.assign(new Error(`非法路径：${relativePath}`), { code: 'BAD_PATH' });
  }
  return full;
}

// 浏览器解析 src 时会 decode，所以这里也必须 decode 后再判，否则 `%2e%2e/x` 直接穿透。
// 失败即拒（fail-closed）：解码失败、双重编码、解码后仍有 `..`/`:` 一律 false。
function isSafeRelativeRef(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s || s.startsWith('/') || s.startsWith('\\') || s.startsWith('//')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return false; // 含盘符 C: 与 javascript:/data:
  if (CONTROL_CHARS.test(s)) return false;
  let decoded;
  try { decoded = decodeURIComponent(s); } catch (_) { return false; }
  if (decoded.includes('%')) return false; // 双重编码一律拒
  if (CONTROL_CHARS.test(decoded)) return false;
  const norm = path.posix.normalize(decoded.replace(/\\/g, '/'));
  if (norm === '.' || norm === '..' || norm.startsWith('../') || norm.includes('/../')) return false;
  if (norm.includes(':')) return false; // NTFS ADS
  return true;
}

module.exports = { sanitizeUrl, isSafeHttpUrl, safeSegment, resolveInside, isSafeRelativeRef };
