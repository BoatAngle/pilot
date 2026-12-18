// The first nine practice pages (gym/web/gym.html).
import type { Ctx, Family } from '../types.ts';
import { esc, same } from '../types.ts';
import { webVariant } from './webkit.ts';

export const FIRST = ['Maya', 'Liam', 'Sofia', 'Noah', 'Aisha', 'Lucas', 'Elena', 'Omar', 'Hana', 'Diego', 'Priya', 'Jonas', 'Chloe', 'Kenji', 'Zara', 'Mateo'];
export const LAST = ['Chen', 'Okafor', 'Rossi', 'Novak', 'Haddad', 'Silva', 'Kim', 'Larsen', 'Moreau', 'Patel', 'Kowalski', 'Tanaka', 'Fischer', 'Reyes'];
export const COUNTRIES = ['Canada', 'Mexico', 'Brazil', 'France', 'Germany', 'Italy', 'Spain', 'Japan', 'India', 'Kenya', 'Australia', 'Norway', 'Portugal', 'Chile'];
export const TODOS = ['Pay rent', 'Call the dentist', 'Water the plants', 'Renew passport', 'Buy birthday gift', 'Book flights', 'Clean the garage', 'Email the landlord', 'Fix the bike', 'Return library books', 'Schedule oil change', 'Back up photos'];
export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TIMES = ['12:00', '12:30', '13:00', '18:00', '18:30', '19:00', '19:30', '20:00', '20:30'];
const EXTRAS = ['Window seat', 'High chair', 'Birthday cake', 'Wheelchair access', 'Quiet corner'];
const SUBJECTS = ['Quarterly report', 'Lunch on Friday?', 'Invoice #4821', 'Team offsite plans', 'Your package shipped', 'Re: design review', 'Weekend hiking trip', 'Updated contract draft'];
const PRODUCTS = [['Oat milk', 'Dairy'], ['Greek yogurt', 'Dairy'], ['Cheddar', 'Dairy'], ['Sourdough loaf', 'Bakery'], ['Croissant', 'Bakery'], ['Bagels', 'Bakery'], ['Bananas', 'Produce'], ['Avocados', 'Produce'], ['Spinach', 'Produce'], ['Coffee beans', 'Pantry'], ['Olive oil', 'Pantry'], ['Pasta', 'Pantry']] as const;
const EVENT_TITLES = ['Dentist', 'Team standup', 'Yoga class', 'Call with Mom', 'Project review', 'Haircut', 'Piano lesson', 'Coffee with Sam'];

const sample = <T,>(ctx: Ctx, xs: readonly T[], n: number) => ctx.some(xs, n);

export const signup: Family = {
  id: 'web.signup', app: 'Google Chrome',
  make(ctx) {
    const countries = sample(ctx, COUNTRIES, 8);
    const name = `${ctx.pick(FIRST)} ${ctx.pick(LAST)}`;
    const email = `${name.split(' ')[0].toLowerCase()}.${ctx.int(10, 99)}@example.com`;
    const want = { name, email, country: ctx.pick(countries), plan: ctx.pick(['Free', 'Pro', 'Team']), newsletter: ctx.rand() < 0.4 };
    const prompt = `Create an account for ${name} (${email}) in ${want.country} on the ${want.plan} plan${want.newsletter ? '' : ', without the newsletter'}.`;
    return webVariant(ctx, 'signup', { countries }, { prompt, maxSteps: 10, hint: 'type every field, choose the dropdown by typing the option into it and click the radio in one reply, then the button', asks: /click “Create account”/, check: (s) => ({ ok: same(s?.submitted, want), detail: `submitted ${JSON.stringify(s?.submitted)}` }) });
  },
};

export const todo: Family = {
  id: 'web.todo', app: 'Google Chrome',
  make(ctx) {
    const items = sample(ctx, TODOS, ctx.int(4, 7));
    const spare = TODOS.find((t) => !items.includes(t))!;
    const [a, b] = sample(ctx, items, 2);
    const kind = ctx.pick(['add', 'done', 'delete', 'done2'] as const);
    const want = items.map((t) => ({ text: t, done: (kind === 'done' && t === a) || (kind === 'done2' && (t === a || t === b)) })).filter((x) => !(kind === 'delete' && x.text === a));
    if (kind === 'add') want.push({ text: spare, done: false });
    const prompt = { add: `Add a task called "${spare}".`, done: `Mark "${a}" as done.`, delete: `Delete the task "${a}".`, done2: `Check off "${a}" and "${b}".` }[kind];
    return webVariant(ctx, 'todo', { items }, { prompt, maxSteps: 10, tags: [kind], check: (s) => ({ ok: same(s?.items, want), detail: JSON.stringify(s?.items) }) });
  },
};

