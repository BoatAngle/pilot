import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeSound } from '../src/listen.ts';
import { parseReply } from '../src/protocol.ts';

const rate = 22050;
const tone = (s: number, loud: number, hz = 660) => Float32Array.from({ length: s * rate }, (_, i) => loud * Math.sin((2 * Math.PI * hz * i) / rate));
const join = (...xs: Float32Array[]) => { const out = new Float32Array(xs.reduce((a, x) => a + x.length, 0)); let at = 0; for (const x of xs) { out.set(x, at); at += x.length; } return out; };

test('sound in words: music that stops halfway, silence, a bare hum', () => {
  assert.equal(describeSound(join(tone(12, 0.5), tone(18, 0)), rate, 2), 'only 12 s of sound in a file of 30.0 s, stereo; 0-12 s loud, 12-30 s silence');
  assert.equal(describeSound(tone(5, 0), rate), '5.0 s long, and completely silent');
  assert.match(describeSound(tone(8, 0.5, 60), rate), /only a low hum/);
  assert.doesNotMatch(describeSound(tone(8, 0.5), rate), /hum/);
});

test('replies: listen takes a path', () => {
  assert.deepEqual(parseReply('think: x\nlisten ~/Music/Logic/Bounces/Pilot soundtrack.wav', null).acts.map((a) => [a.do, a.text]), [['listen', '~/Music/Logic/Bounces/Pilot soundtrack.wav']]);
});
