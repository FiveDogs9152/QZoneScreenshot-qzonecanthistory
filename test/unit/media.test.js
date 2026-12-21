'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { CancelledError } = require('../../src/core/recovery');
const {
  downloadMedia, sniffMedia, parseContentRange, isProgressiveVideo, findFtyp,
  DEFAULT_IMAGE_TIMEOUT_MS, DEFAULT_VIDEO_TIMEOUT_MS,
} = require('../../src/core/media');

// 合成容器魔数：只验证"容器结构 + 字节完整性"，不把假字节当作可播放证明（规格 §11.3）。
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
const MP4 = Buffer.concat([Buffer.from('00000018667479706d70343200000000', 'hex'), Buffer.alloc(64)]);
const WEBM = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(40)]);
const JPEG = Buffer.concat([Buffer.from('ffd8ffe000104a464946', 'hex'), Buffer.alloc(40)]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(40)]);
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBP', 'latin1'), Buffer.alloc(40)]);
const HEIC = Buffer.concat([Buffer.from('00000018', 'hex'), Buffer.from('ftypheic', 'latin1'), Buffer.alloc(40)]);

// 测试目录统一登记，跑完统一删；否则每次跑测试都在 os.tmpdir() 里堆一堆目录。
const createdDirs = [];
const tmpDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qz-media-'));
  createdDirs.push(dir);
  return dir;
};
test.after(() => {
  for (const dir of createdDirs) fs.rmSync(dir, { recursive: true, force: true });
});
const partsIn = (dir) => fs.readdirSync(dir).filter((n) => n.includes('.part-'));

// 失败路径的硬断言：目标文件不存在，且同目录没有任何 .part-* 残留（规格 §5.2 第 4 条）。
function assertNoResidue(dir, name) {
  assert.equal(fs.existsSync(path.join(dir, name)), false, `${name} 不应存在`);
  assert.deepEqual(partsIn(dir), [], '不应残留 .part 临时文件');
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(base);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// 伪造 fetch：用于真实 http server 无法构造的场景（非法 content-length 会被 undici
// 在协议层直接拒绝；reader 缺失需要 body=null）。
function mockFetch({ status = 200, headers = {}, bytes = null, body = null } = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [String(k).toLowerCase(), String(v)]));
  return async () => ({
    status,
    headers: { get: (name) => (map.has(String(name).toLowerCase()) ? map.get(String(name).toLowerCase()) : null) },
    body,
    async arrayBuffer() { return bytes; },
  });
}

// ---------------------------------------------------------------------------
// isProgressiveVideo
// ---------------------------------------------------------------------------

test('isProgressiveVideo: 只放行 mp4/webm/quicktime，并剥离 MIME 参数', () => {
  assert.equal(isProgressiveVideo('video/mp4'), true);
  assert.equal(isProgressiveVideo('video/webm'), true);
  assert.equal(isProgressiveVideo('video/quicktime'), true);
  assert.equal(isProgressiveVideo('video/mp4; codecs="avc1.42E01E"'), true);
  assert.equal(isProgressiveVideo('VIDEO/WEBM'), true);
  assert.equal(isProgressiveVideo('video/x-matroska'), false);
  assert.equal(isProgressiveVideo('application/vnd.apple.mpegurl'), false);
  assert.equal(isProgressiveVideo('text/html'), false);
  assert.equal(isProgressiveVideo(''), false);
  assert.equal(isProgressiveVideo(null), false);
  assert.equal(isProgressiveVideo(undefined), false);
});

// ---------------------------------------------------------------------------
// sniffMedia
// ---------------------------------------------------------------------------

test('sniffMedia: 七种真实容器魔数', () => {
  assert.equal(sniffMedia(JPEG, 'image'), 'jpg');
  assert.equal(sniffMedia(PNG, 'image'), 'png');
  assert.equal(sniffMedia(GIF, 'image'), 'gif');
  assert.equal(sniffMedia(WEBP, 'image'), 'webp');
  assert.equal(sniffMedia(HEIC, 'image'), 'heic');
  assert.equal(sniffMedia(MP4, 'video'), 'mp4');
  assert.equal(sniffMedia(WEBM, 'video'), 'webm');
});

test('sniffMedia: HTML / 空 buffer / 过短 buffer 一律 null', () => {
  assert.equal(sniffMedia(Buffer.from('<html>waf</html>'), 'image'), null);
  assert.equal(sniffMedia(Buffer.from('<html>waf</html>'), 'video'), null);
  assert.equal(sniffMedia(Buffer.alloc(0), 'image'), null);
  assert.equal(sniffMedia(null, 'image'), null);
  assert.equal(sniffMedia(undefined, 'video'), null);
  // 长度 < 4：不能靠越界读取把随机字节判成容器
  assert.equal(sniffMedia(Buffer.from([0xff]), 'image'), null);
  assert.equal(sniffMedia(Buffer.from('GIF', 'latin1'), 'image'), null);
  assert.equal(sniffMedia(Buffer.from('ftp', 'latin1'), 'video'), null);
});

test('sniffMedia: 图片分支不把 HEIC 误判成 MP4，视频分支不把 GIF 判成视频', () => {
  assert.equal(sniffMedia(HEIC, 'image'), 'heic');
  assert.equal(sniffMedia(GIF, 'video'), null);
  // kind 不是 'video' 一律走图片分支（调用方必须传明确 kind）
  assert.equal(sniffMedia(MP4, 'image'), null);
});

// ---------------------------------------------------------------------------
// parseContentRange
// ---------------------------------------------------------------------------

test('parseContentRange: 正常、* 总长、非法、bytes */100、空串', () => {
  assert.deepEqual(parseContentRange('bytes 0-99/100'), { start: 0, end: 99, total: 100 });
  assert.deepEqual(parseContentRange('bytes 10-99/100'), { start: 10, end: 99, total: 100 });
  assert.deepEqual(parseContentRange('bytes 0-99/*'), { start: 0, end: 99, total: null });
  assert.deepEqual(parseContentRange('  Bytes 0-0/1  '), { start: 0, end: 0, total: 1 });
  assert.equal(parseContentRange('bytes */100'), null);
  assert.equal(parseContentRange('bytes 0-99'), null);
  assert.equal(parseContentRange('items 0-99/100'), null);
  assert.equal(parseContentRange(''), null);
  assert.equal(parseContentRange(null), null);
  assert.equal(parseContentRange(undefined), null);
});

