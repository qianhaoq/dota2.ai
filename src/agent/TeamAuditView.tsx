import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CoachReport } from '../coach/types';
import { SafeImg } from '../coach/ui';
import { trackEvent } from '../services/analytics';
import {
  fetchEvidence,
  type AgentHero,
  type EvidenceRecord,
  type TeamAuditEvidence,
  type TeamAuditPhaseId,
  type TeamAuditReport,
  type TeamAuditRequestedSide,
  type TeamAuditResponse,
  type TeamAuditSide,
  type TeamAuditTone,
} from './api';
import { FactionCrest } from './DotaIcons';
import { EvidenceRecordView } from './EvidenceCard';
import { MomentReplay } from './MomentReplay';
import { splitClockSegments } from './reviewShareCard';
import { formatTeamAuditShareCard, teamAuditShareUrl } from './teamAuditShare';
import type { Lang } from './useMatchReviewMachine';

type Tri = { en: string; zh: string; ru: string };

const COPY = {
  title: {
    en: 'Party Blame Audit',
    zh: '开黑抓战犯',
    ru: 'Разбор команды по этапам',
  },
  subtitle: {
    en: '3-Phase Replay Court: Laning / Midgame / Late Fights',
    zh: '对线 / 中期 / 关键团三阶段录像审案',
    ru: 'Разбор по реплею: лайнинг / мидгейм / поздние драки',
  },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы' },
  win: { en: 'Win', zh: '胜方', ru: 'Победа' },
  loss: { en: 'Loss', zh: '败方', ru: 'Поражение' },
  sideLabel: { en: 'Audited side', zh: '审案阵营', ru: 'Сторона разбора' },
  toneLabel: { en: 'Commentary tone', zh: '锐评风格', ru: 'Тон разбора' },
  toneSpicy: { en: 'Spicy Desk', zh: '锐评版', ru: 'Острый' },
  toneObjective: { en: 'Objective', zh: '客观版', ru: 'Объективный' },
  soloSwitch: { en: 'Solo Hero Review', zh: '切回单人复盘', ru: 'Личный разбор' },
  copyCard: { en: 'Copy Roast Card', zh: '复制群聊战报', ru: 'Копировать отчёт' },
  copiedCard: { en: 'Copied for chat!', zh: '已复制，快发群里', ru: 'Скопировано!' },
  manualShare: {
    en: 'Clipboard unavailable — copy this roast card:',
    zh: '剪贴板不可用，请手动复制这份战报：',
    ru: 'Буфер обмена недоступен — скопируйте этот отчёт:',
  },
  generateCta: { en: 'Run 3-Phase Party Audit', zh: '开始三阶段抓战犯', ru: 'Запустить разбор команды' },
  retryCta: { en: 'Try Again', zh: '重试审案', ru: 'Повторить' },
  generating: {
    en: 'Auditing all 5 heroes across Laning, Midgame & Late Fights…',
    zh: '正在调取全队 5 人三阶段录像证据并审案…',
    ru: 'Изучаем реплей всех 5 героев по трём этапам…',
  },
  cacheHint: {
    en: '5 teammates share 1 cached audit (~15s). Every number and clock is verified against the replay.',
    zh: '5 名开黑队友共享 1 份缓存审案（约 15 秒），所有时间点与数据均经录像强校验。',
    ru: 'Вся команда делит 1 кэшированный разбор (~15 сек). Все тайминги и числа сверены с реплеем.',
  },
  cachedBadge: {
    en: 'Shared team cache',
    zh: '全队共享缓存',
    ru: 'Общий кэш команды',
  },
  winnerUnknown: {
    en: 'The replay did not record which Ancient fell. Pick Radiant or Dire above to run the audit.',
    zh: '这份录像未记录哪方遗迹倒塌，请在上方手动选择天辉或夜魇开始审案。',
    ru: 'В реплее не записано, чей Трон упал. Выберите Силы Света или Силы Тьмы выше.',
  },
  noModel: {
    en: 'The review model is not configured right now.',
    zh: '当前未配置复盘模型，暂时无法审案。',
    ru: 'Модель разбора сейчас не настроена.',
  },
  failedMsg: {
    en: 'Could not complete the team audit right now. Please try again.',
    zh: '本次团队审案未能完成，请稍后重试。',
    ru: 'Не удалось завершить разбор команды. Попробуйте ещё раз.',
  },
  reversalEyebrow: {
    en: 'Match Turning Arcs',
    zh: '全局反差剧情',
    ru: 'Повороты матча',
  },
  phaseTitle: {
    laning: { en: 'Laning', zh: '对线期', ru: 'Лайнинг' },
    midgame: { en: 'Midgame Macro', zh: '中期运营', ru: 'Мидгейм' },
    late_fights: { en: 'Late Key Fights', zh: '后期关键团', ru: 'Поздние драки' },
  } as Record<TeamAuditPhaseId, Tri>,
  teamShared: {
    en: 'Teamwide / Shared Responsibility',
    zh: '全队分锅 / 整体问题',
    ru: 'Общая ответственность команды',
  },
  notReached: {
    en: 'Game ended before this phase',
    zh: '未进入该阶段',
    ru: 'Этап не достигнут',
  },
  redeemedTitle: {
    en: 'Played well / Redeemed',
    zh: '本阶段洗白 / 大腿',
    ru: 'Лучшие на этом этапе',
  },
  noCulprit: {
    en: 'No single culprit flagged for this phase.',
    zh: '本阶段未指向单一头号战犯。',
    ru: 'Единственный виновник на этом этапе не выделен.',
  },
  posPrefix: { en: 'Pos', zh: '', ru: 'Поз.' },
  posSuffix: { en: '', zh: '号位', ru: '' },
  inspectHero: { en: 'Solo review →', zh: '看个人复盘 →', ru: 'Личный разбор →' },
  evidenceOpen: { en: 'Inspect record', zh: '核查录像证据', ru: 'Открыть запись' },
  evidenceHide: { en: 'Hide record', zh: '收起证据', ru: 'Скрыть' },
  evidenceLoading: { en: 'Loading replay record…', zh: '正在调取录像原始记录…', ru: 'Загрузка записи…' },
  evidenceFailed: { en: 'Could not load this replay record.', zh: '未能加载该录像记录。', ru: 'Не удалось загрузить запись.' },
  jumpReplay: { en: 'Replay 2D map at {clock}', zh: '在 2D 沙盘回放 {clock}', ru: '2D-повтор на {clock}' },
  replayDrawerTitle: { en: '2D Replay Proof · {clock}', zh: '2D 录像对质 · {clock}', ru: '2D-повтор · {clock}' },
  close: { en: 'Close', zh: '关闭', ru: 'Закрыть' },
  blindSpots: { en: 'What replays cannot see', zh: '录像盲区（诚实边界）', ru: 'Что реплей не показывает' },
  checkedNote: {
    en: 'Every clock and number was checked against the parsed replay trace.',
    zh: '所有时间点与数据均已对照本局录像逐条核验。',
    ru: 'Все тайминги и числа проверены по разобранному реплею.',
  },
  droppedNote: {
    en: '{n} unsupported claim(s) removed.',
    zh: '已自动剔除 {n} 条缺乏录像依据的表述。',
    ru: 'Удалено неподтверждённых утверждений: {n}.',
  },
} as const;

