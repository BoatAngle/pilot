// Turns cua-driver's accessibility tree into what the model sees:
//  - stable element keys ("Button:Equals") instead of indices that shift on every change,
//  - a compact rendering (structure-only nodes dropped),
//  - a diff between two snapshots, so each turn only carries what changed.

export type El = {
  index: number | null; // cua-driver element_index (only actionable elements have one)
  depth: number;
  role: string; // "AXButton"
  title?: string;
  value?: string;
  label?: string;
  id?: string;
  help?: string;
  disabled: boolean;
  state?: 'on' | 'off' | 'mixed'; // checkboxes, radio buttons, switches (filled in from the sensor)
  text?: { value: string; length: number; caret?: number; selected?: number }; // text area contents (from the sensor)
  key: string; // stable reference, e.g. "Button:Equals", "Button:7", "TextField:To#2"
  shown: boolean; // included in the model's view
};

const LINE = /^(\s*)- (?:\[(\d+)\] )?(AX\w+)(.*)$/;
const QUOTED = '"((?:[^"\\\\]|\\\\.)*)"';
const HELP = new RegExp(` help=${QUOTED}`);
const TITLE = new RegExp(`^ ${QUOTED}`);
const VALUE = new RegExp(` = ${QUOTED}`);
// Places to type: always shown, even unlabeled and empty (a bare search box is still the way in).
export const INPUT_ROLES = new Set(['AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox', 'AXSecureTextField']);
// Roles that are pure layout or chrome: never shown unless they carry text.
const STRUCTURAL = new Set([
  'AXGroup', 'AXSplitGroup', 'AXSplitter', 'AXScrollBar', 'AXValueIndicator', 'AXLayoutArea',
  'AXLayoutItem', 'AXUnknown', 'AXMenu', 'AXApplication', 'AXColumn',
]);

