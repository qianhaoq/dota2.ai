/**
 * Additional deterministic replay facts shown while the review is being written (#363, PR-10):
 * - zero-LLM quick snapshot: 10:00 lane CS/gold/outcome (`lane:<hero>`), post-10:00 idle time (`farm:<hero>`),
 *   and observer median lifespan (`wards:<hero>`) — unknown fields stay hidden, never guessed;
 * - the whole game's fight strip (`overview`), with any fight bar clickable to replay on the map;
 * - the player's own key items in the order they were first held (`build:<hero>`).
 *
 * Purely from the parsed replay's `/evidence` endpoint — zero model calls. If no record can be read,
 * nothing is rendered so the wait screen degrades cleanly.
 */
import React, { useEffect, useState } from 'react';
import { fetchEvidence } from './api';
import { FightPresenceStrip, FightStrip, type FallsByMyPart, type Fight } from './ReviewDoc';
import { MomentReplay } from './MomentReplay';
import { trackEvent } from '../services/analytics';

type Lang = 'en' | 'zh' | 'ru' | 'es';

interface BigItem {
  item: string;
  name: string;
  first_held: string;
}

interface OverviewRecord {
  fights: Fight[];
  duration: { t: number } | null;
  turning_fight?: { ref: string } | { none: true } | null;
}

interface LaneSnapshot {
  lane: string | null;
  lh10: number | null;
  dn10: number | null;
  gold10: number | null;
  outcome: string | null;
}

interface FarmSnapshot {
  idleSec: number | null;
  idleStretches: number | null;
}

interface WardSnapshot {
  medianSec: number | null;
  isTeam: boolean;
  shortLived: number | null;
}

interface MomentsSnapshot {
  stretchFrom: string | null;
  stretchTo: string | null;
  falls: FallsByMyPart | null;
  fightsRead: number;
  fightsNotRead: number;
}

const LANE_LABEL: Record<string, Record<Lang, string>> = {
  top: { en: 'Top lane', zh: '上路', ru: 'Топ', es: 'Top' },
  mid: { en: 'Mid lane', zh: '中路', ru: 'Мид', es: 'Mid' },
  bot: { en: 'Bot lane', zh: '下路', ru: 'Бот', es: 'Bot' },
};

const OUTCOME_LABEL: Record<string, Record<Lang, string>> = {
  'won big': { en: 'won big', zh: '大优', ru: 'уверенно выиграна', es: 'muy ganada' },
  won: { en: 'won', zh: '优势', ru: 'выиграна', es: 'ganada' },
  even: { en: 'even', zh: '均势', ru: 'ровно', es: 'pareja' },
  lost: { en: 'lost', zh: '劣势', ru: 'проиграна', es: 'perdida' },
  'lost badly': { en: 'lost badly', zh: '大劣', ru: 'сильно проиграна', es: 'muy perdida' },
};