// ---------------------------------------------------------------------------
// 成功路径
// ---------------------------------------------------------------------------

test('downloadMedia: 200 流式落盘 + 原子 rename，无 .part 残留', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG.length });
    res.end(PNG);
  }, async (base) => {
    const out = path.join(dir, 'photo.png');
    const r = await downloadMedia({ url: `${base}/p`, refPath: '相册/a/照片/1.png', targetPath: out, kind: 'image' });
    assert.equal(r.ok, true);
    assert.equal(r.bytes, PNG.length);
    assert.equal(r.format, 'png');
    assert.equal(r.mime, 'image/png');
    assert.equal(r.status, 200);
    assert.equal(fs.readFileSync(out).equals(PNG), true);
    assert.deepEqual(partsIn(dir), []);
  });
});

test('downloadMedia: 目录不存在时自动创建', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': MP4.length });
    res.end(MP4);
  }, async (base) => {
    const out = path.join(dir, '相册', 'videos', '001.mp4');
    const r = await downloadMedia({ url: `${base}/v`, targetPath: out, kind: 'video' });
    assert.equal(r.ok, true);
    assert.equal(r.format, 'mp4');
    assert.equal(fs.existsSync(out), true);
  });
});

// ---------------------------------------------------------------------------
// 失败路径：不留半文件
// ---------------------------------------------------------------------------

test('downloadMedia: 截断响应 → download_invalid，且不留半文件', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    // 声明 9999 字节只发 33 字节然后断连：undici 在 reader.read() 抛 TypeError('terminated')。
    // 必须主动 destroy，否则 keep-alive 会让客户端干等到超时，测试从毫秒变数秒。
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': '9999' });
    res.write(PNG, () => res.socket.destroy());
  }, async (base) => {
    const r = await downloadMedia({ url: `${base}/short`, targetPath: path.join(dir, '1.png'), kind: 'image' });
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'download_invalid');
    assert.match(r.message, /截断|不完整/);
    assertNoResidue(dir, '1.png');
  });
});

test('downloadMedia: HTML 伪图 → download_invalid，且不留半文件', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end('<html>waf</html>');
  }, async (base) => {
    const r = await downloadMedia({ url: `${base}/html`, targetPath: path.join(dir, '2.png'), kind: 'image' });
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'download_invalid');
    assertNoResidue(dir, '2.png');
  });
});

test('downloadMedia: 空响应 → download_invalid', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': '0' });
    res.end();
  }, async (base) => {
    const r = await downloadMedia({ url: `${base}/empty`, targetPath: path.join(dir, 'e.png'), kind: 'image' });
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'download_invalid');
    assert.match(r.message, /为空/);
    assertNoResidue(dir, 'e.png');
  });
});

test('downloadMedia: 超时 → network_error，且不留半文件', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'video/mp4' });
    const timer = setTimeout(() => { try { res.end(MP4); } catch (_) { /* 已中断 */ } }, 400);
    timer.unref();
    res.on('close', () => clearTimeout(timer));
  }, async (base) => {
    const r = await downloadMedia({ url: `${base}/slow`, targetPath: path.join(dir, 'b.mp4'), kind: 'video', timeoutMs: 100 });
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'network_error');
    assert.match(r.message, /超时/);
    assertNoResidue(dir, 'b.mp4');
  });
});

// ---------------------------------------------------------------------------
// 206 语义（规格 §6.3：只有 bytes 0-(total-1)/total 且字节数 == total 才接受）
// ---------------------------------------------------------------------------

test('downloadMedia: 206 完整范围通过', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(206, {
      'content-type': 'video/mp4',
      'content-range': `bytes 0-${MP4.length - 1}/${MP4.length}`,
      'content-length': String(MP4.length),
    });
    res.end(MP4);
  }, async (base) => {
    const r = await downloadMedia({ url: `${base}/ok`, targetPath: path.join(dir, 'ok.mp4'), kind: 'video' });
    assert.equal(r.ok, true);
    assert.equal(r.bytes, MP4.length);
    assert.deepEqual(partsIn(dir), []);
  });
});

// 206 校验必须对图片同样生效：部分范围返回的是残图，落盘即污染归档。
test('downloadMedia: 图片 206 部分范围 / 无 content-range → download_invalid，完整范围通过', async () => {
  const dir = tmpDir();
  const full = PNG.length;
  await withServer((req, res) => {
    if (req.url === '/img-partial') {
      res.writeHead(206, {
        'content-type': 'image/png',
        'content-range': `bytes 0-9/${full}`,
        'content-length': '10',
      });
      res.end(PNG.subarray(0, 10));
      return;
    }
    if (req.url === '/img-norange') {
      res.writeHead(206, { 'content-type': 'image/png', 'content-length': String(full) });
      res.end(PNG);
      return;
    }
    res.writeHead(206, {
      'content-type': 'image/png',
      'content-range': `bytes 0-${full - 1}/${full}`,
      'content-length': String(full),
    });
    res.end(PNG);
  }, async (base) => {
    for (const [route, name] of [['img-partial', 'p.png'], ['img-norange', 'n.png']]) {
      const r = await downloadMedia({ url: `${base}/${route}`, targetPath: path.join(dir, name), kind: 'image' });
      assert.equal(r.ok, false, `${route} 应被拒绝`);
      assert.equal(r.kind, 'download_invalid', `${route} kind`);
      assertNoResidue(dir, name);
    }
    const ok = await downloadMedia({ url: `${base}/img-full`, targetPath: path.join(dir, 'ok.png'), kind: 'image' });
    assert.equal(ok.ok, true);
    assert.equal(ok.bytes, full);
    assert.equal(ok.format, 'png');
  });
});

