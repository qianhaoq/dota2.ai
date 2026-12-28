// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { indexReviewMoments, ReviewMoments } from './ReviewMoments';
import type { DeepReview, EvidenceItem } from './api';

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
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
