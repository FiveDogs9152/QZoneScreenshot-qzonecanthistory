'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { RUNTIME_DIR } = require('../config');
const settings = require('../store/settings');
const { walkStore } = require('../export/store');
const { exportArchive } = require('../export/index');
const { runCapture } = require('../core/capture');
const auth = require('../session/auth');
const api = require('../qzone/api');
const { createLogger } = require('../util/log');
const { openPath, openUrl } = require('../util/open');
const { createTaskManager } = require('./tasks');

const PUBLIC_DIR = path.join(__dirname, 'public');
const BODY_LIMIT = 1024 * 1024;
// NUL 字符（用 fromCharCode 构造，避免源码转义歧义）
const NUL = String.fromCharCode(0);
const SECTIONS = ['feed', 'album', 'board'];
const MODES = ['incremental', 'fresh', 'detail', 'retry'];
const ALBUM_MODES = ['full', 'cover', 'info'];
const FORMATS = ['zip', 'single', 'json'];
const FOLDER_RE = /^\d{4}-\d{2}-\d{2}_\d{4}(-\d+)?$/;
const LOG_RE = /\.log\.jsonl$/;

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'application/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
};

const MEDIA_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

// 方法 → 允许的 API 路由（用于 405 与路由判定）
const API_METHODS = {
  '/api/status': ['GET'],
  '/api/settings': ['GET', 'POST'],
  '/api/archive': ['GET'],
  '/api/history': ['GET'],
  '/api/login': ['POST'],
  '/api/logout': ['POST'],
  '/api/run': ['POST'],
  '/api/stop': ['POST'],
  '/api/export': ['POST'],
  '/api/reveal': ['POST'],
};

function httpError(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}

function sendJson(res, status, payload, extraHeaders) {
  if (res.headersSent || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(extraHeaders || {}),
  });
  res.end(body);
}

function sendError(res, status, code, message, extraHeaders) {
  sendJson(res, status, { error: { code, message } }, extraHeaders);
}

function tokenEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        fail(httpError(413, 'PAYLOAD_TOO_LARGE', '请求体超过 1MB 限制'));
        chunks.length = 0;
        req.resume(); // 丢弃剩余请求体，避免阻塞连接
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (_) {
        reject(httpError(400, 'BAD_JSON', '请求体不是合法的 JSON'));
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reject(httpError(400, 'BAD_JSON', '请求体必须是 JSON 对象'));
        return;
      }
      resolve(parsed);
    });
    req.on('error', () => fail(httpError(400, 'BAD_REQUEST', '读取请求体失败')));
    req.on('aborted', () => fail(httpError(400, 'BAD_REQUEST', '请求已中断')));
  });
}

function parseFormats(input, { allowString = true } = {}) {
  let list;
  if (typeof input === 'string') {
    if (!allowString) throw httpError(400, 'BAD_FORMATS', `导出格式必须是数组，可选：${FORMATS.join('、')}`);
    list = input.split(',').map((s) => s.trim()).filter(Boolean);
  } else if (Array.isArray(input)) {
    list = input;
  } else {
    throw httpError(400, 'BAD_FORMATS', `导出格式无效，可选：${FORMATS.join('、')}`);
  }
  if (!list.length) throw httpError(400, 'BAD_FORMATS', `至少选择一种导出格式（可选：${FORMATS.join('、')}）`);
  for (const f of list) {
    if (typeof f !== 'string' || !FORMATS.includes(f)) {
      throw httpError(400, 'BAD_FORMATS', `导出格式无效：${String(f)}（可选：${FORMATS.join('、')}）`);
    }
  }
  return settings.normalizeFormats(list);
}

