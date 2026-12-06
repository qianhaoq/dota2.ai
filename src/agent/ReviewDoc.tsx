import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fetchEvidence, type AgentHero, type ChapterTopic, type DeepReview, type EvidenceItem, type EvidenceQueryContext, type EvidenceRecord, type FindingAction, type ReviewRunMeta, type TempoPhase } from './api';
import { SafeImg } from '../coach/ui';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { EvidenceCard, EvidenceRecordView, stripLeadingClock } from './EvidenceCard';
import { EvidenceGlance, primaryGlanceRef } from './evidence/EvidenceGlance';
import { pretty, T as EV_T } from './evidence/shared';
import { DotaItemIcon } from './DotaAssetIcons';
import { items as ITEM_NAME_MAP } from '../../lib/data/reference/data/names.json';
import { MatchQuickCheckStrip } from './MatchQuickCheckStrip';
import { MomentReplay } from './MomentReplay';
import { PLANS, planByKey } from '../../lib/agent/plans.js';
import { FindingFeedback } from './FindingFeedback';
import { formatUsageSummary } from './usageFormat';
import { ChapterTopicIcon, CoachChatIcon, CrossedSwordsIcon, MapRouteIcon } from './DotaIcons';
import { CheckupCard } from './CheckupCard';
import { trackEvent } from '../services/analytics';
import type { TrackMode, TrackPresetId } from './HeroTrackMap';
import { splitClockSegments } from './reviewShareCard';
import { clockOf } from './posterText';

/**
 * The review as a player-first tactical coaching document:
 * 1. Core mistakes & mechanics-grounded fixes FIRST (#review-fixes)
 * 2. Compact horizontal strip of what you did well (#review-summary)
 * 3. Unified turning-point & fight war-room with gold curve, fight strip & root cause (#review-turn)
 * 4. 4-tab deep tactical workbench: 5v5 Blueprint · 10 Players & Benchmarks · Phase Timeline · Tactical Map (#review-deep)
 * 5. Share bar & consolidated technical specification footer
 */

type Lang = 'en' | 'zh' | 'ru' | 'es';

export type DeepTabId = 'blueprint' | 'scoreboard' | 'chapters' | 'map';

/**
 * The review's own headings and labels: the words a player would use, one job each. Nothing here
 * vouches for the review; what a line rests on is one tap away under "Data" / "Map replay".
 */
const P = {
  good: { en: 'What you did well', zh: '这局打得好的', ru: 'Что получилось хорошо', es: 'Lo que hiciste bien' },
  turnTitle: { en: 'Where the game turned', zh: '这局是在哪里翻的', ru: 'Где игра переломилась', es: 'Dónde cambió la partida' },
  fightsTitle: { en: 'Turning point & fights', zh: '转折点与团战走势', ru: 'Перелом и драки матча', es: 'Punto de inflexión y peleas' },
  // One sentence in three parts, so a large line breaks between them and not inside one.
  turnHead: {
    en: ['The {c} fight: ', 'your team lost {a}, ', 'theirs lost {b}'],
    zh: ['{c} 这波团战，', '你们死了 {a} 个，', '对面死了 {b} 个'],
    ru: ['Драка в {c}: ', 'ваша команда потеряла {a}, ', 'соперник — {b}'],
    es: ['La pelea del {c}: ', 'tu equipo perdió {a}, ', 'el suyo perdió {b}'],
  },
  // The record reads the second lead two minutes after the fight's last second (overview: `to + 120`), not after its first.
  turnGold: { en: 'Going in, your team was {x}. Two minutes after it ended, {y}.', zh: '打之前你们经济{x}，打完两分钟后{y}。', ru: 'Перед ней ваша команда была {x}. Через две минуты после её конца — {y}.', es: 'Al entrar, tu equipo iba {x}. Dos minutos después de terminar, {y}.' },
  ahead: { en: '{n} gold ahead', zh: '领先 {n}', ru: 'впереди на {n} золота', es: '{n} de oro arriba' },
  behind: { en: '{n} gold behind', zh: '落后 {n}', ru: 'позади на {n} золота', es: '{n} de oro abajo' },
  level: { en: 'level on gold', zh: '持平', ru: 'наравне по золоту', es: 'empatado en oro' },
  fixes: { en: 'What to fix', zh: '问题与改法', ru: 'Что исправить', es: 'Qué corregir' },
  doNext: { en: 'How to win it', zh: '怎么改 · 机制与赢法', ru: 'Как сыграть на победу', es: 'Cómo ganarla' },
  actionWhen: { en: 'When', zh: '触发时机', ru: 'Когда', es: 'Cuándo' },
  actionPlaybook: { en: 'Actionable playbook', zh: '实战改法清单', ru: 'План действий', es: 'Plan de acción' },
  tempoTitle: { en: 'Phase-by-phase tempo check', zh: '三阶段节奏对照', ru: 'Темп по стадиям игры', es: 'Control de ritmo por fases' },
  tempoShould: { en: 'Optimal', zh: '应有节奏', ru: 'План', es: 'Óptimo' },
  tempoActual: { en: 'Actual', zh: '本局实际', ru: 'Факт', es: 'Real' },
  tempoPhase: {
    early: { en: 'Early · 0–10m', zh: '前期 · 0–10m', ru: 'Ранняя · 0–10м', es: 'Inicio · 0–10m' },
    mid: { en: 'Mid · 10–25m', zh: '中期 · 10–25m', ru: 'Мидгейм · 10–25м', es: 'Medio · 10–25m' },
    late: { en: 'Late · 25m+', zh: '后期 · 25m+', ru: 'Лейт · 25м+', es: 'Tardío · 25m+' },
  } as Record<TempoPhase, Record<Lang, string>>,
  deepTitle: { en: 'Deep tactical workbench', zh: '深度战术工作台', ru: 'Тактический разбор', es: 'Panel táctico avanzado' },
  deepTablist: { en: 'Deep dive tabs', zh: '深度面板切换', ru: 'Вкладки разбора', es: 'Pestañas de análisis avanzado' },
  tabBlueprint: { en: '5v5 Blueprint', zh: '5v5 阵容与团战蓝图', ru: 'План 5 на 5', es: 'Plan 5v5' },
  tabScoreboard: { en: '10 Players & Benchmarks', zh: '10 人装备与数据', ru: '10 игроков', es: '10 jugadores y referencias' },
  tabBenchmarks: { en: 'Benchmarks', zh: '同分段基准', ru: 'Сравнение', es: 'Referencias' },
  tabChapters: { en: 'Phase Timeline', zh: '整局时间轴', ru: 'Ход игры', es: 'Cronología por fases' },
  tabMap: { en: 'Tactical Map', zh: '全局轨迹图', ru: 'Карта', es: 'Mapa táctico' },
  planToggleBoth: { en: 'Check against your game plan & tempo records', zh: '按你的思路核对 · 查看节奏记录', ru: 'Проверить свой план и записи темпа', es: 'Contrastarlo con tu plan y registros de ritmo' },
  planToggleEvidence: { en: 'Tempo & turning window records', zh: '查看经济节奏与关键窗口记录', ru: 'Записи темпа и ключевых окон', es: 'Registros de ritmo y ventana clave' },
  planToggleAsk: { en: 'Check against your game plan', zh: '按你的本局思路核对与重写', ru: 'Сверить игру со своим планом', es: 'Contrastarlo con tu plan de partida' },
  specFooter: { en: 'Review specifications and boundaries', zh: '复盘说明与录像边界', ru: 'Параметры и ограничения разбора', es: 'Especificaciones y límites del análisis' },
  fightsLegend: { en: 'Above: won fights · below: lost · line: gold lead', zh: '上方少死 · 下方多死 · 折线为经济差', ru: 'Выше — удачные драки · ниже — потери · линия золота', es: 'Arriba: peleas ganadas · abajo: perdidas · línea: ventaja de oro' },
  stageData: { en: 'Data', zh: '数据明细', ru: 'Данные', es: 'Datos' },
  stageReplay: { en: 'Map replay', zh: '地图回放', ru: 'Повтор на карте', es: 'Repetición en mapa' },
  stageViewGroup: { en: 'Stage view', zh: '切换明细与地图回放', ru: 'Режим просмотра', es: 'Vista del escenario' },
  stageAsk: { en: 'Ask coach about this moment', zh: '就这一刻问教练', ru: 'Спросить об этом моменте', es: 'Preguntar al entrenador sobre este momento' },
  stageFullMap: { en: 'Open in full map', zh: '在全局轨迹图查看', ru: 'На общей карте', es: 'Abrir en mapa completo' },
  stageClose: { en: 'Close', zh: '收起', ru: 'Скрыть', es: 'Cerrar' },
} as const;

type PosterFindingStage = {
  index: number;
  mode: 'data' | 'replay';
  item: EvidenceItem;
  moment: number | null;
};

