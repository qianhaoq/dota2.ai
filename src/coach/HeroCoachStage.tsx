/**
 * Reusable 2.5D Living Dota 2 Hero Digital-Human Coach Stage.
 *
 * Uses existing local `public/renders/<hero>.webp` cutouts + OKLCH hero aura lighting
 * (`posterVars`), subtle GPU breathing & mouse parallax (`prefers-reduced-motion` safe),
 * deterministic mood lighting, live speaking waveform, optional browser-native
 * `window.speechSynthesis` voice readout (zero Valve voice cloning), and a compact
 * 6-mentor + `played_hero` ("your match hero") switcher persisted strictly locally.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  PLAYED_HERO_COACH_ID,
  SIGNATURE_COACHES,
  moodLabel,
  resolveCoachPersona,
} from '../../lib/agent/coachPersona.js';
import { posterVars } from '../agent/heroHue';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { useCoachPreferences, type CoachPersonaId } from './coachStore';
import { useTheme } from './themeStore';
import type { Lang } from './ui';
import './heroCoach.css';

const VOICE_LANG: Record<Lang, string> = {
  en: 'en-US',
  zh: 'zh-CN',
  ru: 'ru-RU',
  es: 'es-ES',
};

const T = {
  stageLabel: { en: 'Hero Digital-Human Coach', zh: 'Dota 2 英雄数字人教练', ru: 'Цифровой герой-тренер', es: 'Héroe entrenador digital' },
  mentorStrip: { en: 'Hero coach', zh: '切换导师', ru: 'Наставник', es: 'Mentor' },
  playedHero: { en: 'My Hero', zh: '本局英雄', ru: 'Мой герой', es: 'Mi héroe' },
  voiceOn: { en: 'Voice On', zh: '语音播报已开', ru: 'Озвучка вкл', es: 'Voz activa' },
  voiceOff: { en: 'Voice', zh: '语音播报', ru: 'Озвучка', es: 'Voz' },
  switchBtn: { en: 'Switch coach', zh: '切换导师', ru: 'Сменить тренера', es: 'Cambiar mentor' },
  jumpMap: { en: 'Map {clock}', zh: '跳地图 {clock}', ru: 'Карта {clock}', es: 'Mapa {clock}' },
} as const;

export function heroRenderSrc(heroKey: string, surface: string): string {
  const base = surface === 'dsh' ? shareOrigin() : '';
  return `${base}/renders/${encodeURIComponent(heroKey)}.webp`;
}

export interface HeroCoachStageProps {
  lang: Lang;
  surface?: 'pvp' | 'pve';
  /** Override active coach ID instead of reading from local store. */
  coachId?: CoachPersonaId | null;
  onSelectCoach?: (id: CoachPersonaId) => void;
  matchHeroKey?: string | null;
  matchHeroName?: string | null;
  mood?: 'fired_up' | 'stern' | 'shocked' | 'proud' | 'analytical' | 'empathetic' | 'investigating';
  speaking?: boolean;
  badge?: string | null;
  leadIn?: string | null;
  line?: string | null;
  /** Optional explicit text for Web SpeechSynthesis (defaults to `leadIn + line`). */
  speakText?: string | null;
  /** Fires when browser Web SpeechSynthesis finishes reading the current line naturally (not on cancel). */
  onSpeechEnd?: (() => void) | null;
  /** Increment to force re-speaking the current line (e.g. when starting voice-driven autoplay after speech already ended). */
  speechReplayKey?: number;
  clockText?: string | null;
  onJumpClock?: (() => void) | null;
  compact?: boolean;
  /** When false (e.g. mounted inside a hidden tab), suppresses browser SpeechSynthesis so hidden stages never hijack narration. */
  active?: boolean;
  showSwitcher?: boolean;
  /** When true, mentor strip starts collapsed behind a header toggle button (defaults to `compact`). */
  collapsibleSwitcher?: boolean;
  className?: string;
  children?: React.ReactNode;
}

