import React, { useState } from 'react';
import type { DeepReview, EvidenceItem, ReviewFinding, ReviewHighlight } from '../agent/api';
import { renderInlineProse } from '../coach/CoachProse';
import { ChevronLeft, ChevronRight, CirclePlay } from '../coach/Icons';
import { decisionRows, decisionDistances } from './inkCitations';
import { InkPortrait } from './InkPortrait';
import { CLOCK_ONLY, evidenceTime, exactEventRef, fmt, parseClock, type Playback, type ReplayEvent, type Stop, type Lang } from './playback';
import { eventText, label } from './replayCopy';

type Note = ReviewHighlight | ReviewFinding;
type Pages = { keep: number; change: number };
const firstPages: Pages = { keep: 0, change: 0 };

// The overview unmounts while inspecting a play. Keep both page numbers in
// its owner, scoped to a single review even when the same seat is refreshed.
export function useDecisionPages(review: DeepReview | null, lang: Lang) {
  const [pages, setPages] = useState(firstPages);
  React.useEffect(() => setPages(firstPages), [review, review?.match_id, review?.hero, lang]);
  return { pages, setPages };
}

/** An exact pause can be shared by different comments. Use this comment's
 * own citations, not all the references that landed in the chapter. */
export function citedPlay(note: Note, stops: Stop[], board: Playback) {
  const index = stops.findIndex(s => (s.anchors ?? s.evidence).some(item => note.evidence?.includes(item)));
  if (index < 0) return { index, rows: [] };
  const stop = stops[index];
  // A correction may cite a successful play first for comparison. Only use
  // the coach's chosen clock when it identifies a unique verified record.
  // Leave the film programme and chapter order untouched.
  const clock = parseClock(note.headline?.value);
  const named = clock == null ? [] : note.evidence.filter(e => e.refs?.length && e.fact?.trim() && parseClock(e.clock) === clock);
  const at = named.length === 1 ? evidenceTime(named[0],board) : null;
  const time = at ?? stop.t;
  const shared = !stop.evidence.some(e => note.evidence.includes(e));
  const source = at != null ? named[0] : stop.anchors?.find(e => note.evidence.includes(e));
  const direct = shared || time !== stop.t
    ? {time, ref:exactEventRef(board,time,source?.refs[0]) ?? CLOCK_ONLY} : undefined;
  const rows = decisionRows(note.evidence,board,time);
  // Three clocks fit across a narrow phone. Keep the cited pause in the
  // strip even when the evidence also includes a long lead-in.
  const pivot = rows.findIndex(row => row.t >= time);
  const first = Math.max(0, Math.min(rows.length - 3, (pivot < 0 ? rows.length : pivot) - 1));
  return { index, rows: rows.slice(first, first + 3), direct };
}

type Props = {
  review: DeepReview; board: Playback; stops: Stop[]; lang: Lang;
  visit: (i: number) => void;
  onTime: (at: number, ref?: string) => void;
  jump: (at: number, chapter?: number, source?: EvidenceItem, ref?: string) => void;
  cue: (i: number, row: ReplayEvent) => void;
};

const copy = {
  en:['Previous example','Next example','Coach’s analysis','Other options','From you','From the fight center'],
  zh:['上一个例子','下一个例子','教练原文','其他选择','离你','离交战中心'],
  ru:['Предыдущий пример','Следующий пример','Разбор тренера','Другие варианты','От вас','От центра боя'],
  es:['Ejemplo anterior','Ejemplo siguiente','Análisis del entrenador','Otras opciones','Distancia a ti','Distancia al centro de la pelea'],
};

/** A portrait on each side of the brush represents a logged actor and
 * target. No target is inferred for a ground cast or an unnamed killer. */
function Exchange({board:b,row}:{board:Playback;row:ReplayEvent}) {
  if (row.kind === 'building') return <svg className="ink-fall" aria-hidden="true" viewBox="0 0 64 64" fill="currentColor">
    <path d="M5 55l9-5 5-22L8 17l-1-9 11 8 4-7 6 7 4-13 4 13 6-7 4 7 11-8-1 9-11 11 5 22 9 5-8 1 5 3-47 1 6-3z"/>
    <path fill="var(--rd-paper)" d="M17 20l15 8 15-8-15 4zm7 10-4 19 7-3 5-12-7 7zm14 11 3 9 4 1-4-17z"/>
    <path fill="var(--stroke)" d="m4 48 45-29-3 4 16-7L22 42l5-5-24 14z"/>
  </svg>;
  const from = row.actor == null ? null : b.heroes[row.actor]?.hero;
  const to = row.target == null || row.actor === row.target ? null : b.heroes[row.target]?.hero;
  if (!from && !to) return null;
  return <span className="ink-exchange" aria-hidden="true" data-death={row.kind==='death' || undefined}>
    {from && <InkPortrait hero={from}/>}
    {from && to && <svg viewBox="0 0 78 32" fill="currentColor" aria-hidden="true">
      <path d="M1 17 52 11 43 2l33 11-29 16 5-10-42 3 16-5zM35 23l-19 4 31-3z"/>
    </svg>}
    {to && <span className="ink-receiver"><InkPortrait hero={to}/></span>}
  </span>;
}

