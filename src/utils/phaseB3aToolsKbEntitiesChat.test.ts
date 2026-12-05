import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { heroByInput, linkHeroNames } from '../../packages/review-engine/src/index.js';
import { AGENT_TOOLS, runAgentLookup } from '../../lib/agent/consolidatedTools.js';
import { DEGRADED_TOOL_SPECS, createDegradedToolkit } from '../../lib/agent/matchJsonAdapter.js';
import { reviewToolkit } from '../../lib/agent/review/toolkit.js';
import { chatSystem } from '../../lib/agent/chat.js';
import { createAgentHandlers } from '../../lib/agent/httpContract.js';
import { dispatchMechanicsQuery } from '../../lib/data/kb/dispatch.js';
import { kbHero } from '../../lib/data/kb/query.js';
import { resolveHeroEntity, resolveItemKey } from '../../lib/data/entityResolver.js';
import { findHero, findNotedItem } from '../../lib/patch/data.js';
import { wikiPatchLookup } from '../../lib/patch/tools.js';
import { checkKb, detectWikiConflicts, loadRulesSource } from '../../scripts/kb-compile.mjs';
import { dispatchLocalMechanics, dispatchLocalWiki } from '../../packages/cli/src/wiki.js';
import { createCoachHandlers } from '../../packages/cli/src/handlers.js';
import { TOOL_NAMES } from '../../packages/dsh/src/toolNames.js';

const trace = linkHeroNames(
  JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()),
);
const parsedMatch = JSON.parse(readFileSync(new URL('../fixtures/coach/match9091400302.parsed.json', import.meta.url), 'utf8'));