function parseSettingsPatch(body) {
  const patch = {};
  if (hasOwn(body, 'outputDir')) {
    const v = body.outputDir;
    if (v === null) {
      patch.outputDir = null;
    } else if (typeof v === 'string') {
      if (v.includes(NUL)) throw httpError(400, 'BAD_SETTING', '输出目录包含非法字符');
      const trimmed = v.trim();
      patch.outputDir = trimmed || null;
    } else {
      throw httpError(400, 'BAD_SETTING', '输出目录必须是字符串或 null');
    }
  }
  if (hasOwn(body, 'albumMode')) {
    if (typeof body.albumMode !== 'string' || !ALBUM_MODES.includes(body.albumMode)) {
      throw httpError(400, 'BAD_SETTING', '相册策略无效，可选：full、cover、info');
    }
    patch.albumMode = body.albumMode;
  }
  if (hasOwn(body, 'slow')) {
    const v = body.slow;
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw httpError(400, 'BAD_SETTING', '速度倍率 slow 必须是正数');
    }
    patch.slow = v;
  }
  if (hasOwn(body, 'exportFormats')) {
    if (!Array.isArray(body.exportFormats)) {
      throw httpError(400, 'BAD_SETTING', `导出格式必须是数组（可选：${FORMATS.join('、')}）`);
    }
    patch.exportFormats = parseFormats(body.exportFormats, { allowString: false });
  }
  if (hasOwn(body, 'autoExport')) {
    if (typeof body.autoExport !== 'boolean') {
      throw httpError(400, 'BAD_SETTING', 'autoExport 必须是布尔值');
    }
    patch.autoExport = body.autoExport;
  }
  return patch;
}

function parseRunOptions(body, saved) {
  let sections = SECTIONS.slice();
  if (body.sections !== undefined && body.sections !== null) {
    if (body.sections === 'all') {
      sections = SECTIONS.slice();
    } else if (Array.isArray(body.sections)) {
      if (!body.sections.length) throw httpError(400, 'BAD_RUN', '至少选择一个采集分区');
      const picked = new Set();
      for (const s of body.sections) {
        if (typeof s !== 'string' || !SECTIONS.includes(s)) {
          throw httpError(400, 'BAD_RUN', `采集分区无效：${String(s)}（可选：feed、album、board）`);
        }
        picked.add(s);
      }
      sections = SECTIONS.filter((s) => picked.has(s));
    } else {
      throw httpError(400, 'BAD_RUN', 'sections 必须是分区数组或 "all"');
    }
  }
  let mode = 'incremental';
  if (body.mode !== undefined && body.mode !== null) {
    if (typeof body.mode !== 'string' || !MODES.includes(body.mode)) {
      throw httpError(400, 'BAD_RUN', '采集模式无效，可选：incremental、fresh、detail');
    }
    mode = body.mode;
  }
  let limit = null;
  if (body.limit !== undefined && body.limit !== null && body.limit !== '') {
    if (typeof body.limit !== 'number' || !Number.isInteger(body.limit) || body.limit <= 0) {
      throw httpError(400, 'BAD_RUN', '条数 limit 必须是正整数或留空');
    }
    limit = body.limit;
  }
  let slow = saved.slow;
  if (body.slow !== undefined && body.slow !== null) {
    if (typeof body.slow !== 'number' || !Number.isFinite(body.slow) || body.slow <= 0) {
      throw httpError(400, 'BAD_RUN', '速度倍率 slow 必须是正数');
    }
    slow = body.slow;
  }
  let albumMode = saved.albumMode;
  if (body.albumMode !== undefined && body.albumMode !== null) {
    if (typeof body.albumMode !== 'string' || !ALBUM_MODES.includes(body.albumMode)) {
      throw httpError(400, 'BAD_RUN', '相册策略无效，可选：full、cover、info');
    }
    albumMode = body.albumMode;
  }
  let autoExport = saved.autoExport !== false;
  if (body.autoExport !== undefined) {
    if (typeof body.autoExport !== 'boolean') throw httpError(400, 'BAD_RUN', 'autoExport 必须是布尔值');
    autoExport = body.autoExport;
  }
  return { sections, mode, limit, slow, albumMode, autoExport };
}

/** 把运行时目录内的相对路径（/ 分隔）转成媒体 URL */
function mediaUrl(token, rel) {
  return `/api/media?t=${encodeURIComponent(token)}&p=${encodeURIComponent(rel)}`;
}

