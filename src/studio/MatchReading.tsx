import React from 'react';
import type { DeepReview, EvidenceItem, FindingAction } from '../agent/api';
import { verdictLines } from '../agent/posterText';
import { splitClockSegments } from '../agent/reviewShareCard';
import { renderInlineProse } from '../coach/CoachProse';
import { ArrowUpRight } from '../coach/Icons';
import { label } from './replayCopy';
import { fmt, mentionsReadback, parseClock, type distanceReadback, type Lang, type Shot, type Stop } from './playback';

const distinct = (line: string, other?: string) => line.trim().replace(/[。.!！]$/, '') !== other?.trim().replace(/[。.!！]$/, '');
const width = (line: string) => line.replace(/[\u3000-\u9fff\uff00-\uffef]/g, 'xx').length;

/** The coach chooses where the story starts. A headline may point directly
 * to a different verified beat. A lane benchmark in the explanation should
 * not take the camera away from a decision in the story. */
export function openingPause(review: DeepReview | null, stops: Stop[]) {
  if (!review || !stops.length) return 0;
  const isStory = (s: Stop) => review.story?.some(beat =>
    (s.anchors ?? s.evidence).some(e => beat.evidence?.includes(e)));
  const mentioned = (text?: string | null, storyOnly=false) => {
    for (const part of splitClockSegments(text || '')) {
      if (part.kind !== 'clock') continue;
      // A push can be cited by its first hit, with the coach pausing at
      // the fall. A later fight must not jump ahead of that same push.
      const match = stops.findIndex(s => s.title !== review.verdict && (!storyOnly || isStory(s)) &&
        (Math.floor(s.t) === part.sec || (storyOnly && s.anchors?.some(e =>
          e.refs?.[0]?.startsWith('sieges:') && parseClock(e.clock) === part.sec))));
      if (match !== -1) return match;
    }
    return -1;
  };
  const headline = mentioned(review.verdict);
  if (headline >= 0) return headline;
  const opening = stops.findIndex(isStory);
  const reason = mentioned(review.game_plan?.why, opening >= 0);
  return reason >= 0 ? reason : Math.max(0, opening);
}

// Cached reviews can have paragraph-length verdicts or a surviving local
// title in place of the verdict. Use a complete thought, never a clipped line.
export function matchLead(review: DeepReview) {
  const verdict = review.verdict?.trim() || '';
  const local = [...(review.story ?? []), ...(review.findings ?? []), ...(review.highlights ?? [])]
    .some(s => !distinct(s.title, verdict));
  const path = review.draft_blueprint?.win_condition?.trim();
  const why = review.game_plan?.why?.trim();
  const first = (local ? path || why : verdict) || path || why || verdict;
  const line = verdictLines(first, 2)[0] ?? '';
  // Some older cards join an entire report with semicolons. A separate,
  // concise win condition is safer than truncating a qualifying sentence.
  const sentence = width(line) > 210 && path && width(path) < width(line) ? path : line;
  return { sentence, local: !first || (local && !path && !why) };
}

export function actionLine(action: FindingAction, lang: Lang) {
  const when=action.when?.trim(), move=action.do?.trim();
  if (!when || !move) return when || move || '';
  const punctuation=/[，,。.!！?？:：—]$/u.test(when);
  return when + (lang==='zh' ? (punctuation ? '' : '，') : (punctuation ? ' ' : ' — ')) + move;
}

type ReadingProps = { review: DeepReview; lang: Lang; jump?: (time: number, chapter?: number) => void; pause?: Stop;
  direction?: React.ReactNode;
  guide?: {
    stops:Stop[];
    examples:ReturnType<typeof matchExamples>;
    selected?:Shot['example'];
    open:(choice?:Shot['example'])=>void;
    inspect:(e:EvidenceItem)=>void;
  };
  measurements?: ReturnType<typeof distanceReadback>[] };

/** A condition belongs to its own verified finding, even if two notes
 * share the same clock. The visible marker owns the first anchor. */
export function moveAt(review:DeepReview,stop:Stop) {
  const owner=stop.anchors?.[0] ?? stop.evidence[0];
  return owner && review.findings?.find(f=>f.evidence.includes(owner) && f.title===stop.title)?.actions?.[0];
}

export function matchExamples(review:DeepReview,stops:Stop[]) {
  function place(evidence:EvidenceItem[]) {
    const index=stops.findIndex(s=>(s.anchors ?? s.evidence).some(e=>evidence.includes(e)));
    const stop=stops[index];
    // Two valid notes can share a marker, yet have different evidence.
    const anchor=(stop?.anchors ?? stop?.evidence)?.find(e=>evidence.includes(e));
    return {index,anchor};
  }
  return {
    bright: (review.highlights ?? []).map(n=>({
      title:n.title,detail:n.detail,evidence:n.evidence,...place(n.evidence),actions:[] as FindingAction[],
    })),
    // Keep the coach's priority and each complete condition. In particular
    // don't attach the first critique to the first camera frame.
    adjust: (review.findings ?? []).map(n=>({
      title:n.title,detail:n.claim,evidence:n.evidence,...place(n.evidence),actions:n.actions ?? [],
    })),
  };
}

