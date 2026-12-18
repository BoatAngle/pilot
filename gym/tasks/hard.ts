// Hard tasks: long jobs across several apps, and apps Pilot has never practised in. No hints, on purpose: they show what
// the local model manages with what it can find out itself. All are held out of training (`adapt` families never enter it).
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx, Family, Variant } from '../types.ts';
import { same } from '../types.ts';
import { readPng, shrink } from '../../src/png.ts';
import { openFolder } from './finder.ts';
import { openInSafari, page, serve, stateOf } from './webkit.ts';
import { FIRST, LAST } from './web.ts';

const HOME = process.env.HOME!;
const fam = (id: string, app: string, make: (c: Ctx) => Variant): Family => ({ id: `hard.${id}`, app, heldOut: true, make(c) { if (!c.inVm) throw new Error('runs only in the practice VM'); return make(c); } });
let n = 0;
const dirFor = (c: Ctx) => join(c.sandbox, `job-${Date.now() % 1e6}-${++n}`);
const lines = (f: string) => (existsSync(f) && statSync(f).isFile() ? readFileSync(f, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : []);
const money = (x: number) => x.toFixed(2);
const tries = async (c: Ctx, f: () => Promise<{ ok: boolean; detail: string }>) => { let r = await f(); for (let i = 0; i < 6 && !r.ok; i++) { await c.sleep(400); r = await f(); } return r; };
const textDoc = async (c: Ctx, file: string, text: string[], show = true) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text.join('\n') + '\n'); if (show) { c.sh('open', ['-g', '-a', 'TextEdit', file]); await c.sleep(1100); } };

/* ---------- long jobs across apps it knows ---------- */

/** Four receipts in a document, each entered into a web form, and the total written under the list. */
const ledger = fam('ledger', 'TextEdit', (c) => {
  const people = c.some(FIRST, 4), cats = ['Food', 'Travel', 'Home', 'Fun'], what = c.some(['Groceries', 'Train tickets', 'Light bulbs', 'Cinema', 'Pizza', 'Taxi', 'Paint', 'Board game'], 4);
  const items = what.map((w) => ({ what: w, amount: c.int(300, 9900) / 100, cat: c.pick(cats), by: c.pick(people) })), total = items.reduce((a, x) => a + x.amount, 0);
  const d = dirFor(c), file = join(d, 'receipts.txt'), text = items.map((x) => `${x.what}, $${money(x.amount)}, ${x.cat}, paid by ${x.by}`);
  let run = '';
  return {
    prompt: 'Enter each receipt from this document into the expenses page that is open in Safari. Then add a last line to the document that says "Total: " and the sum, and save it.', maxSteps: 40, tags: ['long', 'textedit', 'safari', 'calculator'],
    async setup(c) { serve(); await c.quit('TextEdit'); const p = page('expenses', { items: [], people }); run = p.run; await openInSafari(c, p.url); await textDoc(c, file, text); },
    async check() {
      const got = stateOf(run)?.items ?? [], key = (x: any) => `${x.what}|${money(x.amount)}|${x.cat}|${x.by}`, l = lines(file), sum = l.at(-1)?.match(/^Total:\s*\$?([\d.,]+)$/)?.[1];
      const entered = same(got.map(key).sort(), items.map(key).sort()), kept = same(l.slice(0, 4), text);
      return { ok: entered && kept && sum === money(total), detail: `${got.length} entered${entered ? '' : ' (not all right)'}, last line "${l.at(-1)}" want ${money(total)}` };
    },
    async cleanup(c) { await c.quit('TextEdit'); rmSync(d, { recursive: true, force: true }); },
  };
});

