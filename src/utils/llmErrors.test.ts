import { describe, it, expect, vi } from 'vitest';
import {
  formatLocalErrorForLog,
  isLlmSdkError,
  logLlmError,
  redactSecrets,
  sanitizeLlmErrorForClient,
} from '../../lib/llmErrors.js';

// Mock credential shapes only — never a real key format/value from any account.
const MOCK_SK_KEY = 'sk-test-mock1234567890abcd';
const MOCK_LONG_TOKEN = 'd41d8cd98f00b204e9800998ecf8427e';
const MOCK_BEARER = 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.mocksig';
const MOCK_AIZA_KEY = 'AIzaSyD-mock1234567890abcdefg';

/** openai v4 SDK errors subclass APIError without ever setting `name`. */
class AuthenticationError extends Error {}
class APIConnectionError extends Error {}

describe('redactSecrets', () => {
  it('redacts sk- style keys (OpenAI/DeepSeek)', () => {
    const out = redactSecrets(`401 Incorrect API key provided: ${MOCK_SK_KEY}.`);
    expect(out).not.toContain(MOCK_SK_KEY);
    expect(out).toContain('[REDACTED]');
  });

  it('redacts Authorization Bearer tokens', () => {
    const out = redactSecrets(`request rejected: ${MOCK_BEARER} invalid`);
    expect(out).not.toContain('eyJhbGciOiJIUzI1NiIs');
    expect(out).toContain('[REDACTED]');
  });

  it('redacts key= / api_key= / api_key: style params and pairs', () => {
    expect(redactSecrets('GET /v1/chat?key=mockkey12345678 failed')).not.toContain('mockkey12345678');
    expect(redactSecrets('bad api_key=mockkey12345678')).not.toContain('mockkey12345678');
    expect(redactSecrets('config api_key: "mockkey12345678" wrong')).not.toContain('mockkey12345678');
    expect(redactSecrets('token=mocktoken123456 rejected')).not.toContain('mocktoken123456');
  });

  it('redacts Google AIza keys', () => {
    const out = redactSecrets(`Gemini rejected ${MOCK_AIZA_KEY} (key invalid)`);
    expect(out).not.toContain(MOCK_AIZA_KEY);
    expect(out).toContain('[REDACTED]');
  });

  it('covers every shape the global console redaction relies on (Bearer sk-…, bare sk-…, api_key=/key= params, Authorization headers)', () => {
    const QA_FAKE_KEY = 'sk-qa-fake-ABCD1234'; // mock shape only, never a real key
    expect(redactSecrets(`Bearer ${QA_FAKE_KEY}`)).not.toContain('ABCD1234');
    expect(redactSecrets(`rejected ${QA_FAKE_KEY} bye`)).not.toContain('ABCD1234');
    expect(redactSecrets(`Authorization: Bearer ${QA_FAKE_KEY} invalid`)).not.toContain('sk-qa-fake');
    expect(redactSecrets(`Authorization: ${QA_FAKE_KEY}`)).not.toContain('ABCD1234');
    expect(redactSecrets('GET https://api.opendota.com/api/heroes?api_key=qa-fake-ABCD123456 401')).not.toContain('ABCD123456');
    expect(redactSecrets('url ?key=qa-fake-ABCD123456 denied')).not.toContain('ABCD123456');
    expect(redactSecrets('headers {"authorization":"Bearer sk-qa-fake-ABCD1234"} sent')).not.toContain('ABCD1234');
  });

  it('redacts masked key tails (…abcd / ****abcd)', () => {
    expect(redactSecrets('key ****abcd is invalid')).not.toContain('abcd');
    expect(redactSecrets('provided key ...wxyz expired')).not.toContain('wxyz');
    expect(redactSecrets('invalid key: sk-mock***ef12')).not.toContain('ef12');
    // Single Unicode ellipsis (U+2026) masking, as providers render it.
    expect(redactSecrets('Incorrect API key: \u2026abcd')).not.toContain('abcd');
  });

  it('redacts long secret-shaped runs without a known prefix', () => {
    expect(redactSecrets(`auth token ${MOCK_LONG_TOKEN} rejected`)).not.toContain(MOCK_LONG_TOKEN);
  });

  it('leaves benign provider/host text intact', () => {
    const benign = 'HTTP 503 Service Unavailable from api.deepseek.com (upstream overloaded)';
    expect(redactSecrets(benign)).toBe(benign);
    expect(redactSecrets('Request timed out after 60000 ms')).toBe('Request timed out after 60000 ms');
  });

  it('caps output length', () => {
    expect(redactSecrets('x'.repeat(5000)).length).toBeLessThanOrEqual(500);
    expect(redactSecrets(null)).toBe('');
  });
});

