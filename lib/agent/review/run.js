/**
 * Running a deep review: the investigation, the check, one repair round, and what ships.
 */
import { AGENT_DEFAULTS, runAgent, toolContent, toolStats } from '../loop.js';
import { visibleResultsOf } from '../verifiedRunner.js';
import { buildCompactRepairMessages, shouldUseCompactRepair } from './compactRepair.js';
import { attachRowRefs } from './rowRefs.js';
import { STRUCTURED_SLOT_PROMPT_ADDENDUM, shouldUseStructuredSlots } from './slotRender.js';
import { linkHeroNames } from '../../../packages/review-engine/src/trace/index.js';
import { mergeUsages, normalizeStepUsage } from '../usage.js';
import { BLUEPRINT_TEXTS, DEEP_REVIEW_PROMPT_VERSION, DEEP_REVIEW_SCHEMA, MAX_FINDINGS, PLAN_TEXTS, SUBMIT_REVIEW, SUBMIT_REVIEW_WITH_SLOTS } from './schema.js';
import { deepReviewSystem } from './prompt.js';
import { extractBaselineSnapshot } from './baselineSnapshot.js';
import { resolveDegradedRef, resolveRef } from '../evidence.js';
import { actionsOf, blueprintOf, figureOf, highlightsOf, planGapOf, planOf, recordsAtClock, storyOf, str, suggestChildRefs, verifyReview } from './verify.js';
import { nameHeroes, reviewToolkit } from './toolkit.js';
import { translateReview } from './translate.js';
import { buildMatchBrief } from '../matchBrief.js';
import { inferRoleGroup, trendsPromptContext } from '../playerTrends.js';
import { playerHistoryPromptBlock } from '../playerHistory.js';
import { roleFromReplay } from '../roleFromReplay.js';
import { gamePatch } from '../patchData.js';
import { WEB_SEARCH_TOOL, isWebSearchResult } from '../webSearch.js';
import { isKbVerifiedSource, isWikiReferenceResult } from '../wikiLookup.js';
import {
  DEGRADED_BLIND_SPOTS,
  DEGRADED_SOURCE_MODE,
  buildDegradedMatchBrief,
  createDegradedToolkit,
  degradedHeroes,
  degradedSystemAddendum,
} from '../matchJsonAdapter.js';

/** A heading for a finding that still has none after the repair round: the opening sentence of its own (checked) claim, never new words. */
export function headingOf(f) {
  if (str(f?.title)) return f.title;
  const first = (str(f?.claim) ?? '').split(/(?<=[。；！？!?;])|(?<=\.)\s/)[0].replace(/[。；;.]$/, '');
  return first.length > 60 ? `${first.slice(0, 59)}…` : first;
}

