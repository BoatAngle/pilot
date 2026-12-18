// Chrome DevTools protocol, for one job: clicks in web pages that the browser treats as real
// input. Background Chrome often ignores synthetic mouse events after navigating from its
// address bar (seen in roughly half of test runs); DevTools input works every time.
// Only for a browser Pilot launched itself with a throwaway profile (see --cdp-port).

export class Cdp {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, (v: any) => void>();
  private onEvent: ((m: any) => void) | null = null;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (m) => {
      const j = JSON.parse(String(m.data));
      if (j.id) this.pending.get(j.id)?.(j);
      else this.onEvent?.(j);
    };
  }

  /** Connect to the tab whose title matches (the window title is the active tab's), else the first page. */
  static async connect(port: number, title?: string | null): Promise<Cdp> {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
    const pages = list.filter((t: any) => t.type === 'page');
    const t = (title && (pages.find((p: any) => p.title === title) ?? pages.find((p: any) => p.title && title.startsWith(p.title)))) || pages[0];
    if (!t) throw new Error('no page in the browser');
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('cannot open the DevTools connection'));
    });
    return new Cdp(ws);
  }

  send(method: string, params: object = {}, timeoutMs = 3000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`DevTools ${method} timed out`)), timeoutMs);
      this.pending.set(id, (v) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (v.error) reject(new Error(v.error.message));
        else resolve(v.result);
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Left click at viewport coordinates (CSS pixels from the page's top-left). */
  async click(x: number, y: number) {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
    }
  }

  /**
   * Type into the page's focused element. replace: select its current text first (single-line fields).
   * A trailing newline presses Enter (e.g. to add a to-do), other newlines are inserted.
   */
  async typeText(text: string, replace: boolean) {
    if (replace) {
      for (const type of ['rawKeyDown', 'keyUp']) {
        await this.send('Input.dispatchKeyEvent', { type, modifiers: 4, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, commands: type === 'rawKeyDown' ? ['selectAll'] : [] });
      }
    }
    const enter = text.endsWith('\n');
    const body = enter ? text.slice(0, -1) : text;
    if (body) await this.send('Input.insertText', { text: body });
    if (enter) {
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    }
  }

  /**
   * A web dropdown (<select>): list its options, or choose the one whose text matches `want`.
   * The select is found at a viewport point, else by its label, else as the only one offering `want`.
   * Chrome draws an open dropdown as a native menu that page input can't reach, so choosing goes
   * through the page instead, with the same input and change events a person's choice fires.
   * null: no such dropdown here (or none offering `want` when it was found by option text alone).
   */
  async select(pt: { x: number; y: number } | null, label: string | null, want: string | null): Promise<{ label: string; options: string[]; current: string; chosen?: string; missing?: boolean } | null> {
    const fn = (pt: { x: number; y: number } | null, label: string | null, want: string | null) => {
      const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
      const all = [...document.querySelectorAll('select')] as HTMLSelectElement[];
      const nameOf = (s: HTMLSelectElement) => (s.labels?.[0]?.textContent ?? s.getAttribute('aria-label') ?? s.name ?? '').trim();
      const offers = (s: HTMLSelectElement) => want != null && [...s.options].some((o) => norm(o.text) === norm(want));
      let sel = (pt && (document.elementFromPoint(pt.x, pt.y)?.closest('select') as HTMLSelectElement | null)) || null;
      if (!sel && label) sel = all.find((s) => norm(nameOf(s)) === norm(label)) ?? null;
      let byText = false;
      if (!sel && want != null) {
        const holders = all.filter(offers);
        sel = holders.length === 1 ? holders[0] : (holders.find((s) => s === document.activeElement) ?? null);
        byText = true;
      }
      if (!sel) return null;
      const options = [...sel.options].map((o) => o.text.trim());
      const out = { label: nameOf(sel), options, current: sel.selectedOptions[0]?.text.trim() ?? '' };
      if (want == null) return out;
      const w = norm(want);
      let i = options.findIndex((o) => norm(o) === w);
      if (i < 0 && !byText) i = options.findIndex((o) => norm(o).startsWith(w));
      if (i < 0 && !byText) i = options.findIndex((o) => norm(o).includes(w));
      if (i < 0) return byText ? null : { ...out, missing: true };
      sel.focus();
      sel.selectedIndex = i;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return { ...out, current: options[i], chosen: options[i] };
    };
    const r = await this.send('Runtime.evaluate', { expression: `(${fn.toString()})(${JSON.stringify(pt)}, ${JSON.stringify(label)}, ${JSON.stringify(want)})`, returnByValue: true });
    return r.result?.value ?? null;
  }

  /** A key press in the page ("return", "escape", "down", "a", with modifiers). Returns false for keys it doesn't know. */
  async key(name: string, mods: string[] = []): Promise<boolean> {
    const K: Record<string, [string, number, string?]> = {
      return: ['Enter', 13, '\r'], tab: ['Tab', 9], escape: ['Escape', 27], space: [' ', 32, ' '], delete: ['Backspace', 8],
      up: ['ArrowUp', 38], down: ['ArrowDown', 40], left: ['ArrowLeft', 37], right: ['ArrowRight', 39], home: ['Home', 36], end: ['End', 35], pageup: ['PageUp', 33], pagedown: ['PageDown', 34],
    };
    const shift = mods.includes('shift');
    const k: [string, number, string?] | null = K[name] ?? (/^[a-z0-9]$/.test(name) ? [shift ? name.toUpperCase() : name, name.toUpperCase().charCodeAt(0), shift ? name.toUpperCase() : name] : null);
    if (!k) return false;
    const modifiers = (mods.includes('option') ? 1 : 0) | (mods.includes('ctrl') ? 2 : 0) | (mods.includes('cmd') ? 4 : 0) | (shift ? 8 : 0);
    const base = { key: k[0], code: k[0].length === 1 && /[a-z]/i.test(k[0]) ? `Key${k[0].toUpperCase()}` : k[0] === ' ' ? 'Space' : k[0], windowsVirtualKeyCode: k[1], modifiers };
    await this.send('Input.dispatchKeyEvent', { type: k[2] ? 'keyDown' : 'rawKeyDown', ...base, ...(k[2] ? { text: k[2] } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    return true;
  }

  /** Scroll the page (or the scrollable area under its middle) by most of a screen. */
  async scroll(direction: string): Promise<boolean> {
    const m = await this.send('Runtime.evaluate', { expression: '[innerWidth, innerHeight]', returnByValue: true });
    const [w, h] = m.result.value;
    const d = { down: [0, h * 0.85], up: [0, -h * 0.85], right: [w * 0.7, 0], left: [-w * 0.7, 0] }[direction] ?? [0, h * 0.85];
    await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: w / 2, y: h / 2, deltaX: d[0], deltaY: d[1] });
    return true;
  }

  /** Press at a, move to b, release. Also drives HTML drag and drop. */
  async drag(a: { x: number; y: number }, b: { x: number; y: number }): Promise<boolean> {
    const ev = (type: string, p: { x: number; y: number }, buttons: number) => this.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons, clickCount: 1 });
    await this.send('Input.setInterceptDrags', { enabled: true });
    let data: any = null;
    this.onEvent = (m) => { if (m.method === 'Input.dragIntercepted') data = m.params.data; };
    await ev('mouseMoved', a, 0);
    await ev('mousePressed', a, 1);
    for (let i = 1; i <= 6; i++) await ev('mouseMoved', { x: a.x + ((b.x - a.x) * i) / 6, y: a.y + ((b.y - a.y) * i) / 6 }, 1);
    await new Promise((r) => setTimeout(r, 30));
    if (data) for (const type of ['dragEnter', 'dragOver', 'drop']) await this.send('Input.dispatchDragEvent', { type, x: b.x, y: b.y, data });
    await ev('mouseReleased', b, 0);
    await this.send('Input.setInterceptDrags', { enabled: false });
    return true;
  }

  /** Set a range input (slider) at a viewport point; returns its new value, or null if there is none. */
  async setRange(x: number, y: number, value: number): Promise<string | null> {
    const fn = (x: number, y: number, v: number) => {
      const el = document.elementFromPoint(x, y)?.closest('input') as HTMLInputElement | null;
      if (!el || el.type !== 'range') return null;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, String(v));
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return el.value;
    };
    const r = await this.send('Runtime.evaluate', { expression: `(${fn.toString()})(${x}, ${y}, ${value})`, returnByValue: true });
    return r.result?.value ?? null;
  }

  close() {
    this.ws.close();
  }
}

/** The port, if the launch arguments open one; and whether that's safe (a throwaway profile). */
export function cdpPortFrom(args: string[]): { port: number | null; safe: boolean } {
  const p = args.find((a) => a.startsWith('--remote-debugging-port='));
  const port = p ? Number(p.split('=')[1]) : null;
  const safe = args.some((a) => a.startsWith('--user-data-dir='));
  return { port: port && Number.isFinite(port) ? port : null, safe };
}
