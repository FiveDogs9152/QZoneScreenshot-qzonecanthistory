'use strict';
async function withRetry(fn, opts = {}) {
  const tries = opts.tries ?? 2;
  const [min, max] = opts.backoff ?? [1500, 4000];
  let lastErr;
  for (let i = 0; i <= tries; i++) {
    try { return await fn(i); } catch (e) {
      lastErr = e;
      if (i === tries) break;
      const wait = min + Math.floor(Math.random() * Math.max(1, max - min));
      if (opts.onRetry) opts.onRetry(e, i + 1, wait);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}
module.exports = { withRetry };
