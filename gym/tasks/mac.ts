// Mac apps beyond the basics (practice VM only): System Settings, Notes, Reminders, Contacts, rich text,
// saving new documents, and organising files. Settings are read back with `defaults`, files from disk.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx, Family, Variant } from '../types.ts';
import { same } from '../types.ts';
import { FIRST, LAST, TODOS } from './web.ts';
import { openFolder } from './finder.ts';
import { AppCtl } from '../../src/app.ts';

const vmOnly = (c: Ctx) => { if (!c.inVm) throw new Error('runs only in the practice VM'); };
const fam = (id: string, app: string, make: (c: Ctx) => Variant, heldOut = false): Family => ({ id: `mac.${id}`, app, heldOut, make(c) { vmOnly(c); return make(c); } });
const tries = async (c: Ctx, f: () => Promise<{ ok: boolean; detail: string }>) => { let r = await f(); for (let i = 0; i < 5 && !r.ok; i++) { await c.sleep(300); r = await f(); } return r; };
const read = (c: Ctx, domain: string, key: string) => { try { return c.sh('defaults', ['read', domain, key]).trim(); } catch { return ''; } };

type Pref = { domain: string; key: string; start: string[]; want: string; say: string[]; hint: string };
const bool = (domain: string, key: string, on: string[], off: string[], hint: string): Pref[] => [
  { domain, key, start: ['-bool', 'false'], want: '1', say: on, hint }, { domain, key, start: ['-bool', 'true'], want: '0', say: off, hint },
];
const DOCK = 'com.apple.dock'; // (The Appearance pane stays blank in this VM, so nothing from it.)
const PREFS: Pref[] = [
  ...bool(DOCK, 'autohide', ['Make the Dock hide automatically.', 'Turn on automatically hiding the Dock.'], ['Stop the Dock from hiding automatically.'], 'click Desktop & Dock in the sidebar, then the "Automatically hide and show the Dock" switch'),
  ...bool(DOCK, 'magnification', ['Turn on Dock magnification.'], ['Turn off Dock magnification.'], 'click Desktop & Dock in the sidebar, then type 60 (or 0 for off) into the Dock Magnification Size slider'),
  ...bool(DOCK, 'show-recents', ['Show suggested and recent apps in the Dock.'], ["Don't show suggested and recent apps in the Dock."], 'click Desktop & Dock, then the "Show suggested and recent apps in Dock" switch'),
  ...bool(DOCK, 'minimize-to-application', ['Make windows minimize into their app icon.'], ['Stop windows from minimizing into the app icon.'], 'click Desktop & Dock, then the "Minimize windows into application icon" switch'),
  { domain: DOCK, key: 'orientation', start: ['-string', 'bottom'], want: 'left', say: ['Put the Dock on the left side of the screen.', 'Move the Dock to the left.'], hint: 'click Desktop & Dock and type Left into the "Position on screen" dropdown' },
  { domain: DOCK, key: 'mineffect', start: ['-string', 'genie'], want: 'scale', say: ['Use the scale effect when minimizing windows.'], hint: 'click Desktop & Dock and type Scale Effect into the "Minimize windows using" dropdown' },
];
const settings = fam('settings', 'System Settings', (c) => {
  const p = c.pick(PREFS);
  return {
    prompt: c.pick(p.say), maxSteps: 9, tags: ['settings', p.key], hint: p.hint,
    async setup(c) {
      await c.quit('System Settings');
      c.sh('defaults', ['write', p.domain, p.key, ...p.start]);
      if (p.domain === DOCK) { try { c.sh('killall', ['Dock']); } catch { /* restarts itself */ } }
      await c.sleep(700);
    },
    check: (c) => tries(c, async () => { const v = read(c, p.domain, p.key); return { ok: v === p.want, detail: `${p.key} is ${v || 'unset'}, want ${p.want}` }; }),
    async cleanup(c) { await c.quit('System Settings'); c.sh('defaults', ['write', p.domain, p.key, ...(PREFS.find((x) => x.key === p.key)!.start)]); },
  };
});

