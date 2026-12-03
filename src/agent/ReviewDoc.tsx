import React, { useEffect, useId, useState } from 'react';
import { fetchEvidence, type AgentHero, type ChapterTopic, type DeepReview, type EvidenceItem, type EvidenceRecord, type ReviewRunMeta } from './api';
import { isMyAccount, useUserState } from '../user/userStore';
import { clearFocusCard, normalizeFocusRole, normalizePublicAccountId, saveFocusCard, useActiveFocus } from '../coach/goalStore';
import { SafeImg } from '../coach/ui';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { EvidenceCard, EvidenceRecordView, stripLeadingClock } from './EvidenceCard';
import { EvidenceGlance, primaryGlanceRef } from './evidence/EvidenceGlance';
import { T as EV_T } from './evidence/shared';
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
 * The review as a clear, non-templated coaching document:
 * 1. Direct verdict + whole-game attribution tag + patch
 * 2. Up-front Pros & Cons ("做得好的" + "做得不好的") right at the top
 * 3. Chronological Dota 2 walkthrough (draft → recommended game plan → laning → midgame → wards & macro → skills & items)
 * 4. Share bar, whole-game visuals & attribution/replan, blind spots, and token usage
 */

type Lang = 'en' | 'zh' | 'ru';

/**
 * The poster look's own headings and labels (#633): the words a player would use, one job each. Nothing here
 * vouches for the review; what a line rests on is one tap away under "Details".
 */
