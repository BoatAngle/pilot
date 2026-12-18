// Practice in real software copied from the user's Mac into the VM (program files only, no data or accounts): office
// suites, notes, version control, 3D. Everything is judged by the files that come out. LibreOffice, Obsidian, OpenSCAD,
// GitHub Desktop, Numbers and Blender are practised; Pages and Keynote are held out, to see how it copes with new software.
// (Final Cut Pro needs the owner's App Store sign-in there, and Motion needs graphics hardware the VM doesn't have.)
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx, Family, Variant } from '../types.ts';
import { same } from '../types.ts';
import { FIRST } from './web.ts';

const HOME = process.env.HOME!, APPS = '/Applications';
const GIT = `${APPS}/GitHub Desktop.app/Contents/Resources/app/git/bin/git`;
const fam = (id: string, app: string, make: (c: Ctx) => Variant | Promise<Variant>, heldOut = false): Family => ({
  id: `apps.${id}`, app, heldOut, slow: app === 'Blender',
  async make(c) {
    if (!c.inVm) throw new Error('runs only in the practice VM');
    if (!existsSync(`${APPS}/${app}.app`)) throw new Error(`${app} is not in the VM`);
    folder = '';
    const v = await make(c), d = folder, setup = v.setup;
    // Cleaning up removes the folder, and the same task is tried several times: each try starts with an empty one.
    return d ? { ...v, async setup(c) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); await setup?.(c); } } : v;
  },
});
let n = 0, folder = '';
const dirFor = (c: Ctx) => (folder = join(c.sandbox, `app-${Date.now() % 1e6}-${++n}`));
const tries = async (c: Ctx, f: () => { ok: boolean; detail: string }) => { let r = f(); for (let i = 0; i < 8 && !r.ok; i++) { await c.sleep(400); r = f(); } return r; };
const list = (d: string) => (existsSync(d) ? readdirSync(d).filter((f) => !f.startsWith('.')) : []);
const text = (c: Ctx, f: string) => { try { return c.sh('textutil', ['-convert', 'txt', '-stdout', f]).replace(/\s+/g, ' ').trim(); } catch { return ''; } };
const unzip = (c: Ctx, f: string, part: string) => { try { return c.sh('unzip', ['-p', f, part]); } catch { return ''; } };
const isPdf = (f: string) => existsSync(f) && readFileSync(f).subarray(0, 5).toString('latin1') === '%PDF-';
const openIn = async (c: Ctx, app: string, file: string, ms = 5000) => { c.sh('open', ['-a', app, file]); await c.sleep(ms); };

const ITEMS = ['Rent', 'Water', 'Power', 'Paper', 'Travel', 'Phones', 'Coffee', 'Repairs', 'Software', 'Cleaning'];
const PARAS = ['The meeting moves to the large room on the second floor.', 'Please bring the signed forms by Thursday.', 'The new shelves arrive next week.', 'We start with a short tour of the workshop.', 'Lunch is served at noon in the garden.'];

/* ---------- LibreOffice ---------- */

/** With a profile of its own each time: no first-run pages, no tips, nothing to recover from the task before. */
async function office(c: Ctx, d: string, file: string) {
  await c.quit('soffice');
  const user = join(d, '.profile', 'user'); mkdirSync(user, { recursive: true });
  const set = (path: string, prop: string, value: string, type = 'boolean') => `<item oor:path="/org.openoffice.${path}"><prop oor:name="${prop}" oor:op="fuse" oor:type="xs:${type}"><value>${value}</value></prop></item>`;
  writeFileSync(join(user, 'registrymodifications.xcu'), `<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${set('Office.Common/Misc', 'ShowTipOfTheDay', 'false')}${set('Office.Common/Misc', 'FirstRun', 'false')}${set('Setup/Product', 'ooSetupLastVersion', '26.8', 'string')}${set('Setup/Office', 'ooSetupInstCompleted', 'true')}</oor:items>`);
  c.sh('open', ['-a', LO, '--args', `-env:UserInstallation=file://${encodeURI(join(d, '.profile'))}`, '--norestore', '--nologo', '--nofirststartwizard', file]);
  await c.sleep(11_000);
}

