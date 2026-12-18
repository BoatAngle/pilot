// Jobs that need two apps (practice VM only): look something up here, write it there.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx, Family, Variant } from '../types.ts';
import { same } from '../types.ts';
import { FIRST, LAST, TODOS } from './web.ts';
import { openFolder } from './finder.ts';
import { openInSafari, page, serve, stateOf } from './webkit.ts';

let n = 0;
const fam = (id: string, app: string, make: (c: Ctx) => Variant, heldOut = false): Family => ({ id: `cross.${id}`, app, heldOut, make(c) { if (!c.inVm) throw new Error('runs only in the practice VM'); return make(c); } });
/** A practice document open in TextEdit, in its own folder. */
const doc = (c: Ctx, name: string, lines: string[]) => {
  const dir = join(c.sandbox, `cross-${Date.now() % 1e6}-${++n}`), file = join(dir, name);
  return {
    dir, file,
    async open(c: Ctx, show = true) { await c.quit('TextEdit'); mkdirSync(dir, { recursive: true }); writeFileSync(file, lines.join('\n') + '\n'); if (show) { c.sh('open', ['-g', '-a', 'TextEdit', file]); await c.sleep(1100); } },
    lines: () => readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean),
    async done(c: Ctx) { await c.quit('TextEdit'); rmSync(dir, { recursive: true, force: true }); },
  };
};
const people = (c: Ctx) => c.some(FIRST, 8).map((f) => ({ name: `${f} ${c.pick(LAST)}`, phone: `555-${c.int(100, 999)}-${c.int(1000, 9999)}`, city: c.pick(['Austin', 'Denver', 'Boston', 'Seattle']), team: c.pick(['Sales', 'Design', 'Support']) }));

const calc = fam('calc', 'Calculator', (c) => {
  const a = c.int(12, 99), b = c.int(12, 99), d = doc(c, 'notes.txt', ['Budget notes', 'Chairs and desks']);
  return {
    prompt: c.pick([`Work out ${a} times ${b} in Calculator and add the result as a new last line in notes.txt, which is open in TextEdit. Save it.`, `Multiply ${a} by ${b} with the Calculator, then put the answer at the end of notes.txt in TextEdit and save.`]), maxSteps: 10, tags: ['calculator', 'textedit'],
    hint: 'type the sum in Calculator, read the result, then open TextEdit, key cmd+down, type the number and key cmd+s in one reply',
    async setup(c) { await d.open(c); await c.quit('Calculator'); },
    async check() { const l = d.lines(); return { ok: l.length === 3 && l[2].replace(/[^\d.]/g, '') === String(a * b) && l[0] === 'Budget notes', detail: JSON.stringify(l) }; },
    cleanup: (c) => d.done(c),
  };
});

const lookup = fam('lookup', 'Safari', (c) => {
  const ps = people(c), who = c.pick(ps), d = doc(c, 'calls.txt', ['Calls to make']);
  return {
    prompt: c.pick([`Find ${who.name}'s phone number on the contacts page and write it on a new line in calls.txt, which is open in TextEdit. Save it.`, `Look up the phone number of ${who.name} here and add it to the end of calls.txt in TextEdit, then save.`]), maxSteps: 10, tags: ['safari', 'textedit'],
    hint: 'read the number in the page, then open TextEdit, key cmd+down, type the number and key cmd+s in one reply',
    async setup(c) { serve(); await d.open(c); await openInSafari(c, page('contacts', { people: ps }).url); },
    async check() { const l = d.lines(); return { ok: l.length === 2 && l[0] === 'Calls to make' && l[1].includes(who.phone), detail: JSON.stringify(l) }; },
    cleanup: (c) => d.done(c),
  };
});

const fix = fam('fix', 'Finder', (c) => {
  const words = c.some(['apples', 'bread', 'coffee', 'rice', 'tea', 'honey'], 5), d = doc(c, `${c.pick(['list', 'shopping', 'order'])}.txt`, ['To buy', ...words.slice(0, 4)]), file = d.file.split('/').pop()!, want = ['To buy', words[4], ...words.slice(1, 4)];
  return {
    prompt: `Open ${file} from this folder, change ${words[0]} to ${words[4]}, and save it.`, launch: { window: d.dir.split('/').pop()! }, maxSteps: 10, tags: ['finder', 'textedit'],
    hint: `double_click the file, wait for TextEdit with open TextEdit, then key cmd+a and type the whole corrected text with \\n between the lines and key cmd+s`,
    async setup(c) { await d.open(c, false); await openFolder(c, d.dir); },
    async check() { const l = d.lines(); return { ok: same(l, want), detail: JSON.stringify(l) }; },
    cleanup: (c) => d.done(c),
  };
});

const todos = fam('todos', 'TextEdit', (c) => {
  const items = c.some(TODOS, 5), add = items.slice(0, c.int(2, 3)), have = items.slice(3), d = doc(c, 'todo.txt', add);
  let run = '';
  return {
    prompt: 'Add every line of this document to the task list that is open in Safari.', maxSteps: 12, tags: ['textedit', 'safari'],
    async setup(c) { serve(); await d.open(c); const p = page('todo', { items: have }); run = p.run; await openInSafari(c, p.url); },
    async check() { const got = (stateOf(run)?.items ?? []).map((x: any) => x.text); return { ok: same([...got].sort(), [...have, ...add].sort()), detail: JSON.stringify(got) }; },
    cleanup: (c) => d.done(c),
  };
}, true);

export default [calc, lookup, fix, todos];
