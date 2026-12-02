import type {
  PlayerTrendsMetrics,
  TrendTrajectoryDirection,
  TrendTrajectoryEntry,
  TrendTrajectoryKey,
} from './api';
import type { Lang } from './ui';

export interface FormattedTrajectoryBadge {
  direction: Exclude<TrendTrajectoryDirection, 'insufficient_sample'>;
  label: string;
  title?: string;
}

const FLAT_LABEL: Record<Lang, string> = {
  en: '→ Flat',
  zh: '→ 持平',
  ru: '→ Ровно',
};

type Count = number | null | undefined;
const isCount = (n: Count): n is number => typeof n === 'number' && Number.isFinite(n);
/** Russian "of N games": игры after 1, 21, 31… (not 11), игр otherwise. */
const ruOfGames = (n: number): string => (n % 10 === 1 && n % 100 !== 11 ? 'игры' : 'игр');

const GAMES: Record<Lang, (n: number) => string> = {
  en: (n) => `${n} ${n === 1 ? 'game' : 'games'}`,
  zh: (n) => `${n} 场`,
  ru: (n) => `игр: ${n}`,
};
const COUNTED = {
  fights: { en: (n: number) => `${n} ${n === 1 ? 'fight' : 'fights'}`, zh: (n: number) => `${n} 次团战`, ru: (n: number) => `драк: ${n}` },
  won_fights: { en: (n: number) => `${n} won ${n === 1 ? 'fight' : 'fights'}`, zh: (n: number) => `赢了 ${n} 次团战`, ru: (n: number) => `выигранных драк: ${n}` },
  observers: { en: (n: number) => `${n} ${n === 1 ? 'ward' : 'wards'}`, zh: (n: number) => `${n} 个假眼`, ru: (n: number) => `вардов: ${n}` },
} satisfies Record<string, Record<Lang, (n: number) => string>>;

/**
 * What a habit number rests on, in the reader's words: "8 games", "48 fights · 8 games" — not "n=8" or "48F".
 * A count the trends do not hold is left out, never shown as 0.
 */
export function sampleNote(lang: Lang, games: Count, counted?: { what: keyof typeof COUNTED; count: Count }): string {
  const parts: string[] = [];
  if (counted && isCount(counted.count)) parts.push((COUNTED[counted.what][lang] ?? COUNTED[counted.what].en)(counted.count));
  if (isCount(games)) parts.push((GAMES[lang] ?? GAMES.en)(games));
  return parts.join(' · ');
}

/** In how many of the games counted something was there: "3 of 5 games" — not "3/5". */
export function heldNote(lang: Lang, held: number, games: number): string {
  if (lang === 'zh') return `${games} 场里 ${held} 场`;
  if (lang === 'ru') return `${held} из ${games} ${ruOfGames(games)}`;
  return `${held} of ${games} ${games === 1 ? 'game' : 'games'}`;
}

/** A per-game number in words: "1.4 a game" — not "1.4/g". */
export function perGame(lang: Lang, value: number | string): string {
  if (lang === 'zh') return `每场 ${value}`;
  if (lang === 'ru') return `${value} за игру`;
  return `${value} a game`;
}

function formatValueForKey(key: TrendTrajectoryKey, value: number, lang: Lang): string {
  const secU = lang === 'zh' ? '秒' : lang === 'ru' ? 'с' : 's';
  if (key === 'fight_participation_rate') return `${Math.round(value * 100)}%`;
  if (key === 'idle_10_to_20_s' || key === 'obs_median_lifespan_s') return `${value}${secU}`;
  if (key === 'late_deaths_no_buyback_rate') return perGame(lang, value);
  return String(value);
}

function formatDeltaForKey(key: TrendTrajectoryKey, delta: number, lang: Lang): string {
  const secU = lang === 'zh' ? '秒' : lang === 'ru' ? 'с' : 's';
  if (key === 'fight_participation_rate') {
    const pct = Math.round(delta * 100);
    return `${pct > 0 ? '+' : ''}${pct}%`;
  }
  const sign = delta > 0 ? '+' : '';
  if (key === 'idle_10_to_20_s' || key === 'obs_median_lifespan_s') return `${sign}${delta}${secU}`;
  if (key === 'late_deaths_no_buyback_rate') return perGame(lang, `${sign}${delta}`);
  return `${sign}${delta}`;
}

/**
 * Neutral directional arrow + numeric delta badge for a PlayerTrends trajectory entry.
 * Reports factual up/down/flat shifts without assigning good/bad coaching judgments.
 */
export function formatTrajectoryBadge(
  key: TrendTrajectoryKey,
  entry: TrendTrajectoryEntry | null | undefined,
  lang: Lang,
): FormattedTrajectoryBadge | null {
  if (!entry) return null;
  const dir = entry.direction;
  if (dir !== 'up' && dir !== 'down' && dir !== 'flat') return null;

  const title = entry.earlier_avg != null && entry.recent_avg != null
    ? `${formatValueForKey(key, entry.earlier_avg, lang)} → ${formatValueForKey(key, entry.recent_avg, lang)}`
    : undefined;

  if (dir === 'flat') {
    return { direction: 'flat', label: FLAT_LABEL[lang] ?? FLAT_LABEL.en, ...(title ? { title } : {}) };
  }
  const arrow = dir === 'up' ? '↗' : '↘';
  const deltaText = typeof entry.delta === 'number' && Number.isFinite(entry.delta)
    ? ` ${formatDeltaForKey(key, entry.delta, lang)}`
    : '';
  return {
    direction: dir,
    label: `${arrow}${deltaText}`,
    ...(title ? { title } : {}),
  };
}

/** Whether a PlayerTrendsMetrics scope contains at least one displayable metric card. */
export function hasDisplayableTrendMetrics(scope: PlayerTrendsMetrics | null | undefined): boolean {
  if (!scope || !(scope.games_parsed > 0)) return false;
  const bkb = scope.key_items?.black_king_bar;
  return Boolean(
    scope.laning?.avg_last_hits_at_10
    || scope.laning?.avg_deaths_before_10
    || scope.farm_tempo?.avg_idle_10_to_20_s
    || scope.farm_tempo?.avg_lane_gold_share_after_10
    || scope.fights_and_objectives?.fight_participation_rate
    || scope.fights_and_objectives?.post_won_fight_objective_rate
    || scope.wards
    || (bkb && bkb.sample_games > 0)
    || scope.buyback_discipline?.late_deaths_without_buyback_per_late_game,
  );
}