const PHASE_NUM: Record<TeamAuditPhaseId, string> = {
  laning: '01',
  midgame: '02',
  late_fights: '03',
};

function parseClockSec(clock: string | undefined): number | null {
  if (!clock) return null;
  const segs = splitClockSegments(clock.trim());
  const first = segs.find((s) => s.kind === 'clock');
  return first && first.kind === 'clock' ? first.sec : null;
}

function refBadgeLabel(ref: string, lang: Lang): string {
  const [kind, , third] = ref.split(':');
  if (kind === 'death') return lang === 'zh' ? `阵亡 #${third ?? ''}` : lang === 'ru' ? `Смерть #${third ?? ''}` : `Death #${third ?? ''}`;
  if (kind === 'fight' || kind === 'fights') return lang === 'zh' ? `团战 #${third ?? ref.split(':')[1] ?? ''}` : lang === 'ru' ? `Драка #${third ?? ref.split(':')[1] ?? ''}` : `Fight #${third ?? ref.split(':')[1] ?? ''}`;
  if (kind === 'lane') return lang === 'zh' ? '对线数据' : lang === 'ru' ? 'Лайн' : 'Lane';
  if (kind === 'farm') return lang === 'zh' ? '刷钱/空转' : lang === 'ru' ? 'Фарм' : 'Farm';
  if (kind === 'item') return lang === 'zh' ? '装备时间' : lang === 'ru' ? 'Предмет' : 'Item';
  if (kind === 'macro') return lang === 'zh' ? '买活/宏观' : lang === 'ru' ? 'Макро' : 'Macro';
  if (kind === 'wards') return lang === 'zh' ? '眼位' : lang === 'ru' ? 'Варды' : 'Wards';
  if (kind === 'decision') return lang === 'zh' ? '团后决策' : lang === 'ru' ? 'Решение' : 'Decision';
  if (kind === 'sieges') return lang === 'zh' ? '推塔记录' : lang === 'ru' ? 'Осада' : 'Siege';
  if (kind === 'roshan') return lang === 'zh' ? '肉山记录' : lang === 'ru' ? 'Рошан' : 'Roshan';
  return ref;
}

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export interface TeamAuditViewProps {
  matchId: string;
  lang: Lang;
  roster: AgentHero[];
  board: CoachReport | null;
  side: TeamAuditRequestedSide;
  tone: TeamAuditTone;
  model?: string | null;
  modelConfigured: boolean;
  state: TeamAuditResponse | null;
  busy: boolean;
  error: string | null;
  onChangeSide: (side: TeamAuditSide) => void;
  onChangeTone: (tone: TeamAuditTone) => void;
  onRun: (refresh?: boolean) => void;
  onSwitchSolo: () => void;
  onInspectHero?: (heroKey: string) => void;
  onOpenEvidence?: (ref: string, refHero: string) => void;
  onJumpMoment?: (sec: number, heroKey: string, clock: string) => void;
}

