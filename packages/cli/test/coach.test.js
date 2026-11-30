import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildScoreboard } from '../../../lib/agent/scoreboard.js';
import { parseScoreboardArgs, findSlot, renderScoreboard, runScoreboard } from '../src/coach.js';

const board = buildScoreboard(JSON.parse(readFileSync(new URL('../../../src/fixtures/coach/match9091400302.unparsed.json', import.meta.url), 'utf8')));
const sink = () => { let s = ''; return { write: (x) => { s += x; }, get text() { return s; } }; };

describe('dota2ai scoreboard', () => {
  it('parses arguments strictly', () => {
    expect(parseScoreboardArgs(['scoreboard', '9091400302', '--hero', 'spectre', '--lang', 'zh', '--json'])).toEqual({ matchId: '9091400302', hero: 'spectre', lang: 'zh', json: true });
    expect(parseScoreboardArgs(['scoreboard', '9091400302', '--hero', 'spectre', '--lang', 'ru'])).toEqual({ matchId: '9091400302', hero: 'spectre', lang: 'ru', json: false });
    expect(() => parseScoreboardArgs(['scoreboard', '1', '--unknown', 'x'])).toThrow(/Unknown option/);
    expect(() => parseScoreboardArgs(['scoreboard', 'x'])).toThrow(/Usage/);
    expect(() => parseScoreboardArgs(['scoreboard', '1', '--lang', 'fr'])).toThrow(/Language/);
  });

  it('finds a hero by slug, English name, Chinese name or id', () => {
    const s = findSlot(board, 'spectre');
    expect(findSlot(board, 'Spectre')).toBe(s);
    expect(findSlot(board, '幽鬼')).toBe(s);
    expect(findSlot(board, String(board.players[s].hero.id))).toBe(s);
    expect(() => findSlot(board, 'axe')).toThrow(/not in this match/);
  });

  it('renders the scoreboard with stats, items, and data gaps in en and ru', () => {
    const text = renderScoreboard(board, findSlot(board, 'spectre'), 'en');
    expect(text).toContain('Dire victory 34–75');
    expect(text).toContain('Spectre');
    expect(text).toContain('Data gaps:');
    expect(text).toContain('https://dota2.ai/r/9091400302?hero=spectre');

    const ruText = renderScoreboard(board, findSlot(board, 'spectre'), 'ru');
    expect(ruText).toContain('Победа Сил Тьмы 34–75');
    expect(ruText).toContain('Пробелы в данных:');
    expect(ruText).toContain('https://dota2.ai/r/9091400302?hero=spectre&lang=ru');
  });

  it('maps HTTP outcomes to exit codes', async () => {
    const reply = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });
    const out = sink(); const err = sink();
    expect(await runScoreboard(['scoreboard', '9091400302', '--json'], { stdout: out, stderr: err, env: {}, fetchImpl: reply(200, board) })).toBe(0);
    expect(JSON.parse(out.text).match.id).toBe(9091400302);
    expect(await runScoreboard(['scoreboard', '9091400302'], { stdout: out, stderr: err, env: {}, fetchImpl: reply(404, { error: 'nf' }) })).toBe(3);
    expect(await runScoreboard(['scoreboard', '9091400302'], { stdout: out, stderr: err, env: {}, fetchImpl: reply(502, { error: 'up' }) })).toBe(4);
    expect(await runScoreboard(['scoreboard', 'nope'], { stdout: out, stderr: err, env: {} })).toBe(2);
  });
});