const T: Record<string, Record<Lang, string>> = {
  title: {
    en: 'Fights and your key items',
    zh: '团战走势与你的关键成装',
    ru: 'Драки матча и ваши ключевые предметы',
    es: 'Peleas y tus objetos clave',
  },
  laneAt10: {
    en: '10:00 lane',
    zh: '10:00 对线',
    ru: 'Линия к 10:00',
    es: 'Línea al 10:00',
  },
  csLabel: {
    en: 'CS',
    zh: '补刀',
    ru: 'Крипы',
    es: 'ÚG',
  },
  goldLabel: {
    en: 'g',
    zh: '金',
    ru: 'з.',
    es: ' oro',
  },
  idleLabel: {
    en: 'Post-10m idle',
    zh: '10:00 后空转',
    ru: 'Простой после 10:00',
    es: 'Inactivo tras 10:00',
  },
  idleStretches: {
    en: '{n} stretches',
    zh: '{n} 段',
    ru: 'эпизодов: {n}',
    es: '{n} tramos',
  },
  wardMine: {
    en: 'Your obs median',
    zh: '你的假眼中位存活',
    ru: 'Медиана ваших обсов',
    es: 'Mediana de tus Obs',
  },
  wardTeam: {
    en: 'Team obs median',
    zh: '全队假眼中位存活',
    ru: 'Медиана обсов команды',
    es: 'Mediana de Obs del equipo',
  },
  shortLived: {
    en: '{n} <90s',
    zh: '{n} 颗 <90秒',
    ru: '{n} <90с',
    es: '{n} <90s',
  },
  secUnit: {
    en: 's',
    zh: '秒',
    ru: 'с',
    es: 's',
  },
  playFight: {
    en: 'Replay the fight at',
    zh: '重放这波团战',
    ru: 'Показать драку на',
    es: 'Repetir la pelea del',
  },
  fightHint: {
    en: 'Select any fight bar above to replay it on the map.',
    zh: '点上方任意一波团战柱，可在地图上重放。',
    ru: 'Нажмите на любой столбец драки выше, чтобы воспроизвести её на карте.',
    es: 'Selecciona cualquier barra de pelea arriba para repetirla en el mapa.',
  },
  closeFight: {
    en: 'Close fight replay',
    zh: '收起团战回放',
    ru: 'Скрыть повтор драки',
    es: 'Cerrar repetición de pelea',
  },
  askFight: {
    en: 'Ask coach',
    zh: '问教练',
    ru: 'Спросить тренера',
    es: 'Preguntar',
  },
  itemsTitle: {
    en: 'Your key items, when first held',
    zh: '你的关键装备到手时间',
    ru: 'Ваши ключевые предметы по времени покупки',
    es: 'Tus objetos clave, por orden de compra',
  },
  stretchLabel: {
    en: 'Largest losing stretch',
    zh: '最大掉势时间段',
    ru: 'Крупнейший отрезок спада',
    es: 'Mayor tramo en caída',
  },
};

