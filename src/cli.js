#!/usr/bin/env node
'use strict';
const path = require('path');
const { RUNTIME_DIR } = require('./config');
const settings = require('./store/settings');
const { createLogger } = require('./util/log');
const { openUrl } = require('./util/open');
const { nowIso, dateStamp } = require('./util/time');
const { version: VERSION } = require('../package.json');

const USAGE = `用法: qzshot [命令] [选项]

命令:
  qzshot / qzshot web [--port N] [--no-open] [--token 令牌]   启动本地 Web 控制台（默认自动打开浏览器）
  qzshot start [--port N] [--no-open] [--token 令牌]          同 web
  qzshot login [--ephemeral]                                  弹出 Chrome 扫码，自动识别并保存 QQ 号
  qzshot logout                                               清除已保存登录态
  qzshot run [--section all|feed|album|board] [--mode incremental|fresh|detail]
             [--limit N] [--slow 倍率] [--album-mode full|cover|info] [--no-export]
                                                              开始存档（结束后默认自动导出）
  qzshot export [--formats zip,single,json]                   导出已有存档（默认 settings，再默认 zip）
  qzshot help | --help | -h                                   显示帮助
  qzshot --version                                            显示版本号

选项说明:
  web / start:
    --port N          指定监听端口（默认 0，自动选择空闲端口）
    --no-open         启动后不自动打开浏览器
    --token 令牌      可选，指定访问令牌（默认随机生成）
  login:
    --ephemeral       仅本次登录，不保存登录态与 QQ 号
  run:
    --section         采集分区，可多次指定或逗号分隔：feed、album、board、all（默认 all）
    --mode            采集模式：incremental 增量（默认）、fresh 重新采集全部、detail 只补说说详情、
                      retry 只补上次未完整的项（旧数据 legacy 不参与）
    --limit N         本次最多处理 N 条（正整数，默认不限）
    --slow 倍率       放大停顿时间（正数，默认 1）
    --album-mode      相册策略：full 全部信息与全部原图（默认）、cover 仅封面与信息、info 仅信息
    --no-export       本次结束后不自动导出
  export:
    --formats         逗号分隔的导出格式：zip 文件夹版（默认）、single 单文件 HTML、json 存档数据
  logout:
    无选项

示例:
  qzshot                                   启动 Web 控制台
  qzshot web --port 8080 --no-open
  qzshot start
  qzshot login
  qzshot logout
  qzshot run --section feed,album --mode fresh --limit 20 --slow 2
  qzshot run --section all --album-mode cover --no-export
  qzshot run --mode retry
  qzshot export --formats zip,single,json
`;

const SECTIONS = ['feed', 'album', 'board'];
const MODES = ['incremental', 'fresh', 'detail', 'retry'];
const ALBUM_MODES = ['full', 'cover', 'info'];
const FORMATS = ['zip', 'single', 'json'];

const ALL_FLAGS = new Set([
  'port', 'no-open', 'token', 'ephemeral',
  'section', 'mode', 'limit', 'slow', 'album-mode', 'no-export',
  'formats',
]);
const BOOLEAN_FLAGS = new Set(['no-open', 'ephemeral', 'no-export']);
const MULTI_FLAGS = new Set(['section']);

const COMMAND_SPECS = {
  web: { booleans: ['no-open'], values: ['port', 'token'] },
  login: { booleans: ['ephemeral'], values: [] },
  logout: { booleans: [], values: [] },
  run: {
    booleans: ['no-export'],
    values: ['section', 'mode', 'limit', 'slow', 'album-mode'],
    multi: ['section'],
  },
  export: { booleans: [], values: ['formats'] },
};

function flagError(message) {
  const err = new Error(message);
  err.exitCode = 40;
  return err;
}

function toCamel(key) {
  return key.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
}

/**
 * 解析 `--key value`、`--key=value`、`--flag`（布尔）。
 * spec 可选：{ booleans: ['no-open'], values: ['port'], multi: ['section'] }；
 * 省略时接受全部已定义选项。
 */
