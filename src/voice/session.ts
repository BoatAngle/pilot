// Voice mode: talk to Pilot. One long-lived session holds the mic, the speech recognizer,
// the UI driver and the sensor; each spoken command becomes an agent run.
//
//   you start talking  -> Pilot stops speaking (barge-in), a running task holds before its next step,
//                         and if idle it reads the front app and warms the model's cache
//   you stop talking   -> transcript (~0.5 s) -> new task | redirect of the running task | stop | yes/no
import { CuaDriver } from '../cua.ts';
import { prepare, run } from '../agent.ts';
import type { AgentEvent, Prepared } from '../agent.ts';
import { checkHost } from '../ollama.ts';
import { Sensor } from '../sensor.ts';
import { findAppMention, forSpeech, isEcho, isStop, normalize, yesNo } from './intents.ts';
import { FileMic, VoiceIO } from './io.ts';
import { RealtimeASR } from './realtime.ts';

// Where Pilot itself is usually started from: never the target of "this app".
const SELF_APPS = /^(terminal|iterm2?|warp|ghostty|kitty|alacritty|wezterm|hyper|claude|code|visual studio code|cursor|zed)$/i;

export type VoiceOpts = {
  host: string;
  model: string;
  numCtx: number;
  maxSteps: number;
  runsDir: string;
  log: (s: string) => void;
  app?: string; // target for commands that don't name an app (default: the app in front)
  asrModel: string;
  fallbackAsr?: string; // used when the main recognizer returns nothing (short words)
  silenceMs: number;
  mute: boolean;
  ttsVoice?: string;
  pixels: boolean;
  audioIn?: { path: string; atMs: number }[]; // replay recordings instead of the mic
  overlay?: boolean;
  cursorMs?: number;
  teach?: boolean;
  accent?: string;
  exitWhenIdleMs?: number;
};

export type TaskLog = {
  said: string;
  app: string;
  status: string;
  summary: string;
  speechEndToTranscriptMs: number;
  speechEndToFirstActionMs: number | null;
  totalMs: number;
  warmed: boolean;
};

