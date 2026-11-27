/**
 * 二维码：文本 → 矩阵 → PNG
 * 只把公开分享链接编码进去，不涉及任何 Cookie。
 */

import zlib from 'node:zlib';
import qrcode from './vendor/qrcode.mjs';

// 上游默认把 charCode 截到低 8 位（Latin-1），中文会丢字节。
// 这里统一按 UTF-8 编码，保证带中文参数的链接也能扫出原文。
qrcode.stringToBytes = s => Array.from(Buffer.from(String(s), 'utf8'));

const MAX_TEXT = 512;

/** 返回 0/1 矩阵（1 = 深色模块） */
export function qrMatrix(text, { ec = 'M', typeNumber = 0 } = {}) {
  const s = String(text || '');
  if (!s) throw new Error('二维码内容为空');
  if (Buffer.byteLength(s, 'utf8') > MAX_TEXT) throw new Error('二维码内容过长');

  const qr = qrcode(typeNumber, ec);
  qr.addData(s);
  qr.make();

  const n = qr.getModuleCount();
  const rows = new Array(n);
  for (let r = 0; r < n; r++) {
    const row = new Uint8Array(n);
    for (let c = 0; c < n; c++) row[c] = qr.isDark(r, c) ? 1 : 0;
    rows[r] = row;
  }
  return rows;
}

/* ------------------------------ PNG ------------------------------ */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, tail]);
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 8 位灰度、无隔行、filter=0，足够画二维码而且体积小 */
function encodeGray(width, height, pixels) {
  const stride = width + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    pixels.copy(raw, y * stride + 1, y * width, (y + 1) * width);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // color type: grayscale
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  return Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * 生成二维码 PNG。
 * @param {string} text 任意文本（本项目只传公开分享链接）
 * @param {{size?:number, margin?:number, ec?:'L'|'M'|'Q'|'H'}} opts
 *   size 为目标边长（像素），实际尺寸会取整到模块倍数，可能略小
 */
export function qrPng(text, { size = 240, margin = 4, ec = 'M' } = {}) {
  const m = qrMatrix(text, { ec });
  const n = m.length;

  const box = Math.max(64, Math.min(Math.round(Number(size) || 240), 600));
  const pad = Math.max(0, Math.min(Math.round(Number(margin) ?? 4), 16));
  const scale = Math.max(1, Math.floor((box - pad * 2) / n));
  const dim = n * scale + pad * 2;

  // 白底：0xFF
  const px = Buffer.alloc(dim * dim, 0xff);

  for (let r = 0; r < n; r++) {
    const row = m[r];
    for (let c = 0; c < n; c++) {
      if (!row[c]) continue;
      const x0 = pad + c * scale;
      const y0 = pad + r * scale;
      for (let y = 0; y < scale; y++) {
        const off = (y0 + y) * dim + x0;
        px.fill(0x00, off, off + scale);
      }
    }
  }

  return { png: encodeGray(dim, dim, px), size: dim, modules: n, scale };
}

/** 只允许公开 http(s) 链接，避免把接口当任意内容渲染器 */
export function isEncodableUrl(s) {
  try {
    const u = new URL(String(s || ''));
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.href.length <= MAX_TEXT;
  } catch {
    return false;
  }
}