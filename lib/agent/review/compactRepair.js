/**
 * Experimental compact repair-round context builder (PR-B2, ADR-004).
 *
 * Feature-flagged (`compactRepair` option or `AGENT_COMPACT_REPAIR=1`, default `false`) so
 * production keeps the measured 93.6% prefix `cache_read` full-history repair path by default,
 * while A/B eval runs (`scripts/eval-run.mjs --compact-repair`) can compare compact vs full
 * repair input tokens, cache read ratio, latency, and repair pass rate under identical verification.
 */
import { unwrapConsolidatedSource } from './factEnvelope.js';
import { truncateToolResult } from '../loop.js';

/** Default character cap for extracted failed-card ref records in compact repair mode. */
export const COMPACT_REPAIR_MAX_REF_CHARS = 24_000;

/** Model-facing repair instruction for compact repair mode (pinned in `src/utils/agentPromptPin.test.ts`). */
export const COMPACT_REPAIR_INSTRUCTION = 'Fix every problem listed below and call submit_review once with the complete corrected review. Already-verified cards and prior tool results remain valid; call a tool only if you need a missing fact or ref, or rewrite the flagged sentence using the exact values in cited_ref_records.';

/**
 * Determine whether compact repair mode is enabled.
 * Explicit boolean wins; otherwise reads `AGENT_COMPACT_REPAIR` (`'1'` or `'true'`).
 */
export function shouldUseCompactRepair(opt, env = process.env) {
  if (typeof opt === 'boolean') return opt;
  const raw = typeof env?.AGENT_COMPACT_REPAIR === 'string' ? env.AGENT_COMPACT_REPAIR.trim().toLowerCase() : '';
  return raw === '1' || raw === 'true';
}

const collectEvRefs = (items, out) => {
  if (!Array.isArray(items)) return;
  for (const e of items) {
    if (!Array.isArray(e?.refs)) continue;
    for (const r of e.refs) {
      if (typeof r === 'string' && r.trim()) out.add(r.trim());
    }
  }
};

/**
 * Collect the exact refs relevant to the failed items in `problems` (plus any `suggested_refs` and
 * `records_at_this_clock` produced by `formatProblem`), in deterministic insertion order.
 *
 * @param {any} review
 * @param {any[]} problems
 * @param {any[]} [formattedProblems]
 * @returns {string[]}
 */
export function extractFailedCardRefs(review, problems, formattedProblems = []) {
  const refs = new Set();
  const findings = Array.isArray(review?.findings) ? review.findings : [];
  const highlights = Array.isArray(review?.highlights) ? review.highlights : [];
  const story = Array.isArray(review?.story) ? review.story : [];
  const plan = review?.game_plan && typeof review.game_plan === 'object' ? review.game_plan : null;

  for (const p of Array.isArray(problems) ? problems : []) {
    if (!p || p.soft) continue;
    if ((p.where === 'finding' || p.where === 'finding_evidence' || p.where === 'finding_action' || p.where === 'title' || p.where === 'finding_headline') && Number.isInteger(p.index)) {
      collectEvRefs(findings[p.index]?.evidence, refs);
    } else if ((p.where === 'highlight' || p.where === 'highlight_evidence' || p.where === 'highlight_headline') && Number.isInteger(p.index)) {
      collectEvRefs(highlights[p.index]?.evidence, refs);
    } else if ((p.where === 'story' || p.where === 'story_evidence') && Number.isInteger(p.index)) {
      collectEvRefs(story[p.index]?.evidence, refs);
    } else if (p.where === 'plan_tempo' || p.where === 'plan_tempo_evidence') {
      const tempoRows = Array.isArray(plan?.tempo_check) ? plan.tempo_check : [];
      if (Number.isInteger(p.index)) collectEvRefs(tempoRows[p.index]?.evidence, refs);
      collectEvRefs(plan?.evidence, refs);
    } else if (p.where === 'plan' || p.where === 'plan_evidence' || p.where === 'game_plan') {
      collectEvRefs(plan?.evidence, refs);
      for (const row of Array.isArray(plan?.tempo_check) ? plan.tempo_check : []) collectEvRefs(row?.evidence, refs);
    }
    // Also pick up any ref explicitly named inside `(not in <refs>)` problem text.
    if (typeof p.text === 'string') {
      const m = /\(not in ([^)]+)\)$/.exec(p.text);
      if (m) {
        for (const r of m[1].split(',').map((s) => s.trim()).filter(Boolean)) refs.add(r);
      }
    }
  }

  // The records a hint names travel with it: a hint to a record the model cannot read is no help.
  for (const fp of Array.isArray(formattedProblems) ? formattedProblems : []) {
    for (const hinted of [fp?.suggested_refs, fp?.records_at_this_clock]) {
      if (!Array.isArray(hinted)) continue;
      for (const r of hinted) {
        if (typeof r === 'string' && r.trim()) refs.add(r.trim());
      }
    }
  }

  return [...refs];
}

