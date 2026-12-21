'use strict';
// 子进程隔离运行 runCapture：环境变量已把 runtime 指到临时目录，依赖全部为本地桩。
const fs = require('fs');
const path = require('path');
const { runCapture } = require('../../src/core/capture');

const T = Date.UTC(2026, 11, 16, 6, 49, 6) / 1000;
const rawItem = {
  tid: 'f_stub_1', uin: 10001, content: '第一行\n第二行 &amp; 尾',
  created_time: T, source_name: 'Stub Phone', cmtnum: 2, fwdnum: 1,
  pic: [], video: [],
};
const rawDetail = {
  ...rawItem,
  commentlist: [
    {
      uin: 1, name: 'A', content: '评论一行<br>评论二行', create_time: T + 60,
      list_3: [{ uin: 2, name: 'B', content: '回复一行\n回复二行', create_time: T + 120 }],
    },
    { uin: 3, name: 'C', content: '第二条评论', create_time: T + 180 },
  ],
};

const fakePage = {
  bringToFront: async () => {},
  evaluate: async () => 'Mozilla/5.0 stub',
};
const deps = {
  openSession: async () => ({
    injected: 1,
    context: { stub: true },
    browser: { version: () => 'StubChrome/1.0', close: async () => {} },
    saveCookies: async () => 1,
  }),
  ensureLoggedIn: async () => ({ page: fakePage, uin: '10001' }),
  api: {
    cookiesFromRuntime: () => ({ p_skey: 'stub' }),
    fetchFeedIndex: async () => ({ items: [rawItem], total: 1, pages: 1, complete: true }),
    fetchFeedDetail: async () => rawDetail,
  },
  captureDetail: async (context, cfg, item, file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from('fake-detail-png'));
    return {
      ok: true, parsed: { text: 'DOM 文本', postedTime: null, postedAt: null, postedAtRaw: null },
      comments: [], commentsState: 'complete', issues: [], mismatch: false,
    };
  },
  shotItem: async (frame, feedId, file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from('fake-card-png'));
  },
  shotFullpage: async (page, file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from('fake-fullpage-png'));
    return { bytes: 17 };
  },
  downloadImages: async () => ({ files: [], issues: [] }),
};

async function runStub(runtimeDir) {
  fs.writeFileSync(path.join(runtimeDir, 'cookies.json'), JSON.stringify([
    { name: 'p_skey', value: 'stub', domain: '.qzone.qq.com', path: '/' },
  ]), 'utf8');
  return runCapture({
    sections: ['feed'], mode: 'fresh', uin: '10001', limit: 1, slow: 0.01,
    runtimeDir, deps, shouldStop: () => false,
  });
}

module.exports = { runStub };
if (require.main === module) {
  runStub(process.env.QZ_RUNTIME_DIR).then((result) => console.log('RESULT:' + JSON.stringify(result)))
    .catch((e) => { console.error(e && e.stack || e); process.exit(1); });
}
