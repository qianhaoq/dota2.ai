import { describe, expect, it, vi } from 'vitest';
import {
  chatPreconditionError,
  createAgentHandlers,
  heroOf,
  parseChatRequest,
  parseEvidenceQuery,
  parseFeedbackPostBody,
  parseMomentQuery,
  parseReviewPostBody,
  parseReviewQuery,
  parseTrackQuery,
} from '../../lib/agent/httpContract.js';

function fakeService(overrides: Record<string, any> = {}) {
  return {
    modelOf: (v: string) => (v === 'deepseek-chat' ? null : v === 'kimi' ? 'kimi' : false),
    availability: vi.fn(async () => ({ trace: true, can_parse: true, model_configured: true, heroes: [{ hero: 'axe' }] })),
    prepare: vi.fn(async () => ({ status: 'running', stage: 'downloading' })),
    status: vi.fn(async () => ({ status: 'none' })),
    start: vi.fn(async () => ({ status: 'running', steps: [] })),
    evidence: vi.fn(async () => ({ status: 'ok', kind: 'death', record: {} })),
    moment: vi.fn(async () => ({ status: 'ok', frames: [] })),
    track: vi.fn(async () => ({ status: 'ok', points: [] })),
    feedback: vi.fn(async () => ({ status: 'ok' })),
    ...overrides,
  };
}

