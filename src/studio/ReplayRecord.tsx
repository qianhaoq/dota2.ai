import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { fetchEvidence, type EvidenceItem, type EvidenceQueryContext, type EvidenceRecord } from '../agent/api';
import { EvidenceRecordView, stripLeadingClock } from '../agent/EvidenceCard';
import { DeathResources } from '../agent/evidence/DeathResources';
import { pickLang, T } from '../agent/evidence/shared';
import { X } from '../coach/Icons';
import { evidenceTime, fmt, matchesEvent, parseClock, type Lang, type Playback, type ReplayEvent } from './playback';
import { label } from './replayCopy';
import { LimitedRead, useEvidenceRetry } from './PlaybackRetry';

type Props = {
  board: Playback; lang: Lang; item: EvidenceItem; context?: EvidenceQueryContext;
  onClose: () => void; cue: (t: number, ref?: string) => void;
  openDeath?: (t: number, ref: string) => void;
};

// Only a deliberately selected death can request this record. Watching
// the clock tick, scrubbing and switching to another hero do not prefetch.
export function PinnedDeath({board,lang,event,cite,desk}:Pick<Props,'board'|'lang'> & {
  event:ReplayEvent; cite:string; desk:React.RefObject<HTMLElement|null>;
}) {
  const {match_id,me}=board;
  const {t,row,target}=event;
  const mine=event.kind==='death' && target!=null && board.heroes[target]?.hero===me &&
    board.heroes[target].side==='me' && cite.startsWith('death:'+me+':') && matchesEvent(event,cite);
  const [data,setData]=useState<EvidenceRecord|null>(null);
  const {attempt,until,failed,retry}=useEvidenceRetry();
  const visible=useRef<{bar:HTMLElement;top:number;scroll:number}|null>(null);
  useLayoutEffect(()=>{
    // An excerpt can already be playing below the fold when the record
    // arrives. Keep its controls in view without following a user scroll.
    const prev=visible.current;
    visible.current=null;
    if (!prev || !prev.bar.isConnected || window.scrollY!==prev.scroll) return;
    const box=prev.bar.getBoundingClientRect();
    if (box.bottom>window.innerHeight && box.top>prev.top) {
      window.scrollBy({top:box.top-prev.top,behavior:'instant'});
    }
  },[data]);
  useEffect(()=>{
    if (!mine || !cite) return;
    let active=true;
    // Death records belong to the replay, independent of the model or
    // cache version that may arrive while this frame is open.
    fetchEvidence(match_id,me,lang,cite).then(result=>{
      if (active && result.ref===cite && result.kind==='death' && result.record?.ref===cite &&
          result.record.t===t && (row==null || result.record.row===row) &&
          (result.subject_side==null || result.subject_side==='me')) {
        const bar=desk.current?.querySelector<HTMLElement>('.rd-transport[data-window="true"]');
        if (bar && desk.current && desk.current.clientWidth<=715) {
          const box=bar.getBoundingClientRect();
          if (box.top>=0 && box.bottom<=window.innerHeight) visible.current={bar,top:box.top,scroll:window.scrollY};
        }
        setData(result);
      }
    }).catch(error=>{if(active)failed(error);});
    return ()=>{active=false;};
  },[mine,match_id,me,lang,cite,t,row,desk,attempt,failed]);
  if(mine && until!==undefined)return <LimitedRead lang={lang} until={until} retry={retry}/>;
  return mine && data && data.ref===cite ? <DeathResources data={data} lang={lang}/> : null;
}

/** On demand only. A cited sentence can combine records: a missing one
 * must not hide the others. Never use the sentence itself as a record. */
export function ReplayRecord({ board, lang, item, context, onClose, cue, openDeath }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const t = label(lang);
  const [records, setRecords] = useState<Record<string, EvidenceRecord | null>>({});
  const {attempt,until,failed,retry,setUntil}=useEvidenceRetry();
  const { model, version, snapshot, localSnapshot } = context ?? {};
  const { match_id, me } = board;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let active = true;
    setUntil(undefined);
    setRecords({});
    for (const ref of new Set(item.refs)) {
      fetchEvidence(match_id, me, lang, ref, { model, version, snapshot, localSnapshot })
        .catch(error => { if (active) failed(error); return null; }).then(row => {
          if (active) setRecords(all => ({ ...all, [ref]: row }));
        });
    }
    return () => { active = false; };
  }, [match_id, me, lang, item.refs, model, version, snapshot, localSnapshot, attempt, failed, setUntil]);
  const pending = Object.keys(records).length < new Set(item.refs).size;
  const close = () => dialog.current?.close();
  const when = evidenceTime(item, board);
  const clockLink = (clock: string, ref?: string, record?: { t?: number; row?: number; sample?: true; deathRef?: string }) => {
    const time = parseClock(clock);
    if (time == null || time < board.from || time > board.to) return clock;
    // Within a fight the parent citation identifies the first death, not
    // every BKB or kill in the same second. An action carries its own row.
    const hasTime = Number.isFinite(record?.t);
    const action = hasTime && (ref?.startsWith('timeline:') || ref?.startsWith('fights:'));
    const row = hasTime && Number.isSafeInteger(record?.row) && !ref?.startsWith('building:');
    if (ref?.startsWith('audit:') && record && 'deathRef' in record) {
      const hero = ref.split(':')[1];
      const death = record.deathRef;
      if (!hasTime || !death?.startsWith('death:'+hero+':')) return clock;
      const matches = board.events.filter(e => e.kind === 'death' && e.t === record.t &&
        Math.floor(e.t) === time && matchesEvent(e,death) && (record.row == null || record.row === e.row) &&
        e.target != null && board.heroes[e.target]?.hero === hero);
      if (matches.length !== 1) return clock;
      const [event] = matches;
      return <button type="button" className="rd-jump" title={pickLang(T.jumpClockTitle,lang).replace('{clock}',clock)}
        onClick={()=>{ close(); (openDeath ?? cue)(event.t,event.ref); }}>{fmt(event.t,true)}</button>;
    }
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
        {pending && <p role="status">{pickLang(T.loading, lang)}</p>}
        {[...new Set(item.refs)].map(ref => records[ref] &&
          <EvidenceRecordView key={ref} data={records[ref]!} lang={lang} viewer={me} clockLink={(clock,row) => clockLink(clock,ref,row)} />)}
        {until!==undefined ? <LimitedRead lang={lang} until={until} retry={retry} pending={pending}/> :
         Object.values(records).includes(null) && <p role="status">
          {pickLang(T.failed, lang)} <button type="button" className="rd-jump" onClick={retry}>{t('retry')}</button>
        </p>}
      </section>
    </div>
  </dialog>;
}
