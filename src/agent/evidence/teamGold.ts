import type { Lang } from './shared';

type GoldSample = { minute_index: number; source: string };

// Keep the sampled minute distinct from the death/engagement clocks. A
// replay net-worth point has no recorded second, even for a full game.
export function teamGold(value: number, lang: Lang, sample?: GoldSample | null) {
  if (!Number.isFinite(value)) return null;
  const m = sample?.minute_index;
  const at = m != null && Number.isInteger(m) && m >= 0
    ? { en: 'Min ' + m, zh: m + ' 分钟', ru: m + ' мин', es: 'Min ' + m }[lang] + ' · ' : '';
  const unit = sample?.source === 'replay_net_worth'
    ? { en: 'net worth', zh: '净资产', ru: 'ценности', es: 'patrimonio' }
    : sample?.source === 'replay_gold_log'
      ? { en: 'gold earned', zh: '累计收入', ru: 'заработанному золоту', es: 'oro ganado' }
      : { en: 'gold', zh: '经济', ru: 'золоту', es: 'oro' };
  const metric = unit[lang];
  const amount = Math.abs(value).toLocaleString(lang);
  if (!value) return at + {
    zh: metric + '持平', en: 'Even in ' + metric, ru: 'Равны по ' + metric, es: 'Empate en ' + metric,
  }[lang];
  return at + {
    zh: '我方' + metric + (value > 0 ? '领先 ' : '落后 ') + amount,
    en: 'Your team ' + (value > 0 ? 'leads by ' : 'trails by ') + amount + ' in ' + metric,
    ru: 'Ваша команда ' + (value > 0 ? 'ведёт' : 'отстаёт') + ' по ' + metric + ' на ' + amount,
    es: 'Tu equipo ' + (value > 0 ? 'lleva ' : 'va ') + amount + (value > 0 ? ' de ventaja en ' : ' por detrás en ') + metric,
  }[lang];
}