const P = {
  slipLabel: { en: 'One thing to practise next game', zh: '下一局只练这一件事', ru: 'Одно, что стоит отработать в следующей игре' },
  slipGo: { en: 'See how', zh: '看怎么练', ru: 'Как именно' },
  good: { en: 'First, what you did well', zh: '先说做得好的', ru: 'Сначала — что получилось' },
  turnTitle: { en: 'Where the game turned', zh: '这局是在哪里翻的', ru: 'Где игра переломилась' },
  fightsTitle: { en: 'The fights of this game', zh: '这局的团战', ru: 'Драки этого матча' },
  // One sentence in three parts, so a large line breaks between them and not inside one.
  turnHead: {
    en: ['The {c} fight: ', 'your team lost {a}, ', 'theirs lost {b}'],
    zh: ['{c} 这波团战，', '你们死了 {a} 个，', '对面死了 {b} 个'],
    ru: ['Драка в {c}: ', 'ваша команда потеряла {a}, ', 'соперник — {b}'],
  },
  // The record reads the second lead two minutes after the fight's last second (overview: `to + 120`), not after its first.
  turnGold: { en: 'Going in, your team was {x}. Two minutes after it ended, {y}.', zh: '打之前你们经济{x}，打完两分钟后{y}。', ru: 'Перед ней ваша команда была {x}. Через две минуты после её конца — {y}.' },
  ahead: { en: '{n} gold ahead', zh: '领先 {n}', ru: 'впереди на {n} золота' },
  behind: { en: '{n} gold behind', zh: '落后 {n}', ru: 'позади на {n} золота' },
  level: { en: 'level on gold', zh: '持平', ru: 'наравне по золоту' },
  fixes: { en: 'What to change', zh: '要改的地方', ru: 'Что изменить' },
  doNext: { en: 'Next time', zh: '下次这样打', ru: 'В следующий раз' },
  ticket: { en: 'The card to take into your next game', zh: '带进下一局的卡片', ru: 'Карточка на следующую игру' },
  cue: { en: 'When you see', zh: '当你看到', ru: 'Когда видите' },
  action: { en: 'Do this', zh: '就这样做', ru: 'Сделайте так' },
  why: { en: 'Why, from this game', zh: '这一局的依据', ru: 'Почему — из этого матча' },
  pin: { en: 'Pin as next-game focus', zh: '设为下局目标', ru: 'Закрепить на следующую игру' },
  pinned: { en: 'Pinned for your next game', zh: '已设为下局目标', ru: 'Закреплено на следующую игру' },
  ten: { en: 'The ten players', zh: '这局的十个人', ru: 'Десять игроков матча' },
  whole: { en: 'The whole game, step by step', zh: '整局过程', ru: 'Весь матч по шагам' },
  draft: { en: 'The draft', zh: '阵容分析', ru: 'Драфт' },
  map: { en: 'Map and replay', zh: '地图和回放', ru: 'Карта и повтор' },
  fightsLegend: { en: 'Above: won fights · below: lost · line: gold lead', zh: '上方少死 · 下方多死 · 折线为经济差', ru: 'Выше — удачные драки · ниже — потери · линия золота' },
  stageData: { en: 'Data', zh: '数据明细', ru: 'Данные' },
  stageReplay: { en: 'Map replay', zh: '地图回放', ru: 'Повтор на карте' },
  stageViewGroup: { en: 'Stage view', zh: '切换明细与地图回放', ru: 'Режим просмотра' },
  stageAsk: { en: 'Ask coach about this moment', zh: '就这一刻问教练', ru: 'Спросить об этом моменте' },
  stageFullMap: { en: 'Open in full map', zh: '在全局轨迹图查看', ru: 'На общей карте' },
  stageClose: { en: 'Close', zh: '收起', ru: 'Скрыть' },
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
}> = ({ matchId, hero, lang, finding, figureNode, feedbackNode, renderText, onAsk, onJumpTime, isDegraded }) => {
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

  useEffect(() => {
    setGlance(null);
    if (!glanceRef) return;
    let alive = true;
    fetchEvidence(matchId, hero, lang, glanceRef)
      .then((rec) => { if (alive) setGlance(rec); })
      .catch(() => { if (alive) setGlance(null); });
    return () => { alive = false; };
  }, [matchId, hero, lang, glanceRef]);

  const stageRefsKey = stage?.mode === 'data' ? stage.item.refs.join('\u0000') : '';
  useEffect(() => {
    if (!stage || stage.mode !== 'data') {
      setStageRecords(null);
      return;
    }
    let alive = true;
    setStageRecords(null);
    Promise.all(stage.item.refs.map((ref) => fetchEvidence(matchId, hero, lang, ref).catch(() => null)))
      .then((rs) => { if (alive) setStageRecords(rs); });
    return () => { alive = false; };
  }, [stage?.mode, stageRefsKey, matchId, hero, lang]);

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

  return (
    <article className={`pz-card is-fix pz-fix-deck${safeEv.length > 0 ? ' has-ev' : ''}${stage ? ' has-stage' : ''}`}>
      <div className="pz-fix-lead">
        {figureNode}
        <h3>{renderText(finding.title)}</h3>
        <p className="pz-claim">{renderText(finding.claim)}</p>
        {finding.fix && <p className="pz-do"><span>{P.doNext[lang]}</span>{renderText(finding.fix)}</p>}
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
  chaptersTitle: { en: 'Match walkthrough', zh: '逐层复盘', ru: 'Разбор по этапам' },
  chapterNavLabel: { en: 'Review outline', zh: '复盘目录', ru: 'Содержание разбора' },
  chapterTopic: {
    draft: { en: 'Draft & matchups', zh: '阵容选择与克制', ru: 'Драфт и матчапы' },
    game_plan: { en: 'Recommended game plan', zh: '本局推荐运营思路', ru: 'Рекомендуемый план' },
    laning: { en: 'Lanes & laning', zh: '实际分路与对线', ru: 'Линии и лайнинг' },
    midgame: { en: 'Midgame fights & farm', zh: '中期打架与打钱', ru: 'Мидгейм: драки и фарм' },
    vision_and_macro: { en: 'Wards & macro', zh: '视野布置与运营', ru: 'Варды и макро' },
    skills_and_items: { en: 'Skills & items', zh: '技能与出装', ru: 'Навыки и предметы' },
    other: { en: 'Key details', zh: '其他细节', ru: 'Ключевые детали' },
  } as Record<ChapterTopic, Record<Lang, string>>,
  patchExact: { en: 'Prices, item effects and cooldowns in this review are those of patch {p}', zh: '本复盘中的价格、装备效果和技能冷却按 {p}', ru: 'Цены, эффекты предметов и перезарядки в разборе соответствуют патчу {p}' },
  patchFrom: {
    match_data: { en: 'from the match record', zh: '依据比赛记录', ru: 'по данным матча' },
    start_time: { en: 'from when the game was played', zh: '依据比赛开始时间', ru: 'по времени начала матча' },
    match_id: { en: 'from the match id', zh: '依据比赛 ID', ru: 'по ID матча' },
  } as Record<string, Record<Lang, string>>,
  patchPlain: { en: '{p}', zh: '{p} 版本', ru: '{p}' },
  patchHotfix: { en: '{p} after its hotfix of {d}', zh: '{p} 版本 {d} 热修复后的数值', ru: '{p} после хотфикса от {d}' },
  patchHotfixUnsure: {
    en: 'Prices, item effects and cooldowns in this review are those of patch {p}; a hotfix of that patch came out around when this game was played, so some numbers may be from just before or after it.',
    zh: '本复盘中的价格、装备效果和技能冷却按 {p} 版本；这局前后该版本正好有一次热修复，个别数值可能是热修复前或后的。',
    ru: 'Цены, эффекты предметов и перезарядки указаны для патча {p}; примерно в это время вышел хотфикс, поэтому отдельные значения могли слегка отличаться.',
  },
  patchUnknown: {
    en: 'The patch of this game could not be told: prices, item effects and cooldowns are those of the current patch {p} and may differ from what they were then.',
    zh: '这局的版本无法确定：价格、装备效果和技能冷却按当前 {p} 版本，可能与当时不同。',
    ru: 'Патч этого матча определить не удалось: цены, эффекты и перезарядки приведены для текущего патча {p} и могут отличаться.',
  },
  fights: { en: 'Fights: bars above the line are fights your team lost fewer heroes in; the line is your team\'s gold lead.', zh: '团战：横线上方是我方少死人的团，下方是多死人的团；折线是我方经济领先。', ru: 'Драки: столбцы выше линии — драки, где ваша команда потеряла меньше героев; кривая — перевес по золоту.' },
  turn: { en: 'the turn', zh: '转折', ru: 'перелом' },
  fightSelect: { en: 'Select fight', zh: '查看团战', ru: 'Выбрать драку' },
  fightReplay: { en: 'Replay this fight', zh: '回放这波团', ru: 'Повтор этой драки' },
  fightReplayHide: { en: 'Close replay', zh: '收起回放', ru: 'Скрыть повтор' },
  fightJumpMap: { en: 'View on map', zh: '战术地图查看', ru: 'На карте' },
  fightAskCoach: { en: 'Ask coach how to play it', zh: '问教练这波怎么打', ru: 'Спросить, как сыграть' },
  fightDeaths: { en: 'Deaths', zh: '阵亡', ru: 'Смерти' },
  fightGold: { en: 'Gold', zh: '经济', ru: 'Золото' },
  fightHeadcount: { en: 'In fight', zh: '参战', ru: 'В драке' },
  fightFirstStrike: { en: 'First strike', zh: '先手', ru: 'Первый контакт' },
  fightAttacks: { en: 'attacks', zh: '普攻', ru: 'атаки' },
  presenceTitle: { en: 'Where you were when your team lost ground in fights', zh: '己方掉势团战里，你当时在哪', ru: 'Где вы были в проигранных драках' },
  presenceNote: {
    en: 'Share of your team’s fight win-chance drops by your state — where you stood, not whose fault a fight was.',
    zh: '按己方掉势团战统计你当时的状态占比——只陈述在不在场，不等同于谁的责任。',
    ru: 'Доля потерь шанса на победу в драках по вашему состоянию — факт позиции, а не оценка вины.',
  },
  presenceCoverage: {
    en: 'Covers the {r} of {total} fights with readable gold-lead minutes ({u} fight(s) lacked gold-lead minutes and are not in these shares).',
    zh: '仅覆盖可算出胜率变化的 {r}/{total} 波团战（另有 {u} 波团缺少对应分钟经济差，未计入占比）。',
    ru: 'Учтены {r} из {total} драк с данными по перевесу золота (ещё {u} без данных за минуту не входят в доли).',
  },
  presenceUnknown: {
    en: 'Not known — {u} fight(s) could not be read for win-chance change (missing gold-lead minutes).',
    zh: '不确定——有 {u} 波团战缺少对应分钟经济差，读不出胜率变化。',
    ru: 'Неизвестно — для {u} драк нельзя прочитать изменение шанса (нет данных по золоту за минуту).',
  },
  presencePart: {
    in_it: { en: 'In the fight', zh: '在团里', ru: 'В драке' },
    elsewhere: { en: 'Elsewhere', zh: '在别处', ru: 'В другом месте' },
    dead: { en: 'Already dead', zh: '已阵亡', ru: 'В таверне' },
    not_known: { en: 'Not sampled', zh: '缺少采样', ru: 'Нет данных' },
  } as Record<'in_it' | 'elsewhere' | 'dead' | 'not_known', Record<Lang, string>>,
  blind: { en: 'What the replay could not show', zh: '录像看不到的', ru: 'Чего нет в реплее' },
  askFight: { en: 'the fight at', zh: '这波团战', ru: 'драка на' },
  plan: { en: 'Whole-game attribution & plan check', zh: '整局归因与思路核对', ru: 'Общая оценка и проверка плана' },
  planYours: { en: 'Against your plan', zh: '对照你的思路', ru: 'По вашему плану' },
  planReason: {
    your_play: { en: 'Mostly your own play', zh: '主要在你自己的打法', ru: 'В основном ваша игра' },
    team_play: { en: 'Mostly the team, not you', zh: '主要在队伍，不在你', ru: 'В основном команда, не вы' },
    enemy_play: { en: 'Mostly what the enemy did', zh: '主要是对面做对了', ru: 'В основном действия врага' },
    line_ups: { en: 'Mostly the line-ups', zh: '主要在阵容', ru: 'В основном драфты' },
    unclear: { en: 'The data does not settle it', zh: '数据定不了', ru: 'По данным однозначно не сказать' },
  } as Record<string, Record<Lang, string>>,
  replan: { en: 'You can also have the whole review rewritten against “{p}”{t}.', zh: '也可以按「{p}」重写整份复盘{t}。', ru: 'Можно также переписать весь разбор под план «{p}»{t}.' },
  replanTime: { en: ' (about two to three minutes)', zh: '（约 2–3 分钟）', ru: ' (около 2–3 минут)' },
  replanGo: { en: 'Rewrite it', zh: '重写', ru: 'Переписать' },
  intentBusy: { en: 'The coach is still answering your last question. Pick again when it is done.', zh: '教练还在回答上一个问题，等它答完再选。', ru: 'Тренер ещё отвечает на прошлый вопрос. Повторите чуть позже.' },
  intentAsk: { en: 'What were you going for this game? Tell the coach: it checks your plan against the replay.', zh: '这局你本来想怎么打？告诉教练，它会对照录像回答。', ru: 'Какой план был на эту игру? Скажите тренеру — он сверит его с реплеем.' },
  usageLabel: { en: 'Review token usage', zh: '本次复盘用量', ru: 'Расход токенов на разбор' },
  usageStages: { en: 'Stage breakdown', zh: '分阶段明细', ru: 'По этапам' },
  degradedBadge: {
    en: 'OpenDota Parsed Data Only · Replay Expired',
    zh: '仅基于 OpenDota 解析数据 · 录像已过期',
    ru: 'Только данные OpenDota · Реплей истёк',
  },
  degradedTitle: {
    en: 'Valve .dem replay expired — OpenDota parsed match analysis only',
    zh: 'Valve 官方 .dem 录像已过期——本复盘仅基于 OpenDota 解析数据',
    ru: 'Реплей Valve (.dem) истёк — разбор только по данным OpenDota',
  },
  degradedBody: {
    en: 'Because Valve removes replays after ~14 days, this review uses OpenDota\'s parsed match data only — no 1 Hz hero positioning, movement paths, spell cooldowns, control chains, or 2D moment replay. Import a local .dem file via DSH or the CLI to upgrade to a full replay review.',
    zh: '由于 Valve 官方录像在约 14 天后失效，本复盘仅基于 OpenDota 解析后的对局数据——不含 1 Hz 英雄站位、走位路线、技能冷却、控制链或 2D 团战回放。通过 DSH 或 CLI 导入本地 .dem 文件可升级为完整录像复盘。',
    ru: 'Поскольку Valve удаляет реплеи примерно через 14 дней, этот разбор основан только на разобранных данных OpenDota — без посекундных позиций, маршрутов, перезарядок, цепочек контроля и 2D-повтора. Импорт локального .dem через DSH или CLI позволит получить полный разбор.',
  },
  askChapter: { en: 'Ask coach', zh: '围绕此阶段追问', ru: 'Спросить тренера' },
  mapLaning: { en: '0–10m map', zh: '看 0–10 分轨迹', ru: 'Карта 0–10 м' },
  mapMidgame: { en: '10–20m map', zh: '看中期轨迹', ru: 'Карта мидгейма' },
  mapMacro: { en: 'Activity heatmap', zh: '看全图热区', ru: 'Тепловая карта' },
  jumpClockTitle: { en: 'Jump to {clock} on tactical map', zh: '在战术地图上查看 {clock} 附近轨迹', ru: 'Показать {clock} на тактической карте' },
  proRefSummary: { en: 'Pro & bracket builds on this hero', zh: '看职业与同分段同英雄怎么出装', ru: 'Сборки про-игроков и вашего рейтинга' },
  proRefLoading: { en: 'Loading pro & bracket item builds…', zh: '正在加载职业与分段出装参照…', ru: 'Загрузка ориентиров сборок…' },
  proRefEmpty: { en: 'No pro or bracket item build reference is available for this hero.', zh: '该英雄暂无职业或分段出装参照。', ru: 'Нет данных по сборкам для этого героя.' },
  blueprintEyebrow: { en: 'Post-draft tactical overview', zh: '全篇战术总纲', ru: 'Тактический план после драфта' },
  blueprintTitle: { en: 'Draft matchup & 5v5 win blueprint', zh: '选人博弈与 5v5 赢法分工', ru: 'Разбор драфта и план победы 5v5' },
  blueprintStrengths: { en: 'Our strengths', zh: '我方优势', ru: 'Наши плюсы' },
  blueprintWeaknesses: { en: 'Our weaknesses', zh: '我方短板', ru: 'Наши слабые места' },
  blueprintWinCond: { en: 'Win condition', zh: '本局赢法', ru: 'Условие победы' },
  blueprintOurRoles: { en: 'Our 5 hero jobs', zh: '我方 5 人职责', ru: 'Задачи наших 5 героев' },
  blueprintEnemyRoles: { en: 'Enemy 5 threats & counters', zh: '敌方 5 人威胁与针对', ru: 'Угрозы и контригра против 5 врагов' },
  blueprintTeamfight: { en: '5v5 teamfight execution order', zh: '5v5 团战打法顺序', ru: 'Порядок действий в драке 5v5' },
  blueprintYou: { en: 'Your job', zh: '你的职责', ru: 'Ваша роль' },
  blueprintAsk: { en: 'Ask about draft & 5v5 plan', zh: '围绕阵容与团战追问', ru: 'Спросить про драфт и план 5v5' },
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
  trackMap?: React.ReactNode;
  board?: React.ReactNode;
  share?: React.ReactNode;
  quick?: boolean;
  runMeta?: ReviewRunMeta | null;
  feedback?: { plan?: string | null; focusFight?: string | null; focusKey?: string | null; model?: string | null; version: number } | null;
}> = ({ matchId, review, lang, heroes = [], heroImgs = {}, playerAccountId = null, playerRole = null, degraded = false, degradedExtra = null, onAsk, onPlan, onReplan, onJumpMap, onJumpTime, trackMap = null, board = null, feedback = null, share = null, quick = true, runMeta = null }) => {
  const isDegraded = Boolean(degraded || review.source_mode === 'opendota_parsed_only');
  const t = (b: Record<Lang, string>) => b[lang];
  const user = useUserState();
  const patchName = (dp: { name: string; hotfix?: string }) => t(dp.hotfix ? T.patchHotfix : T.patchPlain).replace('{p}', dp.name).replace('{d}', (dp.hotfix ?? '').slice(0, 10));
  const [planHeld, setPlanHeld] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const [planOpen, setPlanOpen] = useState(() => Boolean(review.game_plan?.against_your_plan));
  useEffect(() => {
    setPlanHeld(false);
    setAsked(null);
  }, [matchId, review.hero]);
  useEffect(() => {
    setPlanOpen(Boolean(review.game_plan?.against_your_plan));
  }, [matchId, review.hero, review.plan, review.game_plan?.against_your_plan]);
  const [overview, setOverview] = useState<{ fights: Fight[]; duration: { t: number } | null; turning_fight?: { ref: string } | { none: true } | null } | null>(null);
  const [selectedFight, setSelectedFight] = useState<Fight | null>(null);
  const [selectedFightRec, setSelectedFightRec] = useState<{ ref: string; data: EvidenceRecord } | null>(null);
  const [replayFightOpen, setReplayFightOpen] = useState(false);
  const [moments, setMoments] = useState<{ read?: boolean; falls_by_my_part?: FallsByMyPart | null; fights_read?: number; fights_not_read?: number } | null>(null);
  const [proRefOpen, setProRefOpen] = useState(false);
  const [proRef, setProRef] = useState<EvidenceRecord | 'loading' | 'none' | null>(null);
  // Attribute the Focus Card to the scoreboard player's account when it matches one of the user's
  // bound accounts; avoid mis-attributing another player's or an anonymous seat's match to the
  // user's primary account. When no account is bound yet, fall back to a valid public seat ID.
  const hasRawSeatAccountId = playerAccountId != null && String(playerAccountId).trim() !== '';
  const seatAccountId = normalizePublicAccountId(playerAccountId);
  const isAnonymousSeat = hasRawSeatAccountId && seatAccountId == null;
  const resolvedAccountId = isAnonymousSeat
    ? null
    : seatAccountId && isMyAccount(seatAccountId, user)
      ? seatAccountId
      : seatAccountId && user.accounts.length > 0 && !isMyAccount(seatAccountId, user)
        ? null
        : user.primaryAccountId ?? seatAccountId;
  const pinnedFocus = useActiveFocus(resolvedAccountId ?? undefined);
  const focus = review.next_game_focus ?? null;
  const focusId = focus ? `${matchId}:${review.hero}:${focus.check_domain}` : null;
  const isFocusPinned = Boolean(focusId && pinnedFocus?.id === focusId);
  const togglePinFocus = () => {
    if (!focus || !focusId) return;
    if (isFocusPinned) {
      clearFocusCard(resolvedAccountId ?? undefined);
    } else {
      const canonicalRole = normalizeFocusRole(playerRole);
      const explicitSourceRole = typeof playerRole === 'string' && playerRole.trim()
        ? playerRole.trim()
        : canonicalRole;
      saveFocusCard({
        id: focusId,
        title: focus.title,
        cue: focus.cue,
        action: focus.action,
        why: focus.why,
        check_domain: focus.check_domain,
        fromMatch: Number(matchId) || review.match_id || 0,
        hero: review.hero,
        role: canonicalRole,
        source_role: explicitSourceRole,
        lang: review.lang ?? lang,
        accountId: resolvedAccountId,
        setAt: Date.now(),
      }, resolvedAccountId);
      trackEvent('focus_pinned', { matchId, lang, hero: review.hero, domain: focus.check_domain });
    }
  };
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
  useEffect(() => {
    if (!proRefOpen) { setProRef(null); return undefined; }
    let alive = true;
    setProRef('loading');
    fetchEvidence(matchId, review.hero, lang, `pro_items:${review.hero}`)
      .then((rec) => { if (alive) setProRef(rec); })
      .catch(() => { if (alive) setProRef('none'); });
    return () => { alive = false; };
  }, [proRefOpen, matchId, review.hero, lang]);

  const findings = Array.isArray(review.findings) ? review.findings.filter((f) => f && typeof f === 'object') : [];
  type Finding = DeepReview['findings'][number];
  const feedbackOf = (f: Finding, i: number) => feedback && <FindingFeedback key={`${i}:${f.title}:${feedback.focusKey ?? ''}`} matchId={matchId} hero={review.hero} lang={lang} plan={feedback.plan} focusFight={feedback.focusFight} focusKey={feedback.focusKey} model={feedback.model} version={feedback.version} index={i} title={f.title} />;
  const evidenceList = (items: DeepReview['findings'][number]['evidence']) => {
    const safe = Array.isArray(items) ? items.filter((e) => e && typeof e === 'object') : [];
    return safe.length > 0 ? <ul className="ag-evidence pz-ev-list">{safe.map((e, j) => <EvidenceCard key={j} matchId={matchId} hero={review.hero} lang={lang} item={e} onAsk={onAsk} onJumpTime={onJumpTime} disableMomentReplay={isDegraded} />)}</ul> : null;
  };
  const patch = review.data_patch && (review.data_patch.exact
    ? <p className="ag-patch">{t(T.patchExact).replace('{p}', patchName(review.data_patch))}{review.data_patch.known_from && T.patchFrom[review.data_patch.known_from] ? (lang === 'zh' ? `（${t(T.patchFrom[review.data_patch.known_from])}）` : ` (${t(T.patchFrom[review.data_patch.known_from])})`) : ''}</p>
    : /hotfix/.test(review.data_patch.reason ?? '')
      ? <p className="ag-patch is-unknown" role="note">{t(T.patchHotfixUnsure).replace('{p}', review.data_patch.name)}</p>
      : <p className="ag-patch is-unknown" role="note">{t(T.patchUnknown).replace('{p}', review.data_patch.name)}</p>);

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
  const hasCons = findings.length > 0;
  const hasChapters = orderedChapters.length > 0;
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
    if (!onJumpMap) return null;
    if (topic === 'laning') return { preset: '0-10', mode: 'path', label: t(T.mapLaning) };
    if (topic === 'midgame') return { preset: '10-20', mode: 'path', label: t(T.mapMidgame) };
    if (topic === 'vision_and_macro') return { preset: 'full', mode: 'heat', label: t(T.mapMacro) };
    return null;
  };

  const renderText = (text: string): React.ReactNode => {
    if (!onJumpTime || !text) return text;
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
          onClick={() => onJumpTime(seg.sec)}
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
    const info = heroByKey(key) as { nameEn?: string; nameZh?: string; nameRu?: string } | null;
    if (info) {
      if (lang === 'zh') return info.nameZh ?? info.nameEn ?? key;
      if (lang === 'ru') return info.nameRu ?? info.nameEn ?? key;
      return info.nameEn ?? key;
    }
    return key;
  };
  const blueprint = review.draft_blueprint && typeof review.draft_blueprint === 'object' ? review.draft_blueprint : null;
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

          {blueprint.teamfight_plan && (
            <div className="ag-bp-fight">
              <h3>{t(T.blueprintTeamfight)}</h3>
              <p>{renderText(blueprint.teamfight_plan)}</p>
            </div>
          )}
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
                            onClick={() => onJumpMap?.(mapAct.preset, mapAct.mode)}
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
                      {onJumpTime && (
                        <button
                          type="button"
                          className="ag-strip-act"
                          onClick={() => onJumpTime(activeFight.from)}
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
  const planFold = (review.game_plan || onPlan) && (
          <details
            className="ag-fold ag-plan"
            open={planOpen}
            onToggle={(e) => setPlanOpen(e.currentTarget.open)}
          >
            <summary>
              <h3>{t(T.plan)}</h3>
              {review.game_plan?.main_reason && review.game_plan.why && T.planReason[review.game_plan.main_reason] && (
                <span className={`ag-plan-summary-reason is-${review.game_plan.main_reason}`}>
                  {t(T.planReason[review.game_plan.main_reason])}
                </span>
              )}
            </summary>
            {review.game_plan && (
              <>
                {review.game_plan.against_your_plan && (
                  <dl className="ag-plan-parts">
                    <div className="ag-plan-yours">
                      <dt>{t(T.planYours)}{planByKey(review.plan ?? '') ? <span>{planByKey(review.plan ?? '')!.label[lang]}</span> : null}</dt>
                      <dd>{renderText(review.game_plan.against_your_plan)}</dd>
                    </div>
                  </dl>
                )}
                {review.game_plan.main_reason && review.game_plan.why && T.planReason[review.game_plan.main_reason] && (
                  <p className="ag-plan-why"><span className={`ag-plan-tag is-${review.game_plan.main_reason}`}>{t(T.planReason[review.game_plan.main_reason])}</span>{renderText(review.game_plan.why)}</p>
                )}
                {Array.isArray(review.game_plan.evidence) && review.game_plan.evidence.length > 0 && evidenceList(review.game_plan.evidence)}
              </>
            )}
            {onPlan && (
              <div className="ag-intent">
                <p>{t(T.intentAsk)}</p>
                <div className="ag-intent-row">{PLAN_INTENTS.map((p) => <button key={p.key} type="button" className="ag-btn" onClick={() => { const sent = onPlan(planQuestion(p.key, lang)!); setPlanHeld(!sent); if (sent) setAsked(p.key); }}>{p.label[lang]}</button>)}</div>
                {planHeld && <p className="ag-intent-note" role="status">{t(T.intentBusy)}</p>}
                {asked && onReplan && asked !== review.plan && planByKey(asked) && (
                  <p className="ag-intent-note">{t(T.replan).replace('{p}', planByKey(asked)!.label[lang]).replace('{t}', quick ? t(T.replanTime) : '')} <button type="button" className="ag-link" onClick={() => onReplan(asked)}>{t(T.replanGo)}</button></p>
                )}
              </div>
            )}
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

  // The poster layout: a few large cards, read one at a time. The page's poster carries the verdict, so the
  // document starts with what to practise. Every number below is one the overview record or the review holds;
  // what either lacks is left out.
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
  const scrollToFocus = () => document.getElementById('review-focus')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  /**
   * A card's big figure, when the review carries one for it: the number large, and what it is under it.
   * How large goes by how much there is to fit on a card's width: "7" and "16:48" at full size, "2,000 gold" smaller.
   */
  const figure = (headline: DeepReview['findings'][number]['headline']) => {
    if (!headline?.value || !headline.label) return null;
    const width = [...headline.value].reduce((n, ch) => n + (/[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1), 0);
    return <p className="pz-fig"><b data-size={width <= 5 ? 'l' : width <= 8 ? 'm' : 's'}>{headline.value}</b><span>{renderText(headline.label)}</span></p>;
  };
  return (
    <article className="ag-doc pz-doc" data-lang={lang}>
      {degradedNote}

      {focus && (
        <div className="pz-slip">
          <button type="button" className="pz-slip-main" onClick={scrollToFocus}>
            <small>{t(P.slipLabel)}</small>
            <strong>{focus.title}</strong>
          </button>
          <div className="pz-slip-acts">
            <button type="button" className={`pz-slip-pin${isFocusPinned ? ' is-pinned' : ''}`} aria-pressed={isFocusPinned} onClick={togglePinFocus}>
              {t(isFocusPinned ? P.pinned : P.pin)}
            </button>
            <button type="button" className="pz-slip-go" onClick={scrollToFocus}>{t(P.slipGo)}</button>
          </div>
        </div>
      )}

      {hasPros && (
        <section id="review-summary" className="pz-sec">
          <h2>{t(P.good)}</h2>
          <div className="pz-duo">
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

      {(fightStrip || reason) && (
        <section id="review-turn" className="pz-sec">
          <h2>{t(turnHead ? P.turnTitle : P.fightsTitle)}</h2>
          <div className="pz-turn pz-ink">
            {(turnHead || reason) && (
              <div className="pz-turn-say">
                {turnHead && <h3>{turnHead.map((part, i) => <span key={i}>{part}</span>)}</h3>}
                {turnHead && turnGold && <p className="pz-turn-gold">{turnGold}</p>}
                {reason && <p className="pz-turn-why"><span className="pz-pill">{t(T.planReason[reason.main_reason!])}</span>{renderText(reason.why!)}</p>}
              </div>
            )}
            {(fightStrip || presenceStrip) && <div className="pz-turn-strip">{fightStrip}{presenceStrip}</div>}
          </div>
        </section>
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
                onJumpTime={onJumpTime}
                isDegraded={isDegraded}
              />
            ))}
          </div>
        </section>
      )}

      {focus && (
        <section id="review-focus" className="pz-sec">
          <h2>{t(P.ticket)}</h2>
          <div className="pz-ticket">
            <h3>{renderText(focus.title)}</h3>
            <dl>
              <div><dt>{t(P.cue)}</dt><dd>{renderText(focus.cue)}</dd></div>
              <div><dt>{t(P.action)}</dt><dd>{renderText(focus.action)}</dd></div>
              <div><dt>{t(P.why)}</dt><dd>{renderText(focus.why)}</dd></div>
            </dl>
            <div className="pz-ticket-act">
              <button type="button" className={`pz-btn${isFocusPinned ? ' is-light' : ''}`} aria-pressed={isFocusPinned} onClick={togglePinFocus}>
                {t(isFocusPinned ? P.pinned : P.pin)}
              </button>
            </div>
          </div>
        </section>
      )}

      {board && (
        <section id="review-team" className="pz-sec">
          <h2>{t(P.ten)}</h2>
          {board}
        </section>
      )}

      <section id="review-whole" className="pz-sec">
        <h2>{t(P.whole)}</h2>
        {blueprintSection}
        {chaptersSection}
        {planFold}
        {!isDegraded && <CheckupCard matchId={matchId} hero={review.hero} lang={lang} />}
      </section>

      {trackMap && (
        <section id="review-map" className="pz-sec">
          <h2>{t(P.map)}</h2>
          {trackMap}
        </section>
      )}

      {blindSection}
      {share}
      {patch}
      {usageFooter}
    </article>
  );
};
