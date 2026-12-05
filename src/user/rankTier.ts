import type { Bi } from '../coach/types';
import type { Lang } from '../coach/ui';

const RANK_MEDALS: Record<number, Bi> = {
  1: { en: 'Herald', zh: '先锋', ru: 'Рекрут', es: 'Heraldo' },
  2: { en: 'Guardian', zh: '卫士', ru: 'Страж', es: 'Guardián' },
  3: { en: 'Crusader', zh: '中军', ru: 'Рыцарь', es: 'Cruzado' },
  4: { en: 'Archon', zh: '统帅', ru: 'Герой', es: 'Arconte' },
  5: { en: 'Legend', zh: '传奇', ru: 'Легенда', es: 'Leyenda' },
  6: { en: 'Ancient', zh: '万古流芳', ru: 'Властелин', es: 'Ancestral' },
  7: { en: 'Divine', zh: '超凡入圣', ru: 'Божество', es: 'Divino' },
  8: { en: 'Immortal', zh: '冠绝一世', ru: 'Титан', es: 'Inmortal' },
};

/** Format an OpenDota `rank_tier` (11..80) into a localized Dota 2 medal label, or null when unknown. */
export function formatRankTier(rankTier: number | null | undefined, lang: Lang): string | null {
  if (typeof rankTier !== 'number' || !Number.isInteger(rankTier) || rankTier < 11 || rankTier > 80) return null;
  const medal = Math.floor(rankTier / 10);
  const star = rankTier % 10;
  const label = RANK_MEDALS[medal]?.[lang] ?? RANK_MEDALS[medal]?.en;
  if (!label) return null;
  if (medal === 8 || star < 1 || star > 5) return label;
  return `${label} ${star}`;
}
