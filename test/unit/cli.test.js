'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const CLI_PATH = path.join(ROOT, 'src', 'cli.js');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;
const TEST_PREFIX = path.join(ROOT, 'test') + path.sep;
const pkg = require(path.join(ROOT, 'package.json'));
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

/** 清空本仓库 src/ 与 test/ 下的模块缓存（node_modules 保留），让 CLI 及其 config 按当前 env 重新加载。 */
function clearWorkspaceCache() {
  const isWin = process.platform === 'win32';
  const norm = (p) => (isWin ? p.toLowerCase() : p);
  const srcPrefix = norm(SRC_PREFIX);
  const testPrefix = norm(TEST_PREFIX);
  const nm = norm(`${path.sep}node_modules${path.sep}`);
  for (const key of Object.keys(require.cache)) {
    const resolved = norm(path.resolve(key));
    if (!resolved.startsWith(srcPrefix) && !resolved.startsWith(testPrefix)) continue;
    if (resolved.includes(nm)) continue;
    delete require.cache[key];
  }
}

function applyEnv(env) {
  const saved = {};
  for (const key of Object.keys(env)) {
    saved[key] = process.env[key];
    process.env[key] = env[key];
  }
  return () => {
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
}

function put(root, rel, data) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

/**
 * 建立隔离的临时 runtime/outRoot，设置 QZ_RUNTIME_DIR/QZ_OUT_DIR，
 * 清空 src/test 模块缓存后重新 require cli；用例结束后恢复 env、清缓存并删除临时目录。
 */
function setupCli(t, { empty = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzshot-cli-test-'));
  const runtime = path.join(root, 'runtime');
  const outRoot = path.join(root, 'out');
  fs.mkdirSync(runtime, { recursive: true });
  fs.mkdirSync(outRoot, { recursive: true });

  if (!empty) {
    const dir = 'out/2026/feed/f1';
    put(runtime, `${dir}/meta.json`, JSON.stringify({
      feedId: 'f1',
      uin: '123456',
      postedAt: '2026-11-03T06:09:00+08:00',
      postedAtRaw: '2026年11月3日 6:09',
      text: '测试说说',
      device: 'Test Phone',
      comments: [{ author: 'A', text: '评论' }],
      counts: { like: 1, comment: 1, view: null, forward: 0 },
      artifacts: { card: 'card.png' },
    }));
    put(runtime, `${dir}/card.png`, PNG);
  }

  const restoreEnv = applyEnv({ QZ_RUNTIME_DIR: runtime, QZ_OUT_DIR: outRoot });
  clearWorkspaceCache();
  t.after(() => {
    restoreEnv();
    clearWorkspaceCache();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const cli = require(CLI_PATH);
  return { cli, root, runtime, outRoot };
}

/** 进程内调用 main，捕获 stdout/stderr，并把未捕获错误按入口规则映射成退出码。 */
async function runMain(cli, argv) {
  const stdout = [];
  const stderr = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args) => { stdout.push(args.map(String).join(' ')); };
  console.error = (...args) => { stderr.push(args.map(String).join(' ')); };
  try {
    let code;
    try {
      code = await cli.main(argv);
    } catch (err) {
      const message = String((err && err.message) || err);
      let exitCode = (err && Number.isFinite(err.exitCode) && err.exitCode) || 40;
      if (err && err.code === 'CANCELLED') exitCode = 130;
      stderr.push('失败: ' + message);
      code = exitCode;
    }
    return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

function listDirs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
}

test('--help、-h、help 输出中文帮助并退出 0', async (t) => {
  const { cli } = setupCli(t);
  for (const args of [['--help'], ['-h'], ['help'], ['run', '--help'], ['web', '--help']]) {
    const res = await runMain(cli, args);
    assert.strictEqual(res.code, 0, `${args.join(' ')} 退出码`);
    for (const word of [
      'web', 'start', 'login', 'logout', 'run', 'export', 'help', '--version',
      '--port', '--no-open', '--ephemeral', '--section', '--mode', '--limit', '--slow',
      '--album-mode', '--no-export', '--formats', 'zip,single,json',
    ]) {
      assert.ok(res.stdout.includes(word), `${args.join(' ')} 输出缺少 ${word}`);
    }
    assert.match(res.stdout, /用法/);
    assert.match(res.stdout, /示例/);
    assert.match(res.stdout, /启动本地 Web 控制台/);
    assert.match(res.stdout, /扫码/);
    assert.match(res.stdout, /导出已有存档/);
  }
});

test('未知命令打印中文错误与帮助并退出 40', async (t) => {
  const { cli } = setupCli(t);
  const res = await runMain(cli, ['definitely-not-a-command']);
  assert.strictEqual(res.code, 40);
  assert.match(res.stderr, /未知命令/);
  assert.match(res.stdout, /用法/);
});

test('--version 输出 package.json 版本号', async (t) => {
  const { cli } = setupCli(t);
  const res = await runMain(cli, ['--version']);
  assert.strictEqual(res.code, 0);
  assert.strictEqual(res.stdout.trim(), pkg.version);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);

  const short = await runMain(cli, ['-v']);
  assert.strictEqual(short.code, 0);
  assert.strictEqual(short.stdout.trim(), pkg.version);
});

test('parseFlags 支持取值选项、布尔开关、--key=value 与重复 --section', (t) => {
  clearWorkspaceCache();
  const { parseFlags } = require(CLI_PATH);
  t.after(() => clearWorkspaceCache());
  assert.deepStrictEqual(
    parseFlags(['--section', 'feed', '--no-export']),
    { section: 'feed', noExport: true },
  );
  assert.deepStrictEqual(
    parseFlags(['--section=feed,album', '--mode=fresh', '--limit=5']),
    { section: 'feed,album', mode: 'fresh', limit: '5' },
  );
  assert.deepStrictEqual(
    parseFlags(['--section', 'feed', '--section', 'album']),
    { section: ['feed', 'album'] },
  );
  assert.deepStrictEqual(parseFlags(['--no-export=false']), { noExport: false });
  assert.deepStrictEqual(
    parseFlags(['--no-open', '--port', '8080'], { booleans: ['no-open'], values: ['port'] }),
    { noOpen: true, port: '8080' },
  );
  assert.deepStrictEqual(parseFlags([]), {});
});

test('parseFlags 拒绝未知选项、未知参数与缺失取值（exitCode 40）', (t) => {
  clearWorkspaceCache();
  const { parseFlags } = require(CLI_PATH);
  t.after(() => clearWorkspaceCache());
  const isFlagError = (err) => err && err.exitCode === 40 && /未知选项|未知参数|缺少取值|开关/.test(err.message);
  assert.throws(() => parseFlags(['--bogus']), isFlagError);
  assert.throws(() => parseFlags(['--formats', 'zip', '--wat'], { booleans: [], values: ['formats'] }), isFlagError);
  assert.throws(() => parseFlags(['--bogus'], { booleans: [], values: ['formats'] }), isFlagError);
  assert.throws(() => parseFlags(['--formats'], { booleans: [], values: ['formats'] }), isFlagError);
  assert.throws(() => parseFlags(['positional'], { booleans: [], values: [] }), isFlagError);
  assert.throws(() => parseFlags(['--no-open=yes'], { booleans: ['no-open'], values: [] }), isFlagError);
});

test('src/util/open 导出 openPath/openUrl', () => {
  const open = require('../../src/util/open');
  assert.strictEqual(typeof open.openPath, 'function');
  assert.strictEqual(typeof open.openUrl, 'function');
});

test('export --formats zip 生成时间戳目录与 zip 文件', async (t) => {
  const { cli, outRoot } = setupCli(t);
  const res = await runMain(cli, ['export', '--formats', 'zip']);
  assert.strictEqual(res.code, 0, `stderr: ${res.stderr}\nstdout: ${res.stdout}`);
  assert.match(res.stdout, /已导出：/);
  assert.match(res.stdout, /zip: .*\.zip \(\d+ 字节\)/);

  const dirs = listDirs(outRoot);
  assert.strictEqual(dirs.length, 1);
  assert.match(dirs[0], /^\d{4}-\d{2}-\d{2}_\d{4}(?:-\d+)?$/);
  const folder = path.join(outRoot, dirs[0]);
  assert.ok(res.stdout.includes(folder), 'stdout 应包含导出文件夹路径');
  const files = fs.readdirSync(folder);
  assert.strictEqual(files.length, 1);
  assert.match(files[0], /\.zip$/);
  assert.ok(fs.statSync(path.join(folder, files[0])).size > 0);
});

test('export --formats zip,json 生成 2 个文件', async (t) => {
  const { cli, outRoot } = setupCli(t);
  const res = await runMain(cli, ['export', '--formats', 'zip,json']);
  assert.strictEqual(res.code, 0, `stderr: ${res.stderr}\nstdout: ${res.stdout}`);
  assert.match(res.stdout, /已导出：/);

  const dirs = listDirs(outRoot);
  assert.strictEqual(dirs.length, 1);
  const files = fs.readdirSync(path.join(outRoot, dirs[0])).sort();
  assert.strictEqual(files.length, 2);
  assert.ok(files.some((f) => f.endsWith('.zip')));
  assert.ok(files.some((f) => f.endsWith('.json')));
  assert.match(res.stdout, /zip: .*\.zip \(\d+ 字节\)/);
  assert.match(res.stdout, /json: .*\.json \(\d+ 字节\)/);
});

test('空 runtime 导出返回 40 并提示没有可导出的存档数据', async (t) => {
  const { cli, outRoot } = setupCli(t, { empty: true });
  const res = await runMain(cli, ['export']);
  assert.strictEqual(res.code, 40);
  assert.match(res.stderr, /没有可导出的存档数据/);
  assert.strictEqual(fs.readdirSync(outRoot).length, 0);
});

test('export --formats pdf 返回 40 与中文错误且不写输出', async (t) => {
  const { cli, outRoot } = setupCli(t);
  const res = await runMain(cli, ['export', '--formats', 'pdf']);
  assert.strictEqual(res.code, 40);
  assert.match(res.stderr, /导出格式无效/);
  assert.match(res.stderr, /zip、single、json/);
  assert.strictEqual(fs.readdirSync(outRoot).length, 0);
});

test('run/login/logout 非法参数在启动浏览器前报错（exit 40）', async (t) => {
  const { cli, runtime, outRoot } = setupCli(t);
  const cases = [
    ['run', '--mode', 'bad'],
    ['run', '--limit', '0'],
    ['run', '--limit', '2.5'],
    ['run', '--slow', '-1'],
    ['run', '--slow', 'abc'],
    ['run', '--section', 'nope'],
    ['run', '--album-mode', 'huge'],
    ['run', '--bogus'],
    ['login', '--bogus'],
    ['logout', '--bogus'],
    ['export', '--bogus'],
    ['web', '--port', '99999'],
  ];
  for (const args of cases) {
    const res = await runMain(cli, args);
    assert.strictEqual(res.code, 40, `${args.join(' ')} 退出码（stderr: ${res.stderr}）`);
    assert.match(res.stderr, /无效|未知选项/, `${args.join(' ')} stderr`);
    assert.doesNotMatch(res.stdout, /等待扫码|登录成功|浏览器已启动|正在停止/);
  }
  assert.strictEqual(listDirs(outRoot).length, 0, '非法参数不应产生输出目录');
  assert.ok(!fs.existsSync(path.join(runtime, '运行日志')), '非法参数不应创建运行日志');

  const loaded = Object.keys(require.cache).map((k) => k.replace(/\\/g, '/'));
  assert.ok(!loaded.some((k) => /\/src\/core\/capture\.js$/.test(k)), '非法参数不应加载采集模块');
  assert.ok(!loaded.some((k) => /\/src\/session\/auth\.js$/.test(k)), '非法参数不应加载登录模块');
  assert.ok(!loaded.some((k) => /\/src\/web\/server\.js$/.test(k)), '非法参数不应加载 Web 服务模块');
});
