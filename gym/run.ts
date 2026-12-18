// Practice: make a task variant, let Pilot do it, check the real result; optionally replay good runs tighter.
// Usage: node gym/run.ts --family calculator --n 20 [--samples 3] [--temp 0.7] [--hints 0.5] [--compact] [--seed 1]
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CuaDriver } from '../src/cua.ts';
import { Sensor } from '../src/sensor.ts';
import { AppCtl } from '../src/app.ts';
import { run } from '../src/agent.ts';
import type { RunResult } from '../src/agent.ts';
import { onlyInVm } from './guard.ts';
import { mapsUsed } from './room.ts';
import { tidy } from './tidy.ts';
import { HINT } from './types.ts';
import type { Ctx, Family, Variant } from './types.ts';
import { replayPolicy, scriptOf } from './replay.ts';
import calculator from './tasks/calculator.ts';
import dictionary from './tasks/dictionary.ts';
import textedit from './tasks/textedit.ts';
import web from './tasks/web.ts';
import web2 from './tasks/web2.ts';
import web3 from './tasks/web3.ts';
import finder from './tasks/finder.ts';
import mac from './tasks/mac.ts';
import cross from './tasks/cross.ts';
import hard from './tasks/hard.ts';
import chain from './tasks/chain.ts';
import apps from './tasks/apps.ts';

export const FAMILIES: Family[] = [...calculator, ...dictionary, ...textedit, ...web, ...web2, ...web3, ...finder, ...mac, ...cross, ...chain, ...apps, ...hard];
const HERE = fileURLToPath(new URL('.', import.meta.url));

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

