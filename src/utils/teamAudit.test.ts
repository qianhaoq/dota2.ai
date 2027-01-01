import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { HEROES_BY_KEY } from '../../packages/review-engine/src/staticHeroes.js';
import { createTraceBuilder, linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import {
  TEAM_AUDIT_PHASES,
  TEAM_AUDIT_PROMPT_VERSION,
  TEAM_AUDIT_SCHEMA,
  TEAM_AUDIT_TONES,
  TEAM_AUDIT_TOOL_SPECS,
  blockedToneTerms,
  buildTeamPhaseDossier,
  parseTeamAuditBody,
  parseTeamAuditQuery,
  resolveAuditSide,
  runTeamAudit,
} from '../../lib/agent/teamAudit.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { MAX_REFS } from '../../lib/agent/review/schema.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createAgentHandlers } from '../../lib/agent/httpContract.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { createSlots } from '../../lib/agent/slots.js';
import { createBalanceMonitor } from '../../lib/agent/modelBalance.js';
import { validateAnalyticsEvent } from '../../lib/analyticsEvents.js';

const express = createRequire(import.meta.url)('express');

const MATCH_ID = '9100904020';
const fixtureTrace = JSON.parse(
  gunzipSync(
    readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)),
  ).toString(),
);

function buildShortTrace(durationSec = 420) {
  const b = createTraceBuilder();
  const heroes = [
    ['axe', 2, 0],
    ['sven', 2, 1],
    ['lina', 2, 2],
    ['lion', 2, 3],
    ['crystal_maiden', 2, 4],
    ['zuus', 3, 5],
    ['drow_ranger', 3, 6],
    ['pudge', 3, 7],
    ['dazzle', 3, 8],
    ['tidehunter', 3, 9],
  ] as const;
  for (let t = 0; t <= durationSec; t += 1) {
    for (const [hero, team, slot] of heroes) {
      b.addState({
        entity_kind: 'real_hero',
        t,
        hero,
        team,
        player_index: slot,
        x: team === 2 ? -4000 : 4000,
        y: team === 2 ? -4000 : 4000,
        hp: 600,
        max_hp: 700,
        mana: 300,
        level: 4,
        life_state: 0,
        abilities: [],
        items: [],
        controls: {},
      });
    }
  }
  b.addEvent(
    {
      type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL',
      t: durationSec,
      attacker_team: 2,
      target: 'npc_dota_badguys_fort',
    },
    1,
  );
  return b.finish({ match_id: 990011 });
}

function validMockVerdictEn() {
  return {
    headline: 'Dire collapsed from early bot deaths into a 41:57 team wipe.',
    phase_verdicts: [
      {
        phase: 'laning',
        phase_summary: 'Undying fed an early untraded bot lane death at 1:20.',
        team_shared: false,
        culprits: [
          {
            hero: 'undying',
            tag: 'Early Bot Feed',
            roast: 'undying gave up an untraded death to venomancer at 1:20 in dire_bot_lane.',
            evidence: [
              { refs: ['death:undying:1'], fact: '1:20 killed by venomancer with no trade.' },
            ],
          },
        ],
        redeemed: [
          { hero: 'dark_willow', note: 'dark_willow avoided feeding in the opening lane.' },
        ],
      },
      {
        phase: 'midgame',
        phase_summary: 'Beastmaster held Primal Roar through his 11:03 death.',
        team_shared: false,
        culprits: [
          {
            hero: 'beastmaster',
            tag: 'Pocketed Ult',
            roast: 'At 11:03 beastmaster died to necrolyte without casting Primal Roar.',
            evidence: [
              { refs: ['death:beastmaster:5'], fact: '11:03 died to necrolyte with Primal Roar ready.' },
            ],
          },
        ],
        redeemed: [],
      },
      {
        phase: 'late_fights',
        phase_summary: 'Dire got wiped 5 for 0 in the 41:57 deciding fight.',
        team_shared: false,
        culprits: [
          {
            hero: 'sven',
            tag: 'Late Collapse',
            roast: 'sven died solo at 39:41 and went down again at 42:08 during the 41:57 wipe.',
            evidence: [
              { refs: ['death:sven:9'], fact: '39:41 killed by phantom_assassin outside a fight.' },
              { refs: ['fight:16'], fact: '41:57 fight ended with 5 deaths on Dire and 0 on Radiant.' },
            ],
          },
        ],
        redeemed: [],
      },
    ],
    reversal_arcs: [
      {
        hero: 'sven',
        from_phase: 'laning',
        to_phase: 'late_fights',
        arc_label: 'Quiet Start to Late Meltdown',
        summary: 'sven survived early pressure but fell at 39:41 and 42:08 when the game was decided.',
      },
    ],
    blind_spots: [
      'Replays do not record fog of war or vision.',
      'Team voice chat is not recorded in replays.',
    ],
  };
}

function createMemoryDocs() {
  const map = new Map<string, any>();
  return {
    map,
    get: vi.fn(async (k: string) => (map.has(k) ? JSON.parse(JSON.stringify(map.get(k))) : null)),
    put: vi.fn(async (k: string, v: any) => { map.set(k, JSON.parse(JSON.stringify(v))); }),
    delete: vi.fn(async (k: string) => { map.delete(k); }),
  };
}

describe('lib/agent/teamAudit — parsing & side resolution', () => {
  it('keeps both bundled evidence schemas in sync with the verifier', () => {
    const submit = TEAM_AUDIT_TOOL_SPECS.find(tool => tool.name === 'submit_team_audit');
    const phase = submit?.input_schema.properties.phase_verdicts.items.properties;
    expect(phase.culprits.items.properties.evidence.items.properties.refs.maxItems).toBe(MAX_REFS);
    expect(phase.redeemed.items.properties.could_improve.properties.refs.maxItems).toBe(MAX_REFS);
  });

  it('validates query and body parameters with safe defaults', () => {
    expect(TEAM_AUDIT_SCHEMA).toBe('dota2.ai/team-audit@1');
    expect(TEAM_AUDIT_PROMPT_VERSION).toBe(5);
    expect([...TEAM_AUDIT_PHASES]).toEqual(['laning', 'midgame', 'late_fights']);
    expect([...TEAM_AUDIT_TONES]).toEqual(['spicy', 'objective']);

    expect(parseTeamAuditQuery({})).toEqual({ side: 'loser', lang: 'en', tone: 'spicy', model: null });
    expect(parseTeamAuditQuery({ side: 'RADIANT', lang: 'zh', tone: 'objective', model: 'kimi' })).toEqual({
      side: 'radiant',
      lang: 'zh',
      tone: 'objective',
      model: 'kimi',
    });
    expect(parseTeamAuditQuery({ side: 'middle' })).toEqual({ error: 'invalid_side' });
    expect(parseTeamAuditQuery({ tone: 'toxic' })).toEqual({ error: 'invalid_tone' });

    expect(parseTeamAuditBody(null)).toEqual({ error: 'invalid_input' });
    expect(parseTeamAuditBody([])).toEqual({ error: 'invalid_input' });
    expect(parseTeamAuditBody({ side: 'dire', lang: 'ru', refresh: true })).toEqual({
      side: 'dire',
      lang: 'ru',
      tone: 'spicy',
      model: null,
      refresh: true,
    });
  });

  it('resolves loser from fallen Ancient and refuses to guess when winner is unknown', () => {
    expect(resolveAuditSide(fixtureTrace, 'loser')).toEqual({
      side: 'dire',
      teamId: 3,
      winner: 'radiant',
      won: false,
    });
    expect(resolveAuditSide(fixtureTrace, 'radiant')).toEqual({
      side: 'radiant',
      teamId: 2,
      winner: 'radiant',
      won: true,
    });

    const noFortTrace = { ...fixtureTrace, buildings: [] };
    expect(resolveAuditSide(noFortTrace, 'loser')).toEqual({
      error: 'winner_unknown',
      side: null,
      teamId: null,
      winner: null,
      won: null,
    });
    // Explicit side still works with won: null (Unknown is not false).
    expect(resolveAuditSide(noFortTrace, 'dire')).toEqual({
      side: 'dire',
      teamId: 3,
      winner: null,
      won: null,
    });
    // Match metadata fallback resolves loser when buildings are missing.
    expect(resolveAuditSide(noFortTrace, 'loser', { radiant_win: false })).toEqual({
      side: 'radiant',
      teamId: 2,
      winner: 'dire',
      won: false,
    });
  });
});

