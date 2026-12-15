'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RUNTIME_DIR } = require('../config');
const settings = require('../store/settings');
const { walkStore } = require('./store');
const { renderViewerHtml } = require('./viewer');
const { writeZip } = require('./zip');
const { buildSingleHtml } = require('./single');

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

  const written = [];

  const writeOutput = (format, filename, content) => {
    const file = path.join(folder, filename);
    fs.writeFileSync(file, content);
    written.push({ format, path: file, bytes: fs.statSync(file).size });
    return file;
  };

  try {
    const jsonText = JSON.stringify(data, null, 2);
    logger.info('开始导出存档', { formats: picked, folder });

    if (picked.includes('zip')) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-export-'));
      try {
        const archiveDir = path.join(tmp, '存档');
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
        written.push({ format: 'zip', path: out, bytes: fs.statSync(out).size });
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }

    if (picked.includes('single')) {
      writeOutput('single', `QQ空间存档_单文件_${stamp}.html`, buildSingleHtml(data, files));
    }

    if (picked.includes('json')) {
      writeOutput('json', `QQ空间存档_数据_${stamp}.json`, jsonText);
    }

    logger.info('导出完成', { folder, files: written.length });
    return { folder, stamp, formats: picked, files: written, counts: data.counts };
  } catch (e) {
    try {
      fs.rmSync(folder, { recursive: true, force: true });
    } catch (cleanupErr) {
      logger.warn('导出失败后清理输出目录失败', { folder, error: cleanupErr.message });
    }
    throw e;
  }
}

module.exports = { exportArchive };
