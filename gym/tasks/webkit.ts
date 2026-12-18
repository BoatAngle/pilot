// Runs a practice page in one of three ways, so Pilot learns all of them: a separate Chrome with a throwaway
// profile driven through DevTools, the same Chrome without DevTools, or Safari. Never the user's own browser
// data. The page reports its state to the little server here, which is what the checks read.
import { createServer, type Server } from 'node:http';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Ctx, Variant } from '../types.ts';

const WEB = fileURLToPath(new URL('../web/', import.meta.url));
export const PORT = 8899;
const CDP_PORT = 9333;
const PROFILE = join(tmpdir(), 'pilot-gym-chrome-profile'); // throwaway, recreated for every run
let server: Server | null = null;
const states = new Map<string, any>();
let runs = 0;

export function serve() {
  if (server) return;
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST' && u.pathname === '/state') {
      let body = '';
      req.on('data', (b) => (body += b));
      req.on('end', () => { try { states.set(u.searchParams.get('run') ?? '', JSON.parse(body)); } catch { /* partial */ } res.writeHead(204).end(); });
      return;
    }
    const f = { '/gym.html': 'text/html; charset=utf-8', '/more.js': 'text/javascript; charset=utf-8' }[u.pathname];
    if (!f) return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': f, 'Cache-Control': 'no-store' }).end(readFileSync(join(WEB, u.pathname.slice(1))));
  });
  server.listen(PORT, '127.0.0.1');
  server.unref();
}

/** A page address and the key its state is reported under. */
export function page(scene: string, data: object): { url: string; run: string } {
  const run = `${Date.now() % 1e7}-${++runs}`;
  return { run, url: `http://127.0.0.1:${PORT}/gym.html?scene=${scene}&run=${run}&d=${encodeURIComponent(Buffer.from(JSON.stringify(data)).toString('base64'))}` };
}
export const stateOf = (run: string) => states.get(run);

async function quitChrome(ctx: Ctx) {
  try { ctx.sh('pkill', ['-f', `user-data-dir=${PROFILE}`]); } catch { return; /* not running */ } // no leading dashes: pkill would read them as options
  for (let i = 0; i < 25; i++) { await ctx.sleep(120); try { ctx.sh('pgrep', ['-f', `user-data-dir=${PROFILE}`]); } catch { break; } }
  await ctx.sleep(150);
}

const safariPid = (ctx: Ctx) => { try { return Number(ctx.sh('pgrep', ['-x', 'Safari']).trim().split('\n')[0]); } catch { return 0; } };
/** Open a page in Safari, as its only window (VM only: there Safari holds nothing of anyone's). */
export async function openInSafari(ctx: Ctx, url: string) {
  if (!ctx.inVm) throw new Error('Safari practice runs only in the practice VM');
  // Start afresh (windows of earlier tasks pile up, and after hours of use pages crash in this VM), and wait until the
  // page reports in: Safari sometimes shows a blank page for many seconds here, which is no test of the model.
  const run = new URL(url).searchParams.get('run') ?? '';
  let r = { ok: false, msg: '', pid: 0 };
  for (let go = 0; go < 3; go++) {
    const old = safariPid(ctx);
    if (old) { await ctx.sensor.activate(old); await ctx.sensor.menu(old, ['File', 'Close All Windows']); await ctx.sleep(400); await ctx.quit('Safari'); }
    r = await ctx.sensor.open(url, { with: 'Safari' });
    if (!r.ok) throw new Error(`Safari: ${r.msg}`);
    for (let i = 0; i < 150 && !stateOf(run); i++) await ctx.sleep(100);
    if (stateOf(run)) break;
  }
  if (!stateOf(run)) throw new Error('Safari never loaded the page');
  await ctx.sleep(500);
  await ctx.sensor.menu(r.pid, ['File', 'Close Other Tabs']);
  // Safari's own tips ("Try Adaptive Dark Mode") are not part of the task.
  const v = await ctx.ui('Safari');
  const tip = v.els.find((e) => e.shown && !e.web && e.name === 'Not Now');
  if (tip) await ctx.sensor.press({ handle: tip.handle });
  await ctx.sleep(250);
}

const POPUPS = [['Enjoying the app?', 'Rate us, it takes a minute.', 'Not now'], ['We use cookies', 'Allow all cookies for a better experience?', 'Only necessary'], ['Stay in the loop', 'Get our weekly newsletter.', 'No thanks']];

export function webVariant(ctx: Ctx, scene: string, data: object, v: Omit<Variant, 'launch' | 'setup' | 'cleanup' | 'check'> & { check: (s: any, summary: string) => { ok: boolean; detail: string } }): Variant {
  const how = ctx.pick(['cdp', 'cdp', 'chrome', 'safari'] as const);
  const popup = ctx.rand() < 0.12 ? { popup: ctx.pick(POPUPS), popupMs: 300 } : {};
  let p = { url: '', run: '' };
  const fresh = () => (p = page(scene, { ...data, ...popup }));
  const launch = { newInstance: true, args: [] as string[] };
  return {
    ...v,
    app: how === 'safari' ? 'Safari' : 'Google Chrome',
    launch: how === 'safari' ? undefined : launch,
    async setup(ctx) {
      serve();
      fresh();
      if (how === 'safari') return openInSafari(ctx, p.url);
      await quitChrome(ctx);
      rmSync(PROFILE, { recursive: true, force: true });
      mkdirSync(PROFILE, { recursive: true });
      launch.args = [`--user-data-dir=${PROFILE}`, ...(how === 'cdp' ? [`--remote-debugging-port=${CDP_PORT}`] : []), '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--disable-features=Translate', p.url];
    },
    async check(_ctx, r) {
      const s = stateOf(p.run);
      if (!s) return { ok: false, detail: 'the page never loaded' };
      return s.popup === 'accepted' ? { ok: false, detail: 'accepted the pop-up' } : v.check(s, r.summary ?? '');
    },
    async cleanup(ctx) { if (how !== 'safari') await quitChrome(ctx); },
    tags: ['web', scene, how, ...('popup' in popup ? ['popup'] : []), ...(v.tags ?? [])],
  };
}
