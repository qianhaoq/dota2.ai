import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  clearWikiCache,
  wikiHero,
  wikiItem,
  wikiList,
  wikiMechanic,
  wikiSearch,
  wikiTable,
} from '../../lib/data/wiki/query.js';
import { dispatchWikiQuery, isWikiReferenceResult, wikiLookup } from '../../lib/agent/wikiLookup.js';
import { reviewToolkit, verifyReview } from '../../lib/agent/deepReview.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import { createAgentHandlers } from '../../lib/agent/httpContract.js';

const trace = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);

describe('Dota 2 Wiki lossless snapshot integrity', () => {
  it('contains complete clean counts with 77 transcribed formulas and zero HTML/recipe/tag-ID leakage', () => {
    const meta = JSON.parse(readFileSync(new URL('../../lib/data/wiki/data/meta.json', import.meta.url), 'utf8'));
    const mechanisms = JSON.parse(readFileSync(new URL('../../lib/data/wiki/data/mechanisms.json', import.meta.url), 'utf8'));
    const tables = JSON.parse(readFileSync(new URL('../../lib/data/wiki/data/tables.json', import.meta.url), 'utf8'));
    const heroes = JSON.parse(readFileSync(new URL('../../lib/data/wiki/data/hero-notes.json', import.meta.url), 'utf8'));
    const items = JSON.parse(readFileSync(new URL('../../lib/data/wiki/data/item-notes.json', import.meta.url), 'utf8'));

    expect(meta.wiki_patch).toBeTruthy();
    expect(meta.counts.mechanisms).toBeGreaterThanOrEqual(150);
    expect(meta.counts.tables).toBeGreaterThanOrEqual(280);
    expect(meta.counts.heroes).toBe(127);
    expect(meta.counts.items).toBeGreaterThanOrEqual(270);
    expect(meta.counts.formulas).toBeGreaterThanOrEqual(70);

    // Zero raw tag-icon HTML in tables.json
    const tablesRaw = JSON.stringify(tables);
    expect(tablesRaw).not.toContain('tag-icon');
    expect(tablesRaw).not.toContain('<img ');

    // Zero recipe_* stubs or miniboss_minion_summoner in item-notes.json
    expect(Object.keys(items).filter((k) => k.startsWith('recipe_'))).toEqual([]);
    expect(items.miniboss_minion_summoner).toBeUndefined();

    // Zero undecoded {%id%} tokens or raw #253/#254/#255 mechanism tags in hero-notes.json
    const heroesRaw = JSON.stringify(heroes);
    expect(heroesRaw).not.toMatch(/\{%\d+%\}/);
    expect(heroesRaw).not.toMatch(/"tag":"#(?:253|254|255)"/);

    // Transcribed formulas are inlined into key mechanisms
    expect(mechanisms['护甲'].body).toContain('公式/图示');
    expect(mechanisms['物品威力'].body).toContain('公式/图示');
    expect(mechanisms['伤害结算流程'].body).toContain('公式/图示');
    expect(mechanisms['移动速度'].body).toContain('公式/图示');
  });
});

describe('Progressive wiki query engine (L1 search -> L2 entry -> L3 table)', () => {
  it('supports bilingual L1 search cleanly without recipe pollution', () => {
    clearWikiCache();
    const s1 = wikiSearch({ query: 'debuff immunity', type: 'mechanic' });
    expect(s1.results[0].name).toBe('减益免疫');
    expect(JSON.stringify(s1).length).toBeLessThan(3000);

    const s2 = wikiSearch({ query: '达贡', type: 'item', limit: 5 });
    expect(s2.results.length).toBeGreaterThan(0);
    expect(s2.results.every((r: any) => !String(r.item).startsWith('recipe_'))).toBe(true);
    expect(s2.results[0].item).toBe('dagon');

    const s3 = wikiSearch({ query: 'creep hero', type: 'mechanic' });
    expect(s3.results.some((r: any) => r.name === '单位类型')).toBe(true);
  });

  it('auto-follows single-link redirect stubs and returns full untruncated 伤害结算流程', () => {
    const strong = wikiMechanic({ name: 'strong dispel' });
    expect(strong.name).toBe('驱散');
    expect(strong.redirected_from).toBe('强驱散');
    expect(strong.body.length).toBeGreaterThan(500);

    const dmg = wikiMechanic({ name: 'damage order' });
    expect(dmg.name).toBe('伤害结算流程');
    expect(dmg.truncated).toBeUndefined();
    expect(dmg.body).toContain('伤害护盾');
  });

  it('resolves hero abilities precisely without hero-prefix substring collisions or apostrophe splits', () => {
    const cases: Array<[string, string, string]> = [
      ['doom_bringer', 'Doom', 'doom_bringer_doom'],
      ['bristleback', 'Bristleback', 'bristleback_bristleback'],
      ['windrunner', 'Windrun', 'windrunner_windrun'],
      ['enchantress', 'Enchant', 'enchantress_enchant'],
      ['morphling', 'Morph', 'morphling_replicate'],
      ['weaver', 'Time Lapse', 'weaver_time_lapse'],
      ['ember_spirit', 'Fire Remnant', 'ember_spirit_fire_remnant'],
      ['sand_king', 'sand_king_burrowstrike', 'sandking_burrowstrike'],
      ['antimage', '闪烁', 'antimage_blink'],
      ['treant', "Nature's Guise", 'treant_natures_guise'],
    ];
    for (const [hero, ability, expectedKey] of cases) {
      const res: any = wikiHero({ hero, ability });
      expect(res.error, `${hero}/${ability}`).toBeUndefined();
      expect(res.ability.key, `${hero}/${ability}`).toBe(expectedKey);
    }
  });

  it('resolves active shop, 7.42 new items, and neutral enchantments with stats', () => {
    expect((wikiItem({ item: 'bkb' }) as any).key).toBe('black_king_bar');
    expect((wikiItem({ item: '阿哈利姆福佑' }) as any).key).toBe('ultimate_scepter_2');
    expect((wikiItem({ item: '破天' }) as any).key).toBe('skypiercer');
    expect((wikiItem({ item: '双蛇杖' }) as any).key).toBe('caduceus');
    expect((wikiItem({ item: 'shadow_blade' }) as any).key).toBe('invis_sword');

    const ench: any = wikiItem({ item: 'enhancement_brawny' });
    expect(ench.error).toBeUndefined();
    expect(ench.stats?.length).toBeGreaterThan(0);

    // No literal \n escapes left in item descriptions
    const skypiercer: any = wikiItem({ item: 'skypiercer' });
    expect(skypiercer.desc).not.toContain('\\n');
  });

  it('supports L3 table filtering, type-1 entry pruning, pagination, and upstream_empty flagging', () => {
    const filtered: any = wikiTable({ id: '1', hero: 'hoodwink' });
    expect(filtered.error).toBeUndefined();
    expect(filtered.total_rows).toBeGreaterThan(0);
    expect(filtered.rows.every((r: any) => r.hero === 'hoodwink')).toBe(true);

    const paged: any = wikiTable({ id: '86', offset: 10, limit: 15 });
    expect(paged.rows).toHaveLength(15);
    expect(paged.offset).toBe(10);
    expect(paged.next_offset).toBe(25);

    // Upstream empty table explicitly marked (Unknown is not false)
    const empty: any = wikiTable({ id: '184' });
    expect(empty.upstream_empty).toBe(true);
    expect(empty.note).toMatch(/unknown, not none/i);

    const cats: any = wikiList({ scope: 'categories' });
    expect(cats.categories.length).toBeGreaterThanOrEqual(5);
  });
});

