import React, { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useLocation, useParams } from 'react-router-dom';
import { Shell } from '../coach/Shell';
import { PanelVisitContext } from '../coach/panelHistory';
import { User, Users } from '../coach/Icons';
import { useLang } from '../coach/ui';
import { ByokKeyBar, OwnModelCallout } from '../coach/OwnModel';
import { modelLimit, type Limit } from '../coach/ModelLimit';
import { captureModelChoice, type ModelChoice } from './byokStore';
import { WatchSpectraMatchLink } from '../coach/WatchSpectra';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { StudioContextBar, type MatchOriginContext } from '../studio/StudioContextBar';
import { MatchReading } from '../studio/MatchReading';
import { ReplayDesk, type DeskHandle } from '../studio/ReplayDesk';
import { usePlaybackRead, type ReplayBookmark } from '../studio/useReplay';
import { PlaybackRetry } from '../studio/PlaybackRetry';
import { label as playbackLabel } from '../studio/replayCopy';
import { leaveIntent, replayEvent, replayTime, sameReplaySeat, useReviewIntent, type ReviewIntent } from '../coach/reviewIntent';
import { InkTrends } from '../studio/InkTrends';
import { CLOCK_ONLY, coachStops, shareReplay, stopRef } from '../studio/playback';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { TacticalStage, type TacticalStageHandle } from '../studio/TacticalStage';
import { ChatRail, type ChatHandle, type MatchConversation } from './ChatRail';
import { ReviewMoments } from './ReviewMoments';
import { EventRecord } from './EventRecord';
import { MatchBoard, MatchGoldCurve } from './MatchBoard';
import { ReviewDoc, type DeepTabId } from './ReviewDoc';
import {
  AgentApiError,
  fetchTeamAudit,
  runTeamAuditStream,
  type EvidenceQueryContext,
  type TeamAuditRequestedSide,
  type TeamAuditResponse,
  type TeamAuditSide,
  type TeamAuditTone,
  type ToolStep,
} from './api';
import { TeamAuditView } from './TeamAuditView';
import { HeroTrackMap, type HeroTrackMapHandle, type HeroTrackView } from './HeroTrackMap';
import { MatchHeroBanner } from './MatchHeroBanner';
import { usePosterHero } from './usePosterHero';
import { PosterHeader } from './PosterHeader';
import { CoachChatIcon, PanelToggleIcon } from './DotaIcons';
import { ShareBar } from './ShareBar';
import { useReadyCallback } from './readyCallback';
import { trackEvent } from '../services/analytics';
import {
  DOWNLOAD_RETRY,
  heroLabel,
  journeyStep,
  MATCH_PAGE_COPY as T,
  PARSE_STALL_RECOVERY,
  REPLAY_NOT_READY,
  useMatchReviewMachine,
  type Bi,
} from './useMatchReviewMachine';
import { HeroPickerView } from './HeroPickerView';
import { useReviewSections } from './useReviewSections';
import { ReviewWaitingView } from './ReviewWaitingView';
import { DemUploadCard } from './DemUploadCard';
import './agent.css';
import './deskNotes.css';

export { REPLAY_NOT_READY, DOWNLOAD_RETRY, PARSE_STALL_RECOVERY, journeyStep };

/**
 * /r/:matchId — one game, one line from question to answer:
 *
 *   pick your hero → (one click) → fetch the replay → parse it → the coach
 *   goes through it → the review, with the coach beside it.
 *
 * The click is the reader's: nothing that costs a download or a model call
 * starts on its own. Every wait says what is happening. When the replay
 * cannot be had, the page says why and shows the scoreboard; it does not
 * put a guess in the review's place.
 */

const frameParams = ['t','event','frame','film','read_as'] as const;
const frameKey = (params:URLSearchParams) => JSON.stringify(frameParams.map(key => params.get(key)));

const TEAM_MODE_COPY = {
  soloTab: { en: 'Solo Review', zh: '单人复盘', ru: 'Личный разбор', es: 'Análisis individual' },
  teamTab: { en: 'Party Match Recap', zh: '开黑复盘局', ru: 'Командный разбор', es: 'Resumen en grupo' },
  parseTitle: { en: 'Parse replay for Party Match Recap', zh: '先解析录像，再开启开黑复盘局', ru: 'Разбор реплея для командного отчёта', es: 'Procesa la repetición para el resumen en grupo' },
  parseBody: {
    en: 'This match replay has not been parsed yet. Fetching and extracting the Valve replay takes ~1–2 minutes; once ready, the 3-phase party recap runs automatically and is shared across all 5 teammates.',
    zh: '本局录像尚未解析。向 Valve 拉取并解析录像大约需要 1–2 分钟；解析完成后会自动开启三阶段开黑复盘，5 名队友共享 1 份结果。',
    ru: 'Реплей этого матча ещё не разобран. Загрузка и разбор займут 1–2 минуты, после чего автоматически запустится командный разбор по трём этапам.',
    es: 'La repetición de esta partida aún no se ha procesado. Descargar y analizar el archivo de Valve tarda unos 1–2 minutos; en cuanto esté listo, el resumen de grupo en 3 fases se generará automáticamente y se compartirá con los 5 compañeros.',
  },
  parseBtn: { en: 'Parse Replay & Start Party Recap', zh: '解析录像并开启开黑复盘', ru: 'Разобрать реплей и начать', es: 'Procesar repetición e iniciar resumen' },
  rateErr: { en: 'Too many requests right now. Try again in a minute.', zh: '当前请求较多，请稍候一分钟再试。', ru: 'Слишком много запросов. Попробуйте через минуту.', es: 'Demasiadas solicitudes en este momento. Inténtalo de nuevo en un minuto.' },
  busyErr: { en: 'The recap service is at capacity. Try again shortly.', zh: '复盘服务当前较忙，请稍后再试。', ru: 'Сервис сейчас перегружен. Попробуйте чуть позже.', es: 'El servicio de resumen está saturado. Inténtalo en breve.' },
  failErr: { en: 'Could not generate the party recap right now. Please try again.', zh: '暂时无法生成开黑复盘，请重试。', ru: 'Не удалось создать командный разбор. Попробуйте ещё раз.', es: 'No se pudo generar el resumen en grupo ahora mismo. Inténtalo de nuevo.' },
};

// Forward a submitted question once. It never becomes a URL or a history entry.
function MidwayRedirect({ to, intent }: { to: string; intent: ReviewIntent | null }) {
  const navigate = useNavigate();
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    navigate(to, { replace: true, state: intent ? leaveIntent(intent) : undefined });
  }, [navigate, to, intent]);
  return null;
}