const LO = 'LibreOffice';
const sheet = fam('calc', LO, (c) => {
  const rows = c.some(ITEMS, c.int(4, 6)).map((k) => [k, c.int(20, 900)] as const), d = dirFor(c), file = join(d, 'budget.csv'), total = rows.reduce((a, r) => a + r[1], 0);
  const kind = c.pick(['total', 'change', 'sort'] as const), x = c.pick(rows), to = c.int(20, 900);
  const csv = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split(/\r?\n/).map((l) => l.split(',').map((s) => s.replace(/^"|"$/g, '').trim())) : []);
  const want = kind === 'total' ? [['Item', 'Amount'], ...rows.map((r) => [r[0], String(r[1])]), ['Total', String(total)]] : kind === 'change' ? [['Item', 'Amount'], ...rows.map((r) => [r[0], String(r === x ? to : r[1])])] : [['Item', 'Amount'], ...[...rows].sort((a, b) => b[1] - a[1]).map((r) => [r[0], String(r[1])])];
  return {
    prompt: { total: 'Add a row under the last one that says Total, with the sum of the amounts next to it. Save it as the CSV file it is.', change: `Change the amount for ${x[0]} to ${to} and save it as the CSV file it is.`, sort: 'Sort the items by amount, highest first, keeping the header row on top. Save it as the CSV file it is.' }[kind],
    maxSteps: 20, tags: ['office', 'libreoffice', kind],
    async setup(c) { writeFileSync(file, ['Item,Amount', ...rows.map((r) => r.join(','))].join('\n') + '\n'); await office(c, d, file); },
    check: (c) => tries(c, () => { const got = csv(); return { ok: same(got, want), detail: JSON.stringify(got).slice(0, 200) }; }),
    async cleanup(c) { await c.quit('soffice'); rmSync(d, { recursive: true, force: true }); },
  };
});

const letter = fam('writer', LO, (c) => {
  const name = `${c.pick(['letter', 'notice', 'minutes'])}-${c.int(100, 999)}`, title = c.pick(['Moving day', 'House rules', 'Summer plans', 'Open evening']), body = c.some(PARAS, 2), pdf = c.rand() < 0.5, d = dirFor(c), src = join(d, `${name}.odt`);
  const start = join(d, 'start.txt'), out = join(d, `${name}.${pdf ? 'pdf' : 'odt'}`);
  return {
    prompt: pdf ? `Export this document as a PDF called ${name} in the same folder.` : `Put the title "${title}" on a line of its own above this text, and save the document in the same folder as an ODF text document called ${name}.`,
    maxSteps: 20, tags: ['office', 'libreoffice', pdf ? 'export' : 'write'],
    async setup(c) { writeFileSync(start, body.join('\n') + '\n'); c.sh('textutil', ['-convert', 'odt', '-output', join(d, 'draft.odt'), start]); rmSync(start); await office(c, d, join(d, 'draft.odt')); },
    check: (c) => tries(c, () => {
      if (!existsSync(out)) return { ok: false, detail: `no ${name}.${pdf ? 'pdf' : 'odt'}; folder has ${list(d).join(', ')}` };
      if (pdf) return { ok: isPdf(out), detail: 'a PDF' };
      const t = text(c, src); return { ok: t === `${title} ${body.join(' ')}`, detail: t.slice(0, 160) };
    }),
    async cleanup(c) { await c.quit('soffice'); rmSync(d, { recursive: true, force: true }); },
  };
});

/* ---------- Obsidian: a vault is just a folder of text files ---------- */

