#!/usr/bin/env node
/**
 * Regenerates lib/data/reference/data/patch-meta.json: every hero's games and wins in
 * public matches in the days before the current patch and in the days since,
 * overall and per rank bracket, from STRATZ (https://stratz.com — data credit
 * required on every surface that shows it).
 *
 * Source: heroStats.winDay — per hero and UTC day, matchCount and winCount.
 * The patch and the moment it went live are read from
 * lib/data/reference/data/patch-notes.json (Valve's own timestamp; run
 * scripts/coach-patch-notes.mjs first).
 *
 * - before: the BEFORE_DAYS whole UTC days before the day the patch landed;
 * - after:  every whole UTC day after that day which STRATZ has finished
 *           counting (a day is used only once it ended SETTLE_HOURS ago).
 * The day the patch landed holds games of both patches and is in neither.
 *
 * Per bracket b (all, hg, ca, la, di):
 *   heroes[b][h] = [games before, wins before, games after, wins after]
 *   games[b]     = [matches before, matches after]   (hero games / 10)
 * A hero's pick rate is its games over the matches of the same window.
 *
 * Checked on every run, and the run stops without writing otherwise: each
 * window has all its days for every bracket, and over all heroes the wins
 * are half the games (every match has five winners among its ten heroes).
 * Not filtered by game mode (the same games as the other STRATZ snapshots).
 *
 * STRATZ keeps about thirty days. So a few weeks into a patch (#738):
 * - the days before the patch are gone: their counts are carried from the
 *   committed file when it is of this same patch and window (`before_fetched`
 *   says when they were read) — those days were long over when it was written.
 *   A hero the committed file does not count is one released since (no game on
 *   the first day after the patch: zero games before); were it not, what it
 *   played before the patch would be unknown, and it would get no row;
 * - then the first days since the patch go too, and the window since the patch
 *   can no longer be counted whole: the file is left as it is, and the step
 *   says so instead of failing every day;
 * - once the file holds every day there is to count, nothing is asked at all.
 *
 * A day whose wins are not half its hero games (DAY_TOLERANCE) is not counted,
 * and the window since the patch stops before the first such day.
 *
 * One request. Needs STRATZ_API_TOKEN (never printed):
 *   STRATZ_API_TOKEN=... node scripts/coach-patch-meta.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DAY = 86400;
export const BEFORE_DAYS = 7;
export const MAX_AFTER_DAYS = 28;
/** A day is used once it has been over this long: STRATZ is still counting the latest games. */
export const SETTLE_HOURS = 6;
/**
 * How far from half a day's wins may be of its hero games before the day is not what this file takes it to be.
 * Every match has five winners among its ten heroes, and a day STRATZ has counted whole is 50.0% in every
 * bracket; from 2026-12-03 its days read 41% to 54% (#738) — games counted in part, or of a mode that is not
 * five against five. Such a day says nothing about a hero's win rate.
 */
export const DAY_TOLERANCE = 0.005;
export const BRACKETS = { all: null, hg: ['HERALD', 'GUARDIAN'], ca: ['CRUSADER', 'ARCHON'], la: ['LEGEND', 'ANCIENT'], di: ['DIVINE', 'IMMORTAL'] };
const iso = (s) => new Date(s * 1000).toISOString().slice(0, 10);

/**
 * The two windows of a patch, as UTC day starts (unix seconds): the BEFORE_DAYS whole days before the day it
 * landed, and the whole days since that are settled at `now`, MAX_AFTER_DAYS at most.
 */
export function patchWindows(releasedIso, now) {
  const released = Math.floor(Date.parse(releasedIso) / 1000);
  if (!Number.isFinite(released)) throw new Error('patch-notes.json has no release time');
  const patchDay = Math.floor(released / DAY) * DAY;
  const beforeDays = Array.from({ length: BEFORE_DAYS }, (_, i) => patchDay - (i + 1) * DAY).reverse();
  const afterDays = [];
  for (let d = patchDay + DAY; d + DAY + SETTLE_HOURS * 3600 <= now && afterDays.length < MAX_AFTER_DAYS; d += DAY) afterDays.push(d);
  return { patchDay, beforeDays, afterDays };
}