/**
 * 把 walkStore 的 data 转为 Web 展示数据：
 * - 深拷贝，不改原始 data
 * - assets 里的导出目标路径（素材/...）按 files 的 target→source 映射成 /api/media URL
 * - 映射不到的素材保持 null（相册照片对象保留其余字段，仅替换 file）
 */
function buildWebData(data, files, token, runtimeDir) {
  const urlByTarget = new Map();
  for (const f of files || []) {
    if (!f || typeof f.target !== 'string' || typeof f.source !== 'string') continue;
    const rel = path.relative(runtimeDir, f.source).split(path.sep).join('/');
    if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) continue;
    urlByTarget.set(f.target, mediaUrl(token, rel));
  }
  const mapPath = (p) => (typeof p === 'string' && urlByTarget.has(p) ? urlByTarget.get(p) : null);
  const webData = JSON.parse(JSON.stringify(data));

  for (const item of webData.feed || []) {
    const a = item && item.assets;
    if (!a) continue;
    a.card = mapPath(a.card);
    a.detail = mapPath(a.detail);
    a.meta = mapPath(a.meta);
    a.images = Array.isArray(a.images) ? a.images.map(mapPath) : [];
    a.videoPosters = Array.isArray(a.videoPosters)
      ? a.videoPosters.map((v) => (v && typeof v === 'object' ? { ...v, file: mapPath(v.file) } : null))
      : [];
    if (Array.isArray(item.feedVideos)) {
      item.feedVideos = item.feedVideos.map((v) => {
        if (!v || typeof v !== 'object') return null;
        return { ...v, file: mapPath(v.file), poster: mapPath(v.poster) };
      });
    }
  }
  for (const item of webData.albums || []) {
    const a = item && item.assets;
    if (!a) continue;
    a.cover = mapPath(a.cover);
    a.meta = mapPath(a.meta);
    a.photos = Array.isArray(a.photos)
      ? a.photos.map((ph) => (ph && typeof ph === 'object' ? { ...ph, file: mapPath(ph.file) } : null))
      : [];
    // 视频没有 /api/media 之外的取流方式，file 必须换成带 token 的 URL，否则前端播不了。
    a.videos = Array.isArray(a.videos)
      ? a.videos.map((v) => (v && typeof v === 'object' ? { ...v, file: mapPath(v.file), poster: mapPath(v.poster) } : null))
      : [];
    a.videoPosters = Array.isArray(a.videoPosters)
      ? a.videoPosters.map((v) => (v && typeof v === 'object' ? { ...v, file: mapPath(v.file) } : null))
      : [];
  }
  for (const item of webData.board || []) {
    const a = item && item.assets;
    if (!a) continue;
    a.card = mapPath(a.card);
    a.meta = mapPath(a.meta);
  }
  return webData;
}

