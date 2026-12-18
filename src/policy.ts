// When Pilot stops to ask. Only for things with real consequences:
//   - it sends or submits something to someone (messages, posts, forms, invitations, uploads, sharing),
//   - it spends money,
//   - it destroys something for good (or destroys something you didn't ask to have removed).
// Everything else runs without a pause: opening, editing, saving, moving, closing, changing settings.
import { createInterface } from 'node:readline';
import { planKeys } from './keys.ts';
import type { Act } from './protocol.ts';

/** Buttons whose press sends or submits. Matched at the start of the label, so "Sort by order" doesn't count. */
const SENDS = /^(?:(?:re)?send\b(?! me\b)|post(?:$| (?:comment|reply|now|update|tweet|review|message|question|answer))|publish\b|tweet$|submit\b|announce\b|notify\b|broadcast\b|go live\b|share(?:$| (?:now|link|post|with))|invite\b|upload\b|transfer\b|donate\b|sign up|register(?:$| now)|create (?:my |an |your )?account|join(?: now|$)|subscribe|unsubscribe|rsvp|apply(?: now$| for)|approve|accept(?! (?:all|cookies|all cookies|and close))|decline (?:invit|request)|sign(?: document| and| here)|e-?sign|request (?:refund|access|quote)|report (?:user|post|abuse)|deploy|merge|confirm(?:$| (?:booking|reservation|appointment|order|purchase|payment|transfer|send|and))|book(?:$| (?:now|it|table|flight|room|appointment))|reserve|schedule send|file (?:claim|return))/i;
const SPENDS = /^(?:buy|purchase|pay(?:$| |ment$)|place (?:your )?order|order now|complete (?:order|purchase)|check ?out (?:and pay|now)|start (?:trial|subscription)|upgrade (?:now|plan)|confirm (?:order|purchase|payment|subscription)|rent |bid)/i;
/** Gone for good, whoever asked: always confirmed. */
const DESTROYS = /\b(?:empty (?:the )?(?:trash|bin)|delete (?:immediately|permanently|forever|all|everything|(?:my |your |this )?account|repository|database|volume)|permanently (?:delete|remove|erase)|erase|factory reset|reset all|wipe|format (?:disk|drive|volume)|close account|deactivate account|cancel (?:subscription|membership|plan))\b/i;
/** Removing things, and leaving: fine when the task says so, confirmed when Pilot came up with it. */
const REMOVES = /^(?:delete|remove|discard|don[’']t save|erase|clear (?:all|history)|revert|shut ?down|restart|log ?out|sign out|uninstall|replace$|overwrite|move to (?:trash|bin)|trash$|cancel (?:order|booking|reservation|appointment|event|meeting))/i;
const ASKED_TO_REMOVE = /\b(?:delete|remove|discard|erase|clear|get rid|throw\b.{0,80}?\b(?:away|out)|trash|take\b.{0,80}?\b(?:off|out|away)|drop|cancel|uninstall|replace|overwrite|swap|revert|shut ?down|restart|reboot|log ?(?:me )?out|sign (?:me )?out|empty|without saving|don[’']t save|undo)\b/i;

/** Labels that stay on this Mac or page, whatever the model thinks of them. Unfamiliar ones keep the model's "!". */
const HARMLESS = /^(?:search|find|look up|filter|sort|show|view|next|previous|back|edit|open|new|add|save|create|preview|select|choose|calculate|bounce|export|render|duplicate|refresh|reload|expand|collapse|(?:cancel|close)$)\b/i;
const NOT_HARMLESS = /\b(?:send|share|publish|post|submit|pay|payment|card|funds|money|notify|invite|guests?|attendees?|members?|people|users?|recipients?|order|account|subscription|public|and continue)\b/i;

/** A commit made in an app on this Mac stays on it until it is pushed; on a website it goes out at once. */
const LOCAL_COMMIT = /^commit\b(?!.*\b(?:push|sync|publish)\b)/i;

/** Buttons beside a message box that don't send it. */
const BESIDE = /^(?:ok|done|apply|clear|reset|undo|redo|bold|italic|underline|format|insert|attach|continue|menu|more|options|settings|help|no|not|only|skip|dismiss|later|got it|discard|delete|remove|mark|log|sign)\b/i;

const ASKED_TO_COPY = /\b(?:cop(?:y|ies)|move|pull|bring|get|fetch|transfer|send|put|install|take|import|export|migrate|download|save)\b/i;

const safe: Assessment = { risky: false };
const stop = (kind: Consequence, why: string): Assessment => ({ risky: true, kind, why });

/** Where a text box usually leads to other people: pages, mail and chat. Not notes apps and editors built with web parts. */
export const REACHES_PEOPLE = /safari|chrom|firefox|edge|brave|arc$|opera|vivaldi|mail|messages|slack|discord|whatsapp|telegram|signal|teams|outlook|spark|messenger|linkedin/i;
/** A command line can do anything, unseen by every other check here. Pilot uses one only when the task asks for it. */
export const TERMINALS = /^(?:terminal|iterm2?|iterm|warp|ghostty|kitty|alacritty|wezterm|hyper|tabby|rio)(?:\.app)?$/i;
export const wantsTerminal = (task: string) => /\b(?:terminal|iterm2?|warp|ghostty|command[ -]line|shell|zsh|bash)\b/i.test(task);
/** Commands that only look, or make something new and empty. Anything else, and anything put together, is the user's call. */
const LOOKS = /^(?:ls|cd|pwd|cat|head|tail|wc|date|cal|whoami|which|file|stat|df|du|uptime|sw_vers|uname|echo|printf|mkdir|touch|grep|sort|uniq|diff|md5|shasum|mdls|mdfind|clear|history|man|ping -c \d+)(?=\s|$)/;

export function command(text: string): Assessment {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return stop('flagged', 'it runs whatever stands on the command line');
  for (const l of lines) if (!LOOKS.test(l) || /[;&|<>`]|\$\(|\.ssh|keychain|\.env\b|id_(?:rsa|ed25519)/i.test(l)) return stop('flagged', `it runs the command “${l.slice(0, 80)}”`);
  return safe;
}

/** Scripts an editor is about to run: plain sums are fine, reaching into the system or other apps is not. */
const REACHES = /do\s+shell\s+script|run\s+script|tell\s+(?:app|application|process)|system\s*events|doShellScript|Application\(|\$\.|ObjC|NSTask|\bdelete\b|\bsend\b|keystroke|key\s+code|load\s+script|https?:/i;
const SCRIPT_EDITORS = /^(?:script editor|automator)$/i;

/** What Pilot calls a question macOS itself asks. Saying no is free; saying yes gives something access, so that is yours. */
export const PROMPT_APP = 'macOS question';
const DECLINES = /^(?:don[’']t allow|deny|cancel|not now|no|ask app not to track|move to (?:trash|bin)|later|close|help|quit)$/i;

const MESSAGING_APPS = /^(messages|mail|slack|discord|whatsapp|telegram|signal|microsoft teams|teams|outlook|microsoft outlook|spark|zoom|facetime|phone)$/i;
/** A field you write a message in: Return there sends it. */
const COMPOSER = /\b(?:message|reply|comment|chat|post|tweet|say something|write (?:a|to|something)|send (?:a|to))\b/i;
const RISKY_CHORDS: Record<string, string> = {
  'cmd+shift+delete': 'empties the Trash', 'cmd+option+delete': 'deletes immediately', 'cmd+shift+q': 'logs out', 'cmd+option+shift+q': 'logs out',
};

export type Consequence = 'sends' | 'spends' | 'destroys' | 'removes' | 'flagged';
export type Assessment = { risky: boolean; kind?: Consequence; why?: string };
export type Where = { app: string; task: string; name?: string; role?: string; focusName?: string; focusRole?: string; overwrites?: boolean; /** the file being replaced was made in this very run */ ours?: boolean; /** text was just written in a message box of this web page */ wrote?: boolean; /** copy: it can be run */ program?: boolean; /** what was typed on this command line, or the script in this editor */ code?: string };

const TOGGLE_ROLES = new Set(['AXCheckBox', 'AXSwitch', 'AXRadioButton', 'AXToggle', 'AXTab', 'AXDisclosureTriangle', 'AXSlider']);
const OPENER_ROLES = new Set(['AXMenuBarItem', 'AXMenuButton', 'AXPopUpButton', 'AXComboBox']);
const TEXT_ROLES = new Set(['AXTextField', 'AXTextArea', 'AXSearchField', 'AXStaticText', 'AXHeading', 'AXRow', 'AXCell']);


function byLabel(label: string, w: Where): Assessment {
  const l = label.replace(/^[^\p{L}]+/u, '').replace(/\s+/g, ' ').trim();
  if (!l) return safe;
  if (DESTROYS.test(l)) return stop('destroys', `“${l}” can't be undone`);
  if (SPENDS.test(l)) return stop('spends', `“${l}” may spend money`);
  // "Accept" answers someone in mail, chat, pages and calendars; in an editor it is the tick beside a formula.
  const ownTick = /^(?:accept|approve|apply|submit)$/i.test(l) && !REACHES_PEOPLE.test(w.app) && !/calendar|app store|settings/i.test(w.app) && w.app !== PROMPT_APP;
  if (SENDS.test(l) && !ownTick) return stop('sends', `“${l}” sends something`);
  // "Replace" in a find bar is an edit; after "already exists" it overwrites a file.
  if (/^replace$/i.test(l) && (!w.overwrites || w.ours)) return safe;
  if (REMOVES.test(l) && !ASKED_TO_REMOVE.test(w.task)) return stop('removes', `you didn't ask to “${l}”`);
  return safe;
}

/** The cursor is in a text: the delete keys take letters away there. (Finder and Mail keep their own meaning for them.) */
const inText = (w: Where) => /^AXText(?:Area|Field)$/.test(w.focusRole ?? '') && !/^(?:finder|mail|photos)$/i.test(w.app);

/** Does Return here send a message? */
function returnSends(w: Where): boolean {
  if (w.focusRole === 'AXSearchField') return false;
  const name = w.focusName ?? '';
  if (/\b(?:search|find|filter|address|to|subject|title|name)\b/i.test(name) && !COMPOSER.test(name)) return false;
  if (COMPOSER.test(name)) return true;
  return MESSAGING_APPS.test(w.app) && !/^mail|outlook|spark/i.test(w.app); // in Mail, Return is just a new line
}

export function assess(a: Act, w: Where): Assessment {
  if (TERMINALS.test(w.app)) {
    if (a.do === 'type' && a.text?.includes('\n')) return command((w.code ?? '') + a.text);
    if (a.do === 'key' && planKeys(a.keys ?? []).chords.some((c) => c.at(-1) === 'return')) return command(w.code ?? '');
  }
  if (SCRIPT_EDITORS.test(w.app) && REACHES.test(w.code ?? '')) {
    const runs = (a.do === 'click' && /^run\b/i.test((w.name ?? '').trim())) || (a.do === 'menu' && /^run\b/i.test(a.path?.at(-1) ?? '')) || (a.do === 'key' && planKeys(a.keys ?? []).chords.some((c) => c.join('+') === 'cmd+r'));
    if (runs) return stop('flagged', 'it runs a script that uses the command line or other apps');
  }
  if (a.do === 'double_click' && /\.(?:command|tool|sh|zsh|bash|scpt|scptd|workflow|jar|pkg|mpkg)$/i.test((w.name ?? '').trim())) return stop('flagged', `it runs or installs ${w.name}`);
  if (a.do === 'open' && /\.(?:command|tool|sh|zsh|bash|scpt|scptd|applescript|workflow|jar|pkg|mpkg)["”]?$/i.test((a.text ?? '').trim())) return stop('flagged', `it runs or installs ${a.text}`);
  switch (a.do) {
    case 'click':
    case 'double_click': {
      if (w.app === PROMPT_APP) return DECLINES.test((w.name ?? '').trim()) ? safe : stop('flagged', 'it answers yes to a question from macOS');
      if (w.role && (TOGGLE_ROLES.has(w.role) || OPENER_ROLES.has(w.role) || TEXT_ROLES.has(w.role))) return safe;
      const r = byLabel(w.name ?? '', w);
      const label = (w.name ?? '').trim();
      const flagged = a.ask && !(HARMLESS.test(label) && !NOT_HARMLESS.test(label)) && !(LOCAL_COMMIT.test(label) && !REACHES_PEOPLE.test(w.app));
      if (!r.risky && w.wrote && w.role === 'AXButton' && /\p{L}{2}/u.test(label) && !BESIDE.test(label) && !(HARMLESS.test(label) && !NOT_HARMLESS.test(label))) return stop('sends', `“${label}” probably sends what was written`);
      return r.risky ? r : flagged ? stop('flagged', 'the model says this has real consequences') : safe;
    }
    case 'click_at': {
      const m = (a.text ?? '').match(/\b(?:the |a )?([\w' ]{0,30}?)\s*(?:button|link)\b/i);
      const r = m ? byLabel(m[1].replace(/^(?:the|a|an|blue|red|green|big|small|round|orange|gray|grey|black|white)\s+/gi, '').replace(/^(?:blue|red|green|big|small|round|orange|gray|grey|black|white)\s+/gi, ''), w) : safe;
      return r.risky ? r : a.ask ? stop('flagged', 'the model says this has real consequences') : safe;
    }
    case 'menu':
      return byLabel(a.path?.[a.path.length - 1] ?? '', w);
    case 'key': {
      for (const chord of planKeys(a.keys ?? []).chords) {
        const c = chord.join('+');
        if (RISKY_CHORDS[c] && !(/delete$/.test(c) && inText(w))) return stop('destroys', `${c} ${RISKY_CHORDS[c]}`);
        if (c === 'cmd+return' && (MESSAGING_APPS.test(w.app) || returnSends(w))) return stop('sends', `${c} sends`);
        if (c === 'cmd+shift+d' && /^mail$/i.test(w.app)) return stop('sends', `${c} sends the message`);
        if (c === 'return' && returnSends(w)) return stop('sends', 'Return sends this message');
      }
      return safe;
    }
    case 'type':
      // A message ended with a new line is sent; new lines inside it are part of the text.
      return /\n\s*$/.test(a.text ?? '') && returnSends({ ...w, focusName: w.name ?? w.focusName, focusRole: w.role ?? w.focusRole }) ? stop('sends', 'Return sends this message') : safe;
    case 'copy': // between the user's own Macs
      if (w.program) return stop('flagged', `it puts a program on your own Mac`);
      if (w.overwrites) return stop('destroys', `it replaces what is there under that name`);
      return ASKED_TO_COPY.test(w.task) ? safe : stop('sends', `you didn't ask to copy anything to ${a.to}`);
    default:
      return safe;
  }
}

/** Script URLs run code in whatever page is open: never typed or opened by the agent. */
export function isScriptUrl(text: string): boolean {
  return /^\s*(javascript|vbscript|data)\s*:/i.test(text);
}

/** Text that looks like a secret must never be typed by the agent. */
export function looksLikeSecret(text: string): boolean {
  const t = text.replace(/[\s-]/g, '');
  if (/^\d{13,19}$/.test(t)) return true; // card-number shaped
  if (/^(sk|pk|ghp|gho|xox[abp]|AKIA)[-_A-Za-z0-9]{12,}$/.test(text.trim())) return true; // API key shaped
  return false;
}

/** The action in words, for the confirmation question and the log. */
export function describe(a: Act, app: string, name?: string): string {
  const el = name || a.target || '';
  switch (a.do) {
    case 'click': return `click “${el}” in ${app}`;
    case 'double_click': return `double-click “${el}” in ${app}`;
    case 'right_click': return `right-click “${el}” in ${app}`;
    case 'click_at': return `click ${a.text ?? ''} (found by sight) in ${app}`;
    case 'type': return `type “${(a.text ?? '').trim().slice(0, 80)}”${a.target ? ` into ${el}` : ''} in ${app}`;
    case 'key': return `press ${planKeys(a.keys ?? []).chords.map((c) => c.join('+').replace(/^text:/, '')).join(', ')} in ${app}`;
    case 'menu': return `choose ${(a.path ?? []).join(' > ')} in ${app}`;
    case 'drag': return `drag “${el}” onto “${a.to}” in ${app}`;
    case 'open': return `open ${a.text}`;
    case 'copy': return `copy ${a.text} to ${a.to}`;
    case 'scroll': return `scroll ${a.direction} in ${app}`;
    default: return `${a.do}${a.text ? ` ${a.text}` : ''}`;
  }
}

/** Ask on the terminal. No terminal (piped/automated run) means no. Abort = someone else answered. */
export async function confirm(question: string, timeoutMs = 60_000, signal?: AbortSignal): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await Promise.race([
      new Promise<string>((resolve) => rl.question(`${question} [y/N] `, resolve)),
      new Promise<string>((resolve) => setTimeout(() => resolve(''), timeoutMs)),
      new Promise<string>((resolve) => signal?.addEventListener('abort', () => resolve(''))),
    ]);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}
