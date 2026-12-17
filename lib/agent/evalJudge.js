/**
 * Optional LLM-as-Judge semantic evaluator for stored deep reviews (PR-14).
 *
 * Complements deterministic keyword/ref rubric matching (`evalReview.js`) by judging
 * semantic equivalence against approved rubrics + coaching clarity & insight (1–5).
 *
 * Spend safety (`AGENTS.md`): `runJudgeBatch` always queries provider balance first,
 * reports expected spend, and aborts cleanly if balance is unknown, below `floor`,
 * would drop below `floor`, or exceeds `budget`.
 */
import { reviewOf } from './evalReview.js';
import { spendVerdict } from './evalRun.js';
import { DEFAULT_BALANCE_FLOOR } from './modelBalance.js';
import { parseTranslationJson } from './review/translate.js';
import { createUsageAccumulator } from './usage.js';

/** @2: one verdict per rubric must_not (`must_not_results`); @1 took a bare list of violations. */
export const JUDGE_SCHEMA = 'dota2.ai/review-judge@2';
/**
 * Ceiling for one judge call (ms). A judge thinks before it answers and is read whole, not streamed: on the p161
 * baseline (2026-12-17, GLM-5.3 Flash) 6 of 45 calls ran past the loop's 180 s default.
 */
export const JUDGE_REQUEST_TIMEOUT_MS = 420_000;
/** Conservative per-review cost estimate in provider currency for a single tool-free judge call. */
export const JUDGE_COST_ESTIMATE = 0.02;
export const DEFAULT_JUDGE_FLOOR = DEFAULT_BALANCE_FLOOR;
export const DEFAULT_JUDGE_BUDGET = 2;

const round2 = (n) => Math.round(n * 100) / 100;
const meanOf = (nums) => (nums.length ? round2(nums.reduce((a, b) => a + b, 0) / nums.length) : null);

export const JUDGE_SYSTEM = [
  'You are an objective Dota 2 coaching evaluator grading one finished replay review against a human rubric.',
  'Judge SEMANTIC meaning (paraphrases, synonyms, Chinese/English equivalents all count as hits when the underlying Dota 2 point and moment match).',
  'Do NOT penalize natural wording differences; DO penalize factual misses, vague platitudes, wrong attribution, or rubric must_not violations.',
  'Output ONLY one valid JSON object (no markdown fences, no extra text):',
  '{',
  '  "must_hit_results": [{ "id": "<rubric must_hit id>", "hit": true | false, "reason": "<brief 1-sentence justification>" }],',
  '  "must_not_results": [{ "id": "<rubric must_not id>", "violated": true | false, "reason": "<brief quote/reason>" }],',
  '  "coaching_clarity": 1 | 2 | 3 | 4 | 5,',
  '  "coaching_insight": 1 | 2 | 3 | 4 | 5,',
  '  "coaching_depth": 1 | 2 | 3 | 4 | 5,',
  '  "summary": "<1 concise sentence summarizing strengths/gaps>"',
  '}',
  'Give one must_hit_results entry for every rubric must_hit id and one must_not_results entry for every rubric must_not id. "violated" is true only when the review says what that must_not describes.',
  'Rubric scores: 1=poor/misleading, 3=acceptable/surface-level, 5=sharp, specific, high-leverage coaching.',
  'coaching_depth specifically grades: root-cause coaching over surface platitudes ("don\'t stay on low HP"), concrete ordered item paths (not A/B/C menus), separating wards vs smoke/map-read vs real cast window, respecting frontline roles with 5v5 spacing/order, and actionable post-draft 5v5 blueprint.',
].join('\n');

