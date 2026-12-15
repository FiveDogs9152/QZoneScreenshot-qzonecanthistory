'use strict';
const fs = require('fs');
const path = require('path');
const { itemSelector } = require('../probe/selectors');

function ensureDir(file) { fs.mkdirSync(path.dirname(file), { recursive: true }); }

async function shotLocator(loc, file, log) {
  ensureDir(file);
  await loc.scrollIntoViewIfNeeded({ timeout: 20000 }).catch(() => {});
  await loc.screenshot({ path: file, animations: 'disabled', timeout: 90000 });
  const bytes = fs.statSync(file).size;
  if (log) log.debug('截图', { file: path.basename(file), bytes });
  return bytes;
}

async function shotItem(frame, feedId, file, log) {
  const loc = frame.locator(itemSelector(feedId)).first();
  if ((await loc.count()) === 0) throw new Error(`item not found: ${feedId}`);
  const box = await loc.boundingBox().catch(() => null);
  const bytes = await shotLocator(loc, file, log);
  return { bytes, height: box ? Math.round(box.height) : null, width: box ? Math.round(box.width) : null };
}

/** 整页：直接截 iframe 元素（内容高度就是 iframe 高度） */
async function shotFullpage(page, file, log) {
  const loc = page.locator('#app_canvas_frame').first();
  if ((await loc.count()) === 0) throw new Error('app_canvas_frame not found');
  const bytes = await shotLocator(loc, file, log);
  const box = await loc.boundingBox().catch(() => null);
  return { bytes, height: box ? Math.round(box.height) : null };
}

module.exports = { shotItem, shotFullpage, shotLocator, ensureDir };