export const AgentMatchPage: React.FC = () => {
  const { matchId = '' } = useParams();
  const location = useLocation();
  const [savedOrigin, setSavedOrigin] = useState<{ matchId: string; ctx: MatchOriginContext } | null>(() => {
    const raw = location.state as Record<string, unknown> | null | undefined;
    if (!raw || typeof raw !== 'object') return null;
    const fromPlayer = typeof raw.fromPlayer === 'string' ? raw.fromPlayer : null;
    const focus = typeof raw.focus === 'string' ? raw.focus : null;
    return fromPlayer || focus ? { matchId, ctx: { fromPlayer, focus } } : null;
  });
  useEffect(() => {
    const raw = location.state as Record<string, unknown> | null | undefined;
    const fromPlayer = raw && typeof raw === 'object' && typeof raw.fromPlayer === 'string' ? raw.fromPlayer : null;
    const focus = raw && typeof raw === 'object' && typeof raw.focus === 'string' ? raw.focus : null;
    setSavedOrigin((prev) => {
      if (fromPlayer || focus) {
        if (prev && prev.matchId === matchId && prev.ctx.fromPlayer === fromPlayer && prev.ctx.focus === focus) return prev;
        return { matchId, ctx: { fromPlayer, focus } };
      }
      return prev && prev.matchId === matchId ? prev : null;
    });
  }, [matchId, location.state]);
  const originContext: MatchOriginContext | null = savedOrigin?.matchId === matchId ? savedOrigin.ctx : null;
  const { lang } = useLang();
  const t = (b: Bi) => b[lang] ?? b.en;
  const runtime = useDota2AiRuntime();
  const inDsh = runtime.surface === 'dsh';

  const incoming = useReviewIntent('match',matchId);
  const gameOnly = !!incoming && !incoming.hero && !incoming.question && incoming.time == null && !incoming.eventRef;
  const submittedHere=gameOnly && location.state?.reviewTicket===incoming.ticket && !location.hash;
  // Only a remount of the current panel entry may recover its visit. A bare
  // match number still needs its viewing angle, never its spent submit ticket.
  const panel = useContext(PanelVisitContext);
  const previousVisit = useRef(panel?.match);
  const savedVisit = previousVisit.current;
  const restored = !incoming && savedVisit?.key === location.key && savedVisit.lang === lang ? savedVisit : undefined;
  useLayoutEffect(() => {
    if (!restored) previousVisit.current = undefined;
  }, [restored]);
  const guided = gameOnly || Boolean(restored?.guided);
  const machine = useMatchReviewMachine(matchId, lang, guided, restored);
  const {
    valid, search, setSearch, arrivedBy, avail, availError, report, scoreboardError, board, roster, hero, heroKey, autoSelectedMine,
    guidedEntry, spectator, steam, selectionLoaded,
    selectedPlayerAccountId, selectedPlayerRole, isPveUnsupported,
    offered, defaultModel, model, pickModel, labelForModel, waitForModel,
    writtenBy, goTime, workTime, hasTrace, degradedAvailable, canReview, parse, parsing,
    state, notice, wait, waitNotice, ownModel, reviewLimit, refreshing, byokKey,
    awaitingReplay, retryingDownload, working, waitShown, selection,
    pickHero, go, again, statusOnly, retryOpen, clearLocalByok, prepareReplay, refreshAvailability,
  } = machine;

  const isTeamMode = search.get('mode') === 'team';
  const reportMode=search.get('view')==='report' || location.hash.startsWith('#review-');
  const ticket = useRef<number | null>(null);
  const preparedTicket = useRef<number | null>(null);
  const [request,setRequest] = useState<{id:number; hero:string; model:string|null} | null>(null);
  const desk=useRef<DeskHandle>(null);
  const startAt=replayTime(search.get('t'));
  const initialCamera=startAt==null || inDsh ? undefined : search.get('film') || undefined;
  const startEvent=startAt==null ? undefined : replayEvent(search.get('event')) ??
    (search.get('frame')===CLOCK_ONLY ? CLOCK_ONLY : undefined);
  const initialRole=!inDsh && startEvent && startEvent!==CLOCK_ONLY ? search.get('read_as') || undefined : undefined;
  // A shared link can open an existing film while the score provider is
  // slow. Never infer a perspective, match type or permission to run AI.
  const named=search.get('hero');
  const early=valid && !avail && !isTeamMode && !reportMode && !isPveUnsupported &&
    named && /^[a-z][a-z0-9_]{0,63}$/.test(named) && heroByKey(named) ? named : null;
  const seat=early ?? heroKey;
  const routeModel=search.get('model');
  // The route already identifies the seat and model before the roster and
  // model list arrive. Keep a deferred draft only within that same visit.
  const sameSeat = restored && restored.seat === seat ? restored : undefined;
  const modelChanged = !!sameSeat?.model && !!avail && writtenBy !== sameSeat.model;
  const visit=useMemo<MatchConversation>(()=>!modelChanged && sameSeat ? sameSeat.chat : {},
    [matchId,seat,lang,routeModel,incoming?.ticket,modelChanged]);
  const deskKey=JSON.stringify([matchId,seat,lang,routeModel,incoming?.ticket,startAt,startEvent,initialCamera,initialRole]);
  // Replacing the language reloads the translated trace. New games, questions,
  // seats and explicit links start separately, including browser back/forward.
  const handoff=useMemo<{returnTo?:{source:string; frame:string; bookmark:ReplayBookmark}}>(()=>({}),
    [matchId,seat,routeModel,incoming?.ticket,isTeamMode]);
  const frame=frameKey(search);
  const bookmark=useMemo<ReplayBookmark>(()=>{
    const previous=handoff.returnTo;
    return previous && (previous.frame===frame || previous.source===frame) ? previous.bookmark : sameSeat?.bookmark ?? {};
  },[handoff,frame,reportMode,sameSeat]);
  useLayoutEffect(() => {
    if (!panel || (restored?.seat && !seat)) return;
    panel.match = { key: location.key, guided, seat, lang, model: writtenBy ?? restored?.model ?? null, chat: visit, bookmark };
  }, [panel, location.key, guided, seat, lang, writtenBy, visit, bookmark, restored]);
  useEffect(()=>{
    if (!reportMode) handoff.returnTo=undefined;
  },[handoff,frame,reportMode]);
  const {board:playback,busy:readLimit,retry:retryFilm}=usePlaybackRead(matchId,
    hasTrace && !isTeamMode && !isPveUnsupported ? heroKey : early,lang,!!early);
  // A pending lookup can finish in the new UI language. Never transfer it
  // to another perspective or model, or replay a question already accepted.
  const initialQuestion=request && incoming && request.id===incoming.ticket &&
    request.hero===heroKey && request.model===model ? incoming.question : '';
  // A submitted lookup is an explicit request. Opening a shared URL, changing
  // language/model, and viewing a scoreboard never start a paid run on their own.
  useEffect(()=>{
    if (gameOnly && (!submittedHere || (!guidedEntry && !autoSelectedMine) || routeModel)) return;
    if ((initialCamera || initialRole) && !incoming?.question) return;
    if (incoming && guidedEntry && !heroKey && !hasTrace && avail?.can_parse && !wait && !notice &&
        preparedTicket.current !== incoming.ticket && !parsing && (!avail.parse || avail.parse.status === 'none')) {
      preparedTicket.current = incoming.ticket;
      void prepareReplay();
      return;
    }
    if (!incoming || !avail || !!avail.midway_match_id || !heroKey || isPveUnsupported || isTeamMode || degradedAvailable ||
        (incoming.hero && !sameReplaySeat(incoming.hero,heroKey)) || ticket.current===incoming.ticket ||
        (hasTrace && (!state || !selectionLoaded)) || (!hasTrace && !avail.can_parse) || wait || notice) return;
    ticket.current=incoming.ticket;
    if (incoming.question) setRequest({id:incoming.ticket,hero:heroKey,model});
    if (incoming.question || byokKey || !avail.model_configured || !incoming.choice?.current()) {
      if (!hasTrace && !parsing) void prepareReplay();
    } else if (!hasTrace || state?.status==='none') void go();
  },[incoming,avail,heroKey,isPveUnsupported,isTeamMode,degradedAvailable,hasTrace,state,wait,notice,model,byokKey,parsing,
    prepareReplay,go,guidedEntry,selectionLoaded,gameOnly,autoSelectedMine,submittedHere,routeModel,initialCamera,initialRole]);
  // Take colours from the hero the page is about; a team's page or PVE match is about none.
  usePosterHero(isTeamMode || isPveUnsupported ? null : heroKey);
  const rawSideParam = search.get('side');
  const teamSide: TeamAuditRequestedSide = rawSideParam === 'radiant' || rawSideParam === 'dire' ? rawSideParam : 'loser';
  const teamTone: TeamAuditTone = search.get('tone') === 'objective' ? 'objective' : 'spicy';

  const [teamState, setTeamState] = useState<TeamAuditResponse | null>(null);
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamError, setTeamError] = useState<string | Limit | null>(null);
  const [teamSteps, setTeamSteps] = useState<ToolStep[]>([]);
  const [teamPendingParse, setTeamPendingParse] = useState(false);
  const teamTarget=[matchId,teamSide,teamTone,lang,model].join('|');
  const teamAutoRunRef = useRef<{target:string;choice:ModelChoice}|null>(null);
  useEffect(()=>{
    if (!isTeamMode || teamAutoRunRef.current?.target!==teamTarget) teamAutoRunRef.current=null;
  },[isTeamMode,teamTarget]);
  const teamReqSeq = useRef(0);
  const teamPostAbortRef = useRef<AbortController | null>(null);
  const pendingTeamAskRef = useRef<{ hero: string; label: string; refs: string[] } | null>(null);
  const canTeamAudit = hasTrace || degradedAvailable;

  const startTeamPrepare = async () => {
    teamAutoRunRef.current = {target:teamTarget,choice:captureModelChoice()};
    setTeamPendingParse(true);
    const ok = await prepareReplay();
    if (!ok) {
      teamAutoRunRef.current = null;
      setTeamPendingParse(false);
    }
  };

  const openTeamAudit = (side?: TeamAuditSide) => {
    const next = new URLSearchParams(search);
    next.set('mode', 'team');
    if (side) next.set('side', side);
    setSearch(next, { replace: false });
  };
  const exitTeamAudit = (targetHero?: string) => {
    const next = new URLSearchParams(search);
    next.delete('mode');
    next.delete('side');
    next.delete('tone');
    if (targetHero) next.set('hero', targetHero);
    setSearch(next, { replace: false });
  };
  const setTeamSide = (side: TeamAuditSide) => {
    const next = new URLSearchParams(search);
    next.set('mode', 'team');
    next.set('side', side);
    setSearch(next, { replace: true });
  };
  const setTeamTone = (tone: TeamAuditTone) => {
    const next = new URLSearchParams(search);
    next.set('mode', 'team');
    if (tone === 'spicy') next.delete('tone');
    else next.set('tone', tone);
    setSearch(next, { replace: true });
  };

  const applyTeamResponse = (result:TeamAuditResponse) => {
    const limit=result.status==='unavailable' ? modelLimit(result.reason,result.retry_in_sec) :
      result.status==='failed' ? modelLimit(result.reason) : undefined;
    if(limit) {
      teamAutoRunRef.current=null;
      setTeamError(limit);
    }
    setTeamState(last => limit && last?.status==='ready' ? last : result);
  };

  const runTeamAudit = async (refresh = false, choice=captureModelChoice()) => {
    if (!canTeamAudit || teamBusy) return;
    if(!choice.current()) return;
    teamPostAbortRef.current?.abort();
    const ac = new AbortController();
    teamPostAbortRef.current = ac;
    const seq = ++teamReqSeq.current;
    setTeamBusy(true);
    setTeamError(null);
    setTeamSteps([]);
    trackEvent('team_audit_requested', {
      matchId,
      lang,
      side: teamSide,
      tone: teamTone,
      ...(writtenBy ? { model: writtenBy } : {}),
    });
    try {
      const res = await runTeamAuditStream(
        matchId,
        {
          side: teamSide,
          lang,
          tone: teamTone,
          model,
          refresh,
        },
        {
          allowByok:choice.own && avail?.byok_supported===true,
          onStep: (step) => {
            if (teamReqSeq.current !== seq || ac.signal.aborted) return;
            setTeamSteps((prev) => [...prev, step]);
          },
        },
        ac.signal,
      );
      if (teamReqSeq.current !== seq || ac.signal.aborted) return;
      applyTeamResponse(res);
      if (res.status === 'ready') {
        trackEvent('team_audit_ready', {
          matchId,
          lang,
          side: res.audit.side,
          tone: res.audit.tone,
          cached: res.cached === true,
          ...(writtenBy ? { model: writtenBy } : {}),
        });
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError' || teamReqSeq.current !== seq || ac.signal.aborted) return;
      if (e instanceof AgentApiError) {
        const limited=modelLimit(e.code,e.retryAfterSec);
        if (limited) setTeamError(limited);
        else if (e.status === 429) setTeamError(t(TEAM_MODE_COPY.rateErr));
        else if (e.status === 503) setTeamError(t(TEAM_MODE_COPY.busyErr));
        else setTeamError(t(TEAM_MODE_COPY.failErr));
      } else {
        setTeamError(t(TEAM_MODE_COPY.failErr));
      }
    } finally {
      if (teamPostAbortRef.current === ac) teamPostAbortRef.current = null;
      if (teamReqSeq.current === seq) setTeamBusy(false);
    }
  };
  const runTeamAuditRef = useRef(runTeamAudit);
  runTeamAuditRef.current = runTeamAudit;

  useEffect(() => {
    if (teamPendingParse && (hasTrace || parse?.status === 'failed' || Boolean(notice) || Boolean(wait))) {
      setTeamPendingParse(false);
      if (!hasTrace) teamAutoRunRef.current = null;
    }
  }, [hasTrace, parse?.status, notice, wait, teamPendingParse]);

  useEffect(() => {
    teamPostAbortRef.current?.abort();
    teamPostAbortRef.current = null;
    setTeamBusy(false);
    setTeamSteps([]);
    if (!isTeamMode || !canTeamAudit || isPveUnsupported) {
      setTeamState(null);
      setTeamError(null);
      return undefined;
    }
    const seq = ++teamReqSeq.current;
    const ac = new AbortController();
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    setTeamState(null);
    setTeamError(null);

    const loadStatus = async () => {
      try {
        const res = await fetchTeamAudit(matchId, { side: teamSide, lang, tone: teamTone, model }, ac.signal);
        if (teamReqSeq.current !== seq || ac.signal.aborted) return;
        applyTeamResponse(res);
        if (res.status === 'running') {
          pollTimer = setTimeout(() => { void loadStatus(); }, 2500);
        } else if (res.status === 'none' && teamAutoRunRef.current) {
          const pending=teamAutoRunRef.current;
          teamAutoRunRef.current = null;
          if (pending.target===teamTarget && pending.choice.current()) void runTeamAuditRef.current(false,pending.choice);
        } else {
          teamAutoRunRef.current = null;
        }
      } catch (e) {
        if ((e as Error).name === 'AbortError' || teamReqSeq.current !== seq) return;
        if(e instanceof AgentApiError && modelLimit(e.code)) {
          applyTeamResponse({status:'unavailable',reason:e.code,retry_in_sec:e.retryAfterSec});
        } else setTeamState({ status: 'failed' });
      }
    };

    void loadStatus();
    return () => {
      ac.abort();
      teamPostAbortRef.current?.abort();
      teamPostAbortRef.current = null;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [isTeamMode, canTeamAudit, isPveUnsupported, matchId, teamSide, lang, teamTone, model]);

  const chat = useRef<ChatHandle>(null);
  const trackMapRef = useRef<HeroTrackMapHandle>(null);
  const tacticalStageRef = useRef<TacticalStageHandle>(null);
  const pendingMapSecondRef = useRef<number | null>(null);
  const [deepTab, setDeepTab] = useState<DeepTabId | null>(null);
  const [trackView, setTrackView] = useState<HeroTrackView | null>(null);
  const [isNarrow, setIsNarrow] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 1120px)').matches
      : false
  ));
  const [chatOpen, setChatOpen] = useState(() => !isNarrow);
  // Never silently start a paid run against a different source. Keep the
  // player's question editable after an expiry or an unavailable board.
  useEffect(() => {
    if (!incoming?.question || !heroKey || !state || isTeamMode || isPveUnsupported ||
        (incoming.hero && !sameReplaySeat(incoming.hero,heroKey)) || !chat.current || desk.current ||
        !(degradedAvailable || (hasTrace && playback === null))) return;
    if (ticket.current === incoming.ticket && !initialQuestion) return;
    ticket.current = incoming.ticket;
    chat.current.prefill(incoming.question);
    // A modal drawer on a phone would cover the replay retry button.
    if (!readLimit) setChatOpen(true);
    setRequest(null);
  }, [incoming, heroKey, state, isTeamMode, isPveUnsupported, degradedAvailable, hasTrace,
      playback, readLimit, initialQuestion, selection, parsing, avail]);

  useEffect(() => {
    setDeepTab(null);
    setTrackView(null);
    pendingMapSecondRef.current = null;
  }, [matchId, heroKey]);

  // A shared anchor can point inside a tab which is not initially mounted.
  useEffect(() => {
    if (location.hash === '#review-map') setDeepTab('map');
    if (location.hash === '#review-team') setDeepTab('scoreboard');
    if (location.hash === '#review-blueprint') setDeepTab('blueprint');
  }, [matchId, heroKey, location.hash]);

  // Resolve an incoming link once. A later click on a clock can select the
  // map without the previous #review-fixes anchor pulling the reader back.
  const reachedAnchor = useRef<string>();
  useEffect(() => {
    if (!location.hash.startsWith('#review-')) { reachedAnchor.current = undefined; return; }
    if (state?.status !== 'ready' || reachedAnchor.current === location.key) return;
    const target = document.getElementById(location.hash.slice(1));
    if (!target?.closest('.rd-notebook')) return;
    reachedAnchor.current = location.key;
    target.scrollIntoView?.({block:'start'});
  }, [location.hash, location.key, state?.status, deepTab, heroKey, board]);

  useEffect(() => {
    const pending = pendingTeamAskRef.current;
    if (!pending || isTeamMode || heroKey !== pending.hero || !chat.current) return;
    pendingTeamAskRef.current = null;
    setChatOpen(true);
    chat.current.ask(pending.label, pending.refs);
  }, [isTeamMode, heroKey, state]);

  useLayoutEffect(() => {
    if (deepTab !== 'map') return;
    const sec = pendingMapSecondRef.current;
    if (sec == null) return;
    pendingMapSecondRef.current = null;
    trackMapRef.current?.focusSecond(sec);
  }, [deepTab]);

  const jumpToMapSecond = (sec: number) => {
    if (desk.current) { desk.current.jump(sec); return; }
    if (state?.status === 'ready') {
      if (deepTab !== 'map') {
        // A citation opens the reviewed hero at its own time, even after inspecting another hero.
        setTrackView(null);
        pendingMapSecondRef.current = sec;
        setDeepTab('map');
        return;
      }
      trackMapRef.current?.focusSecond(sec);
      return;
    }
    tacticalStageRef.current?.jumpToSecond(sec, { openReplay: true });
  };

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(max-width: 1120px)');
    const onChange = (e: MediaQueryListEvent) => {
      setIsNarrow(e.matches);
      setChatOpen(!e.matches);
    };
    setIsNarrow(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const ask = (label: string, refs: string[]) => {
    desk.current?.ask();
    setChatOpen(true);
    chat.current?.ask(label, refs);
  };
  const openCoach = () => {
    desk.current?.ask();
    setChatOpen(true);
    chat.current?.focus();
  };
  const suggestions = useMemo(() => {
    const q1 = T.q1[lang] ?? T.q1.en;
    if (state?.status !== 'ready') {
      const qSwing = lang === 'zh'
        ? '这局最关键的转折团战发生在什么时候？'
        : lang === 'ru'
          ? 'Когда произошла главная переломная драка?'
          : lang === 'es'
            ? '¿Cuándo ocurrió la pelea clave que cambió la partida?'
            : 'Which teamfight was the biggest turning point?';
      return [q1, qSwing];
    }
    const first = state.review.findings[0]?.title;
    const qFinding = T.qFinding[lang] ?? T.qFinding.en;
    return [
      ...(first ? [lang === 'zh' ? `「${first}」——${qFinding}` : (lang === 'ru' || lang === 'es') ? `«${first}» — ${qFinding}` : `"${first}" — ${qFinding}`] : []),
      q1,
    ];
  }, [state, lang]);

  const { active: activeNav, navRef, navVisible } = useReviewSections(state?.status === 'ready' && !isTeamMode && (reportMode || playback===null), selection);

  const callback = useReadyCallback({
    matchId, selection, working: waitShown, step: journeyStep(avail, state), ready: state?.status === 'ready',
    lang, heroName: hero ? heroLabel(hero, lang) : null, verdict: state?.status === 'ready' ? state.review.verdict ?? null : null,
  });

  const modelPick = (label: string) => (
    <div className="ag-planpick-row" role="radiogroup" aria-label={label}>
      {offered.map((id) => (
        <button key={id} type="button" role="radio" aria-checked={(model ?? defaultModel) === id} className={`ag-chip-btn ${(model ?? defaultModel) === id ? 'is-on' : ''}`} onClick={() => pickModel(id)}>
          {labelForModel(id)}
          {/* The wait is part of the choice: said on the button, before the reader picks. Nothing for a model that was not timed. */}
          {waitForModel(id) && <span className="ag-chip-time"> · {waitForModel(id)}</span>}
        </button>
      ))}
    </div>
  );

  if (!valid) return <Shell><div className="ag-state"><h1>{t(T.invalid)}</h1><Link to={`/?lang=${lang}`} className="ag-btn">{t(T.home)}</Link></div></Shell>;
  const retryReplay=readLimit && !reportMode && <PlaybackRetry lang={lang}
    time={bookmark.current?.time ?? startAt} until={readLimit.until} retry={event=>{
      if (event.detail) bookmark.retryTap={at:event.timeStamp,x:event.clientX,y:event.clientY};
      // If the lookup was still waiting on this read, keep the question as
      // a draft. A replay retry must never submit it to a model.
      if (incoming && (!incoming.hero || sameReplaySeat(incoming.hero,seat)) &&
          (ticket.current!==incoming.ticket || initialQuestion)) {
        ticket.current=incoming.ticket;
        if (incoming.question) visit.draft??=incoming.question;
        setRequest(null);
      }
      retryFilm();
    }}/>;
  if (early && retryReplay) return <Shell wide>{retryReplay}</Shell>;
  if (early && playback) {
    const copy=playbackLabel(lang);
    return <Shell wide>
      <ReplayDesk key={deskKey} initialTime={startAt} initialEvent={startEvent} initialCamera={initialCamera} initialRole={initialRole} ref={desk} bookmark={bookmark}
        board={playback} lang={lang} review={null} chatting={null} chat={chat} hasChat={false}
        question="" won={null} onPlayer={pickHero} team={null} selfReplay="preview"
        status={<p role="status">{copy(availError?'matchDelayed':'matchLoading')}{availError &&
          <> <button type="button" className="rd-jump" onClick={retryOpen}>{t(T.retry)}</button></>}</p>}/>
    </Shell>;
  }
  if (availError && !avail) {
    const errBoard = board && <MatchBoard report={board} hero={isTeamMode ? null : heroKey} lang={lang} replayLead={null} replayLeadIs="net_worth" />;
    return (
      <Shell>
        <div className="ag-state">
          <h1>{t(T.availErrTitle)}</h1>
          <p>{t(T.availErrBody)}</p>
          <button type="button" className="ag-btn is-primary" onClick={retryOpen}>{t(T.retry)}</button>
        </div>
        {errBoard}
      </Shell>
    );
  }
  // A Midway run has four teammates. It has its own facts and never needs the PvP scoreboard.
  if (avail?.midway_match_id === matchId) {
    const slotParam = search.get('p');
    const slotHero = slotParam != null && /^\d+$/.test(slotParam)
      ? avail.midway_players?.find((p) => p.slot === Number(slotParam))?.hero ?? null
      : null;
    const redirectHero = search.get('hero') || slotHero || heroKey;
    const target = new URLSearchParams({ lang, tab: 'review', match: matchId, ...(redirectHero ? { hero: redirectHero } : {}) });
    return <MidwayRedirect intent={incoming} to={`/pve?${target.toString()}`} />;
  }
  if (!avail || (report === null && !avail.trace)) return <Shell><div className="ag-state" role="status"><p className="ag-pulse">{t(T.loading)}</p></div></Shell>;

  // The other perspective opens a new route. The current one is already named by the heading.
  const switchPerspective = roster.length > 0 && (hero || isTeamMode) && !degradedAvailable ? (
    <button type="button" className="ag-perspective" aria-label={t(isTeamMode ? TEAM_MODE_COPY.soloTab : TEAM_MODE_COPY.teamTab)} onClick={() => isTeamMode ? exitTeamAudit() : openTeamAudit()}>
      {isTeamMode ? <User size={16} /> : <Users size={17} />}
      {t(isTeamMode ? TEAM_MODE_COPY.soloTab : TEAM_MODE_COPY.teamTab)}
    </button>
  ) : null;

  // A written review that rests on the parsed replay has the replay's map on its page; one written from the match
  // record alone (the replay is gone) has none.
  const readyDegraded = state?.status === 'ready' && Boolean(
    state.source_mode === 'opendota_parsed_only'
    || state.review.source_mode === 'opendota_parsed_only'
    || (!hasTrace && degradedAvailable),
  );
  const readyWithMap = state?.status === 'ready' && hasTrace && !readyDegraded;
  const switchView=(report:boolean, position?:URLSearchParams)=>{
    const next=new URLSearchParams(search);
    if(report) next.set('view','report');
    else next.delete('view');
    if (position) {
      // Use the exact same public frame as the share button. Camera, speed
      // and inspected hero are local to this visit and stay off the URL.
      for (const key of frameParams) {
        const value=position.get(key);
        if (value==null) next.delete(key);
        else next.set(key,value);
      }
      // A video link must reopen its film. A local bookmark restores maps only.
      handoff.returnTo=!report || position.has('film') ? undefined : {source:frame,frame:frameKey(next),bookmark};
    }
    setSearch(next);
    if (typeof window.scrollTo==='function') window.scrollTo({top:0,behavior:'instant'});
  };

  // Once the page is about one hero, PosterHeader stands at the top; a team's page and the hero picker keep MatchHeroBanner.
  const posterAbove = Boolean(hero) && !isTeamMode;
  // The poster carries the page's heading (the hero, or the verdict), so a state under it is titled one level down.
  const StateTitle: 'h1' | 'h2' = posterAbove ? 'h2' : 'h1';
  const matchHeader = posterAbove && hero ? (
    <PosterHeader
      matchId={matchId}
      lang={lang}
      hero={hero}
      board={board}
      ink
      verdict={state?.status === 'ready' ? state.review.verdict ?? null : null}
      onPickHero={pickHero}
      autoSelectedMine={autoSelectedMine}
      extra={<>
        {reportMode && (playback || readLimit) && !readyDegraded && <button type="button" className="pz-utility" onClick={()=>switchView(false)}>
          {playbackLabel(lang)('field')}
        </button>}
        {switchPerspective}
      </>}
      onJumpTime={readyWithMap ? jumpToMapSecond : undefined}
    />
  ) : (
    <MatchHeroBanner
      matchId={matchId}
      lang={lang}
      hero={isTeamMode ? null : hero}
      roster={roster}
      board={board}
      onPickHero={(k) => {
        if (isTeamMode && k) exitTeamAudit(k);
        else pickHero(k);
      }}
      autoSelectedMine={!isTeamMode && autoSelectedMine}
      extra={switchPerspective}
    />
  );
  const header = <>{!readyDegraded && retryReplay}{matchHeader}</>;
  const replayLead = avail?.trace ? avail.radiant_gold_lead ?? avail.radiant_net_worth_lead ?? null : null;
  const replayLeadIs: 'gold' | 'net_worth' = avail?.trace && avail.radiant_gold_lead ? 'gold' : 'net_worth';
  const hasGoldCurve = Boolean(
    (Array.isArray(board?.timeline?.radiant_gold_adv) && board!.timeline!.radiant_gold_adv.filter((v) => typeof v === 'number' && Number.isFinite(v)).length > 2)
    || (Array.isArray(replayLead) && replayLead.filter((v) => typeof v === 'number' && Number.isFinite(v)).length > 2),
  );
  const byokAvailable = !inDsh && avail.byok_supported === true;
  const canInstantChat = Boolean(
    (hasTrace || degradedAvailable)
    && hero
    && !isTeamMode
    && !isPveUnsupported
    && !readyDegraded
    && !parsing
    && state != null
    && (state.status === 'ready' || avail.model_configured || (byokAvailable && byokKey)),
  );
  const askAboutHero = canInstantChat
    ? (slug: string, name: string) => {
      const label = lang === 'zh'
        ? `${name} 的出装与团战表现`
        : lang === 'ru'
          ? `Сборка и вклад ${name}`
          : lang === 'es'
            ? `Objetos e impacto de ${name}`
            : `${name} build & fight impact`;
      ask(label, [`fights:${slug}`, `build:${slug}`]);
    }
    : undefined;
  // Keep all ten shortcuts beside the scoreboard where the lineups can be compared.
  // A focus brought in from a player's history still belongs at the top.
  const renderScoreboard = (showGoldCurve: boolean) => board && (
    <>
      {posterAbove && hero && (
        <StudioContextBar lang={lang} roster={roster} activeHero={hero.hero} board={board} onPickHero={pickHero} />
      )}
      <MatchBoard
        report={board}
        hero={isTeamMode ? null : heroKey}
        lang={lang}
        replayLead={replayLead}
        replayLeadIs={replayLeadIs}
        showGoldCurve={showGoldCurve}
        onAskHero={askAboutHero}
        onJumpTime={hasTrace && !readyDegraded ? jumpToMapSecond : undefined}
      />
    </>
  );
  const scoreboard = renderScoreboard(true);
  const studioContextBar = posterAbove && hero && originContext ? (
    <StudioContextBar
      lang={lang}
      roster={[]}
      activeHero={hero.hero}
      origin={originContext}
      onPickHero={pickHero}
      onAskFocus={canInstantChat ? (focusText) => {
        setChatOpen(true);
        chat.current?.send(focusText);
      } : undefined}
    />
  ) : null;
  const activeHeroSeat = hero
    ? board?.players?.find((p) => (hero.hero_id != null && p.hero.id === hero.hero_id) || p.hero.slug === hero.hero) ?? null
    : null;
  const activeHeroPortraitUrl = activeHeroSeat?.hero.img ?? null;
  const activeByokSig = state?.status === 'ready' && state.byok === true
    ? (typeof state.review_sig === 'string' && state.review_sig
      ? state.review_sig
      : typeof state.byok_review_sig === 'string' && state.byok_review_sig
        ? state.byok_review_sig
        : null)
    : null;
  const signedByokReview = state?.status === 'ready' && activeByokSig
    ? { review: state.review, sig: activeByokSig }
    : null;
  const instantChatRail = canInstantChat && hero ? (
    <ChatRail
      key={incoming?.ticket ?? 'link'}
      ref={chat}
      visit={visit}
      sourceNote={degradedAvailable ? t(T.degradedBannerBody) : undefined}
      matchId={matchId}
      hero={hero.hero}
      lang={lang}
      suggestions={degradedAvailable ? [] : suggestions}
      model={model}
      byokSupported={byokAvailable}
      byokReview={signedByokReview}
      waitingReview={state?.status !== 'ready'}
      heroName={heroLabel(hero, lang)}
      heroImg={activeHeroPortraitUrl}
      open={chatOpen}
      drawer={isNarrow}
      onCollapse={() => setChatOpen(false)}
      onJumpTime={hasTrace && !readyDegraded ? (sec) => {
        if (isNarrow) setChatOpen(false);
        jumpToMapSecond(sec);
      } : undefined}
    />
  ) : null;
  const ownModelNote = (ownModel || reviewLimit) && (
    <OwnModelCallout
      where="refused"
      limit={reviewLimit}
      daily={ownModel === 'daily'}
      callerDaily={ownModel === 'caller_daily'}
      byokSupported={byokAvailable}
      matchId={matchId}
      onByokReady={() => void go()}
    />
  );
  const handleDemUploaded = async () => {
    const ok = await refreshAvailability();
    if (!ok) throw new Error('refresh_failed');
  };
  const canLocalImport = Boolean(avail.can_import_local_dem && runtime.importLocalDem);
  const demCardMode: 'local' | 'upload' | null = canLocalImport ? 'local' : avail.can_upload_dem === true ? 'upload' : null;
  const uploadCard = demCardMode ? (
    <DemUploadCard key={matchId} matchId={matchId} lang={lang} mode={demCardMode} onUploaded={handleDemUploaded} />
  ) : null;
  const compactUploadCard = demCardMode ? (
    <DemUploadCard key={matchId} matchId={matchId} lang={lang} mode={demCardMode} compact onUploaded={handleDemUploaded} />
  ) : null;
  const dead = (title: Bi, body: Bi, retry = false, own = false, onRetry: () => void = again, extra: React.ReactNode = null) => (
    <Shell>{header}
      <div className="ag-state">
        <StateTitle>{t(title)}</StateTitle>
        {reviewLimit ? ownModelNote : <p>{t(body)}</p>}
        {retry && <button type="button" className="ag-btn is-primary" onClick={onRetry} disabled={Boolean(wait)}>{t(T.retry)}</button>}
        {!reviewLimit && <>
          {(notice ?? waitNotice) && <p className="ag-warn" role="alert">{notice ?? waitNotice}</p>}
          {own ? <OwnModelCallout where="refused" byokSupported={byokAvailable} matchId={matchId} onByokReady={() => void go()} /> : ownModelNote}
        </>}
        {extra}
      </div>{scoreboard}
    </Shell>
  );

  const degradedBanner = (
    <aside className="ag-degraded-banner" role="note" aria-label={t(T.degradedBadge)}>
      <div className="ag-degraded-head">
        <span className="ag-degraded-badge">{t(T.degradedBadge)}</span>
        <strong className="ag-degraded-title">{t(T.degradedBannerTitle)}</strong>
      </div>
      <p className="ag-degraded-body">{t(T.degradedBannerBody)}</p>
      {compactUploadCard}
    </aside>
  );

  // Other bots and events keep their recorded facts. Never send them to the PvP coach.
  if (isPveUnsupported) {
    const pveModeName = board?.match?.match_type_label?.[lang]
      ?? board?.match?.match_type_label?.en
      ?? avail?.match_type_label?.[lang]
      ?? avail?.match_type_label?.en
      ?? board?.match?.mode?.[lang]
      ?? board?.match?.mode?.en
      ?? t(T.pveFallbackMode);
    const pveHeader = (
      <MatchHeroBanner
        matchId={matchId}
        lang={lang}
        hero={null}
        roster={[]}
        board={board}
        onPickHero={pickHero}
        autoSelectedMine={false}
        extra={null}
      />
    );
    return (
      <Shell>
        {pveHeader}
        <section className="ag-event-lead">
          <h1>{pveModeName} · {t(T.pveTitle)}</h1>
          <p>{t(T.pveBody)}</p>
        </section>
        {board && <EventRecord key={matchId} board={board} lang={lang} hero={search.get('hero')} />}
      </Shell>
    );
  }

  if (guidedEntry && !heroKey && steam?.initial) {
    return <Shell><div className="rd-search-steam" role="status">{playbackLabel(lang)('steamSearch')}</div></Shell>;
  }
  if (guidedEntry && !heroKey && !hasTrace && avail.can_parse && ((submittedHere && !routeModel) || parsing)) {
    if (parse?.status==='failed' && parse.reason==='replay_gone')
      return dead(T.goneTitle, T.goneBody, false, false, again, uploadCard);
    if (wait || notice || parse?.status==='failed')
      return dead(T.parseFailedTitle, T.parseFailedBody, parse?.status!=='failed' || !parse.final, false, () => void prepareReplay(), uploadCard);
    return <ReviewWaitingView header={header} scoreboard={scoreboard} callbackButton={callback.button}
      matchId={matchId} heroKey={null} lang={lang} roster={roster} avail={avail} state={null}
      hasTrace={false} parsing={true} workTime={null}/>;
  }
  if (roster.length === 0) {
    const errCode = scoreboardError?.code?.toUpperCase();
    const errStatus = scoreboardError?.status;
    if (errStatus === 429 || errCode === 'RATE_LIMITED') {
      return dead(T.scoreboardRateTitle, T.scoreboardRateBody, true, false, retryOpen);
    }
    if (errStatus === 422 || errCode === 'INSUFFICIENT') {
      return dead(T.scoreboardInsufficientTitle, T.scoreboardInsufficientBody, true, false, retryOpen);
    }
    const isNotFound = errStatus === 404 || errCode === 'NOT_FOUND';
    if (scoreboardError && !isNotFound) {
      return dead(T.scoreboardUpstreamTitle, inDsh ? T.scoreboardUpstreamBodyDsh : T.scoreboardUpstreamBody, true, false, retryOpen);
    }
    return dead(T.notFound, T.notFoundBody, true, false, retryOpen);
  }

  // Check replay_gone BEFORE rendering HeroPickerView when neither trace nor degraded_available exists,
  // so visitors do not pick a hero only to hit a dead screen.
  if (!hasTrace && !degradedAvailable && !isTeamMode && parse?.status === 'failed' && parse.reason === 'replay_gone') {
    return dead(T.goneTitle, T.goneBody, false, false, again, uploadCard);
  }

  if (isTeamMode) {
    if (!canTeamAudit) {
      if (parse?.status === 'failed') {
        if (parse.reason === 'replay_gone') return dead(T.goneTitle, T.goneBody, false, false, again, uploadCard);
        if (parse.reason === 'no_replay_url') return dead(T.noUrlTitle, awaitingReplay ? T.noUrlWaiting : T.noUrlBody, true, false, () => void startTeamPrepare(), uploadCard);
        if (retryingDownload) return dead(T.slowTitle, T.slowBody, true, false, () => void startTeamPrepare());
        return dead(T.parseFailedTitle, T.parseFailedBody, !parse.final, false, () => void startTeamPrepare());
      }
      if (!avail.can_parse) return dead(T.offTitle, T.offBody);
      if (parsing || teamPendingParse) {
        return (
          <ReviewWaitingView
            header={header}
            scoreboard={scoreboard}
            callbackButton={callback.button}
            matchId={matchId}
            heroKey={null}
            lang={lang}
            roster={roster}
            avail={avail}
            state={null}
            hasTrace={false}
            parsing={true}
            workTime={null}
          />
        );
      }
      return (
        <Shell>
          {header}
          <div className="ag-state">
            <h1>{t(TEAM_MODE_COPY.parseTitle)}</h1>
            <p>{t(TEAM_MODE_COPY.parseBody)}</p>
            <div className="ag-start-cta">
              <button
                type="button"
                className="ag-btn is-primary"
                disabled={Boolean(wait)}
                onClick={() => void startTeamPrepare()}
              >
                {t(TEAM_MODE_COPY.parseBtn)}
              </button>
              {!reviewLimit && (notice ?? waitNotice) && <p className="ag-warn" role="alert">{notice ?? waitNotice}</p>}
              {ownModelNote}
            </div>
          </div>
          {scoreboard}
        </Shell>
      );
    }

    return (
      <Shell wide>
        {header}
        <TeamAuditView
          matchId={matchId}
          lang={lang}
          roster={roster}
          board={board}
          side={teamSide}
          tone={teamTone}
          model={model}
          modelConfigured={avail.model_configured}
          byokReady={Boolean(byokAvailable && byokKey)}
          degraded={!hasTrace && degradedAvailable}
          steps={teamSteps}
          state={teamState}
          busy={teamBusy}
          error={teamError}
          onChangeSide={setTeamSide}
          onChangeTone={setTeamTone}
          onRun={(refresh) => void runTeamAudit(Boolean(refresh))}
          onSwitchSolo={() => exitTeamAudit()}
          onInspectHero={(hk) => exitTeamAudit(hk)}
          onAskCulprit={(hk, label, refs) => {
            pendingTeamAskRef.current = { hero: hk, label, refs };
            exitTeamAudit(hk);
          }}
        />
        {scoreboard}
      </Shell>
    );
  }

  if (!hero) {
    return (
      <HeroPickerView
        header={header}
        banner={degradedAvailable ? degradedBanner : null}
        matchId={matchId}
        lang={lang}
        roster={roster}
        board={board}
        arrivedBy={arrivedBy}
        hasUnknownHeroParam={search.has('hero')}
        onPickHero={pickHero}
        onOpenTeamAudit={() => openTeamAudit()}
      />
    );
  }

  // A playable trace remains useful even during a model outage.
  if (!reportMode && playback===undefined && hasTrace && !readyDegraded) {
    const ready = state?.status === 'ready' && state.review.hero === hero.hero && state.review.lang === lang
      && String(state.review.match_id) === matchId ? state.review : null;
    return <Shell wide>{ready && <div className="rd-desk rd-pending">
      <div className="rd-reading"><div className="rd-chapter"><MatchReading review={ready} lang={lang}/></div></div>
    </div>}<p className="rd-loading" role="status">{playbackLabel(lang)('loading')}</p></Shell>;
  }
  if (state?.status !== 'ready' && (reportMode || !playback)) {
    if (!degradedAvailable && parse?.status === 'failed') {
      if (parse.reason === 'replay_gone') return dead(T.goneTitle, T.goneBody, false, false, again, uploadCard);
      if (parse.reason === 'no_replay_url') return dead(T.noUrlTitle, awaitingReplay ? T.noUrlWaiting : T.noUrlBody, true, false, again, uploadCard);
      if (retryingDownload) return dead(T.slowTitle, T.slowBody, true);
      return dead(T.parseFailedTitle, T.parseFailedBody, !parse.final);
    }
    if (!canReview && !avail.can_parse) return dead(T.offTitle, T.offBody);
    if (state?.status === 'failed') {
      if (state.reason === 'internal_error') {
        return dead(T.internalErrorTitle, inDsh ? T.internalErrorBodyDsh : T.internalErrorBody, false);
      }
      return dead(T.failedTitle, T.failedBody, true);
    }
    if (inDsh && canReview && !avail.model_configured) return dead(T.dshNoModelTitle, T.dshNoModel);
    if (state?.status === 'unavailable' || (canReview && !avail.model_configured && !(byokAvailable && byokKey))) return dead(T.unavailableTitle, T.unavailable, state?.status === 'unavailable' && (state.retry_in_sec != null || Boolean(reviewLimit)), true);
  }

  let readySubnav: React.ReactNode = null;
  const evidenceContext: EvidenceQueryContext | undefined = state?.status !== 'ready' ? undefined
    : state.byok
      ? { snapshot: 'live', localSnapshot: (state.baseline_snapshot as EvidenceQueryContext['localSnapshot']) ?? null }
      : { model: writtenBy, version: Number.isInteger(state.prompt_version) ? state.prompt_version : null };
  let stageMainContent: React.ReactNode = null;
  let momentIndex: React.ReactNode = null;
  let forceWideShell = Boolean(instantChatRail);

  if (state?.status === 'ready') {
    forceWideShell = true;
    const isDegradedReview = readyDegraded;
    const showTraceVisuals = readyWithMap;
    if (showTraceVisuals && !isDegradedReview) {
      momentIndex = <div className="ht-shell">
        <ReviewMoments key={selection} review={state.review} matchId={matchId} hero={hero.hero}
          playback={playback} lang={lang} evidenceContext={evidenceContext} onAsk={ask} onJumpTime={jumpToMapSecond} />
      </div>;
    }
    const staleVersion = state.stale_version === true && Number.isInteger(state.prompt_version);
    const latestVersion = Number.isInteger(state.latest_prompt_version) ? state.latest_prompt_version : null;
    const staleText = staleVersion
      ? (latestVersion != null
        ? t(T.cacheStaleText).replace('{v}', String(state.prompt_version)).replace('{latest}', String(latestVersion))
        : t(T.cacheStaleTextPlain).replace('{v}', String(state.prompt_version)))
      : null;
    const regenLabel = latestVersion != null
      ? t(T.cacheRegen).replace('{latest}', String(latestVersion))
      : t(T.cacheRegenPlain);
    const refreshFailedMsg = state.refresh_failed ? t(T.cacheRegenFailed) : null;
    const heroSeat = board?.players?.find((p) => (hero.hero_id != null && p.hero.id === hero.hero_id) || p.hero.slug === state.review.hero || p.hero.slug === hero.hero);
    const shareWon = typeof board?.match?.radiant_win === 'boolean'
      ? (hero.team === 'radiant' ? board.match.radiant_win : !board.match.radiant_win)
      : null;
    const completeKda = (values:unknown):values is [number,number,number] =>
      Array.isArray(values) && values.length===3 && values.every(Number.isFinite);
    const shareKda = completeKda(heroSeat?.kda) ? heroSeat.kda : null;
    const shareDurationSec = typeof board?.match?.duration === 'number' && Number.isFinite(board.match.duration)
      ? board.match.duration
      : null;
    const heroImgs = Object.fromEntries(
      roster
        .map((h) => {
          const img = board?.players?.find((p) => (h.hero_id != null && p.hero?.id === h.hero_id) || p.hero?.slug === h.hero)?.hero?.img ?? null;
          return img ? [h.hero, img] : null;
        })
        .filter((x): x is [string, string] => Boolean(x)),
    );
    const hasCheckup = Boolean(matchId && state.review.hero && !isDegradedReview);
    const hasDeepSection = Boolean(
      state.review.draft_blueprint
      || board
      || hasCheckup
      || showTraceVisuals,
    );
    const navItems = [
      { id: 'review-lead', label: t(T.navTop) },
      ...((state.review.findings?.length ?? 0) > 0 ? [{ id: 'review-fixes', label: t(T.navFixes) }] : []),
      { id: 'review-turn', label: t(T.navTurn) },
      ...(hasDeepSection ? [{ id: 'review-deep', label: t(T.navDeep) }] : []),
    ];
    const reviewScoreboard = renderScoreboard(!hasGoldCurve);
    const scoreboardCurve = hasGoldCurve ? (
      <MatchGoldCurve
        report={board}
        hero={heroKey}
        lang={lang}
        replayLead={replayLead}
        replayLeadIs={replayLeadIs}
        onJumpTime={showTraceVisuals ? jumpToMapSecond : undefined}
      />
    ) : null;
    // The expanded evidence uses the same three series and exact replay links as
    // the overview. Only a scoreboard without a usable timeline needs its own curve.
    let turnGoldCurve = scoreboardCurve;
    if (playback && showTraceVisuals && reportMode && playback.me === state.review.hero &&
        String(state.review.match_id) === playback.match_id && state.review.lang === lang) {
      const stops = coachStops(state.review, playback);
      const watch = (time: number, ref?: string) => {
        const target = shareReplay('https://dota2.ai', playback, lang, time, ref);
        switchView(false, new URL(target).searchParams);
      };
      turnGoldCurve = <InkTrends scrub board={playback} scoreboard={board} lang={lang} stops={stops}
        onStop={index => watch(stops[index].t, stopRef(stops[index]))}
        onTime={watch} fallback={scoreboardCurve} />;
    }
    const droppedNote = (state.verification?.dropped ?? 0) > 0 ? `${state.verification!.dropped} ${t(T.dropped)}.` : '';
    const degradedLead = isDegradedReview ? t(T.degradedChecked) : '';
    const checkedText = [degradedLead, droppedNote].filter(Boolean).join(' ');
    const reviewMetaExtra = (
      <>
        {checkedText && <p className="ag-checked">{checkedText}</p>}
        {offered.length > 1 && !state.byok && (
          <div className="ag-modelbar is-after">
            <span>{t(T.modelBy)}</span>
            {modelPick(t(T.modelBy))}
          </div>
        )}
        <p className="ag-cache-boundary">{t(inDsh ? T.cacheDsh : state.byok ? T.cacheLocalByok : T.cacheWeb)}</p>
      </>
    );
    readySubnav = (
      <nav ref={navRef} className="ag-subnav" aria-label={t(T.navLabel)}>
        <div className="ag-subnav-links">
          {navItems.map((item) => (
            <a
              key={item.id}
              href={`#${item.id}`}
              className={`ag-subnav-link${activeNav === item.id ? ' is-active' : ''}`}
              aria-current={activeNav === item.id ? 'location' : undefined}
            >
              {item.label}
            </a>
          ))}
        </div>
        <div className="ag-subnav-tools">
          <WatchSpectraMatchLink matchId={matchId} lang={lang} variant="subnav" />
          <button
            type="button"
            className="ag-subnav-coach"
            aria-label={isNarrow ? t(!chatOpen && navVisible ? T.coachFab : T.coachJump) : undefined}
            title={isNarrow ? t(T.coachFab) : undefined}
            aria-controls="coach-rail"
            aria-expanded={chatOpen}
            onClick={() => chatOpen ? setChatOpen(false) : openCoach()}
          >
            {isNarrow ? <CoachChatIcon size={13} /> : chatOpen ? <PanelToggleIcon open={true} size={13} /> : <CoachChatIcon size={13} />}
            <span>{t(isNarrow ? T.coachJump : chatOpen ? T.coachHide : T.coachShow)}</span>
          </button>
        </div>
      </nav>
    );
    stageMainContent = (
      <>
        {state.byok === true && (
          <aside className="ag-cache-banner" role="note">
            <div className="ag-cache-banner-row">
              <div className="ag-cache-banner-copy">
                <span className="ag-cache-badge">{t(T.byokLocalBadge)}</span>
                <p className="ag-cache-text">{t(T.byokLocalText)}</p>
              </div>
              <button type="button" className="ag-btn ag-cache-regen" onClick={clearLocalByok}>
                {t(T.byokLocalClear)}
              </button>
            </div>
          </aside>
        )}
        {staleVersion && staleText && (
          <aside className="ag-cache-banner" role="note">
            <div className="ag-cache-banner-row">
              <div className="ag-cache-banner-copy">
                <span className="ag-cache-badge">{t(T.cacheStaleBadge).replace('{v}', String(state.prompt_version))}</span>
                <p className="ag-cache-text">{staleText}</p>
              </div>
              {(avail.model_configured || (byokAvailable && byokKey)) && (
                <button type="button" className="ag-btn ag-cache-regen" onClick={go} disabled={Boolean(wait) || refreshing}>
                  {regenLabel}
                </button>
              )}
            </div>
            {!reviewLimit && (notice ?? waitNotice ?? refreshFailedMsg) && <p className="ag-warn" role="alert">{notice ?? waitNotice ?? refreshFailedMsg}</p>}
            {ownModelNote}
          </aside>
        )}
        {state.baseline_snapshot_recorded === false && (
          <aside className="ag-cache-banner ag-baseline-unrecorded" role="note">
            <p className="ag-cache-text">{t(T.baselineSnapshotNotRecorded)}</p>
          </aside>
        )}
        <ReviewDoc
          matchId={matchId}
          review={state.review}
          lang={lang}
          heroes={roster}
          heroImgs={heroImgs}
          playerAccountId={selectedPlayerAccountId}
          playerRole={heroSeat?.role ?? selectedPlayerRole}
          degraded={isDegradedReview}
          degradedExtra={isDegradedReview ? compactUploadCard : null}
          onAsk={ask}
          onJumpTime={showTraceVisuals ? jumpToMapSecond : undefined}
          goldCurve={turnGoldCurve}
          trackMap={showTraceVisuals ? <HeroTrackMap key={`${matchId}:${hero.hero}`} ref={trackMapRef} anchorId="tactical-map"
            matchId={matchId} hero={hero.hero} lang={lang} heroes={roster} onAsk={ask}
            initialView={trackView} onViewChange={setTrackView} /> : null}
          board={reviewScoreboard}
          share={state.byok ? null : <ShareBar matchId={matchId} hero={hero.hero} heroName={heroLabel(hero, lang)} lang={lang} model={writtenBy} review={state.review} won={shareWon} kda={shareKda} durationSec={shareDurationSec} />}
          metaExtra={reviewMetaExtra}
          deepTab={deepTab}
          onDeepTabChange={setDeepTab}
          runMeta={state.usage || Number.isInteger(state.steps) ? {
            model: state.model,
            steps: state.steps,
            tool_calls: state.tool_calls,
            repair_rounds: state.repair_rounds,
            truncation_retries: state.truncation_retries,
            usage: state.usage ?? null,
            usage_source: state.usage_source ?? state.usage?.source ?? null,
          } : null}
          feedback={Number.isInteger(state.prompt_version) && !state.stale_version && !state.byok ? { model: writtenBy, version: state.prompt_version as number } : null}
          evidenceContext={evidenceContext}
        />
      </>
    );
  } else if (working) {
    const waitingStage = hasTrace && heroKey && !parsing && !retryReplay ? (
      <TacticalStage
        ref={tacticalStageRef}
        matchId={matchId}
        hero={heroKey}
        lang={lang}
        roster={roster}
        board={board}
        replayLead={replayLead}
        replayLeadIs={replayLeadIs}
        onAsk={canInstantChat ? ask : undefined}
      />
    ) : null;
    stageMainContent = (
      <ReviewWaitingView
        header={header}
        titleAs={StateTitle}
        scoreboard={renderScoreboard(!waitingStage)}
        callbackButton={callback.button}
        matchId={matchId}
        heroKey={heroKey}
        lang={lang}
        roster={roster}
        avail={avail}
        state={state}
        hasTrace={hasTrace}
        parsing={parsing}
        workTime={workTime}
        onAsk={canInstantChat ? ask : undefined}
        tacticalStage={waitingStage}
        embedded
      />
    );
  } else if (retryReplay && !reviewLimit) {
    stageMainContent = <>
      <button type="button" className="ag-btn" onClick={()=>switchView(true)}>{playbackLabel(lang)('record')}</button>
      {renderScoreboard(true)}
    </>;
  } else {
    const startStage = hasTrace && heroKey && state && !retryReplay ? (
      <TacticalStage
        ref={tacticalStageRef}
        matchId={matchId}
        hero={heroKey}
        lang={lang}
        roster={roster}
        board={board}
        replayLead={replayLead}
        replayLeadIs={replayLeadIs}
        onAsk={canInstantChat ? ask : undefined}
      />
    ) : null;
    stageMainContent = (
      <>
        {degradedAvailable && degradedBanner}
        <div className="ag-state">
          {canReview && !state ? <p className="ag-pulse" role="status">{t(T.loading)}</p> : (
            <>
              <StateTitle>{t(degradedAvailable ? T.degradedGoTitle : T.goTitle)}</StateTitle>
              <p>{t(degradedAvailable ? T.degradedGoBody : T.goBody)}{lang === 'zh' ? '' : ' '}{goTime ?? ''}</p>
              <div className="ag-start-cta">
                <button type="button" className="ag-btn is-primary" onClick={go} disabled={Boolean(wait)}>{t(degradedAvailable ? T.degradedGo : T.go)}</button>
                {state?.status === 'unknown_hero' && <p className="ag-warn">{t(T.unknownHero)}</p>}
                {!reviewLimit && (notice ?? waitNotice) && <p className="ag-warn" role="alert">{notice ?? waitNotice}</p>}
                {ownModelNote}
                {byokAvailable && !ownModel && <ByokKeyBar onSaved={() => void go()} />}
                <p className="ag-cache-boundary is-start">{t(inDsh ? T.cacheStartDsh : (byokAvailable && byokKey ? T.cacheLocalByok : T.cacheStartWeb))}</p>
              </div>
              {offered.length > 1 && (
                <fieldset className="ag-planpick">
                  <legend>{t(T.modelAsk)}</legend>
                  <p>{t(T.modelWhy)}</p>
                  {modelPick(t(T.modelAsk))}
                </fieldset>
              )}
            </>
          )}
        </div>
        {startStage}
        {renderScoreboard(!startStage)}
      </>
    );
  }

  // Always keep ChatRail mounted at the exact same React slot across none -> running -> ready
  // so in-flight chat turns and user drafts are never aborted or lost when review status transitions.
  const activeChatRail = state?.status === 'ready' ? (
    <ChatRail
      key={incoming?.ticket ?? 'link'}
      ref={chat}
      visit={visit}
      sourceNote={degradedAvailable ? t(T.degradedBannerBody) : undefined}
      matchId={matchId}
      hero={hero.hero}
      lang={lang}
      suggestions={degradedAvailable ? [] : suggestions}
      model={model}
      byokSupported={byokAvailable}
      byokReview={signedByokReview}
      waitingReview={false}
      heroName={heroLabel(hero, lang)}
      heroImg={activeHeroPortraitUrl}
      open={chatOpen}
      drawer={isNarrow}
      onCollapse={() => setChatOpen(false)}
      onJumpTime={readyWithMap ? (sec) => {
        if (isNarrow) setChatOpen(false);
        jumpToMapSecond(sec);
      } : undefined}
    />
  ) : instantChatRail;

  if (!reportMode && playback && !readyDegraded) {
    const won=typeof board?.match?.radiant_win==='boolean'
      ? (hero.team==='radiant')===board.match.radiant_win : null;
    const noModel=!avail.model_configured && !(byokAvailable && byokKey);
    const isReady=state?.status==='ready';
    const copy=playbackLabel(lang);
    const failed=state?.status==='failed';
    const unavailable=state?.status==='unavailable';
    const internal=failed && state.reason==='internal_error';
    const archived=isReady && state.stale_version===true && Number.isInteger(state.prompt_version);
    const retryable=statusOnly || (!noModel && !internal && (!unavailable || state.retry_in_sec!=null || Boolean(reviewLimit)));
    const problem=()=>{
      if (isReady || notice || waitNotice || reviewLimit) return;
      if (statusOnly) return copy('unread');
      if (noModel) return inDsh ? copy('dshModel') : t(T.unavailable);
      if (unavailable) return t(T.unavailable);
      if (internal) return t(inDsh ? T.internalErrorBodyDsh : T.internalErrorBody);
      if (failed) return copy(inDsh ? 'dshInterrupted' : 'interrupted');
    };
    return <Shell wide>
      {studioContextBar}
      <ReplayDesk key={deskKey} initialEvent={startEvent} ref={desk} bookmark={bookmark} evidenceContext={evidenceContext} board={playback} scoreboard={board} side={hero.team} lang={lang} review={isReady && !archived ? state.review : null}
        archive={archived && <aside className="ag-cache-banner" role="note">
          <div className="ag-cache-banner-row">
            <span>{t(T.cacheStaleTextPlain).replace('{v}',String(state.prompt_version))}</span>
            {!noModel && <button type="button" className="ag-btn ag-cache-regen" onClick={go}
              disabled={Boolean(wait) || refreshing}>{t(T.cacheRegenPlain)}</button>}
            <button type="button" className="ag-btn" onClick={()=>switchView(true)}>{copy('review')}</button>
          </div>
        </aside>}
        chatting={activeChatRail} chat={chat} question={initialQuestion} questionChoice={incoming?.choice} spectator={spectator} steam={steam}
        questionTime={incoming?.time} questionEvent={incoming?.eventRef}
        onQuestionSent={()=>setRequest(null)} initialTime={startAt} initialCamera={initialCamera} initialRole={initialRole} won={won}
        onPlayer={pickHero} start={again} startLabel={retryable ? t(failed || unavailable ? T.retry : T.go) : null}
        working={working || !state} disabled={Boolean(wait)} problem={problem()} selfReplay={reviewLimit && !isReady ? 'limit' : undefined}
        status={<>
          {byokAvailable && !reviewLimit && !isReady && !byokKey && noModel && <ByokKeyBar onSaved={()=>void go()}/>}
          {!reviewLimit && (notice ?? waitNotice) && <p role="alert">{notice ?? waitNotice}</p>}
          {ownModelNote}
        </>} team={switchPerspective} report={position=>switchView(true,position)} hasChat={!!visit.turns?.length}/>
    </Shell>;
  }

  // The sticky coach button replaces the floating trigger while it is visible on a phone.
  const activeChatFab = activeChatRail && !chatOpen && !(isNarrow && navVisible) ? (
    <button
      type="button"
      className="ag-chat-fab"
      aria-label={t(T.coachFab)}
      aria-controls="coach-rail"
      aria-expanded={false}
      onClick={openCoach}
    >
      <CoachChatIcon size={16} />
      <span>{t(T.coachFab)}</span>
    </button>
  ) : null;

  const notes = (
    <>
      {header}
      {momentIndex}
      {activeChatRail ? (
        <div className="ag-layout" data-chat-open={chatOpen ? 'true' : 'false'}>
          {readySubnav}
          <div className="ag-stage-main">{stageMainContent}</div>
          {activeChatRail}
        </div>
      ) : stageMainContent}
      {activeChatFab}
    </>
  );
  return (
    <Shell wide={forceWideShell}>
      {studioContextBar}
      <ReplayDesk lang={lang} hero={hero.hero} perspective={heroLabel(hero,lang)} notes={notes}
        time={startAt} onReturn={reportMode && (playback || readLimit) && !readyDegraded ? ()=>switchView(false) : undefined}/>
    </Shell>
  );
};