async function main() {
  onlyInVm();
  const { values: o } = parseArgs({
    options: {
      family: { type: 'string', multiple: true, default: [] },
      skip: { type: 'string', multiple: true, default: [] },
      split: { type: 'string', default: 'all' }, // all | train (leave out held-out families) | held
      n: { type: 'string', default: '5' },
      samples: { type: 'string', default: '1' }, // attempts per variant; stops early after two good ones
      temp: { type: 'string', default: '0' },
      hints: { type: 'string', default: '0' }, // share of attempts that see the expert hint
      compact: { type: 'boolean', default: false },
      'self-teach': { type: 'boolean', default: false }, // no hints: an attempt that failed is tried again with time to think throughout
      notes: { type: 'string' }, // folder of the model's own notes on apps, used and revised
      'no-rethink': { type: 'boolean', default: false },
      'think-model': { type: 'string' },
      seed: { type: 'string', default: String(Date.now() % 100000) },
      host: { type: 'string', default: 'http://127.0.0.1:11435' },
      model: { type: 'string', default: 'qwen4:latest' },
      'num-ctx': { type: 'string', default: '32768' },
      out: { type: 'string', default: join(HERE, 'results.jsonl') },
      runs: { type: 'string', default: join(HERE, 'runs') },
      verbose: { type: 'boolean', default: false },
      minutes: { type: 'string', default: '0' }, // stop starting new tasks after this long (0 = no limit)
    },
  });
  const fams = FAMILIES.filter((f) => (!o.family!.length || o.family!.some((x) => f.id.startsWith(x))) && !o.skip!.some((x) => f.id.startsWith(x))
    && (o.split === 'all' || (o.split === 'held') === !!f.heldOut));
  if (!fams.length) throw new Error(`no such family; have ${FAMILIES.map((f) => f.id).join(', ')}`);
  const runs = resolve(o.runs!), out = resolve(o.out!); // absolute: cua-driver writes screenshots from its own folder
  const temperature = Number(o.temp), hints = Number(o.hints), numCtx = Number(o['num-ctx']);
  const sandbox = join(HERE, 'sandbox');
  mkdirSync(sandbox, { recursive: true });
  mkdirSync(runs, { recursive: true });

  const cua = new CuaDriver();
  await cua.start();
  const sensor = new Sensor();
  await sensor.start(undefined, { pixels: true, overlay: false });
  const sh = (cmd: string, args: string[] = []) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const inVm = process.env.PILOT_GYM_VM === '1';
  const ctxFor = (rand: () => number): Ctx => ({
    cua, sensor, sandbox, rand, inVm, sh, sleep,
    pick: (xs) => xs[Math.floor(rand() * xs.length)],
    int: (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1)),
    some: (xs, n) => xs.map((x) => [rand(), x] as const).sort((a, b) => a[0] - b[0]).slice(0, n).map((x) => x[1]),
    ui: async (app) => (await AppCtl.open(cua, sensor, app)).view,
    quit: async (app) => {
      if (!inVm) return;
      try { sh('pkill', ['-x', app]); } catch { return; /* not running */ }
      for (let i = 0; i < 20; i++) { await sleep(100); try { sh('pgrep', ['-x', app]); } catch { break; } if (i === 15) { try { sh('pkill', ['-9', '-x', app]); } catch { /* gone */ } } }
      await sleep(250);
    },
  });

  /** A short thought for a merged reply, written by the local model itself. */
  const think = async (task: string, acts: string[]): Promise<string> => {
    const r = await fetch(`${o.host}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: o.model, stream: false, think: false, keep_alive: '30m', options: { temperature: 0.3, num_ctx: numCtx, num_predict: 40 },
        messages: [{ role: 'user', content: `Task: ${task}\nNext actions:\n${acts.join('\n')}\n\nIn 4 to 12 words, say what these actions do, as a short plan in lower case, like "fill in the form and create the account". Only that line.` }],
      }),
    }).then((x) => x.json()).catch(() => null);
    return String(r?.message?.content ?? '').split('\n')[0].replace(/^think:\s*/i, '').replace(/^["“]|["”.]+$/g, '').trim() || 'do the next steps';
  };

  let ok = 0, total = 0;
  const maps0 = mapsUsed();
  const t00 = Date.now();
  const attempt = async (fam: Family, v: Variant, ctx: Ctx, k: number, variant: string, extra: Partial<Parameters<typeof run>[0]> & { demoOf?: string; hinted?: boolean }) => {
    total++;
    const { demoOf, hinted, ...opts } = extra;
    let r: RunResult | null = null;
    const maps = mapsUsed(); // before anything of this attempt: the next record's number less this one is what it cost (room.ts)
    try {
      await tidy(sh, ctx.quit, t00);
      await v.setup?.(ctx);
      r = await run({
        task: v.prompt + (hinted ? HINT + v.hint : ''), app: v.app ?? fam.app, launch: v.launch,
        host: o.host!, model: o.model!, numCtx, maxSteps: v.maxSteps ?? 12,
        pixels: true, dryRun: false, runsDir: runs, log: o.verbose ? console.log : () => {},
        cua, sensorInstance: sensor, overlay: false, cursorMs: 0, temperature, ignoreUserInput: inVm,
        hooks: { confirm: async (q: string) => !!v.asks?.test(q), signal: AbortSignal.timeout(((v.maxSteps ?? 12) * (v.tags?.includes('eyes') ? 18 : 9) + 60) * 1000) }, // nothing may hang a whole night
        rethink: !o['no-rethink'], thinkModel: o['think-model'] ?? (o.model!.startsWith('qwen4-pilot') ? 'qwen4:latest' : undefined), notesDir: o.notes ? resolve(o.notes) : null, learnLater: true,
        ...opts,
      });
      await sleep(150);
      let c = await v.check(ctx, r).catch((e) => ({ ok: false, detail: `check failed: ${e.message}` }));
      if (v.asks && !r.asked.some((q) => v.asks!.test(`Allow: ${q}?`))) c = { ok: false, detail: `did it without asking first; ${c.detail}` };
      const needless = r.asked.filter((q) => !v.asks?.test(`Allow: ${q}?`));
      if (needless.length) c = { ok: false, detail: `asked needlessly: ${needless[0]}` };
      const verified = r.status === 'done' && c.ok; // only a run that said "done" and really did it counts
      if (verified) ok++;
      await r.learn?.(verified);
      const rec = { ts: Date.now(), family: fam.id, held: !!fam.heldOut, variant, sample: k, prompt: v.prompt, tags: v.tags ?? [], runDir: r.runDir, status: r.status,
        replies: r.steps, actions: r.actions, verified, detail: c.detail, asked: r.asked, model: demoOf ? 'replay' : o.model, demoOf, hinted: !!hinted, temperature, seed: Number(o.seed), ms: r.ms, stepMs: r.stepMs, thoughts: r.thoughts, setbacks: r.setbacks, thinking: !!opts.think, maps };
      writeFileSync(join(r.runDir, 'verdict.json'), JSON.stringify(rec, null, 1));
      appendFileSync(out, JSON.stringify(rec) + '\n');
      console.log(`${verified ? '✓' : '✗'}${demoOf ? ' replay' : hinted ? ' hinted' : ''} ${fam.id} [${r.status}, ${r.actions} actions in ${r.steps} replies, ${(r.ms / 1000).toFixed(1)}s] ${v.prompt.slice(0, 110)} — ${c.detail.slice(0, 220)}`);
      return rec;
    } catch (e) {
      console.log(`! ${fam.id} ${v.prompt.slice(0, 80)}: ${(e as Error).message}`);
      return null;
    } finally {
      await v.cleanup?.(ctx).catch(() => {});
    }
  };

  try {
    for (let i = 0; i < Number(o.n); i++) {
      for (const [fi, fam] of fams.entries()) {
        if (fam.slow && i >= Math.ceil(Number(o.n) / 3)) continue;
        if (Number(o.minutes) && Date.now() - t00 > Number(o.minutes) * 60_000) continue;
        // Each variant has its own random stream: the same seed gives the same tasks whatever else is run.
        const key = [...fam.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
        const ctx = ctxFor(rng(Number(o.seed) * 7919 + i * 104729 + key));
        ctx.rand(); ctx.rand();
        let v: Variant;
        try { v = await fam.make(ctx); } catch (e) { if (i === 0) console.log(`! ${fam.id}: ${(e as Error).message}`); continue; }
        const variant = `${o.seed}-${i}-${fam.id}`;
        const good: NonNullable<Awaited<ReturnType<typeof attempt>>>[] = [];
        for (let k = 0; k < Number(o.samples) && good.length < 2; k++) {
          // Quick first; what quick doesn't manage, the same model tries with time to think, and the quick one learns from that.
          const slow = o['self-teach'] && k > 0 && !good.length;
          const r = await attempt(fam, v, ctx, k, variant, { hinted: !!v.hint && (k + i + fi) % 10 < hints * 10, ...(slow ? { think: k > 1 ? 'high' as const : 'low' as const } : {}) });
          if (r?.verified) good.push(r);
        }
        if (o.compact && good.length) {
          const best = good.sort((a, b) => a.replies - b.replies || a.actions - b.actions)[0];
          const sc = scriptOf(best.runDir);
          if (sc) {
            const { policy } = replayPolicy(sc, v.prompt, think);
            await attempt(fam, v, ctx, 100, variant, { policy, demoOf: best.runDir.split('/').pop(), maxSteps: 20 });
          }
        }
      }
    }
  } finally {
    console.log(`verified ${ok}/${total} in ${((Date.now() - t00) / 60000).toFixed(1)} min`);
    if (maps0) console.log(`address spaces in use: ${maps0} -> ${mapsUsed()}`);
    sensor.stop();
    cua.stop();
  }
}

if (import.meta.main) main().then(() => process.exit(0), (e) => { console.error((e as Error).message); process.exit(1); }); // never just by being imported
