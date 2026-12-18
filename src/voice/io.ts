// Audio in/out. VoiceIO drives the Swift helper (mic with echo cancellation + speech out
// through the same engine). FileMic replays WAV files as if spoken, for tests and demos.
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const DEFAULT_VOICE_BIN = fileURLToPath(new URL('../../sensor/.build/release/pilot-voice', import.meta.url));

export class VoiceIO extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private activeId = 0;
  lastSpoken: { text: string; at: number } | null = null;
  echoCancel = false;

  get speaking() {
    return this.activeId !== 0;
  }

  async start(o: { mic: boolean; mute: boolean; bin?: string }): Promise<void> {
    const bin = o.bin ?? DEFAULT_VOICE_BIN;
    if (!existsSync(bin)) throw new Error(`voice helper not built: run "npm run build:sensor" (looked for ${bin})`);
    const args = [...(o.mic ? [] : ['--no-mic']), ...(o.mute ? ['--mute'] : [])];
    this.proc = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      let e: any;
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      if (e.t === 'mic') this.emit('mic', e.pcm);
      else {
        if ((e.t === 'spoken' && e.id === this.activeId) || e.t === 'stopped') this.activeId = 0;
        if (e.t === 'ready') this.echoCancel = !!e.vp;
        this.emit(e.t, e);
      }
    });
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('voice helper did not start (microphone permission?)')), 8000);
      this.once('ready', () => {
        clearTimeout(t);
        resolve();
      });
      this.proc!.once('exit', (code) => {
        clearTimeout(t);
        reject(new Error(`voice helper exited (${code})`));
      });
    });
  }

  private send(o: object) {
    this.proc?.stdin.write(JSON.stringify(o) + '\n');
  }

  /** Speak; resolves when playback finishes or is cut off. */
  say(text: string, voice?: string): Promise<{ firstAudioMs: number; audioS: number; interrupted: boolean }> {
    const id = this.nextId++;
    this.activeId = id;
    this.lastSpoken = { text, at: Date.now() };
    return new Promise((resolve) => {
      let first = 0;
      const onSpeaking = (e: any) => {
        if (e.id === id) first = e.first_audio_ms ?? 0;
      };
      const finish = (interrupted: boolean, audioS = 0) => {
        this.off('speaking', onSpeaking);
        this.off('spoken', onSpoken);
        this.off('stopped', onStopped);
        if (this.lastSpoken) this.lastSpoken.at = Date.now(); // echo window counts from the end of speech
        resolve({ firstAudioMs: first, audioS, interrupted });
      };
      const onSpoken = (e: any) => e.id === id && finish(false, e.audio_s ?? 0);
      const onStopped = () => finish(true);
      this.on('speaking', onSpeaking);
      this.on('spoken', onSpoken);
      this.on('stopped', onStopped);
      this.send({ cmd: 'say', id, text, ...(voice ? { voice } : {}) });
    });
  }

  /** Barge-in: cut Pilot off mid-sentence. */
  stopSpeech() {
    if (this.speaking) this.send({ cmd: 'stop' });
  }

  stop() {
    this.send({ cmd: 'quit' });
    this.proc?.stdin.end();
    setTimeout(() => this.proc?.kill(), 300).unref();
  }
}

/** Plays WAV files into the recognizer at real-time pace, with silence in between, like a person talking. */
export class FileMic extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  finishedAt = 0;

  async start(items: { path: string; atMs: number }[]): Promise<void> {
    const clips = await Promise.all(items.map(async (it) => ({ atMs: it.atMs, pcm: await toPcm24k(it.path) })));
    const t0 = Date.now();
    const silence = Buffer.alloc(960);
    let cursor: { pcm: Buffer; off: number } | null = null;
    let next = 0;
    const lastEnd = Math.max(...clips.map((c) => c.atMs + (c.pcm.length / 48000) * 1000));
    this.timer = setInterval(() => {
      const now = Date.now() - t0;
      if (!cursor && next < clips.length && now >= clips[next].atMs) cursor = { pcm: clips[next++].pcm, off: 0 };
      if (cursor) {
        this.emit('mic', cursor.pcm.subarray(cursor.off, cursor.off + 960).toString('base64'));
        cursor.off += 960;
        if (cursor.off >= cursor.pcm.length) cursor = null;
      } else {
        this.emit('mic', silence.toString('base64'));
      }
      if (!this.finishedAt && next >= clips.length && !cursor && now > lastEnd) this.finishedAt = Date.now();
    }, 20);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }
}

function toPcm24k(path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-loglevel', 'error', '-i', path, '-ac', '1', '-ar', '24000', '-f', 's16le', '-']);
    const chunks: Buffer[] = [];
    p.stdout.on('data', (b: Buffer) => chunks.push(b));
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg could not read ${path}`))));
  });
}
