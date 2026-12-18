// The loop: show what changed -> the model writes the next actions -> do them all -> read the result.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppCtl, sleep } from './app.ts';
import type { Front, LaunchOpts } from './app.ts';
import { CuaDriver } from './cua.ts';
import { cdpPortFrom } from './cdp.ts';
import { CHECK, RETHINK, Trouble, bigJob, plan } from './stuck.ts';
import type { Thinking } from './stuck.ts';
import { learn, readNotes, showNotes } from './notes.ts';
import { SOUNDS, listen } from './listen.ts';
import { HERE, size } from './machine.ts';
import type { Remote } from './machine.ts';
import { ChatSession, checkHost } from './ollama.ts';
import type { Msg, Turn } from './ollama.ts';
import { PROMPT_APP, REACHES_PEOPLE, TERMINALS, assess, confirm, describe, isScriptUrl, looksLikeSecret, wantsTerminal } from './policy.ts';
import type { Assessment } from './policy.ts';
import { formatAct, isSave, parseReply } from './protocol.ts';
import type { Act } from './protocol.ts';
import { planKeys } from './keys.ts';
import { Sensor } from './sensor.ts';
import type { OverlayStyle, Rect, SensorEvent } from './sensor.ts';
import { View, diffViews, typedSnippet, viewShows } from './view.ts';
import type { El } from './view.ts';
import { boxToFrame, imageB64, locate } from './vision.ts';

export type { LaunchOpts } from './app.ts';

export const SYSTEM = `You are Pilot. You operate this Mac for the user, quickly and directly, through a text view of one app window at a time.

In the view, things in [brackets] can be used in actions; write them exactly as shown. Everything else is text to read. After your actions you get the result and what changed (+ new, - gone, ~ changed); the rest is as before.

Every reply is exactly this, nothing else: one line starting with "think:" (at most 12 words), then the actions to do now, one per line. For example:
think: fill in the form and save
type [Field:Email] maya@example.com
type [Dropdown:Country] Chile
click [Radio:Team]
click [Button:Save]

What an action line can be:
click [X]          also double_click [X], right_click [X], and cmd+click [X] to add it to the selection
type [X] text      put text in a field (replaces what is there), choose a dropdown's option, set a slider to a number, or insert at the cursor of a text area. \\n is a new line; ending with \\n presses Return. A "Save As" field also takes a whole path, like ~/Documents/plan.txt
type text          type where the focus is, e.g. type 12*7= in Calculator
key cmd+s          press keys, in order: key down, down, return
menu File > Save   use a menu command directly; menu File lists what is in it
scroll [X] down    or just scroll down / up
drag [X] to [Y]
open Notes         switch to an app; also open a web address, a file path, or another window by its title
wait               something is still loading
look what does the chart show?     see a picture of the window; only when the view lacks what you need
listen ~/Music/song.wav           hear a sound file: how long it is, where it is loud or silent
click_at the blue play button      click something you can see in a picture but not in the view
done The total is 84.              the result shows the task is finished: the answer, or what was done
fail There is no such file.        it can't be done

Do as much as you can in one reply: every field of a form and its button, a whole calculation. Stop where you need to see the result before deciding. Use the shortest way: a shortcut or menu command instead of several clicks. Reply done only after seeing the result, on its own.
Act without asking. The one exception is the action that sends or posts something to other people, spends money, or destroys something for good: start its line with "! " and the user is asked first, e.g. ! click [Button:Send]. Searching, adding, creating and saving need no "! ".
If something didn't work, try another way; don't repeat it.`;

/** Added when Pilot can reach more than one Mac. */
const macsPrompt = (here: string, others: string[], mayUseHere: boolean) => `

You can reach more than one Mac: ${others.map((x) => `"${x}"`).join(', ')} and the user's own, "${here}". The App line says which one you are on.
open Logic Pro on ${others[0]}      go to an app on that Mac
copy Logic Pro to ${others[0]}      copy an app, file or folder from the other Mac: an app's name, a file's name, or a full path. Apps arrive in Applications, other things in the same folder as before; what is copied to ${here} arrives in Downloads. Copying is done when the result says so; no window needs to be open for it.${mayUseHere ? '' : `\nOn ${here} you can only copy: its apps and windows are not yours to use.`}`;

export type RunOpts = {
  task: string;
  app: string; // where to start; '' = the app in front
  host: string;
  model: string;
  numCtx: number;
  maxSteps: number; // replies, not actions
  pixels: boolean;
  dryRun: boolean;
  runsDir: string;
  log: (s: string) => void;
  /** Long-lived helpers owned by a voice session: reused, not stopped at the end of the run. */
  cua?: CuaDriver;
  sensorInstance?: Sensor;
  overlay?: boolean; // on-screen highlight, ghost cursor, captions, Stop and review buttons (default on)
  cursorMs?: number; // ghost-cursor glide before each action: 0 off, 90 fast (default), 220 normal, 500 slow
  teach?: boolean; // show where and what; the user does it
  launch?: LaunchOpts; // extra launch arguments / a separate instance (e.g. an isolated browser profile)
  accent?: string; // overlay colour, e.g. #FF9F0A
  /** always (default): work in the app in front. auto: in the background, unless nothing else works. */
  front?: Front;
  /** App already attached and read while the user was still talking. */
  prepared?: Prepared;
  hooks?: Hooks;
  /** Other Macs that can be worked on and copied to and from, and the one to start on (default: this one). */
  remotes?: Remote[];
  on?: string;
  /** With other Macs: may Pilot also use apps on this one? Otherwise it only copies from and to it. */
  useHere?: boolean;
  /** Practice VM: nobody uses it, so input there is not the user taking over. */
  ignoreUserInput?: boolean;
  think?: Thinking;
  /** The model that does the thinking (default: the same one). */
  thinkModel?: string;
  /** Give the model time to think when it is stuck, before it gives up, and before a bumpy job counts as done (default on). */
  rethink?: boolean;
  /** Folder of the model's own notes on apps: shown when the app is used, revised after a bumpy run (null: none). */
  notesDir?: string | null;
  /** Let the model use a command line although the task doesn't mention one. */
  allowTerminal?: boolean;
  /** Practice: revise the notes later, when the result has been checked (RunResult.learn). */
  learnLater?: boolean;
  temperature?: number;
  /** Practice demonstrations: these replies are used instead of asking a model. Same loop, same checks. */
  policy?: (view: View, step: number, result: StepResult | null) => Promise<string | { text: string; teach?: boolean }>;
};

/** What the last reply led to, for a scripted policy. */
export type StepResult = { ok: boolean; text: string; app: string };

export type AgentEvent = { kind: 'start' | 'step' | 'point' | 'gate' | 'done' | 'fail' | 'stopped'; text: string };

/** How a voice session steers a run. All optional: without them, the terminal is used. */
export type Hooks = {
  confirm?: (question: string, signal?: AbortSignal) => Promise<boolean>; // replaces the terminal y/N; abort = answered elsewhere
  hold?: () => Promise<void>; // awaited before each model call (e.g. while the user is talking)
  inbox?: () => string[]; // things the user said since the last step (redirects)
  onEvent?: (e: AgentEvent) => void; // for narration
  signal?: AbortSignal; // external stop ("stop" spoken)
};

export type Prepared = { app: string; ctl: AppCtl };

