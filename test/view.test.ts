import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { View, diffViews } from '../src/view.ts';
import type { RawSnap } from '../src/view.ts';
import { formatAct, formatReply, isSave, parseReply } from '../src/protocol.ts';

const raw = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/snap/${f}.json`, import.meta.url), 'utf8'));
const view = (f: string) => new View(raw(f));

test('a web form: fields, dropdown, radios and the button, without duplicate labels', () => {
  const v = view('safari-signup');
  const t = v.render();
  for (const k of ['[Field:Full name]', '[Field:Email]', '[Dropdown:Country] = "Choose…"', '[Radio:Team] (off)', '[Checkbox:Send me the newsletter] (on)', '[Button:Create account]', '[Field:Address bar]']) assert.ok(t.includes(k), k);
  assert.ok(!t.includes('"Full name"'), 'label repeated as text');
  assert.ok(t.length < 900);
});

test('table rows are one line with their cells', () => {
  assert.ok(view('safari-contacts').render().includes('row: Maya Chen | 555-201-3344 | Austin | Sales'));
  const f = view('finder').render();
  assert.match(f, /\[Row:notes\.txt\] .*31 bytes \| Plain Text/);
  assert.ok(f.includes('[Row:Desktop] [Row:Documents]'));
});

test('a sheet hides the window behind it', () => {
  const v = view('notes');
  assert.equal(v.dialog, true);
  assert.ok(v.resolve('Button:Continue'));
});

test('text areas show their lines, the selection and the focus', () => {
  const t = view('textedit').render();
  assert.ok(t.includes('[TextArea] (4 chars selected on line 5)\n| Shopping list\n| butter'));
  assert.ok(t.includes('Focus: [TextArea]'));
});

test('names resolve exactly, by bare name, by case and by a unique start', () => {
  const v = view('safari-signup');
  assert.equal(v.resolve('Field:Email')?.role, 'AXTextField');
  assert.equal(v.resolve('[Email]')?.key, 'Field:Email');
  assert.equal(v.resolve('button:create account')?.key, 'Button:Create account');
  assert.equal(v.resolve('Checkbox:Send me')?.key, 'Checkbox:Send me the newsletter');
  assert.equal(v.resolve('Button:Delete'), undefined);
});

test('a diff carries only what changed', () => {
  const a = view('safari-signup');
  const r = raw('safari-signup');
  r.els.find((e: any) => e.l === 'Email' || e.t === 'Email').v = 'a@b.co';
  r.els.find((e: any) => e.t === 'Team' || e.l === 'Team').on = 1;
  const d = diffViews(a, new View(r));
  assert.deepEqual(d.lines, ['~ [Field:Email] = "a@b.co"', '~ [Radio:Team] (on) (was off)']);
  assert.equal(diffViews(a, view('safari-signup')).changes, 0);
});

test('replies: a thought and several actions', () => {
  const v = view('safari-signup');
  const r = parseReply('think: fill the form\ntype [Field:Full name] Maya Chen\ntype [Dropdown:Country] Chile\nclick [Radio:Team]\n! click [Button:Create account]', v);
  assert.equal(r.think, 'fill the form');
  assert.deepEqual(r.acts.map((a) => [a.do, a.target, a.text, a.ask]), [
    ['type', 'Field:Full name', 'Maya Chen', false], ['type', 'Dropdown:Country', 'Chile', false], ['click', 'Radio:Team', undefined, false], ['click', 'Button:Create account', undefined, true],
  ]);
  assert.equal(formatReply(r.think, r.acts), 'think: fill the form\ntype [Field:Full name] Maya Chen\ntype [Dropdown:Country] Chile\nclick [Radio:Team]\n! click [Button:Create account]');
});

test('replies: text without a target, escapes, several lines, keys, menus, drag, open', () => {
  assert.equal(parseReply('type 12*7=', null).acts[0].text, '12*7=');
  assert.equal(parseReply('type [TextArea] one\\ntwo', null).acts[0].text, 'one\ntwo');
  assert.equal(parseReply('type [TextArea] Dear Sam,\n\nthanks for the notes.\nkey cmd+s', null).acts[0].text, 'Dear Sam,\n\nthanks for the notes.');
  assert.deepEqual(parseReply('key cmd+a, delete', null).acts[0].keys, ['cmd+a', 'delete']);
  assert.deepEqual(parseReply('menu File > Export as PDF…', null).acts[0].path, ['File', 'Export as PDF…']);
  assert.deepEqual(parseReply('drag [Row:a.txt] to [Row:Taxes]', null).acts[0], { do: 'drag', target: 'Row:a.txt', to: 'Row:Taxes', ask: false });
  assert.equal(parseReply('open https://example.com', null).acts[0].text, 'https://example.com');
  assert.equal(parseReply('done 84', null).acts[0].text, '84');
});

test('replies: loose formatting still works, and nothing runs after a broken line', () => {
  const r = parseReply('I will save the file.\n- key cmd+s\n2. wait', null);
  assert.equal(r.think, 'I will save the file.');
  assert.deepEqual(r.acts.map((a) => a.do), ['key', 'wait']);
  const b = parseReply('drag [A] somewhere\nclick [Button:OK]', null);
  assert.equal(b.acts.length, 0);
  assert.ok(b.problem);
  assert.ok(parseReply('hello there', null).problem);
});

test('replies: a click with a key held, however it is written', () => {
  for (const line of ['cmd+click [Row:scores.csv]', 'key cmd+click [Row:scores.csv]', 'key cmd+click, [Row:scores.csv]', 'command + click [Row:scores.csv]']) {
    const r = parseReply(`think: add it\n${line}`, null);
    assert.equal(r.acts.length, 1, line);
    assert.deepEqual([r.acts[0].do, r.acts[0].target, r.acts[0].mods, r.acts[0].ask], ['click', 'Row:scores.csv', ['cmd'], false], line);
    assert.equal(formatAct(r.acts[0]), 'cmd+click [Row:scores.csv]');
  }
  assert.deepEqual(parseReply('think: x\nshift+click [Row:a]\nclick [Row:b]', null).acts.map((a) => a.mods), [['shift'], undefined]);
});

test('replies: clicking a dropdown with an option after it chooses the option', () => {
  const r = parseReply('think: x\nclick [Dropdown:Day] Thursday\nclick [Dropdown:Time]\nclick [Button:Add]', null);
  assert.deepEqual(r.acts.map((a) => [a.do, a.target, a.text]), [['type', 'Dropdown:Day', 'Thursday'], ['click', 'Dropdown:Time', undefined], ['click', 'Button:Add', undefined]]);
});

test('replies: a click into a field and the text after it are one action; a second thought goes on', () => {
  const r = parseReply('think: x\ntype [Field:Last] Reyes\nclick [Field:mobile]\ntype 555-1\nclick [Button:Done]', null);
  assert.deepEqual(r.acts.map(formatAct), ['type [Field:Last] Reyes', 'type [Field:mobile] 555-1', 'click [Button:Done]']);
  assert.deepEqual(parseReply('think: x\nclick [Field:a]\ntype [Field:b] hi', null).acts.length, 2);
  assert.deepEqual(parseReply('think: x\ntype [Field:a] hi\nthink: now save\nclick [Button:Save]\n> Done.\nclick [Button:Other]', null).acts.map(formatAct), ['type [Field:a] hi', 'click [Button:Save]']);
});

test('replies: a row and the field in it, copied together, mean the field; dragging a row still names the row', () => {
  assert.deepEqual(parseReply('think: x\ntype [Row:mobile] [Field:mobile] 555-1', null).acts.map(formatAct), ['type [Field:mobile] 555-1']);
  assert.deepEqual(parseReply('think: x\ndrag [Row:a.txt] to [Row:Work]\nclick [Row:a.txt]', null).acts.map(formatAct), ['drag [Row:a.txt] to [Row:Work]', 'click [Row:a.txt]']);
});

test('replies: copying to another Mac', () => {
  const r = parseReply('think: x\ncopy Logic Pro to vm\ncopy "/Library/Audio/Apple Loops" to vm\ncopy ~/Music/Logic/My song.wav to mac\nopen Logic Pro on vm', null);
  assert.deepEqual(r.acts.map((a) => [a.do, a.text, a.to]), [['copy', 'Logic Pro', 'vm'], ['copy', '/Library/Audio/Apple Loops', 'vm'], ['copy', '~/Music/Logic/My song.wav', 'mac'], ['open', 'Logic Pro on vm', undefined]]);
  assert.equal(formatAct(r.acts[0]), 'copy Logic Pro to vm');
});

test('replies: "done" followed by real actions is not done; a closing sentence is just part of the answer', () => {
  const acts = (t: string) => parseReply(t, null).acts.map(formatAct);
  assert.deepEqual(acts('think: x\ndone There are 4 pending orders. Now I\'ll open Finder.\nopen Finder'), ['open Finder']);
  assert.deepEqual(acts('think: x\ndone The file is saved.\nclick [Button:Close]'), ['click [Button:Close]']);
  assert.deepEqual(acts('think: x\ndone The total is 84.\nOpen the document to see the details of it.'), ['done The total is 84. Open the document to see the details of it.']);
  assert.deepEqual(acts('think: x\ndone All saved.'), ['done All saved.']);
});

test('names match whichever quotes are used', () => {
  const raw = { gen: 1, windows: [{ id: 1, title: 'x' }], window: { id: 1, title: 'x' }, menus: [], focused_window: 1, els: [{ d: 0, r: 'Window', i: 0, t: 'x' }, { d: 1, r: 'Button', i: 1, t: 'Don’t Allow' }, { d: 1, r: 'Button', i: 2, t: 'Track 2 “Pressure Drop Bass”' }, { d: 1, r: 'Button', i: 3, t: 'Allow' }] } as unknown as RawSnap;
  const v = new View(raw);
  assert.equal(v.resolve("Button:Don't Allow")?.name, 'Don’t Allow');
  assert.equal(v.resolve('Button:Track 2 "Pressure Drop Bass"')?.name, 'Track 2 “Pressure Drop Bass”');
  assert.equal(v.resolve('Button:Allow')?.name, 'Allow');
});

test('a window with nothing to read is recognised, an ordinary alert is not', () => {
  const win = (els: object[]) => new View({ gen: 1, windows: [{ id: 1, title: 'Untitled - Blender' }], window: { id: 1, title: 'Untitled - Blender' }, menus: [], focused_window: 1, els: [{ d: 0, r: 'Window', i: 0, t: 'Untitled - Blender' }, ...els] } as unknown as RawSnap);
  assert.equal(win([{ d: 1, r: 'StaticText', i: 1, v: 'Untitled - Blender' }]).opaque, true);
  assert.equal(win([{ d: 1, r: 'StaticText', i: 1, v: 'Do you want to save?' }, { d: 1, r: 'Button', i: 2, t: 'Save' }]).opaque, false);
  assert.equal(win([{ d: 1, r: 'StaticText', i: 1, v: 'Loading the project' }]).opaque, false);
});

test('a double click on something seen in a picture is an action of its own', () => {
  const r = parseReply('think: open the folder\ndouble_click_at the folder called test', null);
  assert.deepEqual([r.acts[0].do, r.acts[0].twice, r.acts[0].text], ['click_at', true, 'the folder called test']);
  assert.equal(formatAct(r.acts[0]), 'double_click_at the folder called test');
  assert.equal(formatAct(parseReply('click_at the blue button', null).acts[0]), 'click_at the blue button');
});

test('a menu path without its arrow still works', () => {
  const v = view('textedit'), menu = v.raw.menus.find((m) => m === 'File')!;
  assert.deepEqual(parseReply(`menu ${menu} Save As…`, v).acts[0].path, ['File', 'Save As…']);
  assert.deepEqual(parseReply('menu File > Save As…', v).acts[0].path, ['File', 'Save As…']);
  assert.deepEqual(parseReply('menu File', v).acts[0].path, ['File']);
});

test('saving is recognised, whichever way it is asked for', () => {
  const act = (line: string) => parseReply(line, null).acts[0];
  for (const l of ['key cmd+s', 'key cmd+shift+s', 'menu File > Save', 'menu File > Save As…']) assert.equal(isSave(act(l)), true, l);
  for (const l of ['key cmd+n', 'key s', 'menu File > Open…', 'menu Edit > Saved Searches', 'click [Button:Save]']) assert.equal(isSave(act(l)), false, l);
});

test('an app that is behind about where the cursor is: the text that says it has it counts', () => {
  const r = raw('writer');
  assert.equal(r.els[r.focus].foc, undefined);
  const v = new View(r), t = v.render();
  assert.equal(v.focusedKey, 'TextArea#2');
  assert.equal(t.match(/cursor at the end/g)?.length, 1); // not on every paragraph
});

test('text the model typed is recognised in a view until it and its field are gone', async () => {
  const { typedSnippet, viewShows } = await import('../src/view.ts');
  const win = (els: object[]) => new View({ gen: 1, windows: [{ id: 1, title: 'Greeting 1' }], window: { id: 1, title: 'Greeting 1' }, menus: [], focused_window: 1, els: [{ d: 0, r: 'Window', i: 0, t: 'Greeting 1' }, ...els] } as unknown as RawSnap);
  assert.equal(typedSnippet('One thing at a time'), 'one thing at a time');
  assert.equal(typedSnippet('  Line one\nline two'), 'line one');
  assert.equal(typedSnippet('ok'), ''); // too short to tell apart
  const s = typedSnippet('It’s  done');
  const typed = win([{ d: 1, r: 'StaticText', i: 1, v: 'Text' }, { d: 1, r: 'TextArea', i: 2, v: "It's done", ed: 1 }, { d: 1, r: 'Button', i: 3, t: 'Close' }]);
  const removed = win([{ d: 1, r: 'StaticText', i: 1, v: 'Add actions from the right to create a shortcut.' }]);
  assert.equal(viewShows(typed, s), true);
  assert.equal(viewShows(removed, s), false);
  assert.ok(typed.els.some((e) => e.key === 'TextArea') && !removed.els.some((e) => e.key === 'TextArea'));
});
