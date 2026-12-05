/**
 * Hero × position corpus checkup card (#362, #363, PR-17).
 *
 * Fetches `/api/agent/:matchId/evidence?ref=benchmark:<hero>` (zero LLM) and displays
 * quartile bands (`p25–p50–p75`) with exact sample counts `n`.
 *
 * Strict honesty invariants:
 * - Any metric whose benchmark is missing or has `n < min_sample` (30) is hidden.
 * - If zero metrics have both a player value and a valid benchmark, nothing renders.
 * - Purely factual position against cohort quartiles — never a verdict or grade.
 */
import React, { useEffect, useId, useState } from 'react';
import { fetchEvidence } from './api';

type Lang = 'en' | 'zh' | 'ru' | 'es';

export interface CheckupMetricRow {
  key:
    | 'lh_10m'
    | 'gold_10m'
    | 'first_big_item_min'
    | 'post_10m_idle_sec'
    | 'fight_participation_rate'
    | 'obs_median_lifespan_s'
    | 'gpm'
    | 'xpm'
    | 'post_10m_cs_per_min'
    | 'deaths_total'
    | 'key_item_timing_vs_bracket_median';
  value: number | null;
  direction: 'higher' | 'lower';
  benchmark: { n: number; p25: number; p50: number; p75: number } | null;
  band: 'below_p25' | 'p25_to_p50' | 'p50_to_p75' | 'above_p75' | null;
}

export interface BenchmarkRecord {
  ref: string;
  hero: string;
  position: number | null;
  role_kind: string | null;
  cohort_scope?: 'hero_position' | 'role_bracket' | null;
  cohort_found: boolean;
  compared_metrics: number;
  benchmark_source: {
    patch: string | null;
    bracket: string;
    min_sample: number;
    games_scanned: number | null;
    generated: string | null;
    source?: string | null;
  } | null;
  metrics: CheckupMetricRow[];
}

