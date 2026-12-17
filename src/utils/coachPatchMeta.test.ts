import { describe, expect, it } from 'vitest';
import { BEFORE_DAYS, BRACKETS, MAX_AFTER_DAYS, buildPatchMeta, patchWindows, upToDate } from '../../scripts/coach-patch-meta.mjs';

/**
 * scripts/coach-patch-meta.mjs writes every hero's games and wins before and since the patch from STRATZ's
 * per-day counts. STRATZ keeps about thirty days, and from 2026-12-03 its days stopped being days of whole
 * matches: the step failed on every run of the daily refresh (#738). These hold what it does instead.
 */
const DAY = 86400;
const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const NOTES = { version: '7.42a', major: '7.42', released: '2026-11-18T08:00:00.000Z' };
const NAMES = { heroes: { 1: {}, 2: {}, 3: {}, 4: {} } };
const KEYS = Object.keys(BRACKETS);
/** A day of whole matches for heroes 1 and 2: 200 hero games, 100 wins. `more` adds rows (each its own half). */
const dayRows = (day: number, more: any[] = []) => [
  { day, heroId: 1, matchCount: 100, winCount: 60 },
  { day, heroId: 2, matchCount: 100, winCount: 40 },
  ...more.map((r) => ({ day, ...r })),
];
const every = (days: number[], rowsOf: (d: number) => any[] = (d) => dayRows(d)) => Object.fromEntries(KEYS.map((k) => [k, days.flatMap(rowsOf)]));
const iso = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
/** The committed file of 2026-12-02: seven days before, twelve since. */
const committed = (over: Record<string, unknown> = {}) => ({
  patch: '7.42', released: NOTES.released,
  before: { from: '2026-11-11', to: '2026-11-17', days: 7 },
  after: { from: '2026-11-19', to: '2026-11-30', days: 12 },
  fetched: '2026-12-02', brackets: KEYS,
  games: Object.fromEntries(KEYS.map((k) => [k, [140, 240]])),
  heroes: Object.fromEntries(KEYS.map((k) => [k, { 1: [700, 420, 1200, 720], 2: [700, 280, 1200, 480] }])),
  ...over,
});

describe('coach-patch-meta: the two windows of a patch', () => {
  it('seven whole days before the day it landed, and the settled whole days since, twenty-eight at most', () => {
    const w = patchWindows(NOTES.released, at('2026-12-03T06:00:00Z'));
    expect(w.beforeDays.map(iso)).toEqual(['2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17']);
    expect(w.beforeDays).toHaveLength(BEFORE_DAYS);
    // The day the patch landed is in neither; a day counts once it has been over for six hours.
    expect(iso(w.afterDays[0])).toBe('2026-11-19');
    expect(iso(w.afterDays.at(-1)!)).toBe('2026-12-02');
    expect(patchWindows(NOTES.released, at('2026-12-03T05:59:00Z')).afterDays.map(iso).at(-1)).toBe('2026-12-01');
    expect(patchWindows(NOTES.released, at('2027-03-01T00:00:00Z')).afterDays).toHaveLength(MAX_AFTER_DAYS);
    expect(() => patchWindows('', 0)).toThrow('no release time');
  });

  it('early in a patch, with every day at hand, both windows are counted from STRATZ', () => {
    const now = at('2026-11-22T06:00:00Z');
    const { beforeDays, afterDays } = patchWindows(NOTES.released, now);
    const built: any = buildPatchMeta({ notes: NOTES, names: NAMES, previous: null, byBracket: every([...beforeDays, ...afterDays]), now });
    expect(built).toMatchObject({ status: 'written', carried: false, left_out: [], cut: null });
    expect(built.out).toMatchObject({ patch: '7.42', released: NOTES.released, before: { from: '2026-11-11', to: '2026-11-17', days: 7 }, after: { from: '2026-11-19', to: '2026-11-21', days: 3 }, fetched: '2026-11-22' });
    expect('before_fetched' in built.out).toBe(false);
    expect(built.out.heroes.all).toEqual({ 1: [700, 420, 300, 180], 2: [700, 280, 300, 120] });
    expect(built.out.games.di).toEqual([140, 60]);
    // The newest day wanted may not be counted yet: the window ends at the last day STRATZ has.
    const short: any = buildPatchMeta({ notes: NOTES, names: NAMES, previous: null, byBracket: every([...beforeDays, ...afterDays.slice(0, 2)]), now });
    expect(short.out.after).toEqual({ from: '2026-11-19', to: '2026-11-20', days: 2 });
  });

  it('nothing is written while no whole day of the patch is over, nor from a day missing in the middle', () => {
    expect(() => buildPatchMeta({ notes: NOTES, names: NAMES, previous: null, byBracket: every([]), now: at('2026-11-19T12:00:00Z') })).toThrow('no whole day of 7.42');
    const now = at('2026-11-23T06:00:00Z');
    const { beforeDays, afterDays } = patchWindows(NOTES.released, now);
    const holed = every([...beforeDays, afterDays[0], afterDays[2], afterDays[3]]);
    expect(() => buildPatchMeta({ notes: NOTES, names: NAMES, previous: null, byBracket: holed, now })).toThrow('STRATZ has no data for 2026-11-20');
  });
});

