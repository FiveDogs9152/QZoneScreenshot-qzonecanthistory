'use strict';
const { rand, pause, jitter } = require('./humanize');

/** 在 frame 内滚到底：高度连续 3 轮不变即停 */
async function scrollToEnd(frame, cfg, log) {
  const t = cfg.timing;
  const mult = cfg.slow || 1;
  let last = -1;
  let stable = 0;
  let rounds = 0;
  const maxRounds = 400;

  while (rounds < maxRounds) {
    rounds++;
    const h = await frame.evaluate(() => document.body.scrollHeight).catch(() => last);
    if (h === last) {
      stable++;
      if (stable >= 3) break;
    } else {
      stable = 0;
    }
    last = h;

    const steps = Math.round(rand(t.scrollStepsPerRound[0], t.scrollStepsPerRound[1]));
    for (let i = 0; i < steps; i++) {
      const dy = await frame.evaluate((ratio) => window.innerHeight * ratio, rand(t.scrollStepRatio[0], t.scrollStepRatio[1]));
      await frame.evaluate((d) => window.scrollBy(0, d), dy).catch(() => {});
      await pause(t.scrollStepPause, mult);
    }
    await pause(t.scrollRoundPause, mult);
    if (rounds % t.mouseMoveEvery === 0 && frame.page) await jitter(frame.page(), cfg);
    if (log && rounds % 5 === 0) log.debug('滚动中', { rounds, height: last });
  }

  return { rounds, finalHeight: last };
}

module.exports = { scrollToEnd };