/** Compact JSON payload fed to the semantic judge for one (review, rubric) pair. */
export function buildJudgePayload(stored, rubric) {
  const r = reviewOf(stored) ?? {};
  return {
    match_id: rubric?.match_id ?? r.match_id ?? null,
    hero: rubric?.hero ?? r.hero ?? null,
    lang: r.lang ?? 'en',
    rubric: {
      source: rubric?.source ?? null,
      must_hit: (Array.isArray(rubric?.must_hit) ? rubric.must_hit : []).map((p) => ({
        id: p.id,
        says: p.says,
        weight: Number.isFinite(p.weight) && p.weight > 0 ? p.weight : 1,
      })),
      must_not: (Array.isArray(rubric?.must_not) ? rubric.must_not : []).map((p) => ({
        id: p.id,
        says: p.says,
      })),
      main_reason: Array.isArray(rubric?.main_reason) ? rubric.main_reason : null,
      story_cause: rubric?.story_cause ? { id: rubric.story_cause.id, says: rubric.story_cause.says } : null,
    },
    review: {
      verdict: r.verdict ?? '',
      highlights: Array.isArray(r.highlights) ? r.highlights : [],
      findings: Array.isArray(r.findings) ? r.findings : [],
      ...(r.draft_blueprint && typeof r.draft_blueprint === 'object' && !Array.isArray(r.draft_blueprint) ? { draft_blueprint: r.draft_blueprint } : {}),
      ...(Array.isArray(r.chapters) && r.chapters.length ? { chapters: r.chapters } : {}),
      ...(Array.isArray(r.story) && r.story.length ? { story: r.story } : {}),
      ...(Array.isArray(r.mainline) && r.mainline.length ? { mainline: r.mainline } : {}),
      ...(Array.isArray(r.did_well) && r.did_well.length ? { did_well: r.did_well } : {}),
      ...(Array.isArray(r.blind_spots) && r.blind_spots.length ? { blind_spots: r.blind_spots } : {}),
      game_plan: r.game_plan ?? null,
    },
  };
}

/** Validate and normalize raw judge JSON against the rubric's actual point IDs. */
export function parseJudgeResponse(raw, rubric) {
  const parsed = parseTranslationJson(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const clarity = parsed.coaching_clarity;
  const insight = parsed.coaching_insight;
  const depth = parsed.coaching_depth;
  if (!Number.isInteger(clarity) || clarity < 1 || clarity > 5) return null;
  if (!Number.isInteger(insight) || insight < 1 || insight > 5) return null;
  if (depth != null && (!Number.isInteger(depth) || depth < 1 || depth > 5)) return null;

  const rubricHits = Array.isArray(rubric?.must_hit) ? rubric.must_hit : [];
  const rubricNots = Array.isArray(rubric?.must_not) ? rubric.must_not : [];
  // Unknown is not false: both assessment arrays must be explicitly present as arrays.
  if (!Array.isArray(parsed.must_hit_results) || !Array.isArray(parsed.must_not_results)) return null;
  const rawHitMap = new Map();
  for (const item of parsed.must_hit_results) {
    if (item && typeof item.id === 'string' && typeof item.hit === 'boolean' && !rawHitMap.has(item.id)) {
      rawHitMap.set(item.id, { id: item.id, hit: item.hit, reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, 240) : '' });
    }
  }
  if (rubricHits.length > 0 && rubricHits.some((p) => !rawHitMap.has(p.id))) return null;

  const mustHit = rubricHits.map((p) => {
    const entry = rawHitMap.get(p.id);
    const weight = Number.isFinite(p.weight) && p.weight > 0 ? p.weight : 1;
    return { id: p.id, hit: entry.hit, weight, reason: entry.reason };
  });
  const totalWeight = mustHit.reduce((a, p) => a + p.weight, 0);
  const hitWeight = mustHit.filter((p) => p.hit).reduce((a, p) => a + p.weight, 0);

  // One verdict per rubric must_not, as for must_hit. A bare list of violations gave the judge no place to say
  // "looked, and the review does not say it": it listed such an entry with the reason "No violation: …", and the
  // entry counted (p161 baseline, 2026-12-17). A must_not without a verdict is unknown, not "not violated".
  const rawNotMap = new Map();
  for (const item of parsed.must_not_results) {
    if (item && typeof item.id === 'string' && typeof item.violated === 'boolean' && !rawNotMap.has(item.id)) {
      rawNotMap.set(item.id, { id: item.id, violated: item.violated, reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, 240) : '' });
    }
  }
  if (rubricNots.some((p) => !rawNotMap.has(p.id))) return null;
  const mustNotViolations = rubricNots.map((p) => rawNotMap.get(p.id)).filter((v) => v.violated).map((v) => ({ id: v.id, reason: v.reason }));

  return {
    must_hit: mustHit,
    hit_weight: hitWeight,
    weight: totalWeight,
    semantic_hit_rate: totalWeight > 0 ? round2(hitWeight / totalWeight) : null,
    must_not_violations: mustNotViolations,
    coaching_clarity: clarity,
    coaching_insight: insight,
    coaching_depth: Number.isInteger(depth) ? depth : null,
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 320) : '',
  };
}

