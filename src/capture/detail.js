'use strict';
const crypto = require('crypto');
const { waitFrame, SEL } = require('../probe/frames');
const { parseFeedNodes, stripTags } = require('../collect/feed-parse');
const { parseTimeValue } = require('../util/time');
const { classifyFailure } = require('../core/recovery');
const { makeIssue } = require('../core/status');
const { shotLocator } = require('./shot');

const NOISE = /^(回复|undefined|取消|发表|删除|赞)$/;

/**
 * 解析详情页评论。时间统一走 parseTimeValue，拿不到就 at=null + warning，
 * 不猜、不截断；id 由 作者|正文|原文时间|序号 派生，同输入必得同 id。
 */
function parseComments(html, opts = {}) {
  const referenceNow = opts.referenceNow;
  const text = String(html || '');
  if (!text.includes('comments_item')) return [];
  const parts = text.split(/<li[^>]*class="[^"]*comments_item/i).slice(1, 201);
  const out = [];
  for (let idx = 0; idx < parts.length; idx += 1) {
    const p = parts[idx];
    const authorRaw = (/class="nickname"[^>]*>([\s\S]{0,80}?)<\/a>/i.exec(p) || [])[1];
    const textRaw = (/<\/span>\s*:\s*<span[^>]*>([\s\S]*?)<\/span>/i.exec(p)
      || /:\s*<span[^>]*>([\s\S]*?)<\/span>/i.exec(p) || [])[1];
    const atRaw = (/class="[^"]*\bc_tx3\b[^"]*"[^>]*>\s*([^<]+?)\s*</i.exec(p) || [])[1];
    const author = authorRaw ? stripTags(authorRaw) : null;
    const body = textRaw ? stripTags(textRaw) : null;
    if (!body || NOISE.test(body)) continue;
    const time = parseTimeValue(atRaw || null, { origin: 'comment', referenceNow });
    const issues = [];
    if (!time.at) {
      issues.push(makeIssue({
        stage: 'detail', kind: 'comment_time_unknown', severity: 'warning',
        message: `评论时间未解析：${atRaw || '空'}`, retryable: false,
      }));
    }
    const idBase = `${author || ''}|${body}|${atRaw || ''}|${idx}`;
    const id = `cm_${crypto.createHash('sha1').update(idBase).digest('hex').slice(0, 14)}`;
    out.push({ id, author, text: body, atRaw: atRaw || null, at: time.at, time, issues });
  }
  return out;
}

/**
 * 详情页访问校验：URL/状态/正文交给 classifyFailure 分类，避免各写一套判断。
 */
function assessDetailPage(input = {}) {
  const url = input.url == null ? '' : String(input.url);
  const status = Number(input.status) || 0;
  const kind = classifyFailure({ url, status, bodyText: input.bodyText });
  if (kind === 'login_required') return { ok: false, kind, code: 'LOGIN_REQUIRED', access: 'login_required', status };
  if (kind === 'waf_block') return { ok: false, kind, code: 'WAF_BLOCK', status };
  if (kind === 'blank_page') return { ok: false, kind, code: 'BLANK_PAGE', status };
  if (kind === 'item_unavailable') return { ok: false, kind, code: 'ITEM_UNAVAILABLE', status };
  return { ok: true };
}

async function captureDetail(context, cfg, item, file, log) {
  const page = await context.newPage();
  const uin = item.uin || cfg.uin;
  const url = `https://user.qzone.qq.com/${uin}/mood/${item.feedId}.1`;
  let wafStatus = 0;
  const onResp = (r) => { try { if ([403, 501].includes(r.status())) wafStatus = r.status(); } catch (_) {} };
  if (page.on) page.on('response', onResp);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: cfg.timing.navTimeout });
    let gate = assessDetailPage({ url: page.url ? page.url() : url, status: wafStatus });
    if (!gate.ok) return { ok: false, url, kind: gate.kind, code: gate.code, access: gate.access, status: wafStatus, error: gate.kind };
    const frame = await waitFrame(page, 'mood', cfg.timing.navTimeout);
    await frame.waitForSelector(SEL.feed.item, { timeout: 25000 });
    gate = assessDetailPage({ url: page.url ? page.url() : url, status: wafStatus });
    if (!gate.ok) return { ok: false, url, kind: gate.kind, code: gate.code, access: gate.access, status: wafStatus, error: gate.kind };
    const loc = frame.locator(SEL.feed.item).first();
    const tid = await loc.getAttribute('data-tid').catch(() => null);
    const box = await loc.boundingBox().catch(() => null);
    const bytes = await shotLocator(loc, file, log);
    const html = await frame.content();
    const referenceNow = new Date().toISOString();
    const parsed = parseFeedNodes(html, { referenceNow })[0] || null;
    const comments = parseComments(html, { feedId: item.feedId, referenceNow });
    const issues = [];
    if (!parsed) {
      issues.push(makeIssue({ stage: 'detail', kind: 'detail_parse_failed', severity: 'warning', message: '详情正文结构未解析', retryable: false }));
    }
    for (const c of comments) for (const i of c.issues) issues.push(i);
    const commentsState = issues.some((i) => i.kind === 'comment_time_unknown') ? 'partial' : 'complete';
    return {
      ok: true, url, tid, bytes,
      height: box ? Math.round(box.height) : null,
      mismatch: Boolean(tid && tid !== item.feedId),
      parsed, comments, commentsState, issues,
    };
  } catch (e) {
    let kind = classifyFailure({ error: e, url: page.url ? page.url() : url, status: wafStatus });
    if (kind === 'unknown') kind = 'selector_timeout';
    const code = {
      waf_block: 'WAF_BLOCK', login_required: 'LOGIN_REQUIRED', blank_page: 'BLANK_PAGE',
      selector_timeout: 'SELECTOR_TIMEOUT', item_unavailable: 'ITEM_UNAVAILABLE',
    }[kind] || 'DETAIL_FAILED';
    if (log) log.warn('详情失败', { feedId: item.feedId, kind, error: e.message });
    return { ok: false, url, kind, code, status: wafStatus, error: e.message };
  } finally {
    if (page.off) page.off('response', onResp);
    await page.close().catch(() => {});
  }
}

module.exports = { captureDetail, parseComments, assessDetailPage };