function parseFlags(argv, spec) {
  const allowed = spec
    ? new Set([...(spec.booleans || []), ...(spec.values || [])])
    : ALL_FLAGS;
  const booleans = spec ? new Set(spec.booleans || []) : BOOLEAN_FLAGS;
  const multi = new Set((spec && spec.multi) || [...MULTI_FLAGS]);
  const list = Array.isArray(argv) ? argv.slice() : [];
  const out = {};

  for (let i = 0; i < list.length; i++) {
    const token = list[i];
    if (typeof token !== 'string' || !token.startsWith('--') || token === '--') {
      throw flagError(`未知参数：${String(token)}`);
    }
    const body = token.slice(2);
    const eq = body.indexOf('=');
    const key = eq >= 0 ? body.slice(0, eq) : body;
    const inline = eq >= 0 ? body.slice(eq + 1) : undefined;
    if (!key || !allowed.has(key)) throw flagError(`未知选项：--${key || body}`);
    const name = toCamel(key);

    if (booleans.has(key)) {
      let value = true;
      if (inline !== undefined) {
        if (inline === 'true' || inline === '1') value = true;
        else if (inline === 'false' || inline === '0') value = false;
        else throw flagError(`选项 --${key} 是开关，不接受取值：${inline}`);
      }
      out[name] = value;
      continue;
    }

    let value;
    if (inline !== undefined) {
      value = inline;
    } else {
      const next = list[i + 1];
      if (next === undefined || (typeof next === 'string' && next.startsWith('--'))) {
        throw flagError(`选项 --${key} 缺少取值`);
      }
      value = next;
      i++;
    }

    if (multi.has(key)) {
      if (out[name] === undefined) out[name] = value;
      else if (Array.isArray(out[name])) out[name].push(value);
      else out[name] = [out[name], value];
    } else {
      out[name] = value;
    }
  }
  return out;
}

function parsePort(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw flagError(`选项 --port 无效：${raw}（应为 0–65535 的整数）`);
  }
  return n;
}

function parseSections(raw) {
  if (raw === undefined) return SECTIONS.slice();
  const items = Array.isArray(raw) ? raw : [raw];
  const picked = [];
  for (const item of items) {
    for (const piece of String(item).split(',')) {
      const name = piece.trim();
      if (!name) continue;
      if (name === 'all') {
        for (const s of SECTIONS) if (!picked.includes(s)) picked.push(s);
        continue;
      }
      if (!SECTIONS.includes(name)) {
        throw flagError(`选项 --section 无效：${name}（可选：feed、album、board、all）`);
      }
      if (!picked.includes(name)) picked.push(name);
    }
  }
  if (!picked.length) {
    throw flagError('选项 --section 无效：至少指定一个分区（可选：feed、album、board、all）');
  }
  return picked;
}

function parseMode(raw) {
  if (!MODES.includes(raw)) {
    throw flagError(`选项 --mode 无效：${raw}（可选：${MODES.join('、')}）`);
  }
  return raw;
}

function parsePositiveInt(raw, flag) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw flagError(`选项 --${flag} 无效：${raw}（应为正整数）`);
  }
  return n;
}

function parsePositiveNumber(raw, flag) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw flagError(`选项 --${flag} 无效：${raw}（应为正数）`);
  }
  return n;
}

function parseAlbumMode(raw) {
  if (!ALBUM_MODES.includes(raw)) {
    throw flagError(`选项 --album-mode 无效：${raw}（可选：${ALBUM_MODES.join('、')}）`);
  }
  return raw;
}

function parseFormats(raw) {
  const picked = [];
  for (const piece of String(raw).split(',')) {
    const name = piece.trim();
    if (!name) continue;
    if (!FORMATS.includes(name)) {
      throw flagError(`导出格式无效：${name}（可选：${FORMATS.join('、')}）`);
    }
    if (!picked.includes(name)) picked.push(name);
  }
  if (!picked.length) {
    throw flagError(`导出格式无效：请至少指定一个格式（--formats zip,single,json）`);
  }
  return picked;
}

function makeRunLogger() {
  const runId = `${dateStamp(nowIso())}-${String(Date.now()).slice(-6)}`;
  return createLogger(path.join(RUNTIME_DIR, '运行日志'), runId);
}

