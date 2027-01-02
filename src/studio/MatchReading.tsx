import React from 'react';
import type { DeepReview, EvidenceItem, FindingAction } from '../agent/api';
import { verdictLines } from '../agent/posterText';
import { splitClockSegments } from '../agent/reviewShareCard';
import { renderInlineProse } from '../coach/CoachProse';
import { ArrowUpRight, CirclePlay } from '../coach/Icons';
import { label } from './replayCopy';
import { fmt, mentionsReadback, parseClock, stopRef, type distanceReadback, type Lang, type Stop } from './playback';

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

// For a dense opening, the button and the line beside it can present the
// same verified pause. Keep all qualifications in the expanded reading.
// Never borrow a headline from a different play or split at punctuation.
export function reportCue(review: DeepReview, pause?: Stop|null) {
  const { sentence } = matchLead(review);
  const title = pause?.title?.trim();
  if (!title || width(sentence) <= 116 || width(title) > 96 ||
      !distinct(title, sentence) || !Number.isFinite(pause?.t) ||
      !(pause?.anchors ?? pause?.evidence)?.some(e => e.refs?.length && e.fact?.trim())) return sentence;
  return title;
}

function actionLine(action: FindingAction, lang: Lang) {
  return [action.when, action.do].filter(Boolean).join(lang === 'zh' ? '，' : ' — ');
}

type ReadingProps = { review: DeepReview; lang: Lang; jump?: (time: number, chapter?: number, source?: EvidenceItem, ref?: string) => void; pause?: Stop;
  direction?: React.ReactNode; ink?: boolean; summaryLine?:string;
  measurements?: ReturnType<typeof distanceReadback>[] };

export function MatchReading({ review, lang, jump, pause, direction, ink, summaryLine, measurements=[] }: ReadingProps) {
  const t = label(lang);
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
  const extraPath = ink && path && path !== support && distinct(path, lead) && !path.startsWith(lead) && disputed(path)<0;
  const showWhy = ink && why && why !== support && distinct(why,lead) && !why.startsWith(lead) && disputed(why)<0;
  const plan = ink && path && (support === path || extraPath) ? path : undefined;
  const prose = (text: string) => renderInlineProse(text, { lang, onJumpTime: jump });
  const explanation = support && support !== plan && distinct(support,lead) ? support : showWhy ? why : null;
  // Keep long coach commentary intact, including its links. On a small
  // screen the next action and measured clocks should be in reach first.
  const fold = ink && plan && explanation && move?.do;
  // The selected chapter can share its second with another cast. Pass its
  // own evidence through the same reader as the replay controls.
  const source = pause?.anchors?.[0] ?? pause?.evidence?.[0];
  const watch = ink && pause && source?.refs?.length && source.fact?.trim() && Number.isFinite(pause.t) &&
    jump ? <div className="rd-leadin">
      <button type="button" className="ink-watch" data-local-play=""
        title={pause.title} onClick={() => jump(pause.t,undefined,source,stopRef(pause) ?? source.refs[0])}>
        <strong><CirclePlay size={21}/>{t('watch')}<time>{fmt(pause.t,pause.t%1!==0)}</time></strong>
        {distinct(pause.title,lead) && <span>{pause.title}</span>}
      </button>
    </div> : null;
  const summary = {en:'Coach’s reasoning',zh:'教练怎么判断的',ru:'Обоснование тренера',es:'Razonamiento del entrenador'};
  return <div className={summaryLine ? 'tb-copy' : 'rd-opening'}>
    {summaryLine ? (summaryLine!==lead && <p>{prose(lead)}</p>) : <>
      <div className="rd-theme">{t(ink || local ? 'takeaway' : 'read')}</div>
      <h1 data-length={width(lead) > 130 ? 'body' : width(lead) > 52 ? 'medium' : 'short'}>{prose(lead)}</h1></>}
    {explanation && !fold && <p className="rd-support">{prose(explanation)}</p>}
    {plan && <p className="rd-support ink-win"><b>{t('read')}</b> {prose(plan)}</p>}
    {watch}
    {review.team_lead_basis && /领先|落后|эконом|отставан|преимущест|(?:gold|lead|behind|ahead|oro|ventaja|desventaja)\b/i.test(lead+' '+(support ?? '')) &&
      <small className="rd-basis">{t(review.team_lead_basis==='earned'?'income':'worth')}</small>}
    {explanation && fold && <details className="ink-commentary">
      <summary>{summary[lang]}</summary><p className="rd-support">{prose(explanation)}</p>
    </details>}
    {reading && <p className="rd-proof-line">
      <button type="button" className="ag-clock-jump" onClick={()=>jump?.(reading.at,index)}>{fmt(reading.at)}</button>
      {t('distanceAtCast').replace('{hero}',reading.hero).replace('{n}',reading.actual.toLocaleString(lang))}
    </p>}
    {proof && !watch && !direction && !reading && !support && width(pause.detail) <= 190 &&
      <p className="rd-proof-line">{jump && <button type="button" onClick={()=>jump(pause.t)}>{fmt(pause.t)}</button>}{prose(pause.detail)}</p>}
    {!watch && (direction ?? <dl>
      {keep && distinct(keep, lead) && distinct(keep, support) && <div><dt>{t('keep')}</dt><dd>{prose(keep)}</dd></div>}
      {change && distinct(change, lead) && distinct(change, support) && <div className="rd-change"><dt>{t('change')}</dt><dd>{prose(change)}</dd></div>}
    </dl>)}
  </div>;
}

