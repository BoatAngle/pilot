// Knowing when quick answers aren't enough. Pilot normally replies at once; when it runs into trouble the same local
// model gets time to think for one reply, and then goes on quickly. Nothing here knows any particular app.
import { formatAct } from './protocol.ts';
import type { Act } from './protocol.ts';

/** Added to a message when the model is given time to think. Removed from training data, so that the quick model learns
 *  to find the same way on its own. */
export const RETHINK = `

You are not getting anywhere quickly, so take your time for this one reply. What did you expect, what happened instead, and what is left of the task? Then pick a way you have not tried. Easy to miss: "menu File" lists what a menu holds; right_click shows what can be done with a thing; buttons and menus inside the window; more below (scroll); look shows a picture. Reply as always.`;

/** Added before a long or bumpy job is called finished. */
export const CHECK = 'Before this counts as finished: go through every part of the task and name what in the window, or in an earlier result, shows that it is done. If a part is missing or you cannot see it, do it or look now. If everything is there, reply done again.';

/** A job with several parts: worth a plan before the first click. */
export const bigJob = (task: string): boolean => {
  const t = task.replace(/["“][^"”]*["”]/g, '""'), parts = t.split(/(?<=[.;!?])\s+|\n+|,?\s+then\s+/i).filter((x) => /\p{L}{2}/u.test(x));
  return parts.length >= 3 || (parts.length >= 2 && task.length > 170);
};

const PLAN = `Before you start: write a plan for this job, for yourself to follow. At most 9 lines, each "- " and one step in the order you will do it, with how you will see that it worked. Cover every requirement in the task, also lengths, names, places and what must not happen. Do things that everything else depends on first, and leave saving, sending and copying to the end. Only the list.`;

/** The thinking model's plan, as text to put before the task; '' if it has none. */
export async function plan(message: string, system: string, llm: { host: string; model: string; numCtx: number }, signal?: AbortSignal): Promise<string> {
  const r = await fetch(`${llm.host}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ model: llm.model, stream: false, think: 'low', keep_alive: '30m', options: { temperature: 0, num_ctx: llm.numCtx, num_predict: 3000 }, messages: [{ role: 'system', content: system }, { role: 'user', content: `${message}\n\n${PLAN}` }] }),
  }).then((x) => x.json()).catch(() => null);
  const lines = String(r?.message?.content ?? '').split('\n').filter((l) => /^\s*(?:[-*•]|\d+[.)])\s/.test(l)).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/\*\*|`/g, '').trim().slice(0, 220)).slice(0, 9);
  return lines.length >= 2 ? `\n\nYour plan:\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}` : '';
}

export type Thinking = false | 'low' | 'high';

export class Trouble {
  private setbacks = 0; // in a row
  private recent: string[] = [];
  private thought = 0; // replies given time so far
  private since = 99; // replies since the last of them
  total = 0; // setbacks in the whole run
  private most: number;
  private lead = 0; // replies the thinker still keeps the wheel for

  constructor(maxSteps: number) { this.most = Math.max(2, Math.ceil(maxSteps / 5)); }

  /** What came of a reply. */
  saw(acts: Act[], r: { failed: boolean; unchanged: boolean }) {
    let said = acts.map((a) => formatAct({ ...a, ask: false })).join('\n');
    if (acts.length >= 3) said = said.replace(/\d+/g, '#'); // the same long routine with the next number is the same routine
    this.since++;
    // The same thing for the third time is going round in circles, whatever the window says. (Scrolling on is not.)
    // (Scrolling on is not going round; scrolling back and forth is.)
    const ways = new Set([...this.recent.slice(-4), said].filter((x) => x.startsWith('scroll')));
    const circles = !(acts.every((a) => a.do === 'scroll' || a.do === 'wait') && ways.size < 2) && this.recent.filter((x) => x === said).length >= 2;
    this.recent.push(said);
    if (this.recent.length > 8) this.recent.shift();
    if (r.failed || r.unchanged || circles) { this.setbacks += circles ? 2 : 1; this.total++; } else this.setbacks = 0;
  }

  /** Is it time to think? A single slip usually mends itself with one more quick try. */
  thinkNow(): Thinking {
    if (this.lead > 0) { this.lead--; this.since = 0; return 'low'; }
    if (this.setbacks < 2 || this.thought >= this.most || this.since < 2) return false;
    return this.think();
  }

  /** The model wants to give up: never before it has had time to think about the trouble it is in. */
  beforeGivingUp(): Thinking { return this.since >= 2 && this.thought < this.most ? this.think() : false; }

  private think(): Thinking {
    this.thought++;
    const hard = this.setbacks >= 4 || this.since < 5; // the last thought didn't get it out of trouble
    // Handing back at once only leads into the same loop again: the thinker goes on for a few replies itself.
    if (hard) this.lead = 4;
    this.setbacks = 0;
    this.since = 0;
    return hard ? 'high' : 'low';
  }

  get thoughts() { return this.thought; }
}
