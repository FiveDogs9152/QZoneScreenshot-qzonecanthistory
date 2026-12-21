'use strict';
// 只读 QZone 说说接口封装：仅 GET 查询，不发送任何写请求，不打印 cookie。
const https = require('https');
const fs = require('fs');
const path = require('path');

const API_BASE = 'https://h5.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const COOKIE_NAMES = new Set(['p_skey', 'p_uin', 'uin', 'skey', 'supertoken', '_qpsvr_localtk', 'pt2gguin', 'RK', 'superkey', 'media_p_skey', 'pt4_token', 'tgw_l7_route']);

class ApiError extends Error {
  constructor(message, code, extra = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    Object.assign(this, extra);
  }
}

function gTk(pSkey) {
  const s = String(pSkey || '');
  let h = 5381;
  for (let i = 0; i < s.length; i += 1) h += ((h << 5) + s.charCodeAt(i)) >>> 0;
  return h & 0x7fffffff;
}

function parseJsonp(text) {
  const s = String(text || '').trim();
  if (!s) throw new ApiError('empty response', 'API_BAD_RESPONSE');
  if (s[0] === '{' || s[0] === '[') {
    try { return JSON.parse(s); } catch (_) { /* fallthrough to jsonp */ }
  }
  const a = s.indexOf('(');
  const b = s.lastIndexOf(')');
  if (a < 0 || b <= a) throw new ApiError('invalid jsonp', 'API_BAD_RESPONSE');
  try { return JSON.parse(s.slice(a + 1, b)); } catch (e) { throw new ApiError(`invalid jsonp: ${e.message}`, 'API_BAD_RESPONSE'); }
}

function cookieMap(input) {
  if (!input) return {};
  if (Array.isArray(input)) {
    const out = {};
    for (const c of input) if (c && c.name) out[c.name] = c.value;
    return out;
  }
  return { ...input };
}

function cookiesFromRuntime(runtimeDir) {
  try {
    const file = path.join(runtimeDir, 'cookies.json');
    if (!fs.existsSync(file)) return {};
    return cookieMap(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (_) { return {}; }
}

function cookieHeader(cookies) {
  const map = cookieMap(cookies);
  // 优先发送会话相关 cookie，避免请求头过大被截断。
  return Object.entries(map).filter(([k]) => COOKIE_NAMES.has(k) || /^__Q_w_s|^zzpanel/.test(k))
    .map(([k, v]) => `${k}=${v}`).join('; ');
}

function defaultTransport(url, opts = {}) {
  return new Promise((resolve, reject) => {
    try {
      const u = new URL(url);
      const req = https.request({
        hostname: u.hostname, path: u.pathname + u.search, method: 'GET',
        headers: {
          'User-Agent': opts.userAgent || DEFAULT_UA,
          Referer: 'https://user.qzone.qq.com/',
          Cookie: opts.cookieHeader || '',
          Accept: '*/*',
        },
        timeout: opts.timeoutMs || 20000,
      }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode !== 200) {
            const e = new ApiError(`http ${res.statusCode}`, 'NETWORK', { statusCode: res.statusCode });
            reject(e); return;
          }
          resolve({ status: res.statusCode, text: body });
        });
      });
      req.on('timeout', () => { req.destroy(Object.assign(new ApiError('request timeout', 'NETWORK'), { timeout: true })); });
      req.on('error', (e) => { reject(e.code && e.code !== 'API_BAD_RESPONSE' ? Object.assign(new ApiError(e.message, 'NETWORK'), { cause: e.code }) : e); });
      req.end();
    } catch (e) { reject(Object.assign(new ApiError(e.message, 'NETWORK'), { cause: e })); }
  });
}

function makeQuery(params) {
  const parts = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.join('&');
}

async function requestJsonp(url, params, opts = {}) {
  const cookies = cookieMap(opts.cookies);
  const gtk = gTk(cookies.p_skey || cookies.skey || '');
  const callback = opts.callback || '_preloadCallback';
  const q = makeQuery({ ...params, g_tk: gtk, format: opts.format || 'jsonp', callback });
  const full = `${url}?${q}`;
  const transport = opts.transport || defaultTransport;
  let res;
  try {
    res = await transport(full, { cookieHeader: cookieHeader(cookies), timeoutMs: opts.timeoutMs, userAgent: opts.userAgent });
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(e.message || 'network error', 'NETWORK', { cause: e.code || e.cause });
  }
  const text = typeof res === 'string' ? res : (res && typeof res.text === 'string' ? res.text : '');
  let data;
  try { data = opts.format === 'json' ? JSON.parse(text) : parseJsonp(text); } catch (e) { throw new ApiError(e.message, 'API_BAD_RESPONSE'); }
  if (!data || typeof data !== 'object') throw new ApiError('unexpected response', 'API_BAD_RESPONSE');
  if (Number(data.code) !== 0) {
    const apiCode = Number(data.code);
    const message = data.message || data.msg || data.msgonly || `api code ${apiCode}`;
    const authLikely = apiCode === -10000 || apiCode === -3000 || apiCode === -10001 || /登录|login/i.test(String(message));
    throw new ApiError(String(message), 'API_ERROR', { apiCode, authLikely });
  }
  return data;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, Math.max(0, ms))); }