describe('lib/agent/httpContract (shared Web & DSH contract)', () => {
  it('validates hero names, evidence/moment/track queries consistently', () => {
    expect(heroOf('axe')).toBe('axe');
    expect(heroOf('anti_mage')).toBe('anti_mage');
    expect(heroOf('123')).toBeNull();
    expect(heroOf('')).toBeNull();

    expect(parseEvidenceQuery({ hero: 'axe', ref: 'death:axe:1', lang: 'zh' })).toEqual({
      hero: 'axe',
      ref: 'death:axe:1',
      lang: 'zh',
    });
    const model43 = 'dsh.workbuddy-global.deepseek-v4_2e_1-flash';
    expect(model43).toHaveLength(43);
    expect(parseEvidenceQuery({ hero: 'axe', ref: 'death:axe:1', model: model43 })).toEqual({
      hero: 'axe',
      ref: 'death:axe:1',
      lang: 'en',
      model: model43,
    });
    const model64 = `dsh.${'a'.repeat(60)}`;
    expect(model64).toHaveLength(64);
    expect(parseEvidenceQuery({ hero: 'axe', ref: 'death:axe:1', model: model64 })).toEqual({
      hero: 'axe',
      ref: 'death:axe:1',
      lang: 'en',
      model: model64,
    });
    expect(parseEvidenceQuery({ hero: 'axe', ref: 'death:axe:1', model: `${model64}x` }).error).toMatchObject({
      status: 400,
      body: { code: 'invalid_model' },
    });
    expect(parseEvidenceQuery({ hero: 'axe', ref: 'death:axe:1', model: 'dsh.bad/model' }).error).toMatchObject({
      status: 400,
      body: { code: 'invalid_model' },
    });
    expect(parseEvidenceQuery({ hero: 'axe', ref: 'death:axe:1', model: 'dsh..bad' }).error).toMatchObject({
      status: 400,
      body: { code: 'invalid_model' },
    });
    expect(parseEvidenceQuery({ hero: 'axe' }).error?.status).toBe(400);

    expect(parseMomentQuery({ hero: 'axe', t: '120', to: '100' }).error?.status).toBe(400);
    expect(parseMomentQuery({ hero: 'axe', t: '120', to: '150' })).toEqual({
      hero: 'axe',
      t: 120,
      to: 150,
      lang: 'en',
    });

    expect(parseTrackQuery({ hero: 'axe', from: '300', to: '100' }).error?.status).toBe(400);
    expect(parseTrackQuery({ hero: 'axe', viewer: '123' }).error?.status).toBe(400);
    expect(parseTrackQuery({ hero: 'axe', from: '60', to: '120', viewer: 'lion' })).toEqual({
      hero: 'axe',
      viewer: 'lion',
      from: 60,
      to: 120,
      lang: 'en',
    });
  });

  it('rejects unknown model while silently ignoring legacy plan/focus_fight params', () => {
    const svc = fakeService();
    expect(parseReviewQuery(svc, { hero: 'axe', plan: 'bogus', focus_fight: 'fight:0' })).toEqual({
      hero: 'axe',
      lang: 'en',
      model: null,
    });
    expect(parseReviewQuery(svc, { hero: 'axe', model: 'unknown-llm' }).error?.body.code).toBe('invalid_model');
    expect(parseReviewQuery(svc, { hero: 'axe', plan: 'push', model: 'kimi', lang: 'zh' })).toEqual({
      hero: 'axe',
      lang: 'zh',
      model: 'kimi',
    });
    expect(parseReviewPostBody(svc, { hero: 'axe', force: true })).toMatchObject({
      hero: 'axe',
      refresh: true,
      model: null,
    });
    expect(parseFeedbackPostBody(svc, { hero: 'axe' }).error?.status).toBe(400);
    const badChat = parseChatRequest(svc, { hero: 'axe', model: 'unknown', question: 'hi' });
    expect(typeof badChat.error === 'object' ? badChat.error.body.code : null).toBe('invalid_model');
    const okChat = parseChatRequest(svc, { hero: 'axe', model: 'kimi', question: 'Why did I die?' });
    expect(okChat.error).toBeUndefined();
    expect('model' in okChat ? okChat.model : undefined).toBe('kimi');
  });

  it('enforces chat preconditions identically across transports', () => {
    expect(chatPreconditionError({ trace: false, heroes: [], model_configured: true }, 'axe')).toBe('no_trace');
    expect(chatPreconditionError({ trace: true, heroes: [{ hero: 'lion' }], model_configured: true }, 'axe')).toBe('unknown_hero');
    expect(chatPreconditionError({ trace: true, heroes: [{ hero: 'axe' }], model_configured: false }, 'axe')).toBe('unavailable');
    expect(chatPreconditionError({ trace: true, heroes: [{ hero: 'anti_mage' }], model_configured: true }, 'Anti-Mage')).toBeNull();
  });

  it('produces uniform status codes and Cache-Control headers from createAgentHandlers', async () => {
    const svc = fakeService();
    const handlers = createAgentHandlers({ service: svc });

    expect((await handlers.availability('abc')).status).toBe(400);
    const av = await handlers.availability('90001');
    expect(av.status).toBe(200);
    expect('cacheControl' in av ? av.cacheControl : undefined).toBe('no-store');

    const ev = await handlers.evidence('90001', { hero: 'axe', ref: 'death:axe:1' });
    expect(ev.status).toBe(200);
    expect('cacheControl' in ev ? ev.cacheControl : undefined).toBe('private, max-age=3600');

    const start = await handlers.reviewStart('90001', { hero: 'axe' });
    expect(start.status).toBe(202);
    expect(svc.start).toHaveBeenCalledWith('90001', 'axe', 'en', { model: null });

    const staleSvc = fakeService({
      status: vi.fn(async () => ({ status: 'ready', stale_version: true })),
    });
    const staleHandlers = createAgentHandlers({ service: staleSvc });
    // Without refresh=true, stale ready review is returned directly without re-running.
    const cached = await staleHandlers.reviewStart('90001', { hero: 'axe' });
    expect(cached.status).toBe(200);
    expect(staleSvc.start).not.toHaveBeenCalled();
    // With refresh=true, stale ready review triggers regeneration.
    const regen = await staleHandlers.reviewStart('90001', { hero: 'axe', refresh: true });
    expect(regen.status).toBe(202);
    expect(staleSvc.start).toHaveBeenCalledWith('90001', 'axe', 'en', { model: null, refresh: true });

    // handlers.feedback forwards internal flag (default false) to service.feedback and ignores legacy focus_fight.
    const fbBody = { hero: 'axe', lang: 'zh', version: 123, finding: 0, title: 'T', rating: 'right', id: 'abcdefghij0123456789', focus_fight: 'fight:3' };
    expect((await handlers.feedback('90001', fbBody)).status).toBe(200);
    expect(svc.feedback).toHaveBeenLastCalledWith('90001', 'axe', 'zh', expect.objectContaining({ internal: false }));
    expect((await handlers.feedback('90001', fbBody, { internal: true })).status).toBe(200);
    expect(svc.feedback).toHaveBeenLastCalledWith('90001', 'axe', 'zh', expect.objectContaining({ internal: true }));
  });
});