/** Whether the committed file is of this patch and release (its windows are then the same days). */
const sameRelease = (previous, notes) => Boolean(previous) && previous.patch === (notes.major ?? notes.version) && previous.released === notes.released;

/**
 * Whether the committed file already counts every day since the patch there is to count at `now`: nothing to ask.
 */
export function upToDate(previous, notes, now) {
  const { afterDays } = patchWindows(notes.released, now);
  if (!afterDays.length || !sameRelease(previous, notes)) return false;
  return previous.after?.from === iso(afterDays[0]) && typeof previous.after?.to === 'string' && previous.after.to >= iso(afterDays.at(-1));
}

/**
 * The file from STRATZ's rows (`byBracket[k]`: `{ day, heroId, matchCount, winCount }`), or the reason the
 * committed one is kept. Throws when the rows are not what the file takes them to be (a day missing in the
 * middle of a window, wins that are not half the games): the step is then tried again later.
 * @param {{ notes: any, names: any, previous: any, byBracket: Record<string, any[]>, now: number }} input
 * @returns {{ status: 'written', out: any, carried: boolean, left_out: number[], cut: null | { day: string, bracket: string, share: number } } | { status: 'kept', why: string }}
 */
export function buildPatchMeta({ notes, names, previous, byBracket, now }) {
  const { beforeDays, afterDays } = patchWindows(notes.released, now);
  if (!afterDays.length) throw new Error(`no whole day of ${notes.major ?? notes.version} has been counted yet`);
  const known = new Set(Object.keys(names.heroes).map(Number));
  const keys = Object.keys(BRACKETS);
  const same = sameRelease(previous, notes);

  let after = afterDays;
  let beforeGone = false;
  /** The first day since the patch whose counts are not sound, when the window was cut there. */
  let cut = null;
  for (const k of keys) {
    const perDay = new Map();
    for (const r of byBracket[k] ?? []) {
      const d = perDay.get(r.day) ?? [0, 0];
      d[0] += r.matchCount; d[1] += r.winCount;
      perDay.set(r.day, d);
    }
    const seen = new Set(perDay.keys());
    const share = (d) => perDay.get(d)[1] / perDay.get(d)[0];
    const sound = (d) => Math.abs(share(d) - 0.5) < DAY_TOLERANCE;
    // The last days wanted may simply not be counted yet: the window ends at the last day STRATZ has.
    const have = afterDays.filter((d) => seen.has(d));
    const missing = afterDays.filter((d) => !seen.has(d));
    if (have.length && missing.length && missing.every((d) => d < have[0])) {
      // The first days since the patch are past what STRATZ keeps: the window cannot be counted whole again.
      if (same) return { status: 'kept', why: `${k}: STRATZ no longer holds ${iso(missing[0])}${missing.length > 1 ? ` .. ${iso(missing.at(-1))}` : ''}, the first day${missing.length > 1 ? 's' : ''} since ${previous.patch}; the committed file stays at ${previous.after?.from} .. ${previous.after?.to}` };
      throw new Error(`${k}: STRATZ has no data for ${missing.map(iso).join(', ')}`);
    }
    if (!have.length || missing.some((d) => d < have.at(-1))) throw new Error(`${k}: STRATZ has no data for ${missing.map(iso).join(', ')}`);
    // The window runs from the first day since the patch to the last day before one whose counts are not sound.
    const firstBad = have.findIndex((d) => !sound(d));
    const good = firstBad < 0 ? have : have.slice(0, firstBad);
    if (!good.length) throw new Error(`${k}: STRATZ's counts for ${iso(have[0])} are not a day of whole matches (wins are ${(share(have[0]) * 100).toFixed(1)}% of hero games)`);
    if (firstBad >= 0 && (cut == null || have[firstBad] < cut.day)) cut = { day: have[firstBad], bracket: k, share: share(have[firstBad]) };
    // Every bracket must cover the same days: the windows are stated once for the whole file.
    if (good.length < after.length) after = good;
    for (const d of beforeDays) {
      if (!seen.has(d)) beforeGone = true;
      else if (!sound(d)) throw new Error(`${k}: STRATZ's counts for ${iso(d)} are not a day of whole matches (wins are ${(share(d) * 100).toFixed(1)}% of hero games)`);
    }
  }
  // Nothing new that is sound: the committed file already counts these days (or more).
  if (same && cut && typeof previous.after?.to === 'string' && previous.after.from === iso(after[0]) && previous.after.to >= iso(after.at(-1))) {
    return { status: 'kept', why: `${cut.bracket}: STRATZ's counts for ${iso(cut.day)} are not a day of whole matches (wins are ${(cut.share * 100).toFixed(1)}% of hero games); the committed file stays at ${previous.after.from} .. ${previous.after.to}` };
  }
  const carry = beforeGone;
  if (carry) {
    const gone = beforeDays.filter((d) => keys.some((k) => !(byBracket[k] ?? []).some((r) => r.day === d)));
    const fits = same && previous.before?.from === iso(beforeDays[0]) && previous.before?.to === iso(beforeDays.at(-1)) && previous.before?.days === beforeDays.length
      && keys.every((k) => previous.heroes?.[k] && typeof previous.heroes[k] === 'object' && previous.games?.[k]?.[0] > 0);
    if (!fits) throw new Error(`STRATZ has no data for ${gone.map(iso).join(', ')}, and the committed file has no counts of those days to keep`);
  }

  const out = {
    source: 'STRATZ (https://stratz.com) heroStats.winDay, public matches by day and rank bracket; not filtered by game mode',
    attribution: { en: 'Data: STRATZ', url: 'https://stratz.com' },
    patch: notes.major ?? notes.version,
    released: notes.released,
    before: { from: iso(beforeDays[0]), to: iso(beforeDays.at(-1)), days: beforeDays.length },
    after: { from: iso(after[0]), to: iso(after.at(-1)), days: after.length },
    fetched: new Date(now * 1000).toISOString().slice(0, 10),
    // The days before the patch, when their counts are carried from an earlier read.
    ...(carry ? { before_fetched: previous.before_fetched ?? previous.fetched } : {}),
    brackets: keys,
    games: {},
    heroes: {},
  };
  const leftOut = new Set();
  for (const k of keys) {
    const acc = new Map();
    // Every hero game STRATZ counted in each window, whoever the hero: what the matches are counted from.
    const seen = [0, 0, 0, 0];
    for (const r of byBracket[k]) {
      const i = !carry && beforeDays.includes(r.day) ? 0 : after.includes(r.day) ? 2 : -1;
      if (i < 0) continue;
      seen[i] += r.matchCount; seen[i + 1] += r.winCount;
      if (!known.has(r.heroId)) continue;
      const a = acc.get(r.heroId) ?? [0, 0, 0, 0];
      a[i] += r.matchCount; a[i + 1] += r.winCount;
      acc.set(r.heroId, a);
    }
    if (carry) {
      // A hero the committed file has no row for: what it played before the patch is not known — the days are
      // gone, and no row on some day since is not evidence that it was not in the game (nobody picked it in this
      // bracket that day, or the row is missing upstream). Zero games before would be a statement; it gets no row.
      for (const h of [...acc.keys()]) if (!Array.isArray(previous.heroes[k][h])) { acc.delete(h); leftOut.add(h); }
      for (const [h, row] of Object.entries(previous.heroes[k])) {
        if (!known.has(Number(h)) || !Array.isArray(row)) continue;
        const a = acc.get(Number(h)) ?? [0, 0, 0, 0];
        a[0] = row[0]; a[1] = row[1];
        acc.set(Number(h), a);
      }
    }
    const rows = [...acc].sort((a, b) => a[0] - b[0]);
    const sum = (i) => rows.reduce((a, [, r]) => a + r[i], 0);
    // Ten heroes a match, so the wins are half of the hero games — over every hero counted, not only those that
    // get a row. The days carried from the committed file are held to it through their rows there.
    for (const [w, g, n] of [['before', carry ? sum(0) : seen[0], carry ? sum(1) : seen[1]], ['after', seen[2], seen[3]]]) {
      const share = n / g;
      if (!(Math.abs(share - 0.5) < 0.01)) throw new Error(`${k} ${w}: wins are ${(share * 100).toFixed(1)}% of hero games, not half — not what this file takes the counts to be`);
    }
    // Matches in each window: a hero that gets no row (its games before the patch are not known, or the names do
    // not list it) was still in the matches it played, and leaving its games out would count fewer matches and
    // raise every other hero's pick rate. Before the patch, when carried: the committed count, of the same days.
    out.games[k] = [carry ? previous.games[k][0] : Math.round(seen[0] / 10), Math.round(seen[2] / 10)];
    out.heroes[k] = Object.fromEntries(rows);
  }
  return {
    status: 'written', out, carried: carry, left_out: [...leftOut].sort((a, b) => a - b),
    cut: cut ? { day: iso(cut.day), bracket: cut.bracket, share: cut.share } : null,
  };
}

