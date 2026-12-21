'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CancelledError, isCancelledCode } = require('./recovery');

// 规格 §6.3「下载函数」+ §5.1「错误映射」的唯一实现点。
//
// kind 词汇表的关系（与 src/core/recovery.js 的 classifyFailure）：
//   本模块返回的是**结果对象** `{ok:false, kind}`，不是异常；上层把它转成错误
//   （`code: MEDIA_MISSING | DOWNLOAD_INVALID`）后再交给 classifyFailure 分类。
//   两套词汇表因此**不需要**逐字一致：这里只需给出"上层能无歧义映射"的最小集合。
//   但 501 例外——规格 §5.1 明确把 501 判为 waf_block，若这里退化成 download_invalid，
//   上层会按可重试退避把 WAF 当成普通截断重试 3 次。故 501 返回 kind:'waf_block' 并
//   带上 status，上层应把 status 一并转交 classifyFailure（见报告中的跨文件问题）。
//
// 取消契约：recovery.js 的 sleepAbortable 用**抛 CancelledError**表达取消，本模块用
// **返回布尔**的 shouldStop。两者接线时 shouldStop 会抛 CancelledError，若不识别就会
// 被当成普通异常吞成 network_error/download_invalid。故 catch 最先判定取消码。

const HEAD_BYTES = 64; // 真实 MP4 前面可能有 8–40 字节的 free/skip box，32 不够
const DEFAULT_IMAGE_TIMEOUT_MS = 30000; // 规格 §6.3：普通请求 30 秒
const DEFAULT_VIDEO_TIMEOUT_MS = 300000; // 规格 §6.3：视频默认 300 秒

// 可完整下载的 progressive 视频容器。quicktime(.mov) 可下载但不是 web 播放的
// 主流格式，由调用方决定扩展名。HLS/DASH/MSE 一律不支持（规格 §6.3）。
const PROGRESSIVE_VIDEO = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const VIDEO_FORMATS = new Set(['mp4', 'webm', 'mov']);
const IMAGE_FORMATS = new Set(['jpg', 'png', 'gif', 'webp', 'heic', 'avif']);

// ISO-BMFF 的 ftyp major brand → 容器格式。不在表里的 brand（mp41/mp42/isom/M4V …）
// 一律按 mp4 处理：它们都是 progressive 可下载的 MP4 家族。
const FTYP_BRANDS = new Map([
  ['heic', 'heic'], ['heix', 'heic'], ['hevc', 'heic'], ['heim', 'heic'], ['heis', 'heic'],
  ['mif1', 'heic'], ['msf1', 'heic'],
  ['avif', 'avif'], ['avis', 'avif'],
  ['qt  ', 'mov'],
]);

// 声明成这些类型的一定不是媒体：提前拒绝，避免把整页 WAF HTML 落盘。
const NON_MEDIA_TYPE_RE = /^(text\/|application\/(json|xml|xhtml\+xml|javascript)|image\/svg\+xml)/;

// 与 recovery.js 的 DISK_RE 对齐；这里多一类：写入/改名期间的 IO 错误。
const DISK_RE = /^(ENOSPC|EACCES|EPERM|EROFS|EMFILE|ENFILE|ENOTDIR|ENAMETOOLONG|EISDIR|EIO|EBUSY)$/;

function baseMime(value) {
  return String(value == null ? '' : value).split(';')[0].trim().toLowerCase();
}

function isProgressiveVideo(contentType) {
  return PROGRESSIVE_VIDEO.has(baseMime(contentType));
}

// 按 ISO-BMFF 的 box 链找 ftyp，返回 major brand；不是 ISO-BMFF 返回 null。
// 不能硬查 offset 4：合法 MP4 前面可以有 free/skip/wide 等 box。
function findFtyp(buf) {
  let off = 0;
  while (off + 8 <= buf.length) {
    const type = buf.toString('latin1', off + 4, off + 8);
    if (type === 'ftyp') {
      return buf.length >= off + 12 ? buf.toString('latin1', off + 8, off + 12) : null;
    }
    let size = buf.readUInt32BE(off);
    if (size === 1) {
      if (off + 16 > buf.length) return null;
      size = Number(buf.readBigUInt64BE(off + 8));
    } else if (size === 0) {
      return null; // 延伸到文件末尾的 box：后面不可能再有 ftyp
    }
    if (!Number.isFinite(size) || size < 8) return null; // 防止 size 异常导致死循环
    off += size;
  }
  return null;
}

