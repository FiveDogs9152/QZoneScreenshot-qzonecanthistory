'use strict';
const { waitFrame, SEL } = require('../probe/frames');
const { parseFeedNodes, stripTags } = require('../collect/feed-parse');
const { parseAnyDateTime } = require('../util/time');
const { shotLocator } = require('./shot');

const NOISE = /^(回复|undefined|取消|发表|删除|赞)$/;

function parseComments(html) {
  if (!html.includes('comments_item')) return [];
  const parts = html.split(/<li[^>]*class="[^"]*comments_item/i).slice(1, 201);
  const out = [];
  for (const p of parts) {
    const authorRaw = (/class="nickname"[^>]*>([\s\S]{0,80}?)<\/a>/i.exec(p) || [])[1];
    const textRaw = (/<\/span>\s*:\s*<span[^>]*>([\s\S]*?)<\/span>/i.exec(p)
      || /:\s*<span[^>]*>([\s\S]*?)<\/span>/i.exec(p) || [])[1];
    const atRaw = (/class="[^"]*\bc_tx3\b[^"]*"[^>]*>\s*(\d{4}-\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2})?)\s*</i.exec(p) || [])[1];
    const author = authorRaw ? stripTags(authorRaw) : null;
    const text = textRaw ? stripTags(textRaw) : null;
    if (!text || NOISE.test(text)) continue;
    out.push({ author, text, atRaw: atRaw || null, at: parseAnyDateTime(atRaw) });
  }
  return out;
}

async function captureDetail(context, cfg, item, file, log) {
  const page = await context.newPage();
  const uin = item.uin || cfg.uin;
  const url = `https://user.qzone.qq.com/${uin}/mood/${item.feedId}.1`;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: cfg.timing.navTimeout });
    const frame = await waitFrame(page, 'mood', cfg.timing.navTimeout);
    await frame.waitForSelector(SEL.feed.item, { timeout: 25000 });
    const loc = frame.locator(SEL.feed.item).first();
    const tid = await loc.getAttribute('data-tid').catch(() => null);
    const box = await loc.boundingBox().catch(() => null);
    const bytes = await shotLocator(loc, file, log);
    const html = await frame.content();
    const parsed = parseFeedNodes(html)[0] || null;
    const comments = parseComments(html);
    return {
      ok: true, url, tid, bytes,
      height: box ? Math.round(box.height) : null,
      mismatch: Boolean(tid && tid !== item.feedId),
      parsed, comments,
    };
  } catch (e) {
    if (log) log.warn('详情失败', { feedId: item.feedId, error: e.message });
    return { ok: false, url, error: e.message };
  } finally {
    await page.close().catch(() => {});
  }
}

module.exports = { captureDetail, parseComments };