describe('lib/agent/teamAudit — buildTeamPhaseDossier', () => {
  it('builds a compact, fact-only 3-phase dossier on the real fixture with 100% resolvable refs and zero win-chance leaks', () => {
    const built = buildTeamPhaseDossier(fixtureTrace, { side: 'loser', lang: 'zh' });
    expect('error' in built).toBe(false);
    if ('error' in built) return;

    expect(built.side).toBe('dire');
    expect(built.won).toBe(false);
    expect(built.heroKeys).toHaveLength(5);
    expect(built.duration_clock).toBe('42:31');

    const serialized = JSON.stringify(built.dossier);
    expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThanOrEqual(14_500);
    expect(serialized).not.toMatch(/win_chance/i);

    expect(built.dossier.phases.laning.status).toBe('ok');
    expect(built.dossier.phases.midgame.status).toBe('ok');
    expect(built.dossier.phases.late_fights.status).toBe('ok');
    expect(built.dossier.phases.late_fights.fights?.length).toBeGreaterThan(0);
    expect(built.candidateRefs.length).toBeGreaterThan(10);

    // Every emitted candidate ref MUST resolve via evidence.js using refHeroMap!
    const linked = linkHeroNames(fixtureTrace);
    for (const ref of built.candidateRefs) {
      const hero = built.refHeroMap[ref];
      expect(built.heroKeys).toContain(hero);
      const resolved = resolveRef(linked, ref, { hero, lang: 'zh' });
      expect(resolved, `ref ${ref} with hero ${hero}`).not.toBeNull();
    }
  }, 20_000);

  it('upholds Unknown-is-not-false on blanked traces and short (<10m) games', () => {
    const blanked = {
      schema: fixtureTrace.schema,
      match_id: 777001,
      t0: 0,
      n: 1200,
      heroes: fixtureTrace.heroes,
      names: fixtureTrace.names,
      // Intentionally omit deaths, states, buildings, items, damage, wards, buybacks
    };
    const builtBlank = buildTeamPhaseDossier(blanked, { side: 'dire', lang: 'en' });
    expect('error' in builtBlank).toBe(false);
    if ('error' in builtBlank) return;

    expect(builtBlank.won).toBeNull();
    expect(builtBlank.dossier.phases.laning.by_hero.sven.deaths_before_10_count).toBeNull();
    expect(builtBlank.dossier.phases.laning.by_hero.sven.deaths).toBeNull();
    expect(builtBlank.dossier.phases.laning.gaps.some((g: any) => g.topic === 'deaths')).toBe(true);
    expect(builtBlank.dossier.phases.midgame.by_hero?.sven.big_items).toBeNull();
    expect(builtBlank.dossier.phases.late_fights.fights).toBeNull();
    expect(builtBlank.dossier.phases.late_fights.gaps.some((g: any) => g.topic === 'fights')).toBe(true);

    // Short game (< 10:00): midgame & late_fights must be not_reached with gaps
    const shortTrace = buildShortTrace(420);
    const builtShort = buildTeamPhaseDossier(shortTrace, { side: 'loser', lang: 'en' });
    expect('error' in builtShort).toBe(false);
    if ('error' in builtShort) return;
    expect(builtShort.side).toBe('dire');
    expect(builtShort.dossier.phases.laning.by_hero.zuus.lh_at_10).toBeNull();
    expect(builtShort.dossier.phases.laning.gaps.some((g: any) => g.reason === 'game_ended_before_10_00')).toBe(true);
    expect(builtShort.dossier.phases.midgame.status).toBe('not_reached');
    expect(builtShort.dossier.phases.midgame.by_hero).toBeNull();
    expect(builtShort.dossier.phases.late_fights.status).toBe('not_reached');
    expect(builtShort.dossier.phases.late_fights.fights).toBeNull();
  });

  it('exposes official localized ability_names, fight opener/initiation_gap, and death control-chain lockouts (with blanked-controls safety)', async () => {
    const built = buildTeamPhaseDossier(fixtureTrace, { side: 'loser', lang: 'zh' });
    expect('error' in built).toBe(false);
    if ('error' in built) return;

    // 1. Official localized ability names present in built.abilityNames.
    expect(built.abilityNames.beastmaster_primal_roar).toBe('原始咆哮');

    // 2. Late-game fights include opener and initiation_gap context when available.
    const lateFights = built.dossier.phases.late_fights.fights ?? [];
    expect(lateFights.some((f: any) => f.opener && typeof f.opener.at === 'string')).toBe(true);
    expect(lateFights.some((f: any) => f.initiation_gap && typeof f.initiation_gap.initiator === 'string' && 'opened_fight' in f.initiation_gap)).toBe(true);

    // 3. Deaths with ready_not_cast carry control-chain lockout fields; blanking trace.controls drops/nulls them (unknown is not false).
    const bm5 = built.dossier.phases.midgame.by_hero?.beastmaster.deaths?.find((d: any) => d.ref === 'death:beastmaster:5');
    expect(bm5).toMatchObject({
      ready_not_cast: ['beastmaster_primal_roar'],
      spell_blocked_to_death_s: 1.6,
      unblocked_s: { min: 5.4, max: 6.4 },
      ults_absorbed: ['necrolyte_reapers_scythe'],
    });
    expect(built.abilityNames.necrolyte_reapers_scythe).toBe('死神镰刀');

    const noCtrlBuilt = buildTeamPhaseDossier({ ...fixtureTrace, controls: undefined }, { side: 'loser', lang: 'zh' });
    expect('error' in noCtrlBuilt).toBe(false);
    if ('error' in noCtrlBuilt) return;
    const bm5NoCtrl = noCtrlBuilt.dossier.phases.midgame.by_hero?.beastmaster.deaths?.find((d: any) => d.ref === 'death:beastmaster:5');
    expect(bm5NoCtrl).toBeTruthy();
    expect(bm5NoCtrl.spell_blocked_to_death_s).toBeUndefined();
    expect(bm5NoCtrl.unblocked_s).toBeNull();

    // 4. Synthetic check: sandking_scorpion_strike (尾螫) & pudge_flesh_heap (肉盾) localize cleanly in dossier + runTeamAudit prose.
    const n = 900;
    const arr = (v: any) => Array.from({ length: n }, () => v);
    const skTrace: any = {
      schema: 'dota2.ai/match-trace@1',
      match_id: 999301,
      t0: 0,
      n,
      names: ['npc_dota_hero_sand_king', 'npc_dota_hero_pudge', 'npc_dota_hero_legion_commander', 'sandking_scorpion_strike', 'pudge_flesh_heap', 'legion_commander_duel'],
      heroes: [
        { key: 'sand_king', npc: 'npc_dota_hero_sand_king', team: 3, player_index: 5 },
        { key: 'pudge', npc: 'npc_dota_hero_pudge', team: 3, player_index: 6 },
        { key: 'legion_commander', npc: 'npc_dota_hero_legion_commander', team: 2, player_index: 0 },
      ],
      states: [
        { x: arr(2000), y: arr(2000), hp: arr(1400), max_hp: arr(1400), mana: arr(400), mana_peak: arr(400), level: arr(10), alive: arr(1).map((v, i) => (i === 700 ? 0 : v)) },
        { x: arr(2050), y: arr(2000), hp: arr(1600), max_hp: arr(1600), mana: arr(400), mana_peak: arr(400), level: arr(10), alive: arr(1).map((v, i) => (i === 760 ? 0 : v)) },
        { x: arr(2100), y: arr(2000), hp: arr(1500), max_hp: arr(1500), mana: arr(400), mana_peak: arr(400), level: arr(11), alive: arr(1) },
      ],
      abilities: [
        { sandking_scorpion_strike: { levels: [[1, 3]], cd: [], mana: 50 } },
        { pudge_flesh_heap: { levels: [[1, 3]], cd: [], mana: 45 } },
        { legion_commander_duel: { levels: [[60, 1]], cd: [], mana: 75 } },
      ],
      items: [{}, {}, {}],
      casts: [[696.0, 2, 5, 0, 20], [756.0, 2, 5, 1, 20]],
      item_uses: [],
      purchases: [],
      buildings: [[890, 0, 2, 'npc_dota_badguys_fort']],
      modifiers: [[696.0, 0, 5, 2, 1, 4, 's'], [756.0, 1, 5, 2, 1, 4, 's']],
      damage: [[696, 2, 0, -1, 1400], [756, 2, 1, -1, 1600]],
      deaths: [[700, 0, 2, 35], [760, 1, 2, 35]],
      buybacks: [],
      controls: [{ silenced: [[696.0, 700.0]], taunted: [[696.0, 700.0]] }, { silenced: [[756.0, 760.0]], taunted: [[756.0, 760.0]] }, {}],
      gaps: [],
    };
    const skBuilt = buildTeamPhaseDossier(skTrace, { side: 'dire', lang: 'zh' });
    expect('error' in skBuilt).toBe(false);
    if ('error' in skBuilt) return;
    expect(skBuilt.abilityNames.sandking_scorpion_strike).toBe('尾螫');
    expect(skBuilt.abilityNames.pudge_flesh_heap).toBe('肉盾');
    expect(skBuilt.dossier.phases.midgame.by_hero?.pudge.deaths?.[0]).toMatchObject({
      ready_not_cast: ['pudge_flesh_heap'],
      spell_blocked_to_death_s: 4,
      unblocked_s: { min: 0, max: 0 },
      ults_absorbed: ['legion_commander_duel'],
    });

    const complete = vi.fn(async (_req?: any) => ({
      text: JSON.stringify({
        headline: '夜魇在中期被 legion_commander 决斗单抓。',
        phase_verdicts: [
          { phase: 'laning', phase_summary: '对线平稳。', team_shared: true, culprits: [], redeemed: [] },
          {
            phase: 'midgame',
            phase_summary: 'sand_king 没放出 sandking_scorpion_strike，pudge 没开出 pudge_flesh_heap。',
            team_shared: false,
            culprits: [{
              hero: 'pudge',
              tag: '被决斗秒杀',
              roast: '12:40 pudge 被决斗 4 秒致死，没来得及开 pudge_flesh_heap；sand_king 在 11:40 也没放 sandking_scorpion_strike。',
              evidence: [{ refs: ['death:pudge:1'], fact: '12:40 被决斗 4 秒致死。' }],
            }],
            redeemed: [],
          },
          { phase: 'late_fights', phase_summary: '后期未能翻盘。', team_shared: true, culprits: [], redeemed: [] },
        ],
        reversal_arcs: [],
        blind_spots: ['录像不含视野信息。'],
      }),
      usage: { input: 500, output: 200, source: 'provider_usage' },
    }));
    const audited = await runTeamAudit({ complete, trace: skTrace, side: 'dire', lang: 'zh', tone: 'spicy' });
    expect(audited.status).toBe('ok');
    if (audited.status !== 'ok') return;
    const sentUser = JSON.stringify(complete.mock.calls[0]?.[0] ?? {});
    expect(sentUser).toContain('sandking_scorpion_strike');
    expect(sentUser).toContain('尾螫');
    expect(sentUser).toContain('肉盾');
    const mid = audited.audit.phases.find((p: any) => p.phase === 'midgame');
    expect(mid.phase_summary).toContain('尾螫');
    expect(mid.phase_summary).toContain('肉盾');
    expect(mid.phase_summary).not.toContain('sandking_scorpion_strike');
    expect(mid.phase_summary).not.toContain('pudge_flesh_heap');
    expect(mid.culprits[0].roast).toContain('肉盾');
    expect(mid.culprits[0].roast).toContain('尾螫');
  }, 20_000);
});

