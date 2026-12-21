import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAdvisorChat } from '../../lib/agent/advisorHttp.js';
import { createBucketStore, createFileStore, createJsonStore } from '../../lib/agent/stores.js';
import {
  GUIDE_SECTION_TITLES,
  createMidwayGuideAgent,
  guideCacheKey,
  midwayGuideSystem,
  parseMidwayGuideBody,
} from '../../lib/agent/midway/guideAgent.js';
import { createMidwayRouter } from '../../lib/agent/midway/router.js';
import { createMidwayService } from '../../lib/agent/midway/service.js';
import { parseGuideSections } from '../pve/AgentGuideDesk';

const express = createRequire(import.meta.url)('express');

function makeMemoryStore() {
  const map = new Map<string, unknown>();
  return {
    map,
    async get(key: string) { return map.get(key) ?? null; },
    async put(key: string, value: unknown) { map.set(key, value); },
  };
}

function makeScriptedGuideComplete(onCall?: () => void) {
  return async ({ messages }: { messages: { role: string; content: string }[] }) => {
    const toolMsgs = messages.filter((m) => m.role === 'tool');
    if (toolMsgs.length === 0) {
      onCall?.();
      const brief = JSON.parse(messages[0].content);
      return {
        text: '',
        toolCalls: [
          { id: 't1', name: 'pve_hero_guide', args: { hero: brief.hero_key } },
          { id: 't2', name: 'pve_inrun_decisions', args: { topic: 'all' } },
        ],
      };
    }
    const guide = JSON.parse(toolMsgs[0].content);
    const meta = guide.n5_meta;
    const sv = meta.opening_souvenirs[0];
    const item = meta.final_items[0];
    const high = meta.high_socket_items[0];
    return {
      text: [
        `## ${GUIDE_SECTION_TITLES.overview.zh}\n- ${guide.hero} 纯 N5 排名 #${meta.rank}（${meta.win_rate_pct}% 胜率，${meta.runs} 局），开局优先 ${sv.name}（${sv.win_pct}% 胜率）。`,
        `## ${GUIDE_SECTION_TITLES.items_sockets.zh}\n- ${item.name}（${item.sockets} 孔）配装备属性；${high.name}（${high.sockets} 孔）放核心强化配稀有/传说强化增幅（普通档为 0%）。`,
        `## ${GUIDE_SECTION_TITLES.progression.zh}\n- 主加顺序：${meta.skills.max_order.map((a: any) => a.name).join(' → ')}。`,
        `## ${GUIDE_SECTION_TITLES.finale.zh}\n- 个人保命装 ${guide.personal_defense.name}：${guide.personal_defense.tip}`,
      ].join('\n\n'),
      toolCalls: [],
    };
  };
}