export type RunResult = {
  status: 'done' | 'fail' | 'stopped' | 'max_steps';
  steps: number; // model replies
  actions: number; // things done
  summary: string;
  runDir: string;
  stepMs: number[];
  modelFirstTokenMs: number[];
  asked: string[]; // what the user was asked to confirm
  ms: number; // from the first look at the app to the end
  openMs: number; // opening the app before that
  thoughts: number; // replies it was given time to think about
  setbacks: number;
  /** Revise the notes on the apps used, knowing whether it worked out. */
  learn?: (worked: boolean) => Promise<void>;
};

const fmt = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);

const TEACH_PROMPT = `

TEACH MODE: the user performs every action with their own mouse and keyboard while Pilot shows them where. Reply with ONE action at a time, and prefer clicking visible buttons over keyboard shortcuts so the user can see where to click.`;

/** What to tell the user to do in teach mode. */
export function teachInstruction(a: Act, name: string): string {
  switch (a.do) {
    case 'click': return `Click “${name || a.target}”`;
    case 'double_click': return `Double-click “${name || a.target}”`;
    case 'right_click': return `Right-click “${name || a.target}”`;
    case 'click_at': return `Click ${a.text ?? 'here'}`;
    case 'type': return `Type “${(a.text ?? '').trim()}”${name ? ` into ${name}` : ''}`;
    case 'key': return `Press ${planKeys(a.keys ?? []).chords.map((c) => c.join('+').replace(/^text:/, '')).join(', then ')}`;
    case 'menu': return `Choose ${(a.path ?? []).join(' > ')}`;
    case 'scroll': return `Scroll ${a.direction ?? 'down'}${name ? ` in ${name}` : ''}`;
    case 'drag': return `Drag “${name || a.target}” onto “${a.to}”`;
    case 'open': return `Open ${a.text}`;
    default: return 'Wait a moment…';
  }
}

/** The UI comes first and the task last, so the UI part can be cached before the task is known. */
export function uiMessage(app: string, view: View): string {
  return `App: ${app}\n${view.render()}`;
}

export function firstMessage(task: string, app: string, view: View, progress: string[] = [], notes = ''): string {
  const prog = progress.length ? `\n\nDone so far:\n${progress.slice(-20).join('\n')}` : '';
  return `${uiMessage(app, view)}${prog}${notes ? `\n${notes}` : ''}\n\nTask: ${task}`;
}

/**
 * Attach to the app, read its UI and warm the model's cache with it, while the user is
 * still talking. When the sentence ends, only the task's few tokens are left to process.
 */
export async function prepare(cua: CuaDriver, sensor: Sensor, app: string, llm: { host: string; model: string; numCtx: number }, _runsDir: string): Promise<Prepared> {
  const ctl = await AppCtl.open(cua, sensor, app);
  new ChatSession({ ...llm, system: SYSTEM }).prefill(uiMessage(ctl.name, ctl.view)).catch(() => {});
  return { app: ctl.name, ctl };
}

/**
 * Write the exact conversation(s) the model saw and produced, for training data. Images go to
 * files next to it (conversation.json stays small); assistant turns are byte-for-byte what the model wrote.
 */
export function saveConversation(runDir: string, meta: object, conversations: Msg[][]) {
  let n = 0;
  const convs = conversations.map((msgs) =>
    msgs.map((m) => {
      if (!m.images?.length) return m;
      const files = m.images.map((b64) => {
        const name = `img-${++n}.${b64.startsWith('/9j/') ? 'jpg' : 'png'}`;
        writeFileSync(join(runDir, name), Buffer.from(b64, 'base64'));
        return name;
      });
      return { ...m, images: files };
    }),
  );
  writeFileSync(join(runDir, 'conversation.json'), JSON.stringify({ version: 2, ...meta, conversations: convs }, null, 1));
}

/** The field of a save dialog that holds the file's name. */
const NAMES_FILE = /^(?:save|export) as/i;

/** After these the next action's target is still where it was: no need to read the window again first. */
export function staysPut(a: Act, el: El | undefined): boolean {
  // (A name typed in a save dialog counts as a change: which file gets saved, and which would be replaced, is read from there.)
  if (a.do === 'type') return !!el && !/\n$/.test(a.text ?? '') && !NAMES_FILE.test(el.name);
  return a.do === 'click' && !!el && ['AXCheckBox', 'AXSwitch', 'AXToggle', 'AXRadioButton'].includes(el.role);
}

