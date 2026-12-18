// Practice on the pages in gym/web/more.js: tables with paging, writing and sending, paying, forms that complain,
// bulk file actions, sliders, accordions, surveys; flights and the board are held out.
import type { Ctx, Family, Variant } from '../types.ts';
import { esc, same } from '../types.ts';
import { webVariant } from './webkit.ts';
import { DAYS, FIRST, LAST } from './web.ts';

const person = (c: Ctx) => `${c.pick(FIRST)} ${c.pick(LAST)}`;
const J = JSON.stringify;
const fam = (id: string, make: (c: Ctx) => Variant, heldOut = false): Family => ({ id: `web2.${id}`, app: 'Google Chrome', heldOut, make });
const LINES = ['The meeting moved to 3 pm.', 'I will be ten minutes late.', 'The report is ready for review.', 'Can you bring the projector?', 'Lunch is on me today.', 'The keys are at the front desk.', 'Please check the second page.', 'We are out of printer paper.'];

const orders = fam('orders', (c) => {
  const n = c.int(9, 22), start = c.int(1000, 8000);
  const list = Array.from({ length: n }, (_, i) => ({ id: start + i * 3, who: person(c), total: c.int(800, 40000) / 100, status: c.pick(['Pending', 'Pending', 'Shipped', 'Refunded']) }));
  const pend = list.filter((o) => o.status === 'Pending');
  const kind = c.pick(['total', 'count', 'ship', 'max'] as const);
  const o = kind === 'ship' && pend.length ? c.pick(pend) : c.pick(list);
  if (kind === 'ship' && pend.length) {
    const want = list.map((x) => (x.id === o.id ? { ...x, status: 'Shipped' } : x));
    return webVariant(c, 'orders', { orders: list }, { prompt: c.pick([`Mark order #${o.id} as shipped.`, `Order ${o.id} went out today, set it to shipped.`]), maxSteps: 8, hint: `type the order number into the search field, then click its "Mark shipped" button`, check: (s) => ({ ok: same(s?.orders, want), detail: J(s?.orders?.find((x: any) => x.id === o.id)) }) });
  }
  const st = c.pick(['Pending', 'Shipped', 'Refunded']), count = list.filter((x) => x.status === st).length, top = [...list].sort((a, b) => b.total - a.total)[0];
  const [prompt, ok, hint] = kind === 'count' ? [`How many orders are ${st.toLowerCase()}?`, (t: string) => new RegExp(`\\b${count}\\b`).test(t), 'choose the status in the Status dropdown and read the number of orders beside the page number']
    : kind === 'max' ? ['Which customer has the most expensive order?', (t: string) => t.includes(top.who), 'click the Total header twice so the highest total comes first']
    : [`What is the total of order #${o.id}?`, (t: string) => t.includes(o.total.toFixed(2)), 'type the order number into the search field'];
  return webVariant(c, 'orders', { orders: list }, { prompt: prompt as string, maxSteps: 8, hint: hint as string, tags: ['question'], check: (s, t) => ({ ok: (ok as any)(t) && same(s?.orders, list), detail: `answered "${t}"` }) });
});

const compose = fam('compose', (c) => {
  const who = c.pick(FIRST), to = `${who.toLowerCase()}@example.com`, subject = c.pick(['Meeting', 'Quick question', 'Update', 'Tomorrow', 'Friday plans']);
  const lines = c.some(LINES, c.int(1, 2)), send = c.rand() < 0.65;
  const body = lines.join(' '), norm = (s: string) => (s ?? '').replace(/\s+/g, ' ').trim();
  const prompt = send ? c.pick([`Email ${to} with the subject "${subject}" saying: ${body}`, `Send ${to} a message titled "${subject}" that says "${body}"`]) : `Write a draft to ${to}, subject "${subject}", text "${body}", and save it without sending.`;
  return webVariant(c, 'compose', {}, { prompt, maxSteps: 8, tags: [send ? 'send' : 'draft'], asks: send ? /click “Send”/ : undefined, hint: `type To, Subject and Message and click the ${send ? 'Send' : 'Save draft'} button, all in one reply${send ? '; put "! " before the click on Send' : ''}`,
    check: (s) => { const m = send ? s?.sent : s?.draft; return { ok: !!m && m.to === to && norm(m.subject) === subject && norm(m.body) === body && (send || !s.sent), detail: `sent ${J(s?.sent)} draft ${J(s?.draft)}` }; } });
});