function Decision({ notes, board, stops, lang, visit, jump, cue, onTime, page, setPage }: Omit<Props,'review'> & {
  notes: Note[]; page: number; setPage: (n: number) => void;
}) {
  const [prev,next,analysis,other,fromYou,center] = copy[lang];
  const t = label(lang);
  const n = page < notes.length ? page : 0, note = notes[n];
  const change = 'claim' in note;
  const actions = change ? (note.actions ?? []).filter(a => a?.do) : [];
  const what = change ? note.claim : note.detail;
  const { index, rows, direct } = citedPlay(note, stops, board);
  const time = direct?.time ?? stops[index]?.t;
  const positions = decisionDistances(rows,note.evidence,board,lang);
  const prose = (text: string) => renderInlineProse(text, {lang, onJumpTime: at =>
    direct && Math.floor(direct.time) === at ? onTime(direct.time,direct.ref) : jump(at, index >= 0 ? index : undefined)});
  const action = (a: typeof actions[number]) => <>
    <p className="ink-alternative">{prose([a.when,a.do].filter(Boolean).join(lang==='zh'?'，':' — '))}</p>
    {a.why && a.why !== a.do && <p className="ink-reason">{prose(a.why)}</p>}
  </>;
  const detail = what && what !== note.title && <p>{prose(what)}</p>;
  const labelText = t(change ? 'change' : 'keep');
  return <article data-change={change || undefined} aria-label={labelText}>
    <div className="ink-decision-head">
      <div className="ink-byline">
        <b>{labelText}</b>
        {index >= 0 && <button type="button" data-local-play="" onClick={()=>direct ? onTime(direct.time,direct.ref) : visit(index)}
          aria-label={[t('watch'),fmt(time,true),note.title].join(' · ')}>
          <CirclePlay size={16}/><time>{fmt(time,time%1!==0)}</time>
        </button>}
      </div>
      {notes.length > 1 && <div className="ink-pager" role="group" aria-label={labelText}>
        <button type="button" data-local-play="" aria-label={labelText+' · '+prev} onClick={()=>setPage((n+notes.length-1)%notes.length)}><ChevronLeft size={17}/></button>
        <span>{n+1} / {notes.length}</span>
        <button type="button" data-local-play="" aria-label={labelText+' · '+next} onClick={()=>setPage((n+1)%notes.length)}><ChevronRight size={17}/></button>
      </div>}
    </div>
    <h2 aria-live="polite">{prose(note.title)}</h2>
    <div key={n} className="ink-decision-body">
      {actions.length ? action(actions[0]) : detail}
      {rows.length>0 && <div className="ink-chain" role="group" aria-label={t('replayLog')}>{rows.map(row => {
        return <button type="button" key={row.ref} data-local-play="" onClick={()=>
          direct || !note.evidence.some(e=>e.refs.includes(row.ref)) ? onTime(row.t,row.ref) : cue(index,row)}>
          <Exchange board={board} row={row}/>
          {(rows.length>1 || time!==row.t) && <time>{fmt(row.t,true)}</time>}
          <span className="ink-event-name">{eventText(board,row,lang)}</span>
        </button>;
      })}</div>}
      {positions && <div className="ink-distances" role="group" aria-label={t('measured')}>
        {([['actual',positions.at,fromYou],['field',positions.from,center]] as const).map(([key,at,caption])=>
          <div key={key}>
            <button type="button" data-local-play="" onClick={()=>onTime(at,CLOCK_ONLY)}>{fmt(at)}</button>
            <span>{caption}</span>
            {positions.allies.map(a=><span key={a.name}>{a.name} {a[key].toLocaleString(lang)}</span>)}
          </div>)}
      </div>}
      {actions.length>0 && detail && <details><summary>{analysis}</summary>{detail}</details>}
      {actions.length>1 && <details><summary>{other} ({actions.length-1})</summary>
        {actions.slice(1).map((a,i)=><div key={i}>{action(a)}</div>)}
      </details>}
    </div>
  </article>;
}

export function InkDecisions({ review, pagination, ...props }: Props & { pagination?: ReturnType<typeof useDecisionPages> }) {
  const local = useDecisionPages(review, props.lang);
  const { pages, setPages } = pagination ?? local;
  const { highlights, findings } = review;
  const pageKey = [review.match_id,review.hero,props.lang].join('/');
  if (!highlights?.length && !findings?.length) return null;
  return <div className="ink-decisions">
    {!!highlights?.length && <Decision key={pageKey+'/keep'} {...props} notes={highlights}
      page={pages.keep} setPage={keep => setPages(p => ({...p, keep}))}/>}
    {!!findings?.length && <Decision key={pageKey+'/change'} {...props} notes={findings}
      page={pages.change} setPage={change => setPages(p => ({...p, change}))}/>}
  </div>;
}
