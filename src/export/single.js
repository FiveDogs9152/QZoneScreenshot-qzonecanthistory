'use strict';
const fs = require('fs');
const path = require('path');
const { renderViewerHtml } = require('./viewer');

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

const DEFAULT_MAX_MEDIA_BYTES = 200 * 1024 * 1024;

function mimeOf(file) {
  return MIME_BY_EXT[path.extname(String(file || '')).toLowerCase()] || 'application/octet-stream';
}

function mediaLimitOf(opts = {}) {
  if (opts.maxMediaBytes != null) return Number(opts.maxMediaBytes);
  if (opts.maxMediaMB != null) return Number(opts.maxMediaMB) * 1024 * 1024;
  return DEFAULT_MAX_MEDIA_BYTES;
}

// 单文件 HTML 把媒体全 base64 进正文，体积约 1.33 倍。
// 不设闸门的后果是内存里拼一个几 GB 字符串然后 OOM，所以先按源文件求和拦一道。
function assertMediaBudget(data, map, maxBytes) {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) return;
  const seen = new Set();
  let total = 0;
  (function collect(node) {
    if (typeof node === 'string') {
      if (node.startsWith('素材/') && !seen.has(node)) {
        seen.add(node);
        const source = map.get(node);
        if (source) { try { total += fs.statSync(source).size; } catch (_) {} }
      }
      return;
    }
    if (Array.isArray(node)) { node.forEach(collect); return; }
    if (node && typeof node === 'object') Object.values(node).forEach(collect);
  })(data);
  if (total > maxBytes) {
    const e = new Error(`单文件 HTML 媒体总量 ${total} 字节超过上限 ${maxBytes} 字节，请改用 ZIP 导出`);
    e.code = 'SINGLE_MEDIA_OVER_LIMIT';
    e.totalBytes = total;
    e.maxBytes = maxBytes;
    throw e;
  }
}

function buildSingleHtml(data, files, opts = {}) {
  const all = Array.isArray(files) ? files : [];
  const map = new Map(all.map((f) => [f.target, f.source]));
  assertMediaBudget(data, map, mediaLimitOf(opts));

  const resolved = data && typeof data === 'object' ? JSON.parse(JSON.stringify(data)) : {};
  const cache = new Map();

  function toDataUri(value) {
    if (typeof value !== 'string' || !value.startsWith('素材/')) return value;
    if (cache.has(value)) return cache.get(value);
    const source = map.get(value);
    let uri = null;
    if (source) {
      try {
        const buf = fs.readFileSync(source);
        uri = `data:${mimeOf(value)};base64,${buf.toString('base64')}`;
      } catch (_) {
        uri = null;
      }
    }
    cache.set(value, uri);
    return uri;
  }

  function resolveAsset(value) {
    if (typeof value === 'string') return value.startsWith('素材/') ? toDataUri(value) : value;
    if (Array.isArray(value)) return value.map(resolveAsset);
    if (value && typeof value === 'object') {
      const out = {};
      for (const [key, val] of Object.entries(value)) {
        // 资料.json 只随 ZIP/JSON 交付；单文件里保留路径，避免无谓的 base64 膨胀。
        out[key] = key === 'sourceUrl' || key === 'meta' ? val : resolveAsset(val);
      }
      return out;
    }
    return value;
  }

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node.assets && typeof node.assets === 'object') node.assets = resolveAsset(node.assets);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'assets') continue;
      walk(value);
    }
  }

  walk(resolved);
  return renderViewerHtml(resolved);
}

function writeSingleHtml(data, files, targetPath, opts = {}) {
  const html = buildSingleHtml(data, files, opts);
  const tmp = `${targetPath}.part-${process.pid}`;
  const fd = fs.openSync(tmp, 'w');
  try {
    const buf = Buffer.from(html, 'utf8');
    for (let off = 0; off < buf.length; off += 1024 * 1024) {
      fs.writeSync(fd, buf, off, Math.min(1024 * 1024, buf.length - off));
    }
    fs.fsyncSync(fd);
  } catch (e) {
    try { fs.closeSync(fd); } catch (_) {}
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    throw e;
  }
  fs.closeSync(fd);
  fs.renameSync(tmp, targetPath);
  return { ok: true, bytes: fs.statSync(targetPath).size };
}

module.exports = { buildSingleHtml, writeSingleHtml, mimeOf, assertMediaBudget, mediaLimitOf };