const filled = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * A review whose findings came split: the model sometimes submits a finding without its `actions` and the advice
 * as an entry of its own straight after it ({ actions } — or { actions, title }, the title being the next finding's).
 * This puts each such entry back where it belongs and changes no word.
 * @returns {{ review: any, rejoined: number, submittedAt: number[] | null }}
 */
export function rejoinSplitFindings(review) {
  const list = review && typeof review === 'object' && !Array.isArray(review) ? review.findings : null;
  if (!Array.isArray(list)) return { review, rejoined: 0, submittedAt: null };
  const isObj = (f) => Boolean(f) && typeof f === 'object' && !Array.isArray(f);
  const hasActions = (f) => Array.isArray(f?.actions) && f.actions.length > 0;
  const onlyAdvice = (f) => isObj(f) && hasActions(f) && Object.entries(f).every(([k, v]) => k === 'actions' || (k === 'title' && typeof v === 'string'));
  const out = []; const submittedAt = []; let rejoined = 0; let titleForNext = null;
  for (const [i, f] of list.entries()) {
    const prev = out.at(-1);
    if (onlyAdvice(f) && isObj(prev) && !onlyAdvice(prev) && !hasActions(prev) && (filled(prev.claim) || Array.isArray(prev.evidence))) {
      out[out.length - 1] = { ...prev, actions: f.actions };
      titleForNext = filled(f.title) ? f.title : null;
      rejoined += 1;
      continue;
    }
    out.push(titleForNext != null && isObj(f) && !onlyAdvice(f) && !filled(f.title) ? { ...f, title: titleForNext } : f);
    submittedAt.push(i);
    titleForNext = null;
  }
  return rejoined ? { review: { ...review, findings: out }, rejoined, submittedAt } : { review, rejoined: 0, submittedAt: null };
}

export const REPAIR_HELP = {
  time: 'this time is not in any tool result',
  number: 'this number is not in any tool result',
  count: 'no tool gave this count; use the count a tool states (killed_by, by_target, *_total)',
  moment: 'the cited record does not hold this (summary refs only cover top-level totals, not individual events); if suggested_refs are listed, verify and cite the specific child ref(s), or remove the unsupported detail. records_at_this_clock, when listed, are this run\'s records of what happened at that clock: cite one if it is what the sentence is about',
  ref: 'no tool record with this ref was returned in this conversation; copy a ref exactly',
  missing: 'this required field is missing or empty: fill it completely',
  missing_actions: 'this finding has no actionable steps: provide 1–3 structured actions (when/do/why, plus canonical item keys when recommending items)',
  language: 'write this in the language of the rest of the review',
  key: 'this is a tool\'s key or field name, not words for the reader: say what it means in the language of the review (a hero or item by its name)',
  name: 'this is not a hero\'s name. If the hero in brackets is meant, write the name exactly as hero_names gives it; otherwise leave it',
  list: 'this time is picked out of a list it is not in: make the sentence agree with itself, using what the tools returned',
  unnamed: 'this hero killed the player again and again, but the review never calls it by this name. If the review calls it something else (a name of your own for its key), use exactly the name in brackets everywhere (hero_names); a name the reader does not know is not that hero. If the review does not speak of this hero, leave it',
  sight: 'the replay data has no vision: no tool can say who saw whom. State the distance or position a tool gave, or remove it',
  url: 'do not include external URLs or web links in the review; remove the link and state only what the replay and patch tools established',
  english: 'these English words stand in a Chinese review: write each in Chinese. A hero, item or ability by the name the tools gave (hero_names, match_patch_data, the item names); Roshan is 肉山 and the Aegis 不朽盾; a tool\'s value such as "typical", "lost" or "even" said in words; an ability\'s English description said in your own Chinese, not quoted',
  plan: 'this game_plan would be left out of the review: in brackets, no_reason (required judgment or rationale failed) or no_evidence_that_holds (submitted evidence items failed verification). Keep main_reason + why grounded in tool facts; if attaching game_plan.evidence, cite records returned in this conversation that hold each stated fact',
  structure: 'the review structure broke the submit_review schema limits: keep at most 3 highest-leverage player mistakes in findings (and at most 6 causal story beats / 3 tempo_check rows when included)',
  headline: 'this card\'s headline would be left off: it is one number or clock that stands in the records this card\'s own evidence cites, with a few words on what it is. Use a figure those records hold, or leave the headline out',
  slot: 'this structured slot ref or path could not be resolved from the cited tool record; use an exact ref from evidence[].refs and a primitive field path that exists and is non-null, or state the verified fact directly',
  quota: 'remove mechanical numeric quotas (like "<= 3 deaths" or "60+ CS"); rewrite as an on-screen cue and concrete decision',
  advice_ruler: 'do not write engine-unit distance rulers (like "1200 内" or "within 1200 units") in actionable advice: rewrite as a visible on-screen cue (minimap missing, allies showing, lane wave, spell/BKB CD)',
  bracket_scope: 'match rank/bracket is unknown in this run (only all-brackets public data was returned): never label it "this bracket" / "同段位"; call it all-brackets public data ("全分段大数据") or remove the bracket label',
  mechanics: 'this contradicts current-patch Dota 2 KB mechanics (e.g. a Debuff-Immunity-blocked item cannot be cast on BKB targets); check active_mechanics and rewrite accurately',
  item_order: 'this reverses the player\'s actual item build order from item_timeline; check first_held clocks and rewrite accurately',
  malformed: 'this contains a broken/truncated parenthetical fragment (e.g. "到手（3）之前"); rewrite cleanly with an exact verified clock or remove the stray digit',
};

export const REVIEW_CHECKPOINT_VERSION = 1;

const DEATH_REF_RE = /^death:([a-z0-9_]+):(\d+)(?::w\d{1,2})?$/;

function parseTimeSec(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const m = s.match(/^(-)?(\d{1,3}):([0-5]\d)$/);
  if (m) return (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  const n = Number(s);
  return s !== '' && Number.isFinite(n) ? Math.round(n) : null;
}

function mergeKnownSpans(secondsList) {
  const secs = [];
  let hasSampleGap = false;
  for (const s of secondsList) {
    if (s?.known === false) { hasSampleGap = true; continue; }
    const sec = parseTimeSec(s?.clock);
    if (sec != null) secs.push(sec);
  }
  secs.sort((a, b) => a - b);
  const spans = [];
  for (const sec of secs) {
    const last = spans.at(-1);
    if (last && sec <= last[1] + 1) {
      if (sec > last[1]) last[1] = sec;
    } else {
      spans.push([sec, sec]);
    }
  }
  return { knownSpans: spans, hasSampleGap };
}

/**
 * @typedef {{
 *   name: string,
 *   args: Record<string, any>,
 *   ok?: boolean,
 *   cut?: boolean,
 *   hero?: string,
 *   from?: number,
 *   to?: number,
 *   at_sec?: number,
 *   truncated?: boolean,
 *   has_death_gap?: boolean,
 *   has_sample_gap?: boolean,
 *   deaths_opened?: { ref?: string, hero: string, index: number | null, t: number | null }[],
 *   death_rows?: { hero: string, t: number }[],
 *   known_spans?: [number, number][],
 *   unknown_heroes?: string[],
 *   args_kind?: string | null,
 *   wiki_mode?: string | null,
 *   wiki_truncated?: boolean,
 *   wiki_patch_mismatch?: boolean,
 *   wiki_upstream_empty?: boolean,
 * }} ToolCallSummary
 */

/**
 * Compact persisted summary of one tool call from a review transcript.
 * Records only what the tool actually returned (coverage facts for death_context,
 * replay_query, fight_timeline, game_state, plus reference_lookup/wiki telemetry) so offline
 * rubric evaluation never has to guess coverage from call arguments alone.
 * @param {{ name: string, args?: any, result?: any }} t
 * @param {number} [maxToolChars]
 * @returns {ToolCallSummary}
 */
export function summarizeToolCall(t, maxToolChars = AGENT_DEFAULTS.maxToolChars) {
  const name = typeof t?.name === 'string' ? t.name : '';
  const args = t?.args && typeof t.args === 'object' && !Array.isArray(t.args) ? t.args : {};
  const res = t?.result;
  const ok = Boolean(res && typeof res === 'object' && !Array.isArray(res) && !res.error);
  /** @type {ToolCallSummary} */
  const entry = { name, args, ok };
  const attachReferenceTelemetry = (cut = false) => {
    const isRefTool = name === 'reference_lookup' || name === 'match_patch_data' || name === 'mechanics_lookup' || name === 'match_baselines';
    if (!isRefTool) return;
    const isWiki = (name === 'reference_lookup' && args.kind === 'wiki')
      || (name === 'mechanics_lookup' && (res?.mechanics_source === 'wiki' || args.source === 'wiki' || ['search', 'mechanic', 'table', 'list'].includes(String(args.mode ?? '').toLowerCase()) || args.table != null || args.section != null));
    if (name === 'mechanics_lookup') {
      entry.args_kind = isWiki ? 'wiki' : 'kb';
    } else if (name === 'match_baselines') {
      entry.args_kind = typeof args.kind === 'string' && args.kind ? args.kind : 'matchup';
    } else {
      entry.args_kind = typeof args.kind === 'string' ? args.kind : null;
    }
    if (isWiki) {
      entry.wiki_mode = typeof args.mode === 'string' ? args.mode : null;
      entry.wiki_truncated = Boolean(res?.truncated || cut);
      entry.wiki_patch_mismatch = Boolean(Array.isArray(res?.gaps) && res.gaps.some((g) => g?.topic === 'wiki_patch'));
      entry.wiki_upstream_empty = Boolean(res?.upstream_empty);
    }
  };
  if (!ok) {
    attachReferenceTelemetry(false);
    return entry;
  }

  const rawLen = JSON.stringify(res).length;
  if (Number.isFinite(maxToolChars) && rawLen > maxToolChars) {
    entry.cut = true;
    attachReferenceTelemetry(true);
    if (name === 'fight_timeline') {
      if (Number.isFinite(res.from)) entry.from = Math.round(res.from);
      if (Number.isFinite(res.to)) entry.to = Math.round(res.to);
    }
    return entry;
  }

  if (name === 'reference_lookup' || name === 'match_patch_data' || name === 'mechanics_lookup' || name === 'match_baselines') {
    attachReferenceTelemetry(false);
    return entry;
  }

  if (name === 'death_context' && args.index != null && Array.isArray(res.deaths)) {
    const opened = [];
    for (const d of res.deaths) {
      if (!d || typeof d !== 'object') continue;
      const m = typeof d.ref === 'string' ? DEATH_REF_RE.exec(d.ref) : null;
      const hero = m?.[1] ?? (typeof res.hero === 'string' ? res.hero : null);
      const index = Number.isInteger(d.n) && d.n >= 1 ? d.n : m ? Number(m[2]) : null;
      const sec = Number.isFinite(d.t) ? Math.round(d.t) : parseTimeSec(d.clock);
      if (hero && (index != null || sec != null)) {
        opened.push({
          ...(typeof d.ref === 'string' ? { ref: d.ref } : {}),
          hero,
          index,
          t: sec,
        });
      }
    }
    entry.deaths_opened = opened;
    return entry;
  }

  if (name === 'replay_query' && args.mode === 'ref') {
    const m = typeof res.ref === 'string' ? DEATH_REF_RE.exec(res.ref) : null;
    if (m) {
      const index = Number.isInteger(res.n) && res.n >= 1 ? res.n : Number(m[2]);
      const sec = Number.isFinite(res.t) ? Math.round(res.t) : parseTimeSec(res.clock);
      entry.deaths_opened = [{ ref: res.ref, hero: m[1], index, t: sec }];
    } else if (res.kind === 'death' && !res.resurrected_by && typeof res.hero === 'string') {
      const sec = Number.isFinite(res.t) ? Math.round(res.t) : parseTimeSec(res.clock);
      if (sec != null) entry.death_rows = [{ hero: res.hero, t: sec }];
    }
    return entry;
  }

  if ((name === 'replay_query' && args.mode === 'log') || name === 'combat_log') {
    const fromSec = parseTimeSec(res.from) ?? parseTimeSec(args.from);
    const toSec = parseTimeSec(res.to) ?? parseTimeSec(args.to);
    if (fromSec != null) entry.from = fromSec;
    if (toSec != null) entry.to = toSec;
    if (Array.isArray(res.rows)) {
      const deathRows = [];
      for (const row of res.rows) {
        if (row?.kind !== 'death' || row.resurrected_by || typeof row.hero !== 'string') continue;
        const sec = Number.isFinite(row.t) ? Math.round(row.t) : parseTimeSec(row.clock);
        if (sec != null) deathRows.push({ hero: row.hero, t: sec });
      }
      entry.death_rows = deathRows;
    }
    if (Number(res.rows_not_listed) > 0) entry.truncated = true;
    if (Array.isArray(res.gaps) && res.gaps.some((g) => g?.topic === 'death')) entry.has_death_gap = true;
    return entry;
  }

  if (name === 'fight_timeline') {
    const fromSec = Number.isFinite(res.from) ? Math.round(res.from) : parseTimeSec(args.from);
    const toSec = Number.isFinite(res.to) ? Math.round(res.to) : parseTimeSec(args.to);
    if (fromSec != null) entry.from = fromSec;
    if (toSec != null) entry.to = toSec;
    if (Array.isArray(res.events)) {
      const deathRows = [];
      for (const ev of res.events) {
        if (ev?.kind !== 'death' || typeof ev.hero !== 'string') continue;
        const sec = Number.isFinite(ev.t) ? Math.round(ev.t) : parseTimeSec(ev.clock);
        if (sec != null) deathRows.push({ hero: ev.hero, t: sec });
      }
      entry.death_rows = deathRows;
    }
    if (res.truncated) entry.truncated = true;
    return entry;
  }

  if ((name === 'replay_query' && args.mode === 'track') || name === 'hero_track') {
    if (typeof res.hero === 'string') entry.hero = res.hero;
    const fromSec = parseTimeSec(res.from) ?? parseTimeSec(args.from);
    const toSec = parseTimeSec(res.to) ?? parseTimeSec(args.to);
    if (fromSec != null) entry.from = fromSec;
    if (toSec != null) entry.to = toSec;
    if (Array.isArray(res.seconds)) {
      const { knownSpans, hasSampleGap } = mergeKnownSpans(res.seconds);
      entry.known_spans = knownSpans;
      if (hasSampleGap) entry.has_sample_gap = true;
    }
    return entry;
  }

  if (name === 'game_state') {
    const atSec = parseTimeSec(res.clock) ?? parseTimeSec(args.at);
    if (atSec != null) entry.at_sec = atSec;
    const heroes = [
      ...(Array.isArray(res.my_team?.heroes) ? res.my_team.heroes : []),
      ...(Array.isArray(res.enemy?.heroes) ? res.enemy.heroes : []),
    ];
    if (heroes.length) {
      entry.unknown_heroes = heroes
        .filter((h) => h && typeof h === 'object' && h.known === false && typeof h.hero === 'string')
        .map((h) => h.hero);
    }
    return entry;
  }

  return entry;
}

/**
 * Sanitize and compact a `tool_call_log` array for durable storage (`reviewRunner.js` and `evalRun.js`).
 * Returns `null` when absent so historical records without a log remain distinguishable as unknown.
 * @param {any} list
 * @returns {ToolCallSummary[] | null}
 */
export function compactToolCallLog(list) {
  if (!Array.isArray(list)) return null;
  /** @type {ToolCallSummary[]} */
  const out = [];
  for (const c of list) {
    if (!c || typeof c !== 'object' || Array.isArray(c) || typeof c.name !== 'string' || !c.name) return null;
    const args = c.args && typeof c.args === 'object' && !Array.isArray(c.args) ? c.args : {};
    /** @type {ToolCallSummary} */
    const entry = {
      name: c.name,
      args,
      ...(typeof c.ok === 'boolean' ? { ok: c.ok } : {}),
      ...(c.cut === true ? { cut: true } : {}),
      ...(typeof c.hero === 'string' && c.hero ? { hero: c.hero } : {}),
      ...(Number.isFinite(c.from) ? { from: Math.round(c.from) } : {}),
      ...(Number.isFinite(c.to) ? { to: Math.round(c.to) } : {}),
      ...(Number.isFinite(c.at_sec) ? { at_sec: Math.round(c.at_sec) } : {}),
      ...(c.truncated === true ? { truncated: true } : {}),
      ...(c.has_death_gap === true ? { has_death_gap: true } : {}),
      ...(c.has_sample_gap === true ? { has_sample_gap: true } : {}),
      ...(c.args_kind === null || (typeof c.args_kind === 'string' && c.args_kind) ? { args_kind: c.args_kind } : {}),
      ...(c.wiki_mode === null || (typeof c.wiki_mode === 'string' && c.wiki_mode) ? { wiki_mode: c.wiki_mode } : {}),
      ...(typeof c.wiki_truncated === 'boolean' ? { wiki_truncated: c.wiki_truncated } : {}),
      ...(typeof c.wiki_patch_mismatch === 'boolean' ? { wiki_patch_mismatch: c.wiki_patch_mismatch } : {}),
      ...(typeof c.wiki_upstream_empty === 'boolean' ? { wiki_upstream_empty: c.wiki_upstream_empty } : {}),
    };
    if (Array.isArray(c.deaths_opened)) {
      const valid = c.deaths_opened.every((d) => d && typeof d === 'object' && typeof d.hero === 'string' && d.hero && ((Number.isInteger(d.index) && d.index >= 1) || Number.isFinite(d.t)));
      if (valid) {
        entry.deaths_opened = c.deaths_opened.map((d) => ({
          ...(typeof d.ref === 'string' ? { ref: d.ref } : {}),
          hero: d.hero,
          index: Number.isInteger(d.index) && d.index >= 1 ? d.index : null,
          t: Number.isFinite(d.t) ? Math.round(d.t) : null,
        }));
      }
    }
    if (Array.isArray(c.death_rows)) {
      const valid = c.death_rows.every((r) => r && typeof r === 'object' && typeof r.hero === 'string' && Number.isFinite(r.t));
      if (valid) entry.death_rows = c.death_rows.map((r) => ({ hero: r.hero, t: Math.round(r.t) }));
    }
    if (Array.isArray(c.known_spans)) {
      const valid = c.known_spans.every((sp) => Array.isArray(sp) && sp.length === 2 && Number.isFinite(sp[0]) && Number.isFinite(sp[1]) && sp[0] <= sp[1]);
      if (valid) entry.known_spans = c.known_spans.map(([a, b]) => [Math.round(a), Math.round(b)]);
    }
    if (Array.isArray(c.unknown_heroes) && c.unknown_heroes.every((h) => typeof h === 'string')) {
      entry.unknown_heroes = [...c.unknown_heroes];
    }
    out.push(entry);
  }
  return out;
}
/** The submitted review in an assistant message, or null: what a finished first pass ended on. */
/**
 * How many problems of each kind stand where, the ones that block a review (hard) apart from the notes that do
 * not (soft): { hard: { 'moment@finding': 2 }, soft: { 'quota@fix': 1 } }. Counts only — no text of the review.
 * @param {{ where: string, kind: string, soft?: true }[]} problems
 */
export function problemCounts(problems) {
  const out = { hard: {}, soft: {} };
  for (const p of Array.isArray(problems) ? problems : []) {
    const side = p?.soft ? out.soft : out.hard;
    const key = `${p?.kind}@${p?.where}`;
    side[key] = (side[key] ?? 0) + 1;
  }
  return out;
}

/**
 * Which fields each entry of a submitted `findings` list carried — names only, in the order written — and null
 * for an entry that is not an object. Says what a finding lacked (its `fix`, say) without keeping its words.
 * Null when there is no list.
 */
export function findingShapes(submitted) {
  const list = submitted && typeof submitted === 'object' && !Array.isArray(submitted) ? submitted.findings : null;
  if (!Array.isArray(list)) return null;
  return list.map((f) => (f && typeof f === 'object' && !Array.isArray(f) ? Object.keys(f) : null));
}

function submittedIn(message) {
  const call = message?.tool_calls?.find((c) => c?.function?.name === SUBMIT_REVIEW.name);
  if (!call) return null;
  try { const args = JSON.parse(call.function.arguments); return args && typeof args === 'object' && !Array.isArray(args) ? args : null; } catch { return null; }
}
/**
 * A saved checkpoint, if it is well formed and for this hero, language and opening message.
 */
function usableCheckpoint(cp, opening, hero, lang) {
  const state = (s, requireOpening = true) => s && Array.isArray(s.messages) && s.messages.length > 0 && Array.isArray(s.calls) && s.calls.every((c) => typeof c?.name === 'string')
    && Number.isInteger(s.steps) && Number.isFinite(s.usage?.input) && Number.isFinite(s.usage?.output)
    && (requireOpening ? s.messages[0]?.content === opening : (s.messages[0]?.role === 'user' && typeof s.messages[0]?.content === 'string' && s.messages[0].content.length > 0));
  if (!cp || cp.v !== REVIEW_CHECKPOINT_VERSION || cp.opening !== opening || cp.hero !== hero || cp.lang !== lang) return null;
  if (cp.first != null && !(state(cp.first, true) && submittedIn(cp.first.messages.at(-1)))) return null;
  if (cp.run != null) {
    const compactMidRepair = Boolean(cp.first != null && cp.run.compact === true);
    if (!(state(cp.run, !compactMidRepair) && Number.isInteger(cp.run.tool_count))) return null;
  }
  return cp.first || cp.run ? cp : null;
}

/**
 * What the lookups in a saved conversation answered, in order, as the model read it.
 */
function lookupAnswers(messages) {
  const submitted = new Set(); const out = [];
  for (const m of messages) {
    if (m?.role === 'assistant') for (const c of m.tool_calls ?? []) if (c?.function?.name === SUBMIT_REVIEW.name) submitted.add(c.id);
    if (m?.role === 'tool' && !submitted.has(m.tool_call_id)
      && !/^\{"error":"(tool_budget_spent|invalid_arguments|unknown_tool|not_run|unsupported_facts)"/.test(String(m.content))
      && !/^\{"duplicate_of":[^,]+,"tool":/.test(String(m.content))) out.push(String(m.content));
  }
  return out;
}

/**
 * Run the investigation and return a verified review.
 * Optional local-only `playerHistory` (DSH-first, ADR-003) is injected strictly behind 3 isolation walls:
 *   1. `history:<matchId>:<metric>` ref namespace;
 *   2. strictly excluded from current-match `verifyReview` `sources()`;
 *   3. dedicated demarcated cross-game prompt slot with zero prior LLM prose.
 * @param {{ complete: Function, trace?: any, degradedMatch?: any, hero: string, lang?: string, playerTrends?: any, playerHistory?: any, match?: any, signal?: AbortSignal, onEvent?: (e: object) => void, maxSteps?: number, maxToolCalls?: number, checkpoint?: any, onCheckpoint?: (c: object) => void, translate?: boolean, compactRepair?: boolean, structuredSlots?: boolean, webSearch?: (args: any) => Promise<object>, now?: () => number }} o
 */
export async function runDeepReview({ complete, trace = null, degradedMatch = null, hero, lang, playerTrends = null, playerHistory = null, match = null, signal, onEvent, maxSteps, maxToolCalls, checkpoint = null, onCheckpoint = null, translate = false, compactRepair, structuredSlots, webSearch, now = Date.now }) {
  const isDegraded = Boolean(!trace && degradedMatch);
  const kit = isDegraded
    ? createDegradedToolkit(degradedMatch, hero, { lang, webSearch })
    : reviewToolkit({ trace, hero, lang, match, webSearch });
  if (!kit) {
    return {
      status: 'unknown_hero',
      heroes: isDegraded ? degradedHeroes(degradedMatch).map((h) => h.hero) : (trace?.heroes ?? []).map((h) => h.key),
    };
  }
  const { seat, language, context } = kit;
  const rosterHeroes = isDegraded ? kit.rosterHeroes : trace.heroes;
  const resolvedMatchId = isDegraded ? kit.matchId : trace.match_id;
  const maxToolChars = AGENT_DEFAULTS.maxToolChars;
  const useStructuredSlots = shouldUseStructuredSlots({ structuredSlots });
  const baseSystem = isDegraded ? `${deepReviewSystem(language)}${degradedSystemAddendum(language)}` : deepReviewSystem(language);
  const base = {
    complete,
    system: useStructuredSlots ? `${baseSystem}${STRUCTURED_SLOT_PROMPT_ADDENDUM}` : baseSystem,
    tools: [...kit.tools, useStructuredSlots ? SUBMIT_REVIEW_WITH_SLOTS : SUBMIT_REVIEW],
    signal,
    onEvent,
    maxSteps,
    maxToolCalls,
    maxToolChars,
    runTool: kit.runTool,
    isFinal: (call) => call.name === SUBMIT_REVIEW.name,
    finalTools: [SUBMIT_REVIEW.name],
  };
  let steps = 0;
  const stageUsages = [];
  const stages = {};
  const stageEntry = (u, s, tc, tr) => ({ ...u, steps: s, tool_calls: tc, truncation_retries: tr });
  // How long each stage that ran took in this process, in ms (`stage_ms`, beside the tokens in `usage.stages`). A
  // stage taken up from a checkpoint ran partly or wholly in an earlier process whose time is not kept: null —
  // unknown — never the part measured here.
  const stageMs = {};
  const took = (began, whole = true) => (whole && Number.isFinite(began) ? Math.max(0, Math.round(now() - began)) : null);

  const matchBrief = isDegraded
    ? buildDegradedMatchBrief(degradedMatch, seat.key, language)
    : buildMatchBrief(trace, seat.key, kit.ctx);
  const linkedTrace = !isDegraded && trace ? linkHeroNames(trace) : null;
  const currentRole = linkedTrace ? roleFromReplay(linkedTrace, seat.key, match) : null;
  const currentRoleGroup = currentRole?.kind === 'core' || currentRole?.kind === 'support'
    ? currentRole.kind
    : (linkedTrace ? inferRoleGroup(linkedTrace, seat.key, match) : null);
  const currentPatch = gamePatch(resolvedMatchId, isDegraded ? degradedMatch : match);
  const trendsCtx = trendsPromptContext(playerTrends, {
    currentRole: currentRole?.kind ? currentRole : currentRoleGroup,
    currentPatch,
  });
  const openingPayload = {
    ...context,
    ...(matchBrief ? { match_brief: matchBrief } : {}),
    ...(trendsCtx ? { recent_player_trends: trendsCtx } : {}),
  };
  // Isolation Wall #3: local-first cross-match history sits in its own demarcated slot AFTER `openingPayload`
  // (never inside `context`, never in `sources()`, and unconditionally stripped of prior LLM prose).
  const historySlot = playerHistoryPromptBlock(playerHistory, {
    currentMatchId: resolvedMatchId,
    currentRoleGroup,
  });
  const opening = `Review this game for the player on ${seat.key}.\n${JSON.stringify(openingPayload)}${historySlot}`;
  let from = usableCheckpoint(checkpoint, opening, seat.key, language);
  const again = async (calls) => { const out = []; for (const c of calls) { let result; if (c.name === WEB_SEARCH_TOOL.name) { out.push({ name: c.name, args: c.args ?? {}, result: { tool: 'web_search', not_asked_again: true } }); continue; } try { result = await kit.runTool(c.name, c.args ?? {}); } catch { result = { error: 'tool_failed' }; } out.push({ name: c.name, args: c.args ?? {}, result }); } return out; };
  const pack = (s) => ({
    messages: s.messages,
    calls: s.transcript.map((t) => ({ name: t.name, args: t.args })),
    steps: s.steps,
    truncation_retries: s.truncation_retries ?? 0,
    duplicate_tool_calls: s.duplicate_tool_calls ?? 0,
    usage: s.usage,
  });
  const save = (first, run) => onCheckpoint?.({ v: REVIEW_CHECKPOINT_VERSION, hero: seat.key, lang: language, opening, first, run });
  let firstAgain = null; let runAgain = null;
  if (from) {
    firstAgain = from.first ? await again(from.first.calls) : null;
    runAgain = from.run ? await again(from.run.calls) : null;
    const same = (t, answers) => t.length === answers.length && t.every((x, i) => x.name === WEB_SEARCH_TOOL.name || toolContent(x.result, maxToolChars) === answers[i]);
    const firstAnswers = from.first ? lookupAnswers(from.first.messages) : [];
    const runAnswerOffset = from.run?.compact ? 0 : firstAnswers.length;
    if ((from.first && !same(firstAgain, firstAnswers)) || (from.run && !same(runAgain, lookupAnswers(from.run.messages).slice(runAnswerOffset)))) from = null;
  }
  if (from) kit.spendSearches([...(from.first?.calls ?? []), ...(from.run?.calls ?? [])].filter((c) => c.name === WEB_SEARCH_TOOL.name).length);
  const resumed = (s) => ({
    steps: s.steps,
    calls: s.tool_count,
    truncation_retries: s.truncation_retries ?? 0,
    duplicate_tool_calls: s.duplicate_tool_calls ?? 0,
    usage: s.usage,
    transcript: runAgain,
  });
  if (from) onEvent?.({ type: 'resumed', tools: [...(from.first?.calls ?? []), ...(from.run?.calls ?? [])] });

  let first;
  const firstWhole = !from;
  const firstBegan = now();
  if (from?.first) {
    first = {
      status: 'final',
      final: submittedIn(from.first.messages.at(-1)),
      messages: from.first.messages,
      transcript: firstAgain,
      steps: from.first.steps,
      truncation_retries: from.first.truncation_retries ?? 0,
      duplicate_tool_calls: from.first.duplicate_tool_calls ?? 0,
      usage: normalizeStepUsage(from.first.usage),
    };
  } else {
    first = await runAgent({
      ...base,
      messages: from?.run ? from.run.messages : [{ role: 'user', content: opening }],
      ...(from?.run ? { resume: resumed(from.run) } : {}),
      onCheckpoint: (s) => save(null, { ...pack(s), tool_count: s.calls }),
    });
  }
  const firstUsage = normalizeStepUsage(first.usage);
  steps += first.steps;
  stageUsages.push(firstUsage);
  stages.first = stageEntry(firstUsage, first.steps, first.transcript.length, first.truncation_retries ?? 0);
  stageMs.first = took(firstBegan, firstWhole);
  if (first.status !== 'final') {
    const status = first.status === 'budget' ? 'budget' : first.status === 'truncated' ? 'output_cap' : 'no_review';
    const detail = typeof first.text === 'string' && first.text.trim() ? first.text.trim().slice(0, 400) : null;
    const total = mergeUsages(stageUsages);
    return {
      status,
      steps,
      repair_rounds: 0,
      truncation_retries: first.truncation_retries ?? 0,
      duplicate_tool_calls: first.duplicate_tool_calls ?? 0,
      usage_source: total.source,
      usage: { ...total, stages },
      transcript: first.transcript,
      ...(detail ? { detail } : {}),
    };
  }
  // What the model submitted, with advice it gave as an entry of its own put back into its finding (rejoinSplitFindings).
  // `submittedAt`: where each finding stood in the submission the model still has before it (null: nothing moved).
  let rejoinedFixes = 0; let submittedAt = null;
  const asReviewObj = (v) => {
    const out = rejoinSplitFindings(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    rejoinedFixes = out.rejoined; submittedAt = out.submittedAt;
    return out.review;
  };
  let review = asReviewObj(first.final); let transcript = first.transcript;
  const sources = () => [context, ...(matchBrief ? [matchBrief] : []), ...(trendsCtx ? [trendsCtx] : []), ...visibleResultsOf(transcript).filter((r) => !isWebSearchResult(r) && !isWikiReferenceResult(r))];
  const kbSources = () => visibleResultsOf(transcript).filter((r) => isKbVerifiedSource(r));
  let check = verifyReview(review, sources(), [], { requireStructure: true, lang: language, kbSources: kbSources(), maxToolChars });
  const firstProblems = check.problems;
  // The first draft as it was submitted, kept beside the result: what the check said of it is only worth reading
  // with the draft itself (an evaluation keeps both; the site keeps the counts and the shapes).
  // `raw`: only when the submission was not valid JSON and had to be repaired — the text as the model wrote it.
  const draftOf = (run) => ({ submitted: run.final ?? null, ...(run.final_repaired ? { args_repaired: true, raw: run.final_raw ?? null } : {}) });
  const firstDraft = { ...draftOf(first), problems: firstProblems };
  let repairDraft = null;
  let repaired = false;
  let second = null;
  if (!check.hardOk) {
    repaired = true;
    const lastCall = first.messages.at(-1).tool_calls.find((c) => c.function.name === SUBMIT_REVIEW.name);
    const done = pack(first);
    const midRepair = from?.first && from.run ? from.run : null;
    if (!midRepair) save(done, null);
    const useCompactRepair = midRepair ? Boolean(midRepair.compact) : shouldUseCompactRepair(compactRepair);
    // Full-history repair addresses findings by their place in the original submission; compact repair sends the rejoined `review`.
    const nth = (i) => (useCompactRepair ? i : (submittedAt?.[i] ?? i)) + 1;
    const placeOf = (p) => (
      p.where === 'findings' ? 'findings'
        : p.where === 'game_plan' ? 'game_plan'
          : p.where === 'blueprint' ? `draft_blueprint.${BLUEPRINT_TEXTS[p.index] ?? (p.index === BLUEPRINT_TEXTS.length ? 'my_team_roles' : 'enemy_roles')}`
            : p.where === 'blueprint_step' ? `draft_blueprint.teamfight_steps[${p.index}]`
              : p.where === 'blueprint_my_role' ? `draft_blueprint.my_team_roles[${p.index}]`
                : p.where === 'blueprint_enemy_role' ? `draft_blueprint.enemy_roles[${p.index}]`
                  : p.where === 'plan' ? `game_plan.${PLAN_TEXTS[p.index]}`
                    : p.where === 'plan_evidence' ? `game_plan.evidence ${p.index + 1}`
                      : p.where === 'plan_tempo' ? `game_plan.tempo_check[${p.index}]`
                        : p.where === 'plan_tempo_evidence' ? `game_plan.tempo_check[${p.index}], evidence ${(p.item ?? 0) + 1}`
                          : p.where === 'highlight' ? `highlight ${p.index + 1}`
                            : p.where === 'highlight_headline' ? `highlight ${p.index + 1}, headline`
                              : p.where === 'finding_headline' ? `finding ${nth(p.index)}, headline`
                                : p.where === 'actions' ? `finding ${nth(p.index)}, actions`
                                  : p.where === 'finding_action' ? (p.item == null ? `finding ${nth(p.index)}, actions` : `finding ${nth(p.index)}, action ${p.item + 1}`)
                                  : p.where === 'highlight_evidence' ? `highlight ${p.index + 1}, evidence ${(p.item ?? 0) + 1}`
                                    : p.where === 'finding' ? `finding ${nth(p.index)}`
                                      : p.where === 'title' ? `finding ${nth(p.index)}, title`
                                        : `${p.where}${p.where === 'verdict' || p.where === 'whole_review' ? '' : ` ${p.index + 1}`}`
    );
    const repairSources = sources();
    const formatProblem = (p) => {
      const suggested = p.kind === 'moment' ? suggestChildRefs(p, repairSources, check.refs) : [];
      // Only where the cited summary's own children do not answer it: one hint a problem.
      const atClock = p.kind === 'moment' && !suggested.length ? recordsAtClock(p, check.refs) : [];
      const why = p.kind === 'missing' && p.where === 'title'
        ? 'this finding has no title: give it a heading of a few words'
        : p.kind === 'missing'
          ? `this required field (${p.text}) is missing or empty: fill it completely`
          : p.kind === 'structure' && (p.where === 'blueprint_my_role' || p.where === 'blueprint_enemy_role')
            ? `this draft_blueprint hero entry (${p.text}) is invalid, duplicated, or on the wrong team: use each hero key from the right team once`
            : p.kind === 'language' && language !== 'zh'
              ? 'write this in the language of the rest of the review; translate any Chinese wiki terms and avoid Chinese characters or punctuation'
              : REPAIR_HELP[p.kind];
      return {
        in: placeOf(p),
        text: p.text,
        why,
        ...(suggested.length ? { suggested_refs: suggested } : {}),
        ...(atClock.length ? { records_at_this_clock: atClock } : {}),
      };
    };
    const firstSteps = first.steps ?? 0;
    const firstCalls = first.transcript.length + (first.duplicate_tool_calls ?? 0);
    const repairMaxSteps = Math.min(6, Math.max(1, (base.maxSteps ?? AGENT_DEFAULTS.maxSteps) - firstSteps));
    const repairMaxToolCalls = Math.min(10, Math.max(1, (base.maxToolCalls ?? AGENT_DEFAULTS.maxToolCalls) - firstCalls));
    const formattedProblems = check.problems.map(formatProblem);
    const repairMessages = midRepair
      ? midRepair.messages
      : useCompactRepair
        ? buildCompactRepairMessages({
            hero: seat.key,
            language,
            firstDraft: review,
            problems: check.problems,
            formattedProblems,
            sources: repairSources,
          })
        : [...first.messages, ...first.messages.at(-1).tool_calls.map((c) => ({
            role: 'tool',
            tool_call_id: c.id,
            content: c === lastCall
              ? JSON.stringify({ error: 'unsupported_facts', detail: 'Look each one up with a tool, or rewrite the sentence without it, then call submit_review again with the whole review.', problems: formattedProblems })
              : JSON.stringify({ error: 'not_run' }),
          }))];
    const repairBegan = now();
    second = await runAgent({
      ...base,
      maxSteps: repairMaxSteps,
      maxToolCalls: repairMaxToolCalls,
      ...(midRepair ? { resume: resumed(midRepair) } : {}),
      onCheckpoint: (s) => save(done, { ...pack(s), tool_count: s.calls, ...(useCompactRepair ? { compact: true } : {}) }),
      messages: repairMessages,
    });
    const secondUsage = normalizeStepUsage(second.usage);
    steps += second.steps;
    stageUsages.push(secondUsage);
    stages.repair = { ...stageEntry(secondUsage, second.steps, second.transcript.length, second.truncation_retries ?? 0), repair_mode: useCompactRepair ? 'compact' : 'full' };
    stageMs.repair = took(repairBegan, !midRepair);
    if (second.status === 'final') { repairDraft = draftOf(second); review = asReviewObj(second.final); transcript = [...transcript, ...second.transcript]; check = verifyReview(review, sources(), [], { requireStructure: true, lang: language, kbSources: kbSources(), maxToolChars }); }
  }

  const bad = (where) => (where === 'finding' ? check.unsupported.findings : new Set(check.problems.filter((p) => p.where === where && !p.soft).map((p) => p.index)));
  const badBlindSpots = bad('blind_spots');
  const holds = (f, i) => (f && typeof f === 'object' && Array.isArray(f.evidence) ? { ...f, evidence: f.evidence.filter((_, j) => !check.unsupported.evidence.get(i)?.has(j)) } : f);
  const fmtClock = (t) => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(Math.trunc(t)) / 60)}:${String(Math.abs(Math.trunc(t)) % 60).padStart(2, '0')}`;
  const resolvedReview = check.materializedReview ?? review;
  const allowedPatchItems = kit?.ctx?.patchItems ? new Set(Object.keys(kit.ctx.patchItems)) : null;
  const rawFindings = Array.isArray(resolvedReview.findings) ? resolvedReview.findings : [];
  const findings = rawFindings
    .map((f, i) => ({ f: holds(f, i), i }))
    .filter(({ f, i }) => f && typeof f === 'object' && !bad('finding').has(i))
    .slice(0, MAX_FINDINGS)
    .map(({ f, i }) => {
      const actions = actionsOf(f.actions, check.problems, i, allowedPatchItems);
      return {
        title: headingOf(f),
        claim: typeof f.claim === 'string' ? f.claim : '',
        // The card's big figure, when the check found it in the records this card's evidence cites — else none.
        ...(check.headlines.findings.has(i) && figureOf(f.headline) ? { headline: figureOf(f.headline) } : {}),
        actions,
        evidence: (Array.isArray(f.evidence) ? f.evidence : [])
          .filter((e) => e && typeof e === 'object')
          .map((e) => {
            const at = check.refs.get(e.refs?.[0])?.at;
            return {
              refs: Array.isArray(e.refs) ? e.refs : [],
              ...(at == null ? {} : { clock: fmtClock(at) }),
              fact: typeof e.fact === 'string' ? e.fact : '',
              ...(Array.isArray(e.rendered_slots) && e.rendered_slots.length ? { rendered_slots: e.rendered_slots } : {}),
            };
          }),
      };
    });
  const story = storyOf(resolvedReview.story, check.problems, check.refs);
  const highlights = highlightsOf(resolvedReview.highlights, check.problems, check.refs, check.headlines.highlights);
  const gamePlan = planOf(resolvedReview.game_plan, check.problems, check.refs);
  const rawVerdict = bad('verdict').size ? '' : (typeof resolvedReview.verdict === 'string' ? resolvedReview.verdict : '');
  const verdict = rawVerdict.trim() ? rawVerdict : (findings[0]?.title ?? story[0]?.title ?? highlights[0]?.title ?? gamePlan?.why ?? '');
  const myTeamSet = new Set(rosterHeroes.filter((h) => h.team === seat.team).map((h) => h.key));
  const enemySet = new Set(rosterHeroes.filter((h) => h.team !== seat.team).map((h) => h.key));
  const draftBlueprint = blueprintOf(resolvedReview.draft_blueprint, check.problems, { heroNames: context.hero_names, teams: { myTeam: myTeamSet, enemy: enemySet } });
  const rawBlindSpots = Array.isArray(resolvedReview.blind_spots)
    ? resolvedReview.blind_spots.filter((s, i) => typeof s === 'string' && !badBlindSpots.has(i))
    : [];
  const mergedBlindSpots = isDegraded
    ? [...new Set([...DEGRADED_BLIND_SPOTS(language), ...rawBlindSpots])]
    : rawBlindSpots;
  // A line that names a cited summary's rows by their clock gets those rows' records (rowRefs.js).
  const primary = attachRowRefs(nameHeroes({
    schema: DEEP_REVIEW_SCHEMA,
    prompt_version: DEEP_REVIEW_PROMPT_VERSION,
    ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
    match_id: resolvedMatchId,
    hero: seat.key,
    lang: language,
    data_patch: kit.patch,
    verdict,
    ...(story.length ? { story } : {}),
    highlights,
    findings,
    ...(draftBlueprint ? { draft_blueprint: draftBlueprint } : {}),
    blind_spots: mergedBlindSpots,
    ...(gamePlan ? { game_plan: gamePlan } : {}),
  }, context.hero_names, context.place_names), check.refs);
  // Flexible agent-first review acceptance (v154+): requires a verified verdict plus at least one
  // evidence-backed body section (findings, causal story beats, highlights, tempo_check, or backed game_plan).
  const hasSubstance = findings.length > 0
    || story.length > 0
    || highlights.length > 0
    || (Array.isArray(gamePlan?.tempo_check) && gamePlan.tempo_check.length > 0)
    || (Boolean(gamePlan?.why?.trim()) && Array.isArray(gamePlan?.evidence) && gamePlan.evidence.length > 0);
  const ok = Boolean(primary.verdict.trim()) && hasSubstance;
  const reviews = { [language]: primary };
  if (translate && ok && !signal?.aborted) {
    const translateBegan = now();
    const tr = await translateReview({ complete, review: primary, sourceLang: language, trace: isDegraded ? { match_id: resolvedMatchId, heroes: rosterHeroes } : trace, sources: sources(), kbSources: kbSources(), signal, onEvent });
    if (isDegraded) {
      for (const [trLang, trRev] of Object.entries(tr.reviews ?? {})) {
        if (trRev && typeof trRev === 'object') {
          tr.reviews[trLang] = {
            ...trRev,
            source_mode: DEGRADED_SOURCE_MODE,
            blind_spots: [...new Set([...DEGRADED_BLIND_SPOTS(trLang), ...(Array.isArray(trRev.blind_spots) ? trRev.blind_spots : [])])],
          };
        }
      }
    }
    Object.assign(reviews, tr.reviews);
    if ((tr.steps ?? 0) > 0) {
      const trUsage = normalizeStepUsage(tr.usage);
      stageUsages.push(trUsage);
      stages.translate = stageEntry(trUsage, tr.steps, 0, 0);
      stageMs.translate = took(translateBegan);
    }
  }
  const total = mergeUsages(stageUsages);
  const allTranscript = [...first.transcript, ...(Array.isArray(second?.transcript) ? second.transcript : [])];
  const resolveBaselineEvidence = (ref) => (
    isDegraded
      ? resolveDegradedRef(degradedMatch, ref, { hero: seat.key, lang: language, includeGaps: true })
      : resolveRef(trace, ref, { hero: seat.key, lang: language, match, includeGaps: true })
  );
  const baselineSnapshot = ok
    ? extractBaselineSnapshot(transcript, {
      matchBrief,
      patch: kit.patch,
      review: primary,
      resolveEvidence: resolveBaselineEvidence,
    })
    : null;
  return {
    status: ok ? 'ok' : 'unverified',
    ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
    review: primary,
    reviews,
    ...(baselineSnapshot ? { baseline_snapshot: baselineSnapshot } : {}),
    verification: {
      repaired,
      first_pass_problems: firstProblems.length,
      // The same count by kind and place, hard apart from soft; and what is left on the review that ships.
      first_pass: problemCounts(firstProblems),
      residual: problemCounts(check.problems),
      // The fields of each finding as submitted, first draft and (when there was one) the repaired draft.
      shapes: { first: findingShapes(firstDraft.submitted), ...(repairDraft ? { repair: findingShapes(repairDraft.submitted) } : {}) },
      // A submission that was not valid JSON and was read after a repair (absent: none seen — a first draft taken
      // up again from a checkpoint does not say).
      ...(firstDraft.args_repaired || repairDraft?.args_repaired ? { args_repaired: true } : {}),
      dropped: rawFindings.length - findings.length,
      // Advice the model gave as an entry of its own, put back into its finding (absent: none was).
      ...(rejoinedFixes ? { rejoined_fixes: rejoinedFixes } : {}),
      problems: check.problems,
      ...(check.slotStats?.attempted || useStructuredSlots ? { structured_slots: { enabled: useStructuredSlots, ...(check.slotStats ?? { attempted: 0, resolved: 0, failed: 0 }) } } : {}),
      ...(gamePlan ? {} : { game_plan_missing: planGapOf(resolvedReview.game_plan, check.problems, check.refs) ?? 'dropped' }),
    },
    dropped_findings: rawFindings.filter((_, i) => bad('finding').has(i)),
    first_draft: firstDraft,
    ...(repairDraft ? { repair_draft: repairDraft } : {}),
    tool_calls: transcript.map((t) => ({ name: t.name, args: t.args })),
    // Every answer the model got, both rounds, whether or not the repaired review was taken (#538 review): the
    // verification sources stay as they are.
    tool_stats: toolStats(allTranscript),
    tool_call_log: allTranscript.map((t) => summarizeToolCall(t, maxToolChars)),
    steps,
    stage_ms: stageMs,
    repair_rounds: repaired ? 1 : 0,
    truncation_retries: (first.truncation_retries ?? 0) + (second?.truncation_retries ?? 0),
    duplicate_tool_calls: (first.duplicate_tool_calls ?? 0) + (second?.duplicate_tool_calls ?? 0),
    usage_source: total.source,
    usage: { ...total, stages },
  };
}
