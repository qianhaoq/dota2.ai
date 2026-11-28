import React from 'react';
import { Shell } from '../coach/CoachApp';
import { OwnModelCallout } from '../coach/OwnModel';
import type { AgentHero, Availability, ReviewState } from './api';
import { stepLabel } from './ChatRail';
import { HeroTrackMap } from './HeroTrackMap';
import { WaitDeaths } from './WaitDeaths';
import { WaitFacts } from './WaitFacts';
import { journeyStep, MATCH_PAGE_COPY as T, type Bi, type Lang } from './useMatchReviewMachine';

interface ReviewWaitingViewProps {
  header: React.ReactNode;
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
}

export const ReviewWaitingView: React.FC<ReviewWaitingViewProps> = ({
  header, scoreboard, callbackButton, matchId, heroKey, lang, roster,
  avail, state, hasTrace, parsing, workTime,
}) => {
  const t = (b: Bi) => b[lang] ?? b.en;
  const live = journeyStep(avail, state);
  const steps = [T.s1, T.s2, T.s3, T.s4];
  return (
    <Shell>
      {header}
      <div className="ag-state" role="status">
        <h1>{t(T.working)}</h1>
        <p>{t(T.leave)}</p>
        {workTime && <p className="ag-worktime">{workTime}</p>}
        {callbackButton}
        <ol className="ag-journey">
          {steps.map((s, i) => (
            <li key={i} className={i < live ? 'is-done' : i === live ? 'is-live' : ''}>
              <span className="ag-journey-dot" aria-hidden="true" />
              <div>
                <strong>{t(s)}</strong>
                {i === 2 && state?.status === 'running' && state.steps.length > 0 && <ol className="ag-steps">{state.steps.map((x, j) => <li key={j}>{stepLabel(x, lang)}</li>)}</ol>}
              </div>
            </li>
          ))}
        </ol>
      </div>
      {/* The replay is parsed and the review is being written: the reader's own deaths, fights and key items, to watch meanwhile. Outside the status region, so a screen reader is not read the whole list as progress. */}
      {hasTrace && heroKey && !parsing && (
        <>
          <OwnModelCallout where="waiting" />
          <WaitDeaths matchId={matchId} hero={heroKey} lang={lang} />
          <WaitFacts matchId={matchId} hero={heroKey} lang={lang} />
          <HeroTrackMap matchId={matchId} hero={heroKey} lang={lang} heroes={roster} collapsible />
        </>
      )}
      {/* The match record needs no replay: line-ups, items and the result are there from the first second of the wait, also while the replay is still being fetched. */}
      {scoreboard}
    </Shell>
  );
};