test('downloadMedia: 206 部分范围 / 无 content-range / 总长为 * → download_invalid', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    if (req.url === '/partial') {
      res.writeHead(206, {
        'content-type': 'video/mp4',
        'content-range': `bytes 10-${MP4.length - 1}/${MP4.length}`,
        'content-length': String(MP4.length - 10),
      });
      res.end(MP4.subarray(10));
      return;
    }
    if (req.url === '/norange') {
      res.writeHead(206, { 'content-type': 'video/mp4', 'content-length': String(MP4.length) });
      res.end(MP4);
      return;
    }
    res.writeHead(206, {
      'content-type': 'video/mp4',
      'content-range': `bytes 0-${MP4.length - 1}/*`,
      'content-length': String(MP4.length),
    });
    res.end(MP4);
  }, async (base) => {
    for (const [route, name] of [['partial', 'p.mp4'], ['norange', 'n.mp4'], ['star', 's.mp4']]) {
      const r = await downloadMedia({ url: `${base}/${route}`, targetPath: path.join(dir, name), kind: 'video' });
      assert.equal(r.ok, false, `${route} 应被拒绝`);
      assert.equal(r.kind, 'download_invalid', `${route} kind`);
      assertNoResidue(dir, name);
    }
  });
});

// ---------------------------------------------------------------------------
// maxBytes
// ---------------------------------------------------------------------------

test('downloadMedia: 超过 maxBytes → download_invalid，且不留半文件', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG.length });
    res.end(PNG);
  }, async (base) => {
    const r = await downloadMedia({ url: `${base}/p`, targetPath: path.join(dir, 'big.png'), kind: 'image', maxBytes: 10 });
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'download_invalid');
    assert.match(r.message, /上限/);
    assertNoResidue(dir, 'big.png');
  });
});

test('downloadMedia: maxBytes 非正数/NaN 归一为"无上限"，不误拒', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG.length });
    res.end(PNG);
  }, async (base) => {
    for (const [i, maxBytes] of [[0, NaN], [1, -1], [2, undefined], [3, 'abc']]) {
      const out = path.join(dir, `n${i}.png`);
      const r = await downloadMedia({ url: `${base}/p`, targetPath: out, kind: 'image', maxBytes });
      assert.equal(r.ok, true, `maxBytes=${String(maxBytes)} 不应拒绝`);
      assert.equal(r.bytes, PNG.length);
    }
  });
});

// ---------------------------------------------------------------------------
// 入参校验
// ---------------------------------------------------------------------------

test('downloadMedia: targetPath 缺失/非字符串 → download_invalid，不抛异常', async () => {
  for (const targetPath of [undefined, null, '', 123, {}]) {
    const r = await downloadMedia({ url: 'http://127.0.0.1:1/x', targetPath, kind: 'image' });
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'download_invalid');
    assert.match(r.message, /targetPath/);
  }
});

test('downloadMedia: 非法 URL（file:/javascript:/空串）→ download_invalid', async () => {
  const dir = tmpDir();
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', '', null, 'data:image/png;base64,AAAA']) {
    const r = await downloadMedia({ url, targetPath: path.join(dir, 'x.png'), kind: 'image' });
    assert.equal(r.ok, false, `url=${String(url)}`);
    assert.equal(r.kind, 'download_invalid');
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

// ---------------------------------------------------------------------------
// 状态码映射（规格 §5.1）
// ---------------------------------------------------------------------------

test('downloadMedia: 视频 404/410 → media_missing', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(req.url === '/gone' ? 410 : 404, { 'content-type': 'text/html' });
    res.end('<html>not found</html>');
  }, async (base) => {
    for (const [route, name] of [['404', 'a.mp4'], ['gone', 'b.mp4']]) {
      const r = await downloadMedia({ url: `${base}/${route}`, targetPath: path.join(dir, name), kind: 'video' });
      assert.equal(r.ok, false);
      assert.equal(r.kind, 'media_missing');
      assertNoResidue(dir, name);
    }
  });
});

test('downloadMedia: 501 → waf_block（规格 §5.1 明确），403 → download_invalid（签名地址可重取）', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    if (req.url === '/501') { res.writeHead(501, { 'content-type': 'text/html' }); res.end('<html>501错误</html>'); return; }
    res.writeHead(403, { 'content-type': 'text/html' });
    res.end('<html>forbidden</html>');
  }, async (base) => {
    const waf = await downloadMedia({ url: `${base}/501`, targetPath: path.join(dir, 'w.mp4'), kind: 'video' });
    assert.equal(waf.ok, false);
    assert.equal(waf.kind, 'waf_block');
    assert.equal(waf.status, 501);
    const denied = await downloadMedia({ url: `${base}/403`, targetPath: path.join(dir, 'd.mp4'), kind: 'video' });
    assert.equal(denied.ok, false);
    assert.equal(denied.kind, 'download_invalid');
    assertNoResidue(dir, 'w.mp4');
    assertNoResidue(dir, 'd.mp4');
  });
});

test('downloadMedia: 其他非 200/206（500/204）→ download_invalid', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(req.url === '/204' ? 204 : 500, { 'content-type': 'image/png' });
    res.end();
  }, async (base) => {
    for (const [route, name] of [['500', 'a.png'], ['204', 'b.png']]) {
      const r = await downloadMedia({ url: `${base}/${route}`, targetPath: path.join(dir, name), kind: 'image' });
      assert.equal(r.ok, false);
      assert.equal(r.kind, 'download_invalid');
    }
  });
});

// ---------------------------------------------------------------------------
// 内容类型
// ---------------------------------------------------------------------------

test('downloadMedia: 视频非渐进 MIME → media_unsupported', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    if (req.url === '/hls') { res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }); res.end('#EXTM3U'); return; }
    if (req.url === '/mkv') { res.writeHead(200, { 'content-type': 'video/x-matroska' }); res.end(WEBM); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html>player</html>');
  }, async (base) => {
    for (const [route, name] of [['hls', 'a.mp4'], ['mkv', 'b.mkv'], ['html', 'c.mp4']]) {
      const r = await downloadMedia({ url: `${base}/${route}`, targetPath: path.join(dir, name), kind: 'video' });
      assert.equal(r.ok, false, `${route} 应被拒绝`);
      assert.equal(r.kind, 'media_unsupported', `${route} kind`);
      assertNoResidue(dir, name);
    }
  });
});

test('downloadMedia: 图片响应为 text/html / application/json → download_invalid', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    if (req.url === '/json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"err":1}'); return; }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('nope');
  }, async (base) => {
    for (const [route, name] of [['html', 'a.png'], ['json', 'b.png']]) {
      const r = await downloadMedia({ url: `${base}/${route}`, targetPath: path.join(dir, name), kind: 'image' });
      assert.equal(r.ok, false);
      assert.equal(r.kind, 'download_invalid');
    }
  });
});

