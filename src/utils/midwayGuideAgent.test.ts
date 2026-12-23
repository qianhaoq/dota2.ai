import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAdvisorChat } from '../../lib/agent/advisorHttp.js';
import { createBucketStore, createFileStore, createJsonStore } from '../../lib/agent/stores.js';
import {
  GUIDE_SECTION_TITLES,
  SUBMIT_PVE_GUIDE_TOOL,
  createMidwayGuideAgent,
  guideCacheKey,
  hydrateGuideSpec,
  midwayGuideSystem,
  parseMidwayGuideBody,
  validateGuideSpec,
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
    const altSv = meta.opening_souvenirs[1];
    const items = meta.final_items.slice(0, 4);
    const high = meta.high_socket_items[0];
    return {
      text: '',
      toolCalls: [{
        id: 'submit_1',
        name: SUBMIT_PVE_GUIDE_TOOL.name,
        args: {
          verdict: `${guide.hero} 纯 N5 排名 #${meta.rank}（${meta.win_rate_pct}% 胜率），开局首选 ${sv.name}。`,
          openings: [
            { key: sv.key, badge: 'best', note: `${sv.win_pct}% 胜率，本英雄最优开局` },
            ...(altSv ? [{ key: altSv.key, badge: 'alt', note: `${altSv.win_pct}% 胜率备选` }] : []),
          ],
          avoid: [],
          build: [
            {
              item_key: high.key,
              role: '主容器',
              augments: [{ label: '传说强化增幅 +35%', tier: 'legendary' }, { label: '普通档 0% 勿插', tier: 'warn' }],
              tip: '高孔位放核心强化配稀有/传说增幅',
            },
            ...items.filter((x: any) => x.key !== high.key).slice(0, 3).map((it: any) => ({
              item_key: it.key,
              role: '属性锚',
              augments: [{ label: '装备属性 +100%', tier: 'rare' }],
              tip: '抬升核心属性与输出基数',
            })),
          ],
          socket_tools: [
            { tool: '升级器 1,500g', action: '优先升核心词条与强化增幅' },
            { tool: '净化器 625g', action: '二幕前洗掉负面词条' },
          ],
          skills: {
            early_buys: (meta.early_buys ?? []).slice(0, 2).map((x: any) => x.name),
            shard_scepter: `魔晶 ${meta.shard?.pick_pct ?? ''}%`,
            top_augments: (meta.top_augments ?? []).slice(0, 2).map((a: any) => ({ name: a.label, value: `${a.pick_pct}%` })),
          },
          exchange: {
            budget_title: '40 点均衡',
            tracks: ['相关资源 1-4', '强化 1-4'],
            survival_alt: '掉命多补相关资源 5-8',
          },
          boss_rules: [
            { cue: '木偶王保命', action: `${guide.personal_defense.name}：${guide.personal_defense.tip.slice(0, 36)}`, danger: 'high' },
            { cue: '飞轮纯伤', action: '走缺口躲避，不硬吃', danger: 'high' },
            { cue: '走位要点', action: guide.escape_tool.slice(0, 44), danger: 'med' },
          ],
        },
      }],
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
    const agent = createMidwayGuideAgent({ store, version: 25, now: () => 1_797_800_000_000 });
    const defBody = parseMidwayGuideBody({ hero: 'legion_commander', lang: 'zh' });

    // 1. Cold cache miss
    expect(await agent.readCached(defBody)).toBeNull();

    // 2. Concurrent cold calls deduplicate to strictly 1 LLM run (single-flight) and return hydrated visual guide_spec
    const [r1, r2, r3] = await Promise.all([
      agent.generate({ body: defBody, complete, manifestSecret: 'test-secret' }),
      agent.generate({ body: defBody, complete, manifestSecret: 'test-secret' }),
      agent.generate({ body: defBody, complete, manifestSecret: 'test-secret' }),
    ]);
    expect(llmStarts).toBe(1);
    expect(r1.status).toBe('ok');
    expect(r2.status).toBe('ok');
    expect(r3.status).toBe('ok');
    expect(r1.guide_spec?.openings[0].icon).toBe('s-stonehall_gauntlet');
    expect(r1.guide_spec?.build[0].icon).toMatch(/^i-/);
    expect(r1.guide_spec?.build[0].sockets).toBeGreaterThanOrEqual(5);
    expect(r1.guide_spec?.skills.early_6).toHaveLength(6);
    expect(r1.guide_spec?.skills.early_6[0].icon).toMatch(/^a-/);
    expect(r1.text).toContain(GUIDE_SECTION_TITLES.items_sockets.zh);
    expect(r1.evidence.length).toBeGreaterThan(0);
    expect(r1.turn_manifest).toBeTruthy();
    expect(store.map.has(guideCacheKey(25, 'zh', 'legion_commander'))).toBe(true);

    // 3. New cold instance reads guide_spec from durable store with 0 LLM calls and signs a fresh turn_manifest
    const coldAgent = createMidwayGuideAgent({ store, version: 25 });
    const hit = await coldAgent.readCached(defBody, { manifestSecret: 'test-secret' });
    expect(hit?.cached).toBe(true);
    expect(hit?.guide_spec?.verdict).toBe(r1.guide_spec?.verdict);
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

  it('parses structured 4-section Markdown fallbacks cleanly and includes submit_pve_guide guidance in all 4 languages', () => {
    for (const lang of ['en', 'zh', 'ru', 'es'] as const) {
      const sys = midwayGuideSystem(lang);
      expect(sys).toContain('submit_pve_guide');
      expect(sys).toContain('pve_hero_guide');
    }
    const hydrated = hydrateGuideSpec({
      verdict: '用勇气之霎持续打穿首领。',
      openings: [{ key: '石堂城护手', badge: 'best', note: '全队普攻触发勇气之霎' }],
      build: [
        { item_key: '艾莫克之鞋', role: '主容器', augments: [{ label: '传说强化增幅 +35%', tier: 'legendary' }], tip: '满孔配增幅' },
        { item_key: '代达罗斯之殇', role: '属性锚', augments: [{ label: '装备属性 +100%', tier: 'rare' }], tip: '堆面板' },
        { item_key: 'satanic', role: '保命装', augments: [{ label: '传说额外充能 +1', tier: 'legendary' }], tip: '双充能' },
        { item_key: 'black_king_bar', role: '免疫控', augments: [{ label: '物品冷却缩减', tier: 'core' }], tip: '挡终场连控' },
      ],
      socket_tools: [
        { tool: '升级器 1,500g', action: '升增幅' },
        { tool: '净化器 625g', action: '洗负面词条' },
      ],
      skills: {
        shard_scepter: '魔晶必买',
        top_augments: [
          { name: '勇气之霎·吸血', value: '+21%' },
          { name: '勇气之霎·几率', value: '+15%' },
        ],
      },
      exchange: { budget_title: '40 点均衡', tracks: ['资源 1-4', '强化 1-4'], survival_alt: '多命补资源 5-8' },
      boss_rules: [
        { cue: '飞轮', action: '走缺口', danger: 'high' },
        { cue: '连鞭', action: '提前开 BKB', danger: 'med' },
        { cue: '聚光灯', action: '走位进圈', danger: 'med' },
      ],
    }, { hero: 'legion_commander', lang: 'zh' });
    expect(hydrated?.openings[0].key).toBe('stonehall_gauntlet');
    expect(hydrated?.build[0].item_key).toBe('treads_of_ermacor');
    expect(hydrated?.build[0].sockets).toBe(7);
    expect(hydrated?.build[1].item_key).toBe('greater_crit');
    expect(hydrated?.build[1].sockets).toBe(3);

    // Incomplete submission omitting required sections (socket_tools/skills/exchange) or below schema minimums must be rejected
    expect(hydrateGuideSpec({
      verdict: '用勇气之霎持续打穿首领。',
      openings: [{ key: 'stonehall_gauntlet', badge: 'best', note: '核心开局' }],
      build: [
        { item_key: 'treads_of_ermacor', role: '主容器', augments: [], tip: '缺词条' },
        { item_key: 'greater_crit', role: '属性锚', augments: [], tip: '缺词条' },
        { item_key: 'satanic', role: '保命装', augments: [], tip: '仅三件' },
      ],
      boss_rules: [
        { cue: '飞轮', action: '走缺口', danger: 'high' },
        { cue: '连鞭', action: '开 BKB', danger: 'med' },
      ],
    }, { hero: 'legion_commander', lang: 'zh' })).toBeNull();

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

  it('rejects out-of-pool hero build items and opening souvenirs, preserves INTERACTIVE_LLM_PROFILE on initial & repair calls, replies to pending tool_call_ids, and rejects fabricated timestamps', async () => {
    const store = makeMemoryStore();
    const seenRepairMessages: any[][] = [];
    const seenProfiles: { extraBody: any; reasoningEffort: any }[] = [];
    let attempt = 0;
    const oracleRepairComplete = async ({ messages, extraBody, reasoningEffort }: { messages: any[]; extraBody?: any; reasoningEffort?: any }) => {
      seenProfiles.push({ extraBody, reasoningEffort });
      const toolMsgs = messages.filter((m) => m.role === 'tool');
      if (toolMsgs.length === 0) {
        return { text: '', toolCalls: [{ id: 't1', name: 'pve_hero_guide', args: { hero: 'oracle' } }] };
      }
      attempt += 1;
      if (attempt === 1) {
        // First submission illegally puts Stonehall Gauntlet + Satanic & Daedalus on Oracle (all absent from Oracle's pool)
        return {
          text: '',
          toolCalls: [{
            id: 'submit_bad',
            name: SUBMIT_PVE_GUIDE_TOOL.name,
            args: {
              verdict: 'Oracle supports the team through N5.',
              openings: [{ key: 'stonehall_gauntlet', badge: 'best', note: 'Invalid on Oracle' }],
              build: [
                { item_key: 'satanic', role: 'Save', augments: [{ label: 'Extra charge', tier: 'legendary' }], tip: 'Invalid on Oracle' },
                { item_key: 'greater_crit', role: 'DPS', augments: [{ label: 'Item stats', tier: 'rare' }], tip: 'Invalid on Oracle' },
                { item_key: 'octarine_core', role: 'Core', augments: [{ label: 'Augment amp', tier: 'legendary' }], tip: 'CDR' },
                { item_key: 'wind_waker', role: 'Save', augments: [{ label: 'Item active', tier: 'rare' }], tip: 'Dodge wheels' },
              ],
              socket_tools: [{ tool: 'Upgrader', action: 'Upgrade amp' }],
              skills: { shard_scepter: 'Buy Shard', top_augments: [{ name: 'Purifying Flames', value: 'Core' }] },
              exchange: { budget_title: '40 pts', tracks: ['Resources 1-4'], survival_alt: 'Add lives' },
              boss_rules: [
                { cue: 'Wheels', action: 'Use Wind Waker', danger: 'high' },
                { cue: 'Spotlight', action: 'Force Staff into light', danger: 'med' },
              ],
            },
          }],
        };
      }
      // Clone messages snapshot before runAgent appends the repair assistant turn in place
      seenRepairMessages.push([...messages]);
      return {
        text: '',
        toolCalls: [{
          id: 'submit_good',
          name: SUBMIT_PVE_GUIDE_TOOL.name,
          args: {
            verdict: 'Oracle sustains allies and dodges wheels.',
            openings: [{ key: 'wheel_of_fortune', badge: 'best', note: 'Strong N5 start' }],
            build: [
              { item_key: 'octarine_core', role: 'Core', augments: [{ label: 'Augment amp', tier: 'legendary' }], tip: 'Lower spell CDs' },
              { item_key: 'wind_waker', role: 'Save', augments: [{ label: 'Item active', tier: 'rare' }], tip: 'Steer over wheels' },
              { item_key: 'ultimate_scepter', role: 'Core', augments: [{ label: 'Item stats', tier: 'rare' }], tip: 'Boost spell output' },
              { item_key: 'force_staff', role: 'Save', augments: [{ label: 'Item active', tier: 'core' }], tip: 'Push into light' },
            ],
            socket_tools: [
              { tool: 'Upgrader', action: 'Upgrade amp' },
              { tool: 'Cleanser', action: 'Remove penalties' },
            ],
            skills: {
              shard_scepter: 'Buy Shard',
              top_augments: [
                { name: 'False Promise', value: 'Core' },
                { name: 'Purifying Flames', value: 'Core' },
              ],
            },
            exchange: { budget_title: '40 pts', tracks: ['Resources 1-4', 'Augments 1-4'], survival_alt: 'Add lives' },
            boss_rules: [
              { cue: 'Wheels', action: 'Use Wind Waker', danger: 'high' },
              { cue: 'Spotlight', action: 'Force Staff into light', danger: 'med' },
              { cue: 'Whip combo', action: 'Save False Promise', danger: 'high' },
            ],
          },
        }],
      };
    };

    const agent = createMidwayGuideAgent({ store, version: 25 });
    const oracleBody = parseMidwayGuideBody({ hero: 'oracle', lang: 'en' });
    const repaired = await agent.generate({ body: oracleBody, complete: oracleRepairComplete });
    expect(repaired.status).toBe('ok');
    expect(repaired.repair_rounds).toBe(1);
    expect(seenProfiles.length).toBeGreaterThanOrEqual(3);
    for (const prof of seenProfiles) {
      expect(prof.extraBody).toEqual({ thinking: { type: 'disabled' } });
      expect(prof.reasoningEffort).toBe('low');
    }
    expect(seenRepairMessages).toHaveLength(1);
    const lastRepairToolMsg = seenRepairMessages[0].at(-1);
    expect(lastRepairToolMsg).toMatchObject({ role: 'tool', tool_call_id: 'submit_bad' });
    expect(lastRepairToolMsg.content).toContain('openings[0].key:stonehall_gauntlet');
    expect(repaired.guide_spec?.openings.map((o: any) => o.key)).toEqual(['wheel_of_fortune']);
    expect(repaired.guide_spec?.build.map((b: any) => b.item_key)).not.toContain('satanic');
    expect(repaired.guide_spec?.build.map((b: any) => b.item_key)).not.toContain('greater_crit');

    // Also verify hydrateGuideSpec rejects off-hero opening souvenir even when all other required sections are valid
    expect(hydrateGuideSpec({
      verdict: 'Oracle supports the team through N5.',
      openings: [{ key: 'stonehall_gauntlet', badge: 'best', note: 'Off-hero opening' }],
      build: [
        { item_key: 'octarine_core', role: 'Core', augments: [{ label: 'Augment amp', tier: 'legendary' }], tip: 'CDR' },
        { item_key: 'wind_waker', role: 'Save', augments: [{ label: 'Item active', tier: 'rare' }], tip: 'Dodge wheels' },
        { item_key: 'ultimate_scepter', role: 'Core', augments: [{ label: 'Item stats', tier: 'rare' }], tip: 'Output' },
        { item_key: 'force_staff', role: 'Save', augments: [{ label: 'Item active', tier: 'core' }], tip: 'Push' },
      ],
      socket_tools: [
        { tool: 'Upgrader', action: 'Upgrade amp' },
        { tool: 'Cleanser', action: 'Remove penalties' },
      ],
      skills: {
        shard_scepter: 'Buy Shard',
        top_augments: [
          { name: 'False Promise', value: 'Core' },
          { name: 'Purifying Flames', value: 'Core' },
        ],
      },
      exchange: { budget_title: '40 pts', tracks: ['Resources 1-4', 'Augments 1-4'], survival_alt: 'Add lives' },
      boss_rules: [
        { cue: 'Wheels', action: 'Use Wind Waker', danger: 'high' },
        { cue: 'Spotlight', action: 'Force Staff', danger: 'med' },
        { cue: 'Whip', action: 'Save False Promise', danger: 'high' },
      ],
    }, { hero: 'oracle', lang: 'en' })).toBeNull();

    // Verify an incomplete submission missing socket_tools/skills/exchange triggers repair and is never accepted as-is
    let partialAttempts = 0;
    const partialComplete = async ({ messages }: { messages: any[] }) => {
      const toolMsgs = messages.filter((m) => m.role === 'tool');
      if (toolMsgs.length === 0) {
        return { text: '', toolCalls: [{ id: 'p1', name: 'pve_hero_guide', args: { hero: 'oracle' } }] };
      }
      partialAttempts += 1;
      return {
        text: '',
        toolCalls: [{
          id: `submit_partial_${partialAttempts}`,
          name: SUBMIT_PVE_GUIDE_TOOL.name,
          args: {
            verdict: 'Oracle supports allies cleanly.',
            openings: [{ key: 'wheel_of_fortune', badge: 'best', note: 'Best start' }],
            build: [
              { item_key: 'octarine_core', role: 'Core', augments: [], tip: 'CDR' },
              { item_key: 'wind_waker', role: 'Save', augments: [], tip: 'Dodge' },
              { item_key: 'force_staff', role: 'Save', augments: [], tip: 'Push' },
            ],
            boss_rules: [
              { cue: 'Wheels', action: 'Use Wind Waker', danger: 'high' },
              { cue: 'Spotlight', action: 'Force Staff', danger: 'med' },
            ],
          },
        }],
      };
    };
    const partialRes = await agent.generate({ body: parseMidwayGuideBody({ hero: 'oracle', lang: 'en', points: 60 }), complete: partialComplete });
    expect(partialRes.status).toBe('unsupported_answer');
    expect(partialRes.repair_rounds).toBe(1);
    expect(partialAttempts).toBe(2);

    // Fabricated timestamp ("At 99:59") fails verification (kind: 'time') and is NEVER returned ok or cached
    const fakeClockComplete = async ({ messages }: { messages: any[] }) => {
      const toolMsgs = messages.filter((m) => m.role === 'tool');
      if (toolMsgs.length === 0) {
        return { text: '', toolCalls: [{ id: 't1', name: 'pve_hero_guide', args: { hero: 'axe' } }] };
      }
      return {
        text: [
          '## Core Gameplan & Opening Souvenirs\n- Start strong on Axe and fight at 99:59.',
          '## Endgame Build & Per-Item Socket / Augment Plan\n- Build survivability items for N5.',
          '## Early Buys, Skill Order & Core Augments\n- Max Counter Helix early.',
          '## Strange Exchange & Cogliacci Finale / Encore Plan\n- At 99:59 the boss attacks.',
        ].join('\n\n'),
        toolCalls: [],
      };
    };
    const axeBody = parseMidwayGuideBody({ hero: 'axe', lang: 'en' });
    const badClockRes = await agent.generate({ body: axeBody, complete: fakeClockComplete });
    expect(badClockRes.status).toBe('unsupported_answer');
    expect(await agent.readCached(axeBody)).toBeNull();
  });

  it('verifies each Strange Exchange track independently so adjacent Fortune and Offense % chips never false-trigger luck_drop_rate_claim while real false Luck claims remain blocked', async () => {
    expect(validateGuideSpec({ verdict: 'Short' }, { hero: 'sniper', lang: 'zh' })).toEqual({ spec: null, reason: 'verdict_too_short' });
    const store = makeMemoryStore();
    const makeTracksComplete = (tracks: string[]) => async ({ messages }: { messages: any[] }) => {
      const toolMsgs = messages.filter((m) => m.role === 'tool');
      if (toolMsgs.length === 0) {
        return {
          text: '',
          toolCalls: [
            { id: 't1', name: 'pve_hero_guide', args: { hero: 'sniper' } },
            { id: 't2', name: 'pve_exchange_planner', args: { hero: 'sniper', points: 40, goal: 'balanced' } },
            { id: 't3', name: 'pve_inrun_decisions', args: { topic: 'all' } },
          ],
        };
      }
      return {
        text: '',
        toolCalls: [{
          id: 'submit_tracks',
          name: SUBMIT_PVE_GUIDE_TOOL.name,
          args: {
            verdict: '狙击手开局选训练瞄准镜，终场走位躲飞轮。',
            openings: [{ key: 'training_scope', badge: 'best', note: '暗杀强化稳过' }],
            build: [
              { item_key: 'treads_of_ermacor', role: '主容器', augments: [{ label: '强化增幅 +35%', tier: 'legendary' }], tip: '满孔配增幅' },
              { item_key: 'greater_crit', role: '核心', augments: [{ label: '装备属性 +100%', tier: 'legendary' }], tip: '堆输出' },
              { item_key: 'hydras_breath', role: '输出', augments: [{ label: '装备属性 +100%', tier: 'legendary' }], tip: '铺孔输出' },
              { item_key: 'satanic', role: '保命', augments: [{ label: '装备额外充能 +1', tier: 'legendary' }], tip: '双充能吸血' },
            ],
            socket_tools: [
              { tool: '升级器 1,500g', action: '升核心词条' },
              { tool: '净化器 625g', action: '清负面词条' },
            ],
            skills: {
              shard_scepter: '优先魔晶',
              top_augments: [
                { name: '爆头 · 伤害与击退', value: '核心' },
                { name: '爆头 · 触发概率', value: '核心' },
              ],
            },
            exchange: {
              budget_title: '40 点稳过 N5',
              tracks,
              survival_alt: '多命走资源 1-8',
            },
            boss_rules: [
              { cue: '灯圈移位', action: '先躲钩再打', danger: 'high' },
              { cue: '成排飞轮', action: '对齐缺口走', danger: 'high' },
              { cue: '独轮车', action: '两侧躲尾气', danger: 'med' },
            ],
          },
        }],
      };
    };

    const logs: string[] = [];
    const agent = createMidwayGuideAgent({ store, version: 26, log: (m) => logs.push(m) });
    // Real Sniper N5 exchange plan: Fortune track right before Offense +5% track must PASS
    const good = await agent.generate({
      body: parseMidwayGuideBody({ hero: 'sniper', lang: 'zh', points: 40, goal: 'balanced' }),
      complete: makeTracksComplete(['运气 1–4｜第4格传说强化概率翻倍', '进攻 5–7｜攻速+5%']),
    });
    expect(good.status).toBe('ok');
    expect(good.repair_rounds).toBe(0);

    // Genuine false Luck % claim on a single track must STILL be rejected and logged
    const bad = await agent.generate({
      body: parseMidwayGuideBody({ hero: 'sniper', lang: 'zh', points: 60, goal: 'balanced' }),
      complete: makeTracksComplete(['运气 1–4｜运气直接提高掉落率 50%', '进攻 5–7｜攻速+5%']),
    });
    expect(bad.status).toBe('unsupported_answer');
    expect(logs.some((m) => m.includes('luck_drop_rate_claim'))).toBe(true);
  });
});