export function MatchReading({ review, lang, jump, pause, direction, measurements=[],guide }: ReadingProps) {
  const t = label(lang);
  const selection=guide?.selected;
  const examples=guide?.examples;
  const part=selection?.part ?? 'reading';
  const rows=part==='reading' ? undefined : examples?.[part];
  const row=selection && rows?.[selection.n];
  const show=(key:typeof part,n=0)=>guide?.open(key==='reading' ? undefined : {part:key,n});
  const { sentence: lead, local } = matchLead(review);
  const why = review.game_plan?.why;
  const path = review.draft_blueprint?.win_condition;
  const options = [why, path].filter((s):s is string => !!s && distinct(s, lead) && width(s) < 210 && !s.startsWith(lead));
  const disputed = (s:string)=>measurements.findIndex(r=>r && mentionsReadback(s,r));
  const index = options[0] ? disputed(options[0]) : -1;
  const reading = measurements[index];
  const good = review.highlights?.[0];
  const finding = review.findings?.[0];
  const move = finding?.actions?.[0];
  const keep = good && width(good.detail) <= 160 ? good.detail : good?.title;
  const change = move ? actionLine(move, lang) : finding?.title;
  const named = pause && [review.verdict, why].some(s => splitClockSegments(s || '')
    .some(p => p.kind === 'clock' && p.sec === Math.floor(pause.t)));
  const proof = pause && named && distinct(pause.title, lead) && distinct(pause.detail, lead)
    && pause.title !== review.verdict && pause.title !== good?.title && pause.title !== finding?.title;
  const support = options.find(s=>disputed(s)<0);
  const prose = (text: string) => renderInlineProse(text, { lang,
    onJumpTime: jump && (at=>jump(at,row && row.index>=0 ? row.index : undefined)),
  });
  const routes=examples && (examples.bright.length || examples.adjust.length) ?
    <div className="rd-routes" role="group" aria-label={t('topic')}>
      {(['reading','bright','adjust'] as const).map(key=>(key==='reading' || examples[key].length>0) &&
        <button key={key} type="button" aria-pressed={key===part} data-local-play="" onClick={()=>show(key)}>
          {t(key==='reading' && local ? 'takeaway' : key)}
        </button>)}
    </div> : null;

  if (row && rows && guide && selection) {
    const at=guide.stops[row.index]?.t;
    return <div className="rd-opening rd-example">
      {routes}
      <div aria-live="polite">
        <h1 data-length={width(row.title)>80?'body':'medium'}>{prose(row.title)}</h1>
        {distinct(row.detail,row.title) && <p>{prose(row.detail)}</p>}
        {row.actions.map((move,k)=><div className="rd-task" key={k}>
          <p><strong>{prose(actionLine(move,lang))}</strong>{move.why && <> {prose(move.why)}</>}</p>
        </div>)}
      </div>
      {rows.length>1 && <div className="rd-alternates" role="group" aria-label={t('moreChoices')}>
        {rows.map((ex,n)=>{
          const time=guide.stops[ex.index]?.t;
          return <button type="button" key={n} data-local-play="" aria-pressed={selection.n===n}
            aria-label={(n+1)+' · '+ex.title} onClick={()=>show(part,n)}>
            {time==null ? n+1 : fmt(time)}
          </button>;
        })}
      </div>}
      {at==null && row.evidence?.map((e,i)=><button key={i} type="button" className="rd-proof" aria-haspopup="dialog"
        onClick={()=>guide.inspect(e)}>{t('replayLog')} {e.clock ?? i+1}<ArrowUpRight size={15}/></button>)}
    </div>;
  }
  return <div className="rd-opening">
    {routes ?? <div className="rd-theme">{t(local ? 'takeaway' : 'read')}</div>}
    <h1 data-length={width(lead) > 130 ? 'body' : width(lead) > 52 ? 'medium' : 'short'}>{prose(lead)}</h1>
    {support && distinct(support, lead) && <p className="rd-support">{prose(support)}</p>}
    {review.team_lead_basis && /领先|落后|эконом|отставан|преимущест|(?:gold|lead|behind|ahead|oro|ventaja|desventaja)\b/i.test(lead+' '+(support ?? '')) &&
      <small className="rd-basis">{t(review.team_lead_basis==='earned'?'income':'worth')}</small>}
    {reading && <p className="rd-proof-line">
      <button type="button" className="ag-clock-jump" onClick={()=>jump?.(reading.at,index)}>{fmt(reading.at)}</button>
      {t('distanceAtCast').replace('{hero}',reading.hero).replace('{n}',reading.actual.toLocaleString(lang))}
    </p>}
    {proof && !direction && !reading && !support && width(pause.detail) <= 190 &&
      <p className="rd-proof-line">{jump && <button type="button" onClick={()=>jump(pause.t)}>{fmt(pause.t)}</button>}{prose(pause.detail)}</p>}
    {direction ?? <dl>
      {keep && distinct(keep, lead) && distinct(keep, support) && <div><dt>{t('keep')}</dt><dd>{prose(keep)}</dd></div>}
      {change && distinct(change, lead) && distinct(change, support) && <div className="rd-change"><dt>{t('change')}</dt><dd>{prose(change)}</dd></div>}
    </dl>}
  </div>;
}

