import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { agentModels, deepReviewProvider, DEEP_REVIEW_PROVIDERS } from '../../lib/agent/providers.js';
import { buildAgentEngines } from '../../lib/agent/engines.js';
import {
  BYOK_PROVIDERS,
  BYOK_PROVIDER_IDS,
  createByokFactory,
  parseByokHeader,
} from '../../lib/agent/byok.js';
import { detectRequestChannel } from '../../lib/usageStats.js';
import { resolveChatManifestSecret } from '../../lib/agent/chatManifest.js';

const SK_KEY = ['sk', 'unit', '0'.repeat(18), 'abcd'].join('-');
const ZHIPU_KEY = ['1234567890abcdef', 'ZzYyXxWw1234'].join('.');

describe('No OpenAI / Gemini APIs anywhere in runtime or evals', () => {
  it('deletes gemini.js and openaiResponses.js and restricts site providers to DeepSeek', () => {
    expect(existsSync(new URL('../../lib/agent/gemini.js', import.meta.url))).toBe(false);
    expect(existsSync(new URL('../../lib/agent/openaiResponses.js', import.meta.url))).toBe(false);
    expect(DEEP_REVIEW_PROVIDERS).toEqual(['deepseek']);
    expect(deepReviewProvider('openai', { OPENAI_API_KEY: SK_KEY })).toEqual({ ok: false, error: 'unknown_provider' });
    expect(deepReviewProvider('gemini', { GEMINI_API_KEY: SK_KEY })).toEqual({ ok: false, error: 'unknown_provider' });

    const offer = agentModels({
      DEEPSEEK_API_KEY: SK_KEY,
      GEMINI_API_KEY: 'AIzaSyFakeKeyShouldBeIgnored123456',
      OPENAI_API_KEY: SK_KEY,
    });
    expect(offer.default).toBe('deepseek-flash');
    expect(offer.models).toHaveLength(1);
    expect(offer.models[0]).toMatchObject({ provider: 'deepseek', baseURL: 'https://api.deepseek.com' });

    const seenClients: Array<{ baseURL: string; apiKey: string }> = [];
    const built = buildAgentEngines({
      offer,
      clientFor: (m) => {
        seenClients.push({ baseURL: m.baseURL, apiKey: m.apiKey });
        return { chat: { completions: { create: vi.fn() } } };
      },
      slowMaxMs: 25 * 60_000,
      maxTokens: 32_768,
    });
    expect(seenClients).toEqual([{ baseURL: 'https://api.deepseek.com', apiKey: SK_KEY }]);
    expect(built.chain).toEqual(['deepseek']);
    expect(built.firstFor).toBeNull();
    expect(built.failoverStatus()).toEqual({ configured: false, activeProvider: 'deepseek' });
  });

  it('never derives chat manifest secrets from OPENAI_API_KEY or GEMINI_API_KEY', () => {
    expect(resolveChatManifestSecret({ OPENAI_API_KEY: SK_KEY, GEMINI_API_KEY: SK_KEY })).toBeNull();
    expect(resolveChatManifestSecret({ DEEPSEEK_API_KEY: SK_KEY })).toMatch(/^[a-f0-9]{64}$/);
  });

  it('does not include OpenAI or Gemini official endpoints in the BYOK allowlist', () => {
    expect(BYOK_PROVIDER_IDS).toEqual(['deepseek', 'openrouter', 'siliconflow', 'zhipu', 'moonshot', 'dashscope']);
    for (const p of BYOK_PROVIDERS) {
      expect(p.baseURL.startsWith('https://')).toBe(true);
      expect(p.baseURL).not.toContain('api.openai.com');
      expect(p.baseURL).not.toContain('googleapis.com');
    }
    const serverSrc = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
    expect(serverSrc).not.toContain('GEMINI_API_KEY');
    expect(serverSrc).not.toContain('OPENAI_API_KEY');
    expect(serverSrc).not.toContain('primaryProviders');
  });
});

