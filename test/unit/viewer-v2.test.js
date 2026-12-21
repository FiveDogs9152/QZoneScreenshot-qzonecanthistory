'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { renderViewerHtml } = require('../../src/export/viewer');

test('viewer embeds data as JSON text block and escapes script-breaking chars', () => {
  const data = {
    schema: 2,
    title: 'T</script><script>alert(1)</script>',
    feed: [{
      id: '1', feedId: '1', text: '<img src=x onerror=alert(1)>',
      completeness: 'partial',
      issues: [{ kind: 'detail_failed', severity: 'blocking', message: 'x' }],
      assets: { images: ['javascript:alert(1)'] },
    }],
    albums: [], board: [],
  };
  const html = renderViewerHtml(data);
  assert.ok(html.includes('<script type="application/json" id="qz-data">'));
  assert.ok(!html.includes('window.__QZ_DATA__'));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('textContent'));
  assert.ok(html.includes('application/json'));
  assert.ok(html.includes('stream') && html.includes('compact'));
  assert.ok(html.includes('视频'));
});

test('viewer includes time fallback and video support markers', () => {
  const html = renderViewerHtml({
    schema: 2, feed: [],
    albums: [{ albumId: 'a', name: 'A', assets: { photos: [], videos: [{ file: '素材/A/视频/v.mp4', poster: '素材/A/视频封面/p.jpg' }] } }],
    board: [],
  });
  assert.ok(html.includes('时间未知'));
  assert.ok(html.includes("createElement('video')"));
  assert.ok(html.includes('未完整'));
});

test('viewer keeps [hidden] elements hidden even when they declare display:flex', () => {
  const html = renderViewerHtml({ schema: 2, feed: [], albums: [], board: [] });
  assert.ok(html.includes('[hidden]{display:none!important}'), '[hidden] 规则必须能压过 .lightbox 的 display:flex');
  assert.ok(html.includes('class="lightbox" id="lightbox" hidden'));
});

test('viewer never uses innerHTML and only whitelisted media schemes', () => {
  const html = renderViewerHtml({ schema: 2, feed: [], albums: [], board: [] });
  assert.ok(!/\.innerHTML\s*=/.test(html), '禁止 innerHTML 赋值');
  assert.ok(!html.includes('insertAdjacentHTML'));
  assert.ok(!/\.outerHTML\s*=/.test(html));
  assert.ok(html.includes("v.indexOf('素材/') === 0"));
  assert.ok(html.includes("v.indexOf('data:image/') === 0"));
  assert.ok(html.includes("v.indexOf('/api/media?') === 0"));
  assert.ok(html.includes("u.protocol !== 'http:'"));
});

test('embedded JSON parses and runtime script is syntactically valid', () => {
  // 模板字符串拼 HTML 最容易出的错是转义：数据里带 </script>、反引号或 ${}
  // 时，产物看起来"有内容"但浏览器里整页白屏。这里真解析一遍。
  const data = {
    schema: 2,
    title: '`${alert(1)}`</script>',
    feed: [{
      id: '1', feedId: '1', text: '正文带 ` 反引号 和 ${x} 和 </script>',
      postedTime: { at: '2026-11-03T06:09:00+08:00', precision: 'minute' },
      assets: { images: ['素材/a.jpg'], videoPosters: [] },
    }],
    albums: [{ albumId: 'a', name: 'A`${1}', assets: { photos: [], videos: [] } }],
    board: [{ commentId: '9', text: '</script><script>' }],
  };
  const html = renderViewerHtml(data);

  const jsonMatch = html.match(/<script type="application\/json" id="qz-data">([\s\S]*?)<\/script>/);
  assert.ok(jsonMatch, '必须能找到数据块');
  const parsed = JSON.parse(jsonMatch[1]);
  assert.equal(parsed.feed[0].text, data.feed[0].text);

  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1, '只应有一个运行脚本');
  assert.doesNotThrow(() => new vm.Script(scripts[0]), '运行脚本必须能编译');
});
