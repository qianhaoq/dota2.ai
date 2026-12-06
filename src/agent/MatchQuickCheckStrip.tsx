/**
 * Zero-LLM top match quick-check strip (PR 2 / v148):
 * Surfaces instant, factual match vitals directly under the Hero Poster — no model prose,
 * zero extra waiting. Reads existing `/evidence` endpoints (`benchmark:<hero>` & `macro:<hero>`),
 * omits any unknown/null metric (Unknown != false), and renders nothing if no metrics exist.
 */
import React, { useEffect, useState } from 'react';
import { fetchEvidence } from './api';
import type { BenchmarkRecord, StratzMatchedItem } from './CheckupCard';
import { DotaItemIcon } from './DotaAssetIcons';
import { pretty } from './evidence/shared';

type Lang = 'en' | 'zh' | 'ru' | 'es';

interface LateMissedBuyback {
  ref?: string;
  clock: string;
  t?: number;
  liquid_gold?: number | null;
  estimated_buyback_cost?: number | null;
}

const T = {
  aria: {
    en: 'Match quick-check vitals',
    zh: '本局核心指标速览',
    ru: 'Быстрая сводка по матчу',
    es: 'Resumen rápido de métricas',
  },
  laning10: { en: '10:00 lane', zh: '10 分钟对线', ru: 'Линия к 10:00', es: 'Línea al 10:00' },
  csUnit: { en: 'CS', zh: '刀', ru: 'крип.', es: 'UG' },
  economy: { en: 'Economy', zh: '经济效率', ru: 'Экономика', es: 'Economía' },
  csMinUnit: { en: 'CS/m', zh: '刀/分', ru: 'кр/м', es: 'UG/m' },
  fights: { en: 'Fight attend.', zh: '参团率', ru: 'Участие в драках', es: 'Participación' },
  itemPace: { en: 'vs STRATZ', zh: '对比大数据', ru: 'vs STRATZ', es: 'vs STRATZ' },
  onPace: { en: 'on pace', zh: '持平', ru: 'в темпе', es: 'en ritmo' },
  buybackTitle: { en: 'Affordable buyback unused', zh: '可买活未买活', ru: 'Байбэк не использован', es: 'Recompra sin usar' },
  buybackAsk: {
    en: 'Why did I not buy back at {clock}?',
    zh: '{clock} 可买活未买活',
    ru: 'Байбэк на {clock}',
    es: 'Recompra al {clock}',
  },
} as const;

function metricNum(rec: BenchmarkRecord | null, key: string): number | null {
  if (!rec || !Array.isArray(rec.metrics)) return null;
  const row = rec.metrics.find((m) => m.key === key);
  return typeof row?.value === 'number' && Number.isFinite(row.value) ? row.value : null;
}

function pickHeadlineItem(items: StratzMatchedItem[]): StratzMatchedItem | null {
  if (!items.length) return null;
  // Prefer the built core item with the clearest timing delta vs STRATZ median so the player sees
  // their biggest timing signal immediately (faster or slower).
  const withDelta = items.filter((i) => typeof i.delta_minutes === 'number' && Number.isFinite(i.delta_minutes));
  if (!withDelta.length) return items[0];
  return [...withDelta].sort((a, b) => Math.abs(b.delta_minutes!) - Math.abs(a.delta_minutes!))[0];
}

