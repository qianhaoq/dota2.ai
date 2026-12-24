import { describe, expect, it, afterEach } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDshService } from '../src/service.js';
import { createDshApiFetch } from '../src/client/transport.ts';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TRACE_FIXTURE = join(REPO_ROOT, 'packages/review-engine/test/fixtures/trace-9100904020.json.gz');

const temps = [];
function makeHome() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-streaming-parity-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop(), { recursive: true, force: true });
  }
});

async function readSseFrames(response) {
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const text = await response.text();
  return text
    .split('\n\n')
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const line = block.split('\n').find((l) => l.startsWith('data:'));
      return line ? JSON.parse(line.slice(5).trim()) : null;
    })
    .filter(Boolean);
}

function makeRemote(svc) {
  return {
    request: async (req, signal) => ({ ok: true, value: await svc.handleRequest(req, signal) }),
    stream: (req, signal) => svc.handleStream(req, signal),
    getProfile: async () => ({ ok: true, value: await svc.getProfile() }),
    saveProfile: async (patch) => ({ ok: true, value: await svc.saveProfile(patch) }),
  };
}

function makeScriptedCtx(turns) {
  let idx = 0;
  return {
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    },
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      async *stream(opts) {
        const turn = turns[Math.min(idx, turns.length - 1)];
        idx += 1;
        const chunks = typeof turn === 'function' ? turn(opts) : turn;
        for (const c of chunks) yield c;
      },
    },
  };
}

