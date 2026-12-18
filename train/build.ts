// Verified practice runs -> training conversations, in the exact format Pilot uses.
//   node train/build.ts --out train/data/r1 gym/r1-collect.jsonl [more.jsonl ...]   (newest first)
// Per task it keeps the tight replay if that passed, else the shortest passing attempt. Every reply is rewritten
// in the canonical format (short thought, one action per line, "! " exactly where the user is asked). Replies that
// failed or changed nothing stay in the conversation but are not learned from. Expert hints are removed.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { SYSTEM } from '../src/agent.ts';
import { formatReply, parseReply } from '../src/protocol.ts';
import type { Act } from '../src/protocol.ts';
import { HINT } from '../gym/types.ts';
import { CHECK, RETHINK } from '../src/stuck.ts';

const { values: o, positionals: files } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, 'per-family': { type: 'string', default: '36' }, val: { type: 'string', default: '0.08' } } });
type Rec = { family: string; held: boolean; variant: string; prompt: string; runDir: string; status: string; replies: number; actions: number; verified: boolean; asked: string[]; demoOf?: string; hinted?: boolean; file: string };
type Msg = { role: string; content: string; images?: string[]; train?: boolean };

function shortThought(t: string): string {
  let s = t.replace(/\*\*/g, '').replace(/^(?:now,? |next,? |then,? |okay,? |first,? )?(?:i(?:'ll| will| need to| should| can| have to)|let me|let's)\s+/i, '').split(/(?<=[.!;:])\s|\n| — /)[0].replace(/[.;:]$/, '').trim();
  const w = s.split(/\s+/);
  if (w.length > 14) s = w.slice(0, 14).join(' ').replace(/[,;]?\s+(?:and|the|a|to|of|in|on|with|for|then)$/i, '');
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

/** What in a result shows that it worked, in a few words. A stock "it worked" teaches claiming, not checking. */
function evidence(result: string): string {
  const lines = result.split('\n').filter((l) => /^[+~] /.test(l)).map((l) => l.slice(2).trim());
  const short = (s: string) => (s.length > 44 ? `${s.slice(0, 42).trimEnd()}…` : s);
  const says = [...lines.map((l) => l.match(/^"([^"]{3,})"$/)?.[1]), ...lines.map((l) => l.match(/^# (.{3,})$/)?.[1])].filter((x): x is string => !!x);
  const status = says.find((s) => /\b(?:saved|sent|added|done|thank|created|moved|deleted|updated|placed|booked|applied|archived|shipped)\b/i.test(s)) ?? says[0];
  if (status) return `it now says "${short(status)}"`;
  for (const l of lines) {
    const v = l.match(/^\[(?:\w+:)?([^\]]+)\](?: = "([^"]*)"| \((on|off)\))/);
    if (v) return `${short(v[1])} is now ${v[3] ?? `"${short(v[2])}"`}`;
  }
  const there = lines.map((l) => l.match(/^\[Row:([^\]]+)\]/)?.[1]).find(Boolean);
  if (there) return `${short(there)} is there now`;
  const ran = result.match(/menu command "([^"]+)"(?![\s\S]*menu command)/)?.[1];
  return ran ? `the command "${short(ran)}" ran` : 'every step went through';
}
const STOCK = /^(?:the )?(?:results? shows? it worked|view shows it worked|task (?:is |was )?(?:now )?(?:complete|done|finished)|(?:it is |it's |all )?done$)/i;
const SETBACK = /^(?:error|Did the first)|^The view is unchanged/m;

const drops: Record<string, number> = {};
const drop = (why: string) => { drops[why] = (drops[why] ?? 0) + 1; return null; };

function clean(rec: Rec): { messages: Msg[]; targets: number } | null {
  const p = join(rec.file.replace(/\.jsonl$/, '-runs'), basename(rec.runDir), 'conversation.json');
  if (!existsSync(p)) return drop('no conversation');
  const convs = JSON.parse(readFileSync(p, 'utf8')).conversations as Msg[][];
  if (convs.length !== 1) return drop('conversation was restarted');
  const msgs = [...convs[0]];
  // "Look it over before it counts as finished": if it was finished, that exchange taught nothing; if not, the early
  // "done" is what not to learn.
  for (let i = msgs.length - 1; i > 1; i--) {
    if (msgs[i].role !== 'user' || !msgs[i].content.startsWith(CHECK)) continue;
    const again = parseReply(msgs[i + 1]?.content ?? '', null).acts[0]?.do === 'done';
    if (again) msgs.splice(i, 2); else msgs[i - 1] = { ...msgs[i - 1], train: false };
  }
  if (msgs.some((m) => m.images?.length)) return drop('used a picture');
  if (msgs.some((m) => m.role === 'assistant' && /\b(?:hint|expert)\b/i.test(m.content))) return drop('mentions the hint');
  const asked = rec.asked ?? [];
  let targets = 0;
  const out = msgs.map((m, i): Msg => {
    if (m.role === 'system') return { role: 'system', content: SYSTEM };
    if (m.role === 'user') {
      const text = m.content.replace(RETHINK, ''), h = text.indexOf(HINT);
      return { role: 'user', content: h >= 0 ? text.slice(0, h) : text };
    }
    const r = parseReply(m.content, null);
    if (m.train === false) return { role: 'assistant', content: m.content.slice(0, 300), train: false };
    if (!r.acts.length) return { role: 'assistant', content: m.content.slice(0, 300), train: false };
    // A click into a field right before typing into it does nothing extra.
    const acts: Act[] = r.acts.filter((a, k) => !(a.do === 'click' && r.acts[k + 1]?.do === 'type' && r.acts[k + 1].target === a.target));
    for (const a of acts) {
      const name = (a.target ?? '').replace(/^[A-Za-z]+:/, '').replace(/#\d+$/, '');
      a.ask = a.do === 'click' ? !!name && asked.some((q) => q.startsWith(`click “${name}”`)) : a.do === 'key' ? asked.some((q) => q.startsWith('press')) && (a.keys ?? []).includes('return')
        : a.do === 'type' ? /\n$/.test(a.text ?? '') && asked.some((q) => q.startsWith('type')) : a.do === 'menu' ? asked.some((q) => q.includes((a.path ?? []).join(' > '))) : false;
      if (a.do === 'done') a.text = (a.text ?? '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
    }
    const next = msgs[i + 1]?.content ?? '';
    const last = acts[0].do === 'done';
    const own = shortThought(r.think), think = last && (!own || STOCK.test(own)) ? evidence(msgs[i - 1]?.content ?? '') : own;
    if (last && !acts[0].text && r.think && r.think.length > 8) { const t = shortThought(r.think); acts[0].text = `${t[0].toUpperCase()}${t.slice(1)}.`; }
    const bad = !think || (last && !acts[0].text) || /^(?:error|Did the first|I couldn't read|Nothing has been done)/.test(next) || /^Done\.\nThe view is unchanged\./.test(next) || acts[0].do === 'fail';
    if (!bad) targets++;
    return { role: 'assistant', content: formatReply(think || 'go on', acts), ...(bad ? { train: false } : {}) };
  });
  return targets ? { messages: out, targets } : drop('nothing to learn');
}

const recs: Rec[] = files.flatMap((file) => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => ({ ...JSON.parse(l), file })));
const byVariant = new Map<string, Rec[]>();
for (const r of recs) if (r.verified && !r.held && r.status === 'done') { const k = `${r.file}|${r.variant}`; byVariant.set(k, [...(byVariant.get(k) ?? []), r]); }
/** Typical number of replies per kind: runs that took far more wandered, and wandering isn't worth teaching. */
const typical = new Map<string, number>();
for (const r of [...byVariant.values()].flat()) typical.set(r.family, 0);
for (const f of typical.keys()) { const xs = [...byVariant.values()].flat().filter((r) => r.family === f).map((r) => r.replies).sort((a, b) => a - b); typical.set(f, xs[Math.floor(xs.length / 2)]); }
const per: Record<string, { messages: Msg[]; family: string; prompt: string; replies: number; demo: boolean }[]> = {};
const recovered: Record<string, number> = {};
for (const rs of byVariant.values()) {
  const pick = [...rs].sort((a, b) => a.replies - b.replies || Number(!!b.demoOf) - Number(!!a.demoOf) || a.actions - b.actions)[0];
  if (pick.replies > Math.max(4, 1.6 * typical.get(pick.family)!)) { drop('wandered'); continue; }
  const list = (per[pick.family] ??= []);
  if (list.length >= Number(o['per-family'])) continue;
  // Besides the tight run, one that hit a setback and got past it: how to notice and go on.
  if ((recovered[pick.family] ?? 0) < 8) {
    const other = rs.filter((r) => r !== pick && !r.demoOf && r.replies <= 2 * Math.max(3, typical.get(pick.family)!)).map(clean)
      .find((c) => c && c.messages.some((m, i) => i > 1 && m.role === 'user' && SETBACK.test(m.content) && c.messages[i + 1]?.train !== false));
    if (other) { recovered[pick.family] = (recovered[pick.family] ?? 0) + 1; list.push({ messages: other.messages, family: pick.family, prompt: pick.prompt, replies: pick.replies, demo: false }); }
  }
  const c = clean(pick);
  if (c) list.push({ messages: c.messages, family: pick.family, prompt: pick.prompt, replies: pick.replies, demo: !!pick.demoOf });
}
// About one task in twelve goes to validation, spread across the kinds.
const train: any[] = [], val: any[] = [];
const every = Math.round(1 / Number(o.val));
let at = 0;
for (const list of Object.values(per)) for (const c of list) (++at % every === 0 ? val : train).push(c);
let s = 12345;
const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
for (let i = train.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [train[i], train[j]] = [train[j], train[i]]; }
mkdirSync(o.out!, { recursive: true });
writeFileSync(join(o.out!, 'train.jsonl'), train.map((x) => JSON.stringify(x)).join('\n') + '\n');
writeFileSync(join(o.out!, 'val.jsonl'), val.map((x) => JSON.stringify(x)).join('\n') + '\n');
const n = (xs: any[]) => xs.reduce((a, x) => a + x.messages.filter((m: Msg) => m.role === 'assistant' && m.train !== false).length, 0);
console.log(`${train.length} conversations to train on (${n(train)} replies, ${train.filter((x) => x.demo).length} tight replays), ${val.length} to validate, ${Object.values(recovered).reduce((a, b) => a + b, 0)} with a setback overcome; left out: ${JSON.stringify(drops)}`);
console.log(Object.entries(per).sort().map(([k, v]) => `${k} ${v.length}`).join(', '));