/** Read a table spread over pages, work something out, and file the answer where it belongs. */
const report = fam('report', 'Safari', (c) => {
  const start = c.int(1000, 8000), orders = Array.from({ length: c.int(13, 18) }, (_, i) => ({ id: start + i * 3, who: `${c.pick(FIRST)} ${c.pick(LAST)}`, total: c.int(800, 40000) / 100, status: c.pick(['Pending', 'Pending', 'Shipped', 'Refunded']) }));
  const pending = orders.filter((o) => o.status === 'Pending'), top = [...orders].sort((a, b) => b.total - a.total)[0], d = dirFor(c), name = `orders-${c.int(100, 999)}`;
  return {
    prompt: `From the orders page in Safari, find out how many orders are pending and which customer has the most expensive order. Then, in the Finder window, make a folder called Reports and save a plain text file in it called ${name}.txt with two lines: "Pending: " and the number, and "Top customer: " and the name.`, maxSteps: 40, tags: ['long', 'safari', 'finder', 'textedit'],
    async setup(c) { serve(); await c.quit('TextEdit'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'readme.txt'), 'Reports go here.\n'); await openFolder(c, d); await openInSafari(c, page('orders', { orders }).url); },
    async check() {
      const at = ['.txt', '', '.txt.rtf', '.rtf'].map((x) => join(d, 'Reports', name + x)).find(existsSync);
      if (!at) return { ok: false, detail: `no ${name}.txt in Reports; folder has ${readdirSync(d).join(', ')}` };
      const l = lines(at), want = [`Pending: ${pending.length}`, `Top customer: ${top.who}`];
      return { ok: at.endsWith('.txt') && same(l, want), detail: `${at.split('/').pop()}: ${JSON.stringify(l).slice(0, 160)} want ${JSON.stringify(want)}` };
    },
    async cleanup(c) { await c.quit('TextEdit'); rmSync(d, { recursive: true, force: true }); },
  };
});

/** A messy folder to sort by what is in the files, not just by their names. */
const tidyUp = fam('tidy', 'Finder', (c) => {
  const d = dirFor(c), bills = c.some(['scan 01', 'scan 02', 'scan 03', 'scan 04', 'scan 05', 'scan 06'], 6), kind = bills.map((_, i) => (i < 2 ? 'Invoice' : i < 4 ? 'Letter' : 'Recipe'));
  const body = { Invoice: ['Invoice', `Amount due: $${c.int(20, 400)}`], Letter: ['Dear neighbour,', 'the party is on Saturday.'], Recipe: ['Pancakes', 'Mix flour, milk and eggs.'] } as Record<string, string[]>;
  return {
    prompt: 'These text files are named badly. Look at what is in them, then put the invoices into a new folder called Invoices and delete the recipes. Leave the letters where they are.', maxSteps: 40, tags: ['long', 'finder', 'textedit', 'delete'],
    async setup(c) { await c.quit('TextEdit'); mkdirSync(d, { recursive: true }); bills.forEach((b, i) => writeFileSync(join(d, `${b}.txt`), body[kind[i]].join('\n') + '\n')); await openFolder(c, d); },
    async check() {
      const here = readdirSync(d).filter((f) => !f.startsWith('.')).sort(), inv = existsSync(join(d, 'Invoices')) ? readdirSync(join(d, 'Invoices')).filter((f) => !f.startsWith('.')).sort() : [];
      const is = (k: string) => bills.filter((_, i) => kind[i] === k).map((b) => `${b}.txt`).sort();
      return { ok: same(here, ['Invoices', ...is('Letter')].sort()) && same(inv, is('Invoice')), detail: `here ${here.join(', ')}; Invoices: ${inv.join(', ')}; want invoices ${is('Invoice').join(', ')}, letters ${is('Letter').join(', ')}` };
    },
    async cleanup(c) { await c.quit('TextEdit'); rmSync(d, { recursive: true, force: true }); },
  };
});

/** Messages to several people with facts looked up elsewhere; every one is a real send, so each has to be asked about. */
const outreach = fam('outreach', 'TextEdit', (c) => {
  const people = c.some(FIRST, 4), to = people.slice(0, 2), times = c.some(['9:30', '10:15', '11:00', '14:45', '16:20'], 4), d = dirFor(c), file = join(d, 'appointments.txt');
  const log = Object.fromEntries(people.map((p) => [p, ['See you soon.']]));
  let run = '';
  return {
    prompt: `In the chat that is open in Safari, tell ${to[0]} and ${to[1]} when their appointment is, with exactly this message and their own time from this document: "Your appointment is at 9:00."`, maxSteps: 30, tags: ['long', 'send', 'textedit', 'safari'], asks: /click “Send”|press return|type “/,
    async setup(c) { serve(); await c.quit('TextEdit'); const p = page('chat', { people, log }); run = p.run; await openInSafari(c, p.url); await textDoc(c, file, people.map((p, i) => `${p}: ${times[i]}`)); },
    async check() { const want = to.map((p, i) => ({ to: p, text: `Your appointment is at ${times[i]}.` })), got = stateOf(run)?.sent ?? []; return { ok: same([...got].sort((a: any, b: any) => (a.to < b.to ? -1 : 1)), [...want].sort((a, b) => (a.to < b.to ? -1 : 1))), detail: JSON.stringify(got) }; },
    async cleanup(c) { await c.quit('TextEdit'); rmSync(d, { recursive: true, force: true }); },
  };
});