const PosterFindingCard: React.FC<{
  matchId: string;
  hero: string;
  lang: Lang;
  finding: DeepReview['findings'][number];
  figureNode: React.ReactNode;
  feedbackNode: React.ReactNode;
  renderText: (text: string) => React.ReactNode;
  onAsk: (label: string, refs: string[]) => void;
  onJumpTime?: (sec: number) => void;
  isDegraded: boolean;
  evidenceContext?: EvidenceQueryContext;
}> = ({ matchId, hero, lang, finding, figureNode, feedbackNode, renderText, onAsk, onJumpTime, isDegraded, evidenceContext }) => {
  const safeEv = Array.isArray(finding.evidence)
    ? finding.evidence.filter((e): e is EvidenceItem => Boolean(e && typeof e === 'object'))
    : [];
  const glanceRef = primaryGlanceRef(safeEv);
  const [glance, setGlance] = useState<EvidenceRecord | null>(null);
  const [stage, setStage] = useState<PosterFindingStage | null>(null);
  const [stageRecords, setStageRecords] = useState<(EvidenceRecord | null)[] | null>(null);

  useEffect(() => {
    setStage(null);
    setStageRecords(null);
  }, [matchId, hero, lang, finding.title]);

  const ctxKey = evidenceContext
    ? `${evidenceContext.plan ?? ''}|${evidenceContext.focusFight ?? ''}|${evidenceContext.model ?? ''}|${evidenceContext.version ?? ''}|${evidenceContext.snapshot ?? ''}|${evidenceContext.localSnapshot ? '1' : '0'}`
    : '';
  useEffect(() => {
    setGlance(null);
    if (!glanceRef) return;
    let alive = true;
    (evidenceContext
      ? fetchEvidence(matchId, hero, lang, glanceRef, evidenceContext)
      : fetchEvidence(matchId, hero, lang, glanceRef))
      .then((rec) => { if (alive) setGlance(rec); })
      .catch(() => { if (alive) setGlance(null); });
    return () => { alive = false; };
  }, [matchId, hero, lang, glanceRef, ctxKey]);

  const stageRefsKey = stage?.mode === 'data' ? stage.item.refs.join('\u0000') : '';
  useEffect(() => {
    if (!stage || stage.mode !== 'data') {
      setStageRecords(null);
      return;
    }
    let alive = true;
    setStageRecords(null);
    Promise.all(stage.item.refs.map((ref) => (
      evidenceContext
        ? fetchEvidence(matchId, hero, lang, ref, evidenceContext)
        : fetchEvidence(matchId, hero, lang, ref)
    ).catch(() => null)))
      .then((rs) => { if (alive) setStageRecords(rs); });
    return () => { alive = false; };
  }, [stage?.mode, stageRefsKey, matchId, hero, lang, ctxKey]);

  const handleToggleStage = (index: number, mode: 'data' | 'replay', item: EvidenceItem, moment: number | null) => {
    setStage((prev) => (prev && prev.index === index && prev.mode === mode ? null : { index, mode, item, moment }));
  };

  const switchStageMode = (nextMode: 'data' | 'replay') => {
    if (!stage || stage.mode === nextMode) return;
    if (nextMode === 'replay') trackEvent('moment_played', { matchId, lang, hero });
    setStage((prev) => (prev ? { ...prev, mode: nextMode } : prev));
  };

  const stageHasData = Boolean(stage && Array.isArray(stage.item.refs) && stage.item.refs.length > 0);
  const stageHasReplay = Boolean(stage && !isDegraded && stage.moment != null);
  const stageTitle = stage
    ? `${stage.item.clock ? `${stage.item.clock} · ` : ''}${P[stage.mode === 'data' ? 'stageData' : 'stageReplay'][lang]}`
    : '';
  const stageCaption = stage ? stripLeadingClock(stage.item.fact, stage.item.clock) : '';
  const safeActions: FindingAction[] = Array.isArray(finding.actions)
    ? finding.actions.filter((a): a is FindingAction => Boolean(a && typeof a === 'object' && typeof a.when === 'string' && a.when.trim() && typeof a.do === 'string' && a.do.trim()))
    : [];
  const itemLabel = (k: string) => {
    const clean = k.replace(/^item_/, '');
    const fromGlance = glance?.names?.[k] ?? glance?.names?.[clean] ?? glance?.names?.[`item_${clean}`];
    if (fromGlance) return fromGlance;
    const dict = (ITEM_NAME_MAP as Record<string, { en?: string; zh?: string }>)[clean];
    if (dict) return (lang === 'zh' ? dict.zh ?? dict.en : dict.en) ?? pretty(clean);
    return pretty(clean);
  };

  return (
    <article className={`pz-card is-fix pz-fix-deck${safeEv.length > 0 ? ' has-ev' : ''}${stage ? ' has-stage' : ''}${safeActions.length > 0 ? ' has-playbook' : ''}`}>
      <div className="pz-fix-lead">
        {figureNode}
        <h3>{renderText(finding.title)}</h3>
        <p className="pz-claim">{renderText(finding.claim)}</p>
        {safeActions.length > 0 ? (
          <div className="pz-playbook" aria-label={P.actionPlaybook[lang]}>
            <span className="pz-playbook-label">{P.actionPlaybook[lang]}</span>
            <ol className="pz-action-list">
              {safeActions.map((act, ai) => {
                const items = Array.isArray(act.items) ? act.items.filter((k) => typeof k === 'string' && k.trim()) : [];
                return (
                  <li key={ai} className="pz-action">
                    <div className="pz-action-cue">
                      <em>{P.actionWhen[lang]}</em>
                      <span>{renderText(act.when)}</span>
                    </div>
                    <p className="pz-action-do">{renderText(act.do)}</p>
                    {items.length > 0 && (
                      <div className="pz-action-items">
                        {items.map((itemKey) => (
                          <span key={itemKey} className="pz-action-item">
                            <DotaItemIcon itemKey={itemKey} size="sm" />
                            <span>{itemLabel(itemKey)}</span>
                          </span>
                        ))}
                      </div>
                    )}
                    {act.why && <p className="pz-action-why">{renderText(act.why)}</p>}
                  </li>
                );
              })}
            </ol>
          </div>
        ) : (
          finding.fix && <p className="pz-do"><span>{P.doNext[lang]}</span>{renderText(finding.fix)}</p>
        )}
        {feedbackNode}
      </div>
      {safeEv.length > 0 && (
        <div className="pz-fix-ev">
          <ul className="ag-evidence pz-ev-list">
            {safeEv.map((item, j) => (
              <EvidenceCard
                key={j}
                matchId={matchId}
                hero={hero}
                lang={lang}
                item={item}
                onAsk={onAsk}
                onJumpTime={onJumpTime}
                disableMomentReplay={isDegraded}
                stagedMode={stage && stage.index === j ? stage.mode : null}
                onToggleStage={(mode, evItem, moment) => handleToggleStage(j, mode, evItem, moment)}
              />
            ))}
          </ul>
        </div>
      )}
      {glance && <EvidenceGlance data={glance} lang={lang} />}
      {stage && (
        <div className="pz-deck-stage" role="region" aria-label={stageTitle}>
          <div className="pz-deck-stage-head">
            <div className="pz-deck-stage-bar">
              <div className="pz-deck-stage-left">
                {stageHasData && stageHasReplay ? (
                  <div className="pz-stage-seg" role="group" aria-label={P.stageViewGroup[lang]}>
                    <button
                      type="button"
                      className={`pz-stage-seg-btn${stage.mode === 'data' ? ' is-on' : ''}`}
                      aria-pressed={stage.mode === 'data'}
                      onClick={() => switchStageMode('data')}
                    >
                      {P.stageData[lang]}
                    </button>
                    <button
                      type="button"
                      className={`pz-stage-seg-btn${stage.mode === 'replay' ? ' is-on' : ''}`}
                      aria-pressed={stage.mode === 'replay'}
                      onClick={() => switchStageMode('replay')}
                    >
                      {P.stageReplay[lang]}
                    </button>
                  </div>
                ) : (
                  <span className="pz-deck-stage-label">
                    {P[stage.mode === 'data' ? 'stageData' : 'stageReplay'][lang]}
                  </span>
                )}
                {stage.item.clock && <span className="pz-deck-stage-clock">{stage.item.clock}</span>}
              </div>
              <div className="pz-deck-stage-actions">
                <button
                  type="button"
                  className="pz-stage-ask"
                  onClick={() => onAsk(stage.item.clock ?? stage.item.refs[0], stage.item.refs)}
                >
                  <CoachChatIcon size={14} />
                  <span>{P.stageAsk[lang]}</span>
                </button>
                {stage.mode === 'replay' && stage.moment != null && onJumpTime && (
                  <button
                    type="button"
                    className="pz-stage-map-link"
                    onClick={() => onJumpTime(stage.moment!)}
                  >
                    <MapRouteIcon size={13} />
                    <span>{P.stageFullMap[lang]}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="pz-deck-stage-close"
                  aria-label={P.stageClose[lang]}
                  onClick={() => setStage(null)}
                >
                  <span aria-hidden="true">×</span>
                  <span>{P.stageClose[lang]}</span>
                </button>
              </div>
            </div>
            {stageCaption && <p className="pz-deck-stage-fact">{stageCaption}</p>}
          </div>
          {stage.mode === 'replay' && stage.moment != null && (
            <div className="pz-deck-stage-body">
              <MomentReplay matchId={matchId} hero={hero} lang={lang} t={stage.moment} />
            </div>
          )}
          {stage.mode === 'data' && (
            <div className="pz-deck-stage-body">
              {!stageRecords && <p className="ag-none">{EV_T.loading[lang]}</p>}
              {stageRecords?.map((rec, idx) => (
                rec
                  ? <EvidenceRecordView key={stage.item.refs[idx]} data={rec} lang={lang} />
                  : <p key={stage.item.refs[idx]} className="ag-none">{EV_T.failed[lang]}</p>
              ))}
            </div>
          )}
        </div>
      )}
    </article>
  );
};

/** Canonical chronological progression for walkthrough chapters (ties preserve original order). */
const CHAPTER_ORDER: Record<ChapterTopic, number> = {
  draft: 0,
  game_plan: 1,
  laning: 2,
  midgame: 3,
  vision_and_macro: 4,
  skills_and_items: 5,
  other: 6,
};

const T = {
  chaptersTitle: { en: 'Match walkthrough', zh: '逐层复盘', ru: 'Разбор по этапам', es: 'Recorrido de la partida' },
  chapterNavLabel: { en: 'Review outline', zh: '复盘目录', ru: 'Содержание разбора', es: 'Índice del análisis' },
  chapterTopic: {
    draft: { en: 'Draft & matchups', zh: '阵容选择与克制', ru: 'Драфт и матчапы', es: 'Draft y enfrentamientos' },
    game_plan: { en: 'Recommended game plan', zh: '本局推荐运营思路', ru: 'Рекомендуемый план', es: 'Plan de juego recomendado' },
    laning: { en: 'Lanes & laning', zh: '实际分路与对线', ru: 'Линии и лайнинг', es: 'Líneas y fase de líneas' },
    midgame: { en: 'Midgame fights & farm', zh: '中期打架与打钱', ru: 'Мидгейм: драки и фарм', es: 'Juego medio: peleas y farmeo' },
    vision_and_macro: { en: 'Wards & macro', zh: '视野布置与运营', ru: 'Варды и макро', es: 'Wards y macro' },
    skills_and_items: { en: 'Skills & items', zh: '技能与出装', ru: 'Навыки и предметы', es: 'Habilidades y objetos' },
    other: { en: 'Key details', zh: '其他细节', ru: 'Ключевые детали', es: 'Detalles clave' },
  } as Record<ChapterTopic, Record<Lang, string>>,
  patchExact: { en: 'Prices, item effects and cooldowns in this review are those of patch {p}', zh: '本复盘中的价格、装备效果和技能冷却按 {p}', ru: 'Цены, эффекты предметов и перезарядки в разборе соответствуют патчу {p}', es: 'Los precios, efectos de objetos y tiempos de recarga de este análisis corresponden al parche {p}' },
  patchFrom: {
    match_data: { en: 'from the match record', zh: '依据比赛记录', ru: 'по данным матча', es: 'según el registro de la partida' },
    start_time: { en: 'from when the game was played', zh: '依据比赛开始时间', ru: 'по времени начала матча', es: 'según la hora en que se jugó' },
    match_id: { en: 'from the match id', zh: '依据比赛 ID', ru: 'по ID матча', es: 'según el ID de partida' },
  } as Record<string, Record<Lang, string>>,
  patchPlain: { en: '{p}', zh: '{p} 版本', ru: '{p}', es: '{p}' },
  patchHotfix: { en: '{p} after its hotfix of {d}', zh: '{p} 版本 {d} 热修复后的数值', ru: '{p} после хотфикса от {d}', es: '{p} tras el hotfix del {d}' },
  patchHotfixUnsure: {
    en: 'Prices, item effects and cooldowns in this review are those of patch {p}; a hotfix of that patch came out around when this game was played, so some numbers may be from just before or after it.',
    zh: '本复盘中的价格、装备效果和技能冷却按 {p} 版本；这局前后该版本正好有一次热修复，个别数值可能是热修复前或后的。',
    ru: 'Цены, эффекты предметов и перезарядки указаны для патча {p}; примерно в это время вышел хотфикс, поэтому отдельные значения могли слегка отличаться.',
    es: 'Los precios, efectos de objetos y tiempos de recarga de este análisis corresponden al parche {p}; salió un hotfix alrededor de cuando se jugó esta partida, así que algunos valores podrían ser de justo antes o después.',
  },
  patchUnknown: {
    en: 'The patch of this game could not be told: prices, item effects and cooldowns are those of the current patch {p} and may differ from what they were then.',
    zh: '这局的版本无法确定：价格、装备效果和技能冷却按当前 {p} 版本，可能与当时不同。',
    ru: 'Патч этого матча определить не удалось: цены, эффекты и перезарядки приведены для текущего патча {p} и могут отличаться.',
    es: 'No se pudo determinar el parche de esta partida: los precios, efectos de objetos y tiempos de recarga corresponden al parche actual {p} y pueden diferir de los de entonces.',
  },
  fights: { en: 'Fights: bars above the line are fights your team lost fewer heroes in; the line is your team\'s gold lead.', zh: '团战：横线上方是我方少死人的团，下方是多死人的团；折线是我方经济领先。', ru: 'Драки: столбцы выше линии — драки, где ваша команда потеряла меньше героев; кривая — перевес по золоту.', es: 'Peleas: las barras sobre la línea son peleas donde tu equipo perdió menos héroes; la curva muestra la ventaja de oro de tu equipo.' },
  turn: { en: 'the turn', zh: '转折', ru: 'перелом', es: 'el giro' },
  fightSelect: { en: 'Select fight', zh: '查看团战', ru: 'Выбрать драку', es: 'Seleccionar pelea' },
  fightReplay: { en: 'Replay this fight', zh: '回放这波团', ru: 'Повтор этой драки', es: 'Repetir esta pelea' },
  fightReplayHide: { en: 'Close replay', zh: '收起回放', ru: 'Скрыть повтор', es: 'Ocultar repetición' },
  fightJumpMap: { en: 'View on map', zh: '战术地图查看', ru: 'На карте', es: 'Ver en el mapa' },
  fightAskCoach: { en: 'Ask coach how to play it', zh: '问教练这波怎么打', ru: 'Спросить, как сыграть', es: 'Preguntar cómo jugarla' },
  fightDeaths: { en: 'Deaths', zh: '阵亡', ru: 'Смерти', es: 'Muertes' },
  fightGold: { en: 'Gold', zh: '经济', ru: 'Золото', es: 'Oro' },
  fightHeadcount: { en: 'In fight', zh: '参战', ru: 'В драке', es: 'En pelea' },
  fightFirstStrike: { en: 'First strike', zh: '先手', ru: 'Первый контакт', es: 'Iniciación' },
  fightAttacks: { en: 'attacks', zh: '普攻', ru: 'атаки', es: 'ataques' },
  presenceTitle: { en: 'Where you were when your team lost ground in fights', zh: '己方掉势团战里，你当时在哪', ru: 'Где вы были в проигранных драках', es: 'Dónde estabas cuando tu equipo cedió terreno en peleas' },
  presenceNote: {
    en: 'Share of your team’s fight win-chance drops by your state — where you stood, not whose fault a fight was.',
    zh: '按己方掉势团战统计你当时的状态占比——只陈述在不在场，不等同于谁的责任。',
    ru: 'Доля потерь шанса на победу в драках по вашему состоянию — факт позиции, а не оценка вины.',
    es: 'Proporción de caídas de probabilidad de victoria en peleas según tu estado — dónde estabas, no de quién fue la culpa.',
  },
  presenceCoverage: {
    en: 'Covers the {r} of {total} fights with readable gold-lead minutes ({u} fight(s) lacked gold-lead minutes and are not in these shares).',
    zh: '仅覆盖可算出胜率变化的 {r}/{total} 波团战（另有 {u} 波团缺少对应分钟经济差，未计入占比）。',
    ru: 'Учтены {r} из {total} драк с данными по перевесу золота (ещё {u} без данных за минуту не входят в доли).',
    es: 'Cubre {r} de {total} peleas con minutos de ventaja de oro legibles ({u} pelea(s) no tenían datos de ventaja de oro por minuto y quedan fuera de estos porcentajes).',
  },
  presenceUnknown: {
    en: 'Not known — {u} fight(s) could not be read for win-chance change (missing gold-lead minutes).',
    zh: '不确定——有 {u} 波团战缺少对应分钟经济差，读不出胜率变化。',
    ru: 'Неизвестно — для {u} драк нельзя прочитать изменение шанса (нет данных по золоту за минуту).',
    es: 'Desconocido — no se pudo leer el cambio de probabilidad de victoria en {u} pelea(s) (faltan minutos de ventaja de oro).',
  },
  presencePart: {
    in_it: { en: 'In the fight', zh: '在团里', ru: 'В драке', es: 'En la pelea' },
    elsewhere: { en: 'Elsewhere', zh: '在别处', ru: 'В другом месте', es: 'En otro lado' },
    dead: { en: 'Already dead', zh: '已阵亡', ru: 'В таверне', es: 'Ya muerto' },
    not_known: { en: 'Not sampled', zh: '缺少采样', ru: 'Нет данных', es: 'Sin datos' },
  } as Record<'in_it' | 'elsewhere' | 'dead' | 'not_known', Record<Lang, string>>,
  blind: { en: 'What the replay could not show', zh: '录像看不到的', ru: 'Чего нет в реплее', es: 'Lo que la repetición no pudo mostrar' },
  askFight: { en: 'the fight at', zh: '这波团战', ru: 'драка на', es: 'la pelea del' },
  plan: { en: 'Whole-game attribution & plan check', zh: '整局归因与思路核对', ru: 'Общая оценка и проверка плана', es: 'Atribución general y revisión del plan' },
  planYours: { en: 'Against your plan', zh: '对照你的思路', ru: 'По вашему плану', es: 'Frente a tu plan' },
  planReason: {
    your_play: { en: 'Mostly your own play', zh: '主要在你自己的打法', ru: 'В основном ваша игра', es: 'Principalmente tu propio juego' },
    team_play: { en: 'Mostly the team, not you', zh: '主要在队伍，不在你', ru: 'В основном команда, не вы', es: 'Principalmente el equipo, no tú' },
    enemy_play: { en: 'Mostly what the enemy did', zh: '主要是对面做对了', ru: 'В основном действия врага', es: 'Principalmente mérito del enemigo' },
    line_ups: { en: 'Mostly the line-ups', zh: '主要在阵容', ru: 'В основном драфты', es: 'Principalmente los drafts' },
    unclear: { en: 'The data does not settle it', zh: '数据定不了', ru: 'По данным однозначно не сказать', es: 'Los datos no lo deciden' },
  } as Record<string, Record<Lang, string>>,
  replan: { en: 'You can also have the whole review rewritten against “{p}”{t}.', zh: '也可以按「{p}」重写整份复盘{t}。', ru: 'Можно также переписать весь разбор под план «{p}»{t}.', es: 'También puedes reescribir todo el análisis según «{p}»{t}.' },
  replanTime: { en: ' (about two to three minutes)', zh: '（约 2–3 分钟）', ru: ' (около 2–3 минут)', es: ' (unos dos o tres minutos)' },
  replanGo: { en: 'Rewrite it', zh: '重写', ru: 'Переписать', es: 'Reescribirlo' },
  intentBusy: { en: 'The coach is still answering your last question. Pick again when it is done.', zh: '教练还在回答上一个问题，等它答完再选。', ru: 'Тренер ещё отвечает на прошлый вопрос. Повторите чуть позже.', es: 'El entrenador aún está respondiendo a tu pregunta anterior. Elige de nuevo cuando termine.' },
  intentAsk: { en: 'What were you going for this game? Tell the coach: it checks your plan against the replay.', zh: '这局你本来想怎么打？告诉教练，它会对照录像回答。', ru: 'Какой план был на эту игру? Скажите тренеру — он сверит его с реплеем.', es: '¿Cuál era tu plan para esta partida? Cuéntaselo al entrenador: lo contrastará con la repetición.' },
  usageLabel: { en: 'Review token usage', zh: '本次复盘用量', ru: 'Расход токенов на разбор', es: 'Uso de tokens del análisis' },
  usageStages: { en: 'Stage breakdown', zh: '分阶段明细', ru: 'По этапам', es: 'Desglose por etapa' },
  degradedBadge: {
    en: 'OpenDota Parsed Data Only · Replay Expired',
    zh: '仅基于 OpenDota 解析数据 · 录像已过期',
    ru: 'Только данные OpenDota · Реплей истёк',
    es: 'Solo datos analizados de OpenDota · Repetición caducada',
  },
  degradedTitle: {
    en: 'Valve .dem replay expired — OpenDota parsed match analysis only',
    zh: 'Valve 官方 .dem 录像已过期——本复盘仅基于 OpenDota 解析数据',
    ru: 'Реплей Valve (.dem) истёк — разбор только по данным OpenDota',
    es: 'Repetición .dem de Valve caducada — análisis solo con datos de OpenDota',
  },
  degradedBody: {
    en: 'Because Valve removes replays after ~14 days, this review uses OpenDota\'s parsed match data only — no 1 Hz hero positioning, movement paths, spell cooldowns, control chains, or 2D moment replay. Import a local .dem file via DSH or the CLI to upgrade to a full replay review.',
    zh: '由于 Valve 官方录像在约 14 天后失效，本复盘仅基于 OpenDota 解析后的对局数据——不含 1 Hz 英雄站位、走位路线、技能冷却、控制链或 2D 团战回放。通过 DSH 或 CLI 导入本地 .dem 文件可升级为完整录像复盘。',
    ru: 'Поскольку Valve удаляет реплеи примерно через 14 дней, этот разбор основан только на разобранных данных OpenDota — без посекундных позиций, маршрутов, перезарядок, цепочек контроля и 2D-повтора. Импорт локального .dem через DSH или CLI позволит получить полный разбор.',
    es: 'Como Valve elimina las repeticiones tras ~14 días, este análisis usa solo los datos procesados de OpenDota — sin posiciones de héroes a 1 Hz, rutas de movimiento, tiempos de recarga, cadenas de control ni repetición 2D. Importa un archivo .dem local mediante DSH o el CLI para obtener un análisis completo.',
  },
  askChapter: { en: 'Ask coach', zh: '围绕此阶段追问', ru: 'Спросить тренера', es: 'Preguntar al entrenador' },
  mapLaning: { en: '0–10m map', zh: '看 0–10 分轨迹', ru: 'Карта 0–10 м', es: 'Mapa 0–10m' },
  mapMidgame: { en: '10–20m map', zh: '看中期轨迹', ru: 'Карта мидгейма', es: 'Mapa 10–20m' },
  mapMacro: { en: 'Activity heatmap', zh: '看全图热区', ru: 'Тепловая карта', es: 'Mapa de calor' },
  jumpClockTitle: { en: 'Jump to {clock} on tactical map', zh: '在战术地图上查看 {clock} 附近轨迹', ru: 'Показать {clock} на тактической карте', es: 'Ver {clock} en el mapa táctico' },
  proRefSummary: { en: 'Pro & bracket builds on this hero', zh: '看职业与同分段同英雄怎么出装', ru: 'Сборки про-игроков и вашего рейтинга', es: 'Builds profesionales y de tu medalla con este héroe' },
  proRefLoading: { en: 'Loading pro & bracket item builds…', zh: '正在加载职业与分段出装参照…', ru: 'Загрузка ориентиров сборок…', es: 'Cargando referencias de builds profesionales y de tu medalla…' },
  proRefEmpty: { en: 'No pro or bracket item build reference is available for this hero.', zh: '该英雄暂无职业或分段出装参照。', ru: 'Нет данных по сборкам для этого героя.', es: 'No hay referencias de builds profesionales ni de medalla para este héroe.' },
  blueprintEyebrow: { en: 'Post-draft tactical overview', zh: '全篇战术总纲', ru: 'Тактический план после драфта', es: 'Resumen táctico tras el draft' },
  blueprintTitle: { en: 'Draft matchup & 5v5 win blueprint', zh: '选人博弈与 5v5 赢法分工', ru: 'Разбор драфта и план победы 5v5', es: 'Enfrentamiento de draft y plan de victoria 5v5' },
  blueprintStrengths: { en: 'Our strengths', zh: '我方优势', ru: 'Наши плюсы', es: 'Nuestras fortalezas' },
  blueprintWeaknesses: { en: 'Our weaknesses', zh: '我方短板', ru: 'Наши слабые места', es: 'Nuestras debilidades' },
  blueprintWinCond: { en: 'Win condition', zh: '本局赢法', ru: 'Условие победы', es: 'Condición de victoria' },
  blueprintOurRoles: { en: 'Our 5 hero jobs', zh: '我方 5 人职责', ru: 'Задачи наших 5 героев', es: 'Rol de nuestros 5 héroes' },
  blueprintEnemyRoles: { en: 'Enemy 5 threats & counters', zh: '敌方 5 人威胁与针对', ru: 'Угрозы и контригра против 5 врагов', es: '5 amenazas enemigas y cómo responder' },
  blueprintTeamfight: { en: '5v5 teamfight execution order', zh: '5v5 团战打法顺序', ru: 'Порядок действий в драке 5v5', es: 'Orden de ejecución en peleas 5v5' },
  blueprintYou: { en: 'Your job', zh: '你的职责', ru: 'Ваша роль', es: 'Tu rol' },
  blueprintAsk: { en: 'Ask about draft & 5v5 plan', zh: '围绕阵容与团战追问', ru: 'Спросить про драфт и план 5v5', es: 'Preguntar sobre el draft y el plan 5v5' },
} as const;

/** What a player may have been going for (lib/agent/plans.js). */
export const PLAN_INTENTS: readonly { key: string; label: Record<Lang, string>; said: Record<Lang, string> }[] = PLANS;
/** The question a chosen plan sends to the coach: the three things a plan is checked on. */
export const planQuestion = (key: string, lang: Lang): string | null => {
  const said = PLAN_INTENTS.find((p) => p.key === key)?.said[lang];
  if (!said) return null;
  if (lang === 'zh') {
    return `我这局的思路是「${said}」。我的打法和这个思路一致吗？面对对面的阵容，这个思路站得住吗？没打成的话，是我没做好、思路不对，还是被对面针对了？`;
  }
  if (lang === 'ru') {
    return `Мой план на эту игру был: ${said}. Соответствовала ли моя игра этому плану? Подходил ли он против их драфта? И где он сломался — из-за моей игры, плана или действий соперника?`;
  }
  if (lang === 'es') {
    return `Mi plan en esta partida era ${said}. ¿Mi juego encajó con ese plan? ¿Tenía sentido contra su composición? Y donde falló, ¿fue por mi ejecución, por el plan o por lo que hizo el enemigo?`;
  }
  return `My plan this game was to ${said}. Did my play fit it? Was it sound against their line-up? And where it failed, was that my play, the plan, or what the enemy did?`;
};

export interface Fight { ref: string; from: number; to: number; clock: string; my_team_deaths: number; enemy_deaths: number; my_team_gold_lead_before?: number | null; my_team_gold_lead_2min_after?: number | null }

export const FightStrip: React.FC<{ fights: Fight[]; duration: number; turn: string | null; lang: Lang; onAsk: (label: string, refs: string[]) => void; onSelectFight?: (fight: Fight) => void; fightActionLabel?: string; selectedRef?: string | null; compact?: boolean }> = ({ fights, duration, turn, lang, onAsk, onSelectFight, fightActionLabel, selectedRef = null, compact = false }) => {
  const uid = useId();
  const W = 720; const H = 132; const mid = H / 2; const pad = 10;
  const x = (t: number) => pad + (Math.max(0, t) / Math.max(1, duration)) * (W - pad * 2);
  const gold = fights.filter((f) => f.my_team_gold_lead_before != null);
  const maxGold = Math.max(2000, ...gold.map((f) => Math.abs(f.my_team_gold_lead_before!)));
  const y = (v: number) => mid - (v / maxGold) * (mid - pad - 4);
  const labelPrefix = fightActionLabel ?? T.askFight[lang];
  const activate = (f: Fight) => { if (onSelectFight) onSelectFight(f); else onAsk(`${T.askFight[lang]} ${f.clock}`, [f.ref]); };
  const goldPoints = gold.map((f) => `${x(f.from).toFixed(1)},${y(f.my_team_gold_lead_before!).toFixed(1)}`).join(' ');
  const goldArea = gold.length > 1
    ? `${x(gold[0].from).toFixed(1)},${mid} ${goldPoints} ${x(gold[gold.length - 1].from).toFixed(1)},${mid}`
    : '';
  return (
    <figure className="ag-strip">
      <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={T.fights[lang]}>
        <defs>
          <linearGradient id={`${uid}-gline`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#dfae56" stopOpacity="0.22" />
            <stop offset="50%" stopColor="#dfae56" stopOpacity="0.02" />
            <stop offset="100%" stopColor="#e85a4f" stopOpacity="0.18" />
          </linearGradient>
        </defs>
        <line x1={pad} y1={mid} x2={W - pad} y2={mid} className="ag-strip-axis" />
        {goldArea && <polygon points={goldArea} fill={`url(#${uid}-gline)`} />}
        {gold.length > 1 && <polyline className="ag-strip-gold" points={goldPoints} />}
        {(() => {
          const xs = fights.map((f) => x(f.from));
          const sortedXs = [...xs].sort((a, b) => a - b);
          return fights.map((f, idx) => {
            const diff = f.enemy_deaths - f.my_team_deaths;
            const h = Math.max(6, Math.min(mid - 14, Math.abs(diff) * 9.5));
            const cx = xs[idx];
            // Bound enlarged hit targets by neighboring midpoints so a later fight's hit rect
            // never covers an earlier fight's visible bar when fights are closely spaced.
            let prevX = -Infinity;
            let nextX = Infinity;
            for (const ox of sortedXs) {
              if (ox < cx - 0.01) prevX = ox;
              else if (ox > cx + 0.01) { nextX = ox; break; }
            }
            const hitLeft = Math.max(0, Math.max(cx - 16, Number.isFinite(prevX) ? (prevX + cx) / 2 : cx - 16));
            const hitRight = Math.min(W, Math.min(cx + 16, Number.isFinite(nextX) ? (cx + nextX) / 2 : cx + 16));
            const hitW = Math.max(1, hitRight - hitLeft);
            return (
              <g key={f.ref} className={`ag-strip-fight ${diff > 0 ? 'is-won' : diff < 0 ? 'is-lost' : 'is-even'} ${turn === f.ref ? 'is-turn' : ''}${selectedRef === f.ref ? ' is-selected' : ''}`}
                role="button" tabIndex={0} aria-label={`${labelPrefix} ${f.clock}, ${f.my_team_deaths}:${f.enemy_deaths}`} onClick={() => activate(f)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(f); } }}>
                <rect className="ag-strip-hit" x={hitLeft} y={0} width={hitW} height={H} />
                <rect className="ag-strip-bar" x={cx - 6} y={diff >= 0 ? mid - h : mid} width="12" height={h} rx="2.5"><title>{`${f.clock} · ${f.my_team_deaths}:${f.enemy_deaths}`}</title></rect>
                {turn === f.ref && <text x={cx} y={H - 4} textAnchor="middle">▲ {f.clock.split('–')[0]} {T.turn[lang]}</text>}
              </g>
            );
          });
        })()}
      </svg>
      <figcaption>{compact ? P.fightsLegend[lang] : T.fights[lang]}</figcaption>
    </figure>
  );
};

export interface FallsByMyPart {
  in_it: number | null;
  elsewhere: number | null;
  dead: number | null;
  not_known: number | null;
}

const PRESENCE_KEYS = ['in_it', 'elsewhere', 'dead', 'not_known'] as const;

export const FightPresenceStrip: React.FC<{ falls: FallsByMyPart; fightsRead: number; fightsNotRead: number; lang: Lang; compact?: boolean }> = ({ falls, fightsRead, fightsNotRead, lang, compact = false }) => {
  const parts = PRESENCE_KEYS
    .map((key) => ({ key, share: falls[key] }))
    .filter((p): p is { key: typeof PRESENCE_KEYS[number]; share: number } => typeof p.share === 'number' && p.share > 0);
  if (parts.length === 0 && fightsNotRead <= 0) return null;
  const total = fightsRead + fightsNotRead;
  return (
    <figure className="ag-presence" aria-label={T.presenceTitle[lang]}>
      <p className="ag-presence-head">{T.presenceTitle[lang]}</p>
      {parts.length > 0 ? (
        <>
          <div className="ag-presence-bar" role="img" aria-label={parts.map((p) => `${T.presencePart[p.key][lang]} ${Math.round(p.share * 100)}%`).join(', ')}>
            {parts.map((p) => (
              <span key={p.key} className={`ag-presence-seg is-${p.key}`} style={{ flexGrow: p.share, flexBasis: `${Math.round(p.share * 100)}%` }} />
            ))}
          </div>
          <ul className="ag-presence-legend">
            {parts.map((p) => (
              <li key={p.key} className={`is-${p.key}`}>
                <i aria-hidden="true" />
                <span>{T.presencePart[p.key][lang]}</span>
                <b>{Math.round(p.share * 100)}%</b>
              </li>
            ))}
          </ul>
          {fightsNotRead > 0 && (
            <p className="ag-presence-unread">
              {T.presenceCoverage[lang].replace('{r}', String(fightsRead)).replace('{total}', String(total)).replace('{u}', String(fightsNotRead))}
            </p>
          )}
        </>
      ) : (
        <p className="ag-presence-unread">{T.presenceUnknown[lang].replace('{u}', String(fightsNotRead))}</p>
      )}
      {!compact && <figcaption>{T.presenceNote[lang]}</figcaption>}
    </figure>
  );
};

export const ReviewDoc: React.FC<{
  matchId: string;
  review: DeepReview;
  lang: Lang;
  heroes?: AgentHero[];
  heroImgs?: Record<string, string>;
  playerAccountId?: string | null;
  playerRole?: string | { pos?: number | null; kind?: 'core' | 'support' | null } | null;
  degraded?: boolean;
  degradedExtra?: React.ReactNode;
  onAsk: (label: string, refs: string[]) => void;
  onPlan?: (question: string) => boolean;
  onReplan?: (plan: string) => void;
  onJumpMap?: (preset: TrackPresetId, mode?: TrackMode) => void;
  onJumpTime?: (sec: number) => void;
  goldCurve?: React.ReactNode;
  trackMap?: React.ReactNode;
  board?: React.ReactNode;
  share?: React.ReactNode;
  metaExtra?: React.ReactNode;
  deepTab?: DeepTabId | null;
  onDeepTabChange?: (tab: DeepTabId) => void;
  quick?: boolean;
  runMeta?: ReviewRunMeta | null;
  feedback?: { plan?: string | null; focusFight?: string | null; model?: string | null; version: number } | null;
  /** Optional evidence-resolution context (BYOK local snapshot isolation + stale-version lookup). */
  evidenceContext?: EvidenceQueryContext;
}> = ({ matchId, review, lang, heroes = [], heroImgs = {}, degraded = false, degradedExtra = null, onAsk, onPlan, onReplan, onJumpMap, onJumpTime, goldCurve = null, trackMap = null, board = null, feedback = null, evidenceContext: explicitEvidenceContext = undefined, share = null, metaExtra = null, deepTab = null, onDeepTabChange, quick = true, runMeta = null }) => {
  const isDegraded = Boolean(degraded || review.source_mode === 'opendota_parsed_only');
  const t = (b: Record<Lang, string>) => b[lang];
  const deepUid = useId();
  const patchName = (dp: { name: string; hotfix?: string }) => t(dp.hotfix ? T.patchHotfix : T.patchPlain).replace('{p}', dp.name).replace('{d}', (dp.hotfix ?? '').slice(0, 10));
  const [planOpen, setPlanOpen] = useState(false);
  const [internalDeepTab, setInternalDeepTab] = useState<DeepTabId | null>(null);
  const tabBtnRefs = useRef<Partial<Record<DeepTabId, HTMLButtonElement | null>>>({});
  const pendingMapJumpRef = useRef<
    | { kind: 'time'; sec: number }
    | { kind: 'window'; preset: TrackPresetId; mode?: TrackMode }
    | null
  >(null);
  useEffect(() => {
    setPlanOpen(false);
    setInternalDeepTab(null);
    pendingMapJumpRef.current = null;
  }, [matchId, review.hero]);
  const [overview, setOverview] = useState<{ fights: Fight[]; duration: { t: number } | null; turning_fight?: { ref: string } | { none: true } | null } | null>(null);
  const [selectedFight, setSelectedFight] = useState<Fight | null>(null);
  const [selectedFightRec, setSelectedFightRec] = useState<{ ref: string; data: EvidenceRecord } | null>(null);
  const [replayFightOpen, setReplayFightOpen] = useState(false);
  const [moments, setMoments] = useState<{ read?: boolean; falls_by_my_part?: FallsByMyPart | null; fights_read?: number; fights_not_read?: number } | null>(null);
  const [proRefOpen, setProRefOpen] = useState(false);
  const [proRef, setProRef] = useState<EvidenceRecord | 'loading' | 'none' | null>(null);
  useEffect(() => {
    let alive = true;
    setOverview(null);
    setSelectedFight(null);
    setSelectedFightRec(null);
    setReplayFightOpen(false);
    setMoments(null);
    fetchEvidence(matchId, review.hero, lang, isDegraded ? 'od:overview' : 'overview').then((r) => { if (alive) setOverview(r.record); }).catch(() => {});
    if (!isDegraded) {
      fetchEvidence(matchId, review.hero, lang, `moments:${review.hero}`).then((r) => { if (alive) setMoments(r.record); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [matchId, review.hero, lang, isDegraded]);
  const overviewTurnRef = overview?.turning_fight && 'ref' in overview.turning_fight ? overview.turning_fight.ref : null;
  const activeStripFight = overview && Array.isArray(overview.fights) && overview.fights.length > 0
    ? (selectedFight
      ?? (overviewTurnRef ? overview.fights.find((f) => f.ref === overviewTurnRef) ?? null : null)
      ?? overview.fights[0]
      ?? null)
    : null;
  const activeFightNumMatch = activeStripFight ? /^fight:(\d+)$/.exec(activeStripFight.ref) : null;
  const activeFightRefKey = activeFightNumMatch ? `fights:${review.hero}:${activeFightNumMatch[1]}` : null;
  useEffect(() => {
    if (isDegraded || !activeFightRefKey || !activeStripFight) {
      setSelectedFightRec(null);
      return undefined;
    }
    let alive = true;
    setSelectedFightRec(null);
    fetchEvidence(matchId, review.hero, lang, activeFightRefKey)
      .then((rec) => { if (alive) setSelectedFightRec({ ref: activeStripFight.ref, data: rec }); })
      .catch(() => { if (alive) setSelectedFightRec(null); });
    return () => { alive = false; };
  }, [isDegraded, activeFightRefKey, activeStripFight?.ref, matchId, review.hero, lang]);
  const evidenceContext: EvidenceQueryContext | undefined = (() => {
    if (explicitEvidenceContext) return explicitEvidenceContext;
    const plan = feedback?.plan ?? review.plan ?? null;
    const focusFight = feedback?.focusFight ?? review.focus_fight ?? null;
    const model = feedback?.model ?? null;
    const version = feedback?.version ?? null;
    return plan || focusFight || model || version ? { plan, focusFight, model, version } : undefined;
  })();
  useEffect(() => {
    if (!proRefOpen) { setProRef(null); return undefined; }
    let alive = true;
    setProRef('loading');
    (evidenceContext
      ? fetchEvidence(matchId, review.hero, lang, `pro_items:${review.hero}`, evidenceContext)
      : fetchEvidence(matchId, review.hero, lang, `pro_items:${review.hero}`))
      .then((rec) => { if (alive) setProRef(rec); })
      .catch(() => { if (alive) setProRef('none'); });
    return () => { alive = false; };
  }, [proRefOpen, matchId, review.hero, lang, evidenceContext?.plan, evidenceContext?.focusFight, evidenceContext?.model, evidenceContext?.version, evidenceContext?.snapshot, evidenceContext?.localSnapshot]);

  const blueprint = review.draft_blueprint && typeof review.draft_blueprint === 'object' ? review.draft_blueprint : null;
  const highlights = Array.isArray(review.highlights) ? review.highlights.filter((h) => h && typeof h === 'object') : [];
  const chapters = Array.isArray(review.chapters) ? review.chapters.filter((c) => c && typeof c === 'object') : [];
  const orderedChapters = chapters
    .map((chapter, originalIndex) => ({ chapter, originalIndex }))
    .sort((a, b) => {
      const oa = CHAPTER_ORDER[a.chapter.topic] ?? CHAPTER_ORDER.other;
      const ob = CHAPTER_ORDER[b.chapter.topic] ?? CHAPTER_ORDER.other;
      return oa !== ob ? oa - ob : a.originalIndex - b.originalIndex;
    });
  const blindSpots = Array.isArray(review.blind_spots) ? review.blind_spots.filter((line): line is string => typeof line === 'string') : [];
  const hasPros = highlights.length > 0;
  const hasChapters = orderedChapters.length > 0;
  const hasBoard = Boolean(board);
  const hasCheckup = Boolean(matchId && review.hero && !isDegraded);
  const hasMapTab = Boolean(trackMap);

  const deepTabs = useMemo(() => {
    const list: { id: DeepTabId; label: string }[] = [];
    if (blueprint) list.push({ id: 'blueprint', label: t(P.tabBlueprint) });
    if (hasBoard) list.push({ id: 'scoreboard', label: t(P.tabScoreboard) });
    if (hasChapters) list.push({ id: 'chapters', label: t(P.tabChapters) });
    if (!hasBoard && hasCheckup) list.push({ id: 'scoreboard', label: t(P.tabBenchmarks) });
    if (hasMapTab) list.push({ id: 'map', label: t(P.tabMap) });
    return list;
  }, [blueprint, hasBoard, hasCheckup, hasChapters, hasMapTab, lang]);

  const requestedDeepTab = deepTab ?? internalDeepTab;
  const activeDeepTab: DeepTabId | null = useMemo(() => {
    if (requestedDeepTab && deepTabs.some((tab) => tab.id === requestedDeepTab)) return requestedDeepTab;
    return deepTabs[0]?.id ?? null;
  }, [requestedDeepTab, deepTabs]);

  const selectDeepTab = (next: DeepTabId) => {
    if (!deepTabs.some((tab) => tab.id === next)) return;
    setInternalDeepTab(next);
    onDeepTabChange?.(next);
  };

  useLayoutEffect(() => {
    if (activeDeepTab !== 'map') return;
    const pending = pendingMapJumpRef.current;
    if (!pending) return;
    pendingMapJumpRef.current = null;
    if (pending.kind === 'time') {
      onJumpTime?.(pending.sec);
    } else {
      onJumpMap?.(pending.preset, pending.mode);
    }
  }, [activeDeepTab, onJumpTime, onJumpMap]);

  const handleJumpTime = onJumpTime
    ? (sec: number) => {
      if (hasMapTab && activeDeepTab !== 'map') {
        pendingMapJumpRef.current = { kind: 'time', sec };
        selectDeepTab('map');
        return;
      }
      onJumpTime(sec);
    }
    : undefined;

  const handleJumpMap = onJumpMap
    ? (preset: TrackPresetId, mode?: TrackMode) => {
      if (hasMapTab && activeDeepTab !== 'map') {
        pendingMapJumpRef.current = { kind: 'window', preset, mode };
        selectDeepTab('map');
        return;
      }
      onJumpMap(preset, mode);
    }
    : undefined;

  const findings = Array.isArray(review.findings) ? review.findings.filter((f) => f && typeof f === 'object') : [];
  type Finding = DeepReview['findings'][number];
  const feedbackOf = (f: Finding, i: number) => feedback && <FindingFeedback key={`${i}:${f.title}`} matchId={matchId} hero={review.hero} lang={lang} plan={feedback.plan} focusFight={feedback.focusFight} model={feedback.model} version={feedback.version} index={i} title={f.title} />;
  const evidenceList = (items: DeepReview['findings'][number]['evidence']) => {
    const safe = Array.isArray(items) ? items.filter((e) => e && typeof e === 'object') : [];
    return safe.length > 0 ? <ul className="ag-evidence pz-ev-list">{safe.map((e, j) => <EvidenceCard key={j} matchId={matchId} hero={review.hero} lang={lang} item={e} onAsk={onAsk} onJumpTime={handleJumpTime} disableMomentReplay={isDegraded} evidenceContext={evidenceContext} />)}</ul> : null;
  };
  const patch = review.data_patch && (review.data_patch.exact
    ? <p className="ag-patch">{t(T.patchExact).replace('{p}', patchName(review.data_patch))}{review.data_patch.known_from && T.patchFrom[review.data_patch.known_from] ? (lang === 'zh' ? `（${t(T.patchFrom[review.data_patch.known_from])}）` : ` (${t(T.patchFrom[review.data_patch.known_from])})`) : ''}</p>
    : /hotfix/.test(review.data_patch.reason ?? '')
      ? <p className="ag-patch is-unknown" role="note">{t(T.patchHotfixUnsure).replace('{p}', review.data_patch.name)}</p>
      : <p className="ag-patch is-unknown" role="note">{t(T.patchUnknown).replace('{p}', review.data_patch.name)}</p>);

  const hasCons = findings.length > 0;
  const formattedUsage = formatUsageSummary(runMeta, lang);
  const usageFooter = formattedUsage && (
    <footer className="ag-usage" aria-label={t(T.usageLabel)}>
      <p className="ag-usage-line">
        <span className="ag-usage-label">{t(T.usageLabel)}</span>
        <span className="ag-usage-stats">{formattedUsage.summary}</span>
      </p>
      <p className="ag-usage-source">{formattedUsage.sourceLabel}</p>
      {formattedUsage.stages.length > 1 && (
        <details className="ag-usage-stages">
          <summary>{t(T.usageStages)}</summary>
          <ul>
            {formattedUsage.stages.map((st) => (
              <li key={st.key}>
                <b>{st.label}</b>
                <span>{st.text}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </footer>
  );

  const chapterMapAction = (topic: ChapterTopic): { preset: TrackPresetId; mode?: TrackMode; label: string } | null => {
    if (!handleJumpMap) return null;
    if (topic === 'laning') return { preset: '0-10', mode: 'path', label: t(T.mapLaning) };
    if (topic === 'midgame') return { preset: '10-20', mode: 'path', label: t(T.mapMidgame) };
    if (topic === 'vision_and_macro') return { preset: 'full', mode: 'heat', label: t(T.mapMacro) };
    return null;
  };

  const renderText = (text: string): React.ReactNode => {
    if (!handleJumpTime || !text) return text;
    const parts = splitClockSegments(text);
    if (parts.length <= 1 && parts[0]?.kind !== 'clock') return text;
    return parts.map((seg, idx) => (
      seg.kind === 'clock' ? (
        <button
          key={idx}
          type="button"
          className="ag-clock-jump"
          title={t(T.jumpClockTitle).replace('{clock}', seg.text)}
          aria-label={t(T.jumpClockTitle).replace('{clock}', seg.text)}
          onClick={() => handleJumpTime(seg.sec)}
        >
          {seg.text}
        </button>
      ) : (
        <React.Fragment key={idx}>{seg.text}</React.Fragment>
      )
    ));
  };

  const heroDisplayName = (key: string): string => {
    const fromRoster = heroes.find((h) => h.hero === key);
    if (fromRoster) return fromRoster[lang] ?? fromRoster.en ?? key;
    const info = heroByKey(key) as { nameEn?: string; nameZh?: string; nameRu?: string; nameEs?: string } | null;
    if (info) {
      if (lang === 'zh') return info.nameZh ?? info.nameEn ?? key;
      if (lang === 'ru') return info.nameRu ?? info.nameEn ?? key;
      if (lang === 'es') return info.nameEs ?? info.nameEn ?? key;
      return info.nameEn ?? key;
    }
    return key;
  };
  const blueprintMyRoles = blueprint && Array.isArray(blueprint.my_team_roles)
    ? [...blueprint.my_team_roles].sort((a, b) => (a.hero === review.hero ? -1 : b.hero === review.hero ? 1 : 0))
    : [];
  const blueprintEnemyRoles = blueprint && Array.isArray(blueprint.enemy_roles) ? blueprint.enemy_roles : [];

  // The document's parts, each built once: the two arrangements below (the page as it is, and the poster look,
  // #633) set the same parts in a different order.
  const blueprintSection = blueprint && (
        <section id="review-blueprint" className="ag-blueprint" aria-label={t(T.blueprintTitle)}>
          <header className="ag-bp-head">
            <div className="ag-bp-head-text">
              <span className="ag-bp-eyebrow">
                <CrossedSwordsIcon size={12} />
                {t(T.blueprintEyebrow)}
              </span>
              <h2>{t(T.blueprintTitle)}</h2>
            </div>
            <button
              type="button"
              className="ag-chapter-act is-ask"
              onClick={() => onAsk(t(T.blueprintAsk), [isDegraded ? `od:draft:${review.hero}` : `draft:${review.hero}`])}
            >
              <CoachChatIcon size={13} />
              <span>{t(T.blueprintAsk)}</span>
            </button>
          </header>

          <div className="ag-bp-grid">
            <div className="ag-bp-card is-good">
              <h3>{t(T.blueprintStrengths)}</h3>
              <p>{renderText(blueprint.our_strengths)}</p>
            </div>
            <div className="ag-bp-card is-warn">
              <h3>{t(T.blueprintWeaknesses)}</h3>
              <p>{renderText(blueprint.our_weaknesses)}</p>
            </div>
            <div className="ag-bp-card is-accent">
              <h3>{t(T.blueprintWinCond)}</h3>
              <p>{renderText(blueprint.win_condition)}</p>
            </div>
          </div>

          {(blueprintMyRoles.length > 0 || blueprintEnemyRoles.length > 0) && (
            <div className="ag-bp-sides">
              {blueprintMyRoles.length > 0 && (
                <div className="ag-bp-side is-ally">
                  <h3>{t(T.blueprintOurRoles)}</h3>
                  <ul className="ag-bp-role-list">
                    {blueprintMyRoles.map((item) => {
                      const isMe = item.hero === review.hero;
                      const img = heroImgs[item.hero];
                      return (
                        <li key={item.hero} className={`ag-bp-role${isMe ? ' is-me' : ''}`}>
                          <div className="ag-bp-role-head">
                            {img && <SafeImg src={img} alt="" className="ag-bp-portrait" />}
                            <strong>{heroDisplayName(item.hero)}</strong>
                            {isMe && <span className="ag-bp-me-tag">{t(T.blueprintYou)}</span>}
                          </div>
                          <p>{renderText(item.job)}</p>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {blueprintEnemyRoles.length > 0 && (
                <div className="ag-bp-side is-enemy">
                  <h3>{t(T.blueprintEnemyRoles)}</h3>
                  <ul className="ag-bp-role-list">
                    {blueprintEnemyRoles.map((item) => {
                      const img = heroImgs[item.hero];
                      return (
                        <li key={item.hero} className="ag-bp-role">
                          <div className="ag-bp-role-head">
                            {img && <SafeImg src={img} alt="" className="ag-bp-portrait" />}
                            <strong>{heroDisplayName(item.hero)}</strong>
                          </div>
                          <p>{renderText(item.job)}</p>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}

          {(blueprint.teamfight_plan || (Array.isArray(blueprint.teamfight_steps) && blueprint.teamfight_steps.length > 0)) && (() => {
            const steps = Array.isArray(blueprint.teamfight_steps)
              ? blueprint.teamfight_steps.filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
              : [];
            return (
              <div className="ag-bp-fight">
                <h3>{t(T.blueprintTeamfight)}</h3>
                {steps.length > 0 ? (
                  <>
                    <ol className="ag-bp-steps">
                      {steps.map((step, si) => (
                        <li key={si} className="ag-bp-step">
                          <span className="ag-bp-step-num" aria-hidden="true">{String(si + 1).padStart(2, '0')}</span>
                          <span>{renderText(step)}</span>
                        </li>
                      ))}
                    </ol>
                    {blueprint.teamfight_plan && <p className="ag-bp-fight-summary">{renderText(blueprint.teamfight_plan)}</p>}
                  </>
                ) : (
                  <p>{renderText(blueprint.teamfight_plan)}</p>
                )}
              </div>
            );
          })()}
        </section>
      );
  const chaptersSection = hasChapters && (
        <section id="review-chapters" className="ag-chapters">
          <h2>{t(T.chaptersTitle)}</h2>
          <nav className="ag-chapter-nav" aria-label={t(T.chapterNavLabel)}>
            <ol>
              {orderedChapters.map(({ chapter: c }, i) => {
                const topicLabel = t(T.chapterTopic[c.topic] ?? T.chapterTopic.other);
                return (
                  <li key={i}>
                    <a href={`#chapter-${i}`} className="ag-chapter-nav-link">
                      <ChapterTopicIcon topic={c.topic} size={13} className="ag-chapter-nav-icon" />
                      <span>{topicLabel}</span>
                    </a>
                  </li>
                );
              })}
            </ol>
          </nav>
          <div className="ag-chapter-list">
            {orderedChapters.map(({ chapter: c }, i) => {
              const topicLabel = t(T.chapterTopic[c.topic] ?? T.chapterTopic.other);
              const chapterRefs = Array.isArray(c.evidence)
                ? [...new Set(c.evidence.flatMap((e) => (Array.isArray(e?.refs) ? e.refs : [])))].slice(0, 4)
                : [];
              const mapAct = chapterMapAction(c.topic);
              const chapterEv = Array.isArray(c.evidence) && c.evidence.length > 0 ? evidenceList(c.evidence) : null;
              return (
                <article id={`chapter-${i}`} key={i} className={`ag-chapter is-topic-${c.topic}`}>
                  <div className="ag-chapter-node" aria-hidden="true">
                    <span className="pz-chapter-dot" />
                  </div>
                  <div className="ag-chapter-body">
                    <div className="ag-chapter-meta">
                      <span className="ag-chapter-topic-icon" aria-hidden="true">
                        <ChapterTopicIcon topic={c.topic} size={14} />
                      </span>
                      <span className="ag-chapter-topic">{topicLabel}</span>
                      <div className="ag-chapter-actions">
                        {mapAct && (
                          <button
                            type="button"
                            className="ag-chapter-act"
                            onClick={() => handleJumpMap?.(mapAct.preset, mapAct.mode)}
                          >
                            <MapRouteIcon size={12} />
                            <span>{mapAct.label}</span>
                          </button>
                        )}
                        {chapterRefs.length > 0 && (
                          <button
                            type="button"
                            className="ag-chapter-act"
                            onClick={() => onAsk(`${topicLabel}: ${c.title}`, chapterRefs)}
                          >
                            <CoachChatIcon size={12} />
                            <span>{t(T.askChapter)}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <h3>{renderText(c.title)}</h3>
                    <p className="ag-chapter-analysis">{renderText(c.analysis)}</p>
                    {chapterEv && <div className="pz-chapter-ev">{chapterEv}</div>}
                    {c.topic === 'skills_and_items' && (
                      <details
                        className="ag-chapter-records ag-chapter-proref"
                        open={proRefOpen}
                        onToggle={(e) => {
                          const next = e.currentTarget.open;
                          if (next && !proRefOpen) trackEvent('pro_items_opened', { matchId, lang, hero: review.hero });
                          setProRefOpen(next);
                        }}
                      >
                        <summary>{t(T.proRefSummary)}</summary>
                        <div className="ag-ev-records">
                          {proRef === 'loading' && <p className="ag-none">{t(T.proRefLoading)}</p>}
                          {proRef === 'none' && <p className="ag-none">{t(T.proRefEmpty)}</p>}
                          {proRef && proRef !== 'loading' && proRef !== 'none' && <EvidenceRecordView data={proRef} lang={lang} />}
                        </div>
                      </details>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      );
  const fightStrip = overview && Array.isArray(overview.fights) && overview.fights.length > 0 && overview.duration && (() => {
            const turnRef = overviewTurnRef;
            const activeFight = activeStripFight;
            const detail = activeFight && selectedFightRec?.ref === activeFight.ref ? selectedFightRec.data : null;
            const detailRec = detail?.record && typeof detail.record === 'object' ? detail.record : null;
            const detailName = (k: string | null | undefined) => (k ? detail?.names?.[k] ?? heroDisplayName(k) : '');
            const fmtSignedGold = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v)).toLocaleString()}`;
            const goldBefore = activeFight && typeof activeFight.my_team_gold_lead_before === 'number' && Number.isFinite(activeFight.my_team_gold_lead_before)
              ? activeFight.my_team_gold_lead_before
              : null;
            const goldAfter = activeFight && typeof activeFight.my_team_gold_lead_2min_after === 'number' && Number.isFinite(activeFight.my_team_gold_lead_2min_after)
              ? activeFight.my_team_gold_lead_2min_after
              : null;
            const myCount = typeof detailRec?.my_team?.took_part_count === 'number' ? detailRec.my_team.took_part_count : null;
            const enCount = typeof detailRec?.enemy?.took_part_count === 'number' ? detailRec.enemy.took_part_count : null;
            const opener = detailRec?.opener && detailRec.opener.hero ? detailRec.opener : null;
            return (
              <div className="ag-strip-wrap">
                <FightStrip
                  fights={overview.fights}
                  duration={overview.duration.t}
                  turn={turnRef}
                  selectedRef={activeFight?.ref ?? null}
                  fightActionLabel={t(T.fightSelect)}
                  lang={lang}
                  compact
                  onAsk={onAsk}
                  onSelectFight={(f) => {
                    setSelectedFight(f);
                    setReplayFightOpen(false);
                  }}
                />
                {activeFight && (
                  <div className="ag-strip-tray">
                    <div className="ag-strip-tray-meta">
                      <b>{activeFight.clock}</b>
                      {turnRef === activeFight.ref && <em className="ag-strip-tray-turn">{t(T.turn)}</em>}
                      <span className="ag-strip-tray-stat">
                        {t(T.fightDeaths)} <strong>{activeFight.my_team_deaths} : {activeFight.enemy_deaths}</strong>
                      </span>
                      {myCount != null && enCount != null && (
                        <span className="ag-strip-tray-stat">
                          {t(T.fightHeadcount)} <strong>{myCount}v{enCount}</strong>
                        </span>
                      )}
                      {goldBefore != null && (
                        <span className="ag-strip-tray-stat">
                          {t(T.fightGold)}{' '}
                          <strong>
                            {goldAfter != null ? `${fmtSignedGold(goldBefore)} → ${fmtSignedGold(goldAfter)}` : fmtSignedGold(goldBefore)}
                          </strong>
                        </span>
                      )}
                      {opener && (
                        <span className="ag-strip-tray-stat">
                          {t(T.fightFirstStrike)}{' '}
                          <strong>
                            {detailName(opener.hero)}
                            {opener.by ? ` · ${opener.by === 'attack' ? t(T.fightAttacks) : detailName(opener.by)}` : ''}
                          </strong>
                        </span>
                      )}
                    </div>
                    <div className="ag-strip-tray-actions">
                      {!isDegraded && (
                        <button
                          type="button"
                          className="ag-strip-act"
                          aria-expanded={replayFightOpen}
                          onClick={() => {
                            if (!replayFightOpen) trackEvent('moment_played', { matchId, lang, hero: review.hero });
                            setReplayFightOpen((v) => !v);
                          }}
                        >
                          {t(replayFightOpen ? T.fightReplayHide : T.fightReplay)}
                        </button>
                      )}
                      {handleJumpTime && (
                        <button
                          type="button"
                          className="ag-strip-act"
                          onClick={() => handleJumpTime(activeFight.from)}
                        >
                          {t(T.fightJumpMap)}
                        </button>
                      )}
                      <button
                        type="button"
                        className="ag-strip-act is-ask"
                        onClick={() => onAsk(`${T.askFight[lang]} ${activeFight.clock}`, [activeFight.ref])}
                      >
                        {t(T.fightAskCoach)}
                      </button>
                    </div>
                  </div>
                )}
                {!isDegraded && replayFightOpen && activeFight && (
                  <div className="ag-strip-replay">
                    <MomentReplay matchId={matchId} hero={review.hero} lang={lang} t={activeFight.from} to={activeFight.to} />
                  </div>
                )}
              </div>
            );
          })();
  const presenceStrip = !isDegraded && moments?.read && moments.falls_by_my_part && <FightPresenceStrip falls={moments.falls_by_my_part} fightsRead={moments.fights_read ?? 0} fightsNotRead={moments.fights_not_read ?? 0} lang={lang} compact />;
  const planEvidence = Array.isArray(review.game_plan?.evidence)
    ? review.game_plan.evidence.filter((e): e is EvidenceItem => Boolean(e && typeof e === 'object'))
    : [];
  const tempoCheck = Array.isArray(review.game_plan?.tempo_check)
    ? review.game_plan.tempo_check.filter((row) => Boolean(row && typeof row === 'object' && row.should && row.actual))
    : [];
  const turnPlanTools = planEvidence.length > 0 && (
    <details
      className="ag-fold ag-plan pz-turn-plan"
      open={planOpen}
      onToggle={(e) => setPlanOpen(e.currentTarget.open)}
    >
      <summary>
        <span>{t(P.planToggleEvidence)}</span>
      </summary>
      {evidenceList(planEvidence)}
    </details>
  );
  const blindSection = blindSpots.length > 0 && <section className="ag-blind"><h2>{t(T.blind)}</h2><ul className="ag-plain">{blindSpots.map((line, i) => <li key={i}>{renderText(line)}</li>)}</ul></section>;

  const degradedNote = isDegraded && (
        <aside className="ag-degraded-banner" role="note" aria-label={t(T.degradedBadge)}>
          <div className="ag-degraded-head">
            <span className="ag-degraded-badge">{t(T.degradedBadge)}</span>
            <strong className="ag-degraded-title">{t(T.degradedTitle)}</strong>
          </div>
          <p className="ag-degraded-body">{t(T.degradedBody)}</p>
          {degradedExtra}
        </aside>
      );

  const turnRef = overview?.turning_fight && 'ref' in overview.turning_fight ? overview.turning_fight.ref : null;
  const turnFight = turnRef && Array.isArray(overview?.fights) ? overview!.fights.find((f) => f.ref === turnRef) ?? null : null;
  const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  // The fight is named by the second it began (the record's clock can be a span, "30:26–30:48").
  const turnHead = turnFight && isNum(turnFight.from) && isNum(turnFight.my_team_deaths) && isNum(turnFight.enemy_deaths)
    ? P.turnHead[lang].map((part) => part.replace('{c}', clockOf(turnFight.from)).replace('{a}', String(turnFight.my_team_deaths)).replace('{b}', String(turnFight.enemy_deaths)))
    : null;
  const lead = (v: number) => (v === 0 ? t(P.level) : t(v > 0 ? P.ahead : P.behind).replace('{n}', String(Math.abs(Math.round(v)))));
  const turnGold = turnFight && isNum(turnFight.my_team_gold_lead_before) && isNum(turnFight.my_team_gold_lead_2min_after)
    ? t(P.turnGold).replace('{x}', lead(turnFight.my_team_gold_lead_before)).replace('{y}', lead(turnFight.my_team_gold_lead_2min_after))
    : null;
  const reason = review.game_plan?.main_reason && review.game_plan.why && T.planReason[review.game_plan.main_reason] ? review.game_plan : null;
  const againstYourPlan = review.game_plan?.against_your_plan ? review.game_plan.against_your_plan : null;
  const hasTurnSection = Boolean(fightStrip || reason || goldCurve || againstYourPlan || tempoCheck.length > 0 || turnPlanTools);
  /**
   * A card's big figure, when the review carries one for it: the number large, and what it is under it.
   * How large goes by how much there is to fit on a card's width: "7" and "16:48" at full size, "2,000 gold" smaller.
   */
  const figure = (headline: DeepReview['findings'][number]['headline']) => {
    if (!headline?.value || !headline.label) return null;
    const width = [...headline.value].reduce((n, ch) => n + (/[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1), 0);
    return (
      <p
        className="pz-fig"
        data-slot-ref={headline.slot?.ref}
        data-slot-path={headline.slot?.path}
      >
        <b data-size={width <= 5 ? 'l' : width <= 8 ? 'm' : 's'}>{headline.value}</b>
        <span>{renderText(headline.label)}</span>
      </p>
    );
  };

  const onDeepTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (deepTabs.length <= 1) return;
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % deepTabs.length;
    else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + deepTabs.length) % deepTabs.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = deepTabs.length - 1;
    if (nextIndex == null) return;
    e.preventDefault();
    const target = deepTabs[nextIndex];
    selectDeepTab(target.id);
    tabBtnRefs.current[target.id]?.focus();
  };

  return (
    <article className="ag-doc pz-doc" data-lang={lang}>
      {degradedNote}

      {!isDegraded && matchId && review.hero && (
        <MatchQuickCheckStrip
          matchId={matchId}
          hero={review.hero}
          lang={lang}
          onAsk={onAsk}
          onJumpTime={handleJumpTime}
        />
      )}

      {hasCons && (
        <section id="review-fixes" className="pz-sec">
          <h2>{t(P.fixes)}</h2>
          <div className="pz-deck">
            {findings.map((f, i) => (
              <PosterFindingCard
                key={i}
                matchId={matchId}
                hero={review.hero}
                lang={lang}
                finding={f}
                figureNode={figure(f.headline)}
                feedbackNode={feedbackOf(f, i)}
                renderText={renderText}
                onAsk={onAsk}
                onJumpTime={handleJumpTime}
                isDegraded={isDegraded}
                evidenceContext={evidenceContext}
              />
            ))}
          </div>
        </section>
      )}

      {hasPros && (
        <section id="review-summary" className="pz-sec">
          <h2>{t(P.good)}</h2>
          <div className={`pz-duo${tempoCheck.length > 0 || findings.some((f) => Array.isArray(f.actions) && f.actions.length > 0) ? ' is-compact' : ''}`}>
            {highlights.map((h, i) => {
              const ev = evidenceList(h.evidence ?? []);
              return (
                <article key={i} className="pz-card is-good">
                  {figure(h.headline)}
                  <h3>{renderText(h.title)}</h3>
                  <p>{renderText(h.detail)}</p>
                  {ev && <div className="pz-card-ev">{ev}</div>}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {hasTurnSection && (
        <section id="review-turn" className="pz-sec">
          <h2>{t(turnHead ? P.turnTitle : P.fightsTitle)}</h2>
          <div className="pz-turn pz-ink">
            {(turnHead || reason || againstYourPlan) && (
              <div className="pz-turn-say">
                {turnHead && <h3>{turnHead.map((part, i) => <span key={i}>{part}</span>)}</h3>}
                {turnHead && turnGold && <p className="pz-turn-gold">{turnGold}</p>}
                {reason && <p className="pz-turn-why"><span className="pz-pill">{t(T.planReason[reason.main_reason!])}</span>{renderText(reason.why!)}</p>}
                {againstYourPlan && (
                  <dl className="ag-plan-parts pz-turn-yours">
                    <div className="ag-plan-yours">
                      <dt>{t(T.planYours)}{planByKey(review.plan ?? '') ? <span>{planByKey(review.plan ?? '')!.label[lang]}</span> : null}</dt>
                      <dd>{renderText(againstYourPlan)}</dd>
                    </div>
                  </dl>
                )}
              </div>
            )}
            {(goldCurve || fightStrip || presenceStrip) && (
              <div className="pz-turn-strip">
                {goldCurve && <div className="pz-turn-curve">{goldCurve}</div>}
                {fightStrip}
                {presenceStrip}
              </div>
            )}
            {tempoCheck.length > 0 && (
              <div className="pz-tempo" aria-label={t(P.tempoTitle)}>
                <h4 className="pz-tempo-title">{t(P.tempoTitle)}</h4>
                <div className="pz-tempo-grid">
                  {tempoCheck.map((row, ti) => {
                    const phaseLabel = P.tempoPhase[row.phase]?.[lang] ?? row.phase;
                    const rowEv = Array.isArray(row.evidence) && row.evidence.length > 0 ? evidenceList(row.evidence) : null;
                    return (
                      <article key={`${row.phase}-${ti}`} className={`pz-tempo-card is-${row.phase}`}>
                        <span className="pz-tempo-phase">{phaseLabel}</span>
                        <dl className="pz-tempo-dl">
                          <div className="pz-tempo-row is-should">
                            <dt>{t(P.tempoShould)}</dt>
                            <dd>{renderText(row.should)}</dd>
                          </div>
                          <div className="pz-tempo-row is-actual">
                            <dt>{t(P.tempoActual)}</dt>
                            <dd>{renderText(row.actual)}</dd>
                          </div>
                        </dl>
                        {rowEv && <div className="pz-tempo-ev">{rowEv}</div>}
                      </article>
                    );
                  })}
                </div>
              </div>
            )}
            {turnPlanTools}
          </div>
        </section>
      )}

      {deepTabs.length > 0 && activeDeepTab && (
        <section id="review-deep" className="pz-sec pz-deep">
          <h2>{t(P.deepTitle)}</h2>
          <div className="pz-deep-tabs" role="tablist" aria-label={t(P.deepTablist)}>
            {deepTabs.map((tab, idx) => {
              const isSelected = activeDeepTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => { tabBtnRefs.current[tab.id] = el; }}
                  id={`${deepUid}-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls={`${deepUid}-panel-${tab.id}`}
                  tabIndex={isSelected ? 0 : -1}
                  className={`pz-deep-tab${isSelected ? ' is-active' : ''}`}
                  onClick={() => selectDeepTab(tab.id)}
                  onKeyDown={(e) => onDeepTabKeyDown(e, idx)}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          <div
            key={activeDeepTab}
            id={`${deepUid}-panel-${activeDeepTab}`}
            role="tabpanel"
            aria-labelledby={`${deepUid}-tab-${activeDeepTab}`}
            className="pz-deep-panel"
          >
            {activeDeepTab === 'blueprint' && blueprintSection}
            {activeDeepTab === 'scoreboard' && (
              <div id="review-team" className="pz-deep-scoreboard">
                {board}
                {hasCheckup && <CheckupCard matchId={matchId} hero={review.hero} lang={lang} />}
              </div>
            )}
            {activeDeepTab === 'chapters' && chaptersSection}
            {activeDeepTab === 'map' && (
              <section id="review-map" className="pz-deep-map" aria-label={t(P.tabMap)}>
                {trackMap}
              </section>
            )}
          </div>
        </section>
      )}

      {share}

      {(blindSection || patch || usageFooter || metaExtra) && (
        <aside className="ag-spec-footer" aria-label={t(P.specFooter)}>
          {blindSection}
          <div className="ag-spec-meta">
            {patch}
            {usageFooter}
            {metaExtra}
          </div>
        </aside>
      )}
    </article>
  );
};
