// Show how Pilot's fast reader sees an app: node gym/snap_probe.ts <app> [--json]
import { Sensor } from '../src/sensor.ts';
const s = new Sensor();
await s.start(undefined, { pixels: false, overlay: false });
const r = (c: string, a: object, ms = 8000) => (s as any).request(c, a, 'result', ms);
const o = await r('open', { what: process.argv[2] });
console.log('open', o?.ok, o?.msg, o?.name, o?.ms, 'ms');
await new Promise((x) => setTimeout(x, 1500));
for (let i = 0; i < 3; i++) {
  const t = performance.now();
  const e = await r('snap', { pid: o.pid });
  console.log(`snap ${e?.ms} ms in sensor, ${(performance.now() - t).toFixed(0)} ms round trip, ${e?.els?.length} elements, visited ${e?.visited}, offscreen ${e?.offscreen}, truncated ${e?.truncated}, menus ${e?.menus?.length}`);
  if (i === 2) {
    console.log(JSON.stringify(e.window), JSON.stringify(e.windows));
    for (const x of e.els.slice(0, Number(process.argv[3] ?? 60))) console.log('  '.repeat(x.d) + x.r, JSON.stringify({ ...x, d: undefined, r: undefined, i: undefined }));
  }
}
s.stop();
process.exit(0);