const T = {
  title: {
    en: 'Hero & role checkup',
    zh: '同英雄同位置体检',
    ru: 'Чек-ап по герою и роли',
    es: 'Chequeo de héroe y rol',
  },
  posLabel: {
    en: 'Pos {p}',
    zh: '{p} 号位',
    ru: 'Поз. {p}',
    es: 'Pos. {p}',
  },
  sampleTag: {
    en: 'n={n}',
    zh: '样本 {n} 局',
    ru: 'n={n}',
    es: 'n={n}',
  },
  brackets: {
    all: { en: 'All brackets', zh: '全分段语料', ru: 'Все рейтинги', es: 'Todos los rangos' },
    under_40: { en: 'Herald–Crusader', zh: '先锋–中军', ru: 'Рекрут–Рыцарь', es: 'Heraldo–Cruzado' },
    from_40_to_59: { en: 'Archon–Legend', zh: '统帅–传奇', ru: 'Герой–Легенда', es: 'Arconte–Leyenda' },
    from_60: { en: 'Ancient+', zh: '万古及以上', ru: 'Властелин+', es: 'Ancestral+' },
  } as Record<string, Record<Lang, string>>,
  metrics: {
    lh_10m: { en: '10:00 last hits', zh: '10:00 补刀', ru: 'Добивания к 10:00', es: 'Últimos golpes al 10:00' },
    gold_10m: { en: '10:00 gold', zh: '10:00 经济', ru: 'Золото к 10:00', es: 'Oro al 10:00' },
    first_big_item_min: { en: 'First big item', zh: '首件大件时间', ru: 'Первый крупный предмет', es: 'Primer objeto principal' },
    post_10m_idle_sec: { en: 'Post-10m idle', zh: '10:00 后空转', ru: 'Простой после 10:00', es: 'Inactividad tras 10:00' },
    fight_participation_rate: { en: 'Fight participation', zh: '参团率', ru: 'Участие в драках', es: 'Participación en peleas' },
    obs_median_lifespan_s: { en: 'Obs median lifespan', zh: '假眼中位存活', ru: 'Медиана жизни обсов', es: 'Duración mediana de Observer' },
    gpm: { en: 'GPM', zh: '每分钟金钱 (GPM)', ru: 'ЗВМ (GPM)', es: 'OPM (GPM)' },
    xpm: { en: 'XPM', zh: '每分钟经验 (XPM)', ru: 'ОВМ (XPM)', es: 'EPM (XPM)' },
    post_10m_cs_per_min: { en: 'Post-10m CS/min', zh: '10:00 后每分补刀', ru: 'Крипы/мин после 10:00', es: 'UG/min tras 10:00' },
    deaths_total: { en: 'Deaths', zh: '总阵亡数', ru: 'Смерти', es: 'Muertes' },
    key_item_timing_vs_bracket_median: { en: 'Key item vs bracket median', zh: '关键装对比同分段中位', ru: 'Ключевой предмет vs медиана', es: 'Objeto clave vs mediana del rango' },
  } as Record<CheckupMetricRow['key'], Record<Lang, string>>,
  scopeRoleBracket: {
    en: 'Role × bracket fallback',
    zh: '同位置同分段参考',
    ru: 'Ориентир по роли и рейтингу',
    es: 'Referencia por rol y rango',
  },
  direction: {
    higher: { en: '↑ Higher is better', zh: '↑ 越高越好', ru: '↑ Выше — лучше', es: '↑ Cuanto más alto, mejor' },
    lower: { en: '↓ Lower is better', zh: '↓ 越低越好', ru: '↓ Ниже — лучше', es: '↓ Cuanto más bajo, mejor' },
  } as Record<'higher' | 'lower', Record<Lang, string>>,
  note: {
    en: 'Shaded band shows the middle 50% (P25–P75) and median (P50) of parsed corpus games on the same hero and position; metrics with fewer than {m} games are hidden.',
    zh: '阴影区间表示同英雄同位置语料的中间 50%（P25–P75）与中位数（P50）；样本不足 {m} 局的指标不展示。',
    ru: 'Выделенная зона — средние 50% (P25–P75) и медиана (P50) по матчам корпуса на том же герое и позиции; метрики с выборкой меньше {m} скрыты.',
    es: 'La franja sombreada muestra el 50 % central (P25–P75) y la mediana (P50) de partidas procesadas con el mismo héroe y posición; las métricas con menos de {m} partidas se ocultan.',
  },
  noteRoleBracket: {
    en: 'Shaded band shows the middle 50% (P25–P75) and median (P50) across the same position and bracket (role-bracket fallback); metrics with fewer than {m} games are hidden.',
    zh: '阴影区间表示同位置同分段的中间 50%（P25–P75）与中位数（P50）（同位置兜底参考）；样本不足 {m} 局的指标不展示。',
    ru: 'Выделенная зона — средние 50% (P25–P75) и медиана (P50) по той же позиции и рейтингу (резервный ориентир); метрики с выборкой меньше {m} скрыты.',
    es: 'La franja sombreada muestra el 50 % central (P25–P75) y la mediana (P50) para la misma posición y rango (referencia alternativa); las métricas con menos de {m} partidas se ocultan.',
  },
  ariaRow: {
    en: '{label} ({dir}): you {val}, cohort P25 {p25}, median {p50}, P75 {p75} across {n} games',
    zh: '{label}（{dir}）：本局 {val}，同位置语料 P25 {p25}、中位 {p50}、P75 {p75}（{n} 局）',
    ru: '{label} ({dir}): у вас {val}, корпус P25 {p25}, медиана {p50}, P75 {p75} ({n} матчей)',
    es: '{label} ({dir}): tú {val}, grupo P25 {p25}, mediana {p50}, P75 {p75} en {n} partidas',
  },
};

function formatMetricValue(key: CheckupMetricRow['key'], val: number, lang: Lang): string {
  if (key === 'fight_participation_rate') return `${Math.round(val * 100)}%`;
  if (key === 'first_big_item_min') return `${val.toFixed(1)}${lang === 'zh' ? '分' : lang === 'ru' ? 'м' : 'm'}`;
  if (key === 'key_item_timing_vs_bracket_median') return `${val > 0 ? '+' : ''}${val.toFixed(1)}${lang === 'zh' ? '分' : lang === 'ru' ? 'м' : 'm'}`;
  if (key === 'post_10m_cs_per_min') return `${val.toFixed(1)}${lang === 'zh' ? '/分' : lang === 'ru' ? '/м' : '/m'}`;
  if (key === 'post_10m_idle_sec' || key === 'obs_median_lifespan_s') return `${Math.round(val)}${lang === 'zh' ? '秒' : lang === 'ru' ? 'с' : 's'}`;
  if (key === 'gold_10m') return `${Math.round(val).toLocaleString()}${lang === 'zh' ? '金' : lang === 'ru' ? 'з.' : lang === 'es' ? ' oro' : 'g'}`;
  return String(Math.round(val));
}

function positionPct(v: number, min: number, max: number): number {
  if (!(max > min)) return 50;
  return Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
}