export async function run(o: RunOpts): Promise<RunResult> {
  const tRun = performance.now();
  const runDir = join(o.runsDir, new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(runDir, { recursive: true });
  const trace = (rec: object) => appendFileSync(join(runDir, 'trace.jsonl'), JSON.stringify({ ts: Date.now(), ...rec }) + '\n');

  if (!o.policy) {
    const hostErr = await checkHost(o.host, o.model);
    if (hostErr) throw new Error(`${hostErr}. Start the pilot's Ollama with scripts/pilot-ollama.sh (port 11435), or pass --host http://127.0.0.1:11434 to share the main one (slower: other tools evict the cache).`);
  }

  const ownsHelpers = !o.cua;
  let cua = o.cua ?? new CuaDriver(); // of the Mac being worked on
  if (ownsHelpers) await cua.start();
  let stopReason: string | null = null;
  const abort = new AbortController();
  const stop = (why: string) => {
    if (!stopReason) stopReason = why;
    abort.abort();
  };
  const onKill = () => stop('Esc Esc');
  const onStopClick = () => stop('Stop button');
  const stopped = () => !!stopReason;
  const hooks = o.hooks ?? {};
  const emit = (kind: AgentEvent['kind'], text: string) => hooks.onEvent?.({ kind, text });
  if (ownsHelpers) process.once('SIGINT', () => stop('Ctrl-C'));
  if (hooks.signal) {
    if (hooks.signal.aborted) stop(String(hooks.signal.reason ?? 'stopped'));
    hooks.signal.addEventListener('abort', () => stop(String(hooks.signal!.reason ?? 'stopped')));
  }

  const result: RunResult = { status: 'max_steps', steps: 0, actions: 0, summary: '', runDir, stepMs: [], modelFirstTokenMs: [], asked: [], ms: 0, openMs: 0, thoughts: 0, setbacks: 0 };
  let sensor!: Sensor; // of the Mac being worked on
  let here: { cua: CuaDriver; sensor: Sensor } | undefined;
  try {
    if (o.sensorInstance) sensor = o.sensorInstance;
    else {
      sensor = new Sensor();
      await sensor.start(undefined, { pixels: o.pixels, overlay: o.overlay !== false });
      if (!sensor.killSwitch) o.log('  ! kill switch unavailable (Ctrl-C still works)');
      for (const e of sensor.errors) o.log(`  ! sensor: ${e}`);
    }
    sensor.on('kill', onKill);
    sensor.on('stop_clicked', onStopClick);
    const local = { name: HERE, cua, sensor };
    here = local;
    const macs = [local, ...(o.remotes ?? [])];
    for (const m of o.remotes ?? []) { m.sensor.on('kill', onKill); m.sensor.on('stop_clicked', onStopClick); }
    let mac: { name: string; cua: CuaDriver; sensor: Sensor } = local;
    if (o.on && o.on !== HERE) {
      const m = macs.find((x) => x.name === o.on);
      if (!m) throw new Error(`no Mac called "${o.on}"; there is ${macs.map((x) => x.name).join(', ')}`);
      mac = m; cua = m.cua; sensor = m.sensor;
    }
    let ui = sensor.overlay && o.overlay !== false ? sensor : null; // overlay calls go through this; null when off
    /** Work on another Mac from now on. */
    const goTo = (m: typeof mac) => { ui?.clearOverlay(); mac = m; cua = m.cua; sensor = m.sensor; ui = sensor.overlay && o.overlay !== false ? sensor : null; lastUserCheck = Date.now(); };
    /** The app's name, and which Mac it is on when there are several. */
    const at = (name: string) => (macs.length > 1 ? `${name} (on ${mac.name})` : name);
    const id = (name: string) => `${mac.name}/${name.toLowerCase()}`;
    if (ui && o.accent) ui.styleOverlay({ accent: o.accent });
    // A browser Pilot launched with a debugging port and a throwaway profile: the page is driven through DevTools.
    const cdp = cdpPortFrom(o.launch?.args ?? []);
    const ctlOpts = { front: o.front ?? 'always', cdpPort: cdp.port && cdp.safe ? cdp.port : null } as const;

    let under: AppCtl | null = null; // the app a question from macOS is about, while it is being answered
    let asks = ''; // the process asking
    /** A question macOS asks about this app (or that keeps it from opening), as something to work in. Others are left alone. */
    const question = async (about: string, opening: boolean): Promise<AppCtl | null> => {
      for (const p of await sensor.prompts()) {
        if (p.owner === 'SecurityAgent') { stop('macOS asks for a password, which only you can type'); return null; }
        const q = new AppCtl(cua, sensor, PROMPT_APP, p.pid, { front: 'auto' });
        try { await q.read(); } catch { continue; }
        const text = q.view.render();
        if (!q.view.windowId || !(opening || text.toLowerCase().includes(about.toLowerCase()))) continue;
        asks = p.owner;
        return q;
      }
      return null;
    };
    /** First answer wins: on-screen buttons, voice, or terminal. Others are cancelled. */
    const confirmAny = async (question: string, banner: string) => {
      const ac = new AbortController();
      const sources: Promise<boolean>[] = [];
      if (hooks.confirm) sources.push(hooks.confirm(question, ac.signal));
      else if (process.stdin.isTTY) sources.push(confirm(`   ${question}`, 60_000, ac.signal));
      if (ui) sources.push(ui.ask(banner, ac.signal));
      const ok = sources.length ? await Promise.race(sources) : false;
      ac.abort();
      return ok;
    };

    let lastUserCheck = Date.now();
    /** What a sound file holds, on this Mac or another. */
    const hear = async (file: string, on: Remote | null): Promise<string> => {
      try { return on ? await on.listen(file) : listen(file); } catch (e) { return `could not listen to it (${(e as Error).message.split('\n')[0].slice(0, 120)})`; }
    };
    /** Ask about something that isn't covered by an action's own check. */
    const allowed = async (what: string, why: string) => { emit('gate', what); result.asked.push(what); return confirmAny(`Allow: ${what}? ${why}.`, `${what}: ${why}`); };
    // Apps used in this run. A browser started with its own arguments keeps them when Pilot comes back to it.
    const open = new Map<string, AppCtl>();
    let ctl: AppCtl;
    let warm = '';
    if (o.prepared) {
      ctl = o.prepared.ctl;
      const before = ctl.view.render();
      sensor.watch(ctl.pid);
      await ctl.read(); // if nothing changed while the user talked, the warmed cache still matches
      warm = ctl.view.render() === before ? ', cache warmed while you spoke' : ', UI changed since you spoke';
    } else {
      ctl = await AppCtl.open(cua, sensor, o.app || frontApp(sensor), o.launch, ctlOpts);
    }
    open.set(id(ctl.name), ctl);
    const tWork = performance.now(); // starting the app is not the model's doing
    o.log(`▶ ${ctl.name} (pid ${ctl.pid}) — "${o.task}"   [window read in ${fmt(ctl.readMs)}${warm}; Esc Esc to stop]`);
    emit('start', o.task);
    ui?.caption(o.teach ? `Teach mode: ${o.task}` : o.task, o.teach ? 'point' : 'info', { stop: true });

    const session = new ChatSession({ host: o.host, model: o.model, thinkModel: o.thinkModel, numCtx: o.numCtx, system: SYSTEM + (macs.length > 1 ? macsPrompt(HERE, macs.slice(1).map((m) => m.name), !!o.useHere) : '') + (o.teach ? TEACH_PROMPT : ''), think: o.think, temperature: o.temperature });
    const progress: string[] = [];
    const trouble = new Trouble(o.maxSteps), mayThink = o.rethink !== false && !o.policy && !o.think && !o.teach;
    let think: Thinking = o.think ?? false; // for the next reply
    const noted = new Set<string>(), log: { app: string; acts: string; result: string }[] = [];
    /** The model's own notes on an app, the first time it is used in this conversation. */
    const notes = (app: string) => {
      if (!o.notesDir || noted.has(app)) return '';
      noted.add(app);
      return showNotes(app, readNotes(o.notesDir, app));
    };
    let msg = firstMessage(o.task, at(ctl.name), ctl.view, [], notes(ctl.name));
    let planned = '';
    if (mayThink && bigJob(o.task)) {
      const t0 = performance.now();
      planned = await plan(msg, session.opts.system, { host: o.host, model: o.thinkModel ?? o.model, numCtx: o.numCtx }, abort.signal);
      if (planned) { msg += planned; o.log(`   📝 planned it (${fmt(performance.now() - t0)})${planned.replace(/\n+/g, '\n      ')}`); trace({ step: 0, kind: 'plan', plan: planned.trim(), ms: Math.round(performance.now() - t0) }); }
    }
    /** In a window without anything to read, a picture comes with every result, and tells whether something happened. */
    let seenPicture = '';
    const eyes = async (): Promise<{ images: string[]; same: boolean } | null> => {
      if (!ctl.view.opaque || /safari|chrom|edge|firefox|brave|arc$/i.test(ctl.name)) { seenPicture = ''; return null; }
      const shot = await ctl.screenshot(runDir);
      if (!shot) return null;
      const now = createHash('sha1').update(readFileSync(shot.path)).digest('hex'), same = now === seenPicture;
      seenPicture = now;
      return { images: o.policy ? [] : [await imageB64(shot)], same }; // (a replay for training shows none: it has to work from the steps alone)
    };
    let msgImages: string[] | undefined; // screenshot attached to the next message (look)
    { const p = await eyes(); if (p) { msg += '\n\nNothing in this window can be read as text, so you get a picture with every result. Keys and shortcuts are the surest way to work here; click_at finds what you describe.'; if (p.images.length) msgImages = p.images; } }
    let unchanged = 0; // replies in a row that changed nothing
    let panel = ''; // the save dialog used by the last action
    let asked4 = ''; // saving under this name now; ours only if no "already exists" question follows
    const made = new Set<string>(); // files this run saved (folder and name): replacing those loses nothing of the user's
    /** The name and folder in a save dialog, also while its "already exists" question is in front of it. */
    const saving = (v: View) => {
      const name = v.els.find((e) => NAMES_FILE.test(e.name))?.value?.trim().toLowerCase(), where = v.els.find((e) => e.role === 'AXPopUpButton' && /^where/i.test(e.name))?.value?.trim().toLowerCase();
      return name && where ? `${where}/${name.replace(/\.[a-z0-9]{2,5}$/, '')}` : undefined;
    };
    let typed = ''; // on a command line, since the last Return
    // What the model typed into the window, by the field it went into: when that field and the text both vanish while the
    // window stays (an action removed, a note discarded, a form cleared), it is said, or the model carries on as if done.
    const kept = new Map<string, { field: string; now: boolean }>();
    const codeIn = () => (TERMINALS.test(ctl.name) ? typed : /^(?:script editor|automator)$/i.test(ctl.name) ? ctl.view.els.filter((e) => e.role === 'AXTextArea').map((e) => `${e.value ?? ''}${(e.raw.len ?? 0) > 4000 ? '\ndo shell script (the rest is out of view)' : ''}`).join('\n') : undefined);
    let wrote = false; // text was written in a message box of a web page and not sent yet
    let behind: View | null = null; // the window as it was before a dialog opened over it
    let checkedDone = false;
    let last: StepResult | null = null;
    let pending = false; // an action ran whose result hasn't been read yet
    let gone: string[] = []; // the selected items a delete key is removing: the view is read once they have gone

    for (let step = 1; step <= o.maxSteps && !stopReason; step++) {
      if (hooks.hold) await hooks.hold(); // the user is talking: wait for what they say
      if (stopReason) break;
      const said = hooks.inbox?.() ?? [];
      if (said.length) {
        o.log(`   🗣  redirect: "${said.join(' ')}"`);
        msg = `The user just said: "${said.join(' ')}". Follow this; it overrides the earlier task where they conflict.\n\n${msg}`;
      }
      const tStep = performance.now();
      let turn: Turn;
      if (o.policy) {
        const r = await o.policy(ctl.view, step, last);
        turn = session.scripted(msg, typeof r === 'string' ? r : r.text, typeof r === 'string' ? true : r.teach !== false);
      } else {
        try {
          turn = await session.send(think && !o.think ? msg + RETHINK : msg, abort.signal, msgImages, think, !!msgImages);
        } catch (e) {
          if (stopReason) break;
          throw e;
        }
      }
      if (think && !o.think) o.log(`   🤔 took time to think (${fmt(turn.totalMs)})`);
      think = o.think ?? false;
      msgImages = undefined;
      result.steps = step;
      result.modelFirstTokenMs.push(turn.ttftMs);
      const view = ctl.view; // what the model was looking at
      const reply = parseReply(turn.text, view);
      const modelInfo = `model ${fmt(turn.ttftMs)}→${fmt(turn.totalMs)}, ${turn.outputTokens} tokens`;
      const turnRec = { ttftMs: turn.ttftMs, totalMs: turn.totalMs, prefillMs: turn.prefillMs, decodeMs: turn.decodeMs, promptTokens: turn.promptTokens, outputTokens: turn.outputTokens, ...(turn.thoughts !== undefined ? { thoughts: turn.thoughts } : {}) };
      o.log(`${step}. ${reply.think}  [${modelInfo}]`);
      if (!reply.acts.length) {
        trace({ step, kind: 'bad_reply', text: turn.text, problem: reply.problem, turn: turnRec });
        msg = `I couldn't read an action in that: ${reply.problem}. Reply with "think: …" and then one action per line, like: click [Button:Save]`;
        last = { ok: false, text: msg, app: ctl.name };
        trouble.saw([], { failed: true, unchanged: false });
        if (mayThink && !turn.thoughts) think = trouble.thinkNow(); // (all thought and no reply: the next one is quick again)
        continue;
      }

      const final = reply.acts[0];
      if (final.do === 'done' || final.do === 'fail') {
        // Finished before doing anything, on a task that asks for something to be done: make sure once.
        if (final.do === 'done' && !result.actions && !checkedDone && !o.policy && !/\?\s*$|^(what|which|who|when|where|how|is|are|does|do|did|tell|find|look|read|check)\b/i.test(o.task)) {
          checkedDone = true;
          trace({ step, acts: reply.acts, check: 'done', turn: turnRec });
          msg = 'Nothing has been done yet. If the window already shows the task is complete, reply done again; otherwise do it.';
          continue;
        }
        if (mayThink && final.do === 'fail') {
          think = trouble.beforeGivingUp();
          if (think) { trace({ step, acts: reply.acts, check: 'fail', turn: turnRec }); msg = `You want to give up (${final.text || 'no reason given'}). Try once more first.`; continue; }
        }
        // A long or bumpy job, or one whose last step went wrong: look it over before calling it done.
        const bumpy = last?.ok === false || trouble.total >= 2;
        if (mayThink && final.do === 'done' && !checkedDone && (bumpy || result.actions >= 12 || (result.actions > 0 && severalParts(o.task)))) {
          checkedDone = true;
          think = 'low'; // by the one who thinks: whoever did the work quickly also waves it through quickly
          trace({ step, acts: reply.acts, check: 'done', turn: turnRec });
          msg = CHECK;
          continue;
        }
        result.status = final.do;
        result.summary = final.text || reply.think;
        o.log(`   → ${final.do.toUpperCase()}: ${result.summary}`);
        trace({ step, acts: reply.acts, turn: turnRec });
        emit(final.do, result.summary);
        ui?.clearOverlay();
        ui?.caption(final.do === 'done' ? `Done — ${result.summary}` : `Couldn't finish — ${result.summary}`, final.do, { hideMs: 6000 });
        break;
      }

      // ---- do the actions, in order ----
      emit('step', reply.think);
      const tAct = Date.now();
      const said2: string[] = []; // what the actions themselves reported
      let n = 0; // done
      let failed = '';
      let looked = false;
      let switched = false;
      let windowChanged = false;
      let settleMs = 0;
      let cur = view; // the view the next target is looked up in
      let dirty = false; // something happened since `cur` was read
      let since = tAct;
      let declined = '';
      let overwrites = false;
      let after = ''; // what the last action was, when typing next must wait for it
      let saveFrom: View | null = null; // the window as it was just before "Save"
      const acts = o.teach ? reply.acts.slice(0, 1) : reply.acts;
      for (const a of acts) {
        if (stopReason) break;
        if (a.do === 'done' || a.do === 'fail') break; // said too early: it sees the result first
        if (a.do === 'wait') {
          const ms = Math.min(5, Number(a.text?.match(/[\d.]+/)?.[0] ?? 1.5)) * 1000;
          const r = await ctl.settle(cur, Date.now(), { patienceMs: ms, abort: stopped });
          settleMs += r.ms; windowChanged ||= r.windowChanged; cur = r.view; dirty = false; n++;
          continue;
        }
        if (a.do === 'look') {
          if (/^question\.?$/i.test(a.text ?? '')) a.text = '';
          if (dirty) { const r = await ctl.settle(cur, since, { abort: stopped }); cur = r.view; windowChanged ||= r.windowChanged; dirty = false; }
          const shot = await ctl.screenshot(runDir);
          if (!shot) { failed = 'no picture of this window is available'; break; }
          msgImages = [await imageB64(shot)];
          looked = true; n++;
          break; // the next reply is about the picture
        }
        if (a.do === 'copy') {
          const far = (o.remotes ?? []).find((m) => m.name === (a.to === HERE ? (mac.name === HERE ? o.remotes![0]?.name : mac.name) : a.to));
          if (!far) { failed = macs.length > 1 ? `there is no Mac called "${a.to}"; there is ${macs.map((m) => m.name).join(', ')}` : 'there is no other Mac to copy to; to copy text use key cmd+c'; break; }
          const p = await far.plan(a.text!, a.to!);
          if ('problem' in p) { failed = p.problem; break; }
          const gate = assess(a, { app: ctl.name, task: o.task, overwrites: p.replaces && !p.back, program: p.back && p.program });
          const what = `copy ${p.from} (${size(p.bytes)}) to ${a.to === HERE ? 'your Mac' : a.to}`;
          if (gate.risky) {
            o.log(`   ⚠ ${what} — needs your OK: ${gate.why}`);
            emit('gate', what);
            result.asked.push(what);
            const ok = await confirmAny(`Allow: ${what}? ${gate.why}.`, `${what}: ${gate.why}`);
            trace({ step, gate, what, allowed: ok });
            if (!ok) { declined = what; break; }
          }
          o.log(`   → ${what}`);
          ui?.caption(`Copying ${size(p.bytes)}…`, 'info', { stop: true });
          const r = await far.copy(p);
          if (!r.ok) { failed = r.note; break; }
          said2.push(r.note);
          if (SOUNDS.test(p.from)) { const heard = p.back ? hear(p.from, far) : hear(p.from, null); said2.push(`It sounds like this: ${await heard}.`); }
          result.actions++; n++; pending = true; dirty = true;
          continue;
        }
        if (a.do === 'listen') {
          const file = (a.text ?? '').trim().replace(/^["“]|["”]$/g, '');
          if (!/^[~/]/.test(file) || !SOUNDS.test(file)) { failed = 'listen needs the full path of a sound file, like ~/Music/song.wav'; break; }
          const heard = await hear(file, (o.remotes ?? []).find((m) => m.name === mac.name) ?? null);
          if (heard.startsWith('could not')) { failed = heard; break; }
          said2.push(`${file}: ${heard}.`);
          looked = true; n++;
          continue;
        }
        if (a.do === 'open') {
          const several = acts[acts.indexOf(a) + 1]?.do === 'open', from = ctl;
          const r = await openTarget(a.text!);
          if (r) { failed = r; break; }
          if (several) {
            // Opened one after another: only the last stays in view, so say what each one holds.
            const away = () => sensor.since(since, (e) => e.t === 'app' && e.pid !== from.pid && !OWN_APPS.test(e.name ?? '')).pop();
            if (ctl === from && pending) {
              for (let i = 0; i < 25 && !away(); i++) await sleep(80);
              const e = away();
              if (e) {
                const doc = new AppCtl(cua, sensor, e.name, e.pid, { front: 'always' });
                try { await doc.start(); said2.push(`${a.text}: ${doc.gist()}`); } catch { /* it opens something without a window */ }
                sensor.watch(from.pid); await sensor.activate(from.pid); await sleep(80); await from.read();
              }
            } else said2.push(`${a.text}: ${ctl.gist()}`);
          }
          n++; cur = ctl.view; dirty = false;
          continue;
        }
        // The target, looked up where the last action left things.
        const needs = a.target !== undefined;
        if (dirty && (needs || a.do === 'key' || a.do === 'type' || a.do === 'menu')) {
          const r = await ctl.settle(cur, since, { patienceMs: 200, abort: stopped, gone });
          settleMs += r.ms; windowChanged ||= r.windowChanged; cur = r.view; dirty = false; gone = [];
        }
        // "Save" in a document that has a name asks nothing: a name typed next would land in the document itself.
        const asking = saveFrom;
        saveFrom = isSave(a) ? cur : null;
        if (a.do === 'type' && !needs && asking && !asking.dialog && !(await ctl.askedForName(asking))) {
          failed = 'no dialog opened: the document was saved under the name it already has, so this was not typed';
          break;
        }
        if (a.do === 'type' && !needs && n > 0 && after === 'command') { await ctl.untilTypable(); cur = ctl.view; }
        let el = needs ? cur.resolve(a.target!) : undefined;
        const way = needs && !el && a.do === 'click' ? ctl.listedItem(a.target!) : undefined;
        if (way) { a.do = 'menu'; a.path = way; a.target = undefined; }
        if (needs && !el && !way && cur.opaque && (a.do === 'click' || a.do === 'double_click')) { // nothing has a name here: find it by sight
          const [, kind, name] = a.target!.match(/^(?:(\w+):)?(.*)$/)!;
          a.twice = a.do === 'double_click'; a.do = 'click_at'; a.text = `the ${name}${/^(?:Button|MenuButton|Checkbox|Radio|Tab|Item|Field)$/.test(kind ?? '') ? ` ${{ Item: 'menu item', Field: 'field', MenuButton: 'button' }[kind!] ?? kind!.toLowerCase()}` : ''}`; a.target = undefined;
        }
        if (needs && !el && cur.opaque && a.do === 'type') { // the same for a box to type in: click it where it is seen, then type
          const name = a.target!.replace(/^\w+:/, ''), shot = await ctl.screenshot(runDir);
          const g = shot ? await locate({ host: o.host, model: o.model, numCtx: o.numCtx }, shot, `the ${name} text box`) : null;
          if (!g?.box || !shot) { failed = `could not see a box "${name}" in the window`; break; }
          await ctl.clickAt(boxToFrame(g.box, ctl.view.frame));
          await sleep(150);
          a.target = undefined;
        }
        const to = a.to !== undefined ? cur.resolve(a.to) : undefined;
        if ((a.target !== undefined && !el) || (a.to !== undefined && !to)) {
          failed = `there is no [${needs && !el ? a.target : a.to}] now; use a name exactly as shown`;
          break;
        }
        if (a.do === 'type' && !el) {
          // No target: the focused field, or the window's only text field.
          el = cur.focusedKey ? cur.resolve(cur.focusedKey) : undefined;
          if (el && !['AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox', 'AXSecureTextField'].includes(el.role)) el = undefined;
        }
        if (a.do === 'type') {
          if (!a.text) { failed = '"type" needs the text to type'; break; }
          if (el?.role === 'AXSecureTextField') { failed = 'that is a password field; the user types passwords themselves'; break; }
          if (isScriptUrl(a.text)) { failed = 'addresses that run code are never typed'; break; }
          if (looksLikeSecret(a.text)) { failed = 'that looks like a card number or key; the user types those themselves'; break; }
        }
        const focus = cur.focusedKey ? cur.resolve(cur.focusedKey) : undefined;
        // (The question can be a window of its own, with the save dialog no longer in view: then it is about the one just used.)
        const replacing = /^replace/i.test(el?.name ?? ''), target = saving(cur) ?? (replacing ? panel : undefined), mine = replacing && !!target && made.has(target);
        panel = target ?? '';
        overwrites = !mine && cur.els.some((e) => e.shown && e.raw.r === 'StaticText' && /already exists/i.test(e.value ?? ''));
        const gate = assess(a, { app: ctl.name, task: o.task, name: el?.name, role: el?.role, focusName: focus?.name, focusRole: focus?.role, overwrites, ours: mine, wrote: wrote && !!el?.web && REACHES_PEOPLE.test(ctl.name), code: codeIn() });
        const what = describe(a, ctl.name, el?.name);
        let vis: Rect | null = null;
        if (a.do === 'click_at') {
          const shot = a.text ? await ctl.screenshot(runDir) : null;
          const g = shot ? await locate({ host: o.host, model: o.model, numCtx: o.numCtx }, shot, a.text!) : null;
          if (!g?.box || !shot) { failed = `could not see "${a.text}" in the window`; break; }
          vis = boxToFrame(g.box, ctl.view.frame);
          o.log(`   👁 found "${a.text}" by sight in ${fmt(g.ms)}`);
        }
        const frame = el?.frame ?? vis ?? null;
        const name = el?.name || (vis ? a.text ?? '' : '');
        const show = async (style: OverlayStyle) => {
          if (!ui || !frame) return;
          ui.highlight(frame, name, style);
          await ui.cursorTo(frame.x + frame.w / 2, frame.y + frame.h / 2, o.cursorMs ?? 90, style);
        };

        if (o.teach) {
          const r = await teach(a, name, gate, show);
          if (r === null) break;
          if (!r) { failed = 'the user has not done it yet'; break; }
          n++; dirty = true;
          continue;
        }
        if (gate.risky) {
          o.log(`   ⚠ ${what} — needs your OK: ${gate.why}`);
          emit('gate', what);
          ui?.caption(`Needs your OK: ${what}`, 'ask', { stop: true });
          await show('risk');
          result.asked.push(what);
          const ok = await confirmAny(`Allow: ${what}?`, `This will ${what}.`);
          trace({ step, gate, what, allowed: ok });
          if (!ok) { declined = what; break; }
          said2.push(`the user allowed "${name || formatAct(a)}"`);
        }
        if (o.dryRun) {
          o.log(`   would ${what}  (dry run: stopping)`);
          result.status = 'stopped';
          result.summary = 'dry run';
          stop('dry run');
          break;
        }
        const savesAs = a.do === 'click' && /^(?:save|bounce|export|create|ok)\b/i.test(el?.name ?? '') ? saving(cur) : undefined;
        o.log(`   → ${what}`);
        ui?.caption(reply.think || what, 'info', { stop: true });
        if (!gate.risky) await show('act');
        since = Date.now();
        const r = vis ? await ctl.clickAt(vis, a.twice) : await ctl.act(a, el, to, stopped);
        if (r.note) (r.ok ? said2 : []).push(`${a.do === 'key' ? (a.keys ?? []).join(', ') : a.target ? `[${el?.key ?? a.target}]` : a.do}: ${r.note}`);
        if (!r.ok) { failed = `${formatAct({ ...a, ask: false })} — ${r.note ?? 'did not work'}`; break; }
        n++;
        result.actions++;
        if (savesAs && a.do === 'click') asked4 = savesAs;
        if (TERMINALS.test(ctl.name)) typed = a.do === 'type' ? (/\n/.test(a.text ?? '') ? '' : typed + a.text) : a.do === 'key' && (a.keys ?? []).some((k) => /return|enter|ctrl/i.test(k)) ? '' : typed;
        if (a.do === 'type' && !cur.dialog && !TERMINALS.test(ctl.name) && !/\n$/.test(a.text ?? '')) {
          // (Not in a dialog, not a search or an address: those empty themselves when used.)
          const field = el ?? (cur.focusedKey ? cur.resolve(cur.focusedKey) : undefined), snip = typedSnippet(a.text ?? '');
          if (field && snip && !['AXSearchField', 'AXComboBox'].includes(field.role) && !/search|find|address|go to|save as|file ?name|url/i.test(field.name)) kept.set(snip, { field: field.key, now: true });
        }
        // Return after typing commits it (a new folder's name, a renamed file): the field is meant to go.
        if (a.do === 'key' && (a.keys ?? []).some((k) => /^(?:return|enter)$/i.test(k.trim()))) for (const [t, k] of kept) if (k.now) kept.delete(t);
        if (a.do === 'type' && el?.web && el.role === 'AXTextArea') wrote = true;
        else if (gate.risky) wrote = false;
        after = a.do === 'menu' || a.do === 'click' || (a.do === 'key' && (a.keys ?? []).some((k) => /cmd|command|return|enter/i.test(k))) ? 'command' : '';
        if (a.do === 'key' && (a.keys ?? []).some((k) => /(?:^|\+)(?:delete|backspace|forward_?delete)$/i.test(k.replace(/\s/g, '')))) {
          const f = cur.focusedKey ? cur.resolve(cur.focusedKey) : undefined;
          if (!f || !['AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox'].includes(f.role)) gone = cur.els.filter((e) => e.selected && (e.role === 'AXRow' || e.key.startsWith('Row:'))).map((e) => e.key);
        }
        dirty = !staysPut(a, el); // otherwise targets stay where they are: go straight on
        pending = true;
      }
      if (declined) {
        // "No" means stop, not "find another way to do the same thing".
        o.log('   ✗ not allowed — stopping');
        result.status = 'stopped';
        result.summary = `you declined: ${declined}`;
        break;
      }
      if (stopReason) break;

      // ---- what came of it ----
      if (pending) {
        const r = await ctl.settle(switched ? ctl.view : view, since, { abort: stopped, gone: switched ? [] : gone });
        settleMs += r.ms; gone = [];
        windowChanged ||= r.windowChanged;
      } else if (failed && !switched) await ctl.read();
      // An action that opened another app (a file double-clicked in Finder): carry on there.
      if (pending && !switched && (o.front ?? 'always') === 'always') {
        const other = () => sensor.since(tAct, (e) => e.t === 'app' && e.pid !== ctl.pid && !OWN_APPS.test(e.name ?? '')).pop();
        const opened = acts.slice(0, n).some((a) => a.do === 'double_click' || a.do === 'open');
        for (let i = 0; i < 20 && opened && !other(); i++) await sleep(75);
        const e = other();
        if (e && sensor.frontmostPid === e.pid) {
          const known = [...open].find(([k, x]) => x.pid === e.pid && k.startsWith(`${mac.name}/`))?.[1];
          if (known) { ctl = known; sensor.watch(ctl.pid); await ctl.read(); } else {
            const next = new AppCtl(cua, sensor, e.name, e.pid, { front: 'always' });
            try { await next.start(); ctl = next; open.set(id(ctl.name), ctl); } catch { sensor.watch(ctl.pid); }
          }
          if (ctl.pid === e.pid) { switched = true; sensor.focus(ctl.view.frame); }
        }
      }
      pending = false;
      if (stopReason) break;
      let intro = '';
      if (asked4) { if (!saving(ctl.view) && !ctl.view.els.some((e) => /already exists/i.test(e.value ?? ''))) made.add(asked4); asked4 = ''; }
      if (under) {
        // The question was answered (or not yet): back to the app once it is gone.
        const left = (await sensor.prompts()).some((p) => p.owner === asks && p.pid === ctl.pid);
        if (!left || !ctl.view.windowId) {
          ctl = under; under = null;
          sensor.watch(ctl.pid);
          const next = { q: null as AppCtl | null };
          try { await ctl.start(async () => !!(next.q = await question(ctl.name, true))); switched = true; open.set(id(ctl.name), ctl); } catch (e) {
            if (!next.q) { failed ||= (e as Error).message; } else { under = ctl; ctl = next.q; switched = true; }
          }
        }
      }
      if (!under) { const q = await question(ctl.name, false); if (q) { under = ctl; ctl = q; switched = true; } }
      if (stopReason) break;
      if (under) intro = 'macOS asks something that has to be answered first. Decline it unless the task needs that access:';
      if (windowChanged) sensor.focus(ctl.view.frame);
      let d = switched ? { lines: [], changes: 99 } : diffViews(view, ctl.view);
      if (switched || windowChanged) behind = null;
      else if (!view.dialog && ctl.view.dialog) {
        behind = view;
        d = { lines: ['A dialog opened (the rest of the window is behind it):', ...d.lines.filter((l) => !l.startsWith('- '))], changes: d.changes };
      } else if (view.dialog && !ctl.view.dialog && behind) {
        const b = diffViews(behind, ctl.view);
        d = { lines: ['The dialog is gone; the window is back.', ...b.lines], changes: d.changes };
        behind = null;
      }
      const lost: string[] = [];
      for (const [snip, k] of kept) {
        const was = k.now || viewShows(view, snip);
        k.now = false;
        if (switched || windowChanged) { kept.delete(snip); continue; }
        if (was && !ctl.view.els.some((e) => e.key === k.field) && !viewShows(ctl.view, snip)) { lost.push(snip); kept.delete(snip); }
      }
      const picture = looked || failed && !n ? null : await eyes();
      const still = picture ? picture.same : d.changes === 0;
      const notesSaid = said2.length > 0 && !picture;
      unchanged = still && !looked && !notesSaid ? unchanged + 1 : 0;

      const rest = acts.length - n;
      const lines: string[] = [];
      if (failed) lines.push(`${n ? `Did the first ${n}. Then: ` : ''}error — ${failed}.${rest > 1 ? ` The ${rest - 1} after it ${rest === 2 ? 'was' : 'were'} not done.` : ''}`);
      else lines.push(n > 1 ? `All ${n} done.` : 'Done.');
      for (const x of said2) lines.push(x);
      if (intro) lines.push(intro);
      if (picture?.images.length) msgImages = picture.images;
      if (switched || windowChanged || d.changes > 45) lines.push(`Now in ${uiMessage(at(ctl.name), ctl.view).replace(/^App: /, '')}`);
      else if (d.changes) {
        if (ctl.view.raw.place && ctl.view.raw.place !== view.raw.place) lines.push(`Window "${ctl.view.title}" (${ctl.view.raw.place})`);
        lines.push(...d.lines);
      }
      else if (picture) lines.push(picture.same ? 'Nothing in the window has changed.' : `Something in the window has changed${picture.images.length ? '; here is how it looks now' : ''}.`);
      else if (!looked) lines.push(ctl.repainted(tAct) ? 'The view is unchanged, but something was redrawn on screen (look shows it).' : 'The view is unchanged.');
      for (const t of lost) lines.push(`What you typed ("${t}") is no longer in the window, and neither is the field it was in: fine if it was saved or sent, but if it was removed, it is not done.`);
      if (looked) lines.push(`Here is the picture${acts[n - 1]?.text ? ` (${acts[n - 1].text})` : ''}.`);
      if (unchanged >= 2) lines.push('Nothing has changed for a while. Try a different way, or reply fail and say why.');
      msg = lines.join('\n');
      if (switched) msg += notes(ctl.name);
      last = { ok: !failed, text: msg, app: ctl.name };
      log.push({ app: ctl.name, acts: reply.acts.slice(0, n + (failed ? 1 : 0)).map((a) => formatAct({ ...a, ask: false })).join('\n'), result: lines.filter((l) => !l.startsWith('- ')).join('\n').slice(0, 400) });
      trouble.saw(reply.acts, { failed: !!failed, unchanged: still && !looked && !notesSaid });
      if (mayThink) think = trouble.thinkNow();

      const stepMs = performance.now() - tStep;
      result.stepMs.push(stepMs);
      for (const a of reply.acts.slice(0, n)) progress.push(formatAct({ ...a, ask: false }));
      o.log(`   ↳ ${n}/${acts.length} done${failed ? `, ${failed}` : ''} · settle ${fmt(settleMs)} · ${d.changes} changes · step ${fmt(stepMs)}`);
      trace({ step, think: reply.think, acts: reply.acts, did: n, failed: failed || undefined, obs: msg, turn: turnRec, settleMs, readMs: ctl.readMs, changes: picture ? (picture.same ? 0 : 1) : d.changes, stepMs });

      // You used the app while it was in front: hand control back. Input during Pilot's own actions doesn't count.
      const now = Date.now();
      const userInput = !o.ignoreUserInput ? sensor.since(lastUserCheck, (e) => e.t === 'user' && (e.ts < tAct - 50 || e.ts > now + 500)) : [];
      lastUserCheck = now;
      if (!o.teach && userInput.length && sensor.frontmostPid === ctl.pid) {
        o.log('⏸  You used the app, so Pilot paused.');
        ui?.caption('Paused — you used the app', 'ask', { stop: true });
        if (!(await confirmAny('You used the app. Resume?', 'You used the app. Resume Pilot?'))) {
          stop('you took over');
          break;
        }
        await ctl.read();
        msg = `The user used the app while you were paused. It is now:\n${uiMessage(at(ctl.name), ctl.view)}`;
      }

      // Context nearly full: start a fresh conversation with a progress summary.
      if (session.lastPromptTokens > o.numCtx * 0.75) {
        session.reset();
        noted.clear();
        msg = firstMessage(o.task, at(ctl.name), ctl.view, progress, notes(ctl.name)) + planned;
      }

      /** open: an app, a web address or a file. Returns what went wrong, or '' when it worked. */
      async function openTarget(what: string): Promise<string> {
        if (isScriptUrl(what)) return 'addresses that run code are never opened';
        what = what.replace(/^\[(?:\w+:)?([^\]]+)\]$/, '$1'); // "open [Row:Reports]"
        // "open Logic Pro on vm", "open vm": go to that Mac first.
        const m = macs.length > 1 ? what.match(/^(?:(.+?)\s+(?:on|in)\s+)?(?:the\s+)?"?(\w+)"?$/i) : null;
        const there = m && macs.find((x) => x.name === m[2].toLowerCase());
        if (there) {
          if (there.name === HERE && !o.useHere) return `on ${HERE} you can only copy; work on ${macs[1].name}`;
          if (there !== mac) goTo(there);
          what = m[1] ?? 'Finder';
        }
        if (TERMINALS.test(what.trim()) && (!o.allowTerminal && !wantsTerminal(o.task))) return 'the command line is not for this task; do it in the apps themselves';
        if (/\.(?:command|tool|sh|zsh|bash|scpt|scptd|applescript|workflow|jar|pkg|mpkg)["”]?$/i.test(what) && !(await allowed(`open ${what}`, 'it runs or installs it'))) return `you were not allowed to open ${what}`;
        // "open scan 02.txt": a window that is already open, here or in an app used before.
        for (const x of new Set([ctl, ...[...open].filter(([k]) => k.startsWith(`${mac.name}/`)).map(([, v]) => v)])) {
          if (x !== ctl) { try { await x.read(); } catch { continue; } }
          if (x === ctl && x.view.title.toLowerCase() === what.toLowerCase()) return '';
          if (!x.view.raw.windows.some((w) => w.title?.toLowerCase() === what.toLowerCase()) || !(await x.toWindow(what))) continue;
          if (x !== ctl) { ctl = x; sensor.watch(ctl.pid); }
          sensor.focus(ctl.view.frame);
          switched = true; result.actions++;
          return '';
        }
        // "open notes.txt": a file listed in this window is opened there.
        const listed = cur.els.find((e) => e.shown && e.role === 'AXRow' && e.name.toLowerCase() === what.toLowerCase());
        if (listed) {
          const r = await ctl.act({ do: 'double_click', target: listed.key, ask: false }, listed, undefined, stopped);
          if (!r.ok) return r.note ?? 'could not open it';
          result.actions++; dirty = true; pending = true; since = Date.now();
          return '';
        }
        const item = cur.els.find((e) => e.shown && e.target && ['AXCell', 'AXImage', 'AXLink', 'AXButton', 'AXGroup'].includes(e.role) && e.name.toLowerCase() === what.toLowerCase());
        if (item && /^finder$/i.test(ctl.name)) {
          const r = await ctl.act({ do: 'double_click', target: item.key, ask: false }, item, undefined, stopped);
          if (r.ok) { result.actions++; dirty = true; pending = true; since = Date.now(); return ''; }
        }
        if (/^[^\\/]+\.(txt|md|csv|rtf|pdf|docx?|xlsx?|pptx?|png|jpe?g|pages|numbers|key|zip|html)$/i.test(what)) return `"${what}" is a file: double-click it in Finder, or open it by its full path`;
        o.log(`   → open ${what}`);
        const t0 = Date.now();
        const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(what) ? what : /^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(\/\S*)?$/i.test(what) && !/\.app$/i.test(what) && !what.startsWith('com.') ? `https://${what}` : null;
        if (url) {
          const before = ctl.view;
          const r = await ctl.goTo(url);
          if (r) {
            if (!r.ok) return `could not open ${what}: ${r.note}`;
            const s = await ctl.settle(before, t0, { patienceMs: 2500, maxMs: 8000, abort: stopped });
            settleMs += s.ms;
            switched = true;
            result.actions++;
            return '';
          }
        }
        const known = open.get(id(what.replace(/\.app$/i, '')));
        if (known) {
          ctl = known;
          sensor.watch(ctl.pid);
          if ((o.front ?? 'always') === 'always') await sensor.activate(ctl.pid);
          await ctl.read();
        } else {
          let target: string | null = null;
          let next: AppCtl;
          if (url || /^[~/]/.test(what)) {
            const r = await sensor.open(url ?? what, { front: (o.front ?? 'always') === 'always' });
            if (!r.ok) return `could not open ${what}: ${r.msg}`;
            target = r.name;
            const same = open.get(id(target));
            next = same ?? new AppCtl(cua, sensor, r.name, r.pid, { front: o.front ?? 'always' });
            if (same) { sensor.watch(same.pid); await sleep(300); if (url) await same.read(); else await same.toPath(what); } else {
              await sleep(300);
              const app = next, held = { q: null as AppCtl | null };
              try { await app.start(async () => !!(held.q = await question(app.name, true))); } catch (e) { if (!held.q) return (e as Error).message; under = app; ctl = held.q; switched = true; result.actions++; return ''; }
              if (!url) await app.toPath(what);
            }
          } else {
            const held = { q: null as AppCtl | null, app: null as AppCtl | null };
            try { next = await AppCtl.open(cua, sensor, what, {}, { front: o.front ?? 'always' }, async (a) => { held.app = a; return !!(held.q = await question(a.name, true)); }); } catch (e) {
              if (!held.q) return (e as Error).message;
              under = held.app; ctl = held.q; switched = true; result.actions++;
              return '';
            }
          }
          ctl = next;
          open.set(id(target ?? ctl.name), ctl);
          if (!url && !/^[~/]/.test(what)) open.set(id(what), ctl); // an app under the name it was called by; a path is opened anew every time
        }
        sensor.focus(ctl.view.frame);
        switched = true;
        result.actions++;
        return '';
      }

      /** Teach mode: show where and what; the user does it, Pilot watches for the change. null = stopped. */
      async function teach(a: Act, name: string, gate: Assessment, show: (s: OverlayStyle) => Promise<void>): Promise<boolean | null> {
        const instruction = teachInstruction(a, name);
        o.log(`   👉 you: ${instruction}`);
        ui?.caption(gate.risky ? `${instruction} — careful: ${gate.why}` : instruction, 'point', { stop: true });
        emit('point', instruction);
        await show(gate.risky ? 'risk' : 'point');
        const t0 = Date.now();
        if (process.env.PILOT_TEACH_SIMULATE_USER === '1') {
          const el = a.target ? cur.resolve(a.target) : undefined; // test hook: play the user's part after a human-ish pause
          setTimeout(() => void ctl.act(a, el, undefined, stopped), 900);
        }
        // Evidence the user acted: a change the app announces, or a repaint that follows real input.
        const first: SensorEvent | null = await sensor.waitForUserAction({ after: t0, pid: ctl.pid, timeoutMs: 120_000, abort: stopped });
        if (stopReason) return null;
        since = t0;
        pending = !!first;
        return !!first;
      }
    }
    if (stopReason && result.status !== 'done' && result.status !== 'fail' && result.summary !== 'dry run') {
      result.status = 'stopped';
      result.summary = `stopped: ${stopReason}`;
    }
    if (result.status === 'stopped' || result.status === 'max_steps') {
      emit('stopped', result.summary || result.status);
      ui?.clearOverlay();
      ui?.caption(result.summary.startsWith('you declined') ? 'Okay — not doing that' : result.status === 'max_steps' ? 'Ran out of steps' : 'Stopped', 'fail', { hideMs: 4000 });
    }
    result.ms = Math.round(performance.now() - tWork);
    result.openMs = Math.round(tWork - tRun);
    result.thoughts = trouble.thoughts;
    result.setbacks = trouble.total;
    trace({ kind: 'end', ...result });
    // Learn from runs that took some finding out.
    if (o.notesDir && !o.policy && !stopReason && (trouble.total >= 1 || result.steps >= 8)) {
      const dir = o.notesDir;
      const revise = async (worked: boolean) => {
        if (!worked && o.model === (o.thinkModel ?? o.model) && /^qwen4-pilot/.test(o.model)) return; // what the quick model makes of a failed run is too often wrong
        for (const app of new Set(log.map((x) => x.app))) {
          const steps = log.filter((x) => x.app === app);
          if (steps.length >= 2) await learn(dir, { app, task: o.task, worked, steps }, { host: o.host, model: o.thinkModel ?? o.model, numCtx: o.numCtx });
        }
      };
      if (o.learnLater) result.learn = revise; else { ui?.caption('Noting what I learned…', 'info', { hideMs: 4000 }); await revise(result.status === 'done'); }
    }
    saveConversation(runDir, { task: o.task, app: ctl.name, model: o.policy ? 'demonstration' : o.model, teach: !!o.teach, result }, [...session.archive, session.messages]);
    return result;
  } finally {
    for (const s of [here?.sensor ?? sensor, ...(o.remotes ?? []).map((m) => m.sensor)]) { s?.off('kill', onKill); s?.off('stop_clicked', onStopClick); }
    if (ownsHelpers) {
      if (!o.sensorInstance) (here?.sensor ?? sensor)?.stop();
      (here?.cua ?? cua).stop();
    }
  }
}

/** A task with more than one sentence or step: easy to call finished after the first part. */
const severalParts = (task: string) => /\bthen\b|[.;!?]\s+\S/i.test(task.replace(/["“][^"”]*["”]/g, '""').replace(/\b(?:mr|mrs|dr|st|e\.g|i\.e)\./gi, ''));

/** Where Pilot itself is usually started from, and system helpers: never worked in by accident. */
const OWN_APPS = /^(terminal|iterm2?|warp|ghostty|kitty|alacritty|wezterm|hyper|claude|code|visual studio code|cursor|zed|cuadriver|loginwindow|usernotificationcenter|notificationcenter|control center|dock|coreservicesuiagent)$/i;

/** The app in front (not the terminal Pilot was started from). */
function frontApp(sensor: Sensor): string {
  for (let i = sensor.events.length - 1; i >= 0; i--) {
    const e = sensor.events[i];
    if (e.t === 'app' && e.name && !OWN_APPS.test(e.name)) return e.name;
  }
  return 'Finder';
}
