#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// pilot — local, change-driven computer use for macOS.
//   pilot --app Calculator "what is 12 times 34"
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { run } from './agent.ts';
import { hasModel } from './ollama.ts';
import { Remote } from './machine.ts';
import { runVoice } from './voice/session.ts';

const HELP = `Usage: pilot [--app <App name or bundle id>] "<task>"
       pilot --voice [--app <app for commands that don't name one; default: the app in front>]

Voice mode (talk to it):
  --voice                Listen on the microphone; each thing you say becomes a task
  --audio-in <f[@ms]>    Replay a recording instead of the mic (repeatable; @ms = start offset)
  --mute                 Don't play Pilot's speech (it is still generated and timed)
  --asr-model <name>     Speech recognizer on the local speech server (default: nemotron)
  --fallback-asr <name>  Re-transcribes utterances the main one returns empty (default: qwen3-asr)
  --silence-ms <n>       Pause that ends your turn (default: 500)
  --tts-voice <name>     macOS voice for Pilot's replies (default: system en-US)

Options:
  -a, --app <name>       App to start in (default: the app in front); Pilot switches apps itself when needed
  --model <name>         Ollama model (default: qwen4-pilot:r5half, env PILOT_MODEL)
  --host <url>           Ollama URL (default: http://127.0.0.1:11435, env PILOT_HOST)
  --mac <name>           Also work on this other Mac (from machines.json, e.g. vm) and copy to and from it; starts there
  --use-here             With --mac: Pilot may also use apps on this Mac (default: it only copies from and to it)
  --think-model <name>   Model that does the thinking (default: plain qwen4 when --model is a trained qwen4-pilot)
  --no-think             Never take time to think, even when stuck
  --no-notes             Don't use or write notes about apps (notes/*.md, written by the model itself)
  --num-ctx <n>          Context size; keep it fixed (default: 32768)
  --max-steps <n>        Give up after this many replies (default: 25)
  --dry-run              Show the first action without doing it
  --front <when>         always (default: Pilot works in the app in front) | auto (in the background,
                         to the front only when nothing else works) | never
  --no-pixels            Sensor without screen-change tracking
  --teach                Show where to click and what to type; you do it (works with --voice)
  --cursor <speed>       Ghost cursor before each action: off | fast (default) | normal | slow
  --no-overlay           No on-screen highlight, captions or buttons
  --accent <#hex>        Overlay colour
  --launch-arg <arg>     Extra argument when Pilot opens the app (repeatable), e.g. --user-data-dir=/tmp/profile
  --new-instance         Open a separate instance of the app (with --launch-arg: an isolated browser)
  --cdp-port <n>         Chrome-family browser Pilot launches: open DevTools on port n so clicks found by
                         sight are delivered as real page input. Requires --new-instance and a throwaway
                         --launch-arg=--user-data-dir=… (anything local can control that browser while it runs)
  -h, --help

Stop any time with Esc Esc (or Ctrl-C). Pilot asks first only when something gets sent, costs money or can't be undone.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    app: { type: 'string', short: 'a' },
    model: { type: 'string', default: process.env.PILOT_MODEL ?? 'qwen4-pilot:r5half' },
    host: { type: 'string', default: process.env.PILOT_HOST ?? 'http://127.0.0.1:11435' },
    'num-ctx': { type: 'string', default: '32768' },
    'max-steps': { type: 'string', default: '25' },
    'dry-run': { type: 'boolean', default: false },
    front: { type: 'string', default: 'always' },
    mac: { type: 'string', multiple: true },
    'no-think': { type: 'boolean', default: false },
    'think-model': { type: 'string' },
    'no-notes': { type: 'boolean', default: false },
    'use-here': { type: 'boolean', default: false },
    'no-pixels': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
    voice: { type: 'boolean', default: false },
    teach: { type: 'boolean', default: false },
    cursor: { type: 'string', default: 'fast' },
    'no-overlay': { type: 'boolean', default: false },
    accent: { type: 'string' },
    'launch-arg': { type: 'string', multiple: true },
    'new-instance': { type: 'boolean', default: false },
    'cdp-port': { type: 'string' },
    'audio-in': { type: 'string', multiple: true },
    mute: { type: 'boolean', default: false },
    'asr-model': { type: 'string', default: 'nemotron' },
    'fallback-asr': { type: 'string', default: 'qwen3-asr' },
    'silence-ms': { type: 'string', default: '500' },
    'tts-voice': { type: 'string' },
  },
});

const task = positionals.join(' ').trim();
const CURSOR_MS: Record<string, number> = { off: 0, fast: 90, normal: 220, slow: 500 };
if (!(values.cursor! in CURSOR_MS)) {
  console.error('pilot: --cursor must be off, fast, normal or slow');
  process.exit(1);
}
const overlayOpts = { overlay: !values['no-overlay'], cursorMs: CURSOR_MS[values.cursor!], teach: values.teach!, accent: values.accent };
// The default model is a trained one newcomers do not have: when it is not in the Ollama Pilot uses, fall back to
// plain qwen4 and say so once. A model the user chose (--model or PILOT_MODEL) is left alone.
const DEFAULT_MODEL = 'qwen4-pilot:r5half';
let model = values.model!;
const named = !!process.env.PILOT_MODEL || process.argv.some((a) => a === '--model' || a.startsWith('--model='));
if (!values.help && !named && model === DEFAULT_MODEL && !(await hasModel(values.host!, model))) {
  model = 'qwen4:latest';
  console.log(`pilot: ${DEFAULT_MODEL} is not in Ollama at ${values.host!}; using ${model} instead`);
}
const launch = { args: values['launch-arg'] ?? [], newInstance: values['new-instance']! };
if (values['cdp-port']) {
  if (!launch.newInstance || !launch.args.some((a) => a.startsWith('--user-data-dir='))) {
    console.error('pilot: --cdp-port needs --new-instance and --launch-arg=--user-data-dir=<throwaway folder>, so your real browser profile is never exposed');
    process.exit(1);
  }
  launch.args.push(`--remote-debugging-port=${Number(values['cdp-port'])}`);
}
if (values.voice || values['audio-in']?.length) {
  const audioIn = (values['audio-in'] ?? []).map((spec) => {
    const m = spec.match(/^(.*?)(?:@(\d+))?$/)!;
    return { path: m[1], atMs: Number(m[2] ?? 0) };
  });
  try {
    const tasks = await runVoice({
      host: values.host!, model, numCtx: Number(values['num-ctx']), maxSteps: Number(values['max-steps']),
      runsDir: fileURLToPath(new URL('../runs', import.meta.url)), log: (s) => console.log(s),
      app: values.app, asrModel: values['asr-model']!, fallbackAsr: values['fallback-asr'] || undefined, silenceMs: Number(values['silence-ms']),
      mute: values.mute!, ttsVoice: values['tts-voice'], pixels: !values['no-pixels'],
      audioIn: audioIn.length ? audioIn : undefined,
      ...overlayOpts,
    });
    for (const t of tasks) {
      console.log(`  · "${t.said}" → ${t.app}: ${t.status} (${t.summary}) | transcript ${t.speechEndToTranscriptMs} ms, first action ${t.speechEndToFirstActionMs ?? '–'} ms after you stopped, total ${(t.totalMs / 1000).toFixed(1)} s${t.warmed ? ', warmed' : ''}`);
    }
    process.exit(0);
  } catch (e) {
    console.error(`pilot: ${(e as Error).message}`);
    process.exit(1);
  }
}
if (!['auto', 'always', 'never'].includes(values.front!)) {
  console.error('pilot: --front must be auto, always or never');
  process.exit(1);
}
if (values.help || !task) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}

try {
  const t0 = performance.now();
  const remotes: Remote[] = [];
  for (const name of values.mac ?? []) remotes.push(await Remote.connect(name, { pixels: !values['no-pixels'], overlay: !values['no-overlay'] }));
  const r = await run({
    remotes,
    on: remotes[0]?.name,
    useHere: values['use-here']!,
    rethink: !values['no-think'],
    thinkModel: values['think-model'] ?? (model.startsWith('qwen4-pilot') ? 'qwen4:latest' : undefined),
    notesDir: values['no-notes'] ? null : fileURLToPath(new URL('../notes', import.meta.url)),
    task,
    app: values.app ?? '',
    host: values.host!,
    model,
    numCtx: Number(values['num-ctx']),
    maxSteps: Number(values['max-steps']),
    dryRun: values['dry-run']!,
    pixels: !values['no-pixels'],
    ...overlayOpts,
    launch,
    front: values.front as 'auto' | 'always' | 'never',
    runsDir: fileURLToPath(new URL('../runs', import.meta.url)),
    log: (s) => console.log(s),
  });
  for (const m of remotes) m.stop();
  const med = (xs: number[]) => (xs.length ? Math.round([...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]) : 0);
  console.log(
    `■ ${r.status.toUpperCase()} after ${r.actions} action(s) in ${r.steps} replies, ${((performance.now() - t0) / 1000).toFixed(1)}s — ${r.summary || 'no summary'}\n` +
      `  median model first token ${med(r.modelFirstTokenMs)}ms · median step ${med(r.stepMs)}ms · trace: ${r.runDir}/trace.jsonl`,
  );
  process.exit(r.status === 'done' ? 0 : 2);
} catch (e) {
  console.error(`pilot: ${(e as Error).message}`);
  process.exit(1);
}
