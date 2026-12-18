// Other Macs Pilot can work on, and moving things between them. machines.json names them:
//   { "vm": { "script": "vm/vm.sh" } }
// The script knows how to reach that Mac: `remote` starts the link there and prints its secret, `ssh <command>` runs a
// command, `put <here> <folder there>` and `get <there> <folder here>` copy.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { homedir } from 'node:os';
import { basename, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CuaDriver } from './cua.ts';
import { REMOTE_PORT } from './remote.ts';
import { Sensor } from './sensor.ts';

export const HERE = 'mac'; // what this Mac is called in the model's words
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONFIG = join(ROOT, 'machines.json');

export type Copied = { ok: boolean; note: string };
type Found = { path: string; bytes: number } | { problem: string };

const exec = (cmd: string, args: string[], timeout = 60_000) => new Promise<{ ok: boolean; out: string }>((done) =>
  execFile(cmd, args, { timeout, maxBuffer: 8e6 }, (err, stdout, stderr) => done({ ok: !err, out: (err ? stderr || String(err) : stdout).toString().trim() })));
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

/** Folders things may be copied from: apps, documents, media, Logic's and GarageBand's shared sounds. Never keychains,
 *  SSH keys, browser profiles, mail or anything hidden. `home` is the source Mac's home folder. */
export function mayCopy(path: string, home: string): boolean {
  const p = normalize(path).replace(/\/$/, '');
  if (p.split('/').some((x) => x.startsWith('.') || x === '..')) return false;
  if (/\.(?:keychain(?:-db)?|pem|key|p12|pfx|kdbx|agilekeychain|opvault)$/i.test(p)) return false;
  const inside = (root: string) => p.startsWith(`${root}/`);
  return ['Desktop', 'Documents', 'Downloads', 'Music', 'Movies', 'Pictures', 'Applications'].some((d) => inside(join(home, d)))
    || inside('/Applications') || p === '/Library/Audio/Apple Loops' || inside('/Library/Audio/Apple Loops')
    || /^\/Library\/Application Support\/(?:Logic|GarageBand)(?:\/|$)/.test(p);
}

/** Programs run on the Mac they arrive on, so bringing one to the user's own Mac is their decision. */
export const isProgram = (path: string) => /\.(?:app|pkg|mpkg|dmg|command|sh|zsh|py|js|scpt|workflow|prefpane|component|vst3?|kext|jar)$/i.test(path.replace(/\/$/, ''));

export class Remote {
  name: string;
  cua = new CuaDriver();
  sensor = new Sensor();
  private script: string;
  private secret = '';
  private home = '';

  constructor(name: string, script: string) { this.name = name; this.script = join(ROOT, script); }

  static configured(): string[] {
    return existsSync(CONFIG) ? Object.keys(JSON.parse(readFileSync(CONFIG, 'utf8'))) : [];
  }

