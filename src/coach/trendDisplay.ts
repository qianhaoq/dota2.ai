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
  es: '→ Estable',
};

/**
 * Plain-language localized titles for the player habit cards, shared by the home cockpit and player page (#652).
 * No shorthand or telemetry jargon ("CS", "Obs", "BB", "w/o", "120s", "中位").
 */
export const TREND_CARD_LABELS = {
  laneCs: { en: 'Last hits by 10:00', zh: '10 分钟补刀', ru: 'Добивания к 10:00', es: 'Últimos golpes al 10:00' },
  earlyDeaths: { en: 'Deaths before 10:00', zh: '前 10 分钟阵亡', ru: 'Смерти до 10:00', es: 'Muertes antes del 10:00' },
  idle: { en: 'Idle time, 10–20 min', zh: '10–20 分钟空跑时间', ru: 'Простой на 10–20 мин', es: 'Tiempo inactivo, 10–20 min' },
  laneShare: { en: 'Lane creep gold after 10:00', zh: '10 分钟后兵线经济占比', ru: 'Золото с линий после 10:00', es: 'Oro de creeps de línea tras 10:00' },
  fightPart: { en: 'Fights joined', zh: '团战参战率', ru: 'Участие в драках', es: 'Participación en peleas' },
  postFightObj: { en: 'Tower or Roshan after won fights', zh: '赢团后拿塔或打盾', ru: 'Башня или Рошан после победы', es: 'Torre o Roshan tras peleas ganadas' },
  obsMed: { en: 'How long a ward lasts', zh: '假眼通常能活多久', ru: 'Сколько живёт вард', es: 'Duración habitual de un ward' },
  bkb: { en: 'BKB bought & usual timing', zh: '黑皇杖出装与常见时间', ru: 'БКБ: как часто и когда', es: 'BKB comprada y tiempo habitual' },
  lateNoBb: { en: 'Deaths after 30:00 without buyback', zh: '30 分钟后没买活阵亡', ru: 'Смерти после 30:00 без байбэка', es: 'Muertes tras 30:00 sin buyback' },
} as const satisfies Record<string, Record<Lang, string>>;

type Count = number | null | undefined;
const isCount = (n: Count): n is number => typeof n === 'number' && Number.isFinite(n);
/** Russian "of N games": игры after 1, 21, 31… (not 11), игр otherwise. */
const ruOfGames = (n: number): string => (n % 10 === 1 && n % 100 !== 11 ? 'игры' : 'игр');

const GAMES: Record<Lang, (n: number) => string> = {
  en: (n) => `${n} ${n === 1 ? 'game' : 'games'}`,
  zh: (n) => `${n} 场`,
  ru: (n) => `игр: ${n}`,
  es: (n) => `${n} ${n === 1 ? 'partida' : 'partidas'}`,
};
const COUNTED = {
  fights: { en: (n: number) => `${n} ${n === 1 ? 'fight' : 'fights'}`, zh: (n: number) => `${n} 次团战`, ru: (n: number) => `драк: ${n}`, es: (n: number) => `${n} ${n === 1 ? 'pelea' : 'peleas'}` },
  won_fights: { en: (n: number) => `${n} won ${n === 1 ? 'fight' : 'fights'}`, zh: (n: number) => `赢了 ${n} 次团战`, ru: (n: number) => `выигранных драк: ${n}`, es: (n: number) => `${n} ${n === 1 ? 'pelea ganada' : 'peleas ganadas'}` },
  observers: { en: (n: number) => `${n} ${n === 1 ? 'ward' : 'wards'}`, zh: (n: number) => `${n} 个假眼`, ru: (n: number) => `вардов: ${n}`, es: (n: number) => `${n} ${n === 1 ? 'ward' : 'wards'}` },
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
  if (lang === 'es') return `${held} de ${games} ${games === 1 ? 'partida' : 'partidas'}`;
  return `${held} of ${games} ${games === 1 ? 'game' : 'games'}`;
}

