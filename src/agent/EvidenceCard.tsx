import React, { useEffect, useState } from 'react';
import { fetchEvidence, type EvidenceItem, type EvidenceQueryContext, type EvidenceRecord } from './api';
import { MomentReplay } from './MomentReplay';
import { trackEvent } from '../services/analytics';
import { splitClockSegments } from './reviewShareCard';
import {
  buildingLabel, MiniMap, pickLang, pretty, readerRecord, T,
  type EvidenceRenderCtx, type Lang, type Tri,
} from './evidence/shared';
import { renderCombatCard } from './evidence/CombatCards';
import { renderMacroCard } from './evidence/MacroCards';
import { renderEconomyCard } from './evidence/EconomyCards';
import { renderDraftCard } from './evidence/DraftCards';
import { renderReferenceCard, renderTotalsFallback } from './evidence/ReferenceCards';

export { buildingLabel, MiniMap };

/**
 * Evidence under a finding: the coach's sentence, and — one click away — the
 * replay record it cites, recomputed by the server from the trace. The reader
 * checks the claim against the record, not against the model.
 */

const CARD_RENDERERS = [
  renderCombatCard,
  renderDraftCard,
  renderEconomyCard,
  renderMacroCard,
  renderReferenceCard,
];

export function EvidenceRecordView({ data: source, lang, clockLink, viewer }: {
  data: EvidenceRecord; lang: Lang; viewer?: string; clockLink?: EvidenceRenderCtx['clockLink'];
}) {
  // Historic cards lack side metadata. A cast ref can still establish
  // identity, but never assume an unfamiliar caster was on our team.
  const actor = source.ref?.split(':')[1];
  let data = source;
  if (source.kind === 'cast' && viewer && actor === viewer) data = { ...source, subject_side:'me' };
  if (viewer && actor && actor !== viewer && source.subject_side === undefined &&
      (source.kind === 'sieges' || source.kind === 'fights' || source.kind === 'state' ||
        (source.kind === 'farm' && source.record?.building) ||
        (source.kind === 'decision' && source.record?.kind === 'fight_after_a_big_item'))) {
    data = { ...source, subject_side:null };
  }
  const t = (b: Tri) => pickLang(b, lang);
  const N = (key: string | null | undefined) => {
    if (!key) return '—';
    if (/^unit_undying_zombie(?:_torso)?$/.test(key)) return t(T.zombie);
    const copy = /^illusion:(\w+)$/.exec(key)?.[1];
    if (copy) return (data.names[copy] ?? pretty(copy)) + ' · ' + t(T.runeKind.illusion);
    return data.names[key] ?? data.names[key.replace(/^item_/, '')] ?? pretty(key);
  };
  // A hero not in a fight, or at a moment: what the replay shows them doing, and where (a dead hero has no place).
  const doingOf = (h: any) => [h.place ? N(h.place) : null, h.doing && T.doing[h.doing] ? t(T.doing[h.doing]) : null].filter(Boolean).join(' · ');
  const ctx: EvidenceRenderCtx = { data, r: readerRecord(data), lang, t, N, doingOf, clockLink };
  for (const render of CARD_RENDERERS) {
    const out = render(ctx);
    if (out) return out;
  }
  return renderTotalsFallback(ctx);
}
const Record = EvidenceRecordView;