function createServer(opts = {}) {
  const runtimeDir = path.resolve(opts.runtimeDir || RUNTIME_DIR);
  const outRoot = opts.outRoot === undefined || opts.outRoot === null || opts.outRoot === ''
    ? null
    : path.resolve(opts.outRoot);
  const token = opts.token === undefined || opts.token === null
    ? crypto.randomBytes(16).toString('hex')
    : String(opts.token);
  const openReveal = opts.openReveal !== false;
  // 内部测试注入点（向后兼容）：缺省使用真实实现，仅在传入函数时替换
  const runFn = typeof opts.runFn === 'function' ? opts.runFn : runCapture;
  const exportFn = typeof opts.exportFn === 'function' ? opts.exportFn : exportArchive;
  const verifySessionFn = typeof opts.verifySession === 'function' ? opts.verifySession : api.verifySession;
  const manager = createTaskManager();
  const sessionCache = new Map();
  const SESSION_TTL_MS = 30000;
  const logDir = path.join(runtimeDir, '运行日志');
  let logSeq = 0;

  /** 有效输出根：opts.outRoot 优先；否则每次按最新 settings.outputDir 计算 */
  function effectiveOutRoot() {
    if (outRoot) return outRoot;
    return settings.resolveOutDir(settings.load(runtimeDir), runtimeDir);
  }

  /** 设置的默认输出目录（不传 outRoot 时按 DEFAULTS 解析，供前端 placeholder 使用） */
  function defaultOutDir() {
    if (outRoot) return outRoot;
    return settings.resolveOutDir(settings.DEFAULTS, runtimeDir);
  }

  function makeRunLogger(kind) {
    const runId = `web-${kind}-${Date.now().toString(36)}-${(++logSeq).toString(36)}`;
    try {
      return createLogger(logDir, runId);
    } catch (e) {
      console.error(`[web] 无法创建运行日志：${(e && e.message) || e}`);
      return { debug() {}, info() {}, warn() {}, error() {}, file: null };
    }
  }

  function startTask(res, kind, work) {
    try {
      const task = manager.start(kind, work);
      sendJson(res, 202, { task });
    } catch (e) {
      if (e && e.code === 'BUSY') {
        sendError(res, 409, 'BUSY', e.message || '已有任务正在运行');
        return;
      }
      throw e;
    }
  }

  async function serveStatic(res, entry, method) {
    let data;
    try {
      data = await fs.promises.readFile(path.join(PUBLIC_DIR, entry.file));
    } catch (_) {
      sendError(res, 404, 'NOT_FOUND', '资源不存在');
      return;
    }
    res.writeHead(200, {
      'Content-Type': entry.type,
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (method === 'HEAD') res.end();
    else res.end(data);
  }

  async function handleStatus(req, res) {
    const loaded = settings.load(runtimeDir);
    const account = loaded.account && typeof loaded.account === 'object' ? loaded.account : {};
    let hasCookies = false;
    try {
      hasCookies = settings.hasCookies(runtimeDir);
    } catch (_) {
      hasCookies = false;
    }
    let counts = { feed: 0, album: 0, board: 0 };
    try {
      const walked = walkStore(runtimeDir, { onWarn: () => {} });
      const c = (walked && walked.data && walked.data.counts) || {};
      counts = { feed: Number(c.feed) || 0, album: Number(c.album) || 0, board: Number(c.board) || 0 };
    } catch (e) {
      console.error(`[web] 读取存档统计失败：${(e && e.message) || e}`);
    }
    let loggedIn = false;
    let sessionState = 'missing';
    let sessionCheckedAt = null;
    let sessionReason = null;
    if (account.uin && hasCookies) {
      const key = `${runtimeDir}|${account.uin}`;
      const now = Date.now();
      let cached = sessionCache.get(key);
      if (!cached || now - cached.at >= SESSION_TTL_MS) {
        let result;
        try {
          result = await verifySessionFn({ runtimeDir, uin: account.uin, timeoutMs: 5000 });
        } catch (e) {
          result = { valid: null, reason: 'network', error: (e && e.message) || String(e) };
        }
        cached = { at: now, result };
        sessionCache.set(key, cached);
      }
      const v = cached.result || { valid: null };
      sessionCheckedAt = new Date(cached.at).toISOString();
      sessionReason = v.reason || null;
      if (v.valid === true) { loggedIn = true; sessionState = 'valid'; }
      else if (v.valid === false) { loggedIn = false; sessionState = 'expired'; }
      else { loggedIn = true; sessionState = 'unverified'; }
    }
    sendJson(res, 200, {
      loggedIn,
      sessionState,
      sessionCheckedAt,
      sessionReason,
      account,
      hasCookies,
      task: manager.snapshot(),
      outputDir: effectiveOutRoot(),
      counts,
    });
  }

  async function handleSettingsGet(req, res) {
    sendJson(res, 200, {
      settings: settings.load(runtimeDir),
      defaults: { ...settings.DEFAULTS, outputDir: defaultOutDir() },
      formatOrder: settings.FORMAT_ORDER,
    });
  }

  async function handleSettingsPost(req, res) {
    const body = await readJsonBody(req);
    const patch = parseSettingsPatch(body);
    let saved;
    try {
      saved = settings.save(patch, runtimeDir);
    } catch (e) {
      sendError(res, 500, 'SAVE_FAILED', `保存设置失败：${(e && e.message) || e}`);
      return;
    }
    sendJson(res, 200, { settings: saved });
  }

  async function handleLogin(req, res) {
    await readJsonBody(req);
    if (manager.isRunning()) {
      sendError(res, 409, 'BUSY', '已有任务正在运行');
      return;
    }
    const logger = makeRunLogger('login');
    sessionCache.clear();
    startTask(res, 'login', async ({ emit, shouldStop }) => {
      const result = await auth.loginAndSave({
        log: logger,
        onProgress: (p) => {
          if (p && typeof p === 'object') emit({ pct: p.pct, msg: p.msg });
        },
        shouldStop,
        runtimeDir,
      });
      sessionCache.clear();
      emit({ pct: 100, msg: '登录成功' });
      return result;
    });
  }

  async function handleLogout(req, res) {
    await readJsonBody(req);
    if (manager.isRunning()) {
      sendError(res, 409, 'BUSY', '已有任务正在运行');
      return;
    }
    try {
      await auth.logout(runtimeDir);
      sessionCache.clear();
    } catch (e) {
      sendError(res, 500, 'LOGOUT_FAILED', `退出登录失败：${(e && e.message) || e}`);
      return;
    }
    sendJson(res, 200, { ok: true });
  }

  async function handleRun(req, res) {
    const body = await readJsonBody(req);
    const saved = settings.load(runtimeDir);
    const options = parseRunOptions(body, saved);
    if (manager.isRunning()) {
      sendError(res, 409, 'BUSY', '已有任务正在运行');
      return;
    }
    // 任务启动时锁定当时的有效输出目录
    const outDir = effectiveOutRoot();
    const logger = makeRunLogger('capture');
    startTask(res, 'capture', async ({ emit, shouldStop }) => {
      emit({ pct: 2, msg: '准备采集…' });
      const run = await runFn({
        sections: options.sections,
        mode: options.mode,
        limit: options.limit,
        slow: options.slow,
        albumMode: options.albumMode,
        logger,
        onProgress: (p) => {
          const pct = p && p.pct;
          const msg = p && p.msg;
          if (pct != null) emit({ pct: Math.round(2 + (Number(pct) / 100) * 88), msg });
          else if (msg) emit({ msg });
        },
        // 规格 §5.4：任务面板要显示当前阶段与冷却倒计时。
        // 冷却事件从 RecoveryPolicy 走结构化日志进来，单独转成任务字段。
        onEvent: (ev) => {
          if (!ev || typeof ev !== 'object') return;
          if (ev.event === 'cooldown_start') {
            emit({
              phase: 'cooldown',
              cooldownUntil: ev.cooldownUntil || null,
              msg: `触发访问限制，冷却 ${Math.round((Number(ev.waitMs) || 0) / 1000)} 秒…`,
            });
          } else if (ev.event === 'cooldown_end') {
            emit({ phase: 'running', cooldownUntil: null, msg: '冷却结束，继续采集…' });
          } else if (ev.event === 'retry') {
            emit({
              phase: 'retry_wait',
              msg: `第 ${ev.attempt} 次重试（${ev.kind || '未知错误'}），等待 ${Math.round((Number(ev.waitMs) || 0) / 1000)} 秒…`,
            });
          }
        },
        shouldStop,
      });
      const stats = (run && run.stats) || {};
      const sectionErrors = (run && run.sectionErrors) || [];
      const report = (run && run.report) || null;
      if (run && run.stopped) {
        // 采集器报告已停止：抛 CANCELLED 让任务进入 cancelled（error 为空）
        emit({ msg: '已停止' });
        throw Object.assign(new Error('已停止'), { code: 'CANCELLED', partial: { stats, sectionErrors } });
      }
      emit({ pct: 90, msg: '采集完成' });
      const latest = settings.load(runtimeDir);
      let exp = null;
      // 是否自动导出只看请求生效后的 autoExport（缺省取 settings；显式 true 不被已保存的 false 覆盖）
      // 导出格式仍取最新 settings.exportFormats
      if (options.autoExport) {
        exp = await exportFn({
          runtimeDir,
          outRoot: outDir,
          formats: latest.exportFormats,
          log: logger,
        });
        emit({ pct: 100, msg: `已导出：${path.basename(exp.folder)}` });
      } else {
        emit({ pct: 100, msg: '采集完成' });
      }
      // 导出结果要并回报告，否则任务状态永远停在导出前的 complete。
      if (report) {
        const { mergeRunExport } = require('../core/exit-code');
        const { finalizeReport, writeReport } = require('../core/report');
        if (exp) mergeRunExport(report, exp);
        finalizeReport(report, {});
        try { writeReport(runtimeDir, report); } catch (_) { /* 报告落盘失败不影响任务 */ }
      }
      return {
        stats, export: exp, sectionErrors, stopped: false,
        // 老调用方（含测试）对 result 做深比较；没有报告时不要凭空多一个键。
        ...(report ? { report } : {}),
      };
    });
  }

  async function handleStop(req, res) {
    await readJsonBody(req);
    sendJson(res, 200, { task: manager.stop() });
  }

  async function handleExport(req, res) {
    const body = await readJsonBody(req);
    const saved = settings.load(runtimeDir);
    let formats;
    if (body.formats === undefined || body.formats === null) {
      formats = settings.normalizeFormats(saved.exportFormats);
    } else {
      formats = parseFormats(body.formats, { allowString: true });
    }
    if (manager.isRunning()) {
      sendError(res, 409, 'BUSY', '已有任务正在运行');
      return;
    }
    const outDir = effectiveOutRoot();
    const logger = makeRunLogger('export');
    startTask(res, 'export', async ({ emit }) => {
      emit({ pct: 5, msg: '正在整理存档…' });
      const exp = await exportFn({ runtimeDir, outRoot: outDir, formats, log: logger });
      emit({ pct: 100, msg: `导出完成：${path.basename(exp.folder)}` });
      return exp;
    });
  }

  async function handleArchive(req, res) {
    const walked = walkStore(runtimeDir, { onWarn: () => {} });
    const webData = buildWebData(walked.data, walked.files, token, runtimeDir);
    sendJson(res, 200, { data: webData });
  }

  async function handleMedia(req, res, url) {
    const t = url.searchParams.get('t');
    if (!tokenEquals(t, token)) {
      sendError(res, 401, 'UNAUTHORIZED', 'token 无效');
      return;
    }
    const p = url.searchParams.get('p');
    if (typeof p !== 'string' || !p || !p.trim()) {
      sendError(res, 400, 'BAD_PATH', '缺少文件路径参数 p');
      return;
    }
    if (p.includes(NUL)) {
      sendError(res, 403, 'FORBIDDEN', '拒绝访问该路径');
      return;
    }
    const outRootAbs = path.resolve(runtimeDir, 'out');
    const file = path.resolve(runtimeDir, p);
    const rel = path.relative(outRootAbs, file);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      sendError(res, 403, 'FORBIDDEN', '拒绝访问该路径');
      return;
    }
    let st;
    try {
      st = await fs.promises.lstat(file);
    } catch (_) {
      sendError(res, 404, 'NOT_FOUND', '文件不存在');
      return;
    }
    if (!st.isFile()) {
      sendError(res, 403, 'FORBIDDEN', '拒绝访问该路径');
      return;
    }
    // 真实路径仍须位于 out 目录内（防符号链接逃逸）
    let realFile;
    let realRoot;
    try {
      realFile = await fs.promises.realpath(file);
      realRoot = await fs.promises.realpath(outRootAbs);
    } catch (_) {
      sendError(res, 404, 'NOT_FOUND', '文件不存在');
      return;
    }
    const realRel = path.relative(realRoot, realFile);
    if (!realRel || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) {
      sendError(res, 403, 'FORBIDDEN', '拒绝访问该路径');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const headers = {
      'Content-Type': MEDIA_TYPES[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'private, max-age=60',
      'X-Content-Type-Options': 'nosniff',
    };
    if (ext === '.html' || ext === '.svg') headers['Content-Security-Policy'] = 'sandbox';
    res.writeHead(200, headers);
    const stream = fs.createReadStream(file);
    stream.on('error', () => {
      try {
        res.destroy();
      } catch (_) { /* 连接已关闭 */ }
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  async function handleHistory(req, res) {
    const outRootAbs = effectiveOutRoot();
    const folders = [];
    let names = [];
    try {
      const entries = await fs.promises.readdir(outRootAbs, { withFileTypes: true });
      names = entries.filter((e) => e.isDirectory() && FOLDER_RE.test(e.name)).map((e) => e.name);
    } catch (_) {
      names = [];
    }
    for (const name of names) {
      const folder = path.join(outRootAbs, name);
      let st;
      try {
        st = await fs.promises.stat(folder);
      } catch (_) {
        continue;
      }
      const files = [];
      try {
        const list = await fs.promises.readdir(folder, { withFileTypes: true });
        for (const e of list) {
          if (!e.isFile()) continue; // 只看一层成品文件，忽略子目录
          try {
            const fst = await fs.promises.stat(path.join(folder, e.name));
            files.push({ name: e.name, bytes: fst.size });
          } catch (_) { /* 忽略读取失败的文件 */ }
        }
      } catch (_) { /* 目录无法读取时按空文件列表返回 */ }
      files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      folders.push({ name, path: folder, mtime: st.mtime.toISOString(), files, _mtime: st.mtimeMs });
    }
    folders.sort((a, b) => (b._mtime - a._mtime) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
    const trimmedFolders = folders.slice(0, 100).map(({ _mtime, ...rest }) => rest);

    const recentRuns = [];
    try {
      const logFiles = await fs.promises.readdir(logDir, { withFileTypes: true });
      for (const e of logFiles) {
        if (!e.isFile() || !LOG_RE.test(e.name)) continue;
        try {
          const st = await fs.promises.stat(path.join(logDir, e.name));
          recentRuns.push({ name: e.name, mtime: st.mtime.toISOString(), _mtime: st.mtimeMs });
        } catch (_) { /* 忽略 */ }
      }
    } catch (_) { /* 运行日志目录不存在时返回空 */ }
    recentRuns.sort((a, b) => (b._mtime - a._mtime) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
    const trimmedRuns = recentRuns.slice(0, 5).map(({ _mtime, ...rest }) => rest);

    sendJson(res, 200, { folders: trimmedFolders, recentRuns: trimmedRuns });
  }

  async function handleReveal(req, res) {
    const body = await readJsonBody(req);
    const which = body.which;
    if (which !== 'output' && which !== 'runtime') {
      sendError(res, 400, 'BAD_REQUEST', 'which 仅支持 output 或 runtime');
      return;
    }
    const dir = which === 'output' ? effectiveOutRoot() : runtimeDir;
    try {
      await fs.promises.mkdir(dir, { recursive: true });
    } catch (e) {
      sendError(res, 500, 'MKDIR_FAILED', `无法创建目录：${(e && e.message) || e}`);
      return;
    }
    if (openReveal) {
      try {
        openPath(dir);
      } catch (e) {
        console.error(`[web] 打开目录失败：${(e && e.message) || e}`);
      }
    }
    sendJson(res, 200, { ok: true, path: dir });
  }

  async function handleApi(req, res, url, method) {
    const pathname = url.pathname;
    if (pathname === '/api/media') {
      if (method !== 'GET') {
        req.resume();
        sendError(res, 405, 'METHOD_NOT_ALLOWED', '不支持的请求方法', { Allow: 'GET' });
        return;
      }
      await handleMedia(req, res, url);
      return;
    }

    const supplied = req.headers['x-qz-token'];
    if (!tokenEquals(typeof supplied === 'string' ? supplied : '', token)) {
      req.resume();
      sendError(res, 401, 'UNAUTHORIZED', 'token 无效');
      return;
    }

    if (method === 'GET') {
      if (pathname === '/api/status') return handleStatus(req, res);
      if (pathname === '/api/settings') return handleSettingsGet(req, res);
      if (pathname === '/api/archive') return handleArchive(req, res);
      if (pathname === '/api/history') return handleHistory(req, res);
    } else if (method === 'POST') {
      if (pathname === '/api/settings') return handleSettingsPost(req, res);
      if (pathname === '/api/login') return handleLogin(req, res);
      if (pathname === '/api/logout') return handleLogout(req, res);
      if (pathname === '/api/run') return handleRun(req, res);
      if (pathname === '/api/stop') return handleStop(req, res);
      if (pathname === '/api/export') return handleExport(req, res);
      if (pathname === '/api/reveal') return handleReveal(req, res);
    }

    const allowed = API_METHODS[pathname];
    if (allowed) {
      req.resume();
      sendError(res, 405, 'METHOD_NOT_ALLOWED', '不支持的请求方法', { Allow: allowed.join(', ') });
      return;
    }
    req.resume();
    sendError(res, 404, 'NOT_FOUND', '接口不存在');
  }

  async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch (_) {
      req.resume();
      sendError(res, 400, 'BAD_REQUEST', '无效的请求地址');
      return;
    }
    const method = String(req.method || 'GET').toUpperCase();
    const pathname = url.pathname;

    if (!pathname.startsWith('/api/')) {
      if (pathname === '/favicon.ico') {
        res.writeHead(method === 'GET' || method === 'HEAD' ? 204 : 405, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      const entry = STATIC_FILES[pathname];
      if (!entry) {
        req.resume();
        sendError(res, 404, 'NOT_FOUND', '资源不存在');
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') {
        req.resume();
        sendError(res, 405, 'METHOD_NOT_ALLOWED', '不支持的请求方法', { Allow: 'GET, HEAD' });
        return;
      }
      await serveStatic(res, entry, method);
      return;
    }

    await handleApi(req, res, url, method);
  }

  const server = http.createServer((req, res) => {
    Promise.resolve()
      .then(() => handleRequest(req, res))
      .catch((err) => {
        const isHttp = err && Number.isInteger(err.status);
        const status = isHttp ? err.status : 500;
        const code = isHttp ? (err.code || 'BAD_REQUEST') : 'INTERNAL';
        const message = isHttp ? (err.message || '请求无效') : '服务器内部错误';
        if (!isHttp) console.error(`[web] 请求处理失败：${(err && err.stack) || err}`);
        if (!res.headersSent) {
          sendError(res, status, code, message);
        } else {
          try {
            res.end();
          } catch (_) { /* 连接已关闭 */ }
        }
      });
  });

  server.token = token;
  server.runtimeDir = runtimeDir;
  server.outRoot = outRoot;
  return server;
}

function startServer(opts = {}) {
  const { port = 0, open = true, openFn = openUrl, ...rest } = opts || {};
  const listenPort = port === undefined || port === null || port === '' ? 0 : Number(port);
  if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) {
    return Promise.reject(Object.assign(new Error('端口无效'), { code: 'BAD_PORT' }));
  }
  const server = createServer(rest);
  return new Promise((resolve, reject) => {
    let settled = false;
    const onError = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    server.once('error', onError);
    server.listen(listenPort, '127.0.0.1', () => {
      if (settled) return;
      settled = true;
      server.removeListener('error', onError);
      server.on('error', (e) => console.error(`[web] 服务异常：${(e && e.message) || e}`));

      const actualPort = server.address().port;
      const token = server.token;
      const url = `http://127.0.0.1:${actualPort}/?token=${encodeURIComponent(token)}`;

      if (open) {
        try {
          const r = openFn(url);
          if (r && typeof r.catch === 'function') {
            r.catch((e) => console.error(`[web] 自动打开浏览器失败：${(e && e.message) || e}`));
          }
        } catch (e) {
          console.error(`[web] 自动打开浏览器失败：${(e && e.message) || e}`);
        }
      }

      let closing = null;
      const close = () => {
        if (closing) return closing;
        closing = new Promise((resolveClose) => {
          if (!server.listening) {
            resolveClose();
            return;
          }
          server.close(() => resolveClose());
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        });
        return closing;
      };

      resolve({ url, port: actualPort, token, server, close });
    });
  });
}

module.exports = { createServer, startServer };
