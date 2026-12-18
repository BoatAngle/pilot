// Save raw screen reads from several apps (VM only), as fixtures for the view tests.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { Sensor } from '../src/sensor.ts';
if (process.env.PILOT_GYM_VM !== '1') throw new Error('VM only');
const s = new Sensor();
await s.start(undefined, { pixels: false, overlay: false });
const r = (c: string, a: object, ms = 8000) => (s as any).request(c, a, 'result', ms);
const sleep = (ms: number) => new Promise((x) => setTimeout(x, ms));
mkdirSync('/tmp/fix', { recursive: true });
const save = async (name: string, pid: number) => {
  let e: any;
  for (let i = 0; i < 3; i++) { e = await r('snap', { pid }); await sleep(150); }
  writeFileSync(`/tmp/fix/${name}.json`, JSON.stringify(e));
  console.log(name, e?.ms, 'ms', e?.els?.length, 'els', e?.window?.title, 'offscreen', e?.offscreen, 'visited', e?.visited);
};
const server = createServer((q, res) => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(readFileSync('gym/web/gym.html')));
server.listen(8899, '127.0.0.1');
const b64 = (d: object) => encodeURIComponent(Buffer.from(JSON.stringify(d)).toString('base64'));
const url = (scene: string, d: object) => `http://127.0.0.1:8899/gym.html?scene=${scene}&d=${b64(d)}`;
const people = [['Maya Chen', '555-201-3344', 'Austin', 'Sales'], ['Liam Okafor', '555-777-1212', 'Denver', 'Design'], ['Sofia Rossi', '555-321-9090', 'Boston', 'Support']].map(([name, phone, city, team]) => ({ name, phone, city, team }));
const scenes: [string, string][] = [
  ['signup', url('signup', { countries: ['Canada', 'Mexico', 'Chile'] })],
  ['contacts', url('contacts', { people })],
  ['mail', url('mail', { msgs: [{ from: 'Maya Chen', subject: 'Quarterly report', body: 'Hi' }, { from: 'Omar Kim', subject: 'Lunch on Friday?', body: 'Yo' }] })],
  ['shop', url('shop', { products: [{ name: 'Oat milk', cat: 'Dairy', price: 3.2 }, { name: 'Bagels', cat: 'Bakery', price: 4.1 }] })],
  ['settings', url('settings', {})],
];
rmSync('/tmp/fixprof', { recursive: true, force: true });
for (const [name, u] of scenes) {
  const sa = await r('open', { what: u, with: 'Safari' });
  await sleep(1500);
  await save(`safari-${name}`, sa.pid);
}
execFileSync('open', ['-g', '-na', 'Google Chrome', '--args', '--user-data-dir=/tmp/fixprof', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', scenes[0][1]]);
await sleep(4000);
const pid = Number(execFileSync('pgrep', ['-f', 'MacOS/Google Chrome .*user-data-dir=/tmp/fixprof'], { encoding: 'utf8' }).split('\n')[0]);
await save('chrome-signup', pid);
execFileSync('pkill', ['-f', 'user-data-dir=/tmp/fixprof']);
mkdirSync('/tmp/fixdir/Taxes', { recursive: true });
for (const f of ['notes.txt', 'budget.csv', 'recipe.txt']) writeFileSync(`/tmp/fixdir/${f}`, `line one of ${f}\nline two\n`);
const fi = await r('open', { what: '/tmp/fixdir' });
await sleep(1500);
await save('finder', fi.pid);
const te = await r('open', { what: '/tmp/fixdir/notes.txt', with: 'TextEdit' });
await sleep(1200);
await save('textedit', te.pid);
const ss = await r('open', { what: 'x-apple.systempreferences:com.apple.Appearance-Settings.extension' });
console.log('settings url', ss?.ok, ss?.msg);
const sy = await r('open', { what: 'System Settings' });
await sleep(2000);
await save('syssettings', sy.pid);
const no = await r('open', { what: 'Notes' });
await sleep(1500);
await save('notes', no.pid);
s.stop(); server.close();
process.exit(0);
