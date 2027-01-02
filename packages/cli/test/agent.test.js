import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createAgentRouter } from '../../../lib/agent/router.js';
import { run } from '../src/cli.js';
import { parseAccount, createCoachApi, ASK_TIMEOUT_MS } from '../src/coachApi.js';

/**
 * The CLI against the real agent router on a local port, over the
 * parsed fixtures: what an agent runs is what the site serves.
 */
const express = createRequire(import.meta.url)('express');
const load = (f) => JSON.parse(readFileSync(new URL(`../../../src/fixtures/coach/${f}`, import.meta.url), 'utf8'));
const matches = new Map([[9091400302, load('match9091400302.parsed.json')], [9094562824, load('match9094562824.parsed.json')]]);
const ACCOUNT = 123456789;

let server; let env;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  const service = {
    availability: async (id) => ({
      trace: String(id) === '9091400302',
      can_parse: true,
      model_configured: true,
      heroes: [{ hero: 'tidehunter', team: 'radiant', hero_id: 29, en: 'Tidehunter', zh: '潮汐猎人' }],
      parse: { status: 'none' },
    }),
    modelOf: () => false,
    chat: async ({ hero, question, onEvent }) => {
      if (question === '__stream_ok__') {
        onEvent?.({ type: 'text_delta', delta: 'Streamed ' });
        onEvent?.({ type: 'text_delta', delta: `answer for ${hero}` });
        return {
          status: 'ok',
          text: `Streamed answer for ${hero}`,
          stream_matches: true,
          tool_calls: [],
          unverified: [],
        };
      }
      if (question === '__stream_replace__') {
        onEvent?.({ type: 'text_delta', delta: 'Unverified enemy ward vision claim.' });
        return {
          status: 'ok',
          text: 'Verified replay-only answer.',
          stream_matches: false,
          tool_calls: [],
          unverified: [{ kind: 'sight', text: 'enemy ward vision' }],
        };
      }
      if (question === '__stream_reset__') {
        onEvent?.({ type: 'text_delta', delta: 'First aborted draft' });
        onEvent?.({ type: 'text_reset' });
        onEvent?.({ type: 'text_delta', delta: 'Clean final answer.' });
        return {
          status: 'ok',
          text: 'Clean final answer.',
          stream_matches: true,
          tool_calls: [],
          unverified: [],
        };
      }
      return {
        status: 'ok',
        text: `Replay answer for ${hero}: ${question}`,
        tool_calls: [],
        unverified: [],
      };
    },
  };
  app.use(createAgentRouter({
    service,
    getMatchDetail: async (id) => {
      const m = matches.get(Number(id));
      if (!m) throw Object.assign(new Error('HTTP 404'), { status: 404, upstream: 'opendota' });
      return structuredClone(m);
    },
    resolveClientIp: () => 'test',
    mapError: (e) => ({ status: e.status === 404 ? 404 : 502, body: { error: e.message } }),
    recent: {
      get: async (id) => ({
        account_id: id,
        matches: id === ACCOUNT ? [
          { match_id: 9094562824, start_time: matches.get(9094562824).start_time, duration: 2000, hero: { id: 123, en: 'Hoodwink', zh: '森海飞霞' }, slot: 3, radiant: true, won: false, kda: [1, 2, 3] },
          { match_id: 9091400302, start_time: matches.get(9091400302).start_time, duration: 2722, hero: { id: 29, en: 'Tidehunter', zh: '潮汐猎人' }, slot: 0, radiant: true, won: false, kda: [6, 12, 15] },
        ] : [],
        empty_hint: id === ACCOUNT ? null : 'private_or_no_matches',
      }),
    },
  }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  env = { DOTA2AI_API_BASE: `http://127.0.0.1:${server.address().port}` };
});
afterAll(() => { server?.close(); });

const sink = () => { let s = ''; return { write: (x) => { s += x; }, get text() { return s; } }; };
async function cli(...args) {
  const out = sink(); const err = sink();
  const code = await run(args, { stdout: out, stderr: err, env });
  return { code, out: out.text, err: err.text };
}

describe('dota2ai scoreboard', () => {
  it('renders a hero scoreboard in zh or en and outputs stable JSON with --json', async () => {
    const r = await cli('scoreboard', '9091400302', '--hero', 'tidehunter', '--lang', 'zh');
    expect(r.code).toBe(0);
    expect(r.out).toContain('潮汐猎人');
    expect(r.out).toContain('https://dota2.ai/r/9091400302?hero=tidehunter&lang=zh');

    const j = JSON.parse((await cli('scoreboard', '9091400302', '--hero', '29', '--json')).out);
    expect(Object.keys(j)).toEqual(['schema', 'match', 'player', 'spikes', 'timeline', 'data_gaps', 'url']);
    expect(j.schema).toBe('dota2.ai/scoreboard@1');
    expect(j.player.hero.id).toBe(29);
    expect(j.url).toBe('https://dota2.ai/r/9091400302?hero=tidehunter');

    const roster = JSON.parse((await cli('scoreboard', '9091400302', '--json')).out);
    expect(roster.players).toHaveLength(10);
  });
});

