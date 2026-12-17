import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  clearWikiCache,
  parseMarkdownSections,
  wikiHero,
  wikiItem,
  wikiList,
  wikiMechanic,
  wikiSearch,
  wikiTable,
} from '../../lib/data/wiki/query.js';
import { buildWikiSnapshot, htmlToLosslessMarkdown, loadEnglishAbilityNames } from '../../lib/data/wiki/sync.js';
import { fetchLiveWikiEntry } from '../../lib/data/wiki/live.js';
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

    const constHeroes = JSON.parse(readFileSync(new URL('../../lib/data/constants/heroes.json', import.meta.url), 'utf8'));
    const expectedHeroSlugs = Object.values<any>(constHeroes)
      .map((h) => String(h.name).replace(/^npc_dota_hero_/, ''))
      .sort();

    expect(meta.wiki_patch).toBeTruthy();
    // The counts say what the files hold. How many pages and tables the wiki has is the wiki's to decide: a fixed
    // floor here (280 tables, three under the count of the day) failed the refresh on an ordinary edit (#738).
    // A snapshot that shrank is refused where it is fetched, against the committed one (data-refresh.cjs, wikiShrink).
    expect(meta.counts.mechanisms).toBe(Object.keys(mechanisms).length);
    expect(meta.counts.tables).toBe(Object.keys(tables).length);
    expect(meta.counts.heroes).toBe(expectedHeroSlugs.length);
    expect(Object.keys(heroes).sort()).toEqual(expectedHeroSlugs);
    expect(meta.counts.items).toBe(Object.keys(items).length);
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
  it('exposes wiki inside mechanics_lookup (keeping 23 tools) and strips wiki:mechanic: markup', () => {
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' });
    expect(kit.tools).toHaveLength(23);
    const mechTool = kit.tools.find((t: any) => t.name === 'mechanics_lookup');
    expect(mechTool.input_schema.properties.source.enum).toContain('wiki');

    const ans = kit.runTool('mechanics_lookup', { source: 'wiki', query: '驱散' });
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

    const es = wikiLookup(trace, { query: 'disipación fuerte' }, { lang: 'es' });
    expect(es.background_only).toBe(true);
    expect(es.es_glossary).toBeTruthy();
    expect(es.en_glossary).toBeTruthy();
    expect(es.note).toContain('español natural');
  });

  it('exposes and forwards table pagination offset in review mechanics_lookup (e.g. table 86)', () => {
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' });
    const mechTool = kit.tools.find((t: any) => t.name === 'mechanics_lookup');
    expect(mechTool.input_schema.properties.offset).toEqual({ type: 'integer' });

    const page1: any = kit.runTool('mechanics_lookup', { source: 'wiki', table: '86', hero: 'all' });
    expect(page1.total_rows).toBeGreaterThan(60);
    expect(page1.next_offset).toBe(60);
    expect(page1.rows).toHaveLength(60);

    const page2: any = kit.runTool('mechanics_lookup', { source: 'wiki', table: '86', hero: 'all', offset: 60 });
    expect(page2.offset).toBe(60);
    expect(page2.rows.length).toBeGreaterThan(0);
    expect(page2.rows[0]).not.toEqual(page1.rows[0]);
  });

  it('builds a clean live result for brand-new upstream items without retaining local item_not_found error', async () => {
    const mockFetchJson = async (url: string) => {
      if (url.includes('/apg/mechanism/list')) return { data: { total: 0, list: [] } };
      if (url.includes('/apg/config/list')) return { data: [{ key: 'DOTA2最新版本', val: '7.43' }] };
      if (url.includes('/apg/item/info')) {
        return {
          data: {
            id: 99999,
            name_en: 'brand_new_patch_item',
            name_en_full: 'Brand New Patch Item',
            name_zh: '全新版本道具',
            item_cost: 1234,
            cate1: '商店物品',
            cate2: '升级物品',
            description: 'Grants +10 All Attributes.',
            note: JSON.stringify(['Cannot be disassembled.']),
            ability_map: '',
          },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res: any = await fetchLiveWikiEntry({
      mode: 'item',
      item: 'brand_new_patch_item',
      fetchJsonImpl: mockFetchJson,
    });
    expect(res.error).toBeUndefined();
    expect(res.kind).toBe('item');
    expect(res.key).toBe('brand_new_patch_item');
    expect(res.zh).toBe('全新版本道具');
    expect(res.cost).toBe(1234);
    expect(res.wiki_patch).toBe('7.43');
    expect(res.source_origin).toBe('live');
    expect(res.notes).toEqual(['Cannot be disassembled.']);
  });

  it('detects hero/item ability-only updates during incremental wiki sync even when mechanism/item list timestamps are unchanged', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wiki-sync-freshness-'));
    try {
      // Seed an existing snapshot at max_update_time = 1000
      writeFileSync(join(dir, 'meta.json'), JSON.stringify({
        source: 'https://wiki.dota2.com.cn',
        wiki_patch: '7.42a',
        fetched: '2026-11-30',
        max_update_time: 1000,
      }));
      writeFileSync(join(dir, 'hero-notes.json'), JSON.stringify({
        axe: { id: 2, slug: 'axe', zh: '斧王', en: 'Axe', abilities: [{ id: 5007, key: 'axe_berserkers_call' }] },
      }));
      writeFileSync(join(dir, 'item-notes.json'), JSON.stringify({
        blink: { id: 1, key: 'blink', zh: '闪烁匕首', en: 'Blink Dagger', abilities: [{ id: 501, key: 'item_blink' }] },
      }));

      let heroAbilityUpdateTime = 1000;
      const mockFetchJson = async (url: string) => {
        if (url.includes('/apg/config/list')) return { data: [{ key: 'DOTA2最新版本', val: '7.42a' }] };
        if (url.includes('/apg/real/mechanism/list')) return { data: { list: [{ id: 1, name: '驱散', content: '<p>test</p>', update_time: 900 }] } };
        if (url.includes('/apg/item/list')) {
          return { data: { list: [{ id: 1, name_en: 'blink', name_zh: '闪烁匕首', name_en_full: 'Blink Dagger', item_cost: 2250, ability_map: '501', update_time: 900 }] } };
        }
        if (url.includes('/apg/hero/abilities')) {
          return { data: [{ id: 5007, name_en: 'axe_berserkers_call', name_zh: '狂战士之吼', skill_notes: `<ul><li>updated@${heroAbilityUpdateTime}</li></ul>`, update_time: heroAbilityUpdateTime }] };
        }
        if (url.includes('/apg/item/abilities')) {
          return { data: [{ id: 501, name_en: 'item_blink', name_zh: '闪烁', skill_notes: '<ul><li>note</li></ul>', update_time: 900 }] };
        }
        if (url.includes('/apg/mechanism/list')) return { data: { total: 0, list: [] } };
        if (url.includes('/apg/index-config/list')) return { data: { list: [] } };
        if (url.includes('/datafeed/heroList')) return { result: { heroes: [{ id: 2, name: 'npc_dota_hero_axe', name_loc: '斧王', name_english_loc: 'Axe', primary_attr: 0 }] } };
        if (url.includes('/datafeed/hero?hero_id=2')) {
          return { result: { heroes: { id: 2, name: 'npc_dota_hero_axe', abilities: [{ id: 5007, name: 'axe_berserkers_call', name_loc: '狂战士之吼' }] } } };
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      // 1. All timestamps <= 1000 -> fast skip
      const unchanged: any = await buildWikiSnapshot({ outDir: dir, log: () => {}, fetchJsonImpl: mockFetchJson });
      expect(unchanged.changed).toBe(false);

      // 2. Only hero ability update_time advances to 2000 (patch, mechanisms, items stay at 900/7.42a) -> must rebuild!
      heroAbilityUpdateTime = 2000;
      const updated: any = await buildWikiSnapshot({ outDir: dir, log: () => {}, fetchJsonImpl: mockFetchJson });
      expect(updated.changed).toBe(true);
      expect(updated.meta.max_update_time).toBe(2000);
      const writtenHeroes = JSON.parse(readFileSync(join(dir, 'hero-notes.json'), 'utf8'));
      expect(writtenHeroes.axe.abilities[0].notes).toEqual(['updated@2000']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('invalidates cached wiki files automatically after an external sync without calling clearWikiCache', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wiki-external-sync-'));
    try {
      const writeSnap = (patch: string, updateTime: number, body: string) => {
        writeFileSync(join(dir, 'meta.json'), JSON.stringify({ wiki_patch: patch, max_update_time: updateTime }));
        writeFileSync(join(dir, 'index.json'), JSON.stringify({
          wiki_patch: patch,
          categories: [],
          en_aliases: {},
          en_glossary: {},
          mechanisms: [{ id: 1, name: '驱散', section: '状态效果', links: [], tables: 0 }],
          heroes: [],
          items: [],
        }));
        writeFileSync(join(dir, 'mechanisms.json'), JSON.stringify({
          驱散: { id: 1, name: '驱散', section: '状态效果', url: 'https://wiki.dota2.com.cn', body, links: [], tables: [] },
        }));
      };

      writeSnap('7.42a', 1000, 'Old dispel text v1');
      const first: any = wikiMechanic({ name: '驱散' }, { cacheDir: dir, bundledDir: dir });
      expect(first.wiki_patch).toBe('7.42a');
      expect(first.body).toBe('Old dispel text v1');

      // Simulate another process running `dota2ai wiki sync` (NO clearWikiCache call!)
      writeSnap('7.43', 2000, 'Updated dispel text v2 with fresh rules');
      const second: any = wikiMechanic({ name: '驱散' }, { cacheDir: dir, bundledDir: dir });
      expect(second.wiki_patch).toBe('7.43');
      expect(second.body).toBe('Updated dispel text v2 with fresh rules');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns complete damage order without truncation and supports offset continuation for >22k-char articles', () => {
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' });
    const dmgOrder: any = kit.runTool('mechanics_lookup', { source: 'wiki', query: 'damage order' });
    expect(dmgOrder.name).toBe('伤害结算流程');
    expect(dmgOrder.truncated).toBeUndefined();
    expect(dmgOrder.body.length).toBeGreaterThan(16_000);
    // Tail execution-damage section must be present in full
    expect(dmgOrder.body).toContain('斩杀');

    // Very long article (>22,000 chars) exposes next_offset and continues cleanly via offset
    const page1: any = kit.runTool('mechanics_lookup', { source: 'wiki', query: '常用测试指令' });
    expect(page1.truncated).toBe(true);
    expect(page1.next_offset).toBe(22_000);
    expect(page1.total_chars).toBeGreaterThan(22_000);

    const page2: any = kit.runTool('mechanics_lookup', { source: 'wiki', query: '常用测试指令', offset: page1.next_offset });
    expect(page2.offset).toBe(22_000);
    expect(page2.truncated).toBeUndefined();
    expect(page2.body.length).toBeGreaterThan(100);
    expect(page2.body).not.toBe(page1.body.slice(0, page2.body.length));
  });

  it('preserves literal angle brackets in transcribed formulas across HTML cleanup and in bundled 攻击速度 snapshot', () => {
    const { body } = htmlToLosslessMarkdown('<p><img src="https://example.test/as.png"></p>', {
      formulasOverlay: {
        'https://example.test/as.png': {
          title: '攻速流程',
          text: '3. 定值额外攻速\n   <- 左侧输入：百分比减攻速调整\n4. 标准攻速下限\n分支三（基础攻击间隔）',
        },
      },
    });
    expect(body).toContain('<- 左侧输入：百分比减攻速调整');
    expect(body).toContain('4. 标准攻速下限');
    expect(body).toContain('分支三（基础攻击间隔）');

    const asMech: any = wikiMechanic({ name: '攻击速度' });
    expect(asMech.body).toContain('<- 左侧输入');
    expect(asMech.body).toContain('分支三（基础攻击间隔结算流程）');
  });

  it('preserves English ability names (e.g. Morphling Morph) when syncing from a packaged layout without repo constants', async () => {
    const bundledDir = mkdtempSync(join(tmpdir(), 'wiki-packaged-bundled-'));
    const cacheDir = mkdtempSync(join(tmpdir(), 'wiki-packaged-cache-'));
    try {
      // Simulate packaged CLI `data/wiki/en-abilities.json` (no repo constants accessible)
      writeFileSync(join(bundledDir, 'en-abilities.json'), JSON.stringify({
        morphling_morph_agi: 'Attribute Shift (Agility Gain)',
        morphling_replicate: 'Morph',
      }));
      const enMap = loadEnglishAbilityNames({ extraDirs: [bundledDir], includeRepoSources: false });
      expect(enMap.get('morphling_replicate')).toBe('Morph');

      const mockFetchJson = async (url: string) => {
        if (url.includes('/apg/config/list')) return { data: [{ key: 'DOTA2最新版本', val: '7.42a' }] };
        if (url.includes('/apg/real/mechanism/list')) return { data: { list: [] } };
        if (url.includes('/apg/item/list')) return { data: { list: [] } };
        if (url.includes('/apg/mechanism/list')) return { data: { total: 0, list: [] } };
        if (url.includes('/apg/index-config/list')) return { data: { list: [] } };
        if (url.includes('/datafeed/heroList')) {
          return { result: { heroes: [{ id: 10, name: 'npc_dota_hero_morphling', name_loc: '变体精灵', name_english_loc: 'Morphling', primary_attr: 1 }] } };
        }
        if (url.includes('/datafeed/hero?hero_id=10')) {
          return {
            result: {
              heroes: {
                id: 10,
                name: 'npc_dota_hero_morphling',
                abilities: [
                  { id: 5055, name: 'morphling_morph_agi', name_loc: '属性变换（敏捷获取）' },
                  { id: 5057, name: 'morphling_replicate', name_loc: '变形' },
                ],
              },
            },
          };
        }
        if (url.includes('/apg/hero/abilities')) {
          return {
            data: [
              { id: 5055, name_en: 'morphling_morph_agi', name_zh: '属性变换（敏捷获取）', update_time: 1000 },
              { id: 5057, name_en: 'morphling_replicate', name_zh: '变形', update_time: 1000 },
            ],
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      await buildWikiSnapshot({
        outDir: cacheDir,
        force: true,
        log: () => {},
        fetchJsonImpl: mockFetchJson,
        extraAbilityDirs: [bundledDir],
        includeRepoAbilitySources: false,
      });

      const resolved: any = wikiHero({ hero: 'morphling', ability: 'Morph' }, { cacheDir, bundledDir: cacheDir });
      expect(resolved.error).toBeUndefined();
      expect(resolved.ability.key).toBe('morphling_replicate');
      expect(resolved.ability.en).toBe('Morph');
    } finally {
      rmSync(bundledDir, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('preserves mechanic --offset on both live success and live fallback', async () => {
    // 1. Live fallback (upstream error) must preserve offset=22000 instead of resetting to page 1
    const fb: any = await fetchLiveWikiEntry({
      mode: 'mechanic',
      name: '常用测试指令',
      offset: 22_000,
      fetchJsonImpl: async () => { throw new Error('offline'); },
    });
    expect(fb.live_fallback).toBe(true);
    expect(fb.offset).toBe(22_000);
    expect(fb.truncated).toBeUndefined();
    expect(fb.body.length).toBeGreaterThan(100);

    // 2. Live success slices long body using offset + maxChars
    const liveOk: any = await fetchLiveWikiEntry({
      mode: 'mechanic',
      name: '驱散',
      offset: 10,
      maxChars: 15,
      fetchJsonImpl: async (url: string) => {
        if (url.includes('/apg/mechanism/list')) return { data: { total: 0, list: [] } };
        if (url.includes('/apg/config/list')) return { data: [{ key: 'DOTA2最新版本', val: '7.42a' }] };
        if (url.includes('/apg/real/mechanism/list')) {
          return { data: { list: [{ id: 1, name: '驱散', content: '<p>0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ</p>', update_time: 1000 }] } };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });
    expect(liveOk.source_origin).toBe('live');
    expect(liveOk.offset).toBe(10);
    expect(liveOk.truncated).toBe(true);
    expect(liveOk.next_offset).toBe(25);
    expect(liveOk.body.startsWith('ABCDEFGHIJKLMNO')).toBe(true);
  });

  it('parses Markdown sections (skipping code fences and cleaning wiki links) and routes section across wikiMechanic, live, dispatch, reference_lookup, and HTTP', async () => {
    const sampleMd = [
      'Intro line',
      '```md',
      '## Fake Heading Inside Code',
      '```',
      '## Overview ###',
      'Top text',
      '### [Damage Order](wiki:mechanic:伤害结算流程)',
      'Order details',
      '#### Sub Detail',
      'Leaf details',
      '### Final Section',
      'End text',
    ].join('\n');
    const parsed = parseMarkdownSections(sampleMd);
    expect(parsed.map(({ level, title }) => ({ level, title }))).toEqual([
      { level: 2, title: 'Overview' },
      { level: 3, title: 'Damage Order' },
      { level: 4, title: 'Sub Detail' },
      { level: 3, title: 'Final Section' },
    ]);
    // Parent section (level 3) spans through child (level 4) until next level <= 3 heading.
    expect(sampleMd.slice(parsed[1].start, parsed[1].end)).toContain('Leaf details');
    expect(sampleMd.slice(parsed[1].start, parsed[1].end)).not.toContain('End text');
    expect(parsed[1].chars).toBe(sampleMd.slice(parsed[1].start, parsed[1].end).trimEnd().length);
    expect(parseMarkdownSections('No headings here')).toEqual([]);

    // wikiMechanic attaches toc and matches exact -> prefix -> substring (case-insensitive)
    const dmgFull: any = wikiMechanic({ name: 'damage order' });
    expect(Array.isArray(dmgFull.toc) && dmgFull.toc.length).toBeGreaterThan(5);
    expect(dmgFull.toc.every((s: any) => typeof s.level === 'number' && typeof s.title === 'string' && typeof s.chars === 'number')).toBe(true);

    const exact: any = wikiMechanic({ name: 'damage order', section: '概要' });
    expect(exact.selected_section).toBe('概要');
    expect(exact.body).toContain('### 概要');
    expect(exact.body.length).toBeLessThan(dmgFull.body.length);

    const prefix: any = wikiMechanic({ name: 'damage order', section: '攻击伤害调整' });
    expect(prefix.selected_section).toBe('攻击伤害调整结算流程');

    const sub: any = wikiMechanic({ name: 'damage order', section: 'baseattack_bonusdamage' });
    expect(sub.selected_section).toContain('MODIFIER_PROPERTY_BASEATTACK_BONUSDAMAGE');

    const miss: any = wikiMechanic({ name: 'damage order', section: 'nonexistent_heading_xyz' });
    expect(miss).toMatchObject({
      error: 'section_not_found',
      kind: 'mechanic',
      name: '伤害结算流程',
      section: 'nonexistent_heading_xyz',
      hint: 'Pick a section title from toc or omit section to read from the start.',
    });
    expect(miss.toc.length).toBeGreaterThan(5);

    // Auto-route to wikiMechanic when section is passed without mode (dispatchWikiQuery + reference_lookup)
    const autoDisp: any = dispatchWikiQuery({ query: 'damage order', section: '概要', lang: 'en' });
    expect(autoDisp.kind).toBe('mechanic');
    expect(autoDisp.selected_section).toBe('概要');
    const autoMiss: any = dispatchWikiQuery({ query: 'damage order', section: 'missing_sec' });
    expect(autoMiss.error).toBe('section_not_found');

    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' });
    const mechTool = kit.tools.find((t: any) => t.name === 'mechanics_lookup');
    expect(mechTool.input_schema.properties.section).toEqual({ type: 'string' });
    const refSec: any = kit.runTool('mechanics_lookup', { source: 'wiki', query: 'damage order', section: '概要' });
    expect(refSec.kind).toBe('mechanic');
    expect(refSec.selected_section).toBe('概要');
    expect(refSec.toc.length).toBeGreaterThan(5);
    expect(refSec.background_only).toBe(true);

    // HTTP contract forwards section and maps section_not_found -> 404
    const handlers = createAgentHandlers({ service: {} });
    const httpOk = handlers.wiki({ mode: 'mechanic', q: 'damage order', section: '概要' });
    expect(httpOk.status).toBe(200);
    expect(httpOk.body.selected_section).toBe('概要');
    const httpMiss = handlers.wiki({ mode: 'mechanic', q: 'damage order', section: 'no_such_sec' });
    expect(httpMiss.status).toBe(404);
    expect(httpMiss.body.code).toBe('section_not_found');
    expect(httpMiss.body.toc.length).toBeGreaterThan(5);

    // fetchLiveWikiEntry preserves section on both live fallback and live success
    const liveFb: any = await fetchLiveWikiEntry({
      mode: 'mechanic',
      name: 'damage order',
      section: '概要',
      fetchJsonImpl: async () => { throw new Error('offline'); },
    });
    expect(liveFb.live_fallback).toBe(true);
    expect(liveFb.selected_section).toBe('概要');

    const liveSec: any = await fetchLiveWikiEntry({
      mode: 'mechanic',
      name: '驱散',
      section: 'beta',
      fetchJsonImpl: async (url: string) => {
        if (url.includes('/apg/mechanism/list')) return { data: { total: 0, list: [] } };
        if (url.includes('/apg/config/list')) return { data: [{ key: 'DOTA2最新版本', val: '7.42a' }] };
        if (url.includes('/apg/real/mechanism/list')) {
          return { data: { list: [{ id: 1, name: '驱散', content: '<h3>Alpha</h3><p>First</p><h3>Beta Section</h3><p>Second</p>', update_time: 1000 }] } };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });
    expect(liveSec.source_origin).toBe('live');
    expect(liveSec.selected_section).toBe('Beta Section');
    expect(liveSec.body).toContain('Second');
    expect(liveSec.body).not.toContain('First');
    expect(liveSec.toc).toHaveLength(2);
  });

  it('exposes include_items on mechanics_lookup/HTTP and returns item interactions when following incomplete-table next_lookup', () => {
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' });
    const mechTool = kit.tools.find((t: any) => t.name === 'mechanics_lookup');
    expect(mechTool.input_schema.properties.include_items).toEqual({ type: 'boolean' });

    // Open incomplete table 146 (Linken's) in a match review and execute the exact suggested next_lookup.
    const t146: any = kit.runTool('mechanics_lookup', { source: 'wiki', table: '146' });
    expect(t146.incomplete_upstream).toBe(true);
    expect(t146.next_lookup).toEqual({
      tool: 'mechanics_lookup',
      args: { source: 'wiki', mode: 'interact', query: 'linkens', include_items: true },
      topics: ['linkens'],
    });
    expect(t146.hint).toContain('include_items: true');

    const followed146: any = kit.runTool(t146.next_lookup.tool, t146.next_lookup.args);
    expect(followed146.kind).toBe('interact');
    expect(followed146.match_scoped).toBe(true);
    expect(JSON.stringify(followed146).length).toBeLessThanOrEqual(24_000);
    const linkensEntries: any[] = followed146.interactions?.blocked_by_linkens ?? [];
    const linkensItems = linkensEntries.filter((e) => e && e.item);
    expect(linkensItems.length).toBeGreaterThan(0);

    // Same for table 182 (Break): following next_lookup includes Silver Edge alongside match heroes.
    const t182: any = kit.runTool('mechanics_lookup', { source: 'wiki', table: '182' });
    const followed182: any = kit.runTool(t182.next_lookup.tool, t182.next_lookup.args);
    expect(followed182.match_scoped).toBe(true);
    const breakItems = Object.values<any[]>(followed182.interactions ?? {}).flat().filter((e) => e && e.item);
    expect(breakItems.some((e) => e.item === 'silver_edge')).toBe(true);

    // Without include_items, match-scoped interact omits items by default.
    const heroesOnly: any = kit.runTool('mechanics_lookup', { source: 'wiki', mode: 'interact', query: 'linkens' });
    const heroesOnlyItems = (heroesOnly.interactions?.blocked_by_linkens ?? []).filter((e: any) => e && e.item);
    expect(heroesOnlyItems).toHaveLength(0);

    // HTTP contract parses include_items and rejects invalid values.
    const handlers = createAgentHandlers({ service: {} });
    const httpWithItems = handlers.wiki({ mode: 'interact', heroes: 'axe', topics: 'linkens', include_items: 'true' });
    expect(httpWithItems.status).toBe(200);
    expect((httpWithItems.body.interactions?.blocked_by_linkens ?? []).some((e: any) => e?.item)).toBe(true);
    const httpBadFlag = handlers.wiki({ mode: 'interact', heroes: 'axe', topics: 'linkens', include_items: 'maybe' });
    expect(httpBadFlag.status).toBe(400);
  });
});
