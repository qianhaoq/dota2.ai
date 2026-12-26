/**
 * The row records of a review's evidence lines (#625).
 *
 * A line that cites a summary and names its rows by their clock — "ready and not cast at 11:03, 36:05 and 41:57"
 * under the ability's audit — is checked against those rows' records as well as the ones it cites (verify.js,
 * `rowRefsNamedBy`). A summary's card shows its totals and no lists, so here each such line is given the records
 * the check cited for it, in `row_refs`: the page opens them under the line, beside the records the model cited.
 *
 * Pure, and it decides nothing: it asks the check's own function which records a line names.
 */
import { MAX_REFS } from './schema.js';
import { rowRefsNamedBy, statedFacts } from './verify.js';

const isLine = (e) => Boolean(e) && typeof e === 'object' && !Array.isArray(e) && typeof e.fact === 'string' && Array.isArray(e.refs);

/**
 * The review with `row_refs` on each evidence line that names a cited summary's rows; a line that names none is
 * returned without the field, whatever it carried.
 * @param {any} review a verified review
 * @param {Map<string, any>} refs the check's records (`verifyReview(...).refs`)
 */
export function attachRowRefs(review, refs) {
  if (!(refs instanceof Map)) return review;
  const line = (e) => {
    if (!isLine(e)) return e;
    const cited = e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS);
    const rows = rowRefsNamedBy(statedFacts(e.fact).times, cited, refs);
    const { row_refs: _stale, ...rest } = e;
    return rows.length ? { ...rest, row_refs: rows } : rest;
  };
  const visit = (v) => {
    if (Array.isArray(v)) return v.map(visit);
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'evidence' && Array.isArray(x) ? x.map(line) : visit(x)]));
  };
  return visit(review);
}