describe('dota2ai recent / ask', () => {
  it('recent accepts a friend code or a profile link', async () => {
    expect(parseAccount('https://steamcommunity.com/profiles/76561198083722517')).toBe(String(76561198083722517n - 76561197960265728n));
    expect(() => parseAccount('https://steamcommunity.com/id/someone')).toThrow(/friend code/);
    const r = await cli('recent', String(ACCOUNT), '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).matches.map((m) => m.match_id)).toEqual([9094562824, 9091400302]);
    const empty = await cli('recent', '42', '--lang', 'zh');
    expect(empty.out).toContain('没有公开比赛');
  });

  it('ask streams a replay-backed follow-up answer', async () => {
    const r = await cli('ask', '9091400302', '--hero', 'tidehunter', 'why', 'did', 'I', 'lose', 'fights', '--json');
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.question).toBe('why did I lose fights');
    expect(j.source).toBe('replay');
    expect(j.answer).toContain('Replay answer for tidehunter: why did I lose fights');
  });

  it('ask handles live SSE delta, replace_text, and text_reset frames in CLI and coachApi (stdio MCP)', async () => {
    // 1) Pure delta stream (`stream_matches: true` -> router sends only `delta` + `done`, no `text`)
    const rJson = await cli('ask', '9091400302', '--hero', 'tidehunter', '__stream_ok__', '--json');
    expect(rJson.code).toBe(0);
    expect(JSON.parse(rJson.out).answer).toBe('Streamed answer for tidehunter');

    const rPlain = await cli('ask', '9091400302', '--hero', 'tidehunter', '__stream_ok__');
    expect(rPlain.code).toBe(0);
    expect(rPlain.out.trim()).toBe('Streamed answer for tidehunter');

    const api = createCoachApi({ env });
    const mcpRes = await api.ask('9091400302', 'tidehunter', '__stream_ok__');
    expect(mcpRes.answer).toBe('Streamed answer for tidehunter');

    // 2) Verification repair (`delta` followed by `replace_text`): never leaks unverified draft
    const repJson = await cli('ask', '9091400302', '--hero', 'tidehunter', '__stream_replace__', '--json');
    expect(repJson.code).toBe(0);
    const repObj = JSON.parse(repJson.out);
    expect(repObj.answer).toBe('Verified replay-only answer.');
    expect(repObj.unverified).toEqual([{ kind: 'sight', text: 'enemy ward vision' }]);

    const repPlain = await cli('ask', '9091400302', '--hero', 'tidehunter', '__stream_replace__');
    expect(repPlain.code).toBe(0);
    expect(repPlain.out.trim()).toBe('Verified replay-only answer.');
    expect(repPlain.out).not.toContain('Unverified enemy ward');

    // 3) Reset frame (`delta` -> `replace_text: ""` -> `delta`)
    const resetRes = await api.ask('9091400302', 'tidehunter', '__stream_reset__');
    expect(resetRes.answer).toBe('Clean final answer.');

    // 4) CRLF chunk-split SSE framing
    const crlfApi = createCoachApi({
      env: { DOTA2AI_API_BASE: 'http://x' },
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        body: (async function* () {
          yield new TextEncoder().encode('data: {"delta":"Hel"}\r');
          yield new TextEncoder().encode('\n\r\ndata: {"delta":"lo"}\r\n\r\ndata: {"done":true}\r\n\r\n');
        })(),
        json: async () => ({}),
      }),
    });
    expect((await crlfApi.ask(1, 'tidehunter', 'q')).answer).toBe('Hello');
  });

  it('maps errors to exit codes', async () => {
    expect((await cli('scoreboard', '1234')).code).toBe(3);
    expect((await cli('scoreboard', '9091400302', '--hero', 'axe')).code).toBe(2);
    expect((await cli('recent', 'nonsense')).code).toBe(2);
    expect((await cli('ask', '9091400302', '--hero', 'tidehunter')).code).toBe(2);
  });
});