describe('Agent-Core PvE Guide (guideAgent + /api/pve/guide)', () => {
  it('validates parseMidwayGuideBody and distinguishes default vs customized run contexts', () => {
    expect(parseMidwayGuideBody(null)).toEqual({ error: 'invalid_body' });
    expect(parseMidwayGuideBody({ hero: 'not_a_hero' })).toEqual({ error: 'unknown_hero' });
    expect(parseMidwayGuideBody({ hero: 'legion_commander', points: 200 })).toEqual({ error: 'invalid_run' });
    expect(parseMidwayGuideBody({ hero: 'legion_commander', goal: 'bogus' })).toEqual({ error: 'invalid_run' });
    expect(parseMidwayGuideBody({ hero: 'legion_commander', queue: 'duo' })).toEqual({ error: 'invalid_profile' });

    const def = parseMidwayGuideBody({ hero: 'legion_commander', lang: 'zh' });
    expect(def.error).toBeUndefined();
    expect(def.is_default).toBe(true);
    expect(def.choice).toEqual({ points: 40, goal: 'balanced' });
    expect(def.profile).toEqual({ queue: 'solo', stuck: 'finale_encore' });

    const customPoints = parseMidwayGuideBody({ hero: 'legion_commander', lang: 'zh', points: 80 });
    expect(customPoints.is_default).toBe(false);
    expect(customPoints.choice?.points).toBe(80);

    const customRoll = parseMidwayGuideBody({ hero: 'legion_commander', lang: 'zh', roll: ['stonehall_gauntlet'] });
    expect(customRoll.is_default).toBe(false);
    expect(customRoll.roll).toEqual(['stonehall_gauntlet']);
  });

  it('generates, verifies, caches default hero guides across restarts, deduplicates concurrent calls, and never caches custom or BYOK runs', async () => {
    const store = makeMemoryStore();
    let llmStarts = 0;
    const complete = makeScriptedGuideComplete(() => { llmStarts += 1; });
    const agent = createMidwayGuideAgent({ store, version: 24, now: () => 1_797_800_000_000 });
    const defBody = parseMidwayGuideBody({ hero: 'legion_commander', lang: 'zh' });

    // 1. Cold cache miss
    expect(await agent.readCached(defBody)).toBeNull();

    // 2. Concurrent cold calls deduplicate to strictly 1 LLM run (single-flight)
    const [r1, r2, r3] = await Promise.all([
      agent.generate({ body: defBody, complete, manifestSecret: 'test-secret' }),
      agent.generate({ body: defBody, complete, manifestSecret: 'test-secret' }),
      agent.generate({ body: defBody, complete, manifestSecret: 'test-secret' }),
    ]);
    expect(llmStarts).toBe(1);
    expect(r1.status).toBe('ok');
    expect(r2.status).toBe('ok');
    expect(r3.status).toBe('ok');
    expect(r1.text).toContain(GUIDE_SECTION_TITLES.items_sockets.zh);
    expect(r1.evidence.length).toBeGreaterThan(0);
    expect(r1.turn_manifest).toBeTruthy();
    expect(store.map.has(guideCacheKey(24, 'zh', 'legion_commander'))).toBe(true);

    // 3. New cold instance reads from durable store with 0 LLM calls and signs a fresh turn_manifest
    const coldAgent = createMidwayGuideAgent({ store, version: 24 });
    const hit = await coldAgent.readCached(defBody, { manifestSecret: 'test-secret' });
    expect(hit?.cached).toBe(true);
    expect(hit?.text).toBe(r1.text);
    expect(hit?.turn_manifest).toBeTruthy();
    expect(llmStarts).toBe(1);

    // 4. Custom run context bypasses cache and does not overwrite default entry
    const customBody = parseMidwayGuideBody({ hero: 'legion_commander', lang: 'zh', points: 80, queue: 'party' });
    const customRes = await agent.generate({ body: customBody, complete });
    expect(customRes.status).toBe('ok');
    expect(customRes.cached).toBe(false);
    expect(llmStarts).toBe(2);

    // 5. BYOK default request never writes to shared cache
    const oracleBody = parseMidwayGuideBody({ hero: 'oracle', lang: 'zh' });
    const byokRes = await agent.generate({ body: oracleBody, complete, isByok: true });
    expect(byokRes.status).toBe('ok');
    expect(await agent.readCached(oracleBody)).toBeNull();
    expect(store.map.has(guideCacheKey(24, 'zh', 'oracle'))).toBe(false);
  });

  it('serves GET /api/pve/guide/:hero and POST /api/pve/guide with zero LLM quota on cache hit', async () => {
    const store = makeMemoryStore();
    let llmCalls = 0;
    const service = createMidwayService({
      getMatchDetail: async () => null,
      live: false,
      guideStore: store,
    });
    const chat = createAdvisorChat({
      complete: makeScriptedGuideComplete(() => { llmCalls += 1; }),
      resolveClientIp: () => '127.0.0.1',
      guard: () => ({ ok: true }),
      manifestSecret: 'router-secret',
    });
    const app = express();
    app.use(express.json());
    app.use(createMidwayRouter({
      service,
      chat,
      manifestSecret: 'router-secret',
      resolveClientIp: () => '127.0.0.1',
      guard: () => ({ ok: true }),
    }));
    const server = await new Promise<any>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      // Cold GET returns miss (200)
      const miss = await (await fetch(`${base}/api/pve/guide/legion_commander?lang=zh`)).json();
      expect(miss).toEqual({ status: 'miss' });
      expect((await fetch(`${base}/api/pve/guide/not_a_hero?lang=zh`)).status).toBe(404);

      // First POST generates & streams SSE, populating cache
      const r1 = await fetch(`${base}/api/pve/guide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hero: 'legion_commander', lang: 'zh' }),
      });
      expect(r1.status).toBe(200);
      const sse1 = await r1.text();
      expect(sse1).toContain(GUIDE_SECTION_TITLES.items_sockets.zh);
      expect(sse1).toContain('"done":true');
      expect(llmCalls).toBe(1);

      // Warm GET now returns hit with a signed turn_manifest
      const hit = await (await fetch(`${base}/api/pve/guide/legion_commander?lang=zh`)).json();
      expect(hit.status).toBe('hit');
      expect(hit.guide.cached).toBe(true);
      expect(hit.guide.text).toContain(GUIDE_SECTION_TITLES.overview.zh);
      expect(hit.guide.turn_manifest).toBeTruthy();

      // Second POST hits readCache directly with 0 new LLM calls and returns cached:true
      const r2 = await fetch(`${base}/api/pve/guide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hero: 'legion_commander', lang: 'zh' }),
      });
      const sse2 = await r2.text();
      expect(sse2).toContain('"cached":true');
      expect(llmCalls).toBe(1);

      // Even if the live LLM provider is completely unavailable (complete: null), cached default guides still stream 200
      const offlineChat = createAdvisorChat({
        complete: null,
        resolveClientIp: () => '127.0.0.1',
        guard: () => ({ ok: true }),
        manifestSecret: 'router-secret',
      });
      const offlineApp = express();
      offlineApp.use(express.json());
      offlineApp.use(createMidwayRouter({
        service,
        chat: offlineChat,
        manifestSecret: 'router-secret',
        resolveClientIp: () => '127.0.0.1',
        guard: () => ({ ok: true }),
      }));
      const offlineServer = await new Promise<any>((resolve) => {
        const s = offlineApp.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const rOffline = await fetch(`http://127.0.0.1:${offlineServer.address().port}/api/pve/guide`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hero: 'legion_commander', lang: 'zh' }),
        });
        expect(rOffline.status).toBe(200);
        const sseOffline = await rOffline.text();
        expect(sseOffline).toContain('"cached":true');
        expect(sseOffline).toContain(GUIDE_SECTION_TITLES.items_sockets.zh);
      } finally {
        offlineServer.close();
      }
    } finally {
      server.close();
    }
  });

  it('parses structured 4-section Markdown guides cleanly into cards and includes 4-language headings in midwayGuideSystem', () => {
    for (const lang of ['en', 'zh', 'ru', 'es'] as const) {
      const sys = midwayGuideSystem(lang);
      expect(sys).toContain(`## ${GUIDE_SECTION_TITLES.overview[lang]}`);
      expect(sys).toContain(`## ${GUIDE_SECTION_TITLES.items_sockets[lang]}`);
      expect(sys).toContain(`## ${GUIDE_SECTION_TITLES.progression[lang]}`);
      expect(sys).toContain(`## ${GUIDE_SECTION_TITLES.finale[lang]}`);
    }
    const parsed = parseGuideSections([
      '## 核心定调与开局决策\n- 优先石堂城护手',
      '## 终局出装与逐件词条强化思路\n- 代达罗斯之殇（3 孔）插装备属性',
      '## 前期过渡、加点与核心强化抓位\n- 主加勇气之霎',
      '## 局外点数与木偶王/安可通关剧本\n- 40 点均衡',
    ].join('\n\n'));
    expect(parsed).toHaveLength(4);
    expect(parsed[1].title).toBe('终局出装与逐件词条强化思路');
    expect(parsed[1].body).toContain('代达罗斯之殇');
  });

  it('persists and reads default guides through real createFileStore and createBucketStore key validation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dota2ai-midway-guide-'));
    try {
      const fileStore = createJsonStore(createFileStore(dir));
      const logs: string[] = [];
      const agent = createMidwayGuideAgent({ store: fileStore, version: 24, log: (m) => logs.push(m) });
      const defBody = parseMidwayGuideBody({ hero: 'legion_commander', lang: 'zh' });
      const gen = await agent.generate({ body: defBody, complete: makeScriptedGuideComplete(), manifestSecret: 'file-secret' });
      expect(gen.status).toBe('ok');
      expect(logs).toEqual([]);

      // Cold instance reads back from disk cleanly (no invalid_key errors)
      const coldFileAgent = createMidwayGuideAgent({ store: fileStore, version: 24, log: (m) => logs.push(m) });
      const fileHit = await coldFileAgent.readCached(defBody, { manifestSecret: 'file-secret' });
      expect(fileHit?.cached).toBe(true);
      expect(fileHit?.text).toBe(gen.text);
      expect(fileHit?.turn_manifest).toBeTruthy();

      // Same flat key works identically with createBucketStore('midway-guides/')
      const objects = new Map<string, Buffer>();
      const fakeBucket = {
        file: (name: string) => ({
          save: async (body: Buffer) => { objects.set(name, Buffer.from(body)); },
          download: async () => {
            const buf = objects.get(name);
            if (!buf) throw Object.assign(new Error('not found'), { code: 404 });
            return [buf];
          },
        }),
      };
      const bucketStore = createJsonStore(createBucketStore(fakeBucket, 'midway-guides/'));
      const gcsAgent = createMidwayGuideAgent({ store: bucketStore, version: 24, log: (m) => logs.push(m) });
      const gcsGen = await gcsAgent.generate({ body: defBody, complete: makeScriptedGuideComplete() });
      expect(gcsGen.status).toBe('ok');
      expect(objects.has(`midway-guides/${guideCacheKey(24, 'zh', 'legion_commander')}`)).toBe(true);
      const coldGcs = createMidwayGuideAgent({ store: bucketStore, version: 24, log: (m) => logs.push(m) });
      const gcsHit = await coldGcs.readCached(defBody);
      expect(gcsHit?.cached).toBe(true);
      expect(gcsHit?.text).toBe(gcsGen.text);
      expect(logs).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects fallback-only unverified omission replies and never caches them as default guides', async () => {
    const store = makeMemoryStore();
    const hallucinatingComplete = async ({ messages }: { messages: { role: string; content: string }[] }) => {
      const toolMsgs = messages.filter((m) => m.role === 'tool');
      if (toolMsgs.length === 0) {
        return { text: '', toolCalls: [{ id: 't1', name: 'pve_hero_guide', args: { hero: 'legion_commander' } }] };
      }
      return { text: 'Daedalus grants 987654 damage.', toolCalls: [] };
    };
    const agent = createMidwayGuideAgent({ store, version: 24 });
    const defBody = parseMidwayGuideBody({ hero: 'legion_commander', lang: 'en' });
    const res = await agent.generate({ body: defBody, complete: hallucinatingComplete });
    expect(res.status).toBe('unsupported_answer');
    expect(await agent.readCached(defBody)).toBeNull();
    expect(store.map.size).toBe(0);
  });
});
