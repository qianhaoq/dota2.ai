import { describe, expect, it, afterEach } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDshService } from '../src/service.js';
import { encodeModelKey, MAX_MODEL_KEY_LENGTH } from '../src/llm.js';
import { TYPERT_REMOTE } from '../src/typert.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TRACE_FIXTURE = join(REPO_ROOT, 'packages/review-engine/test/fixtures/trace-9100904020.json.gz');

const temps = [];
function makeHome() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-evidence-typert-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop(), { recursive: true, force: true });
  }
});

function createMockCtx(providers) {
  let listModelsCalls = 0;
  return {
    get listModelsCalls() { return listModelsCalls; },
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    },
    llm: {
      listProviders: () => providers.map((p) => ({ id: p.id, name: p.name ?? p.id })),
      listModels: async (providerId) => {
        listModelsCalls += 1;
        return providers.find((p) => p.id === providerId)?.models ?? [];
      },
    },
  };
}

describe('DSH evidence drawer 64-char model IDs & cold-start model discovery (WP-A1)', () => {
  it('accepts 43-char and 64-char non-default DSH model IDs on cold start and rejects invalid/oversized IDs', async () => {
    const home = makeHome();
    const traceDir = join(home, 'dota2ai', 'traces');
    mkdirSync(traceDir, { recursive: true });
    copyFileSync(TRACE_FIXTURE, join(traceDir, '9100904020.trace.json.gz'));

    const model43 = encodeModelKey('workbuddy-global', 'deepseek-v4.1-flash');
    expect(model43).toBe('dsh.workbuddy-global.deepseek-v4_2e_1-flash');
    expect(model43).toHaveLength(43);

    const model64 = encodeModelKey('gateway-provider-with-long-name', 'reasoning-model-with-a-very-long-name-2026');
    expect(model64.length).toBeGreaterThan(40);
    expect(model64.length).toBeLessThanOrEqual(MAX_MODEL_KEY_LENGTH);

    const ctx = createMockCtx([
      { id: 'deepseek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] },
      { id: 'workbuddy-global', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek v4.1 Flash' }] },
      { id: 'gateway-provider-with-long-name', models: [{ id: 'reasoning-model-with-a-very-long-name-2026', name: 'Long Gateway Model' }] },
    ]);

    const svc = createDshService({
      ctx,
      env: { DSH_HOME: home },
      config: { telemetry: false },
      fetchImpl: async () => new Response('{}', { status: 404 }),
    });

    try {
      // Cold start: models.refresh() has NOT been called yet.
      expect(ctx.listModelsCalls).toBe(0);

      const res43 = await svc.handleRequest({
        method: 'GET',
        url: `/api/agent/9100904020/evidence?hero=beastmaster&ref=death:beastmaster:1&lang=en&model=${encodeURIComponent(model43)}`,
      });
      expect(ctx.listModelsCalls).toBeGreaterThan(0);
      expect(res43.status).toBe(200);
      expect(res43.body.status).toBe('ok');

      const res64 = await svc.handleRequest({
        method: 'GET',
        url: `/api/agent/9100904020/evidence?hero=beastmaster&ref=death:beastmaster:1&lang=en&model=${encodeURIComponent(model64)}`,
      });
      expect(res64.status).toBe(200);
      expect(res64.body.status).toBe('ok');

      const tooLong = `dsh.${'a'.repeat(61)}`;
      expect(tooLong).toHaveLength(65);
      const resTooLong = await svc.handleRequest({
        method: 'GET',
        url: `/api/agent/9100904020/evidence?hero=beastmaster&ref=death:beastmaster:1&model=${encodeURIComponent(tooLong)}`,
      });
      expect(resTooLong.status).toBe(400);
      expect(resTooLong.body.code).toBe('invalid_model');

      const resTraversal = await svc.handleRequest({
        method: 'GET',
        url: '/api/agent/9100904020/evidence?hero=beastmaster&ref=death:beastmaster:1&model=dsh..evil',
      });
      expect(resTraversal.status).toBe(400);
      expect(resTraversal.body.code).toBe('invalid_model');

      const resSlash = await svc.handleRequest({
        method: 'GET',
        url: '/api/agent/9100904020/evidence?hero=beastmaster&ref=death:beastmaster:1&model=dsh.a%2Fb',
      });
      expect(resSlash.status).toBe(400);
      expect(resSlash.body.code).toBe('invalid_model');
    } finally {
      svc.shutdown();
    }
  });
});

describe('Typert profile JSON schema alignment (WP-A4)', () => {
  it('matches actual profile keys without stale goal/goalChecks requirements', async () => {
    const home = makeHome();
    const svc = createDshService({
      ctx: createMockCtx([]),
      env: { DSH_HOME: home },
      config: { telemetry: false },
      fetchImpl: async () => new Response('{}', { status: 404 }),
    });

    try {
      for (const endpoint of ['dota2ai/getProfile', 'dota2ai/saveProfile']) {
        const method = TYPERT_REMOTE.methods[endpoint];
        expect(method).toBeDefined();
        expect(method.description).not.toMatch(/training goal/i);
        expect(method.description).toMatch(/dota2ai\.user\.v1/);

        const schema = method.result.jsonSchema;
        expect(schema.required).toEqual(['accountId', 'reviewed', 'seenUntil']);
        const propKeys = Object.keys(schema.properties);
        for (const reqKey of schema.required) {
          expect(propKeys).toContain(reqKey);
        }
        expect(schema.required).not.toContain('goal');
        expect(schema.required).not.toContain('goalChecks');
      }

      const initial = await svc.getProfile();
      expect(() => TYPERT_REMOTE.methods['dota2ai/getProfile'].result.create().parse(initial)).not.toThrow();
      for (const reqKey of TYPERT_REMOTE.methods['dota2ai/getProfile'].result.jsonSchema.required) {
        expect(Object.hasOwn(initial, reqKey)).toBe(true);
      }

      const saved = await svc.saveProfile({ accountId: '12345', userState: { version: 1, primaryAccountId: '12345' } });
      expect(() => TYPERT_REMOTE.methods['dota2ai/saveProfile'].result.create().parse(saved)).not.toThrow();
      for (const reqKey of TYPERT_REMOTE.methods['dota2ai/saveProfile'].result.jsonSchema.required) {
        expect(Object.hasOwn(saved, reqKey)).toBe(true);
      }
    } finally {
      svc.shutdown();
    }
  });
});
