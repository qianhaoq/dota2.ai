import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useCoachPreferences } from '../coach/coachStore';
import { exactEventRef, matchesEvent, type Playback } from '../studio/playback';
import { CirclePlay, X } from '../coach/Icons';
import type { DeepReview, EvidenceItem, EvidenceQueryContext } from './api';
import { EvidenceCard, momentOf, stripLeadingClock } from './EvidenceCard';
import { MomentReplay } from './MomentReplay';

const T = {
  save: { en:'Save {clock} to home', zh:'收藏 {clock} 到首页', ru:'Сохранить {clock} на главной', es:'Guardar {clock} en inicio' },
  saved: { en:'Remove saved {clock}', zh:'取消收藏 {clock}', ru:'Удалить {clock} с главной', es:'Quitar {clock} de inicio' },
  moments: { en: 'Watch', zh: '回看', ru: 'Смотреть', es: 'Repetir' },
  replay: { en: 'Watch {clock}', zh: '回看 {clock}', ru: 'Смотреть {clock}', es: 'Ver {clock}' },
  close: { en: 'Close replay', zh: '收起回放', ru: 'Закрыть повтор', es: 'Cerrar repetición' },
};

/** An index into the verified review. A time in prose alone is not a playable record.
 * Keep all distinct evidence for the same second, in the order in which it was cited. */
export function indexReviewMoments(review: DeepReview) {
  const groups = new Map<number, EvidenceItem[]>();
  if (review.source_mode === 'opendota_parsed_only') return [];
  const sources = [
    ...(review.findings ?? []), ...(review.highlights ?? []), ...(review.story ?? []),
    review.game_plan, ...(review.game_plan?.tempo_check ?? []),
  ];
  for (const source of sources) {
    for (const item of source?.evidence ?? []) {
      if (!item?.refs?.length || !item.fact?.trim()) continue;
      const second = momentOf(item);
      if (second == null) continue;
      const group = groups.get(second) ?? [];
      if (group.some(other => other.fact === item.fact
        && other.refs.length === item.refs.length && other.refs.every((ref, i) => ref === item.refs[i]))) continue;
      group.push(item);
      groups.set(second, group);
    }
  }
  return [...groups.entries()].sort(([a], [b]) => a - b);
}

// The verifier prints whole seconds. A bookmark can name a more precise
// action only when this second has one cited row and it backs the saved text.
function bookmarkFrame(second: number, items: EvidenceItem[], board?: Playback | null) {
  if (!board || second < board.from || second > board.to) return { second };
  const rows = board.events.filter(row => Math.floor(row.t) === second &&
    items.some(item => matchesEvent(row, item.refs[0])));
  const [row] = rows;
  if (rows.length !== 1 || row.t > board.to || !matchesEvent(row, items[0].refs[0])) return { second };
  const eventRef = exactEventRef(board, row.t, row.ref);
  return eventRef ? { second: row.t, eventRef } : { second };
}

/** The selected time, the playable clip and the question context share one source. */
export function ReviewMoments({ review, matchId, hero, lang, playback, evidenceContext, onJumpTime, onAsk,
  onWatch, walkthroughOpen, children }: React.PropsWithChildren<{
    review: DeepReview;
    matchId: string;
    hero: string;
    lang: DeepReview['lang'];
    playback?: Playback | null;
    evidenceContext?: EvidenceQueryContext;
    onJumpTime: (second: number) => void;
    onAsk: (label: string, refs: string[]) => void;
    onWatch?: () => void;
    walkthroughOpen?: boolean;
  }>) {
  const moments = useMemo(() => indexReviewMoments(review), [review]);
  const [selected, setSelected] = useState<number | null>(null);
  const panelId = useId();
  const bar = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const prefs = useCoachPreferences('pvp');
  const active = moments.find(([second]) => second === selected);
  const pinId = [matchId, hero, 't', selected].join(':');
  const pinned = prefs.drills.some(pin => pin.id === pinId);
  const toggle = () => {
    if (!active || active[0] < 0) return;
    if (pinned) { prefs.unpinDrill(pinId); return; }
    const [second, items] = active, [item] = items;
    const board = playback?.match_id === matchId && playback.me === hero &&
      String(review.match_id) === matchId && review.hero === hero && review.lang === lang ? playback : null;
    prefs.pinDrill({ id: pinId, matchId, hero, ...bookmarkFrame(second, items, board), coachId: prefs.coachId,
      title: item.clock!, when: '', do: stripLeadingClock(item.fact, item.clock) || item.fact });
  };
  useEffect(() => { if (walkthroughOpen) setSelected(null); }, [walkthroughOpen]);
  useEffect(() => {
    if (selected == null) return;
    // Keep the clocks in reach above the expanded map, including on a phone.
    bar.current?.scrollIntoView?.({ block: 'start' });
  }, [selected]);
  if (!moments.length) return <>{children}</>;
  const close = () => {
    rail.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus({ preventScroll: true });
    setSelected(null);
  };
  return (
    <div className="ri-bar" ref={bar} onKeyDown={e => {
      if (active && e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); close(); }
    }}>
      <div className="ri-strip">
        <nav className="ri-times" ref={rail} aria-label={T.moments[lang]}>
          <span><CirclePlay size={17} />{T.moments[lang]}</span>
          <div className="ri-seconds">
            {moments.map(([second, [item]]) => (
              <button type="button" key={second} aria-expanded={selected === second} aria-controls={panelId}
                aria-label={T.replay[lang].replace('{clock}', item.clock!)}
                title={stripLeadingClock(item.fact, item.clock)}
                onClick={() => {
                  if (selected === second) { close(); return; }
                  onWatch?.();
                  setSelected(second);
                }}>
                <time>{item.clock}</time>
              </button>
            ))}
          </div>
        </nav>
        {active && active[0] >= 0 && <button type="button" className="ri-save" onClick={toggle}
          aria-pressed={pinned}>{(pinned ? T.saved : T.save)[lang].replace('{clock}',active[1][0].clock!)}</button>}
        {children}
      </div>
      <div id={panelId} hidden={!active} className="ri-stage">
        {active && (
          <React.Fragment key={active[0]}>
            <div className="ri-notes">
              <ul className="ag-evidence pz-ev-list">
                {active[1].map((item, i) => (
                  <EvidenceCard key={i} item={item} matchId={matchId} lang={lang} hero={hero}
                    onAsk={onAsk} onJumpTime={onJumpTime} disableMomentReplay evidenceContext={evidenceContext} />
                ))}
              </ul>
              <button type="button" className="ri-close" onClick={close} aria-label={T.close[lang]}>
                <X size={18} />
              </button>
            </div>
            <MomentReplay matchId={matchId} hero={hero} lang={lang} t={active[0]} onAsk={onAsk} />
          </React.Fragment>
        )}
      </div>
    </div>
  );
}
