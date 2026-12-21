'use strict';
const fs = require('fs');
const path = require('path');
const { isSafeRelativeRef, resolveInside } = require('../util/url');
const { nowIso } = require('../util/time');

// 规格 §4.3：integrity.json 是「由 metas 与文件状态派生、可重建的聚合缓存」，
// 任何流程不得只信它。本模块只做统计与缓存读写，不改写任何 meta.json。

const SECTIONS = ['feed', 'album', 'board'];
const META_NAME = 'meta.json';
const ISSUE = 'integrity_ref';

function emptyBucket() {
  return { metas: 0, total: 0, missing: 0, unverified: 0, legacy: 0 };
}

// 相对引用归一化：直接复用 util/url 的本地引用白名单（拒空、`/abs`、`//host`、
// 任意 scheme（含 `C:` 盘符）、控制字符、`%` 双重编码、`..` 穿越），再 posix 归一。
// 返回 null 表示该值不是可核验的归档内相对路径（URL 与空值按规格 §4.2 忽略）。
function normalizeRef(raw) {
  const s = String(raw == null ? '' : raw).replace(/\\/g, '/').trim();
  if (!isSafeRelativeRef(s)) return null;
  // meta 里的 rel 由本程序生成，从不做百分号编码；出现 `%` 只可能是伪造或
  // `%2e%2e` 这类编码穿越，一律 fail-closed 丢弃（util/url 的既有约定）。
  if (s.includes('%')) return null;
  // isSafeRelativeRef 已排除空、绝对、scheme、控制字符、`%` 与 `..` 穿越，
  // 归一化只用于去掉 `./` 前缀，不会再产出 `.` / `..`。
  return path.posix.normalize(s);
}

/**
 * 列出 meta v2 中的媒体引用。
 * 字段来源（规格 §6.3 相册布局 / §6.5 说说视频封面 / 计划 L1336 接口）：
 *   artifacts.detail、artifacts.cover（相册封面，规格 §6.4）、cover（旧式顶层封面）、
 *   files[].rel（说说/留言板 v2 的引用清单）、photos[].file、
 *   videos[].file、videos[].poster、feedVideos[].poster。
 * 同一 rel 只保留首次出现（去重按路径而非 kind）。
 */
function collectReferences(meta) {
  if (!meta || !Number.isInteger(meta.schemaVersion) || meta.schemaVersion < 2) return [];
  const out = [];
  const seen = new Set();
  const add = (raw, kind) => {
    const rel = normalizeRef(raw);
    if (!rel || seen.has(rel)) return;
    seen.add(rel);
    out.push({ rel, kind: kind || 'file' });
  };
  const artifacts = meta.artifacts && typeof meta.artifacts === 'object' ? meta.artifacts : null;
  if (artifacts) {
    add(artifacts.detail, 'image');
    add(artifacts.cover, 'image');
  }
  add(meta.cover, 'image');
  if (Array.isArray(meta.files)) for (const f of meta.files) if (f) add(f.rel, f.kind);
  if (Array.isArray(meta.photos)) for (const p of meta.photos) if (p) add(p.file, 'image');
  if (Array.isArray(meta.videos)) {
    for (const v of meta.videos) if (v) { add(v.file, 'video'); add(v.poster, 'image'); }
  }
  if (Array.isArray(meta.feedVideos)) for (const v of meta.feedVideos) if (v) add(v.poster, 'image');
  return out;
}

function listMetaFiles(root) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (e.isDirectory()) walk(path.join(dir, e.name));
      else if (e.isFile() && e.name === META_NAME) out.push(path.join(dir, e.name));
    }
  };
  walk(root);
  return out.sort();
}

