import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGS } from '../../lib/aiLanguage.js';
import { catalog, playbook, playbookData } from '../../lib/agent/midway/data.js';
import { ARCHETYPES } from '../../lib/agent/midway/playbook.js';
import { parseMidwayBody } from '../../lib/agent/midway/advisor.js';
import { runMidwayTool, stripToolEvidence } from '../../lib/agent/midway/tools.js';
import { verifyMidwayReply } from '../../lib/agent/midway/verify.js';

const ROSTER_KEYS = Object.keys(catalog.roster).sort();

describe('Midway N5 Playbook & 31-Hero Pool-Verified Lifecycle', () => {
  it('covers all 31 roster heroes across all 4 languages with zero forbidden or broken text', () => {
    expect(Object.keys(playbookData.heroes).sort()).toEqual(ROSTER_KEYS);
    expect(playbookData.cogliacci_verified_hp).toBe(248997);
    expect(playbookData.cogliacci_hp_sample_n).toBe(6);

    const counts = { solo_carry: 0, hybrid_carry: 0, team_enabler: 0 };
    for (const hk of ROSTER_KEYS) {
      const arch = playbook.archetypeOf(hk);
      expect(ARCHETYPES).toContain(arch);
      counts[arch as keyof typeof counts] += 1;
    }
    expect(counts.solo_carry + counts.hybrid_carry + counts.team_enabler).toBe(31);
    expect(counts).toEqual({ solo_carry: 12, hybrid_carry: 9, team_enabler: 10 });

    for (const lang of SUPPORTED_LANGS) {
      const localized = lang === 'zh' ? /\p{Script=Han}/u : lang === 'ru' ? /\p{Script=Cyrillic}/u : /[a-z]/i;
      const u = playbook.universalSummary(lang);
      expect(u.win_condition.body).toMatch(localized);
      expect(u.physical_carry.steps.length).toBeGreaterThanOrEqual(4);
      expect(u.team_enabler.steps.length).toBeGreaterThanOrEqual(4);
      expect(u.sockets_and_exchange.steps.length).toBeGreaterThanOrEqual(4);
      for (const hk of ROSTER_KEYS) {
        const meta = playbook.heroMeta(hk, lang)!;
        expect(meta).toBeTruthy();
        expect(meta.win_plan).toMatch(localized);
        expect(meta.pitfall).toMatch(localized);
        expect(meta.win_plan).not.toContain('先练');
        expect(meta.pitfall).not.toContain('先练');
        expect(meta.win_plan).not.toContain('undefined');
      }
    }
  });

  it('strictly verifies every lifecycle item against each hero’s pinned Valve store and antique pool', () => {
    for (const hk of ROSTER_KEYS) {
      const pool = catalog.roster[hk as keyof typeof catalog.roster];
      const allowed = new Set([...pool.store, ...pool.antiques]);
      const meta = playbook.heroMeta(hk, 'en')!;
      for (const bucket of ['boots', 'core', 'auras', 'saves', 'lifesteal', 'spell_lifesteal', 'luxury', 'socket_anchors'] as const) {
        for (const it of meta.lifecycle[bucket]) {
          expect(allowed.has(it.key), `${hk}.${bucket} illegal item ${it.key}`).toBe(true);
          expect(it.name).toBeTruthy();
          if (it.source === 'antique') {
            expect(pool.antiques).toContain(it.key);
            expect(it.parts?.length).toBeGreaterThan(0);
          }
        }
      }
      for (const it of meta.lifecycle.bridge) {
        expect(it).not.toBeNull();
        if (!it) continue;
        if (it.source === 'shop_part') {
          expect(Object.hasOwn(catalog.parts, it.key)).toBe(true);
        } else {
          expect(allowed.has(it.key), `${hk}.bridge illegal item ${it.key}`).toBe(true);
        }
      }
    }
  });

  it('surfaces accurate game-file attack/spell lifesteal alerts and complete-4-hero verified N5 Cogliacci shares', () => {
    expect(playbook.heroMeta('hoodwink', 'zh')).toMatchObject({
      archetype: 'hybrid_carry',
      has_daedalus_in_pool: true,
      has_attack_lifesteal_in_pool: false,
      has_spell_lifesteal_in_pool: false,
      has_any_lifesteal_in_pool: false,
    });
    expect(playbook.heroMeta('dazzle', 'en')).toMatchObject({
      archetype: 'hybrid_carry',
      has_daedalus_in_pool: true,
      has_attack_lifesteal_in_pool: false,
      has_spell_lifesteal_in_pool: false,
      has_any_lifesteal_in_pool: false,
    });
    // Techies lacks attack lifesteal but DOES have Bloodstone spell lifesteal in its store pool.
    expect(playbook.heroMeta('techies', 'en')).toMatchObject({
      archetype: 'team_enabler',
      has_attack_lifesteal_in_pool: false,
      has_spell_lifesteal_in_pool: true,
      has_any_lifesteal_in_pool: true,
    });
    expect(playbook.heroMeta('techies', 'en')!.lifecycle.spell_lifesteal.map((x: any) => x.key)).toEqual(['bloodstone']);
    expect(playbook.heroMeta('muerta', 'en')).toMatchObject({
      archetype: 'solo_carry',
      has_daedalus_in_pool: true,
      has_satanic_in_pool: false,
      has_attack_lifesteal_in_pool: true,
      has_spell_lifesteal_in_pool: true,
      has_any_lifesteal_in_pool: true,
    });
    expect(playbook.heroMeta('muerta', 'en')!.lifecycle.lifesteal.map((x: any) => x.key)).toEqual([
      'dc_paladin_sword',
      'slippers_of_the_abyss',
      'dc_vindicators_axe',
    ]);
    expect(playbook.heroMeta('legion_commander', 'en')!.lifecycle.bridge[0]).toMatchObject({
      key: 'bfury',
      sell_after_act3: true,
    });
    expect(playbook.heroMeta('dawnbreaker', 'en')!.verified_cogliacci_sample).toMatchObject({
      n: 2,
      share_sample_n: 2,
      min_damage: 38019,
      max_damage: 94679,
      max_damage_share_pct: 38,
      max_share_pct: 38,
      cogliacci_verified_hp: 248997,
    });
    // Incomplete 3-of-4 teammate clear 9142018800 must NOT produce a team damage share for Invoker (only complete 4/4 clears do: 46%).
    expect(playbook.heroMeta('invoker', 'en')!.verified_cogliacci_sample).toMatchObject({
      n: 3,
      share_sample_n: 2,
      max_damage: 138535,
      max_damage_share_pct: null,
      max_share_pct: 46,
    });
    // Arc Warden only appears in incomplete 3-of-4 clear 9142018400 -> team share stays null (unknown is not false).
    expect(playbook.heroMeta('arc_warden', 'en')!.verified_cogliacci_sample).toMatchObject({
      n: 1,
      share_sample_n: 0,
      max_damage: 47872,
      max_damage_share_pct: null,
      max_share_pct: null,
    });
  });

  it('exposes pve_n5_playbook facts & evidence and blocks raw tool-key leaks in verifyMidwayReply', () => {
    const body = parseMidwayBody({ mode: 'ask', hero: 'dawnbreaker', lang: 'zh', question: '大锤 N5 怎么出装？' });
    const raw = runMidwayTool('pve_n5_playbook', { hero: 'dawnbreaker', focus: 'physical_carry' }, { body });
    expect(raw._evidence.length).toBeGreaterThanOrEqual(2);
    const visible = stripToolEvidence(raw);
    expect(visible.cogliacci_verified_hp).toBe(248997);
    expect(visible.hero_playbook.archetype).toBe('hybrid_carry');
    expect(visible.hero_playbook.has_daedalus_in_pool).toBe(true);
    expect(visible.gaps).toContain('archetype_and_meta_playbook_are_editorial_guidance_not_guaranteed_win_rates');
    expect(visible.gaps).toContain('team_damage_share_omitted_when_teammate_boss_damage_is_missing_in_clear');

    const techiesGuide = stripToolEvidence(runMidwayTool('pve_hero_guide', { hero: 'techies' }, { body }));
    expect(techiesGuide.n5_meta).toMatchObject({
      has_attack_lifesteal_in_pool: false,
      has_spell_lifesteal_in_pool: true,
      has_any_lifesteal_in_pool: true,
    });
    expect(techiesGuide.n5_meta.pool_spell_lifesteal.length).toBe(1);

    const arcGuide = stripToolEvidence(runMidwayTool('pve_hero_guide', { hero: 'arc_warden' }, { body }));
    expect(arcGuide.n5_meta.verified_cogliacci_sample.max_share_pct).toBeNull();
    expect(arcGuide.gaps).toContain('team_damage_share_omitted_when_teammate_boss_damage_is_missing_in_clear');

    const badHero = runMidwayTool('pve_n5_playbook', { hero: 'lion' }, { body });
    expect(badHero.error).toBe('unknown_hero');

    const leaked = verifyMidwayReply('调用 pve_n5_playbook 查到木偶王 248997 血。', {
      sources: [visible],
      body,
      transcript: [{ name: 'pve_n5_playbook', args: {} }],
      lang: 'zh',
    });
    expect(leaked.ok).toBe(false);
    expect(leaked.problems.some((p: any) => p.kind === 'raw_key' && p.text === 'pve_n5_playbook')).toBe(true);
  });

  it('reports held_farm_bridge_at_cogliacci and team_auras_at_latest_boss factually, keeping missing items null', () => {
    const body = parseMidwayBody({ mode: 'review', hero: 'troll_warlord', lang: 'en', run: { stage: 'finale' }, question: 'What should I fix?' });
    const traceWithBridge = {
      schema: 'dota2.ai/midway-trace@1',
      difficulty: 5,
      difficulty_label: 'N5',
      win: false,
      duration_sec: 2200,
      affix_manager_seen: true,
      heroes: [
        { slot: 0, hero: 'troll_warlord' },
        { slot: 1, hero: 'mars' },
      ],
      boss_fights: [
        {
          boss: 'cogliacci',
          contact_t: 2100,
          end_t: 2200,
          killed: false,
          heroes: [
            { slot: 0, hero: 'troll_warlord', items: [{ slot: 0, key: 'bfury', sockets: [] }, { slot: 1, key: 'greater_crit', sockets: [] }], damage_dealt_total: 42000, deaths_in_fight: 1 },
            { slot: 1, hero: 'mars', items: [{ slot: 0, key: 'ristuls_devotion', sockets: [] }, { slot: 1, key: 'dc_arcanists_armor', sockets: [] }], damage_dealt_total: 12000, deaths_in_fight: 0 },
          ],
        },
      ],
      deaths: [],
    };
    const res = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', { hero: 'troll_warlord' }, { body, trace: traceWithBridge }));
    expect(res.replay_clear_diff.held_farm_bridge_at_cogliacci).toEqual(['Battle Fury']);
    expect(res.replay_clear_diff.team_auras_at_latest_boss).toEqual([
      { hero: 'Mars', item: "Ristul's Devotion" },
      { hero: 'Mars', item: "Arcanist's Armor" },
    ]);

    // Unknown is never false/empty: blanking Cogliacci/teammate items returns null + explicit gap.
    const traceIncomplete = {
      ...traceWithBridge,
      boss_fights: [
        {
          boss: 'sven',
          contact_t: 1200,
          end_t: 1300,
          killed: false,
          heroes: [
            { slot: 0, hero: 'troll_warlord', items: [{ slot: 0, key: 'greater_crit', sockets: [] }], damage_dealt_total: 15000, deaths_in_fight: 1 },
            { slot: 1, hero: 'mars', items: null, damage_dealt_total: 5000, deaths_in_fight: 0 },
          ],
        },
      ],
    };
    const inc = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', { hero: 'troll_warlord' }, { body, trace: traceIncomplete }));
    expect(inc.replay_clear_diff.held_farm_bridge_at_cogliacci).toBeNull();
    expect(inc.replay_clear_diff.team_auras_at_latest_boss).toBeNull();
    expect(inc.gaps).toContain('incomplete_team_inventories_at_latest_boss_auras_unknown');

    // Latest-boss ordering must match midwayTeamAudit (`end_t ?? death_t ?? contact_t`):
    // Sven at contact_t 1200 followed by Cogliacci with contact_t: null, end_t: 2200 picks Cogliacci's auras.
    const traceNullContactOnLatest = {
      ...traceWithBridge,
      boss_fights: [
        {
          boss: 'sven',
          contact_t: 1200,
          end_t: 1300,
          killed: true,
          heroes: [
            { slot: 0, hero: 'troll_warlord', items: [{ slot: 0, key: 'bfury', sockets: [] }], damage_dealt_total: 15000, deaths_in_fight: 0 },
            { slot: 1, hero: 'mars', items: [{ slot: 0, key: 'vladmir', sockets: [] }], damage_dealt_total: 5000, deaths_in_fight: 0 },
          ],
        },
        {
          boss: 'cogliacci',
          contact_t: null,
          end_t: 2200,
          killed: false,
          heroes: [
            { slot: 0, hero: 'troll_warlord', items: [{ slot: 0, key: 'greater_crit', sockets: [] }], damage_dealt_total: 42000, deaths_in_fight: 1 },
            { slot: 1, hero: 'mars', items: [{ slot: 0, key: 'ristuls_devotion', sockets: [] }, { slot: 1, key: 'dc_arcanists_armor', sockets: [] }], damage_dealt_total: 12000, deaths_in_fight: 0 },
          ],
        },
      ],
    };
    const ordered = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', { hero: 'troll_warlord' }, { body, trace: traceNullContactOnLatest }));
    expect(ordered.replay_clear_diff.team_auras_at_latest_boss).toEqual([
      { hero: 'Mars', item: "Ristul's Devotion" },
      { hero: 'Mars', item: "Arcanist's Armor" },
    ]);

    // When a boss fight lacks all timestamps, latest-boss ordering is unknown -> null + explicit gap.
    const traceUnordered = {
      ...traceWithBridge,
      boss_fights: [
        traceNullContactOnLatest.boss_fights[0],
        { ...traceNullContactOnLatest.boss_fights[1], contact_t: null, end_t: null, death_t: null },
      ],
    };
    const unordered = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', { hero: 'troll_warlord' }, { body, trace: traceUnordered }));
    expect(unordered.replay_clear_diff.team_auras_at_latest_boss).toBeNull();
    expect(unordered.gaps).toContain('boss_fight_order_unknown_missing_timestamps');
  });

  it('parses optional ask-mode player profile and supplies balanced + lives 40/80pt plans and Cogliacci/Encore drills', () => {
    const valid = parseMidwayBody({
      mode: 'ask',
      hero: 'legion_commander',
      lang: 'zh',
      choice: { points: 80, goal: 'balanced' },
      profile: { queue: 'solo', stuck: 'finale_encore' },
      question: '单排 80 点卡木偶王和安可怎么过？',
    });
    expect(valid.profile).toEqual({ queue: 'solo', stuck: 'finale_encore' });
    const plan = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', {}, { body: valid }));
    expect(plan.queue).toBe('solo');
    expect(plan.exchange_plan.points).toBe(80);
    expect(plan.exchange_lives_alternative.points).toBe(80);
    expect(plan.stuck_checklist.finale_tactics).toBeTruthy();
    expect(plan.stuck_checklist.encore_tactics).toBeTruthy();
    expect(plan.stuck_checklist.key_drills).toHaveLength(5);
    expect(plan.stuck_checklist.key_drills.map((d: any) => d.move)).toEqual(['spotlight', 'wheels', 'unicycle', 'rescue', 'thief']);

    // Act II boss focus also exposes Act II boss base-hit table
    const act2Body = parseMidwayBody({
      mode: 'ask',
      hero: 'legion_commander',
      lang: 'zh',
      profile: { queue: 'solo', stuck: 'second' },
      question: '二幕首领怎么防暴毙？',
    });
    const act2 = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', {}, { body: act2Body }));
    expect(act2.stuck_checklist.bosses).toHaveLength(3);

    // Invalid profile rejects cleanly; omitted profile remains null (unknown is not false)
    expect(parseMidwayBody({ mode: 'ask', hero: 'sniper', lang: 'en', profile: { queue: 'duo' }, question: 'hi' })).toEqual({ error: 'invalid_profile' });
    expect(parseMidwayBody({ mode: 'ask', hero: 'sniper', lang: 'en', profile: 'solo', question: 'hi' })).toEqual({ error: 'invalid_profile' });
    const plain = parseMidwayBody({ mode: 'ask', hero: 'sniper', lang: 'en', question: 'hi' });
    expect(plain.profile).toBeNull();
  });

  it('exposes Valve-verified pve_inrun_decisions (socket tools, item-augment traps, 15 NPCs, anti-synergies) and auto-warns in pve_souvenir_compare', () => {
    for (const lang of SUPPORTED_LANGS) {
      const body = parseMidwayBody({ mode: 'ask', hero: 'legion_commander', lang, question: 'In-run NPCs and socket tools?' });
      const raw = runMidwayTool('pve_inrun_decisions', { topic: 'all' }, { body });
      expect(raw._evidence.length).toBeGreaterThanOrEqual(4);
      const vis = stripToolEvidence(raw);
      expect(vis.socket_tools.map((t: any) => t.gold_cost)).toEqual([1500, 500, 3125, 625]);
      expect(vis.item_augments).toHaveLength(4);
      expect(vis.item_augments.find((a: any) => a.key === 'support_all').tiers).toEqual({ common: 0, uncommon: 15, rare: 25, legendary: 35 });
      expect(vis.item_augments.find((a: any) => a.key === 'item_extra_charge').tiers).toEqual({ common: 0, uncommon: 0, rare: 0, legendary: 1 });
      expect(vis.quest_npcs).toHaveLength(7);
      expect(vis.backstage_npcs).toHaveLength(8);
      expect(vis.anti_synergies).toHaveLength(5);
    }

    // Localized NPC query + missing query gap
    const zhBody = parseMidwayBody({ mode: 'ask', hero: 'legion_commander', lang: 'zh', question: '破烂王怎么用？' });
    const scrappy = stripToolEvidence(runMidwayTool('pve_inrun_decisions', { query: '破烂王' }, { body: zhBody }));
    expect(scrappy.backstage_npcs).toHaveLength(1);
    expect(scrappy.backstage_npcs[0].key).toBe('scrappy');
    expect(scrappy.backstage_npcs[0].tip).toContain('卖店返金');
    const miss = stripToolEvidence(runMidwayTool('pve_inrun_decisions', { query: 'nonexistent_npc_xyz' }, { body: zhBody }));
    expect(miss.gaps).toContain('no_inrun_entry_matched:nonexistent_npc_xyz');

    // Deterministic anti-synergy auto-warning inside pve_souvenir_compare + pve_inrun_decisions
    const enBody = parseMidwayBody({ mode: 'ask', hero: 'marci', lang: 'en', question: 'Compare Gorgon Gem and Nothl Spear' });
    const cmpRaw = runMidwayTool('pve_souvenir_compare', { souvenirs: ['gorgons_gem', 'berserkers_blood'] }, { body: enBody });
    expect(cmpRaw._evidence[0].label).toContain("Gorgon's Gem");
    const cmp = stripToolEvidence(cmpRaw);
    expect(cmp.anti_synergy_warnings.some((w: any) => w.key === 'gorgon_nothl_fatal' && w.severity === 'fatal')).toBe(true);
    expect(cmp.anti_synergy_warnings.some((w: any) => w.key === 'nothl_fragile_egg')).toBe(true);

    // Single Gorgon's Gem flags Hexed Bargain warning AND pair watchouts (Nothl Spear & Phoenix Ash)
    const single = stripToolEvidence(runMidwayTool('pve_inrun_decisions', { souvenirs: ['gorgons_gem'] }, { body: enBody }));
    expect(single.anti_synergy_warnings.map((w: any) => w.key)).toEqual(['gorgon_hexed_bargain']);
    expect(single.anti_synergy_watchouts.map((w: any) => w.key).sort()).toEqual(['gorgon_nothl_fatal', 'gorgon_phoenix_severe']);

    // Raw tool key leak is blocked by verifyMidwayReply
    const leaked = verifyMidwayReply('调用 pve_inrun_decisions 看到强化升级器 1500 金。', {
      sources: [stripToolEvidence(runMidwayTool('pve_inrun_decisions', { topic: 'socket_tools' }, { body: zhBody }))],
      body: zhBody,
      transcript: [{ name: 'pve_inrun_decisions', args: { topic: 'socket_tools' } }],
      lang: 'zh',
    });
    expect(leaked.ok).toBe(false);
    expect(leaked.problems.some((p: any) => p.kind === 'raw_key' && p.text === 'pve_inrun_decisions')).toBe(true);
  });
});
