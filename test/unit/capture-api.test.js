'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runStub } = require('../fixtures/capture-stub-child');

test('runCapture 用只读 API 索引/详情补全秒级时间、换行和嵌套回复', async () => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-capture-api-'));
  try {
    const result = await runStub(runtimeDir);
    assert.equal(result.stats.feed, 1);
    assert.equal(result.report.sections.feed.completeness, 'complete');
    const metas = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name === 'meta.json') metas.push(p);
      }
    };
    walk(path.join(runtimeDir, 'out'));
    assert.equal(metas.length, 1);
    const meta = JSON.parse(fs.readFileSync(metas[0], 'utf8'));
    assert.equal(meta.text, '第一行\n第二行 & 尾');
    assert.equal(meta.postedTime.precision, 'second');
    assert.equal(meta.postedAt, '2026-12-16T14:49:06+08:00');
    assert.equal(meta.comments.length, 2);
    assert.equal(meta.comments[0].text, '评论一行\n评论二行');
    assert.equal(meta.comments[0].time.precision, 'second');
    assert.equal(meta.comments[0].replies[0].text, '回复一行\n回复二行');
    assert.equal(meta.comments[0].replies[0].time.precision, 'second');
    assert.equal(meta.commentsState, 'complete');
    const dir = path.dirname(metas[0]);
    assert.ok(fs.existsSync(path.join(dir, 'card.png')));
    assert.ok(fs.existsSync(path.join(dir, 'detail.png')));
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
