import type { Family } from '../types.ts';

const WORDS = ['serendipity', 'ubiquitous', 'gregarious', 'laconic', 'mellifluous', 'obfuscate', 'quixotic', 'sanguine', 'taciturn',
  'verbose', 'zenith', 'ebullient', 'pernicious', 'esoteric', 'fastidious', 'garrulous', 'halcyon', 'ineffable', 'juxtapose',
  'kinetic', 'lucid', 'nebulous', 'oblique', 'pragmatic', 'resilient', 'stoic', 'tenacious', 'vicarious', 'wistful', 'zealous'];

const SOURCES = { Dictionary: 'Dictionary', Thesaurus: 'Thesaurus', Wikipedia: 'Wikipedia' } as const;

export const lookup: Family = {
  id: 'dictionary.lookup',
  app: 'Dictionary',
  make(ctx) {
    const word = ctx.pick(WORDS);
    const source = ctx.pick(['Dictionary', 'Dictionary', 'Thesaurus'] as const);
    const prompt = source === 'Thesaurus'
      ? ctx.pick([`Find synonyms for "${word}" in the thesaurus.`, `Show the thesaurus entry for ${word}.`])
      : ctx.pick([`Look up "${word}".`, `What does ${word} mean?`, `Find the definition of ${word}.`]);
    return {
      prompt,
      maxSteps: 7,
      hint: source === 'Thesaurus' ? 'click Thesaurus, then type the word into the Search field, in one reply' : 'the app may still be on another source: click Dictionary, then type the word into the Search field, in one reply',
      tags: ['dictionary', source.toLowerCase()],
      setup: (ctx) => ctx.quit('Dictionary'),
      async check(ctx) {
        const snap = await ctx.ui('Dictionary');
        const area = snap.els.find((e) => e.role === 'AXWebArea');
        const shows = !!area && (area.raw.t ?? area.raw.l ?? '').toLowerCase().includes(word);
        const on = (k: string) => snap.els.some((e) => e.name === k && (e.state === 'on' || e.raw.on === 1 || e.selected));
        // A definition: the Dictionary or All source. Synonyms: the Thesaurus source.
        const tabOk = source === 'Dictionary' ? on(SOURCES.Dictionary) || on('All') : on(SOURCES[source]);
        const which = ['All', 'Dictionary', 'Thesaurus', 'Apple', 'Wikipedia'].find((n) => on(n)) ?? '?';
        return { ok: shows && tabOk, detail: `entry ${area?.raw.t ?? area?.raw.l ?? 'none'}, source ${which}` };
      },
    };
  },
};

export default [lookup];
