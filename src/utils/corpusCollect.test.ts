import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  COLLECT_MANIFEST_SCHEMA,
  DEFAULT_DAYS,
  DEFAULT_MAX,
  DEFAULT_MIN_RANK,
  DEFAULT_RESERVE,
  DEFAULT_SOURCE,
  RANKED_ALL_PICK,
  RANKED_LOBBY,
  TURBO_GAME_MODE,
  extractMatchMetadata,
  filterCandidateMatch,
  parseCollectArgs,
  parseRateLimitHeaders,
  pickNextCandidates,
  readManifest,
  runCorpusCollect,
  writeManifest,
} from '../../scripts/corpus-collect.mjs';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';

const fixtureTracePath = new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url);
const fixtureTrace = JSON.parse(gunzipSync(readFileSync(fixtureTracePath)).toString('utf8'));

// Fixed reference clock inside the 7.42a release window (2026-11-29T12:00:00Z).
const NOW_MS = Date.parse('2026-11-29T12:00:00.000Z');
const NOW_SEC = Math.floor(NOW_MS / 1000);
const RECENT_START = NOW_SEC - 3600; // 1 hour ago (7.42a)
const OLD_741_START = Math.floor(Date.parse('2026-10-15T12:00:00.000Z') / 1000);

function makeRawPlayers(overrides: Partial<Record<string, any>> = {}) {
  const heroIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  return heroIds.map((hero_id, idx) => ({
    hero_id,
    player_slot: idx < 5 ? idx : 128 + (idx - 5),
    rank_tier: 72,
    leaver_status: 0,
    lh_t: [0, 4, 9, 14, 19, 24, 30, 35, 40, 45, 52],
    gold_t: [0, 300, 650, 1000, 1400, 1800, 2200, 2600, 3000, 3400, 3800],
    personaname: `SecretPlayer_${idx}`,
    account_id: 100000 + idx,
    name: `ProAlias_${idx}`,
    ...(idx === 0 ? overrides : {}),
  }));
}

function makeFullMatch(matchId: number, extra: Record<string, any> = {}) {
  return {
    match_id: matchId,
    patch: 61,
    start_time: RECENT_START,
    duration: 2100,
    radiant_win: true,
    avg_rank_tier: 72,
    lobby_type: RANKED_LOBBY,
    game_mode: RANKED_ALL_PICK,
    human_players: 10,
    cluster: 152,
    replay_salt: 123456789,
    replay_url: `https://replay152.valve.net/570/${matchId}_123456789.dem.bz2`,
    chat: [{ time: 10, key: 'gl hf', unit: 'SecretPlayer_0' }],
    players: makeRawPlayers(),
    ...extra,
  };
}

function jsonResponse(body: any, { status = 200, headers = {} }: { status?: number; headers?: Record<string, string> } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
    body: { cancel: async () => {} },
  };
}

function binaryResponse(buf: Buffer, { status = 200, headers = {} }: { status?: number; headers?: Record<string, string> } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    body: { cancel: async () => {} },
  };
}

