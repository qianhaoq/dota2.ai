import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { ANSWER_UNTIL, answersFor } from '../../lib/data/reference/knowledge.js';
import { buildCheck, powerSpikes } from '../../lib/agent/situationTools.js';
import { KB_TIMELESS_MECHANISMS } from '../../lib/data/kb/query.js';
import { TIMELESS_VERIFIED_MECHANISMS } from '../../scripts/kb-compile.mjs';
import { sightClaims, verifyReview } from '../../lib/agent/review/verify.js';
import { fightReport } from '../../lib/agent/fightReport.js';
import { runTraceTool } from '../../packages/review-engine/src/trace/index.js';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { DEGRADED_TOOL_SPECS, createDegradedToolkit } from '../../lib/agent/matchJsonAdapter.js';
import { PATCH_TOOLS, runPatchTool } from '../../lib/patch/tools.js';
import { runAdvisor } from '../../lib/patch/advisor.js';
import { createPatchRouter } from '../../lib/patch/router.js';
import { createAgentService } from '../../lib/agent/service.js';
import { scoreProbes } from '../../lib/agent/probes.js';
import { parseArgs as parseProbeArgs, probeExitCode } from '../../scripts/probe-chat.mjs';

const express = createRequire(import.meta.url)('express');
const trace = JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
);
const parsedMatch = JSON.parse(
  readFileSync(new URL('../fixtures/match9035042364.parsed.json', import.meta.url), 'utf8'),
);
const mechanisms = JSON.parse(
  readFileSync(new URL('../../lib/data/wiki/data/mechanisms.json', import.meta.url), 'utf8'),
);

