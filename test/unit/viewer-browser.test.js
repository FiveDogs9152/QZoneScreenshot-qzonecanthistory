'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright-core');
const { renderViewerHtml } = require('../../src/export/viewer');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lz8ZAAAAAElFTkSuQmCC';
const DATA = {
  schema: 2, title: '回归测试',
  feed: [{
    id: 'f1', feedId: 'f1', text: '第一行\n第二行', postedTime: { at: '2026-12-16T14:49:06+08:00', precision: 'second' },
    commentsState: 'complete',
    comments: [{ author: 'A', text: '评论一行\n评论二行', time: { at: '2026-12-12', precision: 'day' }, atRaw: '2026-12-12',
      replies: [{ author: 'B', text: '回复', time: { at: '2026-12-13', precision: 'day' }, atRaw: '2026-12-13' }] }],
    assets: { images: [PNG], videos: [], videoPosters: [] },
  }],
  albums: [], board: [],
};

test('viewer renders usable page: lightbox/route clicks and readable text/time/replies', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-viewer-browser-'));
  const file = path.join(dir, 'viewer.html');
  fs.writeFileSync(file, renderViewerHtml(DATA), 'utf8');
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    t.skip(`当前环境无法启动 Chrome 进行浏览器回归：${e.message.split('\n')[0]}`);
    return;
  }
  t.after(async () => { await browser.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(pathToFileURL(file).href);

  // 初始灯箱必须不可见，不能遮挡整页
  const lb = page.locator('#lightbox');
  assert.equal(await lb.isVisible(), false);
  assert.equal(await lb.evaluate((el) => getComputedStyle(el).display), 'none');

  // 正文/评论换行、日期精度、回复树
  const text = page.locator('#view .card .text').first();
  assert.equal(await text.innerText(), '第一行\n第二行');
  assert.equal(await text.evaluate((el) => getComputedStyle(el).whiteSpace), 'pre-wrap');
  await page.locator('#view .card.click .text').click();
  const modal = page.locator('#modal');
  assert.equal(await modal.isVisible(), true);
  assert.ok((await modal.innerText()).includes('2026-12-12'));
  assert.ok(!(await modal.innerText()).includes('00:00'));
  assert.ok((await modal.innerText()).includes('回复'));
  assert.equal(await page.locator('#modal .reply').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await modal.isVisible(), false);

  // 图片点击必须打开灯箱，Esc 关闭
  await page.locator('#view .card .photos img').first().click();
  assert.equal(await lb.isVisible(), true);
  assert.equal(await lb.locator('img').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await lb.isVisible(), false);
  assert.deepEqual(errors, []);
});