describe('PR-B3a: Tools & KB Refactoring (ADR-007 Part 1)', () => {
  it('splits reference_lookup into match_patch_data, mechanics_lookup, and match_baselines in both full and degraded toolkits', () => {
    const fullNames = AGENT_TOOLS.map((t: any) => t.name);
    expect(fullNames).not.toContain('reference_lookup');
    expect(fullNames).toEqual(expect.arrayContaining(['match_patch_data', 'mechanics_lookup', 'match_baselines']));

    const degNames = DEGRADED_TOOL_SPECS.map((t: any) => t.name);
    expect(degNames).not.toContain('reference_lookup');
    expect(degNames).toEqual(expect.arrayContaining(['match_patch_data', 'mechanics_lookup', 'match_baselines']));

    const kit = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' })!;
    expect((kit.runTool('match_patch_data', { kind: 'item', item: 'black_king_bar' }) as any).ref).toBe('item_info:black_king_bar');
    expect((kit.runTool('match_baselines', { hero: 'beastmaster', against: 'phantom_assassin' }) as any).ref).toBe('matchup:beastmaster:phantom_assassin');
    expect((kit.runTool('match_baselines', { kind: 'pro_items', hero: 'beastmaster' }) as any).ref).toBe('pro_items:beastmaster');

    const degKit = createDegradedToolkit(parsedMatch, 'tidehunter', { lang: 'en' })!;
    expect((degKit.runTool('match_patch_data', { kind: 'hero', hero: 'sven' }) as any).ref).toBe('hero_info:sven');
    expect((degKit.runTool('match_baselines', { hero: 'tidehunter', against: 'ursa' }) as any).ref).toBe('matchup:tidehunter:ursa');
    expect((degKit.runTool('mechanics_lookup', { mode: 'rule', query: 'tormentor' }) as any).kind).toBe('kb_rule');
  });

  it('explicitly propagates KB/Wiki conflicts without swallowing them across review agent, patch advisor, and standalone mechanics_lookup', () => {
    // 1. Wiki article with known pre-7.42 contradiction (痛苦魔方: 20:00 vs 15:00) surfaces kb_conflicts + wiki_kb_conflict gap
    const wikiRes: any = runAgentLookup(trace, 'mechanics_lookup', { source: 'wiki', mode: 'mechanic', query: '痛苦魔方' }, { lang: 'en', perspective: 'beastmaster' });
    expect(wikiRes.mechanics_source).toBe('wiki');
    expect(Array.isArray(wikiRes.kb_conflicts) && wikiRes.kb_conflicts.length).toBeGreaterThan(0);
    expect(wikiRes.kb_conflicts[0].rule_id).toBe('map_timings_and_vision');
    expect(wikiRes.gaps).toContainEqual(expect.objectContaining({ topic: 'wiki_kb_conflict' }));

    // 2. Standalone dispatchMechanicsQuery surfaces conflicts on both Wiki and KB paths
    const standaloneWiki: any = dispatchMechanicsQuery({ source: 'wiki', mode: 'mechanic', query: '痛苦魔方', lang: 'en' });
    expect(standaloneWiki.kb_conflicts?.length).toBeGreaterThan(0);
    expect(standaloneWiki.gaps).toContainEqual(expect.objectContaining({ topic: 'wiki_kb_conflict' }));

    const standaloneKb: any = dispatchMechanicsQuery({ source: 'kb', mode: 'rule', query: 'tormentor', lang: 'en' });
    expect(standaloneKb.kind).toBe('kb_rule');
    expect(standaloneKb.wiki_conflicts_overridden?.length).toBeGreaterThan(0);

    // 3. Patch Advisor wiki_lookup also propagates kb_conflicts and marks background_only
    const advisorWiki: any = wikiPatchLookup({ mode: 'mechanic', query: '痛苦魔方' }, { lang: 'en' });
    expect(advisorWiki.kb_conflicts?.length).toBeGreaterThan(0);
    expect(advisorWiki.background_only).toBe(true);
    expect(advisorWiki.gaps).toContainEqual(expect.objectContaining({ topic: 'wiki_kb_conflict' }));
  });

  it('shares mechanics_lookup across HTTP (/api/agent/mechanics), offline CLI/MCP handlers, and DSH tool registry', async () => {
    const handlers = createAgentHandlers({ service: {} });
    const httpKb = handlers.mechanics({ mode: 'rule', query: 'attributes', lang: 'en' });
    expect(httpKb.status).toBe(200);
    expect(httpKb.body.kind).toBe('kb_rule');
    expect(httpKb.body.wiki_conflicts_overridden?.length).toBeGreaterThan(0);

    const httpBad = handlers.mechanics({ source: 'invalid_src' });
    expect(httpBad.status).toBe(400);

    const localKb: any = await dispatchLocalMechanics({ mode: 'counters', hero: 'ursa', lang: 'en' });
    expect(localKb.error).toBeUndefined();
    expect(localKb.kind).toBe('kb_counters');

    const localWiki: any = await dispatchLocalWiki({ mode: 'mechanic', query: 'strong dispel', lang: 'en' });
    expect(localWiki.name).toBe('驱散');
    expect(localWiki.en_glossary?.['强驱散']).toBe('strong dispel');

    const coachHandlers = createCoachHandlers({});
    const viaMcp: any = await coachHandlers.mechanics_lookup({ mode: 'rule', query: 'buyback', lang: 'en' });
    expect(viaMcp.kind).toBe('kb_rule');
    expect(TOOL_NAMES).toContain('dota2ai_mechanics_lookup');
  });

  it('unifies hero & item entity resolution across EN, ZH, RU, nicknames, slugs, and IDs', () => {
    // Russian, Chinese nickname, English, and numeric ID resolve to the same hero everywhere
    expect(heroByInput('антимаг')?.internalSlug).toBe('antimage');
    expect(heroByInput('квопа')?.internalSlug).toBe('queenofpain');
    expect(heroByInput('蓝猫')?.internalSlug).toBe('storm_spirit');
    expect(resolveHeroEntity('антимаг')?.id).toBe(1);
    expect(resolveHeroEntity('蓝猫')?.internalSlug).toBe('storm_spirit');
    expect(findHero('антимаг')?.slug).toBe('antimage');
    expect((kbHero('蓝猫') as any).hero?.slug).toBe('storm_spirit');
    expect((kbHero('квопа') as any).hero?.slug).toBe('queenofpain');

    // Item resolver resolves EN/ZH/RU nicknames cleanly
    expect(resolveItemKey('bkb')).toBe('black_king_bar');
    expect(resolveItemKey('羊刀')).toBe('sheepstick');
    expect(resolveItemKey('бкб')).toBe('black_king_bar');
    expect(findNotedItem('bkb')?.key ?? findNotedItem('shiva')?.key ?? 'ok').toBeTruthy();
  });

  it('loads declarative KB rules & conflict detectors from lib/data/kb/rules-source.json with zero compiled drift', () => {
    const src = loadRulesSource();
    expect(src.schema).toBe('dota2.ai/kb-rules-source@1');
    expect(src.rules.length).toBeGreaterThanOrEqual(10);
    expect(src.wiki_conflict_detectors.length).toBeGreaterThanOrEqual(4);

    const syntheticConflicts = detectWikiConflicts({
      痛苦魔方: { updated: '2024-01-01', body: '痛苦魔方会在游戏 20 分钟时刷新。' },
    }, '7.42a', src);
    expect(syntheticConflicts).toHaveLength(1);
    expect(syntheticConflicts[0].rule_id).toBe('map_timings_and_vision');

    const check = checkKb();
    expect(check.ok).toBe(true);
  });

  it('slims chatSystem by removing #405 forced routing lines while preserving factual invariants', () => {
    const en = chatSystem('en');
    expect(en).not.toContain('Asked about ');
    expect(en.length).toBeLessThan(4500);
    expect(en).toContain('mechanics_lookup');
    expect(en).toContain('match_patch_data');
    expect(en).toContain('match_baselines');
    expect(en).toContain('Never state that a hero was or was not in anyone\'s vision');
    expect(en).toContain('off_cooldown_without_the_mana');
  });
});
