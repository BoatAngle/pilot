// How the model talks to Pilot: one short thought, then the actions to take now, one per line.
//
//   think: fill the form and create the account
//   type [Field:Email] maya@example.com
//   click [Radio:Team]
//   ! click [Button:Create account]
//
// Plain lines instead of JSON: about half the tokens, several actions per reply, and any model can write it.
import { normKey, splitKeys } from './keys.ts';
import type { View } from './view.ts';

export type ActKind = 'click' | 'double_click' | 'right_click' | 'type' | 'key' | 'menu' | 'scroll' | 'drag' | 'open' | 'copy' | 'listen' | 'wait' | 'look' | 'click_at' | 'done' | 'fail';

export type Act = {
  do: ActKind;
  target?: string; // an element key, as written
  to?: string; // drag: the element dropped on; copy: the Mac it goes to
  text?: string; // type: the text; open: what; look/click_at: the description; done/fail: the message
  keys?: string[];
  path?: string[]; // menu
  direction?: 'up' | 'down' | 'left' | 'right';
  mods?: string[]; // click with these keys held: cmd+click adds to a selection
  twice?: boolean; // click_at: a double click
  ask: boolean; // marked with "!": the model says this has real consequences
};

export type Reply = { think: string; acts: Act[]; problem?: string };