test('downloadMedia: 声明 image/png 但字节是 mp4 → 魔数校验失败', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(MP4.length) });
    res.end(MP4);
  }, async (base) => {
    const r = await downloadMedia({ url: `${base}/p`, targetPath: path.join(dir, 'x.png'), kind: 'image' });
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'download_invalid');
    assertNoResidue(dir, 'x.png');
  });
});

// ---------------------------------------------------------------------------
// redirect
// ---------------------------------------------------------------------------

test('downloadMedia: 302 → 200 跟随重定向', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    if (req.url === '/redir') { res.writeHead(302, { location: '/final' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(PNG.length) });
    res.end(PNG);
  }, async (base) => {
    const out = path.join(dir, 'r.png');
    const r = await downloadMedia({ url: `${base}/redir`, targetPath: out, kind: 'image' });
    assert.equal(r.ok, true);
    assert.equal(r.status, 200);
    assert.equal(fs.readFileSync(out).equals(PNG), true);
  });
});

// ---------------------------------------------------------------------------
// 无 reader（body=null）分支 + content-length 非数字
// ---------------------------------------------------------------------------

test('downloadMedia: body 无 getReader 时走 arrayBuffer 分支，仍做容器校验', async () => {
  const dir = tmpDir();
  const fetchImpl = mockFetch({ headers: { 'content-type': 'image/png', 'content-length': PNG.length }, bytes: PNG });
  const out = path.join(dir, 'm.png');
  const r = await downloadMedia({ url: 'http://127.0.0.1:1/x', targetPath: out, kind: 'image', fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.bytes, PNG.length);
  assert.equal(r.format, 'png');
  assert.equal(fs.readFileSync(out).equals(PNG), true);

  // 同一分支的失败：字节不是图片 → download_invalid
  const bad = await downloadMedia({
    url: 'http://127.0.0.1:1/y',
    targetPath: path.join(dir, 'bad.png'),
    kind: 'image',
    fetchImpl: mockFetch({ headers: { 'content-type': 'image/png' }, bytes: Buffer.from('<html>x</html>') }),
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.kind, 'download_invalid');
  assertNoResidue(dir, 'bad.png');
});

test('downloadMedia: content-length 非数字时按"未提供"处理，不误拒', async () => {
  const dir = tmpDir();
  const out = path.join(dir, 'abc.png');
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: out,
    kind: 'image',
    fetchImpl: mockFetch({ headers: { 'content-type': 'image/png', 'content-length': 'abc' }, bytes: PNG }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.bytes, PNG.length);
});

test('downloadMedia: 声明的 content-length 与实际字节不符 → download_invalid', async () => {
  const dir = tmpDir();
  const fetchImpl = mockFetch({
    headers: { 'content-type': 'image/png', 'content-length': String(PNG.length + 500) },
    bytes: PNG,
  });
  const r = await downloadMedia({ url: 'http://127.0.0.1:1/x', targetPath: path.join(dir, 'n.png'), kind: 'image', fetchImpl });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'download_invalid');
  assert.match(r.message, /截断/);
  assertNoResidue(dir, 'n.png');
});

test('downloadMedia: arrayBuffer 分支的空文件 → download_invalid', async () => {
  const dir = tmpDir();
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(dir, 'z.png'),
    kind: 'image',
    fetchImpl: mockFetch({ headers: { 'content-type': 'image/png', 'content-length': '0' }, bytes: Buffer.alloc(0) }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'download_invalid');
  assert.match(r.message, /为空/);
  assertNoResidue(dir, 'z.png');
});

test('downloadMedia: 非媒体 MIME 在落盘前即拒绝（不下载整页 WAF HTML）', async () => {
  const dir = tmpDir();
  let readCalls = 0;
  // 若实现没在 MIME 预检处提前 return，就会读走 body 并落盘。
  const fetchImpl = async () => ({
    status: 200,
    headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
    body: {
      getReader: () => ({
        async read() { readCalls += 1; return { done: true, value: undefined }; },
        async cancel() {},
      }),
    },
  });
  const r = await downloadMedia({ url: 'http://127.0.0.1:1/x', targetPath: path.join(dir, 'w.png'), kind: 'image', fetchImpl });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'download_invalid');
  assert.equal(readCalls, 0, 'MIME 预检必须在读取 body 之前');
  assertNoResidue(dir, 'w.png');
});

test('downloadMedia: 流式分支 content-length 与实际字节不符 → download_invalid', async () => {
  // 走 getReader 分支（不是 arrayBuffer），覆盖流式路径上的长度校验。
  const dir = tmpDir();
  let cancelled = false;
  const fetchImpl = async () => ({
    status: 200,
    headers: { get: (n) => {
      const k = String(n).toLowerCase();
      if (k === 'content-type') return 'image/png';
      if (k === 'content-length') return String(PNG.length + 500);
      return null;
    } },
    body: {
      getReader: () => ({
        async read() {
          // 干净 EOF，但字节数少于声明值 → 必须由长度校验拒绝，而非靠断连异常。
          if (this._sent) return { done: true, value: undefined };
          this._sent = true;
          return { done: false, value: PNG };
        },
        async cancel() { cancelled = true; },
      }),
    },
  });
  const r = await downloadMedia({ url: 'http://127.0.0.1:1/x', targetPath: path.join(dir, 'len.png'), kind: 'image', fetchImpl });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'download_invalid');
  assert.match(r.message, /截断/);
  assertNoResidue(dir, 'len.png');
  assert.equal(cancelled, false, '正常 EOF 后无需 cancel');
});

test('downloadMedia: 206 完整范围但字节数少于 total → download_invalid', async () => {
  const dir = tmpDir();
  const fetchImpl = async () => ({
    status: 206,
    headers: { get: (n) => {
      const k = String(n).toLowerCase();
      if (k === 'content-type') return 'video/mp4';
      // 声明总长 200，但只给 72 字节。
      if (k === 'content-range') return 'bytes 0-199/200';
      if (k === 'content-length') return '200';
      return null;
    } },
    body: {
      getReader: () => ({
        async read() {
          if (this._sent) return { done: true, value: undefined };
          this._sent = true;
          return { done: false, value: MP4 };
        },
        async cancel() {},
      }),
    },
  });
  const r = await downloadMedia({ url: 'http://127.0.0.1:1/x', targetPath: path.join(dir, 'r.mp4'), kind: 'video', fetchImpl });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'download_invalid');
  assert.match(r.message, /不符|截断/);
  assertNoResidue(dir, 'r.mp4');
});

