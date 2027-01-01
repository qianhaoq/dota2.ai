import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGS } from '../../lib/aiLanguage.js';
import { catalog, n5Meta, n5MetaData } from '../../lib/agent/midway/data.js';
import { COGLIACCI_HP_SAMPLE_N, COGLIACCI_VERIFIED_HP } from '../../lib/agent/midway/n5Meta.js';
import { parseMidwayBody } from '../../lib/agent/midway/advisor.js';
import { runMidwayTool, stripToolEvidence } from '../../lib/agent/midway/tools.js';
import { verifyMidwayReply } from '../../lib/agent/midway/verify.js';

const ROSTER_KEYS = Object.keys(catalog.roster).sort();

describe('Midway Real N5 Telemetry Engine (25,445+ N5 runs) & Pool Verification', () => {
  it('covers all 31 roster heroes across all 4 languages with real measured N5 telemetry', () => {
    expect(Object.keys(n5MetaData.heroes).sort()).toEqual(ROSTER_KEYS);
    expect(COGLIACCI_VERIFIED_HP).toBe(248997);
    expect(COGLIACCI_HP_SAMPLE_N).toBe(6);
    expect(n5MetaData.total_runs).toBeGreaterThan(20_000);

    for (const lang of SUPPORTED_LANGS) {
      const board = n5Meta.leaderboard(lang);
      expect(board).toHaveLength(31);
      expect(board[0].key).toBe('oracle');
      expect(board[1].key).toBe('legion_commander');
      for (const hk of ROSTER_KEYS) {
        const s = n5Meta.heroSummary(hk, lang)!;
        expect(s).toBeTruthy();
        expect(s.runs).toBeGreaterThan(100);
        expect(s.opening_souvenirs.length).toBeGreaterThan(0);
        expect(s.final_items.length).toBeGreaterThan(0);
        expect(s.skills.levels.length).toBeGreaterThan(0);
        expect(s.top_augments.length).toBeGreaterThan(0);
        expect(s.hero).not.toContain('undefined');
      }
    }
  });

  it('strictly verifies every opening souvenir and final item against Valve’s pinned pools', () => {
    for (const hk of ROSTER_KEYS) {
      const pool = catalog.roster[hk as keyof typeof catalog.roster];
      const allowed = new Set([...pool.store, ...pool.antiques]);
      const s = n5Meta.heroSummary(hk, 'en')!;
      for (const sv of s.opening_souvenirs) {
        expect(pool.opening, `${hk} opening ${sv.key}`).toContain(sv.key);
      }
      for (const it of s.final_items) {
        expect(allowed.has(it.key) || Object.hasOwn(catalog.parts, it.key), `${hk} final item ${it.key}`).toBe(true);
        if (it.is_antique) {
          expect(pool.antiques).toContain(it.key);
          expect(it.parts?.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('surfaces accurate game-file attack/spell lifesteal alerts and complete-4-hero verified N5 Cogliacci shares', () => {
    expect(n5Meta.heroSummary('hoodwink', 'zh')!.pool_checks).toMatchObject({
      has_daedalus_in_pool: true,
      has_attack_lifesteal_in_pool: false,
      has_spell_lifesteal_in_pool: false,
      has_any_lifesteal_in_pool: false,
    });
    expect(n5Meta.heroSummary('dazzle', 'en')!.pool_checks).toMatchObject({
      has_daedalus_in_pool: true,
      has_attack_lifesteal_in_pool: false,
      has_spell_lifesteal_in_pool: false,
      has_any_lifesteal_in_pool: false,
    });
    // Techies lacks attack lifesteal but DOES have Bloodstone spell lifesteal in its store pool.
    expect(n5Meta.heroSummary('techies', 'en')!.pool_checks).toMatchObject({
      has_attack_lifesteal_in_pool: false,
      has_spell_lifesteal_in_pool: true,
      has_any_lifesteal_in_pool: true,
    });
    expect(n5Meta.heroSummary('techies', 'en')!.pool_checks!.pool_spell_lifesteal.map((x: any) => x.key)).toEqual(['bloodstone']);
    expect(n5Meta.heroSummary('muerta', 'en')!.pool_checks).toMatchObject({
      has_daedalus_in_pool: true,
      has_satanic_in_pool: false,
      has_attack_lifesteal_in_pool: true,
      has_spell_lifesteal_in_pool: true,
      has_any_lifesteal_in_pool: true,
    });
    expect(n5Meta.heroSummary('muerta', 'en')!.pool_checks!.pool_lifesteal.map((x: any) => x.key)).toEqual([
      'dc_paladin_sword',
      'slippers_of_the_abyss',
      'dc_vindicators_axe',
    ]);
    // Legion Commander's real N5 opening #1 is Stonehall Gauntlet and top item is Daedalus.
    const lc = n5Meta.heroSummary('legion_commander', 'en')!;
    expect(lc.rank).toBe(2);
    expect(lc.opening_souvenirs[0].key).toBe('stonehall_gauntlet');
    expect(lc.final_items[0].key).toBe('greater_crit');
    expect(n5Meta.heroSummary('dawnbreaker', 'en')!.verified_cogliacci_sample).toMatchObject({
      n: 2,
      share_sample_n: 2,
      min_damage: 38019,
      max_damage: 94679,
      max_damage_share_pct: 38,
      max_share_pct: 38,
      cogliacci_verified_hp: 248997,
    });
    // Incomplete 3-of-4 teammate clear 9142018800 must NOT produce a team damage share for Invoker (only complete 4/4 clears do: 46%).
    expect(n5Meta.heroSummary('invoker', 'en')!.verified_cogliacci_sample).toMatchObject({
      n: 3,
      share_sample_n: 2,
      max_damage: 138535,
      max_damage_share_pct: null,
      max_share_pct: 46,
    });
    // Arc Warden only appears in incomplete 3-of-4 clear 9142018400 -> team share stays null (unknown is not false).
    expect(n5Meta.heroSummary('arc_warden', 'en')!.verified_cogliacci_sample).toMatchObject({
      n: 1,
      share_sample_n: 0,
      max_damage: 47872,
      max_damage_share_pct: null,
      max_share_pct: null,
    });
  });

  it('exposes pve_n5_playbook facts & evidence and blocks raw tool-key leaks in verifyMidwayReply', () => {
    const body = parseMidwayBody({ mode: 'ask', hero: 'dawnbreaker', lang: 'zh', question: '大锤 N5 怎么出装？' });
    const raw = runMidwayTool('pve_n5_playbook', { hero: 'dawnbreaker', focus: 'overview' }, { body });
    expect(raw._evidence.length).toBeGreaterThanOrEqual(2);
    const visible = stripToolEvidence(raw);
    expect(visible.cogliacci_verified_hp).toBe(248997);
    expect(visible.hero_n5_meta.pool_checks.has_daedalus_in_pool).toBe(true);
    expect(visible.n5_leaderboard).toHaveLength(31);
    expect(visible.gaps).toContain('final_items_later_souvenirs_and_augments_carry_survivor_bias');
    expect(visible.gaps).toContain('team_damage_share_omitted_when_teammate_boss_damage_is_missing_in_clear');

    const techiesGuide = stripToolEvidence(runMidwayTool('pve_hero_guide', { hero: 'techies' }, { body }));
    expect(techiesGuide.n5_meta.pool_checks).toMatchObject({
      has_attack_lifesteal_in_pool: false,
      has_spell_lifesteal_in_pool: true,
      has_any_lifesteal_in_pool: true,
    });
    expect(techiesGuide.n5_meta.pool_checks.pool_spell_lifesteal.length).toBe(1);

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

  it('preserves rarity positions for augments with null lower tiers and handles non-standard hero skills & Shard/Scepter past rank 10', async () => {
    // 1. P1: Legion Commander augment 12514 has values: [null, '+1 / +3 / +6', '+1 / +6 / +9', '+1 / +9 / +12']
    const lcEn = n5Meta.heroSummary('legion_commander', 'en')!;
    const lcAugEn = lcEn.top_augments.find((a) => a.id === 12514)!;
    expect(lcAugEn.rarity_values).toEqual([
      { rarity: 'Uncommon', value: '+1 / +3 / +6' },
      { rarity: 'Rare', value: '+1 / +6 / +9' },
      { rarity: 'Legendary', value: '+1 / +9 / +12' },
    ]);
    const lcZh = n5Meta.heroSummary('legion_commander', 'zh')!;
    const lcAugZh = lcZh.top_augments.find((a) => a.id === 12514)!;
    expect(lcAugZh.rarity_values).toEqual([
      { rarity: '罕见', value: '+1 / +3 / +6' },
      { rarity: '稀有', value: '+1 / +6 / +9' },
      { rarity: '传说', value: '+1 / +9 / +12' },
    ]);

    // 2. P2: Non-standard hero ability lists keep Invoker Exort and exclude Kez ultimates/Sai mirrors
    const invoker = n5Meta.heroSummary('invoker', 'en')!;
    expect(invoker.skills.max_order.map((a) => a.name)).toEqual(['Exort', 'Wex', 'Quas']);
    const kez = n5Meta.heroSummary('kez', 'en')!;
    expect(kez.skills.max_order.map((a) => a.name)).toEqual(['Echo Slash', 'Kazurai Katana', 'Grappling Claw']);
    expect(kez.skills.max_order.some((a) => a.id === 1501 || a.id === 1506)).toBe(false);
    const troll = n5Meta.heroSummary('troll_warlord', 'en')!;
    expect(troll.skills.max_order.some((a) => a.id === 5512)).toBe(false);
    expect(troll.skills.max_order).toHaveLength(3);

    // 3. P2: Shard & Scepter appearing past the 10th final item are still captured (real Windrunner + synthetic)
    const wr = n5Meta.heroSummary('windrunner', 'en')!;
    expect(wr.shard).toBeTruthy();
    expect(wr.shard!.runs).toBeGreaterThanOrEqual(30);
    expect(wr.scepter).toBeTruthy();
    expect(wr.scepter!.runs).toBeGreaterThanOrEqual(30);

    const { extractFinalItems, computeMaxOrder } = await import('../../scripts/midway-n5-meta.mjs');
    const legal = new Set(['i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7', 'i8', 'i9', 'i10', 'i11', 'ultimate_scepter']);
    const rows = [
      ...Array.from({ length: 11 }, (_, idx) => ({ item_id: idx + 1, name: `Item ${idx + 1}`, key: `i${idx + 1}`, runs: 200 - idx, pick_rate: 0.2, win_rate: 0.6 })),
      { item_id: 609, name: "Aghanim's Shard", runs: 120, pick_rate: 0.12, win_rate: 0.55 },
      { item_id: 108, name: "Aghanim's Scepter", key: 'ultimate_scepter', runs: 95, pick_rate: 0.095, win_rate: 0.58 },
    ];
    const extracted = extractFinalItems(rows, 1000, { antiques: [] }, legal, (r: any) => r.key ?? null);
    expect(extracted.finalItems).toHaveLength(10);
    expect(extracted.shardStat).toEqual({ runs: 120, pick_pct: 12, win_pct: 55 });
    expect(extracted.scepterStat).toEqual({ runs: 95, pick_pct: 9.5, win_pct: 58 });

    expect(computeMaxOrder('invoker', [{ id: 5370 }, { id: 5371 }, { id: 5372 }], [
      { level: 1, id: 5372 }, { level: 2, id: 5371 }, { level: 3, id: 5372 }, { level: 4, id: 5372 }, { level: 5, id: 5372 },
      { level: 6, id: 5371 }, { level: 7, id: 5371 }, { level: 8, id: 5371 }, { level: 9, id: 5370 },
    ])).toEqual([5372, 5371, 5370]);
  });

  it('exposes per-hero N5 item-level augment strategy, replay socket counts, and keeps unknown sockets null when battles are blank', async () => {
    // 1. All 31 heroes expose all 4 active Valve item-level augments with real N5 stats + Valve tiers/traps + hero-matched hosts
    for (const row of n5Meta.leaderboard('zh')) {
      const s = n5Meta.heroSummary(row.key, 'zh')!;
      expect(s.item_augments).toHaveLength(4);
      const keys = s.item_augments.map((a) => a.key).sort();
      expect(keys).toEqual(['item_active_bonus', 'item_extra_charge', 'item_stat_bonus', 'support_all']);
      for (const a of s.item_augments) {
        expect(a.runs).toBeGreaterThanOrEqual(30);
        expect(a.pick_pct).toBeGreaterThan(0);
        expect(a.tiers_display).toBeTruthy();
      }
      // Extra Charge (m_bRequiresActiveItem + cooldown) never suggests passive Daedalus or toggle Berserker's Sabatons
      const charge = s.item_augments.find((a) => a.key === 'item_extra_charge')!;
      expect(charge.suggested_hosts.some((h) => h.key === 'greater_crit' || h.key === 'berserkers_sabatons')).toBe(false);
    }

    // 2. Legion Commander verified socket counts & replay placements
    const lc = n5Meta.heroSummary('legion_commander', 'zh')!;
    expect(lc.final_items.find((i) => i.key === 'greater_crit')?.sockets).toBe(3);
    expect(lc.final_items.find((i) => i.key === 'ristuls_devotion')?.sockets).toBe(6);
    expect(lc.final_items.find((i) => i.key === 'berserkers_sabatons')?.sockets).toBe(6);
    expect(lc.final_items.find((i) => i.key === 'greater_crit')?.replay_item_augments?.[0]?.key).toBe('item_stat_bonus');
    expect(lc.high_socket_items.every((i) => i.sockets >= 5)).toBe(true);

    // 3. pve_hero_guide & pve_items_and_augments expose item-level augments and antique socket counts
    const body = parseMidwayBody({ mode: 'ask', hero: 'legion_commander', lang: 'zh', question: '军团装备词条怎么插？' });
    const guide = stripToolEvidence(runMidwayTool('pve_hero_guide', { hero: 'legion_commander' }, { body }));
    expect(guide.n5_meta.item_augments).toHaveLength(4);
    expect(guide.n5_meta.high_socket_items.length).toBeGreaterThan(0);
    const itemsTool = stripToolEvidence(runMidwayTool('pve_items_and_augments', { hero: 'legion_commander' }, { body }));
    expect(itemsTool.n5_item_augments).toHaveLength(4);
    expect(itemsTool.antiques.find((a: any) => a.key === 'treads_of_ermacor')?.sockets).toBe(7);

    // 4. Blank battles keeps sockets & replay_item_augments strictly null (unknown is not false / 0)
    const { createN5Meta } = await import('../../lib/agent/midway/n5Meta.js');
    const dataMod = await import('../../lib/agent/midway/data.js');
    const blankMeta = createN5Meta(
      dataMod.catalog, dataMod.augments, dataMod.kit, {}, {}, dataMod.n5MetaData, dataMod.rosterMeta, dataMod.combat, dataMod.inrun, dataMod.defense,
    );
    const lcBlank = blankMeta.heroSummary('legion_commander', 'en')!;
    expect(lcBlank.final_items[0].sockets).toBeNull();
    expect(lcBlank.final_items[0].replay_item_augments).toBeNull();
    expect(lcBlank.high_socket_items).toEqual([]);

    // 5. extractItemAugments scans beyond top-8 cap
    const { extractItemAugments } = await import('../../scripts/midway-n5-meta.mjs');
    const syntheticRows = [
      ...Array.from({ length: 10 }, (_, idx) => ({ key: `item_dark_carnival_affix_skill_${idx}`, name: `Skill ${idx}`, runs: 500 - idx, pick_rate: 0.5, win_rate: 0.6, level: 1.5 })),
      { key: 'item_dark_carnival_affix_item_extra_charge', name: 'Item Extra Charge', runs: 180, pick_rate: 0.18, win_rate: 0.77, level: 4.1 },
      { key: 'item_dark_carnival_affix_support_all', name: 'Augment Amplifier', runs: 420, pick_rate: 0.42, win_rate: 0.74, level: 3.0 },
    ];
    const extracted = extractItemAugments(syntheticRows, 1000, new Map([['item_extra_charge', 12875], ['support_all', 12877]]));
    expect(extracted.map((r: any) => r.key)).toEqual(['support_all', 'item_extra_charge']);
    expect(extracted[0].id).toBe(12877);
    expect(extracted[1].avg_level).toBe(4.1);
  });
});
