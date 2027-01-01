import { LimitNotice, modelLimit, type Limit } from './ModelLimit';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildPlayerDossier } from '../../lib/agent/playerReview/dossier.js';
import {
  CoachApiError,
  fetchPlayerDossier,
  runPlayerCoachStream,
  type PlayerCoachPlaybookStage,
  type PlayerCoachReadyPayload,
  type PlayerCoachScope,
  type PlayerDossier,
} from './api';
import type { Bi, RecentMatch } from './types';
import { CoachProse } from './CoachProse';
import { HeroCoachStage } from './HeroCoachStage';
import { useCoachPreferences } from './coachStore';
import { useLang } from './ui';

const T = {
  title: { en:'Review recent games', zh:'一起看最近几局', ru:'Разбор последних игр', es:'Revisar las últimas partidas' },
  subtitle: { en:'The coach can fetch missing replays for this question.', zh:'教练会按问题选局，缺录像时自动补取。', ru:'Тренер выберет матчи и при необходимости загрузит повторы.', es:'El entrenador elige partidas y busca las repeticiones que falten.' },
  stop: { en:'Stop', zh:'停止', ru:'Стоп', es:'Detener' },
  prepare: { en:'Getting replay #{id}…', zh:'正在取 #{id} 的录像…', ru:'Получаю повтор #{id}…', es:'Buscando la repetición #{id}…' },
  summary: { en:'Games included', zh:'查看选局范围', ru:'Список матчей', es:'Partidas incluidas' },
  scopeStandard: { en: 'Ranked + Unranked', zh: '天梯 + 普通匹配', ru: 'Рейтинг + Обычный', es: 'Clasificatoria + Normal' },
  scopeRanked: { en: 'Ranked only', zh: '仅看天梯', ru: 'Только рейтинг', es: 'Solo clasificatoria' },
  scopeGroup: { en: 'Player coach match scope', zh: '玩家复盘对局范围', ru: 'Выборка матчей', es: 'Alcance de partidas' },
  excludedNote: {
    en: 'Excluded {total} non-standard / out-of-scope games ({parts})',
    zh: '已自动排除 {total} 场非常规/范围外对局（{parts}）',
    ru: 'Исключено {total} нестандартных матчей ({parts})',
    es: 'Se excluyeron {total} partidas no estándar ({parts})',
  },
  exTurbo: { en: '{n} Turbo', zh: '{n} 场加速', ru: '{n} Турбо', es: '{n} Turbo' },
  exPve: { en: '{n} Bot/PVE', zh: '{n} 场人机/PVE', ru: '{n} боты/PVE', es: '{n} bots/PVE' },
  exCustom: { en: '{n} Custom', zh: '{n} 场娱乐', ru: '{n} кастом', es: '{n} custom' },
  exUnranked: { en: '{n} Unranked', zh: '{n} 场普通', ru: '{n} обычн.', es: '{n} normales' },
  exUnknown: { en: '{n} unknown mode', zh: '{n} 场模式未知', ru: '{n} неизв. режим', es: '{n} modo desc.' },
  chipSample: { en: '{n} standard games ({w}W–{l}L)', zh: '纳入 {n} 场标准局（{w}胜–{l}负）', ru: '{n} стандартных игр ({w}В–{l}П)', es: '{n} partidas estándar ({w}V–{l}D)' },
  chipLossStreak: { en: '{n}-game losing streak', zh: '当前 {n} 连败', ru: 'Серия поражений: {n}', es: 'Racha de {n} derrotas' },
  chipWinStreak: { en: '{n}-game win streak', zh: '当前 {n} 连胜', ru: 'Серия побед: {n}', es: 'Racha de {n} victorias' },
  chipCached: { en: '{n} parsed 1 Hz replays', zh: '已纳入 {n} 场录像深度数据', ru: 'Включено {n} реплеев', es: '{n} repeticiones analizadas' },
  chipNoReplays: { en: 'No parsed replays yet', zh: '暂无已解析录像（解析单局可解锁操作根因）', ru: 'Пока нет разобранных реплеев', es: 'Sin repeticiones analizadas aún' },
  chipRoleCore: { en: 'Main: Core', zh: '主玩：核心', ru: 'Осн.: кор', es: 'Rol principal: Core' },
  chipRoleSupport: { en: 'Main: Support', zh: '主玩：辅助', ru: 'Осн.: саппорт', es: 'Rol principal: Soporte' },
  chipRolePos: { en: 'Pos {p}', zh: '{p}号位', ru: 'Поз. {p}', es: 'Pos. {p}' },
  chipLh10: { en: '10m CS {v}', zh: '10m 均 {v} 刀', ru: 'Крик 10м: {v}', es: 'CS 10m: {v}' },
  chipConversion: { en: 'Post-fight obj {pct}%', zh: '赢团转化 {pct}%', ru: 'Конверсия драк {pct}%', es: 'Objetivos tras pelea {pct}%' },
  chipNoBb: { en: '30m+ no-BB deaths {v}/g', zh: '后期无买活阵亡 {v}次/局', ru: 'Смертей без байбека {v}/игру', es: 'Muertes sin buyback {v}/p' },
  chipDurationSplit: { en: '30–45m {mid}% · 45m+ {late}%', zh: '30–45m 胜率 {mid}% · 45m+ {late}%', ru: '30–45м {mid}% · 45м+ {late}%', es: '30–45m {mid}% · 45m+ {late}%' },
  ctaDefault: { en:'Find a pattern', zh:'帮我挑局看', ru:'Сравнить матчи', es:'Comparar partidas' },
  ctaStreak: { en:'Review these {n} losses', zh:'看看这 {n} 局怎么输的', ru:'Разобрать поражения ({n})', es:'Revisar las {n} derrotas' },
  ctaRerun: { en: 'Re-run diagnosis', zh: '重新诊断', ru: 'Повторить разбор', es: 'Volver a diagnosticar' },
  working: { en: 'Inspecting replays, benchmarks & Dota 2 mechanics…', zh: '正在查录像细节、英雄基准与 Dota 2 机制…', ru: 'Изучаем реплеи, метрики и механики Dota 2…', es: 'Analizando repeticiones, métricas y mecánicas de Dota 2…' },
  stepDossier: { en: 'Loaded {n} standard games ({r} replays)…', zh: '已载入 {n} 场标准对局（含 {r} 场录像）…', ru: 'Загружено {n} игр ({r} реплеев)…', es: 'Cargadas {n} partidas ({r} repeticiones)…' },
  stepReplay: { en: 'Inspecting match #{id} gameplay…', zh: '正在深挖比赛 #{id} 的对线/装备/死亡/团战…', ru: 'Разбираем матч #{id}…', es: 'Inspeccionando la partida #{id}…' },
  stepHeroRef: { en: 'Checking {hero} timings & mechanics…', zh: '正在核对 {hero} 同位置出装节点与技能机制…', ru: 'Проверяем тайминги и механики {hero}…', es: 'Consultando tiempos y mecánicas de {hero}…' },
  stepMechanics: { en: 'Checking Dota 2 Wiki & game mechanics…', zh: '正在查阅 Dota 2 刀塔百科与游戏机制…', ru: 'Проверяем Dota 2 Wiki и механики…', es: 'Consultando Dota 2 Wiki y mecánicas…' },
  stepSubmit: { en: 'Verifying facts & building your winning playbook…', zh: '正在核验数据并生成“怎么打才能赢”方案…', ru: 'Проверяем факты и собираем план побед…', es: 'Verificando datos y creando el plan para ganar…' },
  stepSubmitRepair: { en: 'Double-checking numbers & refining playbook…', zh: '正在复核数据细节并完善赢法方案…', ru: 'Перепроверяем цифры и уточняем план…', es: 'Verificando cifras y afinando el plan…' },
  stepSubmitFinalize: { en: 'Compiling final verified diagnosis…', zh: '正在整理最终核验报告…', ru: 'Формируем итоговый разбор…', es: 'Compilando el diagnóstico final…' },
  elapsed: { en: '{s}s', zh: '已用时 {s} 秒', ru: '{s} с', es: '{s} s' },
  retryBtn: { en: 'Retry diagnosis', zh: '重新诊断', ru: 'Повторить разбор', es: 'Reintentar diagnóstico' },
  noStandard: {
    en: 'No Standard PvP (Ranked / Unranked) matches found in the latest 30 games. Switch scope or play Standard PvP games first.',
    zh: '最近 30 场里没有符合当前范围的标准 PvP（天梯 / 普通匹配）对局。可切换范围或完成标准匹配后再试。',
    ru: 'Среди последних 30 игр нет стандартных PvP-матчей для выбранного фильтра.',
    es: 'No se encontraron partidas PvP estándar en las últimas 30 partidas para este filtro.',
  },
  playbookTitle: { en: 'How to win: in-game playbook', zh: '怎么打才能赢：局内执行打法', ru: 'Как побеждать: план действий в игре', es: 'Cómo ganar: plan dentro de la partida' },
  causesTitle: { en: 'In-game root causes', zh: '局内根因诊断（问题出在哪）', ru: 'Внутриигровые причины поражений', es: 'Causas raíz dentro de la partida' },
  strengthsTitle: { en: 'Winning habits to keep repeating', zh: '胜局里可复制的赢法', ru: 'Что уже приносит победы', es: 'Hábitos ganadores para repetir' },
  priorityTitle: { en: 'Highest-leverage replays to inspect', zh: '最值得点开单局深挖的录像', ru: 'Приоритетные реплеи для разбора', es: 'Repeticiones prioritarias para revisar' },
  openReplay: { en: 'Open full replay review →', zh: '打开单局深度复盘 →', ru: 'Открыть полный разбор →', es: 'Abrir análisis completo →' },
  blindSpotsTitle: { en: 'Data boundaries', zh: '数据边界说明', ru: 'Ограничения данных', es: 'Límites de los datos' },
  whenLabel: { en: 'When', zh: '局内信号', ru: 'Когда', es: 'Cuándo' },
  doLabel: { en: 'Do', zh: '怎么打', ru: 'Что делать', es: 'Qué hacer' },
  whyLabel: { en: 'Why', zh: '依据', ru: 'Почему', es: 'Por qué' },
  askTitle: { en: 'Ask how to win specific heroes, phases or matchups', zh: '继续追问具体英雄、阶段或打法怎么赢', ru: 'Спросить про героя, стадию или матчап', es: 'Pregunta cómo ganar con un héroe o fase concreta' },
  askPlaceholder: { en:'Am I starting fights too early?', zh:'我是不是总开得太早？', ru:'Я слишком рано начинаю драки?', es:'¿Estoy iniciando demasiado pronto?' },
  askFirst: {en:'Ask',zh:'问教练',ru:'Спросить',es:'Preguntar'},
  askBtn: { en: 'Ask', zh: '追问', ru: 'Спросить', es: 'Preguntar' },
  asking: { en: 'Inspecting…', zh: '核查中…', ru: 'Проверяю…', es: 'Analizando…' },
  statelessNote: {en:'This review stays in this session.',zh:'这次对话只在当前页面保留。',ru:'Этот разбор доступен в этой сессии.',es:'El análisis queda en esta sesión.'},
  errRate: { en: 'Too many requests right now. Please wait a minute and try again.', zh: '请求过于频繁，请稍候一分钟再试。', ru: 'Слишком много запросов. Повторите через минуту.', es: 'Demasiadas solicitudes ahora mismo. Inténtalo en un minuto.' },
  errDaily: { en: 'Today’s free AI diagnosis quota is used up. You can configure your own DeepSeek API key or try again tomorrow.', zh: '今日免费 AI 诊断额度已用完，可在复盘页配置自有 DeepSeek Key 或明天再来。', ru: 'Дневной бесплатный лимит исчерпан. Попробуйте завтра или используйте свой ключ DeepSeek.', es: 'Se agotó la cuota gratuita de hoy. Usa tu propia clave de DeepSeek o inténtalo mañana.' },
  errBusy: { en: 'Coach service is busy right now. Try again shortly.', zh: '教练服务当前较忙，请稍后重试。', ru: 'Сервис сейчас занят. Попробуйте чуть позже.', es: 'El servicio está ocupado ahora mismo. Inténtalo en breve.' },
  errUnavail: { en: 'AI coach model is temporarily unavailable right now.', zh: 'AI 教练模型暂时不可用，请稍后再试。', ru: 'Модель ИИ-тренера временно недоступна.', es: 'El modelo de IA no está disponible temporalmente.' },
  errFailed: { en: 'Could not complete the diagnosis right now. Please try again.', zh: '本次跨场诊断未能完成，请重试。', ru: 'Не удалось завершить диагностику. Попробуйте ещё раз.', es: 'No se pudo completar el diagnóstico ahora mismo. Inténtalo de nuevo.' },
  matchTag: { en: 'Match #{id}', zh: '比赛 #{id}', ru: 'Матч #{id}', es: 'Partida #{id}' },
} as const;

