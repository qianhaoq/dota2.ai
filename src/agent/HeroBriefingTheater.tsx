import { ReviewMoments } from './ReviewMoments';
/**
 * Interactive Hero Digital-Human Briefing Theater for `/r/:matchId`.
 *
 * Deterministically turns any already-verified `DeepReview` into a playable 3–5 scene
 * coaching briefing delivered by the player's chosen Dota 2 Hero Mentor (6 signature
 * mentors + `played_hero` for all 128 heroes), with:
 * - 1-click minimap synchronization (`onJumpTime(scene.clockSec)`)
 * - Trace-recomputed `<EvidenceCard />` resolution on demand (never displaying raw model
 *   prose as verified replay facts — AGENTS.md invariant)
 * - 1-click interrupt & ask follow-up chips (`onSendQuestion(q)` / `onAsk(...)`)
 * - Local bookmarks for match decisions (`dota2ai.heroCoach.v1`, zero server PII)
 * - Auto-play stepping & optional browser-native Web SpeechSynthesis readout
 */
import React, { useEffect, useMemo, useState } from 'react';
import { buildBriefingScenes } from '../../lib/agent/coachPersona.js';
import { ChevronDown, CirclePlay } from '../coach/Icons';
import { HeroCoachStage } from '../coach/HeroCoachStage';
import { useCoachPreferences } from '../coach/coachStore';
import type { Lang } from '../coach/ui';
import type { DeepReview, EvidenceItem, EvidenceQueryContext } from './api';
import { EvidenceCard } from './EvidenceCard';

const T = {
  coach: { en: 'Coach walkthrough', zh: '听教练讲这局', ru: 'Разбор с тренером', es: 'Análisis con el entrenador' },
  decision: { en: 'Key choice', zh: '本局关键选择', ru: 'Ключевое решение', es: 'Decisión clave' },
  local: { en: 'Pinned on this device', zh: '已保存到本机', ru: 'Сохранено на устройстве', es: 'Guardado en este dispositivo' },
  prev: { en: 'Prev', zh: '上一幕', ru: 'Назад', es: 'Anterior' },
  next: { en: 'Next', zh: '下一幕', ru: 'Далее', es: 'Siguiente' },
  play: { en: 'Auto-play', zh: '自动播讲', ru: 'Авто', es: 'Auto' },
  pause: { en: 'Pause', zh: '暂停播讲', ru: 'Пауза', es: 'Pausar' },
  when: { en: 'Signal', zh: '触发信号', ru: 'Сигнал', es: 'Señal' },
  pinDrill: { en: 'Save this play', zh: '收藏这波', ru: 'Сохранить момент', es: 'Guardar jugada' },
  pinnedDrill: { en: 'Play saved ✓', zh: '已收藏这波 ✓', ru: 'Момент сохранён ✓', es: 'Jugada guardada ✓' },
  evidenceToggle: { en: 'Check replay records ({n})', zh: '核对本幕录像原始记录（{n}）', ru: 'Проверить записи реплея ({n})', es: 'Comprobar registros del replay ({n})' },
  scenesLabel: { en: 'Briefing scenes', zh: '互动复盘分幕', ru: 'Сцены разбора', es: 'Escenas del informe' },
} as const;

export interface HeroBriefingTheaterProps {
  matchId: string;
  review: DeepReview;
  lang: Lang;
  heroKey: string;
  heroName: string;
  won?: boolean | null;
  degraded?: boolean;
  /** Avoid repeating the headline verdict verbatim when PosterHeader already renders it directly above. */
  hideVerdictEcho?: boolean;
  /** A compact entry to the walkthrough and its verified decision. */
  collapsible?: boolean;
  evidenceContext?: EvidenceQueryContext;
  onJumpTime?: (sec: number) => void;
  onSendQuestion?: (question: string, ctx?: { label: string; refs: string[] } | null) => void;
  onAsk?: (label: string, refs: string[]) => void;
}