function unescape(s: string): string {
  return s.replace(/\\(["\\n])/g, (_m, c: string) => (c === 'n' ? '\n' : c));
}

function cleanId(id: string): string {
  // Many ids carry live state after a separator ("StandardInputView;value:408", "Mode: basic; ...").
  return id.split(/[;,]|: /)[0].trim();
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

export function parseTree(md: string): El[] {
  const els: El[] = [];
  for (const raw of md.split('\n')) {
    const m = raw.match(LINE);
    if (!m) continue; // continuation of a multi-line value
    let rest = m[4];
    const take = (re: RegExp): string | undefined => {
      const mm = rest.match(re);
      if (!mm) return undefined;
      rest = rest.slice(0, mm.index) + ' ' + rest.slice((mm.index ?? 0) + mm[0].length);
      return mm[1] === undefined ? '' : unescape(mm[1]);
    };
    const help = take(HELP);
    take(/ actions=\[[^\]]*\]/);
    const disabled = / DISABLED\b/.test(rest);
    rest = rest.replace(/ DISABLED\b/, ' ');
    const title = take(TITLE);
    const value = take(VALUE);
    let id: string | undefined;
    const idm = rest.match(/ id=(.*)$/);
    if (idm) {
      id = idm[1].trim();
      rest = rest.slice(0, idm.index);
    }
    const label = take(/ \(([^)]*)\)/);
    els.push({
      index: m[2] !== undefined ? Number(m[2]) : null,
      depth: Math.floor(m[1].length / 2),
      role: m[3],
      title: title || undefined,
      value,
      label: label || undefined,
      id: id ? cleanId(id) || undefined : undefined,
      help: help || undefined,
      disabled,
      key: '',
      shown: false,
    });
  }
  assignKeys(els);
  return els;
}

function nameOf(e: El): string {
  return oneLine(e.label || e.title || e.id || '', 48);
}

function assignKeys(els: El[]) {
  const seen = new Map<string, number>();
  for (const e of els) {
    const role = e.role.replace(/^AX/, '');
    const name = nameOf(e);
    const base = name ? `${role}:${name}` : role;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    e.key = n === 1 ? base : `${base}#${n}`;
    const hasText = !!(e.title || e.label || (e.value !== undefined && e.value !== ''));
    const actionable = e.index !== null;
    // Unnamed actionable chrome (window buttons, bare toolbar items) is noise for the model.
    e.shown = INPUT_ROLES.has(e.role) ? actionable || hasText : STRUCTURAL.has(e.role) ? hasText : actionable ? !!name || hasText : hasText;
  }
}

const TEXT_SHOWN = 1500;

/** A text area's contents as an indented block, with where the cursor is. */
function textBlock(e: El): string {
  const t = e.text!;
  const shown = t.value.slice(0, TEXT_SHOWN);
  let where = '';
  if (t.caret !== undefined) {
    const before = t.value.slice(0, t.caret);
    const line = before.split('\n').length;
    where = t.selected ? `, ${t.selected} chars selected from char ${t.caret} (line ${line})` : t.caret >= t.length ? ', cursor at the end' : `, cursor at char ${t.caret} (line ${line})`;
  }
  const body = shown.length ? shown.split('\n').map((l) => `| ${l}`).join('\n') : '| (empty)';
  const more = t.length > shown.length ? `\n| … ${t.length - shown.length} more chars` : '';
  return ` text (${t.length} chars${where}):\n${body}${more}`;
}

function lineOf(e: El): string {
  const ref = e.index !== null ? `[${e.key}]` : e.key;
  if (e.text) return `${ref}${textBlock(e)}`;
  const val = e.value !== undefined && e.value !== '' ? ` = "${oneLine(e.value, 100)}"` : '';
  return `${ref}${val}${e.state ? ` (${e.state})` : ''}${e.disabled ? ' (disabled)' : ''}`;
}

export type FocusInfo = {
  window: { title: string } | null;
  focused: { role?: string; label?: string; title?: string; id?: string } | null;
};

export class Snapshot {
  els: El[];
  focusWindow: string | null = null;
  /** The window screenshot taken with this snapshot (for look / click_at). */
  shot: { path: string; width: number; height: number } | null = null;
  focusedKey: string | null = null;
  otherWindows: string[] = [];
  constructor(els: El[]) {
    this.els = els;
  }

  /**
   * Show only the focused window (plus the menu bar): keystrokes go there, and other windows
   * of the same app look identical and confuse the model. Other windows are listed by name.
   */
  applyFocus(f: FocusInfo | null) {
    if (!f) return;
    const title = f.window?.title;
    const wins = this.els.filter((e) => e.role === 'AXWindow');
    const mine = title !== undefined ? wins.find((w) => (w.title ?? '') === title) : undefined;
    if (mine && wins.length > 1) {
      this.focusWindow = title ?? '';
      let current: El | null = null;
      for (const e of this.els) {
        if (current && e.depth <= current.depth) current = null;
        if (e.role === 'AXWindow') {
          current = e;
          if (e !== mine) this.otherWindows.push(e.title || '(untitled)');
        }
        if (current && current !== mine) e.shown = false;
      }
    } else if (mine) {
      this.focusWindow = title ?? '';
    }
    const fe = f.focused;
    if (fe?.role) {
      let hit = this.els.find((e) => e.shown && e.role === fe.role && e.label === fe.label && e.title === fe.title && (!fe.id || e.id === fe.id));
      // The two readers name things differently (the sensor sees an id like "First Text View" that the tree
      // omits). If only one shown element has that role, it's the one: use its key, so the model can target it.
      if (!hit) {
        const same = this.els.filter((e) => e.shown && e.role === fe.role);
        if (same.length === 1) hit = same[0];
      }
      this.focusedKey = hit ? hit.key : [fe.role.replace(/^AX/, ''), fe.label || fe.title || fe.id].filter(Boolean).join(':');
    }
  }

  static fromMarkdown(md: string): Snapshot {
    return new Snapshot(parseTree(md));
  }

  /** key -> rendered line, for shown elements. */
  entries(): Map<string, string> {
    const m = new Map<string, string>();
    for (const e of this.els) if (e.shown) m.set(e.key, lineOf(e));
    return m;
  }

  /** Compact indented view. Indentation counts shown ancestors only. */
  render(maxLines = 250): string {
    const out: string[] = [];
    if (this.focusedKey || this.focusWindow !== null) {
      out.push(`Keyboard focus: ${this.focusedKey ? `[${this.focusedKey}]` : 'none'}${this.focusWindow !== null ? ` in window "${this.focusWindow}"` : ''}`);
    }
    if (this.otherWindows.length) out.push(`Other windows (not shown): ${this.otherWindows.map((t) => `"${t}"`).join(', ')}`);
    const stack: number[] = []; // raw depths of shown ancestors
    let hidden = 0;
    for (const e of this.els) {
      if (!e.shown) continue;
      while (stack.length && stack[stack.length - 1] >= e.depth) stack.pop();
      if (out.length >= maxLines) {
        hidden++;
        continue;
      }
      const pad = '  '.repeat(stack.length);
      out.push(pad + lineOf(e).split('\n').join('\n' + pad + '  '));
      stack.push(e.depth);
    }
    if (hidden) out.push(`… ${hidden} more elements not shown`);
    return out.join('\n');
  }

  /** Attach text-area contents read by the sensor (only those in the shown window), in document order. */
  applyTexts(texts: { window: string; value: string; length: number; caret?: number; selected?: number }[], windowTitle: string | null) {
    const mine = texts.filter((t) => windowTitle === null || t.window === windowTitle);
    const areas = this.els.filter((e) => e.role === 'AXTextArea' && e.shown);
    areas.forEach((e, i) => {
      const t = mine[i];
      if (t) e.text = { value: t.value, length: t.length, caret: t.caret, selected: t.selected };
    });
  }

  /** Merge toggle states read by the sensor, matching by role and name, in document order. */
  applyToggles(items: { role: string; value: number; label?: string; title?: string; id?: string }[]) {
    const used = new Set<number>();
    for (const e of this.els) {
      if (!['AXCheckBox', 'AXRadioButton', 'AXSwitch', 'AXToggle'].includes(e.role)) continue;
      const i = items.findIndex((it, k) => !used.has(k) && it.role === e.role && (it.label ?? undefined) === e.label && (it.title ?? undefined) === e.title && (!e.id || it.id === e.id));
      if (i < 0) continue;
      used.add(i);
      e.state = items[i].value === 1 ? 'on' : items[i].value === 0 ? 'off' : 'mixed';
    }
  }

  /** Current contents of displays and fields (elements with a value), for "Values now:". */
  values(max = 12): string[] {
    const out: string[] = [];
    for (const e of this.els) {
      if (!e.shown || e.value === undefined || e.value === '') continue;
      if (out.length >= max) break;
      out.push(lineOf(e));
    }
    return out;
  }

  /** Find the element the model referred to. Accepts "[Button:Equals]", case differences, or a unique bare name. */
  resolve(target: string): El | undefined {
    const t = target.trim().replace(/^\[|\]$/g, '').replace(/^"|"$/g, '').trim();
    const actionable = this.els.filter((e) => e.index !== null && e.shown);
    const exact = actionable.find((e) => e.key === t);
    if (exact) return exact;
    const lower = t.toLowerCase();
    const ci = actionable.filter((e) => e.key.toLowerCase() === lower);
    if (ci.length === 1) return ci[0];
    const byName = actionable.filter((e) => nameOf(e).toLowerCase() === lower.replace(/^[a-z]+:/, ''));
    if (byName.length === 1) return byName[0];
    return undefined;
  }
}

export type Diff = { lines: string[]; changes: number };

/** What changed between two snapshots, in the model's vocabulary. */
export function diff(prev: Snapshot, next: Snapshot): Diff {
  const a = prev.entries();
  const b = next.entries();
  const lines: string[] = [];
  const state = (line: string) => {
    const v = line.match(/ = ("(?:[^"\\]|\\.)*")/);
    const t = line.match(/ \((on|off|mixed)\)/);
    return `${v ? v[1] : t ? t[1] : 'empty'}${line.endsWith('(disabled)') ? ', disabled' : ''}`;
  };
  for (const [k, line] of b) {
    const old = a.get(k);
    if (old === undefined) lines.push(`+ ${line}`);
    else if (old !== line && line.includes('\n')) lines.push(`~ ${line}`); // a text area: show it as it is now
    else if (old !== line) lines.push(`~ ${line}  (was ${state(old)})`);
  }
  for (const [k, line] of a) if (!b.has(k)) lines.push(`- ${line}`);
  return { lines, changes: lines.length };
}