export const TeamAuditView: React.FC<TeamAuditViewProps> = ({
  matchId,
  lang,
  roster,
  board,
  side,
  tone,
  model = null,
  modelConfigured,
  state,
  busy,
  error,
  onChangeSide,
  onChangeTone,
  onRun,
  onSwitchSolo,
  onInspectHero,
  onOpenEvidence,
  onJumpMoment,
}) => {
  const t = (b: Tri) => b[lang] ?? b.en;
  const audit: TeamAuditReport | null = state?.status === 'ready' ? state.audit : null;

  const radiantWin = typeof board?.match?.radiant_win === 'boolean' ? board.match.radiant_win : null;
  const resolvedSide: TeamAuditSide = audit?.side
    ?? (state && 'side' in state && (state.side === 'radiant' || state.side === 'dire') ? state.side : null)
    ?? (side === 'radiant' || side === 'dire' ? side : radiantWin === true ? 'dire' : 'radiant');

  const sideWon = (s: TeamAuditSide): boolean | null => {
    if (audit && audit.side === s && typeof audit.won === 'boolean') return audit.won;
    if (radiantWin != null) return s === 'radiant' ? radiantWin : !radiantWin;
    if (audit && audit.side !== s && typeof audit.won === 'boolean') return !audit.won;
    return null;
  };

  const heroImgOf = (heroKey: string): string | null => {
    const r = roster.find((h) => h.hero === heroKey);
    const pl = board?.players?.find((p) => (r?.hero_id != null && p.hero?.id === r.hero_id) || p.hero?.slug === heroKey);
    return pl?.hero?.img ?? null;
  };

  const heroNameOf = (heroKey: string): string => {
    const fromAudit = audit?.heroes?.find((h) => h.hero === heroKey);
    if (fromAudit) return fromAudit[lang] ?? fromAudit.en ?? heroKey;
    const fromRoster = roster.find((h) => h.hero === heroKey);
    if (fromRoster) return fromRoster[lang] ?? fromRoster.en ?? heroKey;
    return audit?.display_names?.[heroKey] ?? heroKey;
  };

  const sideRoster = useMemo(
    () => roster.filter((h) => h.team === resolvedSide),
    [roster, resolvedSide],
  );
  const fallbackAnchorHero = audit?.heroes?.[0]?.hero ?? sideRoster[0]?.hero ?? roster[0]?.hero ?? '';

  // Evidence accordion state: keyed by `${phase}|${culpritIdx}|${evIdx}|${ref}`
  const [openEvidenceKey, setOpenEvidenceKey] = useState<string | null>(null);
  const [evidenceRecords, setEvidenceRecords] = useState<Record<string, EvidenceRecord | 'loading' | 'error'>>({});

  // Active 2D MomentReplay panel state
  const [activeMoment, setActiveMoment] = useState<{ sec: number; hero: string; clock: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [manualShareText, setManualShareText] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  // Reset transient drawers when match / side / tone / lang changes
  useEffect(() => {
    setOpenEvidenceKey(null);
    setActiveMoment(null);
    setCopied(false);
    setManualShareText(null);
    if (copyTimer.current) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
  }, [matchId, resolvedSide, tone, lang]);

  const toggleEvidence = (key: string, ref: string, culpritHero: string) => {
    if (openEvidenceKey === key) {
      setOpenEvidenceKey(null);
      return;
    }
    setOpenEvidenceKey(key);
    const refHero = audit?.ref_heroes?.[ref] ?? culpritHero ?? fallbackAnchorHero;
    onOpenEvidence?.(ref, refHero);
    const cacheKey = `${matchId}|${refHero}|${lang}|${ref}`;
    if (evidenceRecords[cacheKey] && evidenceRecords[cacheKey] !== 'error') return;
    setEvidenceRecords((prev) => ({ ...prev, [cacheKey]: 'loading' }));
    fetchEvidence(matchId, refHero, lang, ref)
      .then((rec) => {
        setEvidenceRecords((prev) => ({ ...prev, [cacheKey]: rec }));
      })
      .catch(() => {
        setEvidenceRecords((prev) => ({ ...prev, [cacheKey]: 'error' }));
      });
  };

  const jumpToMoment = (sec: number, heroKey: string, clock: string) => {
    const targetHero = heroKey || fallbackAnchorHero;
    setActiveMoment({ sec, hero: targetHero, clock });
    onJumpMoment?.(sec, targetHero, clock);
    if (targetHero) trackEvent('moment_played', { matchId, lang, hero: targetHero });
  };

  const handleCopyShareCard = async () => {
    if (!audit) return;
    const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://dota2.ai';
    const url = teamAuditShareUrl(matchId, { side: audit.side, lang, tone: audit.tone, model, origin });
    const text = formatTeamAuditShareCard(audit, { matchId, lang, url, model });
    if (await copyText(text)) {
      setManualShareText(null);
      setCopied(true);
      trackEvent('team_audit_shared', { matchId, lang, side: audit.side, tone: audit.tone, method: 'copy' });
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2400);
      return;
    }
    setCopied(false);
    setManualShareText(text);
  };

  const renderProseWithClocks = (text: string, heroKey: string): React.ReactNode => {
    if (!text) return null;
    const parts = splitClockSegments(text);
    if (parts.length <= 1 && parts[0]?.kind !== 'clock') return text;
    return parts.map((seg, idx) => (
      seg.kind === 'clock' ? (
        <button
          key={idx}
          type="button"
          className="ag-clock-jump"
          title={t(COPY.jumpReplay).replace('{clock}', seg.text)}
          aria-label={t(COPY.jumpReplay).replace('{clock}', seg.text)}
          onClick={() => jumpToMoment(seg.sec, heroKey, seg.text)}
        >
          {seg.text}
        </button>
      ) : (
        <React.Fragment key={idx}>{seg.text}</React.Fragment>
      )
    ));
  };

  const renderEvidenceRow = (
    phaseId: TeamAuditPhaseId,
    culpritIdx: number,
    culpritHero: string,
    ev: TeamAuditEvidence,
    evIdx: number,
  ) => {
    const clockSec = parseClockSec(ev.clock);
    const primaryRef = ev.refs?.[0] ?? null;
    const rowKey = `${phaseId}|${culpritIdx}|${evIdx}|${primaryRef ?? ''}`;
    const isOpen = Boolean(primaryRef && openEvidenceKey === rowKey);
    const refHero = primaryRef ? (audit?.ref_heroes?.[primaryRef] ?? culpritHero ?? fallbackAnchorHero) : culpritHero;
    const cacheKey = primaryRef ? `${matchId}|${refHero}|${lang}|${primaryRef}` : '';
    const recState = cacheKey ? evidenceRecords[cacheKey] : undefined;

    return (
      <li key={rowKey} className={`ag-ta-ev${isOpen ? ' is-open' : ''}`}>
        <div className="ag-ta-ev-main">
          {ev.clock && (
            clockSec != null ? (
              <button
                type="button"
                className="ag-ta-clock-chip"
                title={t(COPY.jumpReplay).replace('{clock}', ev.clock)}
                aria-label={t(COPY.jumpReplay).replace('{clock}', ev.clock)}
                onClick={() => jumpToMoment(clockSec, culpritHero, ev.clock!)}
              >
                ▶ {ev.clock}
              </button>
            ) : (
              <time className="ag-ta-clock-chip is-static">{ev.clock}</time>
            )
          )}
          <span className="ag-ta-ev-fact">{renderProseWithClocks(ev.fact, culpritHero)}</span>
        </div>

        {Array.isArray(ev.refs) && ev.refs.length > 0 && (
          <div className="ag-ta-ev-chips">
            {ev.refs.map((ref) => {
              const refKey = `${phaseId}|${culpritIdx}|${evIdx}|${ref}`;
              const expanded = openEvidenceKey === refKey;
              return (
                <button
                  key={ref}
                  type="button"
                  className={`ag-ta-ref-chip${expanded ? ' is-open' : ''}`}
                  aria-expanded={expanded}
                  onClick={() => toggleEvidence(refKey, ref, culpritHero)}
                >
                  <span>{refBadgeLabel(ref, lang)}</span>
                  <span className="ag-ta-ref-action">{t(expanded ? COPY.evidenceHide : COPY.evidenceOpen)}</span>
                </button>
              );
            })}
          </div>
        )}

        {ev.refs?.map((ref) => {
          const refKey = `${phaseId}|${culpritIdx}|${evIdx}|${ref}`;
          if (openEvidenceKey !== refKey) return null;
          const rh = audit?.ref_heroes?.[ref] ?? culpritHero ?? fallbackAnchorHero;
          const ck = `${matchId}|${rh}|${lang}|${ref}`;
          const st = evidenceRecords[ck] ?? recState;
          return (
            <div key={`rec-${refKey}`} className="ag-ta-ev-record">
              {(!st || st === 'loading') && <p className="ag-none">{t(COPY.evidenceLoading)}</p>}
              {st === 'error' && <p className="ag-none">{t(COPY.evidenceFailed)}</p>}
              {st && st !== 'loading' && st !== 'error' && <EvidenceRecordView data={st} lang={lang} />}
            </div>
          );
        })}
      </li>
    );
  };

  return (
    <section className="ag-ta" aria-label={t(COPY.title)}>
      <header className="ag-ta-bar">
        <div className="ag-ta-bar-title">
          <div className="ag-ta-title-row">
            <h1>{t(COPY.title)}</h1>
            {state?.status === 'ready' && state.cached && (
              <span className="ag-ta-pill is-cache">{t(COPY.cachedBadge)}</span>
            )}
          </div>
          <p className="ag-ta-sub">{t(COPY.subtitle)}</p>
        </div>

        <div className="ag-ta-controls">
          <div className="ag-ta-seg" role="radiogroup" aria-label={t(COPY.sideLabel)}>
            {(['radiant', 'dire'] as const).map((s) => {
              const active = resolvedSide === s;
              const won = sideWon(s);
              return (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`ag-ta-seg-btn is-${s}${active ? ' is-active' : ''}`}
                  onClick={() => onChangeSide(s)}
                >
                  <FactionCrest side={s} size={12} />
                  <span>{t(COPY[s])}</span>
                  {won != null && (
                    <span className={`ag-ta-wl ${won ? 'is-win' : 'is-loss'}`}>
                      {t(won ? COPY.win : COPY.loss)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="ag-ta-seg" role="radiogroup" aria-label={t(COPY.toneLabel)}>
            {(['spicy', 'objective'] as const).map((tn) => (
              <button
                key={tn}
                type="button"
                role="radio"
                aria-checked={tone === tn}
                className={`ag-ta-seg-btn${tone === tn ? ' is-active' : ''}`}
                onClick={() => onChangeTone(tn)}
              >
                {t(tn === 'spicy' ? COPY.toneSpicy : COPY.toneObjective)}
              </button>
            ))}
          </div>

          <div className="ag-ta-actions">
            {audit && (
              <button
                type="button"
                className={`ag-btn ag-ta-share-btn${copied ? ' is-copied' : ''}`}
                onClick={() => void handleCopyShareCard()}
              >
                {t(copied ? COPY.copiedCard : COPY.copyCard)}
              </button>
            )}
            <button type="button" className="ag-btn" onClick={onSwitchSolo}>
              {t(COPY.soloSwitch)}
            </button>
          </div>
        </div>
      </header>

      {manualShareText && (
        <div className="ag-share-manual ag-ta-share-manual">
          <div className="ag-ta-share-manual-head">
            <label htmlFor={`ag-ta-manual-${matchId}`}>{t(COPY.manualShare)}</label>
            <button type="button" className="ag-link" onClick={() => setManualShareText(null)}>
              {t(COPY.close)}
            </button>
          </div>
          <textarea
            id={`ag-ta-manual-${matchId}`}
            readOnly
            rows={6}
            value={manualShareText}
            onFocus={(e) => e.currentTarget.select()}
            autoFocus
          />
        </div>
      )}

      {error && <p className="ag-warn ag-ta-alert" role="alert">{error}</p>}

      {state?.status === 'winner_unknown' && !audit && (
        <div className="ag-ta-empty">
          <p>{t(COPY.winnerUnknown)}</p>
        </div>
      )}

      {(busy || state?.status === 'running') && !audit && (
        <div className="ag-ta-empty ag-ta-loading" role="status">
          <p className="ag-pulse">{t(COPY.generating)}</p>
          <p className="ag-ta-hint">{t(COPY.cacheHint)}</p>
        </div>
      )}

      {!busy && !audit && state?.status !== 'running' && state?.status !== 'winner_unknown' && (
        <div className="ag-ta-empty">
          {sideRoster.length > 0 && (
            <ul className="ag-ta-roster-preview" aria-label={t(COPY[resolvedSide])}>
              {sideRoster.map((h) => {
                const img = heroImgOf(h.hero);
                return (
                  <li key={h.hero} className="ag-ta-roster-item">
                    {img
                      ? <SafeImg src={img} alt="" className="ag-portrait" />
                      : <span className="ag-portrait ag-portrait--blank" aria-hidden="true" />}
                    <span>{heroNameOf(h.hero)}</span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="ag-ta-hint">{t(COPY.cacheHint)}</p>
          {state?.status === 'failed' && <p className="ag-warn" role="alert">{t(COPY.failedMsg)}</p>}
          {!modelConfigured ? (
            <p className="ag-warn">{t(COPY.noModel)}</p>
          ) : (
            <button
              type="button"
              className="ag-btn is-primary"
              onClick={() => onRun(false)}
              disabled={busy}
            >
              {t(state?.status === 'failed' ? COPY.retryCta : COPY.generateCta)}
            </button>
          )}
        </div>
      )}

      {audit && (
        <>
          <article className={`ag-ta-verdict is-${audit.side}`}>
            <div className="ag-ta-verdict-meta">
              <span className={`ag-team is-${audit.side}`}>
                <FactionCrest side={audit.side} size={12} />
                {t(COPY[audit.side])}
              </span>
              {typeof audit.won === 'boolean' && (
                <span className={`ag-result-pill ${audit.won ? 'is-win' : 'is-loss'}`}>
                  {t(audit.won ? COPY.win : COPY.loss)}
                </span>
              )}
              {audit.duration_clock && <span className="ag-banner-meta-pill">{audit.duration_clock}</span>}
            </div>
            <h2 className="ag-ta-headline">{renderProseWithClocks(audit.headline, fallbackAnchorHero)}</h2>

            {audit.reversal_arcs.length > 0 && (
              <div className="ag-ta-arcs" aria-label={t(COPY.reversalEyebrow)}>
                <p className="ag-ta-arcs-eyebrow">{t(COPY.reversalEyebrow)}</p>
                <div className="ag-ta-arcs-grid">
                  {audit.reversal_arcs.map((arc, idx) => {
                    const img = heroImgOf(arc.hero);
                    return (
                      <div key={`${arc.hero}-${idx}`} className="ag-ta-arc-card">
                        <div className="ag-ta-arc-head">
                          {img
                            ? <SafeImg src={img} alt="" className="ag-portrait ag-ta-portrait-sm" />
                            : <span className="ag-portrait ag-ta-portrait-sm ag-portrait--blank" aria-hidden="true" />}
                          <div>
                            <div className="ag-ta-arc-title">
                              <strong>{heroNameOf(arc.hero)}</strong>
                              <span className="ag-ta-arc-tag">{arc.arc_label}</span>
                            </div>
                            <span className="ag-ta-arc-span">
                              {t(COPY.phaseTitle[arc.from_phase])} → {t(COPY.phaseTitle[arc.to_phase])}
                            </span>
                          </div>
                        </div>
                        <p className="ag-ta-arc-summary">{renderProseWithClocks(arc.summary, arc.hero)}</p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </article>

          {activeMoment && (
            <aside className="ag-ta-moment-drawer" aria-label={t(COPY.replayDrawerTitle).replace('{clock}', activeMoment.clock)}>
              <div className="ag-ta-moment-head">
                <strong>{t(COPY.replayDrawerTitle).replace('{clock}', activeMoment.clock)}</strong>
                <button type="button" className="ag-link" onClick={() => setActiveMoment(null)}>
                  {t(COPY.close)}
                </button>
              </div>
              <MomentReplay
                key={`${matchId}|${activeMoment.hero}|${activeMoment.sec}`}
                matchId={matchId}
                hero={activeMoment.hero}
                lang={lang}
                t={activeMoment.sec}
              />
            </aside>
          )}

          <div className="ag-ta-phases">
            {audit.phases.map((phase) => (
              <article key={phase.phase} className={`ag-ta-phase${phase.status === 'not_reached' ? ' is-unreached' : ''}`}>
                <header className="ag-ta-phase-head">
                  <div className="ag-ta-phase-id">
                    <span className="ag-ta-phase-num">{PHASE_NUM[phase.phase]}</span>
                    <div>
                      <h3>{t(COPY.phaseTitle[phase.phase])}</h3>
                      {phase.window && <span className="ag-ta-phase-window">{phase.window}</span>}
                    </div>
                  </div>
                  <div className="ag-ta-phase-badges">
                    {phase.status === 'not_reached' && (
                      <span className="ag-ta-pill is-muted">{t(COPY.notReached)}</span>
                    )}
                    {phase.status === 'ok' && phase.team_shared && (
                      <span className="ag-ta-pill is-shared">{t(COPY.teamShared)}</span>
                    )}
                  </div>
                </header>

                {phase.phase_summary && (
                  <p className="ag-ta-phase-summary">
                    {renderProseWithClocks(phase.phase_summary, phase.culprits[0]?.hero ?? fallbackAnchorHero)}
                  </p>
                )}

                {phase.status === 'ok' && phase.culprits.length > 0 && (
                  <div className="ag-ta-culprits">
                    {phase.culprits.map((c, ci) => {
                      const img = heroImgOf(c.hero);
                      const posText = c.position != null
                        ? `${t(COPY.posPrefix)}${t(COPY.posPrefix) ? ' ' : ''}${c.position}${t(COPY.posSuffix)}`
                        : null;
                      return (
                        <div key={`${c.hero}-${ci}`} className="ag-ta-culprit">
                          <div className="ag-ta-culprit-head">
                            <div className="ag-ta-culprit-ident">
                              {img
                                ? <SafeImg src={img} alt="" className="ag-portrait" />
                                : <span className="ag-portrait ag-portrait--blank" aria-hidden="true" />}
                              <div>
                                <div className="ag-ta-culprit-name-row">
                                  <strong>{heroNameOf(c.hero)}</strong>
                                  {posText && <span className="ag-ta-pos">{posText}</span>}
                                  <span className="ag-ta-tag">{c.tag}</span>
                                </div>
                              </div>
                            </div>
                            {onInspectHero && (
                              <button
                                type="button"
                                className="ag-link ag-ta-solo-link"
                                onClick={() => onInspectHero(c.hero)}
                              >
                                {t(COPY.inspectHero)}
                              </button>
                            )}
                          </div>

                          <p className="ag-ta-roast">{renderProseWithClocks(c.roast, c.hero)}</p>

                          {Array.isArray(c.evidence) && c.evidence.length > 0 && (
                            <ul className="ag-ta-ev-list">
                              {c.evidence.map((ev, ei) => renderEvidenceRow(phase.phase, ci, c.hero, ev, ei))}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {phase.status === 'ok' && phase.culprits.length === 0 && !phase.team_shared && (
                  <p className="ag-ta-none">{t(COPY.noCulprit)}</p>
                )}

                {phase.status === 'ok' && phase.redeemed.length > 0 && (
                  <div className="ag-ta-redeemed">
                    <p className="ag-ta-redeemed-label">★ {t(COPY.redeemedTitle)}</p>
                    <ul className="ag-ta-redeemed-list">
                      {phase.redeemed.map((r, ri) => {
                        const img = heroImgOf(r.hero);
                        return (
                          <li key={`${r.hero}-${ri}`} className="ag-ta-redeemed-item">
                            {img
                              ? <SafeImg src={img} alt="" className="ag-portrait ag-ta-portrait-xs" />
                              : <span className="ag-portrait ag-ta-portrait-xs ag-portrait--blank" aria-hidden="true" />}
                            <div>
                              <strong>{heroNameOf(r.hero)}</strong>
                              <span> — {renderProseWithClocks(r.note, r.hero)}</span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </article>
            ))}
          </div>

          {audit.blind_spots.length > 0 && (
            <footer className="ag-ta-footer">
              <div className="ag-ta-blindspots">
                <h4>{t(COPY.blindSpots)}</h4>
                <ul>
                  {audit.blind_spots.map((spot, idx) => <li key={idx}>{spot}</li>)}
                </ul>
              </div>
              <p className="ag-checked">
                {t(COPY.checkedNote)}
                {state?.status === 'ready' && (state.verification?.dropped ?? 0) > 0
                  ? ` ${t(COPY.droppedNote).replace('{n}', String(state.verification!.dropped))}`
                  : ''}
              </p>
            </footer>
          )}
        </>
      )}
    </section>
  );
};
