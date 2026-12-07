import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  classifyMatchType,
  CUSTOM_GAME_MODES,
  CUSTOM_LOBBY_TYPES,
  PVE_GAME_MODES,
  PVE_LOBBY_TYPES,
  RANKED_LOBBY_TYPES,
  STANDARD_PVP_GAME_MODES,
  TURBO_GAME_MODE,
  UNRANKED_LOBBY_TYPES,
} from '../../lib/agent/matchType.js';
import { mapStratzMatch } from '../../lib/upstream/stratz.js';
import { buildScoreboard } from '../../lib/agent/scoreboard.js';
import { synthesizeMatchFromScoreboard } from '../../packages/dsh/src/service.js';
import { shapeRecent } from '../../lib/agent/recent.js';
import { classifyTrendMatchMode } from '../../lib/agent/playerTrends.js';
import { createAgentService, createFileTraceStore } from '../../lib/agent/service.js';
import { chatPreconditionError, createAgentHandlers } from '../../lib/agent/httpContract.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { checkupForHero } from '../../lib/agent/benchmarks.js';
import { keyMoments } from '../../lib/agent/keyMoments.js';
import { buildMatchBrief } from '../../lib/agent/matchBrief.js';
import { buildCheck } from '../../lib/agent/situation/buildCheck.js';
import { computeRankedStreak, effectiveMatchType } from '../coach/matchModeUi';

const express = createRequire(import.meta.url)('express');

