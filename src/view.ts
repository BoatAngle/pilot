// Turns the sensor's raw read of a window into what the model sees:
//  - plain names ("Button:Send", "Field:Email", "Row:notes.txt") that stay the same between reads,
//  - one line per thing that matters (a table row is one line; layout, duplicates and icons are dropped),
//  - a diff between two reads, so each turn carries only what changed.
import type { Rect } from './sensor.ts';

export type RawEl = {
  d: number; r: string; i: number;
  t?: string; l?: string; v?: string; id?: string; ph?: string; help?: string;
  f?: [number, number, number, number];
  on?: number; dis?: 1; sel?: 1; foc?: 1; p?: 1;
  vd?: string; // what a slider shows, when it says
  aux?: 1; ed?: 1; dlg?: 1; caret?: number; seln?: number; len?: number; more?: number;
};
export type WinInfo = { id: number; title: string; x?: number; y?: number; w?: number; h?: number; sub?: string; min?: boolean };
export type RawSnap = { gen: number; els: RawEl[]; windows: WinInfo[]; window?: WinInfo; menus: string[]; focused_window: number; focus?: number; offscreen?: number; truncated?: boolean; busy?: boolean; ms?: number; place?: string };

export type El = {
  role: string; // accessibility role, e.g. "AXButton"
  key: string; // what the model calls it, e.g. "Button:Send"
  name: string;
  handle: number;
  depth: number;
  end: number; // index just past this element's subtree
  value?: string;
  state?: 'on' | 'off' | 'mixed';
  selected: boolean;
  disabled: boolean;
  frame: Rect | null;
  web: boolean;
  target: boolean; // can be used in an action
  shown: boolean;
  raw: RawEl;
  line?: string; // a whole line already composed (table rows, headings)
  as?: string; // what to call it instead of its role
};

/** Role names the model sees. Anything not listed keeps its accessibility name. */
const FRIENDLY: Record<string, string> = {
  TextField: 'Field', SearchField: 'Search', SecureTextField: 'Password', ComboBox: 'Combo', PopUpButton: 'Dropdown',
  CheckBox: 'Checkbox', RadioButton: 'Radio', Toggle: 'Switch', DisclosureTriangle: 'Disclosure', MenuItem: 'Item',
  Incrementor: 'Stepper', StaticText: 'Text', MenuBarItem: 'Menu',
};
const CONTROLS = new Set(['Button', 'Link', 'CheckBox', 'RadioButton', 'Switch', 'Toggle', 'Tab', 'DisclosureTriangle', 'PopUpButton', 'MenuButton', 'MenuItem', 'ComboBox', 'TextField', 'SearchField', 'SecureTextField', 'TextArea', 'Slider', 'Incrementor', 'Stepper', 'ColorWell', 'DateField', 'TimeField', 'DateTimeArea', 'RatingIndicator', 'DockItem']);
const INPUTS = new Set(['TextField', 'SearchField', 'SecureTextField', 'ComboBox', 'TextArea', 'DateField', 'TimeField']);
const TOGGLES = new Set(['CheckBox', 'RadioButton', 'Switch', 'Toggle']);
const PRESSABLE = new Set(['Group', 'Image', 'StaticText', 'Cell', 'Heading']); // only when the app says they can be pressed
const INLINE = new Set(['Button', 'Tab', 'RadioButton', 'MenuButton', 'MenuItem', 'CheckBox']);
export const INPUT_ROLES = new Set([...INPUTS].map((r) => `AX${r}`));

const ADDRESS_BAR = /WEB_BROWSER_ADDRESS|^ ?Address and search bar$/;
// A browser's own buttons that no task needs; the page, the address bar, back/forward, reload and tabs stay.
const BROWSER_NOISE = /^(Tab search|View site information|Bookmark this tab|Sign In to Chrome\?|Chrome|You|Close|show sidebar|Tab Group picker|Page Menu|Add page to Reading List|Tab Overview|Share|Downloads|Extensions|Enhance your search.*|Search with Google Lens.*)$/i;
const NAME_MAX = 60;
const TEXT_SHOWN = 1500;

