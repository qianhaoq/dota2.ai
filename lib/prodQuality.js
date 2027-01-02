/**
 * What the stored reviews say about themselves, by prompt version: how many needed the repair round, how many
 * still carried a failed fact check after it, how long they took, what they cost in tokens, which kinds of
 * problem the first draft had, and whether a finding came without advice or a tool's answer was cut for length
 * (#623 item 0.4). No model, no network: it reads review bundles
 * (`<match>.<hero>.<lang>.p<version>.review.json`, schema `dota2.ai/deep-review-bundle@1`) as the site stores them.
 *
 * Unknown is not false: a bundle that does not hold a field (an older one) is left out of that field's count,
 * and every rate comes with how many bundles it was read from.
 *
 * A bundle holds the whole wait (`latency_ms`) and, from the change that added it (#752), how long each stage took
 * (`stage_ms`): the report gives the first draft's and the repair round's seconds over the bundles that hold them,
 * and the repair round's share of the wait over those written in one go (a review taken up after a restart stores
 * the wait of its last process only, so it has no whole to take a share of). An older bundle holds per stage only tokens and
 * steps, so the report also gives the repair round's share of the output tokens — writing is what the wait is
 * mostly made of — and calls it that, not a share of time.
 */
import { parseAgentArtifactName } from './triageReport.js';

export const PROD_QUALITY_SCHEMA = 'dota2.ai/prod-quality@1';
export const PROD_QUALITY_GROUP_KEYS = Object.freeze(['version', 'lang', 'model', 'source']);

const nonNeg = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
/** The bundle's count of repair rounds, or null when it does not say. */
const repairRoundsOf = (data) => (Number.isInteger(data?.repair_rounds) && data.repair_rounds >= 0 ? data.repair_rounds : null);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
/** `{ "moment@finding": 7 }` as stored, or null when the bundle does not hold it. */
const kinds = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [k, n] of Object.entries(v)) if (Number.isInteger(n) && n > 0) out[k] = n;
  return out;
};
const sumOf = (by) => (by ? Object.values(by).reduce((a, b) => a + b, 0) : null);
const said = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Whether a finding tells the player what to do. The advice is `actions` (each with a `do`) in today's reviews
 * and a `fix` line in older ones; a `fix` of "0" is the blank one a bug once shipped (a fifth of live reviews,
 * 2026-12-02), not advice. Null when the finding is not an object: nothing to read.
 */
function hasAdvice(finding) {
  if (!finding || typeof finding !== 'object') return null;
  if (Array.isArray(finding.actions) && finding.actions.some((a) => a && typeof a === 'object' && said(a.do))) return true;
  return said(finding.fix) && finding.fix.trim() !== '0';
}

// #626. itemAnalysis defaults to full. Count reviews with both successful argument forms
// for one hero. The log records calls across drafts, but cannot establish token savings.
function itemAnalysisBothDefaults(data) {
  const log = data.tool_call_log;
  // Translations inherit the original review's log. A discarded repair can make
  // the log longer than tool_calls, which counts only the accepted transcript.
  if (data.translated_from || !Array.isArray(log) || (Number.isInteger(data.tool_calls) && log.length < data.tool_calls)) return null;
  const seen = new Map();
  let unknown = false;
  for (const call of log) {
    if (typeof call?.name !== 'string' || !call.name) { unknown = true; continue; }
    if (call.name !== 'item_analysis' || call.ok === false) continue;
    const args = call.args;
    if (typeof args?.hero !== 'string' || !args.hero.trim()) { unknown = true; continue; }
    if (Object.keys(args).some((k) => k !== 'hero' && k !== 'mode')) continue;
    const explicit = Object.hasOwn(args, 'mode');
    if (explicit && args.mode !== 'full') continue;
    if (call.ok !== true) { unknown = true; continue; }
    if (seen.has(args.hero) && seen.get(args.hero) !== explicit) return true;
    seen.set(args.hero, explicit);
  }
  return unknown ? null : false;
}

/** `{ economy_and_tempo: 1 }`: the tools whose answer was cut short for length, as `tool_stats.cut` lists them; null when the bundle does not hold the list. */
function cutTools(stats) {
  if (!stats || typeof stats !== 'object' || !Array.isArray(stats.cut)) return null;
  const out = {};
  for (const c of stats.cut) {
    const tool = typeof c === 'string' ? c : c && typeof c === 'object' && typeof c.tool === 'string' ? c.tool : null;
    out[tool || 'unnamed'] = (out[tool || 'unnamed'] ?? 0) + 1;
  }
  return out;
}

/**
 * One stored review as the report counts it. `file` names the bundle (its version, language and whether it was
 * written from the match record alone come from the name, as the store keys it).
 * @param {string} file
 * @param {any} data
 * @returns {null | Record<string, any>} null when the file is not a review bundle
 */
