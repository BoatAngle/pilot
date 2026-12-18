import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findAppMention, forSpeech, isEcho, isStop, yesNo } from '../src/voice/intents.ts';
import { wav24k } from '../src/voice/realtime.ts';

test('a bare stop stops; "stop, do X instead" is a redirect', () => {
  for (const s of ['Stop.', 'stop it', 'Cancel that!', 'never mind', 'Please stop', 'wait']) assert.equal(isStop(s), true, s);
  for (const s of ['Stop. Actually, multiply it by three instead.', 'stop the timer in Clock', 'cancel my 3pm meeting']) assert.equal(isStop(s), false, s);
});

test('yes/no answers: any no wins, unclear is null', () => {
  assert.equal(yesNo('Yes, go ahead.'), 'yes');
  assert.equal(yesNo('Yeah do it'), 'yes');
  assert.equal(yesNo('No.'), 'no');
  assert.equal(yesNo("Yes— no wait, don't"), 'no');
  assert.equal(yesNo('Hmm, what does it say?'), null);
});

test('apps are only picked when named with a cue', () => {
  const apps = ['Calculator', 'Notes', 'Home', 'Mail', 'Safari', 'Visual Studio Code'];
  assert.equal(findAppMention('Use the calculator to compute 56 times 78', apps), 'Calculator');
  assert.equal(findAppMention('in Notes, make a list', apps), 'Notes');
  assert.equal(findAppMention('open safari and search for flights', apps), 'Safari');
  assert.equal(findAppMention('go home and make a note', apps), null);
  assert.equal(findAppMention('compute 5 plus 5', apps), null);
});

test('echo of our own speech is recognised, real speech is not', () => {
  const said = { text: 'Done. Fifty six times seventy eight is four thousand three hundred sixty eight.', at: 1000 };
  assert.equal(isEcho('fifty six times seventy eight is four thousand', said, 2000), true);
  assert.equal(isEcho('now divide it by two', said, 2000), false);
  assert.equal(isEcho('fifty six times seventy eight', said, 60_000), false); // long after: not an echo
});

test('speech text drops UI jargon', () => {
  assert.equal(forSpeech('Calculator shows [StaticText:Edit field] = "4,368"'), 'Calculator shows Edit field = 4,368');
});

test('fallback audio is wrapped as a valid 24 kHz mono WAV', () => {
  const w = wav24k(Buffer.alloc(4800)); // 100 ms
  assert.equal(w.toString('ascii', 0, 4), 'RIFF');
  assert.equal(w.toString('ascii', 8, 12), 'WAVE');
  assert.equal(w.readUInt32LE(24), 24000);
  assert.equal(w.readUInt16LE(22), 1);
  assert.equal(w.readUInt32LE(40), 4800);
  assert.equal(w.length, 44 + 4800);
});