describe('Multi-provider safe-allowlist Web BYOK (ADR-003 & ADR-008)', () => {
  it('supports legacy X-DeepSeek-Api-Key and modern X-Byok-* headers across all 6 allowlisted providers', () => {
    expect(parseByokHeader({ headers: { 'x-deepseek-api-key': SK_KEY } })).toEqual({
      present: true,
      key: SK_KEY,
      provider: 'deepseek',
      model: null,
      error: null,
    });

    expect(parseByokHeader({
      headers: {
        'x-byok-api-key': ZHIPU_KEY,
        'x-byok-provider': 'zhipu',
        'x-byok-model': 'glm-4.5',
      },
    })).toEqual({
      present: true,
      key: ZHIPU_KEY,
      provider: 'zhipu',
      model: 'glm-4.5',
      error: null,
    });

    expect(parseByokHeader({
      headers: {
        'x-byok-api-key': SK_KEY,
        'x-byok-provider': 'openrouter',
        'x-byok-model': 'deepseek/deepseek-chat-v3-0324',
      },
    })).toEqual({
      present: true,
      key: SK_KEY,
      provider: 'openrouter',
      model: 'deepseek/deepseek-chat-v3-0324',
      error: null,
    });
  });

  it('rejects unsupported providers (including openai, gemini, SSRF URLs) and credential-shaped model names', () => {
    for (const badProvider of ['openai', 'gemini', 'http://169.254.169.254', 'https://evil.test', 'custom']) {
      expect(parseByokHeader({
        headers: { 'x-byok-api-key': SK_KEY, 'x-byok-provider': badProvider },
      })).toMatchObject({ present: true, key: null, error: 'byok_unsupported_provider' });
    }
    for (const badModel of ['../etc/passwd', 'https://evil.test/v1', SK_KEY, 'my_secret_key_val']) {
      expect(parseByokHeader({
        headers: { 'x-byok-api-key': SK_KEY, 'x-byok-provider': 'openrouter', 'x-byok-model': badModel },
      })).toMatchObject({ present: true, key: null, error: 'byok_invalid_model' });
    }
  });

  it('routes each allowlisted BYOK provider strictly to its hardcoded HTTPS endpoint and disables DeepSeek webSearch on non-DeepSeek providers', async () => {
    const created: Array<{ baseURL: string; apiKey: string }> = [];
    const seenBodies: any[] = [];
    const factory = createByokFactory({
      env: { DEEPSEEK_API_KEY: 'sk-server-prod-key-never-use-this' },
      clientFor: ({ baseURL, apiKey }) => {
        created.push({ baseURL, apiKey });
        return {
          chat: {
            completions: {
              create: async (body: any) => {
                seenBodies.push(body);
                return { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] };
              },
            },
          },
        };
      },
    });

    const orRuntime = factory(SK_KEY, { provider: 'openrouter', model: 'qwen/qwen3-235b-a22b', thinking: 'enabled' });
    expect(orRuntime.provider).toBe('openrouter');
    expect(orRuntime.model).toBe('qwen/qwen3-235b-a22b');
    expect(await orRuntime.webSearch({ query: 'Black King Bar' })).toMatchObject({ error: 'web_search_not_configured' });
    await orRuntime.complete({ system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [] });
    expect(created[0]).toEqual({ baseURL: 'https://openrouter.ai/api/v1', apiKey: SK_KEY });
    expect(seenBodies[0].model).toBe('qwen/qwen3-235b-a22b');
    expect(seenBodies[0].thinking).toBeUndefined();

    const dsRuntime = factory(SK_KEY, { provider: 'deepseek', model: 'deepseek-chat', thinking: 'disabled' });
    expect(dsRuntime.provider).toBe('deepseek');
    expect(dsRuntime.model).toBe('deepseek-flash');
    expect(typeof dsRuntime.webSearch).toBe('function');
    await dsRuntime.complete({ system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [] });
    expect(created[1]).toEqual({ baseURL: 'https://api.deepseek.com', apiKey: SK_KEY });
    expect(seenBodies[1].thinking).toEqual({ type: 'disabled' });
    expect(seenBodies[1].max_tokens).toBe(32_768);

    // Provider/model max_tokens clamping (e.g. DashScope qwen-max <= 8192, Zhipu glm-4-plus <= 4095)
    const qwenRuntime = factory(SK_KEY, { provider: 'dashscope', model: 'qwen-max' });
    await qwenRuntime.complete({ system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [] });
    expect(seenBodies[2].max_tokens).toBe(8_192);

    const glmPlusRuntime = factory(ZHIPU_KEY, { provider: 'zhipu', model: 'glm-4-plus' });
    await glmPlusRuntime.complete({ system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [] });
    expect(seenBodies[3].max_tokens).toBe(4_095);
  });

  it('attributes X-Byok-Api-Key requests to the byok channel in usageStats without reading key text', () => {
    expect(detectRequestChannel({ path: '/api/agent/9100904020/chat', headers: { 'x-byok-api-key': SK_KEY } })).toBe('byok');
    expect(detectRequestChannel({ path: '/api/agent/9100904020/chat', headers: { 'x-deepseek-api-key': SK_KEY } })).toBe('byok');
  });
});
