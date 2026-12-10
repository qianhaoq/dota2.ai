import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildCheck, goldOnTop, powerSpikes, SITUATION_TOOLS } from '../../lib/agent/situationTools.js';
import { KNOWLEDGE_TOOLS } from '../../lib/agent/knowledgeTools.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { DEEP_REVIEW_PROMPT_VERSION, SUBMIT_REVIEW, collectFacts, deepReviewSystem, planOf, reviewToolkit, verifyReview, wordingProblems } from '../../lib/agent/deepReview.js';
import { ANSWERS, GAP_CLOSERS } from '../../lib/data/reference/knowledge.js';
import { MIN_FEW_GAMES, proItemsFor } from '../../lib/agent/proItems.js';
import { patchData, patchForGame } from '../../lib/agent/patchData.js';
import { itemLifts } from '../../lib/data/reference/matchups.js';
import { deathContext, itemTimeline } from '../../packages/review-engine/src/trace/index.js';
import { HEROES_BY_KEY } from '../../packages/review-engine/src/staticHeroes.js';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const items = JSON.parse(readFileSync(new URL('../../lib/data/constants/items.json', import.meta.url), 'utf8'));

describe('build_check: the build against what killed the player', () => {
  const r: any = buildCheck(trace, { hero: 'Beastmaster' }, { lang: 'zh', match });

  it('where the damage in the deaths came from is the death tool\'s own shares, regrouped by enemy', () => {
    const d: any = deathContext(trace, { hero: 'beastmaster', all_damage_sources: true });
    expect(r).toMatchObject({ ref: 'build:beastmaster', hero: 'beastmaster', deaths_total: d.deaths_total });
    // Over every source of damage in the death windows, not the six largest the death tool shows a reader:
    // Phantom Assassin's attacks are 0.44 of it; other enemies' hero attacks + Venomancer's owned Plague Wards bring the share to 0.51.
    expect(Object.keys((deathContext(trace, { hero: 'beastmaster' }) as any).damage_share_in_death_windows)).toHaveLength(6);
    expect(Object.keys(d.damage_share_in_death_windows).length).toBeGreaterThan(6);
    expect(r.damage_in_my_deaths.share_from_enemy_attacks).toBe(0.51);
    expect(r.damage_in_my_deaths.share_from_enemy_abilities_and_items).toBe(0.49);
    const enemyHeroAndOwnedWardAttacks = trace.heroes
      .filter((h: any) => h.team !== trace.heroes.find((x: any) => x.key === 'beastmaster').team)
      .reduce((a: number, h: any) => a + (d.damage_in_death_windows[`${h.key}: attacks`] ?? 0), 0)
      + (d.damage_in_death_windows['venomancer_plague_ward: attacks'] ?? 0);
    expect(r.damage_in_my_deaths.share_from_enemy_attacks).toBe(Math.round((enemyHeroAndOwnedWardAttacks / d.damage_in_death_windows_total) * 100) / 100);
    // A creep's attacks are in the total and in neither sum, while Venomancer's Plague Ward attacks are credited to Venomancer.
    expect(Object.keys(d.damage_in_death_windows).some((k) => k.startsWith('creep_'))).toBe(true);
    const venoExpectedAttacks = Math.round((((d.damage_in_death_windows['venomancer: attacks'] ?? 0) + (d.damage_in_death_windows['venomancer_plague_ward: attacks'] ?? 0)) / d.damage_in_death_windows_total) * 100) / 100;
    expect(r.damage_in_my_deaths.by_enemy.find((e: any) => e.enemy === 'venomancer').share_from_their_attacks).toBe(venoExpectedAttacks);
    expect(r.damage_in_my_deaths.by_enemy[0]).toMatchObject({ enemy: 'phantom_assassin', kills_of_me: d.killed_by.phantom_assassin, share_from_their_attacks: d.damage_share_in_death_windows['phantom_assassin: attacks'], share_from_their_abilities_and_items: d.damage_share_in_death_windows['phantom_assassin: abilities and items'], known_for: ['physical', 'evasion'] });
    // An enemy who neither killed the player nor damaged them in a death is not listed; one with no curated trait has no "known_for".
    for (const e of r.damage_in_my_deaths.by_enemy) expect(e.kills_of_me + e.share_from_their_attacks + e.share_from_their_abilities_and_items).toBeGreaterThan(0);
    expect(r.damage_in_my_deaths.by_enemy.find((e: any) => e.enemy === 'venomancer')).not.toHaveProperty('known_for');
  });

  it('answers_to_top_killers: each top killer\'s abilities in Valve\'s words and what pros build against that hero, whatever the item', () => {
    const d: any = deathContext(trace, { hero: 'beastmaster', all_damage_sources: true });
    const [pa, necro] = r.answers_to_top_killers;
    expect(r.answers_to_top_killers).toHaveLength(2);
    expect(pa).toMatchObject({ killer: 'phantom_assassin', kills_of_me: d.killed_by.phantom_assassin, known_for: ['physical', 'evasion'] });
    expect(necro).toMatchObject({ killer: 'necrolyte', kills_of_me: d.killed_by.necrolyte });
    // The abilities are the game release's flags and Valve's own description.
    const pd = patchForGame(trace.match_id, match);
    const listed = pd.heroAbilities(44)!;
    expect(pa.their_abilities.map((a: any) => a.ability)).toEqual(listed.map((a) => a.id));
    const abilities = JSON.parse(readFileSync(new URL('../../lib/data/constants/abilities.json', import.meta.url), 'utf8'));
    for (const a of pa.their_abilities) if (abilities[a.ability]?.desc) expect(a.valve_text).toBe(String(abilities[a.ability].desc).replace(/\s+/g, ' ').slice(0, 320));
    // Pro items against the killer are itemLifts' own, not cut down to this role's damage-type list: Helm of the
    // Dominator is on no answer list and still shows, with its share, its usual share and the sample.
    const lifts = itemLifts(38, 36);
    expect(necro.pro_items_against_this_killer.map((i: any) => i.item)).toEqual(lifts.map((x) => x.key));
    expect(Object.values(ANSWERS).some((byRole: any) => [...byRole.core, ...byRole.support].includes('helm_of_the_dominator'))).toBe(false);
    expect(necro.pro_items_against_this_killer.find((i: any) => i.item === 'helm_of_the_dominator')).toMatchObject({ share_of_pro_games_against_this_hero: lifts[1].rate, share_usually: lifts[1].base, pro_games: lifts[1].n, cost: items.helm_of_the_dominator.cost, player_first_held: null });
    // No item stood out against Phantom Assassin: that is unknown (null, and said under gaps), not "nothing works".
    expect(pa.pro_items_against_this_killer).toBeNull();
    expect(r.gaps).toContainEqual(expect.objectContaining({ topic: 'pro_items_against_phantom_assassin' }));
    expect(r.note).toContain('answers_to_top_killers');
  });

  it('each big item says what it is for from the data, and an item the data does not classify says nothing', () => {
    const by = Object.fromEntries(r.my_big_items_in_order.map((i: any) => [i.item, i]));
    expect(r.my_big_items_in_order.map((i: any) => i.first_held)).toEqual(['16:48', '29:08', '38:58']);
    // Pipe: curated as an answer to spell damage, and Valve lists magic resistance on it.
    expect(by.pipe).toMatchObject({ name: '洞察烟斗', cost: items.pipe.cost, built_for: ['answer_to_spell_damage', 'magic_resistance'] });
    expect(by.pipe.does[0]).toMatchObject({ title: 'Barrier', valve_text: items.pipe.abilities[0].description.replace(/\s+/g, ' ') });
    expect(by.assault.built_for).toEqual(['answer_to_attack_damage', 'armor']);
    // Aghanim's Scepter is in no list: no purpose is made up for it, and it is not called an offensive item,
    // while carrying Valve's hero-specific Scepter effect for this patch (Summon Ancient Thunderhide).
    expect(by.ultimate_scepter.built_for).toEqual([]);
    expect(by.ultimate_scepter.for_this_hero).toEqual([
      expect.objectContaining({ kind: 'granted_ability', granted_by: 'scepter', ability: 'beastmaster_summon_thunderhide', name: '召唤远古雷肤兽' }),
    ]);
    expect(r.gold_in_big_items_by_purpose.not_classified).toEqual({ gold: items.ultimate_scepter.cost, items: ['阿哈利姆神杖'], first_at: '16:48' });
    expect(r.gold_in_big_items_by_purpose.answer_to_spell_damage).toEqual({ gold: items.pipe.cost, items: ['洞察烟斗'], first_at: '29:08' });
    expect(r.note).toContain('not "offensive"');
    // An item built from a big item already held is charged only for the rest: Skull Basher into Abyssal Blade.
    const pa: any = buildCheck(trace, { hero: 'phantom_assassin' }, { lang: 'en' });
    const basher = pa.my_big_items_in_order.find((i: any) => i.item === 'basher'); const abyssal = pa.my_big_items_in_order.find((i: any) => i.item === 'abyssal_blade');
    expect(basher).not.toHaveProperty('gold_on_top_of_items_already_held');
    expect(abyssal).toMatchObject({ cost: items.abyssal_blade.cost, gold_on_top_of_items_already_held: items.abyssal_blade.cost - items.basher.cost });
    // A chain: the three add up to the last one's price, with nothing charged twice and nothing left out.
    const chain = goldOnTop(['kaya', 'meteor_hammer', 'starforge']);
    expect(chain).toEqual([null, items.meteor_hammer.cost - items.kaya.cost, items.starforge.cost - items.meteor_hammer.cost]);
    expect(items.kaya.cost + chain[1]! + chain[2]!).toBe(items.starforge.cost);
    // Two separate parts both count; an unrelated item, or the part bought after, does not.
    expect(goldOnTop(['heavens_halberd', 'sange', 'skypiercer'])).toEqual([null, null, items.skypiercer.cost - items.heavens_halberd.cost - items.sange.cost]);
    expect(goldOnTop(['arcane_blink', 'blink', 'black_king_bar'])).toEqual([null, null, null]);
    // A part that went into one item is not there for the next: Soul Booster into Bloodstone, then an Octarine Core in full.
    const shared = goldOnTop(['soul_booster', 'bloodstone', 'octarine_core']);
    expect(shared).toEqual([null, items.bloodstone.cost - items.soul_booster.cost, null]);
    expect(items.soul_booster.cost + shared[1]! + items.octarine_core.cost).toBe(items.bloodstone.cost + items.octarine_core.cost);
    const spent = Object.values(pa.gold_in_big_items_by_purpose as Record<string, { gold: number; items: string[] }>).filter((v) => v.items.includes('Abyssal Blade') && v.items.includes('Skull Basher'));
    for (const v of spent) expect(v.gold).toBeLessThan(pa.my_big_items_in_order.filter((i: any) => v.items.includes(i.name)).reduce((a: number, i: any) => a + i.cost, 0));
  });

  it('the answers are the curated lists for this role, with what each does and whether the player held it', () => {
    // 9100904020's match JSON is unparsed (no OpenDota lane_role), so the old GPM-rank fallback misclassified
    // Beastmaster (Dire bot offlane core, Aghs/Pipe/AC) as a support. With replay lane inference, he is pos 3 core.
    expect(r.my_role).toBe('core');
    expect(r.my_position).toBe(3);
    expect(r.role_source).toBe('replay_lanes_and_scoreboard');
    expect(r.played_as).toBe('frontline_initiator');
    expect(r.my_economy).toMatchObject({ source: 'match_record', gold_per_min: expect.any(Number) });
    // No curated "items that answer attack/spell damage" list, cut to a role: it hid the item pros actually build
    // against the killer (owner, 2026-11-27). The answers are per killer, in answers_to_top_killers.
    expect(r).not.toHaveProperty('items_that_answer_attack_damage');
    expect(r).not.toHaveProperty('items_that_answer_spell_damage');
    const helm = r.answers_to_top_killers[1].pro_items_against_this_killer.find((x: any) => x.item === 'helm_of_the_dominator');
    expect(helm).toMatchObject({ cost: items.helm_of_the_dominator.cost, estimated_minutes_of_my_farm: Math.round((items.helm_of_the_dominator.cost / r.my_economy.gold_per_min) * 10) / 10, player_first_held: null });
    // Without the match data (and on this legacy trace with no creep_kills/gold/net_worth), the role is not known:
    // both roles' answers are offered, and the gap says why.
    const bare: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en' });
    expect(bare).not.toHaveProperty('my_role');
    expect(bare.my_economy).toBeNull();
    expect(bare.gaps[0]).toEqual({ topic: 'role', reason: 'no_match_data_for_this_game' });
    expect(bare.gaps.some((g: any) => g.topic === 'economy')).toBe(true);
    // The killers' answers do not depend on the role: the same items without the match data, with no farm estimate.
    expect(bare.answers_to_top_killers.map((k: any) => k.killer)).toEqual(r.answers_to_top_killers.map((k: any) => k.killer));
    expect(bare.answers_to_top_killers[1].pro_items_against_this_killer.every((x: any) => x.estimated_minutes_of_my_farm === undefined)).toBe(true);
    expect(bare.my_big_items_in_order[1].name).toBe('Pipe of Insight');
  });

  it('the hero\'s most-built professional items stand next to when the player had them, and the gap closers next to each other', () => {
    const core = r.most_built_by_pros_on_this_hero;
    expect(core.window).toBe('finished between 10:00 and 24:59');
    // The fixture game was played on 7.42, days after it came out: the pro games are 7.42's own, few, and said to be.
    const sample = proItemsFor(38, patchData('7.42'))!;
    expect(sample.games).toBeGreaterThanOrEqual(MIN_FEW_GAMES);
    expect(core).toMatchObject({ pro_games: sample.games, played_on_releases: ['7.42'] });
    expect(Boolean(core.few_games)).toBe(Boolean(sample.few_games));
    expect(core).not.toHaveProperty('from_the_patch_before_this_game');
    expect(core.items.map((i: any) => i.item)).toEqual(sample.items.map(([k]) => k).slice(0, 3));
    expect(core.items.find((i: any) => i.item === 'blink')).toMatchObject({ name: '闪烁匕首', player_first_held: null, built_for: ['initiation_or_gap_closer'] });
    expect(core.items.find((i: any) => i.item === 'blink')).not.toHaveProperty('player_had_it_by_24_59');
    expect(core.items.find((i: any) => i.item === 'ultimate_scepter')).toMatchObject({ player_first_held: '16:48', player_had_it_by_24_59: true });
    if (sample.few_games) expect(r.gaps.find((g: any) => g.topic === 'pro_mid_game_items').reason).toContain(`only_${sample.games}_pro_games`);
    // The player never held a gap closer; one enemy did.
    expect(r.gap_closers.mine).toBeNull();
    const first = (itemTimeline(trace, { hero: 'axe' }) as any).items.find((i: any) => GAP_CLOSERS.includes(i.item));
    expect(r.gap_closers.enemies).toEqual([{ enemy: 'axe', item: first.item, name: '闪烁匕首', first_held: first.first_held.clock }]);
    expect(buildCheck(trace, { hero: 'pudge' })).toMatchObject({ error: 'unknown_hero' });
  });
});