describe('#362: scripts/corpus-collect.mjs unit & offline pipeline tests', () => {
  it('parseCollectArgs validates defaults, valid flags, and rejects malformed inputs', () => {
    const defaults = parseCollectArgs(['--out', '/tmp/corpus']);
    expect(defaults).toEqual({
      out: '/tmp/corpus',
      source: DEFAULT_SOURCE,
      max: DEFAULT_MAX,
      days: DEFAULT_DAYS,
      minRank: DEFAULT_MIN_RANK,
      patch: null,
      reserve: DEFAULT_RESERVE,
      extract: expect.stringContaining('dota-extract'),
      gcs: null,
      dryRun: false,
      json: false,
    });

    const full = parseCollectArgs([
      '--out', '/tmp/corpus',
      '--source', 'pro',
      '--max', '12',
      '--days', '7',
      '--min-rank', '70',
      '--patch', '7.42a',
      '--reserve', '250',
      '--extract', '/opt/dota-extract',
      '--gcs', 'gs://my-bucket/agent/corpus/7.42/',
      '--dry-run',
      '--json',
    ]);
    expect(full).toEqual({
      out: '/tmp/corpus',
      source: 'pro',
      max: 12,
      days: 7,
      minRank: 70,
      patch: '7.42a',
      reserve: 250,
      extract: '/opt/dota-extract',
      gcs: 'gs://my-bucket/agent/corpus/7.42',
      dryRun: true,
      json: true,
    });

    // Invalid invocations
    expect(parseCollectArgs([])).toBeNull(); // missing --out
    expect(parseCollectArgs(['--out'])).toBeNull();
    expect(parseCollectArgs(['--out', '--dry-run'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--source', 'turbo'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--max', '0'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--max', '-5'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--max', '3.5'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--days', '0'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--min-rank', '101'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--reserve', '-1'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--patch', 'not-a-patch'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--gcs', 'https://bucket/path'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--gcs', 'gs://bucket/p;rm -rf /'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', '--unknown'])).toBeNull();
    expect(parseCollectArgs(['--out', '/tmp/c', 'extra-positional'])).toBeNull();
  });

  it('parseRateLimitHeaders preserves unknown headers strictly as null (never 0)', () => {
    expect(parseRateLimitHeaders(new Headers({
      'x-rate-limit-remaining-minute': '48',
      'x-rate-limit-remaining-day': '1250',
    }))).toEqual({ minute: 48, day: 1250 });

    expect(parseRateLimitHeaders({
      'X-Rate-Limit-Remaining-Minute': '0',
      'X-Rate-Limit-Remaining-Day': '',
    })).toEqual({ minute: 0, day: null });

    expect(parseRateLimitHeaders(new Headers())).toEqual({ minute: null, day: null });
    expect(parseRateLimitHeaders(null)).toEqual({ minute: null, day: null });
  });

  it('filterCandidateMatch rejects Turbo, <15m, non-ranked, leavers, <minRank, old, wrong patch, and manifest duplicates', () => {
    const basePublic = makeFullMatch(9110000100);
    const opts = { source: 'public' as const, days: 14, minRank: 60, nowSec: NOW_SEC };

    expect(filterCandidateMatch(basePublic, opts)).toEqual({ ok: true });

    // Turbo
    expect(filterCandidateMatch({ ...basePublic, game_mode: TURBO_GAME_MODE }, opts)).toEqual({ ok: false, reason: 'turbo' });
    // Under 15 minutes
    expect(filterCandidateMatch({ ...basePublic, duration: 899 }, opts)).toEqual({ ok: false, reason: 'under_15_minutes' });
    // Non-ranked lobby
    expect(filterCandidateMatch({ ...basePublic, lobby_type: 0 }, opts)).toEqual({ ok: false, reason: 'not_ranked' });
    // Non-Ranked-All-Pick mode (e.g. Captains Draft / All Random)
    expect(filterCandidateMatch({ ...basePublic, game_mode: 1 }, opts)).toEqual({ ok: false, reason: 'not_ranked_all_pick' });
    // Leaver (leaver_status > 1 rejected; leaver_status === 1 accepted)
    expect(filterCandidateMatch({ ...basePublic, players: makeRawPlayers({ leaver_status: 2 }) }, opts)).toEqual({ ok: false, reason: 'has_leaver' });
    expect(filterCandidateMatch({ ...basePublic, players: makeRawPlayers({ leaver_status: 1 }) }, opts)).toEqual({ ok: true });
    // Below min rank & unknown rank (never coerced to passing)
    expect(filterCandidateMatch({ ...basePublic, avg_rank_tier: 55 }, opts)).toEqual({ ok: false, reason: 'below_min_rank' });
    expect(filterCandidateMatch({
      ...basePublic,
      avg_rank_tier: null,
      players: makeRawPlayers({ rank_tier: null }).map((p) => ({ ...p, rank_tier: null })),
    }, opts)).toEqual({ ok: false, reason: 'unknown_rank' });
    // Too old (> days)
    expect(filterCandidateMatch({ ...basePublic, start_time: NOW_SEC - 15 * 86_400 }, opts)).toEqual({ ok: false, reason: 'too_old' });
    // Duplicate in seenIds / manifest
    expect(filterCandidateMatch(basePublic, { ...opts, seenIds: new Set(['9110000100']) })).toEqual({ ok: false, reason: 'already_processed' });
    expect(filterCandidateMatch(basePublic, { ...opts, manifest: { collected: { '9110000100': {} }, skipped: {} } })).toEqual({ ok: false, reason: 'already_processed' });
    // Patch filtering: major '7.42' accepts 7.42a game, rejects 7.41f; exact '7.42' rejects 7.42a only when letter asked
    expect(filterCandidateMatch(basePublic, { ...opts, patch: '7.42' })).toEqual({ ok: true });
    expect(filterCandidateMatch(basePublic, { ...opts, patch: '7.42a' })).toEqual({ ok: true });
    expect(filterCandidateMatch(basePublic, { ...opts, patch: '7.41' })).toEqual({ ok: false, reason: 'wrong_patch' });
    expect(filterCandidateMatch({ ...basePublic, start_time: OLD_741_START, patch: 60 }, { ...opts, days: 90, patch: '7.42' })).toEqual({ ok: false, reason: 'wrong_patch' });

    // Pro match uses tournament/practice lobby + Captains Mode and has no avg_rank_tier requirement
    const proMatch = {
      match_id: 9110000101,
      start_time: RECENT_START,
      duration: 2400,
      lobby_type: 1,
      game_mode: 2,
      radiant_win: false,
      players: makeRawPlayers().map((p) => ({ ...p, rank_tier: null })),
    };
    expect(filterCandidateMatch(proMatch, { source: 'pro', days: 14, minRank: 60, nowSec: NOW_SEC })).toEqual({ ok: true });
  });

  it('pickNextCandidates balances pro/public in mixed mode and favors heroes still below MIN_BENCHMARK_SAMPLE', () => {
    const candidates = [
      // Saturated public match: hero IDs 1..10 all already have >= 30 samples
      { match_id: 1001, source: 'public', start_time: RECENT_START, avg_rank_tier: 80, radiant_team: [1, 2, 3, 4, 5], dire_team: [6, 7, 8, 9, 10] },
      // Under-covered public match: hero IDs 11..20 have 0 samples (even though slightly lower rank)
      { match_id: 1002, source: 'public', start_time: RECENT_START - 100, avg_rank_tier: 65, radiant_team: [11, 12, 13, 14, 15], dire_team: [16, 17, 18, 19, 20] },
      // Pro matches
      { match_id: 2001, source: 'pro', start_time: RECENT_START, duration: 2200 },
      { match_id: 2002, source: 'pro', start_time: RECENT_START - 200, duration: 2200 },
    ];
    const heroCounts: Record<string, number> = {
      antimage: 35,
      axe: 35,
      bane: 35,
      bloodseeker: 35,
      crystal_maiden: 35,
      drow_ranger: 35,
      earthshaker: 35,
      juggernaut: 35,
      mirana: 35,
      morphling: 35,
    };

    const picked = pickNextCandidates(candidates, { max: 3, source: 'mixed', heroCounts });
    expect(picked.map((c: any) => c.match_id)).toEqual([2001, 1002, 2002]);
    expect(picked.map((c: any) => c.source)).toEqual(['pro', 'public', 'pro']);
  });

  it('extractMatchMetadata keeps allowlisted factual game/hero fields, preserves nulls on missing data, and strips all PII', () => {
    const enrichedPlayers = makeRawPlayers({
      hero_variant: 2,
      lane: 1,
      lane_role: 1,
      is_roaming: false,
      lane_efficiency_pct: 78,
      dn_t: [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 12],
      xp_t: [0, 350, 720, 1150, 1600, 2100, 2650, 3200, 3800, 4400, 5050],
      ability_upgrades_arr: [5003, 5004, 5003, 5005, 5003, 5006],
      item_0: 63,
      item_1: 147,
      item_2: 116,
      item_3: 1,
      item_4: 0,
      item_5: 0,
      backpack_0: 36,
      backpack_1: 0,
      backpack_2: 0,
      item_neutral: 1122,
      item_neutral2: 1605,
      aghanims_scepter: 1,
      aghanims_shard: 1,
      moonshard: 0,
      kills: 9,
      deaths: 2,
      assists: 11,
      last_hits: 312,
      denies: 18,
      level: 25,
      net_worth: 24500,
      gold_per_min: 710,
      xp_per_min: 820,
      hero_damage: 34200,
      tower_damage: 9800,
      hero_healing: 0,
      stuns: 24.5,
      camps_stacked: 3,
      obs_placed: 2,
      sen_placed: 4,
      observer_kills: 1,
      sentry_kills: 2,
      rune_pickups: 5,
      courier_kills: 1,
      neutral_kills: 110,
      ancient_kills: 14,
      teamfight_participation: 0.72,
      purchase: { tpscroll: 6, secret_note: 'drop_me' },
      profileurl: 'https://steamcommunity.com/id/secret_profile',
      avatar: 'https://avatars.steamstatic.com/secret.jpg',
      steam_id: '76561198000000000',
    });
    const raw = makeFullMatch(9110000200, {
      radiant_gold_adv: [0, 100, -200, 500],
      radiant_xp_adv: [0, 50, -120, 420],
      picks_bans: [
        { is_pick: false, hero_id: 44, team: 0, order: 0, extra_pii: 'SecretPick' },
        { is_pick: true, hero_id: 1, team: 0, order: 1 },
      ],
      players: enrichedPlayers,
    });
    const compact = extractMatchMetadata(raw, 'public');

    expect(compact).toEqual({
      match_id: 9110000200,
      patch: 61,
      start_time: RECENT_START,
      duration: 2100,
      radiant_win: true,
      avg_rank_tier: 72,
      lobby_type: RANKED_LOBBY,
      game_mode: RANKED_ALL_PICK,
      source: 'public',
      radiant_gold_adv: [0, 100, -200, 500],
      radiant_xp_adv: [0, 50, -120, 420],
      picks_bans: [
        { is_pick: false, hero_id: 44, team: 0, order: 0 },
        { is_pick: true, hero_id: 1, team: 0, order: 1 },
      ],
      players: expect.any(Array),
    });
    expect(compact.players).toHaveLength(10);

    // Player 0 has all enriched factual fields preserved accurately
    expect(compact.players[0]).toMatchObject({
      hero_id: 1,
      player_slot: 0,
      hero_variant: 2,
      rank_tier: 72,
      lane: 1,
      lane_role: 1,
      is_roaming: false,
      lane_efficiency_pct: 78,
      dn_t: [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 12],
      xp_t: [0, 350, 720, 1150, 1600, 2100, 2650, 3200, 3800, 4400, 5050],
      ability_upgrades_arr: [5003, 5004, 5003, 5005, 5003, 5006],
      item_0: 63,
      item_4: 0,
      backpack_0: 36,
      item_neutral: 1122,
      item_neutral2: 1605,
      aghanims_scepter: 1,
      aghanims_shard: 1,
      moonshard: 0,
      kills: 9,
      deaths: 2,
      assists: 11,
      last_hits: 312,
      denies: 18,
      level: 25,
      net_worth: 24500,
      gold_per_min: 710,
      xp_per_min: 820,
      hero_damage: 34200,
      tower_damage: 9800,
      hero_healing: 0,
      stuns: 24.5,
      camps_stacked: 3,
      obs_placed: 2,
      sen_placed: 4,
      observer_kills: 1,
      sentry_kills: 2,
      rune_pickups: 5,
      courier_kills: 1,
      neutral_kills: 110,
      ancient_kills: 14,
      teamfight_participation: 0.72,
      purchase_tpscroll: 6,
    });

    // Unknown is not false: player 1 lacks optional parsed fields -> strictly null, NEVER 0 / false / []
    expect(compact.players[1].hero_variant).toBeNull();
    expect(compact.players[1].lane_role).toBeNull();
    expect(compact.players[1].is_roaming).toBeNull();
    expect(compact.players[1].dn_t).toBeNull();
    expect(compact.players[1].xp_t).toBeNull();
    expect(compact.players[1].ability_upgrades_arr).toBeNull();
    expect(compact.players[1].item_neutral).toBeNull();
    expect(compact.players[1].item_neutral2).toBeNull();
    expect(compact.players[1].aghanims_scepter).toBeNull();
    expect(compact.players[1].aghanims_shard).toBeNull();
    expect(compact.players[1].camps_stacked).toBeNull();
    expect(compact.players[1].stuns).toBeNull();
    expect(compact.players[1].purchase_tpscroll).toBeNull();

    // Sentinel / empty values (stuns: -1, hero_variant: 0, lane_role: 0, lh_t: [], picks_bans: []) stay null
    const sentinel = extractMatchMetadata(
      makeFullMatch(9110000201, {
        picks_bans: [],
        radiant_gold_adv: [],
        players: makeRawPlayers({ hero_variant: 0, lane: 0, lane_role: 0, stuns: -1, lh_t: [], ability_upgrades_arr: [] }),
      }),
      'pro',
    );
    expect(sentinel.picks_bans).toBeNull();
    expect(sentinel.radiant_gold_adv).toBeNull();
    expect(sentinel.players[0].hero_variant).toBeNull();
    expect(sentinel.players[0].lane).toBeNull();
    expect(sentinel.players[0].lane_role).toBeNull();
    expect(sentinel.players[0].stuns).toBeNull();
    expect(sentinel.players[0].lh_t).toBeNull();
    expect(sentinel.players[0].ability_upgrades_arr).toBeNull();

    // Strict PII & extra-field stripping
    const serialized = JSON.stringify(compact);
    expect(serialized).not.toContain('SecretPlayer');
    expect(serialized).not.toContain('SecretPick');
    expect(serialized).not.toContain('personaname');
    expect(serialized).not.toContain('account_id');
    expect(serialized).not.toContain('ProAlias');
    expect(serialized).not.toContain('gl hf');
    expect(serialized).not.toContain('secret_profile');
    expect(serialized).not.toContain('76561198000000000');
    expect(serialized).not.toContain('drop_me');
  });

  it('enforces replay security: rejects non-Valve/PW hosts, wrong match_id URLs, and HTTP 3xx redirects without following', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corpus-sec-'));
    const out = join(root, 'out');
    const workRoot = join(root, 'work');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(workRoot, { recursive: true });

      const fetchedUrls: Array<{ url: string; init?: RequestInit }> = [];
      const badHostId = 9110000301;
      const wrongIdInUrl = 9110000302;
      const redirectId = 9110000303;
      const expiredId = 9110000304;
      const noUrlId = 9110000305;

      const publicList = [badHostId, wrongIdInUrl, redirectId, expiredId, noUrlId].map((match_id, idx) => ({
        match_id,
        start_time: RECENT_START - idx * 10,
        duration: 2000,
        lobby_type: RANKED_LOBBY,
        game_mode: RANKED_ALL_PICK,
        avg_rank_tier: 70,
        radiant_team: [1, 2, 3, 4, 5],
        dire_team: [6, 7, 8, 9, 10],
      }));

      const matchMap: Record<number, any> = {
        [badHostId]: makeFullMatch(badHostId, { replay_url: `https://evil.example.com/570/${badHostId}_111.dem.bz2` }),
        [wrongIdInUrl]: makeFullMatch(wrongIdInUrl, { replay_url: `https://replay152.valve.net/570/9999999999_111.dem.bz2` }),
        [redirectId]: makeFullMatch(redirectId, { replay_url: `https://replay152.valve.net/570/${redirectId}_111.dem.bz2` }),
        [expiredId]: makeFullMatch(expiredId, { replay_url: `https://replay152.valve.net/570/${expiredId}_111.dem.bz2` }),
        [noUrlId]: makeFullMatch(noUrlId, { replay_url: null, cluster: null, replay_salt: null }),
      };

      const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
        fetchedUrls.push({ url, init });
        const rl = { 'x-rate-limit-remaining-minute': '50', 'x-rate-limit-remaining-day': '1500' };
        if (url.includes('/publicMatches')) return jsonResponse(publicList, { headers: rl });
        if (url.includes('/matches/')) {
          const id = Number(url.split('/matches/')[1]);
          return jsonResponse(matchMap[id], { headers: rl });
        }
        if (url.includes(`${redirectId}_111.dem.bz2`)) {
          return {
            ok: false,
            status: 302,
            headers: new Headers({ location: 'https://evil.example.com/pwn.dem.bz2' }),
            body: { cancel: async () => {} },
          };
        }
        if (url.includes(`${expiredId}_111.dem.bz2`)) {
          return { ok: false, status: 404, headers: new Headers(), body: { cancel: async () => {} } };
        }
        throw new Error(`Unexpected fetch to ${url}`);
      });

      const extractImpl = vi.fn(async () => ({ ok: true }));
      const res = await runCorpusCollect(
        { out, source: 'public', max: 10, days: 14, minRank: 60, reserve: 400 },
        { fetchImpl: fetchImpl as any, extractImpl, sleepImpl: async () => {}, now: () => NOW_MS, workRoot, paceMs: 0, maxDiscoveryPages: 1 },
      );

      expect(res.dry_run).toBe(false);
      if (res.dry_run) throw new Error('expected non-dry-run');
      expect(res.collected_count).toBe(0);
      expect(extractImpl).not.toHaveBeenCalled();

      // Evil host and wrong-match replay URL must NEVER be fetched
      expect(fetchedUrls.some((f) => f.url.includes('evil.example.com'))).toBe(false);
      expect(fetchedUrls.some((f) => f.url.includes('9999999999'))).toBe(false);

      // Valid Valve URL fetch MUST pass redirect: 'manual'
      const redirectFetch = fetchedUrls.find((f) => f.url.includes(`${redirectId}_111.dem.bz2`));
      expect(redirectFetch?.init?.redirect).toBe('manual');

      const manifest = await readManifest(join(out, 'manifest.json'));
      expect(manifest.skipped[String(badHostId)].reason).toBe('invalid_replay_url');
      expect(manifest.skipped[String(wrongIdInUrl)].reason).toBe('invalid_replay_url');
      expect(manifest.skipped[String(redirectId)].reason).toBe('redirect_refused');
      expect(manifest.skipped[String(expiredId)].reason).toBe('replay_expired');
      expect(manifest.skipped[String(noUrlId)].reason).toBe('no_replay_url');

      // Temp directory completely cleaned up after failures
      expect(readdirSync(workRoot)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('stops cleanly when OpenDota x-rate-limit-remaining-day <= reserve and persists manifest progress', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corpus-quota-'));
    const out = join(root, 'out');
    const workRoot = join(root, 'work');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(workRoot, { recursive: true });

      const id1 = 9110000401;
      const id2 = 9110000402;
      const id3 = 9110000403;
      const detailCalls: number[] = [];

      const fetchImpl = vi.fn(async (url: string) => {
        if (url.includes('/proMatches')) {
          return jsonResponse(
            [id1, id2, id3].map((match_id, i) => ({ match_id, start_time: RECENT_START - i * 60, duration: 2200 })),
            { headers: { 'x-rate-limit-remaining-minute': '55', 'x-rate-limit-remaining-day': '401' } },
          );
        }
        if (url.includes(`/matches/${id1}`)) {
          detailCalls.push(id1);
          // This call drops remaining-day to 400 (=== reserve) -> match 1 finishes, match 2 & 3 must NOT be fetched!
          return jsonResponse(
            makeFullMatch(id1, { lobby_type: 1, game_mode: 2, avg_rank_tier: null }),
            { headers: { 'x-rate-limit-remaining-minute': '54', 'x-rate-limit-remaining-day': '400' } },
          );
        }
        if (url.includes(`/matches/${id2}`) || url.includes(`/matches/${id3}`)) {
          detailCalls.push(Number(url.split('/matches/')[1]));
          return jsonResponse(makeFullMatch(id2), { headers: { 'x-rate-limit-remaining-day': '399' } });
        }
        if (url.includes(`${id1}_123456789.dem.bz2`)) {
          return binaryResponse(Buffer.from('BZh91AY&SYmock-pro-replay-bytes'));
        }
        throw new Error(`Unexpected URL ${url}`);
      });

      const extractImpl = vi.fn(async ({ extractDir, matchId }: any) => {
        const { mkdirSync: mk } = await import('node:fs');
        mk(extractDir, { recursive: true });
        writeFileSync(join(extractDir, 'dummy.raw'), 'temp');
        return { ok: true, match_id: matchId, trace_version: 4 };
      });
      const buildTraceImpl = vi.fn(async (_dir: string, meta: any) => ({ ...fixtureTrace, match_id: meta.match_id }));

      const res = await runCorpusCollect(
        { out, source: 'pro', max: 3, days: 14, minRank: 60, reserve: 400 },
        {
          fetchImpl: fetchImpl as any,
          extractImpl,
          buildTraceImpl: buildTraceImpl as any,
          sleepImpl: async () => {},
          now: () => NOW_MS,
          workRoot,
          paceMs: 0,
          maxDiscoveryPages: 1,
        },
      );

      expect(res.dry_run).toBe(false);
      if (res.dry_run) throw new Error('expected non-dry-run');
      expect(res.stopped_reason).toBe('quota_reserve');
      expect(res.quota.day).toBe(400);
      expect(res.collected_ids).toEqual([id1]);
      expect(detailCalls).toEqual([id1]);

      const manifest = await readManifest(join(out, 'manifest.json'));
      expect(manifest.schema).toBe(COLLECT_MANIFEST_SCHEMA);
      expect(Object.keys(manifest.collected)).toEqual([String(id1)]);
      expect(manifest.collected[String(id1)].source).toBe('pro');
      expect(readdirSync(workRoot)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs end-to-end mocked collection, strips PII, cleans temp files, skips collected IDs on rerun, syncs GCS, and --dry-run writes nothing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corpus-e2e-'));
    const dryOut = join(root, 'dry-out');
    const realOut = join(root, 'real-out');
    const workRoot = join(root, 'work');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(workRoot, { recursive: true });

      const proId = 9110000501;
      const pubId = 9110000502;
      const badExtractId = 9110000503;

      const makeFetch = () => vi.fn(async (url: string, init?: RequestInit) => {
        const rl = { 'x-rate-limit-remaining-minute': '50', 'x-rate-limit-remaining-day': '1800' };
        if (url.includes('/proMatches')) {
          return jsonResponse([{ match_id: proId, start_time: RECENT_START, duration: 2400 }], { headers: rl });
        }
        if (url.includes('/publicMatches')) {
          return jsonResponse([
            {
              match_id: pubId,
              start_time: RECENT_START - 30,
              duration: 2100,
              lobby_type: RANKED_LOBBY,
              game_mode: RANKED_ALL_PICK,
              avg_rank_tier: 75,
              radiant_team: [1, 2, 3, 4, 5],
              dire_team: [6, 7, 8, 9, 10],
            },
            {
              match_id: badExtractId,
              start_time: RECENT_START - 60,
              duration: 2000,
              lobby_type: RANKED_LOBBY,
              game_mode: RANKED_ALL_PICK,
              avg_rank_tier: 68,
              radiant_team: [11, 12, 13, 14, 15],
              dire_team: [16, 17, 18, 19, 20],
            },
          ], { headers: rl });
        }
        if (url.includes(`/matches/${proId}`)) {
          return jsonResponse(makeFullMatch(proId, { lobby_type: 1, game_mode: 2, avg_rank_tier: null }), { headers: rl });
        }
        if (url.includes(`/matches/${pubId}`)) {
          // Omit top-level avg_rank_tier and blank player rank_tiers to verify discovery avg_rank_tier (75) is preserved!
          return jsonResponse(makeFullMatch(pubId, {
            avg_rank_tier: null,
            players: makeRawPlayers().map((p) => ({ ...p, rank_tier: null })),
          }), { headers: rl });
        }
        if (url.includes(`/matches/${badExtractId}`)) {
          return jsonResponse(makeFullMatch(badExtractId), { headers: rl });
        }
        if (url.includes('.dem.bz2')) {
          expect(init?.redirect).toBe('manual');
          return binaryResponse(Buffer.from('BZh91AY&SYmock-demo-content'));
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      // 1. --dry-run writes NOTHING (does not even create dryOut) and does not fetch match details or replays
      const dryFetch = makeFetch();
      const dryRes = await runCorpusCollect(
        { out: dryOut, source: 'mixed', max: 2, days: 14, minRank: 60, reserve: 400, dryRun: true },
        { fetchImpl: dryFetch as any, sleepImpl: async () => {}, now: () => NOW_MS, workRoot, paceMs: 0, maxDiscoveryPages: 1 },
      );
      expect(dryRes.dry_run).toBe(true);
      if (!dryRes.dry_run) throw new Error('expected dry-run');
      expect(dryRes.candidates_selected).toBe(2);
      expect(dryRes.quota).toEqual({ minute: 50, day: 1800 });
      expect(existsSync(dryOut)).toBe(false);
      expect(dryFetch.mock.calls.some(([u]) => String(u).includes('/matches/') || String(u).includes('.dem.bz2'))).toBe(false);

      // 2. Real collection run (mixed pro + public + one extract failure -> batch continues & cleans up!)
      const gcsCopies: Array<[string, string]> = [];
      const extractImpl = vi.fn(async ({ demoPath, extractDir, matchId }: any) => {
        expect(existsSync(demoPath)).toBe(true);
        const { mkdirSync: mk } = await import('node:fs');
        mk(extractDir, { recursive: true });
        writeFileSync(join(extractDir, 'large-raw.jsonl'), '{"raw":true}\n');
        if (matchId === badExtractId) throw new Error('corrupt_demo');
        return { ok: true, match_id: matchId, trace_version: 4 };
      });
      const buildTraceImpl = vi.fn(async (_dir: string, meta: any) => ({ ...fixtureTrace, match_id: meta.match_id }));
      const gcsCopyImpl = vi.fn(async (local: string, remote: string) => {
        gcsCopies.push([local, remote]);
      });

      const run1 = await runCorpusCollect(
        { out: realOut, source: 'mixed', max: 5, days: 14, minRank: 60, reserve: 400, gcs: 'gs://test-bucket/agent/corpus/7.42' },
        {
          fetchImpl: makeFetch() as any,
          extractImpl,
          buildTraceImpl: buildTraceImpl as any,
          gcsCopyImpl,
          sleepImpl: async () => {},
          now: () => NOW_MS,
          workRoot,
          paceMs: 0,
          maxDiscoveryPages: 1,
        },
      );

      expect(run1.dry_run).toBe(false);
      if (run1.dry_run) throw new Error('expected non-dry-run');
      expect(run1.collected_count).toBe(2);
      expect(new Set(run1.collected_ids)).toEqual(new Set([proId, pubId]));
      expect(run1.skipped_in_run).toEqual({ extract_failed: 1 });
      expect(run1.gcs_errors).toEqual([]);

      // Verify trace gzip files & compact PII-free match JSONs
      for (const id of [proId, pubId]) {
        const tracePath = join(realOut, 'traces', `${id}.trace.json.gz`);
        const matchPath = join(realOut, 'matches', `${id}.json`);
        expect(existsSync(tracePath)).toBe(true);
        expect(existsSync(matchPath)).toBe(true);

        const parsedTrace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(tracePath)).toString('utf8')));
        expect(parsedTrace.match_id).toBe(id);
        expect(parsedTrace.heroes).toHaveLength(10);

        const matchRaw = readFileSync(matchPath, 'utf8');
        expect(matchRaw).not.toContain('personaname');
        expect(matchRaw).not.toContain('SecretPlayer');
        expect(matchRaw).not.toContain('account_id');
        const matchObj = JSON.parse(matchRaw);
        expect(matchObj.source).toBe(id === proId ? 'pro' : 'public');
        if (id === pubId) expect(matchObj.avg_rank_tier).toBe(75);
      }

      // Verify manifest and GCS uploads
      const manifest = await readManifest(join(realOut, 'manifest.json'));
      expect(Object.keys(manifest.collected).sort()).toEqual([String(proId), String(pubId)]);
      expect(manifest.skipped[String(badExtractId)].reason).toBe('extract_failed');
      expect(manifest.hero_counts.beastmaster).toBe(2);
      expect(manifest.collected[String(proId)].gcs_synced).toBe(true);
      expect(gcsCopies.some(([, remote]) => remote === `gs://test-bucket/agent/corpus/7.42/traces/${proId}.trace.json.gz`)).toBe(true);
      expect(gcsCopies.some(([, remote]) => remote === 'gs://test-bucket/agent/corpus/7.42/manifest.json')).toBe(true);

      // Verify ALL temporary files (.dem.bz2 and raw extract dir) were deleted
      expect(readdirSync(workRoot)).toEqual([]);

      // 3. Rerun skips already-collected and already-skipped IDs (zero detail/replay fetches!)
      const rerunFetch = makeFetch();
      const rerun = await runCorpusCollect(
        { out: realOut, source: 'mixed', max: 5, days: 14, minRank: 60, reserve: 400 },
        {
          fetchImpl: rerunFetch as any,
          extractImpl: vi.fn(),
          buildTraceImpl: buildTraceImpl as any,
          sleepImpl: async () => {},
          now: () => NOW_MS,
          workRoot,
          paceMs: 0,
          maxDiscoveryPages: 1,
        },
      );
      expect(rerun.dry_run).toBe(false);
      if (rerun.dry_run) throw new Error('expected non-dry-run');
      expect(rerun.collected_count).toBe(0);
      expect(rerun.total_collected).toBe(2);
      expect(rerun.discovery_filtered.already_processed).toBe(3);
      expect(rerunFetch.mock.calls.some(([u]) => String(u).includes('/matches/') || String(u).includes('.dem.bz2'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses optional STRATZ_API_TOKEN prefilter for public matches without ever logging or persisting the token', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corpus-stratz-'));
    const out = join(root, 'out');
    const workRoot = join(root, 'work');
    const SECRET_TOKEN = 'stratz-super-secret-token-xyz987';
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(workRoot, { recursive: true });

      const keptId = 9110000601;
      const leaverId = 9110000602;
      const unindexedId = 9110000603;
      const logs: string[] = [];

      const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
        const rl = { 'x-rate-limit-remaining-minute': '50', 'x-rate-limit-remaining-day': '1500' };
        if (url.includes('/publicMatches')) {
          return jsonResponse([
            { match_id: keptId, start_time: RECENT_START, duration: 2200, lobby_type: RANKED_LOBBY, game_mode: RANKED_ALL_PICK, avg_rank_tier: 72, radiant_team: [1, 2, 3, 4, 5], dire_team: [6, 7, 8, 9, 10] },
            { match_id: leaverId, start_time: RECENT_START - 10, duration: 2200, lobby_type: RANKED_LOBBY, game_mode: RANKED_ALL_PICK, avg_rank_tier: 72, radiant_team: [1, 2, 3, 4, 5], dire_team: [6, 7, 8, 9, 10] },
            { match_id: unindexedId, start_time: RECENT_START - 20, duration: 2200, lobby_type: RANKED_LOBBY, game_mode: RANKED_ALL_PICK, avg_rank_tier: 72, radiant_team: [1, 2, 3, 4, 5], dire_team: [6, 7, 8, 9, 10] },
          ], { headers: rl });
        }
        if (url === 'https://api.stratz.com/graphql') {
          expect((init?.headers as Record<string, string>)?.authorization).toBe(`Bearer ${SECRET_TOKEN}`);
          return jsonResponse({
            data: {
              m0: { id: keptId, lobbyType: 'RANKED', gameMode: 'ALL_PICK_RANKED', durationSeconds: 2200, players: [{ leaverStatus: 'NONE' }] },
              m1: { id: leaverId, lobbyType: 'RANKED', gameMode: 'ALL_PICK_RANKED', durationSeconds: 2200, players: [{ leaverStatus: 'ABANDONED' }] },
              // Indexing lag / partial GraphQL response -> null alias MUST be preserved for OpenDota validation!
              m2: null,
            },
          });
        }
        if (url.includes(`/matches/${keptId}`)) {
          return jsonResponse(makeFullMatch(keptId), { headers: rl });
        }
        if (url.includes(`/matches/${unindexedId}`)) {
          return jsonResponse(makeFullMatch(unindexedId), { headers: rl });
        }
        if (url.includes(`${keptId}_123456789.dem.bz2`) || url.includes(`${unindexedId}_123456789.dem.bz2`)) {
          return binaryResponse(Buffer.from('BZh91AY&SYmock-demo'));
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const res = await runCorpusCollect(
        { out, source: 'public', max: 5, days: 14, minRank: 60, reserve: 400 },
        {
          fetchImpl: fetchImpl as any,
          extractImpl: async ({ matchId }) => ({ ok: true, match_id: matchId, trace_version: 4 }),
          buildTraceImpl: (async (_d: string, meta: any) => ({ ...fixtureTrace, match_id: meta.match_id })) as any,
          sleepImpl: async () => {},
          now: () => NOW_MS,
          workRoot,
          paceMs: 0,
          maxDiscoveryPages: 1,
          stratzToken: SECRET_TOKEN,
          log: (m) => logs.push(m),
        },
      );

      expect(res.dry_run).toBe(false);
      if (res.dry_run) throw new Error('expected non-dry-run');
      expect(res.collected_ids).toEqual([keptId, unindexedId]);
      expect(res.discovery_filtered.stratz_prefilter_rejected).toBe(1);
      // leaverId was filtered out BEFORE consuming an OpenDota /matches/{id} call
      expect(fetchImpl.mock.calls.some(([u]) => String(u).includes(`/matches/${leaverId}`))).toBe(false);

      // Token must NEVER appear in logs, summary, or manifest
      expect(JSON.stringify(res)).not.toContain(SECRET_TOKEN);
      expect(logs.join('\n')).not.toContain(SECRET_TOKEN);
      expect(readFileSync(join(out, 'manifest.json'), 'utf8')).not.toContain(SECRET_TOKEN);

      // Verify manifest round-trip helper
      const m = await readManifest(join(out, 'manifest.json'));
      const saved = await writeManifest(join(out, 'manifest-copy.json'), m);
      expect(saved.schema).toBe(COLLECT_MANIFEST_SCHEMA);
      expect(saved.collected[String(keptId)].match_id).toBe(keptId);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps transient replay download failures (5xx / network error) eligible for retry on rerun', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corpus-dl-retry-'));
    const out = join(root, 'out');
    const workRoot = join(root, 'work');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(workRoot, { recursive: true });

      const retryId = 9110000701;
      const expiredId = 9110000702;
      let downloadAttempts = 0;

      const makeFetch = () => vi.fn(async (url: string) => {
        const rl = { 'x-rate-limit-remaining-minute': '50', 'x-rate-limit-remaining-day': '1500' };
        if (url.includes('/proMatches')) {
          return jsonResponse([
            { match_id: retryId, start_time: RECENT_START, duration: 2400 },
            { match_id: expiredId, start_time: RECENT_START - 10, duration: 2400 },
          ], { headers: rl });
        }
        if (url.includes(`/matches/${retryId}`)) return jsonResponse(makeFullMatch(retryId), { headers: rl });
        if (url.includes(`/matches/${expiredId}`)) return jsonResponse(makeFullMatch(expiredId), { headers: rl });
        if (url.includes(`${retryId}_123456789.dem.bz2`)) {
          downloadAttempts += 1;
          if (downloadAttempts === 1) return new Response('service unavailable', { status: 503 });
          return binaryResponse(Buffer.from('BZh91AY&SYrecovered-demo'));
        }
        if (url.includes(`${expiredId}_123456789.dem.bz2`)) {
          return new Response('not found', { status: 404 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const run1 = await runCorpusCollect(
        { out, source: 'pro', max: 5, days: 14, minRank: 60, reserve: 400 },
        {
          fetchImpl: makeFetch() as any,
          extractImpl: async ({ matchId }) => ({ ok: true, match_id: matchId, trace_version: 4 }),
          buildTraceImpl: (async (_d: string, meta: any) => ({ ...fixtureTrace, match_id: meta.match_id })) as any,
          sleepImpl: async () => {},
          now: () => NOW_MS,
          workRoot,
          paceMs: 0,
          maxDiscoveryPages: 1,
        },
      );
      expect(run1.dry_run).toBe(false);
      if (run1.dry_run) throw new Error('expected non-dry-run');
      expect(run1.collected_count).toBe(0);
      expect(run1.skipped_in_run).toEqual({ transient_download_error: 1, replay_expired: 1 });

      const m1 = await readManifest(join(out, 'manifest.json'));
      // Transient 503 must NOT be permanently recorded in manifest.skipped; permanent 404 must be.
      expect(m1.skipped[String(retryId)]).toBeUndefined();
      expect(m1.skipped[String(expiredId)]?.reason).toBe('replay_expired');

      // Rerun retries retryId and collects it, while keeping expiredId skipped
      const run2 = await runCorpusCollect(
        { out, source: 'pro', max: 5, days: 14, minRank: 60, reserve: 400 },
        {
          fetchImpl: makeFetch() as any,
          extractImpl: async ({ matchId }) => ({ ok: true, match_id: matchId, trace_version: 4 }),
          buildTraceImpl: (async (_d: string, meta: any) => ({ ...fixtureTrace, match_id: meta.match_id })) as any,
          sleepImpl: async () => {},
          now: () => NOW_MS,
          workRoot,
          paceMs: 0,
          maxDiscoveryPages: 1,
        },
      );
      expect(run2.dry_run).toBe(false);
      if (run2.dry_run) throw new Error('expected non-dry-run');
      expect(run2.collected_ids).toEqual([retryId]);
      expect(run2.total_collected).toBe(1);
      expect(run2.total_skipped).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('retries unsynced local GCS uploads on rerun before skipping already-collected matches', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corpus-gcs-resync-'));
    const out = join(root, 'out');
    const workRoot = join(root, 'work');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(workRoot, { recursive: true });

      const id = 9110000801;
      const gcsPrefix = 'gs://test-bucket/agent/corpus/7.42';

      const makeFetch = () => vi.fn(async (url: string) => {
        const rl = { 'x-rate-limit-remaining-minute': '50', 'x-rate-limit-remaining-day': '1500' };
        if (url.includes('/proMatches')) {
          return jsonResponse([{ match_id: id, start_time: RECENT_START, duration: 2400 }], { headers: rl });
        }
        if (url.includes(`/matches/${id}`)) return jsonResponse(makeFullMatch(id), { headers: rl });
        if (url.includes(`${id}_123456789.dem.bz2`)) return binaryResponse(Buffer.from('BZh91AY&SYgcs-demo'));
        throw new Error(`Unexpected URL: ${url}`);
      });

      // Run 1: GCS copy fails -> local files kept, gcs_synced=false, remote manifest NOT published
      const copies1: string[] = [];
      const run1 = await runCorpusCollect(
        { out, source: 'pro', max: 5, days: 14, minRank: 60, reserve: 400, gcs: gcsPrefix },
        {
          fetchImpl: makeFetch() as any,
          extractImpl: async ({ matchId }) => ({ ok: true, match_id: matchId, trace_version: 4 }),
          buildTraceImpl: (async (_d: string, meta: any) => ({ ...fixtureTrace, match_id: meta.match_id })) as any,
          gcsCopyImpl: async (_local, remote) => {
            copies1.push(remote);
            throw new Error('gcs_transient_unavailable');
          },
          sleepImpl: async () => {},
          now: () => NOW_MS,
          workRoot,
          paceMs: 0,
          maxDiscoveryPages: 1,
        },
      );
      expect(run1.dry_run).toBe(false);
      if (run1.dry_run) throw new Error('expected non-dry-run');
      expect(run1.collected_ids).toEqual([id]);
      expect(run1.gcs_errors?.length).toBe(1);
      expect(copies1.some((r) => r.endsWith('/manifest.json'))).toBe(false);
      const m1 = await readManifest(join(out, 'manifest.json'));
      expect(m1.collected[String(id)].gcs_synced).toBe(false);

      // Run 2: GCS recovers -> retries local files without re-downloading replay, marks gcs_synced=true, publishes manifest
      const copies2: string[] = [];
      const fetch2 = makeFetch();
      const run2 = await runCorpusCollect(
        { out, source: 'pro', max: 5, days: 14, minRank: 60, reserve: 400, gcs: gcsPrefix },
        {
          fetchImpl: fetch2 as any,
          extractImpl: vi.fn(),
          buildTraceImpl: vi.fn() as any,
          gcsCopyImpl: async (_local, remote) => { copies2.push(remote); },
          sleepImpl: async () => {},
          now: () => NOW_MS,
          workRoot,
          paceMs: 0,
          maxDiscoveryPages: 1,
        },
      );
      expect(run2.dry_run).toBe(false);
      if (run2.dry_run) throw new Error('expected non-dry-run');
      expect(run2.collected_count).toBe(0);
      expect(run2.gcs_resynced_count).toBe(1);
      expect(run2.gcs_errors).toEqual([]);
      expect(fetch2.mock.calls.some(([u]) => String(u).includes('/matches/') || String(u).includes('.dem.bz2'))).toBe(false);
      expect(copies2).toEqual([
        `${gcsPrefix}/traces/${id}.trace.json.gz`,
        `${gcsPrefix}/matches/${id}.json`,
        `${gcsPrefix}/manifest.json`,
      ]);
      const m2 = await readManifest(join(out, 'manifest.json'));
      expect(m2.collected[String(id)].gcs_synced).toBe(true);
      expect(m2.gcs_manifest_synced).toBe(true);

      // Run 3: when files already succeeded on Run 1 but ONLY manifest.json upload failed, a resumed run with 0 new matches retries manifest.json!
      const out2 = join(root, 'out-manifest-retry');
      let failManifestOnce = true;
      const copiesA: string[] = [];
      const runA = await runCorpusCollect(
        { out: out2, source: 'pro', max: 5, days: 14, minRank: 60, reserve: 400, gcs: gcsPrefix },
        {
          fetchImpl: makeFetch() as any,
          extractImpl: async ({ matchId }) => ({ ok: true, match_id: matchId, trace_version: 4 }),
          buildTraceImpl: (async (_d: string, meta: any) => ({ ...fixtureTrace, match_id: meta.match_id })) as any,
          gcsCopyImpl: async (_local, remote) => {
            copiesA.push(remote);
            if (failManifestOnce && remote.endsWith('/manifest.json')) {
              failManifestOnce = false;
              throw new Error('manifest_upload_transient_err');
            }
          },
          sleepImpl: async () => {},
          now: () => NOW_MS,
          workRoot,
          paceMs: 0,
          maxDiscoveryPages: 1,
        },
      );
      expect(runA.dry_run).toBe(false);
      if (runA.dry_run) throw new Error('expected non-dry-run');
      expect(runA.gcs_errors).toEqual([{ match_id: null, error: 'manifest_upload_transient_err' }]);
      const mA = await readManifest(join(out2, 'manifest.json'));
      expect(mA.collected[String(id)].gcs_synced).toBe(true);
      expect(mA.gcs_manifest_synced).toBe(false);

      const copiesB: string[] = [];
      const runB = await runCorpusCollect(
        { out: out2, source: 'pro', max: 5, days: 14, minRank: 60, reserve: 400, gcs: gcsPrefix },
        {
          fetchImpl: makeFetch() as any,
          extractImpl: vi.fn(),
          buildTraceImpl: vi.fn() as any,
          gcsCopyImpl: async (_local, remote) => { copiesB.push(remote); },
          sleepImpl: async () => {},
          now: () => NOW_MS,
          workRoot,
          paceMs: 0,
          maxDiscoveryPages: 1,
        },
      );
      expect(runB.dry_run).toBe(false);
      if (runB.dry_run) throw new Error('expected non-dry-run');
      expect(runB.collected_count).toBe(0);
      expect(runB.gcs_errors).toEqual([]);
      expect(copiesB).toEqual([`${gcsPrefix}/manifest.json`]);
      const mB = await readManifest(join(out2, 'manifest.json'));
      expect(mB.gcs_manifest_synced).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
