// Let the local model do a job on the command line of the practice VM, from a written brief.
//   node vm/worker.ts vm/jobs/release.md [--dir '~/release'] [--steps 80] [--model qwen4:latest]
// Every command runs in the VM (through vm/vm.sh), never on this Mac. Progress goes to runs/worker-<time>.log.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const HERE = new URL('.', import.meta.url).pathname;
const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: 'string', default: '~/release' },
    steps: { type: 'string', default: '80' },
    model: { type: 'string', default: process.env.PILOT_WORKER_MODEL ?? 'qwen4:latest' },
    host: { type: 'string', default: process.env.PILOT_HOST ?? 'http://127.0.0.1:11435' },
    think: { type: 'string', default: 'low' }, // false | low | high
  },
});
if (!positionals[0]) { console.error('usage: node vm/worker.ts <brief.md> [--dir ~/release] [--steps 80]'); process.exit(1); }
const brief = readFileSync(positionals[0], 'utf8');
mkdirSync(`${HERE}../runs`, { recursive: true });
const logFile = `${HERE}../runs/worker-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
const log = (s: string) => { appendFileSync(logFile, s + '\n'); console.log(s); };

const SYSTEM = `You do a job on a Mac's command line (zsh), one command at a time, following a written brief.
Every reply is exactly this: one line starting with "think:" (what you do now and why, at most 20 words), then either
- one command in a \`\`\`sh block (several lines are fine; they run as one script), or
- when every part of the brief is done and checked, a line starting with "done:" and a short summary.
Each command runs in a new shell that starts in ${o.dir}. You then get its output and exit code.
Write files with heredocs (cat > file <<'EOF' ... EOF). Look before you change things, and check your work.`;

/** Run one command in the VM, in the job's folder. Output is kept short: the start and the end. */
function run(cmd: string): string {
  const r = spawnSync(`${HERE}vm.sh`, ['ssh', `mkdir -p ${o.dir} && cd ${o.dir} && zsh -s`], { input: `setopt nonomatch\n${cmd}\n`, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 << 20 });
  let out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd();
  if (out.length > 3500) out = `${out.slice(0, 1200)}\n… (${out.length - 3000} characters left out) …\n${out.slice(-1800)}`;
  const code = r.error ? `did not finish: ${r.error.message}` : `exit code ${r.status}`;
  return `${out || '(no output)'}\n[${code}]`;
}

async function ask(messages: { role: string; content: string }[]): Promise<string> {
  const think = o.think === 'false' ? false : o.think;
  const res = await fetch(`${o.host}/api/chat`, {
    method: 'POST',
    body: JSON.stringify({ model: o.model, messages, stream: false, think, options: { temperature: 0.2, num_ctx: 65536, num_predict: 6000 } }),
  });
  if (!res.ok) throw new Error(`Ollama: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { message?: { content?: string } }).message?.content ?? '';
}

const start = [{ role: 'system', content: SYSTEM }, { role: 'user', content: `The brief:\n\n${brief}` }];
const turns: { role: string; content: string }[] = [];
log(`job ${positionals[0]} in the VM's ${o.dir}, model ${o.model}, at most ${o.steps} steps`);
for (let step = 1; step <= Number(o.steps); step++) {
  // The brief stays; of the work so far, the most recent part (a long job would not fit otherwise).
  const reply = await ask([...start, ...turns.slice(-40)]);
  turns.push({ role: 'assistant', content: reply });
  const think = reply.match(/^think:.*$/im)?.[0] ?? '';
  const cmd = reply.match(/```(?:sh|zsh|bash|shell)?\n([\s\S]*?)```/)?.[1]?.trim();
  const done = reply.match(/^done:([\s\S]*)$/im)?.[1]?.trim();
  log(`\n#${step} ${think}`);
  if (cmd) {
    log(cmd.split('\n').map((l) => `  $ ${l}`).join('\n'));
    const out = run(cmd);
    log(out.split('\n').map((l) => `  | ${l}`).join('\n'));
    turns.push({ role: 'user', content: out });
  } else if (done) {
    log(`DONE: ${done}`);
    process.exit(0);
  } else {
    turns.push({ role: 'user', content: 'Reply as agreed: a "think:" line, then one ```sh block, or "done:" when the whole brief is done.' });
  }
}
log(`\nstopped: ${o.steps} steps used up`);
process.exit(2);