const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const WaitFacts: React.FC<{ matchId: string; hero: string; lang: Lang; onAsk?: (label: string, refs: string[]) => void }> = ({ matchId, hero, lang, onAsk }) => {
  const t = (k: string) => T[k][lang];
  const [overview, setOverview] = useState<OverviewRecord | null>(null);
  const [items, setItems] = useState<{ list: BigItem[]; names: Record<string, string> } | null>(null);
  const [laneSnap, setLaneSnap] = useState<LaneSnapshot | null>(null);
  const [farmSnap, setFarmSnap] = useState<FarmSnapshot | null>(null);
  const [wardSnap, setWardSnap] = useState<WardSnapshot | null>(null);
  const [momentsSnap, setMomentsSnap] = useState<MomentsSnapshot | null>(null);
  const [selectedFight, setSelectedFight] = useState<Fight | null>(null);

  useEffect(() => {
    let alive = true;
    setOverview(null);
    setItems(null);
    setLaneSnap(null);
    setFarmSnap(null);
    setWardSnap(null);
    setMomentsSnap(null);
    setSelectedFight(null);
    fetchEvidence(matchId, hero, lang, 'overview')
      .then((r) => {
        if (alive && Array.isArray(r.record?.fights) && r.record?.duration?.t) {
          setOverview(r.record as OverviewRecord);
        }
      })
      .catch(() => {});
    fetchEvidence(matchId, hero, lang, `build:${hero}`)
      .then((r) => {
        if (alive && Array.isArray(r.record?.my_big_items_in_order)) {
          setItems({ list: r.record.my_big_items_in_order as BigItem[], names: r.names ?? {} });
        }
      })
      .catch(() => {});
    fetchEvidence(matchId, hero, lang, `lane:${hero}`)
      .then((r) => {
        if (!alive || !r.record || typeof r.record !== 'object') return;
        const rec = r.record;
        const lh10 = numOrNull(rec.last_hits_at_10_00?.[hero]);
        const dn10 = numOrNull(rec.denies_at_10_00?.[hero]);
        const gold10 = numOrNull(rec.gold_at_10_00?.[hero]);
        const lane = typeof rec.lane === 'string' && LANE_LABEL[rec.lane] ? rec.lane : null;
        const outcome = typeof rec.lane_result === 'string' && OUTCOME_LABEL[rec.lane_result] ? rec.lane_result : null;
        if (lane || lh10 != null || gold10 != null || outcome) {
          setLaneSnap({ lane, lh10, dn10, gold10, outcome });
        }
      })
      .catch(() => {});
    fetchEvidence(matchId, hero, lang, `farm:${hero}`)
      .then((r) => {
        if (!alive || !r.record || typeof r.record !== 'object') return;
        const idle = r.record.my_idle_stretches_after_10_00;
        const idleSec = numOrNull(idle?.total_seconds);
        const idleStretches = numOrNull(idle?.stretches_count);
        if (idleSec != null) setFarmSnap({ idleSec, idleStretches });
      })
      .catch(() => {});
    fetchEvidence(matchId, hero, lang, `wards:${hero}`)
      .then((r) => {
        if (!alive || !r.record || r.record.read !== true) return;
        const rec = r.record;
        const myMed = numOrNull(rec.my_observer_median_lifespan_s);
        const teamMed = numOrNull(rec.my_team_observer_median_lifespan_s);
        const shortLived = numOrNull(rec.my_observers_short_lived_under_90s);
        if (myMed != null) setWardSnap({ medianSec: myMed, isTeam: false, shortLived });
        else if (teamMed != null) setWardSnap({ medianSec: teamMed, isTeam: true, shortLived: null });
      })
      .catch(() => {});
    fetchEvidence(matchId, hero, lang, `moments:${hero}`)
      .then((r) => {
        if (!alive || !r.record || r.record.read !== true) return;
        const rec = r.record;
        const stretchFrom = typeof rec.stretch?.from === 'string' ? rec.stretch.from : null;
        const stretchTo = typeof rec.stretch?.to === 'string' ? rec.stretch.to : null;
        const falls = rec.falls_by_my_part && typeof rec.falls_by_my_part === 'object' ? (rec.falls_by_my_part as FallsByMyPart) : null;
        const fightsRead = typeof rec.fights_read === 'number' ? rec.fights_read : 0;
        const fightsNotRead = typeof rec.fights_not_read === 'number' ? rec.fights_not_read : 0;
        if (stretchFrom && stretchTo || falls) {
          setMomentsSnap({ stretchFrom, stretchTo, falls, fightsRead, fightsNotRead });
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [matchId, hero, lang]);

  const hasSnapshot = Boolean(laneSnap || farmSnap || wardSnap || (momentsSnap?.stretchFrom && momentsSnap?.stretchTo));
  const hasFights = Boolean(overview && overview.fights.length > 0 && overview.duration);
  const hasItems = Boolean(items && items.list.length > 0);
  const hasPresence = Boolean(
    momentsSnap?.falls
    && (
      (['in_it', 'elsewhere', 'dead', 'not_known'] as const).some((k) => typeof momentsSnap.falls?.[k] === 'number' && (momentsSnap.falls[k] as number) > 0)
      || momentsSnap.fightsNotRead > 0
    ),
  );
  if (!hasSnapshot && !hasFights && !hasItems && !hasPresence) return null;

  const toggleFight = (fight: Fight) => {
    if (selectedFight?.ref === fight.ref) {
      setSelectedFight(null);
    } else {
      trackEvent('moment_played', { matchId, lang, hero });
      setSelectedFight(fight);
    }
  };

  const turnRef = overview?.turning_fight && 'ref' in overview.turning_fight ? overview.turning_fight.ref : null;

  return (
    <section className="ag-wait-facts" aria-labelledby="ag-wait-facts-title">
      <h2 id="ag-wait-facts-title">{t('title')}</h2>
      {hasSnapshot && (
        <ul className="ag-wait-snapshot" aria-label={t('title')}>
          {laneSnap && (
            <li className="ag-wait-pill">
              <span className="ag-wait-pill-label">{t('laneAt10')}</span>
              <b>
                {[
                  laneSnap.lane ? LANE_LABEL[laneSnap.lane][lang] : null,
                  laneSnap.lh10 != null ? `${t('csLabel')} ${laneSnap.lh10}${laneSnap.dn10 != null ? `/${laneSnap.dn10}` : ''}` : null,
                  laneSnap.gold10 != null ? `${laneSnap.gold10.toLocaleString()}${t('goldLabel')}` : null,
                  laneSnap.outcome ? OUTCOME_LABEL[laneSnap.outcome][lang] : null,
                ].filter(Boolean).join(' · ')}
              </b>
            </li>
          )}
          {farmSnap && farmSnap.idleSec != null && (
            <li className="ag-wait-pill">
              <span className="ag-wait-pill-label">{t('idleLabel')}</span>
              <b>
                {`${Math.round(farmSnap.idleSec)}${t('secUnit')}`}
                {farmSnap.idleStretches != null && farmSnap.idleStretches > 0 ? ` · ${t('idleStretches').replace('{n}', String(farmSnap.idleStretches))}` : ''}
              </b>
            </li>
          )}
          {wardSnap && wardSnap.medianSec != null && (
            <li className="ag-wait-pill">
              <span className="ag-wait-pill-label">{wardSnap.isTeam ? t('wardTeam') : t('wardMine')}</span>
              <b>
                {`${Math.round(wardSnap.medianSec)}${t('secUnit')}`}
                {wardSnap.shortLived != null && wardSnap.shortLived > 0 ? ` · ${t('shortLived').replace('{n}', String(wardSnap.shortLived))}` : ''}
              </b>
            </li>
          )}
          {momentsSnap?.stretchFrom && momentsSnap?.stretchTo && (
            <li className="ag-wait-pill ag-wait-stretch">
              <span className="ag-wait-pill-label">{t('stretchLabel')}</span>
              <b>{momentsSnap.stretchFrom}–{momentsSnap.stretchTo}</b>
            </li>
          )}
        </ul>
      )}
      {hasFights && overview?.duration && (
        <div className="ag-wait-fights">
          <FightStrip
            fights={overview.fights}
            duration={overview.duration.t}
            turn={turnRef}
            lang={lang}
            onAsk={onAsk ?? (() => {})}
            onSelectFight={toggleFight}
            fightActionLabel={t('playFight')}
          />
          <p className="ag-wait-note">{t('fightHint')}</p>
          {selectedFight && (
            <div className="ag-wait-fight-replay">
              <p className="ag-wait-fight-head">
                <span className="ag-wait-clock">{selectedFight.clock}</span>
                {onAsk && (
                  <button
                    type="button"
                    className="ag-link"
                    onClick={() => onAsk(selectedFight.clock, [selectedFight.ref])}
                  >
                    {t('askFight')}
                  </button>
                )}
                <button type="button" className="ag-link" onClick={() => setSelectedFight(null)}>
                  {t('closeFight')}
                </button>
              </p>
              <MomentReplay matchId={matchId} hero={hero} lang={lang} t={selectedFight.from} to={selectedFight.to} onAsk={onAsk} />
            </div>
          )}
        </div>
      )}
      {hasPresence && momentsSnap?.falls && (
        <div className="ag-wait-presence">
          <FightPresenceStrip
            falls={momentsSnap.falls}
            fightsRead={momentsSnap.fightsRead}
            fightsNotRead={momentsSnap.fightsNotRead}
            lang={lang}
          />
        </div>
      )}
      {hasItems && items && (
        <div className="ag-wait-build">
          <p className="ag-wait-sub">{t('itemsTitle')}</p>
          <ol className="ag-wait-items" aria-label={t('itemsTitle')}>
            {items.list.map((it) => (
              <li key={`${it.item}:${it.first_held}`}>
                <time className="ag-wait-clock">{it.first_held}</time>
                <span className="ag-chip">{items.names[it.item] ?? it.name}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
};
