// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ReviewWaitingView } from './ReviewWaitingView';
import type { Availability, ReviewState } from './api';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', setLang: () => {} }) }));
vi.mock('./WaitDeaths', () => ({ WaitDeaths: () => <section data-testid="wait-deaths">deaths</section> }));
vi.mock('./WaitFacts', () => ({ WaitFacts: () => <section data-testid="wait-facts">facts</section> }));
vi.mock('./HeroTrackMap', () => ({ HeroTrackMap: () => <section data-testid="track-map">map</section> }));

const roster = [{ hero: 'beastmaster', team: 'dire' as const, hero_id: 38, en: 'Beastmaster', zh: '兽王' }];

function renderWait(props: {
  matchId?: string;
  heroKey?: string | null;
  lang?: 'en' | 'zh';
  avail?: Availability | null;
  state?: ReviewState | null;
  hasTrace?: boolean;
  parsing?: boolean;
}) {
  return render(
    <MemoryRouter>
      <ReviewWaitingView
        header={<div data-testid="header" />}
        scoreboard={<section data-testid="scoreboard">board</section>}
        callbackButton={null}
        matchId={props.matchId ?? '9100904020'}
        heroKey={'heroKey' in props ? (props.heroKey ?? null) : 'beastmaster'}
        lang={props.lang ?? 'en'}
        roster={roster}
        avail={props.avail ?? { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'running', stage: 'downloading' } }}
        state={props.state ?? null}
        hasTrace={props.hasTrace ?? false}
        parsing={props.parsing ?? true}
        workTime="DeepSeek is writing it: expect about 2 minutes."
      />
    </MemoryRouter>,
  );
}

describe('ReviewWaitingView', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('ticks an elapsed m:ss stopwatch inside aria-live="off", resets on match/hero change, and shows reassurance after 3 minutes', () => {
    const view = renderWait({});
    const elapsed = view.container.querySelector('.ag-wait-elapsed')!;
    expect(elapsed.getAttribute('aria-live')).toBe('off');
    expect(elapsed.querySelector('time')?.textContent).toBe('0:00');
    expect(view.container.querySelector('.ag-wait-slow')).toBeNull();

    act(() => { vi.advanceTimersByTime(65_000); });
    expect(elapsed.querySelector('time')?.textContent).toBe('1:05');
    expect(view.container.querySelector('.ag-wait-slow')).toBeNull();

    act(() => { vi.advanceTimersByTime(120_000); });
    expect(elapsed.querySelector('time')?.textContent).toBe('3:05');
    expect(view.container.querySelector('.ag-wait-slow')?.textContent).toContain('Taking a bit longer than usual');

    // Switching matchId resets the timer cleanly.
    view.rerender(
      <MemoryRouter>
        <ReviewWaitingView
          header={<div data-testid="header" />}
          scoreboard={<section data-testid="scoreboard">board</section>}
          callbackButton={null}
          matchId="9100904999"
          heroKey="beastmaster"
          lang="en"
          roster={roster}
          avail={{ trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'running', stage: 'locating' } }}
          state={null}
          hasTrace={false}
          parsing={true}
          workTime={null}
        />
      </MemoryRouter>,
    );
    expect(view.container.querySelector('.ag-wait-elapsed time')?.textContent).toBe('0:00');
    expect(view.container.querySelector('.ag-wait-slow')).toBeNull();
  });

  it('surfaces granular parse.stage and step-4 write subcopy while preserving exact live strong labels and outside-status regions', () => {
    // Stage: downloading -> Step 0 ("Fetch the replay")
    const r1 = renderWait({
      avail: { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'running', stage: 'downloading' } },
      hasTrace: false,
      parsing: true,
    });
    expect(r1.container.querySelector('.ag-journey > li.is-live strong')?.textContent).toBe('Fetch the replay');
    expect(r1.container.querySelector('.ag-journey > li.is-live .ag-journey-sub')?.textContent).toContain('Downloading the replay');
    expect(screen.getByTestId('scoreboard').closest('[role="status"]')).toBeNull();
    r1.unmount();

    // Stage: building -> Step 1 ("Read the replay")
    const r2 = renderWait({
      lang: 'zh',
      avail: { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'running', stage: 'building' } },
      hasTrace: false,
      parsing: true,
    });
    expect(r2.container.querySelector('.ag-journey > li.is-live strong')?.textContent).toBe('解析录像');
    expect(r2.container.querySelector('.ag-journey > li.is-live .ag-journey-sub')?.textContent).toContain('逐秒对局时间线');
    r2.unmount();

    // Step 4 ("Write the review") when 6+ tool steps completed; WaitDeaths/WaitFacts/HeroTrackMap/scoreboard stay outside role="status"
    const sixSteps = Array.from({ length: 6 }, () => ({ tool: 'match_overview', args: {} }));
    const r3 = renderWait({
      avail: { trace: true, model_configured: true, can_parse: true, heroes: roster },
      state: { status: 'running', steps: sixSteps },
      hasTrace: true,
      parsing: false,
    });
    expect(r3.container.querySelector('.ag-journey > li.is-live strong')?.textContent).toBe('Write the review');
    expect(r3.container.querySelector('.ag-journey > li.is-live .ag-journey-sub')?.textContent).toContain('verifying every clock & number');
    expect(screen.getByTestId('wait-deaths').closest('[role="status"]')).toBeNull();
    expect(screen.getByTestId('wait-facts').closest('[role="status"]')).toBeNull();
    expect(screen.getByTestId('track-map').closest('[role="status"]')).toBeNull();
    expect(screen.getByTestId('scoreboard').closest('[role="status"]')).toBeNull();
  });

  it('styles the waiting header with the selected hero poster hue and render cutout, and falls back cleanly when heroKey is null', () => {
    const withHero = renderWait({ heroKey: 'beastmaster' });
    const stage = withHero.container.querySelector('.ag-wait-stage') as HTMLElement;
    expect(stage).toBeTruthy();
    expect(stage.getAttribute('data-hero')).toBe('beastmaster');
    expect(stage.style.getPropertyValue('--dota2ai-hero')).toBeTruthy();
    const img = stage.querySelector('img.ag-wait-stage-render') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/renders/beastmaster.webp');
    withHero.unmount();

    const withoutHero = renderWait({ heroKey: null });
    expect(withoutHero.container.querySelector('.ag-wait-stage')).toBeNull();
    expect(withoutHero.container.querySelector('img.ag-wait-stage-render')).toBeNull();
  });
});
