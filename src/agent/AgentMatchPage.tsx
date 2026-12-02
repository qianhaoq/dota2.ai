import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Shell } from '../coach/CoachApp';
import { useLang } from '../coach/ui';
import { OwnModelCallout } from '../coach/OwnModel';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { ChatRail, type ChatHandle } from './ChatRail';
import { EvidenceCard } from './EvidenceCard';
import { MatchBoard } from './MatchBoard';
import { FightStrip, PLAN_INTENTS, ReviewDoc, type Fight } from './ReviewDoc';
import {
  AgentApiError,
  fetchEvidence,
  fetchTeamAudit,
  runFocusCheckApi,
  runTeamAuditApi,
  type TeamAuditRequestedSide,
  type TeamAuditResponse,
  type TeamAuditSide,
  type TeamAuditTone,
} from './api';
import { TeamAuditView } from './TeamAuditView';
import {
  clearFocusCard,
  normalizeFocusRole,
  saveFocusCheck,
  useFocusChecks,
  type FocusVerdict,
} from '../coach/goalStore';
import { HeroTrackMap, type HeroTrackMapHandle } from './HeroTrackMap';
import { MatchHeroBanner } from './MatchHeroBanner';
import { usePosterHero } from './usePosterHero';
import { PosterHeader } from './PosterHeader';
import { useFlags } from '../v2/FlagsProvider';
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
import { ReviewWaitingView } from './ReviewWaitingView';
import { DemUploadCard } from './DemUploadCard';
import './agent.css';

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

const FOCUS_CHECK_COPY = {
  eyebrow: { en: 'Pinned next-game focus', zh: '已置顶的练习课题', ru: 'Закреплённый фокус' },
  from: { en: 'from #{id}', zh: '来自 #{id}', ru: 'из #{id}' },
  checkBtn: { en: 'Check against this match', zh: '用本局检验练习课题', ru: 'Проверить по этому матчу' },
  recheckBtn: { en: 'Re-check', zh: '重新检验', ru: 'Проверить снова' },
  checking: { en: 'Checking this match…', zh: '正在检验本局录像…', ru: 'Проверяем матч…' },
  clear: { en: 'Clear', zh: '取消', ru: 'Сбросить' },
  error: { en: 'Could not evaluate the focus card right now.', zh: '暂时无法检验该练习课题。', ru: 'Не удалось проверить фокус сейчас.' },
  verdict: {
    practiced: { en: 'Practiced', zh: '已执行到位', ru: 'Выполнено' },
    needs_work: { en: 'Needs work', zh: '仍需强化', ru: 'Нужна работа' },
    not_triggered: { en: 'Not triggered', zh: '本局未触发', ru: 'Не проявилось' },
  } as Record<FocusVerdict, Bi>,
};

const TEAM_MODE_COPY = {
  modeNav: { en: 'Review mode', zh: '复盘模式', ru: 'Режим разбора' },
  soloTab: { en: 'Solo Review', zh: '单人复盘', ru: 'Личный разбор' },
  teamTab: { en: 'Party Match Recap', zh: '开黑复盘局', ru: 'Командный разбор' },
  parseTitle: { en: 'Parse replay for Party Match Recap', zh: '先解析录像，再开启开黑复盘局', ru: 'Разбор реплея для командного отчёта' },
  parseBody: {
    en: 'This match replay has not been parsed yet. Fetching and extracting the Valve replay takes ~1–2 minutes; once ready, the 3-phase party recap runs automatically and is shared across all 5 teammates.',
    zh: '本局录像尚未解析。向 Valve 拉取并解析录像大约需要 1–2 分钟；解析完成后会自动开启三阶段开黑复盘，5 名队友共享 1 份结果。',
    ru: 'Реплей этого матча ещё не разобран. Загрузка и разбор займут 1–2 минуты, после чего автоматически запустится командный разбор по трём этапам.',
  },
  parseBtn: { en: 'Parse Replay & Start Party Recap', zh: '解析录像并开启开黑复盘', ru: 'Разобрать реплей и начать' },
  rateErr: { en: 'Too many requests right now. Try again in a minute.', zh: '当前请求较多，请稍候一分钟再试。', ru: 'Слишком много запросов. Попробуйте через минуту.' },
  busyErr: { en: 'The recap service is at capacity. Try again shortly.', zh: '复盘服务当前较忙，请稍后再试。', ru: 'Сервис сейчас перегружен. Попробуйте чуть позже.' },
  failErr: { en: 'Could not generate the party recap right now. Please try again.', zh: '暂时无法生成开黑复盘，请重试。', ru: 'Не удалось создать командный разбор. Попробуйте ещё раз.' },
};

