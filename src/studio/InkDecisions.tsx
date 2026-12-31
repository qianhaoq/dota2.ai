import React from 'react';
import type { DeepReview, EvidenceItem, ReviewFinding, ReviewHighlight } from '../agent/api';
import { renderInlineProse } from '../coach/CoachProse';
import { CirclePlay } from '../coach/Icons';
import { InkPortrait } from './InkPortrait';
import { fmt, type Playback, type ReplayEvent, type Stop, type Lang } from './playback';
import { eventText, label } from './replayCopy';

type Note = ReviewHighlight | ReviewFinding;

/** An exact pause can be shared by different comments. Use this comment's
 * own citations, not all the references that landed in the chapter. */
export function citedPlay(note: Note, stops: Stop[], board: Playback) {
  const index = stops.findIndex(s => (s.anchors ?? s.evidence).some(item => note.evidence?.includes(item)));
  if (index < 0) return { index, rows: [] };
  const stop = stops[index];
  const refs = new Set(note.evidence.flatMap(item => item.refs));
  const rows = board.events.filter(row =>
    refs.has(row.ref) && Math.abs(row.t - stop.t) <= 20 && row.t >= board.from && row.t <= board.to);
  // Three clocks fit across a narrow phone. Keep the cited pause in the
  // strip even when the evidence also includes a long lead-in.
  const pivot = rows.findIndex(row => row.t >= stop.t);
  const first = Math.max(0, Math.min(rows.length - 3, (pivot < 0 ? rows.length : pivot) - 1));
  return { index, rows: rows.slice(first, first + 3) };
}

type Props = {
  review: DeepReview; board: Playback; stops: Stop[]; lang: Lang;
  visit: (i: number) => void;
  jump: (at: number, chapter?: number, source?: EvidenceItem, ref?: string) => void;
  cue: (i: number, row: ReplayEvent) => void;
};

export function InkDecisions({ review, board, stops, lang, visit, jump, cue }: Props) {
  const t = label(lang);
  const cards = [review.highlights?.[0], review.findings?.[0]].filter((n): n is Note => !!n);
  if (!cards.length) return null;
  return <div className="ink-decisions">{cards.map(note => {
    const change = 'claim' in note;
    const action = change ? note.actions?.[0] : undefined;
    const what = change ? note.claim : note.detail;
    const { index, rows } = citedPlay(note, stops, board);
    const prose = (text: string) => renderInlineProse(text, {lang, onJumpTime: at => jump(at, index >= 0 ? index : undefined)});
    return <article key={change ? 'change' : 'keep'} data-change={change || undefined}>
      <div className="ink-byline">
        <b>{t(change ? 'change' : 'keep')}</b>
        {index >= 0 && <button type="button" data-local-play="" onClick={() => visit(index)}
          aria-label={[t('watch'),fmt(stops[index].t,true),note.title].join(' · ')}>
          <CirclePlay size={16}/><time>{fmt(stops[index].t,stops[index].t%1!==0)}</time>
        </button>}
      </div>
      <h2>{prose(note.title)}</h2>
      {rows.length>0 && <div className="ink-chain">{rows.map(row => {
        const seat = row.actor ?? row.target;
        const hero = seat == null ? null : board.heroes[seat]?.hero;
        return <button type="button" key={row.ref} data-local-play="" onClick={()=>cue(index,row)}>
          {hero && <InkPortrait hero={hero}/>}
          <span>{eventText(board,row,lang)}</span>
          <time>{fmt(row.t,true)}</time>
        </button>;
      })}</div>}
      {what && what !== note.title && <p>{prose(what)}</p>}
      {action?.do && <p className="ink-alternative">
        {prose([action.when,action.do].filter(Boolean).join(lang==='zh'?'，':' — '))}
      </p>}
    </article>;
  })}</div>;
}
