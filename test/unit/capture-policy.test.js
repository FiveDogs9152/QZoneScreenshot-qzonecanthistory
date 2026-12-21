'use strict';
// 计划 Task 12：runCapture 的策略接线（锁、retry 过滤、运行报告、失败也留报告）。
// 全部内部依赖用 require.cache 替换，绝不启动浏览器、绝不发网络请求。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const browserPath = require.resolve('../../src/session/browser');
const loginPath = require.resolve('../../src/session/login');
const feedPath = require.resolve('../../src/collect/feed');
const shotPath = require.resolve('../../src/capture/shot');
const detailPath = require.resolve('../../src/capture/detail');
const metaPath = require.resolve('../../src/capture/meta');
const albumPath = require.resolve('../../src/capture/album');
const boardPath = require.resolve('../../src/capture/board');
const mediaPath = require.resolve('../../src/core/media');
const configPath = require.resolve('../../src/config');
const capturePath = require.resolve('../../src/core/capture');

function withMocks(overrides, fn) {
  const saved = new Map();
  for (const [id, mod] of Object.entries(overrides)) {
    saved.set(id, require.cache[id]);
    require.cache[id] = { id, filename: id, loaded: true, exports: mod };
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [id, prev] of saved) {
        if (prev) require.cache[id] = prev;
        else delete require.cache[id];
      }
    });
}

function tmpRuntime() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qz-capture-'));
}

function fakeSession() {
  const closed = { n: 0 };
  return {
    closed,
    session: {
      injected: 0,
      context: { newPage: async () => ({ goto: async () => {}, on() {}, url: () => '', close: async () => {} }) },
      browser: { version: () => 'fake/1', close: async () => { closed.n += 1; } },
      saveCookies: async () => 0,
    },
  };
}

function buildEnv({ runtimeDir, items, plan }) {
  const log = { info() {}, warn() {}, error() {}, debug() {}, file: path.join(runtimeDir, 'run.log') };
  const cfg = {
    uin: '10001',
    timing: { navTimeout: 1000, detailPause: [0, 0], mediaPause: [0, 0], phasePause: [0, 0] },
    capture: { types: ['card'] },
    retry: { consecutiveFailLimit: 5 },
    urls: { feed: 'x', album: 'x', board: 'x' },
  };
  const mods = {
    [configPath]: {
      loadConfig: () => cfg,
      RUNTIME_DIR: runtimeDir,
      DEFAULT_OUT_DIR: path.join(runtimeDir, 'out'),
      ROOT: runtimeDir,
      RELEASE_ROOT: runtimeDir,
      deepMerge: (a, b) => ({ ...a, ...b }),
    },
    [browserPath]: { openSession: async () => fakeSession().session },
    [loginPath]: {
      ensureLoggedIn: async () => ({
        uin: '10001',
        page: {
          bringToFront: async () => {},
          evaluate: async () => 'fake-ua',
          url: () => '',
          on() {},
        },
      }),
    },
    [feedPath]: {
      collectFeed: async (page, c, l, opts) => {
        const res = await opts.onPage(items, {}, 1);
        if (res === false) {
          return { items, pages: 1, declaredTotal: items.length, complete: false, stopReason: 'limit', declaredGap: 0, issues: [] };
        }
        return { items, pages: 1, declaredTotal: items.length, complete: true, stopReason: 'end', declaredGap: 0, issues: [] };
      },
      expandAll: async () => {},
      pageInfo: async () => ({}),
      readCurrentPage: async () => ({ items: [], scrolled: {} }),
    },
    [shotPath]: {
      shotItem: async () => ({ bytes: 1 }),
      shotFullpage: async () => ({ bytes: 1 }),
      shotLocator: async () => 1,
      ensureDir: (p) => fs.mkdirSync(path.dirname(p), { recursive: true }),
    },
    [detailPath]: { captureDetail: async () => ({ ok: true, parsed: {}, comments: [], mismatch: false }) },
    [metaPath]: {
      buildMeta: (it) => ({
        schemaVersion: 2, feedId: it.feedId, section: 'feed', status: 'complete',
        completeness: 'complete', postedAt: it.postedAt, postedAtRaw: '', text: it.text || '',
        counts: { like: 0, comment: 0 }, artifacts: { card: 'card.png', meta: 'meta.json' },
        issues: [],
      }),
      isDetailArchived: (m) => Boolean(m) && m.completeness === 'complete',
      detailCompleteness: () => 'complete',
    },
    [albumPath]: { captureAlbums: async () => [] },
    [boardPath]: { captureBoard: async () => Object.assign([], { meta: { completeness: 'complete', issues: [] } }) },
    [mediaPath]: { downloadMedia: async () => ({ ok: true, bytes: 1 }) },
  };
  void plan;
  return { mods, log };
}

function putMeta(root, feedId, meta) {
  const dir = path.join(root, 'out', '2026', 'feed', feedId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta), 'utf8');
}