export function reviewRow(file, data) {
  const meta = parseAgentArtifactName(file);
  if (!meta || meta.kind !== 'review' || !data || typeof data !== 'object') return null;
  const usage = data.usage && typeof data.usage === 'object' ? data.usage : null;
  const repairStage = usage?.stages && typeof usage.stages === 'object' ? usage.stages.repair ?? null : null;
  // A provider that left usage out of a step leaves counters behind that are placeholders or part of the total,
  // marked `source: null` (lib/agent/usage.js). Those are not token counts: unknown, as scripts/eval-review reads them.
  const tokensKnown = usage != null && data.usage_source !== null && usage.source !== null
    && (usage.source === 'provider_usage' || data.usage_source === 'provider_usage' || count(usage.input) > 0 || count(usage.output) > 0);
  const tokens = (v) => (tokensKnown ? count(v) : null);
  // The repair round's own counts: none when no repair ran (zero, known); unknown when its stage is marked so.
  const repairTokens = (pick) => {
    if (!tokensKnown || !usage.stages || typeof usage.stages !== 'object') return null;
    if (!repairStage) return 0;
    return repairStage.source === null ? null : count(pick(repairStage));
  };
  // How long each stage took (`stage_ms`). Unknown when the bundle predates the field or the stage was taken up after
  // a restart (null there); a bundle that holds the field and ran no repair round spent no time repairing (zero, known).
  const stageMs = data.stage_ms && typeof data.stage_ms === 'object' && !Array.isArray(data.stage_ms) ? data.stage_ms : null;
  const firstMs = stageMs ? nonNeg(stageMs.first) : null;
  const repairMs = !stageMs ? null : Object.hasOwn(stageMs, 'repair') ? nonNeg(stageMs.repair) : repairRoundsOf(data) === 0 ? 0 : null;
  // The repair round's share of the wait is said only for a review written in one go. One taken up after a restart
  // stores the wait of its last process alone (`latency_ms`), so its share would be of a part of the wait — and it is
  // told apart by a stage whose time is null. A share above the whole is a broken record: unknown too.
  const wait = nonNeg(data.latency_ms);
  const inOneGo = firstMs != null && repairMs != null;
  const repairShare = inOneGo && wait > 0 && repairMs <= wait ? repairMs / wait : null;
  const checks = data.check_counts && typeof data.check_counts === 'object' ? data.check_counts : null;
  const verification = data.verification && typeof data.verification === 'object' ? data.verification : null;
  const repairRounds = count(data.repair_rounds);
  const findingList = Array.isArray(data.review?.findings) ? data.review.findings : null;
  const findings = findingList ? findingList.length : null;
  const advice = findingList ? findingList.map(hasAdvice) : null;
  return {
    file: meta.file,
    match_id: meta.match_id,
    hero: meta.hero,
    version: meta.prompt_version,
    lang: meta.lang,
    model: typeof data.model === 'string' && data.model ? data.model : meta.model,
    source: meta.degraded ? 'match_record' : 'replay',
    latency_ms: nonNeg(data.latency_ms),
    first_ms: firstMs,
    repair_ms: repairMs,
    repair_share_of_wait: repairShare,
    // Stated by the bundle; an older one says it only through the round count.
    repaired: typeof verification?.repaired === 'boolean' ? verification.repaired : repairRounds == null ? null : repairRounds > 0,
    dropped: count(verification?.dropped),
    findings,
    // Findings that give the player nothing to do; null when one of them cannot be read.
    findings_without_advice: advice && !advice.includes(null) ? advice.filter((a) => a === false).length : null,
    tool_answers_cut: cutTools(data.tool_stats),
    item_analysis_both_defaults: itemAnalysisBothDefaults(data),
    steps: count(data.steps),
    tool_calls: count(data.tool_calls),
    truncation_retries: count(data.truncation_retries),
    largest_tool_answer: count(data.tool_stats?.largest),
    input: tokens(usage?.input),
    input_uncached: tokens(usage?.input_uncached),
    output: tokens(usage?.output),
    repair_input: repairTokens((st) => st.input),
    repair_output: repairTokens((st) => st.output),
    first_pass_problems: count(checks?.first_pass_problems),
    first_hard: kinds(checks?.first_pass?.hard),
    first_soft: kinds(checks?.first_pass?.soft),
    residual_hard: checks?.residual ? kinds(checks.residual.hard) ?? {} : null,
    residual_soft: checks?.residual ? kinds(checks.residual.soft) ?? {} : null,
  };
}

/** The value at share p of the sorted known values (nearest rank), or null with none. */
function quantile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

