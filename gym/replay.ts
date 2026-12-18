// Turns a verified run into a tighter demonstration: the same actions, done again for real in as few replies as
// possible. Each reply carries every action whose target is visible at that moment, so the model learns to do
// several things at once without guessing at things it can't see yet. The replay is checked like any other run.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StepResult } from '../src/agent.ts';
import { formatAct, formatReply } from '../src/protocol.ts';
import type { Act } from '../src/protocol.ts';
import type { View } from '../src/view.ts';

type Item = { act: Act; step: number; think: string };
export type Script = { items: Item[]; final: string; finalThink: string; replies: number };

/** The actions that mattered in a finished run, from its trace. */
export function scriptOf(runDir: string): Script | null {
  const steps = readFileSync(join(runDir, 'trace.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const items: Item[] = [];
  let final = '', finalThink = '', replies = 0;
  for (const s of steps) {
    if (s.acts) replies++;
    if (s.acts?.[0]?.do === 'done') { final = s.acts[0].text ?? ''; continue; }
    if (!s.acts || s.did === undefined) continue;
    const acts = (s.acts as Act[]).slice(0, s.did);
    // A reply that changed nothing taught nothing (except menu listings and the like, which a replay doesn't need).
    if (s.changes === 0) continue;
    if (acts.some((a) => a.do === 'click_at')) return null; // needs eyes: keep the original
    // Looking changed nothing: whether it also works without is what the replay finds out. If so, it can be learned from.
    for (const a of acts) if (a.do !== 'wait' && a.do !== 'look') items.push({ act: { ...a }, step: s.step, think: s.think ?? '' });
  }
  return items.length && final ? { items, final, finalThink, replies } : null;
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}.@]+/gu) ?? [];

/** Feeds a script back through Pilot's loop. `think` writes the one-line thought for a merged reply. */
export function replayPolicy(sc: Script, task: string, think: (task: string, acts: string[], done: string) => Promise<string>) {
  const left = [...sc.items];
  const state = { broke: false };
  const seen = new Set(words(task));
  const policy = async (view: View, _step: number, last: StepResult | null): Promise<string> => {
    for (const w of words(view.render())) seen.add(w);
    if (last) for (const w of words(last.text)) seen.add(w);
    if (last && !last.ok) { state.broke = true; return 'fail the replay went differently'; }
    if (!left.length) return formatReply(sc.finalThink || 'the result shows it worked', [{ do: 'done', text: sc.final, ask: false }]);
    const now: Item[] = [];
    let moved = false; // the window may have changed under later actions
    while (left.length) {
      const { act, step } = left[0];
      if (act.target !== undefined && !view.resolve(act.target)) break;
      if (act.to !== undefined && !view.resolve(act.to)) break;
      if (moved && act.target !== undefined && now[0].step !== step) break; // a name that might mean something else by then
      // Text the run could only know after seeing a later result must wait for that result here too.
      if (act.do === 'type' && now.length && now[0].step !== step && words(act.text ?? '').some((w) => w.length > 1 && !seen.has(w))) break;
      now.push(left.shift()!);
      if (act.do === 'open') { if (left[0]?.step !== step) break; moved = true; }
      if (act.do === 'key' || act.do === 'menu' || act.do === 'double_click' || act.do === 'drag') moved = true;
      if (act.do === 'click' && !/^(Checkbox|Switch|Radio|Row|Field|TextArea|Search):/.test(act.target ?? '')) moved = true;
    }
    if (!now.length) { state.broke = true; return 'fail the replay went differently'; }
    const acts = now.map((x) => x.act);
    const merged = new Set(now.map((x) => x.step)).size > 1;
    const t = merged ? await think(task, acts.map(formatAct), '') : now[0].think;
    return formatReply(t, acts);
  };
  return { policy, state };
}