/**
 * Run 1 tool-free semantic judge call on one (review, rubric) pair.
 * @param {{ complete: Function, stored: any, rubric: any, signal?: AbortSignal }} o
 */
export async function judgeReview({ complete, stored, rubric, signal = undefined }) {
  const usageAcc = createUsageAccumulator();
  const payload = buildJudgePayload(stored, rubric);
  const res = await complete({
    system: JUDGE_SYSTEM,
    messages: [{ role: 'user', content: JSON.stringify(payload) }],
    tools: [],
    signal,
  });
  usageAcc.add(res?.usage);
  const raw = typeof res?.text === 'string' ? res.text : '';
  const graded = parseJudgeResponse(raw, rubric);
  const usage = usageAcc.snapshot();
  if (!graded) return { status: 'failed', reason: 'invalid_judge_response', usage };
  return {
    status: 'ok',
    schema: JUDGE_SCHEMA,
    ...graded,
    usage,
  };
}

/**
 * Run semantic judging across a batch of `{ file, match_id, hero, lang, stored, rubric }` items
 * with strict pre-flight balance, budget, and floor guards (`AGENTS.md`).
 * @param {{ items: any[], complete: Function, balance?: Function, budget?: number, floor?: number, dryRun?: boolean, log?: (line: string) => void, signal?: AbortSignal }} o
 */