describe('lib/agent/teamAudit — runTeamAudit verification & repair', () => {
  it('succeeds on valid structured output, formats hero display names, and attaches ref_heroes & clocks', async () => {
    const complete = vi.fn(async (_req?: any) => ({
      text: JSON.stringify(validMockVerdictEn()),
      usage: { input: 2400, output: 520, source: 'provider_usage' },
    }));

    const out = await runTeamAudit({
      complete,
      trace: fixtureTrace,
      side: 'loser',
      lang: 'en',
      tone: 'spicy',
    });

    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    expect(complete).toHaveBeenCalledTimes(1);
    expect(out.verification.repaired).toBe(false);
    expect(out.verification.dropped).toBe(0);
    expect(out.audit.schema).toBe(TEAM_AUDIT_SCHEMA);
    expect(out.audit.side).toBe('dire');
    expect(out.audit.won).toBe(false);
    expect(out.audit.phases).toHaveLength(3);
    expect(out.audit.reversal_arcs).toHaveLength(1);
    expect(out.audit.phases[0].redeemed).toHaveLength(1);
    // Raw engine keys in prose replaced with display names
    expect(out.audit.phases[0].culprits[0].roast).toContain('Undying');
    expect(out.audit.phases[0].culprits[0].roast).toContain('Venomancer');
    expect(out.audit.phases[0].culprits[0].roast).not.toContain('dire_bot_lane');
    // Verified clock & ref_heroes populated
    expect(out.audit.phases[0].culprits[0].evidence[0].clock).toBe('1:20');
    expect(out.audit.ref_heroes['death:undying:1']).toBe('undying');
    expect(out.audit.ref_heroes['fight:16']).toBe('sven');
    expect(out.usage?.input).toBe(2400);
  }, 20_000);

  it('triggers 1 repair round on hallucinated clock / vision claim and accepts clean repaired output', async () => {
    const bad = validMockVerdictEn();
    bad.phase_verdicts[0].culprits[0].roast = 'Undying walked into fog with no vision and died at 9:59.';
    const complete = vi
      .fn()
      .mockResolvedValueOnce({ text: JSON.stringify(bad), usage: { input: 2000, output: 400, source: 'provider_usage' } })
      .mockResolvedValueOnce({ text: JSON.stringify(validMockVerdictEn()), usage: { input: 2600, output: 450, source: 'provider_usage' } });

    const out = await runTeamAudit({ complete, trace: fixtureTrace, side: 'loser', lang: 'en', tone: 'spicy' });
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    expect(complete).toHaveBeenCalledTimes(2);
    expect(out.verification.repaired).toBe(true);
    expect(out.verification.dropped).toBe(0);
    // Repair prompt named the exact vision/time violations
    const repairCall = complete.mock.calls[1][0];
    const repairPrompt = String(repairCall.messages.at(-1)?.content ?? '');
    expect(repairPrompt).toMatch(/sight|time/);
  }, 20_000);

  it('drops persistent unverified claims, vision claims, invalid hero keys, and bogus refs after repair', async () => {
    const persistentBad = {
      headline: 'Enemy had full vision of Dire and wiped them at 88:88.',
      phase_verdicts: [
        {
          phase: 'laning',
          phase_summary: 'Undying died at 1:20. They had no vision in river.',
          team_shared: false,
          culprits: [
            {
              // Radiant hero on a Dire audit -> MUST be dropped!
              hero: 'axe',
              tag: 'Wrong Team',
              roast: 'Axe should not be audited on Dire.',
              evidence: [{ refs: ['death:undying:1'], fact: '1:20 killed.' }],
            },
            {
              hero: 'undying',
              tag: 'Early Feed',
              roast: 'Undying died at 1:20 to Venomancer. Enemy spotted him in the fog at 9:44.',
              evidence: [
                { refs: ['death:fake_hero:99'], fact: 'Fake ref should be dropped.' },
                { refs: ['death:undying:1'], fact: '1:20 killed by venomancer.' },
              ],
            },
          ],
          redeemed: [{ hero: 'phantom_assassin', note: 'Enemy hero must be dropped.' }],
        },
        { phase: 'midgame', phase_summary: 'Beastmaster fell at 11:03.', team_shared: true, culprits: [], redeemed: [] },
        { phase: 'late_fights', phase_summary: 'Dire wiped at 41:57.', team_shared: true, culprits: [], redeemed: [] },
      ],
      reversal_arcs: [],
      blind_spots: [],
    };
    const complete = vi.fn(async (_req?: any) => ({
      text: JSON.stringify(persistentBad),
      usage: { input: 1500, output: 300, source: 'provider_usage' },
    }));

    const out = await runTeamAudit({ complete, trace: fixtureTrace, side: 'loser', lang: 'en', tone: 'objective' });
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    expect(complete).toHaveBeenCalledTimes(2); // 1 initial + 1 repair
    expect(out.verification.repaired).toBe(true);
    expect(out.verification.dropped).toBeGreaterThan(0);

    // Bad headline falls back to safe deterministic headline
    expect(out.audit.headline).not.toContain('88:88');
    expect(out.audit.headline).not.toMatch(/vision/i);

    // Off-side heroes stripped
    expect(out.audit.phases[0].culprits.map((c: any) => c.hero)).toEqual(['undying']);
    expect(out.audit.phases[0].redeemed).toEqual([]);
    // Vision sentence dropped while grounded sentence kept
    expect(out.audit.phases[0].culprits[0].roast).toContain('1:20');
    expect(out.audit.phases[0].culprits[0].roast).not.toMatch(/fog|9:44/i);
    // Invalid ref stripped, valid ref preserved
    expect(out.audit.phases[0].culprits[0].evidence).toHaveLength(1);
    expect(out.audit.phases[0].culprits[0].evidence[0].refs).toEqual(['death:undying:1']);
    // Default honest blind spots filled in
    expect(out.audit.blind_spots.length).toBeGreaterThanOrEqual(2);
  }, 20_000);

  it('drops culprits with zero verified evidence after repair and preserves explicit team_shared: false', async () => {
    const noEvidenceBad = {
      headline: 'Undying died at 1:20.',
      phase_verdicts: [
        {
          phase: 'laning',
          phase_summary: 'Undying died at 1:20.',
          team_shared: false,
          culprits: [
            {
              hero: 'undying',
              tag: 'Early Death',
              roast: 'Undying died at 1:20.',
              evidence: [{ refs: ['death:fake_hero:99'], fact: 'Bogus ref only.' }],
            },
            {
              hero: 'sven',
              tag: 'Empty Evidence',
              roast: 'Sven farmed slowly.',
              evidence: [],
            },
          ],
          redeemed: [],
        },
        { phase: 'midgame', phase_summary: 'Beastmaster fell at 11:03.', team_shared: false, culprits: [], redeemed: [] },
        { phase: 'late_fights', phase_summary: 'Dire wiped at 41:57.', team_shared: true, culprits: [], redeemed: [] },
      ],
      reversal_arcs: [],
      blind_spots: [],
    };
    const complete = vi.fn(async (_req?: any) => ({
      text: JSON.stringify(noEvidenceBad),
      usage: { input: 1000, output: 200, source: 'provider_usage' },
    }));

    const out = await runTeamAudit({ complete, trace: fixtureTrace, side: 'loser', lang: 'en', tone: 'objective' });
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    // Empty evidence + bogus ref both triggered repair
    expect(complete).toHaveBeenCalledTimes(2);
    expect(out.verification.repaired).toBe(true);
    // Both culprits had 0 verified evidence items -> MUST be dropped rather than kept with evidence: []
    expect(out.audit.phases[0].culprits).toEqual([]);
    // Explicit team_shared: false MUST be preserved even when culprits array is empty!
    expect(out.audit.phases[0].team_shared).toBe(false);
    expect(out.audit.phases[1].team_shared).toBe(false);
    expect(out.audit.phases[2].team_shared).toBe(true);
  }, 20_000);

  it('extracts midgame decision_points (after_a_won_fight), early wards (placed_by_ten_minutes), and preserves null+gaps on unclassified deaths', () => {
    // 1. Radiant side on real fixture 9100904020 has midgame won fights (11:03 & 22:15) with winners_did: 'neither'
    const radBuilt = buildTeamPhaseDossier(fixtureTrace, { side: 'radiant', lang: 'en' });
    expect('error' in radBuilt).toBe(false);
    if ('error' in radBuilt) return;
    const decisions = radBuilt.dossier.phases.midgame.team_decisions;
    expect(Array.isArray(decisions)).toBe(true);
    expect(decisions.length).toBeGreaterThan(0);
    expect(decisions.some((d: any) => d.winners_did === 'neither')).toBe(true);
    for (const d of decisions) {
      expect(typeof d.ref).toBe('string');
      expect(radBuilt.candidateRefSet.has(d.ref)).toBe(true);
    }

    // 2. Early wards from placed_by_ten_minutes reach laning dossier when wards were placed before 10:00
    const withEarlyWards = structuredClone(fixtureTrace);
    const undyingIdx = withEarlyWards.heroes.findIndex((h: any) => h.key === 'undying');
    const obsNameIdx = withEarlyWards.names.push('item_ward_observer') - 1;
    const senNameIdx = withEarlyWards.names.push('item_ward_sentry') - 1;
    withEarlyWards.wards = [[120, 480, 3, 'o', 0, 0], [180, 400, 3, 's', 0, 0]];
    withEarlyWards.item_uses = [
      ...(Array.isArray(withEarlyWards.item_uses) ? withEarlyWards.item_uses : []),
      [120, withEarlyWards.names.indexOf(withEarlyWards.heroes[undyingIdx].npc), obsNameIdx, -1],
      [180, withEarlyWards.names.indexOf(withEarlyWards.heroes[undyingIdx].npc), senNameIdx, -1],
    ];
    const wardBuilt = buildTeamPhaseDossier(withEarlyWards, { side: 'dire', lang: 'en' });
    expect('error' in wardBuilt).toBe(false);
    if ('error' in wardBuilt) return;
    expect(wardBuilt.dossier.phases.laning.by_hero.undying.early_observers).toBeGreaterThanOrEqual(1);
    expect(wardBuilt.dossier.phases.laning.by_hero.undying.early_sentries).toBeGreaterThanOrEqual(1);

    // 3. Blanking Sven's position samples leaves midgame death(s) unclassified -> midgame_outside_fight_deaths stays null + gap (never silent undercount)
    const blankedPos = structuredClone(fixtureTrace);
    const svenIdx = blankedPos.heroes.findIndex((h: any) => h.key === 'sven');
    expect(svenIdx).toBeGreaterThanOrEqual(0);
    const st = blankedPos.states[svenIdx];
    if (Array.isArray(st?.x)) st.x = st.x.map(() => null);
    if (Array.isArray(st?.y)) st.y = st.y.map(() => null);
    const posBuilt = buildTeamPhaseDossier(blankedPos, { side: 'dire', lang: 'en' });
    expect('error' in posBuilt).toBe(false);
    if ('error' in posBuilt) return;
    expect(posBuilt.dossier.phases.midgame.by_hero?.sven.midgame_outside_fight_deaths).toBeNull();
    expect(posBuilt.dossier.phases.midgame.gaps.some((g: any) => g.topic === 'midgame_death_classification' && g.hero === 'sven')).toBe(true);
  }, 20_000);

  it('verifies model-written blind_spots during inspection and finalization, falling back when hallucinated', async () => {
    const badBlindSpots = validMockVerdictEn();
    badBlindSpots.blind_spots = ['Sven died 999 times at 99:59.'];
    const complete = vi.fn(async (_opts?: any) => ({
      text: JSON.stringify(badBlindSpots),
      usage: { input: 1200, output: 250, source: 'provider_usage' },
    }));

    const out = await runTeamAudit({ complete, trace: fixtureTrace, side: 'loser', lang: 'en', tone: 'objective' });
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;

    // Hallucinated blind_spots MUST trigger repair and be dropped on finalization
    expect(complete).toHaveBeenCalledTimes(2);
    const repairPrompt = String(complete.mock.calls[1]?.[0]?.messages?.at(-1)?.content ?? '');
    expect(repairPrompt).toContain('blind_spots[0]');
    expect(out.verification.repaired).toBe(true);
    expect(out.verification.dropped).toBeGreaterThanOrEqual(1);
    expect(out.verification.remaining_problems).toBeGreaterThan(0);
    expect(out.audit.blind_spots.join(' ')).not.toContain('999');
    expect(out.audit.blind_spots.join(' ')).not.toContain('99:59');
    // Falls back to honest static blind spots
    expect(out.audit.blind_spots.length).toBeGreaterThanOrEqual(2);
  }, 20_000);

  it('preserves replay_net_worth source without mislabeling gold earned, and exposes farm:<hero>:2 stretch refs for verification', async () => {
    const mins = Math.floor(2551 / 60) + 1;

    // 1. Trace with minute-cadence replay_net_worth only (NOT gold earned)
    const nwTrace = structuredClone(fixtureTrace);
    nwTrace.net_worth = nwTrace.heroes.map((h: any) =>
      Array.from({ length: mins }, (_, m) => (h.key === 'sven' ? m * 510 : m * 300)),
    );
    const builtNw = buildTeamPhaseDossier(nwTrace, { side: 'loser', lang: 'en' });
    expect('error' in builtNw).toBe(false);
    if ('error' in builtNw) return;

    expect(Buffer.byteLength(JSON.stringify(builtNw.dossier), 'utf8')).toBeLessThanOrEqual(14_500);
    const nwMid = builtNw.dossier.phases.midgame as any;
    expect(nwMid.economy_source).toBe('replay_net_worth');
    expect(nwMid.economy_note).toMatch(/net worth/i);
    expect(nwMid.economy_note).toMatch(/not gold earned/i);
    const nwStretch = nwMid.by_hero?.sven.stretch_10_20;
    expect(nwStretch).toEqual({
      ref: 'farm:sven:2',
      clock: '10:00–20:00',
      measure: 'replay_net_worth',
      net_worth_gained: 5100,
    });
    expect(builtNw.dossier.phases.midgame.by_hero?.sven).not.toHaveProperty('gold_gained_10_20');
    expect(nwStretch).not.toHaveProperty('gold_earned');
    expect(builtNw.dossier.phases.midgame.gaps).toContainEqual({
      topic: 'gold_earned_10_20',
      reason: 'replay_net_worth_only_not_gold_earned',
    });
    expect(builtNw.candidateRefSet.has('farm:sven:2')).toBe(true);
    expect(resolveRef(linkHeroNames(nwTrace), 'farm:sven:2', { hero: 'sven', lang: 'en' })).not.toBeNull();

    // 2. Match with per-minute gold_t (gold earned) -> farm:sven:2 enters candidateRefs and passes evidence verification!
    const matchGold = {
      radiant_win: true,
      players: fixtureTrace.heroes.map((h: any) => ({
        hero_id: HEROES_BY_KEY.get(h.key)?.id,
        gold_t: Array.from({ length: mins }, (_, m) => (h.key === 'sven' ? m * 510 : m * 300)),
      })),
    };
    const builtGold = buildTeamPhaseDossier(fixtureTrace, { side: 'loser', lang: 'en', match: matchGold });
    expect('error' in builtGold).toBe(false);
    if ('error' in builtGold) return;

    expect(Buffer.byteLength(JSON.stringify(builtGold.dossier), 'utf8')).toBeLessThanOrEqual(14_500);
    const goldMid = builtGold.dossier.phases.midgame as any;
    expect(goldMid.economy_source).toBe('match_data_gold_earned');
    expect(goldMid.by_hero?.sven.stretch_10_20).toEqual({
      ref: 'farm:sven:2',
      clock: '10:00–20:00',
      measure: 'match_data_gold_earned',
      gold_earned: 5100,
    });
    expect(builtGold.candidateRefSet.has('farm:sven:2')).toBe(true);
    expect(resolveRef(linkHeroNames(fixtureTrace), 'farm:sven:2', { hero: 'sven', lang: 'en', match: matchGold })).not.toBeNull();

    const farmVerdict = validMockVerdictEn();
    farmVerdict.phase_verdicts[1].phase_summary = 'Sven earned 5100 gold from 10:00 to 20:00.';
    farmVerdict.phase_verdicts[1].culprits = [
      {
        hero: 'sven',
        tag: 'Midgame Farm Pace',
        roast: 'Sven earned 5100 gold from 10:00 to 20:00.',
        evidence: [{ refs: ['farm:sven:2'], fact: 'Sven earned 5100 gold from 10:00 to 20:00.' }],
      },
    ];
    const complete = vi.fn(async (_req?: any) => ({
      text: JSON.stringify(farmVerdict),
      usage: { input: 1500, output: 300, source: 'provider_usage' },
    }));
    const audited = await runTeamAudit({
      complete,
      trace: fixtureTrace,
      match: matchGold,
      side: 'loser',
      lang: 'en',
      tone: 'objective',
    });
    expect(audited.status).toBe('ok');
    if (audited.status !== 'ok') return;
    expect(complete).toHaveBeenCalledTimes(1);
    expect(audited.verification).toEqual({ repaired: false, dropped: 0, remaining_problems: 0 });
    expect(audited.audit.phases[1].culprits[0].evidence[0].refs).toEqual(['farm:sven:2']);
    expect(audited.audit.ref_heroes['farm:sven:2']).toBe('sven');
  }, 20_000);

  it('gates late_deaths_with_unused_spells_count on ability source completeness and emits a gap when blanked', () => {
    const baseline = buildTeamPhaseDossier(fixtureTrace, { side: 'loser', lang: 'en' });
    expect('error' in baseline).toBe(false);
    if ('error' in baseline) return;
    expect(baseline.dossier.phases.late_fights.by_hero?.sven.late_deaths_with_unused_spells_count).toBe(3);

    // 1. Blanking only Sven's ability map -> Sven becomes null + hero gap while other heroes keep real counts
    const blankSvenAb = structuredClone(fixtureTrace);
    const svenIdx = blankSvenAb.heroes.findIndex((h: any) => h.key === 'sven');
    expect(svenIdx).toBeGreaterThanOrEqual(0);
    blankSvenAb.abilities[svenIdx] = {};
    const builtBlankSven = buildTeamPhaseDossier(blankSvenAb, { side: 'loser', lang: 'en' });
    expect('error' in builtBlankSven).toBe(false);
    if ('error' in builtBlankSven) return;
    expect(builtBlankSven.dossier.phases.late_fights.by_hero?.sven.late_deaths_with_unused_spells_count).toBeNull();
    expect(builtBlankSven.dossier.phases.late_fights.by_hero?.beastmaster.late_deaths_with_unused_spells_count).toBeGreaterThan(0);
    expect(builtBlankSven.dossier.phases.late_fights.gaps).toContainEqual({
      topic: 'ability_readiness',
      hero: 'sven',
      reason: 'missing_or_incomplete_ability_samples_for_hero',
    });

    // 2. Removing trace.abilities altogether -> null for all heroes + single team-level gap
    const noAbilities = structuredClone(fixtureTrace);
    delete noAbilities.abilities;
    const builtNoAb = buildTeamPhaseDossier(noAbilities, { side: 'loser', lang: 'en' });
    expect('error' in builtNoAb).toBe(false);
    if ('error' in builtNoAb) return;
    expect(builtNoAb.dossier.phases.late_fights.by_hero?.sven.late_deaths_with_unused_spells_count).toBeNull();
    expect(builtNoAb.dossier.phases.late_fights.gaps).toContainEqual({
      topic: 'ability_readiness',
      reason: 'abilities_missing_in_trace',
    });
  }, 20_000);

  it('blockedToneTerms catches morbid/funeral, courtroom, and insulting terms without false-positiving on Dota 2 names', () => {
    // Real offending phrases observed in v1 live audits must be caught
    const offending = [
      '陪葬式五号位',
      '10:00到25:00夜魇把野区当成了送葬路线，帕吉7次倒地全部无人陪葬',
      '游走游成了黄泉路',
      '斯温带着天神下凡进棺材',
      '帕格纳后期四次阵亡全带技能进坟',
      '技能全留着进坟墓',
      '猴子刷野，队友收尸',
      '死亡守卫硬是被捂到尸体都凉了',
      '中路溃堤罪魁',
      '37:21 的自杀式先手',
      '核心关键时刻暴毙',
      '一号位带头猝死送活',
      '挑不出真正罪人',
      '开黑抓战犯审案',
      'Farming through the funeral',
      'The guilty culprit in this courtroom',
      'Play like an idiot',
      'Похороны на миду, главный виновник',
    ];
    for (const s of offending) {
      expect(blockedToneTerms(s).length, `should block: ${s}`).toBeGreaterThan(0);
    }

    // Official Dota 2 hero/ability/item names and playful banter must NEVER false-positive
    const safe = [
      '不朽尸王在 1:20 提前回泉水喝茶，把大招留着过年。',
      '沉默术士阵亡时最后遗言与奥术诅咒仍处于就绪状态，遗言没交出来。',
      '维萨吉的黄泉颤抖和冥界亚龙的剧毒攻击压低了血线。',
      '死亡先知、死亡守卫、死亡一指和死灵法师都在 25:00+ 团战登场。',
      'Dazzle held Shallow Grave and Visage cast Grave Chill while Silent as the Grave stayed ready.',
      'Execute the teamfight plan cleanly instead of taking a one-way fountain express.',
      '野区深度观光之后走位稍微上头，买活按钮也有点烫手。',
    ];
    for (const s of safe) {
      expect(blockedToneTerms(s), `should NOT block: ${s}`).toEqual([]);
    }
  });

  it('triggers repair on morbid/funeral phrasing and falls back cleanly if blocked terms persist', async () => {
    const cleanZh = {
      headline: '夜魇开局有点上头，41:57 决胜团节奏断档。',
      phase_verdicts: [
        {
          phase: 'laning',
          phase_summary: '不朽尸王 1:20 下路提前回泉水喝茶。',
          team_shared: false,
          culprits: [
            {
              hero: 'undying',
              tag: '单程泉水直通车',
              roast: '不朽尸王在 1:20 下路先回泉水打卡。',
              evidence: [{ refs: ['death:undying:1'], fact: '1:20 下路阵亡。' }],
            },
          ],
          redeemed: [{ hero: 'dark_willow', note: '邪影芳灵对线期稳住了节奏。' }],
        },
        { phase: 'midgame', phase_summary: '兽王 11:03 中期阵亡。', team_shared: true, culprits: [], redeemed: [] },
        { phase: 'late_fights', phase_summary: '41:57 决胜团失利。', team_shared: true, culprits: [], redeemed: [] },
      ],
      reversal_arcs: [
        {
          hero: 'sven',
          from_phase: 'laning',
          to_phase: 'late_fights',
          arc_label: '前期稳健 → 后期上头',
          summary: '斯温 39:41 单独被抓，影响了 41:57 决胜团。',
        },
      ],
      blind_spots: [],
    };

    const morbidFirst = structuredClone(cleanZh);
    morbidFirst.phase_verdicts[0].culprits[0].tag = '陪葬式五号位';
    morbidFirst.phase_verdicts[0].culprits[0].roast = '不朽尸王在 1:20 走了送葬路线，无人陪葬。';

    // 1. Repair succeeds on turn 2 with explicit tone-rewrite instruction
    const completeRepaired = vi
      .fn()
      .mockResolvedValueOnce({ text: JSON.stringify(morbidFirst), usage: { input: 1500, output: 300, source: 'provider_usage' } })
      .mockResolvedValueOnce({ text: JSON.stringify(cleanZh), usage: { input: 1800, output: 320, source: 'provider_usage' } });

    const okRes = await runTeamAudit({
      complete: completeRepaired,
      trace: fixtureTrace,
      side: 'loser',
      lang: 'zh',
      tone: 'spicy',
    });
    expect(okRes.status).toBe('ok');
    if (okRes.status !== 'ok') return;
    expect(completeRepaired).toHaveBeenCalledTimes(2);
    expect(okRes.verification.repaired).toBe(true);
    expect(okRes.verification.dropped).toBe(0);
    const repairMsg = String(completeRepaired.mock.calls[1]?.[0]?.messages?.at(-1)?.content ?? '');
    expect(repairMsg).toContain('tone:');
    expect(repairMsg).toMatch(/lighthearted, friendly Dota 2 gameplay banter/i);
    expect(okRes.audit.phases[0].culprits[0].tag).toBe('单程泉水直通车');

    // 2. Persistent morbid terms across headline/tag/roast/evidence/arc_label are deterministically sanitized
    const persistentMorbid = structuredClone(cleanZh);
    persistentMorbid.headline = '夜魇把这局跑成了集体送葬。';
    persistentMorbid.phase_verdicts[0].culprits[0].tag = '陪葬式五号位';
    persistentMorbid.phase_verdicts[0].culprits[0].roast = '不朽尸王在 1:20 下路阵亡。这一波完全是送葬路线无人陪葬。';
    persistentMorbid.phase_verdicts[0].culprits[0].evidence = [
      { refs: ['death:undying:1'], fact: '1:20 带着技能进棺材。' },
      { refs: ['death:undying:1'], fact: '1:20 下路阵亡。' },
    ];
    persistentMorbid.reversal_arcs[0].arc_label = '从线霸到送葬';

    const completePersistent = vi.fn(async () => ({
      text: JSON.stringify(persistentMorbid),
      usage: { input: 1400, output: 280, source: 'provider_usage' },
    }));
    const safeRes = await runTeamAudit({
      complete: completePersistent,
      trace: fixtureTrace,
      side: 'loser',
      lang: 'zh',
      tone: 'spicy',
    });
    expect(safeRes.status).toBe('ok');
    if (safeRes.status !== 'ok') return;
    expect(completePersistent).toHaveBeenCalledTimes(2);
    expect(safeRes.verification.repaired).toBe(true);
    expect(safeRes.verification.dropped).toBeGreaterThanOrEqual(3);
    expect(safeRes.audit.headline).toBe('夜魇三阶段开黑复盘');
    expect(safeRes.audit.phases[0].culprits[0].tag).toBe('本段焦点');
    expect(safeRes.audit.phases[0].culprits[0].roast).toContain('1:20');
    expect(safeRes.audit.phases[0].culprits[0].evidence).toHaveLength(1);
    expect(safeRes.audit.reversal_arcs[0].arc_label).toBe('斯温');
    const allProse = [
      safeRes.audit.headline,
      ...safeRes.audit.phases.flatMap((p: any) => [
        p.phase_summary,
        ...p.culprits.flatMap((c: any) => [c.tag, c.roast, ...c.evidence.map((e: any) => e.fact)]),
        ...p.redeemed.map((r: any) => r.note),
      ]),
      ...safeRes.audit.reversal_arcs.flatMap((a: any) => [a.arc_label, a.summary]),
      ...safeRes.audit.blind_spots,
    ].join('\n');
    expect(blockedToneTerms(allProse)).toEqual([]);
  }, 20_000);
});