// 容器魔数嗅探。kind 必须由调用方明确传入（'video' 走视频分支，其它一律走图片分支）；
// 不做"两种都试"，否则一个 ftyp 的 HEIC 会在图片分支里被判成 mp4。
function sniffMedia(buf, kind) {
  if (!buf || typeof buf.length !== 'number' || buf.length < 8) return null;
  if (kind === 'video') {
    const brand = findFtyp(buf);
    if (brand != null) {
      const format = FTYP_BRANDS.get(brand.toLowerCase()) || 'mp4';
      // HEIC/AVIF 是图片容器，混进视频分支说明调用方 kind 传错，不能当 mp4 落盘。
      return format === 'mp4' || format === 'mov' ? format : null;
    }
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
    return null;
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'png';
  const sig = buf.toString('latin1', 0, 6);
  if (sig === 'GIF87a' || sig === 'GIF89a') return 'gif';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  // HEIC/AVIF 与 MP4 共用 ISO-BMFF，靠 ftyp 的 major brand 区分。
  const brand = findFtyp(buf);
  if (brand != null) {
    const format = FTYP_BRANDS.get(brand.toLowerCase());
    return format === 'heic' || format === 'avif' ? format : null;
  }
  return null;
}

// 只接受 "bytes a-b/total" 与 "bytes a-b/*"；"bytes */100" 与任何变形返回 null。
function parseContentRange(value) {
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(value == null ? '' : value).trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = m[3] === '*' ? null : Number(m[3]);
  if (end < start) return null;
  return { start, end, total };
}

// fetch 的 Headers 与手写 mock 的对象都要能读；大小写不敏感。
function headerOf(res, name) {
  const headers = res && res.headers;
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    return value == null ? null : String(value);
  }
  const lower = String(name).toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key] == null ? null : String(headers[key]);
  }
  return null;
}