export const CheckupCardView: React.FC<{ record: BenchmarkRecord | null; lang: Lang }> = ({ record, lang }) => {
  const headingId = useId();
  if (!record || !Array.isArray(record.metrics)) return null;
  const minSample = Math.max(30, record.benchmark_source?.min_sample ?? 30);
  const rows = record.metrics.filter(
    (m): m is CheckupMetricRow & { value: number; benchmark: NonNullable<CheckupMetricRow['benchmark']> } =>
      typeof m.value === 'number'
      && Number.isFinite(m.value)
      && m.benchmark != null
      && Number.isInteger(m.benchmark.n)
      && m.benchmark.n >= minSample
      && Number.isFinite(m.benchmark.p25)
      && Number.isFinite(m.benchmark.p50)
      && Number.isFinite(m.benchmark.p75)
      && m.benchmark.p25 <= m.benchmark.p50
      && m.benchmark.p50 <= m.benchmark.p75,
  );
  if (rows.length === 0) return null;

  const src = record.benchmark_source;
  const isRoleBracket = record.cohort_scope === 'role_bracket';
  const bracketText = src?.bracket && T.brackets[src.bracket] ? T.brackets[src.bracket][lang] : null;
  const metaBits = [
    record.position != null ? T.posLabel[lang].replace('{p}', String(record.position)) : null,
    isRoleBracket ? T.scopeRoleBracket[lang] : null,
    bracketText,
    src?.patch ?? null,
  ].filter(Boolean);

  return (
    <section className="ag-checkup" aria-labelledby={headingId}>
      <div className="ag-checkup-head">
        <h3 id={headingId}>{T.title[lang]}</h3>
        {metaBits.length > 0 && <span className="ag-checkup-meta">{metaBits.join(' · ')}</span>}
      </div>
      <ul className="ag-checkup-list">
        {rows.map((m) => {
          const { p25, p50, p75, n } = m.benchmark;
          const span = Math.max(1e-6, p75 - p25);
          const scaleMin = Math.min(m.value, p25 - span * 0.6);
          const scaleMax = Math.max(m.value, p75 + span * 0.6);
          const leftPct = positionPct(p25, scaleMin, scaleMax);
          const rightPct = positionPct(p75, scaleMin, scaleMax);
          const medPct = positionPct(p50, scaleMin, scaleMax);
          const valPct = positionPct(m.value, scaleMin, scaleMax);
          const label = T.metrics[m.key]?.[lang] ?? m.key;
          const dirText = T.direction[m.direction]?.[lang] ?? '';
          const valStr = formatMetricValue(m.key, m.value, lang);
          const p25Str = formatMetricValue(m.key, p25, lang);
          const p50Str = formatMetricValue(m.key, p50, lang);
          const p75Str = formatMetricValue(m.key, p75, lang);
          const aria = T.ariaRow[lang]
            .replace('{label}', label)
            .replace('{dir}', dirText)
            .replace('{val}', valStr)
            .replace('{p25}', p25Str)
            .replace('{p50}', p50Str)
            .replace('{p75}', p75Str)
            .replace('{n}', String(n));
          return (
            <li key={m.key} className="ag-checkup-row">
              <div className="ag-checkup-label">
                <span className="ag-checkup-name">
                  <span>{label}</span>
                  {dirText && <span className={`ag-checkup-dir is-${m.direction}`}>{dirText}</span>}
                </span>
                <b>{valStr}</b>
              </div>
              <div className="ag-checkup-track" role="img" aria-label={aria}>
                <span
                  className="ag-checkup-band"
                  style={{ left: `${leftPct}%`, width: `${Math.max(4, rightPct - leftPct)}%` }}
                  aria-hidden="true"
                />
                <span className="ag-checkup-median" style={{ left: `${medPct}%` }} aria-hidden="true" />
                <span className="ag-checkup-marker" style={{ left: `${valPct}%` }} aria-hidden="true" />
              </div>
              <div className="ag-checkup-stats">
                <span>P25 {p25Str} · P50 {p50Str} · P75 {p75Str}</span>
                <span>{T.sampleTag[lang].replace('{n}', String(n))}</span>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="ag-checkup-note">{(isRoleBracket ? T.noteRoleBracket : T.note)[lang].replace('{m}', String(minSample))}</p>
    </section>
  );
};

export const CheckupCard: React.FC<{ matchId: string; hero: string; lang: Lang }> = ({ matchId, hero, lang }) => {
  const [record, setRecord] = useState<BenchmarkRecord | null>(null);

  useEffect(() => {
    let alive = true;
    setRecord(null);
    fetchEvidence(matchId, hero, lang, `benchmark:${hero}`)
      .then((res) => {
        if (alive && res?.kind === 'benchmark' && res.record) {
          setRecord(res.record as BenchmarkRecord);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [matchId, hero, lang]);

  return <CheckupCardView record={record} lang={lang} />;
};
