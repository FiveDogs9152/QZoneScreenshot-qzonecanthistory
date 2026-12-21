'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RUNTIME_DIR } = require('../config');
const settings = require('../store/settings');
const { walkStore } = require('./store');
const { renderViewerHtml } = require('./viewer');
const { writeZip } = require('./zip');
const { writeSingleHtml } = require('./single');

const FORMATS = Array.isArray(settings.FORMAT_ORDER) ? settings.FORMAT_ORDER : ['zip', 'single', 'json'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatStamp(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}_${pad2(date.getHours())}${pad2(date.getMinutes())}`;
}

function resolveNow(now) {
  if (now === undefined || now === null) return new Date();
  const d = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  if (Number.isNaN(d.getTime())) throw new Error('无效的导出时间');
  return d;
}

function pickFormats(input, fallback) {
  if (input === undefined) return settings.normalizeFormats(fallback);
  if (!Array.isArray(input)) {
    throw new Error(`导出格式无效：请传入由 ${FORMATS.join('、')} 组成的数组`);
  }
  for (const item of input) {
    if (typeof item !== 'string' || !FORMATS.includes(item)) {
      throw new Error(`导出格式无效：${String(item)}（可选：${FORMATS.join('、')}）`);
    }
  }
  return settings.normalizeFormats(input);
}

function makeLogger(log) {
  const write = (level, msg, extra) => {
    if (!log) return;
    if (typeof log === 'function') log(msg, extra);
    else if (typeof log[level] === 'function') log[level](msg, extra);
  };
  return {
    info: (msg, extra) => write('info', msg, extra),
    warn: (msg, extra) => write('warn', msg, extra),
  };
}

function safeDest(root, target) {
  const dest = path.resolve(root, ...String(target).split('/'));
  if (dest !== root && !dest.startsWith(root + path.sep)) {
    throw new Error(`非法的导出素材路径：${target}`);
  }
  return dest;
}

async function exportArchive({ runtimeDir = RUNTIME_DIR, outRoot, formats, title, now, log } = {}) {
  const logger = makeLogger(log);
  const loaded = settings.load(runtimeDir);
  const picked = pickFormats(formats, loaded.exportFormats);
  const when = resolveNow(now);
  const destRoot = path.resolve(outRoot || settings.resolveOutDir(loaded, runtimeDir));

  const { data, files } = walkStore(runtimeDir, {
    title,
    generatedAt: when.toISOString(),
    onWarn: (msg) => logger.warn(msg),
  });
  if (!data.counts.feed && !data.counts.album && !data.counts.board) {
    throw Object.assign(new Error('没有可导出的存档数据，请先开始存档'), { code: 'EMPTY' });
  }

  fs.mkdirSync(destRoot, { recursive: true });
  const baseStamp = formatStamp(when);
  let stamp = baseStamp;
  let folder = path.join(destRoot, stamp);
  for (let n = 2; ; n++) {
    try {
      fs.mkdirSync(folder);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      stamp = `${baseStamp}-${n}`;
      folder = path.join(destRoot, stamp);
    }
  }

  // 逐格式独立：一个格式失败不该连坐已成功的产物（旧实现整个 folder 删掉，
  // 用户拿到的是「什么都没导出」，而不是「单文件失败但 ZIP 还在」）。
  const written = [];
  const formatResults = [];
  const addResult = (format, extra) => {
    const row = { format, status: extra.status || 'success', ...extra };
    formatResults.push(row);
    if (row.status === 'success') {
      written.push({ format, path: row.path, bytes: row.bytes || 0 });
    }
    return row;
  };
  const attempt = (format, fn) => {
    try {
      return fn();
    } catch (e) {
      if (format === 'single' && e && e.code === 'SINGLE_MEDIA_OVER_LIMIT') {
        logger.warn('单文件 HTML 已跳过：媒体总量超限', { totalBytes: e.totalBytes, maxBytes: e.maxBytes });
        addResult(format, { status: 'skipped', reason: 'single_media_over_limit', message: e.message });
      } else {
        logger.warn('导出格式失败', { format, error: e.message });
        addResult(format, { status: 'failed', reason: e.code || 'export_format_failed', message: e.message });
      }
      return null;
    }
  };

  // 序列化失败意味着所有格式都没料可写，属整次导出失败：清掉空目录再抛。
  let jsonText;
  try {
    jsonText = JSON.stringify(data, null, 2);
  } catch (e) {
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch (_) {}
    throw e;
  }
  logger.info('开始导出存档', { formats: picked, folder });

  if (picked.includes('zip')) {
    let zipTmp = null;
    attempt('zip', () => {
      zipTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-export-'));
      const archiveDir = path.join(zipTmp, '存档');
      fs.mkdirSync(archiveDir, { recursive: true });
      const overview = renderViewerHtml(data);
      fs.writeFileSync(path.join(archiveDir, '存档总览.html'), overview, 'utf8');
      for (const f of files) {
        const dest = safeDest(archiveDir, f.target);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(f.source, dest);
      }
      fs.writeFileSync(path.join(archiveDir, '存档数据.json'), jsonText, 'utf8');

      const entries = [
        { name: '存档/', data: Buffer.alloc(0) },
        { name: '存档/存档总览.html', data: Buffer.from(overview, 'utf8') },
      ];
      for (const f of files) {
        entries.push({
          name: `存档/${f.target}`,
          data: fs.readFileSync(safeDest(archiveDir, f.target)),
        });
      }
      entries.push({ name: '存档/存档数据.json', data: Buffer.from(jsonText, 'utf8') });

      const out = path.join(folder, `QQ空间存档_文件夹版_${stamp}.zip`);
      writeZip(out, entries);
      return addResult('zip', { path: out, bytes: fs.statSync(out).size });
    });
    if (zipTmp) { try { fs.rmSync(zipTmp, { recursive: true, force: true }); } catch (_) {} }
  }

  if (picked.includes('single')) {
    attempt('single', () => {
      const out = path.join(folder, `QQ空间存档_单文件_${stamp}.html`);
      const maxMB = Number(
        (loaded.export && loaded.export.singleMaxMediaMB)
        || (settings.DEFAULTS.export && settings.DEFAULTS.export.singleMaxMediaMB)
        || 200,
      );
      const r = writeSingleHtml(data, files, out, { maxMediaMB: maxMB });
      return addResult('single', { path: out, bytes: r.bytes });
    });
  }

  if (picked.includes('json')) {
    attempt('json', () => {
      // 先写 .part 再 rename：中途失败不会留下一个看起来完整的半个 JSON。
      const txt = path.join(folder, `QQ空间存档_数据_${stamp}.json.part-${process.pid}`);
      fs.writeFileSync(txt, jsonText, 'utf8');
      const out = path.join(folder, `QQ空间存档_数据_${stamp}.json`);
      fs.renameSync(txt, out);
      return addResult('json', { path: out, bytes: fs.statSync(out).size });
    });
  }

  if (!formatResults.some((r) => r.status === 'success')) {
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch (_) {}
  }
  const status = formatResults.some((r) => r.status === 'failed')
    ? 'failed'
    : (formatResults.some((r) => r.status === 'skipped') ? 'partial' : 'success');
  logger.info('导出结束', { folder, files: written.length, status });
  return { folder, stamp, formats: picked, formatResults, status, files: written, counts: data.counts };
}

module.exports = { exportArchive };