describe('power_spikes: when each side became strong', () => {
  const r: any = powerSpikes(trace, { hero: 'beastmaster' }, { lang: 'zh', match });

  it('levels come from the per-second samples, and the big items from the item timeline', () => {
    expect(r).toMatchObject({ ref: 'spikes:beastmaster', hero: 'beastmaster' });
    expect(r.me.reached).toEqual({ level_6: '7:28', level_12: '18:39', level_18: '30:27' });
    expect(r.me.ultimate).toEqual({ ability: 'beastmaster_primal_roar', name: '原始咆哮', cooldown_by_level: [90, 75, 60] });
    expect(r.me.big_items.map((i: any) => [i.item, i.first_held])).toEqual([['ultimate_scepter', '16:48'], ['pipe', '29:08'], ['assault', '38:58']]);
    const pa = r.enemies[0];
    expect(pa).toMatchObject({ enemy: 'phantom_assassin', kills_of_me_total: 7, reached: { level_6: '6:14', level_12: '17:18', level_18: '25:31' } });
    expect(r.level_at.map((x: any) => x.at)).toEqual(['10:00', '20:00', '30:00']);
    expect(r.level_at[1]).toMatchObject({ at: '20:00', me: 12, phantom_assassin: 14 });
    // The items here have no ref of their own: what stands beside them (kill counts, cost) is this record's.
    expect(JSON.stringify(r)).not.toContain('"ref":"item:');
    expect(JSON.stringify(buildCheck(trace, { hero: 'beastmaster' }, { lang: 'zh', match }))).not.toContain('"ref":"item:');
  });

  it('an enemy\'s kills of the player are counted before and after each of that enemy\'s items, and add up', () => {
    const pa = r.enemies[0];
    const bf = pa.big_items.find((i: any) => i.item === 'bfury');
    expect(bf).toMatchObject({ name: '狂战斧', first_held: '15:47', kills_of_me_before: 2, kills_of_me_from_then_on: 5 });
    for (const i of pa.big_items) expect(i.kills_of_me_before + i.kills_of_me_from_then_on).toBe(pa.kills_of_me_total);
    // The same counts at the top of the record, where a sentence's count is looked for.
    expect(r.kills_of_me).toMatchObject({ phantom_assassin: 7 });
    expect(r.kills_of_me).not.toHaveProperty('axe');
    expect(r.kills_of_me_before_their_item['phantom_assassin: bfury']).toBe(2);
    expect(r.kills_of_me_from_their_item_on['phantom_assassin: bfury']).toBe(5);
    expect(Object.keys(r.kills_of_me_before_their_item).some((k) => k.startsWith('axe: '))).toBe(false);
    // An enemy who never killed the player has items and levels, and no kill counts to read anything into.
    const axe = r.enemies.find((e: any) => e.enemy === 'axe');
    expect(axe.kills_of_me_total).toBe(0);
    expect(axe.big_items.find((i: any) => i.item === 'blink')).toMatchObject({ gap_closer: true });
    expect(axe.big_items[0]).not.toHaveProperty('kills_of_me_before');
    // Most kills first.
    expect(r.enemies.map((e: any) => e.kills_of_me_total)).toEqual([...r.enemies.map((e: any) => e.kills_of_me_total)].sort((a, b) => b - a));
  });

  it('a matchup is quoted with its sample, only where the data has one; an unknown bracket is a gap, not a guess', () => {
    for (const e of r.enemies) {
      const m = e.my_hero_against_them_in_pro_games;
      if (m) { expect(m.games).toBeGreaterThan(0); expect(['favoured', 'unfavoured', 'even']).toContain(m.matchup); expect(m.win_rate).toBeGreaterThan(0); }
      expect(e).not.toHaveProperty('my_hero_against_them_in_public_games');
    }
    expect(r).not.toHaveProperty('public_source');
    expect(r.gaps[0]).toEqual({ topic: 'public_matchups', reason: 'bracket_unknown_for_this_game' });
    expect((powerSpikes(trace, { hero: 'beastmaster' }, {}) as any).gaps[0]).toEqual({ topic: 'public_matchups', reason: 'no_match_data_for_this_game' });
    // With the players' medals known, the public matchup of the bracket is there with its games.
    const ranked = { ...match, players: match.players.map((p: any) => ({ ...p, rank_tier: 55 })) };
    const withRank: any = powerSpikes(trace, { hero: 'beastmaster' }, { lang: 'en', match: ranked });
    expect(withRank.public_source).toMatchObject({ bracket: 'la', source: 'STRATZ' });
    const known = withRank.enemies.filter((e: any) => e.my_hero_against_them_in_public_games);
    expect(known.length).toBeGreaterThan(0);
    for (const e of known) expect(e.my_hero_against_them_in_public_games).toMatchObject({ bracket: 'la', games: expect.any(Number), matchup: expect.stringMatching(/^(favoured|unfavoured|even)$/) });
    expect(powerSpikes(trace, { hero: 'pudge' })).toMatchObject({ error: 'unknown_hero' });
  });
});

