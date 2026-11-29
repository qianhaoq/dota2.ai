/**
 * The records a draft review cites that the model read only as brief rows (#537): tool answers are progressive — a
 * death, fight, push or stretch comes as one row, its full record on request — and the model rarely asks (production,
 * 2026-11-29: ref_opens 0 in 20 reviews). After the draft, the full records of what it cites are handed back with the
 * repair round, to check what it wrote against them. Which records is the draft's own choice; nothing here picks a
 * moment.
 */

/** A record ref that opens one record (a death, fight, push, stretch, window, phase, cast…), not a summary. */
const CHILD_REF = /^[a-z_]+:[a-z0-9_]+:(?:[a-z0-9_]+:)?w?\d+$/;
/** A brief row this much shorter than its full record was read as a row. */
const FULL_SHARE = 0.8;
/** At most this many records, and this many characters in all, go back with one repair round. */
export const CITED_RECORDS_MAX = 4;
export const CITED_RECORDS_MAX_CHARS = 32_000;

/** Every ref the review cites, in the order it cites them (findings first, as the review is ordered). */
export function citedRefs(review) {
  const out = [];
  const seen = new Set();
  const add = (r) => { if (typeof r === 'string' && !seen.has(r)) { seen.add(r); out.push(r); } };
  const walk = (v, key) => {
    if (Array.isArray(v)) { for (const x of v) (key === 'refs' || key === 'evidence') && typeof x === 'string' ? add(x) : walk(x, key); return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  if (review && typeof review === 'object') for (const k of ['findings', 'highlights', 'chapters', 'game_plan']) walk(review[k], k);
  return out;
}

/** The longest object with this ref in the tool answers the model read (its brief row, or the record in full). */
function longestSeen(results, ref) {
  let best = 0;
  const walk = (v, depth) => {
    if (depth > 8 || !v || typeof v !== 'object') return;
    if (!Array.isArray(v) && v.ref === ref) best = Math.max(best, JSON.stringify(v).length);
    for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, depth + 1);
  };
  for (const r of results) walk(r, 0);
  return best;
}

/**
 * The cited records the model saw only as rows (or not at all), opened in full by `openRecord(ref)` — a tool call
 * that returns the record or `{ error }`. In citation order, within CITED_RECORDS_MAX and CITED_RECORDS_MAX_CHARS;
 * a record that cannot be opened is left out.
 * @param {any} review
 * @param {{ result: any }[]} transcript
 * @param {(ref: string) => Promise<any> | any} openRecord
 */
export async function citedRecordsToOpen(review, transcript, openRecord) {
  const results = (transcript ?? []).map((t) => t?.result).filter(Boolean);
  const out = [];
  let chars = 0;
  for (const ref of citedRefs(review).filter((r) => CHILD_REF.test(r))) {
    if (out.length >= CITED_RECORDS_MAX) break;
    let record;
    try { record = await openRecord(ref); } catch { record = null; }
    if (!record || typeof record !== 'object' || record.error) continue;
    const size = JSON.stringify(record).length;
    if (longestSeen(results, ref) >= size * FULL_SHARE) continue;
    if (chars + size > CITED_RECORDS_MAX_CHARS) continue;
    chars += size;
    out.push({ ref, record });
  }
  return out;
}