function checkStop(shouldStop) { if (typeof shouldStop === 'function' && shouldStop()) throw new ApiError('cancelled', 'CANCELLED'); }

async function fetchFeedIndex(uin, opts = {}) {
  const cookies = cookieMap(opts.cookies);
  const transport = opts.transport || defaultTransport;
  const url = `${opts.base || API_BASE}emotion_cgi_msglist_v6`;
  const pageSize = 20;
  const seen = new Set();
  const items = [];
  let total = null;
  let pages = 0;
  let pos = 0;
  for (let page = 0; page < 200; page += 1) {
    checkStop(opts.shouldStop);
    const data = await requestJsonp(url, {
      uin: String(uin), ftype: 0, sort: 0, pos, num: pageSize,
      replynum: 100, code_version: 1, need_private_comment: 1,
    }, { cookies, transport, timeoutMs: opts.timeoutMs, userAgent: opts.userAgent });
    pages += 1;
    const list = Array.isArray(data.msglist) ? data.msglist : [];
    if (total == null) total = Number(data.total ?? data.msgTotal ?? list.length) || 0;
    let added = 0;
    for (const m of list) {
      const tid = m && m.tid != null ? String(m.tid) : '';
      if (!tid || seen.has(tid)) continue;
      seen.add(tid); items.push(m); added += 1;
    }
    if (typeof opts.onPage === 'function') opts.onPage({ page: page + 1, collected: items.length, total, added });
    if (items.length >= total || list.length === 0) break;
    if (added === 0 && page > 0) {
      // 接口重复返回同一页时不空转；交由上层标记 declaredGap。
      break;
    }
    pos += list.length;
    if (opts.delayMs !== 0) await sleep(opts.delayMs ?? 350);
  }
  if (total == null) total = items.length;
  return { items, total, pages, complete: items.length >= total };
}

async function fetchFeedDetail(uin, tid, opts = {}) {
  const cookies = cookieMap(opts.cookies);
  const transport = opts.transport || defaultTransport;
  const url = `${opts.base || API_BASE}emotion_cgi_msgdetail_v6`;
  const first = await requestJsonp(url, {
    uin: String(uin), tid: String(tid), t1_source: 1, num: 20, pos: 0, not_trunc_con: 1,
  }, { cookies, transport, timeoutMs: opts.timeoutMs, userAgent: opts.userAgent });
  const list = Array.isArray(first.commentlist) ? first.commentlist.slice() : [];
  const declared = Number(first.cmtnum);
  const seen = new Set(list.map((c) => `${c && c.uin}|${c && c.create_time}|${c && c.content}`));
  for (let page = 0; page < 15 && Number.isFinite(declared) && declared > list.length; page += 1) {
    checkStop(opts.shouldStop);
    const next = await requestJsonp(url, {
      uin: String(uin), tid: String(tid), t1_source: 1, num: 20, pos: list.length, not_trunc_con: 1,
    }, { cookies, transport, timeoutMs: opts.timeoutMs, userAgent: opts.userAgent });
    const more = Array.isArray(next.commentlist) ? next.commentlist : [];
    let added = 0;
    for (const c of more) {
      const k = `${c && c.uin}|${c && c.create_time}|${c && c.content}`;
      if (!seen.has(k)) { seen.add(k); list.push(c); added += 1; }
    }
    if (!added) break;
  }
  first.commentlist = list;
  return first;
}

async function verifySession(opts = {}) {
  const runtimeDir = opts.runtimeDir;
  const cookies = opts.cookies ? cookieMap(opts.cookies) : (runtimeDir ? cookiesFromRuntime(runtimeDir) : {});
  const uin = String(opts.uin || cookies.p_uin || cookies.uin || '').replace(/^o/i, '');
  if (!uin || !Object.keys(cookies).length || !cookies.p_skey) {
    return { valid: false, reason: 'missing_session' };
  }
  const transport = opts.transport || defaultTransport;
  try {
    const data = await requestJsonp(`${opts.base || API_BASE}emotion_cgi_msglist_v6`, {
      uin: String(uin), ftype: 0, sort: 0, pos: 0, num: 1, replynum: 0, code_version: 1,
    }, { cookies, transport, timeoutMs: opts.timeoutMs || 5000, userAgent: opts.userAgent });
    if (Number(data.total) === 0 && opts.expectUin && String(opts.expectUin) !== String(uin)) {
      // 账号不匹配只在显式要求时判定；正常以接口成功为准。
    }
    return { valid: true, uin: String(uin) };
  } catch (e) {
    if (e && e.code === 'NETWORK') return { valid: null, reason: 'network', error: e.message };
    if (e && e.code === 'API_ERROR' && e.authLikely) return { valid: false, reason: 'invalid_session', apiCode: e.apiCode };
    // 参数/响应异常或上游临时故障不能证明登录失效；只有明确的登录错误才标记 expired。
    if (e && (e.code === 'API_ERROR' || e.code === 'API_BAD_RESPONSE')) {
      return { valid: null, reason: 'upstream_error', apiCode: e.apiCode || null, error: e.message };
    }
    return { valid: null, reason: 'network', error: e && e.message };
  }
}

module.exports = {
  API_BASE, ApiError, gTk, parseJsonp, cookieMap, cookiesFromRuntime, cookieHeader,
  defaultTransport, requestJsonp, fetchFeedIndex, fetchFeedDetail, verifySession,
};
