import React, { useEffect, useState } from 'react';
import { Shell } from '../coach/Shell';
import { HeroCoachStage } from '../coach/HeroCoachStage';
import { useCoachPreferences } from '../coach/coachStore';
import { useTheme } from '../coach/themeStore';
import { OwnModelCallout } from '../coach/OwnModel';
import { narrateToolStep } from '../../lib/agent/coachPersona.js';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import type { AgentHero, Availability, ReviewState } from './api';
import { stepLabel } from './ChatRail';
import { posterVars } from './heroHue';
import { HeroTrackMap } from './HeroTrackMap';
import { renderUrl } from './PosterHeader';
import { WaitDeaths } from './WaitDeaths';
import { WaitFacts } from './WaitFacts';
import { journeyStep, MATCH_PAGE_COPY as T, type Bi, type Lang } from './useMatchReviewMachine';

const SLOW_WAIT_THRESHOLD_SEC = 180;

const formatElapsed = (sec: number): string => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

interface ReviewWaitingViewProps {
  header: React.ReactNode;
  contextBar?: React.ReactNode;
  /** The level of this view's title: the page's heading, or one down when the header above already is one. */
  titleAs?: 'h1' | 'h2';
  scoreboard: React.ReactNode;
  callbackButton: React.ReactNode;
  matchId: string;
  heroKey: string | null;
  lang: Lang;
  roster: AgentHero[];
  avail: Availability | null;
  state: ReviewState | null;
  hasTrace: boolean;
  parsing: boolean;
  workTime: string | null;
  onAsk?: (label: string, refs: string[]) => void;
  tacticalStage?: React.ReactNode;
  /** Render only the inner waiting content (used when AgentMatchPage provides the persistent unified Shell + ChatRail). */
  embedded?: boolean;
}

export const ReviewWaitingView: React.FC<ReviewWaitingViewProps> = ({
  header, contextBar = null, titleAs: Title = 'h1', scoreboard, callbackButton, matchId, heroKey, lang, roster,
  avail, state, hasTrace, parsing, workTime, onAsk, tacticalStage = null, embedded = false,
}) => {
  const t = (b: Bi) => b[lang] ?? b.en;
  const surface = useDota2AiRuntime().surface;
  const theme = useTheme();
  const { coachId } = useCoachPreferences('pvp');
  const live = journeyStep(avail, state);
  const steps = [T.s1, T.s2, T.s3, T.s4];
  const lastStep = state?.status === 'running' && state.steps.length > 0 ? state.steps[state.steps.length - 1] : null;
  const activeHeroEntry = heroKey ? roster.find((h) => h.hero === heroKey) : null;
  const activeHeroName = activeHeroEntry ? (activeHeroEntry[lang] ?? activeHeroEntry.en ?? heroKey) : null;
  const waitCoachLine = (lastStep ? narrateToolStep(coachId, lastStep.tool, lang) : null) ?? undefined;

  const [renderGone, setRenderGone] = useState(false);
  useEffect(() => { setRenderGone(false); }, [heroKey]);

  // Keyed by match|hero so switching match or hero resets the visible stopwatch cleanly.
  const waitKey = `${matchId}|${heroKey ?? ''}`;
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    setElapsedSec(0);
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [waitKey]);

  const parseStage = avail && !avail.trace && avail.parse?.status === 'running' ? avail.parse.stage ?? null : null;
  const stepSubcopy = (index: number): string | null => {
    if (index !== live) return null;
    if (index === 0) {
      const stageCopy = parseStage ? T.parseStage[parseStage] : undefined;
      return t(stageCopy ?? T.s1Fallback);
    }
    if (index === 1) {
      const stageCopy = parseStage ? T.parseStage[parseStage] : undefined;
      return stageCopy ? t(stageCopy) : null;
    }
    if (index === 2) {
      if (state?.status === 'running' && state.steps.length > 0) return null;
      return t(T.s3Sub);
    }
    if (index === 3) return t(T.s4Sub);
    return null;
  };

  const heroStyle = heroKey ? (posterVars(heroKey, theme) as React.CSSProperties) : undefined;
  const mainBody = (
    <>
      <div
        className={heroKey ? 'ag-state ag-wait-stage pz-own-hero' : 'ag-state'}
        style={heroStyle}
        data-hero={heroKey ?? undefined}
        role="status"
      >
        <Title>{t(T.working)}</Title>
        <p>{t(T.leave)}</p>
        <div className="ag-wait-meta">
          {workTime && <p className="ag-worktime">{workTime}</p>}
          <p className="ag-wait-elapsed" aria-live="off">
            <span>{t(T.waitElapsed)}</span>{' '}
            <time className="cx-mono">{formatElapsed(elapsedSec)}</time>
          </p>
        </div>
        {elapsedSec >= SLOW_WAIT_THRESHOLD_SEC && <p className="ag-wait-slow">{t(T.waitSlow)}</p>}
        {callbackButton}
        <div className="ag-wait-forge-track" aria-hidden="true">
          <span className="ag-wait-forge-fill" style={{ width: `${Math.min(100, Math.round(((live + 1) / steps.length) * 100))}%` }} />
        </div>
        {heroKey && <div className="ag-wait-stage-glow" aria-hidden="true" />}
        {heroKey && !renderGone && (
          <img
            className="ag-wait-stage-render"
            src={renderUrl(heroKey, surface)}
            alt=""
            decoding="async"
            onError={() => setRenderGone(true)}
          />
        )}
        <ol className="ag-journey">
          {steps.map((s, i) => {
            const sub = stepSubcopy(i);
            return (
              <li key={i} className={i < live ? 'is-done' : i === live ? 'is-live' : ''}>
                <span className="ag-journey-dot" aria-hidden="true" />
                <div>
                  <strong>{t(s)}</strong>
                  {sub && <p className="ag-journey-sub">{sub}</p>}
                  {i === 2 && state?.status === 'running' && state.steps.length > 0 && <ol className="ag-steps">{state.steps.map((x, j) => <li key={j}>{stepLabel(x, lang)}</li>)}</ol>}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
      <HeroCoachStage
        lang={lang}
        surface="pvp"
        matchHeroKey={heroKey}
        matchHeroName={activeHeroName}
        mood="investigating"
        speaking={state?.status === 'running'}
        line={waitCoachLine}
        compact
      />
      {/* The replay is parsed and the review is being written: the reader's own deaths, fights and key items, to watch meanwhile. Outside the status region, so a screen reader is not read the whole list as progress. */}
      {hasTrace && heroKey && !parsing && (
        <>
          <OwnModelCallout where="waiting" />
          {tacticalStage ?? <HeroTrackMap matchId={matchId} hero={heroKey} lang={lang} heroes={roster} collapsible onAsk={onAsk} />}
          <WaitDeaths matchId={matchId} hero={heroKey} lang={lang} onAsk={onAsk} />
          <WaitFacts matchId={matchId} hero={heroKey} lang={lang} onAsk={onAsk} />
        </>
      )}
      {/* The match record needs no replay: line-ups, items and the result are there from the first second of the wait, also while the replay is still being fetched. */}
      {scoreboard}
    </>
  );

  if (embedded) return mainBody;

  return (
    <Shell>
      {header}
      {contextBar}
      {mainBody}
    </Shell>
  );
};
