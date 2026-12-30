import React, { useEffect, useId, useRef, useState } from 'react';
import { fetchEvidence, type EvidenceItem, type EvidenceQueryContext, type EvidenceRecord } from '../agent/api';
import { EvidenceRecordView, stripLeadingClock } from '../agent/EvidenceCard';
import { DeathResources } from '../agent/evidence/DeathResources';
import { pickLang, T } from '../agent/evidence/shared';
import { X } from '../coach/Icons';
import { evidenceTime, fmt, matchesEvent, parseClock, type Lang, type Playback, type ReplayEvent } from './playback';
import { label } from './replayCopy';

type Props = {
  board: Playback; lang: Lang; item: EvidenceItem; context?: EvidenceQueryContext;
  onClose: () => void; cue: (t: number, ref?: string) => void;
};

// Only a deliberately selected death can request this record. Watching
// the clock tick, scrubbing and switching to another hero do not prefetch.
export function PinnedDeath({board,lang,event}:Pick<Props,'board'|'lang'> & {event:ReplayEvent}) {
  const {match_id,me}=board;
  const {cite,t,row,target}=event;
  const mine=event.kind==='death' && target!=null && board.heroes[target]?.hero===me &&
    board.heroes[target].side==='me' && cite?.startsWith('death:'+me+':');
  const [data,setData]=useState<EvidenceRecord|null>(null);
  useEffect(()=>{
    if (!mine || !cite) return;
    let active=true;
    // Death records belong to the replay, independent of the model or
    // cache version that may arrive while this frame is open.
    fetchEvidence(match_id,me,lang,cite).then(result=>{
      if (active && result.ref===cite && result.kind==='death' && result.record?.ref===cite &&
          result.record.t===t && (row==null || result.record.row===row) &&
          (result.subject_side==null || result.subject_side==='me')) setData(result);
    }).catch(()=>{}); // The replay remains usable when that record is unavailable.
    return ()=>{active=false;};
  },[mine,match_id,me,lang,cite,t,row]);
  return mine && data && data.ref===cite ? <DeathResources data={data} lang={lang}/> : null;
}

/** On demand only. A cited sentence can combine records: a missing one
 * must not hide the others. Never use the sentence itself as a record. */
export function ReplayRecord({ board, lang, item, context, onClose, cue }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const t = label(lang);
  const [records, setRecords] = useState<Record<string, EvidenceRecord | null>>({});
  const [attempt, setAttempt] = useState(0);
  const { model, version, snapshot, localSnapshot } = context ?? {};
  const { match_id, me } = board;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let active = true;
    setRecords({});
    for (const ref of new Set(item.refs)) {
      fetchEvidence(match_id, me, lang, ref, { model, version, snapshot, localSnapshot })
        .catch(() => null).then(row => {
          if (active) setRecords(all => ({ ...all, [ref]: row }));
        });
    }
    return () => { active = false; };
  }, [match_id, me, lang, item.refs, model, version, snapshot, localSnapshot, attempt]);
  const close = () => dialog.current?.close();
  const when = evidenceTime(item, board);
  const clockLink = (clock: string, ref?: string, record?: { t?: number; row?: number; sample?: true }) => {
    const time = parseClock(clock);
    if (time == null || time < board.from || time > board.to) return clock;
    // Within a fight the parent citation identifies the first death, not
    // every BKB or kill in the same second. An action carries its own row.
    const hasTime = Number.isFinite(record?.t);
    const action = hasTime && (ref?.startsWith('timeline:') || ref?.startsWith('fights:'));
    const row = hasTime && Number.isSafeInteger(record?.row) && !ref?.startsWith('building:');
    const candidates = record?.sample ? [] : board.events.filter(e => (e.t === time || Math.floor(e.t) === time)
      && (!hasTime || e.t === record?.t)
      && (row && Number.isSafeInteger(e.row) ? e.row === record?.row : !action && matchesEvent(e,ref)));
    const source = candidates.length === 1 ? candidates[0] : null;
    return <button type="button" className="rd-jump" title={pickLang(T.jumpClockTitle, lang).replace('{clock}', clock)}
      onClick={() => { close(); cue(source?.t ?? time, source?.ref); }}>{source ? fmt(source.t, source.t % 1 !== 0) : clock}</button>;
  };
  return <dialog ref={dialog} className="rd-record" aria-labelledby={id}
    onClose={e => { if (!e.currentTarget.open) onClose(); }}
    onKeyDown={e => e.stopPropagation()}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div>
      <header>
        <strong id={id}>{t('replayLog')}</strong>
        {when != null && clockLink(fmt(when, when % 1 !== 0), item.refs[0],
          item.refs[0]?.startsWith('sieges:') ? { sample:true } : records[item.refs[0]]?.record)}
        <button type="button" aria-label={t('close')} onClick={close}><X size={18}/></button>
      </header>
      <section>
        <p>{when != null ? stripLeadingClock(item.fact, item.clock) : item.fact}</p>
        {Object.keys(records).length < new Set(item.refs).size && <p role="status">{pickLang(T.loading, lang)}</p>}
        {[...new Set(item.refs)].map(ref => records[ref] &&
          <EvidenceRecordView key={ref} data={records[ref]!} lang={lang} viewer={me} clockLink={(clock,row) => clockLink(clock,ref,row)} />)}
        {Object.values(records).includes(null) && <p role="status">
          {pickLang(T.failed, lang)} <button type="button" className="rd-jump" onClick={() => setAttempt(n => n + 1)}>{t('retry')}</button>
        </p>}
      </section>
    </div>
  </dialog>;
}
