// Send replies to Pilot by hand, exactly as a model would write them, and see exactly what a model would see.
//   node gym/drive.ts --mac vm --app "Logic Pro" 'menu Track' 'click [Button:New]\ntype [Field:Name] x'     one argument = one reply
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { run } from '../src/agent.ts';
import { Remote } from '../src/machine.ts';

const { values: o, positionals: replies } = parseArgs({ allowPositionals: true, options: { mac: { type: 'string' }, app: { type: 'string', default: 'Finder' }, cap: { type: 'string', default: '3000' }, first: { type: 'boolean', default: false }, yes: { type: 'string' }, pictures: { type: 'boolean', default: false } } });
if (!o.mac) { console.error('say which Mac: --mac vm (this tool never works on your own)'); process.exit(1); }
const remotes = o.mac ? [await Remote.connect(o.mac, { overlay: false })] : [];
const cap = Number(o.cap);
let i = 0;
const r = await run({
  task: 'Copy and try things by hand.', app: o.app!, host: '', model: '', numCtx: 32768, maxSteps: replies.length + 1, pixels: true, dryRun: false, overlay: false, remotes, on: o.mac,
  runsDir: fileURLToPath(new URL('../runs', import.meta.url)), log: () => {}, ignoreUserInput: true,
  hooks: { confirm: async (q) => { const ok = !!o.yes && new RegExp(o.yes, 'i').test(q); console.log(`?? ${q} -> ${ok ? 'yes' : 'no'}`); return ok; } },
  policy: async (view, _step, last) => {
    if (last) console.log(last.text.length > cap ? `${last.text.slice(0, cap)} …(${last.text.length} chars)` : last.text);
    else if (o.first) console.log(view.render().slice(0, cap));
    if (i >= replies.length) return 'think: over\ndone over';
    const t = replies[i++].replace(/\\n/g, '\n');
    console.log(`\n< ${t.replace(/\n/g, '\n  ')}`);
    return `think: try\n${t}`;
  },
});
console.log(`\n[${r.status}, ${(r.ms / 1000).toFixed(1)} s] ${r.runDir}`);
for (const m of remotes) m.stop();
process.exit(0);
