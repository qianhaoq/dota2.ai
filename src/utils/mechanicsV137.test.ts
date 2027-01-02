import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { AGENT_TOOLS, runAgentLookup } from '../../lib/agent/consolidatedTools.js';
import { DEEP_REVIEW_PROMPT_VERSION, SUBMIT_REVIEW, deepReviewSystem, verifyReview } from '../../lib/agent/deepReview.js';
import { kbItem, kbPatchCompatibility } from '../../lib/data/kb/query.js';
import { kbLookup } from '../../lib/agent/wikiLookup.js';
import { patchForGame } from '../../lib/agent/patchData.js';
import { buildCheck } from '../../lib/agent/situationTools.js';
import { draftReport } from '../../lib/agent/draftReport.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

const CJK_RE = /[\u4e00-\u9fff]/;

/** Clone the real fixture and substitute specific heroes + match_id for deterministic 7.41f testing. */
function makeTideVsUrsa741fTrace() {
  const t: any = structuredClone(trace);
  t.match_id = 9091400302; // 7.41f
  const myTeam = t.heroes.find((h: any) => h.key === 'beastmaster').team;
  const swapSeat = (oldKey: string, newKey: string) => {
    const idx = t.heroes.findIndex((h: any) => h.key === oldKey);
    const oldNpc = t.heroes[idx].npc;
    const newNpc = `npc_dota_hero_${newKey}`;
    t.heroes[idx].key = newKey;
    t.heroes[idx].npc = newNpc;
    const nameIdx = t.names.indexOf(oldNpc);
    if (nameIdx >= 0) t.names[nameIdx] = newNpc;
    return idx;
  };
  const meIdx = swapSeat('beastmaster', 'tidehunter');
  const allyWarlockIdx = swapSeat('undying', 'warlock');
  const ursaIdx = swapSeat('phantom_assassin', 'ursa');
  const undyIdx = swapSeat('axe', 'undying');
  const lycanIdx = swapSeat('necrolyte', 'lycan');
  const dpIdx = swapSeat('mirana', 'death_prophet');
  // Replace PA's BKB in trace.items with Ursa items WITHOUT BKB, and give ally Warlock Force Staff.
  t.items[ursaIdx] = {
    item_bfury: { held: [[870, 2600]] },
    item_blink: { held: [[1040, 2600]] },
    item_basher: { held: [[1380, 2600]] },
  };
  t.items[allyWarlockIdx] = {
    ...(t.items[allyWarlockIdx] ?? {}),
    item_force_staff: { held: [[1500, 2600]] },
  };
  void meIdx; void undyIdx; void lycanIdx; void dpIdx; void myTeam;
  return { t, ursaIdx, allyWarlockIdx };
}

