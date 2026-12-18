// Finder practice: new folder, rename, duplicate, inside a throwaway folder under the gym sandbox.
// The check lists that folder. Only in the practice VM: Finder is restarted first so the practice folder's
// window is its only one.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx, Family } from '../types.ts';

/** Show a folder as Finder's only window (VM only). */
export async function openFolder(ctx: Ctx, dir: string) {
  const f = await ctx.sensor.open('Finder');
  await ctx.sensor.menu(f.pid, ['File', 'Close All'], true);
  await ctx.sleep(250);
  await ctx.sensor.open(dir, { front: true });
  await ctx.sleep(900);
}

const FILES = ['notes.txt', 'budget.csv', 'packing list.txt', 'recipe.txt', 'invoice-0425.txt', 'todo.md', 'draft letter.txt', 'readme.txt', 'scores.csv', 'ideas.md'];
const FOLDERS = ['Receipts', 'Photos 2026', 'Taxes', 'Old drafts', 'Travel', 'Work projects', 'Archive', 'Music'];
let counter = 0;

export const files: Family = {
  id: 'finder.files',
  app: 'Finder',
  make(ctx) {
    const dirName = `practice-${Date.now() % 100000}-${++counter}`;
    const dir = join(ctx.sandbox, dirName);
    const present = [...FILES].sort(() => ctx.rand() - 0.5).slice(0, ctx.int(3, 6));
    const folders = [...FOLDERS].sort(() => ctx.rand() - 0.5).slice(0, ctx.int(0, 2));
    const newName = FOLDERS.find((f) => !folders.includes(f))!;
    const file = ctx.pick(present);
    const ext = file.slice(file.lastIndexOf('.'));
    const renamed = ctx.pick(['final', 'old', 'copy for Sam', 'v2', 'backup']);
    const renameTo = `${file.slice(0, file.lastIndexOf('.'))} ${renamed}${ext}`;
    const kind = ctx.pick(['newfolder', 'rename', 'duplicate'] as const);
    const before = [...present, ...folders];
    let want: string[];
    let prompt: string;
    switch (kind) {
      case 'newfolder':
        want = [...before, newName];
        prompt = ctx.pick([`Create a new folder called "${newName}" here.`, `Make a folder named ${newName} in this folder.`]);
        break;
      case 'rename':
        want = before.map((n) => (n === file ? renameTo : n));
        prompt = ctx.pick([`Rename "${file}" to "${renameTo}".`, `Change the name of ${file} to ${renameTo}.`]);
        break;
      default:
        want = [...before, `${file.slice(0, file.lastIndexOf('.'))} copy${ext}`];
        prompt = ctx.pick([`Make a copy of "${file}".`, `Duplicate the file ${file}.`]);
    }
    const sorted = (xs: string[]) => [...xs].sort((a, b) => a.localeCompare(b));
    return {
      prompt,
      launch: { window: dirName }, // Finder may have other windows open: work in the practice folder's
      maxSteps: 10,
      tags: ['finder', kind],
      hint: { newfolder: 'key cmd+shift+n, then type the name ending with \\n, in one reply', rename: 'click the file, key return, then type the new name ending with \\n, in one reply', duplicate: 'click the file and key cmd+d in one reply' }[kind],
      async setup(ctx) {
        // Your own Finder windows are never closed or used for practice: VM only.
        if (!ctx.inVm) throw new Error('Finder practice runs only in the practice VM (PILOT_GYM_VM=1)');
        mkdirSync(dir, { recursive: true });
        for (const f of present) writeFileSync(join(dir, f), `${f}\n`);
        for (const f of folders) mkdirSync(join(dir, f));
        await openFolder(ctx, dir);
      },
      async check() {
        if (!existsSync(dir)) return { ok: false, detail: 'folder missing' };
        const got = sorted(readdirSync(dir).filter((n) => !n.startsWith('.')));
        const ok = JSON.stringify(got) === JSON.stringify(sorted(want));
        return { ok, detail: ok ? 'folder matches' : `folder: ${JSON.stringify(got)} want ${JSON.stringify(sorted(want))}` };
      },
      async cleanup() {
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
};

export default [files];