const MOD_CLICK = /^(!\s*)?(?:(?:key|press)\s+)?((?:(?:cmd|command|⌘|shift|option|alt|ctrl|control)\s*\+\s*)+)click\b[ \t]*[:,]?[ \t]*(\[.*)$/i;
const VERB = /^(!\s*)?(double[_ -]?click[_ -]?at|double[_ -]?click|right[_ -]?click|click_at|click|type|key|press|menu|scroll|drag|open|copy(?=\s.+\sto\s+\[?\w+\]?\s*$)|listen|wait|look|done|fail)(?=$|[\s:\[])[ \t]*:?[ \t]*(.*)$/i;

/** "[Field:Email] rest" -> the element key and the rest. Known keys win, so a key with odd characters still parses. */
function takeTarget(s: string, view: View | null): { target?: string; rest: string } {
  const t = s.trimStart();
  if (!t.startsWith('[')) return { rest: s };
  if (view) {
    let best = '';
    for (const e of view.els) if (e.shown && e.target && e.key.length > best.length && t.startsWith(`[${e.key}]`)) best = e.key;
    // "[Row:mobile] [Field:mobile]", copied as the view shows it: the field in the row is meant.
    if (best.startsWith('Row:') && /^\s*\[\w+:/.test(t.slice(best.length + 2))) return takeTarget(t.slice(best.length + 2), view);
    if (best) return { target: best, rest: t.slice(best.length + 2) };
  }
  const m = t.match(/^\[([^\]]*)\]/);
  if (m && /^Row:/.test(m[1]) && /^\s*\[\w+:/.test(t.slice(m[0].length))) return takeTarget(t.slice(m[0].length), view);
  return m ? { target: m[1], rest: t.slice(m[0].length) } : { target: t.slice(1), rest: '' };
}

function unescape(s: string): string {
  return s.replace(/\\(n|t|\\)/g, (_m, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : '\\'));
}

/** Text to type: what follows the target, without the one separating space or quotes around the whole. */
function typed(rest: string): string {
  let s = rest.replace(/^[ \t]/, '').replace(/[ \t]+$/, '');
  const q = s.match(/^"([^"]*)"$/) ?? s.match(/^“([^”]*)”$/);
  if (q) s = q[1];
  return unescape(s);
}

function parseLine(verb: string, rest: string, ask: boolean, view: View | null): Act | string {
  const v = verb.toLowerCase().replace(/[ -]/g, '_').replace('doubleclick', 'double_click').replace('rightclick', 'right_click');
  if (/^double_click_?at$/.test(v)) return { do: 'click_at', text: unescape(rest.trim()), twice: true, ask };
  switch (v) {
    case 'click':
    case 'double_click':
    case 'right_click': {
      const { target, rest: r } = takeTarget(rest, view);
      const t = target ?? r.trim();
      // "click [Dropdown:Day] Thursday" means: choose Thursday.
      if (v === 'click' && target && r.trim() && /^(?:Dropdown|Combo):/.test(target)) return { do: 'type', target, text: typed(r.replace(/^\s*(?:->|→|:|=|>)\s*/, ' ')), ask };
      return t ? { do: v, target: t, ask } : `"${v}" needs an element from the list`;
    }
    case 'type': {
      const { target, rest: r } = takeTarget(rest, view);
      const text = target !== undefined ? typed(r) : typed(' ' + rest);
      return { do: 'type', target, text, ask };
    }
    case 'key':
    case 'press': {
      const keys = splitKeys(rest);
      return keys.length ? { do: 'key', keys, ask } : '"key" needs at least one key';
    }
    case 'menu': {
      const path = rest.split(/\s*(?:>|→|▸)\s*/).map((x) => x.replace(/^\[(?:Menu:|Item:)?|\]$/g, '').trim()).filter(Boolean);
      // "menu Window Notes" without the ">": the first word is a menu of this app.
      const bar = path.length === 1 ? view?.raw.menus.find((m) => path[0].toLowerCase().startsWith(`${m.toLowerCase()} `)) : undefined;
      if (bar) path.splice(0, 1, bar, path[0].slice(bar.length).trim());
      return path.length ? { do: 'menu', path, ask } : '"menu" needs a path like File > Save';
    }
    case 'scroll': {
      const { target, rest: r } = takeTarget(rest, view);
      const d = r.match(/\b(up|down|left|right)\b/i)?.[1]?.toLowerCase() as Act['direction'];
      return { do: 'scroll', target, direction: d ?? 'down', ask: false };
    }
    case 'drag': {
      const a = takeTarget(rest, view);
      const b = takeTarget(a.rest.replace(/^\s*(?:to|onto|->|→)\s*/i, ''), view);
      return a.target && b.target ? { do: 'drag', target: a.target, to: b.target, ask } : '"drag" needs two elements: drag [A] to [B]';
    }
    case 'open':
      return rest.trim() ? { do: 'open', text: rest.trim().replace(/^["“]|["”]$/g, ''), ask } : '"open" needs an app, file or web address';
    case 'copy': {
      const m = rest.match(/^(.+?)\s+(?:on\s+\w+\s+)?to\s+(?:the\s+)?\[?(\w+)\]?\s*$/i);
      return m ? { do: 'copy', text: m[1].trim().replace(/^["“]|["”]$/g, ''), to: m[2].toLowerCase(), ask } : '"copy" needs what and where to: copy Logic Pro to vm';
    }
    case 'wait':
      return { do: 'wait', text: rest.trim(), ask: false };
    default:
      return { do: v as ActKind, text: unescape(rest.trim()), ask };
  }
}

export function parseReply(text: string, view: View | null): Reply {
  const out: Reply = { think: '', acts: [] };
  let typing: Act | null = null; // a "type" whose text runs over several lines
  for (const raw of text.replace(/```[a-z]*\n?/g, '').split('\n')) {
    const line = raw.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)/, '').trimEnd();
    // Some models write a plan and then the same actions again under "Actions:": the later list counts.
    if (/^\s*actions?\s*:?\s*$/i.test(line)) { if (out.acts.length && !['done', 'fail'].includes(out.acts[0].do)) { out.acts = []; typing = null; } continue; }
    const th = line.match(/^\s*think\s*:\s*(.*)$/i);
    if (th) { if (!out.acts.length) out.think = th[1].trim(); typing = null; continue; } // a second thought just goes on with the plan
    if (out.acts.length && /^\s*(?:>|result:|all \d+ done\.|done\.\s*$)/i.test(line)) break; // making up results: nothing after it counts
    const mc = line.trimStart().match(MOD_CLICK);
    if (mc) {
      const mods = mc[2].split('+').map((k) => normKey(k)).filter(Boolean);
      out.acts.push({ do: 'click', target: takeTarget(mc[3], view).target, mods, ask: !!mc[1] });
      typing = null;
      continue;
    }
    const m = line.trimStart().match(VERB);
    // After "done …" only a real action line counts, not a sentence that happens to start with a verb.
    if (m && out.acts.at(-1)?.do === 'done' && !/^!?\s*(?:(?:click|double_click|right_click|type|drag|scroll)\s+\[|open\s+\S+(?:\s+\S+){0,3}$|key\s+(?:cmd|shift|option|ctrl|return|tab|escape)|menu\s+\S.*>)/.test(line.trimStart())) { out.acts.at(-1)!.text += ' ' + line.trim(); continue; }
    if (m) {
      const a = parseLine(m[2], m[3], !!m[1], view);
      if (typeof a === 'string') { out.problem ??= a; break; } // anything after a broken line was planned on top of it
      out.acts.push(a);
      typing = a.do === 'type' ? a : null;
      if (a.do === 'fail') break;
      continue;
    }
    if (typing) { typing.text += '\n' + unescape(raw); continue; }
    if (!line.trim()) continue;
    const last = out.acts[out.acts.length - 1];
    if (!out.acts.length) out.think ||= line.trim();
    else if (last.do === 'done' || last.do === 'fail') last.text += ' ' + line.trim();
  }
  // "click [Field:Phone]" and then "type 555": one action, which also checks that the text arrived.
  out.acts = out.acts.filter((a, i) => {
    const next = out.acts[i + 1];
    if (a.do !== 'click' || a.mods?.length || next?.do !== 'type' || !/^(?:Field|Search|Combo|TextArea)\b/.test(a.target ?? '')) return true;
    if (next.target !== undefined && next.target !== a.target) return true;
    next.target = a.target;
    next.ask ||= a.ask;
    return false;
  });
  // The same line over and over is a model stuck in a groove, not a plan.
  out.acts = out.acts.filter((a, i) => i < 4 || ![1, 2, 3, 4].every((k) => formatAct(out.acts[i - k]) === formatAct(a)));
  // "done …" and then more to do: it isn't done.
  const end = out.acts.findIndex((a) => a.do === 'done');
  if (end >= 0 && out.acts.length > end + 1) out.acts.splice(end, 1);
  for (const a of out.acts) if (a.do === 'type' && a.text && a.text.includes('\n')) a.text = a.text.replace(/\n{3,}$/, '\n');
  if (!out.acts.length && !out.problem) out.problem = 'no action found';
  return out;
}

/** Does this ask the app to save what is open? */
export const isSave = (a: Act): boolean => (a.do === 'key' && a.keys?.length === 1 && /^(?:shift\+)?(?:cmd|command)\+(?:shift\+)?s$/i.test(a.keys[0])) || (a.do === 'menu' && /^save(?: as)?\b/i.test(a.path?.at(-1) ?? ''));

export function formatAct(a: Act): string {
  const pre = a.ask ? '! ' : '';
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t');
  switch (a.do) {
    case 'type': return `${pre}type ${a.target !== undefined ? `[${a.target}] ` : ''}${esc(a.text ?? '')}`;
    case 'key': return `${pre}key ${(a.keys ?? []).join(', ')}`;
    case 'menu': return `${pre}menu ${(a.path ?? []).join(' > ')}`;
    case 'scroll': return `scroll ${a.target ? `[${a.target}] ` : ''}${a.direction ?? 'down'}`;
    case 'copy': return `${pre}copy ${a.text} to ${a.to}`;
    case 'drag': return `${pre}drag [${a.target}] to [${a.to}]`;
    case 'click': case 'double_click': case 'right_click': return `${pre}${(a.mods ?? []).map((m) => `${m}+`).join('')}${a.do} [${a.target}]`;
    default: return `${pre}${a.twice ? "double_" : ""}${a.do}${a.text ? ` ${esc(a.text)}` : ''}`;
  }
}

export const formatReply = (think: string, acts: Act[]) => `think: ${think}\n${acts.map(formatAct).join('\n')}`;
