import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  BASELINE_SNAPSHOT_SCHEMA,
  baselineSnapshotStatus,
  extractBaselineSnapshot,
} from '../../lib/agent/review/baselineSnapshot.js';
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
          chapters: [
            { topic: 'draft', title: 'Draft', analysis: 'x', evidence: [{ refs: ['matchup:beastmaster:phantom_assassin'], fact: '51%' }] },
          ],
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
    // Only cited baseline refs are persisted in cited_records
    expect(Object.keys(snap.cited_records)).toEqual(['matchup:beastmaster:phantom_assassin']);
    expect(snap.cited_records['matchup:beastmaster:phantom_assassin']).toMatchObject({ in_public_games: { win_rate: 0.51 } });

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
            chapters: [
              { topic: 'midgame', title: 'Midgame', analysis: 'Lost the match.', evidence: [{ refs: ['overview'], fact: 'You had 11 deaths.' }] },
              { topic: 'skills_and_items', title: 'Items', analysis: 'Checked pro item choices.', evidence: [{ refs: ['pro_items:beastmaster'], fact: 'Pro items checked.' }] },
            ],
            game_plan: { main_reason: 'enemy_play', why: 'Phantom Assassin killed you 7 times.' },
            blind_spots: ['No vision data.'],
          },
        }],
        usage: { input: 80, output: 100 },
      };
    };

    const direct: any = await runDeepReview({ complete, trace, match, hero: 'beastmaster', lang: 'en' });
    expect(direct.status).toBe('ok');
    expect(direct.baseline_snapshot?.schema).toBe(BASELINE_SNAPSHOT_SCHEMA);
    expect(direct.baseline_snapshot?.cited_records?.['pro_items:beastmaster']).toBeTruthy();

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

  it('verifies data-refresh settle() does NOT auto-bump DEEP_REVIEW_PROMPT_VERSION in source', () => {
    const script = readFileSync(new URL('../../.github/scripts/data-refresh.cjs', import.meta.url), 'utf8');
    const settleBlock = script.slice(script.indexOf('function settle('), script.indexOf('function body('));
    expect(settleBlock).not.toContain('bumpReviewVersion(');
    expect(settleBlock).toContain('data_snapshots_changed');
  });
});
