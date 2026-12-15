'use strict';
const SEL = require('./sets/desktop.json');

async function waitFrame(page, kind, timeoutMs) {
  const frag = SEL.frames[kind];
  if (!frag) throw new Error(`unknown frame kind: ${kind}`);
  const deadline = Date.now() + (timeoutMs || 45000);
  while (Date.now() < deadline) {
    const f = page.frames().find((x) => x.url().includes(frag));
    if (f) return f;
    await page.waitForTimeout(300);
  }
  throw new Error(`frame not found: ${kind} (${frag})`);
}

function findFrame(page, kind) {
  const frag = SEL.frames[kind];
  return page.frames().find((x) => x.url().includes(frag)) || null;
}

module.exports = { waitFrame, findFrame, SEL };