/**
 * 单个引用 → 'ok' | 'missing' | 'unverified'。
 * 唯一解析基准是 meta.json 所在目录：规格 §6.3 的相册布局（cover.jpg / photos/ /
 * videos/ / posters/ 与 meta.json 同级）、src/store/paths.js 的 feedDir/albumDir/boardDir
 * 以及 src/capture/meta.js 的 rel(p, ctx.dir) 都指向「条目目录 = dirname(meta.json)」。
 * 规格不存在第二种布局，因此不试候选目录。
 *
 * 存在且非空才算命中（规格 §4.3 读时核验）：空文件与缺失都归 missing，但 message 区分。
 * ENOENT/ENOTDIR 是真缺失；EACCES/EPERM/EIO 等是「无法核实」，不得冒充缺失。
 */
function probeRef(root, metaFile, rel) {
  const metaRel = path.relative(root, metaFile).replace(/\\/g, '/');
  const dirRel = path.posix.dirname(metaRel);
  const storeRel = dirRel === '.' ? rel : path.posix.join(dirRel, rel);
  let abs;
  try {
    abs = resolveInside(root, storeRel);
  } catch (_) {
    // 越出 storeRoot 的引用不 stat，直接视为不可核实
    return { state: 'unverified', message: '引用文件未核实' };
  }
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return { state: 'missing', message: '引用文件缺失' };
    if (st.size === 0) return { state: 'missing', message: '引用文件为空' };
    return { state: 'ok' };
  } catch (e) {
    const code = e && e.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'missing', message: '引用文件缺失' };
    return { state: 'unverified', message: '引用文件未核实' };
  }
}

function rebuildIntegrity({ storeRoot, runtimeDir, now } = {}) {
  const root = path.resolve(String(storeRoot == null ? '.' : storeRoot));
  const report = {
    schemaVersion: 1,
    generatedAt: now || nowIso(),
    refs: { total: 0, missing: 0, unverified: 0 },
    bySection: { feed: emptyBucket(), album: emptyBucket(), board: emptyBucket() },
    issues: [],
  };
  // listMetaFiles 自身吞掉 readdir 异常（含 storeRoot 不存在），无需先 existsSync
  const files = listMetaFiles(root);
  for (const metaFile of files) {
    let meta;
    try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch (_) { continue; }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) continue;
    const metaRel = path.relative(root, metaFile).replace(/\\/g, '/');
    const known = SECTIONS.includes(meta.section);
    const section = known ? meta.section : 'feed';
    if (!known) {
      // 未知 section 静默归入 feed 会让统计撒谎，必须留痕
      report.issues.push({
        kind: 'meta_section_unknown', severity: 'warning', section, meta: metaRel, rel: null,
        message: `未知 section：${meta.section == null ? 'null' : String(meta.section)}`,
      });
    }
    const bucket = report.bySection[section];
    bucket.metas += 1;
    if (!(Number.isInteger(meta.schemaVersion) && meta.schemaVersion >= 2)) {
      // 规格 §4.2：旧记录在查看器不标未完整，不参与引用统计。
      // 旧记录引用文件的检查与降级属「读时核验」（§4.3，Task 12），不在本聚合缓存里做。
      bucket.legacy += 1;
      continue;
    }
    for (const ref of collectReferences(meta)) {
      bucket.total += 1;
      report.refs.total += 1;
      const res = probeRef(root, metaFile, ref.rel);
      if (res.state === 'ok') continue;
      if (res.state === 'missing') {
        bucket.missing += 1;
        report.refs.missing += 1;
      } else {
        bucket.unverified += 1;
        report.refs.unverified += 1;
      }
      report.issues.push({
        kind: ISSUE, severity: 'warning', section, meta: metaRel, rel: ref.rel, message: res.message,
      });
    }
  }
  if (runtimeDir) writeIntegrity(runtimeDir, report);
  return report;
}

// 可重建缓存，不做 fsync：规格 §4.3 允许缺失/不一致时从 metas 重建。
function writeIntegrity(runtimeDir, report) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  const target = path.join(runtimeDir, 'integrity.json');
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2), 'utf8');
  fs.renameSync(tmp, target);
}

function readIntegrity(runtimeDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'integrity.json'), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

module.exports = { collectReferences, rebuildIntegrity, writeIntegrity, readIntegrity };