export async function runVoice(o: VoiceOpts): Promise<TaskLog[]> {
  const hostErr = await checkHost(o.host, o.model);
  if (hostErr) throw new Error(`${hostErr}. Start the pilot's Ollama with scripts/pilot-ollama.sh.`);
  const llm = { host: o.host, model: o.model, numCtx: o.numCtx };
  const fileMode = !!o.audioIn?.length;

  const cua = new CuaDriver();
  const sensor = new Sensor();
  const asr = new RealtimeASR();
  const voice = new VoiceIO();
  const fileMic = fileMode ? new FileMic() : null;
  await Promise.all([cua.start(), sensor.start(undefined, { pixels: o.pixels, overlay: o.overlay !== false }), asr.connect({ model: o.asrModel, silenceMs: o.silenceMs, fallbackModel: o.fallbackAsr })]);
  await voice.start({ mic: !fileMode, mute: o.mute });
  if (!sensor.killSwitch) o.log('  ! kill switch unavailable (Ctrl-C still works)');
  if (!fileMode && !voice.echoCancel) o.log('  ! no echo cancellation on this audio device: use headphones so Pilot does not hear itself');

  const apps = await cua.call('list_apps', {});
  const appNames: string[] = (apps.data?.apps ?? []).map((a: any) => a.name).filter(Boolean);
  let lastFront: string | null = null;
  sensor.on('app', (e: any) => {
    if (e.name && !SELF_APPS.test(e.name)) lastFront = e.name;
  });
  const runningFront = (apps.data?.apps ?? []).find((a: any) => a.active && !SELF_APPS.test(a.name));
  if (runningFront) lastFront = runningFront.name;

  const tasks: TaskLog[] = [];
  let active: { abort: AbortController; inbox: string[]; done: Promise<void> } | null = null;
  let confirming: ((said: string) => void) | null = null;
  let prepared: Promise<Prepared | null> | null = null;
  let hold: Promise<void> | null = null;
  let releaseHold: (() => void) | null = null;
  let lastActivity = Date.now();
  let userTalking = false; // between speech_started and its transcript

  const say = (text: string) => {
    o.log(`🔊 ${text}`);
    return voice.say(text, o.ttsVoice);
  };
  const appGuess = () => o.app ?? lastFront ?? null; // --app wins; otherwise the app you're using
  const release = () => {
    releaseHold?.();
    releaseHold = null;
    hold = null;
  };

  // Audio: mic (or recordings) -> recognizer.
  const feed = (b64: string) => asr.append(b64);
  if (fileMic) fileMic.on('mic', feed);
  else voice.on('mic', feed);

  sensor.on('kill', () => {
    if (!active && voice.speaking) voice.stopSpeech();
  });

  asr.on('speech_stopped', () => o.log('   (you stopped talking)'));
  asr.on('server_error', (m: string) => o.log(`  ! speech server: ${m}`));
  asr.on('closed', () => o.log('  ! speech server connection closed'));
  voice.on('error', (e: any) => o.log(`  ! voice: ${e.msg}`));
  asr.on('speech_started', () => {
    lastActivity = Date.now();
    userTalking = true;
    o.log('🎙  listening…');
    if (!active) sensor.caption('Listening…', 'listen');
    if (voice.speaking) voice.stopSpeech(); // barge-in: you talk, Pilot goes quiet
    if (!hold) {
      hold = new Promise<void>((resolve) => {
        releaseHold = resolve;
        setTimeout(resolve, 10_000).unref();
      });
    }
    if (!active && !confirming && !prepared) {
      const app = appGuess();
      if (app) {
        prepared = prepare(cua, sensor, app, llm, o.runsDir).catch((e) => {
          o.log(`  ! could not read ${app}: ${(e as Error).message}`);
          return null;
        });
      }
    }
  });

  asr.on('transcript', (text: string, latencyMs: number, via: string) => {
    lastActivity = Date.now();
    userTalking = false;
    if (!text || isEcho(text, voice.lastSpoken)) {
      release();
      return;
    }
    if (!active) sensor.caption(`“${text}”`, 'listen', { hideMs: 2500 });
    o.log(`🗣  "${text}"   [transcript ${latencyMs} ms after you stopped${via === 'fallback' ? ', via fallback recognizer' : ''}]`);
    if (confirming) {
      const answer = confirming;
      confirming = null;
      answer(text);
      release();
      return;
    }
    if (active) {
      if (isStop(text)) active.abort.abort('you said stop');
      else active.inbox.push(text); // redirect: picked up before the next step
      release();
      return;
    }
    release();
    if (isStop(text)) {
      void say('Okay.');
      prepared = null;
      return;
    }
    startTask(text, latencyMs);
  });

  async function voiceConfirm(question: string, signal?: AbortSignal): Promise<boolean> {
    let answeredElsewhere = false;
    signal?.addEventListener('abort', () => {
      // Someone clicked Allow / Don't on screen: stop asking out loud.
      answeredElsewhere = true;
      voice.stopSpeech();
      if (confirming) {
        const f = confirming;
        confirming = null;
        f('');
      }
    });
    const spoken = question.startsWith('Allow: ')
      ? `This will ${forSpeech(question.slice(7).replace(/\?$/, ''))}. Should I go ahead?`
      : question;
    const answer = new Promise<string>((resolve) => {
      confirming = resolve;
      setTimeout(() => {
        if (confirming === resolve) {
          confirming = null;
          resolve('');
        }
      }, 20_000).unref();
    });
    await say(spoken);
    let said = await answer;
    if (answeredElsewhere) return false; // the race already has its answer
    let v = yesNo(said);
    if (v === null) {
      o.log(`   answer: "${said}" → unclear, asking again`);
      const again = new Promise<string>((resolve) => {
        confirming = resolve;
        setTimeout(() => {
          if (confirming === resolve) {
            confirming = null;
            resolve('');
          }
        }, 12_000).unref();
      });
      await say('Sorry, yes or no?');
      said = await again;
      v = yesNo(said);
    }
    o.log(`   answer: "${said}" → ${v ?? 'unclear, treated as no'}`);
    return v === 'yes';
  }

  function startTask(text: string, transcriptMs: number) {
    const named = findAppMention(text, appNames);
    const app = named ?? appGuess();
    const prep = prepared;
    prepared = null;
    if (!app) {
      void say("Which app should I use? Say it again with the app's name.");
      return;
    }
    const abort = new AbortController();
    const inbox: string[] = [];
    const spokeEnd = asr.speechStoppedAt;
    let firstAction: number | null = null;
    void say('On it.');
    const narrate = (e: AgentEvent) => {
      if ((e.kind === 'step' || e.kind === 'point') && firstAction === null) firstAction = Date.now() - spokeEnd;
      if (e.kind === 'point') void say(e.text.replace(/[“”]/g, '')); // teach mode: say what to do
    };
    const t0 = Date.now();
    const done = (async () => {
      let pre = prep ? await prep : null;
      if (pre && named && normalize(pre.app) !== normalize(named)) pre = null; // you named a different app
      const r = await run({
        task: text, app, host: o.host, model: o.model, numCtx: o.numCtx, maxSteps: o.maxSteps,
        pixels: o.pixels, dryRun: false, runsDir: o.runsDir, log: o.log,
        cua, sensorInstance: sensor, prepared: pre ?? undefined,
        overlay: o.overlay, cursorMs: o.cursorMs, teach: o.teach, accent: o.accent,
        hooks: {
          confirm: voiceConfirm,
          hold: () => hold ?? Promise.resolve(),
          inbox: () => inbox.splice(0),
          onEvent: narrate,
          signal: abort.signal,
        },
      });
      tasks.push({
        said: text, app: pre?.app ?? app, status: r.status, summary: r.summary,
        speechEndToTranscriptMs: transcriptMs, speechEndToFirstActionMs: firstAction, totalMs: Date.now() - t0, warmed: !!pre,
      });
      o.log(`■ ${r.status.toUpperCase()} — ${r.summary}${firstAction !== null ? `   [you stopped talking → first action ${firstAction} ms]` : ''}`);
      if (r.status === 'done') await say(forSpeech(r.summary));
      else if (r.status === 'fail') await say(`I couldn't do that. ${forSpeech(r.summary)}`);
      else if (r.summary.startsWith('you declined')) await say("Okay, I won't.");
      else if (r.status === 'stopped') await say('Stopped.');
      else await say('I ran out of steps.');
    })()
      .catch(async (e) => {
        o.log(`pilot: ${(e as Error).message}`);
        await say('Something went wrong.');
      })
      .finally(() => {
        active = null;
        lastActivity = Date.now();
      });
    active = { abort, inbox, done };
  }

  o.log(fileMode ? `▶ voice (replaying ${o.audioIn!.length} recording(s))` : '▶ voice: listening. Say what to do. Esc Esc stops a task, Ctrl-C quits.');
  if (fileMic) await fileMic.start(o.audioIn!);

  await new Promise<void>((resolve) => {
    process.once('SIGINT', () => resolve());
    if (fileMode) {
      const idle = o.exitWhenIdleMs ?? 3000;
      const t = setInterval(() => {
        const now = Date.now();
        const quiet = !active && !confirming && !voice.speaking && !userTalking && now - lastActivity > idle;
        if (fileMic!.finishedAt && now - fileMic!.finishedAt > idle && quiet) {
          clearInterval(t);
          resolve();
        }
      }, 200);
    }
  });

  const running = active as { abort: AbortController; done: Promise<void> } | null; // assigned in callbacks
  running?.abort.abort('quitting');
  await running?.done;
  fileMic?.stop();
  asr.close();
  voice.stop();
  sensor.stop();
  cua.stop();
  return tasks;
}