test('downloadMedia: 失败路径不误删同目录已存在的同名产物', async () => {
  // A 的守卫：只有失败路径清理，且只清理自己的 .part-*，不碰 targetPath。
  const dir = tmpDir();
  const out = path.join(dir, 'keep.png');
  fs.writeFileSync(out, PNG);
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: out,
    kind: 'image',
    fetchImpl: mockFetch({ headers: { 'content-type': 'image/png' }, bytes: Buffer.from('<html>x</html>') }),
  });
  assert.equal(r.ok, false);
  assert.equal(fs.existsSync(out), true, '失败不应删除既有产物');
  assert.equal(fs.readFileSync(out).equals(PNG), true, '既有产物内容不应被改动');
  assert.deepEqual(partsIn(dir), [], '不应残留 .part-*');
});

// ---------------------------------------------------------------------------
// 取消
// ---------------------------------------------------------------------------

test('downloadMedia: shouldStop 中途为真 → cancelled，取消 reader 并清理临时文件', async () => {
  const dir = tmpDir();
  let cancelled = false;
  let reads = 0;
  const chunks = [PNG.subarray(0, 10), PNG.subarray(10, 20), PNG.subarray(20)];
  const fetchImpl = async () => ({
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/png' : null) },
    body: {
      getReader: () => ({
        async read() {
          if (reads < chunks.length) return { done: false, value: chunks[reads++] };
          return { done: true, value: undefined };
        },
        async cancel() { cancelled = true; },
      }),
    },
  });
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(dir, 'c.png'),
    kind: 'image',
    fetchImpl,
    shouldStop: () => reads > 0,
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'cancelled');
  assert.equal(cancelled, true, 'reader.cancel() 必须被调用');
  assertNoResidue(dir, 'c.png');
});

// ---------------------------------------------------------------------------
// 并发/隔离
// ---------------------------------------------------------------------------

test('downloadMedia: 同一 targetPath × 3 并发 → 全部 ok，最终文件完整', async () => {
  const dir = tmpDir();
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(PNG.length) });
    res.end(PNG);
  }, async (base) => {
    // 真正同一个 targetPath：临时文件名必须互不冲突，rename 覆盖语义下最终产物仍完整。
    const out = path.join(dir, 'same.png');
    const results = await Promise.all([1, 2, 3].map(() => downloadMedia({ url: `${base}/p`, targetPath: out, kind: 'image' })));
    for (const r of results) assert.equal(r.ok, true);
    assert.equal(fs.readFileSync(out).equals(PNG), true);
    assert.deepEqual(partsIn(dir), []);
  });
});

// ---------------------------------------------------------------------------
// P0-A gzip：content-length 是压缩后长度，不能与实际（解压后）字节数比较
// ---------------------------------------------------------------------------

test('downloadMedia: content-encoding gzip 响应 → ok，落盘为解压后字节', async () => {
  const dir = tmpDir();
  const gz = zlib.gzipSync(PNG);
  let seenAcceptEncoding = null;
  await withServer((req, res) => {
    seenAcceptEncoding = req.headers['accept-encoding'] || null;
    res.writeHead(200, {
      'content-type': 'image/png',
      'content-encoding': 'gzip',
      'content-length': String(gz.length),
    });
    res.end(gz);
  }, async (base) => {
    const out = path.join(dir, 'gz.png');
    const r = await downloadMedia({ url: `${base}/gz`, targetPath: out, kind: 'image' });
    assert.equal(r.ok, true, `gzip 响应必须成功：${JSON.stringify(r)}`);
    assert.equal(r.bytes, PNG.length, 'bytes 应是解压后长度');
    assert.equal(fs.readFileSync(out).equals(PNG), true, '落盘字节数应等于解压后长度');
    assert.deepEqual(partsIn(dir), []);
  });
  assert.equal(seenAcceptEncoding, 'identity', '必须显式要求不压缩');
});

// ---------------------------------------------------------------------------
// P0-B writeSync 短写：返回值被丢弃就会"报告成功但文件残缺"
// ---------------------------------------------------------------------------

// 流式 fetch 桩：把 bytes 切成固定大小块，让代码走 writeSync 路径（arrayBuffer 分支用 writeFileSync）。
function streamFetch({ status = 200, headers = {}, bytes }) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [String(k).toLowerCase(), String(v)]));
  return async () => ({
    status,
    headers: { get: (name) => (map.has(String(name).toLowerCase()) ? map.get(String(name).toLowerCase()) : null) },
    body: {
      getReader: () => {
        let off = 0;
        return {
          async read() {
            if (off >= bytes.length) return { done: true, value: undefined };
            const end = Math.min(off + 16, bytes.length);
            const value = new Uint8Array(bytes.subarray(off, end));
            off = end;
            return { done: false, value };
          },
          async cancel() {},
        };
      },
    },
  });
}

test('downloadMedia: 流式分支 writeSync 短写时循环补写，落盘大小 == 返回的 bytes', async () => {
  const dir = tmpDir();
  const realWriteSync = fs.writeSync;
  let calls = 0;
  fs.writeSync = function patched(fd, buf, offset, length) {
    calls += 1;
    const want = typeof length === 'number' ? length : buf.length;
    // 首次只写一半（内核短写且不报错），后续补齐。
    const n = calls === 1 ? Math.max(1, Math.floor(want / 2)) : want;
    return realWriteSync.call(fs, fd, buf, typeof offset === 'number' ? offset : 0, n);
  };
  try {
    const out = path.join(dir, 'short.png');
    const r = await downloadMedia({
      url: 'http://127.0.0.1:1/x',
      targetPath: out,
      kind: 'image',
      fetchImpl: streamFetch({ headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) }, bytes: PNG }),
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(calls > 1, `短写后必须补写，实际 writeSync 调用 ${calls} 次`);
    assert.equal(fs.statSync(out).size, r.bytes, '落盘大小必须等于报告的字节数');
    assert.equal(fs.readFileSync(out).equals(PNG), true);
  } finally {
    fs.writeSync = realWriteSync;
  }
});