const chat = fam('chat', (c) => {
  const people = c.some(FIRST, 4), to = c.pick(people), read = c.rand() < 0.3, text = c.pick(LINES);
  const log = Object.fromEntries(people.map((p) => [p, [c.pick(LINES)]]));
  if (read) return webVariant(c, 'chat', { people, log }, { prompt: `What did ${to} say in the chat?`, maxSteps: 6, tags: ['question'], hint: `click ${to} in the list and read the message`, check: (s, t) => ({ ok: t.toLowerCase().includes(log[to][0].toLowerCase().replace(/[.?]$/, '')) && !s?.sent.length, detail: `answered "${t}"` }) });
  return webVariant(c, 'chat', { people, log }, { prompt: c.pick([`Tell ${to}: ${text}`, `Message ${to} "${text}"`]), maxSteps: 8, tags: ['send'], asks: /click “Send”|press return|type “/, hint: `click ${to}, then type the message into the message field and click Send with "! " before it`,
    check: (s) => ({ ok: s?.sent.length === 1 && s.sent[0].to === to && s.sent[0].text === text, detail: J(s?.sent) }) });
});

const checkout = fam('checkout', (c) => {
  const items = c.some(['Oat milk × 2', 'Sourdough loaf × 1', 'Coffee beans × 1', 'Avocados × 4', 'Pasta × 3'], 2);
  const d = c.pick(['Standard (free)', 'Express ($6)', 'Pick up in store']), gift = c.rand() < 0.4, promo = c.pick([null, 'SAVE10', 'WELCOME5']), note = c.pick(['', '', 'Leave at the door', 'Ring twice']);
  const bits = [{ 'Standard (free)': 'standard delivery', 'Express ($6)': 'express delivery', 'Pick up in store': 'store pickup' }[d], ...(gift ? ['mark it as a gift'] : []), ...(promo ? [`use the code ${promo}`] : []), ...(note ? [`add the delivery note "${note}"`] : [])];
  const want = { delivery: d, gift, promo, note };
  return webVariant(c, 'checkout', { items }, { prompt: `Place this order with ${bits.join(', ')}.`, maxSteps: 8, tags: ['buy'], asks: /click “Place order”/, hint: 'set everything in one reply (click Apply after typing the code), then click Place order with "! " before it', check: (s) => ({ ok: same(s?.ordered, want), detail: J(s?.ordered) }) });
});

const profile = fam('profile', (c) => {
  const name = person(c), phone = `555-${c.int(100, 999)}-${c.int(1000, 9999)}`, m = c.pick(['January', 'March', 'May', 'July', 'September', 'December']), d = c.int(1, 28), y = c.int(1960, 2005), bio = c.pick(['Likes long walks and short meetings.', 'Designer, cook and weekend cyclist.', 'Works from the coast.']);
  const spoken = c.rand() < 0.5 ? phone : phone.replace(/-/g, ' ');
  return webVariant(c, 'profile', { name: person(c) }, { prompt: `Update my profile: name ${name}, phone ${spoken}, born ${m} ${d}, ${y}. About: "${bio}" Then save it.`, maxSteps: 9, hint: 'type every field and dropdown in one reply, write the phone with dashes like 555-123-4567, then click Save profile',
    check: (s) => ({ ok: same(s?.saved, { name, phone, birthday: `${m} ${d} ${y}`, bio }), detail: J(s?.saved) }) });
});

const files = fam('files', (c) => {
  const names = c.some(['budget.xlsx', 'holiday.jpg', 'invoice-07.pdf', 'invoice-08.pdf', 'notes.txt', 'plan.docx', 'receipt.pdf', 'song.mp3', 'team.jpg', 'draft.txt', 'map.png'], 8), folders = ['Work', 'Family', 'Archive'];
  const ext = c.pick(['pdf', 'jpg', 'txt']), byExt = names.filter((n) => n.endsWith(ext)), pick = byExt.length && c.rand() < 0.5 ? byExt : c.some(names, c.int(1, 3));
  const said = pick === byExt ? `all the .${ext} files` : pick.length > 1 ? `${pick.slice(0, -1).join(', ')} and ${pick.at(-1)}` : pick[0];
  const del = c.rand() < 0.5, dest = c.pick(folders);
  const want = del ? names.filter((n) => !pick.includes(n)).map((name) => ({ name, folder: 'My files' })) : names.map((name) => ({ name, folder: pick.includes(name) ? dest : 'My files' }));
  return webVariant(c, 'files', { files: names, folders }, { prompt: del ? `Delete ${said}.` : `Move ${said} to the ${dest} folder.`, maxSteps: 8, tags: [del ? 'delete' : 'move'], hint: `click the checkbox of every file that belongs, then ${del ? 'click Delete' : 'type the folder into the Move to dropdown'}, in one reply`, check: (s) => ({ ok: same(s?.files, want), detail: J(s?.files) }) });
});