const notes = fam('notes', 'Notes', (c) => {
  const title = `${c.pick(['Packing list', 'Ideas', 'Call notes', 'Recipe', 'Garden plan'])} ${c.int(10, 999)}`, lines = c.some(['passport', 'sunscreen', 'two sweaters', 'ask about pricing', 'plant tomatoes', 'bring the cable', 'half a cup of sugar'], c.int(1, 3));
  return {
    prompt: c.pick([`Make a new note called "${title}" with ${lines.join(', ')}.`, `Write a note titled "${title}" that lists ${lines.join(', ')}.`]), maxSteps: 8, tags: ['notes'], hint: 'key cmd+n, then type the title, \\n and the lines in one go, all in one reply',
    async setup(c) {
      await c.quit('Notes');
      let v = await c.ui('Notes');
      for (let i = 0; i < 3 && v.dialog; i++) { const b = v.resolve('Button:Continue') ?? v.resolve('Button:OK'); if (b) await c.sensor.press({ handle: b.handle }); await c.sleep(700); v = await c.ui('Notes'); }
    },
    check: (c) => tries(c, async () => { const v = await c.ui('Notes'); const t = v.els.filter((e) => e.role === 'AXTextArea').map((e) => e.raw.v ?? '').join('\n').toLowerCase(); return { ok: t.trimStart().startsWith(title.toLowerCase()) && lines.every((l) => t.includes(l)), detail: `note "${t.slice(0, 90).replace(/\n/g, ' / ')}"` }; }),
  };
});

const reminders = fam('reminders', 'Reminders', (c) => {
  const what = `${c.pick(TODOS)} ${c.int(10, 999)}`;
  const texts = async (c: Ctx) => (await c.ui('Reminders')).els.map((e) => `${e.raw.v ?? ''} ${e.name}`).join('\n');
  return {
    prompt: c.pick([`Remind me to ${what[0].toLowerCase()}${what.slice(1)}.`, `Add a reminder: ${what}`]), maxSteps: 8, tags: ['reminders'], hint: 'key cmd+n, then type the reminder ending with \\n, in one reply',
    async setup(c) { await c.quit('Reminders'); const v = await c.ui('Reminders'); const b = v.resolve('Button:Continue') ?? v.resolve('Button:Get Started'); if (b) { await c.sensor.press({ handle: b.handle }); await c.sleep(900); } },
    check: (c) => tries(c, async () => { const t = await texts(c); const ok = t.toLowerCase().includes(what.toLowerCase()); return { ok, detail: ok ? 'reminder is there' : 'no such reminder' }; }),
  };
});

