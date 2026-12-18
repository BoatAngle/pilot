import type { Family } from '../types.ts';
import { norm } from '../types.ts';

const display = async (ctx: Parameters<Family['make']>[0]) => norm((await ctx.ui('Calculator')).els.find((e) => e.raw.l === 'Edit field')?.value).replace(/…$/, '');

function matches(shown: string, want: number): boolean {
  const n = Number(shown);
  if (!Number.isFinite(n)) return false;
  return Math.abs(n - want) <= Math.max(1e-6, Math.abs(want) * 1e-9);
}

export const arith: Family = {
  id: 'calculator.arith',
  app: 'Calculator',
  make(ctx) {
    const op = ctx.pick(['+', '-', '*', '/', '2step', 'pct'] as const);
    let a = ctx.int(2, 999), b = ctx.int(2, 99), c = ctx.int(2, 12);
    let want: number, prompt: string;
    switch (op) {
      case '+': want = a + b; prompt = ctx.pick([`What is ${a} plus ${b}?`, `Add ${a} and ${b}.`, `Calculate ${a} + ${b}.`]); break;
      case '-': want = a - b; prompt = ctx.pick([`What's ${a} minus ${b}?`, `Subtract ${b} from ${a}.`, `Compute ${a} − ${b}.`]); break;
      case '*': want = a * b; prompt = ctx.pick([`What is ${a} times ${b}?`, `Multiply ${a} by ${b}.`, `Calculate ${a} × ${b}.`]); break;
      case '/': a = b * ctx.int(2, 60); want = a / b; prompt = ctx.pick([`Divide ${a} by ${b}.`, `What's ${a} divided by ${b}?`, `Compute ${a} ÷ ${b}.`]); break;
      case '2step': want = (a + b) * c; prompt = ctx.pick([`Add ${a} and ${b}, then multiply the result by ${c}.`, `What is (${a} + ${b}) × ${c}?`]); break;
      default: { const p = ctx.pick([5, 10, 15, 20, 25, 50]); a = ctx.int(1, 40) * 20; want = (a * p) / 100; prompt = ctx.pick([`What is ${p}% of ${a}?`, `Work out ${p} percent of ${a}.`]); }
    }
    return {
      prompt,
      maxSteps: 6,
      tags: ['calculator', op],
      hint: op === '2step' ? 'type the first sum with =, then the second step with =, like type 12+30=*4=' : op === 'pct' ? 'type it as a product, like type 200*15/100=' : 'type the whole sum at once, ending with =',
      setup: (ctx) => ctx.quit('Calculator'),
      async check(ctx) {
        const shown = await display(ctx);
        return { ok: matches(shown, want), detail: `display ${shown}, want ${want}` };
      },
    };
  },
};

export default [arith];
