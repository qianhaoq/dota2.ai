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

function formatValueForKey(key: TrendTrajectoryKey, value: number, lang: Lang): string {
  const secU = lang === 'zh' ? '秒' : lang === 'ru' ? 'с' : 's';
  if (key === 'fight_participation_rate') return `${Math.round(value * 100)}%`;
  if (key === 'idle_10_to_20_s' || key === 'obs_median_lifespan_s') return `${value}${secU}`;
  if (key === 'late_deaths_no_buyback_rate') return `${value}/g`;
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
  if (key === 'late_deaths_no_buyback_rate') return `${sign}${delta}/g`;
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
