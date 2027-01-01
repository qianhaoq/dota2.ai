import type { CoachReport } from '../coach/types';
import type { Playback } from './playback';

type Metric = 'income' | 'net_worth' | 'xp' | 'kills' | 'deaths';
type Point = [number, number | null];
export type TrendRow = {
  key: Metric;
  points: Point[];
  values: (number | null)[];
  scores?: [number, number][];
};

const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

// Reuse the playback death classifier (including in-place revivals). Deaths
// alone cannot establish who got credit. Only label the step curve as kills
// if both totals agree with the official scoreboard, including non-hero kills.
function combat(b: Playback, times: number[], score?: CoachReport['match']['score']): TrendRow | null {
  if (b.gaps?.includes('deaths')) return null;
  const deaths = b.events.filter(e => e.kind === 'death');
  if (!deaths.length || deaths.some(e => e.target == null || !b.heroes[e.target])) return null;
  const points: Point[] = [[0, 0]];
  const scores: [number, number][] = [];
  let us = 0, them = 0, i = 0;
  for (const t of times) {
    while (i < deaths.length && deaths[i].t <= t) {
      const death = deaths[i++];
      points.push([death.t, us - them]);
      if (b.heroes[death.target!].side === 'enemy') us++; else them++;
      points.push([death.t, us - them]);
    }
    scores.push([us, them]);
  }
  points.push([b.to, us - them]);
  const mine = b.home === 'southwest' ? 0 : 1;
  const verified = b.home != null && score?.[mine] === us && score?.[1 - mine] === them;
  return {
    key: verified ? 'kills' : 'deaths',
    points, values: scores.map(([a, z]) => a - z),
    // Show friendly : opposing deaths when the official score isn't known.
    // In either mode, a positive curve means more enemy deaths.
    scores: verified ? scores : scores.map(([a, z]) => [z, a]),
  };
}

export function inkTrendData(b: Playback, report?: CoachReport | null) {
  if (b.from !== 0 || !Number.isFinite(b.to) || b.to <= 0 || b.to > 86400) return null;
  const times = Array.from({ length: Math.floor(b.to / 60) + 1 }, (_, i) => i * 60);
  if (times.at(-1)! < b.to) times.push(b.to);
  const rows: TrendRow[] = [];
  const same = b.home && String(report?.match?.id) === b.match_id ? report : null;
  const sign = b.home === 'southwest' ? 1 : -1;
  const add = (key: Metric, data?: (number|null)[] | null, multiplier = 1) => {
    if (!Array.isArray(data)) return false;
    const values = times.map(t => {
      const value = t % 60 === 0 ? data[t / 60] : null;
      return valid(value) ? (value === 0 ? 0 : value * multiplier) : null;
    });
    if (!values.some((v, i) => i > 0 && v != null && values[i - 1] != null)) return false;
    rows.push({ key, values, points: times.map((t, i) => [t, values[i]]) });
    return true;
  };
  // Pick one source per line. Never splice net worth into a gap in income.
  const replay = b.trends;
  // The review uses the replay ledger. Scoreboard samples can disagree by
  // thousands at the same minute. Never replace or patch this ledger with them.
  if (replay?.gold?.kind === 'income') add('income', replay.gold.lead);
  else if (!add('income', same?.timeline?.radiant_gold_adv, sign) && replay?.gold) {
    add(replay.gold.kind, replay.gold.lead);
  }
  if (!add('xp', replay?.xp)) add('xp', same?.timeline?.radiant_xp_adv, sign);
  const fights = combat(b, times, same?.match.score);
  if (fights) rows.push(fights);
  const events = b.events.filter(e => ['death', 'revive', 'building', 'roshan'].includes(e.kind));
  return rows.length ? { rows, times, events } : null;
}

// One path per contiguous run, so missing samples leave a visible gap.
export function inkPaths(row: TrendRow, start: number, end: number) {
  const points = row.points.filter(([t]) => t >= start && t <= end);
  if (row.scores) {
    const at = (t: number) => {
      for (let i = row.points.length - 1; i >= 0; i--) if (row.points[i][0] <= t) return row.points[i][1];
      return null;
    };
    if (points[0]?.[0] !== start) points.unshift([start, at(start)]);
    if (points.at(-1)?.[0] !== end) points.push([end, at(end)]);
  }
  const max = points.reduce((m, [, v]) => Math.max(m, Math.abs(v ?? 0)), 1);
  const y = (v: number) => 50 - v / max * 44;
  let line = '', area = '', drawing = false, prev = '';
  for (const [t, value] of points) {
    if (value == null) { drawing = false; continue; }
    const x = ((t - start) * 1000 / (end - start)).toFixed(2);
    const point = x + ' ' + y(value).toFixed(2);
    line += (drawing ? 'L' : 'M') + point;
    if (!drawing) area += (prev ? 'L' + prev + ' 50Z' : '') + 'M' + x + ' 50';
    area += 'L' + point;
    prev = x;
    drawing = true;
  }
  if (prev) area += 'L' + prev + ' 50Z';
  return { area, line, y };
}