/** A per-game number in words: "1.4 a game" — not "1.4/g". */
export function perGame(lang: Lang, value: number | string): string {
  if (lang === 'zh') return `每场 ${value}`;
  if (lang === 'ru') return `${value} за игру`;
  if (lang === 'es') return `${value} por partida`;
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

export interface TrendCard {
  k: string;
  v: string;
  sub: string;
  dir?: 'higher' | 'lower';
  traj?: FormattedTrajectoryBadge | null;
}

/** Home and the public profile must give each habit the same sample and units.
 * Old snapshots can contain only a subset of the metric groups. */
export function trendCardsFor(scope: PlayerTrendsMetrics, lang: Lang, hideRoleArrows: boolean): TrendCard[] {
  const trajOf = (key: TrendTrajectoryKey): FormattedTrajectoryBadge | null =>
    formatTrajectoryBadge(key, scope.trajectory?.[key], lang);
  const cards: TrendCard[] = [];
  const secU = lang === 'zh' ? '秒' : lang === 'ru' ? 'с' : 's';
  const minU = lang === 'zh' ? '分' : lang === 'ru' ? 'м' : 'm';
  if (scope.laning?.avg_last_hits_at_10) {
    cards.push({ k: TREND_CARD_LABELS.laneCs[lang], v: String(scope.laning.avg_last_hits_at_10.value), sub: sampleNote(lang, scope.laning.avg_last_hits_at_10.sample_games), ...(!hideRoleArrows ? { dir: 'higher' as const } : {}), traj: trajOf('lh_10m') });
  }
  if (scope.laning?.avg_deaths_before_10) {
    cards.push({ k: TREND_CARD_LABELS.earlyDeaths[lang], v: String(scope.laning.avg_deaths_before_10.value), sub: sampleNote(lang, scope.laning.avg_deaths_before_10.sample_games), dir: 'lower', traj: trajOf('deaths_before_10') });
  }
  if (scope.farm_tempo?.avg_idle_10_to_20_s) {
    cards.push({ k: TREND_CARD_LABELS.idle[lang], v: `${scope.farm_tempo.avg_idle_10_to_20_s.value}${secU}`, sub: sampleNote(lang, scope.farm_tempo.avg_idle_10_to_20_s.sample_games), ...(!hideRoleArrows ? { dir: 'lower' as const } : {}), traj: trajOf('idle_10_to_20_s') });
  }
  if (scope.farm_tempo?.avg_lane_gold_share_after_10) {
    cards.push({ k: TREND_CARD_LABELS.laneShare[lang], v: `${Math.round(scope.farm_tempo.avg_lane_gold_share_after_10.value * 100)}%`, sub: sampleNote(lang, scope.farm_tempo.avg_lane_gold_share_after_10.sample_games) });
  }
  if (scope.fights_and_objectives?.fight_participation_rate) {
    const fp = scope.fights_and_objectives.fight_participation_rate;
    cards.push({ k: TREND_CARD_LABELS.fightPart[lang], v: `${Math.round(fp.value * 100)}%`, sub: sampleNote(lang, fp.sample_games, { what: 'fights', count: fp.sample_fights }), ...(!hideRoleArrows ? { dir: 'higher' as const } : {}), traj: trajOf('fight_participation_rate') });
  }
  if (scope.fights_and_objectives?.post_won_fight_objective_rate) {
    const pf = scope.fights_and_objectives.post_won_fight_objective_rate;
    cards.push({ k: TREND_CARD_LABELS.postFightObj[lang], v: `${Math.round(pf.value * 100)}%`, sub: sampleNote(lang, pf.sample_games, { what: 'won_fights', count: pf.sample_fights }), dir: 'higher' });
  }
  if (scope.wards) {
    cards.push({ k: TREND_CARD_LABELS.obsMed[lang], v: `${scope.wards.median_observer_lifespan_s}${secU}`, sub: sampleNote(lang, scope.wards.sample_games, { what: 'observers', count: scope.wards.sample_observers }), dir: 'higher', traj: trajOf('obs_median_lifespan_s') });
  }
  const bkb = scope.key_items?.black_king_bar;
  if (bkb && bkb.sample_games > 0) {
    cards.push({
      k: TREND_CARD_LABELS.bkb[lang],
      v: `${Math.round(bkb.hold_rate * 100)}%${bkb.median_first_held_min != null ? ` · ${bkb.median_first_held_min}${minU}` : ''}`,
      sub: heldNote(lang, bkb.held_games, bkb.sample_games),
    });
  }
  if (scope.buyback_discipline?.late_deaths_without_buyback_per_late_game) {
    const lb = scope.buyback_discipline.late_deaths_without_buyback_per_late_game;
    cards.push({ k: TREND_CARD_LABELS.lateNoBb[lang], v: perGame(lang, lb.value), sub: sampleNote(lang, lb.sample_games), dir: 'lower', traj: trajOf('late_deaths_no_buyback_rate') });
  }
  return cards;
}
