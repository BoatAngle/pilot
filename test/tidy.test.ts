import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { images, madeSince, tidy } from '../gym/tidy.ts';
import { spread } from '../src/app.ts';
import { View } from '../src/view.ts';

test('only disk images from the home folder are taken away', () => {
  const info = `framework : 1\n${'='.repeat(48)}\nimage-path      : /Users/example/Desktop/Archive708.dmg\nwriteable : true\n/dev/disk6\tGUID_partition_scheme\n/dev/disk7s1\t4150\t/Volumes/Archive196\n${'='.repeat(48)}\nimage-path      : /System/Library/AssetsV2/x.dmg\n/dev/disk4\tGUID\n`;
  assert.deepEqual(images(info, '/Users/example'), [{ file: '/Users/example/Desktop/Archive708.dmg', dev: '/dev/disk6' }]);
});

test('only what was made since practice began counts as left over', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tidy-'));
  writeFileSync(join(d, 'mine.txt'), 'x'); await new Promise((r) => setTimeout(r, 30));
  const since = Date.now(); await new Promise((r) => setTimeout(r, 30));
  writeFileSync(join(d, 'made.txt'), 'x'); writeFileSync(join(d, '.hidden'), 'x');
  assert.deepEqual(madeSince(d, since), [join(d, 'made.txt')]);
  rmSync(d, { recursive: true });
});

test('tidying refuses to run on a real Mac', async () => {
  if (process.env.PILOT_GYM_VM === '1') return;
  await assert.rejects(tidy(() => '', async () => {}, Date.now(), '/nowhere'), /never on this one/);
});

const snap = (els: any[]) => ({ gen: 1, els: els.map((e, i) => ({ i, ...e })), windows: [{ id: 1, title: 'w' }], window: { id: 1, title: 'w', x: 0, y: 0, w: 900, h: 600 }, menus: [], focused_window: 1 }) as any;

test('text that landed in another element than the one it was typed into is found', () => {
  const para = (v: string) => ({ d: 1, r: 'TextArea', v, len: v.length });
  const before = new View(snap([{ d: 0, r: 'Window' }, para('Lunch is served.'), para('The shelves arrive.')]));
  const after = new View(snap([{ d: 0, r: 'Window' }, para('Summer plans'), para('Lunch is served.'), para('The shelves arrive.')]));
  assert.equal(spread(before, 'Summer plans\n').times, 0);
  assert.equal(spread(after, 'Summer plans\n').times, 1);
  assert.equal(spread(after, '').times, 0);
});

test('files in a save dialog are files to click, not fields to type in; one being renamed is a field', () => {
  const f = (name: string, foc?: number) => [{ d: 1, r: 'Group', p: 1, f: [0, 0, 190, 23] }, { d: 2, r: 'Image', f: [0, 0, 16, 16] }, { d: 2, r: 'TextField', ed: 1, v: name, f: [20, 0, 100, 18], ...(foc ? { foc } : {}) }];
  const t = new View(snap([{ d: 0, r: 'Window' }, { d: 1, r: 'StaticText', v: 'Desktop', f: [0, 0, 50, 18] }, ...f('Reports'), ...f('notes.txt')])).render();
  assert.match(t, /\[File:Reports\]/); assert.match(t, /\[File:notes\.txt\]/); assert.doesNotMatch(t, /\[Field/);
  assert.match(new View(snap([{ d: 0, r: 'Window' }, ...f('Reports', 1)])).render(), /\[Field.*= "Reports"/);
});

test('a clickable panel around a list of notes shows each note', () => {
  const row = (y: number, name: string) => [{ d: 3, r: 'Group', f: [214, y, 276, 25] }, { d: 4, r: 'Group', f: [238, y + 4, 33, 17] }, { d: 5, r: 'StaticText', v: name, f: [238, y + 4, 33, 17] }];
  const t = new View(snap([{ d: 0, r: 'Window' }, { d: 1, r: 'WebArea', f: [0, 0, 900, 600] }, { d: 2, r: 'Group', p: 1, f: [214, 110, 276, 400] }, ...row(114, 'Ideas'), ...row(140, 'People')])).render();
  assert.match(t, /\[Group:Ideas\]/); assert.match(t, /\[Group:People\]/); assert.doesNotMatch(t, /Ideas People/);
});

test('a list in a web editor reads as a list, with its empty last line', () => {
  const v = '​\n-\n​ \nKenji\n​\n-\n​ \nAisha\n';
  const t = new View(snap([{ d: 0, r: 'Window' }, { d: 1, r: 'WebArea', f: [0, 0, 900, 600] }, { d: 2, r: 'TextArea', v, len: v.length, f: [0, 0, 500, 300] }])).render();
  assert.ok(t.includes('| - Kenji\n| - Aisha\n| '), t);
});