/**
 * Extract only the matching `{ ref }` records from already-fetched model-visible `sources`,
 * preferring full records over `ref_scope: 'summary'` stubs and bounding total serialized size.
 *
 * @param {any[]} sources
 * @param {string[]} targetRefs
 * @param {{ maxChars?: number }} [opts]
 * @returns {Record<string, any>}
 */
export function extractRefRecordsFromSources(sources, targetRefs, { maxChars = COMPACT_REPAIR_MAX_REF_CHARS } = {}) {
  const wanted = new Set(Array.isArray(targetRefs) ? targetRefs : []);
  if (!wanted.size) return {};

  /** @type {Map<string, any>} */
  const found = new Map();
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const x of node) walk(x);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (typeof node.ref === 'string' && wanted.has(node.ref)) {
      const prev = found.get(node.ref);
      const isSummary = node.ref_scope === 'summary';
      if (!prev || (prev.ref_scope === 'summary' && !isSummary)) {
        found.set(node.ref, node);
      }
    }
    for (const v of Object.values(node)) walk(v);
  };

  for (const raw of [].concat(sources ?? [])) {
    for (const src of unwrapConsolidatedSource(raw)) {
      walk(src);
    }
  }

  const out = {};
  let used = 2;
  const perRefCap = Math.max(2000, Math.floor(maxChars / Math.max(1, found.size)));
  for (const ref of targetRefs) {
    const rec = found.get(ref);
    if (!rec) continue;
    const projected = truncateToolResult(rec, perRefCap).value;
    const piece = JSON.stringify({ [ref]: projected }).length;
    if (used + piece > maxChars && Object.keys(out).length > 0) break;
    out[ref] = projected;
    used += piece;
  }
  return out;
}

/**
 * Build a fresh, compact repair-round message array containing only:
 *  - Player/match header line from `opening`
 *  - The submitted first draft (`firstDraft`)
 *  - The structured verifier `problems` list (including `suggested_refs`)
 *  - Only the already-fetched ref records relevant to failed cards (`cited_ref_records`)
 *
 * All previously fetched tool facts from round 1 remain in the verifier's `sources()` pool,
 * so the model only needs to fix the flagged sentences or call a tool for missing facts and
 * call `submit_review` once with the complete corrected review.
 */
export function buildCompactRepairMessages({
  hero,
  language,
  firstDraft,
  problems,
  formattedProblems,
  sources,
  maxRefChars = COMPACT_REPAIR_MAX_REF_CHARS,
}) {
  const targetRefs = extractFailedCardRefs(firstDraft, problems, formattedProblems);
  const citedRecords = extractRefRecordsFromSources(sources, targetRefs, { maxChars: maxRefChars });
  const payload = {
    mode: 'compact_repair',
    hero,
    language,
    instruction: COMPACT_REPAIR_INSTRUCTION,
    problems: formattedProblems,
    cited_ref_records: citedRecords,
    submitted_draft: firstDraft,
  };
  return [{ role: 'user', content: JSON.stringify(payload) }];
}