  static async connect(name: string, o: { pixels?: boolean; overlay?: boolean } = {}): Promise<Remote> {
    const conf = existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, 'utf8'))[name] : null;
    if (!conf) throw new Error(`no Mac called "${name}" in machines.json`);
    const r = new Remote(name, conf.script);
    const up = await exec(r.script, ['remote'], 60_000);
    r.secret = up.out.match(/^secret ([0-9a-f]{32,})$/m)?.[1] ?? '';
    if (!up.ok || !r.secret) throw new Error(`could not reach ${name}: ${up.out.slice(-200)}`);
    r.home = (await r.ssh('echo $HOME')).out;
    await r.sensor.startOn(await r.dial({ run: 'sensor', args: [...(o.pixels === false ? ['--no-pixels'] : []), ...(o.overlay === false ? ['--no-overlay'] : [])] }), o);
    await r.sensor.syncClock();
    await r.cua.startOn(await r.dial({ run: 'driver' }));
    return r;
  }

  private dial(hello: object): Promise<Socket> {
    return new Promise((done, fail) => {
      const s = connect(REMOTE_PORT, '127.0.0.1');
      s.once('error', fail);
      s.once('connect', () => { s.off('error', fail); s.on('error', () => s.destroy()); s.setNoDelay(true); s.write(JSON.stringify({ token: this.secret, ...hello }) + '\n'); done(s); });
    });
  }

  ssh(command: string, timeout?: number) { return exec(this.script, ['ssh', command], timeout); }

  /** Find what the model named: a full path, an app's name, or a file in one of the usual folders. */
  private async find(what: string, there: boolean): Promise<Found> {
    const home = there ? this.home : homedir();
    const name = what.trim().replace(/^["“'[]+|["”'\]]+$/g, '').replace(/^(?:App|Row|File):/, '').replace(/\/$/, '');
    if (/[\n\0]/.test(name) || !name) return { problem: 'say what to copy' };
    const spots = /^[~/]/.test(name) ? [name.replace(/^~/, home)]
      : [`/Applications/${name}.app`, `/Applications/${name}`, `/Applications/Utilities/${name}.app`, ...['Desktop', 'Documents', 'Downloads', 'Music', 'Music/Logic', 'Movies', 'Pictures'].map((d) => join(home, d, name))];
    for (const p of spots) {
      if (there ? !(await this.ssh(`test -e ${quote(p)}`)).ok : !existsSync(p)) continue;
      if (!mayCopy(p, home)) return { problem: `${p} is not in a folder Pilot copies from (apps, Desktop, Documents, Downloads, Music, Movies, Pictures)` };
      const du = there ? await this.ssh(`du -sk ${quote(p)}`) : await exec('du', ['-sk', p]);
      return { path: p, bytes: Number(du.out.split(/\s/)[0]) * 1024 || 0 };
    }
    return { problem: `there is no "${name}" on ${there ? this.name : HERE}${/^[~/]/.test(name) ? '' : ' in Applications, Desktop, Documents, Downloads, Music, Movies or Pictures; give its full path'}` };
  }

  /** What a copy would do, before doing it. */
  async plan(what: string, to: string): Promise<{ problem: string } | { from: string; into: string; bytes: number; replaces: boolean; program: boolean; back: boolean }> {
    const back = to === HERE;
    const f = await this.find(what, back);
    if ('problem' in f) return f;
    const [src, dst] = back ? [this.home, homedir()] : [homedir(), this.home];
    // Apps go to Applications and the rest to the same place as here; whatever comes back goes to Downloads.
    const into = back ? join(dst, 'Downloads') : f.path.startsWith(`${src}/`) ? join(dst, f.path.slice(src.length + 1), '..') : join(f.path, '..');
    const target = join(into, basename(f.path));
    const replaces = back ? existsSync(target) : (await this.ssh(`test -e ${quote(target)}`)).ok;
    const free = back ? await exec('df', ['-k', dst]) : await this.ssh('df -k "$HOME"');
    const left = Number(free.out.split('\n').pop()?.split(/\s+/)[3]) * 1024;
    if (left && left - f.bytes < 5e9) return { problem: `it is ${size(f.bytes)} and ${to} has only ${size(left)} free` };
    return { from: f.path, into, bytes: f.bytes, replaces, program: isProgram(f.path), back };
  }

  async copy(p: { from: string; into: string; bytes: number; back: boolean }): Promise<Copied> {
    const t0 = Date.now();
    const into = p.into, name = basename(p.from);
    if (!p.back) { const m = await this.ssh(`mkdir -p ${quote(into)}`); if (!m.ok) return { ok: false, note: `cannot write to ${into} there` }; }
    const r = await exec(this.script, [p.back ? 'get' : 'put', p.from, into], 3_600_000);
    if (!r.ok) return { ok: false, note: `copying failed: ${r.out.slice(-160)}` };
    const target = r.out.match(/^at (.+)$/m)?.[1] ?? join(into, name);
    const du = p.back ? await exec('du', ['-sk', target]) : await this.ssh(`du -sk ${quote(target)}`);
    if (!du.ok) return { ok: false, note: 'the copy did not arrive' };
    return { ok: true, note: `copied ${name} (${size(p.bytes)}) to ${target} on ${p.back ? HERE : this.name} in ${Math.round((Date.now() - t0) / 1000)} s; the original stays where it was` };
  }

  /** Listen to a sound file there (src/listen.ts runs on that Mac; only the description comes back). */
  async listen(file: string): Promise<string> {
    const r = await this.ssh(`source ~/.zprofile; cd ~/pilot && node --disable-warning=ExperimentalWarning src/listen.ts ${quote(file)}`, 120_000);
    if (!r.ok) throw new Error(r.out.replace(/^could not listen: /, ''));
    return r.out;
  }

  stop() { this.sensor.stop(); this.cua.stop(); }
}