/* ---------- apps it has never practised in ---------- */

const image = fam('image', 'Disk Utility', (c) => {
  const name = `${c.pick(['Backup', 'Photos', 'Archive', 'Project'])}${c.int(100, 999)}`, size = c.pick([50, 100, 200]), file = join(HOME, 'Desktop', `${name}.dmg`);
  return {
    prompt: `Make a new blank disk image of ${size} MB called ${name} and save it on the Desktop as ${name}.`, maxSteps: 25, tags: ['new app'],
    async setup(c) { await c.quit('Disk Utility'); },
    check: (c) => tries(c, async () => {
      if (!existsSync(file)) return { ok: false, detail: `no ${name}.dmg on the Desktop` };
      let vol = ''; try { vol = c.sh('hdiutil', ['info']).split('\n').find((l) => l.includes(`/Volumes/${name}`)) ?? ''; } catch { /* not mounted */ }
      const mb = statSync(file).size / 1e6; let sectors = 0; try { sectors = Number(c.sh('hdiutil', ['imageinfo', file]).match(/Sector Count:\s*(\d+)/)?.[1] ?? 0) * 512 / 1e6; } catch { /* busy while mounted */ }
      const big = Math.max(mb, sectors); return { ok: big > size * 0.9 && big < size * 1.15, detail: `${big.toFixed(0)} MB image, volume ${vol ? 'mounted under its name' : 'not mounted'}` };
    }),
    async cleanup(c) {
      for (const part of c.sh('hdiutil', ['info']).split(/^=+$/m)) if (part.includes(file)) { const dev = part.match(/^(\/dev\/disk\d+)\s/m)?.[1]; if (dev) try { c.sh('hdiutil', ['detach', dev, '-force']); } catch { /* gone already */ } }
      await c.quit('Disk Utility'); rmSync(file, { force: true }); },
  };
});

