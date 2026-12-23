import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames, runTraceTool } from '../../packages/review-engine/src/trace/index.js';
import { AGENT_TOOLS, runAgentLookup } from '../../lib/agent/consolidatedTools.js';
import { createDegradedToolkit, degradedHeroes } from '../../lib/agent/matchJsonAdapter.js';
import { PATCH_DATA_ITEMS_PER_CALL, PATCH_DATA_KINDS, itemsInfo } from '../../lib/agent/referenceTools.js';

/**
 * Argument shapes the model sends on its own (#766).
 *
 * In the 48 reviews of the p161 baseline, 15 tool calls were refused for the shape of their arguments, each one a
 * whole step lost: `match_patch_data` asked with `kind: "items"` and a list (its other kinds are plural), and
 * `death_context` asked for death 0. The tools answer what was meant, and a refusal says what exists.
 */

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const parsedMatch = JSON.parse(readFileSync(new URL('../fixtures/match9035042364.parsed.json', import.meta.url), 'utf8'));
const eight = ['blink', 'glimmer_cape', 'black_king_bar', 'force_staff', 'manta', 'radiance', 'heart', 'assault'];

describe('match_patch_data: an item is asked for as `item` or `items`', () => {
  const ask = (args: Record<string, unknown>): any => runAgentLookup(trace, 'match_patch_data', args, { lang: 'en' });

  it('`kind: "items"` answers what `kind: "item"` answers, for a list and for one name', () => {
    const list = ask({ kind: 'items', items: ['blink', 'glimmer_cape'] });
    expect(list).toEqual(ask({ kind: 'item', items: ['blink', 'glimmer_cape'] }));
    expect(list.items.map((x: any) => x.ref)).toEqual(['item_info:blink', 'item_info:glimmer_cape']);
    expect('not_answered' in list).toBe(false);
    expect(ask({ kind: 'items', item: 'blink' })).toEqual(ask({ kind: 'item', item: 'blink' }));
    expect(ask({ kind: 'items', item: 'blink' }).ref).toBe('item_info:blink');
  });

  it('a list longer than one call answers is not cut in silence: the names left out come back', () => {
    expect(PATCH_DATA_ITEMS_PER_CALL).toBe(6);
    const long = ask({ kind: 'items', items: eight });
    expect(long.items).toHaveLength(6);
    expect(long.items.map((x: any) => x.ref)).toEqual(eight.slice(0, 6).map((x) => `item_info:${x}`));
    expect(long.not_answered).toEqual(['heart', 'assault']);
    const exact = ask({ kind: 'item', items: eight.slice(0, 6) });
    expect(exact.items).toHaveLength(6);
    expect('not_answered' in exact).toBe(false);
    // The helper says nothing about names it was not given.
    expect(itemsInfo([], (x: string) => x)).toEqual({ items: [] });
  });

  it('the definition and the refusal name every kind', () => {
    expect(PATCH_DATA_KINDS).toEqual(['abilities', 'item', 'items', 'hero', 'patch']);
    const def: any = AGENT_TOOLS.find((t: any) => t.name === 'match_patch_data');
    expect(def.input_schema.properties.kind.enum).toEqual(PATCH_DATA_KINDS);
    const refused = ask({ kind: 'spells' });
    expect(refused).toMatchObject({ error: 'invalid_kind', kinds: PATCH_DATA_KINDS });
    expect('items' in refused).toBe(false);
  });

  it('the scoreboard-only toolkit answers the same shapes', () => {
    const kit: any = createDegradedToolkit(parsedMatch, degradedHeroes(parsedMatch)[0].hero, { lang: 'en' });
    expect(kit).toBeTruthy();
    const def = kit.tools.find((t: any) => t.name === 'match_patch_data');
    expect(def.input_schema.properties.kind.enum).toEqual(PATCH_DATA_KINDS);
    const long: any = kit.runTool('match_patch_data', { kind: 'items', items: eight });
    expect(long.items).toHaveLength(6);
    expect(long.not_answered).toEqual(['heart', 'assault']);
    expect(kit.runTool('match_patch_data', { kind: 'items', item: 'blink' }).ref).toBe('item_info:blink');
    expect(kit.runTool('match_patch_data', { kind: 'spells' })).toMatchObject({ error: 'invalid_kind', kinds: PATCH_DATA_KINDS });
  });
});

describe('death_context: deaths are numbered from 1', () => {
  const ask = (t: any, index: number): any => runTraceTool(t, 'death_context', { hero: 'beastmaster', index });

  it('a number that is not a death is refused with the numbers that are', () => {
    expect(ask(trace, 0)).toMatchObject({ error: 'no_such_death', deaths: 11, first_index: 1, last_index: 11 });
    expect(ask(trace, 12)).toMatchObject({ error: 'no_such_death', deaths: 11, first_index: 1, last_index: 11 });
    expect(ask(trace, 1).error).toBeUndefined();
    expect(ask(trace, 11).error).toBeUndefined();
  });

  it('a hero who did not die has no first death to point at', () => {
    const npc = trace.names.indexOf(trace.heroes.find((h: any) => h.key === 'beastmaster').npc);
    expect(npc).toBeGreaterThanOrEqual(0);
    const noDeaths = { ...trace, deaths: trace.deaths.filter((d: any) => d[1] !== npc) };
    expect(noDeaths.deaths.length).toBe(trace.deaths.length - 11);
    const refused = ask(noDeaths, 1);
    expect(refused).toMatchObject({ error: 'no_such_death', deaths: 0 });
    expect('first_index' in refused).toBe(false);
    expect('last_index' in refused).toBe(false);
  });
});