describe('sanitizeLlmErrorForClient', () => {
  it('returns only the stable code + localized English message', () => {
    expect(sanitizeLlmErrorForClient('en')).toEqual({
      error: 'ai_unavailable',
      message: 'AI service temporarily unavailable',
    });
  });

  it('localizes the message for zh, ru, and es', () => {
    const zh = sanitizeLlmErrorForClient('zh');
    expect(zh.error).toBe('ai_unavailable');
    expect(zh.message).toContain('AI');
    expect(zh.message).toMatch(/[一-鿿]/);
    const ru = sanitizeLlmErrorForClient('ru');
    expect(ru.error).toBe('ai_unavailable');
    expect(ru.message).toMatch(/[А-Яа-яЁё]/);
    const es = sanitizeLlmErrorForClient('es');
    expect(es.error).toBe('ai_unavailable');
    expect(es.message).toContain('IA');
  });

  it('never carries provider text, regardless of the triggering error', () => {
    // Simulated SDK auth failure carrying a mock key tail — the payload shape
    // has nowhere to put it, but pin the invariant for future field additions.
    const err = new AuthenticationError(`401 Incorrect API key provided: ${MOCK_SK_KEY}.`);
    (err as unknown as { status: number }).status = 401;
    for (const lang of ['en', 'zh', 'ru', 'es']) {
      const payload = JSON.stringify(sanitizeLlmErrorForClient(lang));
      expect(payload).not.toContain('sk-');
      expect(payload).not.toContain('Incorrect');
      expect(payload).not.toContain('401');
    }
  });
});

describe('logLlmError', () => {
  it('emits one structured JSON line with provider, status, class, redacted message', () => {
    const sink = vi.fn();
    const err = new AuthenticationError(`401 Incorrect API key provided: ${MOCK_SK_KEY}.`);
    (err as unknown as { status: number }).status = 401;
    const line = logLlmError(sink, { event: 'review_followup_provider_error', provider: 'deepseek', error: err, matchId: 8985182860, failure: 'http_401' });
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink.mock.calls[0][0]).toBe(line);
    const parsed = JSON.parse(line);
    expect(parsed).toMatchObject({
      severity: 'WARNING',
      event: 'review_followup_provider_error',
      provider: 'deepseek',
      status: 401,
      errorClass: 'AuthenticationError',
      matchId: 8985182860,
      failure: 'http_401',
    });
    expect(parsed.message).toContain('[REDACTED]');
    expect(parsed.message).not.toContain(MOCK_SK_KEY);
  });

  it('defaults event/severity/status and redacts Bearer + key= shapes', () => {
    const sink = vi.fn();
    const line = logLlmError(sink, {
      provider: 'gemini',
      error: new APIConnectionError(`connect failed ${MOCK_BEARER} at url?key=mockkey123456`),
    });
    const parsed = JSON.parse(line);
    expect(parsed.event).toBe('llm_error');
    expect(parsed.status).toBeNull();
    expect(parsed.errorClass).toBe('APIConnectionError');
    expect(parsed.message).not.toContain('eyJhbGciOiJIUzI1NiIs');
    expect(parsed.message).not.toContain('mockkey123456');
  });
});

describe('isLlmSdkError', () => {
  it('classifies openai SDK subclass instances (which never set name)', () => {
    expect(isLlmSdkError(new AuthenticationError('401'))).toBe(true);
    expect(isLlmSdkError(new APIConnectionError('down'))).toBe(true);
  });

  it('classifies explicitly named API… errors (abort/timeout shapes)', () => {
    expect(isLlmSdkError(Object.assign(new Error('Request was aborted.'), { name: 'APIUserAbortError' }))).toBe(true);
    expect(isLlmSdkError(Object.assign(new Error('timeout'), { name: 'APIConnectionTimeoutError' }))).toBe(true);
  });

  it('does not classify app errors, strings, or nulls', () => {
    expect(isLlmSdkError(new Error('HTTP 500'))).toBe(false);
    expect(isLlmSdkError(Object.assign(new Error('deadline'), { name: 'CompletionDeadlineError' }))).toBe(false);
    expect(isLlmSdkError('APIError')).toBe(false);
    expect(isLlmSdkError(null)).toBe(false);
  });
});