type Note = { title: string; detail: string; evidence: EvidenceItem[]; actions?: FindingAction[]; kind: 'beat' | 'keep' | 'change' | 'tempo' };

/** Reading the match must not depend on pressing play. Group the author's
 * observations by the underlying pause, keeping untimed judgments readable. */
export function matchNotes(review: DeepReview, stops: Stop[]) {
  const groups = new Map<number, Note[]>();
  const add = (note: Note) => {
    const i = stops.findIndex(s => (s.anchors ?? s.evidence).some(e => note.evidence?.includes(e)));
    const rows = groups.get(i) ?? [];
    const same = rows.find(r => !distinct(r.title,note.title) && !distinct(r.detail,note.detail)
      && (!r.actions?.length || !note.actions?.length || JSON.stringify(r.actions) === JSON.stringify(note.actions)));
    if (same) {
      const seen = new Set(same.evidence.map(e => JSON.stringify([e.refs,e.clock,e.fact])));
      same.evidence = same.evidence.concat(note.evidence.filter(e => !seen.has(JSON.stringify([e.refs,e.clock,e.fact]))));
      if (!same.actions?.length) same.actions = note.actions;
      if (same.kind === 'beat') same.kind = note.kind;
      return;
    }
    rows.push(note);
    groups.set(i, rows);
  };
  for (const beat of review.story ?? []) add({ ...beat, kind:'beat' });
  for (const good of review.highlights ?? []) add({ ...good, kind:'keep' });
  for (const f of review.findings ?? []) add({ ...f, detail:f.claim, actions:f.actions, kind:'change' });
  // Macro decisions can coexist with individual plays. Preserve both the
  // intended objective and the actual trade even when a story was supplied.
  for (const row of review.game_plan?.tempo_check ?? []) {
    if (row?.should && row.actual) add({title:row.should,detail:row.actual,evidence:row.evidence ?? [],kind:'tempo'});
  }
  return [...groups].sort(([a],[b]) => (stops[a]?.t ?? Infinity) - (stops[b]?.t ?? Infinity));
}

export function MatchNotes({ review, lang, stops, choose, inspect, selected, jump }: ReadingProps & {
  stops: Stop[]; choose: (i: number) => void; inspect: (e: EvidenceItem) => void; selected: number | null;
}) {
  const t = label(lang);
  const notes = matchNotes(review, stops);
  const why = review.game_plan?.why;
  const prose = (text: string, chapter?: number) =>
    renderInlineProse(text, { lang, onJumpTime: jump && (at => jump(at,chapter)) });
  const explain = why && distinct(why,matchLead(review).sentence) && width(why)>=210 &&
    !notes.some(([,items])=>items.some(r=>!distinct(r.detail,why)));
  if (!notes.length && !explain) return null;
  return <section className="rd-notes" aria-label={t('moments')}>
    <h2>{t('turns')}</h2>
    {explain && <p className="rd-why">{prose(why)}</p>}
    {notes.map(([i,rows])=><div className="rd-beat" key={i} data-current={i === selected || undefined}>
      {stops[i] && <button type="button" className="rd-return" onClick={()=>choose(i)}
        aria-label={t('enterTime')+' · '+fmt(stops[i].t)+' '+rows[0].title}>
        <time>{fmt(stops[i].t)}</time><ArrowUpRight size={18}/>
      </button>}
      <div>{rows.map((note,n)=><article key={n}>
        <h3>{note.kind !== 'beat' && <span className={'rd-'+note.kind}>{t(note.kind)}</span>}{prose(note.title,i)}</h3>
        {distinct(note.detail,note.title) && <p>{note.kind==='tempo' && <strong>{t('actual')}　</strong>}{prose(note.detail,i)}</p>}
        {note.actions?.map((move,k)=><p key={k} className="rd-choice"><strong>{prose(actionLine(move,lang),i)}</strong>
          {move.why && <> {prose(move.why,i)}</>}</p>)}
        {!!note.evidence?.length && <div className="rd-notes-log">{note.evidence.map((e,k) =>
          <button type="button" key={k} onClick={()=>inspect(e)} aria-haspopup="dialog">
            {t('replayLog')} {e.clock || (note.evidence.length>1?k+1:'')}
          </button>)}</div>}
      </article>)}</div>
    </div>)}
  </section>;
}
