// One place that decides what a "keys" list really means. The safety gate and the executor
// both use planKeys(), so the gate always judges exactly what will be pressed.
// (Bug this prevents: ["cmd","q"] looked harmless item by item but executes as cmd+q.)

export const MODIFIERS = ['cmd', 'shift', 'option', 'ctrl', 'fn'] as const;
const MOD_SET = new Set<string>(MODIFIERS);
// cua-driver's key vocabulary: no punctuation keys.
const KEY_NAME = /^(return|tab|escape|up|down|left|right|space|delete|home|end|pageup|pagedown|f([1-9]|1[0-2])|[a-z0-9]|[`,.=;'/\\[\]-])$/;

const ALIASES: Record<string, string> = {
  command: 'cmd', '⌘': 'cmd', control: 'ctrl', alt: 'option', opt: 'option', '⌥': 'option', '⇧': 'shift',
  enter: 'return', esc: 'escape', backspace: 'delete', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', comma: ',', period: '.', slash: '/', minus: '-', hyphen: '-', equals: '=', equal: '=', backtick: '`', grave: '`', semicolon: ';',
};

export function normKey(k: string): string {
  const x = k.trim().toLowerCase();
  return ALIASES[x] ?? x;
}

function splitChord(spec: string): string[] {
  const s = spec.trim();
  if (s === '*') return ['shift', '8'];
  if (s === '+') return ['+'];
  return s.split('+').map(normKey).filter(Boolean);
}

/** Canonical order: modifiers first in a fixed order, then the key. "shift+cmd+Delete" -> ["cmd","shift","delete"]. */
function canonical(chord: string[]): string[] {
  const mods = MODIFIERS.filter((m) => chord.includes(m));
  return [...mods, ...chord.filter((k) => !MOD_SET.has(k))];
}

/** Keys people know from other keyboards, as what does that on a Mac: end -> cmd+right, ctrl+end / cmd+end -> cmd+down. */
function macKeys(chord: string[]): string[] {
  const key = chord[chord.length - 1];
  if (key !== 'home' && key !== 'end') return chord;
  const whole = chord.includes('cmd') || chord.includes('ctrl'), shift = chord.includes('shift');
  return ['cmd', ...(shift ? ['shift'] : []), whole ? (key === 'home' ? 'up' : 'down') : key === 'home' ? 'left' : 'right'];
}

/** Merge bare modifiers into the next key (["cmd","a"] -> cmd+a), canonicalize, validate. */
export function planKeys(keys: string[]): { chords: string[][]; bad: string[] } {
  const chords: string[][] = [];
  const bad: string[] = [];
  let pending: string[] = [];
  for (const spec of keys) {
    const parts = splitChord(spec);
    if (parts.length && parts.every((p) => MOD_SET.has(p))) {
      pending.push(...parts);
      continue;
    }
    // A lone printable symbol ("." "+" "@" "/") has no key name: it is typed as text.
    // ("*" stays a real key press, shift+8: some apps ignore inserted text but react to keys.)
    if (!pending.length && spec.trim().length === 1 && spec.trim() !== '*' && /[^\p{L}\p{N}\s]/u.test(spec.trim())) {
      chords.push([`text:${spec.trim()}`]);
      continue;
    }
    const chord = macKeys(canonical([...pending, ...parts]));
    pending = [];
    const main = chord.filter((k) => !MOD_SET.has(k));
    if (main.length !== 1 || !KEY_NAME.test(main[0])) bad.push(spec);
    else chords.push(chord);
  }
  if (pending.length) bad.push(pending.join('+'));
  return { chords, bad };
}

/** "cmd+a, delete" | "1 2 return" | '["cmd+a"]' -> ["cmd+a", "delete"] */
export function splitKeys(input: string): string[] {
  // "cmd+," (settings) has a comma of its own; "cmd++" is what people say for zooming in.
  const s = input.trim().replace(/\+,(?=\s*(?:,|$))/g, '+comma').replace(/\+plus\b|\+\+(?=\s*(?:,|$))/gi, '+=');
  if (!s) return [];
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map(String);
    } catch {
      /* fall through */
    }
  }
  const parts = s.includes(',') ? s.split(/\s*,\s*/) : s.split(/\s+(?:then\s+)?/);
  return parts.map((p) => p.trim().replace(/\+comma$/, '+,')).filter(Boolean);
}