/** p50 / p90 of a field over the rows that hold it, with how many do. */
function spread(rows, pick) {
  const xs = rows.map(pick).filter((v) => v != null).sort((a, b) => a - b);
  return { known: xs.length, p50: quantile(xs, 0.5), p90: quantile(xs, 0.9) };
}

/** Of the rows that say (true or false), how many say true. */
function share(rows, pick) {
  const said = rows.map(pick).filter((v) => typeof v === 'boolean');
  const yes = said.filter(Boolean).length;
  return { known: said.length, yes, rate: said.length ? yes / said.length : null };
}

/** For each kind: in how many reviews it showed, and how many times in all — most reviews first. */
function kindTable(rows, pick) {
  const held = rows.map(pick).filter((v) => v != null);
  const by = new Map();
  for (const one of held) {
    for (const [kind, n] of Object.entries(one)) {
      const at = by.get(kind) ?? { kind, reviews: 0, total: 0 };
      at.reviews += 1; at.total += n;
      by.set(kind, at);
    }
  }
  return { known: held.length, kinds: [...by.values()].sort((a, b) => b.reviews - a.reviews || b.total - a.total || a.kind.localeCompare(b.kind)) };
}

function summarizeGroup(key, rows) {
  const meanOf = (pick) => {
    const xs = rows.map(pick).filter((v) => v != null);
    return { known: xs.length, mean: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null };
  };
  const part = (of, whole) => rows.map((r) => ({ v: r[of] != null && r[whole] ? r[of] / r[whole] : null }));
  return {
    key,
    reviews: rows.length,
    repaired: share(rows, (r) => r.repaired),
    // A failed fact check left after the repair round: what was dropped or shipped unverified.
    residual_hard: share(rows, (r) => (r.residual_hard ? sumOf(r.residual_hard) > 0 : null)),
    dropped: share(rows, (r) => (r.dropped == null ? null : r.dropped > 0)),
    no_findings: share(rows, (r) => (r.findings == null ? null : r.findings === 0)),
    // Of the reviews with findings: those where at least one finding gives no advice.
    advice_missing: share(rows, (r) => (r.findings_without_advice == null || !r.findings ? null : r.findings_without_advice > 0)),
    tool_answer_cut: share(rows, (r) => (r.tool_answers_cut ? sumOf(r.tool_answers_cut) > 0 : null)),
    tools_cut: kindTable(rows, (r) => r.tool_answers_cut),
    item_analysis_both_defaults: share(rows, (r) => r.item_analysis_both_defaults),
    latency_s: spread(rows, (r) => (r.latency_ms == null ? null : Math.round(r.latency_ms / 1000))),
    // Where the wait went, over the reviews that hold the stage times.
    first_s: spread(rows, (r) => (r.first_ms == null ? null : Math.round(r.first_ms / 1000))),
    repair_s: spread(rows, (r) => (r.repair_ms == null ? null : Math.round(r.repair_ms / 1000))),
    repair_share_of_wait: spread(rows, (r) => r.repair_share_of_wait),
    tool_calls: spread(rows, (r) => r.tool_calls),
    steps: spread(rows, (r) => r.steps),
    largest_tool_answer: spread(rows, (r) => r.largest_tool_answer),
    truncated: share(rows, (r) => (r.truncation_retries == null ? null : r.truncation_retries > 0)),
    tokens: {
      input: spread(rows, (r) => r.input),
      input_uncached: spread(rows, (r) => r.input_uncached),
      output: spread(rows, (r) => r.output),
      repair_share_of_input: spread(part('repair_input', 'input'), (r) => r.v),
      repair_share_of_output: spread(part('repair_output', 'output'), (r) => r.v),
    },
    findings: meanOf((r) => r.findings),
    first_pass_problems: meanOf((r) => r.first_pass_problems),
    first_pass_hard: kindTable(rows, (r) => r.first_hard),
    first_pass_soft: kindTable(rows, (r) => r.first_soft),
    residual_hard_kinds: kindTable(rows, (r) => r.residual_hard),
  };
}

/**
 * @param {Array<{ file: string, data: any }>} bundles
 * @param {{ by?: string[], version?: number | null, sinceVersion?: number | null, unreadable?: number }} [opts]
 */
