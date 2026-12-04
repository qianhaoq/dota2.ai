import { describe, expect, it } from 'vitest';
import { TREND_CARD_LABELS, formatTrajectoryBadge, heldNote, perGame, sampleNote } from './trendDisplay';

describe('what a habit number rests on, in the reader\'s words', () => {
  it('says the games, and what was counted in them, in each language', () => {
    expect(sampleNote('en', 8)).toBe('8 games');
    expect(sampleNote('zh', 8)).toBe('8 场');
    expect(sampleNote('ru', 8)).toBe('игр: 8');
    expect(sampleNote('es', 8)).toBe('8 partidas');
    expect(sampleNote('en', 8, { what: 'fights', count: 48 })).toBe('48 fights · 8 games');
    expect(sampleNote('zh', 8, { what: 'fights', count: 48 })).toBe('48 次团战 · 8 场');
    expect(sampleNote('ru', 8, { what: 'fights', count: 48 })).toBe('драк: 48 · игр: 8');
    expect(sampleNote('es', 8, { what: 'fights', count: 48 })).toBe('48 peleas · 8 partidas');
    expect(sampleNote('en', 8, { what: 'won_fights', count: 24 })).toBe('24 won fights · 8 games');
    expect(sampleNote('zh', 8, { what: 'won_fights', count: 24 })).toBe('赢了 24 次团战 · 8 场');
    expect(sampleNote('en', 8, { what: 'observers', count: 14 })).toBe('14 wards · 8 games');
    expect(sampleNote('zh', 8, { what: 'observers', count: 14 })).toBe('14 个假眼 · 8 场');
    expect(sampleNote('en', 1, { what: 'fights', count: 1 })).toBe('1 fight · 1 game');
    expect(sampleNote('en', 1, { what: 'observers', count: 1 })).toBe('1 ward · 1 game');
  });

  it('unknown is not zero: a count the trends do not hold is left out, a real 0 is said', () => {
    for (const count of [null, undefined, Number.NaN]) {
      expect(sampleNote('en', 8, { what: 'fights', count }), String(count)).toBe('8 games');
      expect(sampleNote('zh', 8, { what: 'won_fights', count }), String(count)).toBe('8 场');
    }
    for (const games of [null, undefined, Number.NaN]) {
      expect(sampleNote('en', games, { what: 'fights', count: 48 }), String(games)).toBe('48 fights');
      expect(sampleNote('en', games), String(games)).toBe('');
    }
    expect(sampleNote('en', 8, { what: 'fights', count: 0 })).toBe('0 fights · 8 games');
    expect(sampleNote('en', 0)).toBe('0 games');
    // Never the shorthand it replaces.
    for (const lang of ['en', 'zh', 'ru', 'es'] as const) {
      expect(sampleNote(lang, 8, { what: 'observers', count: 14 })).not.toMatch(/n=|obs\b|\dF\b|\dW\b/);
    }
  });

  it('how many of the games had it, and a per-game number', () => {
    expect(heldNote('en', 3, 5)).toBe('3 of 5 games');
    expect(heldNote('en', 1, 1)).toBe('1 of 1 game');
    expect(heldNote('zh', 3, 5)).toBe('5 场里 3 场');
    expect(heldNote('ru', 3, 5)).toBe('3 из 5 игр');
    expect(heldNote('ru', 1, 1)).toBe('1 из 1 игры');
    expect(heldNote('ru', 4, 11)).toBe('4 из 11 игр');
    expect(heldNote('ru', 9, 21)).toBe('9 из 21 игры');
    expect(heldNote('es', 3, 5)).toBe('3 de 5 partidas');
    expect(heldNote('es', 1, 1)).toBe('1 de 1 partida');
    expect(perGame('en', 1.4)).toBe('1.4 a game');
    expect(perGame('zh', 1.4)).toBe('每场 1.4');
    expect(perGame('ru', 1.4)).toBe('1.4 за игру');
    expect(perGame('es', 1.4)).toBe('1.4 por partida');
  });

  it('a change in a per-game number is said the same way', () => {
    const entry = { direction: 'down' as const, earlier_avg: 1.2, recent_avg: 0.8, delta: -0.4, sample_games: 6 };
    expect(formatTrajectoryBadge('late_deaths_no_buyback_rate', entry, 'en')).toEqual({ direction: 'down', label: '↘ -0.4 a game', title: '1.2 a game → 0.8 a game' });
    expect(formatTrajectoryBadge('late_deaths_no_buyback_rate', entry, 'zh')).toEqual({ direction: 'down', label: '↘ 每场 -0.4', title: '每场 1.2 → 每场 0.8' });
    expect(formatTrajectoryBadge('late_deaths_no_buyback_rate', { ...entry, direction: 'up', delta: 0.4 }, 'en')?.label).toBe('↗ +0.4 a game');
    // The other keys are as they were.
    expect(formatTrajectoryBadge('lh_10m', { direction: 'up', earlier_avg: 40, recent_avg: 57, delta: 17, sample_games: 6 }, 'en')).toEqual({ direction: 'up', label: '↗ +17', title: '40 → 57' });
  });

  it('habit card titles speak in plain words across en, zh, ru, and es (#652)', () => {
    for (const [key, copy] of Object.entries(TREND_CARD_LABELS)) {
      for (const lang of ['en', 'zh', 'ru', 'es'] as const) {
        const text = copy[lang];
        expect(text.length, `${key}.${lang}`).toBeGreaterThan(2);
        expect(text, `${key}.${lang}`).not.toMatch(/\bCS\b|\bObs\b|\bBB\b|w\/o|120s|中位|场均空转|→/);
      }
    }
    expect(TREND_CARD_LABELS.obsMed.zh).toBe('假眼通常能活多久');
    expect(TREND_CARD_LABELS.postFightObj.zh).toBe('赢团后拿塔或打盾');
    expect(TREND_CARD_LABELS.lateNoBb.en).toBe('Deaths after 30:00 without buyback');
  });
});
