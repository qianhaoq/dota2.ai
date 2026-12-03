import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { heroAbilities, KNOWLEDGE_TOOLS, laneReport, proItemChoices } from '../../lib/agent/knowledgeTools.js';
import { proItemsFor } from '../../lib/agent/proItems.js';
import { patchData } from '../../lib/agent/patchData.js';
import { KNOWN_ZH_NAMES, abilityName, namesIn, resolveRef } from '../../lib/agent/evidence.js';
import { verifyReview } from '../../lib/agent/deepReview.js';
import { openDotaLaneFor } from '../../lib/agent/scoreboard.js';
import { STATIC_HEROES } from '../../packages/review-engine/src/staticHeroes.js';
import { deepReviewProvider } from '../../lib/agent/providers.js';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());

describe('knowledge tools', () => {
  it('hero_abilities: Valve\'s flags, in the reader\'s language, with the patch', () => {
    const r: any = heroAbilities(trace, { hero: 'Beastmaster' }, { lang: 'zh' });
    expect(r).toMatchObject({ ref: 'abilities:beastmaster', hero: 'beastmaster', patch: expect.any(String), source: expect.any(String) });
    expect(r.abilities.find((a: any) => a.ultimate)).toMatchObject({ ability: 'beastmaster_primal_roar', name: '原始咆哮', damage_type: 'magical', goes_through_spell_immunity: true, cooldown_by_level: [90, 75, 60] });
    // A flag Valve does not give is left out, not reported as false.
    expect(r.abilities.find((a: any) => a.ability === 'beastmaster_summon_raptor')).not.toHaveProperty('goes_through_spell_immunity');
    expect((heroAbilities(trace, { hero: 'beastmaster' }, {}) as any).abilities.at(-1).name).toBe('Primal Roar');
    expect(heroAbilities(trace, { hero: 'nobody' })).toEqual({ error: 'unknown_hero' });
  });

  it('hero_abilities: exposes Valve behavior, description, cooldown, and release values so Burrowstrike (stun) and Epicenter (slow/damage) are unmistakable, without back-porting 7.42 prose onto 7.41', () => {
    const trace742 = { ...trace, match_id: 9110803465 };
    const sk: any = heroAbilities(trace742, { hero: 'sand_king' }, { lang: 'zh' });
    const burrow = sk.abilities.find((a: any) => a.ability === 'sandking_burrowstrike');
    const epi = sk.abilities.find((a: any) => a.ability === 'sandking_epicenter');
    expect(burrow).toMatchObject({
      ability: 'sandking_burrowstrike',
      name: '掘地穿刺',
      behavior: expect.arrayContaining(['Point Target']),
      cooldown: expect.any(Array),
      values: expect.arrayContaining([expect.objectContaining({ label: 'STUN DURATION' })]),
    });
    expect(burrow.description).toMatch(/stunning/i);
    expect(epi).toMatchObject({
      ability: 'sandking_epicenter',
      name: '地震',
      ultimate: true,
      behavior: expect.arrayContaining(['No Target']),
      cooldown_by_level: expect.any(Array),
      values: expect.arrayContaining([expect.objectContaining({ label: 'MOVEMENT SLOW' })]),
    });
    expect(epi.description).toMatch(/cast point of 2 seconds/i);
    expect(epi.description).not.toMatch(/stun/i);
    expect(epi.values.some((v: any) => v.label === 'STUN DURATION')).toBe(false);

    // Historical major patch (7.41f): keeps release-exact values, never back-ports 7.42 behavior or description.
    const sk741: any = heroAbilities({ ...trace, match_id: 9091400302 }, { hero: 'sand_king' }, { lang: 'zh' });
    expect(sk741.patch).toBe('7.41f');
    const epi741 = sk741.abilities.find((a: any) => a.ability === 'sandking_epicenter');
    expect(epi741).not.toHaveProperty('description');
    expect(epi741).not.toHaveProperty('behavior');
    expect(epi741.values).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'MOVEMENT SLOW' })]));
  });

  it('hero_abilities: includes Aghanim\'s Scepter/Shard granted abilities and upgrades (Enchantress Little Friends / Sproink, Sven upgrades, Kez innate Scepter)', () => {
    // Match 9106070129 (7.42a): Enchantress Scepter grants Little Friends (密友) and upgrades Enchant; Shard grants Sproink (跃动).
    const trace742a = { ...trace, match_id: 9106070129 };
    const enZh: any = heroAbilities(trace742a, { hero: 'enchantress' }, { lang: 'zh' });
    expect(enZh.patch).toBe('7.42a');
    // 7.42a snapshot carries release-exact Scepter/Shard and cooldowns, while mana costs are absent from the 7.42a snapshot (honest gap, never stale 7.42 constants).
    expect(enZh.gaps).toEqual([{ topic: 'ability_mana_cost_for_this_patch', reason: 'mana_cost_not_in_release_snapshot_for_7.42a' }]);
    const littleFriendsZh = enZh.abilities.find((a: any) => a.ability === 'enchantress_little_friends');
    expect(littleFriendsZh).toMatchObject({
      ability: 'enchantress_little_friends',
      name: '密友',
      granted_by: 'scepter',
      goes_through_spell_immunity: false,
      dispelled_by: 'no',
      cooldown: [20],
    });
    expect(littleFriendsZh.description).toContain('缠绕');
    expect(littleFriendsZh.description).not.toMatch(/%[a-z_]+%|<[^>]+>/i);
    const sproinkZh = enZh.abilities.find((a: any) => a.ability === 'enchantress_bunny_hop');
    expect(sproinkZh).toMatchObject({
      ability: 'enchantress_bunny_hop',
      name: '跃动',
      granted_by: 'shard',
      goes_through_spell_immunity: false,
      cooldown: [10],
    });
    expect(sproinkZh.description).toContain('推进');
    expect(enZh.abilities.find((a: any) => a.ability === 'enchantress_enchant')?.scepter_upgrade).toContain('非英雄单位');
    expect(enZh.aghanims_scepter).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'granted_ability', granted_by: 'scepter', ability: 'enchantress_little_friends', name: '密友' }),
      expect.objectContaining({ kind: 'upgrade', ability: 'enchantress_enchant', name: '魅惑' }),
    ]));
    expect(enZh.aghanims_shard).toEqual([
      expect.objectContaining({ kind: 'granted_ability', granted_by: 'shard', ability: 'enchantress_bunny_hop', name: '跃动' }),
    ]);

    const enEn: any = heroAbilities(trace742a, { hero: 'enchantress' }, { lang: 'en' });
    expect(enEn.abilities.find((a: any) => a.ability === 'enchantress_little_friends')).toMatchObject({
      name: 'Little Friends',
      granted_by: 'scepter',
      description: expect.stringContaining('roots an enemy unit'),
    });

    // Evidence helpers localize granted abilities cleanly in Chinese (no English fallback or raw engine keys).
    expect(abilityName('enchantress_little_friends')).toEqual({ en: 'Little Friends', zh: '密友' });
    expect(namesIn({ ability: 'enchantress_little_friends' }, 'zh')).toEqual({ enchantress_little_friends: '密友' });
    expect(KNOWN_ZH_NAMES.has('密友')).toBe(true);

    // Upgrade-only hero (Sven): Scepter upgrades Storm Hammer (cast range 780) and Shard upgrades Warcry (350 barrier).
    const sven: any = heroAbilities(trace742a, { hero: 'sven' }, { lang: 'en' });
    expect(sven.abilities.find((a: any) => a.ability === 'sven_storm_bolt')?.scepter_upgrade).toContain('780');
    expect(sven.abilities.find((a: any) => a.ability === 'sven_warcry')?.shard_upgrade).toContain('350');
    expect(sven.aghanims_scepter).toEqual([expect.objectContaining({ kind: 'upgrade', ability: 'sven_storm_bolt', name: 'Storm Hammer' })]);
    expect(sven.aghanims_shard).toEqual([expect.objectContaining({ kind: 'upgrade', ability: 'sven_warcry', name: 'Warcry' })]);

    // Innate-upgraded hero (Kez): Scepter upgrades innate Switch Discipline without leaking innates into abilities[].
    const kez: any = heroAbilities(trace742a, { hero: 'kez' }, { lang: 'zh' });
    expect(kez.abilities.some((a: any) => a.ability === 'kez_switch_weapons')).toBe(false);
    expect(kez.aghanims_scepter).toEqual([expect.objectContaining({ kind: 'upgrade', ability: 'kez_switch_weapons', name: '流派变换', innate: true })]);

    // Unknown is not false: when Valve's datafeed omits a hero's Scepter (Oracle) or blanked source has none, return null + gaps.
    const oracle: any = heroAbilities(trace742a, { hero: 'oracle' }, { lang: 'en' });
    expect(oracle.aghanims_scepter).toBeNull();
    expect(oracle.aghanims_shard).toEqual([expect.objectContaining({ kind: 'granted_ability', granted_by: 'shard', ability: 'oracle_rain_of_destiny' })]);
    expect(oracle.gaps).toContainEqual({ topic: 'aghanims_scepter', reason: 'not_in_valve_ability_data' });

    const blankPd = {
      name: '7.42a', exact: true, how: 'match_id', hotfix: null, reason: null,
      heroAbilities: () => [{ id: 'enchantress_impetus', en: 'Impetus', zh: '推进', dmg: 'U', pierces: false }],
      ultimate: () => null,
      aghsUpgrades: () => ({ scepter: null, shard: null }),
    };
    const blankRes: any = heroAbilities(trace742a, { hero: 'enchantress' }, { lang: 'zh', patchData: blankPd });
    expect(blankRes.aghanims_scepter).toBeNull();
    expect(blankRes.aghanims_shard).toBeNull();
    expect(blankRes.gaps).toEqual([
      { topic: 'aghanims_scepter', reason: 'not_in_valve_ability_data' },
      { topic: 'aghanims_shard', reason: 'not_in_valve_ability_data' },
    ]);
  });

  it('hero_abilities: emits lightweight flag_diff only on real Valve vs Wiki hard contradictions without polluting verifyReview', () => {
    const trace742a = { ...trace, match_id: 9106070129 };

    // Real dispel hard conflict: Tiny Avalanche (Valve strong vs Wiki death_only) & Spirit Breaker Nether Strike (Valve strong vs Wiki mixed(basic,death_only)).
    const tiny: any = heroAbilities(trace742a, { hero: 'tiny' }, { lang: 'en' });
    const ava = tiny.abilities.find((a: any) => a.ability === 'tiny_avalanche');
    expect(ava?.flag_diff).toEqual({ dispelled_by: { valve: 'strong', wiki: 'death_only' } });
    expect(tiny.flag_diff_note).toContain('flag_diff');

    const sb: any = heroAbilities(trace742a, { hero: 'spirit_breaker' }, { lang: 'en' });
    const ns = sb.abilities.find((a: any) => a.ability === 'spirit_breaker_nether_strike');
    expect(ns?.flag_diff).toEqual({ dispelled_by: { valve: 'strong', wiki: 'mixed(basic,death_only)' } });

    // Real non-conflicts: Beastmaster Primal Roar (Valve strong is inside Wiki mixed(basic,strong)) and Monkey King Boundless Strike (no hard conflict).
    const bm: any = heroAbilities(trace742a, { hero: 'beastmaster' }, { lang: 'en' });
    const roar = bm.abilities.find((a: any) => a.ability === 'beastmaster_primal_roar');
    expect(roar?.flag_diff).toBeUndefined();
    expect(bm.flag_diff_note).toBeUndefined();

    // Synthetic hard BKB conflict vs non-conflicts ('partial' / 'with_scepter' / missing / Valve 'no' == Wiki 'death_only').
    const mockPd = {
      name: '7.42a', exact: true, how: 'match_id', hotfix: null, reason: null,
      heroAbilities: () => [
        // Hard BKB conflict: Valve says false, Wiki says true (Primal Roar)
        { id: 'beastmaster_primal_roar', en: 'Primal Roar', zh: '原始咆哮', pierces: false, dispel: 'strong' },
        // Non-conflict: Valve says false, Wiki says undefined/absent
        { id: 'beastmaster_wild_axes', en: 'Wild Axes', zh: '野性之斧', pierces: false, dispel: 'no' },
      ],
      ultimate: () => null,
      aghsUpgrades: () => ({ scepter: null, shard: null }),
    };
    const bkbConflict: any = heroAbilities(trace742a, { hero: 'beastmaster' }, { lang: 'en', patchData: mockPd });
    const roarConflict = bkbConflict.abilities.find((a: any) => a.ability === 'beastmaster_primal_roar');
    expect(roarConflict?.flag_diff).toEqual({ pierces_bkb: { valve: false, wiki: true } });
    expect(bkbConflict.flag_diff_note).toContain('flag_diff');

    // 'partial' and 'with_scepter' wiki pierces_bkb never trigger hard BKB flag_diff even when Valve says false.
    const tuskPd = {
      name: '7.42a', exact: true, how: 'match_id', hotfix: null, reason: null,
      heroAbilities: () => [{ id: 'tusk_snowball', en: 'Snowball', zh: '雪球', pierces: false }],
      ultimate: () => null,
      aghsUpgrades: () => ({ scepter: null, shard: null }),
    };
    const tuskRes: any = heroAbilities(trace742a, { hero: 'tusk' }, { lang: 'en', patchData: tuskPd });
    expect(tuskRes.abilities[0]?.wiki_mechanics?.pierces_bkb).toBe('partial');
    expect(tuskRes.abilities[0]?.flag_diff).toBeUndefined();

    // flag_diff and flag_diff_note carry zero digits, never fabricating numbers in verifyReview.
    expect(JSON.stringify(roarConflict.flag_diff)).not.toMatch(/\d/);
    expect(bkbConflict.flag_diff_note).not.toMatch(/\d/);
  });

  it('pro_item_choices: what pros build, next to when the player held it', () => {
    const r: any = proItemChoices(trace, { hero: 'beastmaster' }, { lang: 'zh' });
    const item = (k: string) => r.mid_game_items.items.find((i: any) => i.item === k);
    // The game was played on 7.42: pro games of 7.42 only, and the patch before told apart.
    const sample = proItemsFor(38, patchData('7.42'))!;
    expect(r.mid_game_items).toMatchObject({ pro_games: sample.games, played_on_releases: ['7.42'] });
    expect(r.mid_game_items.items.map((i: any) => [i.item, i.share_of_pro_games])).toEqual(sample.items.slice(0, 5).map(([k, n]) => [k, Math.round((n / sample.games) * 100) / 100]));
    if (sample.few_games) expect(r.mid_game_items_in_the_patch_before.played_on_releases.at(-1)).toBe('7.41f');
    else expect(r).not.toHaveProperty('mid_game_items_in_the_patch_before');
    expect(item('blink')).toMatchObject({ name: '闪烁匕首', player_first_held: null });
    expect(item('ultimate_scepter').player_first_held).toBe('16:48');
    // Only this match's enemies, each with its sample size.
    const enemies = new Set(trace.heroes.filter((h: any) => h.team === 2).map((h: any) => h.key));
    expect(r.built_more_against_these_enemies.length).toBeGreaterThan(0);
    for (const x of r.built_more_against_these_enemies) { expect(enemies.has(x.enemy)).toBe(true); expect(x.pro_games).toBeGreaterThanOrEqual(30); expect(x.share_of_pro_games_against_this_enemy).toBeGreaterThan(x.share_usually); }
    expect(r.built_more_against_these_enemies.find((x: any) => x.item === 'pipe')).toMatchObject({ player_first_held: '29:08' });
    expect(r.note).toContain('not this player\'s rank');
    expect(r.gaps.map((g: any) => g.topic)).toContain('rank_bracket_items');
    expect(proItemChoices(trace, { hero: 'pudge' })).toMatchObject({ error: 'unknown_hero' });
  });

  it('registers both with a required hero', () => {
    expect(KNOWLEDGE_TOOLS.map((t) => [t.name, t.input_schema.required])).toEqual([['hero_abilities', ['hero']], ['skill_build', ['hero']], ['pro_item_choices', ['hero']], ['lane_report', ['hero']], ['draft_report', ['hero']], ['lineup_timing', undefined], ['window_report', ['hero']], ['build_for_plan', ['hero']], ['farm_report', ['hero']], ['build_check', ['hero']], ['power_spikes', ['hero']], ['fight_report', ['hero']], ['game_state', ['hero', 'at']], ['siege_report', ['hero']], ['roshan_report', ['hero']], ['key_moments', ['hero']], ['ward_report', ['hero']], ['save_report', ['hero']], ['decision_points', ['hero']], ['combat_log', ['from', 'to']], ['hero_track', ['hero', 'from', 'to']], ['item_info', ['item']], ['hero_info', ['hero']], ['hero_matchup', ['hero', 'against']], ['patch_changes', undefined]]);
  });
});

