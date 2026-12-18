// Streaming speech recognition via the local speech server's OpenAI-Realtime-style socket.
// Server-side VAD decides when you started and stopped talking; nemotron transcribes.
// Measured: speech end -> speech_stopped ~0.3 s (with 400 ms silence), transcript ~0.25 s later.
import { EventEmitter } from 'node:events';

export type AsrOpts = {
  /** Re-transcribe with this model when the main one returns nothing (nemotron drops a bare "No."). */
  fallbackModel?: string;
  url?: string; // ws://127.0.0.1:8080/v1/realtime
  model?: string; // nemotron (fast, accurate); parakeet-tdt mis-transcribes on this server
  silenceMs?: number; // how long a pause ends your turn
  prefixMs?: number;
};

export class RealtimeASR extends EventEmitter {
  private ws: WebSocket | null = null;
  private httpBase = 'http://127.0.0.1:8080';
  private fallbackModel: string | null = null;
  // Last ~30 s of audio sent (PCM16 24 kHz), so an utterance can be re-transcribed.
  private ring: Buffer[] = [];
  private segment: Buffer | null = null;
  speechStartedAt = 0;
  speechStoppedAt = 0;

  async connect(o: AsrOpts = {}): Promise<void> {
    const url = o.url ?? 'ws://127.0.0.1:8080/v1/realtime';
    this.httpBase = url.replace(/^ws/, 'http').replace(/\/v1\/realtime.*$/, '');
    this.fallbackModel = o.fallbackModel ?? null;
    const ws = new WebSocket(url);
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`speech server did not answer at ${url}`)), 5000);
      ws.onopen = () => {
        clearTimeout(t);
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(t);
        reject(new Error(`cannot connect to speech server at ${url} (is speech-server running?)`));
      };
    });
    ws.onmessage = (m) => this.onEvent(JSON.parse(String(m.data)));
    ws.onclose = () => this.emit('closed');
    const updated = new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('speech server did not confirm the session settings')), 5000);
      this.once('session_updated', () => {
        clearTimeout(t);
        resolve();
      });
      this.once('server_error', (msg: string) => {
        clearTimeout(t);
        reject(new Error(msg));
      });
    });
    ws.send(
      JSON.stringify({
        type: 'session.update',
        session: {
          input_audio_format: 'pcm16', // 24 kHz mono
          input_audio_transcription: { model: o.model ?? 'nemotron' },
          turn_detection: { type: 'server_vad', silence_duration_ms: o.silenceMs ?? 500, prefix_padding_ms: o.prefixMs ?? 300 },
        },
      }),
    );
    await updated;
    if (this.fallbackModel) {
      // Load the fallback model now; its first use can take many seconds.
      await this.transcribe(Buffer.alloc(24000), this.fallbackModel).catch(() => '');
    }
  }

  /** One-shot transcription of PCM16 24 kHz audio over HTTP. */
  async transcribe(pcm: Buffer, model: string): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(wav24k(pcm))], { type: 'audio/wav' }), 'utterance.wav');
    form.append('model', model);
    const r = await fetch(`${this.httpBase}/v1/audio/transcriptions`, { method: 'POST', body: form, signal: AbortSignal.timeout(15_000) });
    return String((await r.json()).text ?? '').trim();
  }

  private onEvent(e: any) {
    switch (e.type) {
      case 'session.updated':
        this.emit('session_updated');
        break;
      case 'input_audio_buffer.speech_started':
        this.speechStartedAt = Date.now();
        this.emit('speech_started');
        break;
      case 'input_audio_buffer.speech_stopped': {
        this.speechStoppedAt = Date.now();
        // Audio is sent in real time, so the utterance is the tail of the ring: its length plus margin.
        const ms = this.speechStoppedAt - this.speechStartedAt + 900;
        this.segment = tail(this.ring, Math.ceil((ms / 1000) * 48000));
        this.emit('speech_stopped');
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const text = String(e.transcript ?? '').trim();
        if (!text && this.fallbackModel && this.segment) {
          const seg = this.segment;
          this.segment = null;
          this.transcribe(seg, this.fallbackModel)
            .catch(() => '')
            .then((t) => this.emit('transcript', t, Date.now() - this.speechStoppedAt, 'fallback'));
        } else {
          this.emit('transcript', text, Date.now() - this.speechStoppedAt, 'main');
        }
        break;
      }
      case 'error':
        this.emit('server_error', e.error?.message ?? 'speech server error');
        break;
      // response.* events only echo the transcript; Pilot answers through its own agent.
    }
  }

  /** 20 ms of PCM16 mono 24 kHz, base64. */
  append(b64: string) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: b64 }));
    this.ring.push(Buffer.from(b64, 'base64'));
    if (this.ring.length > 1500) this.ring.splice(0, this.ring.length - 1500); // 30 s of 20 ms frames
  }

  close() {
    this.ws?.close();
    this.ws = null;
  }
}

function tail(chunks: Buffer[], bytes: number): Buffer {
  const all = Buffer.concat(chunks);
  return all.subarray(Math.max(0, all.length - bytes));
}

/** Minimal WAV container for PCM16 mono 24 kHz. */
export function wav24k(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(24000, 24);
  h.writeUInt32LE(48000, 28); // byte rate
  h.writeUInt16LE(2, 32); // block align
  h.writeUInt16LE(16, 34); // bits
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