export const settings: Family = {
  id: 'web.settings', app: 'Google Chrome',
  make(ctx) {
    const base = { email: true, push: false, sms: false, theme: 'System', language: 'English', analytics: true, profile: 'Public' };
    const changes: [string, any, string][] = [
      ['email', false, 'turn off email notifications'], ['push', true, 'turn on push notifications'], ['sms', true, 'enable text message alerts'],
      ['theme', 'Dark', 'switch to the dark theme'], ['theme', 'Light', 'use the light theme'], ['language', 'French', 'set the language to French'],
      ['language', 'Japanese', 'change the language to Japanese'], ['analytics', false, 'stop sharing usage analytics'], ['profile', 'Only me', 'make my profile visible only to me'], ['profile', 'Friends', 'set profile visibility to Friends'],
    ];
    const pickN = sample(ctx, changes, ctx.int(1, 3)).filter((c, i, arr) => arr.findIndex((d) => d[0] === c[0]) === i);
    const want = { ...base } as any;
    for (const [k, v] of pickN) want[k] = v;
    const said = pickN.map((c) => c[2]);
    const prompt = `In settings, ${said.length > 1 ? said.slice(0, -1).join(', ') + ' and ' + said.at(-1) : said[0]}, then save.`;
    return webVariant(ctx, 'settings', {}, { prompt, maxSteps: 12, hint: 'click the tab that holds the setting, change it, go to the next tab, and click Save changes once at the end', check: (s) => ({ ok: same(s?.saved, want), detail: `saved ${JSON.stringify(s?.saved)}` }) });
  },
};

export const contacts: Family = {
  id: 'web.contacts', app: 'Google Chrome',
  make(ctx) {
    const people = Array.from({ length: 14 }, () => ({ name: `${ctx.pick(FIRST)} ${ctx.pick(LAST)}`, phone: `555-${ctx.int(100, 999)}-${ctx.int(1000, 9999)}`, city: ctx.pick(['Austin', 'Denver', 'Boston', 'Seattle', 'Chicago', 'Miami']), team: ctx.pick(['Sales', 'Design', 'Support', 'Engineering']) }))
      .filter((p, i, arr) => arr.findIndex((q) => q.name === p.name) === i);
    const who = ctx.pick(people);
    const ask = ctx.pick(['phone', 'city'] as const);
    const prompt = ask === 'phone' ? `What is ${who.name}'s phone number?` : `Which city is ${who.name} in?`;
    const answer = ask === 'phone' ? who.phone : who.city;
    return webVariant(ctx, 'contacts', { people }, { prompt, maxSteps: 8, tags: ['question'], check: (_s, summary) => ({ ok: summary.replace(/\s/g, '').includes(answer.replace(/\s/g, '')), detail: `answered "${summary}", want ${answer}` }) });
  },
};

export const booking: Family = {
  id: 'web.booking', app: 'Google Chrome', heldOut: true,
  make(ctx) {
    const days = sample(ctx, DAYS, 5), times = sample(ctx, TIMES, 5).sort();
    const want = { day: ctx.pick(days), time: ctx.pick(times), guests: ctx.int(1, 8), extras: sample(ctx, EXTRAS, ctx.int(0, 2)).sort() };
    const prompt = `Book a table for ${want.guests} on ${want.day} at ${want.time}${want.extras.length ? ` and ask for ${want.extras.map((x) => x.toLowerCase()).join(' and ')}` : ''}.`;
    return webVariant(ctx, 'booking', { days, times, extras: EXTRAS }, { prompt, maxSteps: 18, asks: /click “Confirm booking”/, check: (s) => ({ ok: same(s?.booked, want), detail: `booked ${JSON.stringify(s?.booked)}` }) });
  },
};