export async function runJudgeBatch({
  items,
  complete,
  balance,
  budget = DEFAULT_JUDGE_BUDGET,
  floor = DEFAULT_JUDGE_FLOOR,
  dryRun = false,
  log = () => {},
  signal = undefined,
}) {
  const list = Array.isArray(items) ? items : [];
  const expectedSpend = round2(list.length * JUDGE_COST_ESTIMATE);
  if (list.length === 0) {
    return { started: false, reason: 'nothing_to_judge', planned: 0, expected_spend: 0, before: null, after: null, spent: null, not_run: [], results: [], summary: null };
  }
  const before = balance ? await balance() : { known: false, reason: 'no_balance_reader' };
  log(`Judge plan: ${list.length} review(s), expected spend ~${expectedSpend.toFixed(2)} (${JUDGE_COST_ESTIMATE}/review). Budget ${budget}, floor ${floor}, balance ${before?.known ? `${before.currency ?? ''} ${before.total.toFixed(2)}`.trim() : `unknown (${before?.reason ?? 'unknown'})`}.`);

  const notRun = list.map((it) => it.file);
  if (dryRun) {
    return { started: false, reason: 'dry_run', planned: list.length, expected_spend: expectedSpend, before, after: null, spent: null, not_run: notRun, results: [], summary: null };
  }
  if (!before?.known || !Number.isFinite(before.total)) {
    return { started: false, reason: 'balance_unknown', planned: list.length, expected_spend: expectedSpend, before, after: null, spent: null, not_run: notRun, results: [], summary: null };
  }
  if (before.total < floor || before.total - expectedSpend < floor) {
    return { started: false, reason: 'below_floor', planned: list.length, expected_spend: expectedSpend, before, after: null, spent: null, not_run: notRun, results: [], summary: null };
  }
  if (expectedSpend > budget) {
    return { started: false, reason: 'over_budget', planned: list.length, expected_spend: expectedSpend, before, after: null, spent: null, not_run: notRun, results: [], summary: null };
  }
  const preflight = spendVerdict({ balance: before, estimate: expectedSpend, floor, budget });
  if (!preflight.go) {
    return { started: false, reason: preflight.reason, planned: list.length, expected_spend: expectedSpend, before, after: null, spent: null, not_run: notRun, results: [], summary: null };
  }

  const results = [];
  let failed = 0;
  let current = before;
  let stopReason = 'done';
  const remaining = [...notRun];
  const row = (item, rest) => ({ file: item.file, match_id: item.match_id, hero: item.hero, lang: item.lang, ...rest });
  // A call that threw (a timeout, a dropped connection) is asked once more, after the others and behind the same
  // gate: one review without a grade makes the whole batch incomplete, and nothing can be compared with it.
  const queue = list.map((item) => ({ item, retry: false, reason: null }));
  let next = 0;

  while (next < queue.length) {
    const { item, retry } = queue[next];
    if (signal?.aborted) { stopReason = 'aborted'; break; }
    // Recheck real cumulative spend & balance floor before every paid call (same invariant as evalRun.runAll).
    const spentSoFar = Math.max(0, before.total - current.total);
    const gate = spendVerdict({ balance: current, estimate: JUDGE_COST_ESTIMATE, floor, budget, spent: spentSoFar });
    if (!gate.go) {
      stopReason = current.total - JUDGE_COST_ESTIMATE < floor - 1e-9 ? 'below_floor'
        : spentSoFar + JUDGE_COST_ESTIMATE > budget + 1e-9 ? 'over_budget'
          : gate.reason;
      log(`Judge stopped before ${item.file}: ${gate.reason}`);
      break;
    }
    next += 1;
    if (!retry) remaining.shift();
    const place = `${Math.min(next, list.length)}/${list.length}`;
    try {
      const graded = await judgeReview({ complete, stored: item.stored, rubric: item.rubric, signal });
      if (graded.status === 'ok') {
        results.push(row(item, graded));
        log(`Judged ${place} ${item.file}${retry ? ' (second try)' : ''}`);
      } else {
        failed += 1;
        results.push(row(item, { status: 'failed', reason: graded.reason }));
        log(`Judge failed ${place} ${item.file}: ${graded.reason}`);
      }
    } catch (error) {
      const reason = error?.name ?? 'error';
      if (retry) {
        failed += 1;
        results.push(row(item, { status: 'failed', reason }));
        log(`Judge failed ${place} ${item.file}: ${reason} (second try)`);
      } else {
        queue.push({ item, retry: true, reason });
        log(`Judge call ${place} ${item.file}: ${reason}; asked once more after the others`);
      }
    }
    if (balance) {
      try {
        current = await balance();
      } catch {
        current = { known: false, reason: 'balance_check_failed' };
      }
      if (!current?.known || !Number.isFinite(current.total)) {
        stopReason = 'balance_unknown';
        break;
      }
    }
  }
  // A second try the batch stopped before: that review was asked and did not answer.
  for (const q of queue.slice(next)) {
    if (!q.retry) continue;
    failed += 1;
    results.push(row(q.item, { status: 'failed', reason: q.reason }));
  }
  const after = current;
  const spent = after?.known && Number.isFinite(after.total) ? round2(Math.max(0, before.total - after.total)) : null;
  const ok = results.filter((r) => r.status === 'ok');
  const depthMean = meanOf(ok.map((r) => r.coaching_depth).filter((x) => Number.isInteger(x)));
  const summary = {
    judged: ok.length,
    failed,
    semantic_hit_rate_mean: meanOf(ok.map((r) => r.semantic_hit_rate).filter((x) => x != null)),
    coaching_clarity_mean: meanOf(ok.map((r) => r.coaching_clarity)),
    coaching_insight_mean: meanOf(ok.map((r) => r.coaching_insight)),
    ...(depthMean != null ? { coaching_depth_mean: depthMean } : {}),
    must_not_violations_total: ok.reduce((a, r) => a + r.must_not_violations.length, 0),
  };
  return { started: true, reason: stopReason, planned: list.length, expected_spend: expectedSpend, before, after, spent, not_run: remaining, results, summary };
}
