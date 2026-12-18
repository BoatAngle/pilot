import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stlSize } from '../gym/tasks/apps.ts';
import { inListed } from '../src/app.ts';

test('the size of a shape is read from text and binary STL files', () => {
  const pts = [[0, 0, 0], [70, 0, 0], [70, 20, 5], [0, 20, 5]];
  const tris = [[0, 1, 2], [0, 2, 3]];
  const ascii = `solid x\n${tris.map((t) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${pts[i].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid`;
  assert.deepEqual(stlSize(Buffer.from(ascii)), [70, 20, 5]);
  const b = Buffer.alloc(84 + 50 * tris.length); b.writeUInt32LE(tris.length, 80);
  tris.forEach((t, k) => t.forEach((i, v) => pts[i].forEach((x, a) => b.writeFloatLE(x, 84 + k * 50 + 12 + v * 12 + a * 4))));
  assert.deepEqual(stlSize(b), [70, 20, 5]);
  assert.equal(stlSize(Buffer.from('nothing')), null);
});

test('an item of the menu listed last is found by its name', () => {
  const menu = { path: ['File', 'Export To'], items: ['PDF…', 'Word…', 'EPUB…', 'Plain Text…'] };
  assert.deepEqual(inListed(menu, 'Word…'), ['File', 'Export To', 'Word…']);
  assert.deepEqual(inListed(menu, 'Item:word...'), ['File', 'Export To', 'Word…']);
  assert.equal(inListed(menu, 'Text'), undefined);
  assert.equal(inListed({ path: ['File'], items: ['New…', 'New…'] }, 'New'), undefined);
});
