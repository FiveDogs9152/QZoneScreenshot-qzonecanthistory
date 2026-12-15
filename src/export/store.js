'use strict';
const fs = require('fs');
const path = require('path');
const { parseAnyDateTime } = require('../util/time');

const SECTIONS = ['feed', 'album', 'board'];

function warn(opts, msg) {
  if (opts && typeof opts.onWarn === 'function') opts.onWarn(msg);
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch (_) {
    return [];
  }
}

function listFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort();
  } catch (_) {
    return [];
  }
}

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch (_) { return false; }
}

function safeSegment(value, fallback) {
  const raw = value == null ? '' : String(value).trim();
  if (!raw || raw === '.' || raw === '..') return fallback;
  const s = raw.replace(/[\\/\0]/g, '_');
  if (!s || s === '.' || s === '..') return fallback;
  return s;
}

function privacyOf(meta) {
  if (meta.privacy !== undefined && meta.privacy !== null) return meta.privacy;
  if (meta.private !== undefined && meta.private !== null) {
    if (typeof meta.private === 'boolean') return meta.private ? 'private' : 'public';
    return meta.private;
  }
  if (meta.visibility !== undefined && meta.visibility !== null) return meta.visibility;
  return null;
}

function reserveBase(parent, preferred, fallback, usedBases, opts, label) {
  const fallbackName = fallback || preferred;
  let name = preferred;
  const keyOf = (n) => `${parent}/${n}`;
  if (usedBases.has(keyOf(name))) {
    name = fallbackName;
    if (usedBases.has(keyOf(name))) {
      let n = 2;
      while (usedBases.has(keyOf(`${fallbackName}-${n}`))) n++;
      name = `${fallbackName}-${n}`;
    }
    warn(opts, `${label}路径冲突：${keyOf(preferred)} 已被占用，改用 ${keyOf(name)}`);
  }
  usedBases.add(keyOf(name));
  return { name, base: keyOf(name) };
}

function readMeta(entryDir, opts) {
  const metaPath = path.join(entryDir, 'meta.json');
  if (!isFile(metaPath)) {
    warn(opts, `跳过目录（缺少 meta.json）：${entryDir}`);
    return null;
  }
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
      warn(opts, `跳过目录（meta.json 格式不正确）：${entryDir}`);
      return null;
    }
    return meta;
  } catch (e) {
    warn(opts, `跳过目录（meta.json 无法解析）：${entryDir}（${e.message}）`);
    return null;
  }
}

function timeOf(value) {
  if (!value) return NaN;
  let t = Date.parse(value);
  if (Number.isNaN(t)) {
    const iso = parseAnyDateTime(value);
    if (iso) t = Date.parse(iso);
  }
  return t;
}

function sortByTimeDesc(list, timeFields) {
  return list
    .map((item, index) => {
      let t = NaN;
      for (const field of timeFields) {
        t = timeOf(item[field]);
        if (Number.isFinite(t)) break;
      }
      return { item, index, t };
    })
    .sort((a, b) => {
      const aOk = Number.isFinite(a.t);
      const bOk = Number.isFinite(b.t);
      if (aOk && bOk) return (b.t - a.t) || (a.index - b.index);
      if (aOk !== bOk) return aOk ? -1 : 1;
      return a.index - b.index;
    })
    .map((x) => x.item);
}

function walkFeed(entryDir, dirName, year, meta, files, usedBases, opts) {
  const fallbackId = safeSegment(dirName, 'feed');
  const preferredId = safeSegment(meta.feedId || dirName, fallbackId);
  const { name: feedId, base } = reserveBase(
    `素材/${year}/说说`,
    preferredId,
    fallbackId,
    usedBases,
    opts,
    '说说',
  );
  const assets = { card: null, detail: null, images: [], meta: null };

  const card = path.join(entryDir, 'card.png');
  if (isFile(card)) {
    const target = `${base}/卡片.png`;
    assets.card = target;
    files.push({ source: card, target });
  }
  const detail = path.join(entryDir, 'detail.png');
  if (isFile(detail)) {
    const target = `${base}/详情.png`;
    assets.detail = target;
    files.push({ source: detail, target });
  }

  const imgsDir = path.join(entryDir, 'imgs');
  let images = listFiles(imgsDir).filter((name) => name !== 'poster.jpg');
  if (!images.length && isFile(path.join(imgsDir, 'poster.jpg'))) images = ['poster.jpg'];
  for (const name of images) {
    const target = `${base}/配图/${name}`;
    assets.images.push(target);
    files.push({ source: path.join(imgsDir, name), target });
  }

  const metaTarget = `${base}/资料.json`;
  assets.meta = metaTarget;
  files.push({ source: path.join(entryDir, 'meta.json'), target: metaTarget });

  return {
    id: feedId,
    feedId,
    postedAt: meta.postedAt || null,
    postedAtRaw: meta.postedAtRaw || null,
    text: meta.text || '',
    device: meta.device || null,
    counts: meta.counts || {},
    privacy: privacyOf(meta),
    uin: meta.uin || null,
    comments: Array.isArray(meta.comments) ? meta.comments : [],
    assets,
  };
}