test('downloadMedia: writeSync 谎报写入长度 → fstat 兜底判 download_invalid/写盘不完整', async () => {
  const dir = tmpDir();
  const out = path.join(dir, 'lie.png');
  const realWriteSync = fs.writeSync;
  fs.writeSync = function patched(fd, buf, offset, length) {
    const want = typeof length === 'number' ? length : buf.length;
    const at = typeof offset === 'number' ? offset : 0;
    // 内核少写却不报错：真的只写 want-1 字节，但返回值谎报 want。
    realWriteSync.call(fs, fd, buf, at, Math.max(0, want - 1));
    return want;
  };
  try {
    const r = await downloadMedia({
      url: 'http://127.0.0.1:1/x',
      targetPath: out,
      kind: 'image',
      fetchImpl: streamFetch({ headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) }, bytes: PNG }),
    });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.kind, 'download_invalid', JSON.stringify(r));
    assert.match(r.message, /写盘不完整/);
    assert.equal(fs.existsSync(out), false, '残缺文件不得提交');
  } finally {
    fs.writeSync = realWriteSync;
  }
});

test('downloadMedia: arrayBuffer 分支 writeSync 短写时循环补写，落盘大小 == 返回的 bytes', async () => {
  const dir = tmpDir();
  const realWriteSync = fs.writeSync;
  let calls = 0;
  fs.writeSync = function patched(fd, buf, offset, length) {
    calls += 1;
    const want = typeof length === 'number' ? length : buf.length;
    // 首次只写一半（内核短写），后续补齐。
    const n = calls === 1 ? Math.max(1, Math.floor(want / 2)) : want;
    return realWriteSync.call(fs, fd, buf, typeof offset === 'number' ? offset : 0, n);
  };
  try {
    const out = path.join(dir, 'short.png');
    const r = await downloadMedia({
      url: 'http://127.0.0.1:1/x',
      targetPath: out,
      kind: 'image',
      fetchImpl: mockFetch({ headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) }, bytes: PNG }),
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(fs.statSync(out).size, r.bytes, '落盘大小必须等于报告的字节数');
    assert.equal(fs.readFileSync(out).equals(PNG), true);
  } finally {
    fs.writeSync = realWriteSync;
  }
});

// ---------------------------------------------------------------------------
// P0-C rename 失败：已完整下载的数据必须保留
// ---------------------------------------------------------------------------

async function renameFailureCase(name, prepare) {
  const dir = tmpDir();
  const out = path.join(dir, 'target.png');
  const cleanup = prepare(out);
  try {
    const r = await downloadMedia({
      url: 'http://127.0.0.1:1/x',
      targetPath: out,
      kind: 'image',
      fetchImpl: mockFetch({ headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) }, bytes: PNG }),
    });
    assert.equal(r.ok, false, `${name}: 应失败`);
    assert.equal(r.kind, 'disk_error', `${name}: kind=${r.kind} ${r.message}`);
    assert.match(r.message, /写入失败/, `${name}: message 应说明写入失败`);
    const failed = `${out}.failed`;
    assert.equal(fs.existsSync(failed), true, `${name}: 必须保留 .failed`);
    assert.equal(fs.statSync(failed).size, PNG.length, `${name}: .failed 应是完整字节数`);
    assert.equal(fs.readFileSync(failed).equals(PNG), true, `${name}: .failed 内容完整`);
    assert.deepEqual(partsIn(dir), [], `${name}: 不应残留 .part`);
    return { dir, out, failed };
  } finally {
    if (cleanup) cleanup();
  }
}

test('downloadMedia: rename 失败（目标被目录占住）→ disk_error，保留 .failed', async () => {
  await renameFailureCase('dir', (out) => {
    fs.mkdirSync(out);
    return () => fs.rmSync(out, { recursive: true, force: true });
  });
});

test('downloadMedia: rename 失败（目标只读文件）→ disk_error，保留 .failed', async () => {
  await renameFailureCase('ro', (out) => {
    fs.writeFileSync(out, 'old');
    fs.chmodSync(out, 0o444);
    return () => fs.chmodSync(out, 0o666);
  });
});

test('downloadMedia: rename 失败（目标被独占句柄占用）→ disk_error，保留 .failed', async () => {
  await renameFailureCase('held', (out) => {
    fs.writeFileSync(out, 'old');
    const fd = fs.openSync(out, 'r');
    return () => { try { fs.closeSync(fd); } catch (_) { /* 已关闭 */ } };
  });
});

// ---------------------------------------------------------------------------
// P1-D shouldStop 抛 CancelledError：recovery 的契约是抛，本模块是返回布尔
// ---------------------------------------------------------------------------

test('downloadMedia: shouldStop 抛 CancelledError → cancelled', async () => {
  const dir = tmpDir();
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(dir, 'c1.png'),
    kind: 'image',
    fetchImpl: mockFetch({ headers: { 'content-type': 'image/png' }, bytes: PNG }),
    shouldStop: () => { throw new CancelledError('stop'); },
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'cancelled', JSON.stringify(r));
  assertNoResidue(dir, 'c1.png');
});

test('downloadMedia: shouldStop 抛 code=CANCELLED 的普通 Error → cancelled', async () => {
  const dir = tmpDir();
  const err = new Error('stop');
  err.code = 'CANCELLED';
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(dir, 'c2.png'),
    kind: 'image',
    fetchImpl: mockFetch({ headers: { 'content-type': 'image/png' }, bytes: PNG }),
    shouldStop: () => { throw err; },
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'cancelled', JSON.stringify(r));
  assertNoResidue(dir, 'c2.png');
});

// ---------------------------------------------------------------------------
// P1-E arrayBuffer 分支必须响应取消
// ---------------------------------------------------------------------------

test('downloadMedia: arrayBuffer 分支 shouldStop 为真 → cancelled 且不落盘', async () => {
  const dir = tmpDir();
  const out = path.join(dir, 'ab.png');
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: out,
    kind: 'image',
    fetchImpl: mockFetch({ headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) }, bytes: PNG }),
    shouldStop: () => true,
  });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.kind, 'cancelled');
  assert.equal(fs.existsSync(out), false, '取消后不得落盘');
  assert.deepEqual(partsIn(dir), []);
});