describe('lib/agent/matchType — canonical Valve/OpenDota match-type taxonomy', () => {
  it('classifies every Valve lobby_type (0..15) and game_mode (1..25) accurately', () => {
    // Ranked lobbies with standard PvP modes
    for (const lobby_type of RANKED_LOBBY_TYPES) {
      const r = classifyMatchType({ lobby_type, game_mode: 22 });
      expect(r.match_type).toBe('ranked');
      expect(r.is_ranked).toBe(true);
      expect(r.is_turbo).toBe(false);
      expect(r.is_pve).toBe(false);
      expect(r.is_standard_pvp).toBe(true);
      expect(r.review_supported).toBe(true);
      expect(r.standard_benchmarks_apply).toBe(true);
    }

    // Unranked standard PvP lobbies
    for (const lobby_type of UNRANKED_LOBBY_TYPES) {
      const r = classifyMatchType({ lobby_type, game_mode: 22 });
      expect(r.match_type).toBe('unranked');
      expect(r.is_ranked).toBe(false);
      expect(r.is_turbo).toBe(false);
      expect(r.is_pve).toBe(false);
      expect(r.is_standard_pvp).toBe(true);
      expect(r.review_supported).toBe(true);
      expect(r.standard_benchmarks_apply).toBe(true);
    }

    // Turbo (game_mode=23) — allowed for review, ranked baselines disabled, NOT standard PvP
    const turbo = classifyMatchType({ lobby_type: 0, game_mode: TURBO_GAME_MODE });
    expect(turbo.match_type).toBe('turbo');
    expect(turbo.is_turbo).toBe(true);
    expect(turbo.is_ranked).toBe(false);
    expect(turbo.is_pve).toBe(false);
    expect(turbo.is_standard_pvp).toBe(false);
    expect(turbo.review_supported).toBe(true);
    expect(turbo.standard_benchmarks_apply).toBe(false);

    // Every PVE lobby (3 tutorial, 4 coop_bots, 10 local_bots, 12 event, 14 new_player) is blocked
    for (const lobby_type of PVE_LOBBY_TYPES) {
      const r = classifyMatchType({ lobby_type, game_mode: 22 });
      expect(r.match_type).toBe('pve');
      expect(r.is_pve).toBe(true);
      expect(r.is_standard_pvp).toBe(false);
      expect(r.review_supported).toBe(false);
      expect(r.unsupported_reason).toBe('pve_not_supported');
      expect(r.standard_benchmarks_apply).toBe(false);
      expect(r.label?.zh).toBeTruthy();
      expect(r.label?.en).toBeTruthy();
      expect(r.label?.ru).toBeTruthy();
      expect(r.label?.es).toBeTruthy();
    }

    // Every PVE game_mode (6 intro, 7 diretide, 9 greeviling, 10 tutorial, 19 event) is blocked
    for (const game_mode of PVE_GAME_MODES) {
      const r = classifyMatchType({ lobby_type: 0, game_mode });
      expect(r.match_type).toBe('pve');
      expect(r.is_pve).toBe(true);
      expect(r.review_supported).toBe(false);
      expect(r.unsupported_reason).toBe('pve_not_supported');
      expect(r.standard_benchmarks_apply).toBe(false);
    }

    // PVE takes precedence over Turbo if an event lobby runs game_mode=23
    const eventTurbo = classifyMatchType({ lobby_type: 12, game_mode: 23 });
    expect(eventTurbo.match_type).toBe('pve');
    expect(eventTurbo.review_supported).toBe(false);

    // Every Custom / Fun lobby & game mode (Ability Draft=18, ARDM=20, 1v1=21, Practice=1, etc.)
    for (const game_mode of CUSTOM_GAME_MODES) {
      const r = classifyMatchType({ lobby_type: 0, game_mode });
      expect(r.match_type).toBe('custom');
      expect(r.is_pve).toBe(false);
      expect(r.is_standard_pvp).toBe(false);
      expect(r.review_supported).toBe(true);
      expect(r.standard_benchmarks_apply).toBe(false);
    }
    for (const lobby_type of CUSTOM_LOBBY_TYPES) {
      const r = classifyMatchType({ lobby_type, game_mode: 22 });
      expect(r.match_type).toBe('custom');
      expect(r.review_supported).toBe(true);
      expect(r.standard_benchmarks_apply).toBe(false);
    }

    // Every standard PvP game_mode with ranked lobby classifies as ranked
    for (const game_mode of STANDARD_PVP_GAME_MODES) {
      expect(classifyMatchType({ lobby_type: 7, game_mode }).match_type).toBe('ranked');
    }
  });

  it('detects bot-filled standard lobbies (human_players < 10) as PVE', () => {
    const botFilled = classifyMatchType({ lobby_type: 0, game_mode: 22, human_players: 5 });
    expect(botFilled.match_type).toBe('pve');
    expect(botFilled.subtype).toBe('coop_bots');
    expect(botFilled.is_pve).toBe(true);
    expect(botFilled.review_supported).toBe(false);

    const practiceBots = classifyMatchType({ lobby_type: 1, game_mode: 22, human_players: 2 });
    expect(practiceBots.match_type).toBe('pve');
    expect(practiceBots.subtype).toBe('practice_bots');
    expect(practiceBots.review_supported).toBe(false);

    // 1v1 Mid has human_players=2 — must stay custom, NOT pve
    const mid1v1 = classifyMatchType({ lobby_type: 8, game_mode: 21, human_players: 2 });
    expect(mid1v1.match_type).toBe('custom');
    expect(mid1v1.review_supported).toBe(true);
  });

  it('honors Unknown != false when lobby_type and/or game_mode are missing', () => {
    const empty = classifyMatchType({});
    expect(empty.match_type).toBe('unknown');
    expect(empty.is_ranked).toBeNull();
    expect(empty.is_turbo).toBeNull();
    expect(empty.is_pve).toBeNull();
    expect(empty.is_standard_pvp).toBeNull();
    expect(empty.standard_benchmarks_apply).toBeNull();
    expect(empty.review_supported).toBe(true);

    // Standard PvP game_mode without lobby_type: is_ranked stays null, never fabricated as false
    const noLobby = classifyMatchType({ game_mode: 22 });
    expect(noLobby.match_type).toBe('unknown');
    expect(noLobby.is_ranked).toBeNull();
    expect(noLobby.is_turbo).toBe(false);
    expect(noLobby.is_pve).toBe(false);
    expect(noLobby.is_standard_pvp).toBe(true);
    expect(noLobby.review_supported).toBe(true);

    // Normal lobby (lobby_type=0) WITHOUT game_mode (e.g. Steam Web API fallback): could be Turbo/Ability Draft/Event
    const normalNoMode = classifyMatchType({ lobby_type: 0 });
    expect(normalNoMode.match_type).toBe('unknown');
    expect(normalNoMode.is_ranked).toBe(false);
    expect(normalNoMode.is_turbo).toBeNull();
    expect(normalNoMode.is_pve).toBeNull();
    expect(normalNoMode.is_standard_pvp).toBeNull();
    expect(normalNoMode.standard_benchmarks_apply).toBeNull();
    expect(normalNoMode.review_supported).toBe(true);
    expect(classifyTrendMatchMode({ lobby_type: 0 })).toEqual({ excluded: false, reason: null, unknown: true });
    expect(effectiveMatchType({ lobby_type: 0, ranked: false })).toBe('unknown');
    expect(effectiveMatchType({ lobby_type: 0, game_mode: 22, ranked: false })).toBe('unranked');
  });

  it('stops pure-Ranked streak at any unknown Ranked result (won: null) instead of fabricating a consecutive run', () => {
    const mk = (id: number, won: boolean | null, ranked = true, match_type: any = ranked ? 'ranked' : 'turbo') => ({
      match_id: id,
      start_time: 1796000000 - id * 1000,
      duration: 2000,
      hero: { id: 2, en: 'Axe', zh: '斧王', icon: null },
      slot: 0,
      radiant: true,
      won,
      kda: null,
      mode: null,
      ranked,
      match_type,
    });
    // [true, null, true] -> stops at null (count = 1 -> returns null, NOT 2 wins!)
    expect(computeRankedStreak([mk(1, true), mk(2, null), mk(3, true)])).toBeNull();
    // [null, false, false] -> latest Ranked game outcome unknown -> stops immediately (returns null!)
    expect(computeRankedStreak([mk(1, null), mk(2, false), mk(3, false)])).toBeNull();
    // [true, true, null, true] -> 2 confirmed wins before the unknown boundary
    expect(computeRankedStreak([mk(1, true), mk(2, true), mk(3, null), mk(4, true)])).toEqual({ kind: 'win', count: 2 });
    // Intervening Turbo win does not break a known 3-game Ranked losing streak
    expect(computeRankedStreak([mk(1, true, false, 'turbo'), mk(2, false), mk(3, false), mk(4, false)])).toEqual({ kind: 'loss', count: 3 });
  });

  it('maps STRATZ lobby & gameMode enums to official OpenDota codes', () => {
    const baseStratz = {
      id: 9100904020,
      durationSeconds: 1800,
      didRadiantWin: true,
      players: Array.from({ length: 10 }, (_, i) => ({
        heroId: i + 1,
        isRadiant: i < 5,
        playerSlot: i < 5 ? i : 128 + (i - 5),
        kills: 5,
        deaths: 2,
        assists: 10,
      })),
    };
    expect(mapStratzMatch({ ...baseStratz, lobbyType: 'COOP_VS_BOTS', gameMode: 'ALL_PICK_RANKED' }).lobby_type).toBe(4);
    expect(mapStratzMatch({ ...baseStratz, lobbyType: 'CO_OP_VS_BOTS', gameMode: 'ALL_PICK_RANKED' }).lobby_type).toBe(4);
    expect(mapStratzMatch({ ...baseStratz, lobbyType: 'EVENT', gameMode: 'EVENT' })).toMatchObject({ lobby_type: 12, game_mode: 19 });
    expect(mapStratzMatch({ ...baseStratz, lobbyType: 'LOCAL_BOTS', gameMode: 'ALL_PICK' }).lobby_type).toBe(10);
    expect(mapStratzMatch({ ...baseStratz, lobbyType: 'NEW_PLAYER', gameMode: 'ALL_PICK' }).lobby_type).toBe(14);
    expect(mapStratzMatch({ ...baseStratz, lobbyType: 'UNRANKED', gameMode: 'ABILITY_DRAFT' })).toMatchObject({ lobby_type: 0, game_mode: 18 });
    expect(mapStratzMatch({ ...baseStratz, lobbyType: 'UNRANKED', gameMode: 'TURBO' })).toMatchObject({ lobby_type: 0, game_mode: 23 });
  });

  it('propagates match_type fields in buildScoreboard and shapeRecent without fabricating null telemetry', () => {
    const pveMatch = {
      match_id: 9200000001,
      duration: 1500,
      radiant_win: true,
      lobby_type: 4,
      game_mode: 22,
      human_players: 5,
      players: Array.from({ length: 10 }, (_, i) => ({
        player_slot: i < 5 ? i : 128 + (i - 5),
        hero_id: i + 1,
        kills: 5,
        deaths: 2,
        assists: 8,
        last_hits: 100,
        denies: 5,
        gold_per_min: 450,
        xp_per_min: 500,
        net_worth: 12000,
        hero_damage: 15000,
        tower_damage: 2000,
      })),
    };
    const board = buildScoreboard(pveMatch);
    expect(board.match.match_type).toBe('pve');
    expect(board.match.match_type_subtype).toBe('coop_bots');
    expect(board.match.is_pve).toBe(true);
    expect(board.match.review_supported).toBe(false);
    expect(board.match.standard_benchmarks_apply).toBe(false);

    // Unknown != false: scoreboard preserves is_pve: null when mode/lobby metadata is absent or normal-without-mode
    const bareMatch = { ...pveMatch, lobby_type: undefined, game_mode: undefined, human_players: undefined };
    const bareBoard = buildScoreboard(bareMatch);
    expect(bareBoard.match.match_type).toBe('unknown');
    expect(bareBoard.match.is_pve).toBeNull();
    expect(bareBoard.match.standard_benchmarks_apply).toBeNull();
    expect(bareBoard.match.review_supported).toBe(true);

    const normalNoModeBoard = buildScoreboard({ ...bareMatch, lobby_type: 0 });
    expect(normalNoModeBoard.match.match_type).toBe('unknown');
    expect(normalNoModeBoard.match.is_pve).toBeNull();
    expect(normalNoModeBoard.match.standard_benchmarks_apply).toBeNull();

    const shaped = shapeRecent(86745912, [
      {
        match_id: 9200000001,
        player_slot: 0,
        radiant_win: true,
        hero_id: 2,
        kills: 10,
        deaths: 1,
        assists: 12,
        duration: 1500,
        start_time: 1796000000,
        lobby_type: 4,
        game_mode: 22,
        gold_per_min: 600,
        xp_per_min: 700,
        last_hits: 120,
        hero_damage: 20000,
        tower_damage: 3000,
        party_size: 2,
      },
      {
        match_id: 9200000002,
        player_slot: 128,
        radiant_win: true,
        hero_id: 38,
        kills: 4,
        deaths: 8,
        assists: 9,
        duration: 2400,
        start_time: 1795000000,
        lobby_type: 7,
        game_mode: 22,
      },
    ]);
    expect(shaped.matches[0]).toMatchObject({
      match_type: 'pve',
      match_type_subtype: 'coop_bots',
      is_pve: true,
      is_standard_pvp: false,
      review_supported: false,
      gpm: 600,
      xpm: 700,
      last_hits: 120,
      hero_damage: 20000,
      tower_damage: 3000,
      party_size: 2,
    });
    expect(shaped.matches[1]).toMatchObject({
      match_type: 'ranked',
      is_pve: false,
      is_standard_pvp: true,
      review_supported: true,
    });
    expect(shaped.matches[1].gpm).toBeUndefined();
    expect(shaped.matches[1].party_size).toBeUndefined();

    // Unknown != false: metadata-absent recent rows keep is_turbo / is_pve / is_standard_pvp strictly null
    const bare = shapeRecent(86745912, [
      { match_id: 9200000003, player_slot: 0, hero_id: 2, start_time: 1794000000 },
    ], 'steam_web_api');
    expect(bare.matches[0]).toMatchObject({
      match_type: 'unknown',
      is_turbo: null,
      is_pve: null,
      is_standard_pvp: null,
      review_supported: true,
    });

    // DSH fallback: synthesizeMatchFromScoreboard preserves lobby_type, is_pve, and custom lobby classification
    const synthPve = synthesizeMatchFromScoreboard(board);
    expect(synthPve?.lobby_type).toBe(4);
    expect(synthPve?.is_pve).toBe(true);
    expect(classifyMatchType(synthPve)).toMatchObject({
      match_type: 'pve',
      subtype: 'coop_bots',
      review_supported: false,
      standard_benchmarks_apply: false,
    });

    const practiceBoard = buildScoreboard({ ...pveMatch, lobby_type: 1, game_mode: 22, human_players: 10 });
    const synthPractice = synthesizeMatchFromScoreboard(practiceBoard);
    expect(synthPractice?.lobby_type).toBe(1);
    expect(classifyMatchType(synthPractice)).toMatchObject({
      match_type: 'custom',
      subtype: 'practice',
      review_supported: true,
      standard_benchmarks_apply: false,
    });
  });

  it('excludes turbo, all PVE lobbies/modes, and custom modes in classifyTrendMatchMode while preserving unknown', () => {
    expect(classifyTrendMatchMode({ lobby_type: 7, game_mode: 22 })).toEqual({ excluded: false, reason: null, unknown: false });
    expect(classifyTrendMatchMode({ lobby_type: 0, game_mode: 23 })).toEqual({ excluded: true, reason: 'turbo', unknown: false });
    expect(classifyTrendMatchMode({ lobby_type: 4, game_mode: 22 })).toEqual({ excluded: true, reason: 'non_standard_mode', unknown: false });
    expect(classifyTrendMatchMode({ lobby_type: 12, game_mode: 19 })).toEqual({ excluded: true, reason: 'non_standard_mode', unknown: false });
    expect(classifyTrendMatchMode({ lobby_type: 0, game_mode: 18 })).toEqual({ excluded: true, reason: 'non_standard_mode', unknown: false });
    expect(classifyTrendMatchMode({})).toEqual({ excluded: false, reason: null, unknown: true });
  });

  it('disables ranked baselines/pro benchmarks on both Turbo and Custom (Ability Draft) modes', () => {
    const realTrace = JSON.parse(
      gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString('utf8'),
    );
    const adMatch = { match_id: 9100904020, game_mode: 18, lobby_type: 0, duration: 2551, radiant_win: true, players: [] };

    const bench: any = checkupForHero(realTrace, { hero: 'beastmaster' }, { match: adMatch });
    expect(bench.match_type).toBe('custom');
    expect(bench.standard_benchmarks_apply).toBe(false);
    expect(bench.benchmark_source).toBeNull();
    expect(bench.player_item_timings_vs_stratz).toBeUndefined();
    expect(bench.gaps?.some((g: any) => g.reason === 'custom_mode_not_comparable_to_ranked_benchmarks')).toBe(true);

    const km: any = keyMoments(realTrace, { hero: 'beastmaster' }, { match: adMatch });
    expect(km.read).toBe(false);
    expect(km.match_type).toBe('custom');
    expect(km.gaps?.some((g: any) => g.reason === 'custom_mode_outside_ranked_wp_model')).toBe(true);

    const brief: any = buildMatchBrief(realTrace, 'beastmaster', { match: adMatch });
    expect(brief).toBeTruthy();
    expect(brief.match_type).toBe('custom');
    expect(brief.standard_benchmarks_apply).toBe(false);
    expect(brief.gaps?.some((g: any) => g.reason === 'custom_mode_rules_differ_standard_benchmarks_do_not_apply')).toBe(true);

    const bc: any = buildCheck(realTrace, { hero: 'beastmaster', t: 1200 }, { match: adMatch });
    expect(bc.match_type).toBe('custom');
    expect(bc.gaps?.some((g: any) => g.reason === 'pro_and_bracket_item_timings_are_from_standard_pvp_games')).toBe(true);
  });
});

