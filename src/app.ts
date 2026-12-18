// One app Pilot is working in: opening it, reading its window, doing things in it, and knowing when it has
// settled. Everything goes the fastest way that works in the background first (accessibility, or DevTools in a
// browser Pilot launched itself); only when that has no effect does Pilot bring the app to the front and use
// real mouse input, then give the front back.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CuaDriver } from './cua.ts';
import { Cdp } from './cdp.ts';
import { planKeys } from './keys.ts';
import type { Act } from './protocol.ts';
import { Sensor } from './sensor.ts';
import type { Rect, SensorEvent } from './sensor.ts';
import { View, diffViews } from './view.ts';
import type { El } from './view.ts';
import { cut, readPng, shrink, writePng } from './png.ts';
import { partOf } from './vision.ts';
import type { Shot } from './vision.ts';

export type LaunchOpts = { args?: string[]; newInstance?: boolean; /** start in the app's window with this title */ window?: string };
/** always: work in the app in front (keys and menus are fully reliable there). auto: work in the background and come to
 *  the front only if nothing else works. never: background only. */
export type Front = 'auto' | 'always' | 'never';
export type Done = { ok: boolean; note?: string };

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BROWSERS = /^(safari|google chrome|chrome|chromium|arc|brave browser|microsoft edge|firefox|opera|vivaldi)/i;
const TOGGLES = new Set(['AXCheckBox', 'AXSwitch', 'AXToggle']);
const FIELDS = new Set(['AXTextField', 'AXSearchField', 'AXComboBox', 'AXSecureTextField']);
const TEXT = new Set([...FIELDS, 'AXTextArea']);