async function main() {
  const TOKEN = process.env.STRATZ_API_TOKEN?.trim();
  if (!TOKEN) { console.error('STRATZ_API_TOKEN is not set'); process.exit(2); }
  const NOTES = JSON.parse(readFileSync(new URL('../lib/data/reference/data/patch-notes.json', import.meta.url)));
  const NAMES = JSON.parse(readFileSync(new URL('../lib/data/reference/data/names.json', import.meta.url)));
  const OUT = new URL('../lib/data/reference/data/patch-meta.json', import.meta.url);
  let previous = null;
  try { previous = JSON.parse(readFileSync(OUT, 'utf8')); } catch { previous = null; }

  const now = Math.floor(Date.now() / 1000);
  const { beforeDays, afterDays } = patchWindows(NOTES.released, now);
  if (!afterDays.length) throw new Error(`no whole day of ${NOTES.major ?? NOTES.version} has been counted yet`);
  if (upToDate(previous, NOTES, now)) {
    console.error(`kept ${OUT.pathname}: it counts every day since ${previous.patch} there is to count (${previous.after.from} .. ${previous.after.to}, ${previous.after.days} days)`);
    return;
  }

  const take = Math.ceil((now - beforeDays[0]) / DAY) + 2;
  const query = `{ heroStats { ${Object.entries(BRACKETS).map(([k, ids]) => `${k}: winDay(take: ${take}${ids ? `, bracketIds: [${ids.join(', ')}]` : ''}) { day heroId matchCount winCount }`).join(' ')} } }`;
  const res = await fetch('https://api.stratz.com/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, 'user-agent': 'STRATZ_API' },
    body: JSON.stringify({ query }),
  });
  if (res.status === 401 || res.status === 403) throw new Error(`STRATZ rejected the token (${res.status})`);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.data?.heroStats || body.errors) throw new Error(`STRATZ: HTTP ${res.status} ${body?.errors?.map((e) => e.message).join(' | ') ?? ''}`);

  const built = buildPatchMeta({ notes: NOTES, names: NAMES, previous, byBracket: body.data.heroStats, now });
  if (built.status === 'kept') { console.error(`kept ${OUT.pathname}: ${built.why}`); return; }
  const { out } = built;
  writeFileSync(OUT, `${JSON.stringify(out)}\n`);
  console.error(`wrote ${OUT.pathname}: ${out.patch}, before ${out.before.from}..${out.before.to}${built.carried ? ` (carried from the read of ${out.before_fetched})` : ''}, after ${out.after.from}..${out.after.to}; ${Object.entries(out.games).map(([k, g]) => `${k} ${g[0]}/${g[1]} matches`).join(', ')}${built.left_out.length ? `; no row for hero ${built.left_out.join(', ')}: in the game on the first day since the patch, and not counted before it by the committed file` : ''}${built.cut ? `; the window stops before ${built.cut.day}: ${built.cut.bracket} wins are ${(built.cut.share * 100).toFixed(1)}% of hero games that day, not half` : ''}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