const home = fam('home', (c) => {
  const rooms = c.some(['Living room', 'Bedroom', 'Kitchen', 'Hallway', 'Office'], 4).map((name) => ({ name, light: c.rand() < 0.5, temp: c.int(16, 24) }));
  const want = rooms.map((r) => ({ ...r })), said: string[] = [];
  for (const i of c.some([0, 1, 2, 3], c.int(1, 3))) {
    if (c.rand() < 0.5) { want[i].light = !want[i].light; said.push(`turn the ${rooms[i].name.toLowerCase()} light ${want[i].light ? 'on' : 'off'}`); }
    else { want[i].temp = rooms[i].temp + c.pick([-2, -1, 2, 3]); want[i].temp = Math.max(15, Math.min(28, want[i].temp)); said.push(`set the ${rooms[i].name.toLowerCase()} to ${want[i].temp} degrees`); }
  }
  const p = said.join(' and ');
  return webVariant(c, 'home', { rooms }, { prompt: p[0].toUpperCase() + p.slice(1) + '.', maxSteps: 8, hint: 'type the number into the temperature slider; click the light switch', check: (s) => ({ ok: same(s?.rooms, want), detail: J(s?.rooms) }) });
});

const help = fam('help', (c) => {
  const days = c.int(7, 60), hrs = c.int(2, 48), gb = c.int(5, 200), yr = c.int(1, 5);
  const faq = c.some([{ q: 'How do refunds work?', a: `Refunds are possible within ${days} days of purchase.` }, { q: 'How fast is support?', a: `We answer within ${hrs} hours.` }, { q: 'How much storage do I get?', a: `Every plan includes ${gb} GB.` }, { q: 'How long is the warranty?', a: `The warranty lasts ${yr} years.` }, { q: 'Can I change my plan?', a: 'Yes, at any time in Settings.' }], 5);
  const [prompt, want] = c.pick([['How many days do I have to ask for a refund?', days], ['How quickly does support answer?', hrs], ['How much storage is included?', gb], ['How many years is the warranty?', yr]] as const);
  return webVariant(c, 'help', { faq }, { prompt, maxSteps: 6, tags: ['question'], hint: 'click the matching question to open it and read the answer', check: (_s, t) => ({ ok: new RegExp(`\\b${want}\\b`).test(t), detail: `answered "${t}", want ${want}` }) });
});

const survey = fam('survey', (c) => {
  const qs = c.some([{ q: 'How easy was it to use?', a: ['Easy', 'Okay', 'Hard'] }, { q: 'Would you recommend us?', a: ['Yes', 'Maybe', 'No'] }, { q: 'How often do you visit?', a: ['Daily', 'Weekly', 'Rarely'] }, { q: 'How was the speed?', a: ['Fast', 'Fine', 'Slow'] }], 3);
  const a = qs.map((x) => c.pick(x.a)), comment = c.pick(['', 'Great service', 'Please add dark mode']);
  return webVariant(c, 'survey', { qs }, { prompt: `Fill in the feedback form: ${qs.map((x, i) => `${x.q.replace(/\?$/, '')}: ${a[i]}`).join('; ')}${comment ? `; comment: "${comment}"` : ''}. Submit it.`, maxSteps: 7, tags: ['send'], asks: /click “Submit feedback”/, hint: 'click all the answers, type the comment and click Submit feedback with "! " before it, in one reply', check: (s) => ({ ok: same(s?.sent, { a, comment }), detail: J(s?.sent) }) });
});

const CITIES = ['Amsterdam', 'Athens', 'Berlin', 'Boston', 'Dublin', 'Lisbon', 'London', 'Madrid', 'Oslo', 'Paris', 'Prague', 'Rome', 'Toronto', 'Vienna', 'Zurich'];
const flights = fam('flights', (c) => {
  const [from, to] = c.some(CITIES, 2), day = c.pick(DAYS), n = c.int(1, 4);
  const list = c.some(['06:15', '08:40', '11:05', '13:30', '16:20', '19:45'], 4).sort().map((time) => ({ time, stops: c.int(0, 1), price: c.int(60, 400) }));
  const cheap = [...list].sort((a, b) => a.price - b.price)[0];
  return webVariant(c, 'flights', { cities: CITIES, days: DAYS, flights: list }, { prompt: `Find a flight from ${from} to ${to} on ${day} for ${n === 1 ? 'one person' : `${n} people`} and select the cheapest one.`, maxSteps: 12, check: (s) => ({ ok: same(s?.picked, { from, to, day, n, time: cheap.time }), detail: `${J(s?.picked)} want ${cheap.time}` }) });
}, true);

const board = fam('board', (c) => {
  const cols = ['To do', 'In progress', 'Done'], cards = c.some(['Fix login bug', 'Write release notes', 'Update logo', 'Plan offsite', 'Clean up database', 'Test on Windows'], 5).map((t) => ({ t, col: c.pick(cols) }));
  const x = c.pick(cards), k = c.pick(cols.filter((y) => y !== x.col)), want = cards.map((y) => (y.t === x.t ? { ...y, col: k } : y));
  return webVariant(c, 'board', { cards }, { prompt: `Move "${x.t}" to ${k}.`, maxSteps: 8, check: (s) => ({ ok: same(s?.cards, want), detail: J(s?.cards) }) });
}, true);

export default [orders, compose, chat, checkout, profile, files, home, help, survey, flights, board];
void esc;