const STAGE_LABELS: Record<PlayerCoachPlaybookStage, Bi> = {
  laning: { en: '0–10m Laning', zh: '0–10m 对线期', ru: '0–10м Линия', es: '0–10m Línea' },
  midgame_items: { en: '10–25m Items & Tempo', zh: '10–25m 装备与节奏', ru: '10–25м Предметы', es: '10–25m Objetos' },
  teamfight: { en: 'Teamfight & Initiation', zh: '团战与先手', ru: 'Тимфайт', es: 'Peleas' },
  closing_buyback: { en: 'Closing & Buyback', zh: '推塔终结与买活', ru: 'Завершение и байбек', es: 'Cierre y Buyback' },
  draft_role: { en: 'Role & Draft', zh: '分位与阵容', ru: 'Роль и драфт', es: 'Rol y Draft' },
};

interface AskTurn {
  q: string;
  a: string;
  turn_manifest?: string;
}

export interface PlayerCoachPanelProps {
  accountId: string;
  initialQuestion?: string;
  questionChoice?: import('../agent/byokStore').ModelChoice;
  recentMatches: RecentMatch[];
  recentSource?: 'opendota' | 'steam_web_api';
}

function formatExcludedSummary(
  ex: PlayerDossier['overview']['excluded_non_standard'],
  L: (b: Bi) => string,
): string | null {
  if (!ex || ex.total <= 0) return null;
  const parts = [
    ex.turbo > 0 ? L(T.exTurbo).replace('{n}', String(ex.turbo)) : null,
    ex.pve > 0 ? L(T.exPve).replace('{n}', String(ex.pve)) : null,
    ex.custom > 0 ? L(T.exCustom).replace('{n}', String(ex.custom)) : null,
    ex.unranked > 0 ? L(T.exUnranked).replace('{n}', String(ex.unranked)) : null,
    ex.unknown_mode > 0 ? L(T.exUnknown).replace('{n}', String(ex.unknown_mode)) : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return L(T.excludedNote).replace('{total}', String(ex.total)).replace('{parts}', parts.join(' · '));
}

function formatStepMessage(step: { tool: string; args?: Record<string, unknown> }, L: (b: Bi) => string): string {
  if (step.tool === 'player_dossier') {
    return L(T.stepDossier)
      .replace('{n}', String(step.args?.analyzed_games ?? ''))
      .replace('{r}', String(step.args?.cached_replays ?? 0));
  }
  if (step.tool === 'prepare_replay') return L(T.prepare).replace('{id}',String(step.args?.match_id));
  if (step.tool === 'inspect_match_replay' && step.args?.match_id) {
    return L(T.stepReplay).replace('{id}', String(step.args.match_id));
  }
  if (step.tool === 'hero_playbook_reference' && step.args?.hero) {
    return L(T.stepHeroRef).replace('{hero}', String(step.args.hero));
  }
  if (step.tool === 'mechanics_lookup') {
    return L(T.stepMechanics);
  }
  if (step.tool === 'submit_player_review') {
    if (step.args?.repair) return L(T.stepSubmitRepair);
    if (step.args?.finalize) return L(T.stepSubmitFinalize);
    return L(T.stepSubmit);
  }
  return L(T.working);
}

function errorCopy(code: string, status: number, L: (b: Bi) => string): string {
  if (code === 'no_standard_matches') return L(T.noStandard);
  if (code === 'daily_cap' || code === 'caller_daily_cap') return L(T.errDaily);
  if (code === 'rate_limited' || status === 429) return L(T.errRate);
  if (code === 'busy' || status === 503) return L(T.errBusy);
  if (code === 'unavailable' || code === 'model_not_configured' || code === 'model_out_of_credit') return L(T.errUnavail);
  return L(T.errFailed);
}

export const PlayerCoachPanel: React.FC<PlayerCoachPanelProps> = ({
  accountId,
  recentMatches,
  recentSource = 'opendota',
  initialQuestion = '',
  questionChoice,
}) => {
  const { lang, L } = useLang();
  const { coachId } = useCoachPreferences('pvp');
  const [scope, setScope] = useState<PlayerCoachScope>('standard');
  const [remoteDossier, setRemoteDossier] = useState<PlayerDossier | null>(null);
  const [running, setRunning] = useState(false);
  const [stepMsg, setStepMsg] = useState<string | null>(null);
  const [stepTrail, setStepTrail] = useState<string[]>([]);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [result, setResult] = useState<PlayerCoachReadyPayload | null>(null);
  const [errMsg, setErrMsg] = useState<string | Limit | null>(null);
  const [askInput, setAskInput] = useState(initialQuestion);
  const submitted=useRef(false);
  const [asking, setAsking] = useState(false);
  const [askStepMsg, setAskStepMsg] = useState<string | null>(null);
  const [askTurns, setAskTurns] = useState<AskTurn[]>([]);
  const [askErr, setAskErr] = useState<string | Limit | null>(null);

  const diagAbortRef = useRef<AbortController | null>(null);
  const askAbortRef = useRef<AbortController | null>(null);

  const localDossier = useMemo(
    () => buildPlayerDossier(recentMatches, { accountId, scope, source: recentSource }) as unknown as PlayerDossier,
    [recentMatches, accountId, scope, recentSource],
  );
  const dossier = remoteDossier && remoteDossier.scope === scope ? remoteDossier : localDossier;

  // Invalidate generated AI output and abort in-flight streams whenever account, scope, OR UI language changes.
  useEffect(() => {
    diagAbortRef.current?.abort();
    diagAbortRef.current = null;
    askAbortRef.current?.abort();
    askAbortRef.current = null;
    setRunning(false);
    setStepMsg(null);
    setStepTrail([]);
    setElapsedSec(0);
    setAsking(false);
    setAskStepMsg(null);
    setResult(null);
    setErrMsg(null);
    setAskTurns([]);
    setAskErr(null);
  }, [accountId, scope, lang]);

  useEffect(() => {
    setRemoteDossier(null);
    const ac = new AbortController();
    void fetchPlayerDossier(accountId, { scope, signal: ac.signal }).then((d) => {
      if (!ac.signal.aborted && d) setRemoteDossier(d);
    });
    return () => ac.abort();
  }, [accountId, scope]);

  useEffect(() => {
    if (!running) {
      setElapsedSec(0);
      return undefined;
    }
    const started = Date.now();
    setElapsedSec(0);
    const id = window.setInterval(() => {
      setElapsedSec(Math.max(1, Math.floor((Date.now() - started) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [running]);

  useEffect(() => () => {
    diagAbortRef.current?.abort();
    askAbortRef.current?.abort();
  }, []);

  const matchSlotMap = useMemo(() => {
    const map = new Map<number, number | null>();
    for (const m of recentMatches) map.set(m.match_id, m.slot ?? null);
    for (const m of dossier.matches ?? []) {
      if (!map.has(m.match_id)) map.set(m.match_id, m.slot ?? null);
    }
    return map;
  }, [recentMatches, dossier]);

  const matchHref = (matchId: number, fallbackSlot?: number | null) => {
    const slot = fallbackSlot ?? matchSlotMap.get(matchId) ?? null;
    return `/r/${matchId}?${slot != null ? `p=${slot}&` : ''}lang=${lang}`;
  };

  const runDiagnosis = async () => {
    if (running || dossier.overview.analyzed_games === 0) return;
    diagAbortRef.current?.abort();
    const ac = new AbortController();
    diagAbortRef.current = ac;
    setRunning(true);
    const initialStep = L(T.working);
    setStepMsg(initialStep);
    setStepTrail([initialStep]);
    setErrMsg(null);
    let gotReady = false;
    try {
      await runPlayerCoachStream(
        accountId,
        { scope, lang, mode: 'diagnosis', coach: coachId },
        {
          onStep: (step) => {
            if (ac.signal.aborted) return;
            const msg = formatStepMessage(step, L);
            setStepMsg(msg);
            setStepTrail((prev) => (prev[prev.length - 1] === msg ? prev : [...prev.filter((x) => x !== msg).slice(-3), msg]));
          },
          onReady: (payload) => {
            gotReady = true;
            setResult(payload);
          },
          onError: (code,seconds) => {
            if (!ac.signal.aborted) setErrMsg(modelLimit(code,seconds) ?? errorCopy(code, 0, L));
          },
        },
        ac.signal,
      );
      if (!ac.signal.aborted && !gotReady) {
        setErrMsg((prev) => prev ?? L(T.errFailed));
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError' || ac.signal.aborted) return;
      if (e instanceof CoachApiError) setErrMsg(modelLimit(e.code,e.retryAfterSec) ?? errorCopy(e.code, e.status, L));
      else setErrMsg(L(T.errFailed));
    } finally {
      if (diagAbortRef.current === ac) {
        setRunning(false);
        setStepMsg(null);
        setStepTrail([]);
      }
    }
  };

  const ask = async (value: string) => {
    const q = value.trim();
    if (!q || asking || dossier.overview.analyzed_games === 0) return;
    askAbortRef.current?.abort();
    const ac = new AbortController();
    askAbortRef.current = ac;
    setAsking(true);
    setAskStepMsg(L(T.asking));
    setAskErr(null);
    let answered = false;
    try {
      await runPlayerCoachStream(
        accountId,
        {
          scope,
          lang,
          mode: 'ask',
          coach: coachId,
          question: q,
          history: askTurns.slice(-4),
          ...(result?.review ? { diagnosis: result.review } : {}),
        },
        {
          onStep: (step) => {
            if (!ac.signal.aborted) setAskStepMsg(formatStepMessage(step, L));
          },
          onAskText: (text, _unverified, meta) => {
            if (ac.signal.aborted) return;
            answered = true;
            setAskTurns((prev) => [
              ...prev,
              {
                q,
                a: text,
                ...(meta?.turn_manifest ? { turn_manifest: meta.turn_manifest } : {}),
              },
            ]);
            setAskInput('');
          },
          onError: (code,seconds) => {
            if (!ac.signal.aborted) setAskErr(modelLimit(code,seconds) ?? errorCopy(code, 0, L));
          },
        },
        ac.signal,
      );
      if (!ac.signal.aborted && !answered) {
        setAskErr((prev) => prev ?? L(T.errFailed));
      }
    } catch (e2) {
      if ((e2 as Error)?.name === 'AbortError' || ac.signal.aborted) return;
      if (e2 instanceof CoachApiError) setAskErr(modelLimit(e2.code,e2.retryAfterSec) ?? errorCopy(e2.code, e2.status, L));
      else setAskErr(L(T.errFailed));
    } finally {
      if (askAbortRef.current === ac) {
        setAsking(false);
        setAskStepMsg(null);
      }
    }
  };

  const ov = dossier.overview;
  useEffect(()=>{
    if (submitted.current || !initialQuestion || !ov.analyzed_games) return;
    const timer=setTimeout(()=>{
      if (submitted.current) return;
      submitted.current=true;
      if(questionChoice && !questionChoice.current()) return;
      void ask(initialQuestion);
    },0);
    return ()=>clearTimeout(timer);
  },[initialQuestion,ov.analyzed_games,questionChoice]);
  const st = dossier.streak.current_streak;
  const excludedText = formatExcludedSummary(ov.excluded_non_standard, L);
  const diag = dossier.replay_diagnostics;
  const primaryRoleKey = diag?.primary_role ?? null;
  const primaryBucket = primaryRoleKey ? diag?.by_role_group?.[primaryRoleKey] ?? null : null;
  const topPos = primaryBucket?.positions_played?.[0]?.pos ?? null;
  const durMid = dossier.duration_profile?.from_30m_to_45m;
  const durLate = dossier.duration_profile?.over_45m;

  const ctaLabel = result
    ? L(T.ctaRerun)
    : st?.kind === 'loss' && st.count >= 2
      ? L(T.ctaStreak).replace('{n}', String(st.count))
      : L(T.ctaDefault);

  const renderItemPills = (items?: string[]) => {
    if (!Array.isArray(items) || items.length === 0) return null;
    return (
      <span className="plc-item-pills">
        {items.map((k) => (
          <code key={k} className="plc-item-pill">{k.replace(/_/g, ' ')}</code>
        ))}
      </span>
    );
  };

  return (
    <section id="player-coach" className="plc" aria-label={L(T.title)}>
      <div className="plc-head">
        <div>
          <h2 className="pl-sec-title">{L(T.title)}</h2>
          <p className="plc-sub">{L(T.subtitle)}</p>
        </div>
        <div className="plc-controls">
          <div className="cx-filter-bar" role="group" aria-label={L(T.scopeGroup)}>
            {([
              ['standard', T.scopeStandard],
              ['ranked', T.scopeRanked],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`cx-filter-pill ${scope === id ? 'is-on' : ''}`}
                aria-pressed={scope === id}
                onClick={() => setScope(id)}
              >
                {L(label)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="plc-cta"
            disabled={running || asking || ov.analyzed_games === 0}
            onClick={() => void runDiagnosis()}
          >
            {running ? L(T.working) : ctaLabel}
          </button>
        </div>
      </div>

      {ov.analyzed_games > 0 && (
      <div className="plc-ask">
        {askTurns.length > 0 && (
          <div className="plc-ask-history">
            {askTurns.map((turn, idx) => (
              <div key={idx} className="plc-ask-turn">
                <p className="plc-ask-q">{turn.q}</p>
                <div className="plc-ask-a"><CoachProse text={turn.a} lang={lang} /></div>
              </div>
            ))}
          </div>
        )}
        <form className="plc-ask-form" onSubmit={event=>{event.preventDefault(); void ask(askInput);}}>
          <input
            type="text"
            value={askInput}
            maxLength={500}
            placeholder={L(T.askPlaceholder)}
            aria-label={L(T.askTitle)}
            onChange={(e) => setAskInput(e.target.value)}
            disabled={asking}
          />
          {asking ? <button type="button" className="plc-ask-btn" onClick={()=>{
            askAbortRef.current?.abort(); setAsking(false); setAskStepMsg(null);
          }}>{L(T.stop)}</button> : <button type="submit" className="plc-ask-btn" disabled={running || !askInput.trim()}>
            {L(result || askTurns.length ? T.askBtn : T.askFirst)}
          </button>}
        </form>
        {asking && askStepMsg && <p className="plc-working" role="status">{askStepMsg}</p>}
        {askErr && (typeof askErr==='string' ? <p className="cx-err" role="alert">{askErr}</p>
          : <LimitNotice limit={askErr} scope="question" lang={lang}/>)}
      </div>

      )}

      {running && <HeroCoachStage
        lang={lang}
        surface="pvp"
        mood={running || asking ? 'investigating' : st?.kind === 'loss' && st.count >= 2 ? 'stern' : 'analytical'}
        speaking={running || asking}
        line={running && stepMsg ? stepMsg : asking && askStepMsg ? askStepMsg : null}
        compact
      />}

      {/* Layer A: Instant in-game causal telemetry strip (0 LLM calls, zero meta-trivia) */}
      {ov.analyzed_games > 0 ? (
        <details className="plc-summary"><summary>{L(T.summary)} · {ov.analyzed_games}</summary>
        <div className="plc-strip">
          <span className="plc-chip">
            {L(T.chipSample)
              .replace('{n}', String(ov.analyzed_games))
              .replace('{w}', String(ov.wins))
              .replace('{l}', String(ov.losses))}
          </span>
          {st && (
            <span className={`plc-chip is-streak-${st.kind}`}>
              {L(st.kind === 'loss' ? T.chipLossStreak : T.chipWinStreak).replace('{n}', String(st.count))}
            </span>
          )}
          {ov.replays_parsed > 0 ? (
            <span className="plc-chip is-replays">
              {L(T.chipCached).replace('{n}', String(ov.replays_parsed))}
            </span>
          ) : remoteDossier ? (
            <span className="plc-chip">{L(T.chipNoReplays)}</span>
          ) : null}
          {primaryBucket && (
            <span className="plc-chip">
              {L(primaryRoleKey === 'core' ? T.chipRoleCore : T.chipRoleSupport)}
              {topPos != null ? ` · ${L(T.chipRolePos).replace('{p}', String(topPos))}` : ''}
              {primaryBucket.laning.avg_lh_10m
                ? ` · ${L(T.chipLh10).replace('{v}', String(primaryBucket.laning.avg_lh_10m.value))}`
                : ''}
            </span>
          )}
          {primaryBucket?.fights_and_objectives.post_won_fight_conversion_rate && (
            <span className="plc-chip">
              {L(T.chipConversion).replace(
                '{pct}',
                String(Math.round(primaryBucket.fights_and_objectives.post_won_fight_conversion_rate.value * 100)),
              )}
            </span>
          )}
          {primaryBucket?.buyback_discipline.late_deaths_no_buyback_per_game
            && primaryBucket.buyback_discipline.late_deaths_no_buyback_per_game.value >= 1.5 && (
            <span className="plc-chip">
              {L(T.chipNoBb).replace('{v}', String(primaryBucket.buyback_discipline.late_deaths_no_buyback_per_game.value))}
            </span>
          )}
          {durMid && durLate && durMid.win_rate_pct != null && durLate.win_rate_pct != null && (
            <span className="plc-chip">
              {L(T.chipDurationSplit)
                .replace('{mid}', String(durMid.win_rate_pct))
                .replace('{late}', String(durLate.win_rate_pct))}
            </span>
          )}
        </div>
        </details>
      ) : (
        <p className="cx-muted plc-empty">{L(T.noStandard)}</p>
      )}

      {excludedText && <p className="plc-excluded">{excludedText}</p>}
      {errMsg && (
        <div className="plc-err-bar" role={typeof errMsg==='string'?'alert':undefined}>
          {typeof errMsg==='string' ? <span className="cx-err">{errMsg}</span>
            : <LimitNotice limit={errMsg} scope="player" lang={lang}/>}
          {ov.analyzed_games > 0 && (
            <button
              type="button"
              className="plc-retry-btn"
              disabled={running}
              onClick={() => void runDiagnosis()}
            >
              {L(T.retryBtn)}
            </button>
          )}
        </div>
      )}
      {running && (
        <div className="plc-progress" role="status" aria-live="polite">
          <div className="plc-progress-head">
            <span className="plc-progress-dot" aria-hidden="true" />
            <span className="plc-working">{stepMsg ?? L(T.working)}</span>
            <span className="plc-elapsed">{L(T.elapsed).replace('{s}', String(elapsedSec))}</span>
          </div>
          {stepTrail.length > 1 && (
            <ul className="plc-step-trail">
              {stepTrail.slice(0, -1).map((item, idx) => (
                <li key={`${idx}-${item}`}>{item}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Layer B: Verified AI In-Game Root Causes & "How to Win" Playbook */}
      {result?.review && (
        <div className="plc-report">
          <p className="plc-verdict">{result.review.verdict}</p>

          {result.review.win_playbook.length > 0 && (
            <div className="plc-block">
              <h3 className="plc-block-title">{L(T.playbookTitle)}</h3>
              <div className="plc-cards">
                {result.review.win_playbook.map((step, idx) => (
                  <article key={idx} className="plc-card is-playbook">
                    <div className="plc-card-head">
                      <span className="plc-stage-pill">{L(STAGE_LABELS[step.stage] ?? STAGE_LABELS.teamfight)}</span>
                      <h4 className="plc-card-title">{step.title}</h4>
                    </div>
                    <p className="plc-playbook-line">
                      <strong>{L(T.whenLabel)}:</strong> {step.when}
                    </p>
                    <p className="plc-playbook-line">
                      <strong>{L(T.doLabel)}:</strong> {step.do}
                      {renderItemPills(step.items)}
                    </p>
                    <p className="plc-plan-why">
                      <strong>{L(T.whyLabel)}:</strong> {step.why}
                    </p>
                  </article>
                ))}
              </div>
            </div>
          )}

          {result.review.root_causes.length > 0 && (
            <div className="plc-block">
              <h3 className="plc-block-title">{L(T.causesTitle)}</h3>
              <div className="plc-cards">
                {result.review.root_causes.map((c, idx) => (
                  <article key={idx} className="plc-card">
                    <h4 className="plc-card-title">{c.title}</h4>
                    <p className="plc-card-claim">{c.claim}</p>
                    {c.evidence.length > 0 && (
                      <ul className="plc-ev-list">
                        {c.evidence.map((ev, eIdx) => (
                          <li key={eIdx} className="plc-ev-item">
                            <span>{ev.fact}</span>
                            {Array.isArray(ev.match_ids) && ev.match_ids.length > 0 && (
                              <span className="plc-match-links">
                                {ev.match_ids.map((mid) => (
                                  <Link key={mid} to={matchHref(mid)} className="plc-match-pill">
                                    {L(T.matchTag).replace('{id}', String(mid))}
                                  </Link>
                                ))}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {c.fix && (
                      <div className="plc-fix-box">
                        <span><strong>{L(T.whenLabel)}:</strong> {c.fix.when}</span>
                        <span>
                          <strong>{L(T.doLabel)}:</strong> {c.fix.do}
                          {renderItemPills(c.fix.items)}
                        </span>
                        <span className="plc-plan-why"><strong>{L(T.whyLabel)}:</strong> {c.fix.why}</span>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </div>
          )}

          {result.review.working_strengths.length > 0 && (
            <div className="plc-block">
              <h3 className="plc-block-title">{L(T.strengthsTitle)}</h3>
              <div className="plc-cards is-compact">
                {result.review.working_strengths.map((s, idx) => (
                  <article key={idx} className="plc-card is-positive">
                    <h4 className="plc-card-title">{s.title}</h4>
                    <p className="plc-card-claim">{s.detail}</p>
                  </article>
                ))}
              </div>
            </div>
          )}

          {result.review.priority_matches.length > 0 && (
            <div className="plc-block">
              <h3 className="plc-block-title">{L(T.priorityTitle)}</h3>
              <div className="plc-priority-list">
                {result.review.priority_matches.map((pm) => (
                  <div key={pm.match_id} className="plc-priority-row">
                    <div className="plc-priority-info">
                      <strong>{pm.hero}</strong>
                      {pm.kda && <span className="cx-recent-kda">{pm.kda.join('/')}</span>}
                      <span className="plc-priority-why">{pm.why}</span>
                    </div>
                    <Link
                      to={matchHref(pm.match_id, pm.slot)}
                      state={{ fromPlayer: accountId, focus: pm.why }}
                      className="plc-open-link"
                    >
                      {L(T.openReplay)}
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}

          {result.review.blind_spots.length > 0 && (
            <div className="plc-blind">
              <strong>{L(T.blindSpotsTitle)}:</strong> {result.review.blind_spots.join(' ')}
            </div>
          )}

          {/* Follow-up Q&A */}
          <p className="plc-meta-foot">
            {L(T.statelessNote)}
            {result.model ? ` · ${result.model}` : ''}
          </p>
        </div>
      )}
    </section>
  );
};