type Note = { title: string; detail: string; evidence: EvidenceItem[]; action?: FindingAction; kind: 'beat' | 'keep' | 'change' };

/** Reading the match must not depend on pressing play. Group the author's
 * observations by the underlying pause, keeping untimed judgments readable. */
export function matchNotes(review: DeepReview, stops: Stop[]) {
  const groups = new Map<number, Note[]>();
  const add = (note: Note) => {
    const i = stops.findIndex(s => (s.anchors ?? s.evidence).some(e => note.evidence?.includes(e)));
    const rows = groups.get(i) ?? [];
    const same = rows.find(r => !distinct(r.title,note.title) && !distinct(r.detail,note.detail)
      && (!r.action || !note.action || JSON.stringify(r.action) === JSON.stringify(note.action)));
    if (same) {
      const seen = new Set(same.evidence.map(e => JSON.stringify([e.refs,e.clock,e.fact])));
      same.evidence = same.evidence.concat(note.evidence.filter(e => !seen.has(JSON.stringify([e.refs,e.clock,e.fact]))));
      same.action ??= note.action;
      if (same.kind === 'beat') same.kind = note.kind;
      return;
    }
    rows.push(note);
    groups.set(i, rows);
  };
  for (const beat of review.story ?? []) add({ ...beat, kind:'beat' });
  for (const good of review.highlights ?? []) add({ ...good, kind:'keep' });
  for (const f of review.findings ?? []) add({ ...f, detail:f.claim, action:f.actions?.[0], kind:'change' });
  if (!groups.size) for (const row of review.game_plan?.tempo_check ?? []) {
    add({ title:row.should, detail:row.actual, evidence:row.evidence, kind:'beat' });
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
  const explain = !review.story?.length && why && distinct(why,review.verdict) && width(why) >= 210;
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
        {distinct(note.detail, note.title) && <p>{prose(note.detail,i)}</p>}
        {note.action && <p className="rd-choice"><strong>{prose(actionLine(note.action,lang),i)}</strong>
          {note.action.why && <> {prose(note.action.why,i)}</>}</p>}
        {!!note.evidence?.length && <div className="rd-notes-log">{note.evidence.map((e,k) =>
          <button type="button" key={k} onClick={()=>inspect(e)} aria-haspopup="dialog">
            {t('replayLog')} {e.clock || (note.evidence.length>1?k+1:'')}
          </button>)}</div>}
      </article>)}</div>
    </div>)}
  </section>;
}