describe('PVE / Bot / Event HTTP 422 gating (service + httpContract + router)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pve-gate-'));
  const PVE_MATCH_ID = '9200004444';
  const pveOpenDotaMatch = {
    match_id: Number(PVE_MATCH_ID),
    lobby_type: 4, // Co-op vs Bots
    game_mode: 22,
    duration: 1400,
    radiant_win: true,
    human_players: 5,
    players: [
      { player_slot: 0, hero_id: 2, kills: 10, deaths: 0, assists: 5 },
      { player_slot: 128, hero_id: 38, kills: 1, deaths: 9, assists: 2 },
    ],
  };

  let server: any;
  let service: any;
  let baseUrl = '';
  const completeSpy = vi.fn();
  const prepareWorkerSpy = vi.fn();
  const byokFactorySpy = vi.fn(() => ({ complete: completeSpy }));

  beforeAll(async () => {
    service = createAgentService({
      traces: createFileTraceStore(dir),
      complete: completeSpy,
      getMatchDetail: async (id: number) => (String(id) === PVE_MATCH_ID ? pveOpenDotaMatch : null),
      pipeline: {
        run: prepareWorkerSpy,
        runUploaded: prepareWorkerSpy,
      },
      demUpload: {
        bucket: 'test-bucket',
        serviceAccountEmail: 'signer@test.iam.gserviceaccount.com',
        signPutUrl: async () => 'https://storage.googleapis.com/x',
      },
    });
    const app = express();
    app.use(express.json());
    app.use(createAgentRouter({
      service,
      resolveClientIp: () => '127.0.0.1',
      byok: byokFactorySpy,
      guard: () => ({ ok: true }),
    }));
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports review_supported: false in availability and returns HTTP 422 pve_not_supported on every AI/parse/upload/chat endpoint without touching quota or LLM', async () => {
    // 1. availability
    const availRes = await fetch(`${baseUrl}/api/agent/${PVE_MATCH_ID}`);
    expect(availRes.status).toBe(200);
    const avail = await availRes.json();
    expect(avail.review_supported).toBe(false);
    expect(avail.unsupported_reason).toBe('pve_not_supported');
    expect(avail.match_type).toBe('pve');
    expect(avail.match_type_subtype).toBe('coop_bots');
    expect(avail.can_parse).toBe(false);
    expect(avail.can_upload_dem).toBeFalsy();
    expect(avail.degraded_available).toBe(false);

    // 2. prepare -> 422
    const prepRes = await fetch(`${baseUrl}/api/agent/${PVE_MATCH_ID}/prepare`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(prepRes.status).toBe(422);
    expect(await prepRes.json()).toMatchObject({ code: 'pve_not_supported', status: 'unsupported_mode', match_type: 'pve' });

    // 3. upload-url -> 422
    const upRes = await fetch(`${baseUrl}/api/agent/${PVE_MATCH_ID}/upload-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bytes: 50_000 }),
    });
    expect(upRes.status).toBe(422);
    expect(await upRes.json()).toMatchObject({ code: 'pve_not_supported', status: 'unsupported_mode' });

    // 4. review -> 422
    const revRes = await fetch(`${baseUrl}/api/agent/${PVE_MATCH_ID}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hero: 'axe', lang: 'zh' }),
    });
    expect(revRes.status).toBe(422);
    expect(await revRes.json()).toMatchObject({ code: 'pve_not_supported', status: 'unsupported_mode' });

    // 5. review/byok -> 422
    const byokRes = await fetch(`${baseUrl}/api/agent/${PVE_MATCH_ID}/review/byok`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeepSeek-Api-Key': `sk-${'0'.repeat(16)}` },
      body: JSON.stringify({ hero: 'axe', lang: 'zh' }),
    });
    expect(byokRes.status).toBe(422);
    expect(await byokRes.json()).toMatchObject({ code: 'pve_not_supported', status: 'unsupported_mode' });

    // 6. team-audit -> 422
    const teamRes = await fetch(`${baseUrl}/api/agent/${PVE_MATCH_ID}/team-audit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ side: 'radiant', lang: 'zh' }),
    });
    expect(teamRes.status).toBe(422);
    expect(await teamRes.json()).toMatchObject({ code: 'pve_not_supported', status: 'unsupported_mode' });

    // 7. chat -> 422 (both site and BYOK)
    const chatRes = await fetch(`${baseUrl}/api/agent/${PVE_MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hero: 'axe', lang: 'zh', question: 'Why did I die?', history: [] }),
    });
    expect(chatRes.status).toBe(422);
    expect(await chatRes.json()).toMatchObject({ code: 'pve_not_supported', status: 'unsupported_mode' });

    const byokChatRes = await fetch(`${baseUrl}/api/agent/${PVE_MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeepSeek-Api-Key': `sk-${'0'.repeat(16)}` },
      body: JSON.stringify({ hero: 'axe', lang: 'zh', question: 'Why did I die?', history: [] }),
    });
    expect(byokChatRes.status).toBe(422);

    // 8. Queued Cloud Tasks delivery (`service.run`) also blocks PVE parse & review tasks
    const queuedParse = await service.run({ kind: 'parse', matchId: PVE_MATCH_ID });
    expect(queuedParse).toMatchObject({ status: 'unsupported_mode', reason: 'pve_not_supported', match_type: 'pve' });
    const queuedReview = await service.run({ kind: 'review', matchId: PVE_MATCH_ID, hero: 'axe', lang: 'zh' });
    expect(queuedReview).toMatchObject({ status: 'unsupported_mode', reason: 'pve_not_supported', match_type: 'pve' });

    // Zero LLM calls, zero BYOK runtime constructions, zero worker runs
    expect(completeSpy).not.toHaveBeenCalled();
    expect(prepareWorkerSpy).not.toHaveBeenCalled();
    expect(byokFactorySpy).not.toHaveBeenCalled();

    // httpContract direct admit spy verification: admit() is NEVER called on PVE
    const admitSpy = vi.fn();
    const handlers = createAgentHandlers({
      service: {
        modelOf: () => null,
        availability: async () => avail,
        prepare: vi.fn(),
        status: vi.fn(),
        start: vi.fn(),
        teamAuditStart: async () => ({ status: 'unsupported_mode', reason: 'pve_not_supported', match_type: 'pve' }),
      },
    });
    expect((await handlers.prepare(PVE_MATCH_ID, { admit: admitSpy })).status).toBe(422);
    expect((await handlers.reviewStart(PVE_MATCH_ID, { hero: 'axe', lang: 'zh' }, { admit: admitSpy })).status).toBe(422);
    expect((await handlers.teamAuditStart(PVE_MATCH_ID, { side: 'radiant', lang: 'zh' }, { admit: admitSpy })).status).toBe(422);
    expect(admitSpy).not.toHaveBeenCalled();
    expect(chatPreconditionError(avail, 'axe')).toBe('pve_not_supported');
  });
});