// content-length 可能是 'abc' / '' / 缺失。只有有限非负数才算"服务器给了长度"，
// 否则按未提供处理（否则 NaN 参与比较会让每次下载都误判截断）。
function parseLength(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function normalizeMaxBytes(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function tempFileFor(targetPath) {
  return `${targetPath}.part-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
}

// refPath 来自页面/归档，可能含换行或超长；写进 message 前压平并截断（规格 §6.3）。
function sanitizeRef(value) {
  return String(value == null ? '' : value).replace(/[\r\n\t]/g, ' ').slice(0, 120);
}

function unlinkQuiet(file) {
  try { fs.unlinkSync(file); } catch (_) { /* 不存在即已清理 */ }
}

// 提前 return 时必须丢弃响应体，否则底层连接会继续把整个大文件拉完。
function discardBody(res) {
  const body = res && res.body;
  if (!body || typeof body.cancel !== 'function') return;
  try {
    const p = body.cancel();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (_) { /* 已消费/已关闭 */ }
}

async function cancelReader(reader) {
  if (!reader || typeof reader.cancel !== 'function') return;
  try { await reader.cancel(); } catch (_) { /* 连接已断 */ }
}

// 原子提交。rename 失败时**不删**临时文件：里面是已完整校验的数据，
// 改名成 .failed 留给人工恢复，否则一次权限抖动就白下整部视频。
function commitTemp(tempPath, targetPath) {
  try {
    fs.renameSync(tempPath, targetPath);
    return { ok: true, kept: null };
  } catch (err) {
    let kept = tempPath;
    try {
      kept = `${targetPath}.failed`;
      fs.renameSync(tempPath, kept);
    } catch (_) {
      kept = tempPath; // 连改名都失败：原样留着
    }
    const code = (err && err.code) || (err && err.message) || 'unknown';
    return { ok: false, kept, message: `写入失败 ${code}，已保留临时文件 ${kept}` };
  }
}

/**
 * 流式下载一个媒体文件到 targetPath。
 *
 * @param {object} opts
 * @param {string} opts.url            带签名/令牌的原始地址（只在内存中使用，不进 message）
 * @param {string} [opts.refPath]      归档内相对引用，仅用于错误信息
 * @param {string} opts.targetPath     最终落盘路径（临时文件写在同一目录）
 * @param {'image'|'video'} [opts.kind='image']
 * @param {Function} [opts.fetchImpl]  注入 fetch（测试用）
 * @param {number} [opts.timeoutMs]    超时；默认图片 30s / 视频 300s
 * @param {number} [opts.maxBytes]     大小上限；非有限正数一律视为"无上限"
 * @param {boolean} [opts.allowUnknownImage=true] 声明类型未知/octet-stream 时是否仍按魔数放行
 * @param {Function} [opts.shouldStop] 取消谓词，每读一块检查一次；抛 CancelledError 等价于 true
 * @param {AbortSignal} [opts.signal]  外部取消信号（规格 §5.2 统一取消信号）
 * @returns {Promise<{ok:true,bytes:number,mime:string,format:string,status:number}
 *   | {ok:false,kind:string,message:string,status?:number}>}
 */
async function downloadMedia(opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const { url, refPath } = options;
  const kind = options.kind === 'video' ? 'video' : 'image';
  const targetPath = options.targetPath;
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch;
  const shouldStop = typeof options.shouldStop === 'function' ? options.shouldStop : null;
  const allowUnknownImage = options.allowUnknownImage !== false;
  const maxBytes = normalizeMaxBytes(options.maxBytes);
  const external = options.signal;

  // targetPath 先校验：path.dirname(undefined) 会抛 TypeError，把调用方的编程错误
  // 变成不可分类的异常。
  if (!targetPath || typeof targetPath !== 'string') {
    return { ok: false, kind: 'download_invalid', message: 'targetPath 缺失或非法' };
  }
  // 带签名/令牌的 URL 只留在内存（规格 §6.3）：message 里绝不能出现原文。
  if (!/^https?:\/\//i.test(String(url == null ? '' : url))) {
    return { ok: false, kind: 'download_invalid', message: '非法媒体 URL（仅接受 http/https）' };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, kind: 'network_error', message: '缺少 fetch 实现' };
  }

  const where = refPath ? `（${sanitizeRef(refPath)}）` : '';
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs)
    : (kind === 'video' ? DEFAULT_VIDEO_TIMEOUT_MS : DEFAULT_IMAGE_TIMEOUT_MS);
  const tempPath = tempFileFor(targetPath);

  const controller = new AbortController();
  // 外部信号合并进本次请求：AbortSignal.any 由 Node 20+ 提供，不手写监听器。
  const externalIsSignal = Boolean(external) && typeof external === 'object'
    && typeof external.addEventListener === 'function' && 'aborted' in external;
  let externalAborted = externalIsSignal ? Boolean(external.aborted) : false;
  let signal = controller.signal;
  if (externalIsSignal) {
    external.addEventListener('abort', () => { externalAborted = true; }, { once: true });
    if (typeof AbortSignal.any === 'function') {
      try { signal = AbortSignal.any([controller.signal, external]); } catch (_) { signal = controller.signal; }
    }
  }
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  if (timer.unref) timer.unref();

  let committed = false; // 已 rename 到 targetPath
  let preserveTemp = false; // rename 失败，临时文件已改名保留
  let totalBytes = 0;
  let reader = null;
  let res = null;

  const fail = (failKind, message, extra = {}) => {
    discardBody(res);
    return { ok: false, kind: failKind, message: message + where, ...extra };
  };

  // shouldStop 的契约是返回布尔，但接线进来的 recovery 侧实现会抛 CancelledError。
  // 抛取消码等价于"该停了"；其它异常照旧上抛，走外层分类。
  const stopped = () => {
    if (!shouldStop) return false;
    try {
      return Boolean(shouldStop());
    } catch (err) {
      if (err instanceof CancelledError || isCancelledCode(err && err.code)) return true;
      throw err;
    }
  };

  // 成功提交；失败时返回 disk_error 并保留数据。
  const commit = () => {
    const result = commitTemp(tempPath, targetPath);
    if (result.ok) {
      committed = true;
      return null;
    }
    preserveTemp = true;
    return fail('disk_error', result.message, { status: Number(res && res.status) || 0 });
  };

  try {
    // 目录创建失败是磁盘/路径问题，不是网络问题。
    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    } catch (err) {
      return fail('disk_error', `创建目录失败 ${(err && err.code) || (err && err.message)}`);
    }

    res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal,
      // 媒体本身已是压缩格式，让服务端别再 gzip：否则 content-length 是压缩后长度，
      // 与实际（解压后）字节数无法比较，且白白多解压一次。
      headers: {
        Accept: kind === 'video' ? 'video/mp4,video/webm;q=0.9,*/*;q=0.1' : 'image/avif,image/webp,image/*,*/*;q=0.5',
        'accept-encoding': 'identity',
      },
    });

    if (!res || typeof res !== 'object') return fail('network_error', '无效的 fetch 响应');
    const status = Number(res.status) || 0;
    if (status <= 0) return fail('network_error', '无效的 HTTP 状态');
    // 规格 §5.1：404/410 与"已删除"归 item_unavailable 的媒体侧等价物 media_missing。
    if (status === 404 || status === 410) return fail('media_missing', `HTTP ${status}`, { status });
    // 规格 §5.1：501 是 WAF 特征，必须保留 waf_block，不能混进可重试的 download_invalid。
    if (status === 501) return fail('waf_block', `WAF 拦截 HTTP 501`, { status });
    // 403 在媒体侧是签名过期/防盗链：重开页面取新地址即可（规格 §6.3），
    // 因此按可重试的 download_invalid 处理，而不是 classifyFailure 的 item_unavailable
    //（后者会把这个媒体标成"已删除"，无法自愈）。
    if (status === 403) return fail('download_invalid', 'HTTP 403 签名或防盗链拒绝', { status });
    if (status !== 200 && status !== 206) return fail('download_invalid', `HTTP ${status}`, { status });

    const mime = baseMime(headerOf(res, 'content-type'));
    let declaredTotal = null;

    // 规格 §6.3：206 只有在 Content-Range 覆盖完整内容、且实际字节数等于 total 时
    // 才等价于 200。这条对图片和视频一视同仁——部分范围返回的是残图，落盘即污染归档。
    if (status === 206) {
      const range = parseContentRange(headerOf(res, 'content-range'));
      if (!range || range.start !== 0 || range.total == null || range.end !== range.total - 1) {
        return fail('download_invalid', '206 范围不完整', { status });
      }
      declaredTotal = range.total;
    }

    if (kind === 'video') {
      if (!isProgressiveVideo(mime)) {
        return fail('media_unsupported', `非渐进视频类型 ${mime || 'unknown'}`, { status });
      }
    } else if (NON_MEDIA_TYPE_RE.test(mime)) {
      return fail('download_invalid', `图片响应为 ${mime}`, { status });
    } else if (!mime.startsWith('image/') && !allowUnknownImage) {
      return fail('download_invalid', `未知图片类型 ${mime || 'unknown'}`, { status });
    }

    // 带非 identity 的 content-encoding 时 content-length 是压缩后长度，undici 会自动
    // 解压（totalBytes 变成原始长度），直接比较必然误判截断 → 不比较长度，改用 fstat 兜底。
    const encoding = baseMime(headerOf(res, 'content-encoding'));
    const compressed = encoding !== '' && encoding !== 'identity';
    const expected = compressed ? null : parseLength(headerOf(res, 'content-length'));
    if (status === 206 && declaredTotal != null && expected != null && expected !== declaredTotal) {
      return fail('download_invalid', `206 段长与总长不一致 ${expected}/${declaredTotal}`, { status });
    }

    reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;

    // 无 ReadableStream 的实现（注入的假 fetch）退化为整块读，仍走同一套校验。
    if (!reader) {
      let buf;
      try {
        buf = Buffer.from(await res.arrayBuffer());
      } catch (err) {
        if (err instanceof CancelledError || isCancelledCode(err && err.code)) {
          return fail('cancelled', '下载已取消', { status });
        }
        if (isAbortError(err) && externalAborted) return fail('cancelled', '下载已取消', { status });
        if (isAbortError(err)) return fail('network_error', `下载超时 ${timeoutMs}ms`, { status });
        return fail('network_error', `读取响应失败：${err && err.message}`, { status });
      }
      // 整块读没有逐块检查点，必须在写盘前补一次：否则"取消"会被静默落盘。
      if (stopped()) return fail('cancelled', '下载已取消', { status });
      totalBytes = buf.length;
      // 先判空再嗅探：空文件的语义是"文件为空"，不是"容器校验失败"（规格 §5.1 两行不同）。
      if (totalBytes === 0) return fail('download_invalid', '文件为空', { status });
      const fmt = sniffMedia(buf, kind);
      if (!fmt) return fail('download_invalid', '容器校验失败', { status });
      if (kind === 'video' && !VIDEO_FORMATS.has(fmt)) return fail('media_unsupported', `不支持视频容器 ${fmt}`, { status });
      if (kind === 'image' && !IMAGE_FORMATS.has(fmt)) return fail('download_invalid', `不支持图片格式 ${fmt}`, { status });
      if (maxBytes != null && totalBytes > maxBytes) return fail('download_invalid', `超过媒体大小上限 ${maxBytes}`, { status });
      if (expected != null && totalBytes !== expected) {
        return fail('download_invalid', `响应截断 ${totalBytes}/${expected}`, { status });
      }
      if (declaredTotal != null && totalBytes !== declaredTotal) {
        return fail('download_invalid', `206 字节数与总长不符 ${totalBytes}/${declaredTotal}`, { status });
      }
      fs.writeFileSync(tempPath, buf);
      const failed = commit();
      if (failed) return failed;
      return { ok: true, bytes: totalBytes, mime, format: fmt, status };
    }

    const fh = fs.openSync(tempPath, 'w');
    let head = Buffer.alloc(0);
    let tooLarge = false;
    let cancelled = false;
    let writtenBytes = -1;
    try {
      for (;;) {
        if (stopped()) { cancelled = true; break; }
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.length) continue;
        totalBytes += value.length;
        if (maxBytes != null && totalBytes > maxBytes) { tooLarge = true; break; }
        if (head.length < HEAD_BYTES) {
          head = Buffer.concat([head, value.subarray(0, HEAD_BYTES - head.length)]);
        }
        // writeSync 允许短写（返回 < 请求长度且不报错）。丢弃返回值就会"报告成功但文件残缺"，
        // 所以必须循环写到写完。
        let offset = 0;
        while (offset < value.length) {
          offset += fs.writeSync(fh, value, offset, value.length - offset);
        }
      }
      // fstat 兜底：内核/文件系统层面的少写不会报错，只有实际大小能证明落盘完整。
      writtenBytes = fs.fstatSync(fh).size;
    } finally {
      // closeSync 抛错会掩盖上面的原始错误（规格 §6.3 的失败优先级）。
      try { fs.closeSync(fh); } catch (_) { /* 已关闭或句柄失效 */ }
    }

    // 提前退出必须显式取消 reader，否则底层连接会继续把大文件拉完。
    if (tooLarge || cancelled) await cancelReader(reader);
    if (cancelled) return fail('cancelled', '下载已取消', { status });
    if (tooLarge) return fail('download_invalid', `超过媒体大小上限 ${maxBytes}`, { status });
    if (totalBytes === 0) return fail('download_invalid', '文件为空', { status });
    if (expected != null && totalBytes !== expected) {
      return fail('download_invalid', `响应截断 ${totalBytes}/${expected}`, { status });
    }
    if (declaredTotal != null && totalBytes !== declaredTotal) {
      return fail('download_invalid', `206 字节数与总长不符 ${totalBytes}/${declaredTotal}`, { status });
    }
    if (writtenBytes !== totalBytes) {
      return fail('download_invalid', `写盘不完整 ${writtenBytes}/${totalBytes}`, { status });
    }

    const format = sniffMedia(head, kind);
    if (!format) return fail('download_invalid', '容器魔数校验失败', { status });
    if (kind === 'video' && !VIDEO_FORMATS.has(format)) return fail('media_unsupported', `不支持视频容器 ${format}`, { status });
    if (kind === 'image' && !IMAGE_FORMATS.has(format)) return fail('download_invalid', `不支持图片格式 ${format}`, { status });

    const failed = commit();
    if (failed) return failed;
    return { ok: true, bytes: totalBytes, mime, format, status };
  } catch (err) {
    // 取消判定必须最先：CancelledError 走的是"用户主动停止"，不是失败。
    if (err instanceof CancelledError || isCancelledCode(err && err.code)) {
      return fail('cancelled', '下载已取消');
    }
    const aborted = isAbortError(err);
    if (aborted && externalAborted) return fail('cancelled', '下载已取消');
    if (aborted) return fail('network_error', `下载超时 ${timeoutMs}ms`);
    if (err && DISK_RE.test(String(err.code || ''))) {
      return fail('disk_error', `写入失败 ${err.code}`);
    }
    // 已写入部分字节后连接中断（undici 抛 TypeError('terminated')）= 截断，不是网络不可达。
    if (totalBytes > 0) return fail('download_invalid', `响应截断，已读 ${totalBytes} 字节`);
    return fail('network_error', `请求失败：${(err && err.message) || err}`);
  } finally {
    clearTimeout(timer);
    // 只有"既没提交、也没保留"才清理临时文件；用标志而不是"unlink 失败就忽略"，
    // 避免把完整数据或成功产物误删。
    // reader 不在这里 cancel——提前退出的分支已各自 cancel；抛异常时流已失效，
    // 再 cancel 只是掩盖真实错误。
    if (!committed && !preserveTemp) unlinkQuiet(tempPath);
  }
}

function isAbortError(err) {
  return Boolean(err) && (err.name === 'AbortError' || err.code === 'ABORT_ERR' || err.name === 'TimeoutError');
}

module.exports = {
  isProgressiveVideo,
  sniffMedia,
  parseContentRange,
  findFtyp,
  downloadMedia,
  // 供上层决定落盘扩展名（计划里的 extFor 可用它替代手写映射）
  PROGRESSIVE_VIDEO,
  DEFAULT_IMAGE_TIMEOUT_MS,
  DEFAULT_VIDEO_TIMEOUT_MS,
  HEAD_BYTES,
};