describe('deepReviewProvider', () => {
  it('DeepSeek 4.1 Flash with thinking on by default', () => {
    expect(deepReviewProvider('deepseek', { DEEPSEEK_API_KEY: 'k' })).toEqual({ ok: true, provider: 'deepseek', baseURL: 'https://api.deepseek.com', apiKey: 'k', model: 'deepseek-flash', thinking: 'enabled', extraBody: { thinking: { type: 'enabled' } } });
    // The server's own switch does not turn the review's thinking off; its own does.
    expect(deepReviewProvider('deepseek', { DEEPSEEK_API_KEY: 'k', DEEPSEEK_THINKING: 'disabled' })).toMatchObject({ thinking: 'enabled' });
    expect(deepReviewProvider('deepseek', { DEEPSEEK_API_KEY: 'k', DEEP_REVIEW_THINKING: 'disabled' })).toMatchObject({ thinking: 'disabled', extraBody: { thinking: { type: 'disabled' } } });
  });
  it('rejects removed providers (glm, kimi) and unknown providers, and says when DEEPSEEK_API_KEY is missing', () => {
    expect(deepReviewProvider('deepseek', {})).toEqual({ ok: false, error: 'missing_key', needs: 'DEEPSEEK_API_KEY' });
    expect(deepReviewProvider('glm', { GLM_API_KEY: 'g' })).toEqual({ ok: false, error: 'unknown_provider' });
    expect(deepReviewProvider('kimi', { KIMI_API_KEY: 'k' })).toEqual({ ok: false, error: 'unknown_provider' });
    expect(deepReviewProvider('other', {})).toEqual({ ok: false, error: 'unknown_provider' });
  });
});