/** Contacts with nobody in it but the VM's own card: earlier attempts leave people and open cards behind. */
async function cleanContacts(c: Ctx) {
  vmOnly(c); // it deletes people: never outside the practice VM
  await c.quit('Contacts');
  let v = await c.ui('Contacts');
  const b = v.resolve('Button:Continue');
  if (b) { await c.sensor.press({ handle: b.handle }); await c.sleep(700); }
  const { pid } = (await AppCtl.open(c.cua, c.sensor, 'Contacts'));
  for (let i = 0; i < 40; i++) {
    v = await c.ui('Contacts');
    if (v.title !== 'Contacts' && v.otherWindows.includes('Contacts')) { await c.sensor.activate(pid); await c.sensor.menu(pid, ['File', 'Close']); await c.sleep(300); continue; }
    const yes = v.dialog && v.els.find((e) => e.shown && e.role === 'AXButton' && /^(?:delete|don[’']t save|discard changes)/i.test(e.name));
    if (yes) { await c.sensor.press({ handle: yes.handle }); await c.sleep(400); continue; }
    const row = v.els.find((e) => e.shown && e.role === 'AXRow' && FIRST.some((f) => e.name.startsWith(f)));
    if (!row) return;
    await c.sensor.press({ handle: row.handle }); await c.sleep(150);
    await c.sensor.menu(pid, ['Edit', 'Delete Card']); await c.sleep(350);
  }
  throw new Error(`Contacts could not be emptied: ${v.els.filter((e) => e.role === 'AXRow').map((e) => e.name).join(', ').slice(0, 100)}`);
}

const contact = fam('contacts', 'Contacts', (c) => {
  const first = c.pick(FIRST), last = `${c.pick(LAST)}${c.pick(['', 'son', 'berg'])}`, phone = `555-${c.int(100, 999)}-${c.int(1000, 9999)}`;
  return {
    prompt: `Add ${first} ${last} to my contacts with the phone number ${phone}.`, maxSteps: 10, tags: ['contacts'],
    setup: cleanContacts,
    check: (c) => tries(c, async () => { const v = await c.ui('Contacts'); const t = v.els.map((e) => `${e.raw.v ?? ''} ${e.name}`).join(' '); const editing = v.els.some((e) => e.shown && e.target && e.name === 'Done'); return { ok: !editing && t.includes(first) && t.includes(last) && t.replace(/\D/g, '').includes(phone.replace(/\D/g, '')), detail: `${editing ? 'still editing; ' : ''}${t.slice(0, 120)}` }; }),
  };
}, true);

let n = 0;
const dirFor = (c: Ctx) => join(c.sandbox, `work-${Date.now() % 1e6}-${++n}`);
const quitText = (c: Ctx) => c.quit('TextEdit');

const newdoc = fam('newdoc', 'TextEdit', (c) => {
  const name = `${c.pick(['letter', 'memo', 'plan', 'summary'])}-${c.int(100, 999)}`, text = c.pick(['Dear neighbours, the water will be off on Monday.', 'Remember the tickets and the map.', 'First draft of the summer plan.']);
  const file = () => ['.txt', '.rtf', ''].map((x) => join(process.env.HOME!, 'Documents', name + x)).find(existsSync);
  return {
    prompt: c.pick([`Write "${text}" in a new document and save it in Documents as ${name}.`, `Make a new text document called ${name} in my Documents folder that says: ${text}`]), maxSteps: 10, tags: ['textedit', 'save'],
    hint: 'key cmd+n and type the text, then key cmd+s; in the save dialog type the name, choose Documents in the Where dropdown if needed, and click Save',
    async setup(c) { await quitText(c); },
    async check() { const f = file(); if (!f) return { ok: false, detail: 'no such file in Documents' }; const t = readFileSync(f, 'utf8'); return { ok: t.includes(text), detail: t.includes(text) ? 'saved' : `file holds ${t.slice(-80)}` }; },
    async cleanup(c) { await quitText(c); const f = file(); if (f) rmSync(f); },
  };
});

const format = fam('format', 'TextEdit', (c) => {
  const lines = c.some(['Weekly report', 'Sales went up.', 'The office moves in May.', 'New chairs arrive soon.', 'Thanks to everyone.'], 4), which = c.pick(['first', 'last'] as const), style = c.pick(['bold', 'italic', 'underlined'] as const), target = which === 'first' ? lines[0] : lines[3];
  let file = '';
  return {
    prompt: `Make the ${which} line ${style} and save.`, maxSteps: 9, tags: ['textedit', style], hint: `${which === 'first' ? 'key cmd+up, cmd+shift+right' : 'key cmd+down, cmd+shift+left'} selects the line; then key cmd+${{ bold: 'b', italic: 'i', underlined: 'u' }[style]}, cmd+s`,
    async setup(c) {
      await quitText(c);
      const d = dirFor(c); mkdirSync(d, { recursive: true }); file = join(d, 'report.rtf');
      writeFileSync(file, `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Helvetica;}}\\f0\\fs28 ${lines.join('\\par\n')}}`);
      c.sh('open', ['-g', '-a', 'TextEdit', file]); await c.sleep(1200);
    },
    async check(c) {
      const html = c.sh('textutil', ['-convert', 'html', '-stdout', file]), tag = { bold: 'b', italic: 'i', underlined: 'u' }[style];
      const css = { bold: /font-weight: bold|Bold/, italic: /font-style: italic|Oblique|Italic/, underlined: /text-decoration: underline/ }[style];
      const rows = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1]);
      const on = rows.map((r) => new RegExp(`<${tag}>`).test(r) || [...r.matchAll(/class="(s\d)"/g)].some((m) => css.test(html.match(new RegExp(`span\\.${m[1]} \\{([^}]*)\\}`))?.[1] ?? '')));
      const at = rows.findIndex((r) => r.replace(/<[^>]+>/g, '').trim() === target);
      return { ok: at >= 0 && on[at] && on.filter(Boolean).length === 1, detail: `${style} on lines ${on.map((x, i) => (x ? i + 1 : 0)).filter(Boolean).join(',') || 'none'} of ${rows.length}` };
    },
    async cleanup(c) { await quitText(c); rmSync(join(file, '..'), { recursive: true, force: true }); },
  };
});

/** What is in a folder, one level deep. */
const tree = (d: string) => readdirSync(d).filter((x) => !x.startsWith('.')).sort().flatMap((x) => (statSync(join(d, x)).isDirectory() ? [`${x}/`, ...readdirSync(join(d, x)).filter((y) => !y.startsWith('.')).sort().map((y) => `${x}/${y}`)] : [x]));
const organise = fam('organise', 'Finder', (c) => {
  const dir = dirFor(c), name = dir.split('/').pop()!;
  const fs = c.some(['notes.txt', 'budget.csv', 'recipe.txt', 'todo.md', 'scores.csv', 'ideas.md'], 4), folder = c.pick(['Taxes', 'Receipts', 'Old drafts', 'Travel']), f = c.pick(fs), other = c.pick(['Keep', 'Sorted', 'Done']);
  const kind = c.pick(['move', 'trash', 'newmove', 'ext'] as const), csv = fs.filter((x) => x.endsWith('.csv')), group = kind === 'ext' && csv.length ? csv : [f];
  const base = [...fs, `${folder}/`];
  const want = { move: [...fs.filter((x) => x !== f), `${folder}/`, `${folder}/${f}`], trash: base.filter((x) => x !== f), newmove: [...fs.filter((x) => x !== f), `${folder}/`, `${other}/`, `${other}/${f}`], ext: [...fs.filter((x) => !group.includes(x)), `${folder}/`, ...group.map((x) => `${folder}/${x}`)] }[kind].sort();
  return {
    prompt: { move: c.pick([`Move ${f} into the ${folder} folder.`, `Put ${f} in ${folder}.`]), trash: c.pick([`Move ${f} to the Trash.`, `Throw away ${f}.`]), newmove: `Make a folder called ${other} and put ${f} in it.`, ext: group.length > 1 ? `Move all the csv files into ${folder}.` : `Move ${group[0]} into ${folder}.` }[kind],
    launch: { window: name }, maxSteps: 10, tags: ['finder', kind],
    hint: { move: 'drag the file row to the folder row', trash: 'click the file, then key cmd+delete', newmove: 'key cmd+shift+n, type the folder name ending with \\n, then drag the file row to the folder row', ext: 'drag each file row to the folder row' }[kind],
    async setup(c) { mkdirSync(join(dir, folder), { recursive: true }); for (const x of fs) writeFileSync(join(dir, x), `${x}\n`); await openFolder(c, dir); },
    check: (c) => tries(c, async () => { const got = tree(dir).sort(); return { ok: same(got, want), detail: same(got, want) ? 'folder matches' : `${JSON.stringify(got)} want ${JSON.stringify(want)}` }; }),
    async cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
});

export default [settings, notes, reminders, contact, newdoc, format, organise];