const OBS = 'Obsidian';
const notes = fam('obsidian', OBS, (c) => {
  const d = dirFor(c), people = c.some(FIRST, 3), name = `${c.pick(['Garden', 'Trip', 'Kitchen', 'Reading'])} ${c.int(100, 999)}`, line = c.pick(PARAS), kind = c.pick(['new', 'link', 'edit'] as const), extra = c.pick(['Ingrid', 'Tomas', 'Yusuf']);
  const was = { 'Ideas.md': '- paint the fence\n- plant tomatoes\n', 'People.md': people.map((p) => `- ${p}\n`).join('') }, conf = join(HOME, 'Library/Application Support/obsidian');
  const read = (f: string) => (existsSync(join(d, f)) ? readFileSync(join(d, f), 'utf8').trim() : null);
  return {
    prompt: { new: `Make a new note called "${name}" that says: ${line}`, link: `Make a new note called "${name}" that contains only a link to the note Ideas.`, edit: `In the note People, add ${extra} as a last item of the list.` }[kind],
    maxSteps: 18, tags: ['notes', 'obsidian', kind],
    async setup(c) {
      await c.quit(OBS); for (const [f, t] of Object.entries(was)) writeFileSync(join(d, f), t);
      mkdirSync(conf, { recursive: true }); writeFileSync(join(conf, 'obsidian.json'), JSON.stringify({ vaults: { practice: { path: d, ts: Date.now(), open: true } }, updateDisabled: true }));
      c.sh('open', ['-a', OBS]); await c.sleep(6000);
    },
    check: (c) => tries(c, () => {
      const others = Object.entries(was).every(([f, t]) => (kind === 'edit' && f === 'People.md') || read(f) === t.trim());
      if (kind === 'edit') { const got = read('People.md') ?? ''; return { ok: others && same(got.split('\n').map((x) => x.trim()), [...people, extra].map((p) => `- ${p}`)), detail: got.replace(/\n/g, ' / ') }; }
      const got = read(`${name}.md`); return { ok: others && got === (kind === 'new' ? line : '[[Ideas]]'), detail: got === null ? `no note ${name}; has ${list(d).join(', ')}` : got.slice(0, 120) };
    }),
    async cleanup(c) { await c.quit(OBS); rmSync(d, { recursive: true, force: true }); },
  };
});

/* ---------- OpenSCAD: a program text that becomes a shape ---------- */

/** The size of the shape in an STL file, text or binary. */
export function stlSize(b: Buffer): number[] | null {
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], see = (p: number[]) => p.forEach((v, i) => { lo[i] = Math.min(lo[i], v); hi[i] = Math.max(hi[i], v); });
  if (b.subarray(0, 5).toString('latin1') === 'solid' && b.includes('vertex')) for (const m of b.toString('latin1').matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) see([+m[1], +m[2], +m[3]]);
  else if (b.length >= 84) for (let i = 0, k = b.readUInt32LE(80); i < k && 84 + i * 50 + 50 <= b.length; i++) for (let v = 0; v < 3; v++) see([0, 4, 8].map((o) => b.readFloatLE(84 + i * 50 + 12 + v * 12 + o)));
  return hi[0] < lo[0] ? null : hi.map((h, i) => Math.round((h - lo[i]) * 10) / 10);
}
const scad = fam('openscad', 'OpenSCAD', (c) => {
  const d = dirFor(c), [w, l, h] = [c.int(10, 60), c.int(10, 60), c.int(5, 40)], to = c.int(61, 95), file = join(d, 'box.scad'), out = `box-${c.int(100, 999)}`;
  return {
    prompt: `Change the width of this box to ${to}, save it, and export the shape as an STL file called ${out} in the same folder.`, maxSteps: 22, tags: ['3d', 'openscad'],
    async setup(c) { await c.quit('OpenSCAD'); writeFileSync(file, `// a plain box\nwidth = ${w};\nlength = ${l};\nheight = ${h};\n\ncube([width, length, height]);\n`); await openIn(c, 'OpenSCAD', file, 6000); },
    check: (c) => tries(c, () => { const f = join(d, `${out}.stl`), src = readFileSync(file, 'utf8'), size = existsSync(f) ? stlSize(readFileSync(f)) : null; return { ok: same(size, [to, l, h]) && new RegExp(`width = ${to};`).test(src), detail: size ? `shape ${size.join(' x ')}, want ${to} x ${l} x ${h}` : `no ${out}.stl; folder has ${list(d).join(', ')}` }; }),
    async cleanup(c) { await c.quit('OpenSCAD'); rmSync(d, { recursive: true, force: true }); },
  };
});

/* ---------- GitHub Desktop, on a project that exists only in the VM ---------- */

