// Ears: what is in a sound file, in words. A model that works with text can't play a song to see whether it came out.
//   node src/listen.ts <file>       prints e.g. "30.0 s, stereo. 0-12 s: loud, full. 12-30 s: silence."
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export const SOUNDS = /\.(?:wav|wave|aiff?|caf|mp3|m4a|aac|flac)$/i;

/** 16-bit samples of a WAVE file, one channel mixed down. */
function samples(b: Buffer): { x: Float32Array; rate: number; channels: number } | null {
  if (b.length < 44 || b.toString('latin1', 0, 4) !== 'RIFF') return null;
  let at = 12, ch = 1, rate = 22050;
  while (at + 8 <= b.length) {
    const id = b.toString('latin1', at, at + 4), len = b.readUInt32LE(at + 4), p = at + 8;
    if (id === 'fmt ') { ch = b.readUInt16LE(p + 2); rate = b.readUInt32LE(p + 4); if (b.readUInt16LE(p + 14) !== 16) return null; }
    if (id === 'data') {
      const n = Math.floor((Math.min(p + len, b.length) - p) / (2 * ch)), x = new Float32Array(n);
      for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < ch; c++) s += b.readInt16LE(p + (i * ch + c) * 2); x[i] = s / (32768 * ch); }
      return { x, rate, channels: ch };
    }
    at = p + len + (len % 2);
  }
  return null;
}

const level = (db: number) => (db < -55 ? 'silence' : db < -38 ? 'very quiet' : db < -24 ? 'quiet' : db < -14 ? 'medium loud' : 'loud');

/** Describe samples: the length, and stretches of the same loudness. */
export function describeSound(x: Float32Array, rate: number, channels = 1): string {
  const total = x.length / rate, step = Math.max(0.5, total / 120), parts: { from: number; to: number; is: string; high: number }[] = [];
  for (let t = 0; t < total - 1e-6; t += step) {
    const a = Math.floor(t * rate), z = Math.min(x.length, Math.floor((t + step) * rate));
    let sum = 0, diff = 0;
    for (let i = a + 1; i < z; i++) { sum += x[i] * x[i]; diff += (x[i] - x[i - 1]) ** 2; }
    const is = level(10 * Math.log10(sum / Math.max(1, z - a) + 1e-12)), high = Math.sqrt(diff / Math.max(sum, 1e-9)); // how bright it is
    const last = parts.at(-1);
    if (last && last.is === is) { last.high = (last.high * (last.to - last.from) + high * step) / (last.to - last.from + step); last.to = Math.min(total, t + step); } else parts.push({ from: t, to: Math.min(total, t + step), is, high });
  }
  // Short ups and downs inside music aren't worth a line of their own.
  for (let i = 1; i < parts.length - 1; ) if (parts[i].to - parts[i].from < Math.max(1.6, total / 25) && parts[i].is !== 'silence') { parts[i - 1].to = parts[i].to; parts.splice(i, 1); if (parts[i] && parts[i].is === parts[i - 1].is) { parts[i - 1].to = parts[i].to; parts.splice(i, 1); } } else i++;
  const s = (t: number) => (Math.abs(t - Math.round(t)) < 0.05 ? String(Math.round(t)) : t.toFixed(1));
  const low = (p: { is: string; high: number }) => (p.is !== 'silence' && p.high * rate < 900 ? ', only a low hum' : '');
  if (parts.length === 1 && parts[0].is === 'silence') return `${total.toFixed(1)} s long, and completely silent`;
  const quiet = parts.filter((p) => p.is === 'silence').reduce((a, p) => a + p.to - p.from, 0);
  const heard = quiet > 2 ? `only ${s(total - quiet)} s of sound in a file of ${total.toFixed(1)} s` : `${total.toFixed(1)} s long`;
  return `${heard}, ${channels > 1 ? 'stereo' : 'mono'}; ${parts.slice(0, 8).map((p) => `${s(p.from)}-${s(p.to)} s ${p.is}${low(p)}`).join(', ')}${parts.length > 8 ? ', …' : ''}`;
}

export function listen(file: string): string {
  const path = file.replace(/^~(?=\/)/, homedir());
  if (!SOUNDS.test(path)) throw new Error('that is not a sound file');
  const dir = mkdtempSync(join(tmpdir(), 'pilot-ears-')), wav = join(dir, 'x.wav');
  try {
    execFileSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@22050', path, wav], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120_000 });
    const s = samples(readFileSync(wav));
    if (!s) throw new Error('it cannot be read');
    return describeSound(s.x, s.rate, s.channels);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.main) { try { console.log(listen(process.argv[2] ?? '')); } catch (e) { console.error(`could not listen: ${(e as Error).message.split('\n')[0].slice(0, 160)}`); process.exit(1); } }
