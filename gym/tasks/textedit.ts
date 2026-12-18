import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx, Family } from '../types.ts';

const ITEMS = ['milk', 'eggs', 'bread', 'apples', 'rice', 'coffee', 'tea', 'butter', 'cheese', 'onions', 'tomatoes', 'pasta', 'yogurt', 'honey', 'lemons', 'spinach', 'oats', 'beans'];
const TITLES = ['Shopping list', 'Groceries', 'To buy', 'Market run'];
let counter = 0;

export const edit: Family = {
  id: 'textedit.edit',
  app: 'TextEdit',
  make(ctx) {
    const pool = [...ITEMS].sort(() => ctx.rand() - 0.5);
    const lines = [ctx.pick(TITLES), ...pool.slice(0, ctx.int(3, 6))];
    const extra = pool[7];
    const name = `list-${Date.now() % 100000}-${++counter}.txt`;
    const file = join(ctx.sandbox, name);
    const kind = ctx.pick(['append', 'top', 'replace', 'delete'] as const);
    const victim = lines[1 + Math.floor(ctx.rand() * (lines.length - 1))];
    let want: string[];
    let prompt: string;
    switch (kind) {
      case 'append': want = [...lines, extra]; prompt = ctx.pick([`Add "${extra}" as a new last line and save.`, `Put ${extra} at the end of the list, then save the file.`]); break;
      case 'top': want = ['URGENT', ...lines]; prompt = ctx.pick([`Add a new first line that says URGENT, then save.`, `Insert the line "URGENT" above everything else and save the document.`]); break;
      case 'replace': want = lines.map((l) => (l === victim ? extra : l)); prompt = ctx.pick([`Replace "${victim}" with "${extra}" and save.`, `Change ${victim} to ${extra} in the list, then save.`]); break;
      default: want = lines.filter((l) => l !== victim); prompt = ctx.pick([`Delete the line "${victim}" and save.`, `Remove ${victim} from the list and save the file.`]);
    }
    return {
      prompt,
      maxSteps: 12,
      tags: ['textedit', kind],
      hint: { append: 'key cmd+down, type the word, key cmd+s in one reply', top: 'key cmd+up, type URGENT\\n, key cmd+s in one reply', replace: 'key cmd+a, then type the whole corrected list with \\n between the lines, then key cmd+s, in one reply', delete: 'key cmd+a, then type the whole list without that line, \\n between the lines, then key cmd+s, in one reply' }[kind],
      async setup(ctx) {
        await ctx.quit('TextEdit');
        writeFileSync(file, lines.join('\n') + '\n');
        ctx.sh('open', ['-g', '-a', 'TextEdit', file]);
        await ctx.sleep(1200);
      },
      async check() {
        if (!existsSync(file)) return { ok: false, detail: 'file missing' };
        const got = readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
        const ok = JSON.stringify(got) === JSON.stringify(want);
        return { ok, detail: ok ? 'file matches' : `file: ${JSON.stringify(got)} want ${JSON.stringify(want)}` };
      },
      async cleanup(ctx) {
        await ctx.quit('TextEdit');
        rmSync(file, { force: true });
      },
    };
  },
};

export default [edit];