function walkAlbum(entryDir, dirName, year, meta, files, usedBases, opts) {
  const fallbackId = safeSegment(dirName, 'album');
  const preferredId = safeSegment(meta.albumId || dirName, fallbackId);
  const { name: albumId, base } = reserveBase(
    `素材/${year}/相册`,
    preferredId,
    fallbackId,
    usedBases,
    opts,
    '相册',
  );
  const assets = { cover: null, photos: [], meta: null };

  const cover = path.join(entryDir, 'cover.jpg');
  if (isFile(cover)) {
    const target = `${base}/封面.jpg`;
    assets.cover = target;
    files.push({ source: cover, target });
  }

  const metaPhotos = Array.isArray(meta.photos) ? meta.photos : [];
  const photosDir = path.join(entryDir, 'photos');
  for (const name of listFiles(photosDir)) {
    const abs = path.join(photosDir, name);
    const target = `${base}/照片/${name}`;
    files.push({ source: abs, target });
    const info = metaPhotos.find((p) => {
      if (!p || typeof p !== 'object' || !p.file) return false;
      const rel = String(p.file).replace(/\\/g, '/');
      return rel === `photos/${name}` || rel === name || path.posix.basename(rel) === name;
    });
    let bytes = null;
    try { bytes = fs.statSync(abs).size; } catch (_) {}
    assets.photos.push({
      file: target,
      sourceUrl: info && info.sourceUrl != null ? info.sourceUrl : null,
      bytes,
    });
  }

  const metaTarget = `${base}/资料.json`;
  assets.meta = metaTarget;
  files.push({ source: path.join(entryDir, 'meta.json'), target: metaTarget });

  return {
    albumId,
    name: meta.name || '',
    desc: meta.desc ?? null,
    photoCount: meta.photoCount ?? assets.photos.length,
    privacy: meta.privacy ?? null,
    allowAccess: meta.allowAccess ?? null,
    createTime: meta.createTime || null,
    lastUpload: meta.lastUpload || null,
    photoMode: meta.photoMode || 'cover',
    photos: metaPhotos,
    assets,
  };
}

function walkBoard(entryDir, dirName, year, meta, files, usedBases, opts) {
  const dirStem = String(dirName || '').replace(/^m/, '');
  const fallbackId = safeSegment(dirStem, safeSegment(dirName, 'board'));
  const rawId = meta.commentId !== undefined && meta.commentId !== null && meta.commentId !== ''
    ? meta.commentId
    : dirStem;
  const commentId = safeSegment(rawId, fallbackId);
  if (String(rawId).trim() !== commentId) {
    warn(opts, `留言板 commentId 含非法路径片段，已净化：${String(rawId)} -> ${commentId}`);
  }
  const fallbackDir = safeSegment(dirName, `m${commentId}`);
  const { base } = reserveBase(
    `素材/${year}/留言板`,
    `m${commentId}`,
    fallbackDir,
    usedBases,
    opts,
    '留言板',
  );
  const assets = { card: null, meta: null };

  const card = path.join(entryDir, 'card.png');
  if (isFile(card)) {
    const target = `${base}/卡片.png`;
    assets.card = target;
    files.push({ source: card, target });
  }

  const metaTarget = `${base}/资料.json`;
  assets.meta = metaTarget;
  files.push({ source: path.join(entryDir, 'meta.json'), target: metaTarget });

  return {
    id: dirName,
    commentId,
    author: meta.author || '',
    authorUin: meta.authorUin ?? null,
    floor: meta.floor ?? null,
    postedAt: meta.postedAt || null,
    postedAtRaw: meta.postedAtRaw || null,
    text: meta.text || '',
    assets,
  };
}

function walkStore(runtimeDir, opts = {}) {
  const outRoot = path.join(path.resolve(runtimeDir), 'out');
  const files = [];
  const usedBases = new Set();
  const feed = [];
  const albums = [];
  const board = [];
  let firstUin = null;

  const years = listDirs(outRoot).filter((name) => /^\d{4}$/.test(name));
  for (const year of years) {
    for (const section of SECTIONS) {
      const sectionDir = path.join(outRoot, year, section);
      for (const dirName of listDirs(sectionDir)) {
        // 旧采集器可能留下 feed/fullpage 整页截图目录，它不是一条说说。
        if (section === 'feed' && dirName === 'fullpage') continue;
        const entryDir = path.join(sectionDir, dirName);
        const meta = readMeta(entryDir, opts);
        if (!meta) continue;
        if (firstUin == null && meta.uin != null && meta.uin !== '') firstUin = meta.uin;

        if (section === 'feed') feed.push(walkFeed(entryDir, dirName, year, meta, files, usedBases, opts));
        else if (section === 'album') albums.push(walkAlbum(entryDir, dirName, year, meta, files, usedBases, opts));
        else board.push(walkBoard(entryDir, dirName, year, meta, files, usedBases, opts));
      }
    }
  }

  const sortedFeed = sortByTimeDesc(feed, ['postedAt', 'postedAtRaw']);
  const sortedAlbums = sortByTimeDesc(albums, ['createTime']);
  const sortedBoard = sortByTimeDesc(board, ['postedAt', 'postedAtRaw']);

  const data = {
    schema: 1,
    title: opts.title || '我的 QQ 空间存档',
    generatedAt: opts.generatedAt || new Date().toISOString(),
    account: { uin: opts.uin || firstUin || null },
    counts: {
      feed: sortedFeed.length,
      album: sortedAlbums.length,
      board: sortedBoard.length,
    },
    feed: sortedFeed,
    albums: sortedAlbums,
    board: sortedBoard,
  };

  return { data, files };
}

module.exports = { walkStore };