describe('the review agent has both tools, and their records can be cited and shown', () => {
  it('registered with a required hero, offered to the model, and named in the method', () => {
    expect(SITUATION_TOOLS.map((t) => [t.name, t.input_schema.required])).toEqual([['build_check', ['hero']], ['power_spikes', ['hero']]]);
    expect(KNOWLEDGE_TOOLS.map((t) => t.name).slice(-16, -6)).toEqual(['build_check', 'power_spikes', 'fight_report', 'game_state', 'siege_report', 'roshan_report', 'key_moments', 'ward_report', 'save_report', 'decision_points']);
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh', match });
    expect(kit.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(['item_analysis', 'power_spikes']));
    expect(kit.runTool('build_check', { hero: 'beastmaster' })).toMatchObject({ tool: 'build_check', ref: 'build:beastmaster' });
    expect(kit.runTool('power_spikes', { hero: 'beastmaster' })).toMatchObject({ tool: 'power_spikes', ref: 'spikes:beastmaster' });
    const system = deepReviewSystem('zh');
    for (const word of ['item_analysis', 'power_spikes', 'Read choices, not minds', 'most_built_by_pros_on_this_hero']) expect(system).toContain(word);
    expect(DEEP_REVIEW_PROMPT_VERSION).toBeGreaterThanOrEqual(18);
  });

  it('a sentence may state what the records hold, citing them; the evidence route resolves them with display names', () => {
    const build = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'zh', match });
    const spikes = powerSpikes(trace, { hero: 'beastmaster' }, { lang: 'zh', match });
    const facts = collectFacts([build, spikes]);
    expect([...facts.refs.keys()]).toEqual(expect.arrayContaining(['build:beastmaster', 'spikes:beastmaster']));
    const review = { verdict: 'v', mainline: [], blind_spots: [], findings: [{
      title: '烟斗 29:08 才出', claim: '你阵亡前的伤害里 51% 是普攻。', fix: 'f',
      evidence: [{ refs: ['build:beastmaster'], fact: '洞察烟斗 29:08 才拿到，花了 3725 金币；阵亡伤害里 51% 来自敌方英雄的普攻。' }, { refs: ['spikes:beastmaster'], fact: '幻影刺客 15:47 做出狂战斧，之后杀了你 5 次，之前 2 次。' }],
      rule: { when: 'w', do: 'd', this_game: '幻影刺客杀了你 7 次。' },
    }] };
    expect(verifyReview(review, [build, spikes]).problems).toEqual([]);
    // A level at one of the marks is a fact of the strengths record; the kill counts are not facts of the item's own record.
    const marks = { ...review, findings: [{ ...review.findings[0], evidence: [{ refs: ['spikes:beastmaster'], fact: '20:00 时你 12 级，幻影刺客 14 级。' }] }] };
    expect(verifyReview(marks, [build, spikes]).problems).toEqual([]);
    expect(collectFacts([build, spikes]).refs.has('item:phantom_assassin:bfury')).toBe(false);
    // A number neither record holds is still caught.
    const wrong = { ...review, findings: [{ ...review.findings[0], evidence: [{ refs: ['build:beastmaster'], fact: '洞察烟斗 21:08 才拿到。' }] }] };
    expect(verifyReview(wrong, [build, spikes]).problems).toEqual([expect.objectContaining({ kind: 'moment' })]);
    for (const ref of ['build:beastmaster', 'spikes:beastmaster']) {
      const out: any = resolveRef(trace, ref, { hero: 'beastmaster', lang: 'zh', match });
      expect(out).toMatchObject({ ref, kind: ref.split(':')[0], names: { phantom_assassin: '幻影刺客' } });
      expect(out.record).not.toHaveProperty('gaps');
    }
    expect(resolveRef(trace, 'build:pudge', { hero: 'beastmaster' })).toBeNull();
    expect(resolveRef(trace, 'spikes:beastmaster:1', { hero: 'beastmaster' })).toBeNull();
  });
});

