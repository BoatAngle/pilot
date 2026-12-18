// The other Mac's end of the link: runs there, and lends its sensor and cua-driver to Pilot on this Mac.
//   node src/remote.ts          (started by `vm/vm.sh remote`, inside Terminal, which has the permissions)
// Listens on that Mac's own 127.0.0.1 only; Pilot reaches it through SSH. Every connection has to start with the
// one-time secret in ~/.pilot-token, then says what it wants: the sensor or the driver.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { DEFAULT_SENSOR_BIN } from './sensor.ts';

export const REMOTE_PORT = 8790;

if (import.meta.main) {
  const token = readFileSync(join(homedir(), '.pilot-token'), 'utf8').trim();
  if (token.length < 24) throw new Error('no token');
  const same = (a: string) => a.length === token.length && timingSafeEqual(Buffer.from(a), Buffer.from(token));
  let open = 0, idle = setTimeout(() => process.exit(0), 120_000);
  const server = createServer((sock) => {
    let head = '';
    sock.on('error', () => sock.destroy());
    const first = (b: Buffer) => {
      head += b.toString('utf8');
      const nl = head.indexOf('\n');
      if (nl < 0) { if (head.length > 4096) sock.destroy(); return; }
      sock.off('data', first);
      let want: { token?: string; run?: string; args?: string[] };
      try { want = JSON.parse(head.slice(0, nl)); } catch { return void sock.destroy(); }
      if (!want.token || !same(want.token)) return void sock.destroy();
      const [bin, args] = want.run === 'sensor' ? [DEFAULT_SENSOR_BIN, (want.args ?? []).filter((a) => /^--no-[a-z]+$/.test(a))] : want.run === 'driver' ? ['cua-driver', ['mcp']] : ['', []];
      if (!bin) return void sock.destroy();
      const p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'ignore'] });
      open++;
      clearTimeout(idle);
      const rest = head.slice(nl + 1);
      if (rest) p.stdin.write(rest);
      sock.pipe(p.stdin);
      p.stdout.pipe(sock);
      p.stdin.on('error', () => {});
      const end = () => {
        sock.destroy();
        p.kill();
        if (--open === 0) idle = setTimeout(() => process.exit(0), 120_000); // nobody left: go away
      };
      p.once('exit', end);
      sock.once('close', () => p.kill());
    };
    sock.on('data', first);
  });
  server.listen(REMOTE_PORT, '127.0.0.1', () => console.log(`Pilot link ready on ${REMOTE_PORT}`));
}
