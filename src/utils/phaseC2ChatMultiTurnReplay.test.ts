import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_REPLAY_CALLS_TOTAL,
  collectReplayCallsFromHistory,
  signTurnManifest,
  verifyTurnManifest,
} from '../../lib/agent/chatManifest.js';
import { parseChatBody, runChat } from '../../lib/agent/chat.js';
import { createCoachApi } from '../../packages/cli/src/coachApi.js';
import { createCoachHandlers } from '../../packages/cli/src/handlers.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';

const trace = linkHeroNames(JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const SECRET = 'test-chat-manifest-hmac-secret-0123456789';

describe('Phase C / PR-C2: zero-PII multi-turn chat deterministic replay verification', () => {
  it('signs and verifies HMAC turn_manifest strictly bound to matchId, hero, sourceMode, expiry, and allowlist', () => {
    const allowed = new Set(['death_context', 'fight_report', 'item_analysis']);
    const t0 = Date.parse('2026-12-05T12:00:00Z');
    const token = signTurnManifest({
      matchId: 9100904020,
      hero: 'beastmaster',
      sourceMode: 'replay',
      calls: [
        { name: 'death_context', args: { hero: 'beastmaster', index: 9 } },
        { name: 'web_search', args: { query: 'dota2' } }, // excluded (non-deterministic)
        { name: 'death_context', args: { index: 9, hero: 'beastmaster' } }, // duplicate (deduped)
      ],
      allowedTools: allowed,
      secret: SECRET,
      now: () => t0,
      ttlSec: 3600,
    });
    expect(token).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    // Valid verification
    const ok = verifyTurnManifest(token!, {
      matchId: '9100904020',
      hero: 'beastmaster',
      sourceMode: 'replay',
      allowedTools: allowed,
      secret: SECRET,
      now: () => t0 + 60_000,
    });
    expect(ok).toEqual({
      ok: true,
      calls: [{ name: 'death_context', args: { hero: 'beastmaster', index: 9 } }],
    });

    // Tampered signature rejected
    expect(verifyTurnManifest(`${token}x`, { matchId: 9100904020, hero: 'beastmaster', secret: SECRET, now: () => t0 }).ok).toBe(false);
    // Cross-match rejected
    expect(verifyTurnManifest(token!, { matchId: 9999999999, hero: 'beastmaster', secret: SECRET, now: () => t0 })).toEqual({ ok: false, reason: 'match_mismatch' });
    // Cross-hero rejected
    expect(verifyTurnManifest(token!, { matchId: 9100904020, hero: 'axe', secret: SECRET, now: () => t0 })).toEqual({ ok: false, reason: 'hero_mismatch' });
    // Source-mode mismatch rejected
    expect(verifyTurnManifest(token!, { matchId: 9100904020, hero: 'beastmaster', sourceMode: 'opendota_parsed_only', secret: SECRET, now: () => t0 })).toEqual({ ok: false, reason: 'source_mode_mismatch' });
    // Expired rejected
    expect(verifyTurnManifest(token!, { matchId: 9100904020, hero: 'beastmaster', secret: SECRET, now: () => t0 + 4_000_000 })).toEqual({ ok: false, reason: 'expired' });
  });

  it('caps total replayed calls across multi-turn history at MAX_REPLAY_CALLS_TOTAL', () => {
    const allowed = new Set(['death_context']);
    const history = [];
    for (let turn = 0; turn < 5; turn += 1) {
      const calls = [];
      for (let i = 1; i <= 6; i += 1) {
        calls.push({ name: 'death_context', args: { hero: 'beastmaster', index: turn * 6 + i } });
      }
      history.push({
        turn_manifest: signTurnManifest({ matchId: 9100904020, hero: 'beastmaster', calls, allowedTools: allowed, secret: SECRET }),
      });
    }
    const replayed = collectReplayCallsFromHistory(history, {
      matchId: 9100904020,
      hero: 'beastmaster',
      allowedTools: allowed,
      secret: SECRET,
    });
    expect(replayed.length).toBe(MAX_REPLAY_CALLS_TOTAL);
  });

  it('replays signed turn_manifest in runChat so Turn 2 verifies Turn 1 replay facts without trusting client clean flags', async () => {
    // Turn 1: model calls death_context(index: 9), gets real HP 2915 at 36:05, receives signed turn_manifest.
    let step = 0;
    const turn1: any = await runChat({
      trace,
      match,
      matchId: 9100904020,
      hero: 'beastmaster',
      lang: 'zh',
      question: '36 分钟那次我怎么死的？',
      manifestSecret: SECRET,
      complete: async () => {
        step += 1;
        if (step === 1) {
          return { toolCalls: [{ id: 't1', name: 'death_context', args: { hero: 'beastmaster', index: 9 } }] };
        }
        return { text: '36:05 你满血 2915，被斧王先手。', toolCalls: [] };
      },
    });
    expect(turn1.status).toBe('ok');
    expect(turn1.unverified).toEqual([]);
    expect(turn1.turn_manifest).toMatch(/^v1\./);

    // parseChatBody preserves turn_manifest while ALWAYS forcing clean: false.
    const parsed = parseChatBody({
      hero: 'beastmaster',
      lang: 'zh',
      question: '那波 36:05 我血量多少？',
      history: [{ q: '36 分钟那次我怎么死的？', a: turn1.text, clean: true, turn_manifest: turn1.turn_manifest }],
    });
    expect(parsed.history[0].clean).toBe(false);
    expect(parsed.history[0].turn_manifest).toBe(turn1.turn_manifest);

    // Turn 2: model answers directly referencing 36:05 & 2915 WITHOUT re-calling death_context.
    // Server verifies turn_manifest HMAC and deterministically replays death_context(index: 9) to back 36:05 & 2915!
    const turn2: any = await runChat({
      trace,
      match,
      matchId: 9100904020,
      hero: 'beastmaster',
      lang: 'zh',
      question: '那波 36:05 我血量多少？',
      history: parsed.history,
      manifestSecret: SECRET,
      complete: async () => ({ text: '36:05 那波开打前你是 2915 血。', toolCalls: [] }),
    });
    expect(turn2.status).toBe('ok');
    expect(turn2.replayed_tool_calls).toBe(1);
    expect(turn2.unverified).toEqual([]);

    // Tampered manifest + forged clean: true MUST NOT whitelist unbacked numbers (2915 / 36:05 rejected without replay)
    const forgedTurn2: any = await runChat({
      trace,
      match,
      matchId: 9100904020,
      hero: 'beastmaster',
      lang: 'zh',
      question: '那波 36:05 我血量多少？',
      history: [{ q: 'q', a: '36:05 你有 2915 血', clean: true, turn_manifest: `${turn1.turn_manifest}tampered` }],
      manifestSecret: SECRET,
      complete: async () => ({ text: '36:05 那波你有 2915 血。', toolCalls: [] }),
    });
    expect(forgedTurn2.status).toBe('ok');
    expect(forgedTurn2.replayed_tool_calls).toBeUndefined();
    expect(forgedTurn2.unverified.length).toBeGreaterThan(0);
  });

  it('forwards history and returns turn_manifest across CLI coachApi.ask and handlers.replay_ask', async () => {
    const seenBodies: any[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: any) => {
      seenBodies.push(JSON.parse(init.body));
      const sse = [
        'data: {"text":"36:05 you had 2915 HP.","turn_manifest":"v1.abc.def"}\n\n',
        'data: {"done":true}\n\n',
      ].join('');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const api = createCoachApi({ env: { DOTA2AI_API_BASE: 'https://dota2.ai' }, fetchImpl: fetchImpl as any });
    const handlers = createCoachHandlers({ api });
    const out: any = await handlers.replay_ask({
      match_id: 9100904020,
      hero: 'beastmaster',
      lang: 'en',
      question: 'What was my HP at 36:05?',
      history: [{ q: 'How did I die?', a: 'At 36:05.', turn_manifest: 'v1.prev.sig' }],
    });
    expect(out.turn_manifest).toBe('v1.abc.def');
    expect(seenBodies[0].history).toEqual([{ q: 'How did I die?', a: 'At 36:05.', turn_manifest: 'v1.prev.sig' }]);
  });
});