describe('internalErrorForClient + server.js fallthrough guard', () => {
  it('returns a fixed localized payload with nothing error-derived', async () => {
    const { internalErrorForClient } = await import('../../lib/llmErrors.js');
    expect(internalErrorForClient('en')).toEqual({ error: 'internal_error', message: 'Internal Server Error' });
    expect(internalErrorForClient('zh').error).toBe('internal_error');
    expect(internalErrorForClient('es')).toEqual({ error: 'internal_error', message: 'Error interno del servidor, inténtalo más tarde' });
  });

  it('server.js never echoes error.message / streamErr.message to clients', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(process.cwd(), 'server.js'), 'utf8');
    // Unclassified errors (e.g. SDK SyntaxError with a provider-body excerpt)
    // must take the generic path too.
    expect(src).not.toMatch(/JSON\.stringify\(\{\s*error:\s*error\.message/);
    expect(src).not.toMatch(/json\(\{\s*error:\s*error\.message/);
    expect(src).not.toMatch(/streamErr\.message\s*\|\|/);
    expect(src).not.toMatch(/const errorMsg = error\.message/);
  });

  it('redacts SDK stream-parsing SyntaxErrors (chunk JSON / headers embed credentials)', () => {
    // The openai SDK can throw plain SyntaxError while parsing a malformed
    // stream chunk; the message may quote the raw chunk or request headers.
    const syntaxErr = new SyntaxError(
      `Unexpected token '<' in JSON at position 0 (headers: Bearer ${MOCK_BEARER}, chunk: {"key":"${MOCK_SK_KEY}"})`,
    );
    expect(isLlmSdkError(syntaxErr)).toBe(false); // unclassified — still needs redaction
    const sink = vi.fn();
    const line = logLlmError(sink, { event: 'review_stream_error', matchId: 123, error: syntaxErr });
    const parsed = JSON.parse(line);
    expect(parsed.errorClass).toBe('SyntaxError');
    expect(parsed.message).toContain('[REDACTED]');
    expect(parsed.message).not.toContain('Bearer eyJhbGciOiJIUzI1NiIs');
    expect(parsed.message).not.toContain(MOCK_SK_KEY);
    expect(parsed.message).not.toContain('sk-test-mock');
    expect(redactSecrets(syntaxErr.message)).not.toContain('sk-abc');
  });

  it('server.js never prints a raw error: every console.error argument after the label goes through redaction', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(process.cwd(), 'server.js'), 'utf8');
    const calls = src.match(/console\.error\([^;]*\);/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      // A label string, then only redacted values (or none).
      const rest = call.replace(/^console\.error\(\s*(['`"]).*?\1\s*,?\s*/, '');
      if (rest.trim() === ');') continue;
      expect(rest, call).toMatch(/^(redactSecrets|logLlmError|internalErrorForClient)\(/);
    }
  });
});

describe('formatLocalErrorForLog', () => {
  it('formats local non-HTTP errors with name, code, home-dir masking (~), secret redaction, and 200-char cap', () => {
    const err = Object.assign(
      new Error('Data JSON not found: /Users/alice/dota2ai/lib/data/kb/data/items-and-counters.json'),
      { code: 'ENOENT' },
    );
    const out = formatLocalErrorForLog(err, { homeDir: '/Users/alice' })!;
    expect(out).toContain('name=Error');
    expect(out).toContain('code=ENOENT');
    expect(out).toContain('Data JSON not found: ~/dota2ai/lib/data/kb/data/items-and-counters.json');
    expect(out).not.toContain('/Users/alice');

    const winErr = new Error('ENOENT: C:\\Users\\bob\\AppData\\dota2ai\\data.json sk-secretkey987654 Bearer tok_abcdef123456');
    const winOut = formatLocalErrorForLog(winErr, { homeDir: 'C:\\Users\\bob' })!;
    expect(winOut).toContain('~\\AppData\\dota2ai\\data.json');
    expect(winOut).not.toContain('C:\\Users\\bob');
    expect(winOut).not.toContain('sk-secretkey987654');
    expect(winOut).not.toContain('tok_abcdef123456');

    const huge = new Error(`prefix ${'x '.repeat(250)}`);
    const hugeOut = formatLocalErrorForLog(huge, { homeDir: null })!;
    const msgMatch = hugeOut.match(/msg="([^"]*)"/)?.[1] ?? '';
    expect(msgMatch.length).toBeLessThanOrEqual(200);
  });

  it('returns null for HTTP-status or provider-tagged errors so provider text is never logged', () => {
    expect(formatLocalErrorForLog(Object.assign(new Error('Insufficient Balance'), { status: 402 }))).toBeNull();
    expect(formatLocalErrorForLog(Object.assign(new Error('raw provider prose'), { fromProvider: true }))).toBeNull();
  });
});
