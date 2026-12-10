import { describe, it, expect } from 'vitest';
import {
  ANALYTICS_EVENTS,
  validateAnalyticsEvent,
  sanitizeAnalyticsProps,
  normalizeAnalyticsAnonId,
  createAnalyticsRateLimiter,
} from '../../lib/analyticsEvents.js';

describe('validateAnalyticsEvent', () => {
  it('accepts every whitelisted event and keeps only allowlisted props', () => {
    const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ['review_viewed', { matchId: '8985182860', extra: 'x' }, { matchId: '8985182860' }],
      ['followup_clicked', { kind: 'preset', position: 2 }, { kind: 'preset' }],
      ['fakedoor_clicked', { kind: 'steam_autoreview' }, { kind: 'steam_autoreview' }],
      ['return_visit', { kind: 'preset' }, {}],
      ['report_shared', { target: 'team', method: 'copy', matchId: '9091400302', who: 'x' }, { target: 'team', method: 'copy', matchId: '9091400302' }],
      ['match_opened', { matchId: '9100904020', lang: 'zh', has_trace: false, url: '/r/x' }, { matchId: '9100904020', lang: 'zh' }],
      ['review_ready', { matchId: '9100904020', lang: 'en', hero: 'beastmaster', own: true }, { matchId: '9100904020', lang: 'en', hero: 'beastmaster' }],
      ['review_requested', { matchId: '9100904020', lang: 'en', hero: 'beastmaster', step: 'parse', plan: true, ip: '1.2.3.4' }, { matchId: '9100904020', lang: 'en', hero: 'beastmaster', step: 'parse', plan: true }],
      ['review_refused', { matchId: '9100904020', reason: 'rate', waits: true }, { matchId: '9100904020', reason: 'rate', waits: true }],
      ['own_model_cta', { where: 'refused', to: 'dsh', daily: true, matchId: '9100904020' }, { where: 'refused', to: 'dsh', daily: true }],
      ['arrived', { src: 'nga', page: 'match', url: '/r/1?src=nga' }, { src: 'nga', page: 'match' }],
      ['goal_set', { matchId: '9100904020', kind: 'hold_item', account: true, rules: 2, label: 'Blink' }, { matchId: '9100904020', kind: 'hold_item', account: true, rules: 2 }],
      ['goal_checked', { result: 'met', evidence: 'died twice' }, { result: 'met' }],
      ['goal_offered', { matchId: '9100904020', hero: 'axe' }, { matchId: '9100904020' }],
      ['goal_seen', { matchId: '9100904020', text: 'x' }, { matchId: '9100904020' }],
      ['review_failed', { matchId: '8604512648', lang: 'en', hero: 'sven', stage: 'parse', reason: 'replay_gone', final: true, message: 'free text' }, { matchId: '8604512648', lang: 'en', hero: 'sven', stage: 'parse', reason: 'replay_gone', final: true }],
      ['goal_check_requested', { matchId: '9100999997', lang: 'en', hero: 'beastmaster', note: 'free text' }, { matchId: '9100999997', lang: 'en', hero: 'beastmaster' }],
      ['ready_callback', { matchId: '9100904020', kind: 'granted', permission: 'granted' }, { matchId: '9100904020', kind: 'granted' }],
      ['chat_asked', { matchId: '9100904020', lang: 'zh', hero: 'queen_of_pain', question: 'why did I die' }, { matchId: '9100904020', lang: 'zh', hero: 'queen_of_pain' }],
      ['moment_played', { matchId: '9100904020', lang: 'zh', hero: 'beastmaster', t: 1825, fact: 'free text' }, { matchId: '9100904020', lang: 'zh', hero: 'beastmaster' }],
      ['finding_rated', { matchId: '9100904020', lang: 'zh', hero: 'beastmaster', rating: 'wrong', first: true, title: 'free text', reason: 'fact' }, { matchId: '9100904020', lang: 'zh', hero: 'beastmaster', rating: 'wrong', first: true }],
      ['focus_pinned', { matchId: '9100904020', lang: 'zh', hero: 'beastmaster', domain: 'fight_positioning_and_spells', title: 'free text' }, { matchId: '9100904020', lang: 'zh', hero: 'beastmaster', domain: 'fight_positioning_and_spells' }],
      ['focus_checked', { matchId: '9100904021', lang: 'en', hero: 'axe', domain: 'item_timing_and_answer', verdict: 'practiced', commentary: 'free text' }, { matchId: '9100904021', lang: 'en', hero: 'axe', domain: 'item_timing_and_answer', verdict: 'practiced' }],
      ['active_recall_picked', { matchId: '9100904020', lang: 'zh', hero: 'beastmaster', kind: 'plan', plan: 'push', note: 'free text' }, { matchId: '9100904020', lang: 'zh', hero: 'beastmaster', kind: 'plan', plan: 'push' }],
      ['pro_items_opened', { matchId: '9100904020', lang: 'en', hero: 'beastmaster', extra: 'nope' }, { matchId: '9100904020', lang: 'en', hero: 'beastmaster' }],
      ['team_audit_requested', { matchId: '9100904020', lang: 'zh', side: 'loser', tone: 'spicy', player: 'free text' }, { matchId: '9100904020', lang: 'zh', side: 'loser', tone: 'spicy' }],
      ['team_audit_ready', { matchId: '9100904020', lang: 'en', side: 'dire', tone: 'objective', cached: true, roast: 'free text' }, { matchId: '9100904020', lang: 'en', side: 'dire', tone: 'objective', cached: true }],
      ['team_audit_shared', { matchId: '9100904020', lang: 'ru', side: 'radiant', tone: 'spicy', method: 'copy', url: '/r/x' }, { matchId: '9100904020', lang: 'ru', side: 'radiant', tone: 'spicy', method: 'copy' }],
      ['byok_key_saved', { persist: false, key: ['sk', 'drop', '0'.repeat(12)].join('-') }, { persist: false }],
      ['byok_key_cleared', { key: ['sk', 'drop', '0'.repeat(12)].join('-') }, {}],
      ['page_view', { page: 'community', lang: 'zh', pathname: '/r/123' }, { page: 'community', lang: 'zh' }],
      ['dsh_activity', { action: 'review', lang: 'en', secret: 'nope' }, { action: 'review', lang: 'en' }],
    ];
    expect(cases.map((c) => c[0]).sort()).toEqual([...ANALYTICS_EVENTS].sort());
    // review_failed's reason is a word the server made, never text: anything else is dropped.
    for (const reason of ['Replay Gone', 'replay gone', '', 'a'.repeat(41), '1x', 42]) expect([reason, (validateAnalyticsEvent({ event: 'review_failed', props: { stage: 'parse', reason } }) as any).props]).toEqual([reason, { stage: 'parse' }]);
    expect((validateAnalyticsEvent({ event: 'review_failed', props: { stage: 'chat', reason: 'x' } }) as any).props).toEqual({ reason: 'x' });
    // A rating is one of the three; anything else is dropped, not counted.
    expect(validateAnalyticsEvent({ event: 'finding_rated', props: { matchId: '9100904020', rating: 'excellent' } })).toMatchObject({ ok: true, props: { matchId: '9100904020' } });
    // Share target accepts team / self / summary / poster only; arbitrary text is dropped.
    expect(validateAnalyticsEvent({ event: 'own_model_cta', props: { where: 'refused', to: 'grok', daily: true } })).toMatchObject({ ok: true, props: { where: 'refused', to: 'grok', daily: true } });
    expect(validateAnalyticsEvent({ event: 'report_shared', props: { target: 'summary', method: 'copy', matchId: '9100904020' } })).toMatchObject({ ok: true, props: { target: 'summary', method: 'copy', matchId: '9100904020' } });
    expect(validateAnalyticsEvent({ event: 'report_shared', props: { target: 'poster', method: 'download', matchId: '9100904020' } })).toMatchObject({ ok: true, props: { target: 'poster', method: 'download', matchId: '9100904020' } });
    expect(validateAnalyticsEvent({ event: 'report_shared', props: { target: 'custom text', method: 'copy', matchId: '9100904020' } })).toMatchObject({ ok: true, props: { method: 'copy', matchId: '9100904020' } });
    // How a match page was arrived at: a shared link's ref, and no other value.
    expect(validateAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020', lang: 'en', ref: 'team' } })).toMatchObject({ ok: true, props: { matchId: '9100904020', lang: 'en', ref: 'team' } });
    expect(validateAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020', lang: 'en', ref: 'newsletter' } })).toMatchObject({ ok: true, props: { matchId: '9100904020', lang: 'en' } });
    // A community source is one of a fixed list; anything else (free text, a URL) is dropped.
    expect(validateAnalyticsEvent({ event: 'match_opened', props: { matchId: '9100904020', lang: 'zh', src: 'xhh' } })).toMatchObject({ ok: true, props: { matchId: '9100904020', lang: 'zh', src: 'xhh' } });
    for (const src of ['NGA帖子', 'https://bbs.nga.cn/x', 'someone']) {
      expect(validateAnalyticsEvent({ event: 'arrived', props: { src, page: 'home' } })).toMatchObject({ ok: true, props: { page: 'home' } });
    }
    for (const [event, props, expected] of cases) {
      expect(validateAnalyticsEvent({ event, props, anonId: 'anon_123e4567-e89b-42d3-a456-426614174000' })).toEqual({
        ok: true, event, props: expected, anonId: 'anon_123e4567-e89b-42d3-a456-426614174000',
      });
    }
  });

  it('accepts a bare event without props or anonId', () => {
    expect(validateAnalyticsEvent({ event: 'review_viewed' })).toEqual({
      ok: true,
      event: 'review_viewed',
      props: {},
      anonId: null,
    });
  });

  it('rejects non-object bodies and unknown or missing events', () => {
    expect(validateAnalyticsEvent(null)).toEqual({ ok: false, error: 'invalid_body' });
    expect(validateAnalyticsEvent('review_viewed' as never)).toEqual({ ok: false, error: 'invalid_body' });
    expect(validateAnalyticsEvent([1, 2] as never)).toEqual({ ok: false, error: 'invalid_body' });
    expect(validateAnalyticsEvent({})).toEqual({ ok: false, error: 'invalid_event' });
    expect(validateAnalyticsEvent({ event: 'page_viewed' })).toEqual({ ok: false, error: 'invalid_event' });
    expect(validateAnalyticsEvent({ event: ' review_viewed ' }).ok).toBe(true);
  });

  it('defaults props to {} for non-object props', () => {
    const result = validateAnalyticsEvent({ event: 'return_visit', props: 'nope' as never });
    expect(result).toEqual({ ok: true, event: 'return_visit', props: {}, anonId: null });
  });
});

describe('sanitizeAnalyticsProps — PII and free-text stripping', () => {
  it('drops unknown keys (incl. PII key names) and non-allowlisted values', () => {
    expect(sanitizeAnalyticsProps({ 'alice@example.com': true, kind: 'preset' }, 'followup_clicked')).toEqual({ kind: 'preset' });
    expect(sanitizeAnalyticsProps({ kind: 'Why did we lose?' }, 'followup_clicked')).toEqual({});
    expect(sanitizeAnalyticsProps({ matchId: 8985182860 }, 'review_viewed')).toEqual({});
    expect(sanitizeAnalyticsProps({ matchId: 'abc' }, 'review_viewed')).toEqual({});
    expect(sanitizeAnalyticsProps({ kind: 'preset' }, 'unknown_event')).toEqual({});
  });

  it('returns {} for non-object props', () => {
    expect(sanitizeAnalyticsProps(null)).toEqual({});
    expect(sanitizeAnalyticsProps(undefined)).toEqual({});
    expect(sanitizeAnalyticsProps('preset' as never)).toEqual({});
    expect(sanitizeAnalyticsProps([] as never)).toEqual({});
  });
});

describe('normalizeAnalyticsAnonId', () => {
  it('keeps generated-format anon ids', () => {
    expect(normalizeAnalyticsAnonId('anon_123e4567-e89b-42d3-a456-426614174000')).toBe('anon_123e4567-e89b-42d3-a456-426614174000');
    expect(normalizeAnalyticsAnonId('  anon_lq2x9k1.abcd1234  ')).toBe('anon_lq2x9k1.abcd1234');
  });

  it('rejects identifier-shaped PII that is not the generated format', () => {
    expect(normalizeAnalyticsAnonId('13800138000')).toBeNull();
    expect(normalizeAnalyticsAnonId('192.168.1.10')).toBeNull();
    expect(normalizeAnalyticsAnonId('abc_123.DEF:xyz')).toBeNull();
    expect(normalizeAnalyticsAnonId('anon_alice')).toBeNull();
  });

  it('nulls out non-identifiers (PII, free text, oversized, non-strings)', () => {
    expect(normalizeAnalyticsAnonId('user@example.com')).toBeNull();
    expect(normalizeAnalyticsAnonId('some visitor id')).toBeNull();
    expect(normalizeAnalyticsAnonId('访客')).toBeNull();
    expect(normalizeAnalyticsAnonId('a'.repeat(65))).toBeNull();
    expect(normalizeAnalyticsAnonId('')).toBeNull();
    expect(normalizeAnalyticsAnonId(123 as never)).toBeNull();
    expect(normalizeAnalyticsAnonId(null)).toBeNull();
  });
});

describe('createAnalyticsRateLimiter', () => {
  const windowMs = 60 * 60 * 1000;

  it('allows up to the per-client limit and blocks after it', () => {
    let now = 0;
    const limiter = createAnalyticsRateLimiter({ limit: 3, globalLimit: 100, windowMs, now: () => now });
    expect(limiter.tryConsume('1.1.1.1', now)).toBe(true);
    now = 1000;
    expect(limiter.tryConsume('1.1.1.1', now)).toBe(true);
    now = 2000;
    expect(limiter.tryConsume('1.1.1.1', now)).toBe(true);
    now = 3000;
    expect(limiter.tryConsume('1.1.1.1', now)).toBe(false);
    // Rejected attempts do not consume budget.
    expect(limiter.tryConsume('1.1.1.1', now)).toBe(false);
    // Another client is unaffected.
    expect(limiter.tryConsume('2.2.2.2', now)).toBe(true);
  });

  it('recovers after the window slides past', () => {
    let now = 0;
    const limiter = createAnalyticsRateLimiter({ limit: 1, globalLimit: 100, windowMs, now: () => now });
    expect(limiter.tryConsume('1.1.1.1', now)).toBe(true);
    expect(limiter.tryConsume('1.1.1.1', windowMs - 1)).toBe(false);
    expect(limiter.tryConsume('1.1.1.1', windowMs + 1)).toBe(true);
  });

  it('enforces the global limit across all clients', () => {
    let now = 0;
    const limiter = createAnalyticsRateLimiter({ limit: 100, globalLimit: 2, windowMs, now: () => now });
    expect(limiter.tryConsume('1.1.1.1', now)).toBe(true);
    expect(limiter.tryConsume('2.2.2.2', now)).toBe(true);
    expect(limiter.tryConsume('3.3.3.3', now)).toBe(false);
  });
});

describe('review page funnel props', () => {
  it('a review seen on the agent page keeps its hero and language', () => {
    const props = { matchId: '9100904020', ui: 'agent', hero: 'beastmaster', lang: 'zh' };
    expect(sanitizeAnalyticsProps(props, 'review_viewed')).toEqual(props);
  });
  it('a hero is a key, never text a person typed', () => {
    for (const hero of ['Beast Master', 'a@b.com', 'beastmaster1', 'x', '1.2.3.4', 'npc_dota_hero_axe'.toUpperCase()]) {
      expect(sanitizeAnalyticsProps({ hero }, 'chat_asked')).toEqual({});
    }
    expect(sanitizeAnalyticsProps({ step: 'download', reason: 'other', plan: 'yes' }, 'review_requested')).toEqual({});
    expect(sanitizeAnalyticsProps({ reason: 'other', waits: 1 }, 'review_refused')).toEqual({});
  });
});

describe('v2 analytics props', () => {
  it('preserves the complete review metadata and existing match ID', () => {
    const props = { matchId: '9035042364', ui: 'v2', state: 'parsed', surface: 'web', lang: 'en', phrasing: 'template' };
    expect(sanitizeAnalyticsProps(props, 'review_viewed')).toEqual(props);
    for (const surface of ['web', 'api', 'cli', 'mcp', 'discord']) expect(sanitizeAnalyticsProps({ surface }, 'review_viewed')).toEqual({ surface });
    for (const state of ['parsed', 'unparsed', 'insufficient', 'needs_hero']) expect(sanitizeAnalyticsProps({ state }, 'review_viewed')).toEqual({ state });
    expect(sanitizeAnalyticsProps({ ui: 'v1', lang: 'zh', phrasing: 'llm' }, 'review_viewed')).toEqual({ ui: 'v1', lang: 'zh', phrasing: 'llm' });
    expect(sanitizeAnalyticsProps({ ui: 'agent', lang: 'es' }, 'review_viewed')).toEqual({ ui: 'agent', lang: 'es' });
    expect(sanitizeAnalyticsProps({ matchId: '9100904020', lang: 'es' }, 'match_opened')).toEqual({ matchId: '9100904020', lang: 'es' });
    expect(sanitizeAnalyticsProps({ ui: 'v3', state: 'bad', surface: 'email', lang: 'fr', phrasing: 'guess' }, 'review_viewed')).toEqual({});
  });
  it('accepts followup identifiers and booleans, never free text', () => {
    for (const followup_id of ['death_list', 'free']) for (const answerable of [true, false]) {
      const props = { kind: 'custom', followup_id, answerable };
      expect(sanitizeAnalyticsProps(props, 'followup_clicked')).toEqual(props);
    }
    expect(sanitizeAnalyticsProps({ followup_id: 'hello@example.com', answerable: 'true' }, 'followup_clicked')).toEqual({});
  });
  it('accepts both fake-door kinds and actions', () => {
    for (const kind of ['steam_autoreview', 'fakedoor_steam_autoreview']) for (const action of ['notify', 'dismiss']) {
      expect(sanitizeAnalyticsProps({ kind, action }, 'fakedoor_clicked')).toEqual({ kind, action });
    }
    expect(sanitizeAnalyticsProps({ kind: 'other', action: 'buy' }, 'fakedoor_clicked')).toEqual({});
  });
  it('accepts nonnegative integer days only', () => {
    for (const days_since_first of [0, 1, 365]) expect(sanitizeAnalyticsProps({ days_since_first }, 'return_visit')).toEqual({ days_since_first });
    for (const days_since_first of [-1, 1.5, Infinity, NaN, '1', true]) expect(sanitizeAnalyticsProps({ days_since_first }, 'return_visit')).toEqual({});
  });
});