export const AgentMatchPage: React.FC = () => {
  const { matchId = '' } = useParams();
  const { lang } = useLang();
  const t = (b: Bi) => b[lang] ?? b.en;
  const runtime = useDota2AiRuntime();
  const inDsh = runtime.surface === 'dsh';

  const machine = useMatchReviewMachine(matchId, lang);
  const {
    valid, search, setSearch, arrivedBy, avail, availError, report, scoreboardError, board, roster, hero, heroKey, autoSelectedMine,
    selectedPlayerAccountId, selectedPlayerRole, isViewingOthersHero, isConfirmedMySeat, focusAccountId, pinnedFocus, reviewFocusKey,
    plan, pickPlan, focusFight, pickFocusFight, offered, defaultModel, model, pickModel, labelForModel, waitForModel,
    writtenBy, slow, goTime, workTime, hasTrace, degradedAvailable, canReview, parse, parsing,
    state, notice, wait, waitNotice, ownModel, refreshing,
    awaitingReplay, retryingDownload, working, waitShown, selection,
    pickHero, go, again, retryOpen, prepareReplay, refreshAvailability,
  } = machine;

  const isTeamMode = search.get('mode') === 'team';
  // The poster look (#633) takes its colours from the hero the page is about; a team's page is about none.
  usePosterHero(isTeamMode ? null : heroKey);
  const posterLook = useFlags().ui_poster;
  const rawSideParam = search.get('side');
  const teamSide: TeamAuditRequestedSide = rawSideParam === 'radiant' || rawSideParam === 'dire' ? rawSideParam : 'loser';
  const teamTone: TeamAuditTone = search.get('tone') === 'objective' ? 'objective' : 'spicy';

  const [teamState, setTeamState] = useState<TeamAuditResponse | null>(null);
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [teamPendingParse, setTeamPendingParse] = useState(false);
  const teamAutoRunRef = useRef(false);
  const teamReqSeq = useRef(0);
  const teamPostAbortRef = useRef<AbortController | null>(null);

  const startTeamPrepare = async () => {
    teamAutoRunRef.current = true;
    setTeamPendingParse(true);
    const ok = await prepareReplay();
    if (!ok) {
      teamAutoRunRef.current = false;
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

  const runTeamAudit = async (refresh = false) => {
    if (!hasTrace || teamBusy) return;
    teamPostAbortRef.current?.abort();
    const ac = new AbortController();
    teamPostAbortRef.current = ac;
    const seq = ++teamReqSeq.current;
    setTeamBusy(true);
    setTeamError(null);
    trackEvent('team_audit_requested', {
      matchId,
      lang,
      side: teamSide,
      tone: teamTone,
      ...(writtenBy ? { model: writtenBy } : {}),
    });
    try {
      const res = await runTeamAuditApi(matchId, {
        side: teamSide,
        lang,
        tone: teamTone,
        model,
        refresh,
      }, ac.signal);
      if (teamReqSeq.current !== seq || ac.signal.aborted) return;
      setTeamState(res);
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
        if (e.status === 429) setTeamError(t(TEAM_MODE_COPY.rateErr));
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
      if (!hasTrace) teamAutoRunRef.current = false;
    }
  }, [hasTrace, parse?.status, notice, wait, teamPendingParse]);

  useEffect(() => {
    teamPostAbortRef.current?.abort();
    teamPostAbortRef.current = null;
    setTeamBusy(false);
    if (!isTeamMode || !hasTrace) {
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
        setTeamState(res);
        if (res.status === 'running') {
          pollTimer = setTimeout(() => { void loadStatus(); }, 2500);
        } else if (res.status === 'none' && teamAutoRunRef.current) {
          teamAutoRunRef.current = false;
          void runTeamAuditRef.current(false);
        } else if (res.status === 'ready') {
          teamAutoRunRef.current = false;
        }
      } catch (e) {
        if ((e as Error).name === 'AbortError' || teamReqSeq.current !== seq) return;
        setTeamState({ status: 'failed' });
      }
    };

    void loadStatus();
    return () => {
      ac.abort();
      teamPostAbortRef.current?.abort();
      teamPostAbortRef.current = null;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [isTeamMode, hasTrace, matchId, teamSide, lang, teamTone, model]);

  const [startOverview, setStartOverview] = useState<{ fights: Fight[]; duration: { t: number } | null; turning_fight?: { ref: string } | { none: true } | null } | null>(null);
  const focusHistory = useFocusChecks(pinnedFocus?.id ?? null);
  const savedFocusCheck = useMemo(
    () => focusHistory.find((c) => String(c.matchId) === matchId && c.hero === heroKey && c.lang === lang) ?? null,
    [focusHistory, matchId, heroKey, lang],
  );
  const [focusBusy, setFocusBusy] = useState(false);
  const [focusErr, setFocusErr] = useState<string | null>(null);
  const focusBusyRef = useRef(false);
  const focusAbortRef = useRef<AbortController | null>(null);
  const focusSeqRef = useRef(0);
  const autoCheckedFocusRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    focusSeqRef.current += 1;
    focusAbortRef.current?.abort();
    focusAbortRef.current = null;
    focusBusyRef.current = false;
    setFocusBusy(false);
    setFocusErr(null);
    return () => {
      focusSeqRef.current += 1;
      focusAbortRef.current?.abort();
      focusAbortRef.current = null;
      focusBusyRef.current = false;
    };
  }, [matchId, heroKey, lang]);

  const runFocusCheck = async (opts: { silent?: boolean } = {}) => {
    if (!pinnedFocus || !heroKey || focusBusyRef.current) return;
    const seq = ++focusSeqRef.current;
    focusAbortRef.current?.abort();
    const ac = new AbortController();
    focusAbortRef.current = ac;
    focusBusyRef.current = true;
    setFocusBusy(true);
    if (!opts.silent) setFocusErr(null);
    try {
      const sourceHero = typeof pinnedFocus.hero === 'string' && pinnedFocus.hero.trim() ? pinnedFocus.hero.trim() : undefined;
      const sourceRole = (typeof pinnedFocus.source_role === 'string' && pinnedFocus.source_role.trim()
        ? pinnedFocus.source_role.trim()
        : normalizeFocusRole(pinnedFocus.role)) ?? undefined;
      const res = await runFocusCheckApi(matchId, {
        hero: heroKey,
        lang,
        model,
        focus: {
          title: pinnedFocus.title,
          cue: pinnedFocus.cue,
          action: pinnedFocus.action,
          why: pinnedFocus.why,
          check_domain: pinnedFocus.check_domain,
          ...(sourceHero ? { source_hero: sourceHero } : {}),
          ...(sourceRole ? { source_role: sourceRole } : {}),
        },
      }, ac.signal);
      if (focusSeqRef.current !== seq || ac.signal.aborted) return;
      if (res?.status === 'ok') {
        saveFocusCheck({
          focusId: pinnedFocus.id,
          matchId: Number(matchId) || res.match_id || 0,
          hero: res.hero,
          lang: res.lang ?? lang,
          verdict: res.verdict,
          commentary: res.commentary,
          refs: Array.isArray(res.refs) ? res.refs : [],
          checkedAt: Date.now(),
        });
        trackEvent('focus_checked', { matchId, lang, hero: heroKey, domain: pinnedFocus.check_domain, verdict: res.verdict });
      } else if (!opts.silent) {
        setFocusErr(t(FOCUS_CHECK_COPY.error));
      }
    } catch (e) {
      if (focusSeqRef.current !== seq || ac.signal.aborted || (e as Error)?.name === 'AbortError') return;
      if (!opts.silent) setFocusErr(t(FOCUS_CHECK_COPY.error));
    } finally {
      if (focusAbortRef.current === ac) focusAbortRef.current = null;
      if (focusSeqRef.current === seq) {
        focusBusyRef.current = false;
        setFocusBusy(false);
      }
    }
  };
  const runFocusCheckRef = useRef(runFocusCheck);
  runFocusCheckRef.current = runFocusCheck;

  // When a strictly newer follow-up match's full review finishes while a Focus Card from an earlier
  // match is pinned and has not yet been checked here, run a silent background Focus Check so the
  // Practice Log updates automatically without manual clicks (never auto-runs on older cached reviews).
  useEffect(() => {
    const currentMatchNum = Number(matchId);
    const fromMatchNum = Number(pinnedFocus?.fromMatch);
    const isStrictlyNewerMatch = Number.isFinite(currentMatchNum)
      && currentMatchNum > 0
      && Number.isFinite(fromMatchNum)
      && fromMatchNum > 0
      && currentMatchNum > fromMatchNum;
    if (
      state?.status !== 'ready'
      || !canReview
      || !avail?.model_configured
      || !heroKey
      || isViewingOthersHero
      || !isConfirmedMySeat
      || !pinnedFocus
      || !isStrictlyNewerMatch
      || savedFocusCheck
      || focusBusyRef.current
    ) return;
    const autoKey = `${pinnedFocus.id}|${matchId}|${heroKey}|${lang}`;
    if (autoCheckedFocusRef.current.has(autoKey)) return;
    autoCheckedFocusRef.current.add(autoKey);
    void runFocusCheckRef.current({ silent: true });
  }, [state?.status, canReview, avail?.model_configured, heroKey, isViewingOthersHero, isConfirmedMySeat, pinnedFocus, savedFocusCheck, matchId, lang]);

  const onStartScreen = Boolean(hasTrace && heroKey && !working && state?.status === 'none');
  useEffect(() => {
    if (!onStartScreen || !heroKey) { setStartOverview(null); return undefined; }
    let alive = true;
    fetchEvidence(matchId, heroKey, lang, 'overview')
      .then((r) => {
        if (alive && Array.isArray(r.record?.fights) && r.record?.duration?.t) {
          setStartOverview(r.record);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [onStartScreen, matchId, heroKey, lang]);

  const chat = useRef<ChatHandle>(null);
  const trackMapRef = useRef<HeroTrackMapHandle>(null);
  const [isNarrow, setIsNarrow] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 1120px)').matches
      : false
  ));
  const [chatOpen, setChatOpen] = useState(() => !isNarrow);
  const [activeNav, setActiveNav] = useState<string>('review-lead');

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
    setChatOpen(true);
    chat.current?.ask(label, refs);
  };
  const openCoach = () => {
    setChatOpen(true);
    chat.current?.focus();
  };
  const focusCheckRefs = useMemo(
    () => (Array.isArray(savedFocusCheck?.refs) ? savedFocusCheck.refs.filter((r): r is string => typeof r === 'string' && r.trim().length > 0) : []),
    [savedFocusCheck],
  );
  const bannerDegraded = Boolean(
    (state?.status === 'ready' && (state.source_mode === 'opendota_parsed_only' || state.review.source_mode === 'opendota_parsed_only'))
    || (!hasTrace && degradedAvailable),
  );
  const focusCheckBanner = (canReview && heroKey && pinnedFocus && !isViewingOthersHero && String(pinnedFocus.fromMatch) !== matchId) ? (
    <aside className="ag-focus-check" aria-label={t(FOCUS_CHECK_COPY.eyebrow)}>
      <div className="ag-focus-check-top">
        <div>
          <p className="ag-focus-eyebrow">
            {t(FOCUS_CHECK_COPY.eyebrow)} · {t(FOCUS_CHECK_COPY.from).replace('{id}', String(pinnedFocus.fromMatch))}
          </p>
          <p className="ag-focus-check-title"><strong>{pinnedFocus.title}</strong></p>
          <p className="ag-focus-check-sub">{pinnedFocus.cue} → {pinnedFocus.action}</p>
        </div>
        <div className="ag-focus-check-actions">
          {avail?.model_configured && (
            <button
              type="button"
              className="ag-btn"
              onClick={() => void runFocusCheck()}
              disabled={focusBusy}
            >
              {focusBusy ? t(FOCUS_CHECK_COPY.checking) : t(savedFocusCheck ? FOCUS_CHECK_COPY.recheckBtn : FOCUS_CHECK_COPY.checkBtn)}
            </button>
          )}
          <button type="button" className="ag-link" onClick={() => clearFocusCard(focusAccountId ?? undefined)}>
            {t(FOCUS_CHECK_COPY.clear)}
          </button>
        </div>
      </div>
      {focusErr && <p className="ag-warn" role="alert">{focusErr}</p>}
      {savedFocusCheck && (
        <div className="ag-focus-check-result">
          <div className="ag-focus-check-summary">
            <span className={`ag-focus-verdict is-${savedFocusCheck.verdict}`}>
              {t(FOCUS_CHECK_COPY.verdict[savedFocusCheck.verdict])}
            </span>
            {savedFocusCheck.commentary && <p>{savedFocusCheck.commentary}</p>}
          </div>
          {focusCheckRefs.length > 0 && (
            <ul className="ag-evidence ag-focus-check-refs">
              {focusCheckRefs.map((ref) => (
                <EvidenceCard
                  key={ref}
                  matchId={matchId}
                  hero={heroKey}
                  lang={lang}
                  item={{ refs: [ref], fact: ref }}
                  onAsk={ask}
                  onJumpTime={hasTrace && !bannerDegraded && state?.status === 'ready' ? (sec) => trackMapRef.current?.focusSecond(sec) : undefined}
                  disableMomentReplay={!hasTrace || bannerDegraded}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </aside>
  ) : null;
  const sendPlanQuestion = (q: string) => {
    setChatOpen(true);
    return chat.current?.send(q) ?? false;
  };
  const suggestions = useMemo(() => {
    if (state?.status !== 'ready') return [];
    const first = state.review.findings[0]?.title;
    return [...(first ? [lang === 'zh' ? `「${first}」——${T.qFinding.zh}` : lang === 'ru' ? `«${first}» — ${T.qFinding.ru}` : `"${first}" — ${T.qFinding.en}`] : []), T.q1[lang]];
  }, [state, lang]);

  // Track which major section of the review is currently in view for the sticky tactical navigation strip.
  const reviewReady = state?.status === 'ready';
  useEffect(() => {
    if (!reviewReady || typeof IntersectionObserver === 'undefined') return undefined;
    const ids = posterLook
      ? ['review-lead', 'review-summary', 'review-fixes', 'review-focus', 'review-team', 'review-whole', 'review-map']
      : ['review-lead', 'review-summary', 'review-blueprint', 'review-chapters', 'tactical-map', 'review-whole'];
    const els = ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => Boolean(el));
    if (!els.length) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target?.id) setActiveNav(visible[0].target.id);
      },
      { rootMargin: '-110px 0px -55% 0px', threshold: 0 },
    );
    for (const el of els) observer.observe(el);
    return () => observer.disconnect();
  }, [reviewReady, matchId, heroKey, lang, posterLook]);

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
  if (availError && !avail) {
    const errBoard = board && <MatchBoard report={board} hero={isTeamMode ? null : heroKey} lang={lang} replayLead={null} replayLeadIs="net_worth" tiles={posterLook} />;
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
  if (!avail || (report === null && !avail.trace)) return <Shell><div className="ag-state" role="status"><p className="ag-pulse">{t(T.loading)}</p></div></Shell>;

  const modeSwitchBar = (roster.length > 0 && (hero || isTeamMode) && !degradedAvailable) ? (
    <div className="ag-mode-switch" role="tablist" aria-label={t(TEAM_MODE_COPY.modeNav)}>
      <button
        type="button"
        role="tab"
        aria-selected={!isTeamMode}
        className={`ag-mode-tab${!isTeamMode ? ' is-active' : ''}`}
        onClick={() => { if (isTeamMode) exitTeamAudit(); }}
      >
        {t(TEAM_MODE_COPY.soloTab)}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={isTeamMode}
        className={`ag-mode-tab is-team${isTeamMode ? ' is-active' : ''}`}
        onClick={() => { if (!isTeamMode) openTeamAudit(); }}
      >
        {t(TEAM_MODE_COPY.teamTab)}
      </button>
    </div>
  ) : null;

  // A written review that rests on the parsed replay has the replay's map on its page; one written from the match
  // record alone (the replay is gone) has none.
  const readyDegraded = state?.status === 'ready' && Boolean(
    state.source_mode === 'opendota_parsed_only'
    || state.review.source_mode === 'opendota_parsed_only'
    || (!hasTrace && degradedAvailable),
  );
  const readyWithMap = state?.status === 'ready' && hasTrace && !readyDegraded;

  // The poster look: once the page is about one hero, the poster stands where the banner and the review's lead
  // stood. A team's page and the hero picker keep the banner until their own turn in the redesign.
  const posterAbove = posterLook && Boolean(hero) && !isTeamMode;
  // The poster carries the page's heading (the hero, or the verdict), so a state under it is titled one level down.
  const StateTitle: 'h1' | 'h2' = posterAbove ? 'h2' : 'h1';
  const header = posterAbove && hero ? (
    <PosterHeader
      matchId={matchId}
      lang={lang}
      hero={hero}
      board={board}
      verdict={state?.status === 'ready' ? state.review.verdict ?? null : null}
      onPickHero={pickHero}
      autoSelectedMine={autoSelectedMine}
      extra={modeSwitchBar}
      onJumpTime={readyWithMap ? (sec) => trackMapRef.current?.focusSecond(sec) : undefined}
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
      extra={modeSwitchBar}
    />
  );
  const scoreboard = board && <MatchBoard report={board} hero={isTeamMode ? null : heroKey} lang={lang} replayLead={avail?.trace ? avail.radiant_gold_lead ?? avail.radiant_net_worth_lead ?? null : null} replayLeadIs={avail?.trace && avail.radiant_gold_lead ? 'gold' : 'net_worth'} tiles={posterLook} />;
  const ownModelNote = ownModel && <OwnModelCallout where="refused" daily={ownModel === 'daily'} matchId={matchId} />;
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
    <Shell>{header}<div className="ag-state"><StateTitle>{t(title)}</StateTitle><p>{t(body)}</p>{retry && <button type="button" className="ag-btn is-primary" onClick={onRetry} disabled={Boolean(wait)}>{t(T.retry)}</button>}{(notice ?? waitNotice) && <p className="ag-warn" role="alert">{notice ?? waitNotice}</p>}{own ? <OwnModelCallout where="refused" matchId={matchId} /> : ownModelNote}{extra}</div>{scoreboard}</Shell>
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
    if (!hasTrace) {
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
              {(notice ?? waitNotice) && <p className="ag-warn" role="alert">{notice ?? waitNotice}</p>}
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
          state={teamState}
          busy={teamBusy}
          error={teamError}
          onChangeSide={setTeamSide}
          onChangeTone={setTeamTone}
          onRun={(refresh) => void runTeamAudit(Boolean(refresh))}
          onSwitchSolo={() => exitTeamAudit()}
          onInspectHero={(hk) => exitTeamAudit(hk)}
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
        lang={lang}
        roster={roster}
        board={board}
        arrivedBy={arrivedBy}
        hasUnknownHeroParam={search.has('hero')}
        onPickHero={pickHero}
        onOpenTeamAudit={degradedAvailable ? undefined : () => openTeamAudit()}
      />
    );
  }

  if (state?.status === 'ready') {
    const isDegradedReview = readyDegraded;
    const showTraceVisuals = readyWithMap;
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
    const heroPortraitUrl = heroSeat?.hero.img ?? null;
    const shareWon = typeof board?.match?.radiant_win === 'boolean'
      ? (hero.team === 'radiant' ? board.match.radiant_win : !board.match.radiant_win)
      : null;
    const shareKda = Array.isArray(heroSeat?.kda) && heroSeat.kda.length >= 3 && heroSeat.kda.every((n) => typeof n === 'number' && Number.isFinite(n))
      ? ([heroSeat.kda[0], heroSeat.kda[1], heroSeat.kda[2]] as const)
      : null;
    const shareDurationSec = typeof board?.match?.duration === 'number' && Number.isFinite(board.match.duration)
      ? board.match.duration
      : null;
    const hasSummary = (state.review.highlights?.length ?? 0) > 0 || (state.review.findings?.length ?? 0) > 0;
    const hasBlueprint = Boolean(state.review.draft_blueprint);
    const hasChapters = (state.review.chapters?.length ?? 0) > 0;
    const heroImgs = Object.fromEntries(
      roster
        .map((h) => {
          const img = board?.players?.find((p) => (h.hero_id != null && p.hero?.id === h.hero_id) || p.hero?.slug === h.hero)?.hero?.img ?? null;
          return img ? [h.hero, img] : null;
        })
        .filter((x): x is [string, string] => Boolean(x)),
    );
    // The poster look's page has its own sections, in its own order (ReviewDoc's poster arrangement).
    const navItems = posterLook ? [
      { id: 'review-lead', label: t(T.navTop) },
      ...((state.review.highlights?.length ?? 0) > 0 ? [{ id: 'review-summary', label: t(T.navGood) }] : []),
      ...((state.review.findings?.length ?? 0) > 0 ? [{ id: 'review-fixes', label: t(T.navFixes) }] : []),
      ...(state.review.next_game_focus ? [{ id: 'review-focus', label: t(T.navFocus) }] : []),
      ...(scoreboard ? [{ id: 'review-team', label: t(T.navTeam) }] : []),
      { id: 'review-whole', label: t(T.navGame) },
      ...(showTraceVisuals ? [{ id: 'review-map', label: t(T.navPosterMap) }] : []),
    ] : [
      { id: 'review-lead', label: t(T.navVerdict) },
      ...(hasSummary ? [{ id: 'review-summary', label: t(T.navSummary) }] : []),
      ...(hasBlueprint ? [{ id: 'review-blueprint', label: t(T.navBlueprint) }] : []),
      ...(hasChapters ? [{ id: 'review-chapters', label: t(T.navChapters) }] : []),
      ...(showTraceVisuals ? [{ id: 'tactical-map', label: t(T.navMap) }] : []),
      { id: 'review-whole', label: t(T.navWhole) },
    ];
    return (
      <Shell wide>
        {header}
        <div className="ag-layout" data-chat-open={chatOpen ? 'true' : 'false'}>
          <nav className="ag-subnav" aria-label={t(T.navLabel)}>
            <div className="ag-subnav-links">
              {navItems.map((item) => (
                <a
                  key={item.id}
                  href={`#${item.id}`}
                  className={`ag-subnav-link${activeNav === item.id ? ' is-active' : ''}`}
                  onClick={() => setActiveNav(item.id)}
                >
                  {item.label}
                </a>
              ))}
            </div>
            <div className="ag-subnav-tools">
              <button
                type="button"
                className="ag-subnav-coach"
                aria-expanded={chatOpen}
                onClick={() => setChatOpen((v) => !v)}
              >
                {isNarrow ? <CoachChatIcon size={13} /> : chatOpen ? <PanelToggleIcon open={true} size={13} /> : <CoachChatIcon size={13} />}
                <span>{t(isNarrow ? T.coachJump : chatOpen ? T.coachHide : T.coachShow)}</span>
              </button>
            </div>
          </nav>

          <div className="ag-stage-main">
            {staleVersion && staleText && (
              <aside className="ag-cache-banner" role="note">
                <div className="ag-cache-banner-row">
                  <div className="ag-cache-banner-copy">
                    <span className="ag-cache-badge">{t(T.cacheStaleBadge).replace('{v}', String(state.prompt_version))}</span>
                    <p className="ag-cache-text">{staleText}</p>
                  </div>
                  {avail.model_configured && (
                    <button type="button" className="ag-btn ag-cache-regen" onClick={go} disabled={Boolean(wait) || refreshing}>
                      {regenLabel}
                    </button>
                  )}
                </div>
                {(notice ?? waitNotice ?? refreshFailedMsg) && <p className="ag-warn" role="alert">{notice ?? waitNotice ?? refreshFailedMsg}</p>}
                {ownModelNote}
              </aside>
            )}
            {focusCheckBanner}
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
              onPlan={sendPlanQuestion}
              onReplan={(k) => pickPlan(k)}
              onJumpMap={showTraceVisuals ? (preset, mode) => trackMapRef.current?.focusWindow(preset, mode) : undefined}
              onJumpTime={showTraceVisuals ? (sec) => trackMapRef.current?.focusSecond(sec) : undefined}
              trackMap={showTraceVisuals ? <HeroTrackMap key={`${matchId}:${hero.hero}`} ref={trackMapRef} anchorId="tactical-map" matchId={matchId} hero={hero.hero} lang={lang} heroes={roster} collapsible /> : null}
              board={scoreboard}
              share={<ShareBar matchId={matchId} hero={hero.hero} heroName={heroLabel(hero, lang)} lang={lang} plan={plan} focusFight={focusFight} model={writtenBy} review={state.review} won={shareWon} kda={shareKda} durationSec={shareDurationSec} />}
              quick={!slow}
              poster={posterLook}
              runMeta={state.usage || Number.isInteger(state.steps) ? {
                model: state.model,
                steps: state.steps,
                tool_calls: state.tool_calls,
                repair_rounds: state.repair_rounds,
                truncation_retries: state.truncation_retries,
                usage: state.usage ?? null,
                usage_source: state.usage_source ?? state.usage?.source ?? null,
              } : null}
              feedback={Number.isInteger(state.prompt_version) && !state.stale_version ? { plan, focusFight, focusKey: reviewFocusKey, model: writtenBy, version: state.prompt_version as number } : null}
            />
            {(() => {
              // The poster look does not vouch for itself (#633): the line stays only for what a reader should
              // know — a review written without the replay, or lines the check removed.
              const droppedNote = (state.verification?.dropped ?? 0) > 0 ? `${state.verification!.dropped} ${t(T.dropped)}.` : '';
              const lead = isDegradedReview ? t(T.degradedChecked) : posterLook ? '' : t(T.checked);
              const text = [lead, droppedNote].filter(Boolean).join(' ');
              return text ? <p className="ag-checked">{text}</p> : null;
            })()}
            {/* Which model wrote it, and the choice of another: after the review, not between the reader and its first line. */}
            {offered.length > 1 && (
              <div className="ag-modelbar is-after">
                <span>{t(T.modelBy)}</span>
                {modelPick(t(T.modelBy))}
              </div>
            )}
            <p className="ag-cache-boundary">{t(inDsh ? T.cacheDsh : T.cacheWeb)}</p>
          </div>
          <ChatRail
            ref={chat}
            matchId={matchId}
            hero={hero.hero}
            lang={lang}
            suggestions={suggestions}
            plan={plan}
            focusFight={focusFight}
            focusKey={reviewFocusKey}
            model={model}
            heroName={heroLabel(hero, lang)}
            heroImg={heroPortraitUrl}
            open={chatOpen}
            drawer={isNarrow}
            onCollapse={() => setChatOpen(false)}
            onJumpTime={showTraceVisuals ? (sec) => {
              if (isNarrow) setChatOpen(false);
              trackMapRef.current?.focusSecond(sec);
            } : undefined}
          />
        </div>
        {!chatOpen && (
          <button
            type="button"
            className="ag-chat-fab"
            aria-controls="coach-rail"
            aria-expanded={false}
            onClick={openCoach}
          >
            <span className="ag-chat-fab-dot" aria-hidden="true" />
            <CoachChatIcon size={16} />
            <span>{t(T.coachFab)}</span>
          </button>
        )}
      </Shell>
    );
  }

  // No replay, and none to be had (unless OpenDota parsed degraded mode is available).
  if (!degradedAvailable && parse?.status === 'failed') {
    if (parse.reason === 'replay_gone') return dead(T.goneTitle, T.goneBody, false, false, again, uploadCard);
    if (parse.reason === 'no_replay_url') return dead(T.noUrlTitle, awaitingReplay ? T.noUrlWaiting : T.noUrlBody, true, false, again, uploadCard);
    if (retryingDownload) return dead(T.slowTitle, T.slowBody, true);
    return dead(T.parseFailedTitle, T.parseFailedBody, !parse.final);
  }
  if (!canReview && !avail.can_parse) return dead(T.offTitle, T.offBody);
  if (state?.status === 'failed') return dead(T.failedTitle, T.failedBody, true);
  if (inDsh && canReview && !avail.model_configured) return dead(T.dshNoModelTitle, T.dshNoModel);
  if (state?.status === 'unavailable' || (canReview && !avail.model_configured)) return dead(T.unavailableTitle, T.unavailable, state?.status === 'unavailable' && state.retry_in_sec != null, true);

  if (working) {
    return (
      <ReviewWaitingView
        header={header}
        titleAs={StateTitle}
        scoreboard={scoreboard}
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
      />
    );
  }

  return (
    <Shell>
      {header}
      {degradedAvailable && degradedBanner}
      {focusCheckBanner}
      <div className="ag-state">
        {canReview && !state ? <p className="ag-pulse" role="status">{t(T.loading)}</p> : (
          <>
            <StateTitle>{t(degradedAvailable ? T.degradedGoTitle : T.goTitle)}</StateTitle>
            <p>{t(degradedAvailable ? T.degradedGoBody : T.goBody)}{lang === 'zh' ? '' : ' '}{goTime ?? ''}</p>
            <div className="ag-start-cta">
              <button type="button" className="ag-btn is-primary" onClick={go} disabled={Boolean(wait)}>{t(degradedAvailable ? T.degradedGo : T.go)}</button>
              {state?.status === 'unknown_hero' && <p className="ag-warn">{t(T.unknownHero)}</p>}
              {(notice ?? waitNotice) && <p className="ag-warn" role="alert">{notice ?? waitNotice}</p>}
              {ownModelNote}
              <p className="ag-cache-boundary is-start">{t(inDsh ? T.cacheStartDsh : T.cacheStartWeb)}</p>
            </div>
            <fieldset className="ag-planpick ag-recall">
              <legend>{t(T.recallPlanTitle)}</legend>
              <p>{t(T.recallPlanWhy)}</p>
              <div className="ag-planpick-row" role="group" aria-label={t(T.recallPlanTitle)}>
                {PLAN_INTENTS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    aria-pressed={plan === p.key}
                    className={`ag-chip-btn ${plan === p.key ? 'is-on' : ''}`}
                    onClick={() => {
                      const next = plan === p.key ? null : p.key;
                      if (next) trackEvent('active_recall_picked', { matchId, lang, ...(heroKey ? { hero: heroKey } : {}), kind: 'plan', plan: next });
                      pickPlan(next);
                    }}
                  >
                    {p.label[lang]}
                  </button>
                ))}
              </div>
            </fieldset>
            {hasTrace && startOverview && startOverview.fights.length > 0 && startOverview.duration && (
              <fieldset className="ag-planpick ag-recall ag-recall-fight">
                <legend>{t(T.recallFightTitle)}</legend>
                <p>{t(T.recallFightWhy)}</p>
                <FightStrip
                  fights={startOverview.fights}
                  duration={startOverview.duration.t}
                  turn={focusFight}
                  lang={lang}
                  onAsk={() => {}}
                  onSelectFight={(fight) => {
                    const next = focusFight === fight.ref ? null : fight.ref;
                    if (next) trackEvent('active_recall_picked', { matchId, lang, ...(heroKey ? { hero: heroKey } : {}), kind: 'fight' });
                    pickFocusFight(next);
                  }}
                  fightActionLabel={t(T.recallFightAction)}
                />
                {focusFight && (
                  <p className="ag-recall-fight-picked">
                    <span>{t(T.recallFightSelected)}</span>{' '}
                    <b>{startOverview.fights.find((f) => f.ref === focusFight)?.clock ?? focusFight}</b>{' '}
                    <button type="button" className="ag-link" onClick={() => pickFocusFight(null)}>{t(T.recallFightClear)}</button>
                  </p>
                )}
              </fieldset>
            )}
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
      {hasTrace && heroKey && state && <HeroTrackMap matchId={matchId} hero={heroKey} lang={lang} heroes={roster} collapsible />}
      {scoreboard}
    </Shell>
  );
};