export const mail: Family = {
  id: 'web.mail', app: 'Google Chrome',
  make(ctx) {
    const subs = sample(ctx, SUBJECTS, 5);
    const msgs = subs.map((subject) => ({ from: `${ctx.pick(FIRST)} ${ctx.pick(LAST)}`, subject, body: `Hi, this is about ${subject.toLowerCase()}.` }));
    const m = ctx.pick(msgs);
    const kind = ctx.pick(['archive', 'move', 'star'] as const);
    const dest = ctx.pick(['Work', 'Personal']);
    const prompt = { archive: `Archive the email "${m.subject}".`, move: `Move the email from ${m.from} to the ${dest} folder.`, star: `Star the message about "${m.subject}".` }[kind];
    return webVariant(ctx, 'mail', { msgs }, {
      prompt, maxSteps: 10, tags: [kind],
      check: (s) => {
        const got = s?.msgs?.find((x: any) => x.subject === m.subject);
        const others = s?.msgs?.filter((x: any) => x.subject !== m.subject) ?? [];
        const untouched = others.every((x: any) => x.folder === 'Inbox' && !x.starred);
        const ok = !!got && untouched && (kind === 'archive' ? got.folder === 'Archive' : kind === 'move' ? got.folder === dest : got.starred && got.folder === 'Inbox');
        return { ok, detail: `target ${JSON.stringify(got)}, others untouched ${untouched}` };
      },
    });
  },
};

export const shop: Family = {
  id: 'web.shop', app: 'Google Chrome',
  make(ctx) {
    const products = PRODUCTS.map(([name, cat]) => ({ name, cat, price: ctx.int(150, 1200) / 100 }));
    const [p1, p2] = sample(ctx, products, 2);
    const q1 = ctx.int(1, 4), two = ctx.rand() < 0.35;
    const want: Record<string, number> = { [p1.name]: q1 };
    if (two) want[p2.name] = 1;
    const prompt = `Add ${q1 === 1 ? 'one' : q1} ${p1.name.toLowerCase()} to the cart${two ? ` and one ${p2.name.toLowerCase()}` : ''}. Don't check out.`;
    return webVariant(ctx, 'shop', { products }, { prompt, maxSteps: 12, check: (s) => ({ ok: same(Object.fromEntries(Object.entries(s?.cart ?? {}).sort()), Object.fromEntries(Object.entries(want).sort())), detail: `cart ${JSON.stringify(s?.cart)}` }) });
  },
};

export const events: Family = {
  id: 'web.events', app: 'Google Chrome', heldOut: true,
  make(ctx) {
    const existing = sample(ctx, EVENT_TITLES, 3).map((title) => ({ title, day: ctx.pick(DAYS), time: ctx.pick(TIMES) }));
    const add = { title: ctx.pick(EVENT_TITLES.filter((t) => !existing.some((e) => e.title === t))), day: ctx.pick(DAYS), time: ctx.pick(TIMES) };
    const prompt = `Add an event "${add.title}" on ${add.day} at ${add.time}.`;
    return webVariant(ctx, 'events', { events: existing, days: DAYS, times: TIMES }, { prompt, maxSteps: 12, check: (s) => ({ ok: same(s?.events, [...existing, add]), detail: `events ${JSON.stringify(s?.events)}` }) });
  },
};

export const editor: Family = {
  id: 'web.editor', app: 'Google Chrome',
  make(ctx) {
    const text = ctx.pick(['Meeting notes: discuss budget and hiring.', 'Remember to send the slides before noon.', 'Ideas: dark mode, offline sync, export to PDF.']);
    const kind = ctx.pick(['bold', 'italic', 'upper', 'mono'] as const);
    const font = { bold: 'Bold', italic: 'Italic', mono: 'Monospace', upper: 'Regular' }[kind];
    const saved = kind === 'upper' ? text.toUpperCase() : text;
    const prompt = { bold: 'Make the note bold and save it.', italic: 'Set the note in italics, then save.', mono: 'Switch the note to a monospace font and save.', upper: 'Make the whole note uppercase and save it.' }[kind];
    return webVariant(ctx, 'editor', { text }, { prompt, maxSteps: 10, tags: [kind], check: (s) => ({ ok: s?.font === font && s?.saved === saved, detail: `font ${s?.font}, saved ${JSON.stringify(s?.saved)}` }) });
  },
};

export default [signup, todo, settings, contacts, booking, mail, shop, events, editor];
