import type { Bi, MatchType, RecentMatch } from './types';
import type { Lang } from './ui';

export const MODE_BADGE_LABELS: Record<Exclude<MatchType, 'unknown'>, Bi> = {
  ranked: { en: 'Ranked', zh: '天梯', ru: 'Рейтинг', es: 'Clasificatoria' },
  unranked: { en: 'Unranked', zh: '普通', ru: 'Обычный', es: 'Normal' },
  turbo: { en: 'Turbo', zh: '加速', ru: 'Турбо', es: 'Turbo' },
  pve: { en: 'Bot / PVE', zh: '人机·PVE', ru: 'Боты / PVE', es: 'Bots / PVE' },
  custom: { en: 'Custom', zh: '娱乐', ru: 'Кастомный', es: 'Personalizada' },
};

const PVE_LOBBIES = new Set([3, 4, 10, 12, 14]);
const PVE_MODES = new Set([6, 7, 9, 10, 19]);
const CUSTOM_LOBBIES = new Set([1, 8, 11, 15]);
const CUSTOM_MODES = new Set([8, 11, 13, 14, 15, 18, 20, 21, 24, 25]);
const RANKED_LOBBIES = new Set([5, 6, 7]);
const DEDICATED_UNRANKED_LOBBIES = new Set([2, 9, 13]);
const STANDARD_PVP_MODES = new Set([1, 2, 3, 4, 5, 12, 16, 17, 22]);

/**
 * Resolve a recent match's canonical `MatchType` from explicit backend fields or raw OpenDota codes.
 * Honors "Unknown != false": when neither explicit `match_type` nor mode/lobby codes say (including
 * `lobby_type: 0` with missing `game_mode`), returns `'unknown'`.
 */
export function effectiveMatchType(m: Pick<RecentMatch, 'match_type' | 'is_pve' | 'is_turbo' | 'ranked' | 'game_mode' | 'lobby_type'>): MatchType {
  if (m.match_type) return m.match_type;
  if (m.is_pve === true || (m.lobby_type != null && PVE_LOBBIES.has(m.lobby_type)) || (m.game_mode != null && PVE_MODES.has(m.game_mode))) {
    return 'pve';
  }
  if (m.is_turbo === true || m.game_mode === 23) return 'turbo';
  if ((m.lobby_type != null && CUSTOM_LOBBIES.has(m.lobby_type)) || (m.game_mode != null && CUSTOM_MODES.has(m.game_mode))) {
    return 'custom';
  }
  if (m.ranked === true || (m.lobby_type != null && RANKED_LOBBIES.has(m.lobby_type))) return 'ranked';
  if (m.lobby_type != null && DEDICATED_UNRANKED_LOBBIES.has(m.lobby_type)) return 'unranked';
  if (m.lobby_type === 0 && m.game_mode != null && STANDARD_PVP_MODES.has(m.game_mode)) return 'unranked';
  return 'unknown';
}

export function matchTypeBadge(m: RecentMatch, lang: Lang): { kind: Exclude<MatchType, 'unknown'>; label: string } | null {
  const kind = effectiveMatchType(m);
  if (kind === 'unknown') return null;
  if (kind === 'pve' && m.match_type_label) {
    return { kind, label: m.match_type_label[lang] ?? m.match_type_label.en };
  }
  const b = MODE_BADGE_LABELS[kind];
  return { kind, label: b[lang] ?? b.en };
}

/**
 * Pure Ranked win/loss streak (strictly ignores Turbo, Unranked, PVE, Custom).
 * Honors "Unknown != false": an unknown Ranked result (`won: null`) stops the streak boundary rather
 * than being skipped, so missing results never fabricate a consecutive run.
 * Returns `{ kind, count }` only when count >= 2 consecutive decided Ranked games from the most recent Ranked game.
 */
export function computeRankedStreak(matches: RecentMatch[]): { kind: 'win' | 'loss'; count: number } | null {
  let kind: 'win' | 'loss' | null = null;
  let count = 0;
  for (const m of matches) {
    if (effectiveMatchType(m) !== 'ranked') continue;
    if (typeof m.won !== 'boolean') break;
    const outcome: 'win' | 'loss' = m.won ? 'win' : 'loss';
    if (kind === null) {
      kind = outcome;
      count = 1;
    } else if (outcome === kind) {
      count += 1;
    } else {
      break;
    }
  }
  return kind && count >= 2 ? { kind, count } : null;
}

export function formatRankedStreak(streak: { kind: 'win' | 'loss'; count: number }, lang: Lang): string {
  const n = streak.count;
  if (streak.kind === 'loss') {
    if (lang === 'zh') return `天梯 ${n} 连败`;
    if (lang === 'ru') return `Серия поражений в рейтинге: ${n}`;
    if (lang === 'es') return `${n} derrotas seguidas en clasificatoria`;
    return `${n} Ranked losses in a row`;
  }
  if (lang === 'zh') return `天梯 ${n} 连胜`;
  if (lang === 'ru') return `Серия побед в рейтинге: ${n}`;
  if (lang === 'es') return `${n} victorias seguidas en clasificatoria`;
  return `${n} Ranked wins in a row`;
}