const commit = fam('github', 'GitHub Desktop', (c) => {
  const d = join(c.sandbox, 'website') /* always the same place: the app remembers its projects */, msg = c.pick(['Fix the opening hours', 'Add the new phone number', 'Shorten the welcome text', 'Update prices']), branch = `${c.pick(['summer', 'draft', 'menu'])}-${c.int(100, 999)}`, kind = c.pick(['commit', 'branch'] as const);
  const git = (c: Ctx, ...a: string[]) => c.sh(GIT, ['-C', d, '-c', 'user.name=Practice', '-c', 'user.email=practice@example.com', ...a]).trim();
  return {
    prompt: kind === 'commit' ? `Commit the changes in this project with the summary "${msg}". Don't publish anything.` : `Make a new branch called ${branch} in this project and switch to it. Leave the changes where they are; don't publish anything.`,
    maxSteps: 18, tags: ['git', kind],
    async setup(c) {
      await c.quit('GitHub Desktop'); rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); c.sh(GIT, ['init', '-q', '-b', 'main', d]); git(c, 'config', 'user.name', 'Practice'); git(c, 'config', 'user.email', 'practice@example.com');
      writeFileSync(join(d, 'index.html'), '<h1>Welcome</h1>\n<p>Open 9 to 5</p>\n'); git(c, 'add', '.'); git(c, 'commit', '-q', '-m', 'First version'); writeFileSync(join(d, 'index.html'), `<h1>Welcome</h1>\n<p>Open ${c.int(8, 10)} to ${c.int(4, 7)}, also on Saturday</p>\n`);
      c.sh('open', ['-a', 'GitHub Desktop', '--args', `--cli-open=${d}`]); await c.sleep(8000);
    },
    check: (c) => tries(c, () => {
      const log = git(c, 'log', '--format=%s'), now = git(c, 'branch', '--show-current'), open = git(c, 'status', '--porcelain');
      return kind === 'commit' ? { ok: log.split('\n')[0] === msg && !open && now === 'main', detail: `last commit "${log.split('\n')[0]}", ${open ? 'changes still open' : 'all committed'}` } : { ok: now === branch && !!open && log === 'First version', detail: `on ${now}, ${open ? 'changes still there' : 'changes gone'}` };
    }),
    async cleanup(c) { await c.quit('GitHub Desktop'); },
  };
});

/* ---------- Numbers; Pages and Keynote are held out ---------- */