describe('lane_report', () => {
  // Match 9091400302 as OpenDota parsed it, and the part of its replay trace the tool reads: the roster and
  // the player's deaths (4:21 to Hoodwink, 6:07 and 8:12 to Ursa before 10:00; 18:31 after it).
  const match = JSON.parse(readFileSync(new URL('../fixtures/coach/match9091400302.parsed.json', import.meta.url), 'utf8'));
  const heroes = match.players.map((p: any, i: number) => { const key = (STATIC_HEROES as any)[p.hero_id].internalSlug; return { key, npc: `npc_dota_hero_${key}`, team: i < 5 ? 2 : 3, player_index: i }; });
  const names = heroes.map((h: any) => h.npc);
  const id = (key: string) => heroes.findIndex((h: any) => h.key === key);
  const lane9091 = { heroes, names, deaths: [[261, id('tidehunter'), id('hoodwink'), 1], [367, id('tidehunter'), id('ursa'), 2], [492, id('tidehunter'), id('ursa'), 3], [1111, id('tidehunter'), id('ursa'), 4], [300, id('ursa'), id('tidehunter'), 5]] };

  it('the lane at 10:00 from the match data, the early deaths from the replay, the matchup from the snapshots', () => {
    const r: any = laneReport(lane9091, { hero: 'Tidehunter' }, { match });
    expect(r).toMatchObject({
      ref: 'lane:tidehunter', hero: 'tidehunter', lane: 'top', measured_at: ['5:00', '10:00'],
      my_deaths_before_10_00_total: 3,
      my_deaths_before_10_00: [{ clock: '4:21', killer: 'hoodwink' }, { clock: '6:07', killer: 'ursa' }, { clock: '8:12', killer: 'ursa' }],
      lane_gold_at_10_00: { my_team: 4715, enemy: 5439 }, lane_result: 'lost', my_role: 'core',
      first_tower_fell: { my_team: '16:14', enemy: '20:08' },
    });
    expect(r).toMatchObject({
      heroes_in_lane: { tidehunter: 'me', shadow_shaman: 'ally', ursa: 'enemy', hoodwink: 'enemy' },
      last_hits_at_5_00: { tidehunter: 15, shadow_shaman: 3, ursa: 24, hoodwink: 4 },
      last_hits_at_10_00: { tidehunter: 41, shadow_shaman: 3, ursa: 37, hoodwink: 6 },
      denies_at_10_00: { tidehunter: 5, shadow_shaman: 1, ursa: 2, hoodwink: 4 },
      gold_at_10_00: { tidehunter: 2986, shadow_shaman: 1729, ursa: 3663, hoodwink: 1776 },
      xp_at_10_00: { tidehunter: 2850, shadow_shaman: 2274, ursa: 3279, hoodwink: 2343 },
    });
    // The same numbers openDotaLaneFor holds: one factual source, not a second computation.
    const chapter = openDotaLaneFor(match, 29)!;
    expect(r.same_cores_in_pro_games).toEqual({
      my_side_core: 'tidehunter', enemy_core: 'ursa', pro_games: chapter.baseline!.n,
      core_gold_difference_at_10_00: { mean: chapter.baseline!.mean, quarter_of_games_below: chapter.baseline!.p25, quarter_of_games_above: chapter.baseline!.p75, this_game: -677 },
      share_of_pro_games_my_side_core_was_ahead: Math.round(chapter.baseline!.ahead * 100) / 100, matchup: 'unfavoured', this_game_against_that_range: 'typical',
    });
    expect(r.same_lane_in_public_games_of_this_bracket).toMatchObject({ hero: 'tidehunter', against: 'ursa', lanes: chapter.rank_lane!.n, share_lost: Math.round(chapter.rank_lane!.lost * 100) / 100, source: 'STRATZ' });
    // Nothing that identifies a person: no names, no account ids.
    const text = JSON.stringify(r);
    for (const p of match.players) { if (p.personaname) expect(text).not.toContain(p.personaname); if (p.account_id) expect(text).not.toContain(String(p.account_id)); }
  });

  it('without per-minute match data it gives the deaths and says what is missing, never a guess', () => {
    const unparsed = JSON.parse(readFileSync(new URL('../fixtures/coach/match9091400302.unparsed.json', import.meta.url), 'utf8'));
    for (const [m, reason] of [[null, 'no_match_data_for_this_game'], [unparsed, 'match_not_parsed_for_per_minute_gold'], [{ players: [] }, 'match_data_incomplete']] as const) {
      const r: any = laneReport(lane9091, { hero: 'tidehunter' }, { match: m });
      expect(r).toMatchObject({ ref: 'lane:tidehunter', lane: null, my_deaths_before_10_00_total: 3 });
      expect(r.gaps[0]).toEqual({ topic: 'lane_economy', reason });
      expect(r).not.toHaveProperty('lane_result');
      expect(r).not.toHaveProperty('heroes_in_lane');
      expect(r).not.toHaveProperty('last_hits_at_10_00');
    }
    expect(laneReport(lane9091, { hero: 'pudge_x' }, { match })).toMatchObject({ error: 'unknown_hero' });
  });

  it('is a record a finding can cite: its ref resolves, and its numbers back a sentence', () => {
    const ev: any = resolveRef(lane9091, 'lane:tidehunter', { hero: 'tidehunter', lang: 'zh', match });
    expect(ev).toMatchObject({ ref: 'lane:tidehunter', kind: 'lane', record: { lane_result: 'lost' }, names: { tidehunter: '潮汐猎人', ursa: '熊战士', hoodwink: '森海飞霞' } });
    expect(resolveRef(lane9091, 'lane:tidehunter:x', { hero: 'tidehunter', match })).toBeNull();
    const record = laneReport(lane9091, { hero: 'tidehunter' }, { match });
    const review = (fact: string) => ({ verdict: 'v', mainline: [], findings: [{ title: '对线', claim: '对线期落后。', fix: 'x', evidence: [{ refs: ['lane:tidehunter'], fact }] }] });
    const problems = (fact: string) => verifyReview(review(fact), [record]).problems.filter((p: any) => p.where === 'finding');
    expect(problems('10 分钟时你 41 个补刀、2986 金钱，熊战士 37 个补刀、3663 金钱；10 分钟前你阵亡 3 次：4:21、6:07、8:12。')).toEqual([]);
    expect(problems('10 分钟时你只有 28 个补刀。')).not.toEqual([]);
    // In the claim itself, where a count ("41 个") must be one a tool states: the per-hero maps are such counts.
    const claimed = (claim: string) => verifyReview({ verdict: 'v', mainline: [], findings: [{ title: '对线', claim, fix: 'x', evidence: [{ refs: ['lane:tidehunter'], fact: '上路对线。' }] }] }, [record]).problems.filter((p: any) => p.where === 'finding');
    const backed = claimed('10 分钟时你 41 个补刀，熊战士 37 个补刀；10 分钟前你阵亡 3 次。');
    expect(backed.filter((p: any) => !p.soft)).toEqual([]);
    // Every number in it is the record's; how many a sentence carries is not asked about (#405).
    expect(backed).toEqual([]);
    expect(claimed('10 分钟时你只有 28 个补刀。')).not.toEqual([]);
    // The two checkpoints are game times the record states, in evidence and in a claim alike.
    // (Both sentences are noted for how they read — English in a Chinese review, four numbers in one sentence — and
    // for nothing they state: no time or number in them is unsupported.)
    const atCheckpoints = problems('At 5:00 you had 15 last hits, at 10:00 41.');
    expect(atCheckpoints.filter((p: any) => !p.soft)).toEqual([]);
    expect(atCheckpoints).toEqual([{ where: 'finding', index: 0, kind: 'english', text: 'you, had, last, hits', soft: true }]);
    const claimedAtCheckpoints = claimed('5:00 时你 15 个补刀，10:00 时 41 个。');
    expect(claimedAtCheckpoints.filter((p: any) => !p.soft)).toEqual([]);
    expect(claimedAtCheckpoints).toEqual([]);
    expect(problems('At 7:30 you had 15 last hits.')).not.toEqual([]);
  });
});