describe('coach-patch-meta: when STRATZ no longer holds the days (#738)', () => {
  const now = at('2026-12-03T06:00:00Z');
  const { afterDays } = patchWindows(NOTES.released, now);

  it('the days before the patch are carried from the committed file of the same patch, and it says when they were read', () => {
    const built: any = buildPatchMeta({ notes: NOTES, names: NAMES, previous: committed(), byBracket: every(afterDays), now });
    expect(built).toMatchObject({ status: 'written', carried: true, left_out: [] });
    expect(built.out.before).toEqual({ from: '2026-11-11', to: '2026-11-17', days: 7 });
    expect(built.out.before_fetched).toBe('2026-12-02');
    expect(built.out.after).toEqual({ from: '2026-11-19', to: '2026-12-02', days: 14 });
    // Before: the committed counts, untouched. Since: counted again, over all fourteen days.
    expect(built.out.heroes.hg).toEqual({ 1: [700, 420, 1400, 840], 2: [700, 280, 1400, 560] });
    expect(built.out.games.hg).toEqual([140, 280]);
    // Carried once more later, the date of the first read stays.
    const again: any = buildPatchMeta({ notes: NOTES, names: NAMES, previous: built.out, byBracket: every(afterDays), now });
    expect(again.out.before_fetched).toBe('2026-12-02');
    // A before-day STRATZ still has does not make a window: the whole window is the committed one.
    const withOne: any = buildPatchMeta({ notes: NOTES, names: NAMES, previous: committed(), byBracket: every([at('2026-11-17T00:00:00Z'), ...afterDays]), now });
    expect(withOne.out.heroes.all[1].slice(0, 2)).toEqual([700, 420]);
  });

  it('with no committed counts of those days to keep, it stops: a window is never made of the days that happen to be left', () => {
    const rows = every(afterDays);
    for (const previous of [null, committed({ patch: '7.41' }), committed({ released: '2026-03-24T08:00:00.000Z' }), committed({ before: { from: '2026-11-10', to: '2026-11-16', days: 7 } }), committed({ heroes: { all: {} } })]) {
      expect(() => buildPatchMeta({ notes: NOTES, names: NAMES, previous, byBracket: rows, now })).toThrow('the committed file has no counts of those days to keep');
    }
  });

  it('a hero the committed file does not count gets no row: what it played before the patch is not known, which is not zero games', () => {
    const late = afterDays[7];
    const rows = every(afterDays, (d) => dayRows(d, [
      // Hero 3 has rows from a week into the patch, hero 5 from the second day, hero 4 from the first. None of
      // that says what they played before it: a hero nobody picked on a day, or whose row is missing upstream,
      // looks the same as a hero that was not in the game (Codex P1 on #759).
      ...(d >= late ? [{ heroId: 3, matchCount: 50, winCount: 25 }] : []),
      ...(d > afterDays[0] ? [{ heroId: 5, matchCount: 100, winCount: 50 }] : []),
      { heroId: 4, matchCount: 20, winCount: 10 },
    ]));
    const names = { heroes: { ...NAMES.heroes, 5: { slug: 'e', en: 'E' } } };
    const built: any = buildPatchMeta({ notes: NOTES, names, previous: committed(), byBracket: rows, now });
    expect(built.left_out).toEqual([3, 4, 5]);
    for (const k of built.out.brackets) {
      expect(Object.keys(built.out.heroes[k])).toEqual(['1', '2']);
      // No row anywhere states games before the patch that were not read.
      expect(Object.values<number[]>(built.out.heroes[k]).every((r) => r[0] > 0)).toBe(true);
    }
    // The matches are counted from every hero game seen, the left-out heroes' too: they were in those matches.
    // Counted from the two heroes with a row alone it would be 280 matches, and both would read as picked more
    // (Codex P1 on #759).
    const days = afterDays.length;
    const heroGames = days * (200 + 20) + (days - 1) * 100 + (days - 7) * 50;
    for (const k of built.out.brackets) expect(built.out.games[k]).toEqual([140, Math.round(heroGames / 10)]);
    expect(built.out.games.all[1]).toBeGreaterThan(days * 20);
    // A hero the names do not list gets no row either, and its games still count as games played.
    const unlisted: any = buildPatchMeta({ notes: NOTES, names: NAMES, previous: committed(), byBracket: every(afterDays, (d) => dayRows(d, [{ heroId: 999, matchCount: 40, winCount: 20 }])), now });
    expect(unlisted.out.games.all).toEqual([140, days * 24]);
    expect(999 in unlisted.out.heroes.all).toBe(false);
    // The committed file must say how many matches its days before the patch held, or there is nothing to keep.
    expect(() => buildPatchMeta({ notes: NOTES, names, previous: committed({ games: undefined }), byBracket: rows, now })).toThrow('the committed file has no counts of those days to keep');

    // A hero the committed file does count as having had no game then keeps that: it was read, when the days were there.
    const prev: any = committed();
    for (const k of Object.keys(prev.heroes)) prev.heroes[k][3] = [0, 0, 0, 0];
    const kept: any = buildPatchMeta({ notes: NOTES, names, previous: prev, byBracket: rows, now });
    expect(kept.out.heroes.all[3]).toEqual([0, 0, 350, 175]);
    expect(kept.left_out).toEqual([4, 5]);
  });

  it('once the first days since the patch are gone, the committed file is kept and the step says so instead of failing', () => {
    const rows = every(afterDays.slice(2));
    expect(buildPatchMeta({ notes: NOTES, names: NAMES, previous: committed(), byBracket: rows, now })).toEqual({
      status: 'kept',
      why: 'all: STRATZ no longer holds 2026-11-19 .. 2026-11-20, the first days since 7.42; the committed file stays at 2026-11-19 .. 2026-11-30',
    });
    // With nothing committed for this patch there is nothing to keep: that is a failure.
    expect(() => buildPatchMeta({ notes: NOTES, names: NAMES, previous: committed({ patch: '7.41' }), byBracket: rows, now })).toThrow('STRATZ has no data for 2026-11-19, 2026-11-20');
  });

  it('when the committed file counts every day there is, nothing is asked', () => {
    expect(upToDate(committed({ after: { from: '2026-11-19', to: '2026-12-02', days: 14 } }), NOTES, now)).toBe(true);
    expect(upToDate(committed(), NOTES, now)).toBe(false);
    expect(upToDate(committed({ patch: '7.41', after: { from: '2026-11-19', to: '2026-12-02', days: 14 } }), NOTES, now)).toBe(false);
    expect(upToDate(null, NOTES, now)).toBe(false);
    // All twenty-eight days: complete for good.
    const late = at('2027-02-01T00:00:00Z');
    expect(upToDate(committed({ after: { from: '2026-11-19', to: '2026-12-16', days: 28 } }), NOTES, late)).toBe(true);
  });
});

