/**
 * Regenerate the offline 15-second home replay with `node scripts/home-fight.mjs`.
 * It is a projection of the same trace window served by the match page.
 * No accounts, player names, questions or review text leave the fixture.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../packages/review-engine/src/trace/index.js';
import { momentFrames } from '../lib/agent/moment.js';
import { namesIn } from '../lib/agent/evidence.js';

export function homeFight() {
  const src = new URL('../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url);
  const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(src)).toString()));
  const { heroes, frames, box } = momentFrames(trace, { hero: 'beastmaster', t: 1647, before: 3, after: 12 });
  const labels = (lang) => namesIn(heroes.map(h => h.hero), lang);
  return {
    heroes, box,
    names: { en: labels('en'), zh: labels('zh'), ru: labels('ru'), es: labels('es') },
    frames: frames.map(({ t, at, states }) => ({
      t,
      samples: at.map((point, i) => point && [...point, states?.[i]?.[2] ?? null]),
    })),
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  writeFileSync(new URL('../src/studio/homeFight.json', import.meta.url), JSON.stringify(homeFight()) + '\n');
}
