'use strict';

const rand = (a, b) => a + Math.random() * (b - a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pause(range, mult = 1) {
  const [a, b] = range;
  await sleep(rand(a, b) * mult);
}

async function jitter(page, cfg) {
  try {
    const vp = page.viewportSize() || { width: 1440, height: 900 };
    await page.mouse.move(rand(100, vp.width - 100), rand(100, vp.height - 100), { steps: 8 });
  } catch (_) { /* 窗口失焦时忽略 */ }
}

module.exports = { rand, sleep, pause, jitter };