export function clean(s: string | undefined, max = 200): string {
  if (!s) return '';
  // Invisible direction marks, and brackets (they delimit element names).
  const t = s.replace(/[​-‏‪-‮⁦-⁩﻿￼]/g, '').replace(/\s+/g, ' ').trim().replace(/\[/g, '(').replace(/\]/g, ')');
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

const quote = (s: string) => `"${s}"`;

/** Curly quotes and odd spaces as they are typed. */
export const straight = (s: string) => s.replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[\u00a0\u2009\u202f]/g, ' ');

export class View {
  els: El[] = [];
  raw: RawSnap;
  title: string;
  focusedKey: string | null = null;
  otherWindows: string[];
  dialog = false;
  private byKey = new Map<string, El>();

  constructor(raw: RawSnap) {
    this.raw = raw;
    // Some toolkits leave their formatting in the names: "Preview &nbsp;<span style=…>F5</span>".
    for (const e of raw.els) for (const k of ['t', 'l', 'help'] as const) if (e[k] && /<\/?(?:span|b|i|p|br|font|html|body)\b|&nbsp;/i.test(e[k]!)) e[k] = e[k]!.replace(/<[^>]*(?:>|$)/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
    this.title = clean(raw.window?.title, 80);
    this.otherWindows = raw.windows.filter((w) => w.id !== raw.window?.id && w.title && !w.min).map((w) => clean(w.title, 60));
    this.build();
  }

  /** A window the app draws itself, with nothing in it to read or name (Blender, games): only pictures help. */
  get opaque(): boolean {
    const seen = this.els.filter((e) => e.shown && e.raw.r !== 'Window');
    return !!this.windowId && !seen.some((e) => e.target) && !seen.some((e) => { const t = clean(e.value ?? e.name, 80); return t.length > 1 && t !== this.title && e.raw.r !== 'Image'; });
  }

  get windowId(): number { return this.raw.window?.id ?? 0; }
  get frame(): Rect { const w = this.raw.window; return { x: w?.x ?? 0, y: w?.y ?? 0, w: w?.w ?? 0, h: w?.h ?? 0 }; }

  private build() {
    const R = this.raw.els;
    // Subtree ends and web areas, from depths.
    const ends = new Array(R.length).fill(R.length);
    const open: number[] = [];
    R.forEach((e, i) => {
      while (open.length && R[open[open.length - 1]].d >= e.d) ends[open.pop()!] = i;
      open.push(i);
    });
    const web = new Array(R.length).fill(false);
    R.forEach((e, i) => { if (e.r === 'WebArea') for (let j = i; j < ends[i]; j++) web[j] = true; });

    const els: El[] = R.map((e, i) => ({
      role: `AX${e.r}`, key: '', name: '', handle: this.raw.gen * 10000 + e.i, depth: e.d, end: ends[i],
      value: e.vd?.trim() || e.v, selected: !!e.sel, disabled: !!e.dis, web: web[i], target: false, shown: false, raw: e,
      frame: e.f ? { x: e.f[0], y: e.f[1], w: e.f[2], h: e.f[3] } : null,
      state: e.on === undefined || e.r === 'Tab' ? undefined : e.on === 1 ? 'on' : e.on === 0 ? 'off' : 'mixed',
    }));
    const hidden = new Set<number>(); // texts already said by something else
    const browser = R.some((e) => ADDRESS_BAR.test(`${e.id ?? ''} ${e.l ?? ''}`));
    const aux = new Array(R.length).fill(false); // inside a small helper window (a name editor)
    R.forEach((e, i) => { if (e.aux) for (let j = i; j < ends[i]; j++) aux[j] = true; });
    const textOf = (i: number) => clean(R[i].v ?? R[i].t ?? R[i].l, 160);
    const ownName = (e: RawEl) => clean(e.l || e.t, NAME_MAX);
    const texts = (i: number) => {
      const out: string[] = [];
      for (let j = i + 1; j < ends[i]; j++) if (R[j].r === 'StaticText') { const t = textOf(j); if (t && out[out.length - 1] !== t) out.push(t); }
      return out;
    };

    // 1. Table rows: one line each, with the controls inside them.
    for (let i = 0; i < R.length; i++) {
      if (R[i].r !== 'Row') continue;
      const parts: string[] = [];
      const controls: number[] = [];
      for (let j = i + 1; j < ends[i]; j++) {
        const e = R[j];
        // A name in a list is a text field too; an empty or editable one after the name is there to be filled in.
        const asText = e.r === 'StaticText' || (e.r === 'TextField' && !web[i] && !e.foc && !!e.v && (!parts.length || !e.ed));
        if (asText) {
          const t = textOf(j);
          if (t && parts[parts.length - 1] !== t) parts.push(t);
          hidden.add(j);
        } else if (CONTROLS.has(e.r) || (e.p && e.r !== 'Cell' && (e.r !== 'Image' || e.l || e.t))) {
          if (e.r === 'DisclosureTriangle') { hidden.add(j); continue; }
          controls.push(j);
        }
      }
      const el = els[i];
      const single = controls.length === 1 ? ownName(R[controls[0]]) || texts(controls[0]).join(' ') : '';
      if (!parts.length && controls.length <= 1) {
        // Just one control (a sidebar button): the row adds nothing but its selection.
        if (controls.length) { els[controls[0]].selected ||= el.selected; (els[controls[0]] as any).listed = true; }
        continue;
      }
      el.name = parts[0] ?? single;
      el.target = !web[i] || !!R[i].p;
      el.shown = true;
      el.line = parts.slice(1).join(' | ');
      (el as any).controls = controls;
      for (const c of controls) (els[c] as any).inRow = i;
    }

    // Files in a folder shown as columns or icons (every save dialog): a picture and a name in something clickable. The name
    // is a text field, as it can be renamed, but until then it is the file to click.
    const file = new Map<number, string>(), inRow = new Set<number>();
    R.forEach((e, i) => { if (e.r === 'Row') for (let j = i; j < ends[i]; j++) inRow.add(j); });
    for (let i = 0; i < R.length; i++) {
      const e = R[i];
      if (web[i] || inRow.has(i) || !e.p || CONTROLS.has(e.r)) continue;
      const inside = R.slice(i + 1, ends[i]), names = inside.filter((x) => x.r === 'TextField');
      if (names.length !== 1 || names[0].foc || !names[0].v || ownName(names[0]) || !inside.every((x) => ['TextField', 'Image', 'StaticText', 'Group', 'Cell'].includes(x.r))) continue;
      file.set(i, clean(names[0].v, NAME_MAX));
      for (let j = i + 1; j < ends[i]; j++) hidden.add(j);
    }
    // A clickable panel around a list of things (a pane of notes): each is there to be clicked, not all of them as one.
    const listed = new Set<number>();
    for (let i = 0; i < R.length; i++) {
      if (!web[i] || R[i].r !== 'Group' || !R[i].p || listed.has(i) || R.slice(i + 1, ends[i]).some((x) => CONTROLS.has(x.r) || x.p)) continue;
      const kids = new Map<number, number[]>(); // elements with a name of their own, by how deep they are
      for (let j = i + 1; j < ends[i]; j++) if (R[j].r === 'Group' && R[j].f && texts(j).length === 1) kids.set(R[j].d, [...(kids.get(R[j].d) ?? []), j]);
      const same = [...kids].sort((a, b) => a[0] - b[0]).map((k) => k[1]).find((k) => k.length > 1 && new Set(k.map((j) => textOf(j + 1) || texts(j)[0])).size > 1);
      if (!same) continue;
      const [x, , w, h] = R[same[0]].f!, ys = same.map((j) => R[j].f![1]);
      if (w < h || !same.every((j, k) => Math.abs(R[j].f![0] - x) < 3 && Math.abs(R[j].f![2] - w) < 3 && Math.abs(R[j].f![3] - h) < 3 && (!k || ys[k] >= ys[k - 1] + h - 3))) continue;
      if (texts(i).length !== same.length) continue; // it says more than its list
      for (const j of same) listed.add(j);
    }

    // 2. Controls and clickable things.
    const named = new Set<string>();
    for (let i = 0; i < R.length; i++) {
      const e = R[i], el = els[i];
      if (e.r === 'Row' || hidden.has(i)) continue;
      if (file.has(i)) { el.name = file.get(i)!; el.value = undefined; el.target = el.shown = true; el.as = 'File'; named.add(el.name); continue; }
      const control = CONTROLS.has(e.r) || (!!e.p && PRESSABLE.has(e.r)) || listed.has(i);
      if (!control) continue;
      if (browser && !web[i] && !aux[i] && BROWSER_NOISE.test(ownName(e))) { for (let j = i; j < ends[i]; j++) hidden.add(j); continue; }
      let name = ADDRESS_BAR.test(`${e.id ?? ''} ${e.l ?? ''}`) ? 'Address bar' : e.id === 'PathTextField' ? 'Go to folder' : ownName(e);
      const inner = INPUTS.has(e.r) ? [] : texts(i);
      if (PRESSABLE.has(e.r)) {
        // A clickable container around real controls is layout; around text or a picture it is the control.
        let holds = false;
        for (let j = i + 1; j < ends[i]; j++) if (CONTROLS.has(R[j].r) || (R[j].p && PRESSABLE.has(R[j].r) && R[j].r !== 'StaticText') || listed.has(j)) { holds = true; break; }
        if (holds) continue;
        if (!name && !inner.length && e.r !== 'StaticText') continue;
      }
      if (!name) name = clean(inner.join(' ') || (e.r === 'StaticText' ? e.v : '') || e.ph || '', NAME_MAX);
      if (!name && INPUTS.has(e.r) && !aux[i] && (e.r !== 'TextArea' || web[i])) name = this.nearbyText(i, els, 'before');
      if (!name && TOGGLES.has(e.r)) name = this.nearbyText(i, els, 'either');
      if (!name && e.r === 'PopUpButton') name = this.nearbyText(i, els, 'before');
      if (!name && aux[i] && INPUTS.has(e.r)) name = 'Edit name';
      if (!name && e.help) name = clean(e.help, 40);
      if (!name && e.id && /^[A-Za-z][A-Za-z ]{2,30}$/.test(e.id) && e.r !== 'TextArea') name = e.id;
      if (!name && e.r === 'Button' && el.frame && (el.frame.w < 8 || el.frame.h < 8)) continue;
      if (!name && e.r === 'MenuItem') continue; // a separator
      if (e.r === 'Tab') name = name.replace(/ - Memory usage - .*$/, '');
      el.name = name;
      el.target = true;
      el.shown = true;
      if (name) named.add(name);
      for (let j = i + 1; j < ends[i]; j++) if (R[j].r === 'StaticText' || R[j].r === 'Image') hidden.add(j);
    }

    // 3. Text, headings and labelled groups.
    for (let i = 0; i < R.length; i++) {
      const e = R[i], el = els[i];
      if (el.shown || hidden.has(i)) continue;
      if (e.r === 'Heading') {
        el.name = clean(e.t || e.l || texts(i).join(' '), 120);
        el.shown = !!el.name;
        for (let j = i + 1; j < ends[i]; j++) if (R[j].r === 'StaticText') hidden.add(j);
      } else if (e.r === 'StaticText') {
        const label = clean(e.l && e.v && e.l !== e.v ? e.l : '', 50);
        const t = clean(e.v ?? e.t ?? e.l, 240);
        if (!t || /^[—–\-•|·:]$/.test(t)) continue;
        if (!label && named.has(clean(t, NAME_MAX).replace(/[:*]\s*$/, ''))) continue;
        if (!label && named.has(clean(t, NAME_MAX))) continue;
        el.name = label;
        el.value = t;
        el.shown = true;
      } else if ((e.r === 'Group' || e.r === 'List' || e.r === 'Table' || e.r === 'RadioGroup') && web[i] && ownName(e)) {
        const any = els.slice(i + 1, ends[i]).some((x) => x.shown) || R.slice(i + 1, ends[i]).some((x) => x.r === 'StaticText');
        el.name = ownName(e);
        el.shown = any;
        if (any) for (let j = i + 1; j < ends[i]; j++) if ((R[j].r === 'StaticText' || R[j].r === 'Heading') && (textOf(j) === el.name || clean(R[j].t, 60) === el.name)) { for (let k = j; k < ends[j]; k++) { hidden.add(k); els[k].shown = false; } break; }
      } else if (e.r === 'Image' && web[i] && ownName(e).length > 2) {
        el.name = ownName(e);
        el.shown = true;
      } else if ((e.r === 'ProgressIndicator' || e.r === 'BusyIndicator' || e.r === 'LevelIndicator') && e.v !== undefined) {
        el.name = ownName(e);
        el.shown = true;
      }
    }

    // 4. A dialog on top blocks the window behind it: show only the dialog (and any open menu).
    // (On a web page the last dialog is the one on top.)
    // (So is the last sheet: "Go to the folder" opens on top of a save dialog, inside it.)
    const sheet = R.some((e) => e.r === 'Sheet') ? R.findLastIndex((e, i) => e.r === 'Sheet' && R.slice(i + 1, ends[i]).some((x) => CONTROLS.has(x.r))) : R.findLastIndex((e) => !!e.dlg);
    if (sheet >= 0 && els.slice(sheet, ends[sheet]).some((x) => x.shown)) {
      this.dialog = true;
      els.forEach((x, i) => { if ((i < sheet || i >= ends[sheet]) && R[i].r !== 'MenuItem') x.shown = false; });
    }

    // 5. Names.
    const seen = new Map<string, number>();
    for (const el of els) {
      if (!el.shown) continue;
      const role = el.as ?? FRIENDLY[el.raw.r] ?? el.raw.r;
      const base = el.target ? (el.name ? `${role}:${el.name}` : role) : el.raw.r === 'StaticText' ? (el.name ? el.name : `"${el.value}"`) : el.raw.r === 'Row' ? `row:${el.name}` : `${role}:${el.name}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      el.key = n === 1 ? base : `${base}#${n}`;
      this.byKey.set(el.key, el);
    }
    this.els = els;
    this.focusedKey = this.focusKey();
  }

  /** The text that labels an unlabelled control: on the same line just before (or after) it, else right above. */
  private nearbyText(i: number, els: El[], side: 'before' | 'either'): string {
    const f = els[i].frame;
    if (!f) return '';
    let best = '', bestD = 320;
    const on = (k: number) => { for (let j = k - 1, d = els[k].depth; j >= 0; j--) if (els[j].depth < d) { if (els[j].raw.r === 'Sheet') return j; d = els[j].depth; } return -1; }, mine = on(i);
    for (const [k, t] of els.entries()) {
      if (t.raw.r === 'StaticText' && mine >= 0 && on(k) !== mine) continue; // a label behind this sheet isn't about it
      if (t.raw.r !== 'StaticText' || !t.frame || !/[\p{L}\p{N}]/u.test(t.raw.v ?? t.raw.l ?? '')) continue;
      const g = t.frame;
      const sameLine = Math.abs(g.y + g.h / 2 - (f.y + f.h / 2)) < Math.max(12, f.h / 2);
      let d = Infinity;
      if (sameLine && g.x + g.w <= f.x + 4) d = f.x - (g.x + g.w);
      else if (sameLine && side === 'either' && g.x >= f.x + f.w - 4) d = g.x - (f.x + f.w) + 1;
      else if (side === 'before' && g.y + g.h <= f.y + 4 && g.x < f.x + f.w && g.x + g.w > f.x) d = (f.y - (g.y + g.h)) * 3 + 20;
      if (d >= -8 && d < bestD) { bestD = d; best = clean(t.raw.v ?? t.raw.l, NAME_MAX).replace(/[:*]\s*$/, ''); }
    }
    return best;
  }

  private focusKey(): string | null {
    let i = this.raw.focus ?? -1;
    if (i < 0) i = this.raw.els.findIndex((e) => e.foc && INPUTS.has(e.r));
    else if (INPUTS.has(this.raw.els[i].r) && !this.raw.els[i].foc) {
      // The app names a text that itself says it has no focus, and a single other one says it has: the app is behind.
      const own = this.raw.els.flatMap((e, k) => (e.foc && INPUTS.has(e.r) ? [k] : []));
      if (own.length === 1) i = own[0];
    }
    const editor = this.els.find((e) => e.shown && e.target && e.name === 'Edit name' && INPUTS.has(e.raw.r));
    if (editor) return editor.key; // a file's name being edited takes the typing
    for (; i >= 0; ) {
      const el = this.els[i];
      if (el.shown && el.target) return el.key;
      // Up to the enclosing element (a focused cell -> its row).
      let j = i - 1;
      while (j >= 0 && this.els[j].depth >= el.depth) j--;
      i = j;
    }
    return null;
  }

  /** One element as the model sees it. */
  lineOf(el: El): string {
    const ref = el.target ? `[${el.key}]` : el.raw.r === 'StaticText' ? (el.name ? `${el.name}` : '') : el.raw.r === 'Heading' ? `# ${el.name}` : el.raw.r === 'Row' ? `row: ${el.name}` : el.raw.r === 'Image' ? `image "${el.name}"` : `${el.name}:`;
    if (el.raw.r === 'TextArea') return `${ref}${this.textBlock(el)}`;
    let out = ref;
    if (el.raw.r === 'Row') {
      if (el.line) out += (el.target ? ' ' : ' | ') + el.line;
      for (const c of ((el as any).controls ?? []) as number[]) {
        const k = this.els[c];
        if (k.shown) out += ' ' + this.lineOf(k);
      }
    } else if (el.raw.r === 'StaticText') {
      if (!el.target) out += el.name ? ` = ${quote(clean(el.value, 240))}` : quote(clean(el.value, 240));
    } else if (el.state === undefined && el.raw.r !== 'Heading' && el.value !== undefined && el.value !== '' && el.raw.r !== 'Button' && el.raw.r !== 'Link' && el.raw.r !== 'Tab' && el.raw.r !== 'Group' && el.raw.r !== 'Cell') {
      const v = clean(el.value, el.name === 'Address bar' ? 60 : 100);
      if (v !== el.name) out += ` = ${quote(v)}`;
    }
    if (el.state) out += ` (${el.state})`;
    if ((el.selected && !el.state) || (el.raw.r === 'Tab' && el.raw.on === 1)) out += ' (selected)';
    if (el.disabled) out += ' (disabled)';
    if (el.raw.more) out += ` (${el.raw.more} more rows: scroll)`;
    return out;
  }

  private textBlock(el: El): string {
    // Editors that draw a list's bullets themselves report each bullet as lines of its own around invisible marks.
    const tidy = (t: string) => (el.web ? t.replace(/\u200b\n([^\n]{1,4})\n\u200b ?\n/g, '$1 ') : t);
    const v = tidy(el.raw.v ?? ''), len = el.raw.len === undefined ? v.length : el.raw.len - ((el.raw.v ?? '').length - v.length);
    const shown = v.slice(0, TEXT_SHOWN);
    let where = '';
    // (Editors with an element per paragraph give a position far past the end for those without the cursor.)
    if (el.raw.caret !== undefined && el.raw.caret <= (el.raw.len ?? len) && len && (!el.web || this.focusedKey === el.key)) {
      const line = tidy((el.raw.v ?? '').slice(0, el.raw.caret)).split('\n').length;
      where = el.raw.seln ? `, ${el.raw.seln} chars selected on line ${line}` : el.raw.caret >= (el.raw.len ?? len) ? ', cursor at the end' : `, cursor on line ${line}`;
    }
    // (A new line at the very end is an empty last line, where the cursor goes with "end of the text".)
    const body = shown.length ? shown.split('\n').map((l) => `| ${l}`).join('\n') : '| (empty)';
    return `${where ? ` (${where.slice(2)})` : ''}\n${body}${len > shown.length ? `\n| … ${len - shown.length} more chars` : ''}`;
  }

  /** Elements that get their own line (those inside a table row are on the row's line). */
  private own(): El[] {
    return this.els.filter((e) => e.shown && (e as any).inRow === undefined);
  }

  entries(): Map<string, string> {
    return new Map(this.own().map((e) => [e.key, this.lineOf(e)]));
  }

  /** The whole view. Neighbouring small controls share a line. */
  render(maxLines = 220): string {
    const out: string[] = [];
    // Where the folder or document is; not repeated when the title is all there is to say.
    out.push(`Window "${this.title}"${this.raw.place ? ` (${this.raw.place})` : ''}${this.dialog ? ' — a dialog is open in it:' : ''}`);
    let toolbarEnd = -1, inToolbar = false;
    let prev: { el: El; parent: number } | null = null;
    const parentOf = (i: number) => { let j = i - 1; while (j >= 0 && this.els[j].depth >= this.els[i].depth) j--; return j; };
    let hidden = 0;
    this.els.forEach((el, i) => {
      if (el.raw.r === 'Toolbar' && i >= toolbarEnd) { toolbarEnd = el.end; inToolbar = false; }
      if (!el.shown || (el as any).inRow !== undefined) return;
      const line = this.lineOf(el);
      const parent = parentOf(i);
      const bar = i < toolbarEnd;
      // A sidebar's plain rows, and neighbouring buttons, share a line.
      const plainRow = (x: El) => (x.raw.r === 'Row' && !x.line && !((x as any).controls ?? []).length) || !!(x as any).listed;
      const join = bar ? inToolbar : !!prev && ((INLINE.has(el.raw.r) && INLINE.has(prev.el.raw.r) && prev.parent === parent) || (plainRow(el) && plainRow(prev.el)));
      if (join && out[out.length - 1].length < 400) out[out.length - 1] += ' ' + line;
      else if (out.length >= maxLines) hidden++;
      else out.push(bar ? `toolbar: ${line}` : line);
      inToolbar = bar;
      prev = { el, parent };
    });
    if (hidden) out.push(`… ${hidden} more not shown`);
    if (this.raw.offscreen && this.raw.offscreen > 3) out.push('(more further down: scroll)');
    if (this.raw.truncated) out.push('(a large window: only part of it was read)');
    if (this.focusedKey) out.push(`Focus: [${this.focusedKey}]`);
    if (this.otherWindows.length) out.push(`Other windows: ${this.otherWindows.slice(0, 8).map(quote).join(', ')}`);
    const menus = this.raw.menus.filter((m) => m !== 'Apple');
    if (menus.length) out.push(`Menus: ${menus.join(', ')}`);
    return out.join('\n');
  }

  /** Find the element the model named. Accepts a missing role, other case, or the start of a name, if only one fits. */
  resolve(target: string): El | undefined {
    const t = target.trim().replace(/^\[|\]$/g, '').trim();
    const exact = this.byKey.get(t);
    if (exact?.target) return exact;
    // Apps write Don’t and “Bass”, models write Don't and "Bass".
    const same = this.els.filter((e) => e.shown && e.target && straight(e.key) === straight(t));
    if (same.length === 1) return same[0];
    const cands = this.els.filter((e) => e.shown && e.target);
    const low = straight(t).toLowerCase();
    const one = (xs: El[]) => (xs.length === 1 ? xs[0] : undefined);
    const bare = low.replace(/^[a-z]+:\s*/, '');
    return one(cands.filter((e) => straight(e.key).toLowerCase() === low))
      ?? one(cands.filter((e) => straight(e.name).toLowerCase() === low))
      ?? one(cands.filter((e) => straight(e.name).toLowerCase() === bare))
      ?? (bare.length >= 3 ? one(cands.filter((e) => straight(e.name).toLowerCase().startsWith(bare))) ?? one(cands.filter((e) => bare.startsWith(e.name.toLowerCase().replace(/…$/, '')) && e.name.length >= 8)) : undefined);
  }
}

export type Diff = { lines: string[]; changes: number };

/** What changed between two views, in the model's words. */
/** Enough of something typed to recognise it in a view: its first line, at most 40 characters, in lower case.
 *  '' when it is too short to tell apart (fewer than 4 letters or digits). */
export function typedSnippet(text: string): string {
  const s = straight(text.split('\n').find((l) => l.trim()) ?? '').trim().replace(/\s+/g, ' ').slice(0, 40).toLowerCase();
  return (s.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 4 ? s : '';
}

/** Does the view show this snippet anywhere: in the window's title, a name or a value? */
export function viewShows(v: View, snippet: string): boolean {
  const has = (t: string | undefined) => !!t && straight(t).replace(/\s+/g, ' ').toLowerCase().includes(snippet);
  return has(v.title) || v.els.some((e) => has(e.name) || has(e.value) || has(e.line));
}

export function diffViews(prev: View, next: View): Diff {
  const a = prev.entries(), b = next.entries();
  const lines: string[] = [];
  const val = (line: string) => line.match(/ = ("[^]*")/)?.[1] ?? line.match(/ \((on|off|mixed)\)/)?.[1];
  for (const [k, line] of b) {
    const old = a.get(k);
    // A menu that opened is one change on one line.
    if (old === undefined && k.startsWith('Item:') && lines[lines.length - 1]?.startsWith('+ [Item:')) lines[lines.length - 1] += ` ${line}`;
    else if (old === undefined) lines.push(`+ ${line}`);
    else if (old !== line) {
      const was = !line.includes('\n') ? val(old) : undefined;
      lines.push(`~ ${line}${was && was !== val(line) && was.length < 60 ? ` (was ${was})` : ''}`);
    }
  }
  let gone = 0;
  for (const [k, line] of a) if (!b.has(k)) { if (k.startsWith('Item:')) gone++; else lines.push(`- ${line.split('\n')[0]}`); }
  if (gone) lines.push(`- the menu (${gone} items)`);
  if (next.focusedKey !== prev.focusedKey && next.focusedKey) lines.push(`Focus: [${next.focusedKey}]`);
  return { lines, changes: lines.length };
}