/** Records that are a moment of the game (not a count over it, a build, or a ten-minute stretch): those can be replayed on the map. */
const MOMENT_REF = /^(death|resurrection|cast|immune|fight|fights|state|timeline):/;
/** The game second an evidence line's clock names, when its record is a moment; else null. */
export function momentOf(item: EvidenceItem): number | null {
  const m = /^(-)?(\d{1,3}):([0-5]\d)$/.exec(item.clock ?? '');
  if (!m || !MOMENT_REF.test(item.refs[0] ?? '')) return null;
  return (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/**
 * Drop a redundant leading clock from `fact` when the row already renders `item.clock` in its own
 * timeline rail (e.g. "[27:27] 27:27 吼进她的黑皇杖…" → "[27:27] 吼进她的黑皇杖…"), while keeping
 * time ranges intact ("30:26 到 30:48 …" / "30:26–30:48 …").
 */
export function stripLeadingClock(fact: string, clock?: string | null): string {
  if (!fact || !clock) return fact;
  const escaped = clock.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return fact;
  const m = new RegExp(`^\\s*${escaped}(?:\\s*[,，:：]\\s*|\\s+|(?=[\\u2e80-\\u9fff]))`).exec(fact);
  if (!m) return fact;
  const rest = fact.slice(m[0].length);
  if (!rest.trim()) return fact;
  if (/^(?:到|至|to|a|hasta|[-–—~])\s*-?\d{1,3}:[0-5]\d\b/i.test(rest)) return fact;
  return rest;
}

export const EvidenceCard: React.FC<{
  matchId: string;
  hero: string;
  lang: Lang;
  item: EvidenceItem;
  onAsk: (label: string, refs: string[]) => void;
  onJumpTime?: (sec: number) => void;
  disableMomentReplay?: boolean;
  /** Optional controlled full-width stage (used in finding decks so wide data tables never squeeze into the side rail). */
  stagedMode?: 'data' | 'replay' | null;
  onToggleStage?: (mode: 'data' | 'replay', item: EvidenceItem, moment: number | null) => void;
  /** Optional review context so baseline refs resolve against the exact stored review's baseline_snapshot. */
  evidenceContext?: EvidenceQueryContext;
}> = ({ matchId, hero, lang, item, onAsk, onJumpTime, disableMomentReplay = false, stagedMode = null, onToggleStage, evidenceContext }) => {
  const [open, setOpen] = useState(false);
  const [replay, setReplay] = useState(false);
  const controlled = typeof onToggleStage === 'function';
  const isDataOpen = controlled ? stagedMode === 'data' : open;
  const isReplayOpen = controlled ? stagedMode === 'replay' : replay;
  const moment = disableMomentReplay ? null : momentOf(item);
  const refsKey = item.refs.join('\u0000');
  const [records, setRecords] = useState<(EvidenceRecord | null)[] | null>(null);
  const ctxKey = evidenceContext
    ? `${evidenceContext.model ?? ''}|${evidenceContext.version ?? ''}|${evidenceContext.snapshot ?? ''}|${evidenceContext.localSnapshot ? '1' : '0'}`
    : '';
  useEffect(() => {
    setRecords(null);
  }, [matchId, hero, lang, refsKey, ctxKey]);
  useEffect(() => {
    if (controlled || !open || records) return;
    let alive = true;
    Promise.all(item.refs.map((ref) => (
      evidenceContext
        ? fetchEvidence(matchId, hero, lang, ref, evidenceContext)
        : fetchEvidence(matchId, hero, lang, ref)
    ).catch(() => null))).then((rs) => { if (alive) setRecords(rs); });
    return () => { alive = false; };
  }, [controlled, open, records, item.refs, refsKey, matchId, hero, lang, ctxKey]);
  const toggleOpen = () => {
    if (controlled) {
      onToggleStage('data', item, moment);
      return;
    }
    setOpen((prev) => {
      const next = !prev;
      if (next && records?.some((rec) => rec === null)) setRecords(null);
      return next;
    });
  };
  const toggleReplay = () => {
    if (!isReplayOpen) trackEvent('moment_played', { matchId, lang, hero });
    if (controlled) {
      onToggleStage('replay', item, moment);
      return;
    }
    setReplay((v) => !v);
  };
  const t = (b: Tri) => pickLang(b, lang);
  const jumpTitle = (ck: string) => t(T.jumpClockTitle).replace('{clock}', ck);
  const replayClockTitle = (ck: string) => t(T.replayClockTitle).replace('{clock}', ck);
  const clockSegs = onJumpTime && item.clock ? splitClockSegments(item.clock) : null;
  const clockSec = clockSegs && clockSegs.length === 1 && clockSegs[0].kind === 'clock' ? clockSegs[0].sec : null;
  const clockOpensInlineReplay = controlled && moment != null;
  const renderFact = (text: string): React.ReactNode => {
    if (!onJumpTime || !text) return text;
    const parts = splitClockSegments(text);
    if (parts.length <= 1 && parts[0]?.kind !== 'clock') return text;
    return parts.map((seg, idx) => (
      seg.kind === 'clock' ? (
        <button
          key={idx}
          type="button"
          className="ag-clock-jump"
          title={jumpTitle(seg.text)}
          aria-label={jumpTitle(seg.text)}
          onClick={() => onJumpTime(seg.sec)}
        >
          {seg.text}
        </button>
      ) : (
        <React.Fragment key={idx}>{seg.text}</React.Fragment>
      )
    ));
  };
  const displayFact = stripLeadingClock(item.fact, item.clock);
  return (
    <li
      className={`ag-ev pz-ev ${isDataOpen ? 'is-open' : ''}${isReplayOpen ? ' is-replay' : ''}`}
      data-rendered-slots={item.rendered_slots?.length || undefined}
    >
      <div className="pz-ev-main">
        {item.clock ? (
          clockOpensInlineReplay ? (
            <button
              type="button"
              className="pz-ev-clock ag-clock-jump"
              title={replayClockTitle(item.clock)}
              aria-label={replayClockTitle(item.clock)}
              aria-expanded={isReplayOpen}
              onClick={toggleReplay}
            >
              {item.clock}
            </button>
          ) : onJumpTime && clockSec != null ? (
            <button
              type="button"
              className="pz-ev-clock ag-clock-jump"
              title={jumpTitle(item.clock)}
              aria-label={jumpTitle(item.clock)}
              onClick={() => onJumpTime(clockSec)}
            >
              {item.clock}
            </button>
          ) : (
            <time className="pz-ev-clock">{item.clock}</time>
          )
        ) : (
          <span className="pz-ev-dot" aria-hidden="true" />
        )}
        <div className="pz-ev-body">
          <p className="ag-ev-fact pz-ev-fact">{renderFact(displayFact)}</p>
          <div className="pz-ev-tools">
            <button type="button" className={`pz-ev-act${isDataOpen ? ' is-on' : ''}`} aria-expanded={isDataOpen} onClick={toggleOpen}>
              {t(isDataOpen ? T.hide : T.dataShow)}
            </button>
            {moment != null && (
              <button
                type="button"
                className={`pz-ev-act${isReplayOpen ? ' is-on' : ''}`}
                aria-expanded={isReplayOpen}
                onClick={toggleReplay}
              >
                {t(isReplayOpen ? T.replayHide : T.replayShort)}
              </button>
            )}
            <button type="button" className="pz-ev-act" onClick={() => onAsk(item.clock ?? item.refs[0], item.refs)}>
              {t(T.askShort)}
            </button>
          </div>
        </div>
      </div>
      {!controlled && replay && moment != null && <div className="ag-ev-records pz-ev-records"><MomentReplay matchId={matchId} hero={hero} lang={lang} t={moment} /></div>}
      {!controlled && open && (
        <div className="ag-ev-records pz-ev-records">
          {!records && <p className="ag-none">{t(T.loading)}</p>}
          {records?.map((rec, i) => (rec ? <Record key={item.refs[i]} data={rec} lang={lang} viewer={hero} /> : <p key={item.refs[i]} className="ag-none">{t(T.failed)}</p>))}
        </div>
      )}
    </li>
  );
};
