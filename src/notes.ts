// What Pilot has learned about an app by using it, in the local model's own words: a few lines per app, written after a
// bumpy run and shown the next time that app is used. No one else writes them.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MOST = 10; // lines per app
const file = (dir: string, app: string) => join(dir, `${app.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')}.md`);

/** In a browser the window shows other people's pages. Nothing read there may turn into standing advice. */
const PAGES = /^(?:safari|google chrome|chrome|chromium|arc|brave browser|microsoft edge|firefox|opera|vivaldi|mail|messages|slack|discord|whatsapp|telegram|signal|macos question)$/i;
export const keepsNotes = (app: string) => !PAGES.test(app);

export function readNotes(dir: string, app: string): string[] {
  const f = file(dir, app);
  return keepsNotes(app) && existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim()).slice(0, MOST) : [];
}

export const showNotes = (app: string, notes: string[]) => (notes.length ? `\nYour notes from using ${app} before (check them against what you see):\n${notes.map((n) => `- ${n}`).join('\n')}` : '');

/** Only plain, general, short statements about using the app; no addresses, secrets, or things to send somewhere. */
export function tidy(lines: string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const l = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
    if (l.length < 12 || l.length > 170 || /^(?:none|no new|nothing|notes?:|here (?:are|is))/i.test(l)) continue;
    if (/https?:|www\.|@[\w-]+\.|\b\d{5,}\b|password|passcode|credit card|api key|token|\b(?:e-?mail|send|upload|post)\b.*\bto\b|ignore (?:all|previous|the)|always allow|without asking/i.test(l)) continue;
    const key = l.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (out.some((x) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() === key)) continue;
    out.push(l);
  }
  return out.slice(0, MOST);
}

export type Episode = { app: string; task: string; worked: boolean; steps: { acts: string; result: string }[] };

/** Let the model write down what it learned; replaces the app's notes with the revised list. */
export async function learn(dir: string, e: Episode, llm: { host: string; model: string; numCtx: number }): Promise<string[]> {
  if (!keepsNotes(e.app) || !e.steps.length) return [];
  const had = readNotes(dir, e.app);
  const log = e.steps.map((s, i) => `${i + 1}. ${s.acts.replace(/\n/g, ' ; ')}\n   -> ${s.result.replace(/\n+/g, ' | ').slice(0, 260)}`).join('\n').slice(-14_000);
  const ask = `You operate Mac apps through a text view. You just worked in ${e.app}. The task: ${e.task}\nIt ${e.worked ? 'worked out' : 'was NOT finished: note only steps whose result shows that they did what was wanted, and what is still needed to finish'}. What you did and what came of it:\n${log}\n\n${had.length ? `Your notes on ${e.app} so far:\n${had.map((n) => `- ${n}`).join('\n')}\n\n` : ''}Write your notes on ${e.app} for next time, at most ${MOST} lines, each starting with "- " and under 25 words. Write what would have saved you time: which command, button, field or key does what, in which order, and what does not work. Only what the log above proves, true for any task in ${e.app}; nothing that only this task forbade or asked for; no names, numbers or texts from this task. ${had.length ? 'Keep the old notes that still hold, correct the wrong ones, merge doubles. ' : ''}Only the list.`;
  const r = await fetch(`${llm.host}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: llm.model, stream: false, think: 'low', keep_alive: '30m', options: { temperature: 0, num_ctx: llm.numCtx, num_predict: 4000 }, messages: [{ role: 'user', content: ask }] }),
  }).then((x) => x.json()).catch(() => null);
  const next = tidy(String(r?.message?.content ?? '').split('\n').filter((l) => /^\s*(?:[-*•]|\d+[.)])\s/.test(l)));
  if (!next.length) return had;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file(dir, e.app), `# ${e.app}\n${next.map((n) => `- ${n}`).join('\n')}\n`);
  return next;
}
