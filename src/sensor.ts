// Bridge to the Swift sensor (sensor/.build/release/pilot-sensor): accessibility events,
// window-scoped pixel changes, the Esc-Esc kill switch and user-takeover signals.
import { spawn } from 'node:child_process';
import type { Duplex, Readable, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { onLines } from './lines.ts';
import { fileURLToPath } from 'node:url';

import type { RawSnap } from './view.ts';

export type SensorEvent = { t: string; ts: number; [k: string]: any };
export type Rect = { x: number; y: number; w: number; h: number };
export type ElementMatch = { pid: number; role: string; label?: string; title?: string; id?: string; window?: string };
export type OverlayStyle = 'act' | 'risk' | 'point';
export type Toggle = { role: string; value: number; label?: string; title?: string; id?: string };
export type AppState = {
  toggles: Toggle[];
  window: { title: string; frame: Rect | null } | null;
  focused: { role?: string; label?: string; title?: string; id?: string } | null;
  /** Text areas' contents (first 4000 chars), length and caret, with the window they are in. */
  texts: TextInfo[];
};

export type TextInfo = { window: string; value: string; length: number; caret?: number; selected?: number };

export const DEFAULT_SENSOR_BIN = fileURLToPath(new URL('../sensor/.build/release/pilot-sensor', import.meta.url));

export class Sensor extends EventEmitter {
  private proc: { stdin: Writable; kill: () => void } | null = null;
  private stopping = false;
  private restarts = 0;
  private watched = 0;
  private skew = 0; // how far the other Mac's clock is ahead of this one's
  events: SensorEvent[] = [];
  killSwitch = false;
  pixels = false;
  overlay = false;
  overlayWindows: number[] = [];
  excludedWindows = -1;
  frontmostPid = 0;
  errors: string[] = [];

  async start(bin = DEFAULT_SENSOR_BIN, opts: { pixels?: boolean; overlay?: boolean } = {}): Promise<void> {
    if (!existsSync(bin)) throw new Error(`sensor not built: run "npm run build:sensor" (looked for ${bin})`);
    const args = [...(opts.pixels === false ? ['--no-pixels'] : []), ...(opts.overlay === false ? ['--no-overlay'] : [])];
    const p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    // If it dies (one odd app was enough once), start it again: nothing else notices more than a short pause.
    p.once('exit', () => {
      if (this.stopping || this.restarts >= 20) return;
      this.restarts++;
      this.errors.push(`the sensor stopped and was started again (${this.restarts})`);
      setTimeout(() => { if (!this.stopping) void this.start(bin, opts).then(() => { if (this.watched) this.watch(this.watched); }); }, 150);
    });
    p.stdin.on('error', () => {});
    await this.listen(p.stdout, p.stdin, () => p.kill(), opts);
  }

  /** The sensor of another Mac, over a connection that is already open. */
  async startOn(link: Duplex, opts: { pixels?: boolean } = {}): Promise<void> {
    await this.listen(link, link, () => link.destroy(), opts);
  }

  /** Event times come from the Mac they happened on: learn the difference, so "since" means the same on both. */
  async syncClock(): Promise<void> {
    const seen: [number, number][] = [];
    for (let i = 0; i < 7; i++) {
      const t0 = Date.now(), e = await this.request('peek', { handle: -1 }, 'result', 1000), t1 = Date.now();
      if (e) seen.push([t1 - t0, e.ts + this.skew - (t0 + t1) / 2]);
    }
    seen.sort((a, b) => a[0] - b[0]); // the quickest answer tells the time best
    if (seen.length) this.skew = Math.round(seen[0][1]);
  }

  private async listen(from: Readable, to: Writable, kill: () => void, opts: { pixels?: boolean }): Promise<void> {
    this.proc = { stdin: to, kill };
    onLines(from, (line) => {
      let e: SensorEvent;
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      if (this.skew && e.ts) e.ts -= this.skew;
      if (e.t === 'ready' && e.part === 'kill_switch') this.killSwitch = true;
      if (e.t === 'ready' && e.part === 'pixels') this.pixels = true;
      if (e.t === 'ready' && e.part === 'overlay') {
        this.overlay = true;
        this.overlayWindows = e.windows ?? [];
      }
      if (e.t === 'ready' && e.part === 'pixels_filter') this.excludedWindows = e.excluded_windows;
      if (e.t === 'app') this.frontmostPid = e.pid;
      if (e.t === 'error') this.errors.push(e.msg);
      this.events.push(e);
      if (this.events.length > 5000) this.events.splice(0, 1000);
      this.emit('event', e);
      // 'error' is special to EventEmitter (it throws with no listener); sensor problems are collected in .errors instead.
      this.emit(e.t === 'error' ? 'sensor_error' : e.t, e);
    });
    // Wait for the event tap and capture stream to come up (or report why they can't).
    const t0 = Date.now();
    const wantPixels = opts.pixels !== false;
    while (Date.now() - t0 < 1500) {
      const tapDone = this.killSwitch || this.errors.some((m) => m.includes('kill switch'));
      const pixDone = !wantPixels || this.pixels || this.errors.some((m) => m.includes('pixel'));
      if (tapDone && pixDone) break;
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  private send(cmd: object) {
    this.proc?.stdin.write(JSON.stringify(cmd) + '\n');
  }

  watch(pid: number) {
    this.watched = pid;
    this.send({ cmd: 'watch', pid });
  }

  private nextReq = 1;

  private request(cmd: string, args: object, replyType: string, timeoutMs: number): Promise<SensorEvent | null> {
    const req = this.nextReq++;
    return new Promise((resolve) => {
      const onReply = (e: SensorEvent) => {
        if (e.req !== req) return;
        clearTimeout(timer);
        this.off(replyType, onReply);
        resolve(e);
      };
      const timer = setTimeout(() => {
        this.off(replyType, onReply);
        resolve(null);
      }, timeoutMs);
      this.on(replyType, onReply);
      this.send({ cmd, req, ...args });
    });
  }

  /**
   * Press an element directly via AX (a few ms). The sensor refuses unless exactly one
   * element in the app matches all given fields, so this never presses the wrong thing.
   * Pass a handle from locate() to press exactly the element that was highlighted.
   */
  async press(m: ElementMatch | { handle: number; action?: string; reveal?: boolean }, timeoutMs = 1500): Promise<{ ok: boolean; msg: string; ms: number }> {
    const e = await this.request('press', m, 'result', timeoutMs);
    return e ? { ok: !!e.ok, msg: e.msg ?? '', ms: e.ms ?? 0 } : { ok: false, msg: 'timeout', ms: timeoutMs };
  }

  /**
   * What the accessibility tree from cua-driver doesn't say: on/off state of toggles, which
   * window has focus, and which element receives keystrokes.
   */
  async appState(pid: number, timeoutMs = 600): Promise<AppState | null> {
    const e = await this.request('state', { pid }, 'result', timeoutMs);
    if (!e?.ok) return null;
    const w = e.window;
    return {
      toggles: e.items ?? [],
      window: w ? { title: w.title ?? '', frame: typeof w.x === 'number' ? { x: w.x, y: w.y, w: w.w, h: w.h } : null } : null,
      focused: e.focused ?? null,
      texts: e.texts ?? [],
    };
  }

  /** Type text as real key events into an element (by handle or match) or the current focus. */
  async typeText(args: { pid: number; text: string; handle?: number; /** only if the element really gets the focus */ strict?: boolean; /** also believe the element's own word that it has it */ own?: boolean; /** like a keyboard, to what has the cursor on this Mac */ hid?: boolean } & Partial<ElementMatch>): Promise<{ ok: boolean; ms: number }> {
    const e = await this.request('type', args, 'result', 5000 + args.text.length * 5);
    return { ok: !!e?.ok, ms: e?.ms ?? 0 };
  }

  /** The web page area under a screen point (outermost, so iframes map to the page's viewport). */
  async webAreaAt(pid: number, x: number, y: number): Promise<Rect | null> {
    const e = await this.request('hit', { pid, x, y }, 'result', 1000);
    return e?.ok && typeof e.web_x === 'number' ? { x: e.web_x, y: e.web_y, w: e.web_w, h: e.web_h } : null;
  }

  /** Press the menu item with this keyboard shortcut (e.g. key "s", mods ["cmd"]) through accessibility. */
  async menuKey(pid: number, key: string, mods: string[], activate = false, press = true): Promise<{ ok: boolean; msg: string; title?: string; seen?: string[]; visited?: number }> {
    const e = await this.request('menukey', { pid, key, mods, activate, press }, 'result', 2500);
    return { ok: !!e?.ok, msg: e?.msg ?? 'timeout', title: e?.title, ...(e?.seen ? { seen: e.seen, visited: e.visited } : {}) };
  }

  /** cmd+a in a text element: select its whole text by setting the selection (works in the background). */
  async selectAll(pid: number): Promise<{ ok: boolean; msg: string }> {
    const e = await this.request('selectall', { pid }, 'result', 1000);
    return { ok: !!e?.ok, msg: e?.msg ?? 'timeout' };
  }

  /** Make a window (by title) the app's main window. */
  async raise(pid: number, title: string): Promise<boolean> {
    const e = await this.request('raise', { pid, title }, 'result', 1000);
    return !!e?.ok;
  }

  // ---- fast reading and direct commands (Snap.swift) ----

  /** One read of the app's working window: elements with handles, windows, menu names (10-30 ms). */
  async snap(pid: number, o: { win?: number; known?: number[]; last_focus?: number; prefer_title?: string; max?: number } = {}): Promise<RawSnap | null> {
    const e = await this.request('snap', { pid, ...o }, 'result', 4000);
    return e?.ok ? (e as unknown as RawSnap) : null;
  }

  /** Press a menu command by path (["File", "Save"]), or list a menu's items when the path ends at a menu. */
  async menu(pid: number, path: string[], activate = false): Promise<{ ok: boolean; msg: string; items?: string[]; path?: string[]; enabled?: boolean }> {
    const e = await this.request('menu', { pid, path, activate }, 'result', 4000);
    return { ok: !!e?.ok, msg: e?.msg ?? 'timeout', items: e?.items, path: e?.path, enabled: e?.enabled };
  }

  /** Is this menu command ticked? null: no such command. */
  async menuState(pid: number, path: string[]): Promise<boolean | null> {
    const e = await this.request('menu', { pid, path, press: false }, 'result', 4000);
    return e?.ok ? !!e.ticked : null;
  }

  /** Open an app by name, or a file or web address in its app (or the app given). */
  async open(what: string, o: { with?: string; front?: boolean } = {}): Promise<{ ok: boolean; msg: string; pid: number; name: string; bundle: string }> {
    const e = await this.request('open', { what, ...o }, 'result', 20_000);
    return { ok: !!e?.ok, msg: e?.msg ?? 'timeout', pid: e?.pid ?? 0, name: e?.name ?? '', bundle: e?.bundle ?? '' };
  }

  /** Bring an app to the front; resolves once it is. Returns the pid that was in front. */
  async activate(pid: number): Promise<{ ok: boolean; previous: number }> {
    const e = await this.request('activate', { pid }, 'result', 2000);
    return { ok: !!e?.ok, previous: e?.previous ?? 0 };
  }

  /** Real mouse input at a screen point; only meaningful while the app is in front. */
  async mouse(kind: 'click' | 'right' | 'double' | 'drag' | 'move', x: number, y: number, to?: { x: number; y: number }, mods: string[] = [], /** leave the pointer there */ stay = false): Promise<boolean> {
    const e = await this.request('mouse', { kind, x, y, mods, ...(stay ? { restore: false } : {}), ...(to ? { x2: to.x, y2: to.y } : {}) }, 'result', 4000);
    return !!e?.ok;
  }

  /** Questions macOS itself has on screen (permissions, first opening of an app, passwords). */
  async prompts(): Promise<{ pid: number; owner: string; window: number }[]> {
    const e = await this.request('prompts', {}, 'result', 800);
    return e?.ok ? e.prompts ?? [] : [];
  }

  /** A real key press, if the app is in front. */
  async key(pid: number, key: string, mods: string[] = [], /** press the modifier keys too, one by one, as fingers do */ real = false): Promise<boolean> {
    const e = await this.request('key', { pid, key, mods, ...(real ? { real } : {}) }, 'result', 1000);
    return !!e?.ok;
  }

  async scroll(pid: number, win: number, direction: string, handle?: number): Promise<{ ok: boolean; msg: string }> {
    const e = await this.request('scroll', { pid, win, direction, ...(handle !== undefined ? { handle } : {}) }, 'result', 2000);
    return { ok: !!e?.ok, msg: e?.msg ?? 'timeout' };
  }

  async setValue(handle: number, v: { text?: string; number?: number }): Promise<{ ok: boolean; value: string }> {
    const e = await this.request('setvalue', { handle, ...v }, 'result', 2000);
    return { ok: !!e?.ok, value: e?.value ?? '' };
  }

  /** An element's value and place right now; ok is false when it no longer exists. */
  async peek(handle: number): Promise<{ ok: boolean; value?: string; /** what a slider shows */ shows?: string; len?: number; selected?: boolean; frame: Rect | null }> {
    const e = await this.request('peek', { handle }, 'result', 1000);
    return { ok: !!e?.ok, value: e?.value, shows: e?.shows, len: e?.len, selected: e?.selected, frame: typeof e?.x === 'number' ? { x: e.x, y: e.y, w: e.w, h: e.h } : null };
  }

  /** Make a window (its handle from a read) the one that gets the keys. */
  async raiseWindow(handle: number): Promise<boolean> {
    const e = await this.request('raise', { handle }, 'result', 1000);
    return !!e?.ok;
  }

  /** Find the element (unique match only) and its screen frame, without touching it. */
  async locate(m: ElementMatch, timeoutMs = 1500): Promise<{ handle: number; frame: Rect | null } | null> {
    const e = await this.request('locate', m, 'result', timeoutMs);
    if (!e?.ok) return null;
    const frame = typeof e.x === 'number' && e.w > 0 && e.h > 0 ? { x: e.x, y: e.y, w: e.w, h: e.h } : null;
    return { handle: e.handle, frame };
  }

  // ---- overlay (no-ops when the overlay is off) ----

  highlight(r: Rect, label: string, style: OverlayStyle = 'act') {
    if (this.overlay) this.send({ cmd: 'highlight', ...r, label, style });
  }

  /** Glide the ghost cursor to a point; resolves when it arrives. */
  async cursorTo(x: number, y: number, ms: number, style: OverlayStyle = 'act') {
    if (this.overlay) await this.request('cursor', { x, y, ms, style }, 'cursor_done', ms + 500);
  }

  ripple(x: number, y: number) {
    if (this.overlay) this.send({ cmd: 'ripple', x, y });
  }

  caption(text: string, kind: 'info' | 'listen' | 'speak' | 'done' | 'fail' | 'ask' | 'point' = 'info', o: { stop?: boolean; hideMs?: number } = {}) {
    if (this.overlay) this.send({ cmd: 'caption', text, kind, stop: !!o.stop, hide_ms: o.hideMs ?? 0 });
  }

  clearOverlay() {
    if (this.overlay) this.send({ cmd: 'clear' });
  }

  styleOverlay(colors: { accent?: string; risk?: string; point?: string; caption_bg?: string; caption_fg?: string }) {
    if (this.overlay) this.send({ cmd: 'style', ...colors });
  }

  private nextAsk = 1;

  /** On-screen Allow / Don't. Resolves false on Don't, abort or timeout. */
  ask(text: string, signal?: AbortSignal, timeoutMs = 120_000): Promise<boolean> {
    if (!this.overlay) return new Promise(() => {}); // never answers: other sources decide
    const id = this.nextAsk++;
    this.send({ cmd: 'ask', id, text });
    return new Promise((resolve) => {
      const done = (v: boolean) => {
        clearTimeout(timer);
        this.off('answer', onAnswer);
        this.send({ cmd: 'dismiss_ask' });
        resolve(v);
      };
      const onAnswer = (e: SensorEvent) => e.id === id && done(!!e.allow);
      const timer = setTimeout(() => done(false), timeoutMs);
      this.on('answer', onAnswer);
      signal?.addEventListener('abort', () => done(false));
    });
  }

  focus(r: Rect | null) {
    this.send(r ? { cmd: 'focus', ...r } : { cmd: 'focus' });
  }

  since(ts: number, filter?: (e: SensorEvent) => boolean): SensorEvent[] {
    return this.events.filter((e) => e.ts >= ts && (!filter || filter(e)));
  }

  /**
   * Teach mode: wait until the user has done something to the app. Accepts an accessibility
   * event from the app, or a repaint inside its window that follows real keyboard/mouse input.
   */
  async waitForUserAction(o: { after: number; pid: number; timeoutMs: number; abort?: () => boolean }): Promise<SensorEvent | null> {
    for (;;) {
      const evs = this.since(o.after);
      const ax = evs.find((e) => e.t === 'ax' && e.pid === o.pid);
      if (ax) return ax;
      const input = evs.find((e) => e.t === 'user');
      const paint = input ? evs.find((e) => e.t === 'pixels' && e.ts >= input.ts) : undefined;
      if (paint) return paint;
      if (Date.now() - o.after > o.timeoutMs || o.abort?.()) return null;
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  /**
   * Wait until the target has been quiet: no relevant event for `quietMs`, at least `minMs`
   * after `after`, at most `maxMs`. This replaces "sleep and screenshot".
   */
  async waitQuiet(o: { after: number; since?: number; relevant: (e: SensorEvent) => boolean; quietMs?: number; minMs?: number; maxMs?: number; abort?: () => boolean }) {
    const quietMs = o.quietMs ?? 250;
    const minMs = o.minMs ?? 120;
    const maxMs = o.maxMs ?? 2000;
    for (;;) {
      const now = Date.now();
      const rel = this.since(o.since ?? o.after, o.relevant);
      const last = rel.length ? Math.max(rel[rel.length - 1].ts, o.after) : o.after;
      const settled = now - o.after >= minMs && now - last >= quietMs;
      if (settled || now - o.after >= maxMs || o.abort?.()) {
        return { waitedMs: now - o.after, events: rel, timedOut: !settled && now - o.after >= maxMs };
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  stop() {
    this.stopping = true;
    this.send({ cmd: 'quit' });
    this.proc?.stdin.end();
    setTimeout(() => this.proc?.kill(), 200).unref();
  }
}

/** Short human/model-readable summary of what the sensor saw. */
export function summarizeEvents(events: SensorEvent[], max = 8): string[] {
  const out: string[] = [];
  let pixelCount = 0;
  for (const e of events) {
    if (e.t === 'pixels') {
      pixelCount++;
      continue;
    }
    if (e.t !== 'ax') continue;
    const who = [e.role?.replace(/^AX/, ''), e.label || e.title || e.id].filter(Boolean).join(':');
    const val = e.value !== undefined ? ` = "${String(e.value).slice(0, 60)}"` : '';
    const line = `${e.n} ${who}${val}`.trim();
    if (out[out.length - 1] !== line) out.push(line);
  }
  const lines = out.length > max ? [...out.slice(0, max - 1), `… ${out.length - max + 1} more`] : out;
  if (pixelCount) lines.push(`screen region repainted ${pixelCount}×`);
  return lines;
}