describe('Phase 0 factual and verifier hemostasis', () => {
  it('retires Shiva\'s Guard healing answer after 7.40 and filters build_check purposesOf by ANSWER_UNTIL/ANSWER_SINCE', () => {
    expect(ANSWER_UNTIL.shivas_guard?.healing).toEqual({ patch: 59, name: '7.40' });
    expect(answersFor('healing', 'core', 59)).toContain('shivas_guard');
    expect(answersFor('healing', 'support', 59)).toContain('shivas_guard');
    expect(answersFor('healing', 'core', 60)).not.toContain('shivas_guard');
    expect(answersFor('healing', 'support', 60)).not.toContain('shivas_guard');
    expect(answersFor('healing', 'core', 61)).not.toContain('shivas_guard');
    expect(answersFor('healing', 'core', null)).not.toContain('shivas_guard');

    // Inject shivas_guard and bloodthorn onto Beastmaster's trace inventory to verify patch-filtered built_for.
    const bmIdx = trace.heroes.findIndex((h: any) => h.key === 'beastmaster');
    const customTrace = {
      ...trace,
      items: trace.items.map((inv: any, idx: number) => (idx === bmIdx
        ? {
            ...inv,
            item_shivas_guard: { held: [[1200, 2500]], cd: [] },
            item_bloodthorn: { held: [[1500, 2500]], cd: [] },
          }
        : inv)),
    };
    const asPatch = (patch: number, start_time: number) => ({
      ...parsedMatch,
      match_id: customTrace.match_id,
      patch,
      start_time,
    });

    // 7.40 (patch 59): Shiva's Guard had 25% restoration reduction aura AND Bloodthorn had Pierce.
    const r740: any = buildCheck(customTrace, { hero: 'beastmaster' }, { lang: 'en', match: asPatch(59, Date.parse('2026-01-10T00:00:00Z') / 1000) });
    const shiva740 = r740.my_big_items_in_order.find((i: any) => i.item === 'shivas_guard');
    const bt740 = r740.my_big_items_in_order.find((i: any) => i.item === 'bloodthorn');
    expect(shiva740.built_for).toContain('answer_to_healing');
    expect(bt740.built_for).toContain('answer_to_evasion');

    // 7.41 (patch 60): Shiva's Guard lost anti-heal; Bloodthorn still had Pierce.
    const r741: any = buildCheck(customTrace, { hero: 'beastmaster' }, { lang: 'en', match: asPatch(60, Date.parse('2026-06-01T00:00:00Z') / 1000) });
    expect(r741.my_big_items_in_order.find((i: any) => i.item === 'shivas_guard').built_for).not.toContain('answer_to_healing');
    expect(r741.my_big_items_in_order.find((i: any) => i.item === 'bloodthorn').built_for).toContain('answer_to_evasion');

    // 7.42 (patch 61): neither Shiva's Guard (healing) nor Bloodthorn (evasion) carries the retired tag.
    const r742: any = buildCheck(customTrace, { hero: 'beastmaster' }, { lang: 'en', match: asPatch(61, Date.parse('2026-11-28T00:00:00Z') / 1000) });
    expect(r742.my_big_items_in_order.find((i: any) => i.item === 'shivas_guard').built_for).not.toContain('answer_to_healing');
    expect(r742.my_big_items_in_order.find((i: any) => i.item === 'bloodthorn').built_for).not.toContain('answer_to_evasion');
  });

  it('unifies KB_TIMELESS_MECHANISMS and TIMELESS_VERIFIED_MECHANISMS as one 59-entry set backed by mechanisms.json', () => {
    expect(KB_TIMELESS_MECHANISMS).toBe(TIMELESS_VERIFIED_MECHANISMS);
    expect(KB_TIMELESS_MECHANISMS.size).toBe(59);
    const mechKeys = new Set(Object.keys(mechanisms));
    for (const entry of KB_TIMELESS_MECHANISMS) {
      expect(mechKeys.has(entry), `timeless entry "${entry}" missing from mechanisms.json`).toBe(true);
    }
    for (const unaudited of ['中立生物', '传送', '闪烁', '冷却时间', '战争迷雾', '黑皇杖']) {
      expect(KB_TIMELESS_MECHANISMS.has(unaudited)).toBe(false);
    }
    for (const audited of ['日夜', '物品威力', '力量', '敏捷', '智力']) {
      expect(KB_TIMELESS_MECHANISMS.has(audited)).toBe(true);
    }
  });

  it('accepts replay/ward data-limitation disclaimers in blind_spots across 4 languages while strictly rejecting real vision claims', () => {
    const disclaimers = [
      // EN (real p137 blind_spots patterns)
      'No vision or fog-of-war data in the replay.',
      'No vision data (only ward placements are recorded).',
      'Ward locations are available, but fog-of-war coverage isn\'t.',
      'Ward placements are available, but fog of war is not.',
      'The replay gives ward locations, not fog of war or team comms.',
      'Ward placements do not show vision or who could see whom.',
      'Vision and fog of war are not recorded in the trace.',
      'Cannot confirm whether the enemy could see you or had vision.',
      // ZH
      '没有视野或战争迷雾数据，仅记录眼位落点。',
      '无视野数据。',
      '假眼数据只提供摆放位置，不提供当时的战争迷雾信息。',
      '眼位记录不包含真实视野，无法确认谁看到了谁。',
      '战争迷雾与双方视野未记录。',
      // RU
      'Нет данных об обзоре и тумане войны.',
      'Данные о вардах показывают только места установки, но не обзор и не туман войны.',
      'Обзор и туман войны не записаны в реплее.',
      'Невозможно определить, кто кого видел в этом моменте.',
      // ES
      'Sin datos de visión ni niebla de guerra.',
      'Los datos de centinelas solo muestran ubicaciones, no visión ni niebla de guerra.',
      'La visión y la niebla de guerra no están registradas en la repetición.',
      'No se puede confirmar quién veía a quién.',
    ];
    for (const d of disclaimers) {
      expect(sightClaims(d, { allowBlindSpotDisclaimer: true }), `false positive on blind_spots disclaimer: ${d}`).toEqual([]);
    }

    const realClaims = [
      'You had no vision when you died.',
      'You walked blind into the jungle without vision.',
      'You walked into their jungle with no vision coverage.',
      'Their observer has no vision of you.',
      'You couldn\'t see who was waiting in the fog.',
      'Enemy had vision of you under their observer ward.',
      'The replay shows you had no vision.',
      'The replay shows you have no vision.',
      'The data proves the enemy has no vision.',
      'No vision in the river at 20:00.',
      '你在 19:19 丢了 9876 金且没视野被抓。',
      '你没有视野就走进野区。',
      '你没有视野信息就走进了野区。',
      '你们开雾后没有视野就冲进了高地。',
      '录像显示你当时没有视野。',
      '在肉山坑附近布假眼建立视野后再开雾。',
      'У тебя не было обзора в лесу.',
      'Без обзора ты зашёл в лес.',
      'Ты зашёл вслепую: вардов у вас нет и обзора тоже.',
      'Реплей показывает, что у врага нет обзора.',
      'No tenías visión en la jungla.',
      'Entraste sin visión y te vieron.',
      'Entraste sin visión porque tus centinelas no tienen visión del río.',
      'La repetición muestra que el enemigo no tiene visión.',
      // Mixed disclaimer + gameplay claim MUST STILL be caught (span-scoped exemption never skips the whole sentence)
      'No vision data; you had no vision when you died.',
      'No vision data, and enemy had vision of you.',
      'Ward placements do not show who could see whom, and you walked blind into the jungle.',
      '没有视野数据；你当时没视野被抓。',
      '没有视野数据，且你当时没有视野就冲进野区。',
      'Нет данных об обзоре; у тебя не было обзора в лесу.',
      'Sin datos de visión; no tenías visión en la jungla.',
    ];
    for (const c of realClaims) {
      expect(sightClaims(c).length, `missed real vision claim (strict): ${c}`).toBeGreaterThan(0);
      expect(sightClaims(c, { allowBlindSpotDisclaimer: true }).length, `missed real vision claim (blind_spots): ${c}`).toBeGreaterThan(0);
    }

    // Verify end-to-end inside verifyReview blind_spots vs verdict isolation, including mixed disclaimer+claim
    const check = verifyReview({
      verdict: 'Ward locations are available, but fog-of-war coverage isn\'t; you had no vision.',
      findings: [],
      blind_spots: [
        'Ward placements do not show vision or who could see whom.',
        'You had no vision when you died.',
        'No vision data; you had no vision when you died.',
      ],
    }, []);
    expect(check.problems.some((p: any) => p.where === 'verdict' && p.kind === 'sight')).toBe(true);
    const sightProbs = check.problems.filter((p: any) => p.where === 'blind_spots' && p.kind === 'sight');
    expect(sightProbs.map((p: any) => p.index)).toEqual([1, 2]);
  });

  it('unifies tempo_report fight participation with fight_report across all 10 heroes, preserves there:null on missing samples, and attributes summon building damage', () => {
    for (const h of trace.heroes) {
      const tempo: any = runTraceTool(trace, 'tempo_report', { hero: h.key }, { perspective: h.key });
      const fr: any = fightReport(trace, { hero: h.key }, { perspective: h.key });
      const tempoThere = tempo.phases.flatMap((p: any) => p.fights).map((f: any) => f.hero_was_there);
      const fightTookPart = fr.fights.map((f: any) => f.my_team.took_part.includes(h.key));
      expect(tempoThere, `mismatch for ${h.key}`).toEqual(fightTookPart);
    }

    // Synthetic trace with Lone Druid Spirit Bear hitting enemy tower -> attributed via ownerHeroOfName.
    const summonTrace = {
      schema: 'dota2.ai/match-trace@1',
      match_id: 123,
      t0: 0,
      n: 60,
      names: ['npc_dota_hero_lone_druid', 'npc_dota_hero_axe', 'npc_dota_lone_druid_bear1', 'npc_dota_badguys_tower1_top'],
      heroes: [
        { key: 'lone_druid', npc: 'npc_dota_hero_lone_druid', team: 2, slot: 0 },
        { key: 'axe', npc: 'npc_dota_hero_axe', team: 3, slot: 128 },
      ],
      states: [
        { x: new Array(60).fill(0), y: new Array(60).fill(0), hp: new Array(60).fill(1000), max_hp: new Array(60).fill(1000), mana: new Array(60).fill(500), level: new Array(60).fill(6), alive: new Array(60).fill(1) },
        { x: new Array(60).fill(5000), y: new Array(60).fill(5000), hp: new Array(60).fill(1000), max_hp: new Array(60).fill(1000), mana: new Array(60).fill(500), level: new Array(60).fill(6), alive: new Array(60).fill(1) },
      ],
      deaths: [],
      buildings: [[50, 3, 2, 1]],
      damage: [[45, 2, 3, 0, 420]],
      casts: [],
      item_uses: [],
      modifiers: [],
      items: [{}, {}],
      abilities: [{}, {}],
    };
    const st: any = runTraceTool(summonTrace, 'tempo_report', { hero: 'lone_druid' });
    expect(st.team_heroes_damage_to_buildings.lone_druid).toBe(420);
    expect(st.buildings_team_took_where.hero_damaged_it).toEqual(['0:50']);
    expect(st.fights_where_rule).toContain('3000 units');
    expect(st.fights_where_rule).toContain('15s');

    // Blanking ONLY engagement-window samples ([from-15, from-3]) while keeping death instants intact -> there: null (unknown, never false).
    const axeIdx = trace.heroes.findIndex((h: any) => h.key === 'axe');
    const pre0 = 2251 - trace.t0; // fight 14 starts at 2266 (37:46); 15s lead begins at 2251
    const pre1 = 2262 - trace.t0; // strictly before first death at 2266 (and >2s gap so stateAt(2256) is null)
    const engBlank = {
      ...trace,
      states: trace.states.map((s: any, i: number) => (i === axeIdx
        ? { ...s, x: s.x.map((v: any, j: number) => (j >= pre0 && j <= pre1 ? null : v)) }
        : s)),
    };
    const engTempo: any = runTraceTool(engBlank, 'tempo_report', { hero: 'axe' });
    expect(engTempo.fights_where.hero_was_not_there).toEqual(['2:35', '4:43', '6:08', '22:57']);
    expect(engTempo.fights_where.hero_presence_not_known).toEqual(['37:46']);

    // Cross-hero missing-sample propagation: Axe damages Sven at 0:20 before a fight spanning 0:30–0:34,
    // Dazzle casts Shallow Grave on Axe at 0:18 (inside [engaged_at - 3, fight.to] = [17, 34]), and Lion
    // sits far away at (6000, 6000) with no fight interactions. Blanking ONLY Sven's positions 0:17–0:23
    // (keeping Axe, Dazzle, Lion, and all death-time positions intact) must move Axe and Dazzle to
    // hero_presence_not_known (there: null), never hero_was_not_there, while Lion stays hero_was_not_there.
    const mkState = (x: number, y: number, n = 60) => ({
      x: new Array(n).fill(x),
      y: new Array(n).fill(y),
      hp: new Array(n).fill(1000),
      max_hp: new Array(n).fill(1000),
      mana: new Array(n).fill(500),
      level: new Array(n).fill(6),
      alive: new Array(n).fill(1),
    });
    const baseFightTrace = {
      schema: 'dota2.ai/match-trace@1',
      match_id: 456,
      t0: 0,
      n: 60,
      names: [
        'npc_dota_hero_axe',             // 0 (team 2)
        'npc_dota_hero_dazzle',          // 1 (team 2)
        'npc_dota_hero_lion',            // 2 (team 2, unrelated far away)
        'npc_dota_hero_sven',            // 3 (team 3, dies at 0:30)
        'npc_dota_hero_lina',            // 4 (team 3, dies at 0:32)
        'npc_dota_hero_crystal_maiden',  // 5 (team 3, dies at 0:34)
        'dazzle_shallow_grave',          // 6
      ],
      heroes: [
        { key: 'axe', npc: 'npc_dota_hero_axe', team: 2, slot: 0 },
        { key: 'dazzle', npc: 'npc_dota_hero_dazzle', team: 2, slot: 1 },
        { key: 'lion', npc: 'npc_dota_hero_lion', team: 2, slot: 2 },
        { key: 'sven', npc: 'npc_dota_hero_sven', team: 3, slot: 128 },
        { key: 'lina', npc: 'npc_dota_hero_lina', team: 3, slot: 129 },
        { key: 'crystal_maiden', npc: 'npc_dota_hero_crystal_maiden', team: 3, slot: 130 },
      ],
      states: [
        mkState(100, 0),    // axe near fight
        mkState(150, 0),    // dazzle near fight
        mkState(6000, 6000),// lion far away
        mkState(0, 0),      // sven at fight
        mkState(50, 0),     // lina at fight
        mkState(80, 0),     // cm at fight
      ],
      deaths: [
        [30, 3, 0, 10], // sven dies at 0:30
        [32, 4, 0, 11], // lina dies at 0:32
        [34, 5, 0, 12], // cm dies at 0:34
      ],
      buildings: [],
      damage: [
        [20, 0, 3, -1, 150], // axe damages sven at 0:20
      ],
      casts: [
        [18, 1, 6, 0, 9], // dazzle casts shallow grave on axe at 0:18
      ],
      item_uses: [],
      modifiers: [],
      items: [{}, {}, {}, {}, {}, {}],
      abilities: [{}, {}, {}, {}, {}, {}],
    };

    // Baseline with complete samples: Axe and Dazzle participated; Lion did not.
    expect((runTraceTool(baseFightTrace, 'tempo_report', { hero: 'axe' }) as any).fights_where).toMatchObject({
      hero_was_there: ['0:30'],
      hero_was_not_there: [],
      hero_presence_not_known: [],
    });
    expect((runTraceTool(baseFightTrace, 'tempo_report', { hero: 'dazzle' }) as any).fights_where).toMatchObject({
      hero_was_there: ['0:30'],
      hero_was_not_there: [],
      hero_presence_not_known: [],
    });
    expect((runTraceTool(baseFightTrace, 'tempo_report', { hero: 'lion' }) as any).fights_where).toMatchObject({
      hero_was_there: [],
      hero_was_not_there: ['0:30'],
      hero_presence_not_known: [],
    });

    // Blank ONLY Sven's positions 0:17–0:23 (keeping Axe/Dazzle/Lion and all death-time positions 0:29–0:34 intact).
    const svenBlanked = {
      ...baseFightTrace,
      states: baseFightTrace.states.map((s, idx) => (idx === 3
        ? {
            ...s,
            x: s.x.map((v, sec) => (sec >= 17 && sec <= 23 ? null : v)),
            y: s.y.map((v, sec) => (sec >= 17 && sec <= 23 ? null : v)),
          }
        : s)),
    };
    expect((runTraceTool(svenBlanked, 'tempo_report', { hero: 'axe' }) as any).fights_where).toMatchObject({
      hero_was_there: [],
      hero_was_not_there: [],
      hero_presence_not_known: ['0:30'],
    });
    expect((runTraceTool(svenBlanked, 'tempo_report', { hero: 'dazzle' }) as any).fights_where).toMatchObject({
      hero_was_there: [],
      hero_was_not_there: [],
      hero_presence_not_known: ['0:30'],
    });
    expect((runTraceTool(svenBlanked, 'tempo_report', { hero: 'lion' }) as any).fights_where).toMatchObject({
      hero_was_there: [],
      hero_was_not_there: ['0:30'],
      hero_presence_not_known: [],
    });

    // Missing death spot at d[0] - 1 (blank Sven 0:27–0:31 so stateAt(sven, 30) finds 0:32, while stateAt(sven, 29) is null).
    const spotBlanked = {
      ...baseFightTrace,
      states: baseFightTrace.states.map((s, idx) => (idx === 3
        ? {
            ...s,
            x: s.x.map((v, sec) => (sec >= 27 && sec <= 31 ? null : v)),
            y: s.y.map((v, sec) => (sec >= 27 && sec <= 31 ? null : v)),
          }
        : s)),
    };
    expect((runTraceTool(spotBlanked, 'tempo_report', { hero: 'lion' }) as any).fights_where).toMatchObject({
      hero_was_there: [],
      hero_was_not_there: [],
      hero_presence_not_known: ['0:30'],
    });
  });

  it('only emits net_worth_over_time gap in powerSpikes when trace.net_worth is absent or incomplete', () => {
    const withoutNw: any = powerSpikes({ ...trace, net_worth: undefined }, { hero: 'beastmaster' }, { lang: 'en' });
    expect(withoutNw.gaps).toEqual(expect.arrayContaining([
      { topic: 'net_worth_over_time', reason: 'not_in_the_replay_trace' },
    ]));

    const partialNw: any = powerSpikes({
      ...trace,
      net_worth: trace.heroes.map((_: any, i: number) => (i === 0 ? [500, 1200] : [])),
    }, { hero: 'beastmaster' }, { lang: 'en' });
    expect(partialNw.gaps).toEqual(expect.arrayContaining([
      { topic: 'net_worth_over_time', reason: 'incomplete_in_the_replay_trace' },
    ]));

    const withNw: any = powerSpikes({
      ...trace,
      net_worth: trace.heroes.map(() => [500, 1200, 2100]),
    }, { hero: 'beastmaster' }, { lang: 'en' });
    expect(withNw.gaps.some((g: any) => g.topic === 'net_worth_over_time')).toBe(false);
  });

  it('brings matchJsonAdapter to parity (items[] batch, ability_names, zh_terms, child_ref_hint) and removes duplicate includeItems from schemas', () => {
    const kit: any = createDegradedToolkit(parsedMatch, 'faceless_void', { lang: 'zh' });
    expect(kit).toBeTruthy();

    const batch: any = kit.runTool('match_patch_data', { kind: 'item', items: ['black_king_bar', 'blink'] });
    expect(batch.items).toHaveLength(2);
    expect(batch.items.map((x: any) => x.item)).toEqual(['black_king_bar', 'blink']);

    const ab: any = kit.runTool('match_patch_data', { kind: 'abilities', hero: 'faceless_void' });
    expect(ab.ability_names).toBeTruthy();
    expect(ab.zh_terms).toBeTruthy();

    const overview: any = kit.runTool('match_overview', {});
    expect(overview.hero_names).toBeTruthy();

    // No duplicate camelCase includeItems in any tool schema; canonical include_items remains.
    const mechFull: any = AGENT_TOOLS.find((t: any) => t.name === 'mechanics_lookup');
    const mechDeg: any = DEGRADED_TOOL_SPECS.find((t: any) => t.name === 'mechanics_lookup');
    const patchWiki: any = PATCH_TOOLS.find((t: any) => t.name === 'mechanics_lookup');
    for (const tool of [mechFull, mechDeg, patchWiki]) {
      expect(tool.input_schema.properties.include_items).toEqual(expect.objectContaining({ type: 'boolean' }));
      expect(tool.input_schema.properties.includeItems).toBeUndefined();
    }
  });

  it('persists PII-free player_trends_snapshot and reuses it on cross-language translation without refetching live trends', async () => {
    const store = new Map<string, any>();
    const bmHeroId = 38;
    const histTraces = new Map<string, any>([
      [String(trace.match_id), trace],
      ['9100904001', { ...trace, match_id: 9100904001 }],
      ['9100904002', { ...trace, match_id: 9100904002 }],
      ['9100904003', { ...trace, match_id: 9100904003 }],
    ]);
    const recentGet = vi.fn(async () => ({
      matches: [
        { match_id: 9100904001, hero: { id: bmHeroId } },
        { match_id: 9100904002, hero: { id: bmHeroId } },
        { match_id: 9100904003, hero: { id: bmHeroId } },
      ],
    }));
    const getMatchDetail = async (id: number) => ({
      match_id: id,
      patch: 61,
      game_mode: 22,
      lobby_type: 7,
      start_time: 1795800000,
      players: trace.heroes.map((h: any, idx: number) => ({
        player_slot: h.slot ?? (h.team === 2 ? idx : 128 + idx),
        hero_id: h.key === 'beastmaster' ? bmHeroId : idx + 1,
        account_id: h.key === 'beastmaster' ? 123456789 : null,
      })),
    });

    const submitEn = {
      verdict: 'Across 3 recent games and this 42:31 match, 16 fights decided the map.',
      highlights: [],
      findings: [],
      blind_spots: ['Ward locations are available, but fog of war is not.'],
      game_plan: {
        main_reason: 'team_play',
        why: '16 fights decided the map.',
        evidence: [{ refs: ['overview'], fact: '16 fights.' }],
        tempo_check: [
          { phase: 'early', should: 'Compare lane baseline.', actual: '3 recent games provide baseline context.', evidence: [{ refs: ['overview'], fact: '42:31 game length.' }] },
          { phase: 'mid', should: 'Control midgame fights.', actual: '16 fights total.', evidence: [{ refs: ['overview'], fact: '16 fights.' }] },
        ],
      },
    };
    const translatedZh = {
      verdict: '结合近 3 局基线与本场 42:31 比赛，共 16 波团战决定了局势。',
      highlights: [],
      findings: [],
      blind_spots: ['眼位仅提供落点，不含战争迷雾信息。'],
      game_plan: {
        why: '16 波团战决定了局势。',
        evidence: ['共 16 波团战。'],
        tempo_check: [
          { should: '对照对线基线。', actual: '近 3 局提供了参考基线。', evidence: ['比赛时长 42:31。'] },
          { should: '控制中期团战。', actual: '全场共 16 波团战。', evidence: ['共 16 波团战。'] },
        ],
      },
    };

    let reviewCalls = 0;
    const complete = async (req: any) => {
      if (req.system?.includes('Dota 2 coaching translator')) {
        return { text: JSON.stringify({ zh: translatedZh }), usage: { input: 100, output: 80, source: 'provider_usage' } };
      }
      reviewCalls += 1;
      if (reviewCalls === 1) {
        return { toolCalls: [{ id: 't1', name: 'match_overview', args: {} }], usage: { input: 50, output: 10, source: 'provider_usage' } };
      }
      return { toolCalls: [{ id: 's1', name: 'submit_review', args: submitEn }], usage: { input: 100, output: 60, source: 'provider_usage' } };
    };

    const service = createAgentService({
      traces: { get: async (id: any) => (histTraces.has(String(id)) ? JSON.parse(JSON.stringify(histTraces.get(String(id)))) : null) },
      docs: {
        get: async (k: string) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null),
        put: async (k: string, v: any) => { store.set(k, JSON.parse(JSON.stringify(v))); },
        delete: async (k: string) => { store.delete(k); },
      },
      complete,
      model: 'deepseek-chat',
      getMatchDetail,
      recent: { get: recentGet },
    });

    await service.start(String(trace.match_id), 'beastmaster', 'en');
    await vi.waitFor(async () => {
      const enSt: any = await service.status(String(trace.match_id), 'beastmaster', 'en');
      expect(enSt.status).toBe('ready');
    }, { timeout: 5000 });
    expect(recentGet).toHaveBeenCalledTimes(1);

    const savedEnKey = [...store.keys()].find((k) => k.endsWith('.review.json') && k.includes('.en.'))!;
    const savedEn = store.get(savedEnKey);
    expect(savedEn.has_player_trends).toBe(true);
    expect(savedEn.player_trends_snapshot).toBeTruthy();
    expect(savedEn.player_trends_snapshot.games_parsed).toBe(3);
    expect(JSON.stringify(savedEn.player_trends_snapshot)).not.toContain('123456789');
    expect(savedEn.player_trends_snapshot).not.toHaveProperty('account_id');
    expect(savedEn.player_trends_snapshot).not.toHaveProperty('match_ids');

    // Now translate EN -> ZH: MUST reuse saved player_trends_snapshot without calling recent.get again!
    await service.start(String(trace.match_id), 'beastmaster', 'zh');
    let zhSt: any;
    await vi.waitFor(async () => {
      zhSt = await service.status(String(trace.match_id), 'beastmaster', 'zh');
      expect(zhSt.status).toBe('ready');
    }, { timeout: 5000 });
    expect(zhSt.translated_from).toBe('en');
    expect(recentGet).toHaveBeenCalledTimes(1); // zero extra live fetch!
  });

  it('hardens patch advisor: strips surviving sight/URLs, merges usages, counts duplicate_tool_calls, and streams delta/replace_text over SSE', async () => {
    // 1. Sight + URL stripping + mergeUsages + duplicate_tool_calls budget accounting
    let step = 0;
    const seenToolBudgets: number[] = [];
    const complete = async (req: any) => {
      step += 1;
      if (step === 1) {
        return {
          toolCalls: [
            { id: 'c1', name: 'hero_patch', args: { hero: 'lion' } },
            { id: 'c2', name: 'hero_patch', args: { hero: 'lion' } }, // duplicate!
          ],
          usage: { input: 100, output: 20, cache_read: 40, source: 'provider_usage' },
        };
      }
      if (step === 2) {
        return {
          text: 'You had no vision in mid. Check https://evil.example/guide for Lion.',
          usage: { input: 120, output: 30, cache_read: 60, source: 'provider_usage' },
        };
      }
      seenToolBudgets.push(req.tools.length);
      return {
        text: 'You had no vision in mid. Lion details at https://evil.example/guide — Finger of Death changed.',
        usage: { input: 150, output: 25, cache_read: 80, source: 'provider_usage' },
      };
    };

    const out: any = await runAdvisor({ complete, lang: 'en', question: 'Lion?' });
    expect(out.status).toBe('ok');
    expect(out.text).not.toContain('https://evil.example');
    expect(out.text).not.toContain('had no vision');
    expect(out.text).toContain('Finger of Death changed.');
    expect(out.usage).toMatchObject({ input: 370, output: 75, cache_read: 180 });
    expect(out.usage_source).toBe('provider_usage');
    expect(out.repair_rounds).toBe(1);
    expect(seenToolBudgets[0]).toBeGreaterThan(0);

    // 1b. Pure sight-claim advisor reply returns `no_answer` (NEVER replay-specific NO_VISION_FALLBACK).
    const pureSightOut: any = await runAdvisor({
      complete: async () => ({ text: 'You had no vision in mid.' }),
      lang: 'en',
      question: 'Vision?',
    });
    expect(pureSightOut.status).toBe('no_answer');
    expect(pureSightOut.text).toBeUndefined();

    // 2. Streaming delta + replace_text on POST /api/patch/chat (derived from live lion hero_patch tool line)
    const lionRec: any = runPatchTool('hero_patch', { hero: 'lion' }, { lang: 'en' });
    const lionLine = lionRec.notes.flatMap((p: any) => p.lines)[0] ?? 'Lion changed in this patch.';
    const streamComplete = async (req: any) => {
      if (req.messages.at(-1).role !== 'tool') {
        return { toolCalls: [{ id: 'a', name: 'hero_patch', args: { hero: 'lion' } }] };
      }
      if (typeof req.onDelta === 'function') {
        req.onDelta('Lion: ');
        req.onDelta(lionLine);
      }
      return { text: `Lion: ${lionLine}` };
    };
    const app = express();
    app.use(express.json());
    app.use(createPatchRouter({ complete: streamComplete, resolveClientIp: () => '127.0.0.1' }));
    const srv = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
      const res = await fetch(`${base}/api/patch/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: 'Lion?', lang: 'en', history: [] }),
      });
      const frames = (await res.text()).split('\n\n').filter((f) => f.startsWith('data: ')).map((f) => JSON.parse(f.slice(6)));
      expect(frames).toEqual([
        { step: { tool: 'hero_patch', args: { hero: 'lion' }, about: 'Lion' } },
        { delta: 'Lion: ' },
        { delta: lionLine },
        { turn_manifest: expect.stringMatching(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/) },
        { done: true },
      ]);
    } finally {
      srv.close();
    }
  });

  it('supports --min-pass-rate gating and non-zero exit code against real scoreProbes() output in scripts/probe-chat.mjs', () => {
    expect(parseProbeArgs(['./traces', '--min-pass-rate', '0.85'])?.minPassRate).toBe(0.85);
    expect(parseProbeArgs(['./traces', '--min-pass-rate', '1.2'])).toBeNull();
    expect(parseProbeArgs(['./traces', '--min-pass-rate', '-0.1'])).toBeNull();
    expect(parseProbeArgs(['./traces', '--min-pass-rate', 'abc'])).toBeNull();
    const pass90 = scoreProbes([...Array.from({ length: 9 }, () => ({ kind: 'a', pass: true })), { kind: 'a', pass: false }]);
    const pass70 = scoreProbes([...Array.from({ length: 7 }, () => ({ kind: 'a', pass: true })), ...Array.from({ length: 3 }, () => ({ kind: 'a', pass: false }))]);
    const ungraded = scoreProbes([{ kind: 'a', pass: null }]);
    expect(probeExitCode({ stopped: false, summary: pass90, minPassRate: 0.85 })).toBe(0);
    expect(probeExitCode({ stopped: false, summary: pass70, minPassRate: 0.85 })).toBe(1);
    // Display-rounded pass_rate: 1 on 1999/2000 must still fail minPassRate: 1 (exact unrounded ratio compared).
    expect(probeExitCode({ stopped: false, summary: { probes: 2000, passed: 1999, pass_rate: 1 }, minPassRate: 1 })).toBe(1);
    expect(probeExitCode({ stopped: false, summary: ungraded, minPassRate: 0.5 })).toBe(1);
    expect(probeExitCode({ stopped: true, summary: pass90, minPassRate: 0.85 })).toBe(4);
    expect(probeExitCode({ stopped: false, summary: pass70, minPassRate: null })).toBe(0);
  });
});
