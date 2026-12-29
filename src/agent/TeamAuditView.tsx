import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CoachReport } from '../coach/types';
import { SafeImg } from '../coach/ui';
import { LimitNotice, type Limit } from '../coach/ModelLimit';
import { shareOrigin } from '../runtime/dota2aiRuntime';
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
  type ToolStep,
} from './api';
import { FactionCrest } from './DotaIcons';
import { EvidenceRecordView } from './EvidenceCard';
import { MomentReplay } from './MomentReplay';
import { splitClockSegments } from './reviewShareCard';
import { formatTeamAuditShareCard, teamAuditShareUrl } from './teamAuditShare';
import type { Lang } from './useMatchReviewMachine';

type Tri = Record<Lang, string>;

const COPY = {
  title: {
    en: 'Party Match Recap',
    zh: '开黑复盘局',
    ru: 'Командный разбор',
    es: 'Resumen de equipo',
  },
  subtitle: {
    en: '3-Phase Replay Desk: Laning / Midgame / Late Fights',
    zh: '对线 / 中期 / 关键团 · 三幕名场面复盘',
    ru: 'Разбор по реплею: лайнинг / мидгейм / поздние драки',
    es: 'Mesa de análisis en 3 fases: Líneas / Juego medio / Peleas tardías',
  },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света', es: 'Radiant' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы', es: 'Dire' },
  win: { en: 'Win', zh: '胜方', ru: 'Победа', es: 'Victoria' },
  loss: { en: 'Loss', zh: '败方', ru: 'Поражение', es: 'Derrota' },
  sideLabel: { en: 'Team side', zh: '复盘阵营', ru: 'Сторона разбора', es: 'Bando del equipo' },
  toneLabel: { en: 'Desk style', zh: '解说画风', ru: 'Стиль подачи', es: 'Estilo de análisis' },
  toneSpicy: { en: 'Banter Desk', zh: '段子解说版', ru: 'С юмором', es: 'Con humor' },
  toneObjective: { en: 'Analyst Desk', zh: '冷静复盘版', ru: 'Спокойный', es: 'Analítico' },
  soloSwitch: { en: 'Solo Hero Review', zh: '切回单人复盘', ru: 'Личный разбор', es: 'Análisis individual' },
  copyCard: { en: 'Copy Party Card', zh: '复制群聊花絮卡', ru: 'Копировать отчёт', es: 'Copiar tarjeta de grupo' },
  copiedCard: { en: 'Copied for chat!', zh: '已复制，快发群里', ru: 'Скопировано!', es: '¡Copiada para el chat!' },
  manualShare: {
    en: 'Clipboard unavailable — copy this party recap card:',
    zh: '剪贴板不可用，请手动复制这份群聊花絮卡：',
    ru: 'Буфер обмена недоступен — скопируйте этот отчёт:',
    es: 'Portapapeles no disponible — copia esta tarjeta de resumen:',
  },
  generateCta: { en: 'Run 3-Phase Party Recap', zh: '开启三阶段开黑复盘', ru: 'Запустить командный разбор', es: 'Ejecutar resumen en 3 fases' },
  retryCta: { en: 'Try Again', zh: '重新复盘', ru: 'Повторить', es: 'Intentar de nuevo' },
  generating: {
    en: 'Reviewing all 5 heroes across Laning, Midgame & Late Fights…',
    zh: '正在翻看 5 人三阶段录像整理名场面…',
    ru: 'Изучаем реплей всех 5 героев по трём этапам…',
    es: 'Revisando a los 5 héroes en líneas, juego medio y peleas tardías…',
  },
  cacheHint: {
    en: '5 teammates share 1 cached recap (~15s). Every number and clock is verified against the replay.',
    zh: '5 名开黑队友共享 1 份缓存复盘（约 15 秒），所有时间点与数据均经录像强校验。',
    ru: 'Вся команда делит 1 кэшированный разбор (~15 сек). Все тайминги и числа сверены с реплеем.',
    es: 'Los 5 compañeros comparten 1 resumen en caché (~15 s). Cada dato y minuto está verificado en la repetición.',
  },
  cachedBadge: {
    en: 'Shared team cache',
    zh: '全队共享缓存',
    ru: 'Общий кэш команды',
    es: 'Caché compartida del equipo',
  },
  winnerUnknown: {
    en: 'The replay did not record which Ancient fell. Pick Radiant or Dire above to run the recap.',
    zh: '这份录像未记录哪方遗迹倒塌，请在上方手动选择天辉或夜魇开始复盘。',
    ru: 'В реплее не записано, чей Трон упал. Выберите Силы Света или Силы Тьмы выше.',
    es: 'La repetición no registró qué Ancestro cayó. Elige Radiant o Dire arriba para ejecutar el resumen.',
  },
  noModel: {
    en: 'The review model is not configured right now.',
    zh: '当前未配置复盘模型，暂时无法生成复盘。',
    ru: 'Модель разбора сейчас не настроена.',
    es: 'El modelo de análisis no está configurado ahora mismo.',
  },
  failedMsg: {
    en: 'Could not complete the party recap right now. Please try again.',
    zh: '本次开黑复盘未能完成，请稍后重试。',
    ru: 'Не удалось завершить командный разбор. Попробуйте ещё раз.',
    es: 'No se pudo completar el resumen de equipo ahora mismo. Inténtalo de nuevo.',
  },
  unavailableMsg: {
    en: 'Party recap service is temporarily unavailable right now. Please try again shortly.',
    zh: '开黑复盘服务暂时不可用，请稍后重试。',
    ru: 'Сервис командного разбора временно недоступен. Попробуйте чуть позже.',
    es: 'El servicio de resumen de equipo no está disponible temporalmente. Inténtalo de nuevo en un momento.',
  },
  reversalEyebrow: {
    en: 'Match Turning Arcs',
    zh: '全局反差剧情',
    ru: 'Повороты матча',
    es: 'Giros de la partida',
  },
  phaseTitle: {
    laning: { en: 'Laning', zh: '对线期', ru: 'Лайнинг', es: 'Fase de líneas' },
    midgame: { en: 'Midgame Macro', zh: '中期运营', ru: 'Мидгейм', es: 'Macro de juego medio' },
    late_fights: { en: 'Late Key Fights', zh: '后期关键团', ru: 'Поздние драки', es: 'Peleas clave tardías' },
  } as Record<TeamAuditPhaseId, Tri>,
  teamShared: {
    en: 'Team Rhythm / Draft',
    zh: '团队配合 / 阵容节奏',
    ru: 'Командный ритм / драфт',
    es: 'Ritmo de equipo / Draft',
  },
  notReached: {
    en: 'Game ended before this phase',
    zh: '未进入该阶段',
    ru: 'Этап не достигнут',
    es: 'La partida terminó antes de esta fase',
  },
  redeemedTitle: {
    en: 'Stage Standouts',
    zh: '本段稳健大腿',
    ru: 'Лучшие на этом этапе',
    es: 'Destacados de la fase',
  },
  couldImproveLabel: {
    en: 'One spot to tighten',
    zh: '可优化细节',
    ru: 'Что можно улучшить',
    es: 'Detalle a pulir',
  },
  noCulprit: {
    en: 'No single standout misstep in this phase.',
    zh: '本段整体平稳，没有明显单点名场面。',
    ru: 'На этом этапе явных провалов у отдельных героев не выделено.',
    es: 'Sin un fallo individual destacado en esta fase.',
  },
  posPrefix: { en: 'Pos', zh: '', ru: 'Поз.', es: 'Pos.' },
  posSuffix: { en: '', zh: '号位', ru: '', es: '' },
  inspectHero: { en: 'Solo review →', zh: '看个人复盘 →', ru: 'Личный разбор →', es: 'Análisis individual →' },
  askCoach: { en: 'Ask coach', zh: '问教练', ru: 'Спросить тренера', es: 'Preguntar al coach' },
  degradedNote: {
    en: 'OpenDota parsed match data only (Valve .dem replay expired) — 2D map replay and 1 Hz spell cooldowns are unavailable.',
    zh: '当前仅基于 OpenDota 解析数据（Valve .dem 录像已过期），不含 2D 沙盘回放与逐秒技能冷却。',
    ru: 'Только разобранные данные OpenDota (реплей Valve .dem истёк) — 2D-повтор и посекундные перезарядки недоступны.',
    es: 'Solo datos analizados de OpenDota (repetición .dem caducada): sin repetición 2D ni enfriamientos por segundo.',
  },
  stepInspectFight: { en: 'Replaying fight #{n}…', zh: '正在复核第 {n} 波团战时间线…', ru: 'Проверяем драку #{n}…', es: 'Revisando pelea #{n}…' },
  stepInspectDeath: { en: 'Checking {hero} death #{n}…', zh: '正在核查 {hero} 第 {n} 次阵亡上下文…', ru: 'Проверяем смерть #{n} ({hero})…', es: 'Revisando muerte #{n} de {hero}…' },
  stepInspectState: { en: 'Checking 10-hero snapshot at {clock}…', zh: '正在查看 {clock} 全场 10 人状态…', ru: 'Проверяем позиции 10 героев на {clock}…', es: 'Revisando estado de 10 héroes en {clock}…' },
  stepInspectOdRef: { en: 'Opening OpenDota record {ref}…', zh: '正在调取 OpenDota 对局记录 {ref}…', ru: 'Открываем запись OpenDota {ref}…', es: 'Abriendo registro de OpenDota {ref}…' },
  stepMechanics: { en: 'Verifying Dota 2 mechanics & rules…', zh: '正在核查 Dota 2 机制与规则…', ru: 'Проверяем механики Dota 2…', es: 'Verificando mecánicas de Dota 2…' },
  stepGeneric: { en: 'Checking replay facts…', zh: '正在核对录像事实…', ru: 'Проверяем факты реплея…', es: 'Comprobando hechos de la repetición…' },
  evidenceOpen: { en: 'View replay log', zh: '看录像记录', ru: 'Открыть запись', es: 'Ver registro' },
  evidenceHide: { en: 'Hide log', zh: '收起记录', ru: 'Скрыть', es: 'Ocultar registro' },
  evidenceLoading: { en: 'Loading replay record…', zh: '正在调取录像原始记录…', ru: 'Загрузка записи…', es: 'Cargando registro de repetición…' },
  evidenceFailed: { en: 'Could not load this replay record.', zh: '未能加载该录像记录。', ru: 'Не удалось загрузить запись.', es: 'No se pudo cargar este registro de repetición.' },
  jumpReplay: { en: 'Replay 2D map at {clock}', zh: '在 2D 沙盘回放 {clock}', ru: '2D-повтор на {clock}', es: 'Repetir mapa 2D en {clock}' },
  replayDrawerTitle: { en: '2D Replay · {clock}', zh: '2D 沙盘回放 · {clock}', ru: '2D-повтор · {clock}', es: 'Repetición 2D · {clock}' },
  close: { en: 'Close', zh: '关闭', ru: 'Закрыть', es: 'Cerrar' },
  blindSpots: { en: 'What replays cannot see', zh: '录像盲区（诚实边界）', ru: 'Что реплей не показывает', es: 'Lo que las repeticiones no pueden ver' },
  checkedNote: {
    en: 'Every clock and number was checked against the parsed replay trace.',
    zh: '所有时间点与数据均已对照本局录像逐条核验。',
    ru: 'Все тайминги и числа проверены по разобранному реплею.',
    es: 'Cada minuto y cifra se comprobó contra la repetición analizada.',
  },
  droppedNote: {
    en: '{n} unsupported claim(s) removed.',
    zh: '已自动剔除 {n} 条缺乏录像依据的表述。',
    ru: 'Удалено неподтверждённых утверждений: {n}.',
    es: 'Se eliminaron {n} afirmación(es) sin respaldo.',
  },
} as const;

