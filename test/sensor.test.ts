import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Sensor } from '../src/sensor.ts';

test('a sensor that dies is started again, and stays off once it was stopped', async () => {
  // A stand-in: answers "peek", and dies when asked to "boom". It never touches this Mac.
  const bin = join(mkdtempSync(join(tmpdir(), 'sensor-')), 'fake');
  writeFileSync(bin, `#!${process.execPath}\nprocess.stdout.write('{"t":"ready","part":"kill_switch","ts":1}\\n');\nrequire('readline').createInterface({input:process.stdin}).on('line',(l)=>{const c=JSON.parse(l);if(c.cmd==='boom'||c.cmd==='quit')process.exit(1);if(c.cmd==='peek')process.stdout.write(JSON.stringify({t:'result',req:c.req,ok:true,value:String(process.pid),ts:Date.now()})+'\\n');});\n`);
  chmodSync(bin, 0o755);
  const s = new Sensor();
  await s.start(bin, { pixels: false });
  const first = (await s.peek(1)).value;
  (s as unknown as { send: (c: object) => void }).send({ cmd: 'boom' });
  let second: string | undefined;
  for (let i = 0; i < 20 && !second; i++) { await new Promise((r) => setTimeout(r, 150)); second = (await s.peek(1)).value; }
  assert.ok(first && second && first !== second);
  s.stop();
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await s.peek(1)).ok, false);
});