describe('coach-patch-meta: a day that is not a day of whole matches (#738)', () => {
  const now = at('2026-12-06T06:00:00Z');
  const { beforeDays, afterDays } = patchWindows(NOTES.released, now);
  // From 2026-12-03 the wins are 47% of the hero games, as STRATZ answered on 2026-12-17.
  const bad = at('2026-12-03T00:00:00Z');
  const rowsOf = (d: number) => (d >= bad ? [{ day: d, heroId: 1, matchCount: 100, winCount: 54 }, { day: d, heroId: 2, matchCount: 100, winCount: 40 }] : dayRows(d));

  it('is not counted: the window since the patch stops before the first such day, and says which', () => {
    const built: any = buildPatchMeta({ notes: NOTES, names: NAMES, previous: committed(), byBracket: every(afterDays, rowsOf), now });
    expect(built.status).toBe('written');
    expect(built.out.after).toEqual({ from: '2026-11-19', to: '2026-12-02', days: 14 });
    expect(built.cut).toEqual({ day: '2026-12-03', bracket: 'all', share: 0.47 });
    expect(built.out.heroes.all[1]).toEqual([700, 420, 1400, 840]);
    // One bracket alone going wrong stops the window for all of them: the windows are stated once for the file.
    const oneBracket = { ...every(afterDays), ca: afterDays.flatMap(rowsOf) };
    const cutByOne: any = buildPatchMeta({ notes: NOTES, names: NAMES, previous: committed(), byBracket: oneBracket, now });
    expect(cutByOne.out.after.to).toBe('2026-12-02');
    expect(cutByOne.cut.bracket).toBe('ca');
  });

  it('with nothing sound that the committed file lacks, the file is kept', () => {
    const has14 = committed({ after: { from: '2026-11-19', to: '2026-12-02', days: 14 } });
    const kept: any = buildPatchMeta({ notes: NOTES, names: NAMES, previous: has14, byBracket: every(afterDays, rowsOf), now });
    expect(kept.status).toBe('kept');
    expect(kept.why).toContain('2026-12-03 are not a day of whole matches (wins are 47.0% of hero games)');
    expect(kept.why).toContain('stays at 2026-11-19 .. 2026-12-02');
  });

  it('on the first day since the patch, or on a day before it, there is no window to state: it stops', () => {
    const firstBad = (d: number) => (d === afterDays[0] ? [{ day: d, heroId: 1, matchCount: 100, winCount: 70 }, { day: d, heroId: 2, matchCount: 100, winCount: 50 }] : dayRows(d));
    expect(() => buildPatchMeta({ notes: NOTES, names: NAMES, previous: committed(), byBracket: every(afterDays, firstBad), now })).toThrow("STRATZ's counts for 2026-11-19 are not a day of whole matches (wins are 60.0% of hero games)");
    const beforeBad = (d: number) => (d === beforeDays[3] ? [{ day: d, heroId: 1, matchCount: 100, winCount: 30 }, { day: d, heroId: 2, matchCount: 100, winCount: 40 }] : dayRows(d));
    expect(() => buildPatchMeta({ notes: NOTES, names: NAMES, previous: null, byBracket: every([...beforeDays, ...afterDays], beforeBad), now })).toThrow("STRATZ's counts for 2026-11-14 are not a day of whole matches (wins are 35.0% of hero games)");
  });
});