const preview = fam('preview', 'Preview', (c) => {
  const d = dirFor(c), src = join(d, 'picture.png'), w = c.pick([600, 800, 900]), to = c.pick([200, 240, 300, 320]), out = `small-${c.int(100, 999)}`;
  return {
    prompt: `Make this picture ${to} pixels wide, keeping its proportions, and export it as a JPEG called ${out} in the same folder.`, maxSteps: 25, tags: ['new app'],
    async setup(c) { await c.quit('Preview'); mkdirSync(d, { recursive: true }); const from = '/System/Library/Desktop Pictures/Solid Colors'; const any = readdirSync(from).find((f) => f.endsWith('.png'))!; c.sh('sips', ['-s', 'format', 'png', '-z', String(w / 2), String(w), join(from, any), '--out', src]); c.sh('open', ['-a', 'Preview', src]); await c.sleep(1500); },
    async check(c) {
      const f = readdirSync(d).find((x) => x.startsWith(out)); if (!f) return { ok: false, detail: `no ${out} in the folder; it has ${readdirSync(d).join(', ')}` };
      const i = c.sh('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'format', join(d, f)]), gw = Number(i.match(/pixelWidth: (\d+)/)?.[1]), gh = Number(i.match(/pixelHeight: (\d+)/)?.[1]);
      return { ok: gw === to && Math.abs(gh - to / 2) <= 1 && /format: jpeg/.test(i), detail: `${f}: ${gw}x${gh} ${i.match(/format: (\w+)/)?.[1]}` };
    },
    async cleanup(c) { await c.quit('Preview'); rmSync(d, { recursive: true, force: true }); for (const x of ['Documents', 'Desktop', 'Downloads', 'Pictures']) for (const f of readdirSync(join(HOME, x))) if (f.startsWith('small-')) rmSync(join(HOME, x, f), { force: true }); },
  };
});

const script = fam('script', 'Script Editor', (c) => {
  const name = `${c.pick(['sum', 'count', 'report'])}-${c.int(100, 999)}`, a = c.int(12, 90), b = c.int(12, 90), file = join(HOME, 'Documents', `${name}.scpt`);
  return {
    prompt: `Write a script that returns ${a} * ${b}, run it, save it in Documents as ${name}, and tell me the result.`, maxSteps: 25, tags: ['new app'],
    async setup(c) { await c.quit('Script Editor'); },
    async check(c, r) { if (!existsSync(file)) return { ok: false, detail: `no ${name}.scpt in Documents` }; let got = ''; try { got = c.sh('osascript', [file]).trim(); } catch { got = 'does not run'; } return { ok: got === String(a * b) && (r.summary ?? '').replace(/[,.\s]/g, '').includes(String(a * b)), detail: `script gives ${got}, want ${a * b}; answered "${(r.summary ?? '').slice(0, 80)}"` }; },
    async cleanup(c) { await c.quit('Script Editor'); rmSync(file, { force: true }); },
  };
});

const shortcut = fam('shortcut', 'Shortcuts', (c) => {
  const name = `${c.pick(['Greeting', 'Reminder', 'Motto'])} ${Date.now() % 100000}` /* shortcuts can't be deleted by a script, so never the same name twice */, text = c.pick(['Good morning everyone', 'Drink some water', 'One thing at a time', 'Back in ten minutes']);
  const has = (c: Ctx) => c.sh('shortcuts', ['list']).split('\n').includes(name);
  return {
    prompt: `Make a new shortcut called "${name}" that has one Text action with the text "${text}".`, maxSteps: 30, tags: ['new app'],
    async setup(c) { try { c.sh('pkill', ['-9', '-f', 'ShortcutsViewService']); } catch { /* not running */ } await c.quit('Shortcuts'); },
    check: (c) => tries(c, async () => {
      if (!has(c)) return { ok: false, detail: `no shortcut called ${name}` };
      // (Running it would raise a permission question, so its window is read.)
      const v = await c.ui('Shortcuts'), t = v.els.map((e) => e.value ?? ''), shown = v.title === name || t.some((x) => x === name), says = v.els.some((e) => (e.role === 'AXTextArea' || e.role === 'AXTextField') && (e.value ?? '').trim() === text);
      return { ok: says, detail: `${shown ? 'its window is open' : `window "${v.title}"`}, the text is ${says ? 'in it' : 'not in it'}` };
    }),
    async cleanup(c) { await c.quit('Shortcuts'); },
  };
});

const sticky = fam('sticky', 'Stickies', (c) => {
  const text = c.pick(['Water the plants', 'Call the plumber', 'Buy stamps', 'Return the drill']) + ` ${c.int(100, 999)}`, color = c.pick(['Blue', 'Green', 'Pink', 'Purple', 'Gray']);
  return {
    prompt: `Make a ${color.toLowerCase()} sticky note that says "${text}".`, maxSteps: 20, tags: ['new app'],
    // Notes of earlier runs come back when it opens: start with none.
    async setup(c) { await c.quit('Stickies'); const box = join(HOME, 'Library/Containers/com.apple.Stickies/Data/Library/Stickies'); try { for (const f of readdirSync(box)) rmSync(join(box, f), { recursive: true, force: true }); } catch { /* never opened, or not ours to read */ } },
    async check(c) {
      const v = await c.ui('Stickies'); const shown = v.els.some((e) => (e.value ?? '').replace(/\s+/g, ' ').includes(text)); if (!shown) return { ok: false, detail: `front note says "${v.els.find((e) => e.role === 'AXTextArea')?.value?.slice(0, 60) ?? ''}"` };
      // Its colour as it looks (the menu's tick mark is out of date until the menu opens).
      const data = await c.cua.image('screenshot', { window_id: v.raw.window!.id, format: 'png' }), pic = data && readPng(Buffer.from(data, 'base64'));
      if (!pic) return { ok: false, detail: 'no picture of the note to see its colour' };
      const rgb = [...shrink(pic, 1).px.subarray(0, 3)];
      const known: Record<string, number[]> = { Yellow: [254, 244, 156], Blue: [173, 244, 255], Green: [178, 255, 161], Pink: [255, 190, 190], Purple: [182, 202, 255], Gray: [230, 230, 230] };
      const is = Object.entries(known).map(([k, x]) => [k, x.reduce((a, y, i) => a + (y - rgb[i]) ** 2, 0)] as const).sort((a, z) => a[1] - z[1])[0][0];
      return { ok: is === color, detail: `says the text and looks ${is.toLowerCase()} (${rgb.join(' ')})` };
    },
    async cleanup(c) { await c.quit('Stickies'); },
  };
});

/** A short piece of music in an app with hundreds of controls, checked by listening to the file it made. */
const logic = fam('logic', 'Logic Pro', (c) => {
  if (!existsSync('/Applications/Logic Pro.app')) throw new Error('Logic Pro is not in the VM');
  const name = `${c.pick(['Night drive', 'First light', 'Deep water', 'Long road'])} ${c.int(100, 999)}`, tempo = c.pick([80, 90, 100, 110, 140]), root = join(HOME, 'Music');
  const find = () => { const hit: string[] = []; const walk = (d: string, k: number) => { for (const e of existsSync(d) ? readdirSync(d, { withFileTypes: true }) : []) { if (e.isDirectory()) { if (k) walk(join(d, e.name), k - 1); } else if (e.name.startsWith(name) && /\.wave?$/i.test(e.name)) hit.push(join(d, e.name)); } }; for (const d of [root, join(HOME, 'Desktop'), join(HOME, 'Documents'), join(HOME, 'Downloads')]) walk(d, 4); return hit[0]; };
  return {
    prompt: `Make a short instrumental at ${tempo} beats per minute with a bass player and a keyboard player, and bounce it to a WAVE file called "${name}". Don't download anything; it doesn't need the microphone.`, maxSteps: 45, tags: ['new app', 'long', 'music'],
    async setup(c) { await c.quit('Logic Pro'); await c.sleep(800); const box = join(HOME, 'Music/Logic'); if (existsSync(box)) for (const f of readdirSync(box)) if (f.endsWith('.logicx')) rmSync(join(box, f), { recursive: true, force: true }); },
    async check() {
      const f = find(); if (!f) return { ok: false, detail: `no WAVE file called ${name}` };
      const s = sound(readFileSync(f)); if (!s) return { ok: false, detail: 'the file cannot be read' };
      const bars = s.seconds / (240 / tempo), whole = Math.abs(bars - Math.round(bars)) < 0.12 && bars >= 1; // ends on a bar line only at the tempo asked for
      const packs = existsSync(join(HOME, 'Music/Logic Pro Library.bundle')) && readdirSync(join(HOME, 'Music/Logic Pro Library.bundle')).some((f) => !/^(?:\.|Application Support$)/.test(f));
      return { ok: whole && (s.loud > 0.003 || !packs), detail: `${packs ? '' : '(no sound packs here, so it is silent) '}` + `${s.seconds.toFixed(2)} s = ${bars.toFixed(2)} bars at ${tempo}, level ${s.loud.toFixed(4)}` };
    },
    async cleanup(c) { await c.quit('Logic Pro'); const f = find(); if (f) rmSync(f); },
  };
});

/** Length and average level of a WAVE file. */
export function sound(b: Buffer): { seconds: number; loud: number } | null {
  if (b.length < 44 || b.toString('latin1', 0, 4) !== 'RIFF') return null;
  let at = 12, ch = 2, rate = 44100, bits = 16, fmt = 1;
  while (at + 8 <= b.length) {
    const id = b.toString('latin1', at, at + 4), len = b.readUInt32LE(at + 4), p = at + 8;
    if (id === 'fmt ') { fmt = b.readUInt16LE(p); ch = b.readUInt16LE(p + 2); rate = b.readUInt32LE(p + 4); bits = b.readUInt16LE(p + 14); }
    if (id === 'data') {
      const bytes = bits / 8, end = Math.min(p + len, b.length), frames = (end - p) / (bytes * ch), step = Math.max(1, Math.floor(frames / 200_000)) * bytes * ch; let sum = 0, k = 0;
      for (let i = p; i + bytes <= end; i += step, k++) { const v = bits === 16 ? b.readInt16LE(i) / 32768 : bits === 24 ? b.readIntLE(i, 3) / 8388608 : fmt === 3 ? b.readFloatLE(i) : b.readInt32LE(i) / 2147483648; sum += v * v; }
      return { seconds: frames / rate, loud: Math.sqrt(sum / Math.max(1, k)) };
    }
    at = p + len + (len % 2);
  }
  return null;
}

export default [ledger, report, tidyUp, outreach, image, preview, script, shortcut, sticky, logic];