describe('game_plan slim schema', () => {
  it('omits legacy narrative slots and verifies main_reason, why, tempo_check, and evidence strictly', () => {
    expect(Object.keys(SUBMIT_REVIEW.input_schema.properties.game_plan.properties).sort()).toEqual(['evidence', 'main_reason', 'tempo_check', 'why']);
    const spikes = powerSpikes(trace, { hero: 'beastmaster' }, { lang: 'zh', match });
    const plan = { main_reason: 'enemy_play', why: '幻影刺客 15:47 做出狂战斧，之后杀了你 5 次。', evidence: [{ refs: ['spikes:beastmaster'], fact: '幻影刺客 15:47 做出狂战斧，之后杀了你 5 次。' }] };
    const ok = verifyReview({ verdict: 'v', findings: [], blind_spots: [], game_plan: plan }, [spikes]);
    expect(ok.problems).toEqual([]);
    expect(planOf(plan, ok.problems, ok.refs)).toEqual({ main_reason: 'enemy_play', why: plan.why, tempo_check: [], evidence: [{ refs: ['spikes:beastmaster'], fact: plan.evidence[0].fact }] });
    const bad = { ...plan, why: '幻影刺客 13:13 做出狂战斧。' };
    const check = verifyReview({ verdict: 'v', findings: [], blind_spots: [], game_plan: bad }, [spikes]);
    expect(check.problems).toEqual(expect.arrayContaining([expect.objectContaining({ where: 'plan', index: 0, kind: 'time' })]));
    expect(planOf(bad, check.problems, check.refs)).toBeNull();
  });
});