export const MatchQuickCheckStrip: React.FC<{
  matchId: string;
  hero: string;
  lang: Lang;
  onAsk?: (label: string, refs: string[]) => void;
  onJumpTime?: (sec: number) => void;
}> = ({ matchId, hero, lang, onAsk, onJumpTime }) => {
  const [bench, setBench] = useState<{ record: BenchmarkRecord; names?: Record<string, string> } | null>(null);
  const [missedBb, setMissedBb] = useState<LateMissedBuyback | null>(null);

  useEffect(() => {
    let alive = true;
    setBench(null);
    setMissedBb(null);
    const get = (ref: string) => fetchEvidence(matchId, hero, lang, ref).catch(() => null);

    Promise.all([get(`benchmark:${hero}`), get(`macro:${hero}`)]).then(([bRes, mRes]) => {
      if (!alive) return;
      if (bRes?.kind === 'benchmark' && bRes.record) {
        setBench({ record: bRes.record as BenchmarkRecord, names: bRes.names });
      }
      const rec = mRes?.kind === 'macro' && mRes.record && typeof mRes.record === 'object'
        ? (mRes.record as any)
        : null;
      const summaryBb = rec?.first_affordable_unused_buyback;
      const firstMissed = summaryBb && typeof summaryBb.clock === 'string'
        ? summaryBb
        : (Array.isArray(rec?.my_late_deaths_after_30_00)
          ? rec.my_late_deaths_after_30_00.find(
            (d: any) => d
              && d.bought_back === false
              && d.on_buyback_cooldown === false
              && d.had_liquid_gold_for_buyback === true
              && typeof d.clock === 'string',
          )
          : null);
      if (firstMissed) {
        setMissedBb({
          ref: typeof firstMissed.ref === 'string' ? firstMissed.ref : undefined,
          clock: firstMissed.clock,
          t: typeof firstMissed.t === 'number' ? firstMissed.t : undefined,
          liquid_gold: typeof firstMissed.liquid_gold === 'number' ? firstMissed.liquid_gold : null,
          estimated_buyback_cost: typeof firstMissed.estimated_buyback_cost === 'number' ? firstMissed.estimated_buyback_cost : null,
        });
      }
    });
    return () => { alive = false; };
  }, [matchId, hero, lang]);

  const lh10 = metricNum(bench?.record ?? null, 'lh_10m');
  const gold10 = metricNum(bench?.record ?? null, 'gold_10m');
  const gpm = metricNum(bench?.record ?? null, 'gpm');
  const csMin = metricNum(bench?.record ?? null, 'post_10m_cs_per_min');
  const fightPart = metricNum(bench?.record ?? null, 'fight_participation_rate');
  const stratzItems = bench?.record?.player_item_timings_vs_stratz?.matched_built ?? [];
  const keyItem = pickHeadlineItem(stratzItems);
  const itemLabel = (k: string) => bench?.names?.[k] ?? bench?.names?.[`item_${k}`] ?? pretty(k);

  const hasAny = lh10 != null || gpm != null || fightPart != null || keyItem != null || missedBb != null;
  if (!hasAny) return null;

  const unitMin = lang === 'zh' ? '分' : lang === 'ru' ? 'м' : 'm';
  const keyItemDelta = keyItem && typeof keyItem.delta_minutes === 'number' && Number.isFinite(keyItem.delta_minutes)
    ? (Math.abs(keyItem.delta_minutes) < 0.8
      ? { text: T.onPace[lang], tone: 'even' as const }
      : { text: `${keyItem.delta_minutes > 0 ? '+' : ''}${keyItem.delta_minutes.toFixed(1)}${unitMin}`, tone: keyItem.delta_minutes > 0 ? 'slow' as const : 'fast' as const })
    : null;

  return (
    <div className="pz-quickstrip" role="region" aria-label={T.aria[lang]}>
      {lh10 != null && (
        <div className="pz-qs-tile">
          <span className="pz-qs-k">{T.laning10[lang]}</span>
          <strong className="pz-qs-v">
            {Math.round(lh10)} {T.csUnit[lang]}
            {gold10 != null && <em> · {Math.round(gold10).toLocaleString()}g</em>}
          </strong>
        </div>
      )}
      {gpm != null && (
        <div className="pz-qs-tile">
          <span className="pz-qs-k">{T.economy[lang]}</span>
          <strong className="pz-qs-v">
            {Math.round(gpm)} GPM
            {csMin != null && <em> · {csMin.toFixed(1)} {T.csMinUnit[lang]}</em>}
          </strong>
        </div>
      )}
      {fightPart != null && (
        <div className="pz-qs-tile">
          <span className="pz-qs-k">{T.fights[lang]}</span>
          <strong className="pz-qs-v">{Math.round(fightPart * 100)}%</strong>
        </div>
      )}
      {keyItem && (
        <div className="pz-qs-tile is-item">
          <span className="pz-qs-k">{itemLabel(keyItem.item)} · {T.itemPace[lang]}</span>
          <strong className="pz-qs-v">
            <DotaItemIcon itemKey={keyItem.item} size="xs" />
            <span>{keyItem.player_clock}</span>
            {keyItemDelta && <span className={`pz-qs-delta is-${keyItemDelta.tone}`}>{keyItemDelta.text}</span>}
          </strong>
        </div>
      )}
      {missedBb && (
        <button
          type="button"
          className="pz-qs-tile is-alert"
          onClick={() => {
            if (onAsk) {
              onAsk(
                T.buybackAsk[lang].replace('{clock}', missedBb.clock),
                [missedBb.ref ?? `macro:${hero}`],
              );
            } else if (onJumpTime && typeof missedBb.t === 'number') {
              onJumpTime(missedBb.t);
            }
          }}
        >
          <span className="pz-qs-k">{T.buybackTitle[lang]}</span>
          <strong className="pz-qs-v">
            {missedBb.clock}
            {missedBb.liquid_gold != null && missedBb.estimated_buyback_cost != null && (
              <em> · {Math.round(missedBb.liquid_gold)}g / {Math.round(missedBb.estimated_buyback_cost)}g</em>
            )}
          </strong>
        </button>
      )}
    </div>
  );
};