export const HeroBriefingTheater: React.FC<HeroBriefingTheaterProps> = ({
  matchId,
  review,
  lang,
  heroKey,
  heroName,
  won = null,
  degraded = false,
  hideVerdictEcho = false,
  collapsible = false,
  evidenceContext,
  onJumpTime,
  onSendQuestion,
  onAsk,
}) => {
  const prefs = useCoachPreferences('pvp');
  const briefing = useMemo(
    () => buildBriefingScenes(review, { coachId: prefs.coachId, lang, heroKey, heroName, won }),
    [review, prefs.coachId, lang, heroKey, heroName, won],
  );

  const scenes = briefing.scenes;
  const [expanded, setExpanded] = useState(!collapsible);
  const panelId = React.useId();
  const [sceneIdx, setSceneIdx] = useState(0);
  const [autoPlay, setAutoPlay] = useState(false);
  const [speechReplayKey, setSpeechReplayKey] = useState(0);

  // Reset to Scene 0 when match or hero changes.
  useEffect(() => {
    setSceneIdx(0);
    setAutoPlay(false);
    setExpanded(!collapsible);
  }, [matchId, heroKey, collapsible]);

  const safeIdx = Math.min(sceneIdx, Math.max(0, scenes.length - 1));
  const scene = scenes[safeIdx] ?? null;

  const speechSupported = typeof window !== 'undefined'
    && typeof window.speechSynthesis !== 'undefined'
    && typeof window.SpeechSynthesisUtterance !== 'undefined';
  const voiceDrivesAdvance = autoPlay && prefs.voiceEnabled && speechSupported;

  // Silent auto-advance on a 9s cadence; when browser voice readout is active, wait for `onSpeechEnd`
  // instead of cutting off longer scenes mid-sentence.
  useEffect(() => {
    if (!autoPlay || voiceDrivesAdvance || scenes.length <= 1) return undefined;
    const timer = window.setInterval(() => {
      setSceneIdx((prev) => {
        if (prev + 1 >= scenes.length) {
          setAutoPlay(false);
          return prev;
        }
        return prev + 1;
      });
    }, 9000);
    return () => window.clearInterval(timer);
  }, [autoPlay, voiceDrivesAdvance, scenes.length]);

  const speechAdvanceTimerRef = React.useRef<number | null>(null);
  useEffect(() => () => {
    if (speechAdvanceTimerRef.current != null) {
      window.clearTimeout(speechAdvanceTimerRef.current);
      speechAdvanceTimerRef.current = null;
    }
  }, [safeIdx, autoPlay]);

  const handleSpeechEnd = () => {
    if (!voiceDrivesAdvance) return;
    if (safeIdx + 1 >= scenes.length) {
      setAutoPlay(false);
      return;
    }
    if (speechAdvanceTimerRef.current != null) window.clearTimeout(speechAdvanceTimerRef.current);
    speechAdvanceTimerRef.current = window.setTimeout(() => {
      speechAdvanceTimerRef.current = null;
      setSceneIdx((prev) => (prev + 1 < scenes.length ? prev + 1 : prev));
    }, 800);
  };

  if (!scene) return null;

  const drillId = briefing.drillOrder
    ? `${matchId}:${heroKey}:${briefing.drillOrder.title.slice(0, 24)}`
    : null;
  const isPinned = Boolean(drillId && prefs.drills.some((d) => d.id === drillId));

  const togglePinDrill = () => {
    if (!briefing.drillOrder || !drillId) return;
    if (isPinned) {
      prefs.unpinDrill(drillId);
    } else {
      prefs.pinDrill({
        id: drillId,
        matchId,
        hero: heroKey,
        clockSec: scenes.find(s=>s.kind==='drill')?.clockSec ?? undefined,
        coachId: prefs.coachId,
        title: briefing.drillOrder.title,
        when: briefing.drillOrder.when,
        do: briefing.drillOrder.do,
        items: briefing.drillOrder.items,
      });
    }
  };

  const askQuick = (question: string) => {
    setAutoPlay(false);
    const sceneCtx = Array.isArray(scene.refs) && scene.refs.length > 0
      ? { label: scene.title || scene.badge || question, refs: scene.refs }
      : null;
    if (onSendQuestion) {
      onSendQuestion(question, sceneCtx);
    } else if (onAsk) {
      onAsk(scene.title || question, scene.refs ?? []);
    }
  };

  const jumpSceneClock = scene.clockSec != null && onJumpTime
    ? () => {
        setAutoPlay(false);
        onJumpTime(scene.clockSec!);
      }
    : null;

  // When PosterHeader directly above already shows the giant verdict, open with the game-plan takeaway
  // or mentor opener so Scene 0 never echoes the exact headline verdict word-for-word.
  const sceneLine = scene.kind === 'opening' && hideVerdictEcho
    ? ((typeof review?.game_plan?.why === 'string' && review.game_plan.why.trim()) || briefing.coach.greeting)
    : scene.line;

  // Only surface evidence items that have real trace refs resolved through `EvidenceCard` (never raw LLM text).
  const resolvableEvidence: EvidenceItem[] = (Array.isArray(scene.evidence) ? scene.evidence : [])
    .filter((ev: any): ev is EvidenceItem => Boolean(ev && typeof ev === 'object' && Array.isArray(ev.refs) && ev.refs.length > 0))
    .slice(0, 3);

  const handleEvidenceAsk = (label: string, refs: string[]) => {
    setAutoPlay(false);
    onAsk?.(label, refs);
  };

  const selectScene = (index: number) => {
    setAutoPlay(false);
    setSceneIdx(index);
  };
  const cueAction = scene.cue?.do && scene.cue.do !== sceneLine ? scene.cue.do : null;
  const drillIndex = scenes.findIndex((s) => s.kind === 'drill');
  const onTabKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const index = ['ArrowRight', 'ArrowLeft', 'Home', 'End'].indexOf(event.key);
    if (index < 0) return;
    event.preventDefault();
    const count = scenes.length;
    const next = [(safeIdx + 1) % count, (safeIdx + count - 1) % count, 0, count - 1][index];
    selectScene(next);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };

  const stage = expanded && (
    <HeroCoachStage
      lang={lang}
      surface="pvp"
      matchHeroKey={heroKey}
      matchHeroName={heroName}
      mood={scene.mood as any}
      speaking={autoPlay}
      badge={scene.badge}
      leadIn={scene.leadIn}
      line={sceneLine}
      onSpeechEnd={voiceDrivesAdvance ? handleSpeechEnd : null}
      speechReplayKey={speechReplayKey}
      clockText={scene.clockText}
      onJumpClock={jumpSceneClock}
    >
      {scene.cue && (scene.cue.when || cueAction) && (
        <div className="ht-cue">
          {scene.cue.when && (
            <span className="ht-cue-when">
              <strong>{T.when[lang]}:</strong> {scene.cue.when}
            </span>
          )}
          {cueAction && <span className="ht-cue-do">{cueAction}</span>}
        </div>
      )}

      <div className="ht-actions">
        {(scene.quickQuestions ?? []).slice(0, 2).map((q: string) => (
          <button
            key={q}
            type="button"
            className="ht-ask-chip"
            onClick={() => askQuick(q)}
          >
            {q}
          </button>
        ))}
        {briefing.drillOrder && (scene.kind === 'drill' || safeIdx === scenes.length - 1) && (
          <button
            type="button"
            className="ht-pin-btn"
            aria-pressed={isPinned}
            onClick={togglePinDrill}
          >
            {isPinned ? T.pinnedDrill[lang] : T.pinDrill[lang]}
          </button>
        )}
      </div>

      {resolvableEvidence.length > 0 && (
        <details className="ht-ev-details">
          <summary>{T.evidenceToggle[lang].replace('{n}', String(resolvableEvidence.length))}</summary>
          <div className="ht-ev-list">
            {resolvableEvidence.map((ev, idx) => (
              <EvidenceCard
                key={`${scene.id}-ev-${idx}`}
                matchId={matchId}
                hero={heroKey}
                lang={lang}
                item={ev}
                onAsk={handleEvidenceAsk}
                onJumpTime={degraded ? undefined : onJumpTime}
                disableMomentReplay={degraded}
                evidenceContext={evidenceContext}
              />
            ))}
          </div>
        </details>
      )}

      {scenes.length > 1 && (
        <div className="ht-nav-row">
          <div className="ht-dots" role="tablist" aria-label={T.scenesLabel[lang]} onKeyDown={onTabKey}>
            {scenes.map((sc: any, idx: number) => (
              <button
                key={sc.id}
                type="button"
                role="tab"
                aria-selected={idx === safeIdx}
                tabIndex={idx === safeIdx ? 0 : -1}
                className="ht-dot"
                onClick={() => selectScene(idx)}
              >
                <span>{idx + 1}. {sc.badge}</span>
              </button>
            ))}
          </div>
          <div className="ht-step-btns">
            <button
              type="button"
              className="ht-ctrl-btn"
              disabled={safeIdx <= 0}
              onClick={() => {
                setAutoPlay(false);
                setSceneIdx((p) => Math.max(0, p - 1));
              }}
            >
              {T.prev[lang]}
            </button>
            <button
              type="button"
              className="ht-ctrl-btn is-primary"
              disabled={safeIdx >= scenes.length - 1}
              onClick={() => {
                setAutoPlay(false);
                setSceneIdx((p) => Math.min(scenes.length - 1, p + 1));
              }}
            >
              {T.next[lang]}
            </button>
            <button
              type="button"
              className="ht-ctrl-btn"
              aria-pressed={autoPlay}
              onClick={() => setAutoPlay((v) => {
                const next = !v;
                if (next && prefs.voiceEnabled) setSpeechReplayKey((k) => k + 1);
                return next;
              })}
            >
              {autoPlay ? T.pause[lang] : T.play[lang]}
            </button>
          </div>
        </div>
      )}
    </HeroCoachStage>
  );

  const controls = (
    <div className="ht-entry">
      <button type="button" aria-controls={panelId} aria-expanded={expanded}
        onClick={() => { setAutoPlay(false); setExpanded(!expanded); }}>
        <CirclePlay size={18} />
        {T.coach[lang]}
        <span>{briefing.coach.name}</span>
        <ChevronDown size={15} />
      </button>
      {drillIndex >= 0 && (
        <button type="button" aria-controls={panelId} aria-expanded={expanded && safeIdx === drillIndex}
          onClick={() => {
            selectScene(drillIndex);
            setExpanded(!(expanded && safeIdx === drillIndex));
          }}>
          {isPinned ? T.local[lang] : T.decision[lang]}
          <ChevronDown size={15} />
        </button>
      )}
    </div>
  );
  return (
    <div className="ht-shell">
      {collapsible && (onJumpTime && onAsk && !degraded ? (
        <ReviewMoments key={`${matchId}:${heroKey}:${lang}`}
          review={review} matchId={matchId} hero={heroKey} lang={lang} evidenceContext={evidenceContext}
          onAsk={onAsk} onJumpTime={onJumpTime} walkthroughOpen={expanded}
          onWatch={() => { setAutoPlay(false); setExpanded(false); }}>
          {controls}
        </ReviewMoments>
      ) : controls)}
      <div id={panelId} hidden={!expanded}>{stage}</div>
    </div>
  );
};