// ---------------------------------------------------------------------------
// P1-F 错误消息不得泄漏带签名 URL
// ---------------------------------------------------------------------------

test('downloadMedia: 非法 URL 的 message 不含签名参数，refPath 换行被压平', async () => {
  const dir = tmpDir();
  const r = await downloadMedia({
    url: ' https://photo.qzone.qq.com/x.jpg?sk=SECRET&sign=deadbeef',
    targetPath: path.join(dir, 'a.png'),
    kind: 'image',
    refPath: '相册\n第一行\t第二行',
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'download_invalid');
  assert.ok(!r.message.includes('SECRET'), `message 泄漏签名：${r.message}`);
  assert.ok(!r.message.includes('deadbeef'), `message 泄漏签名：${r.message}`);
  assert.ok(!/[\r\n\t]/.test(r.message), `message 含控制字符：${JSON.stringify(r.message)}`);
});

test('downloadMedia: refPath 过长被截断到 120 字符', async () => {
  const dir = tmpDir();
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(dir, 'b.png'),
    kind: 'image',
    fetchImpl: mockFetch({ status: 404, headers: { 'content-type': 'text/html' } }),
    refPath: 'a'.repeat(400),
  });
  assert.equal(r.kind, 'media_missing');
  assert.ok(r.message.length < 200, `message 未截断：${r.message.length}`);
  assert.ok(!r.message.includes('a'.repeat(130)), 'refPath 未截断到 120');
});

// ---------------------------------------------------------------------------
// P1-G mkdirSync 失败 → disk_error（不是 network_error）
// ---------------------------------------------------------------------------

test('downloadMedia: 父路径是普通文件 → disk_error', async () => {
  const dir = tmpDir();
  const parentFile = path.join(dir, 'not-a-dir');
  fs.writeFileSync(parentFile, 'x');
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(parentFile, 'x.png'),
    kind: 'image',
    fetchImpl: mockFetch({ headers: { 'content-type': 'image/png' }, bytes: PNG }),
  });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.kind, 'disk_error', JSON.stringify(r));
});

test('downloadMedia: 写入阶段 ENOSPC → disk_error', async () => {
  const dir = tmpDir();
  const realOpenSync = fs.openSync;
  fs.openSync = () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); };
  try {
    const r = await downloadMedia({
      url: 'http://127.0.0.1:1/x',
      targetPath: path.join(dir, 'n.png'),
      kind: 'image',
      fetchImpl: mockFetch({ headers: { 'content-type': 'image/png' }, bytes: PNG }),
    });
    assert.equal(r.kind, 'disk_error', JSON.stringify(r));
    assertNoResidue(dir, 'n.png');
  } finally {
    fs.openSync = realOpenSync;
  }
});

// ---------------------------------------------------------------------------
// P1-H / P2-J AVIF 与 ftyp brand 判定
// ---------------------------------------------------------------------------

const AVIF = Buffer.concat([Buffer.from('00000018', 'hex'), Buffer.from('ftypavif', 'latin1'), Buffer.alloc(40)]);
const MOV = Buffer.concat([Buffer.from('00000014', 'hex'), Buffer.from('ftypqt  ', 'latin1'), Buffer.alloc(40)]);
const MP4_WITH_FREE = Buffer.concat([Buffer.from('0000000866726565', 'hex'), MP4]);

test('sniffMedia: AVIF 魔数 → avif；在 video 分支 → null', () => {
  assert.equal(sniffMedia(AVIF, 'image'), 'avif');
  assert.equal(sniffMedia(AVIF, 'video'), null, 'AVIF 不是视频');
  assert.equal(sniffMedia(HEIC, 'video'), null, 'HEIC 不是视频');
});

test('sniffMedia: ftyp brand 区分 mp4 / mov / heic，前导 free box 不影响', () => {
  assert.equal(sniffMedia(MP4, 'video'), 'mp4');
  assert.equal(sniffMedia(MOV, 'video'), 'mov');
  assert.equal(sniffMedia(MP4_WITH_FREE, 'video'), 'mp4', '前面有 8 字节 free box 的 MP4');
  assert.equal(sniffMedia(HEIC, 'image'), 'heic');
  assert.equal(sniffMedia(Buffer.from([0x00, 0x01, 0x02]), 'image'), null, '长度 < 8 一律 null');
  assert.equal(sniffMedia(Buffer.from([0x00, 0x01, 0x02]), 'video'), null);
});

test('findFtyp: 按 box 链遍历，非 ISO-BMFF / 异常 size → null', () => {
  assert.equal(findFtyp(MP4), 'mp42');
  assert.equal(findFtyp(MP4_WITH_FREE), 'mp42');
  assert.equal(findFtyp(MOV), 'qt  ');
  assert.equal(findFtyp(PNG), null);
  assert.equal(findFtyp(Buffer.from([0x00, 0x00, 0x00, 0x02, 0x66, 0x74, 0x79, 0x70])), null, 'size<8 不得死循环');
  assert.equal(findFtyp(Buffer.alloc(0)), null);
});

// ---------------------------------------------------------------------------
// P1-I fetch 返回非对象
// ---------------------------------------------------------------------------

test('downloadMedia: fetch 返回 undefined / 空对象 / 无状态 → network_error', async () => {
  const dir = tmpDir();
  for (const [i, bad] of [undefined, null, {}, { status: 0 }].entries()) {
    const r = await downloadMedia({
      url: 'http://127.0.0.1:1/x',
      targetPath: path.join(dir, `bad${i}.png`),
      kind: 'image',
      fetchImpl: async () => bad,
    });
    assert.equal(r.ok, false, `case ${i}`);
    assert.equal(r.kind, 'network_error', `case ${i}: ${JSON.stringify(r)}`);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

// ---------------------------------------------------------------------------
// P2-N opts.signal
// ---------------------------------------------------------------------------

test('downloadMedia: 外部 AbortSignal 中途 abort → cancelled', async () => {
  const dir = tmpDir();
  const ac = new AbortController();
  const fetchImpl = async (url, init) => ({
    status: 200,
    headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? 'image/png' : null) },
    body: {
      getReader: () => ({
        async read() {
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (init.signal.aborted) {
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
          }
          return { done: true, value: undefined };
        },
        async cancel() {},
      }),
    },
  });
  const timer = setTimeout(() => ac.abort(), 5);
  try {
    const r = await downloadMedia({
      url: 'http://127.0.0.1:1/x',
      targetPath: path.join(dir, 'sig.png'),
      kind: 'image',
      fetchImpl,
      signal: ac.signal,
    });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.kind, 'cancelled', JSON.stringify(r));
    assertNoResidue(dir, 'sig.png');
  } finally {
    clearTimeout(timer);
  }
});