describe('deaths in a fight are told apart from deaths outside one', () => {
  it('a death whose position was not sampled is neither in a fight nor outside one, and keeps a check from passing', () => {
    // The fixture with the hero's positions removed around its five deaths to three or more enemies (all in fights).
    const t = JSON.parse(JSON.stringify(trace));
    const h = t.heroes.findIndex((x: any) => x.key === 'beastmaster');
    const full: any = deathContext(trace, { hero: 'beastmaster', include_legacy_habit_counts: true });
    for (const d of full.deaths.filter((x: any) => full.deaths_where.three_or_more_enemy_heroes_dealing_damage.includes(x.clock))) {
      for (let s = Math.floor(d.t) - 13; s <= Math.ceil(d.t) + 1; s += 1) { const i = s - t.t0; if (i >= 0 && i < t.n) t.states[h].x[i] = null; }
    }
    const blind: any = deathContext(t, { hero: 'beastmaster', include_legacy_habit_counts: true });
    expect(blind.deaths_where.three_or_more_enemy_heroes_dealing_damage).toHaveLength(5);
    expect(blind.deaths_where.three_or_more_enemy_heroes_dealing_damage_outside_fights).toEqual([]);
    expect(blind.deaths_not_known).toMatchObject({ in_a_fight: 5, three_or_more_enemy_heroes_dealing_damage_outside_fights: 5 });
    expect(blind.deaths_not_known.health_below_half_at_window_start_outside_fights).toBeGreaterThanOrEqual(blind.deaths_not_known.in_a_fight - blind.deaths.filter((d: any) => d.in_a_fight == null && d.below_half_health_at_window_start === false).length);
    // Default LLM death_context omits the noisy low-HP habit buckets.
    const defaultSummary: any = deathContext(trace, { hero: 'beastmaster' });
    expect('health_below_half_at_window_start' in defaultSummary.deaths_where).toBe(false);
    expect('health_below_half_at_window_start_outside_fights' in defaultSummary.deaths_where).toBe(false);
    expect('health_below_half_at_window_start_outside_fights' in defaultSummary.deaths_not_known).toBe(false);
  });

  it('the review system prompt explains in_a_fight and _outside_fights', () => {
    const system = deepReviewSystem('en');
    for (const word of ['in_a_fight', '_outside_fights', 'enemies missing on minimap']) expect(system).toContain(word);
  });
});

