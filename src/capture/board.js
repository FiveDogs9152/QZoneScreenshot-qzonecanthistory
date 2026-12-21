'use strict';
const fs = require('fs');
const path = require('path');
const { waitFrame } = require('../probe/frames');
const { parseBoard } = require('../collect/board');
const { pause } = require('../collect/humanize');
const { ensureDir } = require('./shot');
const paths = require('../store/paths');
const { nowIso } = require('../util/time');
const { makeIssue } = require('../core/status');
const { classifyFailure, CancelledError } = require('../core/recovery');

/** 点留言板分页器的「下一页」，等 .current 变化 */
async function boardNext(frame, cfg) {
  const before = await frame.evaluate(() => {
    const c = document.querySelector('.mod_pagenav .current span');
    return c ? c.textContent.trim() : null;
  }).catch(() => null);
  const clicked = await frame.evaluate(() => {
    const n = document.querySelector('[id^="pager_next_"]') ||
      Array.from(document.querySelectorAll('.mod_pagenav a, .mod_pagenav span'))
        .find((e) => /下一页/.test(e.textContent || ''));
    if (!n) return false;
    n.click();
    return true;
  }).catch(() => false);
  if (!clicked) return false;
  const page = frame.page();
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(500);
    const cur = await frame.evaluate(() => {
      const c = document.querySelector('.mod_pagenav .current span');
      return c ? c.textContent.trim() : null;
    }).catch(() => null);
    if (cur && cur !== before) { await pause(cfg.timing.scrollRoundPause, cfg.slow); return true; }
  }
  return false;
}

async function shotMessage(frame, commentId, file) {
  const cell = frame.locator(`#commentContentDiv_${commentId}`);
  const box = cell.locator('xpath=ancestor::div[contains(@class,"gb_comment")][1]');
  const target = (await box.count()) ? box.first() : cell.first();
  await target.scrollIntoViewIfNeeded();
  ensureDir(file);
  await target.screenshot({ path: file, timeout: 20000 });
  return fs.statSync(file).size;
}

/**
 * 留言板：每条留言一张 card.png + meta.json。
 * 截图必须在当前页还显示时做完——翻页后旧节点会被替换。
 */
async function captureBoard(context, page, cfg, out, log, opts = {}) {
  const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : null;
  const stopNow = () => Boolean(shouldStop && shouldStop());

  const url = cfg.urls.board.replace('{uin}', cfg.uin);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: cfg.timing.navTimeout });
  const frame = await waitFrame(page, 'msgboard', cfg.timing.navTimeout);
  await pause(cfg.timing.scrollRoundPause, cfg.slow);

  const seen = new Set();
  const results = [];
  const maxPages = Number(process.env.QZ_MAX_PAGES) || 50;

  for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
    if (stopNow()) break;
    const msgs = parseBoard(await frame.content(), { referenceNow: nowIso() });
    let fresh = 0;
    for (const m of msgs) {
      if (stopNow()) break;
      if (seen.has(m.commentId)) continue;
      seen.add(m.commentId);
      fresh++;
      const iso = m.at || nowIso();
      const dir = paths.boardDir(out, iso, `m${m.commentId}`);
      const card = path.join(dir, 'card.png');
      let bytes = 0;
      const issues = [...(m.issues || [])];
      let complete = true;
      try {
        const shot = () => shotMessage(frame, m.commentId, card);
        const r = opts.policy
          ? await opts.policy.execute(shot, { stage: 'board', section: 'board', itemId: m.commentId, kind: 'selector_timeout' })
          : { ok: true, value: await shot() };
        if (r.ok) {
          bytes = Number(r.value) || (fs.existsSync(card) ? fs.statSync(card).size : 0);
        } else {
          complete = false;
          if (r.issue) issues.push(r.issue);
        }
      } catch (e) {
        if (e instanceof CancelledError || e.code === 'cancelled') throw e;
        complete = false;
        issues.push(makeIssue({
          stage: 'board', kind: classifyFailure({ error: e }), severity: 'blocking',
          message: `留言截图失败：${e.message}`, attempts: 1, retryable: true,
        }));
        log.warn('留言截图失败', { commentId: m.commentId, error: e.message });
      }
      const meta = {
        schemaVersion: 2,
        section: 'board', commentId: m.commentId, uin: cfg.uin,
        author: m.author, authorUin: m.authorUin, floor: m.floor,
        postedAt: m.at, postedAtRaw: m.atRaw, postedTime: m.time, text: m.text,
        capturedAt: nowIso(),
        completeness: complete ? 'complete' : 'partial',
        status: complete ? 'complete' : 'partial',
        issues,
        artifacts: { card: bytes ? 'card.png' : null, meta: 'meta.json' },
        files: bytes ? [{ rel: 'card.png', kind: 'image' }] : [],
      };
      const metaFile = path.join(dir, 'meta.json');
      ensureDir(metaFile);
      fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2), 'utf8');
      results.push({
        commentId: m.commentId, dir, bytes, author: m.author, text: m.text,
        postedAt: m.at, completeness: meta.completeness, issues,
      });
      if (!complete && typeof opts.onIssue === 'function') {
        for (const i of issues) opts.onIssue(i);
      }
      log.info('留言已存档', { commentId: m.commentId, author: m.author, bytes });
    }
    if (stopNow()) break;
    log.info('留言板页完成', { page: pageNo, fresh, collected: results.length });
    if (!fresh) break;
    if (!(await boardNext(frame, cfg))) break;
  }
  Object.defineProperty(results, 'meta', {
    value: {
      completeness: results.every((r) => r.completeness === 'complete') ? 'complete' : 'partial',
      issues: results.flatMap((r) => r.issues || []),
    },
    enumerable: false,
  });
  return results;
}

module.exports = { captureBoard };
