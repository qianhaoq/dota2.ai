import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { linkHeroNames } from '../src/trace/index.js';
import { reviewToolkit } from '../../../lib/agent/deepReview.js';
import { AGENT_DEFAULTS, truncateToolResult } from '../../../lib/agent/loop.js';

// #626 / #710: these perspectives hit the model's tool budget in at least one
// language before #714. Check the actual wire text, including the evidence
// that could be lost if the loop had to shorten an already compact overview.
const matches = [
  { id: '9091400302', deaths: { shadow_shaman: 19 } },
  { id: '9106382614', items: { pudge: ['abaddon', 'invoker'] } },
  { id: '9106486185', items: {
    omniknight: ['storm_spirit', 'phantom_assassin'],
    doom_bringer: ['storm_spirit', 'brewmaster'],
    sven: ['phantom_assassin', 'ogre_magi'],
    venomancer: ['phantom_assassin', 'ogre_magi'],
    ancient_apparition: ['phantom_assassin', 'storm_spirit'],
  } },
  { id: '9106692089', deaths: { lich: 18 } },
  { id: '9130456250', items: { silencer: ['venomancer', 'oracle'] } },
];

describe.each(matches)('tool budget on replay $id', ({ id, deaths, items }) => {
  let trace;
  beforeAll(() => {
    const file = new URL(`./fixtures/trace-${id}.json.gz`, import.meta.url);
    trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')));
    return () => { trace = undefined; };
  });

  const tool = deaths ? 'death_context' : 'item_analysis';
  for (const [hero, expected] of Object.entries(deaths ?? items)) {
    it.each(['en', 'zh', 'ru', 'es'])(`${tool} keeps the evidence for ${hero} in %s`, async (lang) => {
      const kit = reviewToolkit({ trace, hero, lang });
      const result = await kit.runTool(tool, { hero });
      const sent = truncateToolResult(result, AGENT_DEFAULTS.maxToolChars);
      expect(sent.raw_chars).toBeLessThan(AGENT_DEFAULTS.maxToolChars);
      expect(sent.truncated).toBe(false);

      const answer = JSON.parse(sent.text);
      expect(answer.error).toBeUndefined();
      expect(answer.hero).toBe(hero);
      if (deaths) {
        const refs = Array.from({ length: expected }, (_, i) => `death:${hero}:${i + 1}`);
        expect(answer.deaths.map((d) => d.ref)).toEqual(refs);
      } else {
        expect(answer.build.answers_to_top_killers.map((row) => row.killer)).toEqual(expected);
      }
    });
  }
});