describe('PR A (Prompt v137): cross-patch filtered KB mechanics, dual-mode item mechanics, killer_built_bkb & no next_game_focus', () => {
  it('filters 7.42a KB per-ability and per-item onto 7.41f without leaking 7.42-only abilities, innates, flags, or items', () => {
    const { t } = makeTideVsUrsa741fTrace();

    const buildBrief: any = buildCheck(t, { hero: 'tidehunter', detail: 'brief' }, { lang: 'en' });
    const buildFull: any = buildCheck(t, { hero: 'tidehunter' }, { lang: 'en' });
    const draft: any = draftReport(t, { hero: 'tidehunter' }, { lang: 'en' });

    expect(buildBrief.data_patch).toBe('7.41f');
    expect(Array.isArray(buildBrief.enemy_kit_mechanics)).toBe(true);
    expect(buildBrief.enemy_kit_mechanics).toHaveLength(5);
    expect(buildBrief.gaps).toContainEqual({
      topic: 'enemy_kit_mechanics',
      reason: 'kb_compiled_for_7.42a_filtered_to_7.41f',
    });

    // 1. 7.42-only shard ability (Undying Bite) and 7.42-only innate (Lycan Pack Hunter) are 100% excluded on 7.41f.
    const undyKit = buildBrief.enemy_kit_mechanics.find((x: any) => x.enemy === 'undying');
    const lycanKit = buildBrief.enemy_kit_mechanics.find((x: any) => x.enemy === 'lycan');
    const dpKit = buildBrief.enemy_kit_mechanics.find((x: any) => x.enemy === 'death_prophet');
    const ursaKit = buildBrief.enemy_kit_mechanics.find((x: any) => x.enemy === 'ursa');

    expect(JSON.stringify(undyKit)).not.toMatch(/bite/i);
    expect(JSON.stringify(lycanKit)).not.toMatch(/pack_hunter/i);
    // 7.41f Death Prophet Spirit Siphon did NOT pierce BKB (pierces: false in 7.41f vs true in 7.42a).
    expect(dpKit?.bkb_piercing ?? []).not.toContain('spirit_siphon');
    // Ursa's real 7.41f mechanics ARE present.
    expect(ursaKit?.dispellable_buffs).toContain('overpower');
    expect(ursaKit?.breakable_passives).toContain('fury_swipes');
    expect(ursaKit?.counter_archetypes).toContain('undispellable_attack_stacker');

    // 2. Ursa has counter mechanics, dual-mode cyclone mechanics and the current pro lift, without BKB.
    const ursaBrief = buildBrief.answers_to_top_killers.find((k: any) => k.killer === 'ursa');
    expect(ursaBrief).toBeTruthy();
    expect(ursaBrief.killer_built_bkb).toBe(false);
    expect(ursaBrief.counter_mechanics?.map((c: any) => c.id)).toEqual(
      expect.arrayContaining(['undispellable_attack_stacker', 'dispellable_save_or_buff']),
    );
    // 7.42-only item skypiercer never appears on 7.41f.
    expect(JSON.stringify(buildBrief)).not.toContain('skypiercer');
    // 7.42a-only item active_mechanics numbers (Nullifier 60% Force Staff nerf) never leak onto 7.41f.
    const nullifier741 = buildFull.answers_to_top_killers
      .find((k: any) => k.killer === 'ursa')
      ?.items_acting_on_their_damage?.stop_it?.find((i: any) => i.item === 'nullifier');
    expect(nullifier741?.active_mechanics).toBeUndefined();

    const proCyclone = ursaBrief.pro_items_against_this_killer?.find((x: any) => x.item === 'cyclone');
    expect(proCyclone).toBeTruthy();
    // The replay is fixed, but the independent pro sample is refreshed on schedule.
    const snapshot = JSON.parse(readFileSync(new URL('../../lib/data/reference/data/item-vs.json', import.meta.url), 'utf8'));
    const [item, against, usual, games] = snapshot.item_vs[29][70][0]; // Tidehunter vs Ursa
    expect(item).toBe('cyclone');
    expect(games).toBeGreaterThanOrEqual(30);
    expect(against).toBeGreaterThan(usual);
    expect(usual).toBeGreaterThan(0);
    expect(proCyclone).toMatchObject({
      share_of_pro_games_against_this_hero: against,
      share_usually: usual,
      pro_games: games,
      lift_ratio: Math.round((against / usual) * 10) / 10,
    });
    expect(proCyclone.active_mechanics).toMatch(/on enemy/i);
    expect(proCyclone.active_mechanics).toMatch(/on self/i);
    expect(proCyclone.active_mechanics).toMatch(/Blink/i);

    const fullStopCyclone = buildFull.answers_to_top_killers
      .find((k: any) => k.killer === 'ursa')
      ?.items_acting_on_their_damage?.stop_it?.find((x: any) => x.item === 'cyclone');
    expect(fullStopCyclone?.active_mechanics).toBe(proCyclone.active_mechanics);
    const stopGhost = ursaBrief.stop_it_items?.items?.find((x: any) => x.item === 'ghost');
    expect(stopGhost?.active_mechanics).toMatch(/30% extra magic damage/i);

    const reposForce = ursaBrief.reposition_items?.find((x: any) => x.item === 'force_staff');
    expect(reposForce?.active_mechanics).toMatch(/600 units/i);
    expect(reposForce?.allies_already_built).toEqual(expect.arrayContaining([
      'dark_willow 21:02',
      'warlock 25:00',
    ]));

    // 3. draft.match_kb_interactions is present on 7.41f, excludes Undying bite / Lycan pack_hunter / DP spirit_siphon BKB pierce, with explicit gap.
    expect(draft.match_kb_interactions).not.toBeNull();
    expect(JSON.stringify(draft.match_kb_interactions)).not.toMatch(/undying:bite|pack_hunter/i);
    expect(draft.match_kb_interactions.enemy?.bkb_piercing_threats ?? []).not.toContain('death_prophet:spirit_siphon');
    expect(draft.match_kb_interactions.dispellable_enemy_buffs).toContain('ursa:overpower');
    expect(draft.gaps).toContainEqual({
      topic: 'match_kb_interactions',
      reason: 'kb_compiled_for_7.42a_filtered_to_7.41f',
    });

    // 4. kbLookup NEVER emits kb_verified_facts on cross-major 7.41f (strict verification intact).
    const kbAb741: any = kbLookup(t, { mode: 'hero', hero: 'ursa', ability: 'ursa_overpower' }, { lang: 'en' });
    expect(kbAb741.patch_matched).toBe(false);
    expect(kbAb741.kb_verified_facts).toBeUndefined();
  });

  it('Codex P1 regression: applies 7.41f release flag overrides to innate abilities (Grimstroke Ink Trail pierces: false, Spirit Breaker Bull Rush dispel: no)', () => {
    const grim741: any = structuredClone(trace);
    grim741.match_id = 9091400302; // 7.41f
    const myTeam = grim741.heroes.find((h: any) => h.key === 'beastmaster').team;
    const swapEnemy = (slotIdx: number, newKey: string) => {
      const oldNpc = grim741.heroes[slotIdx].npc;
      const newNpc = `npc_dota_hero_${newKey}`;
      grim741.heroes[slotIdx].key = newKey;
      grim741.heroes[slotIdx].npc = newNpc;
      const nameIdx = grim741.names.indexOf(oldNpc);
      if (nameIdx >= 0) grim741.names[nameIdx] = newNpc;
    };
    const enemySlots = grim741.heroes
      .map((h: any, idx: number) => ({ h, idx }))
      .filter(({ h }: any) => h.team !== myTeam)
      .map(({ idx }: any) => idx);
    swapEnemy(enemySlots[0], 'grimstroke');
    swapEnemy(enemySlots[1], 'spirit_breaker');
    swapEnemy(enemySlots[2], 'invoker');

    // buildCheck: Grimstroke innate `ink_trail` has `pierces: false` in 7.41f -> excluded from bkb_piercing and wiki_mechanics.pierces_bkb;
    // real BKB-piercing ultimate `soul_chain` stays intact.
    const buildBrief: any = buildCheck(grim741, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en' });
    const buildGrimFull: any = buildCheck(grim741, { hero: 'beastmaster', killer: 'grimstroke' }, { lang: 'en' });
    const grimKit = buildBrief.enemy_kit_mechanics.find((x: any) => x.enemy === 'grimstroke');
    expect(grimKit).toBeTruthy();
    expect(grimKit.bkb_piercing ?? []).not.toContain('ink_trail');
    expect(grimKit.hard_controls).toContain('soul_chain(leash,bkb)');
    const grimKiller = buildGrimFull.answers_to_top_killers.find((k: any) => k.killer === 'grimstroke');
    expect(grimKiller?.wiki_mechanics?.pierces_bkb?.grimstroke_ink_trail).toBeUndefined();
    expect(grimKiller?.wiki_mechanics?.pierces_bkb?.grimstroke_soul_chain).toBe(true);

    // Spirit Breaker innate `bull_rush` (`dispel: 'no'` in 7.41f) & Invoker `deafening_blast` (`dispel: 'no'` in 7.41f)
    // honor release dispel overrides rather than retaining KB dispellable flags.
    const buildSbFull: any = buildCheck(grim741, { hero: 'beastmaster', killer: 'spirit_breaker' }, { lang: 'en' });
    const sbKiller = buildSbFull.answers_to_top_killers.find((k: any) => k.killer === 'spirit_breaker');
    expect(sbKiller?.wiki_mechanics?.dispelled_by?.spirit_breaker_bull_rush).not.toBe('basic');
    const buildInvFull: any = buildCheck(grim741, { hero: 'beastmaster', killer: 'invoker' }, { lang: 'en' });
    const invKiller = buildInvFull.answers_to_top_killers.find((k: any) => k.killer === 'invoker');
    expect(String(invKiller?.wiki_mechanics?.dispelled_by?.invoker_deafening_blast ?? '')).not.toMatch(/basic/);

    // draftReport: match_kb_interactions excludes `grimstroke:ink_trail` from enemy bkb_piercing_threats while keeping `grimstroke:soul_chain`.
    const draft: any = draftReport(grim741, { hero: 'beastmaster' }, { lang: 'en' });
    expect(draft.match_kb_interactions).not.toBeNull();
    expect(draft.match_kb_interactions.enemy?.bkb_piercing_threats ?? []).not.toContain('grimstroke:ink_trail');
    expect(draft.match_kb_interactions.enemy?.bkb_piercing_threats).toContain('grimstroke:soul_chain');
  });

  it('keeps enemy_kit_mechanics and match_kb_interactions strictly null on unknown, older_than_7.40, and >1-major-old (7.40) patches', () => {
    // Unknown patch (no match_id, no match)
    const unkTrace: any = { ...trace, match_id: undefined };
    expect((buildCheck(unkTrace, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en' }) as any).enemy_kit_mechanics).toBeNull();
    expect((draftReport(unkTrace, { hero: 'beastmaster' }, { lang: 'en' }) as any).match_kb_interactions).toBeNull();

    // Older than 7.40 (match_id: 9501 -> reason: older_than_7.40)
    const ancientTrace: any = { ...trace, match_id: 9501 };
    const ancientPd = patchForGame(ancientTrace.match_id, null);
    expect(kbPatchCompatibility(ancientPd, '7.42a').usable).toBe(false);
    expect((buildCheck(ancientTrace, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en' }) as any).enemy_kit_mechanics).toBeNull();
    expect((draftReport(ancientTrace, { hero: 'beastmaster' }, { lang: 'en' }) as any).match_kb_interactions).toBeNull();

    // 7.40 (>1 major patch away from 7.42a)
    const trace740: any = { ...trace, match_id: undefined };
    const b740: any = buildCheck(trace740, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en', match: { patch: 59 } });
    const d740: any = draftReport(trace740, { hero: 'beastmaster' }, { lang: 'en', match: { patch: 59 } });
    expect(b740.data_patch).toMatch(/^7\.40/);
    expect(b740.enemy_kit_mechanics).toBeNull();
    expect(d740.match_kb_interactions).toBeNull();
    expect(b740.gaps).toContainEqual(expect.objectContaining({ topic: 'enemy_kit_mechanics', reason: expect.stringMatching(/^kb_compiled_for_7\.42a_differs_from_game_patch_7\.40/) }));
  });

  it('verifies killer_built_bkb honors exact timestamp, false when tracked without BKB, and null when enemy inventory is blanked (Unknown != false)', () => {
    // Real match 9100904020: PA built Black King Bar -> exact first_held clock string
    const paReal: any = buildCheck(trace, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en', match });
    const paKiller = paReal.answers_to_top_killers.find((k: any) => k.killer === 'phantom_assassin');
    expect(typeof paKiller?.killer_built_bkb).toBe('string');
    expect(paKiller.killer_built_bkb).toMatch(/^\d+:\d{2}$/);

    // Blank entire trace.items -> killer_built_bkb MUST be null (never false) + gap
    const noItemsTrace: any = { ...trace, items: undefined };
    const noItemsBuild: any = buildCheck(noItemsTrace, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en', match });
    const paNoItems = noItemsBuild.answers_to_top_killers.find((k: any) => k.killer === 'phantom_assassin');
    expect(paNoItems.killer_built_bkb).toBeNull();
    expect(noItemsBuild.gaps).toContainEqual(expect.objectContaining({ topic: 'killer_built_bkb' }));

    // Blank only PA's inventory slot to {} -> killer_built_bkb MUST be null (never false)
    const paIdx = trace.heroes.findIndex((h: any) => h.key === 'phantom_assassin');
    const emptySlotTrace: any = structuredClone(trace);
    emptySlotTrace.items[paIdx] = {};
    const emptySlotBuild: any = buildCheck(emptySlotTrace, { hero: 'beastmaster', detail: 'brief' }, { lang: 'en', match });
    const paEmpty = emptySlotBuild.answers_to_top_killers.find((k: any) => k.killer === 'phantom_assassin');
    expect(paEmpty.killer_built_bkb).toBeNull();

    // Blank ally inventory -> allies_already_built omitted and my_team_aura_and_utility_items is null
    const { t: t741, allyWarlockIdx } = makeTideVsUrsa741fTrace();
    t741.items[allyWarlockIdx] = null;
    const blankAllyBuild: any = buildCheck(t741, { hero: 'tidehunter', detail: 'brief' }, { lang: 'en' });
    expect(blankAllyBuild.my_team_aura_and_utility_items).toBeNull();
    const ursaBlankAlly = blankAllyBuild.answers_to_top_killers.find((k: any) => k.killer === 'ursa');
    expect(ursaBlankAlly.reposition_items?.find((x: any) => x.item === 'force_staff')?.allies_already_built).toBeUndefined();
  });

  it('compiles accurate, CJK-free dual-mode item active_mechanics grounded in Valve constants', () => {
    const items = ['cyclone', 'wind_waker', 'heavens_halberd', 'ghost', 'force_staff', 'lotus_orb', 'blink', 'aeon_disk', 'nullifier', 'glimmer_cape', 'pipe', 'crimson_guard', 'blade_mail', 'bloodthorn', 'skadi'];
    for (const k of items) {
      const it: any = (kbItem(k) as any)?.item;
      expect(it?.active_mechanics, `missing active_mechanics on ${k}`).toBeTruthy();
      expect(CJK_RE.test(it.active_mechanics), `CJK leaked in ${k}`).toBe(false);
    }
    expect((kbItem('cyclone') as any).item.active_mechanics).toMatch(/Dual-mode 2\.5s.*on enemy.*on self.*Blink/i);
    expect((kbItem('wind_waker') as any).item.active_mechanics).toMatch(/self, ally, or enemy.*300 speed/i);
    // Ghost Scepter is 30% extra magic damage in Valve's constants (never 40%).
    expect((kbItem('ghost') as any).item.active_mechanics).toMatch(/30% extra magic damage/i);
    expect((kbItem('ghost') as any).item.active_mechanics).not.toMatch(/40%/);
  });

  it('Prompt v160 keeps next_game_focus and legacy chapters removed from SUBMIT_REVIEW and stays within all hard caps', () => {
    expect(DEEP_REVIEW_PROMPT_VERSION).toBe(188);
    const props = SUBMIT_REVIEW.input_schema.properties as Record<string, any>;
    expect(props.next_game_focus).toBeUndefined();
    expect(props.chapters).toBeUndefined();
    expect(Object.keys(props).sort()).toEqual(['blind_spots', 'comparisons', 'draft_blueprint', 'findings', 'game_plan', 'highlights', 'players', 'story', 'verdict', 'watch']);
    expect(props.comparisons).toMatchObject({type:'array',maxItems:3});
    expect(SUBMIT_REVIEW.input_schema.required).not.toContain('comparisons');
    expect(props.watch).toMatchObject({
      type: 'array', maxItems: 4,
      items: { type: 'object', required: ['ref', 'ally', 'enemy'], additionalProperties: false },
    });
    expect(Object.keys(props.watch.items.properties).sort()).toEqual(['ally', 'enemy', 'ref']);
    expect(SUBMIT_REVIEW.input_schema.required).not.toContain('watch');

    expect(AGENT_TOOLS.length).toBeLessThanOrEqual(25);
    for (const t of AGENT_TOOLS) expect(t.description.length).toBeLessThanOrEqual(450);

    const toolsJson = JSON.stringify(AGENT_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema })));
    const submitJson = JSON.stringify(SUBMIT_REVIEW);
    const en = deepReviewSystem('en');
    const zh = deepReviewSystem('zh');
    const es = deepReviewSystem('es');
    expect(Buffer.byteLength(en, 'utf8')).toBeLessThan(10_000);
    expect(Buffer.byteLength(es, 'utf8')).toBeLessThan(10_000);
    expect(toolsJson.length + en.length + submitJson.length).toBeLessThan(20_000);
    expect(toolsJson.length + zh.length + submitJson.length).toBeLessThan(20_000);
    expect(toolsJson.length + es.length + submitJson.length).toBeLessThan(20_000);
    const ru = deepReviewSystem('ru');
    expect(Buffer.byteLength(ru, 'utf8')).toBeLessThan(10_000);
    expect(toolsJson.length + ru.length + submitJson.length).toBeLessThan(20_000);

    expect(en).not.toContain('next_game_focus');
    expect(zh).not.toContain('next_game_focus');
    expect(es).not.toContain('next_game_focus');
    expect(en).toContain('lift_ratio');
    expect(en).toContain('killer_built_bkb');
    expect(en).toContain('active_mechanics');
    expect(en).toContain('allies_already_built');

    // Backwards compatibility: verifyReview & focusOf still validate historical payloads with next_game_focus
    const legacy = {
      verdict: 'Won the 15:05 fight.',
      highlights: [],
      findings: [],
      game_plan: {
        main_reason: 'your_play',
        why: 'Won the 15:05 fight.',
        tempo_check: [
          { phase: 'early', should: 'Frontline top lane.', actual: 'Axe played frontline.', evidence: [{ refs: ['overview'], fact: 'Fight at 15:05.' }] },
          { phase: 'mid', should: 'Convert fights into towers.', actual: 'Won fight at 15:05.', evidence: [{ refs: ['overview'], fact: 'Fight at 15:05.' }] },
        ],
      },
      blind_spots: [],
      next_game_focus: {
        title: 'Push after picks',
        cue: 'After two enemies die in a midgame fight',
        action: 'Hit the closest lane tower with allies',
        why: 'The 15:05 fight opened mid tier 1.',
        check_domain: 'post_fight_objectives',
      },
    };
    const sources = [{
      player_hero: 'axe',
      hero_names: { axe: 'Axe' },
      place_names: {},
      ref: 'overview',
      fights: [{ ref: 'fight:1', clock: '15:05–15:07' }],
    }];
    const check = verifyReview(legacy, sources, [], { requireStructure: true });
    expect(check.ok).toBe(true);

    // Real brief item_analysis stays far smaller than full detail even after PR-B1 slimmed the 5.1 KB full note (< 1 KB)
    const briefWrapped: any = runAgentLookup(trace, 'item_analysis', { hero: 'beastmaster' }, { lang: 'zh', match });
    const fullDetail: any = runAgentLookup(trace, 'item_analysis', { hero: 'beastmaster', mode: 'killer_detail' }, { lang: 'zh', match });
    expect(fullDetail.note.length).toBeLessThan(1000);
    expect(JSON.stringify(briefWrapped.build).length).toBeLessThan(JSON.stringify(fullDetail).length * 0.6);
  });
});
