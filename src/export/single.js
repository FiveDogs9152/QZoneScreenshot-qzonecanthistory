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
};

function mimeOf(file) {
  return MIME_BY_EXT[path.extname(String(file || '')).toLowerCase()] || 'application/octet-stream';
}

function buildSingleHtml(data, files) {
  const map = new Map((Array.isArray(files) ? files : []).map((f) => [f.target, f.source]));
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

module.exports = { buildSingleHtml, mimeOf };
