// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ReturnToReview } from '../coach/ReturnToReview';
import type { Playback, ReplayEvent } from '../studio/playback';
import { indexReviewMoments, ReviewMoments } from './ReviewMoments';
import type { DeepReview, EvidenceItem } from './api';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', setLang: () => {} }) }));

const death: EvidenceItem = { clock: '1:42', fact: 'First record', refs: ['death:1'] };
const cast: EvidenceItem = { clock: '1:42', fact: 'Second record', refs: ['cast:axe:1', 'state:102'] };
const game: DeepReview = {
  schema: 'dota2.ai/review@1', match_id: 9100904020, hero: 'axe', lang: 'en',
  verdict: 'A sentence with 3:19 in it.', findings: [
    { title: 'Finding', claim: 'Claim', actions: [], evidence: [
      death, cast,
      { clock: '1:44', refs: ['baseline:test'], fact: 'Not a moment' },
      { clock: '1:11', refs: [], fact: 'No evidence' },
      { clock: '1:11', refs: ['state:71'], fact: '  ' },
      { clock: '9:63', refs: ['cast:axe:2'], fact: 'Invalid clock' },
    ] },
  ],
  highlights: [{ title: 'Play', detail: 'Detail', evidence: [{ ...death }] }],
  story: [{ title: 'Start', detail: 'Detail', evidence: [
    { clock: '-0:10', refs: ['state:-10'], fact: 'Before the horn' },
  ] }],
  blind_spots: [],
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe('index of playable evidence', () => {
  it('orders real seconds and keeps distinct verified facts at a shared clock', () => {
    const timeline = indexReviewMoments(game);
    expect(timeline.map(([time]) => time)).toEqual([-10, 102]);
    expect(timeline[1][1]).toEqual([death, cast]);
  });

  it('offers no replay when the source is absent or the review is OpenDota only', () => {
    expect(indexReviewMoments({ ...game, findings: [], highlights: [], story: undefined })).toEqual([]);
    expect(indexReviewMoments({ ...game, source_mode: 'opendota_parsed_only' })).toEqual([]);
  });

  it('waits for a deliberate choice, sends the exact evidence and dismisses the clip on Escape', async () => {
    const ask = vi.fn();
    const watch = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
    const { container } = render(
      <ReviewMoments matchId="9100904020" hero="axe" review={game} lang="en"
        onWatch={watch} onJumpTime={vi.fn()} onAsk={ask} walkthroughOpen={false} />,
    );
    expect(fetch).not.toHaveBeenCalled();
    const time = screen.getByRole('button', { name: 'Watch 1:42' });
    fireEvent.click(time);
    expect(watch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    expect(time.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Second record')).toBeTruthy();
    const buttons = container.querySelectorAll('.ri-notes .pz-ev-tools');
    fireEvent.click(buttons[1].lastElementChild!);
    expect(ask).toHaveBeenCalledWith('1:42', ['cast:axe:1', 'state:102']);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close replay' }), { key: 'Escape' });
    expect(document.activeElement).toBe(time);
    expect(time.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Second record')).toBeNull();
  });
});


describe('saved evidence links', () => {
  const url = '/r/9100904020?hero=axe&lang=en';
  const row: ReplayEvent = { kind: 'death', t: 102.4, ref: 'log:death:8', cite: death.refs[0] };
  const board = (events: ReplayEvent[]) => ({
    match_id: '9100904020', me: 'axe', from: 0, to: 500, events,
  } as Playback);
  const save = (playback?: Playback) => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const view = render(<ReviewMoments matchId="9100904020" hero="axe" lang="en" review={game}
      playback={playback} onJumpTime={vi.fn()} onAsk={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Watch 1:42' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save 1:42 to home' }));
    expect(screen.getByRole('button', { name: 'Remove saved 1:42' }).getAttribute('aria-pressed')).toBe('true');
    view.unmount();
    render(<MemoryRouter><ReturnToReview /></MemoryRouter>);
    return screen.getByRole('link', { name: 'Match #9100904020' }).getAttribute('href');
  };

  it('restores a unique cited action among simultaneous unrelated rows', () => {
    const other: ReplayEvent = { kind: 'cast', t: row.t, ref: 'log:cast:4' };
    expect(save(board([other, row]))).toBe(url + '&t=102.4&event=log%3Adeath%3A8');
  });

  it.each([
    ['no replay', undefined],
    ['missing row', board([])],
    ['different hero', { ...board([row]), me: 'sven' }],
    ['different match', { ...board([row]), match_id: '12345678' }],
    ['different second', board([{ ...row, t: 103 }])],
    ['ambiguous citation', board([{ ...row, t: 102, ref: 'log:death:7' }, row])],
    ['two cited actions', board([row, { kind: 'cast', t: row.t, ref: 'log:cast:4', cite: cast.refs[0] }])],
  ] as const)('uses the original clock only for %s', (_, playback) => {
    expect(save(playback)).toBe(url + '&t=102&frame=clock');
  });

  it('keeps old pins and never copies unchecked storage into a replay query', () => {
    const fields = [{}, { second: 0 }, { second: 102.4, eventRef: 'log:cast:1&model=bad' },
      { second: -1 }, { second: 86401 }, { second: 1.25 }, { second: '3' }];
    const drills = fields.map((f, i) => ({ ...f, id: String(i), matchId: '9100904020', hero: 'axe', do: 'Check' }));
    localStorage.setItem('dota2ai.heroCoach.v1', JSON.stringify({ drills }));
    render(<MemoryRouter><ReturnToReview /></MemoryRouter>);
    expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
      url, url + '&t=0&frame=clock', url + '&t=102&frame=clock', url, url, url, url,
    ]);
  });
});
