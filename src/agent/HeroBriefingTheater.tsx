/**
 * Interactive Hero Digital-Human Briefing Theater for `/r/:matchId`.
 *
 * Deterministically turns any already-verified `DeepReview` into a playable 3–5 scene
 * coaching briefing delivered by the player's chosen Dota 2 Hero Mentor (6 signature
 * mentors + `played_hero` for all 128 heroes), with:
 * - 1-click minimap synchronization (`onJumpTime(scene.clockSec)`)
 * - 1-click interrupt & ask follow-up chips (`onSendQuestion(q)` / `onAsk(...)`)
 * - 1-click local Next-Game Drill Order pinning (`dota2ai.heroCoach.v1`, zero server PII)
 * - Auto-play stepping & optional browser-native Web SpeechSynthesis readout
 */
import React, { useEffect, useMemo, useState } from 'react';
import { buildBriefingScenes } from '../../lib/agent/coachPersona.js';
import { HeroCoachStage } from '../coach/HeroCoachStage';
import { useCoachPreferences } from '../coach/coachStore';
import type { Lang } from '../coach/ui';
import type { DeepReview } from './api';

const T = {
  prev: { en: 'Prev', zh: '上一幕', ru: 'Назад', es: 'Anterior' },
  next: { en: 'Next', zh: '下一幕', ru: 'Далее', es: 'Siguiente' },
  play: { en: 'Auto-play', zh: '自动播讲', ru: 'Авто', es: 'Auto' },
  pause: { en: 'Pause', zh: '暂停播讲', ru: 'Пауза', es: 'Pausar' },
  when: { en: 'Signal', zh: '触发信号', ru: 'Сигнал', es: 'Señal' },
  pinDrill: { en: 'Pin Next-Game Order', zh: '锁定下局军令', ru: 'Закрепить цель', es: 'Fijar orden' },
  pinnedDrill: { en: 'Pinned for Next Game ✓', zh: '已锁定为下局军令 ✓', ru: 'Закреплено на матч ✓', es: 'Fijada para la próxima ✓' },
  evidenceToggle: { en: 'Verified replay facts ({n})', zh: '查看本幕录像依据（{n}）', ru: 'Факты из реплея ({n})', es: 'Pruebas del replay ({n})' },
  scenesLabel: { en: 'Briefing scenes', zh: '互动复盘分幕', ru: 'Сцены разбора', es: 'Escenas del informe' },
} as const;

export interface HeroBriefingTheaterProps {
  matchId: string;
  review: DeepReview;
  lang: Lang;
  heroKey: string;
  heroName: string;
  won?: boolean | null;
  onJumpTime?: (sec: number) => void;
  onSendQuestion?: (question: string) => void;
  onAsk?: (label: string, refs: string[]) => void;
}

export const HeroBriefingTheater: React.FC<HeroBriefingTheaterProps> = ({
  matchId,
  review,
  lang,
  heroKey,
  heroName,
  won = null,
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
  const [sceneIdx, setSceneIdx] = useState(0);
  const [autoPlay, setAutoPlay] = useState(false);

  // Reset to Scene 0 when match or hero changes.
  useEffect(() => {
    setSceneIdx(0);
    setAutoPlay(false);
  }, [matchId, heroKey]);

  const safeIdx = Math.min(sceneIdx, Math.max(0, scenes.length - 1));
  const scene = scenes[safeIdx] ?? null;

  // Gentle 9-second auto-advance when user enables Auto-play.
  useEffect(() => {
    if (!autoPlay || scenes.length <= 1) return undefined;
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
  }, [autoPlay, scenes.length]);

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
    if (onSendQuestion) {
      onSendQuestion(question);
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

  return (
    <div className="ht-shell">
      <HeroCoachStage
        lang={lang}
        surface="pvp"
        matchHeroKey={heroKey}
        matchHeroName={heroName}
        mood={scene.mood as any}
        speaking={autoPlay}
        badge={scene.badge}
        leadIn={scene.leadIn}
        line={scene.line}
        clockText={scene.clockText}
        onJumpClock={jumpSceneClock}
      >
        {scene.cue && (scene.cue.when || scene.cue.do) && (
          <div className="ht-cue">
            {scene.cue.when && (
              <span className="ht-cue-when">
                <strong>{T.when[lang]}:</strong> {scene.cue.when}
              </span>
            )}
            {scene.cue.do && <span className="ht-cue-do">{scene.cue.do}</span>}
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

        {Array.isArray(scene.evidence) && scene.evidence.length > 0 && (
          <details className="ht-ev-details">
            <summary>{T.evidenceToggle[lang].replace('{n}', String(scene.evidence.length))}</summary>
            <ul className="ht-ev-list">
              {scene.evidence.slice(0, 3).map((ev: any, idx: number) => (
                <li key={idx}>
                  {ev.clock ? <strong>{ev.clock} </strong> : null}
                  {ev.fact}
                </li>
              ))}
            </ul>
          </details>
        )}

        {scenes.length > 1 && (
          <div className="ht-nav-row">
            <div className="ht-dots" role="tablist" aria-label={T.scenesLabel[lang]}>
              {scenes.map((sc: any, idx: number) => (
                <button
                  key={sc.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === safeIdx}
                  className="ht-dot"
                  onClick={() => {
                    setAutoPlay(false);
                    setSceneIdx(idx);
                  }}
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
                onClick={() => setAutoPlay((v) => !v)}
              >
                {autoPlay ? T.pause[lang] : T.play[lang]}
              </button>
            </div>
          </div>
        )}
      </HeroCoachStage>
    </div>
  );
};
