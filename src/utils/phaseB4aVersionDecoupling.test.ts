import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  BASELINE_SNAPSHOT_SCHEMA,
  baselineSnapshotStatus,
  extractBaselineSnapshot,
  isBaselineRef,
  localizeBaselineRecord,
} from '../../lib/agent/review/baselineSnapshot.js';
import { createAgentHandlers } from '../../lib/agent/httpContract.js';
import { fetchEvidence } from '../agent/api';
import { DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/review/schema.js';
import { CHAT_PROMPT_VERSION, runChat } from '../../lib/agent/chat.js';
import { ADVISOR_PROMPT_VERSION, runAdvisor } from '../../lib/patch/advisor.js';
import { TEAM_AUDIT_PROMPT_VERSION } from '../../lib/agent/teamAudit.js';
import { runDeepReview } from '../../lib/agent/review/run.js';
import { createAgentService } from '../../lib/agent/service.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';

const trace = linkHeroNames(JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

describe('Phase B / PR-B4a: 3-layer version decoupling & baseline_snapshot persistence', () => {
  it('extracts compact baseline_snapshot from tool results and distinguishes recorded vs unrecorded legacy bundles', () => {
    const snap: any = extractBaselineSnapshot(
      [
        {
          name: 'match_baselines',
          args: { kind: 'matchup', hero: 'beastmaster', against: 'phantom_assassin' },
          result: {
            ref: 'matchup:beastmaster:phantom_assassin',
            hero: 'beastmaster',
            against: 'phantom_assassin',
            public_source: { patch: '7.42', weeks: { from: '2026-11-19', to: '2026-11-25' }, source: 'STRATZ' },
            pro_source: { since: '2026-06-01', games: 1200 },
            in_public_games: { win_rate: 0.51 },
          },
        },
        {
          name: 'draft_and_timing',
          args: { hero: 'beastmaster' },
          result: {
            draft: { ref: 'draft:beastmaster' },
            lineup_timing: { ref: 'lineup_timing', source: { patch: '7.42', source: 'STRATZ' }, my_team: [] },
          },
        },
      ],
      {
        matchBrief: { data_patch: { name: '7.42', exact: true } },
        review: {
          findings: [],
          game_plan: {
            main_reason: 'your_play',
            why: 'x',
            tempo_check: [
              { phase: 'early', should: 's', actual: 'x', evidence: [{ refs: ['matchup:beastmaster:phantom_assassin'], fact: '51%' }] },
            ],
          },
        },
        now: () => Date.parse('2026-12-05T12:00:00Z'),
      },
    );

    expect(snap.schema).toBe(BASELINE_SNAPSHOT_SCHEMA);
    expect(snap.recorded_at).toBe('2026-12-05');
    expect(snap.data_patch).toEqual({ name: '7.42', exact: true });
    expect(snap.sources.matchups_rank).toMatchObject({ patch: '7.42', source: 'STRATZ' });
    expect(snap.sources.matchups_pro).toMatchObject({ since: '2026-06-01', games: 1200 });
    expect(snap.sources.lineup_timing).toMatchObject({ patch: '7.42', source: 'STRATZ' });
    // Only cited baseline refs are persisted in cited_records (preserving full record shape)
    expect(Object.keys(snap.cited_records)).toEqual(['matchup:beastmaster:phantom_assassin']);
    expect(snap.cited_records['matchup:beastmaster:phantom_assassin']).toMatchObject({
      kind: 'matchup',
      record: { ref: 'matchup:beastmaster:phantom_assassin', in_public_games: { win_rate: 0.51 } },
    });

    expect(isBaselineRef('pro_items:beastmaster')).toBe(true);
    expect(isBaselineRef('build:beastmaster:phantom_assassin')).toBe(true);
    expect(isBaselineRef('draft:beastmaster')).toBe(true);
    expect(isBaselineRef('lane:beastmaster')).toBe(true);
    expect(isBaselineRef('spikes:beastmaster')).toBe(true);
    expect(isBaselineRef('od:lane:beastmaster')).toBe(true);
    expect(isBaselineRef('death:beastmaster:1')).toBe(false);

    expect(baselineSnapshotStatus({ baseline_snapshot: snap })).toBe('recorded');
    expect(baselineSnapshotStatus({})).toBe('not_recorded');
    expect(baselineSnapshotStatus({ baseline_snapshot: null })).toBe('not_recorded');
  });

  it('persists baseline_snapshot in runDeepReview + reviewRunner and marks legacy stored bundles baseline_snapshot_recorded: false', async () => {
    const blobs = new Map<string, any>();
    const docs = {
      get: async (k: string) => blobs.get(k) ?? null,
      put: async (k: string, v: any) => { blobs.set(k, v); },
      delete: async (k: string) => { blobs.delete(k); },
      list: async () => [...blobs.keys()],
    };
    let step = 0;
    const complete = async () => {
      step += 1;
      if (step === 1) {
        return {
          toolCalls: [{ id: 'c1', name: 'match_baselines', args: { kind: 'pro_items', hero: 'beastmaster' } }],
          usage: { input: 60, output: 15 },
        };
      }
      return {
        toolCalls: [{
          id: 's1',
          name: 'submit_review',
          args: {
            verdict: 'You had 11 deaths, 7 to Phantom Assassin.',
            highlights: [],
            findings: [],
            game_plan: {
              main_reason: 'enemy_play',
              why: 'Phantom Assassin killed you 7 times.',
              tempo_check: [
                { phase: 'mid', should: 'Reduce deaths.', actual: 'Lost the match.', evidence: [{ refs: ['overview'], fact: 'You had 11 deaths.' }] },
                { phase: 'late', should: 'Follow pro build.', actual: 'Checked pro item choices.', evidence: [{ refs: ['pro_items:beastmaster'], fact: 'Pro items checked.' }] },
              ],
            },
            blind_spots: ['No vision data.'],
          },
        }],
        usage: { input: 80, output: 100 },
      };
    };

    const direct: any = await runDeepReview({ complete, trace, match, hero: 'beastmaster', lang: 'en' });
    expect(direct.status).toBe('ok');
    expect(direct.baseline_snapshot?.schema).toBe(BASELINE_SNAPSHOT_SCHEMA);
    const proEntry = direct.baseline_snapshot?.cited_records?.['pro_items:beastmaster'];
    expect(proEntry?.kind).toBe('pro_items');
    // Codex P1 regression guard: counter-item table & provenance are preserved losslessly (never truncated by an allowlist).
    expect(Array.isArray(proEntry?.record?.built_more_against_these_enemies)).toBe(true);
    expect(proEntry.record.built_more_against_these_enemies.length).toBeGreaterThan(0);
    expect(proEntry?.record?.against_source).toBeTruthy();

    // Service persists baseline_snapshot and reports baseline_snapshot_recorded: true
    step = 0;
    const svc: any = createAgentService({
      traces: { get: async () => trace },
      getMatchDetail: async () => match,
      docs,
      complete,
    });
    await svc.start(9100904020, 'beastmaster', 'en');
    for (let i = 0; i < 40; i += 1) {
      const st = await svc.status(9100904020, 'beastmaster', 'en');
      if (st.status === 'ready') {
        expect(st.baseline_snapshot_recorded).toBe(true);
        expect(st.baseline_snapshot?.schema).toBe(BASELINE_SNAPSHOT_SCHEMA);
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    const storedKey = [...blobs.keys()].find((k) => k.endsWith('.review.json'))!;
    expect(blobs.get(storedKey).baseline_snapshot?.schema).toBe(BASELINE_SNAPSHOT_SCHEMA);

    // Codex P1 regression guard: service.evidence() serves persisted baseline_snapshot.cited_records[ref]
    // instead of recomputing from newly deployed rolling baseline files.
    const storedWithSentinel = structuredClone(blobs.get(storedKey));
    storedWithSentinel.baseline_snapshot.cited_records['pro_items:beastmaster'].record.against_source = {
      ...storedWithSentinel.baseline_snapshot.cited_records['pro_items:beastmaster'].record.against_source,
      sentinel_snapshot_stamp: '2026-11-01-archived',
    };
    blobs.set(storedKey, storedWithSentinel);

    const ev: any = await svc.evidence(9100904020, 'beastmaster', 'en', 'pro_items:beastmaster');
    expect(ev.status).toBe('ok');
    expect(ev.baseline_snapshot).toBe(true);
    expect(ev.kind).toBe('pro_items');
    expect(ev.record.against_source?.sentinel_snapshot_stamp).toBe('2026-11-01-archived');
    expect(Array.isArray(ev.record.built_more_against_these_enemies)).toBe(true);
    expect(ev.names?.beastmaster).toBe('Beastmaster');

    // Translated review in the same bundle also serves persisted baseline_snapshot with target-language names & localized labels
    const zhBundle = structuredClone(storedWithSentinel);
    zhBundle.review = { ...zhBundle.review, lang: 'zh' };
    zhBundle.reviews = { ...zhBundle.reviews, zh: zhBundle.review };
    zhBundle.baseline_snapshot.cited_records['pro_items:beastmaster'].record.public_items_in_this_bracket = {
      bracket: 'la',
      bracket_name: 'Legend–Ancient',
      role_group: 'position_3',
      role_name: 'Pos 3 (offlane)',
      games: 1234,
    };
    blobs.set(storedKey.replace('.en.', '.zh.'), zhBundle);
    const evZh: any = await svc.evidence(9100904020, 'beastmaster', 'zh', 'pro_items:beastmaster');
    expect(evZh.status).toBe('ok');
    expect(evZh.baseline_snapshot).toBe(true);
    expect(evZh.record.against_source?.sentinel_snapshot_stamp).toBe('2026-11-01-archived');
    expect(evZh.names?.beastmaster).toBe('兽王');
    // Codex P2 regression guard: display labels re-localize to target language while numbers stay archived.
    expect(evZh.record.public_items_in_this_bracket.bracket_name).toBe('传奇–万古');
    expect(evZh.record.public_items_in_this_bracket.role_name).toBe('3 号位（劣势路）');
    expect(evZh.record.public_items_in_this_bracket.games).toBe(1234);

    // Direct localizeBaselineRecord check for Chinese -> English lineup_timing & draft labels
    const enLocalized: any = localizeBaselineRecord(
      {
        bracket: 'all',
        bracket_name: '全部分段',
        nested: { bracket: '传奇–万古', role_group: 'position_1', role_name: '1 号位（一号位核心）', wr: 0.54 },
      },
      'en',
    );
    expect(enLocalized.bracket_name).toBe('all brackets');
    expect(enLocalized.nested.bracket).toBe('Legend–Ancient');
    expect(enLocalized.nested.role_name).toBe('Pos 1 (carry)');
    expect(enLocalized.nested.wr).toBe(0.54);

    // Codex P1 regression guard: BYOK review returns browser-local baseline_snapshot with names,
    // and snapshot='live' bypasses stored cloud bundles so BYOK evidence never leaks older cloud baselines.
    step = 0;
    const byokOut: any = await svc.reviewByok({
      matchId: 9100904020,
      hero: 'beastmaster',
      lang: 'en',
      complete,
    });
    expect(byokOut.status).toBe('ready');
    expect(byokOut.byok).toBe(true);
    expect(byokOut.baseline_snapshot_recorded).toBe(true);
    expect(byokOut.baseline_snapshot?.cited_records?.['pro_items:beastmaster']?.record?.built_more_against_these_enemies?.length).toBeGreaterThan(0);
    expect(byokOut.baseline_snapshot?.cited_records?.['pro_items:beastmaster']?.names?.beastmaster).toBe('Beastmaster');

    // `snapshot=live` bypasses the mutated stored cloud sentinel completely
    const handlers = createAgentHandlers({ service: svc });
    const liveHttpEv: any = await handlers.evidence('9100904020', {
      hero: 'beastmaster',
      lang: 'en',
      ref: 'pro_items:beastmaster',
      snapshot: 'live',
    });
    expect(liveHttpEv.status).toBe(200);
    expect(liveHttpEv.body.baseline_snapshot).toBeUndefined();
    expect(liveHttpEv.body.record.against_source?.sentinel_snapshot_stamp).toBeUndefined();

    // Browser-local BYOK fetchEvidence resolves cited baseline refs directly from localSnapshot (zero cloud leakage)
    const localEv = await fetchEvidence('9100904020', 'beastmaster', 'en', 'pro_items:beastmaster', {
      snapshot: 'live',
      localSnapshot: byokOut.baseline_snapshot,
    });
    expect(localEv.ref).toBe('pro_items:beastmaster');
    expect(localEv.record?.against_source?.sentinel_snapshot_stamp).toBeUndefined();
    expect(Array.isArray(localEv.record?.built_more_against_these_enemies)).toBe(true);
    expect(localEv.names?.beastmaster).toBe('Beastmaster');

    // HTTP contract forwards optional version/plan/focus_fight cleanly to service.evidence
    const httpEv: any = await handlers.evidence('9100904020', {
      hero: 'beastmaster',
      lang: 'en',
      ref: 'pro_items:beastmaster',
      version: String(DEEP_REVIEW_PROMPT_VERSION),
    });
    expect(httpEv.status).toBe(200);
    expect(httpEv.body.baseline_snapshot).toBe(true);
    expect(httpEv.body.record.against_source?.sentinel_snapshot_stamp).toBe('2026-11-01-archived');

    // Legacy stored bundle without baseline_snapshot explicitly reports baseline_snapshot_recorded: false (unknown != today's numbers)
    const legacy = { ...blobs.get(storedKey) };
    delete legacy.baseline_snapshot;
    blobs.set(storedKey, legacy);
    const freshSvc: any = createAgentService({
      traces: { get: async () => trace },
      getMatchDetail: async () => match,
      docs,
      complete: null,
    });
    const legacyStatus = await freshSvc.status(9100904020, 'beastmaster', 'en');
    expect(legacyStatus.status).toBe('ready');
    expect(legacyStatus.baseline_snapshot_recorded).toBe(false);
    expect(legacyStatus.baseline_snapshot).toBeUndefined();
  });

  it('exposes independent prompt versions for Deep Review, Chat, Patch Advisor, and Team Audit', async () => {
    expect(Number.isInteger(DEEP_REVIEW_PROMPT_VERSION) && DEEP_REVIEW_PROMPT_VERSION >= 145).toBe(true);
    expect(Number.isInteger(CHAT_PROMPT_VERSION) && CHAT_PROMPT_VERSION >= 1).toBe(true);
    expect(Number.isInteger(ADVISOR_PROMPT_VERSION) && ADVISOR_PROMPT_VERSION >= 1).toBe(true);
    expect(Number.isInteger(TEAM_AUDIT_PROMPT_VERSION) && TEAM_AUDIT_PROMPT_VERSION >= 1).toBe(true);

    const chatRes: any = await runChat({
      trace,
      match,
      hero: 'beastmaster',
      lang: 'en',
      question: 'How many times did I die?',
      complete: async () => ({ text: 'You died 11 times.', toolCalls: [] }),
    });
    expect(chatRes.status).toBe('ok');
    expect(chatRes.prompt_version).toBe(CHAT_PROMPT_VERSION);

    const advRes: any = await runAdvisor({
      question: 'What patch is this?',
      lang: 'en',
      complete: async () => ({ text: 'This covers the current patch.', toolCalls: [] }),
    });
    expect(advRes.status).toBe('ok');
    expect(advRes.prompt_version).toBe(ADVISOR_PROMPT_VERSION);
  });

  it('verifies data-refresh settle() bumps only on PATCH_CONTRACT_DATA, never on ROLLING_BASELINE_DATA', () => {
    const script = readFileSync(new URL('../../.github/scripts/data-refresh.cjs', import.meta.url), 'utf8');
    const settleBlock = script.slice(script.indexOf('function settle('), script.indexOf('function body('));
    expect(settleBlock).toContain('baseline_snapshots_changed');
    expect(settleBlock).toContain('patch_contract_changed');
    expect(settleBlock).toContain('if (report.patch_contract_changed.length) report.review_version = bumpReviewVersion();');
  });
});