// ---------------------------------------------------------------------------
// 测试补充清单：变异存活的缺口
// ---------------------------------------------------------------------------

test('parseContentRange: end < start（bytes 10-9/100）→ null', () => {
  assert.equal(parseContentRange('bytes 10-9/100'), null);
  assert.equal(parseContentRange('bytes 5-4/*'), null);
});

test('downloadMedia: 图片 206 总长为 * → download_invalid/范围不完整', async () => {
  const dir = tmpDir();
  const full = PNG.length;
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(dir, 'star.png'),
    kind: 'image',
    fetchImpl: mockFetch({
      status: 206,
      headers: {
        'content-type': 'image/png',
        'content-range': `bytes 0-${full - 1}/*`,
        'content-length': String(full),
      },
      bytes: PNG,
    }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'download_invalid');
  assert.match(r.message, /206 范围不完整/);
  assertNoResidue(dir, 'star.png');
});

test('downloadMedia: 图片 206 字节数 < total → download_invalid/不符', async () => {
  const dir = tmpDir();
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(dir, 'short206.png'),
    kind: 'image',
    fetchImpl: mockFetch({
      status: 206,
      headers: { 'content-type': 'image/png', 'content-range': 'bytes 0-99/100' },
      bytes: PNG,
    }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'download_invalid');
  assert.match(r.message, /206 字节数与总长不符|不符/);
  assertNoResidue(dir, 'short206.png');
});

test('downloadMedia: 206 结束位置不是 total-1 → 范围不完整（断言 message）', async () => {
  const dir = tmpDir();
  const full = PNG.length;
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(dir, 'badend.png'),
    kind: 'image',
    fetchImpl: mockFetch({
      status: 206,
      headers: {
        'content-type': 'image/png',
        'content-range': `bytes 0-${full - 2}/${full}`,
        'content-length': String(full - 1),
      },
      bytes: PNG.subarray(0, full - 1),
    }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'download_invalid');
  assert.match(r.message, /206 范围不完整/);
  assertNoResidue(dir, 'badend.png');
});

test('downloadMedia: 默认超时 30000 / 300000（打桩 setTimeout 捕获）', async () => {
  const dir = tmpDir();
  const realSetTimeout = global.setTimeout;
  const captured = [];
  global.setTimeout = (fn, ms) => { captured.push(ms); return { unref() {} }; };
  try {
    for (const kind of ['image', 'video']) {
      const headers = kind === 'video'
        ? { 'content-type': 'video/mp4', 'content-length': String(MP4.length) }
        : { 'content-type': 'image/png', 'content-length': String(PNG.length) };
      const bytes = kind === 'video' ? MP4 : PNG;
      const r = await downloadMedia({
        url: 'http://127.0.0.1:1/x',
        targetPath: path.join(dir, `${kind}.bin`),
        kind,
        fetchImpl: mockFetch({ headers, bytes }),
      });
      assert.equal(r.ok, true, JSON.stringify(r));
    }
  } finally {
    global.setTimeout = realSetTimeout;
  }
  assert.deepEqual(captured, [DEFAULT_IMAGE_TIMEOUT_MS, DEFAULT_VIDEO_TIMEOUT_MS]);
  assert.equal(DEFAULT_IMAGE_TIMEOUT_MS, 30000);
  assert.equal(DEFAULT_VIDEO_TIMEOUT_MS, 300000);
});

test('downloadMedia: rename 与 .failed 改名都失败 → 临时文件原样保留（不删完整数据）', async () => {
  const dir = tmpDir();
  const out = path.join(dir, 'target.png');
  fs.mkdirSync(out); // 目标被目录占住 → rename 失败
  fs.mkdirSync(`${out}.failed`); // 兜底改名也失败 → 只能原样留在 .part
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: out,
    kind: 'image',
    fetchImpl: mockFetch({ headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) }, bytes: PNG }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'disk_error', JSON.stringify(r));
  const parts = partsIn(dir).filter((p) => p.startsWith('target.png.part-'));
  assert.equal(parts.length, 1, `应保留 1 个 .part：${parts.join(',')}`);
  const kept = path.join(dir, parts[0]);
  assert.equal(fs.statSync(kept).size, PNG.length, '保留的临时文件必须是完整字节');
  assert.equal(fs.readFileSync(kept).equals(PNG), true);
});

test('downloadMedia: reader.read() 抛 CancelledError → cancelled', async () => {
  const dir = tmpDir();
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(dir, 'rc.png'),
    kind: 'image',
    fetchImpl: async () => ({
      status: 200,
      headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? 'image/png' : null) },
      body: {
        getReader: () => ({
          async read() { throw new CancelledError('stop'); },
          async cancel() {},
        }),
      },
    }),
  });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.kind, 'cancelled', JSON.stringify(r));
  assertNoResidue(dir, 'rc.png');
});

test('downloadMedia: shouldStop 抛 CancelledError 时仍 cancel reader（不留半开连接）', async () => {
  const dir = tmpDir();
  let cancelCalled = 0;
  const r = await downloadMedia({
    url: 'http://127.0.0.1:1/x',
    targetPath: path.join(dir, 'sc.png'),
    kind: 'image',
    fetchImpl: async () => ({
      status: 200,
      headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? 'image/png' : null) },
      body: {
        getReader: () => ({
          async read() { return { done: false, value: new Uint8Array(PNG) }; },
          async cancel() { cancelCalled += 1; },
        }),
      },
    }),
    shouldStop: () => { throw new CancelledError('stop'); },
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'cancelled', JSON.stringify(r));
  assert.equal(cancelCalled, 1, '抛 CancelledError 等价于取消，必须 cancel reader');
  assertNoResidue(dir, 'sc.png');
});
