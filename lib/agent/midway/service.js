import { createSlots } from '../slots.js';
import { createMidwayAdvisor, parseMidwayBody } from './advisor.js';
import { createMatchReader } from './match.js';
import { createUpdates } from './updates.js';
import { book } from './data.js';

/** One instance per web process or local DSH service. A GET can read
 * existing search results but only an explicit discovery request pays for
 * a new search. Apply a process ceiling even across heroes and languages. */
export function createMidwayService({ getMatchDetail, fetchImpl = globalThis.fetch, search = null, now = Date.now, live = true }) {
  const searchLimit = createSlots({ limit: 40, windowMs: 3_600_000, now });
  const updates = live ? createUpdates({
    fetchImpl, now,
    search: search ? (args, opts) => searchLimit.tryConsume('all').ok ? search(args, opts) : null : null,
  }) : null;
  const readMatch = createMatchReader({ getMatchDetail, fetchImpl: live ? fetchImpl : null });
  return {
    readMatch,
    async updates(hero, lang, options) {
      const selected = book.heroFor(hero);
      if (!selected) return null;
      if (!updates) return {
        hero, stats: null, valve: null, videos: null, puppetVideos: null, guides: null, basics: null, clears: null, canSearch: false,
      };
      const [feed, clears] = await Promise.all([updates.get(hero, lang, options), updates.clears(selected)]);
      return { ...feed, clears };
    },
    parse: parseMidwayBody,
    answer: createMidwayAdvisor({ readMatch, updates }),
  };
}