describe('an upgrade used up on pickup is told by its purchase, not by a slot it never sat in (#707)', () => {
  // Every row about Aghanim's Shard anywhere in an answer.
  const shardRows = (answer: unknown) => {
    const out: any[] = [];
    const walk = (v: any) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') { if (v.item === 'aghanims_shard') out.push(v); Object.values(v).forEach(walk); }
    };
    walk(answer);
    return out;
  };

  it('the purchase log and the match record agree on who has a Shard, for all ten heroes — and no slot ever held one', () => {
    for (const h of trace.heroes) {
      const tl: any = itemTimeline(trace, { hero: h.key });
      const row = match.players.find((p: any) => p.hero_id === HEROES_BY_KEY.get(h.key)?.id);
      expect([h.key, tl.consumed_upgrades.some((c: any) => c.item === 'aghanims_shard')]).toEqual([h.key, row.aghanims_shard === 1]);
      expect(tl.items.some((i: any) => i.item === 'aghanims_shard')).toBe(false);
    }
  });

  it('build_check says when the player bought the Shard, where it used to say "never held"', () => {
    const pa: any = buildCheck(trace, { hero: 'phantom_assassin' }, { lang: 'en', match });
    expect(pa.my_hero_kit_upgrades.shard).toMatchObject({ item: 'aghanims_shard', consumed_on_pickup: true, player_first_purchased: '22:46', player_has_it_at_end: true });
    // Never in a slot, so no first-held time is claimed — and none is null.
    expect(pa.my_hero_kit_upgrades.shard).not.toHaveProperty('player_first_held');
    for (const detail of ['brief', 'full']) {
      const rows = shardRows(buildCheck(trace, { hero: 'phantom_assassin', detail }, { lang: 'en', match }));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect([detail, 'player_first_held' in row && row.player_first_held == null]).toEqual([detail, false]);
    }
    // An item that sits in a slot is told as before.
    expect(pa.my_hero_kit_upgrades.scepter ?? { player_first_held: null }).toHaveProperty('player_first_held');
    expect(Object.keys(pa.my_hero_kit_upgrades.scepter ?? {})).not.toContain('consumed_on_pickup');
  });

  it('no purchase row is "no purchase", and whether they have one is the match record\'s to say', () => {
    const withRecord: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en', match });
    expect(withRecord.my_hero_kit_upgrades.shard).toMatchObject({ consumed_on_pickup: true, player_first_purchased: null, player_has_it_at_end: false });
    // Without a match record nothing says whether they have one: a Tormentor grants a Shard with no purchase.
    const bare: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en' });
    expect(bare.my_hero_kit_upgrades.shard).toMatchObject({ consumed_on_pickup: true, player_first_purchased: null });
    expect(bare.my_hero_kit_upgrades.shard).not.toHaveProperty('player_has_it_at_end');
    // A Shard the match record shows and the purchase log does not (a Tormentor's): they have it, and did not buy it.
    const granted = { ...match, players: match.players.map((p: any) => (p.hero_id === 38 ? { ...p, aghanims_shard: 1 } : p)) };
    expect((buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en', match: granted }) as any).my_hero_kit_upgrades.shard).toMatchObject({ player_first_purchased: null, player_has_it_at_end: true });
  });

  it('a Tormentor\'s Shard the trace names the player as the recipient of is told with its time', () => {
    const granted = { ...trace, tormentor_shards: [{ t: 1250, team: 3, shard_recipient: 'beastmaster', shard_source: 'modifier_item_aghanims_shard' }] };
    const r: any = buildCheck(granted, { hero: 'beastmaster' }, { lang: 'en' });
    expect(r.my_hero_kit_upgrades.shard).toMatchObject({ consumed_on_pickup: true, player_first_purchased: null, player_granted_by_tormentor: '20:50' });
    expect(resolveRef(granted, 'item:beastmaster:aghanims_shard', { hero: 'beastmaster', lang: 'en' })?.record).toMatchObject({ granted_by_tormentor: { clock: '20:50' } });
  });

  it('a trace with no purchase log does not say "not bought"', () => {
    const { purchases: _purchases, ...noLog } = trace as any;
    const r: any = buildCheck(noLog, { hero: 'phantom_assassin' }, { lang: 'en' });
    expect(r.my_hero_kit_upgrades.shard).toMatchObject({ consumed_on_pickup: true, player_first_purchased: null, purchase_not_known: 'no_purchases_in_trace' });
    expect(r.my_hero_kit_upgrades.shard).not.toHaveProperty('player_has_it_at_end');
  });

  it('the Shard\'s purchase has a ref a review can cite and a reader can open', () => {
    const rec: any = resolveRef(trace, 'item:phantom_assassin:aghanims_shard', { hero: 'phantom_assassin', lang: 'en', match });
    expect(rec?.record).toMatchObject({ item: 'aghanims_shard', first_purchased: { clock: '22:46' } });
    expect(resolveRef(trace, 'item:beastmaster:aghanims_shard', { hero: 'beastmaster', lang: 'en', match })).toBeNull();
    // What item_analysis shows the model carries that ref.
    const kit: any = reviewToolkit({ trace, hero: 'phantom_assassin', lang: 'en', match });
    const full: any = kit.runTool('item_analysis', { hero: 'phantom_assassin', mode: 'full' });
    expect(full.item_timeline.consumed_upgrades).toEqual([{ ref: 'item:phantom_assassin:aghanims_shard', item: 'aghanims_shard', first_purchased: { t: 1366.1, clock: '22:46' } }]);
  });
});