export function inListed(menu: { path: string[]; items: string[] }, target: string): string[] | undefined {
  const bare = (s: string) => s.replace(/(?:…|\.{3})\s*$/, '').trim().toLowerCase(), want = bare(target.replace(/^\w+:/, '').replace(/^["“]|["”]$/g, ''));
  const hits = menu.items.filter((i) => want && bare(i) === want);
  return hits.length === 1 ? [...menu.path, hits[0]] : undefined;
}
const squash = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
/** Letters and digits only: a field may format what it gets, "5558322183" -> "(555) 832-2183". */
const plain = (s: string | undefined) => (s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** How often the longest line of a text stands in a window, and how much text its text areas hold. */
export function spread(v: View, text: string): { times: number; chars: number } {
  const line = text.split('\n').map(plain).sort((a, b) => b.length - a.length)[0] ?? '';
  let times = 0, chars = 0;
  for (const e of v.els) {
    const t = e.raw.v ?? e.raw.t ?? e.raw.l;
    if (line.length > 1 && t) times += plain(t).split(line).length - 1;
    if (e.raw.r === 'TextArea') chars += e.raw.len ?? plain(e.raw.v).length;
  }
  return { times, chars };
}

export class AppCtl {
  name: string;
  pid: number;
  view!: View; // the latest read
  readMs = 0;
  private known: number[] = [];
  private lastFocus: number | undefined;
  private raised = 0;
  private preferTitle: string | undefined;
  private places = new Map<number, string>(); // Finder: the folder each window shows
  private seenAt = 0; // when something was last clicked by sight
  private pointed = 0; // the self-drawn window the pointer was left in
  private pressed = ''; // the last click and the window it was made in

  private cua: CuaDriver;
  private sensor: Sensor;
  private front: Front;
  private cdpPort: number | null;

  constructor(cua: CuaDriver, sensor: Sensor, name: string, pid: number, o: { front?: Front; cdpPort?: number | null; window?: string } = {}) {
    this.cua = cua;
    this.sensor = sensor;
    this.name = name;
    this.pid = pid;
    this.front = o.front ?? 'always';
    this.cdpPort = o.cdpPort ?? null;
    this.preferTitle = o.window;
  }

  /** A folder or file was opened by its path: read the window that shows it, and remember where it is. */
  async toPath(path: string): Promise<void> {
    const name = path.replace(/\/+$/, '').split('/').pop() ?? '';
    for (let i = 0; i < 12; i++) {
      await this.read();
      if (this.view.title === name || this.view.title.replace(/\.[a-z0-9]{2,5}$/i, '') === name) break;
      if (await this.toWindow(name)) break;
      await sleep(120);
    }
    if (/^finder$/i.test(this.name) && this.view.title === name && !this.view.raw.place) { this.places.set(this.view.windowId, path.replace(/\/+$/, '')); await this.read(); }
  }

  /** Go to another window of this app by its title ("Other windows" lists them). */
  async toWindow(title: string): Promise<boolean> {
    const plainer = (s: string | undefined) => squash(s).toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '');
    const all = this.view.raw.windows.filter((w) => w.title), same = all.filter((w) => squash(w.title).toLowerCase() === squash(title).toLowerCase());
    const w = same[0] ?? one(all.filter((x) => plainer(x.title) === plainer(title)));
    if (!w) return false;
    if (w.id === this.view.windowId) return true;
    const snap = await this.sensor.snap(this.pid, { win: w.id, max: 1 });
    if (!snap || snap.window?.id !== w.id || !snap.els.length) return false;
    await this.sensor.raiseWindow(new View(snap).els[0].handle);
    if (this.front === 'always') await this.sensor.activate(this.pid);
    await sleep(120);
    const before = this.view.windowId;
    await this.read();
    if (this.view.windowId === before) { this.view = new View({ ...this.view.raw, window: { ...this.view.raw.window!, id: w.id } }); await this.read(); }
    return this.view.windowId === w.id;
  }

  /** What a window says, in a line: for documents opened one after another. */
  gist(): string {
    const t = this.view.els.filter((e) => e.shown && ['AXTextArea', 'AXStaticText', 'AXHeading'].includes(e.role)).map((e) => squash(e.value ?? e.name)).filter((x) => x.length > 1);
    return t.join(' | ').slice(0, 320) || '(no text to read)';
  }

  /** Open an app (by name or bundle id) and get ready to work in it. */
  static async open(cua: CuaDriver, sensor: Sensor, app: string, launch: LaunchOpts = {}, o: { front?: Front; cdpPort?: number | null } = {}, hold?: (a: AppCtl) => Promise<boolean>): Promise<AppCtl> {
    let pid = 0, name = app;
    if (!launch.args?.length && !launch.newInstance) {
      const r = await sensor.open(app, { front: (o.front ?? 'always') === 'always' });
      if (r.ok) { pid = r.pid; name = r.name; }
    }
    if (!pid) {
      const args: Record<string, unknown> = /^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(app) ? { bundle_id: app } : { name: app };
      if (launch.args?.length) args.additional_arguments = launch.args;
      if (launch.newInstance) args.creates_new_application_instance = true;
      const r = await cua.call('launch_app', args, 20_000);
      if (r.isError || !r.data?.pid) throw new Error(`could not open "${app}": ${r.text.slice(0, 200)}`);
      pid = r.data.pid;
      name = r.data.name ?? app;
    }
    const a = new AppCtl(cua, sensor, name, pid, { ...o, window: launch.window });
    await a.start(hold && (() => hold(a)));
    return a;
  }

  /** `giveUp`: asked while the app shows no window; true ends the waiting. */
  async start(giveUp?: () => Promise<boolean>) {
    this.sensor.watch(this.pid);
    if (this.front === 'always') await this.sensor.activate(this.pid);
    // Wait for a window with something in it, and in a browser for the page itself.
    const t0 = Date.now();
    let nudged = false, size = -1;
    for (;;) {
      try { await this.read(); } catch { /* not answering yet */ }
      const t = Date.now() - t0, v = this.view;
      if (v?.windowId && this.ready(v, t)) {
        if (size >= 0 && Math.abs(v.els.length - size) <= 2) break;
        size = v.els.length; // still filling in? one more look
        await sleep(70);
        continue;
      }
      if (!v?.windowId && t > 700 && giveUp && (await giveUp())) throw new Error('waiting for an answer');
      if (t > 15_000) { if (v?.windowId) break; throw new Error(`${this.name} has no window to work in`); }
      if (!v?.windowId && t > 1200 && !nudged) {
        // Running, but without a window: open it again in front, which makes it show one, then give the front back.
        nudged = true;
        const prev = this.sensor.frontmostPid;
        await this.sensor.open(this.name, { front: true });
        await sleep(900);
        if (prev && prev !== this.pid && this.front !== 'always') await this.sensor.activate(prev);
      }
      await sleep(t < 800 ? 60 : 150);
    }
    await this.ensureFront();
    this.sensor.focus(this.view.frame);
  }

  /** Is there something to work with yet? A page's content arrives after the browser's own buttons. */
  private ready(v: View, waited: number): boolean {
    if (v.raw.busy && waited < 8000) return false;
    if (!v.els.some((e) => e.shown && e.target)) return waited > 2500;
    if (!this.isBrowser() || v.els.some((e) => e.web && e.shown) || waited > 5000) return true;
    const address = v.els.find((e) => e.name === 'Address bar')?.value ?? '';
    return !address && waited > 1500; // an empty tab has no page
  }

  /** Read the working window. A window that just opened, or that focus moved to, becomes the working window. */
  async read(): Promise<{ view: View; windowChanged: boolean }> {
    const t0 = performance.now();
    const prev = this.view?.windowId;
    const look = () => this.sensor.snap(this.pid, { win: prev, known: this.known, last_focus: this.lastFocus, prefer_title: this.preferTitle });
    let raw = await look();
    // An app that is busy (a browser starting a page) doesn't answer for a moment: that is no reason to give up.
    // (Once it has shown a window it gets longer: exporting or opening something big can take most of a minute.)
    for (const until = Date.now() + (this.view ? 60_000 : 6000); !raw && Date.now() < until; ) { await sleep(200); raw = await look(); }
    if (!raw) throw new Error(`could not read ${this.name}'s window`);
    this.known = raw.windows.map((w) => w.id);
    this.lastFocus = raw.focused_window;
    // An empty folder in Finder has no items to tell where it is: it was opened from the one before.
    if (/^finder$/i.test(this.name) && raw.window) {
      const was = this.view?.raw.place, t = raw.window.title ?? '';
      if (raw.place && raw.place.split('/').pop() !== t) delete raw.place;
      const inside = () => this.view.windowId === raw!.window!.id && this.view.els.some((e, i) => e.role === 'AXRow' && e.name === t && this.view.els.slice(i + 1, e.end).some((x) => x.role === 'AXTextField')); // a folder listed there, not a place in the sidebar
      if (!raw.place && was && inside()) raw.place = `${was}/${t}`;
      else if (!raw.place && this.places.get(raw.window.id)?.endsWith(`/${t}`)) raw.place = this.places.get(raw.window.id);
      if (raw.place) this.places.set(raw.window.id, raw.place);
    }
    this.view = new View(raw);
    if (this.preferTitle && raw.window?.title === this.preferTitle) this.preferTitle = undefined; // found: from now on follow it by id
    this.readMs = performance.now() - t0;
    return { view: this.view, windowChanged: prev !== undefined && prev !== 0 && this.view.windowId !== prev };
  }

  /**
   * Read until the result of an action is in: something changed and two reads agree, or nothing happens for a
   * moment. Typically one or two reads of ~15 ms, instead of a fixed pause.
   */
  async settle(before: View, since: number, o: { maxMs?: number; patienceMs?: number; abort?: () => boolean; gone?: string[] } = {}): Promise<{ view: View; windowChanged: boolean; ms: number; timedOut: boolean }> {
    const t0 = Date.now();
    const maxMs = o.maxMs ?? 2500, patience = o.patienceMs ?? 350;
    const events = () => this.sensor.since(since, (e) => e.t === 'ax' && e.pid === this.pid);
    let windowChanged = false;
    let last: View | null = null;
    for (;;) {
      // Let a burst of notifications finish (at most ~150 ms of waiting per round).
      for (let i = 0; i < 15; i++) {
        const ev = events();
        const lastTs = ev.length ? ev[ev.length - 1].ts : 0;
        if (Date.now() - t0 >= 40 && Date.now() - lastTs >= 50) break;
        await sleep(10);
      }
      const r = await this.read();
      windowChanged ||= r.windowChanged;
      const elapsed = Date.now() - t0;
      const done = (timedOut: boolean) => ({ view: this.view, windowChanged, ms: Date.now() - t0, timedOut });
      if (o.abort?.()) return done(false);
      if (elapsed > maxMs) return done(true);
      const d = diffViews(before, this.view);
      const changed = windowChanged || d.changes > 0;
      if (this.view.raw.busy || (elapsed < 5000 && this.isBrowser() && before.els.some((e) => e.web && e.shown) && !this.view.els.some((e) => e.web && e.shown))) { last = null; await sleep(60); continue; } // a page is loading
      // Deleting the selected items: they go a moment after the first change shows (Finder moves them to the Trash), and a
      // view read before that makes the deletion look as if it did nothing, so it is done again, to whatever is selected next.
      if (o.gone?.length && elapsed < 1500 && o.gone.some((k) => this.view.els.some((e) => e.key === k))) { last = null; await sleep(60); continue; }
      // Only the selection or the focus moved: what was selected usually fills in a moment later.
      const early = !windowChanged && elapsed < patience && d.lines.every((l) => l.startsWith('Focus:') || (l.startsWith('~ ') && !/ = "| \((on|off)\)|\n/.test(l)));
      if (changed && !early) {
        if (last && diffViews(last, this.view).changes === 0) return done(false);
        last = this.view;
        await sleep(35);
        continue;
      }
      if (elapsed >= patience) return done(false);
      await sleep(40);
    }
  }

  /** After a command that makes something new (a folder, a reminder): wait for the place to type into. */
  async untilTypable(maxMs = 900): Promise<void> {
    const ready = () => { const f = this.view.focusedKey ? this.view.resolve(this.view.focusedKey) : undefined; return !!f && (FIELDS.has(f.role) || f.role === 'AXTextArea'); };
    for (const t0 = Date.now(); Date.now() - t0 < maxMs && !ready(); ) { await sleep(60); await this.read(); }
    if (ready()) await sleep(60);
  }

  /** After "Save": did a dialog (or another window, or a box for the name) come? A document that has a name is saved without one. */
  async askedForName(before: View, maxMs = 1500): Promise<boolean> {
    for (const t0 = Date.now(); ; await sleep(60)) {
      await this.read();
      const f = this.view.focusedKey ? this.view.resolve(this.view.focusedKey) : undefined;
      if ((this.view.dialog && !before.dialog) || this.view.windowId !== before.windowId || (f && FIELDS.has(f.role) && this.view.focusedKey !== before.focusedKey)) return true;
      if (Date.now() - t0 > maxMs) return false;
    }
  }

  /** Recent things the app announced that the view may not show (for "nothing visible changed"). */
  repainted(since: number): boolean {
    return this.sensor.since(since, (e: SensorEvent) => e.t === 'pixels').length > 0;
  }

  // ---- doing things ----

  private isBrowser() { return BROWSERS.test(this.name); }

  /** Bring the app forward for one thing, then give the front back. */
  private async inFront<T>(f: () => Promise<T>): Promise<T | null> {
    if (this.front === 'never') return null;
    // Never pull the front away from someone who is typing or clicking right now.
    for (let i = 0; i < 20 && this.sensor.since(Date.now() - 700, (e) => e.t === 'user').length; i++) await sleep(100);
    const a = await this.sensor.activate(this.pid);
    if (!a.ok) return null;
    await sleep(60);
    const r = await f();
    if (this.front === 'auto' && a.previous && a.previous !== this.pid) {
      await sleep(80);
      await this.sensor.activate(a.previous);
    }
    return r;
  }

  /** In "always" mode: make sure the app still is in front before keys go out. */
  private async ensureFront() {
    if (this.front !== 'always') return;
    if (this.sensor.frontmostPid !== this.pid) { await this.sensor.activate(this.pid); await sleep(50); }
    // In front but with another window (or none) active: keys would go there.
    const w = this.view.els[0];
    if (this.view.raw.focused_window !== this.view.windowId && !((this.view.raw.focus ?? -1) >= 0) && w?.raw.r === 'Window' && this.raised !== this.view.windowId) {
      this.raised = this.view.windowId; // once per window: some never report as focused
      await this.sensor.raiseWindow(w.handle);
      await sleep(60);
      const now = await this.sensor.snap(this.pid, { win: this.view.windowId, max: 1 });
      if (now && now.focused_window === 0) {
        // No window is active (Finder's desktop has the keys): click the top edge of the title bar, as a person would.
        const f = this.view.frame;
        await this.sensor.mouse('click', f.x + f.w / 2, f.y + 5);
        await sleep(80);
      }
      this.lastFocus = this.view.windowId;
    }
  }

  private async cdp<T>(f: (c: Cdp) => Promise<T>): Promise<T | null> {
    if (!this.cdpPort) return null;
    try {
      const c = await Cdp.connect(this.cdpPort, this.view.title);
      try { return await f(c); } finally { c.close(); }
    } catch {
      return null;
    }
  }

  /** Where the page content starts on screen. */
  private webOrigin(): Rect | null {
    const w = this.view.els.find((e) => e.raw.r === 'WebArea' && e.frame && e.frame.w > 50);
    return w?.frame ?? null;
  }

  /** What a real click on a row should hit: its icon or name, not the empty space between columns. */
  private handleOf(el: El): El {
    if (el.role !== 'AXRow') return el;
    const at = this.view.els.indexOf(el);
    return this.view.els.slice(at + 1, el.end).find((e) => ['AXImage', 'AXTextField', 'AXStaticText'].includes(e.role) && !!e.frame && e.frame.w > 8) ?? el;
  }

  private center(f: Rect) { return { x: f.x + f.w / 2, y: f.y + f.h / 2 }; }

  /** The element's frame, scrolled into view first when it lies outside its window. */
  private async place(el: El): Promise<Rect | null> {
    let f = (await this.sensor.peek(el.handle)).frame ?? el.frame;
    const w = this.view.frame;
    if (f && (f.y + f.h / 2 < w.y + 4 || f.y + f.h / 2 > w.y + w.h - 4)) {
      await this.sensor.press({ handle: el.handle, action: 'AXScrollToVisible' });
      await sleep(120);
      f = (await this.sensor.peek(el.handle)).frame ?? f;
    }
    return f;
  }

  private listed: { path: string[]; items: string[] } | null = null;
  /** The way to an item of the menu that was listed last. */
  listedItem(target: string): string[] | undefined {
    return this.listed ? inListed(this.listed, target) : undefined;
  }

  private async click(el: El): Promise<Done> {
    if (el.disabled) return { ok: false, note: 'it is disabled' };
    // The same click again in a window that hasn't changed: the app took the press but did nothing. Use the mouse.
    const now = `${el.key}|${this.view.windowId}|${this.view.render()}`, again = this.pressed === now;
    this.pressed = again ? '' : now;
    if (again && (!el.web || !this.isBrowser()) && this.front !== 'never' && (await this.realClick(el, 'click'))) return { ok: true, note: 'clicked with the mouse this time' };
    if (el.web && this.cdpPort) {
      const f = await this.place(el), o = this.webOrigin();
      if (f && o) {
        const p = this.center(f);
        const r = await this.cdp((c) => c.click(p.x - o.x, p.y - o.y).then(() => true));
        if (r) return { ok: true };
      }
    }
    // Apps built from web pages (Obsidian, Slack) say a plain piece of the page was pressed and do nothing: use the mouse.
    if (el.web && !this.isBrowser() && this.front === 'always' && /^AX(?:Group|StaticText|Image|Cell)$/.test(el.role) && (await this.realClick(el, 'click'))) return { ok: true };
    const was = TOGGLES.has(el.role) || el.role === 'AXRadioButton' ? (await this.sensor.peek(el.handle)).value : undefined;
    const r = await this.sensor.press({ handle: el.handle, reveal: el.web });
    if (was !== undefined && el.web) {
      // Some pages report a press on a checkbox as done without toggling it: check, and click it for real.
      for (let i = 0; i < 8; i++) {
        await sleep(20);
        if ((await this.sensor.peek(el.handle)).value !== was) return { ok: true };
      }
      if (el.role === 'AXRadioButton' && was === '1') return { ok: true, note: 'it was already on' };
      if (await this.realClick(el, 'click')) return { ok: true };
    }
    // Some apps say a text was pressed and leave the cursor in another one: what is typed next would land there.
    if (r.ok && TEXT.has(el.role) && !el.web && this.front === 'always' && !(await this.cursorIn(el))) { if (await this.realClick(el, 'click')) return { ok: true }; }
    if (r.ok) return { ok: true };
    if (await this.realClick(el, 'click')) return { ok: true };
    return { ok: false, note: `could not press it (${r.msg})` };
  }

  /** Did the cursor come to this text? Only "no" when it is seen standing in another one. */
  private async cursorIn(el: El): Promise<boolean> {
    for (let i = 0; ; i++) {
      await this.read();
      const f = this.view.focusedKey ? this.view.resolve(this.view.focusedKey) : undefined;
      if (!f || f.key === el.key || !TEXT.has(f.role)) return true;
      if (i === 2) return false;
      await sleep(40);
    }
  }

  private async realClick(el: El, kind: 'click' | 'right' | 'double', mods: string[] = []): Promise<boolean> {
    return !!(await this.inFront(async () => {
      const f = await this.place(this.handleOf(el));
      if (!f || f.w < 1) return false;
      const p = this.center(f);
      return this.sensor.mouse(kind, p.x, p.y, undefined, mods);
    }));
  }

  private async type(el: El | undefined, text: string): Promise<Done> {
    const bar = el?.web && !this.cdpPort && el.name !== 'Address bar' ? this.view.els.find((e) => e.name === 'Address bar') : undefined;
    const r = await this.typeInto(el, text);
    const want = plain(text);
    if (!bar || want.length < 3 || plain(bar.value).includes(want) || !plain((await this.sensor.peek(bar.handle)).value).includes(want)) return r;
    // The browser's address bar took the keys: put it back and type again where it belongs.
    await this.escape();
    await this.read();
    const f = this.view.resolve(el!.key);
    if (!f || !(await this.realClick(f, 'click'))) return { ok: false, note: 'the text went into the address bar' };
    await sleep(120);
    return this.typeInto(f, text);
  }

  /** A whole path in a "Save As" field: go to that folder first (⇧⌘G), then give the name. */
  private async saveTo(el: El, path: string): Promise<Done> {
    const cut = path.lastIndexOf('/'), folder = path.slice(0, cut) || '/', name = path.slice(cut + 1);
    if (!(await this.sensor.key(this.pid, 'g', ['cmd', 'shift']))) return { ok: false, note: 'could not go to that folder' };
    for (let i = 0; i < 15; i++) {
      await sleep(80);
      await this.read();
      const f = this.view.focusedKey ? this.view.resolve(this.view.focusedKey) : undefined;
      if (f && FIELDS.has(f.role) && !/^(?:save|export) as/i.test(f.name)) {
        const t = await this.typeInto(f, folder);
        if (!t.ok) break;
        await sleep(350);
        await this.sensor.key(this.pid, 'return');
        break;
      }
    }
    for (let i = 0; i < 25; i++) {
      await sleep(100);
      await this.read();
      const back = this.view.els.find((e) => e.shown && e.target && /^(?:save|export) as/i.test(e.name));
      if (!back) continue;
      const r = await this.typeInto(back, name);
      const where = this.view.els.find((e) => e.shown && e.role === 'AXPopUpButton' && /^where/i.test(e.name))?.value;
      return r.ok ? { ok: true, note: `went to ${folder}${where ? ` (Where: ${where})` : ''} and set the name to ${name}` } : r;
    }
    await this.escape();
    return { ok: false, note: `there is no folder ${folder}` };
  }

  private async typeInto(el: El | undefined, text: string): Promise<Done> {
    if (el && this.front === 'always' && /^(?:save|export) as/i.test(el.name) && /^[~/].*\/[^/]+$/.test(text.trim())) return this.saveTo(el, text.trim());
    if (el?.role === 'AXPopUpButton') return this.choose(el, text.trim());
    if (el?.role === 'AXSlider' || el?.role === 'AXIncrementor' || el?.role === 'AXStepper') return this.setNumber(el, text);
    if (el && !FIELDS.has(el.role) && el.role !== 'AXTextArea' && !el.web) {
      // Not a text element (Calculator's display, a list): keys go to the app.
      await this.sensor.press({ handle: el.handle });
      el = undefined;
    }
    if (el?.web && this.cdpPort) {
      const f = await this.place(el), o = this.webOrigin();
      if (f && o) {
        const p = this.center(f);
        const area = el.role === 'AXTextArea';
        const there = area && this.view.focusedKey === el.key; // a click would move the cursor and drop the selection
        const r = await this.cdp(async (c) => { if (!there) await c.click(p.x - o.x, p.y - o.y); await c.typeText(text, !area); return true; });
        if (r) return el.role === 'AXComboBox' && !/\n$/.test(text) ? this.pickSuggestion(el, text) : { ok: true };
      }
    }
    if (!el) { const f = this.onlyField(); if (f) return this.type(f, text); }
    if (!el && this.cdpPort && this.view.focusedKey && this.view.resolve(this.view.focusedKey)?.web) {
      const r = await this.cdp((c) => c.typeText(text, false).then(() => true));
      if (r) return { ok: true };
    }
    const enter = /\n$/.test(text);
    const body = text.replace(/\n$/, '');
    // What the window says now, to find the text again if it lands somewhere else than in this element.
    if (el?.role === 'AXTextArea' && body && this.readMs < 250) { await this.read(); el = this.view.resolve(el.key) ?? el; }
    const was = el?.role === 'AXTextArea' ? spread(this.view, body) : null, lasts = was ? spread(this.view, body.trimEnd().split('\n').pop()!).times : 0;
    const before = el ? await this.sensor.peek(el.handle) : null;
    await this.pointIn();
    if (this.view.opaque) await sleep(Math.max(0, 350 - (Date.now() - this.seenAt))); // a box clicked in such a window takes a moment to open: the first letters would be shortcuts
    const post = () => this.sensor.typeText(el ? { pid: this.pid, handle: el.handle, text, strict: el.web || TEXT.has(el.role), own: !el.web } : { pid: this.pid, text });
    let r = await post();
    if (!r.ok && el) {
      // The window was rebuilt since it was read: find the field again.
      await this.read();
      const f = this.view.resolve(el.key);
      if (f) { el = f; r = await post(); }
    }
    if (!r.ok && el && this.front !== 'never' && (await this.realClick(el, 'click'))) { await sleep(80); r = await post(); }
    if (!r.ok) return { ok: false, note: el ? 'the cursor could not be put in it, so nothing was typed' : 'typing failed' };
    if (el?.role === 'AXTextArea' && body) {
      // Long text arrives in pieces: go on once its end is there. If nothing arrived at all, type it again.
      const tail = squash(body).slice(-24), last = body.includes('\n') || enter ? body.trimEnd().split('\n').pop()! : '';
      const arrived = async (ms: number) => {
        for (let t0 = Date.now(), look = t0 + 120; Date.now() - t0 < ms; await sleep(15)) {
          const now = await this.sensor.peek(el!.handle);
          if (now.value !== before?.value && (squash(now.value).includes(tail) || (now.len ?? 0) > 400)) return true;
          // Text of several lines may go on in the next element: look for its last line anywhere.
          if (last && this.readMs < 250 && Date.now() > look) { await this.read(); if (spread(this.view, last).times > lasts) return true; look = Date.now() + 200; }
        }
        return false;
      };
      if (await arrived(700 + body.length * 2)) return { ok: true };
      const now = await this.sensor.peek(el.handle);
      if (now.value !== undefined && now.value !== before?.value && !el.web) return { ok: true };
      // It didn't arrive here, but a new line makes a new paragraph, a title jumps on to the text below it, and some
      // apps rebuild the element: typing it again would put it in there twice.
      await this.read();
      const is = spread(this.view, body);
      if (is.times > was!.times || is.chars >= was!.chars + Math.max(3, plain(body).length * 0.6)) return { ok: true };
      if (now.value === undefined || before?.value === undefined) return { ok: false, note: 'could not see the text arrive: look before typing it again' };
      if (!el.web) {
        await this.ensureFront();
        await sleep(150);
        await post();
        return (await arrived(900)) ? { ok: true } : { ok: false, note: 'the text did not arrive' };
      }
    }
    if (!el || (!FIELDS.has(el.role) && el.role !== 'AXTextArea') || enter || !body) return { ok: true };
    // A single-line field: the text must be in it now. Slow apps take the keys one by one: never step in while
    // the text is still growing, or it ends up in there twice.
    let now: string | undefined = before?.value;
    const holds = (v: string | undefined) => squash(v).includes(squash(body)) || (plain(body).length > 2 && plain(v).includes(plain(body)));
    for (let t0 = Date.now(), moved = t0; Date.now() - moved < (now === before?.value ? 450 : 300) && Date.now() - t0 < 4000; ) {
      await sleep(15);
      const v = (await this.sensor.peek(el.handle)).value;
      if (holds(v)) return el.role === 'AXComboBox' ? this.pickSuggestion(el, body) : { ok: true };
      if (v !== now) { now = v; moved = Date.now(); }
      if (v === undefined) break;
    }
    if (now === undefined && before?.value !== undefined) {
      // The app rebuilt the field while the keys were landing (Contacts does): find it again, don't type twice.
      for (const t0 = Date.now(); Date.now() - t0 < 1500; await sleep(80)) {
        await this.read();
        const f = this.view.resolve(el.key);
        if (!f) continue;
        now = (await this.sensor.peek(f.handle)).value;
        if (holds(now)) return { ok: true };
        el = f;
      }
      if (now) return { ok: false, note: `the field now holds "${squash(now).slice(0, 60)}"` };
      if (!this.view.resolve(el.key)) return { ok: true, note: 'the field is gone, so check that the text arrived' };
    }
    if (el.web || now === undefined) {
      const again = await this.inFront(async () => {
        const f = await this.place(el!);
        if (!f) return false;
        const p = this.center(f);
        await this.sensor.mouse('click', p.x, p.y);
        await sleep(60);
        await this.sensor.typeText({ pid: this.pid, handle: el!.handle, text, strict: true, own: !el!.web });
        await sleep(80);
        return holds((await this.sensor.peek(el!.handle)).value);
      });
      if (again) return el.role === 'AXComboBox' ? this.pickSuggestion(el, body) : { ok: true };
    }
    if (!el.web && this.inTable(el)) {
      // A spreadsheet cell takes what was typed only with Return.
      await this.sensor.key(this.pid, 'return');
      await sleep(250);
      await this.read();
      const f = this.view.resolve(el.key), v = f ? (await this.sensor.peek(f.handle)).value ?? f.value : undefined;
      if (holds(v)) return { ok: true };
    }
    if (!el.web && now === before?.value && this.front === 'always') {
      // Nothing came: the field belongs to another process than the app (the folder box of a save dialog). Type as a keyboard does.
      const r = await this.sensor.typeText({ pid: this.pid, handle: el.handle, text: body, strict: true, own: true, hid: true });
      for (const t0 = Date.now(); r.ok && Date.now() - t0 < 900; ) { await sleep(25); now = (await this.sensor.peek(el.handle)).value; if (holds(now)) return { ok: true }; }
    }
    const set = await this.sensor.setValue(el.handle, { text: body });
    if (set.ok && holds(set.value)) return { ok: true };
    return now === undefined ? { ok: true, note: 'could not check that the text arrived' } : { ok: false, note: `the field now holds "${squash(now).slice(0, 60)}"` };
  }

  /** A field that offers matches while you type (cities, people): take the one that is exactly what was typed, since
   *  many forms only accept a choice from the list. Not in search boxes, where a choice starts the search. */
  private async pickSuggestion(el: El, body: string): Promise<Done> {
    if (/search|find|ask|address/i.test(el.name)) return { ok: true };
    const want = squash(body).toLowerCase(), at = (e: El) => `${e.role}|${e.name || e.value}|${Math.round(e.frame?.x ?? 0)},${Math.round(e.frame?.y ?? 0)}`, had = new Set(this.view.els.filter((e) => e.shown).map(at));
    for (let i = 0; i < 16; i++) {
      await sleep(40);
      const raw = await this.sensor.snap(this.pid, { win: this.view.windowId, max: 1500 });
      if (!raw) break;
      const hit = new View(raw).els.find((e) => e.shown && !FIELDS.has(e.role) && squash(e.name || e.value).toLowerCase() === want && !had.has(at(e))
        && (!e.frame || !el.frame || (e.frame.y > el.frame.y && e.frame.y < el.frame.y + 420 && Math.abs(e.frame.x - el.frame.x) < el.frame.w + 60)));
      if (!hit) continue;
      const r = await this.click(hit);
      if (!r.ok) break;
      await sleep(40);
      return { ok: true, note: `chose "${squash(body)}" from its list` };
    }
    return { ok: true };
  }

  /** In a web page the keys can have nowhere to go: the only text field of the page, if it doesn't have the focus. */
  private onlyField(): El | undefined {
    if (!this.isBrowser() || this.view.focusedKey) return undefined;
    return one(this.view.els.filter((e) => e.shown && e.web && !e.disabled && (FIELDS.has(e.role) || e.role === 'AXTextArea')));
  }

  private inTable(el: El): boolean {
    for (let i = this.view.els.indexOf(el) - 1, d = el.depth; i >= 0 && d > 0; i--) { const e = this.view.els[i]; if (e.depth >= d) continue; d = e.depth; if (/^(?:Cell|Table|Outline|Grid|LayoutArea)$/.test(e.raw.r)) return true; }
    return /^[A-Z]{1,3}\d{1,5}$/.test(el.name);
  }

  /** Put the cursor there, as a click would. */
  private async focusField(el: El): Promise<boolean> {
    const r = await this.click(el);
    if (!r.ok) return false;
    await sleep(60);
    await this.read();
    return !!this.view.focusedKey;
  }

  private async setNumber(el: El, text: string): Promise<Done> {
    const n = Number(text.replace(/[^\d.-]/g, ''));
    if (!Number.isFinite(n) || !/\d/.test(text)) return { ok: false, note: 'this control takes a number' };
    if (el.web && this.cdpPort) {
      const f = await this.place(el), o = this.webOrigin();
      const v = f && o ? await this.cdp((c) => c.setRange(this.center(f).x - o.x, this.center(f).y - o.y, n)) : null;
      if (v !== null) return { ok: true, note: `now ${v}` };
    }
    // What the control says ("5", "41%") can differ from its raw number: go by what a person would see.
    const now = async () => {
      const p = await this.sensor.peek(el.handle), t = p.shows?.trim(), raw = Number(p.value);
      const seen = t && /^-?[\d.,]+\s*(?:%|\p{L}{0,12}\.?)$/u.test(t) ? Number(t.replace(/,/g, '').match(/^-?[\d.]+/)?.[0]) : raw;
      return { n: seen, text: t && seen !== raw ? t : String(seen), plain: !t || Math.abs(seen - raw) <= 0.5 + Math.abs(seen) * 0.02 };
    };
    const there = (x: number) => Math.abs(x - n) < 0.005;
    let at = await now();
    if (!there(at.n) && at.plain) {
      const r = await this.sensor.setValue(el.handle, { number: n });
      await sleep(40);
      at = await now();
      // A slider without exact steps (zoom, volume) is fine once it is close.
      if (r.ok && !there(at.n) && !(Number.isInteger(n) && Number.isInteger(at.n)) && Math.abs(at.n - n) <= Math.max(0.5, Math.abs(n) * 0.02)) return { ok: true, note: `now ${at.text}` };
    }
    // Step it there. Some controls take bigger steps when pressed quickly: past the mark, pause and come back.
    for (let i = 0, past = 0, way = 0; i < 300 && Number.isFinite(at.n) && !there(at.n); i++) {
      const up = n > at.n, turn = way !== 0 && way !== (up ? 1 : -1);
      if (turn) { if (++past > 5) break; await sleep(450); }
      way = up ? 1 : -1;
      const was = at.n, p = await this.sensor.press({ handle: el.handle, action: up ? 'AXIncrement' : 'AXDecrement' });
      if (!p.ok) break;
      at = await now();
      for (let k = 0; k < 8 && at.n === was; k++) { await sleep(15); at = await now(); }
      if (at.n === was) break;
      if (past || Math.abs(at.n - n) <= 12) await sleep(past ? 260 : 45);
    }
    if (!there(at.n) && this.front !== 'never' && !el.web) {
      // Its steps are too coarse: type the number into it, as a person would after a double-click.
      const typed = await this.inFront(async () => { const f = await this.place(el); if (!f) return false; const p = this.center(f); await this.sensor.mouse('double', p.x, p.y); await sleep(250); await this.sensor.typeText({ pid: this.pid, text: String(n) }); await sleep(80); await this.sensor.key(this.pid, 'return'); await sleep(300); return true; });
      if (typed) at = await now();
    }
    if (there(at.n)) return { ok: true, note: `now ${at.text}` };
    return Number.isFinite(at.n) && Math.abs(at.n - n) <= Math.max(1, Math.abs(n) * 0.03) ? { ok: true, note: `now ${at.text}, as close to ${n} as it goes` } : { ok: false, note: `it goes to ${Number.isFinite(at.n) ? at.text : 'nothing readable'}, not ${n}` };
  }

  /** Choose an option of a dropdown by its text. */
  private async choose(el: El, want: string): Promise<Done> {
    if (!want) return { ok: false, note: 'say which option' };
    const list = (xs: string[]) => xs.slice(0, 30).map((x) => `"${x}"`).join(', ');
    if (el.web && this.cdpPort) {
      const r = await this.webSelect(el, want);
      if (r) return r.missing ? { ok: false, note: `it has no option "${want}"; it offers ${list(r.options)}` } : { ok: true, note: `chose "${r.chosen}"` };
    }
    const norm = (s: string) => squash(s).toLowerCase();
    // Already chosen: leave its menu alone (while it closes, text typed next would go astray).
    const is = (await this.sensor.peek(el.handle)).value;
    if (is !== undefined && norm(is) === norm(want)) return { ok: true, note: `it is already "${squash(is)}"` };
    const pick = async (): Promise<Done | null> => {
      const items = await this.openMenu(el);
      if (!items) return null;
      const named = items.filter((i) => i.name);
      const hit = named.find((i) => norm(i.name) === norm(want)) ?? one(named.filter((i) => norm(i.name).startsWith(norm(want)))) ?? one(named.filter((i) => norm(i.name).includes(norm(want))));
      if (!hit) {
        await this.escape();
        return { ok: false, note: `it has no option "${want}"; it offers ${list(named.map((i) => i.name))}` };
      }
      const p = await this.sensor.press({ handle: hit.handle });
      if (!p.ok) { await this.escape(); return null; }
      for (let i = 0; i < 12; i++) {
        await sleep(25);
        const v = (await this.sensor.peek(el.handle)).value;
        if (v !== undefined && norm(v) === norm(hit.name)) break;
      }
      for (let i = 0; i < 10 && (await this.itemsOf(el)).length > 1; i++) await sleep(30); // the menu is gone before anything else happens
      return { ok: true, note: `chose "${hit.name}"` };
    };
    const r = await pick();
    if (r && r.ok && el.web) {
      const v = (await this.sensor.peek(el.handle)).value;
      if (v !== undefined && !norm(v).includes(norm(want)) && !norm(want).includes(norm(v))) return (await this.chooseByKeys(el, want)) ?? r;
    }
    return r ?? (await this.chooseByKeys(el, want)) ?? { ok: false, note: 'could not open its options' };
  }

  /** A dropdown menu that only reacts to a real person: open it in front, type the option's start, press Return. */
  private async chooseByKeys(el: El, want: string): Promise<Done | null> {
    const r = await this.inFront(async () => {
      const f = await this.place(el);
      if (!f) return false;
      const p = this.center(f);
      await this.sensor.mouse('click', p.x, p.y);
      await sleep(250);
      await this.cua.call('type_text', { pid: this.pid, text: want });
      await sleep(120);
      await this.cua.call('press_key', { pid: this.pid, key: 'return' });
      await sleep(150);
      return squash((await this.sensor.peek(el.handle)).value).toLowerCase().includes(squash(want).toLowerCase());
    });
    return r ? { ok: true, note: `chose "${want}"` } : null;
  }

  private async webSelect(el: El, want: string | null) {
    const f = await this.place(el), o = this.webOrigin();
    if (!f || !o) return null;
    const p = this.center(f);
    return this.cdp((c) => c.select({ x: p.x - o.x, y: p.y - o.y }, el.name || null, want));
  }

  /** The items of an open menu that belongs to this element. */
  private async itemsOf(el: El): Promise<El[]> {
    const raw = await this.sensor.snap(this.pid, { win: this.view.windowId, max: 1000 });
    if (!raw) return [];
    const v = new View(raw);
    const me = v.els.find((e) => e.role === el.role && e.name === el.name && (!e.frame || !el.frame || (Math.abs(e.frame.x - el.frame.x) < 6 && Math.abs(e.frame.y - el.frame.y) < 6)));
    const inside = me ? v.els.slice(v.els.indexOf(me) + 1, me.end).filter((e) => e.raw.r === 'MenuItem' && e.name) : [];
    if (inside.length) return inside;
    // Some apps hang the menu on the app instead: then it is the only one, under no other dropdown.
    return v.els.filter((e, i) => e.raw.r === 'MenuItem' && e.name && !v.els.some((p, j) => j < i && i < p.end && p.role === 'AXPopUpButton' && p !== me));
  }

  /** Open a dropdown or menu button and return its items, or null if none appeared. */
  private async openMenu(el: El): Promise<El[] | null> {
    const already = await this.itemsOf(el);
    if (already.length && !(el.web && already.length < 2)) return already;
    const p = await this.sensor.press({ handle: el.handle, reveal: el.web });
    if (!p.ok) return null;
    for (let i = 0; i < 12; i++) {
      await sleep(i < 3 ? 25 : 50);
      const items = await this.itemsOf(el);
      if (items.length) return items;
    }
    return null;
  }

  private async escape() {
    if (await this.sensor.key(this.pid, 'escape')) { await sleep(60); return; }
    await this.cua.call('press_key', { pid: this.pid, key: 'escape', window_id: this.view.windowId });
    await sleep(60);
  }

  /** Apps that draw their own window (Blender) give the keys to whatever the pointer is over: have it in there. */
  private async pointIn(): Promise<void> {
    if (!this.view.opaque || this.pointed === this.view.windowId || this.front !== 'always') return;
    const p = this.center(this.view.frame);
    if (await this.sensor.mouse('move', p.x, p.y, undefined, [], true)) { this.pointed = this.view.windowId; await sleep(60); }
  }

  private async keys(keys: string[], stopped: () => boolean): Promise<Done> {
    const { chords, bad } = planKeys(keys);
    if (bad.length) return { ok: false, note: `unknown key ${bad.join(', ')} (keys: return, tab, escape, arrows, space, delete, letters, digits, f1-f12, with cmd+ shift+ option+ ctrl+)` };
    const notes: string[] = [];
    if (chords.some((c) => c[0].startsWith('text:') || (c.includes('cmd') && /^[abiucxv]$/.test(c[c.length - 1])))) {
      const f = this.onlyField();
      if (f && !(await this.focusField(f))) notes.push(`[${f.key}] does not have the focus: click it first`);
    }
    const web = this.cdpPort && !!this.view.focusedKey && !!this.view.resolve(this.view.focusedKey)?.web;
    await this.pointIn();
    if (this.view.opaque) await sleep(Math.max(0, 200 - (Date.now() - this.seenAt)));
    for (const chord of chords) {
      if (stopped()) break;
      if (chord[0].startsWith('text:')) { await this.sensor.typeText({ pid: this.pid, text: chord[0].slice(5) }); continue; }
      const key = chord[chord.length - 1], mods = chord.slice(0, -1);
      if (web && !mods.includes('cmd') && (await this.cdp((c) => c.key(key, mods)))) continue;
      if (this.front === 'always' && (await this.sensor.key(this.pid, key, mods, this.view.opaque))) {
        // Pressed like on a keyboard, so it can't overtake text typed just before. Say which command it was.
        await sleep(8);
        // (A dialog has shortcuts of its own, like ⇧⌘G in a save dialog: the menu's command is not what ran.)
        if (mods.includes('cmd') && key.length === 1 && key !== 'a' && !this.view.dialog) { const m = await this.sensor.menuKey(this.pid, key, mods, false, false); if (m.ok && m.title) notes.push(m.title); else if (this.isBrowser()) notes.push(`[no menu command for ${chord.join('+')}: the page may not know it: use its own buttons or menus]`); }
        continue;
      }
      if (mods.includes('cmd') && key.length === 1) {
        if (mods.length === 1 && key === 'a' && (await this.sensor.selectAll(this.pid)).ok) continue;
        // A menu shortcut: press its menu item. Posted keys often never reach the menus of an app in the background.
        const m = await this.sensor.menuKey(this.pid, key, mods, this.front !== 'never');
        if (m.ok) { if (m.title) notes.push(m.title); continue; }
      }
      if (await this.sensor.key(this.pid, key, mods)) { await sleep(8); continue; }
      if (chord.length > 1) await this.cua.call('hotkey', { pid: this.pid, keys: chord, window_id: this.view.windowId });
      else await this.cua.call('press_key', { pid: this.pid, key, window_id: this.view.windowId });
    }
    const said = notes.map((n) => (n.startsWith('[') ? n : `menu command "${n}"`));
    return { ok: true, note: said.length ? said.join(', ') : undefined };
  }

  /** Do one action. `el` / `to` are the elements it names, looked up in the current view. */
  async act(a: Act, el: El | undefined, to: El | undefined, stopped: () => boolean): Promise<Done> {
    if (a.do !== 'menu') this.listed = null; // only for the very next thing
    if (a.do !== 'scroll') await this.ensureFront();
    switch (a.do) {
      case 'click': {
        if (a.mods?.length) return (await this.realClick(el!, 'click', a.mods)) ? { ok: true } : { ok: false, note: 'could not click it' };
        if (el!.role === 'AXPopUpButton' && el!.web && this.cdpPort) {
          const r = await this.webSelect(el!, null);
          if (r) return { ok: true, note: `it offers ${r.options.map((x) => `"${x}"`).join(', ')}. Choose with: type [${el!.key}] option` };
        }
        return this.click(el!);
      }
      case 'double_click': {
        if (this.front === 'always' && (await this.realClick(el!, 'double'))) return { ok: true };
        const r = el!.role === 'AXRow' || el!.role === 'AXCell' || el!.role === 'AXImage' ? await this.sensor.press({ handle: el!.handle, action: 'AXOpen' }) : { ok: false };
        if (r.ok) return { ok: true };
        if (el!.role === 'AXRow' && /^finder$/i.test(this.name)) {
          await this.sensor.press({ handle: el!.handle });
          const m = await this.sensor.menuKey(this.pid, 'o', ['cmd'], this.front !== 'never');
          if (m.ok) return { ok: true };
        }
        return (await this.realClick(el!, 'double')) ? { ok: true } : { ok: false, note: 'could not double-click it' };
      }
      case 'right_click': {
        if (this.front !== 'never' && (await this.realClick(el!, 'right'))) return { ok: true };
        if (!el!.web) {
          // A row's menu hangs on what is in it (its name or icon).
          const at = this.view.els.indexOf(el!);
          const inner = el!.role === 'AXRow' ? this.view.els.slice(at + 1, el!.end).filter((e) => e.role === 'AXTextField' || e.role === 'AXStaticText').slice(0, 1) : [];
          if (el!.role === 'AXRow') { await this.sensor.press({ handle: el!.handle }); await sleep(60); }
          for (const t of [...inner, el!]) if ((await this.sensor.press({ handle: t.handle, action: 'AXShowMenu' })).ok) return { ok: true };
        }
        return { ok: false, note: 'could not open its menu' };
      }
      case 'type': return this.type(el, a.text ?? '');
      case 'key': return this.keys(a.keys ?? [], stopped);
      case 'menu': {
        const r = await this.sensor.menu(this.pid, a.path!, this.front !== 'never');
        // (What was listed can be clicked next by its name alone, though no menu is open on the screen.)
        this.listed = r.items && (r.ok || a.path!.length === 2) ? { path: r.ok ? r.path ?? a.path! : a.path!.slice(0, 1), items: r.items } : null;
        if (r.ok && r.items) return { ok: true, note: `${(r.path ?? a.path!).join(' > ')} has: ${r.items.slice(0, 60).join(', ')}` };
        if (!r.ok) return { ok: false, note: `${r.msg}${r.items?.length ? `; it has: ${r.items.slice(0, 40).join(', ')}` : ''}` };
        return { ok: true };
      }
      case 'scroll': {
        const r = await this.sensor.scroll(this.pid, this.view.windowId, a.direction ?? 'down', el?.handle);
        if (r.ok) return { ok: true, note: r.msg === 'scrolled' ? undefined : r.msg };
        const web = this.cdpPort ? await this.cdp((c) => c.scroll(a.direction ?? 'down')) : null;
        if (web) return { ok: true };
        await this.cua.call('scroll', { pid: this.pid, direction: a.direction ?? 'down', by: 'page', amount: 1 });
        return { ok: true };
      }
      case 'drag': {
        if (el!.web && this.cdpPort) {
          const f = await this.place(el!), g = (await this.sensor.peek(to!.handle)).frame, o = this.webOrigin();
          if (f && g && o) {
            const r = await this.cdp((c) => c.drag({ x: this.center(f).x - o.x, y: this.center(f).y - o.y }, { x: this.center(g).x - o.x, y: this.center(g).y - o.y }));
            if (r) return { ok: true };
          }
        }
        const r = await this.inFront(async () => {
          const f = await this.place(this.handleOf(el!)), g = (await this.sensor.peek(this.handleOf(to!).handle)).frame;
          return f && g ? this.sensor.mouse('drag', this.center(f).x, this.center(f).y, this.center(g)) : false;
        });
        return r ? { ok: true } : { ok: false, note: 'could not drag it' };
      }
      default: return { ok: true };
    }
  }

  /** A click at a point of the window found by sight (screen coordinates). */
  async clickAt(frame: Rect, twice = false): Promise<Done> {
    const p = this.center(frame), o = this.webOrigin();
    if (this.cdpPort && o && p.x >= o.x && p.y >= o.y && p.x <= o.x + o.w && p.y <= o.y + o.h) {
      if (await this.cdp((c) => c.click(p.x - o.x, p.y - o.y).then(() => true))) return { ok: true };
    }
    const stay = this.view.opaque && this.front === 'always';
    if (await this.inFront(() => this.sensor.mouse(twice ? 'double' : 'click', p.x, p.y, undefined, [], stay))) { if (stay) { this.pointed = this.view.windowId; this.seenAt = Date.now(); } return { ok: true }; }
    // In the background: the driver counts in the pixels of its own picture of the window.
    const own = (await this.cua.call('get_window_state', { pid: this.pid, window_id: this.view.windowId })).data, f = this.view.frame;
    const r = await this.cua.call('click', { pid: this.pid, window_id: this.view.windowId, x: Math.round(((p.x - f.x) / f.w) * (own?.screenshot_width ?? f.w)), y: Math.round(((p.y - f.y) / f.h) * (own?.screenshot_height ?? f.h)) });
    return { ok: !r.isError, note: r.isError ? r.text.slice(0, 120) : undefined };
  }

  /** Go to a web address in this browser; null when this isn't a browser. */
  async goTo(url: string): Promise<Done | null> {
    if (!this.isBrowser()) return null;
    if (this.cdpPort) {
      const r = await this.cdp((c) => c.send('Page.navigate', { url }).then(() => true));
      return r ? { ok: true } : { ok: false, note: 'could not load it' };
    }
    const r = await this.sensor.open(url, { with: this.name, front: this.front === 'always' });
    return { ok: r.ok, note: r.ok ? undefined : r.msg };
  }

  /** A picture of the window, taken only when asked for: nothing but this window, at most 1024 pixels wide or high. */
  async screenshot(dir: string): Promise<Shot | null> {
    const data = await this.cua.image('screenshot', { window_id: this.view.windowId, format: 'png' });
    let pic = data ? readPng(Buffer.from(data, 'base64')) : null;
    if (!pic) return null;
    const f = this.view.frame, over = this.view.raw.windows.filter((w) => w.id !== this.view.windowId && !w.min && w.x !== undefined && w.x < f.x + f.w && w.x + w.w! > f.x && w.y! < f.y + f.h && w.y! + w.h! > f.y);
    const part = partOf(pic, f, over.map((w) => ({ x: w.x!, y: w.y!, w: w.w!, h: w.h! })));
    if (part && part.w > 40 && part.h > 40) pic = cut(pic, part);
    pic = shrink(pic, 1024);
    const path = join(dir, 'last.png');
    writeFileSync(path, writePng(pic));
    return { path, width: pic.w, height: pic.h };
  }
}

function one<T>(xs: T[]): T | undefined { return xs.length === 1 ? xs[0] : undefined; }