test('runCapture 取得运行锁、写运行报告，并在结束后释放锁', async () => {
  const runtimeDir = tmpRuntime();
  const items = [{ feedId: 'f1', postedAt: '2026-05-01', text: 'x' }];
  const { mods, log } = buildEnv({ runtimeDir, items });
  try {
    await withMocks(mods, async () => {
      delete require.cache[capturePath];
      const { runCapture } = require(capturePath);
      const r = await runCapture({ logger: log, sections: 'feed' });
      assert.equal(r.stopped, false);
      assert.equal(r.status, 'complete');
      assert.ok(r.reportFile && fs.existsSync(r.reportFile));
      assert.equal(r.report.sections.feed.collected, 1);
      assert.equal(r.report.capture.execution, 'finished');
      // 锁必须已释放
      assert.equal(fs.existsSync(path.join(runtimeDir, 'run.lock')), false);
      const saved = JSON.parse(fs.readFileSync(r.reportFile, 'utf8'));
      assert.equal(saved.status, 'complete');
      assert.equal(saved.mode, 'incremental');
    });
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('retry 模式只处理重试计划里的条目，其余计入 skipped', async () => {
  const runtimeDir = tmpRuntime();
  putMeta(runtimeDir, 'f1', { schemaVersion: 2, section: 'feed', feedId: 'f1', completeness: 'partial', issues: [{ severity: 'blocking', kind: 'image_failed' }] });
  putMeta(runtimeDir, 'f2', { schemaVersion: 2, section: 'feed', feedId: 'f2', completeness: 'complete', issues: [] });
  const items = [
    { feedId: 'f1', postedAt: '2026-05-01', text: 'a' },
    { feedId: 'f2', postedAt: '2026-05-01', text: 'b' },
  ];
  const { mods, log } = buildEnv({ runtimeDir, items });
  try {
    await withMocks(mods, async () => {
      delete require.cache[capturePath];
      const { runCapture } = require(capturePath);
      const r = await runCapture({ logger: log, sections: 'feed', mode: 'retry' });
      assert.equal(r.stats.feed, 1, '只重采计划内的 f1');
      assert.equal(r.stats.skipped, 1, 'f2 已完整，跳过');
      assert.equal(r.report.mode, 'retry');
    });
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('已有运行锁时抛出 RUN_LOCKED 并带 exitCode 90', async () => {
  const runtimeDir = tmpRuntime();
  fs.writeFileSync(path.join(runtimeDir, 'run.lock'), JSON.stringify({
    runId: 'other', pid: process.pid, startedAt: Date.now(), token: 'x',
  }), 'utf8');
  const { mods, log } = buildEnv({ runtimeDir, items: [] });
  try {
    await withMocks(mods, async () => {
      delete require.cache[capturePath];
      const { runCapture } = require(capturePath);
      await assert.rejects(
        () => runCapture({ logger: log, sections: 'feed' }),
        (e) => e.code === 'RUN_LOCKED' && e.exitCode === 90,
      );
    });
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('单条失败不中断整轮，但记为 blocking issue 且结论降级为 partial', async () => {
  const runtimeDir = tmpRuntime();
  const items = [{ feedId: 'f1', postedAt: '2026-05-01', text: 'x' }];
  const { mods, log } = buildEnv({ runtimeDir, items });
  mods[shotPath].shotItem = async () => { throw Object.assign(new Error('截图炸了'), { code: 'selector_timeout' }); };
  try {
    await withMocks(mods, async () => {
      delete require.cache[capturePath];
      const { runCapture } = require(capturePath);
      const r = await runCapture({ logger: log, sections: 'feed' });
      assert.equal(r.stats.failed, 1);
      assert.equal(r.stats.feed, 0);
      assert.ok(r.issues.some((i) => i.severity === 'blocking' && i.itemId === 'f1'));
      assert.equal(r.status, 'partial');
      const reports = fs.readdirSync(path.join(runtimeDir, '运行日志')).filter((f) => f.endsWith('.report.json'));
      assert.equal(reports.length, 1);
      const saved = JSON.parse(fs.readFileSync(path.join(runtimeDir, '运行日志', reports[0]), 'utf8'));
      assert.equal(saved.status, 'partial');
      assert.equal(fs.existsSync(path.join(runtimeDir, 'run.lock')), false);
    });
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('整轮抛错也要落运行报告并释放锁', async () => {
  const runtimeDir = tmpRuntime();
  const { mods, log } = buildEnv({ runtimeDir, items: [] });
  mods[feedPath].collectFeed = async () => { throw Object.assign(new Error('列表炸了'), { code: 'PAGE_STRUCTURE' }); };
  try {
    await withMocks(mods, async () => {
      delete require.cache[capturePath];
      const { runCapture } = require(capturePath);
      await assert.rejects(() => runCapture({ logger: log, sections: 'feed' }), /列表炸了/);
      const reports = fs.readdirSync(path.join(runtimeDir, '运行日志')).filter((f) => f.endsWith('.report.json'));
      assert.equal(reports.length, 1);
      const saved = JSON.parse(fs.readFileSync(path.join(runtimeDir, '运行日志', reports[0]), 'utf8'));
      assert.equal(saved.capture.execution, 'error');
      assert.match(saved.error.message, /列表炸了/);
      assert.equal(fs.existsSync(path.join(runtimeDir, 'run.lock')), false);
    });
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
