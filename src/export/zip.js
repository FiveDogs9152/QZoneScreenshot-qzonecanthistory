'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// 固定 1980-01-01 00:00，保证同样输入得到的 ZIP 字节稳定。
const DOS_TIME = 0;
const DOS_DATE = 0x21;
const UTF8_FLAG = 0x0800;

function asBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data == null) return Buffer.alloc(0);
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  return Buffer.from(data);
}

function normalizeEntryName(entry) {
  const raw = String(entry && entry.name != null ? entry.name : '');
  if (!raw) throw new Error('ZIP 条目名不能为空');
  if (raw.includes('\0')) throw new Error(`ZIP 条目名非法（包含 NUL 字符）：${raw.replace(/\0/g, '\\0')}`);
  if (/^[A-Za-z]:/.test(raw)) throw new Error(`ZIP 条目名非法（不能包含盘符）：${raw}`);
  const name = raw.replace(/\\/g, '/');
  if (name.startsWith('/')) throw new Error(`ZIP 条目名非法（不能以斜杠开头）：${raw}`);
  if (/^[A-Za-z]:/.test(name)) throw new Error(`ZIP 条目名非法（不能包含盘符）：${raw}`);
  if (name.split('/').some((segment) => segment === '..')) {
    throw new Error(`ZIP 条目名非法（不能包含 .. 路径段）：${raw}`);
  }
  return name;
}

function buildZip(entries) {
  if (!Array.isArray(entries)) throw new TypeError('ZIP entries 必须是数组');
  if (entries.length > 0xffff) throw new Error('ZIP 条目过多（不支持 ZIP64）');

  const chunks = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const name = normalizeEntryName(entry);
    const nameBuf = Buffer.from(name, 'utf8');
    if (nameBuf.length > 0xffff) throw new Error('ZIP 条目名过长');
    const isDir = name.endsWith('/');
    const data = isDir ? Buffer.alloc(0) : asBuffer(entry.data);
    const method = data.length ? 8 : 0;
    const compressed = data.length ? zlib.deflateRawSync(data) : data;
    if (data.length > 0xffffffff || compressed.length > 0xffffffff) {
      throw new Error('ZIP 条目过大（不支持 ZIP64）');
    }
    if (offset > 0xffffffff) throw new Error('ZIP 体积过大（不支持 ZIP64）');
    const crc = crc32(data);
    const localOffset = offset;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, compressed);
    offset += local.length + nameBuf.length + compressed.length;

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(UTF8_FLAG, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(DOS_TIME, 12);
    cen.writeUInt16LE(DOS_DATE, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(compressed.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(0, 30);
    cen.writeUInt16LE(0, 32);
    cen.writeUInt16LE(0, 34);
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(isDir ? 0x10 : 0, 38);
    cen.writeUInt32LE(localOffset, 42);
    central.push(cen, nameBuf);
  }

  const centralBuf = Buffer.concat(central);
  if (offset + centralBuf.length > 0xffffffff) throw new Error('ZIP 体积过大（不支持 ZIP64）');

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, centralBuf, eocd]);
}

function writeZip(file, entries) {
  const buf = buildZip(entries);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return buf;
}

/** 仅用于测试：解析本模块生成的 ZIP，返回 [{ name, data }] */
function readZip(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 22) throw new Error('不是有效的 ZIP 文件');
  let eocd = -1;
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP 缺少 EOCD');
  const total = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  const out = [];

  for (let i = 0; i < total; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('ZIP 中央目录损坏');
    }
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new Error('ZIP 中央目录越界');
    }
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('ZIP 本地文件头损坏');
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLen + localExtraLen;
    if (start + compressedSize > buf.length) throw new Error('ZIP 文件数据越界');
    const raw = buf.subarray(start, start + compressedSize);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`不支持的 ZIP 压缩方式：${method}`);
    if (data.length !== size) throw new Error(`ZIP 条目大小不符：${name}`);
    if (crc32(data) !== crc) throw new Error(`ZIP 条目 CRC 不符：${name}`);
    out.push({ name, data });
  }
  return out;
}

module.exports = { buildZip, writeZip, readZip, crc32 };