describe('ask timeout', () => {
  it('outlives the JSON timeout: the server may run its whole replay chat loop', async () => {
    expect(ASK_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
    const slow = (ms) => async (_url, init) => {
      await new Promise((r, reject) => { const t = setTimeout(r, ms); init.signal.addEventListener('abort', () => { clearTimeout(t); reject(init.signal.reason); }); });
      const body = new TextEncoder().encode('data: {"text":"ok"}\n\ndata: {"done":true}\n\n');
      return { ok: true, status: 200, body: (async function* () { yield body; })(), json: async () => ({}) };
    };
    const api = createCoachApi({ env: { DOTA2AI_API_BASE: 'http://x' }, fetchImpl: slow(60), timeoutMs: 10, askTimeoutMs: 1000 });
    expect((await api.ask(1, 'tidehunter', 'q')).answer).toBe('ok');
    await expect(api.scoreboard(1)).rejects.toMatchObject({ code: 'UPSTREAM' });
  });

  it('a stream cut off before its terminal frame is an error, not an answer', async () => {
    const cut = async () => {
      const body = new TextEncoder().encode('data: {"text":"You should buy"}\n\n');
      return { ok: true, status: 200, body: (async function* () { yield body; })(), json: async () => ({}) };
    };
    const api = createCoachApi({ env: { DOTA2AI_API_BASE: 'http://x' }, fetchImpl: cut });
    await expect(api.ask(1, 'tidehunter', 'q')).rejects.toMatchObject({ code: 'UPSTREAM', partial: 'You should buy' });
  });
});

describe('dota2ai matchup', () => {
  it('prints the pro matchup brief from the server, no match needed', async () => {
    const out = sink(); const err = sink();
    const code = await run(['matchup', 'tidehunter', '熊战士', '--lang', 'zh'], { stdout: out, stderr: err, env });
    expect(code).toBe(0);
    expect(out.text).toContain('潮汐猎人 对 熊战士（职业比赛，7.41 以来）');
    // Read the rolling pro snapshot directly, independently of the router and CLI formatter.
    const snapshot = JSON.parse(readFileSync(new URL('../../../lib/data/reference/data/item-vs.json', import.meta.url), 'utf8'));
    const [item, against, usual, games] = snapshot.item_vs[29][70][0]; // Tidehunter vs Ursa
    expect(item).toBe('cyclone');
    expect(games).toBeGreaterThanOrEqual(30);
    expect(against).toBeGreaterThan(usual);
    expect(usual).toBeGreaterThan(0);
    expect(out.text).toContain(`职业潮汐猎人对上熊战士时更常出：Eul的神圣法杖 ${Math.round(against * 100)}%（平时 ${Math.round(usual * 100)}%）`);
    expect(out.text).toContain('怒意狂击: 物理伤害，无视技能免疫');
  });

  it('prints the pro matchup brief in Russian when --lang ru is passed', async () => {
    const out = sink(); const err = sink();
    const code = await run(['matchup', 'tidehunter', 'ursa', '--rank', 'di', '--lang', 'ru'], { stdout: out, stderr: err, env });
    expect(code).toBe(0);
    expect(out.text).toContain('Tidehunter против Ursa (про-матчи с 7.41)');
    expect(out.text).toMatch(/Паблики Божество–Титан \(патч 7\.\d+, \d+ нед\. до \d{4}-\d\d-\d\d, данные: STRATZ\)/);
    expect(out.text).toContain('физический урон, пробивает невосприимчивость к магии');
  });

  it('prints the pro matchup brief in Spanish when --lang es is passed', async () => {
    const out = sink(); const err = sink();
    const code = await run(['matchup', 'tidehunter', 'ursa', '--rank', 'di', '--lang', 'es'], { stdout: out, stderr: err, env });
    expect(code).toBe(0);
    expect(out.text).toContain('Tidehunter vs Ursa (partidas profesionales desde 7.41)');
    expect(out.text).toMatch(/Partidas públicas de Divino–Inmortal \(7\.\d+, \d+ sem\. hasta \d{4}-\d\d-\d\d, datos: STRATZ\)/);
    expect(out.text).toContain('daño físico, atraviesa inmunidad a hechizos');
  });

  it('--json returns the structured brief', async () => {
    const out = sink();
    expect(await run(['matchup', '29', 'ursa', '--json'], { stdout: out, stderr: sink(), env })).toBe(0);
    const b = JSON.parse(out.text);
    expect(b.lane.verdict).toBe('unfavoured');
    expect(b.source.since).toBe('7.41');
    for (const a of b.their_abilities) expect(a).not.toHaveProperty('dispel');
  });

  it('--rank adds public games at that bracket, credited to STRATZ; an unknown rank exits 2', async () => {
    const out = sink();
    expect(await run(['matchup', 'tidehunter', 'ursa', '--rank', 'di'], { stdout: out, stderr: sink(), env })).toBe(0);
    expect(out.text).toMatch(/Divine–Immortal public games \(7\.\d+, \d+ weeks to \d{4}-\d\d-\d\d, data: STRATZ\)/);
    expect(out.text).toMatch(/Same lane: Tidehunter won \d+%/);
    const json = sink();
    expect(await run(['matchup', 'tidehunter', 'ursa', '--rank', 'legend', '--json'], { stdout: json, stderr: sink(), env })).toBe(0);
    expect(JSON.parse(json.text).rank).toBe('la');
    const err = sink();
    expect(await run(['matchup', 'tidehunter', 'ursa', '--rank', 'mythic'], { stdout: sink(), stderr: err, env })).toBe(2);
    expect(err.text).toContain('Unknown rank: mythic');
  });

  it('exits 2 on a missing or unknown hero', async () => {
    const err = sink();
    expect(await run(['matchup', 'tidehunter'], { stdout: sink(), stderr: err, env })).toBe(2);
    expect(err.text).toContain('Usage: dota2ai matchup');
    const err2 = sink();
    expect(await run(['matchup', 'tidehunter', 'nobody'], { stdout: sink(), stderr: err2, env })).toBe(2);
    expect(err2.text).toContain('Unknown hero: nobody');
  });
});