export const HeroCoachStage: React.FC<HeroCoachStageProps> = ({
  lang,
  surface = 'pvp',
  coachId: propCoachId = null,
  onSelectCoach,
  matchHeroKey = null,
  matchHeroName = null,
  mood = 'analytical',
  speaking = false,
  badge = null,
  leadIn = null,
  line = null,
  speakText = null,
  onSpeechEnd = null,
  speechReplayKey = 0,
  clockText = null,
  onJumpClock = null,
  compact = false,
  active = true,
  showSwitcher = true,
  collapsibleSwitcher,
  className = '',
  children,
}) => {
  const runtime = useDota2AiRuntime();
  const theme = useTheme();
  const prefs = useCoachPreferences(surface);
  const canCollapse = collapsibleSwitcher ?? compact;
  const [switcherOpen, setSwitcherOpen] = useState(!canCollapse);
  const activeCoachId = (propCoachId ?? prefs.coachId) as CoachPersonaId;
  const selectCoach = (id: CoachPersonaId) => {
    prefs.setCoach(id);
    onSelectCoach?.(id);
  };

  const persona = useMemo(
    () => resolveCoachPersona(activeCoachId, { matchHeroKey, matchHeroName, lang, surface }),
    [activeCoachId, matchHeroKey, matchHeroName, lang, surface],
  );

  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => { setImgFailed(false); }, [persona.heroKey]);

  const [ttsActive, setTtsActive] = useState(false);
  const stageRef = useRef<HTMLElement>(null);
  const onSpeechEndRef = useRef(onSpeechEnd);
  onSpeechEndRef.current = onSpeechEnd;

  const speechSupported = typeof window !== 'undefined'
    && typeof window.speechSynthesis !== 'undefined'
    && typeof window.SpeechSynthesisUtterance !== 'undefined';

  const effectiveLine = line ?? persona.greeting;
  const spokenLine = (speakText ?? [leadIn, effectiveLine].filter(Boolean).join(' ')).trim();

  // Browser-native Web SpeechSynthesis readout when voice toggle is enabled and this stage is active/visible.
  useEffect(() => {
    if (!speechSupported) return undefined;
    if (!active) {
      setTtsActive(false);
      return undefined;
    }
    if (!prefs.voiceEnabled || !spokenLine) {
      window.speechSynthesis.cancel();
      setTtsActive(false);
      return undefined;
    }
    let cancelled = false;
    try {
      window.speechSynthesis.cancel();
      const utt = new window.SpeechSynthesisUtterance(spokenLine);
      utt.lang = VOICE_LANG[lang] ?? 'en-US';
      utt.pitch = persona.voice?.pitch ?? 1;
      utt.rate = persona.voice?.rate ?? 1;
      utt.onstart = () => { if (!cancelled) setTtsActive(true); };
      utt.onend = () => {
        if (cancelled) return;
        setTtsActive(false);
        onSpeechEndRef.current?.();
      };
      utt.onerror = () => { if (!cancelled) setTtsActive(false); };
      window.speechSynthesis.speak(utt);
    } catch {
      setTtsActive(false);
    }
    return () => {
      cancelled = true;
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
      setTtsActive(false);
    };
  }, [speechSupported, active, prefs.voiceEnabled, spokenLine, lang, persona.voice?.pitch, persona.voice?.rate, speechReplayKey]);

  // Subtle GPU mouse-move parallax (±5px), skipped if reduced motion is preferred.
  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const el = stageRef.current;
    if (!el) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    el.style.setProperty('--hc-px', `${(nx * 5).toFixed(1)}px`);
    el.style.setProperty('--hc-py', `${(ny * 4).toFixed(1)}px`);
  };
  const handlePointerLeave = () => {
    const el = stageRef.current;
    if (!el) return;
    el.style.setProperty('--hc-px', '0px');
    el.style.setProperty('--hc-py', '0px');
  };

  const heroVars = useMemo(() => posterVars(persona.heroKey, theme) as React.CSSProperties, [persona.heroKey, theme]);
  const isSpeaking = speaking || ttsActive;

  return (
    <section
      ref={stageRef}
      className={`hc-stage${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}
      style={heroVars}
      data-coach={persona.id}
      data-hero={persona.heroKey}
      data-mood={mood}
      aria-label={T.stageLabel[lang]}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <div className="hc-stage-grid">
        <div className="hc-avatar-frame">
          <div className="hc-avatar-halo" aria-hidden="true" />
          {!imgFailed ? (
            <img
              className="hc-avatar-img"
              src={heroRenderSrc(persona.heroKey, runtime.surface)}
              alt={persona.name}
              decoding="async"
              onError={() => setImgFailed(true)}
            />
          ) : (
            <span className="hc-avatar-fallback" aria-hidden="true">
              {persona.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <div className="hc-avatar-foot">
            <span className="hc-mood-chip">
              <span className="hc-mood-dot" aria-hidden="true" />
              <span>{moodLabel(mood, lang)}</span>
            </span>
            <span className={`hc-wave${isSpeaking ? ' is-active' : ''}`} aria-hidden="true">
              <i /><i /><i /><i /><i />
            </span>
          </div>
        </div>

        <div className="hc-body">
          <div className="hc-head">
            <div className="hc-identity">
              <strong className="hc-name">{`${persona.name} · ${persona.archetype}`}</strong>
              {badge && <span className="hc-scene-badge">{badge}</span>}
            </div>
            <div className="hc-head-tools">
              {clockText && onJumpClock && (
                <button type="button" className="hc-clock-pill" onClick={onJumpClock}>
                  <span>{T.jumpMap[lang].replace('{clock}', clockText)}</span>
                </button>
              )}
              {showSwitcher && canCollapse && (
                <button
                  type="button"
                  className="hc-voice-btn"
                  aria-expanded={switcherOpen}
                  onClick={() => setSwitcherOpen((v) => !v)}
                >
                  <span>{T.switchBtn[lang]}</span>
                </button>
              )}
              {speechSupported && (
                <button
                  type="button"
                  className="hc-voice-btn"
                  aria-pressed={prefs.voiceEnabled}
                  onClick={() => prefs.setVoice(!prefs.voiceEnabled)}
                >
                  <span aria-hidden="true">{prefs.voiceEnabled ? '🔊' : '🔈'}</span>
                  <span>{prefs.voiceEnabled ? T.voiceOn[lang] : T.voiceOff[lang]}</span>
                </button>
              )}
            </div>
          </div>

          {effectiveLine && (
            <p className="hc-speech">
              {leadIn ? `${leadIn} ${effectiveLine}` : effectiveLine}
            </p>
          )}

          {children}
        </div>
      </div>

      {showSwitcher && switcherOpen && (
        <div className="hc-roster" role="group" aria-label={T.mentorStrip[lang]}>
          <span className="hc-roster-label">{T.mentorStrip[lang]}</span>
          {matchHeroKey && (
            <button
              type="button"
              className="hc-mentor-pill is-played"
              aria-pressed={activeCoachId === PLAYED_HERO_COACH_ID}
              onClick={() => selectCoach(PLAYED_HERO_COACH_ID)}
            >
              <img
                className="hc-mentor-thumb"
                src={heroRenderSrc(matchHeroKey, runtime.surface)}
                alt=""
                loading="lazy"
                onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
              />
              <span>{T.playedHero[lang]}{matchHeroName ? ` · ${matchHeroName}` : ''}</span>
            </button>
          )}
          {SIGNATURE_COACHES.map((mentor) => (
            <button
              key={mentor.id}
              type="button"
              className="hc-mentor-pill"
              aria-pressed={activeCoachId === mentor.id}
              onClick={() => selectCoach(mentor.id)}
            >
              <img
                className="hc-mentor-thumb"
                src={heroRenderSrc(mentor.heroKey, runtime.surface)}
                alt=""
                loading="lazy"
                onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
              />
              <span>{mentor.name[lang] ?? mentor.name.en}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
};
