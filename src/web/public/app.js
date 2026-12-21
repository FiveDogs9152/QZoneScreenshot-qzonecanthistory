'use strict';
/*
 * qzshot 本地 WebUI —— 原生 JS 单页应用（无构建、无外部依赖、无外部资源）。
 * 所有来自 API 的文本都必须经过 esc() 或 textContent 后才进入 DOM。
 */
(function () {
  /* ------------------------------------------------------------------ *
   * 常量
   * ------------------------------------------------------------------ */

  const PAGES = [
    { id: 'dashboard', title: '仪表盘' },
    { id: 'login', title: '登录' },
    { id: 'capture', title: '开始存档' },
    { id: 'task', title: '任务' },
    { id: 'archive', title: '浏览存档' },
    { id: 'export', title: '导出' },
    { id: 'settings', title: '设置' },
    { id: 'history', title: '历史与日志' },
    { id: 'help', title: '帮助' },
  ];

  const ICONS = {
    dashboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
    login: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8"/><path d="M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8"/><path d="M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16"/><path d="M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M4 12h16"/></svg>',
    capture: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M4 19h16"/></svg>',
    task: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    archive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="m21 15-4.5-4.5L7 20"/></svg>',
    export: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4"/><path d="m7 9 5-5 5 5"/><path d="M4 19h16"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg>',
    history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3.5 4.5v4.5H8"/><path d="M12 8v4.5l3 1.8"/></svg>',
    help: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2 1-1.2 1.8"/><path d="M12 17h.01"/></svg>',
  };

  const DEFAULT_EXPORT_FORMATS = ['zip'];
  const ARCHIVE_TABS = [
    { id: 'feed', title: '说说' },
    { id: 'albums', title: '相册' },
    { id: 'board', title: '留言板' },
  ];

  /* ------------------------------------------------------------------ *
   * 访问令牌：?token= → sessionStorage（同一标签页内刷新保留）
   * ------------------------------------------------------------------ */

  function resolveToken(search) {
    let stored = '';
    try { stored = sessionStorage.getItem('qz_token') || ''; } catch (_) { stored = ''; }
    const value = new URLSearchParams(search).get('token') || stored || '';
    if (value) {
      try { sessionStorage.setItem('qz_token', value); } catch (_) { /* 隐私模式/禁用存储：忽略写入失败，继续使用 URL 或内存中的 token */ }
    }
    return value;
  }

  const token = resolveToken(location.search);

  /* ------------------------------------------------------------------ *
   * 全局状态
   * ------------------------------------------------------------------ */

  const state = {
    page: 'dashboard',
    status: null,
    statusError: null,
    lastNotifiedStatusError: '',
    settings: null,
    settingsDefaults: null,
    formatOrder: ['zip', 'single', 'json'],
    settingsError: null,
    settingsDraft: null,
    settingsFormError: null,
    captureForm: {
      sections: ['feed', 'album', 'board'],
      mode: 'incremental',
      limit: '',
      slow: '1',
      albumMode: 'full',
      autoExport: true,
    },
    captureDefaultsApplied: false,
    exportChecked: DEFAULT_EXPORT_FORMATS.slice(),
    archive: null,
    archiveError: null,
    archiveDirty: true,
    archiveLoading: false,
    archiveTab: 'feed',
    archiveQuery: '',
    history: null,
    historyError: null,
    historyDirty: true,
    historyLoading: false,
    authFailed: false,
    busy: {},
    stopRequested: false,
    modal: null,
    lightbox: null,
    lastFocus: null,
    lastFocusLb: null,
  };

  let pollTimer = null;
  let toastTimer = null;
  let lastToast = { msg: '', at: 0 };
  let statusInFlight = null;
  let settingsInFlight = null;
  let archiveInFlight = null;
  let historyInFlight = null;
  let archiveFilterTimer = null;

  /* ------------------------------------------------------------------ *
   * 通用工具
   * ------------------------------------------------------------------ */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      if (ch === '&') return '&amp;';
      if (ch === '<') return '&lt;';
      if (ch === '>') return '&gt;';
      if (ch === '"') return '&quot;';
      return '&#39;';
    });
  }

  function checkAttr(list, value) {
    return (Array.isArray(list) ? list : []).indexOf(value) !== -1 ? ' checked' : '';
  }

  function selectedAttr(current, value) {
    return current === value ? ' selected' : '';
  }

  function toCount(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  function clampPct(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, Math.round(n)));
  }

  function fmtTime(value, withSeconds) {
    if (value === null || value === undefined || value === '') return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    const p = function (n) { return String(n).padStart(2, '0'); };
    const base = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    return withSeconds ? base + ':' + p(d.getSeconds()) : base;
  }

  function whenOf(item, isoKey, rawKey) {
    if (!item || typeof item !== 'object') return '';
    const iso = fmtTime(item[isoKey]);
    if (iso) return iso;
    if (item[rawKey] !== null && item[rawKey] !== undefined && item[rawKey] !== '') return String(item[rawKey]);
    if (item[isoKey] !== null && item[isoKey] !== undefined && item[isoKey] !== '') return String(item[isoKey]);
    return '';
  }

  // 规格 §7.4：时间缺失时统一显示“时间未知”，与单文件查看器保持一致。
  function whenOrUnknown(when, raw) {
    if (when) return when;
    if (raw !== null && raw !== undefined && raw !== '') return String(raw);
    return '时间未知';
  }

  function humanSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n < 1024) return n + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v = v / 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + ' ' + units[i];
  }

  function baseName(p) {
    const s = String(p == null ? '' : p);
    const parts = s.split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  /* 媒体 URL 只接受本机 /api/media? 相对地址，阻断 javascript: 等注入。 */
  function mediaUrl(value) {
    if (typeof value !== 'string') return '';
    const s = value.trim();
    if (s.indexOf('/api/media?') !== 0) return '';
    try {
      const params = new URLSearchParams(s.slice('/api/media?'.length));
      if (!params.get('t') || !params.get('p')) return '';
    } catch (_) {
      return '';
    }
    return s;
  }

  function mediaInner(url, alt) {
    return '<span class="media-fallback" aria-hidden="true">图片缺失</span>' +
      '<img src="' + esc(url) + '" alt="' + esc(alt) + '" loading="lazy" decoding="async" onerror="qzImgError(this)">';
  }

  // 视频走 /api/media 流式播放；poster 缺失就不带 poster 属性（空 src 会让 <video> 报错）。
  function videoHtml(src, poster, label) {
    const url = mediaUrl(src);
    if (!url) return '';
    const p = mediaUrl(poster);
    return '<video class="video-player" controls preload="metadata"' +
      (p ? ' poster="' + esc(p) + '"' : '') +
      ' aria-label="' + esc(label || '视频') + '">' +
      '<source src="' + esc(url) + '">' +
      '你的浏览器不支持视频播放。</video>';
  }

  function videoListHtml(videos, label) {
    const list = Array.isArray(videos) ? videos : [];
    const html = list.map(function (v, i) {
      const item = v && typeof v === 'object' ? v : {};
      return videoHtml(item.file, item.poster, (label || '视频') + ' ' + (i + 1));
    }).filter(Boolean).join('');
    if (!html) return '';
    return '<div class="video-grid">' + html + '</div>';
  }

  // 未完整/提示 N：与单文件查看器的 badge 语义保持一致，
  // 让用户在 WebUI 里也能一眼看出这条是不是采全了。
  function itemBadges(item) {
    if (!item || typeof item !== 'object') return '';
    const out = [];
    if (item.completeness === 'partial') out.push('<span class="badge badge-partial">未完整</span>');
    const issues = Array.isArray(item.issues) ? item.issues : [];
    const warns = issues.filter(function (i) { return i && i.severity === 'warning'; }).length;
    if (warns) out.push('<span class="badge badge-cancelled">提示 ' + esc(warns) + '</span>');
    return out.join('');
  }

  function albumModeLabel(mode) {
    if (mode === 'full') return '全部信息 + 全部原图';
    if (mode === 'cover') return '仅封面 + 信息';
    if (mode === 'info') return '仅信息';
    return String(mode == null ? '' : mode);
  }

  function formatLabel(fmt) {
    if (fmt === 'zip') return '文件夹版 ZIP';
    if (fmt === 'single') return '单文件 HTML';
    if (fmt === 'json') return '存档数据 JSON';
    return String(fmt == null ? '' : fmt);
  }

  // 与 style.css 里的 .badge-* 一一对应
  const BADGE_STATUSES = [
    'running', 'done', 'complete', 'partial', 'blocked',
    'login_required', 'stopped', 'error', 'cancelled',
  ];

  function taskStatusLabel(status) {
    if (status === 'running') return '运行中';
    if (status === 'done' || status === 'complete') return '完成';
    if (status === 'partial') return '未完整';
    if (status === 'blocked') return '访问受限';
    if (status === 'login_required') return '需要登录';
    if (status === 'stopped') return '已停止';
    if (status === 'error') return '失败';
    if (status === 'cancelled') return '已停止';
    return '空闲';
  }

  // 计划 Task 16：done/complete 是"全齐"，partial 是"有缺口但产物可用"，
  // 两者在 UI 上必须一眼可分，否则用户会把未完整当成完整。
  function isTaskFinished(status) {
    return status === 'done' || status === 'complete' || status === 'partial';
  }

  const PHASE_LABEL = {
    running: '采集中',
    cooldown: '冷却中',
    retry_wait: '等待重试',
    finished: '已结束',
  };

  function phaseLabel(phase) {
    return PHASE_LABEL[phase] || '';
  }

  // 冷却倒计时：服务端给绝对时间 cooldownUntil，前端按本地时钟算剩余秒数。
  function cooldownRemainSec(until) {
    if (!until) return 0;
    const t = Date.parse(String(until));
    if (!Number.isFinite(t)) return 0;
    return Math.max(0, Math.ceil((t - Date.now()) / 1000));
  }

  function taskKindLabel(kind) {    if (kind === 'login') return '扫码登录';
    if (kind === 'capture') return '采集存档';
    if (kind === 'export') return '导出';
    return '任务';
  }

  function pageMeta(id) {
    for (let i = 0; i < PAGES.length; i++) {
      if (PAGES[i].id === id) return PAGES[i];
    }
    return PAGES[0];
  }

  /* ------------------------------------------------------------------ *
   * 轻量 UI 组件（字符串片段，全部经过 esc）
   * ------------------------------------------------------------------ */

  function loadingBox(text) {
    return `<div class="state-box" role="status"><span class="spinner" aria-hidden="true"></span><span>${esc(text || '加载中…')}</span></div>`;
  }

  function errorBox(message, action) {
    const btn = action
      ? `<button type="button" class="btn btn-sm" data-action="${esc(action)}">重试</button>`
      : '';
    return `<div class="alert alert-error" role="alert"><span>${esc(message || '操作失败')}</span>${btn}</div>`;
  }

  /* ------------------------------------------------------------------ *
   * Toast
   * ------------------------------------------------------------------ */

  function toast(msg, kind) {
    const text = String(msg == null ? '' : msg);
    if (!text) return;
    const now = Date.now();
    if (lastToast.msg === text && now - lastToast.at < 1500) return;
    lastToast = { msg: text, at: now };
    const root = document.getElementById('toast-root');
    if (!root) return;
    root.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'toast toast-' + (kind === 'error' ? 'error' : 'success');
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    const textEl = document.createElement('span');
    textEl.className = 'toast-text';
    textEl.textContent = text;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', '关闭提示');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', function () { root.innerHTML = ''; });
    el.appendChild(textEl);
    el.appendChild(closeBtn);
    root.appendChild(el);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { root.innerHTML = ''; }, 4200);
  }

  function toastError(e, fallback) {
    if (e && e.isAuth) return;
    toast((e && e.message) || fallback || '操作失败，请稍后重试。', 'error');
  }

  /* ------------------------------------------------------------------ *
   * 按钮 loading
   * ------------------------------------------------------------------ */

  /* 按钮禁用条件统一在这里计算：
   * data-static-disabled —— 业务/静态条件（如未登录、另一操作进行中）导致禁用；
   * data-running-disable —— 任务运行中禁用；
   * is-busy —— 正在执行点击触发的请求。
   * 任一处同步禁用状态都必须走 computeBtnDisabled / syncBtnDisabled，
   * 避免 busy 结束或轮询刷新把静态禁用的按钮错误地恢复启用。 */
  function computeBtnDisabled(btn) {
    if (!btn) return false;
    if (btn.classList && btn.classList.contains('is-busy')) return true;
    const staticOff = typeof btn.hasAttribute === 'function' && btn.hasAttribute('data-static-disabled');
    const runOff = typeof btn.hasAttribute === 'function' && btn.hasAttribute('data-running-disable') && isTaskRunning();
    return !!(staticOff || runOff);
  }

  function syncBtnDisabled(btn) {
    if (!btn || !btn.isConnected) return;
    btn.disabled = computeBtnDisabled(btn);
  }

  function setBtnBusy(btn, busy, busyText) {
    if (!btn || !btn.isConnected) return;
    if (busy) {
      if (!btn.dataset.origText) btn.dataset.origText = btn.textContent;
      btn.disabled = true;
      btn.classList.add('is-busy');
      btn.setAttribute('aria-busy', 'true');
      if (busyText) btn.textContent = busyText;
    } else {
      btn.classList.remove('is-busy');
      btn.removeAttribute('aria-busy');
      if (btn.dataset.origText) {
        btn.textContent = btn.dataset.origText;
        delete btn.dataset.origText;
      }
      syncBtnDisabled(btn);
    }
  }

  /* ------------------------------------------------------------------ *
   * API 客户端
   * ------------------------------------------------------------------ */

  function api(method, path, body) {
    const headers = { 'X-QZ-Token': token };
    const opts = { method: method, headers: headers, cache: 'no-store' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(path, opts).then(function (res) {
      return res.text().then(function (text) {
        let data = null;
        if (text) {
          try { data = JSON.parse(text); } catch (_) { data = null; }
        }
        if (res.status === 401) {
          const authErr = new Error('token 无效或已过期，请重新打开控制台（使用启动时自动打开的地址，其中带有最新的 ?token=...）。');
          authErr.status = 401;
          authErr.code = 'UNAUTHORIZED';
          authErr.isAuth = true;
          enterAuthFailure();
          throw authErr;
        }
        if (!res.ok) {
          const serverMsg = data && data.error && typeof data.error.message === 'string' ? data.error.message : '';
          const msg = serverMsg || '请求失败（HTTP ' + res.status + '）';
          const err = new Error(msg);
          err.status = res.status;
          err.code = (data && data.error && data.error.code) || ('HTTP_' + res.status);
          throw err;
        }
        return data;
      });
    }, function () {
      const err = new Error('无法连接本地 qzshot 服务，请确认程序仍在运行。');
      err.code = 'NETWORK';
      throw err;
    });
  }

  function enterAuthFailure() {
    if (state.authFailed) return;
    state.authFailed = true;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    document.body.classList.remove('modal-open', 'lightbox-open');
    state.modal = null;
    state.lightbox = null;
    renderAuthScreen('invalid');
  }

  function renderAuthScreen(kind) {
    const root = document.getElementById('app');
    if (!root) return;
    const missing = kind === 'missing';
    root.innerHTML = `<div class="auth-screen">
      <div class="card auth-card">
        <div class="eyebrow">qzshot 本地控制台</div>
        <h1>${missing ? '缺少访问令牌' : '访问令牌无效'}</h1>
        <p>${missing ? '当前地址缺少 token 参数，请通过启动 qzshot 时自动打开的链接（带 ?token=...）重新进入控制台。' : 'token 无效或已过期，请重新打开控制台（使用启动 qzshot 时自动打开的地址，其中带有最新的 ?token=...）。'}</p>
        <p class="muted small">控制台只在本机运行。关闭本页后重新运行 qzshot，或再次打开启动时给出的地址即可。</p>
        <div class="btn-row"><button type="button" class="btn btn-primary" data-action="reload-page">重新加载页面</button></div>
      </div>
    </div>`;
  }

  /* ------------------------------------------------------------------ *
   * 状态轮询
   * ------------------------------------------------------------------ */

  function isTaskRunning() {
    return !!(state.status && state.status.task && state.status.task.status === 'running');
  }

  function schedulePoll() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    if (state.authFailed || document.hidden) return;
    const delay = isTaskRunning() ? 1000 : 5000;
    pollTimer = setTimeout(function () {
      pollTimer = null;
      loadStatus();
    }, delay);
  }

  function loadStatus() {
    if (state.authFailed) return Promise.resolve(null);
    if (statusInFlight) return statusInFlight;
    statusInFlight = api('GET', '/api/status').then(function (s) {
      const prev = state.status;
      state.status = s && typeof s === 'object' ? s : { loggedIn: false, counts: {}, task: { status: 'idle' } };
      state.statusError = null;
      state.lastNotifiedStatusError = '';
      handleStatusChange(prev, state.status);
      refreshPageLive();
      return state.status;
    }).catch(function (e) {
      if (!e || e.isAuth) return null;
      state.statusError = e.message || '状态获取失败';
      renderTaskChip();
      if (state.page === 'dashboard' || state.page === 'task' || state.page === 'login') refreshPageLive();
      if (state.lastNotifiedStatusError !== state.statusError) {
        state.lastNotifiedStatusError = state.statusError;
        toast(state.statusError, 'error');
      }
      return null;
    }).then(function (result) {
      statusInFlight = null;
      schedulePoll();
      return result;
    });
    return statusInFlight;
  }

  function handleStatusChange(prev, next) {
    const pt = prev && prev.task && typeof prev.task === 'object' ? prev.task : { status: 'idle' };
    const nt = next && next.task && typeof next.task === 'object' ? next.task : { status: 'idle' };
    const wasRunning = pt.status === 'running';
    const nowRunning = nt.status === 'running';
    const sameTask = !!(pt.id && nt.id && pt.id === nt.id);
    if (state.stopRequested && !(nowRunning && sameTask)) state.stopRequested = false;
    if (wasRunning && !nowRunning) {
      // 任务结束：让仪表盘计数、历史、存档缓存失效，并按当前页刷新
      state.archiveDirty = true;
      state.historyDirty = true;
      if (nt.kind === 'login') {
        state.settings = null;
        state.settingsDraft = null;
        if (state.page === 'settings' || state.page === 'capture') {
          renderPage();
          if (!settingsInFlight) loadSettings();
        }
      }
      if (state.page === 'archive' && !archiveInFlight) loadArchive();
      if (state.page === 'history' && !historyInFlight) loadHistory();
    }
  }

  /* ------------------------------------------------------------------ *
   * 设置与归档加载
   * ------------------------------------------------------------------ */

  function draftFromSettings(s) {
    const src = s && typeof s === 'object' ? s : {};
    return {
      outputDir: src.outputDir == null ? '' : String(src.outputDir),
      albumMode: ['full', 'cover', 'info'].indexOf(src.albumMode) !== -1 ? src.albumMode : 'full',
      slow: src.slow == null ? '' : String(src.slow),
      autoExport: !!src.autoExport,
    };
  }

  function applyCaptureDefaults() {
    if (state.captureDefaultsApplied) return;
    /* 只有设置真正加载成功（settings 为对象）才固化到采集表单；
     * 加载失败时保持初始默认，后续重试成功仍可应用用户保存的设置（如 autoExport=false）。 */
    if (!state.settings || typeof state.settings !== 'object') return;
    state.captureDefaultsApplied = true;
    const s = state.settings;
    const slowNum = Number(s.slow);
    state.captureForm.slow = (Number.isFinite(slowNum) && slowNum > 0) ? String(slowNum) : '1';
    state.captureForm.albumMode = ['full', 'cover', 'info'].indexOf(s.albumMode) !== -1 ? s.albumMode : 'full';
    state.captureForm.autoExport = s.autoExport !== false;
  }

  function loadSettings() {
    if (state.authFailed) return Promise.resolve(null);
    if (settingsInFlight) return settingsInFlight;
    settingsInFlight = api('GET', '/api/settings').then(function (resp) {
      const s = resp && resp.settings && typeof resp.settings === 'object' ? resp.settings : {};
      state.settings = s;
      state.settingsDefaults = resp && resp.defaults && typeof resp.defaults === 'object' ? resp.defaults : {};
      state.formatOrder = resp && Array.isArray(resp.formatOrder) && resp.formatOrder.length ? resp.formatOrder : ['zip', 'single', 'json'];
      state.settingsError = null;
      if (!state.settingsDraft) state.settingsDraft = draftFromSettings(s);
      applyCaptureDefaults();
      return resp;
    }).catch(function (e) {
      if (!e || e.isAuth) return null;
      state.settingsError = e.message || '读取设置失败';
      /* 读取失败不固化采集默认值，等重试成功后再应用 */
      return null;
    }).then(function (result) {
      settingsInFlight = null;
      if (!state.authFailed && (state.page === 'capture' || state.page === 'settings')) renderPage();
      return result;
    });
    return settingsInFlight;
  }

  function loadArchive() {
    if (state.authFailed) return Promise.resolve(null);
    if (archiveInFlight) return archiveInFlight;
    state.archiveLoading = true;
    archiveInFlight = api('GET', '/api/archive').then(function (resp) {
      const data = resp && resp.data && typeof resp.data === 'object' ? resp.data : {};
      state.archive = {
        title: data.title || '',
        generatedAt: data.generatedAt || '',
        feed: Array.isArray(data.feed) ? data.feed : [],
        albums: Array.isArray(data.albums) ? data.albums : [],
        board: Array.isArray(data.board) ? data.board : [],
        counts: data.counts && typeof data.counts === 'object' ? data.counts : {},
      };
      state.archiveError = null;
      state.archiveDirty = false;
      return state.archive;
    }).catch(function (e) {
      if (!e || e.isAuth) return null;
      state.archiveError = e.message || '读取存档失败';
      return null;
    }).then(function (result) {
      archiveInFlight = null;
      state.archiveLoading = false;
      if (state.page === 'archive' && !state.authFailed) renderPage();
      return result;
    });
    return archiveInFlight;
  }

  function loadHistory() {
    if (state.authFailed) return Promise.resolve(null);
    if (historyInFlight) return historyInFlight;
    state.historyLoading = true;
    historyInFlight = api('GET', '/api/history').then(function (resp) {
      state.history = {
        folders: resp && Array.isArray(resp.folders) ? resp.folders : [],
        recentRuns: resp && Array.isArray(resp.recentRuns) ? resp.recentRuns : [],
      };
      state.historyError = null;
      state.historyDirty = false;
      return state.history;
    }).catch(function (e) {
      if (!e || e.isAuth) return null;
      state.historyError = e.message || '读取历史记录失败';
      if (state.page === 'history' && !state.history) toast(state.historyError, 'error');
      return null;
    }).then(function (result) {
      historyInFlight = null;
      state.historyLoading = false;
      if (state.page === 'history' && !state.authFailed) renderPage();
      return result;
    });
    return historyInFlight;
  }

  /* ------------------------------------------------------------------ *
   * 外壳：侧边栏 + 顶栏 + #page
   * ------------------------------------------------------------------ */

  function renderShell() {
    const root = document.getElementById('app');
    if (!root) return;
    const navHtml = PAGES.map(function (p) {
      return `<a class="nav-item" href="#/${p.id}" data-page="${p.id}">${ICONS[p.id] || ''}<span>${esc(p.title)}</span></a>`;
    }).join('');
    root.innerHTML = `<div class="layout">
      <aside class="sidebar" aria-label="侧边导航">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true">qz</span>
          <span class="brand-text"><span class="brand-name">qzshot</span><span class="brand-sub">QQ 空间存档</span></span>
        </div>
        <nav class="nav" aria-label="主导航">${navHtml}</nav>
        <div class="side-foot">本地控制台 · 仅监听 127.0.0.1</div>
      </aside>
      <div class="main">
        <header class="topbar">
          <h1 class="page-title" id="page-title">仪表盘</h1>
          <div class="task-chip" id="task-chip"></div>
        </header>
        <main class="page" id="page"></main>
      </div>
    </div>
    <div id="modal-root"></div>
    <div id="lightbox-root"></div>
    <div id="toast-root" class="toast-root" aria-live="polite"></div>`;
    renderNav();
    renderTaskChip();
  }

  function renderNav() {
    const items = document.querySelectorAll('.nav-item[data-page]');
    for (let i = 0; i < items.length; i++) {
      const active = items[i].getAttribute('data-page') === state.page;
      items[i].classList.toggle('active', active);
      if (active) items[i].setAttribute('aria-current', 'page');
      else items[i].removeAttribute('aria-current');
    }
  }

  function renderTaskChip() {
    const host = document.getElementById('task-chip');
    if (!host) return;
    host.innerHTML = '';
    const task = state.status && state.status.task && typeof state.status.task === 'object' ? state.status.task : null;
    if (!task || task.status !== 'running') return;
    const pct = clampPct(task.pct);
    const chip = document.createElement('a');
    chip.className = 'task-chip-link';
    chip.href = '#/task';
    const text = document.createElement('span');
    text.textContent = '任务运行中 ' + pct + '%';
    const bar = document.createElement('span');
    bar.className = 'task-chip-bar';
    const barInner = document.createElement('span');
    barInner.style.width = pct + '%';
    bar.appendChild(barInner);
    chip.appendChild(bar);
    chip.appendChild(text);
    host.appendChild(chip);
  }

  /* ------------------------------------------------------------------ *
   * 路由
   * ------------------------------------------------------------------ */

  function currentPageFromHash() {
    const m = String(location.hash || '').match(/^#\/([a-z]+)/);
    const id = m ? m[1] : '';
    for (let i = 0; i < PAGES.length; i++) {
      if (PAGES[i].id === id) return id;
    }
    return 'dashboard';
  }

  function go(page) {
    location.hash = '#/' + page;
    if (state.page === page) route();
  }

  function route() {
    if (state.authFailed) return;
    if (!document.getElementById('page')) renderShell();
    closeModal();
    const page = currentPageFromHash();
    state.page = page;
    const meta = pageMeta(page);
    const titleEl = document.getElementById('page-title');
    if (titleEl) titleEl.textContent = meta.title;
    document.title = meta.title + ' · qzshot';
    renderNav();
    renderPage();
    ensurePageData(page);
  }

  function ensurePageData(page) {
    if (!state.status && !statusInFlight) loadStatus();
    if (page === 'capture' || page === 'settings') {
      if (state.settings === null && !settingsInFlight) loadSettings();
    }
    if (page === 'archive' && (state.archive === null || state.archiveDirty) && !archiveInFlight) loadArchive();
    if (page === 'history' && (state.history === null || state.historyDirty) && !historyInFlight) loadHistory();
  }

  function renderPage() {
    if (state.authFailed) return;
    const host = document.getElementById('page');
    if (!host) return;
    const page = state.page;
    if (page === 'dashboard') renderDashboardPage(host);
    else if (page === 'login') renderLoginPage(host);
    else if (page === 'capture') renderCapturePage(host);
    else if (page === 'task') renderTaskPage(host);
    else if (page === 'archive') renderArchivePage(host);
    else if (page === 'export') renderExportPage(host);
    else if (page === 'settings') renderSettingsPage(host);
    else if (page === 'history') renderHistoryPage(host);
    else renderHelpPage(host);
    syncRunningControls();
  }

  /* 仅刷新当前页会随轮询变化的区域，避免重绘用户正在填写的表单 */
  function refreshPageLive() {
    if (state.authFailed) return;
    renderTaskChip();
    if (state.page === 'dashboard') updateDashboardLive();
    else if (state.page === 'login') renderPage();
    else if (state.page === 'task') updateTaskLive();
    else updateLiveControls();
  }

  function updateLiveControls() {
    syncRunningControls();
    const cap = document.getElementById('capture-settings-live');
    if (cap) cap.hidden = !(state.settings === null && state.settingsError);
    const capMsg = document.getElementById('capture-settings-error');
    if (capMsg) capMsg.textContent = state.settingsError || '';
    updateAlbumHint();
    if (state.page === 'settings') updateSettingsLive();
  }

  function syncCaptureFieldFromDom(el) {
    const f = state.captureForm;
    const field = el.getAttribute('data-field');
    if (field === 'sections') {
      const host = document.getElementById('capture-form');
      if (host) {
        const boxes = host.querySelectorAll('input[data-field="sections"]');
        const picked = [];
        for (let i = 0; i < boxes.length; i++) if (boxes[i].checked) picked.push(boxes[i].value);
        f.sections = picked;
      }
      updateAlbumHint();
    } else if (field === 'mode') {
      f.mode = el.value;
    } else if (field === 'albumMode') {
      f.albumMode = el.value;
      updateAlbumHint();
    } else if (field === 'limit' || field === 'slow') {
      f[field] = el.value;
    } else if (field === 'autoExport') {
      f.autoExport = !!el.checked;
    }
  }

  function syncExportFromDom() {
    const form = document.getElementById('export-form');
    if (!form) return;
    const boxes = form.querySelectorAll('input[name="format"]');
    const picked = [];
    for (let i = 0; i < boxes.length; i++) if (boxes[i].checked) picked.push(boxes[i].value);
    state.exportChecked = picked;
  }

  function syncSettingsField(el) {
    const d = state.settingsDraft;
    if (!d) return;
    const field = el.getAttribute('data-settings-field');
    if (field === 'outputDir' || field === 'slow') d[field] = el.value;
    else if (field === 'albumMode') d.albumMode = el.value;
    else if (field === 'autoExport') d.autoExport = !!el.checked;
    if (state.settingsFormError) {
      state.settingsFormError = null;
      const box = document.getElementById('settings-form-error');
      if (box) box.hidden = true;
    }
  }

  function syncRunningControls() {
    const running = isTaskRunning();
    const btns = document.querySelectorAll('[data-running-disable], [data-static-disabled]');
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i];
      b.disabled = computeBtnDisabled(b);
    }
    const capHint = document.getElementById('capture-running-hint');
    if (capHint) capHint.hidden = !running;
    const capPct = document.getElementById('capture-running-pct');
    if (capPct && state.status && state.status.task) capPct.textContent = String(clampPct(state.status.task.pct));
    const expHint = document.getElementById('export-running-hint');
    if (expHint) expHint.hidden = !running;
  }

  function updateAlbumHint() {
    const hint = document.getElementById('album-hint');
    if (!hint) return;
    const f = state.captureForm;
    hint.hidden = !(f.sections.indexOf('album') !== -1 && f.albumMode === 'full');
  }

  /* ------------------------------------------------------------------ *
   * 页面：仪表盘
   * ------------------------------------------------------------------ */

  function renderDashboardPage(host) {
    host.innerHTML = `<div id="dash-live" class="stack"></div>`;
    updateDashboardLive();
  }

  function updateDashboardLive() {
    const host = document.getElementById('dash-live');
    if (!host) return;
    const s = state.status;
    if (!s) {
      host.innerHTML = `${state.statusError ? errorBox(state.statusError, 'retry-status') : loadingBox('正在读取状态…')}`;
      return;
    }
    const acct = s.account && typeof s.account === 'object' ? s.account : {};
    const loggedIn = !!s.loggedIn;
    const sessionState = s.sessionState || 'missing';
    const expired = sessionState === 'expired';
    const unverified = sessionState === 'unverified';
    const uin = acct.uin !== null && acct.uin !== undefined && acct.uin !== '' ? String(acct.uin) : '';
    const counts = s.counts && typeof s.counts === 'object' ? s.counts : {};
    const task = s.task && typeof s.task === 'object' ? s.task : { status: 'idle' };
    const status = task.status || 'idle';
    const running = status === 'running';
    const pct = clampPct(task.pct);
    const outDir = s.outputDir ? String(s.outputDir) : '';
    const loginAt = acct.loginAt ? fmtTime(acct.loginAt, true) : '';
    const badgeCls = BADGE_STATUSES.indexOf(status) !== -1 ? status : 'idle';
    host.innerHTML = `
      ${state.statusError ? `<div class="alert alert-warn" role="status"><span>状态刷新失败：${esc(state.statusError)}（当前显示上次数据）</span><button type="button" class="btn btn-sm" data-action="retry-status">重试</button></div>` : ''}
      <section class="card welcome-card">
        <div>
          <div class="eyebrow">账号状态</div>
          <h2 class="welcome-title">${expired ? `登录已过期${uin ? `（原账号 ${esc(uin)}）` : ''}` : (loggedIn ? `已登录 QQ ${esc(uin || '—')}` : '未登录')}</h2>
          <p class="muted">${expired ? '本地登录态已失效，可直接点击「扫码登录」重新登录，无需先退出。' : (loggedIn ? (unverified ? '暂时无法联网校验登录态，已保留本地登录信息；可稍后刷新或重新扫码。' : (loginAt ? `登录时间：${esc(loginAt)}` : '登录态已保存，可以开始存档。')) : (s.hasCookies ? '检测到本地登录缓存，但未识别到有效账号，请重新扫码登录。' : '请先到「登录」页扫码登录，再开始存档。'))}</p>
        </div>
        <div class="btn-row">
          ${loggedIn ? `<a class="btn btn-primary" href="#/capture">开始存档</a>` : `<a class="btn btn-primary" href="#/login">扫码登录</a>`}
          <button type="button" class="btn" data-action="reveal" data-which="output">打开输出文件夹</button>
        </div>
      </section>
      <section class="stat-grid">
        <div class="card stat-card"><span class="stat-label">说说</span><span class="stat-value">${esc(toCount(counts.feed))}</span><span class="muted small">条已存档</span></div>
        <div class="card stat-card"><span class="stat-label">相册</span><span class="stat-value">${esc(toCount(counts.album))}</span><span class="muted small">个已存档</span></div>
        <div class="card stat-card"><span class="stat-label">留言板</span><span class="stat-value">${esc(toCount(counts.board))}</span><span class="muted small">条已存档</span></div>
      </section>
      <div class="two-col">
        <section class="card info-card">
          <h3>最近任务</h3>
          ${status === 'idle' ? `<p class="muted">当前没有任务。可以扫码登录、开始存档或手动导出。</p>` : `
            <div class="meta-row">
              <span class="badge badge-${esc(badgeCls)}">${esc(taskStatusLabel(status))}</span>
              <span class="muted small">${esc(taskKindLabel(task.kind))}</span>
              <span class="muted small">${pct}%</span>
            </div>
            ${running ? `<div class="progress progress-sm"><div class="progress-bar" style="width:${pct}%"></div></div>` : ''}
            <p class="task-msg">${esc(task.msg || (status === 'error' ? task.error || '任务失败' : '—'))}</p>`}
          <div class="btn-row"><a class="btn btn-sm" href="#/task">查看任务</a></div>
        </section>
        <section class="card info-card">
          <h3>输出目录</h3>
          <p class="muted small">导出的成品会放到输出目录下的时间戳子文件夹中。</p>
          <code class="path">${esc(outDir || '—')}</code>
          <p class="muted small">采集数据与登录态保存在本机运行时数据目录，不会上传到任何地方。</p>
        </section>
      </div>
      <section class="card info-card">
        <h3>快捷操作</h3>
        <div class="quick-grid">
          <a class="quick-btn" href="#/login"><b>扫码登录</b><span>打开登录页扫码</span></a>
          <a class="quick-btn" href="#/capture"><b>开始存档</b><span>选择内容并开始采集</span></a>
          <a class="quick-btn" href="#/export"><b>手动导出</b><span>把已有存档打包成品</span></a>
          <button type="button" class="quick-btn" data-action="reveal" data-which="output"><b>打开输出文件夹</b><span>在文件管理器中查看成品</span></button>
        </div>
      </section>`;
  }

  /* ------------------------------------------------------------------ *
   * 页面：登录
   * ------------------------------------------------------------------ */

  function renderLoginPage(host) {
    const s = state.status;
    if (!s) {
      host.innerHTML = `${state.statusError ? errorBox(state.statusError, 'retry-status') : loadingBox('正在读取账号状态…')}`;
      return;
    }
    const running = isTaskRunning();
    const acct = s.account && typeof s.account === 'object' ? s.account : {};
    const loggedIn = !!s.loggedIn;
    const sessionState = s.sessionState || 'missing';
    const expired = sessionState === 'expired';
    const unverified = sessionState === 'unverified';
    const uin = acct.uin !== null && acct.uin !== undefined && acct.uin !== '' ? String(acct.uin) : '';
    const loginAt = acct.loginAt ? fmtTime(acct.loginAt, true) : '';
    const task = s.task && typeof s.task === 'object' ? s.task : { status: 'idle' };
    const taskRunning = task.status === 'running';
    const busyLogin = !!state.busy.login;
    const busyLogout = !!state.busy.logout;
    host.innerHTML = `
      <div class="stack">
        ${state.statusError ? `<div class="alert alert-warn" role="status"><span>状态刷新失败：${esc(state.statusError)}</span><button type="button" class="btn btn-sm" data-action="retry-status">重试</button></div>` : ''}
        <section class="card info-card">
          <div class="eyebrow">账号状态</div>
          <h2 class="welcome-title">${expired ? '登录已过期' : (loggedIn ? `已登录 QQ ${esc(uin || '—')}` : '未登录')}</h2>
          <p class="muted">${expired ? '本地登录态已失效：直接点击下方「扫码登录」重新扫码即可，无需先退出登录。登录会使用干净的浏览器会话，不会带入旧 cookie。' : (loggedIn ? (unverified ? '暂时无法联网校验登录态，已保留本地登录信息；可在网络恢复后刷新状态或重新扫码。' : (loginAt ? `登录时间：${esc(loginAt)}。登录态保存在本机运行时数据目录，过期后重新扫码即可。` : '登录态已保存，可以开始存档。')) : '登录后即可采集说说、相册与留言板。登录过程会打开本机 Chrome 窗口。')}</p>
          ${taskRunning ? `<div class="alert alert-info" role="status">${esc(taskKindLabel(task.kind))}任务正在运行（${clampPct(task.pct)}%）${task.kind === 'login' ? '，请在弹出的 Chrome 窗口中用手机 QQ 扫码。' : '，请等待完成或先到任务页停止。'} <a href="#/task">查看任务</a></div>` : ''}
        </section>
        <section class="card form-card">
          <h2 class="card-heading">扫码登录</h2>
          <p class="muted">将弹出 Chrome 窗口，请用手机 QQ 扫码。登录成功后程序会自动识别 QQ 号并保存登录态。</p>
          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-lg" data-action="login" data-running-disable${busyLogout ? ' data-static-disabled' : ''} ${running || busyLogin || busyLogout ? 'disabled' : ''}>${busyLogin ? '登录任务启动中…' : '扫码登录'}</button>
            <button type="button" class="btn btn-ghost" data-action="logout" data-running-disable${(!loggedIn || busyLogin || busyLogout) ? ' data-static-disabled' : ''} ${running || busyLogin || busyLogout || !loggedIn ? 'disabled' : ''}>${busyLogout ? '正在退出…' : '退出登录'}</button>
          </div>
          <ul class="tip-list">
            <li>若没有看到 Chrome 窗口，请检查是否被其它窗口遮挡，或到「任务」页查看日志与错误信息。</li>
            <li>登录过程只在本机进行，登录态（cookies）只保存在本机运行时数据目录。</li>
            <li>登录任务运行时按钮会被禁用，完成后自动跳转到「任务」页。</li>
          </ul>
        </section>
      </div>`;
  }

  async function doLogin(btn) {
    if (state.busy.login || isTaskRunning()) return;
    state.busy.login = true;
    setBtnBusy(btn, true, '登录任务启动中…');
    try {
      const resp = await api('POST', '/api/login', {});
      const task = resp && resp.task;
      const next = { status: 'running', kind: 'login', pct: 0, msg: '正在启动登录…', logs: [] };
      if (task && typeof task === 'object') {
        if (task.status) next.status = task.status;
        if (task.kind) next.kind = task.kind;
        if (task.id) next.id = task.id;
        if (task.pct !== undefined) next.pct = task.pct;
        if (task.msg) next.msg = task.msg;
        if (Array.isArray(task.logs)) next.logs = task.logs;
        if (task.startedAt) next.startedAt = task.startedAt;
      }
      state.status = Object.assign({}, state.status || { counts: {} }, { task: next });
      toast('登录任务已开始，请在弹出的 Chrome 窗口中用手机 QQ 扫码。', 'success');
      go('task');
      schedulePoll();
      loadStatus();
    } catch (e) {
      toastError(e, '启动登录失败，请稍后重试。');
      setBtnBusy(btn, false);
    } finally {
      state.busy.login = false;
    }
  }

  async function doLogout(btn) {
    if (state.busy.logout || isTaskRunning()) return;
    state.busy.logout = true;
    setBtnBusy(btn, true, '正在退出…');
    try {
      await api('POST', '/api/logout', {});
      state.settings = null;
      state.settingsDraft = null;
      state.busy.logout = false;
      toast('已退出登录。', 'success');
      await loadStatus();
      refreshPageLive();
    } catch (e) {
      state.busy.logout = false;
      toastError(e, '退出登录失败，请稍后重试。');
      setBtnBusy(btn, false);
    } finally {
      state.busy.logout = false;
    }
  }

  /* ------------------------------------------------------------------ *
   * 页面：开始存档
   * ------------------------------------------------------------------ */

  function renderCapturePage(host) {
    if (state.settings === null && !state.settingsError) {
      host.innerHTML = `${loadingBox('正在读取采集设置…')}`;
      return;
    }
    applyCaptureDefaults();
    const f = state.captureForm;
    const running = isTaskRunning();
    const defs = state.settingsDefaults && typeof state.settingsDefaults === 'object' ? state.settingsDefaults : {};
    const savedOut = state.settings && typeof state.settings.outputDir === 'string' ? state.settings.outputDir.trim() : '';
    const defOut = savedOut || (typeof defs.outputDir === 'string' && defs.outputDir ? defs.outputDir : '');
    const settingsWarning = state.settingsError
      ? `<div class="alert alert-warn" role="status" id="capture-settings-live"><span>读取设置失败：${esc(state.settingsError)}，已使用默认设置。</span></div>`
      : `<div class="alert alert-warn" role="status" id="capture-settings-live" hidden><span>读取设置失败：<span id="capture-settings-error"></span>，已使用默认设置。</span></div>`;
    host.innerHTML = `
      <form id="capture-form" class="stack" autocomplete="off" novalidate>
        ${settingsWarning}
        <div class="alert alert-info" id="capture-running-hint" ${running ? '' : 'hidden'}>有任务正在运行（<span id="capture-running-pct">${clampPct(state.status && state.status.task ? state.status.task.pct : 0)}</span>%），请到<a href="#/task">任务页</a>等待完成或停止后再开始新的存档。</div>
        <section class="card form-card">
          <h2 class="card-heading">保存内容</h2>
          <p class="muted">默认全选。只读保存，不会修改 QQ 空间里的任何内容。</p>
          <div class="check-grid" role="group" aria-label="保存内容">
            <label class="check-card"><input type="checkbox" data-field="sections" value="feed"${checkAttr(f.sections, 'feed')}><span><b>说说</b><small>说说正文、配图、评论</small></span></label>
            <label class="check-card"><input type="checkbox" data-field="sections" value="album"${checkAttr(f.sections, 'album')}><span><b>相册</b><small>相册信息与照片</small></span></label>
            <label class="check-card"><input type="checkbox" data-field="sections" value="board"${checkAttr(f.sections, 'board')}><span><b>留言板</b><small>留言截图与文字</small></span></label>
          </div>
        </section>
        <section class="card form-card">
          <h2 class="card-heading">采集选项</h2>
          <div class="form-grid">
            <label class="field">
              <span class="field-label">采集模式</span>
              <select data-field="mode">
                <option value="incremental"${selectedAttr(f.mode, 'incremental')}>增量存档（只补新增内容）</option>
                <option value="fresh"${selectedAttr(f.mode, 'fresh')}>重新采集全部</option>
                <option value="detail"${selectedAttr(f.mode, 'detail')}>只补说说详情</option>
                <option value="retry"${selectedAttr(f.mode, 'retry')}>只补上次未完整的项</option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">条数上限</span>
              <input type="number" data-field="limit" value="${esc(f.limit)}" min="1" step="1" inputmode="numeric" placeholder="留空 = 不限">
              <span class="hint">只采集最新的 N 条；留空表示不限，必须为正整数。</span>
            </label>
            <label class="field">
              <span class="field-label">采集速度（slow）</span>
              <input type="number" data-field="slow" value="${esc(f.slow)}" min="0.1" step="0.1" inputmode="decimal">
              <span class="hint">默认 1。放大停顿时间（正数），值越大越慢、越平稳。</span>
            </label>
            <label class="field">
              <span class="field-label">相册策略</span>
              <select data-field="albumMode">
                <option value="full"${selectedAttr(f.albumMode, 'full')}>全部信息 + 全部原图（默认）</option>
                <option value="cover"${selectedAttr(f.albumMode, 'cover')}>仅封面 + 信息</option>
                <option value="info"${selectedAttr(f.albumMode, 'info')}>仅信息</option>
              </select>
              <small class="hint-warn" id="album-hint" ${(f.sections.indexOf('album') !== -1 && f.albumMode === 'full') ? '' : 'hidden'}>默认下载相册全部原图，占空间较多；可切换为仅封面或仅信息。</small>
            </label>
          </div>
          <label class="check-row">
            <input type="checkbox" data-field="autoExport"${f.autoExport ? ' checked' : ''}>
            <span class="check-main"><b>采集完成后按导出设置自动导出</b><span class="check-sub">结束后按已保存的导出格式设置自动导出（默认文件夹版 ZIP）；之后也可以在「导出」页手动导出。</span></span>
          </label>
        </section>
        <section class="card form-card">
          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-lg" data-action="start-capture" data-running-disable ${running ? 'disabled' : ''}>开始存档</button>
            <button type="button" class="btn btn-lg retry-incomplete" data-action="retry-incomplete" data-running-disable ${running ? 'disabled' : ''}>重试未完整项</button>
            <span class="muted small">输出目录：<code class="path">${esc(defOut || '（默认目录）')}</code>（可在设置页修改）</span>
          </div>
        </section>
      </form>`;
  }

  async function doStartCapture(btn) {
    if (isTaskRunning() || state.busy.capture) return;
    const f = state.captureForm;
    const sections = ['feed', 'album', 'board'].filter(function (s) { return f.sections.indexOf(s) !== -1; });
    if (!sections.length) {
      toast('请至少勾选一项保存内容（说说、相册或留言板）。', 'error');
      return;
    }
    let limit = null;
    const limitText = String(f.limit == null ? '' : f.limit).trim();
    if (limitText !== '') {
      if (!/^\d+$/.test(limitText) || parseInt(limitText, 10) <= 0) {
        toast('条数上限必须是正整数；留空表示不限。', 'error');
        return;
      }
      limit = parseInt(limitText, 10);
    }
    const slowNum = Number(String(f.slow == null ? '' : f.slow).trim());
    if (!Number.isFinite(slowNum) || slowNum <= 0) {
      toast('采集速度（slow）必须是正数。', 'error');
      return;
    }
    const slow = slowNum;
    const mode = ['incremental', 'fresh', 'detail', 'retry'].indexOf(f.mode) !== -1 ? f.mode : 'incremental';
    const albumMode = ['full', 'cover', 'info'].indexOf(f.albumMode) !== -1 ? f.albumMode : 'full';
    state.busy.capture = true;
    setBtnBusy(btn, true, '正在开始…');
    try {
      const body = { sections: sections, mode: mode, limit: limit, slow: slow, albumMode: albumMode, autoExport: !!f.autoExport };
      const resp = await api('POST', '/api/run', body);
      enterTaskState(resp, '存档任务已开始。');
    } catch (e) {
      toastError(e, '启动存档失败，请稍后重试。');
      setBtnBusy(btn, false);
    } finally {
      state.busy.capture = false;
    }
  }

  // 把"任务已启动"的前端状态收敛到一处：采集与重试共用，避免两处各写一遍。
  function enterTaskState(resp, msg) {
    const task = resp && resp.task;
    const next = { status: 'running', kind: 'capture', pct: 0, msg: '正在启动采集…', logs: [] };
    if (task && typeof task === 'object') {
      if (task.status) next.status = task.status;
      if (task.kind) next.kind = task.kind;
      if (task.id) next.id = task.id;
      if (task.pct !== undefined) next.pct = task.pct;
      if (task.msg) next.msg = task.msg;
      if (Array.isArray(task.logs)) next.logs = task.logs;
      if (task.startedAt) next.startedAt = task.startedAt;
    }
    state.status = Object.assign({}, state.status || { counts: {} }, { task: next });
    state.archiveDirty = true;
    state.historyDirty = true;
    toast(msg, 'success');
    go('task');
    schedulePoll();
    loadStatus();
  }

  // 计划 Task 16：只补上次未完整的项。不传 limit/slow，让服务端用默认值——
  // 重试是补缺口，不该被表单里的"这次只看前 N 条"影响。
  async function doRetryIncomplete(btn) {
    if (isTaskRunning() || state.busy.capture) return;
    state.busy.capture = true;
    setBtnBusy(btn, true, '正在开始…');
    try {
      const resp = await api('POST', '/api/run', {
        mode: 'retry',
        sections: ['feed', 'album', 'board'],
      });
      enterTaskState(resp, '正在重试未完整项。');
    } catch (e) {
      toastError(e, '启动重试失败，请稍后重试。');
      setBtnBusy(btn, false);
    } finally {
      state.busy.capture = false;
    }
  }

  /* ------------------------------------------------------------------ *
   * 页面：任务
   * ------------------------------------------------------------------ */

  function renderTaskPage(host) {
    host.innerHTML = `<div id="task-live" class="stack"></div>`;
    updateTaskLive();
  }

  function taskResultHtml(task) {
    const r = task.result;
    let exp = null;
    if (task.kind === 'capture') {
      if (r && r.export && typeof r.export === 'object') exp = r.export;
    } else if (task.kind === 'export') {
      if (r && typeof r === 'object' && r.folder) exp = r;
    }
    if (!exp) {
      if (task.kind === 'login') {
        const uin = r && r.uin !== null && r.uin !== undefined ? String(r.uin) : '';
        return `<div class="alert alert-success">登录成功${uin ? `：QQ ${esc(uin)}` : ''}。现在可以到「开始存档」页开始采集。</div>`;
      }
      if (task.kind === 'capture') {
        const st = r && r.stats && typeof r.stats === 'object' ? r.stats : null;
        const bits = [];
        if (st) {
          if (st.feed !== undefined) bits.push('说说 ' + toCount(st.feed));
          if (st.album !== undefined) bits.push('相册 ' + toCount(st.album));
          if (st.board !== undefined) bits.push('留言板 ' + toCount(st.board));
          if (st.photos !== undefined) bits.push('照片 ' + toCount(st.photos));
          if (st.failed !== undefined) bits.push('失败 ' + toCount(st.failed));
          if (st.skipped !== undefined) bits.push('跳过 ' + toCount(st.skipped));
        }
        const sectionErrors = r && Array.isArray(r.sectionErrors) && r.sectionErrors.length
          ? `<div class="alert alert-warn">部分分区出错：${esc(r.sectionErrors.join('；'))}</div>`
          : '';
        const summary = bits.length ? `：${esc(bits.join('，'))}` : '';
        return `<div class="alert alert-success">采集完成${summary}。未配置自动导出，可到「导出」页手动导出。</div>${sectionErrors}`;
      }
      return `<div class="alert alert-success">任务完成。</div>`;
    }
    const files = Array.isArray(exp.files) ? exp.files : [];
    const filesHtml = files.length
      ? `<ul class="file-list">${files.map(function (file) {
          const item = file && typeof file === 'object' ? file : {};
          const name = baseName(item.path || item.name || '') || '导出文件';
          return `<li><span class="file-name">${esc(name)}</span><span class="muted small">${esc(humanSize(item.bytes))}</span></li>`;
        }).join('')}</ul>`
      : '';
    const folder = exp.folder ? String(exp.folder) : '';
    return `<div class="result-box">
      <h3>导出结果</h3>
      <div class="field-label muted small">导出文件夹</div>
      <code class="path">${esc(folder || '（未返回文件夹路径）')}</code>
      ${filesHtml}
      <div class="btn-row"><button type="button" class="btn btn-primary" data-action="reveal" data-which="output">打开输出文件夹</button></div>
    </div>`;
  }

  function updateTaskLive() {
    const host = document.getElementById('task-live');
    if (!host) return;
    const s = state.status;
    if (!s) {
      host.innerHTML = `${state.statusError ? errorBox(state.statusError, 'retry-status') : loadingBox('正在读取任务状态…')}`;
      return;
    }
    const task = s.task && typeof s.task === 'object' ? s.task : { status: 'idle' };
    if (!task.status || task.status === 'idle') {
      host.innerHTML = `<section class="card empty-state">
        <div class="empty-icon" aria-hidden="true">✓</div>
        <h2>当前没有任务</h2>
        <p>扫码登录、开始存档或手动导出后，这里会实时显示进度、日志和结果。</p>
        <div class="btn-row"><a class="btn btn-primary" href="#/capture">开始存档</a><a class="btn" href="#/login">扫码登录</a><a class="btn" href="#/export">手动导出</a></div>
      </section>`;
      return;
    }
    const status = task.status;
    const running = status === 'running';
    const pct = clampPct(task.pct);
    const statusText = taskStatusLabel(status);
    const badgeCls = BADGE_STATUSES.indexOf(status) !== -1 ? status : 'idle';
    const logs = Array.isArray(task.logs) ? task.logs : [];
    let logsHtml;
    if (logs.length) {
      logsHtml = logs.map(function (entry) {
        const e = entry && typeof entry === 'object' ? entry : { msg: entry };
        return `<div class="log-line"><span class="log-ts">${esc(fmtTime(e.ts, true) || '')}</span><span class="log-msg">${esc(e.msg == null ? '' : e.msg)}</span></div>`;
      }).join('');
    } else {
      logsHtml = `<div class="log-empty">暂无日志</div>`;
    }
    const stopBtn = running
      ? (state.stopRequested
          ? `<button type="button" class="btn btn-danger" disabled>正在停止…</button>`
          : `<button type="button" class="btn btn-danger" data-action="stop-task" data-running-stop>停止任务</button>`)
      : '';
    // 规格 §4.4/§6.3：非 complete 的终态要给原因摘要 + 「重试未完整项」入口，
    // 否则用户看到"未完整"却不知道点哪儿补。
    const needRetry = !running && status !== 'idle' && status !== 'done' && status !== 'complete';
    const retryBtn = needRetry
      ? `<div class="btn-row"><button type="button" class="btn btn-primary" data-action="retry-incomplete">重试未完整项</button></div>`
      : '';
    const summary = task.reportSummary && typeof task.reportSummary === 'object' ? task.reportSummary : null;
    let summaryHtml = '';
    if (summary) {
      const secs = Array.isArray(summary.sections) ? summary.sections : [];
      const secText = secs
        .filter((s) => s && (s.blocking || s.warning))
        .map((s) => `${s.label}${s.blocking ? ` 未完整 ${s.blocking} 项` : ''}${s.warning ? `${s.blocking ? '、' : ''}提示 ${s.warning} 条` : ''}`)
        .join('；');
      const reasons = Array.isArray(summary.reasons) ? summary.reasons : [];
      const reasonHtml = reasons.length
        ? `<ul class="reason-list">${reasons.map((r) => `<li>${esc(r.message || r.code || '')}</li>`).join('')}</ul>`
        : '';
      if (secText || reasonHtml) {
        summaryHtml = `<div class="alert alert-warn"><b>未完整摘要：</b><span>${esc(secText || '存在未完整项')}</span>${reasonHtml}</div>`;
      }
      if (summary.exportStatus === 'failed') {
        summaryHtml += `<div class="alert alert-error"><b>导出失败：</b><span>采集数据已保存，但导出没成功，可到「导出」页重试。</span></div>`;
      } else if (summary.exportStatus === 'partial') {
        summaryHtml += `<div class="alert alert-warn"><span>部分导出格式被跳过，详见导出结果。</span></div>`;
      }
    }
    // 冷却倒计时：cooldownUntil 是服务端绝对时间，剩余秒数在浏览器算。
    const cdSec = cooldownRemainSec(task.cooldownUntil);
    const phaseText = phaseLabel(task.phase);
    const cooldownHtml = cdSec > 0
      ? `<div class="alert alert-warn cooldown-note" role="status"><b>冷却中：</b><span>因触发访问限制暂停，剩余 <b class="cooldown-sec">${cdSec}</b> 秒（冷却期间也可以停止任务）。</span></div>`
      : '';
    const metaParts = [];
    if (task.startedAt) metaParts.push('开始时间：' + esc(fmtTime(task.startedAt, true) || String(task.startedAt)));
    if (task.finishedAt) metaParts.push('结束时间：' + esc(fmtTime(task.finishedAt, true) || String(task.finishedAt)));
    const metaHtml = metaParts.length ? `<div class="muted small">${metaParts.join(' · ')}</div>` : '';
    /* 日志区：仅当用户原本贴在底部时自动滚到最新，向上翻阅历史日志时保留其滚动位置 */
    const prevLogBox = document.getElementById('task-logs');
    const prevLogTop = prevLogBox ? prevLogBox.scrollTop : 0;
    const stickLogBottom = !prevLogBox || (prevLogBox.scrollHeight - prevLogBox.scrollTop - prevLogBox.clientHeight < 24);
    host.innerHTML = `
      ${state.statusError ? `<div class="alert alert-warn" role="status"><span>状态刷新失败：${esc(state.statusError)}（当前显示上次数据）</span><button type="button" class="btn btn-sm" data-action="retry-status">重试</button></div>` : ''}
      <section class="card task-card">
        <div class="task-head">
          <div>
            <div class="eyebrow">${esc(taskKindLabel(task.kind))}</div>
            <h2 class="task-title">任务进度 <span class="badge badge-${esc(badgeCls)}">${esc(statusText)}</span></h2>
          </div>
          ${stopBtn}
        </div>
        <div class="progress" role="progressbar" aria-label="任务进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="progress-bar${running ? ' is-running' : ''}" style="width:${pct}%"></div></div>
        <div class="progress-meta"><b class="pct">${pct}%</b><span class="current-msg">${esc(task.msg || (running ? '正在处理…' : ''))}</span>${phaseText ? `<span class="muted small">· ${esc(phaseText)}</span>` : ''}</div>
        ${metaHtml}
        ${cooldownHtml}
        ${status === 'error' ? `<div class="alert alert-error" role="alert"><b>任务失败：</b><span>${esc(task.error || task.msg || '未知错误')}</span></div>` : ''}
        ${status === 'cancelled' ? `<div class="alert alert-warn">任务已停止。已经采集或导出的内容会保留。</div>` : ''}
        ${status === 'blocked' ? `<div class="alert alert-warn"><b>访问受限：</b><span>WAF 冷却次数已用尽，本次运行停止。已保存的数据保留，建议稍后再试。</span></div>` : ''}
        ${status === 'login_required' ? `<div class="alert alert-warn"><b>需要登录：</b><span>登录态失效，请到「登录」页重新扫码后重试。</span></div>` : ''}
        ${status === 'stopped' ? `<div class="alert alert-warn">任务已停止。已经采集或导出的内容会保留。</div>` : ''}
        ${summaryHtml}
        ${isTaskFinished(status) ? taskResultHtml(task) : ''}
        ${retryBtn}
      </section>
      <section class="card log-card">
        <div class="log-head"><h3>运行日志</h3><span class="muted small">共 ${logs.length} 行</span></div>
        <div class="log-box" id="task-logs" tabindex="0" aria-label="运行日志">${logsHtml}</div>
      </section>`;
    const box = document.getElementById('task-logs');
    if (box) box.scrollTop = stickLogBottom ? box.scrollHeight : prevLogTop;
  }

  async function doStopTask(btn) {
    if (!isTaskRunning() || state.stopRequested) return;
    state.stopRequested = true;
    setBtnBusy(btn, true, '正在停止…');
    try {
      await api('POST', '/api/stop', {});
      toast('已请求停止任务，正在收尾…', 'success');
    } catch (e) {
      state.stopRequested = false;
      toastError(e, '停止任务失败，请稍后重试。');
      setBtnBusy(btn, false);
    }
    if (!state.authFailed) {
      schedulePoll();
      loadStatus();
    }
  }

  /* ------------------------------------------------------------------ *
   * 页面：浏览存档（只读）
   * ------------------------------------------------------------------ */

  function feedMediaParts(item) {
    const a = item && item.assets && typeof item.assets === 'object' ? item.assets : {};
    const rawImages = Array.isArray(a.images) ? a.images : [];
    const images = [];
    rawImages.forEach(function (u) {
      const s = mediaUrl(u);
      if (s && images.indexOf(s) === -1) images.push(s);
    });
    const big = mediaUrl(a.detail) || mediaUrl(a.card) || (images.length ? images[0] : '');
    const gallery = [];
    if (big) gallery.push(big);
    images.forEach(function (u) { if (gallery.indexOf(u) === -1) gallery.push(u); });
    const thumbs = gallery.slice(big ? 1 : 0);
    return { big: big, gallery: gallery, thumbs: thumbs };
  }

  function albumMediaParts(item) {
    const a = item && item.assets && typeof item.assets === 'object' ? item.assets : {};
    const rawPhotos = Array.isArray(a.photos) ? a.photos : [];
    const photos = [];
    rawPhotos.forEach(function (p) {
      const s = mediaUrl(p && typeof p === 'object' ? p.file : p);
      if (s && photos.indexOf(s) === -1) photos.push(s);
    });
    const cover = mediaUrl(a.cover);
    const gallery = photos.length ? photos : (cover ? [cover] : []);
    return { photos: photos, cover: cover, gallery: gallery, videos: Array.isArray(a.videos) ? a.videos : [] };
  }

  function haystack(list) {
    const parts = [];
    const push = function (v) {
      if (v === null || v === undefined || v === '') return;
      if (typeof v === 'string') parts.push(v);
      else if (typeof v === 'number' || typeof v === 'boolean') parts.push(String(v));
    };
    push(list.text);
    push(list.year);
    push(list.yearRaw);
    push(list.createTime);
    push(list.lastUpload);
    push(list.postedAtRaw);
    const d = new Date(list.date);
    if (!Number.isNaN(d.getTime())) push(d.getFullYear());
    if (Array.isArray(list.extra)) list.extra.forEach(push);
    return parts.join('\n').toLowerCase();
  }

  function feedHaystack(item) {
    const extra = [];
    if (item.device) extra.push(item.device);
    if (item.privacy) extra.push(item.privacy);
    if (item.uin) extra.push(item.uin);
    if (item.feedId) extra.push(item.feedId);
    const counts = item.counts && typeof item.counts === 'object' ? item.counts : {};
    extra.push('赞 ' + toCount(counts.like));
    if (Array.isArray(item.comments)) {
      item.comments.forEach(function (c) {
        if (!c) return;
        if (typeof c === 'string') { extra.push(c); return; }
        if (typeof c === 'object') {
          extra.push(c.author, c.name, c.text);
        }
      });
    }
    const when = whenOf(item, 'postedAt', 'postedAtRaw');
    const y = String(when).match(/\b(\d{4})\b/);
    if (y) extra.push(y[1]);
    return haystack({ text: item.text, year: y ? y[1] : '', yearRaw: item.yearRaw, date: item.postedAt, postedAtRaw: item.postedAtRaw, extra: extra });
  }

  function albumHaystack(item) {
    const extra = [];
    if (item.photoCount !== undefined) extra.push('照片 ' + toCount(item.photoCount));
    if (item.privacy) extra.push(item.privacy);
    const when = fmtTime(item.createTime) || (item.createTime ? String(item.createTime) : '');
    const y = String(when).match(/\b(\d{4})\b/);
    if (y) extra.push(y[1]);
    return haystack({ text: item.name, extra: [item.desc].concat(extra) });
  }

  function boardHaystack(item) {
    const extra = [];
    if (item.floor !== undefined) extra.push('楼层 ' + item.floor);
    if (item.authorUin) extra.push(item.authorUin);
    if (item.commentId) extra.push(item.commentId);
    const when = whenOf(item, 'postedAt', 'postedAtRaw');
    const y = String(when).match(/\b(\d{4})\b/);
    if (y) extra.push(y[1]);
    return haystack({ text: item.text, extra: [item.author].concat(extra) });
  }

  function renderArchiveEmpty(host, message, detail) {
    host.innerHTML = `<div class="card empty-state">
      <div class="empty-icon" aria-hidden="true">◌</div>
      <h2>${esc(message)}</h2>
      <p>${esc(detail)}</p>
      <div class="btn-row"><a class="btn btn-primary" href="#/capture">去开始存档</a></div>
    </div>`;
  }

  /* 搜索过滤后仍保留条目在原始数组中的下标（rawIndex）：
   * 卡片 data-index 写入 rawIndex，点击打开时按 rawIndex 从 state.archive[tab][rawIndex] 取数，
   * 保证“搜索后 / 仅显示前 300 条”时打开的都是对应条目。 */
  function buildArchiveEntries(rawList, q, haystackFn) {
    const out = [];
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (!item || typeof item !== 'object') continue;
      if (q && haystackFn(item).indexOf(q) === -1) continue;
      out.push({ item: item, rawIndex: i });
    }
    return out;
  }

  function renderArchivePage(host) {
    if (state.authFailed) return;
    if (state.archive === null) {
      host.innerHTML = `${state.archiveError ? errorBox(state.archiveError, 'retry-archive') : loadingBox('正在读取存档…')}`;
      return;
    }
    if (!state.archiveDirty && state.archiveError) {
      toast(state.archiveError, 'error');
      state.archiveError = null;
    }
    const data = state.archive;
    const tab = ARCHIVE_TABS.some(function (t) { return t.id === state.archiveTab; }) ? state.archiveTab : 'feed';
    state.archiveTab = tab;
    const lists = { feed: data.feed, albums: data.albums, board: data.board };
    const tabsHtml = ARCHIVE_TABS.map(function (t) {
      const list = lists[t.id];
      return `<button type="button" role="tab" aria-selected="${t.id === tab ? 'true' : 'false'}" class="tab${t.id === tab ? ' active' : ''}" data-action="archive-tab" data-tab="${t.id}">${esc(t.title)}<span class="tab-count">${list.length}</span></button>`;
    }).join('');
    host.innerHTML = `
      <div class="stack">
        <div class="card toolbar">
          <div class="tabs" role="tablist" aria-label="存档分类">${tabsHtml}</div>
          <div class="toolbar-right">
            <input type="search" id="archive-search" class="search-input" placeholder="搜索正文、评论、作者、设备、相册名、留言、年份…" value="${esc(state.archiveQuery)}" aria-label="搜索存档">
            <button type="button" class="btn btn-sm" data-action="refresh-archive" ${state.archiveLoading ? 'disabled' : ''}>${state.archiveLoading ? '刷新中…' : '刷新'}</button>
          </div>
        </div>
        <p class="muted small" id="archive-count" aria-live="polite"></p>
        <div id="archive-list"></div>
      </div>`;
    renderArchiveList();
  }

  function scheduleArchiveFilter() {
    if (archiveFilterTimer) clearTimeout(archiveFilterTimer);
    archiveFilterTimer = setTimeout(function () {
      archiveFilterTimer = null;
      renderArchiveList();
    }, 180);
  }

  function renderArchiveList() {
    const listHost = document.getElementById('archive-list');
    const countEl = document.getElementById('archive-count');
    if (!listHost || !state.archive) return;
    const data = state.archive;
    const tab = state.archiveTab;
    const q = String(state.archiveQuery || '').trim().toLowerCase();
    if (countEl) countEl.textContent = q ? `搜索：${q}` : '';
    if (tab !== 'feed' && tab !== 'albums' && tab !== 'board') return;
    const rawList = Array.isArray(data[tab]) ? data[tab] : [];
    const haystackFn = tab === 'feed' ? feedHaystack : tab === 'albums' ? albumHaystack : boardHaystack;
    const filtered = buildArchiveEntries(rawList, q, haystackFn);
    if (!rawList.length) {
      renderArchiveEmpty(listHost, '还没有' + (tab === 'feed' ? '说说' : tab === 'albums' ? '相册' : '留言板') + '存档', '运行一次「开始存档」，采集完成后即可在这里离线浏览。');
      return;
    }
    if (!filtered.length) {
      listHost.innerHTML = `<div class="card empty-state">
        <div class="empty-icon" aria-hidden="true">⌕</div>
        <h2>没有找到匹配的内容</h2>
        <p>换个关键词试试，或清空搜索框查看全部。</p>
        <div class="btn-row"><button type="button" class="btn" data-action="clear-search">清空搜索</button></div>
      </div>`;
      return;
    }
    const shown = q ? filtered : filtered.slice(0, 300);
    const items = shown.map(function (entry) {
      /* entry.rawIndex 是原始数组下标（不是过滤后的下标），与点击处理里的 state.archive[tab][i] 对齐 */
      if (tab === 'feed') return feedCardHtml(entry.item, entry.rawIndex);
      if (tab === 'albums') return albumCardHtml(entry.item, entry.rawIndex);
      return boardCardHtml(entry.item, entry.rawIndex);
    }).join('');
    let html;
    if (tab === 'feed') html = `<div class="feed-list">${items}</div>`;
    else if (tab === 'albums') html = `<div class="album-grid">${items}</div>`;
    else html = `<div class="board-list">${items}</div>`;
    let more = '';
    if (!q && filtered.length > 300) {
      more = `<p class="muted small more-note">仅显示前 300 条（共 ${filtered.length} 条），可用搜索缩小范围。</p>`;
    } else if (q) {
      more = `<p class="muted small more-note">共 ${filtered.length} 条匹配（全部数据 ${rawList.length} 条）。</p>`;
    } else {
      more = `<p class="muted small more-note">共 ${rawList.length} 条。</p>`;
    }
    listHost.innerHTML = `${html}${more}`;
  }

  function feedCardHtml(item, index) {
    const a = item.assets && typeof item.assets === 'object' ? item.assets : {};
    const thumb = mediaUrl(a.card) || mediaUrl(a.detail);
    const parts = feedMediaParts(item);
    const count = parts.gallery.length || (Array.isArray(a.images) ? a.images.length : 0);
    const when = whenOf(item, 'postedAt', 'postedAtRaw');
    const counts = item.counts && typeof item.counts === 'object' ? item.counts : {};
    const commentCount = Array.isArray(item.comments) ? item.comments.length : toCount(counts.comment);
    const like = toCount(counts.like);
    const mediaHtml = thumb
      ? `<div class="thumb media-frame">${mediaInner(thumb, '说说缩略图')}</div>`
      : `<div class="thumb media-frame"><span class="media-fallback">暂无图片</span></div>`;
    return `<article class="card feed-card" role="button" tabindex="0" data-action="open-feed" data-index="${index}" aria-label="查看说说详情">
      ${mediaHtml}
      <div class="card-body">
        <div class="meta-row">
          <span class="meta-chip">${esc(whenOrUnknown(when))}</span>
          ${item.device ? `<span class="meta-chip">${esc(item.device)}</span>` : ''}
          <span class="meta-chip">评论 ${esc(commentCount)}</span>
          <span class="meta-chip">赞 ${esc(like)}</span>
          ${count ? `<span class="meta-chip">配图 ${esc(count)}</span>` : ''}
          ${itemBadges(item)}
        </div>
        <p class="feed-text">${esc(item.text || '')}</p>
        <span class="card-more">查看详情与评论 →</span>
      </div>
    </article>`;
  }

  function albumCardHtml(item, index) {
    const parts = albumMediaParts(item);
    const count = item.photoCount !== undefined && Number.isFinite(Number(item.photoCount)) ? Number(item.photoCount) : parts.photos.length;
    const when = fmtTime(item.createTime) || (item.createTime ? String(item.createTime) : '');
    const coverHtml = parts.cover
      ? `<div class="cover media-frame">${mediaInner(parts.cover, '相册封面')}</div>`
      : `<div class="cover media-frame"><span class="media-fallback">暂无封面</span></div>`;
    return `<article class="card album-card" role="button" tabindex="0" data-action="open-album" data-index="${index}" aria-label="查看相册">
      ${coverHtml}
      <div class="card-body">
        <h3 class="card-title">${esc(item.name || '未命名相册')}</h3>
        <div class="meta-row">
          <span class="meta-chip">${esc(count)} 张照片</span>
          <span class="meta-chip">${esc(whenOrUnknown(when))}</span>
          ${itemBadges(item)}
        </div>
        ${item.desc ? `<p class="muted small clamp-2">${esc(item.desc)}</p>` : ''}
        <span class="card-more">查看照片 →</span>
      </div>
    </article>`;
  }

  function boardCardHtml(item, index) {
    const a = item.assets && typeof item.assets === 'object' ? item.assets : {};
    const shot = mediaUrl(a.card);
    const when = whenOf(item, 'postedAt', 'postedAtRaw');
    const shotHtml = shot
      ? `<div class="board-shot media-frame">${mediaInner(shot, '留言截图')}</div>`
      : `<div class="board-shot media-frame"><span class="media-fallback">暂无截图</span></div>`;
    return `<article class="card board-card" role="button" tabindex="0" data-action="open-board" data-index="${index}" aria-label="查看留言详情">
      ${shotHtml}
      <div class="card-body">
        <div class="meta-row">
          <span class="meta-chip">${esc(item.author || '匿名')}</span>
          ${item.floor !== undefined && item.floor !== null && item.floor !== '' ? `<span class="meta-chip">第 ${esc(item.floor)} 楼</span>` : ''}
          <span class="meta-chip">${esc(whenOrUnknown(when))}</span>
          ${itemBadges(item)}
        </div>
        <p class="feed-text">${esc(item.text || '')}</p>
        <span class="card-more">查看详情 →</span>
      </div>
    </article>`;
  }

  function setArchiveTab(tab) {
    if (!ARCHIVE_TABS.some(function (t) { return t.id === tab; })) return;
    state.archiveTab = tab;
    renderPage();
  }

  /* ------------------------------------------------------------------ *
   * 页面：导出
   * ------------------------------------------------------------------ */

  function renderExportPage(host) {
    const running = isTaskRunning();
    const checked = state.exportChecked || DEFAULT_EXPORT_FORMATS.slice();
    const outDir = state.status && state.status.outputDir ? String(state.status.outputDir) : '';
    host.innerHTML = `
      <div class="stack">
        <section class="card form-card">
          <h2 class="card-heading">选择导出格式</h2>
          <p class="muted">每次导出都会在总输出目录下新建一个时间戳子文件夹，成品文件放在该文件夹中，不会覆盖之前的导出。</p>
          <div class="alert alert-info" id="export-running-hint" ${running ? '' : 'hidden'}>有任务正在运行，请到<a href="#/task">任务页</a>等待完成或停止后再导出。</div>
          <form id="export-form" class="check-list" autocomplete="off">
            <label class="check-row">
              <input type="checkbox" name="format" value="zip" data-export-format="zip"${checkAttr(checked, 'zip')}>
              <span class="check-main"><b>文件夹版 ZIP</b><span class="check-sub">默认，一次性完整打包（查看器 HTML + 全部素材 + 数据 JSON）</span></span>
            </label>
            <label class="check-row">
              <input type="checkbox" name="format" value="single" data-export-format="single"${checkAttr(checked, 'single')}>
              <span class="check-main"><b>单文件 HTML</b><span class="check-sub">图片全部内嵌在一个 HTML 文件中，直接双击即可离线查看</span></span>
            </label>
            <label class="check-row">
              <input type="checkbox" name="format" value="json" data-export-format="json"${checkAttr(checked, 'json')}>
              <span class="check-main"><b>存档数据 JSON</b><span class="check-sub">仅结构化数据，便于备份或后续处理</span></span>
            </label>
          </form>
          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-lg" data-action="start-export" data-running-disable ${running ? 'disabled' : ''}>开始导出</button>
            <span class="muted small">导出基于已采集到运行时数据中的存档，不会重新访问 QQ 空间。</span>
          </div>
        </section>
        <section class="card info-card">
          <h3>说明</h3>
          <ul class="tip-list">
            <li>文件夹版 ZIP：解压后打开 <code>存档/存档总览.html</code> 即可离线浏览，素材位于 <code>存档/素材/</code>，数据位于 <code>存档/存档数据.json</code>。</li>
            <li>单文件 HTML：适合单独保存或发给他人，用浏览器直接双击打开。</li>
            <li>存档数据 JSON：不包含图片，仅结构化数据。</li>
            ${outDir ? `<li>当前输出目录：<code class="path">${esc(outDir)}</code> <button type="button" class="btn btn-sm" data-action="reveal" data-which="output">打开输出文件夹</button></li>` : ''}
          </ul>
        </section>
      </div>`;
  }

  async function doStartExport(btn) {
    if (isTaskRunning() || state.busy.export) return;
    syncExportFromDom();
    const forms = document.getElementById('export-form');
    if (!forms) return;
    const boxes = forms.querySelectorAll('input[name="format"]');
    const formats = [];
    for (let i = 0; i < boxes.length; i++) if (boxes[i].checked) formats.push(boxes[i].value);
    state.exportChecked = formats.slice();
    if (!formats.length) {
      toast('请至少勾选一种导出格式。', 'error');
      return;
    }
    state.busy.export = true;
    setBtnBusy(btn, true, '正在开始导出…');
    try {
      const resp = await api('POST', '/api/export', { formats: formats });
      const task = resp && resp.task;
      const next = { status: 'running', kind: 'export', pct: 0, msg: '正在启动导出…', logs: [] };
      if (task && typeof task === 'object') {
        if (task.status) next.status = task.status;
        if (task.kind) next.kind = task.kind;
        if (task.id) next.id = task.id;
        if (task.pct !== undefined) next.pct = task.pct;
        if (task.msg) next.msg = task.msg;
        if (Array.isArray(task.logs)) next.logs = task.logs;
        if (task.startedAt) next.startedAt = task.startedAt;
      }
      state.status = Object.assign({}, state.status || { counts: {} }, { task: next });
      state.historyDirty = true;
      toast('导出任务已开始。', 'success');
      go('task');
      schedulePoll();
      loadStatus();
    } catch (e) {
      toastError(e, '启动导出失败，请稍后重试。');
      setBtnBusy(btn, false);
    } finally {
      state.busy.export = false;
    }
  }

  /* ------------------------------------------------------------------ *
   * 页面：设置
   * ------------------------------------------------------------------ */

  function renderSettingsPage(host) {
    if (!state.settings) {
      host.innerHTML = `${state.settingsError ? errorBox(state.settingsError, 'retry-settings') : loadingBox('正在读取设置…')}`;
      return;
    }
    const s = state.settings;
    const defs = state.settingsDefaults && typeof state.settingsDefaults === 'object' ? state.settingsDefaults : {};
    const defaultOut = typeof defs.outputDir === 'string' && defs.outputDir ? defs.outputDir : '';
    if (!state.settingsDraft) state.settingsDraft = draftFromSettings(s);
    const d = state.settingsDraft;
    const running = isTaskRunning();
    const effectiveOut = s.outputDir ? String(s.outputDir) : (defaultOut || '（默认目录）');
    const outDirPlaceholder = defaultOut ? '留空恢复默认：' + defaultOut : '留空使用默认输出目录';
    const formats = Array.isArray(s.exportFormats) ? s.exportFormats : [];
    const formatsText = formats.length ? formats.map(formatLabel).join('、') : '（未设置）';
    host.innerHTML = `
      <div class="stack">
        ${state.settingsError ? `<div class="alert alert-warn" role="status"><span>${esc(state.settingsError)}</span><button type="button" class="btn btn-sm" data-action="retry-settings">重试</button></div>` : ''}
        <form id="settings-form" class="card form-card" autocomplete="off" novalidate>
          <h2 class="card-heading">设置</h2>
          <div class="alert alert-error" role="alert" id="settings-form-error" ${state.settingsFormError ? '' : 'hidden'}>${esc(state.settingsFormError || '')}</div>
          <div class="form-grid">
            <label class="field field-wide">
              <span class="field-label">输出目录（outputDir）</span>
              <input type="text" data-settings-field="outputDir" value="${esc(d.outputDir)}" placeholder="${esc(outDirPlaceholder)}" spellcheck="false">
              <span class="hint">导出的成品放在这里的 <code>YYYY-MM-DD_HHmm</code> 时间戳子文件夹中；留空表示恢复默认目录。</span>
            </label>
            <label class="field">
              <span class="field-label">默认相册策略</span>
              <select data-settings-field="albumMode">
                <option value="full"${selectedAttr(d.albumMode, 'full')}>全部信息 + 全部原图（默认）</option>
                <option value="cover"${selectedAttr(d.albumMode, 'cover')}>仅封面 + 信息</option>
                <option value="info"${selectedAttr(d.albumMode, 'info')}>仅信息</option>
              </select>
              <span class="hint">新建采集任务时的相册默认策略；已开始的采集不受影响。</span>
            </label>
            <label class="field">
              <span class="field-label">采集速度（slow）</span>
              <input type="number" data-settings-field="slow" value="${esc(d.slow)}" min="0.1" step="0.1" inputmode="decimal">
              <span class="hint">放大停顿时间（正数，默认 1）。值越大越慢、越平稳。</span>
            </label>
            <label class="check-row field-wide">
              <input type="checkbox" data-settings-field="autoExport"${d.autoExport ? ' checked' : ''}>
              <span class="check-main"><b>采集完成后按导出设置自动导出</b><span class="check-sub">仅对新建采集任务生效；按已保存的导出格式自动导出（默认文件夹版 ZIP）；手动导出始终可用。</span></span>
            </label>
          </div>
          <div class="btn-row">
            <button type="submit" class="btn btn-primary" data-running-disable ${running ? 'disabled' : ''}>保存设置</button>
            <button type="button" class="btn" data-action="reload-settings" data-running-disable ${running ? 'disabled' : ''}>重新读取</button>
            <button type="button" class="btn" data-action="reveal" data-which="output">打开输出文件夹</button>
            <button type="button" class="btn" data-action="reveal" data-which="runtime">打开运行数据目录</button>
          </div>
        </form>
        <section class="card info-card">
          <h2 class="card-heading">当前生效设置</h2>
          <div id="settings-effective" class="kv">
            <div class="kv-row"><span class="kv-key">输出目录</span><span class="kv-val"><code class="path">${esc(effectiveOut)}</code></span></div>
            <div class="kv-row"><span class="kv-key">输出目录来源</span><span class="kv-val">${s.outputDir ? '已自定义' : '默认'}</span></div>
            <div class="kv-row"><span class="kv-key">默认相册策略</span><span class="kv-val">${esc(albumModeLabel(s.albumMode))}（${esc(String(s.albumMode == null ? '' : s.albumMode))}）</span></div>
            <div class="kv-row"><span class="kv-key">采集速度</span><span class="kv-val">${esc(s.slow == null ? '' : s.slow)}</span></div>
            <div class="kv-row"><span class="kv-key">自动导出</span><span class="kv-val">${s.autoExport ? '开启' : '关闭'}</span></div>
            <div class="kv-row"><span class="kv-key">默认导出格式</span><span class="kv-val">${esc(formatsText)}</span></div>
          </div>
          <ul class="tip-list">
            <li>输出目录：导出成品（ZIP / 单文件 HTML / JSON）的根目录，每次导出自动新建时间戳子文件夹。</li>
            <li>默认相册策略：「全部信息 + 全部原图」会下载相册所有原图，占空间较多；「仅封面 + 信息」与「仅信息」更省空间。</li>
            <li>采集速度：放大停顿时间（正数，默认 1）；值越大越慢、越平稳。</li>
            <li>自动导出：采集完成后按已保存的导出格式（默认文件夹版 ZIP）自动导出；也可随时在「导出」页手动导出。</li>
            <li>登录态与采集数据保存在运行数据目录中，不会上传到网络。</li>
          </ul>
        </section>
      </div>`;
  }

  function updateSettingsLive() {
    const host = document.getElementById('settings-effective');
    if (!host || !state.settings) return;
    const s = state.settings;
    const defs = state.settingsDefaults && typeof state.settingsDefaults === 'object' ? state.settingsDefaults : {};
    const defaultOut = typeof defs.outputDir === 'string' && defs.outputDir ? defs.outputDir : '';
    const effectiveOut = s.outputDir ? String(s.outputDir) : (defaultOut || '（默认目录）');
    const formats = Array.isArray(s.exportFormats) ? s.exportFormats : [];
    const formatsText = formats.length ? formats.map(formatLabel).join('、') : '（未设置）';
    host.innerHTML = `
      <div class="kv-row"><span class="kv-key">输出目录</span><span class="kv-val"><code class="path">${esc(effectiveOut)}</code></span></div>
      <div class="kv-row"><span class="kv-key">输出目录来源</span><span class="kv-val">${s.outputDir ? '已自定义' : '默认'}</span></div>
      <div class="kv-row"><span class="kv-key">默认相册策略</span><span class="kv-val">${esc(albumModeLabel(s.albumMode))}（${esc(String(s.albumMode == null ? '' : s.albumMode))}）</span></div>
      <div class="kv-row"><span class="kv-key">采集速度</span><span class="kv-val">${esc(s.slow == null ? '' : s.slow)}</span></div>
      <div class="kv-row"><span class="kv-key">自动导出</span><span class="kv-val">${s.autoExport ? '开启' : '关闭'}</span></div>
      <div class="kv-row"><span class="kv-key">默认导出格式</span><span class="kv-val">${esc(formatsText)}</span></div>`;
  }

  function showSettingsFormError(message) {
    state.settingsFormError = message || '';
    const box = document.getElementById('settings-form-error');
    if (box) {
      box.textContent = message || '';
      box.hidden = !message;
    }
    if (message) toast(message, 'error');
  }

  async function doSaveSettings(btn) {
    if (state.busy.settings || isTaskRunning()) return;
    const s = state.settings;
    if (!s) {
      toast('设置尚未加载，请稍后重试。', 'error');
      return;
    }
    const d = state.settingsDraft || draftFromSettings(s);
    const patch = {};
    const savedOut = s.outputDir == null ? '' : String(s.outputDir).trim();
    const nextOut = String(d.outputDir == null ? '' : d.outputDir).trim();
    if (nextOut !== savedOut) patch.outputDir = nextOut === '' ? null : nextOut;
    const nextAlbum = ['full', 'cover', 'info'].indexOf(d.albumMode) !== -1 ? d.albumMode : 'full';
    if (nextAlbum !== s.albumMode) patch.albumMode = nextAlbum;
    const nextSlow = Number(String(d.slow == null ? '' : d.slow).trim());
    if (!Number.isFinite(nextSlow) || nextSlow <= 0) {
      showSettingsFormError('采集速度必须是正数。');
      return;
    }
    if (nextSlow !== s.slow) patch.slow = nextSlow;
    if (!!d.autoExport !== !!s.autoExport) patch.autoExport = !!d.autoExport;
    if (!Object.keys(patch).length) {
      toast('设置没有变化。', 'success');
      return;
    }
    state.busy.settings = true;
    showSettingsFormError('');
    setBtnBusy(btn, true, '正在保存…');
    try {
      const resp = await api('POST', '/api/settings', patch);
      const next = resp && resp.settings && typeof resp.settings === 'object' ? resp.settings : null;
      if (next) {
        state.settings = Object.assign({}, state.settings, next);
        state.settingsDraft = draftFromSettings(state.settings);
        /* 设置变化后重新把最新设置同步为采集页默认值（例如 autoExport=false），避免旧默认覆盖 */
        state.captureDefaultsApplied = false;
        applyCaptureDefaults();
      } else {
        state.settings = null;
        state.settingsDraft = null;
      }
      toast('设置已保存。', 'success');
      renderPage();
      if (state.settings === null) loadSettings();
      await loadStatus();
      refreshPageLive();
    } catch (e) {
      if (!e || !e.isAuth) {
        showSettingsFormError((e && e.message) || '保存设置失败，请稍后重试。');
      }
    } finally {
      state.busy.settings = false;
      if (btn && btn.isConnected) setBtnBusy(btn, false);
    }
  }

  /* ------------------------------------------------------------------ *
   * 页面：历史与日志
   * ------------------------------------------------------------------ */

  function renderHistoryPage(host) {
    if (state.historyError && !state.history) {
      host.innerHTML = `<div class="stack">${errorBox(state.historyError, 'retry-history')}</div>`;
      return;
    }
    if (!state.history) {
      host.innerHTML = `${loadingBox('正在读取导出历史与运行记录…')}`;
      return;
    }
    if (!state.historyLoading && state.historyError && state.history) {
      toast(state.historyError, 'error');
      state.historyError = null;
    }
    const folders = Array.isArray(state.history.folders) ? state.history.folders : [];
    const runs = Array.isArray(state.history.recentRuns) ? state.history.recentRuns : [];
    const folderRows = folders.map(function (folder) {
      const f = folder && typeof folder === 'object' ? folder : {};
      const name = f.name !== null && f.name !== undefined ? String(f.name) : '';
      const when = fmtTime(f.mtime) || (f.mtime ? String(f.mtime) : '');
      const files = Array.isArray(f.files) ? f.files : [];
      const filesHtml = files.length
        ? files.map(function (file) {
            const x = file && typeof file === 'object' ? file : {};
            return `<span class="file-chip"><span class="file-name">${esc(x.name || '')}</span><span class="muted small">${esc(humanSize(x.bytes))}</span></span>`;
          }).join('')
        : '<span class="muted small">（无文件）</span>';
      const fp = f.path !== null && f.path !== undefined ? String(f.path) : '';
      const copyBtn = fp ? `<button type="button" class="btn btn-sm" data-action="copy-path" data-path="${esc(fp)}">复制路径</button>` : '';
      return `<tr>
        <td><div class="folder-name">${esc(name)}</div>${fp ? `<div class="folder-path"><code class="path">${esc(fp)}</code>${copyBtn}</div>` : ''}</td>
        <td class="nowrap">${esc(when)}</td>
        <td><div class="file-chips">${filesHtml}</div></td>
      </tr>`;
    }).join('');
    const runRows = runs.map(function (run) {
      const r = run && typeof run === 'object' ? run : {};
      const when = fmtTime(r.mtime) || (r.mtime ? String(r.mtime) : '');
      return `<li class="run-item"><span class="run-name">${esc(r.name || '')}</span><span class="muted small">${esc(when)}</span></li>`;
    }).join('');
    host.innerHTML = `
      <div class="stack">
        <div class="page-actions">
          <p class="muted">每次导出都会在输出目录下新建一个时间戳子文件夹。这里最多列出最近 100 个导出文件夹与 5 条运行记录。</p>
          <button type="button" class="btn" data-action="refresh-history" ${state.historyLoading ? 'disabled' : ''}>${state.historyLoading ? '刷新中…' : '刷新'}</button>
        </div>
        <section>
          <h2 class="section-heading">导出历史</h2>
          ${folders.length ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>导出文件夹</th><th>时间</th><th>文件</th></tr></thead>
            <tbody>${folderRows}</tbody>
          </table></div>` : `<div class="card empty-state">
            <div class="empty-icon" aria-hidden="true">▤</div>
            <h2>还没有导出记录</h2>
            <p>完成一次导出后，这里会列出输出文件夹与其中的成品文件。</p>
            <div class="btn-row"><a class="btn btn-primary" href="#/export">去导出</a></div>
          </div>`}
        </section>
        <section>
          <h2 class="section-heading">最近运行记录</h2>
          ${runs.length ? `<div class="card info-card"><ul class="run-list">${runRows}</ul></div>` : `<div class="card info-card"><p class="muted">暂无运行记录。</p></div>`}
        </section>
      </div>`;
  }

  /* ------------------------------------------------------------------ *
   * 页面：帮助
   * ------------------------------------------------------------------ */

  function renderHelpPage(host) {
    host.innerHTML = `<div class="stack">
      <section class="card info-card">
        <h2 class="section-heading">快速上手 5 步</h2>
        <ol class="steps">
          <li><b>扫码登录</b>：进入「登录」页，点击「扫码登录」。程序会弹出 Chrome 窗口并打开 QQ 空间登录页，请用手机 QQ 扫码；成功后自动识别 QQ 号并保存登录态。</li>
          <li><b>选择内容</b>：进入「开始存档」页，勾选要保存的分区（说说、相册、留言板），选择采集模式。条数留空表示不限。</li>
          <li><b>设置相册策略</b>：默认「全部信息 + 全部原图」，会下载相册里的全部原图，占空间较多；可切换为「仅封面 + 信息」或「仅信息」。</li>
          <li><b>开始存档并查看进度</b>：点击「开始存档」后自动跳到「任务」页，实时显示进度与日志；运行中可点击「停止任务」，已经采集的数据会保留。</li>
          <li><b>浏览与导出</b>：在「浏览存档」中查看已保存的说说、相册、留言板；在「导出」页选择格式生成成品，完成后可在「任务」页或「历史与日志」页查看输出文件夹。</li>
        </ol>
      </section>
      <section class="card info-card">
        <h2 class="section-heading">三种导出格式</h2>
        <ul class="tip-list">
          <li><b>文件夹版 ZIP（默认）</b>：一次性完整打包。解压后打开 <code>存档/存档总览.html</code> 即可离线浏览，素材在 <code>存档/素材/</code>，数据在 <code>存档/存档数据.json</code>。</li>
          <li><b>单文件 HTML</b>：图片全部内嵌在一个 HTML 文件中，直接双击即可用浏览器打开，适合单独保存或分享。</li>
          <li><b>存档数据 JSON</b>：仅结构化数据（不含图片），便于备份或后续处理（如转成表格）。</li>
        </ul>
        <p class="muted small">每次导出都会在总输出目录下新建一个时间戳子文件夹（如 <code>2026-12-15_1430</code>），不会覆盖之前的导出。</p>
      </section>
      <section class="card info-card">
        <h2 class="section-heading">相册策略说明</h2>
        <ul class="tip-list">
          <li><b>全部信息 + 全部原图（full，默认）</b>：保存相册名称、描述、时间、封面以及每张照片的原图，信息最全，占空间较多。</li>
          <li><b>仅封面 + 信息（cover）</b>：只保存相册封面与资料，不下载相册内的照片原图。</li>
          <li><b>仅信息（info）</b>：只保存相册资料，不下载封面与照片。</li>
        </ul>
      </section>
      <section class="card info-card">
        <h2 class="section-heading">常见问题（FAQ）</h2>
        <div class="faq-list">
          <details class="faq-item"><summary>二维码在哪里？</summary><p>点击「扫码登录」后，程序会弹出 Chrome 窗口并打开 QQ 空间登录页，二维码显示在该窗口中，请用手机 QQ 扫描。如果没有看到窗口，请检查是否被其它窗口遮挡，或到「任务」页查看日志与错误信息。</p></details>
          <details class="faq-item"><summary>登录态过期怎么办？</summary><p>登录态只保存在本机运行时数据目录中。过期后到「登录」页重新点击「扫码登录」即可，程序会自动识别并保存 QQ 号，无需手动填写。</p></details>
          <details class="faq-item"><summary>导出文件在哪里？</summary><p>在输出目录中，可在仪表盘或「设置」页查看完整路径，也可以点击「打开输出文件夹」。每次导出都会新建一个时间戳子文件夹，里面是本次生成的 ZIP、单文件 HTML 或 JSON。也可在「历史与日志」页查看全部导出记录。</p></details>
          <details class="faq-item"><summary>绿色包可以移动吗？</summary><p>可以整体复制或移动到其它磁盘、其它电脑。登录态与采集数据保存在包内的「运行数据」目录中，一并带走即可继续使用。若设置了绝对路径的输出目录，移动后请到「设置」页确认输出目录仍可用。</p></details>
          <details class="faq-item"><summary>空间占用大吗？</summary><p>截图与相册原图是主要占用。默认相册策略为「全部信息 + 全部原图」，会下载全部原图；可切换为「仅封面 + 信息」或「仅信息」节省空间。导出时 ZIP 会再复制一份素材，建议预留足够磁盘空间。</p></details>
        </div>
      </section>
      <section class="card info-card">
        <h2 class="section-heading">已知限制</h2>
        <ul class="tip-list">
          <li><b>只读存档</b>：只保存可见内容，不会发布、修改或删除 QQ 空间里的任何内容。</li>
          <li><b>不是手机版观感</b>：截图来自桌面网页版 QQ 空间，与手机 QQ 的界面不同。</li>
          <li><b>相册原图抓取依赖页面结构</b>：QQ 空间页面改版后，相册原图可能抓取失败；此时仍会保留封面与相册信息。</li>
          <li><b>未提供 Docker 与定时任务</b>：每次采集都需要在本机手动触发，不提供容器化部署或定时自动采集。</li>
        </ul>
      </section>
    </div>`;
  }

  /* ------------------------------------------------------------------ *
   * 详情模态框与 Lightbox
   * ------------------------------------------------------------------ */

  function commentHtml(c) {
    const cm = c && typeof c === 'object' ? c : { text: c };
    const author = cm.author || cm.name || '匿名';
    const ct = cm.atRaw || cm.postedAtRaw || fmtTime(cm.postedAt || cm.at || cm.time) || '';
    return `<li class="comment"><div class="comment-top"><b class="comment-author">${esc(author)}</b><span class="muted small">${esc(ct || '时间未知')}</span></div><p class="comment-text">${esc(cm.text == null ? '' : cm.text)}</p></li>`;
  }

  function feedModalBody(item) {
    const parts = feedMediaParts(item);
    const comments = Array.isArray(item.comments) ? item.comments : [];
    const counts = item.counts && typeof item.counts === 'object' ? item.counts : {};
    const when = whenOf(item, 'postedAt', 'postedAtRaw');
    const raw = item.postedAtRaw && item.postedAtRaw !== when ? String(item.postedAtRaw) : '';
    const like = toCount(counts.like);
    const commentCount = comments.length || toCount(counts.comment);
    const mainHtml = parts.big
      ? `<button type="button" class="detail-media media-frame detail-shot" data-action="open-lightbox" data-lb-index="0" aria-label="查看大图">${mediaInner(parts.big, '说说详情大图')}</button>`
      : `<div class="detail-media media-frame detail-shot"><span class="media-fallback">暂无图片</span></div>`;
    const commentsHtml = comments.length
      ? `<ul class="comment-list">${comments.map(commentHtml).join('')}</ul>`
      : `<p class="muted small">暂无评论。</p>`;
    const thumbsHtml = parts.thumbs.length
      ? `<section class="detail-section"><h3 class="section-title">配图 ${parts.thumbs.length}</h3><div class="gallery-grid">${parts.thumbs.map(function (src, idx) {
          const gi = parts.gallery.indexOf(src);
          return `<button type="button" class="gallery-item media-frame" data-action="open-lightbox" data-lb-index="${gi >= 0 ? gi : 0}" aria-label="查看配图 ${idx + 1}">${mediaInner(src, '配图 ' + (idx + 1))}</button>`;
        }).join('')}</div></section>`
      : '';
    return `${mainHtml}
      <div class="meta-row detail-meta">
        <span class="meta-chip">${esc(whenOrUnknown(when))}</span>
        ${raw ? `<span class="meta-chip">${esc(raw)}</span>` : ''}
        ${item.device ? `<span class="meta-chip">${esc(item.device)}</span>` : ''}
        <span class="meta-chip">评论 ${esc(commentCount)}</span>
        <span class="meta-chip">赞 ${esc(like)}</span>
        ${item.privacy ? `<span class="meta-chip">可见范围：${esc(item.privacy)}</span>` : ''}
      </div>
      <div class="detail-text">${esc(item.text || '（无正文）')}</div>
      ${videoListHtml(item.feedVideos, '说说视频')}
      <section class="detail-section"><h3 class="section-title">评论 ${comments.length}</h3>${commentsHtml}</section>
      ${thumbsHtml}`;
  }

  function albumModalBody(item) {
    const parts = albumMediaParts(item);
    const when = fmtTime(item.createTime) || (item.createTime ? String(item.createTime) : '');
    const last = fmtTime(item.lastUpload) || (item.lastUpload ? String(item.lastUpload) : '');
    const count = item.photoCount !== undefined && Number.isFinite(Number(item.photoCount)) ? Number(item.photoCount) : parts.photos.length;
    const grid = parts.gallery.length
      ? `<div class="photo-grid">${parts.gallery.map(function (src, idx) {
          return `<button type="button" class="photo-item media-frame" data-action="open-lightbox" data-lb-index="${idx}" aria-label="查看照片 ${idx + 1}">${mediaInner(src, '相册照片 ' + (idx + 1))}</button>`;
        }).join('')}</div>`
      : `<div class="notice">这个相册没有保存照片（相册策略可能为「仅信息」，或原图抓取失败）。</div>`;
    return `<div class="meta-row detail-meta">
        <span class="meta-chip">${esc(count)} 张照片</span>
        <span class="meta-chip">${esc(whenOrUnknown(when))}</span>
        ${last ? `<span class="meta-chip">最近上传 ${esc(last)}</span>` : ''}
        ${item.privacy ? `<span class="meta-chip">可见范围 ${esc(item.privacy)}</span>` : ''}
        ${item.photoMode ? `<span class="meta-chip">保存策略 ${esc(albumModeLabel(item.photoMode))}</span>` : ''}
      </div>
      ${item.desc ? `<div class="detail-text">${esc(item.desc)}</div>` : ''}
      ${grid}
      ${videoListHtml(parts.videos, '相册视频')}`;
  }

  function boardModalBody(item) {
    const a = item.assets && typeof item.assets === 'object' ? item.assets : {};
    const shot = mediaUrl(a.card);
    const when = whenOf(item, 'postedAt', 'postedAtRaw');
    const raw = item.postedAtRaw && item.postedAtRaw !== when ? String(item.postedAtRaw) : '';
    const main = shot
      ? `<button type="button" class="detail-media media-frame detail-shot" data-action="open-lightbox" data-lb-index="0" aria-label="查看留言截图">${mediaInner(shot, '留言截图')}</button>`
      : `<div class="detail-media media-frame detail-shot"><span class="media-fallback">暂无图片</span></div>`;
    return `${main}
      <div class="meta-row detail-meta">
        <span class="meta-chip">${esc(item.author || '匿名')}</span>
        ${item.floor !== undefined && item.floor !== null && item.floor !== '' ? `<span class="meta-chip">第 ${esc(item.floor)} 楼</span>` : ''}
        ${item.authorUin ? `<span class="meta-chip">QQ ${esc(item.authorUin)}</span>` : ''}
        <span class="meta-chip">${esc(whenOrUnknown(when))}</span>
        ${raw ? `<span class="meta-chip">${esc(raw)}</span>` : ''}
      </div>
      <div class="detail-text">${esc(item.text || '（无内容）')}</div>`;
  }

  function openModal(type, item) {
    if (!item || typeof item !== 'object') return;
    state.lastFocus = document.activeElement;
    state.modal = { type: type, item: item };
    renderModal();
  }

  function renderModal() {
    const root = document.getElementById('modal-root');
    if (!root) return;
    const m = state.modal;
    if (!m || state.authFailed) {
      root.innerHTML = '';
      document.body.classList.remove('modal-open');
      return;
    }
    let title = '';
    let body = '';
    if (m.type === 'feed') {
      title = '说说详情';
      body = feedModalBody(m.item);
    } else if (m.type === 'album') {
      title = '相册详情';
      body = albumModalBody(m.item);
    } else {
      title = '留言详情';
      body = boardModalBody(m.item);
    }
    root.innerHTML = `<div class="modal-overlay" data-action="modal-backdrop" role="presentation">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head">
          <h2 id="modal-title">${esc(title)}</h2>
          <button type="button" class="icon-btn" data-action="close-modal" aria-label="关闭详情">✕</button>
        </div>
        <div class="modal-body">${body}</div>
      </div>
    </div>`;
    document.body.classList.add('modal-open');
    const btn = root.querySelector('[data-action="close-modal"]');
    if (btn && typeof btn.focus === 'function') {
      try { btn.focus({ preventScroll: true }); } catch (_) { btn.focus(); }
    }
  }

  function closeModal() {
    if (!state.modal && !state.lightbox) return;
    closeLightbox(false);
    const had = !!state.modal;
    state.modal = null;
    renderModal();
    const prev = state.lastFocus;
    state.lastFocus = null;
    if (had && prev && prev.isConnected && typeof prev.focus === 'function') {
      try { prev.focus({ preventScroll: true }); } catch (_) { /* 忽略 */ }
    }
  }

  function modalGallery() {
    const m = state.modal;
    if (!m) return [];
    if (m.type === 'feed') return feedMediaParts(m.item).gallery;
    if (m.type === 'album') return albumMediaParts(m.item).gallery;
    if (m.type === 'board') {
      const a = m.item.assets && typeof m.item.assets === 'object' ? m.item.assets : {};
      const u = mediaUrl(a.card);
      return u ? [u] : [];
    }
    return [];
  }

  function openLightbox(images, index) {
    if (!images || !images.length) return;
    let i = Number(index);
    if (!Number.isFinite(i)) i = 0;
    i = Math.max(0, Math.min(images.length - 1, Math.floor(i)));
    state.lastFocusLb = document.activeElement;
    state.lightbox = { images: images.slice(), index: i };
    renderLightbox();
  }

  function openLightboxFromModal(index) {
    const imgs = modalGallery();
    if (!imgs.length) return;
    openLightbox(imgs, index);
  }

  function renderLightbox() {
    const root = document.getElementById('lightbox-root');
    if (!root) return;
    const lb = state.lightbox;
    if (!lb || state.authFailed) {
      root.innerHTML = '';
      document.body.classList.remove('lightbox-open');
      return;
    }
    const many = lb.images.length > 1;
    const url = lb.images[lb.index] || '';
    root.innerHTML = `<div class="lightbox" data-action="lightbox-backdrop" role="dialog" aria-modal="true" aria-label="图片预览">
      <button type="button" class="icon-btn lb-close" data-action="lb-close" aria-label="关闭预览">✕</button>
      ${many ? `<button type="button" class="lb-nav lb-prev" data-action="lb-prev" aria-label="上一张">‹</button>` : ''}
      <div class="lb-stage"><div class="media-frame lb-frame">${mediaInner(url, '预览图 ' + (lb.index + 1))}</div></div>
      ${many ? `<button type="button" class="lb-nav lb-next" data-action="lb-next" aria-label="下一张">›</button>` : ''}
      ${many ? `<div class="lb-counter">${lb.index + 1} / ${lb.images.length}</div>` : ''}
    </div>`;
    document.body.classList.add('lightbox-open');
    const btn = root.querySelector('[data-action="lb-close"]');
    if (btn && typeof btn.focus === 'function') {
      try { btn.focus({ preventScroll: true }); } catch (_) { btn.focus(); }
    }
  }

  function closeLightbox(restoreFocus) {
    if (!state.lightbox) return;
    const prev = state.lastFocusLb;
    state.lightbox = null;
    state.lastFocusLb = null;
    renderLightbox();
    if (restoreFocus !== false && prev && prev.isConnected && typeof prev.focus === 'function') {
      try { prev.focus({ preventScroll: true }); } catch (_) { /* 忽略 */ }
    }
  }

  function stepLightbox(delta) {
    const lb = state.lightbox;
    if (!lb || lb.images.length < 2) return;
    lb.index = (lb.index + delta + lb.images.length) % lb.images.length;
    renderLightbox();
  }

  function trapFocus(e, scope) {
    const dlg = scope || document.querySelector('#modal-root .modal');
    if (!dlg) return;
    const nodes = Array.prototype.slice.call(dlg.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter(function (n) {
      return !n.disabled && n.getClientRects().length > 0;
    });
    if (!nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !dlg.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /* ------------------------------------------------------------------ *
   * 全局动作
   * ------------------------------------------------------------------ */

  async function doReveal(which, btn) {
    const w = which === 'runtime' ? 'runtime' : 'output';
    if (btn) btn.disabled = true;
    try {
      await api('POST', '/api/reveal', { which: w });
    } catch (e) {
      toastError(e, '打开文件夹失败，请稍后重试。');
    } finally {
      if (btn) syncBtnDisabled(btn);
    }
  }

  async function copyText(text) {
    const value = String(text == null ? '' : text);
    if (!value) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch (_) { /* 继续尝试降级复制 */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (_) {
      return false;
    }
  }

  function handleClick(e) {
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    const el = target.closest('[data-action]');
    if (!el) return;
    const action = el.getAttribute('data-action');
    switch (action) {
      case 'modal-backdrop':
        if (e.target === el) closeModal();
        return;
      case 'lightbox-backdrop':
        if (e.target === el) closeLightbox();
        return;
      case 'close-modal':
        closeModal();
        return;
      case 'lb-close':
        closeLightbox();
        return;
      case 'lb-prev':
        stepLightbox(-1);
        return;
      case 'lb-next':
        stepLightbox(1);
        return;
      case 'reload-page':
        location.reload();
        return;
      case 'retry-status':
        state.statusError = null;
        state.lastNotifiedStatusError = '';
        refreshPageLive();
        loadStatus();
        return;
      case 'retry-archive':
        state.archiveError = null;
        renderPage();
        loadArchive();
        return;
      case 'refresh-archive':
        if (!archiveInFlight) loadArchive();
        renderPage();
        return;
      case 'retry-history':
        state.historyError = null;
        renderPage();
        loadHistory();
        return;
      case 'refresh-history':
        if (!historyInFlight) loadHistory();
        renderPage();
        return;
      case 'retry-settings':
        state.settingsError = null;
        renderPage();
        loadSettings();
        return;
      case 'reload-settings':
        if (!isTaskRunning() && !settingsInFlight) {
          state.settings = null;
          state.settingsDraft = null;
          renderPage();
          loadSettings();
        }
        return;
      case 'login':
        doLogin(el);
        return;
      case 'logout':
        doLogout(el);
        return;
      case 'start-capture':
        doStartCapture(el);
        return;
      case 'retry-incomplete':
        doRetryIncomplete(el);
        return;
      case 'start-export':
        doStartExport(el);
        return;
      case 'stop-task':
        doStopTask(el);
        return;
      case 'reveal':
        doReveal(el.getAttribute('data-which'), el);
        return;
      case 'archive-tab':
        setArchiveTab(el.getAttribute('data-tab'));
        return;
      case 'open-feed': {
        const i = Number(el.getAttribute('data-index'));
        const item = state.archive && Number.isInteger(i) ? state.archive.feed[i] : null;
        openModal('feed', item);
        return;
      }
      case 'open-album': {
        const i = Number(el.getAttribute('data-index'));
        const item = state.archive && Number.isInteger(i) ? state.archive.albums[i] : null;
        openModal('album', item);
        return;
      }
      case 'open-board': {
        const i = Number(el.getAttribute('data-index'));
        const item = state.archive && Number.isInteger(i) ? state.archive.board[i] : null;
        openModal('board', item);
        return;
      }
      case 'open-lightbox': {
        const i = Number(el.getAttribute('data-lb-index'));
        openLightboxFromModal(Number.isFinite(i) ? i : 0);
        return;
      }
      case 'clear-search': {
        state.archiveQuery = '';
        const inp = document.getElementById('archive-search');
        if (inp) {
          inp.value = '';
          if (typeof inp.focus === 'function') inp.focus();
        }
        renderArchiveList();
        return;
      }
      case 'copy-path': {
        const p = el.getAttribute('data-path') || '';
        copyText(p).then(function (ok) {
          if (ok) toast('已复制路径。', 'success');
          else toast('复制失败，请手动选择路径复制。', 'error');
        });
        return;
      }
      default:
        return;
    }
  }

  function handleChange(e) {
    const t = e.target;
    if (!t || typeof t.getAttribute !== 'function') return;
    if (t.hasAttribute('data-field')) {
      syncCaptureFieldFromDom(t);
      return;
    }
    if (t.hasAttribute('data-export-format')) {
      syncExportFromDom();
      return;
    }
    if (t.hasAttribute('data-settings-field')) {
      syncSettingsField(t);
      return;
    }
  }

  function handleInput(e) {
    const t = e.target;
    if (!t || typeof t.getAttribute !== 'function') return;
    if (t.id === 'archive-search') {
      state.archiveQuery = t.value;
      scheduleArchiveFilter();
      return;
    }
    if (t.hasAttribute('data-field')) {
      const field = t.getAttribute('data-field');
      if (field === 'limit' || field === 'slow') state.captureForm[field] = t.value;
      return;
    }
    if (t.hasAttribute('data-settings-field')) {
      syncSettingsField(t);
    }
  }

  function handleKeydown(e) {
    if (state.lightbox) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeLightbox();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepLightbox(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepLightbox(1);
      } else if (e.key === 'Tab') {
        trapFocus(e, document.querySelector('#lightbox-root .lightbox'));
      }
      return;
    }
    if (state.modal) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
        return;
      }
      if (e.key === 'Tab') {
        trapFocus(e);
        return;
      }
    }
    if ((e.key === 'Enter' || e.key === ' ') && e.target && typeof e.target.matches === 'function') {
      const el = e.target;
      if (el.matches('[role="button"][data-action]') && !el.matches('button, a, input, select, textarea')) {
        e.preventDefault();
        el.click();
      }
    }
  }

  function handleSubmit(e) {
    const t = e.target;
    if (!t || t.id !== 'settings-form') return;
    e.preventDefault();
    const btn = t.querySelector('button[type="submit"]');
    doSaveSettings(btn);
  }

  function handleVisibility() {
    if (document.hidden) {
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    } else if (!state.authFailed) {
      loadStatus();
    }
  }

  function bindGlobalEvents() {
    document.addEventListener('click', handleClick);
    document.addEventListener('change', handleChange);
    document.addEventListener('input', handleInput);
    document.addEventListener('keydown', handleKeydown);
    document.addEventListener('submit', handleSubmit);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('hashchange', route);
    window.qzImgError = function (img) {
      if (!img) return;
      img.classList.add('img-broken');
      img.setAttribute('data-broken', '1');
    };
  }

  /* ------------------------------------------------------------------ *
   * 启动
   * ------------------------------------------------------------------ */

  function init() {
    bindGlobalEvents();
    if (!token) {
      state.authFailed = true;
      renderAuthScreen('missing');
      return;
    }
    renderShell();
    route();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