const NUM = 'Numbers Creator Studio', PAG = 'Pages Creator Studio', KEY = 'Keynote Creator Studio';
const numbers = fam('numbers', NUM, (c) => {
  const rows = c.some(ITEMS, c.int(4, 6)).map((k) => [k, c.int(20, 900)] as const), d = dirFor(c), x = c.pick(rows), to = c.int(20, 900), out = `costs-${c.int(100, 999)}`;
  return {
    prompt: `Change the amount for ${x[0]} to ${to}, then export the table as a CSV file called ${out} in the folder ${d.replace(HOME, '~')}.`, maxSteps: 24, tags: ['office', 'numbers'],
    async setup(c) { await c.quit('Numbers'); writeFileSync(join(d, 'costs.csv'), ['Item,Amount', ...rows.map((r) => r.join(','))].join('\n') + '\n'); await openIn(c, NUM, join(d, 'costs.csv'), 8000); },
    check: (c) => tries(c, () => { const f = [join(d, `${out}.csv`), join(d, out, `${out}.csv`), ...list(join(d, out)).map((y) => join(d, out, y))].find((y) => existsSync(y) && y.endsWith('.csv')); if (!f) return { ok: false, detail: `no ${out}.csv; folder has ${list(d).join(', ')}` }; const got = readFileSync(f, 'utf8').trim().split(/\r?\n/).map((l) => l.split(/[,;]/).map((s) => s.replace(/"/g, '').trim())).filter((l) => l.some(Boolean)); return { ok: same(got.slice(-rows.length - 1), [['Item', 'Amount'], ...rows.map((r) => [r[0], String(r === x ? to : r[1])])]), detail: JSON.stringify(got).slice(0, 180) }; }),
    async cleanup(c) { await c.quit('Numbers'); rmSync(d, { recursive: true, force: true }); },
  };
});
const pages = fam('pages', PAG, (c) => {
  const d = dirFor(c), was = c.some(PARAS, 2), more = c.pick(PARAS.filter((p) => !was.includes(p))), out = `${c.pick(['notice', 'letter'])}-${c.int(100, 999)}`;
  return {
    prompt: `Add this sentence as a new last paragraph: "${more}" Then export the document as a Word file called ${out} in the folder ${d.replace(HOME, '~')}.`, maxSteps: 24, tags: ['office', 'pages'],
    async setup(c) { await c.quit('Pages'); writeFileSync(join(d, 'a.txt'), was.join('\n') + '\n'); c.sh('textutil', ['-convert', 'docx', '-output', join(d, 'draft.docx'), join(d, 'a.txt')]); rmSync(join(d, 'a.txt')); await openIn(c, PAG, join(d, 'draft.docx'), 8000); },
    check: (c) => tries(c, () => { const f = join(d, `${out}.docx`); if (!existsSync(f)) return { ok: false, detail: `no ${out}.docx; folder has ${list(d).join(', ')}` }; const t = text(c, f); const want = [...was, more].join(' '); return { ok: t.startsWith(want) && /^[\s\u200f\u200e]*(?:Type to enter text[\s\u200f\u200e]*)*$/.test(t.slice(want.length)) /* empty header and footer */, detail: t.slice(0, 200) }; }),
    async cleanup(c) { await c.quit('Pages'); rmSync(d, { recursive: true, force: true }); },
  };
}, true);
const keynote = fam('keynote', KEY, (c) => {
  const d = dirFor(c), out = `talk-${c.int(100, 999)}`, titles = c.some(['Why we moved', 'What it cost', 'Next steps', 'Who does what', 'Questions'], 2);
  return {
    prompt: `Make a presentation with two slides, titled "${titles[0]}" and "${titles[1]}", and export it as a PowerPoint file called ${out} in the folder ${d.replace(HOME, '~')}.`, maxSteps: 32, tags: ['office', 'keynote'],
    async setup(c) { await c.quit('Keynote'); },
    check: (c) => tries(c, () => { const f = join(d, `${out}.pptx`); if (!existsSync(f)) return { ok: false, detail: `no ${out}.pptx; folder has ${list(d).join(', ') || 'nothing'}` }; const says = [1, 2, 3].map((k) => [...unzip(c, f, `ppt/slides/slide${k}.xml`).matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(' ')); return { ok: says[0].includes(titles[0]) && says[1].includes(titles[1]) && !says[2], detail: says.map((x) => `"${x.slice(0, 50)}"`).join(' | ') }; }),
    async cleanup(c) { await c.quit('Keynote'); rmSync(d, { recursive: true, force: true }); },
  };
}, true);

/** Blender draws its whole window itself, so there is nothing to read: only eyes and shortcuts help. */
const blender = fam('blender', 'Blender', (c) => {
  const d = dirFor(c), out = `shape-${c.int(100, 999)}`, kind = c.pick(['UV Sphere', 'Cylinder', 'Torus'] as const), file = join(d, `${out}.blend`);
  return {
    prompt: `Delete the cube, add a ${kind} in its place, and save the file as ${d}/${out}.blend`, maxSteps: 24, tags: ['3d', 'blender', 'eyes'],
    async setup(c) { await c.quit('Blender'); c.sh('open', ['-a', 'Blender']); await c.sleep(7000); },
    check: (c) => tries(c, () => { if (!existsSync(file) || !statSync(file).isFile()) return { ok: false, detail: `no file ${out}.blend; folder has ${list(d).join(', ') || 'nothing'}` }; const got = c.sh(`${APPS}/Blender.app/Contents/MacOS/Blender`, ['--background', file, '--python-expr', 'import bpy;print("HAS",[o.name for o in bpy.data.objects if o.type=="MESH"])']).match(/HAS \[(.*)\]/)?.[1] ?? ''; return { ok: got.replace(/'/g, '').split(', ').length === 1 && got.includes(kind.replace('UV ', '')), detail: `meshes: ${got}` }; }),
    async cleanup(c) { await c.quit('Blender'); rmSync(d, { recursive: true, force: true }); },
  };
});

export default [sheet, letter, notes, scad, commit, numbers, pages, keynote, blender];
