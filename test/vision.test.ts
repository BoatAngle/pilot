import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxToFrame, parseBox, partOf } from '../src/vision.ts';
import { cut, readPng, shrink, writePng } from '../src/png.ts';
import type { Pixels } from '../src/png.ts';
import { cdpPortFrom } from '../src/cdp.ts';

test('a 0–1000 box maps to a place on the screen', () => {
  const t = boxToFrame([150, 199, 268, 248], { x: 22, y: 61, w: 1200, h: 1167 }); // a 1200x1167-point window at (22,61)
  assert.deepEqual([t.x, t.y, t.w].map(Math.round), [22 + 180, 61 + 232, 142]);
});

test('box parsing accepts the shapes models produce', () => {
  assert.deepEqual(parseBox([1, 2, 3, 4]), [1, 2, 3, 4]);
  assert.deepEqual(parseBox({ x: [10, 20], y: [30, 40] }), [10, 30, 20, 40]);
  assert.deepEqual(parseBox({ x1: 1, y1: 2, x2: 3, y2: 4 }), [1, 2, 3, 4]);
  assert.equal(parseBox([1, 2]), null);
});

test('DevTools clicks only with a throwaway profile', () => {
  assert.deepEqual(cdpPortFrom(['--remote-debugging-port=9333', '--user-data-dir=/tmp/p']), { port: 9333, safe: true });
  assert.deepEqual(cdpPortFrom(['--remote-debugging-port=9333']), { port: 9333, safe: false });
  assert.deepEqual(cdpPortFrom(['--user-data-dir=/tmp/p']), { port: null, safe: true });
});

const paint = (w: number, h: number, f: (x: number, y: number) => number[]): Pixels => { const px = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set(f(x, y), (y * w + x) * 4); return { w, h, px }; };

test('a window squeezed into one picture with its main window is found by the empty strip', () => {
  const mine = { x: 100, y: 30, w: 1060, h: 632 }, main = { x: 0, y: 30, w: 1555, h: 776 };
  const pic = (below: number) => paint(1060, 632, (_x, y) => [9, 9, 9, y > below ? 0 : 255]);
  assert.deepEqual(partOf(pic(529), mine, [main]), { x: 68, y: 0, w: 723, h: 431 });
  assert.equal(partOf(pic(9999), mine, [main]), null); // it fills the picture: it is alone in it
  assert.equal(partOf(pic(529), mine, []), null);
});

test('pictures survive being written and read, cut and shrunk', () => {
  const p = paint(37, 21, (x, y) => [x * 6, y * 11, (x * y) % 256, 255]);
  assert.deepEqual(readPng(writePng(p)), p);
  const c = cut(p, { x: 5, y: 3, w: 10, h: 4 });
  assert.deepEqual([c.w, c.h, ...c.px.subarray(0, 4)], [10, 4, 30, 33, 15, 255]);
  const s = shrink(paint(40, 20, (x) => [x < 20 ? 0 : 200, 0, 0, 255]), 10);
  assert.deepEqual([s.w, s.h, s.px[0], s.px[4 * 9]], [10, 5, 0, 200]);
  assert.equal(shrink(p, 100), p);
  assert.equal(readPng(Buffer.from('not a picture, and long enough to look at')), null);
});