export function buildProdQualityReport(bundles, opts = {}) {
  const by = (opts.by?.length ? opts.by : ['version']).filter((k) => PROD_QUALITY_GROUP_KEYS.includes(k));
  if (!by.length) by.push('version');
  let skipped = 0;
  const rows = [];
  for (const b of bundles ?? []) {
    const row = reviewRow(b?.file, b?.data);
    if (!row) { skipped += 1; continue; }
    if (Number.isInteger(opts.version) && row.version !== opts.version) continue;
    if (Number.isInteger(opts.sinceVersion) && row.version < opts.sinceVersion) continue;
    rows.push(row);
  }
  const groups = new Map();
  for (const row of rows) {
    const key = Object.fromEntries(by.map((k) => [k, row[k] ?? null]));
    const id = JSON.stringify(key);
    if (!groups.has(id)) groups.set(id, { key, rows: [] });
    groups.get(id).rows.push(row);
  }
  const ordered = [...groups.values()].sort((a, b) => (b.key.version ?? 0) - (a.key.version ?? 0) || JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
  return {
    schema: PROD_QUALITY_SCHEMA,
    by,
    reviews: rows.length,
    not_review_bundles: skipped,
    unreadable: Number.isInteger(opts.unreadable) ? opts.unreadable : 0,
    groups: ordered.map((g) => summarizeGroup(g.key, g.rows)),
  };
}

const pct = (s) => (s.rate == null ? '–' : `${Math.round(s.rate * 100)}% (${s.yes}/${s.known})`);
const num = (v, digits = 0) => (v == null ? '–' : digits ? v.toFixed(digits) : String(Math.round(v)));
const k = (v) => (v == null ? '–' : v >= 1000 ? `${Math.round(v / 1000)}k` : String(v));

/** The report as a Markdown page: one table across the groups, then each group's problem kinds. */
export function formatProdQualityMarkdown(report, { kinds: top = 8 } = {}) {
  const name = (key) => report.by.map((b) => (b === 'version' ? `p${key.version}` : String(key[b] ?? '–'))).join(' · ');
  const lines = [
    `# Stored reviews: ${report.reviews}`,
    '',
    `| ${report.by.join(' · ')} | reviews | repair round | failed check left | dropped a part | wait p50 / p90 (s) | tool calls p50 | input p50 (uncached) | output p50 | repair share of input / output | first-draft problems |`,
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const g of report.groups) {
    const shareOf = (s) => (s.p50 == null ? '–' : `${Math.round(s.p50 * 100)}%`);
    lines.push(`| ${name(g.key)} | ${g.reviews} | ${pct(g.repaired)} | ${pct(g.residual_hard)} | ${pct(g.dropped)} | ${num(g.latency_s.p50)} / ${num(g.latency_s.p90)} | ${num(g.tool_calls.p50)} | ${k(g.tokens.input.p50)} (${k(g.tokens.input_uncached.p50)}) | ${k(g.tokens.output.p50)} | ${shareOf(g.tokens.repair_share_of_input)} / ${shareOf(g.tokens.repair_share_of_output)} | ${num(g.first_pass_problems.mean, 1)} |`);
  }
  for (const g of report.groups) {
    const table = (title, t) => {
      if (!t.known) return [`${title}: not recorded in these bundles.`, ''];
      if (!t.kinds.length) return [`${title}: none in ${t.known} reviews.`, ''];
      return [
        `${title} (${t.known} reviews hold the counts):`,
        '',
        '| kind | reviews with it | times |',
        '|---|---|---|',
        ...t.kinds.slice(0, top).map((x) => `| \`${x.kind}\` | ${x.reviews} (${Math.round((x.reviews / t.known) * 100)}%) | ${x.total} |`),
        '',
      ];
    };
    const cut = g.tools_cut.kinds.length ? `: ${g.tools_cut.kinds.map((x) => `\`${x.kind}\` in ${x.reviews}`).join(', ')}` : '';
    const wait = g.first_s.known || g.repair_s.known
      ? `first draft p50 ${num(g.first_s.p50)} s (${g.first_s.known} reviews), repair round p50 ${num(g.repair_s.p50)} s (${g.repair_s.known})${g.repair_share_of_wait.p50 == null ? '' : `; the repair round is ${Math.round(g.repair_share_of_wait.p50 * 100)}% of the wait at p50 (${g.repair_share_of_wait.known} written in one go)`}`
      : 'not recorded in these bundles';
    const health = [
      `- Where the wait went: ${wait}`,
      `- A finding with no advice: ${pct(g.advice_missing)}`,
      `- No findings at all: ${pct(g.no_findings)}`,
      `- A tool answer cut for length: ${pct(g.tool_answer_cut)}${cut}`,
      `- Reviews that ran \`item_analysis\` successfully for one hero with and without \`mode: "full"\` · ${pct(g.item_analysis_both_defaults)}`,
      `- The model's output ran into its limit and was asked again: ${pct(g.truncated)}`,
      '',
    ];
    lines.push('', `## ${name(g.key)}`, '', ...health, ...table('First draft, failed fact checks', g.first_pass_hard), ...table('Left after the repair round', g.residual_hard_kinds), ...table('First draft, soft notes', g.first_pass_soft));
  }
  if (report.unreadable) lines.push('', `${report.unreadable} file(s) could not be read as JSON and were left out.`);
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}
