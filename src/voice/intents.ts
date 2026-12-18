// Small, deterministic interpretations of what was said. Kept out of the model on purpose:
// "stop" and "yes/no" must work instantly and never be second-guessed.

export function normalize(t: string): string {
  return t
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP_ONLY = /^(please )?(stop|stop it|stop that|stop now|cancel|cancel that|cancel it|never ?mind|abort|halt|pause|hold on|wait|that's enough|enough)( please)?$/;

/** The whole utterance is a stop command ("stop", "cancel that"). "Stop, do X instead" is a redirect, not a stop. */
export function isStop(text: string): boolean {
  return STOP_ONLY.test(normalize(text));
}

/** Answer to a yes/no question. Any hint of "no" wins; unclear answers return null (treated as no). */
export function yesNo(text: string): 'yes' | 'no' | null {
  const n = normalize(text);
  if (/\b(no|nope|nah|don't|do not|stop|cancel|wait|never ?mind|negative|hold on)\b/.test(n)) return 'no';
  if (/\b(yes|yeah|yep|yup|sure|go ahead|do it|confirm|confirmed|ok|okay|affirmative|please do|send it|correct)\b/.test(n)) return 'yes';
  return null;
}

/**
 * The app the user named, if any: "in Calculator", "open Notes", "use the calculator", "Safari app".
 * Requires a cue word so ordinary words ("go home", "make a note") don't pick apps by accident.
 */
export function findAppMention(text: string, apps: string[]): string | null {
  const n = ' ' + normalize(text) + ' ';
  let best: string | null = null;
  for (const app of apps) {
    const a = normalize(app);
    if (a.length < 3) continue;
    const esc = a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cue = new RegExp(`\\b(in|on|open|use|using|with|launch|switch to|from|go to|into)( the)? ${esc}\\b|\\b${esc} app\\b`);
    if (cue.test(n) && (!best || a.length > normalize(best).length)) best = app;
  }
  return best;
}

/** Did the mic just hear Pilot's own voice (echo cancellation miss)? */
export function isEcho(transcript: string, lastSpoken: { text: string; at: number } | null, now = Date.now()): boolean {
  if (!lastSpoken || now - lastSpoken.at > 6000) return false;
  const heard = normalize(transcript).split(' ').filter(Boolean);
  if (!heard.length) return true;
  const said = new Set(normalize(lastSpoken.text).split(' '));
  const overlap = heard.filter((w) => said.has(w)).length / heard.length;
  return overlap >= 0.8;
}

/** Turn the model's terse UI-speak into something short to say out loud. */
export function forSpeech(text: string, maxWords = 26): string {
  const cleaned = text
    .replace(/\[?\b(Button|StaticText|TextField|TextArea|MenuBarItem|MenuItem|ScrollArea|Window|Row|Cell|Link|CheckBox|PopUpButton):/g, '')
    .replace(/[\[\]"'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const words = cleaned.split(' ');
  return words.length > maxWords ? words.slice(0, maxWords).join(' ') + '…' : cleaned;
}