describe('Review agent integration & verifyReview isolation', () => {
  it('exposes wiki inside consolidated reference_lookup (keeping 23 tools) and strips wiki:mechanic: markup', () => {
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' });
    expect(kit.tools).toHaveLength(23);
    const refTool = kit.tools.find((t: any) => t.name === 'reference_lookup');
    expect(refTool.input_schema.properties.kind.enum).toContain('wiki');

    const ans = kit.runTool('reference_lookup', { kind: 'wiki', query: '驱散' });
    expect(ans.background_only).toBe(true);
    expect(isWikiReferenceResult(ans)).toBe(true);
    expect(ans.ref).toBeUndefined();
    expect(ans.body).not.toContain('wiki:mechanic:');
    // English review gets selective en_glossary & translation guidance
    expect(ans.en_glossary).toBeTruthy();
    expect(ans.en_glossary['强驱散']).toBe('strong dispel');
    expect(ans.note).toMatch(/NEVER include Chinese characters/i);
  });

  it('flags patch mismatch in gaps when game patch differs from wiki_patch', () => {
    // Match 9100904020 is an older patch (not 7.42a) or unestablished -> gaps must be populated
    const ans: any = wikiLookup(trace, { query: '护甲' }, { lang: 'zh', match: { patch: 60 } });
    expect(ans.gaps?.length).toBeGreaterThan(0);
    expect(ans.gaps[0].topic).toBe('wiki_patch');
  });

  it('strictly isolates wiki example numbers from verifyReview replay fact pool (#295 guard)', () => {
    const wikiRes = wikiLookup(trace, { query: '护甲' }, { lang: 'en' });
    expect(isWikiReferenceResult(wikiRes)).toBe(true);
    // Simulate run.js filtering out wiki background references before verifyReview
    const filteredSources = [wikiRes].filter((r) => !isWikiReferenceResult(r));
    const fakeReview = {
      verdict: 'You had 6000 armor at 12:34.',
      highlights: [],
      findings: [],
      chapters: [],
      game_plan: { main_reason: 'your_play', why: 'You dealt 6000 damage.' },
      blind_spots: [],
    };
    const check = verifyReview(fakeReview, filteredSources, [], { requireStructure: false, lang: 'en' });
    expect(check.ok).toBe(false);
  });

  it('serves GET /api/agent/wiki through httpContract cleanly', () => {
    const handlers = createAgentHandlers({ service: {} });
    const ok = handlers.wiki({ mode: 'search', q: '驱散' });
    expect(ok.status).toBe(200);
    expect(ok.body.results[0].name).toBe('驱散');

    const miss = handlers.wiki({ mode: 'item', item: 'nonexistent_item_xyz_999' });
    expect(miss.status).toBe(404);
    expect(dispatchWikiQuery({ mode: 'mechanic', query: 'bkb' }).name).toBe('减益免疫');

    const ru = wikiLookup(trace, { query: 'strong dispel' }, { lang: 'ru' });
    expect(ru.background_only).toBe(true);
    expect(ru.en_glossary).toBeTruthy();
    expect(ru.note).toContain('естественный русский язык');
  });
});