describe('Midway panel', () => {
  it('uses the host model with tool-calling streaming for event questions and four-player reviews and emits only verified frames', async () => {
    const home = makeHome();
    const askReply = 'Start with Training Scope and keep moving in short bursts around the spotlight.';
    const reviewReply = 'You reached level 27 in this run; stay inside the spotlight and dodge each hook before committing Take Aim.';
    const ctx = makeScriptedCtx([
      // Turn 1 (ask): call pve_hero_guide, then stream verified coaching prose.
      [
        { type: 'tool-call-delta', index: 0, id: 't1', name: 'pve_hero_guide', argumentsDelta: JSON.stringify({ hero: 'sniper' }) },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      [
        { type: 'text-delta', text: askReply },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      // Turn 2 (review with match): call pve_run_inspection, then stream verified review prose.
      [
        { type: 'tool-call-delta', index: 0, id: 't2', name: 'pve_run_inspection', argumentsDelta: JSON.stringify({}) },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      [
        { type: 'text-delta', text: reviewReply },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      // Turn 3 (review without calling pve_run_inspection — fails closed after 1 repair attempt).
      [
        { type: 'text-delta', text: 'Stay inside the light.' },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      [
        { type: 'text-delta', text: 'Still without inspecting the run.' },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    ]);
    const id = '9139904700';
    const match = {
      match_id: Number(id), lobby_type: 12, game_mode: 19, start_time: 1797148796,
      players: [2, 105, 98, 35].map(hero_id => ({ hero_id, item_neutral: 12422, level: 27, personaname: 'PRIVATE' })),
    };
    const service = createDshService({
      ctx, env: { DSH_HOME: home, MIDWAY_LIVE_DISABLED: '1' }, config: { telemetry: false },
      fetchImpl: async url => String(url).endsWith('/matches/' + id)
        ? Response.json(match) : new Response('{}', { status: 404 }),
    });
    const apiFetch = createDshApiFetch(makeRemote(service));
    const ask = async (body) => readSseFrames(await apiFetch('/api/pve/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hero: 'sniper', lang: 'en', question: 'Where do I move?', ...body }),
    }));
    try {
      expect(await (await apiFetch('/api/pve/updates/sniper')).json()).toMatchObject({ canSearch: false });
      const run = await (await apiFetch('/api/pve/matches/' + id)).json();
      expect(run.players).toHaveLength(4);
      expect(JSON.stringify(run)).not.toContain('PRIVATE');
      const askFrames = await ask({ mode: 'ask' });
      expect(askFrames).toContainEqual({ step: { tool: 'pve_hero_guide', args: { hero: 'sniper' }, about: 'Sniper' } });
      expect(askFrames).toContainEqual({ delta: askReply });
      expect(askFrames).toContainEqual({ evidence: expect.arrayContaining([expect.objectContaining({ kind: 'guide' })]) });
      expect(askFrames.at(-1)).toEqual({ done: true });

      const reviewFrames = await ask({ mode: 'review', run: { id } });
      expect(reviewFrames).toContainEqual({ step: { tool: 'pve_run_inspection', args: {} } });
      expect(reviewFrames).toContainEqual({ delta: reviewReply });
      expect(reviewFrames).toContainEqual({ evidence: expect.arrayContaining([expect.objectContaining({ kind: 'match', detail: 'Level 27' })]) });
      expect(reviewFrames.at(-1)).toEqual({ done: true });

      const ungrounded = await ask({ mode: 'review', run: { stage: 'encore' } });
      expect(ungrounded.some(f => f.error === 'unsupported_answer')).toBe(true);
      expect(ungrounded.at(-1)).toEqual({ done: true });
    } finally {
      service.shutdown();
    }
  });

  it('streams and locally caches Agent-Core N5 hero guides via GET/POST /api/pve/guide', async () => {
    const home = makeHome();
    const guideBody = [
      '## Core Gameplan & Opening Souvenirs\n- Start with Side Gunner on Sniper.',
      '## Endgame Build & Per-Item Socket / Augment Plan\n- Socket Item stats into Daedalus (3 sockets) and Augment amplification into Hydra\'s Breath (5 sockets).',
      '## Early Buys, Skill Order & Core Augments\n- Max Shrapnel first.',
      '## Strange Exchange & Cogliacci Finale / Encore Plan\n- Keep Blink ready for Spotlight.',
    ].join('\n\n');
    const ctx = makeScriptedCtx([
      [
        { type: 'tool-call-delta', index: 0, id: 'g1', name: 'pve_hero_guide', argumentsDelta: JSON.stringify({ hero: 'sniper' }) },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      [
        { type: 'text-delta', text: guideBody },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    ]);
    const service = createDshService({
      ctx, env: { DSH_HOME: home, MIDWAY_LIVE_DISABLED: '1' }, config: { telemetry: false },
      fetchImpl: async () => new Response('{}', { status: 404 }),
    });
    const apiFetch = createDshApiFetch(makeRemote(service));
    try {
      expect(await (await apiFetch('/api/pve/guide/sniper?lang=en')).json()).toEqual({ status: 'miss' });
      const first = await readSseFrames(await apiFetch('/api/pve/guide', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hero: 'sniper', lang: 'en' }),
      }));
      expect(first).toContainEqual({ step: { tool: 'pve_hero_guide', args: { hero: 'sniper' }, about: 'Sniper' } });
      expect(first).toContainEqual({ delta: guideBody });
      expect(first.at(-1)).toEqual({ done: true });

      // Subsequent GET and POST hit local cache without consuming any scripted LLM turn
      const peek = await (await apiFetch('/api/pve/guide/sniper?lang=en')).json();
      expect(peek.status).toBe('hit');
      expect(peek.guide.text).toBe(guideBody);
      const second = await readSseFrames(await apiFetch('/api/pve/guide', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hero: 'sniper', lang: 'en' }),
      }));
      expect(second.some(f => f.cached === true && f.text === guideBody)).toBe(true);
      expect(second.at(-1)).toEqual({ done: true });
    } finally {
      service.shutdown();
    }
  });
});

describe('DSH streaming parity across team-audit, patch/chat, and players/:id/coach (PR-5)', () => {
  it('streams SSE tool steps and final ready audit via /api/agent/:id/team-audit/stream', async () => {
    const home = makeHome();
    const traceDir = join(home, 'dota2ai', 'traces');
    mkdirSync(traceDir, { recursive: true });
    copyFileSync(TRACE_FIXTURE, join(traceDir, '9100904020.trace.json.gz'));

    const ctx = makeScriptedCtx([
      [
        { type: 'tool-call-delta', index: 0, id: 't1', name: 'inspect_death', argumentsDelta: JSON.stringify({ hero: 'undying', n: 1 }) },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      [
        {
          type: 'tool-call-delta',
          index: 0,
          id: 'sub1',
          name: 'submit_team_audit',
          argumentsDelta: JSON.stringify({
            headline: 'Dire dropped early laning momentum after Undying fell at 1:20.',
            phase_verdicts: [
              {
                phase: 'laning',
                phase_summary: 'Undying fell at 1:20 during early lane skirmishing.',
                team_shared: false,
                culprits: [
                  {
                    hero: 'undying',
                    tag: 'Early Fountain Trip',
                    roast: 'Undying took an early trip back to fountain at 1:20.',
                    evidence: [{ refs: ['death:undying:1'], fact: '1:20 death recorded for undying.' }],
                  },
                ],
                redeemed: [],
              },
              {
                phase: 'midgame',
                phase_summary: 'Beastmaster fell at 11:03 in the midgame.',
                team_shared: true,
                culprits: [],
                redeemed: [],
              },
              {
                phase: 'late_fights',
                phase_summary: 'Late fights swung against Dire.',
                team_shared: true,
                culprits: [],
                redeemed: [],
              },
            ],
            reversal_arcs: [],
            blind_spots: ['Replays do not record fog of war or team voice comms.'],
          }),
        },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    ]);

    const svc = createDshService({
      ctx,
      env: { DSH_HOME: home },
      config: { telemetry: false },
      fetchImpl: async () => new Response('{}', { status: 404 }),
    });
    const apiFetch = createDshApiFetch(makeRemote(svc));

    try {
      const res = await apiFetch('/api/agent/9100904020/team-audit/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ side: 'dire', tone: 'spicy', lang: 'en' }),
      });
      const frames = await readSseFrames(res);
      expect(frames.some((f) => f.step?.tool === 'inspect_death')).toBe(true);
      const ready = frames.find((f) => f.status === 'ready');
      expect(ready).toBeDefined();
      expect(ready.audit?.headline).toContain('Undying');
      expect(frames.at(-1)).toEqual({ done: true });

      // Preserves recoverable `no_trace` / `winner_unknown` statuses without collapsing them into generic failures.
      const noTraceFrames = await readSseFrames(await apiFetch('/api/agent/9999999999/team-audit/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ side: 'loser', tone: 'spicy', lang: 'en' }),
      }));
      expect(noTraceFrames).toEqual([{ status: 'no_trace' }, { done: true }]);

      // Verify runTeamAuditStream preserves winner_unknown through the SSE consumer too.
      const { configureDota2AiRuntime } = await import('../../../src/runtime/dota2aiRuntime');
      const { runTeamAuditStream } = await import('../../../src/agent/api');
      const restoreRuntime = configureDota2AiRuntime({
        surface: 'dsh',
        apiFetch: async () => new Response('data: {"status":"winner_unknown"}\n\ndata: {"done":true}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        }),
      });
      try {
        const wu = await runTeamAuditStream('9100904020', { side: 'loser', lang: 'en' });
        expect(wu).toEqual({ status: 'winner_unknown' });
      } finally {
        restoreRuntime();
      }
    } finally {
      svc.shutdown();
    }
  }, 20_000);

  it('streams text_delta and emits turn_manifest on /api/patch/chat so turn 2 verifies against turn 1 tools', async () => {
    const home = makeHome();
    const ctx = makeScriptedCtx([
      // Turn 1 step 1: call patch_overview
      [
        { type: 'tool-call-delta', index: 0, id: 'p1', name: 'patch_overview', argumentsDelta: '{}' },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      // Turn 1 step 2: stream text_delta referencing patch 7.42
      [
        { type: 'text-delta', index: 0, text: 'Patch ' },
        { type: 'text-delta', index: 0, text: '7.42 is the current release covered by the patch overview.' },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      // Turn 2 step 1: answer directly using fact backed by turn 1's signed turn_manifest
      [
        { type: 'text-delta', index: 0, text: 'As noted from the overview, patch 7.42 is active.' },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    ]);

    const svc = createDshService({
      ctx,
      env: { DSH_HOME: home },
      config: { telemetry: false },
      fetchImpl: async () => new Response('{}', { status: 404 }),
    });
    const apiFetch = createDshApiFetch(makeRemote(svc));

    try {
      const res1 = await apiFetch('/api/patch/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: 'What is the current patch?', lang: 'en', history: [] }),
      });
      const frames1 = await readSseFrames(res1);
      expect(frames1.some((f) => f.step?.tool === 'patch_overview')).toBe(true);
      const deltas1 = frames1.filter((f) => typeof f.delta === 'string').map((f) => f.delta).join('');
      expect(deltas1).toContain('7.42');
      const manifestFrame = frames1.find((f) => typeof f.turn_manifest === 'string' && f.turn_manifest.length > 0);
      expect(manifestFrame).toBeDefined();
      expect(frames1.at(-1)).toEqual({ done: true });

      const answer1 = frames1.find((f) => typeof f.replace_text === 'string')?.replace_text || deltas1;
      const res2 = await apiFetch('/api/patch/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          question: 'Confirm the patch number again',
          lang: 'en',
          history: [{ q: 'What is the current patch?', a: answer1, turn_manifest: manifestFrame.turn_manifest }],
        }),
      });
      const frames2 = await readSseFrames(res2);
      const deltas2 = frames2.filter((f) => typeof f.delta === 'string').map((f) => f.delta).join('');
      const replaced2 = frames2.find((f) => typeof f.replace_text === 'string');
      expect((replaced2?.replace_text ?? deltas2)).toContain('7.42');
      expect(frames2.some((f) => f.error)).toBe(false);
      expect(frames2.at(-1)).toEqual({ done: true });
    } finally {
      svc.shutdown();
    }
  });

  it('validates model, bounds siteFetch timeout, and streams live tool steps on /api/agent/players/:id/coach', async () => {
    const home = makeHome();
    let fetchCalls = 0;

    // 1. Invalid model rejected before hitting siteFetch.
    const svcBadModel = createDshService({
      ctx: makeScriptedCtx([]),
      env: { DSH_HOME: home },
      config: { telemetry: false },
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response('{}', { status: 200 });
      },
    });
    try {
      const frames = await readSseFrames(await createDshApiFetch(makeRemote(svcBadModel))('/api/agent/players/86745912/coach', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'standard', lang: 'zh', model: 'dsh.unknown.missing' }),
      }));
      expect(fetchCalls).toBe(0);
      expect(frames).toEqual([{ error: 'invalid_model' }, { done: true }]);
    } finally {
      svcBadModel.shutdown();
    }

    // 2. Stalling siteFetch aborts cleanly via apiTimeoutMs.
    const svcTimeout = createDshService({
      ctx: makeScriptedCtx([]),
      env: { DSH_HOME: home },
      config: { telemetry: false },
      apiTimeoutMs: 40,
      fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal.reason ?? new DOMException('Aborted', 'TimeoutError')), { once: true });
      }),
    });
    try {
      const frames = await readSseFrames(await createDshApiFetch(makeRemote(svcTimeout))('/api/agent/players/86745912/coach', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'standard', lang: 'zh' }),
      }));
      expect(frames).toEqual([{ error: 'failed' }, { done: true }]);
    } finally {
      svcTimeout.shutdown();
    }

    // 3. Normal diagnosis streams player_dossier step, live mechanics_lookup tool step, and final ready payload.
    const recentPayload = {
      account_id: 86745912,
      source: 'opendota',
      matches: [
        { match_id: 9100000101, start_time: 1_796_000_000, duration: 2200, hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', slug: 'phantom_assassin' }, slot: 0, radiant: true, won: false, kda: [2, 10, 4], game_mode: 22, lobby_type: 7, match_type: 'ranked', ranked: true, is_turbo: false, is_pve: false, is_standard_pvp: true },
        { match_id: 9100000102, start_time: 1_796_003_600, duration: 2100, hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', slug: 'phantom_assassin' }, slot: 0, radiant: true, won: false, kda: [3, 9, 5], game_mode: 22, lobby_type: 7, match_type: 'ranked', ranked: true, is_turbo: false, is_pve: false, is_standard_pvp: true },
      ],
    };
    const ctxCoach = makeScriptedCtx([
      [
        { type: 'tool-call-delta', index: 0, id: 'm1', name: 'mechanics_lookup', argumentsDelta: JSON.stringify({ source: 'kb', mode: 'item', item: 'black_king_bar' }) },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      [
        {
          type: 'tool-call-delta',
          index: 0,
          id: 'sub1',
          name: 'submit_player_review',
          argumentsDelta: JSON.stringify({
            verdict: '近 2 场天梯遭遇 2 连败，需优先排查前中期关键装节奏。',
            root_causes: [{
              title: '近期天梯连败需要补齐录像核查关键装节点',
              claim: '近 2 场天梯均告失利。',
              evidence: [{ refs: ['player:streak'], match_ids: [9100000101], fact: '当前 2 连败' }],
              fix: { when: '10:00 后', do: '优先收线刷出关键防御装再接正面团', why: '减少无装备硬拼', items: ['black_king_bar'] },
            }],
            win_playbook: [
              { stage: 'midgame_items', title: '先出关键防御装再接正面团', when: '10:00–25:00', do: '补出黑皇杖后再带队先手', why: '提升中期团战容错', items: ['black_king_bar'] },
              { stage: 'closing_buyback', title: '赢团转推建筑控节奏', when: '打赢关键团后', do: '立刻推进外塔或肉山', why: '防止被拖入后期翻盘' },
            ],
            working_strengths: [],
            priority_matches: [{ match_id: 9100000101, hero: '幻影刺客', why: '连败代表局' }],
            blind_spots: ['无视野与语音数据。'],
          }),
        },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    ]);

    const svcCoach = createDshService({
      ctx: ctxCoach,
      env: { DSH_HOME: home },
      config: { telemetry: false },
      fetchImpl: async (url) => {
        if (String(url).includes('/recent')) {
          return new Response(JSON.stringify(recentPayload), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    try {
      const frames = await readSseFrames(await createDshApiFetch(makeRemote(svcCoach))('/api/agent/players/86745912/coach', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'standard', lang: 'zh' }),
      }));
      const stepTools = frames.filter((f) => f.step?.tool).map((f) => f.step.tool);
      expect(stepTools).toContain('player_dossier');
      expect(stepTools).toContain('mechanics_lookup');
      const ready = frames.find((f) => f.status === 'ready');
      expect(ready).toBeDefined();
      expect(ready.review?.verdict).toContain('2 连败');
      expect(frames.at(-1)).toEqual({ done: true });
    } finally {
      svcCoach.shutdown();
    }
  });
});
