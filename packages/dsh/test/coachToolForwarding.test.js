import { describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PARAMETERS } from '../src/tools.js';
import { createDshService } from '../src/service.js';

const REAL_TRACE_FIXTURE = join(process.cwd(), 'packages/review-engine/test/fixtures/trace-9100904020.json.gz');

function makeHome() {
  return mkdtempSync(join(tmpdir(), 'dsh-coach-opt-'));
}

function makeScriptedCtx(turns) {
  const systems = [];
  let idx = 0;
  const ctx = {
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    },
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      async *stream(opts) {
        const sys = opts?.system ?? opts?.messages?.find((m) => m.role === 'system')?.content ?? '';
        systems.push(String(sys));
        const turn = turns[Math.min(idx, turns.length - 1)];
        idx += 1;
        const chunks = typeof turn === 'function' ? turn(opts) : turn;
        for (const c of chunks) yield c;
      },
    },
  };
  return { ctx, systems };
}

describe('Native DSH tool coach persona forwarding', () => {
  it('exposes the optional coach enum on replay_ask, player_coach, and pve_coach tool schemas', () => {
    for (const toolName of ['replay_ask', 'player_coach', 'pve_coach']) {
      expect(PARAMETERS[toolName].coach).toBeDefined();
      expect(PARAMETERS[toolName].coach.enum).toContain('axe');
      expect(PARAMETERS[toolName].coach.enum).toContain('gyrocopter');
      expect(PARAMETERS[toolName].coach.enum).toContain('played_hero');
    }
  });

  it('forwards args.coach into native coach.replay_ask system prompt', async () => {
    const home = makeHome();
    const traceDir = join(home, 'dota2ai', 'traces');
    mkdirSync(traceDir, { recursive: true });
    copyFileSync(REAL_TRACE_FIXTURE, join(traceDir, '9100904020.trace.json.gz'));

    const { ctx, systems } = makeScriptedCtx([
      [
        { type: 'text-delta', text: 'Beastmaster played on Dire in this match.' },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    ]);
    const svc = createDshService({
      ctx,
      env: { DSH_HOME: home },
      config: { telemetry: false },
      fetchImpl: async () => new Response('{}', { status: 404 }),
    });
    try {
      const res = await svc.coach.replay_ask({
        match_id: '9100904020',
        hero: 'beastmaster',
        lang: 'en',
        coach: 'invoker',
        question: 'Which hero did I play?',
      });
      expect(res.answer).toContain('Beastmaster');
      expect(systems.some((s) => s.includes('HERO DIGITAL-HUMAN COACH PERSONA (Invoker)'))).toBe(true);
    } finally {
      svc.shutdown();
      rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);

  it('forwards args.coach into native coach.pve_coach system prompt', async () => {
    const home = makeHome();
    const { ctx, systems } = makeScriptedCtx([
      [
        { type: 'tool-call-delta', index: 0, id: 'c1', name: 'pve_hero_guide', argumentsDelta: JSON.stringify({ hero: 'sniper' }) },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      [
        { type: 'text-delta', text: 'For Sniper on N5, prioritize your defensive save and high-socket endgame items.' },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    ]);
    const svc = createDshService({
      ctx,
      env: { DSH_HOME: home },
      config: { telemetry: false },
      fetchImpl: async () => new Response('{}', { status: 404 }),
    });
    try {
      const res = await svc.coach.pve_coach({
        hero: 'sniper',
        lang: 'en',
        coach: 'gyrocopter',
        question: 'How do I survive N5?',
      });
      expect(res.status).toBe('ok');
      expect(systems.some((s) => s.includes('HERO DIGITAL-HUMAN COACH PERSONA (Gyrocopter)'))).toBe(true);
    } finally {
      svc.shutdown();
      rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);

  it('forwards args.coach into native coach.player_coach system prompt', async () => {
    const home = makeHome();
    const recentPayload = {
      account_id: 12345678,
      source: 'opendota',
      matches: [
        {
          match_id: 9100000101,
          hero: { id: 44, slug: 'phantom_assassin', en: 'Phantom Assassin', zh: '幻影刺客' },
          won: false,
          kda: [2, 10, 4],
          duration: 2200,
          start_time: 1_796_000_000,
          lobby_type: 7,
          game_mode: 22,
          match_type: 'ranked',
          ranked: true,
          is_turbo: false,
          is_pve: false,
          is_standard_pvp: true,
          slot: 0,
          radiant: true,
        },
        {
          match_id: 9100000102,
          hero: { id: 44, slug: 'phantom_assassin', en: 'Phantom Assassin', zh: '幻影刺客' },
          won: false,
          kda: [3, 9, 5],
          duration: 2100,
          start_time: 1_796_003_600,
          lobby_type: 7,
          game_mode: 22,
          match_type: 'ranked',
          ranked: true,
          is_turbo: false,
          is_pve: false,
          is_standard_pvp: true,
          slot: 0,
          radiant: true,
        },
      ],
    };
    const { ctx, systems } = makeScriptedCtx([
      [
        {
          type: 'tool-call-delta',
          index: 0,
          id: 'p1',
          name: 'submit_player_review',
          argumentsDelta: JSON.stringify({
            verdict: 'Your last 2 ranked games ended in a 2-loss streak; prioritize parsing replays to inspect midgame timings.',
            root_causes: [{
              title: 'Recent 2-loss ranked stretch',
              claim: 'Both recent ranked matches ended in losses.',
              evidence: [{ refs: ['player:streak'], match_ids: [9100000101], fact: 'Current 2-loss streak' }],
              fix: { when: 'After laning phase', do: 'Farm core defensive items before forcing fights.', why: 'Reduces midgame deaths.' },
            }],
            win_playbook: [
              { stage: 'midgame_items', title: 'Stabilize midgame timings', when: 'Before grouping', do: 'Complete key defensive timing before taking fights.', why: 'Improves fight survival.' },
            ],
            working_strengths: [],
            priority_matches: [{ match_id: 9100000101, hero: 'Phantom Assassin', why: 'Inspect loss replay.' }],
            blind_spots: ['No vision or voice comms in match summary data.'],
          }),
        },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    ]);
    const svc = createDshService({
      ctx,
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
      const res = await svc.coach.player_coach({
        account: '12345678',
        scope: 'standard',
        lang: 'en',
        coach: 'oracle',
      });
      expect(res.status).toBe('ready');
      expect(systems.some((s) => s.includes('HERO DIGITAL-HUMAN COACH PERSONA (Oracle)'))).toBe(true);
    } finally {
      svc.shutdown();
      rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);
});
