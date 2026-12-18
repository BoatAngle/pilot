// Long jobs made by chance: two or three ordinary practice tasks in different apps, given as one request. Nobody writes
// them, so there is no end of them; each part keeps its own real check, and all parts have to be right.
import type { Ctx, Family, Variant } from '../types.ts';
import calculator from './calculator.ts';
import mac from './mac.ts';
import textedit from './textedit.ts';
import web from './web.ts';
import web2 from './web2.ts';
import web3 from './web3.ts';
import finder from './finder.ts';

const pages = [...web, ...web2, ...web3].filter((f) => !f.heldOut);
/** Parts that can wait in the background while another app is in front. */
const apps = [...textedit, ...finder, ...calculator, ...mac].filter((f) => !f.heldOut && !['mac.organise', 'mac.format'].includes(f.id));
const named = (f: Family, v: Variant) => `In ${v.app ?? f.app}${v.launch?.window ? `, in the window "${v.launch.window}"` : ''}: ${v.prompt}`;

async function chain(c: Ctx, count: number): Promise<Variant> {
  const others: Family[] = [];
  for (const f of c.some(apps, apps.length)) if (others.length < count - 1 && !others.some((o) => o.app === f.app)) others.push(f);
  const first = c.pick(pages), fams = [...others, first], vs: Variant[] = [];
  for (const f of fams) vs.push(await f.make(c));
  const web = vs.at(-1)!, order = c.rand() < 0.5 ? [vs.length - 1, ...others.keys()] : [...others.keys(), vs.length - 1];
  return {
    prompt: order.map((k, i) => `${i + 1}. ${named(fams[k], vs[k])}`).join('\n'),
    app: web.app, launch: web.launch, maxSteps: vs.reduce((a, v) => a + (v.maxSteps ?? 10), 4), tags: ['long', ...fams.map((f) => f.id)], asks: web.asks,
    async setup(ctx) { for (const v of vs) await v.setup?.(ctx); }, // the page last: it is in front at the start
    async check(ctx, r) {
      const got: string[] = []; let ok = true;
      for (const k of order) { const x = await vs[k].check(ctx, r).catch((e) => ({ ok: false, detail: String(e.message) })); if (!x.ok) { ok = false; got.push(`${fams[k].id}: ${x.detail.slice(0, 110)}`); } }
      return { ok, detail: ok ? `all ${vs.length} parts right` : got.join('; ') };
    },
    async cleanup(ctx) { for (const v of vs) await v.cleanup?.(ctx).catch(() => {}); },
  };
}

const fam = (id: string, n: number): Family => ({ id: `chain.${id}`, app: 'Google Chrome', make(c) { if (!c.inVm) throw new Error('runs only in the practice VM'); return chain(c, n); } });
export default [fam('two', 2), fam('two-more', 2), fam('three', 3)];
