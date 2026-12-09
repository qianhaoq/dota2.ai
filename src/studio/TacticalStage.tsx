import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import type { AgentHero } from '../agent/api';
import { HeroTrackMap, type HeroTrackMapHandle } from '../agent/HeroTrackMap';
import { MatchGoldCurve } from '../agent/MatchBoard';
import { MomentReplay } from '../agent/MomentReplay';
import type { CoachReport } from '../coach/types';
import './studio.css';

type Lang = 'en' | 'zh' | 'ru' | 'es';
type Bi = Record<Lang, string>;

const T = {
  title: {
    en: '2D Tactical Stage',
    zh: '2D 战术回放台',
    ru: '2D тактическая сцена',
    es: 'Escenario táctico 2D',
  },
  sub: {
    en: 'Replay is parsed — scrub gold tempo, inspect movement heatmaps, or jump straight to any second while the review runs.',
    zh: '录像已就绪——点击经济曲线或轨迹即可立即回放 1 Hz 站位，无需等待深度复盘完成。',
    ru: 'Реплей разобран — кликните по графику золота или карте, чтобы мгновенно открыть 1 Hz повтор.',
    es: 'Repetición lista: haz clic en la curva de oro o el mapa para reproducir cualquier segundo a 1 Hz al instante.',
  },
  tabTrack: { en: 'Track & Heatmap', zh: '全局轨迹与热力图', ru: 'Маршрут и теплокарта', es: 'Ruta y mapa de calor' },
  tabMoment: { en: '1 Hz Moment Replay', zh: '1 Hz 瞬时回放', ru: 'Повтор 1 Hz', es: 'Repetición 1 Hz' },
  askAt: { en: 'Ask coach about {t}', zh: '就 {t} 问教练', ru: 'Спросить про {t}', es: 'Preguntar por {t}' },
  closeMoment: { en: 'Back to full map', zh: '返回全局轨迹', ru: 'К полной карте', es: 'Volver al mapa' },
} satisfies Record<string, Bi>;

const clockOf = (sec: number) => `${sec < 0 ? '-' : ''}${Math.floor(Math.abs(sec) / 60)}:${String(Math.floor(Math.abs(sec)) % 60).padStart(2, '0')}`;

export interface TacticalStageHandle {
  /** Seek the stage to a specific game second and open 1 Hz MomentReplay or Track focus. */
  jumpToSecond: (sec: number, opts?: { openReplay?: boolean }) => void;
}

export interface TacticalStageProps {
  matchId: string;
  hero: string;
  lang: Lang;
  roster: AgentHero[];
  board?: CoachReport | null;
  replayLead?: number[] | null;
  replayLeadIs?: 'gold' | 'net_worth';
  onAsk?: (label: string, refs: string[]) => void;
  defaultOpenTrack?: boolean;
}

/**
 * Persistent 0s 2D Tactical Stage unifying GoldCurve seek, HeroTrackMap (Path/Heatmap),
 * and 1 Hz MomentReplay with click-to-interrogate Chat hooks.
 */
export const TacticalStage = forwardRef<TacticalStageHandle, TacticalStageProps>(({
  matchId,
  hero,
  lang,
  roster,
  board = null,
  replayLead = null,
  replayLeadIs = 'net_worth',
  onAsk,
  defaultOpenTrack = false,
}, ref) => {
  const t = (b: Bi) => b[lang] ?? b.en;
  const rootRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HeroTrackMapHandle>(null);
  const [momentSec, setMomentSec] = useState<number | null>(null);
  const [momentHero, setMomentHero] = useState<string>(hero);
  const [mode, setMode] = useState<'track' | 'moment'>('track');

  const scrollIntoView = () => {
    try {
      rootRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    } catch { /* jsdom fallback */ }
  };

  const jumpToSecond = (sec: number, opts?: { openReplay?: boolean }) => {
    const clamped = Math.max(0, Math.round(sec));
    setMomentHero(hero);
    setMomentSec(clamped);
    if (opts?.openReplay !== false) {
      setMode('moment');
      scrollIntoView();
    } else {
      setMode('track');
      trackRef.current?.focusSecond(clamped);
    }
  };

  useImperativeHandle(ref, () => ({ jumpToSecond }));

  return (
    <section ref={rootRef} className="st-stage" aria-label={t(T.title)}>
      <header className="st-stage-head">
        <div>
          <h2 className="st-stage-title">{t(T.title)}</h2>
          <p className="st-stage-sub">{t(T.sub)}</p>
        </div>
        <div className="st-stage-controls">
          <div className="st-stage-tabs" role="tablist" aria-label={t(T.title)}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'track'}
              className={`st-stage-tab${mode === 'track' ? ' is-active' : ''}`}
              onClick={() => setMode('track')}
            >
              {t(T.tabTrack)}
            </button>
            {momentSec != null && (
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'moment'}
                className={`st-stage-tab${mode === 'moment' ? ' is-active' : ''}`}
                onClick={() => setMode('moment')}
              >
                {t(T.tabMoment)} · {clockOf(momentSec)}
              </button>
            )}
          </div>
          {onAsk && momentSec != null && (
            <button
              type="button"
              className="st-stage-ask"
              onClick={() => onAsk(clockOf(momentSec), [`state:${momentSec}`])}
            >
              {t(T.askAt).replace('{t}', clockOf(momentSec))}
            </button>
          )}
        </div>
      </header>

      <MatchGoldCurve
        report={board}
        hero={hero}
        lang={lang}
        replayLead={replayLead}
        replayLeadIs={replayLeadIs}
        onJumpTime={(sec) => jumpToSecond(sec, { openReplay: true })}
      />

      {mode === 'moment' && momentSec != null ? (
        <div className="st-stage-moment">
          <div className="st-stage-moment-bar">
            <strong className="cx-mono">{clockOf(momentSec)}</strong>
            <button type="button" className="ag-link" onClick={() => setMode('track')}>
              {t(T.closeMoment)}
            </button>
          </div>
          <MomentReplay
            matchId={matchId}
            hero={momentHero}
            lang={lang}
            t={momentSec}
            onAsk={onAsk}
          />
        </div>
      ) : (
        <HeroTrackMap
          ref={trackRef}
          matchId={matchId}
          hero={hero}
          lang={lang}
          heroes={roster}
          collapsible={!defaultOpenTrack}
          defaultOpen={defaultOpenTrack}
          onAsk={onAsk}
          onPlayMoment={(sec, hKey) => {
            setMomentHero(hKey || hero);
            setMomentSec(Math.round(sec));
            setMode('moment');
          }}
        />
      )}
    </section>
  );
});
TacticalStage.displayName = 'TacticalStage';
