import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { onLines } from '../src/lines.ts';

test('messages end at a new line only, also when they arrive in pieces', async () => {
  const s = new PassThrough(), got: unknown[] = [];
  onLines(s, (l) => got.push(JSON.parse(l)));
  const msg = Buffer.from(`${JSON.stringify({ v: 'width = 10; cube(); é 🙂' })}\n{"b":2}\n{"c"`);
  for (let i = 0; i < msg.length; i += 7) s.write(msg.subarray(i, i + 7)); // cuts characters in half on purpose
  s.write(':3}\n');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, [{ v: 'width = 10; cube(); é 🙂' }, { b: 2 }, { c: 3 }]);
});