function printExported(exp) {
  console.log('已导出：' + exp.folder);
  for (const f of exp.files || []) {
    console.log(`${f.format}: ${f.path} (${f.bytes} 字节)`);
  }
}

async function cmdWeb(rest = []) {
  const flags = parseFlags(rest, COMMAND_SPECS.web);
  const port = flags.port === undefined ? 0 : parsePort(flags.port);
  const opts = { port, open: !flags.noOpen, openFn: openUrl };
  if (flags.token !== undefined) opts.token = String(flags.token);
  const { startServer } = require('./web/server');
  const s = await startServer(opts);
  console.log('控制台已启动：' + s.url);
  console.log('按 Ctrl+C 退出');
  return await new Promise((resolve) => {
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      process.removeListener('SIGINT', shutdown);
      process.removeListener('SIGTERM', shutdown);
      try { await s.close(); } catch (_) { /* 关闭失败不阻塞退出 */ }
      resolve(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
}

async function cmdLogin(rest = []) {
  const flags = parseFlags(rest, COMMAND_SPECS.login);
  const { loginAndSave } = require('./session/auth');
  const log = createLogger(path.join(RUNTIME_DIR, '运行日志'), 'login-' + Date.now());
  const r = await loginAndSave({
    log,
    onProgress: ({ msg }) => { if (msg) console.log(msg); },
    ephemeral: Boolean(flags.ephemeral),
  });
  console.log('登录成功：QQ ' + r.uin);
  return 0;
}

async function cmdLogout(rest = []) {
  parseFlags(rest, COMMAND_SPECS.logout);
  const { logout } = require('./session/auth');
  logout(RUNTIME_DIR);
  console.log('已清除登录态');
  return 0;
}

async function cmdRun(rest = []) {
  const flags = parseFlags(rest, COMMAND_SPECS.run);
  const saved = settings.load();
  const sections = parseSections(flags.section);
  const mode = flags.mode === undefined ? 'incremental' : parseMode(flags.mode);
  const limit = flags.limit === undefined ? undefined : parsePositiveInt(flags.limit, 'limit');
  const slow = flags.slow === undefined ? saved.slow : parsePositiveNumber(flags.slow, 'slow');
  const albumMode = flags.albumMode === undefined ? saved.albumMode : parseAlbumMode(flags.albumMode);
  const noExport = Boolean(flags.noExport);

  const { runCapture } = require('./core/capture');
  const { mergeRunExport, exitCodeForReport } = require('./core/exit-code');
  const { finalizeReport, writeReport } = require('./core/report');
  const log = makeRunLogger();
  let stopping = false;
  const onSignal = () => {
    if (stopping) process.exit(130);
    stopping = true;
    console.log('正在停止…');
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    const res = await runCapture({
      sections,
      mode,
      limit,
      slow,
      albumMode,
      logger: log,
      onProgress: ({ pct, msg }) => console.log(`[${pct ?? 0}%] ${msg || ''}`),
      // 规格 §5.4：终端也要看得见冷却/重试，别让用户对着静止的进度条猜。
      onEvent: (ev) => {
        if (!ev || typeof ev !== 'object') return;
        const secs = Math.round((Number(ev.waitMs) || 0) / 1000);
        if (ev.event === 'cooldown_start') console.log(`[冷却] 触发访问限制，等待 ${secs} 秒（第 ${ev.cooldownIndex || 1} 次）`);
        else if (ev.event === 'cooldown_end') console.log('[冷却] 结束，继续');
        else if (ev.event === 'retry') console.log(`[重试] 第 ${ev.attempt} 次（${ev.kind || '未知'}），等待 ${secs} 秒`);
      },
      shouldStop: () => stopping,
    });

    const report = res.report || null;
    let exp = null;
    if (!noExport) {
      const current = settings.load();
      if (current.autoExport) {
        const { exportArchive } = require('./export/index');
        try {
          exp = await exportArchive({ formats: current.exportFormats, log });
          printExported(exp);
        } catch (e) {
          console.error('导出失败：' + ((e && e.message) || e));
          if (report) {
            report.exportStatus = 'failed';
            report.export = { status: 'failed', errors: [{ message: String((e && e.message) || e) }], formats: {} };
          }
        }
      }
    }

    // 返回码从报告派生：partial/blocked/login_required 各有独立码，脚本才能分流。
    let code = 0;
    if (report) {
      if (exp) mergeRunExport(report, exp);
      report.cancelled = Boolean(res.stopped || stopping);
      if (report.cancelled) {
        report.capture = { ...(report.capture || {}), execution: 'stopped', stopReason: 'cancelled' };
      }
      finalizeReport(report, {});
      try { writeReport(RUNTIME_DIR, report); } catch (_) { /* 报告落盘失败不影响退出码 */ }
      code = exitCodeForReport(report);
    } else if (res.stopped || stopping) {
      code = 130;
    }
    if (res.stopped || stopping) console.log('已停止');

    const s = res.stats || {};
    console.log(
      `统计：说说 ${s.feed ?? 0} 条，详情 ${s.detail ?? 0} 条，相册 ${s.album ?? 0} 个，`
      + `照片 ${s.photos ?? 0} 张，留言 ${s.board ?? 0} 条，失败 ${s.failed ?? 0} 条，`
      + `跳过 ${s.skipped ?? 0} 条`,
    );
    console.log('日志文件：' + (res.logFile || log.file || '无'));
    return code;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

async function cmdExport(rest = []) {
  const flags = parseFlags(rest, COMMAND_SPECS.export);
  const saved = settings.load();
  const formats = flags.formats === undefined ? saved.exportFormats : parseFormats(flags.formats);
  const { exportArchive } = require('./export/index');
  let exp;
  try {
    exp = await exportArchive({ formats });
  } catch (e) {
    if (e && e.code === 'EMPTY') {
      console.error(e.message || '没有可导出的存档数据，请先开始存档');
      return 40;
    }
    throw e;
  }
  printExported(exp);
  if (exp.status === 'failed') return 40;
  if (exp.status === 'partial') return 21;
  return 0;
}

function hasHelp(rest) {
  return rest.includes('--help') || rest.includes('-h');
}

function describeError(err) {
  const raw = String((err && err.message) || err || '');
  if (/has been closed|Target closed|browser has been closed/i.test(raw)) {
    return {
      message: 'Chrome 窗口被关闭了。已完成的条目都已保存，重新运行同一条命令会从断点继续。',
      exitCode: 30,
    };
  }
  if (err && err.code === 'EMPTY') {
    return { message: '没有可导出的存档数据，请先开始存档', exitCode: 40 };
  }
  if (err && Number.isFinite(err.exitCode) && err.exitCode) {
    return { message: raw || '未知错误', exitCode: err.exitCode };
  }
  if (err && err.code === 'CANCELLED') {
    return { message: raw || '操作已取消', exitCode: 130 };
  }
  return { message: raw || '未知错误', exitCode: 40 };
}

async function main(argv) {
  const args = Array.isArray(argv) ? argv.slice() : process.argv.slice(2);
  const cmd = args[0];
  const rest = args.slice(1);

  if (cmd === undefined) return cmdWeb([]);
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(USAGE);
    return 0;
  }
  if (cmd === '--version' || cmd === '-v') {
    console.log(VERSION);
    return 0;
  }
  if (cmd === 'web' || cmd === 'start') {
    if (hasHelp(rest)) { console.log(USAGE); return 0; }
    return cmdWeb(rest);
  }
  if (cmd === 'login' || cmd === 'logout' || cmd === 'run' || cmd === 'export') {
    if (hasHelp(rest)) { console.log(USAGE); return 0; }
    if (cmd === 'login') return cmdLogin(rest);
    if (cmd === 'logout') return cmdLogout(rest);
    if (cmd === 'run') return cmdRun(rest);
    return cmdExport(rest);
  }
  console.error(`未知命令：${cmd}（输入 qzshot --help 查看帮助）`);
  console.log(USAGE);
  return 40;
}

if (require.main === module) {
  main().then((code) => process.exit(code || 0)).catch((err) => {
    const info = describeError(err);
    console.error('失败: ' + info.message);
    process.exit(info.exitCode);
  });
}

module.exports = { main, parseFlags, USAGE };
