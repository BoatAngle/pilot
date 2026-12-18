// Pictures without any help from macOS. Its own tools decode pictures in hardware that a virtual Mac doesn't have, and
// wait 15 seconds for it every time. Reading, cutting, shrinking and writing a window's picture here takes a moment.
import { constants, deflateSync, inflateSync } from 'node:zlib';

/** Red, green, blue, alpha, row by row. */
export type Pixels = { w: number; h: number; px: Uint8Array };

/** A PNG with 8 bits per colour, with or without alpha; null for anything else. */
export function readPng(b: Buffer): Pixels | null {
  if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47 || b[24] !== 8 || (b[25] !== 6 && b[25] !== 2) || b[28]) return null;
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20), n = b[25] === 6 ? 4 : 3, row = w * n, parts: Buffer[] = [];
  for (let i = 8; i + 12 <= b.length; ) { const len = b.readUInt32BE(i); if (b.toString('latin1', i + 4, i + 8) === 'IDAT') parts.push(b.subarray(i + 8, i + 8 + len)); i += 12 + len; }
  let d: Buffer;
  try { d = inflateSync(Buffer.concat(parts), { finishFlush: constants.Z_SYNC_FLUSH }); } catch { return null; }
  if (d.length < h * (row + 1)) return null;
  const s = new Uint8Array(h * row);
  for (let y = 0; y < h; y++) {
    const f = d[y * (row + 1)], from = y * (row + 1) + 1, to = y * row, up = to - row;
    for (let x = 0; x < row; x++) {
      const v = d[from + x], a = x >= n ? s[to + x - n] : 0, u = y ? s[up + x] : 0;
      if (f === 0) s[to + x] = v;
      else if (f === 1) s[to + x] = v + a;
      else if (f === 2) s[to + x] = v + u;
      else if (f === 3) s[to + x] = v + ((a + u) >> 1);
      else { const c = x >= n && y ? s[up + x - n] : 0, p = a + u - c, pa = Math.abs(p - a), pu = Math.abs(p - u), pc = Math.abs(p - c); s[to + x] = v + (pa <= pu && pa <= pc ? a : pu <= pc ? u : c); }
    }
  }
  if (n === 4) return { w, h, px: s };
  const px = new Uint8Array(w * h * 4);
  for (let i = 0, j = 0; i < s.length; i += 3, j += 4) { px[j] = s[i]; px[j + 1] = s[i + 1]; px[j + 2] = s[i + 2]; px[j + 3] = 255; }
  return { w, h, px };
}

export function cut(p: Pixels, r: { x: number; y: number; w: number; h: number }): Pixels {
  const x = Math.max(0, r.x), y = Math.max(0, r.y), w = Math.min(p.w - x, r.w), h = Math.min(p.h - y, r.h), px = new Uint8Array(w * h * 4);
  for (let i = 0; i < h; i++) px.set(p.px.subarray(((y + i) * p.w + x) * 4, ((y + i) * p.w + x + w) * 4), i * w * 4);
  return { w, h, px };
}

/** Smaller, so that the longest side is at most `max`: every new pixel is the average of the ones it covers. */
export function shrink(p: Pixels, max: number): Pixels {
  const k = Math.max(p.w, p.h) / max;
  if (k <= 1) return p;
  const w = Math.max(1, Math.round(p.w / k)), h = Math.max(1, Math.round(p.h / k)), px = new Uint8Array(w * h * 4), kx = p.w / w, ky = p.h / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x1 = x * kx, x2 = x1 + kx, y1 = y * ky, y2 = y1 + ky;
    let r = 0, g = 0, b = 0, a = 0, t = 0;
    for (let j = Math.floor(y1); j < y2 && j < p.h; j++) for (let i = Math.floor(x1); i < x2 && i < p.w; i++) {
      const part = (Math.min(i + 1, x2) - Math.max(i, x1)) * (Math.min(j + 1, y2) - Math.max(j, y1)), o = (j * p.w + i) * 4;
      r += p.px[o] * part; g += p.px[o + 1] * part; b += p.px[o + 2] * part; a += p.px[o + 3] * part; t += part;
    }
    const o = (y * w + x) * 4; px[o] = r / t + 0.5; px[o + 1] = g / t + 0.5; px[o + 2] = b / t + 0.5; px[o + 3] = a / t + 0.5;
  }
  return { w, h, px };
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

export function writePng(p: Pixels): Buffer {
  const row = p.w * 3, d = Buffer.alloc(p.h * (row + 1)); // what is see-through becomes black; every row as the difference to the one above
  const at = (x: number, y: number, c: number) => { const o = (y * p.w + x) * 4; return (p.px[o + c] * p.px[o + 3] + 127) / 255 | 0; };
  for (let y = 0; y < p.h; y++) { d[y * (row + 1)] = y ? 2 : 0; for (let x = 0; x < p.w; x++) for (let c = 0; c < 3; c++) d[y * (row + 1) + 1 + x * 3 + c] = at(x, y, c) - (y ? at(x, y - 1, c) : 0); }
  const chunk = (type: string, data: Buffer) => { const b = Buffer.concat([Buffer.from(type, 'latin1'), data]), n = Buffer.alloc(4), e = Buffer.alloc(4); n.writeUInt32BE(data.length); e.writeUInt32BE(crc(b)); return Buffer.concat([n, b, e]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(p.w, 0); head.writeUInt32BE(p.h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(d, { level: 3 })), chunk('IEND', Buffer.alloc(0))]);
}