function parseClockSec(clock: string | undefined): number | null {
  if (!clock) return null;
  const segs = splitClockSegments(clock.trim());
  const first = segs.find((s) => s.kind === 'clock');
  return first && first.kind === 'clock' ? first.sec : null;
}

function refBadgeLabel(ref: string, lang: Lang): string {
  const [kind, , third] = ref.split(':');
  if (kind === 'death') return lang === 'zh' ? `阵亡 #${third ?? ''}` : lang === 'ru' ? `Смерть #${third ?? ''}` : lang === 'es' ? `Muerte #${third ?? ''}` : `Death #${third ?? ''}`;
  if (kind === 'fight' || kind === 'fights') return lang === 'zh' ? `团战 #${third ?? ref.split(':')[1] ?? ''}` : lang === 'ru' ? `Драка #${third ?? ref.split(':')[1] ?? ''}` : lang === 'es' ? `Pelea #${third ?? ref.split(':')[1] ?? ''}` : `Fight #${third ?? ref.split(':')[1] ?? ''}`;
  if (kind === 'lane') return lang === 'zh' ? '对线数据' : lang === 'ru' ? 'Лайн' : lang === 'es' ? 'Línea' : 'Lane';
  if (kind === 'farm') return lang === 'zh' ? '刷钱/空转' : lang === 'ru' ? 'Фарм' : lang === 'es' ? 'Farmeo' : 'Farm';
  if (kind === 'item') return lang === 'zh' ? '装备时间' : lang === 'ru' ? 'Предмет' : lang === 'es' ? 'Objeto' : 'Item';
  if (kind === 'macro') return lang === 'zh' ? '买活/宏观' : lang === 'ru' ? 'Макро' : lang === 'es' ? 'Macro' : 'Macro';
  if (kind === 'wards') return lang === 'zh' ? '眼位' : lang === 'ru' ? 'Варды' : lang === 'es' ? 'Wards' : 'Wards';
  if (kind === 'decision') return lang === 'zh' ? '团后决策' : lang === 'ru' ? 'Решение' : lang === 'es' ? 'Decisión' : 'Decision';
  if (kind === 'sieges') return lang === 'zh' ? '推塔记录' : lang === 'ru' ? 'Осада' : lang === 'es' ? 'Asedio' : 'Siege';
  if (kind === 'roshan') return lang === 'zh' ? '肉山记录' : lang === 'ru' ? 'Рошан' : lang === 'es' ? 'Roshan' : 'Roshan';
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
  byokReady?: boolean;
  degraded?: boolean;
  steps?: ToolStep[];
  state: TeamAuditResponse | null;
  busy: boolean;
  error: string | Limit | null;
  onChangeSide: (side: TeamAuditSide) => void;
  onChangeTone: (tone: TeamAuditTone) => void;
  onRun: (refresh?: boolean) => void;
  onSwitchSolo: () => void;
  onInspectHero?: (heroKey: string) => void;
  onAskCulprit?: (heroKey: string, label: string, refs: string[]) => void;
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
  byokReady = false,
  degraded = false,
  steps = [],
  state,
  busy,
  error,
  onChangeSide,
  onChangeTone,
  onRun,
  onSwitchSolo,
  onInspectHero,
  onAskCulprit,
  onOpenEvidence,
  onJumpMoment,
}) => {
  const t = (b: Tri) => b[lang] ?? b.en;
  const audit: TeamAuditReport | null = state?.status === 'ready' ? state.audit : null;
  const isDegraded = degraded || audit?.source_mode === 'opendota_parsed_only' || (state && 'source_mode' in state && state.source_mode === 'opendota_parsed_only');
  const canGenerate = modelConfigured || byokReady;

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
  const activeMatchRef = useRef(matchId);
  activeMatchRef.current = matchId;

  // Active 2D MomentReplay panel state
  const [activeMoment, setActiveMoment] = useState<{ sec: number; hero: string; clock: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [manualShareText, setManualShareText] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  // Clear evidence cache when navigating to a different match so records do not accumulate unboundedly.
  useEffect(() => {
    setEvidenceRecords({});
  }, [matchId]);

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
    const reqMatch = matchId;
    fetchEvidence(matchId, refHero, lang, ref)
      .then((rec) => {
        if (activeMatchRef.current !== reqMatch) return;
        setEvidenceRecords((prev) => ({ ...prev, [cacheKey]: rec }));
      })
      .catch(() => {
        if (activeMatchRef.current !== reqMatch) return;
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
    const origin = shareOrigin();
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

  const formatStep = (step: ToolStep): string => {
    const args = step.args ?? {};
    if (step.tool === 'inspect_fight' && args.fight_index != null) {
      return t(COPY.stepInspectFight).replace('{n}', String(args.fight_index));
    }
    if (step.tool === 'inspect_death' && args.hero && args.index != null) {
      return t(COPY.stepInspectDeath)
        .replace('{hero}', heroNameOf(String(args.hero)))
        .replace('{n}', String(args.index));
    }
    if (step.tool === 'inspect_state' && typeof args.t === 'number') {
      const s = Math.max(0, Math.round(args.t));
      const clock = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      return t(COPY.stepInspectState).replace('{clock}', clock);
    }
    if (step.tool === 'inspect_od_ref' && args.ref) {
      return t(COPY.stepInspectOdRef).replace('{ref}', String(args.ref));
    }
    if (step.tool === 'mechanics_lookup') {
      return t(COPY.stepMechanics);
    }
    return t(COPY.stepGeneric);
  };

  const renderProseWithClocks = (text: string, heroKey: string): React.ReactNode => {
    if (!text) return null;
    if (isDegraded) return text;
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
    rowScope: string,
    culpritHero: string,
    ev: TeamAuditEvidence,
    evIdx: number,
  ) => {
    const clockSec = parseClockSec(ev.clock);
    const primaryRef = ev.refs?.[0] ?? null;
    const rowKey = `${phaseId}|${rowScope}|${evIdx}|${primaryRef ?? ''}`;
    const isOpen = Boolean(primaryRef && openEvidenceKey === rowKey);
    const refHero = primaryRef ? (audit?.ref_heroes?.[primaryRef] ?? culpritHero ?? fallbackAnchorHero) : culpritHero;
    const cacheKey = primaryRef ? `${matchId}|${refHero}|${lang}|${primaryRef}` : '';
    const recState = cacheKey ? evidenceRecords[cacheKey] : undefined;

    return (
      <li key={rowKey} className={`ag-ta-ev${isOpen ? ' is-open' : ''}`}>
        <div className="ag-ta-ev-main">
          {ev.clock && (
            clockSec != null && !isDegraded ? (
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
              const refKey = `${phaseId}|${rowScope}|${evIdx}|${ref}`;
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
          const refKey = `${phaseId}|${rowScope}|${evIdx}|${ref}`;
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

      {isDegraded && (
        <p className="ag-ta-degraded-note" role="note">{t(COPY.degradedNote)}</p>
      )}

      {error && (typeof error==='string' ? <p className="ag-warn ag-ta-alert" role="alert">{error}</p>
        : <LimitNotice limit={error} scope="team" lang={lang}/>)}

      {state?.status === 'winner_unknown' && !audit && (
        <div className="ag-ta-empty">
          <p>{t(COPY.winnerUnknown)}</p>
        </div>
      )}

      {(busy || state?.status === 'running') && !audit && (
        <div className="ag-ta-empty ag-ta-loading" role="status">
          <p className="ag-pulse">{t(COPY.generating)}</p>
          {steps.length > 0 && (
            <ul className="ag-ta-steps" aria-live="polite">
              {steps.slice(-4).map((st, idx, arr) => (
                <li key={`${st.tool}-${idx}`} className={`ag-ta-step${idx === arr.length - 1 ? ' is-latest' : ''}`}>
                  <span>{formatStep(st)}</span>
                </li>
              ))}
            </ul>
          )}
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
          {!error && state?.status === 'failed' && <p className="ag-warn" role="alert">{t(COPY.failedMsg)}</p>}
          {!error && state?.status === 'unavailable' && <p className="ag-warn" role="alert">{t(COPY.unavailableMsg)}</p>}
          {!canGenerate ? (
            <p className="ag-warn">{t(COPY.noModel)}</p>
          ) : (
            <button
              type="button"
              className="ag-btn is-primary"
              onClick={() => onRun(false)}
              disabled={busy}
            >
              {t(state?.status === 'failed' || state?.status === 'unavailable' ? COPY.retryCta : COPY.generateCta)}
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
                              {COPY.phaseTitle[arc.from_phase] ? t(COPY.phaseTitle[arc.from_phase]) : arc.from_phase} → {COPY.phaseTitle[arc.to_phase] ? t(COPY.phaseTitle[arc.to_phase]) : arc.to_phase}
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
                    <div>
                      <h3>{COPY.phaseTitle[phase.phase] ? t(COPY.phaseTitle[phase.phase]) : phase.phase}</h3>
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
                            {(onInspectHero || onAskCulprit) && (
                              <div className="ag-ta-culprit-actions">
                                {onAskCulprit && (
                                  <button
                                    type="button"
                                    className="ag-link ag-ta-ask-link"
                                    onClick={() => {
                                      const refs = (c.evidence ?? []).flatMap((e) => e.refs ?? []).slice(0, 3);
                                      onAskCulprit(c.hero, `${heroNameOf(c.hero)} · ${c.tag}`, refs);
                                    }}
                                  >
                                    {t(COPY.askCoach)}
                                  </button>
                                )}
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
                            )}
                          </div>

                          <p className="ag-ta-roast">{renderProseWithClocks(c.roast, c.hero)}</p>

                          {Array.isArray(c.evidence) && c.evidence.length > 0 && (
                            <ul className="ag-ta-ev-list">
                              {c.evidence.map((ev, ei) => renderEvidenceRow(phase.phase, `c-${ci}`, c.hero, ev, ei))}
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
                            <div className="ag-ta-redeemed-row">
                              <div className="ag-ta-redeemed-main">
                                {img
                                  ? <SafeImg src={img} alt="" className="ag-portrait ag-ta-portrait-xs" />
                                  : <span className="ag-portrait ag-ta-portrait-xs ag-portrait--blank" aria-hidden="true" />}
                                <div>
                                  <strong>{heroNameOf(r.hero)}</strong>
                                  <span> — {renderProseWithClocks(r.note, r.hero)}</span>
                                </div>
                              </div>
                              {onInspectHero && (
                                <button
                                  type="button"
                                  className="ag-link ag-ta-solo-link"
                                  onClick={() => onInspectHero(r.hero)}
                                >
                                  {t(COPY.inspectHero)}
                                </button>
                              )}
                            </div>
                            {r.could_improve && r.could_improve.fact && (
                              <div className="ag-ta-redeemed-improve">
                                <span className="ag-ta-redeemed-improve-label">{t(COPY.couldImproveLabel)}</span>
                                <ul className="ag-ta-ev-list">
                                  {renderEvidenceRow(phase.phase, `r-${ri}`, r.hero, r.could_improve, 0)}
                                </ul>
                              </div>
                            )}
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