describe('service caching, single-flight dedup, HTTP contract, router & analytics', () => {
  it('caches completed team audits and coalesces concurrent requests into 1 LLM call', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const complete = vi.fn(async () => {
      await gate;
      return { text: JSON.stringify(validMockVerdictEn()), usage: { input: 2000, output: 400, source: 'provider_usage' } };
    });
    const docs = createMemoryDocs();
    const admit = vi.fn(() => null);
    const service = createAgentService({
      traces: { get: async () => fixtureTrace },
      complete,
      model: 'deepseek-chat',
      docs,
    });

    // Cold status is 'none'
    expect(await service.teamAuditStatus(MATCH_ID, { side: 'loser', lang: 'en', tone: 'spicy' })).toMatchObject({
      status: 'none',
      side: 'dire',
      won: false,
    });

    // Two concurrent starts coalesce into ONE LLM call and ONE admit call!
    const p1 = service.teamAuditStart(MATCH_ID, { side: 'loser', lang: 'en', tone: 'spicy', admit });
    const p2 = service.teamAuditStart(MATCH_ID, { side: 'dire', lang: 'en', tone: 'spicy', admit });

    // Yield to allow both calls to enter teamAuditStart before releasing LLM
    await new Promise((r) => setTimeout(r, 25));
    expect(await service.teamAuditStatus(MATCH_ID, { side: 'dire', lang: 'en', tone: 'spicy' })).toMatchObject({
      status: 'running',
      side: 'dire',
    });

    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe('ready');
    expect(r2.status).toBe('ready');
    expect(r1.cached).toBe(false);
    expect(r2.cached).toBe(true);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(admit).toHaveBeenCalledTimes(1);

    // Cache key matches expected format
    expect(docs.map.has(`team-audit.${MATCH_ID}.dire.en.spicy.v${TEAM_AUDIT_PROMPT_VERSION}.json`)).toBe(true);

    // Subsequent status & start hit disk cache with ZERO additional LLM or admit calls
    const statusAfter = await service.teamAuditStatus(MATCH_ID, { side: 'loser', lang: 'en', tone: 'spicy' });
    expect(statusAfter).toMatchObject({ status: 'ready', cached: true });

    const r3 = await service.teamAuditStart(MATCH_ID, { side: 'loser', lang: 'en', tone: 'spicy', admit });
    expect(r3).toMatchObject({ status: 'ready', cached: true });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(admit).toHaveBeenCalledTimes(1);
  }, 20_000);

  it('respects balanceMonitor pause before admitting or calling the model', async () => {
    const monitor = createBalanceMonitor({
      models: [{ id: 'deepseek-flash', provider: 'deepseek', apiKey: 'sk-test' }],
      readBalanceFn: async () => ({ known: true as const, available: false, total: 0, currency: 'CNY' }),
    });
    await monitor.check();

    const complete = vi.fn();
    const admit = vi.fn(() => null);
    const service = createAgentService({
      traces: { get: async () => fixtureTrace },
      models: { 'deepseek-flash': { name: 'deepseek-flash', complete } },
      defaultModel: 'deepseek-flash',
      balanceMonitor: monitor,
    });

    const res = await service.teamAuditStart(MATCH_ID, { side: 'loser', lang: 'en', tone: 'spicy', admit });
    expect(res).toEqual({ status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 300 });
    expect(admit).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('serves GET/POST /api/agent/:matchId/team-audit via Express router with guard and cache-skips-rate-limit', async () => {
    const complete = vi.fn(async (_req?: any) => ({
      text: JSON.stringify(validMockVerdictEn()),
      usage: { input: 2000, output: 400, source: 'provider_usage' },
    }));
    const docs = createMemoryDocs();
    const service = createAgentService({
      traces: { get: async () => fixtureTrace },
      complete,
      model: 'deepseek-chat',
      docs,
    });

    // Limit chatLimiter to 1 per minute so a 2nd uncached POST would 429 — proving cache hits NEVER burn quota!
    const chatLimiter = createSlots({ limit: 1, windowMs: 60_000 });
    let allowOrigin = true;
    const router = createAgentRouter({
      service,
      resolveClientIp: () => '127.0.0.1',
      guard: () => (allowOrigin ? { ok: true } : { ok: false, status: 403, error: 'Forbidden origin' }),
      chatLimiter,
    });

    const app = express();
    app.use(express.json());
    app.use(router);
    const server = await new Promise<any>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // 1. Invalid side -> 400
      const badQ = await fetch(`${base}/api/agent/${MATCH_ID}/team-audit?side=bogus`);
      expect(badQ.status).toBe(400);

      // 2. GET cold -> 200 status: none
      const cold = await fetch(`${base}/api/agent/${MATCH_ID}/team-audit?side=loser&lang=en&tone=spicy`);
      expect(cold.status).toBe(200);
      expect(await cold.json()).toMatchObject({ status: 'none', side: 'dire' });

      // 3. Guard blocks cross-origin POST -> 403
      allowOrigin = false;
      const blocked = await fetch(`${base}/api/agent/${MATCH_ID}/team-audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'loser', lang: 'en', tone: 'spicy' }),
      });
      expect(blocked.status).toBe(403);
      allowOrigin = true;

      // 4. First POST runs model (consumes the 1 available slot) -> 200 ready, cached: false
      const first = await fetch(`${base}/api/agent/${MATCH_ID}/team-audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'loser', lang: 'en', tone: 'spicy' }),
      });
      expect(first.status).toBe(200);
      const firstBody = await first.json();
      expect(firstBody).toMatchObject({ status: 'ready', cached: false });
      expect(complete).toHaveBeenCalledTimes(1);

      // 5. Second POST for SAME key hits cache and SUCCEEDS (200) even though chatLimiter slot is exhausted!
      const second = await fetch(`${base}/api/agent/${MATCH_ID}/team-audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'dire', lang: 'en', tone: 'spicy' }),
      });
      expect(second.status).toBe(200);
      expect(await second.json()).toMatchObject({ status: 'ready', cached: true });
      expect(complete).toHaveBeenCalledTimes(1);

      // 6. POST for a DIFFERENT uncached tone hits the exhausted limiter -> 429
      const limitedRes = await fetch(`${base}/api/agent/${MATCH_ID}/team-audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'dire', lang: 'en', tone: 'objective' }),
      });
      expect(limitedRes.status).toBe(429);

      // 7. httpContract handler directly validates matchId
      const handlers = createAgentHandlers({ service });
      const badStatusRes: any = await handlers.teamAuditStatus('not-a-match');
      const badStartRes: any = await handlers.teamAuditStart('not-a-match', {});
      expect(badStatusRes.status).toBe(400);
      expect(badStartRes.status).toBe(400);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 20_000);

  it('allowlists team_audit_* analytics events with scalar props only and strips PII', () => {
    const reqEv = validateAnalyticsEvent({
      event: 'team_audit_requested',
      props: { matchId: MATCH_ID, lang: 'zh', side: 'loser', tone: 'spicy', freeText: 'secret name' },
    });
    expect(reqEv.ok).toBe(true);
    if (reqEv.ok) expect(reqEv.props).toEqual({ matchId: MATCH_ID, lang: 'zh', side: 'loser', tone: 'spicy' });

    const readyEv = validateAnalyticsEvent({
      event: 'team_audit_ready',
      props: { matchId: MATCH_ID, lang: 'en', side: 'dire', tone: 'objective', cached: true },
    });
    expect(readyEv.ok).toBe(true);
    if (readyEv.ok) expect(readyEv.props).toEqual({ matchId: MATCH_ID, lang: 'en', side: 'dire', tone: 'objective', cached: true });

    const sharedEv = validateAnalyticsEvent({
      event: 'team_audit_shared',
      props: { matchId: MATCH_ID, lang: 'ru', side: 'radiant', tone: 'spicy', method: 'copy', email: 'a@b.com' },
    });
    expect(sharedEv.ok).toBe(true);
    if (sharedEv.ok) expect(sharedEv.props).toEqual({ matchId: MATCH_ID, lang: 'ru', side: 'radiant', tone: 'spicy', method: 'copy' });
  });

  it('shares a single modelDown circuit breaker between deep-review and team-audit paths', async () => {
    const creditErr = Object.assign(new Error('Insufficient Balance'), { status: 402 });
    const clock = { t: 10_000 };

    // 1. A 402 in teamAuditStart immediately trips reviewRunner.start (no admit or extra LLM call).
    const complete1 = vi.fn(async () => { throw creditErr; });
    const admit1 = vi.fn(() => null);
    const svc1: any = createAgentService({
      traces: { get: async () => fixtureTrace },
      models: { 'deepseek-flash': { name: 'deepseek-flash', complete: complete1 } },
      defaultModel: 'deepseek-flash',
      now: () => clock.t,
    });
    expect(await svc1.teamAuditStart(MATCH_ID, { side: 'loser', lang: 'en', tone: 'spicy' })).toEqual({ status: 'failed', reason: 'model_out_of_credit' });
    expect(complete1).toHaveBeenCalledTimes(1);
    expect(await svc1.start(MATCH_ID, 'beastmaster', 'en', { admit: admit1 })).toEqual({ status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 300 });
    expect(admit1).not.toHaveBeenCalled();
    expect(complete1).toHaveBeenCalledTimes(1);

    // 2. A 401 in reviewRunner.start immediately trips teamAuditStart (no admit or extra LLM call).
    const keyErr = Object.assign(new Error('Invalid API Key'), { status: 401 });
    const complete2 = vi.fn(async () => { throw keyErr; });
    const admit2 = vi.fn(() => null);
    const svc2: any = createAgentService({
      traces: { get: async () => fixtureTrace },
      models: { 'deepseek-flash': { name: 'deepseek-flash', complete: complete2 } },
      defaultModel: 'deepseek-flash',
      now: () => clock.t,
    });
    expect(await svc2.run({ kind: 'review', matchId: MATCH_ID, hero: 'beastmaster', lang: 'en' })).toEqual({ status: 'failed', reason: 'model_refused_the_key' });
    expect(complete2).toHaveBeenCalledTimes(1);
    expect(await svc2.teamAuditStart(MATCH_ID, { side: 'loser', lang: 'en', tone: 'spicy', admit: admit2 })).toEqual({ status: 'unavailable', reason: 'model_refused_the_key', retry_in_sec: 300 });
    expect(admit2).not.toHaveBeenCalled();
    expect(complete2).toHaveBeenCalledTimes(1);
  });

  it('prunes dossier.phases.late_fights.objectives.sieges in 3rd-tier size enforcement for ultra-dense matches', () => {
    // Fixture trace already has 4 high-ground sieges (13,268 B). Extending it with late buybacks,
    // diebacks, and Roshan kills pushes it past MAX_DOSSIER_BYTES even after tier-2 pruning so
    // tier-3 pruning MUST run and trim `phases.late_fights.objectives.sieges` from 4 down to 2.
    const dense: any = structuredClone(fixtureTrace);
    const oldEnd = dense.t0 + dense.n;
    const extraSec = 3900 - oldEnd;
    dense.n += extraSec;
    for (const col of dense.states) {
      for (const [k, arr] of Object.entries(col)) {
        if (!Array.isArray(arr)) continue;
        const fill = k === 'alive' ? 1 : (arr[arr.length - 1] ?? 0);
        for (let s = 0; s < extraSec; s += 1) arr.push(fill);
      }
    }
    const direHeroes = dense.heroes.filter((h: any) => h.team === 3);
    const radHeroes = dense.heroes.filter((h: any) => h.team === 2);
    const direNpcs = direHeroes.map((h: any) => dense.names.indexOf(h.npc));
    const radNpcs = radHeroes.map((h: any) => dense.names.indexOf(h.npc));
    dense.buybacks = dense.buybacks ?? [];
    dense.roshan_kills = dense.roshan_kills ?? [];
    for (let i = 0; i < direHeroes.length; i += 1) {
      for (let k = 0; k < 3; k += 1) {
        const t = oldEnd + 50 + k * 300 + i * 20;
        dense.deaths.push([t, direNpcs[i], radNpcs[i], 900]);
        dense.buybacks.push([t + 5, direHeroes[i].player_index]);
        dense.deaths.push([t + 25, direNpcs[i], radNpcs[i], 900]);
      }
    }
    for (let r = 0; r < 3; r += 1) {
      dense.roshan_kills.push([oldEnd + 100 + r * 400, radNpcs[0], 2]);
    }
    const built = buildTeamPhaseDossier(linkHeroNames(dense), { side: 'dire' }) as any;
    expect('error' in built).toBe(false);
    expect(built.dossier.phases.late_fights.objectives.sieges).toHaveLength(2);
    expect(built.dossier.phases.late_fights).not.toHaveProperty('sieges');
    expect(Buffer.byteLength(JSON.stringify(built.dossier), 'utf8')).toBeLessThanOrEqual(14_000);
  });

  it('normalizes match-scoped Chinese hero phonetic misnames (e.g. 米兰娜 → 米拉娜) while preserving natural shorthands and non-match names', async () => {
    const zhMisnamed = {
      headline: '米兰娜配合白虎游走施压，场外鲁比克不受影响。',
      phase_verdicts: [
        {
          phase: 'laning',
          phase_summary: '不朽尸王在 1:20 被米兰娜与剧毒术士压制。',
          team_shared: false,
          culprits: [
            {
              hero: 'undying',
              tag: '对线掉节奏',
              roast: '不朽尸王在 1:20 阵亡，米拉纳先手给足压力。',
              evidence: [
                { refs: ['death:undying:1'], fact: '1:20 阵亡，米兰娜带起节奏。' },
              ],
            },
          ],
          redeemed: [{ hero: 'dark_willow', note: '邪影芳灵对位米兰娜与白虎很稳。' }],
        },
        { phase: 'midgame', phase_summary: '兽王在 11:03 阵亡。', team_shared: false, culprits: [], redeemed: [] },
        { phase: 'late_fights', phase_summary: '夜魇在 41:57 团灭。', team_shared: true, culprits: [], redeemed: [] },
      ],
      reversal_arcs: [],
      blind_spots: [],
    };
    const complete = vi.fn(async () => ({
      text: JSON.stringify(zhMisnamed),
      usage: { input: 900, output: 180, source: 'provider_usage' },
    }));
    const out = await runTeamAudit({ complete, trace: fixtureTrace, side: 'loser', lang: 'zh', tone: 'objective' });
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    // Mirana is in fixtureTrace -> 米兰娜/米拉纳 normalized to 米拉娜; 白虎 (natural shorthand) & 鲁比克 (not in match) preserved.
    expect(out.audit.headline).toBe('米拉娜配合白虎游走施压，场外鲁比克不受影响。');
    expect(out.audit.phases[0].phase_summary).toContain('米拉娜');
    expect(out.audit.phases[0].phase_summary).not.toContain('米兰娜');
    expect(out.audit.phases[0].culprits[0].roast).toContain('米拉娜先手给足压力');
    expect(out.audit.phases[0].culprits[0].evidence[0].fact).toContain('米拉娜');
    expect(out.audit.phases[0].redeemed[0].note).toBe('邪影芳灵对位米拉娜与白虎很稳。');
  }, 20_000);

  it('#711: validates optional redeemed[].could_improve (keeps verified refs in ref_heroes; drops only invalid could_improve while preserving redeemed)', async () => {
    const validResp = {
      headline: 'Dire dropped late fights after 41:57.',
      phase_verdicts: [
        {
          phase: 'laning',
          phase_summary: 'Undying fell at 1:20 in lane.',
          team_shared: false,
          culprits: [
            {
              hero: 'undying',
              tag: 'Early Slip',
              roast: 'Undying died at 1:20.',
              evidence: [{ refs: ['death:undying:1'], fact: 'Died at 1:20.' }],
            },
          ],
          redeemed: [
            {
              hero: 'dark_willow',
              note: 'Dark Willow stayed steady in lane.',
              could_improve: {
                refs: ['death:undying:1'],
                fact: 'Undying fell at 1:20 in lane.',
              },
            },
          ],
        },
        { phase: 'midgame', phase_summary: 'Beastmaster fell at 11:03.', team_shared: true, culprits: [], redeemed: [] },
        { phase: 'late_fights', phase_summary: 'Dire wiped at 41:57.', team_shared: true, culprits: [], redeemed: [] },
      ],
      reversal_arcs: [],
      blind_spots: [],
    };
    const okComplete = vi.fn(async () => ({
      text: JSON.stringify(validResp),
      usage: { input: 500, output: 120, source: 'provider_usage' },
    }));
    const okOut = await runTeamAudit({ complete: okComplete, trace: fixtureTrace, side: 'loser', lang: 'en', tone: 'objective' });
    expect(okOut.status).toBe('ok');
    if (okOut.status !== 'ok') return;
    expect(okOut.verification.repaired).toBe(false);
    expect(okOut.verification.dropped).toBe(0);
    expect(okOut.audit.phases[0].redeemed[0].could_improve).toMatchObject({
      refs: ['death:undying:1'],
      clock: '1:20',
      fact: 'Undying fell at 1:20 in lane.',
    });
    expect(okOut.audit.ref_heroes['death:undying:1']).toBe('undying');

    // Invalid could_improve (hallucinated ref / vision claim) triggers repair and, if still invalid, drops ONLY could_improve while keeping redeemed.
    const badResp = structuredClone(validResp);
    badResp.phase_verdicts[0].redeemed[0].could_improve = {
      refs: ['death:dark_willow:999'],
      fact: 'Dark Willow walked into fog with no vision at 99:59.',
    };
    const badComplete = vi.fn(async () => ({
      text: JSON.stringify(badResp),
      usage: { input: 500, output: 120, source: 'provider_usage' },
    }));
    const badOut = await runTeamAudit({ complete: badComplete, trace: fixtureTrace, side: 'loser', lang: 'en', tone: 'objective' });
    expect(badOut.status).toBe('ok');
    if (badOut.status !== 'ok') return;
    expect(badOut.verification.repaired).toBe(true);
    expect(badOut.verification.dropped).toBeGreaterThanOrEqual(1);
    expect(badOut.audit.phases[0].redeemed).toHaveLength(1);
    expect(badOut.audit.phases[0].redeemed[0].hero).toBe('dark_willow');
    expect(badOut.audit.phases[0].redeemed[0].could_improve).toBeUndefined();
  }, 20_000);
});
