'use strict';
/**
 * 打 Windows 绿色包：dist/qzshot/
 *   node.exe            当前 Node 可执行文件（Node >= 24）
 *   启动.bat            双击启动 WebUI 控制台，可带 CLI 参数
 *   说明.txt            最终用户快速说明
 *   app/
 *     src/              源码（含 src/web/public 前端）
 *     config/default.json
 *     package.json
 *     README.md
 *     使用教程.md
 *     node_modules/playwright-core/   唯一运行时依赖（整包）
 *
 * 不打包：config/local.json、test/、scripts/、docs/superpowers/、运行数据/、QQ空间存档/、data/、.dsh-progress/。
 * docs/assets/ 会随 README 复制，保证包内文档的图片可正常查看。
 * 运行时只需系统已安装 Google Chrome。
 *
 * 用法：node scripts/build-dist.js [--help]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist', 'qzshot');
const APP = path.join(DIST, 'app');

const USAGE = [
  '用法：node scripts/build-dist.js [--help]',
  '',
  '生成 Windows 绿色包到 dist/qzshot（先清空旧目录再重建）。',
  '需要本机已执行 npm install（存在 node_modules/playwright-core）。',
].join('\n');

function fail(message) {
  const err = new Error(message);
  err.buildDist = true;
  throw err;
}

function rm(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

function copyDir(src, dst) {
  if (!fs.existsSync(src)) fail(`缺少要复制的目录或文件：${src}`);
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

function listFiles(dir) {
  const files = [];
  const walk = (p) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const child = path.join(p, e.name);
      if (e.isDirectory()) walk(child);
      else if (e.isFile()) files.push(child);
    }
  };
  walk(dir);
  return files;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return;
  }
  if (argv.length > 0) fail(`未知参数：${argv.join(' ')}\n${USAGE}`);

  const playwrightDir = path.join(ROOT, 'node_modules', 'playwright-core');
  if (!fs.existsSync(playwrightDir) || !fs.statSync(playwrightDir).isDirectory()) {
    fail('缺少 node_modules/playwright-core，请先在项目根目录执行 npm install 再构建。');
  }
  for (const required of [
    path.join(ROOT, 'src', 'cli.js'),
    path.join(ROOT, 'src', 'web', 'public', 'index.html'),
    path.join(ROOT, 'src', 'web', 'public', 'app.js'),
    path.join(ROOT, 'config', 'default.json'),
    path.join(ROOT, 'package.json'),
    path.join(ROOT, 'README.md'),
    path.join(ROOT, '使用教程.md'),
    process.execPath,
  ]) {
    if (!fs.existsSync(required)) fail(`缺少要打包的文件：${required}`);
  }

  // 先整个清掉旧产物，避免旧的 config/local.json、旧源码、运行数据等残留
  rm(DIST);
  fs.mkdirSync(APP, { recursive: true });

  // 源码（含前端三件套）
  copyDir(path.join(ROOT, 'src'), path.join(APP, 'src'));
  // 配置：只复制 default.json，绝不复制 local.json
  fs.mkdirSync(path.join(APP, 'config'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'config', 'default.json'), path.join(APP, 'config', 'default.json'));
  // 文档与包描述
  for (const name of ['package.json', 'README.md', '使用教程.md']) {
    fs.copyFileSync(path.join(ROOT, name), path.join(APP, name));
  }
  // README 内引用的品牌图与合成预览截图（运行时不需要，仅保证包内文档可读）
  if (fs.existsSync(path.join(ROOT, 'docs', 'assets'))) {
    copyDir(path.join(ROOT, 'docs', 'assets'), path.join(APP, 'docs', 'assets'));
  }
  // 唯一运行时依赖，整包复制（其内部按相对路径找 driver）
  copyDir(playwrightDir, path.join(APP, 'node_modules', 'playwright-core'));
  // 本机 Node 可执行文件
  fs.copyFileSync(process.execPath, path.join(DIST, 'node.exe'));

  // 启动.bat（CRLF、UTF-8 无 BOM；chcp 65001 后 cmd 按 UTF-8 读取）
  fs.writeFileSync(
    path.join(DIST, '启动.bat'),
    [
      '@echo off',
      'chcp 65001 >nul',
      'setlocal',
      'cd /d "%~dp0app"',
      '"%~dp0node.exe" src\\cli.js %*',
      'set "EXITCODE=%ERRORLEVEL%"',
      'if not "%EXITCODE%"=="0" (',
      '  echo.',
      '  echo 程序退出，退出码：%EXITCODE%',
      ')',
      'pause',
      '',
    ].join('\r\n'),
    { encoding: 'utf8' },
  );

  // 说明.txt（CRLF、UTF-8 无 BOM）
  fs.writeFileSync(
    path.join(DIST, '说明.txt'),
    [
      'QQ 空间截图存档（qzshot）· Windows 绿色版',
      '============================================',
      '',
      '一、怎么用',
      '1. 解压整个 qzshot 文件夹到任意位置（不要只拖出 启动.bat）。',
      '2. 本机需已安装 Google Chrome（绿色包不内置浏览器）。不需要另外安装 Node。',
      '3. 双击 启动.bat：会打开一个黑色控制台窗口并自动打开浏览器进入本地 WebUI 控制台。',
      '   - 控制台窗口运行期间不要关闭；关闭窗口即停止服务。',
      '   - 端口随机；若浏览器没有自动打开，请把控制台里打印的完整地址（含 ?token=...）',
      '     复制到浏览器地址栏打开。',
      '   - 首次使用在「登录」页点击「扫码登录」，用手机 QQ 扫描弹出的 Chrome 窗口里的二维码。',
      '',
      '二、数据放在哪',
      '- 成品输出：QQ空间存档\\<时间戳>\\（每次导出一个独立文件夹，不覆盖旧导出）',
      '- 运行数据：运行数据\\（登录态 cookies.json、浏览器 profile、采集断点、设置、原始素材、运行日志）',
      '- 整个绿色包文件夹可以整体移动/复制；登录态与数据都在包内。',
      '  cookies.json 与 运行数据\\ 含账号登录态和空间数据，请勿外发。',
      '',
      '三、常用参数（在命令行或快捷方式中传给 启动.bat）',
      '  启动.bat                  启动 WebUI 控制台（同 qzshot web）',
      '  启动.bat login            扫码登录',
      '  启动.bat logout           退出登录（清除本机登录态）',
      '  启动.bat run --section all --limit 20 --slow 2 --album-mode full',
      '  启动.bat run --section feed --mode incremental',
      '  启动.bat export --formats zip,single,json',
      '  启动.bat web --port 8080 --no-open',
      '  启动.bat --help           查看完整命令行帮助',
      '  启动.bat --version        查看版本',
      '',
      '四、其他',
      '- 每次运行结束会 pause，按任意键关闭窗口；脚本退出码非 0 时会打印退出码。',
      '- 相册默认「全部信息 + 全部原图」占空间较多，可在 WebUI 中改为仅封面或仅信息。',
      '- 完整说明见 app\\README.md（开发/项目视角）与 app\\使用教程.md（零基础图文步骤）。',
      '',
    ].join('\r\n'),
    { encoding: 'utf8' },
  );

  // 自检：关键交付文件必须存在，且不得混入敏感/开发文件
  const mustExist = [
    'node.exe',
    '启动.bat',
    '说明.txt',
    path.join('app', 'src', 'cli.js'),
    path.join('app', 'src', 'web', 'public', 'index.html'),
    path.join('app', 'src', 'web', 'public', 'app.js'),
    path.join('app', 'src', 'web', 'public', 'style.css'),
    path.join('app', 'config', 'default.json'),
    path.join('app', 'package.json'),
    path.join('app', 'README.md'),
    path.join('app', '使用教程.md'),
    path.join('app', 'node_modules', 'playwright-core', 'package.json'),
  ];
  for (const rel of mustExist) {
    if (!fs.existsSync(path.join(DIST, rel))) fail(`构建自检失败：缺少 ${rel}`);
  }
  const forbidden = [
    path.join('app', 'config', 'local.json'),
    path.join('app', 'test'),
    path.join('app', 'scripts'),
    path.join('app', 'docs', 'superpowers'),
    path.join('app', 'data'),
    path.join('app', '运行数据'),
    path.join('app', 'QQ空间存档'),
  ];
  for (const rel of forbidden) {
    if (fs.existsSync(path.join(DIST, rel))) fail(`构建自检失败：不应存在 ${rel}`);
  }

  const files = listFiles(DIST);
  const totalBytes = files.reduce((sum, f) => sum + fs.statSync(f).size, 0);
  const mb = (totalBytes / 1024 / 1024).toFixed(1);
  console.log(`已生成 ${DIST}`);
  console.log(`文件数：${files.length}，总大小：${mb} MB`);
  console.log('启动：双击 dist\\qzshot\\启动.bat');
}

try {
  main();
} catch (e) {
  if (e && e.buildDist) {
    console.error(`[build-dist] 错误：${e.message}`);
    process.exitCode = 1;
  } else {
    console.error('[build-dist] 构建失败：', e && e.stack ? e.stack : e);
    process.exitCode = 1;
  }
}
