/**
 * Scoring a finished deep review without a model.
 *
 * verifyReview (deepReview.js) checks that a review states only what the tools returned. It does not say
 * whether the review is about the right things, whether a reader can take it in, or whether two runs on the
 * same game agree. This module measures those, from the stored review alone:
 *
 * - style: how many times and numbers a sentence carries, English words left in a review written in Chinese,
 *   how long the verdict is;
 * - logic: whether each rule rests on more than one moment of this game, and whether the review calls the
 *   same matchup both favoured and unfavoured;
 * - rubric (when a person has written one for the game, evals/reviews/): whether the findings say what the
 *   rubric says they must, say nothing it rules out, look at the fight the game turned on, and put the
 *   course of the game down to a reason the rubric accepts;
 * - stability: over several reviews of one game, how often they agree on that reason and on what the first
 *   finding rests on.
 *
 * Pure: no IO, no clock, no model. A rubric is a judgment written down; everything else is counting.
 */
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { factProse, numberInRecords, timeInSet } from './review/verify.js';
import {
  BLUEPRINT_TEXTS,
  NUMBERS_PER_SENTENCE,
  englishWords,
  isMechanicalQuota,
  pastSightClaims,
  sentenceFacts,
  sightClaims,
  statedFacts,
} from './deepReview.js';

export const RUBRIC_SCHEMA = 'dota2.ai/review-rubric@1';
/** A sentence with more times and numbers than this is counted as dense: the check's own number, so the eval and the repair round count alike. */
export { NUMBERS_PER_SENTENCE };
/** A stated time counts as a rubric's time when it is within this many seconds of it. */
const CLOCK_SLACK = 20;
/** Known-sample window around a death for `hero_track` / `replay_query { mode: "track" }` coverage. */
const TRACK_SLACK = 5;
const DEATH_REF_RE = /^death:([a-z0-9_]+):(\d+)(?::w\d{1,2})?$/;
const LOG_DEATH_REF_RE = /^log:death:\d+$/;
const CJK = /[\u3400-\u9fff]/;
const CJK_PUNCT = /[，。、；：（）【】《》「」『』]/;
const CJK_LEAK_TOKEN = /[\u3400-\u9fff，。、；：（）【】《》「」『』]+/g;
const PLAN_TEXTS = ['against_your_plan', 'window', 'strengths', 'line_ups', 'course', 'your_part', 'why'];

const str = (v) => (typeof v === 'string' && v.trim() ? v : null);
const listOf = (v) => (Array.isArray(v) ? v : []);

/**
 * Value coverage, not a verdict on meaning (#623). Each mention gets one vote. Only a surviving
 * evidence item's own record can back it, even if the verifier allowed a shared match-wide fact.
 * Save counts, never the map of records. Without that run's map the measurement is unknown.
 */
export function claimSupportOf(findings, refs) {
  if (!Array.isArray(findings) || !(refs instanceof Map)) return null;
  const out = { numbers: 0, supported_numbers: 0, clocks: 0, supported_clocks: 0 };
  for (const f of findings) {
    const records = listOf(f?.evidence).flatMap((e) => listOf(e?.refs)).map((key) => refs.get(key)).filter(Boolean);
    const { times, numbers } = statedFacts(factProse(f?.claim));
    for (const t of times) {
      out.clocks++;
      if (records.some((r) => timeInSet(r.times, t))) out.supported_clocks++;
    }
    for (const n of numbers) {
      if (n.shorthand) continue;
      out.numbers++;
      // A record ID or a duration alone does not establish a count. Summary records expose
      // their own totals in numbers, separately from the child records.
      const supported = records.some((r) => n.counted && !n.seconds && !n.percent && !n.decimal && r.scope !== 'summary'
        ? r.counts.has(n.value)
        : numberInRecords(r.numbers, n, r.shares, r.durations));
      if (supported) out.supported_numbers++;
    }
  }
  return out;
}

function validClaimCounts(row) {
  const valid = (hits, total) => Number.isSafeInteger(total) && Number.isSafeInteger(hits) && hits >= 0 && hits <= total;
  return valid(row?.supported_numbers, row?.numbers) && valid(row?.supported_clocks, row?.clocks) ? row : null;
}

function claimSummary(scores) {
  const measured = scores.map((s) => s.claim_support).filter(Boolean);
  const total = (key) => measured.length ? measured.reduce((sum, r) => sum + r[key], 0) : null;
  const numbers = total('numbers'), clocks = total('clocks');
  const supportedNumbers = total('supported_numbers'), supportedClocks = total('supported_clocks');
  return {
    claim_support_reviews: measured.length,
    claim_numbers: numbers, claim_supported_numbers: supportedNumbers,
    claim_clocks: clocks, claim_supported_clocks: supportedClocks,
    claim_local_support_rate: measured.length ? share(supportedNumbers + supportedClocks, numbers + clocks) : null,
  };
}
const seconds = (clock) => { const m = String(clock).match(/^(-)?(\d{1,3}):([0-5]\d)$/); return m ? (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null; };
const fmtClock = (t) => {
  const s = Math.abs(Math.trunc(t));
  return `${t < 0 ? '-' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
function parseTimeSec(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const c = seconds(s);
  if (c != null) return c;
  const n = Number(s);
  return s !== '' && Number.isFinite(n) ? Math.round(n) : null;
}
function parsePositiveInt(raw) {
  if (typeof raw === 'number') return Number.isInteger(raw) && raw >= 1 ? raw : null;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isInteger(n) && n >= 1 ? n : null;
  }
  return null;
}
function canonicalHeroId(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith('illusion:')) return trimmed.toLowerCase();
  const h = heroByKey(trimmed);
  if (h) return h.internalSlug;
  return trimmed.toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
}
function sameHero(a, b) {
  const ca = canonicalHeroId(a);
  const cb = canonicalHeroId(b);
  return ca != null && cb != null && ca === cb;
}

/** A stored review ({ review, verification, … }) or the review itself. */
export const reviewOf = (stored) => (stored && typeof stored === 'object' && stored.review && typeof stored.review === 'object' ? stored.review : stored);

/**
 * Every piece of prose in a review, with where it stands. `layer` is 'top' for what the reader is meant to
 * take away (verdict, each finding's title, claim, rule and fix), 'evidence' for the cited facts, and 'story'
 * for the rest (mainline, game plan, what went well, blind spots).
 * @returns {{ where: string, index: number, layer: 'top' | 'evidence' | 'story', text: string }[]}
 */
export function reviewTexts(stored) {
  const r = reviewOf(stored) ?? {};
  const out = [];
  const add = (where, index, layer, text) => { if (str(text)) out.push({ where, index, layer, text }); };
  add('verdict', 0, 'top', r.verdict);
  listOf(r.highlights).forEach((h, i) => {
    add('highlight', i, 'story', h?.title); add('highlight', i, 'story', h?.detail);
    // A card's big figure is read with the rest (its words, its clocks) on a layer of its own: a number standing alone is not a dense sentence.
    add('highlight_headline', i, 'figure', h?.headline?.value); add('highlight_headline', i, 'figure', h?.headline?.label);
    listOf(h?.evidence).forEach((e) => add('highlight_evidence', i, 'evidence', e?.fact));
  });
  listOf(r.chapters).forEach((c, i) => {
    add('chapter', i, 'story', c?.title); add('chapter', i, 'story', c?.analysis);
    listOf(c?.evidence).forEach((e) => add('chapter_evidence', i, 'evidence', e?.fact));
  });
  listOf(r.findings).forEach((f, i) => {
    add('title', i, 'top', f?.title); add('claim', i, 'top', f?.claim); add('fix', i, 'top', f?.fix);
    add('finding_headline', i, 'figure', f?.headline?.value); add('finding_headline', i, 'figure', f?.headline?.label);
    add('rule', i, 'top', f?.rule?.when); add('rule', i, 'top', f?.rule?.do); add('rule', i, 'top', f?.rule?.this_game);
    listOf(f?.actions).forEach((a) => {
      add('finding_action', i, 'top', a?.when);
      add('finding_action', i, 'top', a?.do);
      add('finding_action', i, 'top', a?.why);
    });
    listOf(f?.evidence).forEach((e) => add('evidence', i, 'evidence', e?.fact));
  });
  listOf(r.mainline).forEach((t, i) => add('mainline', i, 'story', t));
  PLAN_TEXTS.forEach((k, i) => add('plan', i, 'story', r.game_plan?.[k]));
  listOf(r.game_plan?.tempo_check).forEach((t, i) => {
    add('plan_tempo', i, 'story', t?.should);
    add('plan_tempo', i, 'story', t?.actual);
    listOf(t?.evidence).forEach((e) => add('plan_tempo_evidence', i, 'evidence', e?.fact));
  });
  listOf(r.game_plan?.evidence).forEach((e, i) => add('plan_evidence', i, 'evidence', e?.fact));
  listOf(r.did_well).forEach((t, i) => add('did_well', i, 'story', t));
  listOf(r.blind_spots).forEach((t, i) => add('blind_spots', i, 'story', t));
  if (r.draft_blueprint && typeof r.draft_blueprint === 'object' && !Array.isArray(r.draft_blueprint)) {
    for (const k of BLUEPRINT_TEXTS) add(`blueprint_${k}`, 0, 'story', r.draft_blueprint[k]);
    listOf(r.draft_blueprint.my_team_roles).forEach((item, i) => add('blueprint_my_role', i, 'story', item?.job));
    listOf(r.draft_blueprint.enemy_roles).forEach((item, i) => add('blueprint_enemy_role', i, 'story', item?.job));
    listOf(r.draft_blueprint.teamfight_steps).forEach((step, i) => add('blueprint_step', i, 'story', step));
  }
  return out;
}

function density(texts) {
  const counts = texts.flatMap((t) => sentenceFacts(t.text)).map((s) => s.facts);
  const n = counts.length;
  return {
    sentences: n,
    dense: counts.filter((c) => c > NUMBERS_PER_SENTENCE).length,
    most: n ? Math.max(...counts) : 0,
    mean: n ? Math.round((counts.reduce((a, c) => a + c, 0) / n) * 10) / 10 : 0,
  };
}

/**
 * How the review reads: the verdict's length, the whole text's length, how dense the top layer and the whole
 * review are (sentences, how many are dense, the most in one sentence, the mean), and the English words left in.
 * `english` is null for a review that was not asked for in Chinese (`lang`): its words are not leaks.
 */
export function styleOf(stored) {
  const texts = reviewTexts(stored);
  const verdict = str(reviewOf(stored)?.verdict) ?? '';
  // The language the review was asked for decides: one asked for in Chinese that came back in English is all
  // leak, and an English or Russian one that quotes a Chinese name or punctuation is not a Chinese review.
  // Only a record without `lang` (none is stored that way; a bare object in a test may be) is judged by what it is written in.
  const asked = reviewOf(stored)?.lang;
  const chinese = asked === 'zh' || (asked !== 'en' && asked !== 'ru' && asked !== 'es' && CJK.test(verdict + texts.filter((t) => t.where === 'claim').map((t) => t.text).join('')));
  let english = null;
  if (chinese) {
    const found = []; let inTexts = 0;
    for (const t of texts) {
      const words = englishWords(t.text);
      if (words.length) inTexts += 1;
      found.push(...words);
    }
    english = { words: found.length, texts: inTexts, examples: [...new Set(found)].slice(0, 8) };
  }
  const allText = texts.map((t) => t.text).join('\n');
  const cjkInNonZh = !chinese && (CJK.test(allText) || CJK_PUNCT.test(allText));
  const cjkLeaks = cjkInNonZh
    ? [...new Set(texts.flatMap((t) => t.text.match(CJK_LEAK_TOKEN) ?? []))].slice(0, 8)
    : [];
  return {
    verdict_chars: [...verdict].length,
    chars: texts.reduce((a, t) => a + [...t.text].length, 0),
    top: density(texts.filter((t) => t.layer === 'top')),
    all: density(texts),
    english,
    cjk_in_non_zh: cjkInNonZh,
    cjk_leaks: cjkLeaks,
  };
}

const FAVOURED = /(?:对位|对线|matchup)[^。.；;\n]{0,24}(?:占优|优势|favou?red|favou?rable)|(?:占优|优势)[^。.；;\n]{0,6}对位/gi;
const UNFAVOURED = /劣势对位|(?:对位|matchup)[^。.；;\n]{0,24}(?:劣势|unfavou?red|unfavou?rable)/gi;
const ONLY_ONCE = /只有\s*(?:1|一)\s*次|仅\s*(?:1|一)\s*次|\bonly\s+(?:one|1|once)\b/i;

/**
 * What a rule rests on in this game: the count its check was made from (`check.baseline`), else the number of
 * moments its `this_game` names. A rule from one moment is a story, not a habit.
 */
function ruleSupport(f) {
  const rule = f?.rule;
  // A finding for a one-off fight or single-moment decision may intentionally omit `rule` (P1-5): do not score it as thin.
  if (rule == null) return { has_rule: false, support: 0, thin: false, says_only_once: false };
  if (!str(rule.when) || !str(rule.do)) return { has_rule: false, support: 0, thin: true, says_only_once: false };
  const seen = str(rule.this_game) ?? '';
  const moments = new Set(statedFacts(seen).times).size;
  const support = Math.max(moments, Number.isInteger(rule.check?.baseline) ? rule.check.baseline : 0);
  return { has_rule: true, support, thin: support < 2, says_only_once: ONLY_ONCE.test(seen) };
}

/**
 * Whether the review holds together.
 * `matchup_both_ways` lists a sentence that calls a matchup favoured and one that calls a matchup unfavoured:
 * they may be about different enemies or different measures (the lane, the whole game), so it is something
 * to look at, not an error.
 */
export function logicOf(stored) {
  const r = reviewOf(stored) ?? {};
  const findings = listOf(r.findings);
  const rules = findings.map(ruleSupport);
  const texts = reviewTexts(stored).filter((t) => t.layer !== 'evidence');
  const pick = (re) => texts.flatMap((t) => sentenceFacts(t.text).map((x) => x.sentence)).filter((s) => { re.lastIndex = 0; return re.test(s) && !(re === FAVOURED && /劣势|unfavou?r/i.test(s)); });
  const favoured = pick(FAVOURED); const unfavoured = pick(UNFAVOURED);
  return {
    findings: findings.length,
    rules,
    thin_rules: rules.filter((x) => x.thin).length,
    rules_that_say_only_once: rules.filter((x) => x.says_only_once).length,
    matchup_both_ways: favoured.length && unfavoured.length ? { favoured: favoured[0].slice(0, 120), unfavoured: unfavoured[0].slice(0, 120) } : null,
  };
}

/** Everything a finding says, as one text, and the game times it names (its evidence clocks and every time in its prose). */
function findingView(f) {
  const ev = listOf(f?.evidence);
  const actionTexts = listOf(f?.actions).flatMap((a) => [a?.when, a?.do, a?.why]);
  const text = [f?.title, f?.claim, f?.fix, ...actionTexts, f?.rule?.when, f?.rule?.do, f?.rule?.this_game, ...ev.map((e) => e?.fact)].filter(str).join('\n');
  const refs = ev.flatMap((e) => listOf(e?.refs)).filter((x) => typeof x === 'string');
  const times = [...ev.map((e) => e?.clock), ...statedFacts(text).times].map(seconds).filter((t) => t != null);
  return { text, refs, times };
}

const anyTerm = (text, terms) => !Array.isArray(terms) || !terms.length || terms.some((t) => typeof t === 'string' && t && text.toLowerCase().includes(t.toLowerCase()));
const termsFor = (group, lang) => (group && typeof group === 'object' && !Array.isArray(group) ? group[lang] ?? group.en ?? null : group ?? null);

/**
 * Does `view` say what a rubric point asks for?
 * - `any.refs`: one of the view's evidence refs is one of these, or continues one of them past a colon
 *   ("death:tidehunter:1" is that record and "death:tidehunter:1:w20", never "death:tidehunter:10"; write
 *   "cast:beastmaster:primal_roar:" to mean every cast); `any.clocks`: one of its times is within `any.within` seconds (default 20)
 *   of one of these. With both given, either is enough. Without `any`, where it stands is not asked.
 * - `terms` and `and_terms`: the text names one word of each list (per language: { zh: […], en: […] }).
 */
function says(point, view, lang) {
  const any = point?.any;
  let anchored = true;
  if (any && (Array.isArray(any.refs) || Array.isArray(any.clocks))) {
    const byRef = (any.refs ?? []).filter((p) => typeof p === 'string' && p).some((p) => view.refs.some((r) => r === p || r.startsWith(p.endsWith(':') ? p : `${p}:`)));
    const slack = Number.isFinite(any.within) ? any.within : CLOCK_SLACK;
    const byClock = (any.clocks ?? []).map(seconds).filter((t) => t != null).some((t) => view.times.some((x) => Math.abs(x - t) <= slack));
    anchored = byRef || byClock;
  }
  // `unless_pattern`: a sentence of the view that matches it takes the point back (9091400302: "attacks → armor first,
  // disarm or physical immunity" names Halberd, but behind armor).
  if (typeof point?.unless_pattern === 'string') {
    let re = null; try { re = new RegExp(point.unless_pattern, 'i'); } catch { re = null; }
    if (re && view.text.split(/[。！？.!?\n]/).some((sentence) => re.test(sentence))) return false;
  }
  const extraAll = Array.isArray(point?.all_terms)
    ? point.all_terms.every((group) => anyTerm(view.text, termsFor(group, lang)))
    : true;
  return anchored && anyTerm(view.text, termsFor(point?.terms, lang)) && anyTerm(view.text, termsFor(point?.and_terms, lang)) && extraAll;
}

/** How far outside a rubric's cause window a link's time may stand and still be about it (a stretch's edge). */
const CAUSE_SLACK = 60;
const WHOSE_OF_REASON = { your_play: 'me', team_play: 'team', enemy_play: 'enemy', line_ups: 'draft' };

/**
 * Whether the story names the game's main cause (#437 P5). The rubric's `story_cause`: { id, says, from, to (seconds),
 * terms, whose? }, the window the game was lost in and the words that name what lost it; `whose` defaults to the
 * rubric's accepted main_reason read as story owners (your_play → me, team_play → team, …).
 * - cause_named: a story link, chapter, or (for older reviews) mainline line with a time inside the window
 *   (CAUSE_SLACK) that names a term — comparable across prompt versions;
 * - story_ok: a story link that does and whose `whose` is an accepted one; or for chapter-based reviews without
 *   `story` (v84+), a chapter that names the cause inside the window while `game_plan.main_reason` maps to an
 *   accepted `whose`. False for pre-story mainline-only reviews.
 * A story row has had two shapes. The first (#452) is { phase, what_changed, because, whose }. The one a review has
 * now is a beat, { clock?, title, detail, evidence }: it is read as a chapter is — its own text and its evidence —
 * and, having no owner of its own, is owned by `game_plan.main_reason`.
 * Both null when the rubric has no story_cause.
 */
function storyCauseOf(r, rubric, lang) {
  const c = rubric?.story_cause;
  if (!c || !Number.isFinite(c.from) || !Number.isFinite(c.to)) return { story_ok: null, cause_named: null };
  const inWindow = (times) => times.some((t) => t >= c.from - CAUSE_SLACK && t <= c.to + CAUSE_SLACK);
  const named = (text, times) => inWindow(times) && anyTerm(text, termsFor(c.terms, lang));
  const timesOf = (text, clocks = []) => [...statedFacts(text).times, ...clocks].map(seconds).filter((t) => t != null);
  const links = listOf(r.story).filter((l) => l && typeof l === 'object');
  const isBeat = (l) => Boolean(str(l.title) || str(l.detail));
  const linkText = (l) => (isBeat(l)
    ? [l.clock, l.title, l.detail, ...listOf(l.evidence).map((e) => e?.fact)]
    : [l.phase, l.what_changed, l.because]).filter(str).join('\n');
  const hits = links.filter((l) => named(linkText(l), timesOf(linkText(l), listOf(l.evidence).map((e) => e?.clock))));
  const whose = Array.isArray(c.whose) ? c.whose : listOf(rubric.main_reason).map((k) => WHOSE_OF_REASON[k]).filter(Boolean);
  const reasonAccepted = whose.includes(WHOSE_OF_REASON[r.game_plan?.main_reason]);
  const lines = links.length ? [] : listOf(r.mainline).filter(str);
  const chapters = listOf(r.chapters).filter((ch) => ch && typeof ch === 'object');
  const chapterHit = chapters.some((ch) => {
    const text = [ch.title, ch.analysis, ...listOf(ch.evidence).map((e) => e?.fact)].filter(str).join('\n');
    return named(text, timesOf(text, listOf(ch.evidence).map((e) => e?.clock)));
  });
  const tempoRows = listOf(r.game_plan?.tempo_check).filter((tc) => tc && typeof tc === 'object');
  const tempoHit = tempoRows.some((tc) => {
    const text = [tc.should, tc.actual, ...listOf(tc.evidence).map((e) => e?.fact)].filter(str).join('\n');
    return named(text, timesOf(text, listOf(tc.evidence).map((e) => e?.clock)));
  });
  const spineHit = chapterHit || tempoHit;
  const spineAttributed = !links.length && spineHit && reasonAccepted;
  return {
    cause_named: hits.length > 0 || spineHit || lines.some((t) => named(t, timesOf(t))),
    story_ok: hits.some((l) => (isBeat(l) ? reasonAccepted : whose.includes(l.whose))) || spineAttributed,
  };
}

function parseKeyDeath(raw) {
  if (typeof raw === 'string') {
    const sec = parseTimeSec(raw);
    return sec != null ? { label: raw.trim(), sec, index: null } : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const sec = Math.round(raw);
    return { label: fmtClock(sec), sec, index: null };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const sec = parseTimeSec(raw.t) ?? parseTimeSec(raw.clock);
  const index = parsePositiveInt(raw.index);
  if (sec == null && index == null) return null;
  const clockLabel = typeof raw.clock === 'string' && raw.clock.trim()
    ? raw.clock.trim()
    : sec != null ? fmtClock(sec) : null;
  const label = clockLabel && index != null
    ? `${clockLabel} (#${index})`
    : clockLabel ?? `#${index}`;
  return { label, sec, index };
}

function matchDeathsOpened(list, kd, heroSlug) {
  let ambiguous = false;
  for (const d of list) {
    if (!d || typeof d !== 'object') { ambiguous = true; continue; }
    if (heroSlug && (typeof d.hero !== 'string' || !sameHero(d.hero, heroSlug))) continue;
    const dIdx = parsePositiveInt(d.index);
    const dSec = Number.isFinite(d.t) ? Math.round(d.t) : null;
    if (kd.index != null && dIdx != null) {
      if (dIdx === kd.index) return 'yes';
      continue;
    }
    if (kd.index == null && kd.sec != null) {
      if (dSec != null) {
        if (Math.abs(dSec - kd.sec) <= CLOCK_SLACK) return 'yes';
        continue;
      }
      ambiguous = true;
      continue;
    }
    if (kd.index != null && kd.sec == null) {
      if (dIdx == null) ambiguous = true;
      continue;
    }
    if (dSec != null) {
      if (Math.abs(dSec - kd.sec) <= CLOCK_SLACK) return 'yes';
    } else {
      ambiguous = true;
    }
  }
  return ambiguous ? 'unknown' : 'no';
}

function couldTargetDeath(c, args, kd, heroSlug) {
  if (c.name === 'death_context') {
    if (args.index == null) return false;
    if (heroSlug && args.hero && !sameHero(args.hero, heroSlug)) return false;
    const reqIdx = parsePositiveInt(args.index);
    return kd.index == null || reqIdx == null || reqIdx === kd.index;
  }
  if (c.name === 'replay_query' && args.mode === 'ref') {
    const refStr = typeof args.ref === 'string' ? args.ref.trim() : '';
    const m = DEATH_REF_RE.exec(refStr);
    if (m) return (!heroSlug || sameHero(m[1], heroSlug)) && (kd.index == null || Number(m[2]) === kd.index);
    return LOG_DEATH_REF_RE.test(refStr);
  }
  if ((c.name === 'replay_query' && args.mode === 'log') || c.name === 'combat_log') {
    const allowsDeath = !Array.isArray(args.kinds) || args.kinds.length === 0 || args.kinds.includes('death');
    if (!allowsDeath) return false;
    if (kd.sec == null) return true;
    const from = Number.isFinite(c.from) ? c.from : parseTimeSec(args.from);
    const to = Number.isFinite(c.to) ? c.to : parseTimeSec(args.to);
    return from == null || to == null || (from <= kd.sec + CLOCK_SLACK && to >= kd.sec - CLOCK_SLACK);
  }
  if (c.name === 'fight_timeline') {
    if (kd.sec == null) return true;
    const from = Number.isFinite(c.from) ? c.from : parseTimeSec(args.from);
    const to = Number.isFinite(c.to) ? c.to : parseTimeSec(args.to);
    return from == null || to == null || (from <= kd.sec + CLOCK_SLACK && to >= kd.sec - CLOCK_SLACK);
  }
  if ((c.name === 'replay_query' && args.mode === 'track') || c.name === 'hero_track') {
    const trackHero = typeof c.hero === 'string' ? c.hero : args.hero;
    if (heroSlug && trackHero && !sameHero(trackHero, heroSlug)) return false;
    if (kd.sec == null) return true;
    const from = Number.isFinite(c.from) ? c.from : parseTimeSec(args.from);
    const to = Number.isFinite(c.to) ? c.to : parseTimeSec(args.to);
    return from == null || to == null || (from <= kd.sec + TRACK_SLACK && to >= kd.sec - TRACK_SLACK);
  }
  if (c.name === 'game_state') {
    if (kd.sec == null) return true;
    const atSec = Number.isFinite(c.at_sec) ? c.at_sec : parseTimeSec(args.at);
    return atSec == null || Math.abs(atSec - kd.sec) <= CLOCK_SLACK;
  }
  if (c.name === 'replay_query' && typeof args.mode !== 'string') return true;
  return false;
}

/**
 * Three-valued check ('yes' | 'unknown' | 'no') of whether one tool call examined `kd`.
 * Trusts only returned coverage facts recorded in `tool_call_log`; missing coverage,
 * truncated answers, sample gaps, or legacy logs without `ok`/mappings stay `'unknown'`.
 */
function callExaminesDeath(c, kd, heroSlug) {
  if (!c || typeof c !== 'object' || Array.isArray(c) || typeof c.name !== 'string' || !c.name) return 'unknown';
  const args = c.args && typeof c.args === 'object' && !Array.isArray(c.args) ? c.args : {};
  if (c.ok === false) return 'no';
  if (typeof c.ok !== 'boolean') return couldTargetDeath(c, args, kd, heroSlug) ? 'unknown' : 'no';

  if (c.name === 'death_context') {
    if (args.index == null) return 'no';
    const reqIdx = parsePositiveInt(args.index);
    if (c.cut === true) {
      return (!heroSlug || !args.hero || sameHero(args.hero, heroSlug)) && (kd.index == null || reqIdx == null || reqIdx === kd.index)
        ? 'unknown'
        : 'no';
    }
    if (Array.isArray(c.deaths_opened)) return matchDeathsOpened(c.deaths_opened, kd, heroSlug);
    if (heroSlug && (!args.hero || !sameHero(args.hero, heroSlug))) return 'no';
    if (kd.index != null && reqIdx != null) return reqIdx === kd.index ? 'yes' : 'no';
    return 'unknown';
  }

  if (c.name === 'replay_query' && args.mode === 'ref') {
    const refStr = typeof args.ref === 'string' ? args.ref.trim() : '';
    const deathMatch = DEATH_REF_RE.exec(refStr);
    const isLogDeath = LOG_DEATH_REF_RE.test(refStr);
    if (c.cut === true) {
      if (deathMatch && (!heroSlug || sameHero(deathMatch[1], heroSlug)) && (kd.index == null || Number(deathMatch[2]) === kd.index)) return 'unknown';
      if (isLogDeath) return 'unknown';
      return 'no';
    }
    if (Array.isArray(c.deaths_opened)) return matchDeathsOpened(c.deaths_opened, kd, heroSlug);
    if (Array.isArray(c.death_rows)) {
      const validDeathRows = c.death_rows.every((row) => row && typeof row === 'object' && typeof row.hero === 'string' && Number.isFinite(row.t));
      if (!validDeathRows) return 'unknown';
      if (kd.sec != null && c.death_rows.some((row) => (!heroSlug || sameHero(row.hero, heroSlug)) && Math.abs(row.t - kd.sec) <= CLOCK_SLACK)) return 'yes';
      if (kd.sec == null && kd.index != null && c.death_rows.some((row) => !heroSlug || sameHero(row.hero, heroSlug))) return 'unknown';
      return 'no';
    }
    if (deathMatch) {
      if (heroSlug && !sameHero(deathMatch[1], heroSlug)) return 'no';
      if (kd.index != null) return Number(deathMatch[2]) === kd.index ? 'yes' : 'no';
      return 'unknown';
    }
    return isLogDeath ? 'unknown' : 'no';
  }

  if ((c.name === 'replay_query' && args.mode === 'log') || c.name === 'combat_log') {
    const validDeathRows = Array.isArray(c.death_rows)
      && c.death_rows.every((row) => row && typeof row === 'object' && typeof row.hero === 'string' && Number.isFinite(row.t));
    if (c.cut !== true && validDeathRows) {
      if (kd.sec != null && c.death_rows.some((row) => (!heroSlug || sameHero(row.hero, heroSlug)) && Math.abs(row.t - kd.sec) <= CLOCK_SLACK)) return 'yes';
      if (kd.sec == null && kd.index != null && c.death_rows.some((row) => !heroSlug || sameHero(row.hero, heroSlug))) return 'unknown';
    }
    const allowsDeath = !Array.isArray(args.kinds) || args.kinds.length === 0 || args.kinds.includes('death');
    if (!allowsDeath) return 'no';
    const from = Number.isFinite(c.from) ? c.from : parseTimeSec(args.from);
    const to = Number.isFinite(c.to) ? c.to : parseTimeSec(args.to);
    const covers = kd.sec == null ? true : (from == null || to == null || (from <= kd.sec + CLOCK_SLACK && to >= kd.sec - CLOCK_SLACK));
    if (covers && (c.cut === true || c.truncated === true || c.has_death_gap === true || !validDeathRows)) return 'unknown';
    return 'no';
  }

  if (c.name === 'fight_timeline') {
    const validDeathRows = Array.isArray(c.death_rows)
      && c.death_rows.every((row) => row && typeof row === 'object' && typeof row.hero === 'string' && Number.isFinite(row.t));
    if (c.cut !== true && validDeathRows) {
      if (kd.sec != null && c.death_rows.some((row) => (!heroSlug || sameHero(row.hero, heroSlug)) && Math.abs(row.t - kd.sec) <= CLOCK_SLACK)) return 'yes';
      if (kd.sec == null && kd.index != null && c.death_rows.some((row) => !heroSlug || sameHero(row.hero, heroSlug))) return 'unknown';
    }
    const from = Number.isFinite(c.from) ? c.from : parseTimeSec(args.from);
    const to = Number.isFinite(c.to) ? c.to : parseTimeSec(args.to);
    const covers = kd.sec == null ? true : (from == null || to == null || (from <= kd.sec + CLOCK_SLACK && to >= kd.sec - CLOCK_SLACK));
    if (covers && (c.cut === true || c.truncated === true || !validDeathRows)) return 'unknown';
    return 'no';
  }

  if ((c.name === 'replay_query' && args.mode === 'track') || c.name === 'hero_track') {
    const trackHero = typeof c.hero === 'string' ? c.hero : args.hero;
    if (heroSlug && (!trackHero || !sameHero(trackHero, heroSlug))) return 'no';
    const validSpans = Array.isArray(c.known_spans)
      && c.known_spans.every((sp) => Array.isArray(sp) && sp.length === 2 && Number.isFinite(sp[0]) && Number.isFinite(sp[1]) && sp[0] <= sp[1]);
    if (kd.sec == null) {
      if (c.cut !== true && validSpans && c.known_spans.length === 0 && c.has_sample_gap !== true) return 'no';
      return 'unknown';
    }
    if (c.cut !== true && validSpans) {
      const hit = c.known_spans.some((sp) => sp[1] >= kd.sec - TRACK_SLACK && sp[0] <= kd.sec + TRACK_SLACK);
      if (hit) return 'yes';
    }
    const from = Number.isFinite(c.from) ? c.from : parseTimeSec(args.from);
    const to = Number.isFinite(c.to) ? c.to : parseTimeSec(args.to);
    const covers = from == null || to == null || (to >= kd.sec - TRACK_SLACK && from <= kd.sec + TRACK_SLACK);
    if (covers && (c.cut === true || c.has_sample_gap === true || !validSpans)) return 'unknown';
    return 'no';
  }

  if (c.name === 'game_state') {
    if (kd.sec == null) return 'unknown';
    const atSec = Number.isFinite(c.at_sec) ? c.at_sec : parseTimeSec(args.at);
    if (atSec == null) return 'unknown';
    if (Math.abs(atSec - kd.sec) > CLOCK_SLACK) return 'no';
    const validUnknownHeroes = Array.isArray(c.unknown_heroes) && c.unknown_heroes.every((h) => typeof h === 'string');
    if (c.cut === true || !validUnknownHeroes) return 'unknown';
    const heroUnknown = heroSlug ? c.unknown_heroes.some((h) => sameHero(h, heroSlug)) : c.unknown_heroes.length > 0;
    return heroUnknown ? 'unknown' : 'yes';
  }

  return 'no';
}

function deathRefIndicesOf(refs, heroSlug) {
  const out = new Set();
  for (const ref of listOf(refs)) {
    const m = typeof ref === 'string' ? DEATH_REF_RE.exec(ref) : null;
    if (m && (!heroSlug || sameHero(m[1], heroSlug))) out.add(Number(m[2]));
  }
  return out;
}

function reviewExaminesDeath(r, whole, kd, heroSlug) {
  const byReviewRef = kd.index != null && whole.refs.some((ref) => {
    const m = typeof ref === 'string' ? DEATH_REF_RE.exec(ref) : null;
    return Boolean(m && (!heroSlug || sameHero(m[1], heroSlug)) && Number(m[2]) === kd.index);
  });
  if (byReviewRef) return true;
  if (kd.sec == null) return false;
  if (kd.index == null) return whole.times.some((t) => Math.abs(t - kd.sec) <= CLOCK_SLACK);

  // When a rubric specifies BOTH an index and a clock, preserve explicit death-index disambiguation:
  // a nearby timestamp attached solely to a conflicting `death:<hero>:<other>` ref must not satisfy `kd.index`.
  const timesInText = (parts) => statedFacts(parts.filter(str).join('\n')).times.map(seconds).filter((t) => t != null);
  const evItems = (ev) => listOf(ev).filter((e) => e && typeof e === 'object').map((e) => {
    const evClock = seconds(e.clock);
    return {
      deathIndices: deathRefIndicesOf(e.refs, heroSlug),
      times: [...(evClock != null ? [evClock] : []), ...timesInText([e.fact])],
    };
  });
  const units = [
    ...listOf(r.findings).filter((f) => f && typeof f === 'object').map((f) => ({
      proseTimes: timesInText([f.title, f.claim, f.fix, ...listOf(f.actions).flatMap((a) => [a?.when, a?.do, a?.why]), f.rule?.when, f.rule?.do, f.rule?.this_game]),
      evidence: evItems(f.evidence),
    })),
    ...listOf(r.highlights).filter((h) => h && typeof h === 'object').map((h) => ({
      proseTimes: timesInText([h.title, h.detail]),
      evidence: evItems(h.evidence),
    })),
    ...listOf(r.chapters).filter((c) => c && typeof c === 'object').map((c) => ({
      proseTimes: timesInText([c.title, c.analysis]),
      evidence: evItems(c.evidence),
    })),
    ...listOf(r.game_plan?.tempo_check).filter((tc) => tc && typeof tc === 'object').map((tc) => ({
      proseTimes: timesInText([tc.should, tc.actual]),
      evidence: evItems(tc.evidence),
    })),
    ...listOf(r.story).filter((l) => l && typeof l === 'object').map((l) => ({
      proseTimes: timesInText([l.phase, l.what_changed, l.because]),
      evidence: evItems(l.evidence),
    })),
    ...(r.game_plan && typeof r.game_plan === 'object' && !Array.isArray(r.game_plan) ? [{
      proseTimes: timesInText(PLAN_TEXTS.map((k) => r.game_plan[k])),
      evidence: evItems(r.game_plan.evidence),
    }] : []),
  ];

  const conflictingTimes = [];
  for (const u of units) {
    const unitDeathIndices = new Set();
    const unitConflictingTimes = [];
    for (const e of u.evidence) {
      for (const idx of e.deathIndices) unitDeathIndices.add(idx);
      if (e.deathIndices.size > 0 && !e.deathIndices.has(kd.index)) {
        unitConflictingTimes.push(...e.times);
      }
    }
    const isConflictingTime = (t) => unitConflictingTimes.some((ct) => Math.abs(t - ct) <= 2);
    let hasNonConflictingEvidenceNear = false;
    for (const e of u.evidence) {
      if (e.deathIndices.size > 0 && !e.deathIndices.has(kd.index)) continue;
      if (e.times.some((t) => Math.abs(t - kd.sec) <= CLOCK_SLACK && !isConflictingTime(t))) {
        hasNonConflictingEvidenceNear = true;
        return true;
      }
    }
    conflictingTimes.push(...unitConflictingTimes);
    const proseNear = u.proseTimes.some((t) => Math.abs(t - kd.sec) <= CLOCK_SLACK);
    const unitConflicts = unitDeathIndices.size > 0 && !unitDeathIndices.has(kd.index) && !hasNonConflictingEvidenceNear;
    if (unitConflicts) {
      conflictingTimes.push(...u.proseTimes);
      continue;
    }
    if (proseNear) return true;
  }

  const standaloneTimes = timesInText([
    r.verdict,
    ...listOf(r.mainline),
    ...listOf(r.did_well),
    ...listOf(r.blind_spots),
  ]);
  return standaloneTimes.some((t) => Math.abs(t - kd.sec) <= CLOCK_SLACK && !conflictingTimes.some((ct) => Math.abs(t - ct) <= 2));
}

function keyDeathsOf(stored, r, whole, rubric) {
  if (!Array.isArray(rubric?.key_deaths) || !rubric.key_deaths.length) return null;
  const parsed = rubric.key_deaths.map(parseKeyDeath).filter(Boolean);
  if (!parsed.length) return null;
  const heroSlug = canonicalHeroId(r.hero ?? rubric.hero);
  const callLog = Array.isArray(stored?.tool_call_log)
    ? stored.tool_call_log
    : Array.isArray(stored?.tool_calls)
      ? stored.tool_calls
      : null;

  const items = parsed.map((kd) => {
    if (reviewExaminesDeath(r, whole, kd, heroSlug)) return { label: kd.label, examined: true, by: 'review' };
    if (callLog == null) return { label: kd.label, examined: null, by: null };
    let sawUnknown = false;
    for (const c of callLog) {
      const v = callExaminesDeath(c, kd, heroSlug);
      if (v === 'yes') return { label: kd.label, examined: true, by: 'tool' };
      if (v === 'unknown') sawUnknown = true;
    }
    return { label: kd.label, examined: sawUnknown ? null : false, by: null };
  });

  // Without the review's tool log only "examined" can be told, never "not examined": the review's verdict is unknown
  // (null) so it stays out of the rate — else a run without logs scores 1 against a logged run's real rate.
  const examined = callLog == null
    ? null
    : items.some((x) => x.examined === false)
      ? false
      : items.every((x) => x.examined === true)
        ? true
        : null;
  return { key_deaths: items, key_deaths_examined: examined };
}

/**
 * A review against the rubric of its game.
 * @param {any} stored
 * @param {any} rubric  { schema, match_id, hero, status, must_hit?: [{ id, says, weight?, where?, any?, terms?, and_terms? }], lead_any?: string[], lead_also?: [{ id, says, why, any?, terms?, and_terms? }], must_praise?: [{ id, says, weight?, where?, any?, terms?, and_terms? }], max_findings?: number, must_not?: [{ id, says, terms?, pattern? }], turning_fight?: { fight?, from, to }, key_deaths?: (string | number | { clock?: string, t?: number, index?: number })[], main_reason?: string[], story_cause?: { id, says, from, to, terms, whose? } }
 */
export function rubricOf(stored, rubric) {
  const r = reviewOf(stored) ?? {};
  const lang = r.lang === 'zh' ? 'zh' : r.lang === 'ru' ? 'ru' : r.lang === 'es' ? 'es' : 'en';
  const views = listOf(r.findings).map(findingView);
  const highlightViews = listOf(r.highlights).filter((h) => h && typeof h === 'object').map((h) => {
    const ev = listOf(h.evidence);
    const text = [h.title, h.detail, ...ev.map((e) => e?.fact)].filter(str).join('\n');
    const refs = ev.flatMap((e) => listOf(e?.refs)).filter((x) => typeof x === 'string');
    const times = [...ev.map((e) => e?.clock), ...statedFacts(text).times].map(seconds).filter((t) => t != null);
    return { text, refs, times };
  });
  const praiseViews = [
    ...highlightViews,
    ...listOf(r.did_well).filter(str).map((text) => ({ text, refs: [], times: statedFacts(text).times.map(seconds).filter((t) => t != null) })),
  ];
  const all = reviewTexts(stored);
  const extraEvidenceClocks = [
    ...listOf(r.chapters).flatMap((c) => listOf(c?.evidence).map((e) => e?.clock)),
    ...listOf(r.story).flatMap((l) => listOf(l?.evidence).map((e) => e?.clock)),
    ...listOf(r.game_plan?.evidence).map((e) => e?.clock),
    ...listOf(r.game_plan?.tempo_check).flatMap((tc) => listOf(tc?.evidence).map((e) => e?.clock)),
  ].map(seconds).filter((t) => t != null);
  const whole = {
    text: all.map((t) => t.text).join('\n'),
    refs: [
      ...views.flatMap((v) => v.refs),
      ...highlightViews.flatMap((v) => v.refs),
      ...listOf(r.chapters).flatMap((c) => listOf(c?.evidence).flatMap((e) => listOf(e?.refs))),
      ...listOf(r.story).flatMap((l) => listOf(l?.evidence).flatMap((e) => listOf(e?.refs))),
      ...listOf(r.game_plan?.evidence).flatMap((e) => listOf(e?.refs)),
      ...listOf(r.game_plan?.tempo_check).flatMap((tc) => listOf(tc?.evidence).flatMap((e) => listOf(e?.refs))),
    ],
    times: [
      ...views.flatMap((v) => v.times),
      ...highlightViews.flatMap((v) => v.times),
      ...extraEvidenceClocks,
      ...statedFacts(all.map((t) => t.text).join('\n')).times.map(seconds).filter((t) => t != null),
    ],
  };
  const mustHit = (rubric?.must_hit ?? []).map((p) => {
    const i = views.findIndex((v) => says(p, v, lang));
    const hit = i >= 0 || (p.where === 'review' && says(p, whole, lang));
    return { id: p.id, hit, finding: i >= 0 ? i + 1 : null };
  });
  const weightOf = (list, id) => { const w = (list ?? []).find((p) => p.id === id)?.weight; return Number.isFinite(w) && w > 0 ? w : 1; };
  const weight = mustHit.reduce((a, p) => a + weightOf(rubric?.must_hit, p.id), 0);
  const hitWeight = mustHit.filter((p) => p.hit).reduce((a, p) => a + weightOf(rubric?.must_hit, p.id), 0);

  // One-sided wins (#361): what the player did well (`did_well`), and an upper bound on how many findings are made.
  const hasPraise = Array.isArray(rubric?.must_praise) && rubric.must_praise.length > 0;
  const mustPraise = hasPraise ? rubric.must_praise.map((p) => {
    const i = praiseViews.findIndex((v) => says(p, v, lang));
    const hit = i >= 0 || (p.where === 'review' && says(p, whole, lang));
    return { id: p.id, hit, item: i >= 0 ? i + 1 : null };
  }) : null;
  const praiseWeight = mustPraise ? mustPraise.reduce((a, p) => a + weightOf(rubric.must_praise, p.id), 0) : 0;
  const praiseHitWeight = mustPraise ? mustPraise.filter((p) => p.hit).reduce((a, p) => a + weightOf(rubric.must_praise, p.id), 0) : 0;
  const hasMaxFindings = Number.isInteger(rubric?.max_findings) && rubric.max_findings >= 0;

  const mustNot = [];
  for (const p of rubric?.must_not ?? []) {
    const terms = termsFor(p.terms, lang);
    let found = null;
    if (typeof p.pattern === 'string') { try { found = whole.text.match(new RegExp(p.pattern, 'i'))?.[0] ?? null; } catch { found = null; } }
    if (!found && Array.isArray(terms)) found = terms.find((t) => typeof t === 'string' && t && whole.text.toLowerCase().includes(t.toLowerCase())) ?? null;
    if (found) mustNot.push({ id: p.id, text: found.slice(0, 80), ...(p.hard === true ? { hard: true } : {}) });
  }
  const turn = rubric?.turning_fight;
  const turning = turn && Number.isFinite(turn.from) && Number.isFinite(turn.to)
    ? views.some((v) => v.times.some((t) => t >= turn.from - CLOCK_SLACK && t <= turn.to + CLOCK_SLACK) || (Number.isInteger(turn.fight) && v.refs.some((x) => x === `fight:${turn.fight}` || new RegExp(`^fights:[a-z_]+:${turn.fight}$`).test(x))))
    : null;
  const reason = r.game_plan?.main_reason;
  // The first finding is what the page shows as the game's one lesson. `lead_any` lists the must_hit points the
  // rubric accepts there: a review can say the right things and still lead with the wrong one. null when the
  // rubric does not say; false also for a review with no finding at all.
  const leadIds = Array.isArray(rubric?.lead_any) ? rubric.lead_any.filter((id) => (rubric.must_hit ?? []).some((p) => p.id === id)) : [];
  // `lead_also`: other first findings the rubric accepts as the game's lesson, each with why — points a review need not
  // make (they are not in the hit rate), but that are as good a lead as a lead_any one when it does.
  const leadAlso = Array.isArray(rubric?.lead_also) ? rubric.lead_also.filter((p) => p && typeof p.id === 'string') : [];
  const lead = (leadIds.length || leadAlso.length) && views.length
    ? leadIds.find((id) => says(rubric.must_hit.find((p) => p.id === id), views[0], lang)) ?? leadAlso.find((p) => says(p, views[0], lang))?.id ?? null
    : null;
  // `tracked`: what a rubric reports without judging (Eul's named against Ursa): said anywhere in the review.
  const tracked = Array.isArray(rubric?.tracked) && rubric.tracked.length
    ? Object.fromEntries(rubric.tracked.filter((p) => p && typeof p.id === 'string').map((p) => [p.id, says({ ...p, any: null }, whole, lang)]))
    : null;
  const keyDeaths = keyDeathsOf(stored, r, whole, rubric);
  return {
    status: rubric?.status === 'approved' ? 'approved' : 'draft',
    must_hit: mustHit, hit_weight: hitWeight, weight, hit_rate: weight ? Math.round((hitWeight / weight) * 100) / 100 : null,
    ...(hasPraise ? { must_praise: mustPraise, praise_hit_weight: praiseHitWeight, praise_weight: praiseWeight, praise_rate: praiseWeight ? Math.round((praiseHitWeight / praiseWeight) * 100) / 100 : null } : {}),
    ...(hasMaxFindings ? { max_findings: rubric.max_findings, findings_within_max: views.length <= rubric.max_findings } : {}),
    must_not: mustNot,
    ...(tracked ? { tracked } : {}),
    turning_fight_covered: turning,
    ...(keyDeaths ?? {}),
    // Which accepted point the first finding makes, and whether it makes one (null: the rubric names none).
    lead, lead_ok: leadIds.length || leadAlso.length ? lead != null : null,
    main_reason_ok: Array.isArray(rubric?.main_reason) && rubric.main_reason.length && typeof reason === 'string' ? rubric.main_reason.includes(reason) : null,
    ...storyCauseOf(r, rubric, lang),
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

/** Banned mechanical next-game quota / one-sided low-HP KPI phrasing that Coach-First reviews must avoid. */
const MECHANICAL_KPI_PATTERNS = [
  /下一[盘局][^。\n]{0,24}不超过\s*\d+(?:\.\d+)?\s*次/g,
  /死前\s*12\s*秒已不到半血/g,
  /团战之外[^。\n]{0,16}不到半血[^。\n]{0,16}不超过/g,
  /每\s*10\s*分钟(?:死亡|阵亡)不超过\s*\d+(?:\.\d+)?\s*次/g,
  /\bat most\s+\d+(?:\.\d+)?\s+(?:deaths?|casts?)\b/gi,
  /\bdeaths?\s+(?:outside fights\s+)?that began below half health\b/gi,
];

/**
 * Coaching quality signals read from a stored review:
 * concrete evidence-backed highlights, adaptive chapter coverage,
 * and zero mechanical next-game quota leaks.
 */
export function coachOf(stored) {
  const r = reviewOf(stored) ?? {};
  const highlights = listOf(r.highlights).filter((h) => h && typeof h === 'object' && !Array.isArray(h) && Boolean(str(h.title)) && Boolean(str(h.detail)));
  const hasValidEvidence = (ev) => listOf(ev).some((e) => e && typeof e === 'object' && !Array.isArray(e) && Boolean(str(e.fact)) && Array.isArray(e.refs) && e.refs.some((x) => typeof x === 'string' && x.trim()));
  const highlightsWithEvidence = highlights.filter((h) => hasValidEvidence(h.evidence)).length;
  const chapters = listOf(r.chapters).filter((c) => c && typeof c === 'object' && !Array.isArray(c) && Boolean(str(c.title)) && Boolean(str(c.analysis)));
  const chapterTopics = [...new Set(chapters.map((c) => str(c.topic)?.trim()).filter(Boolean))];
  const leaks = [];
  const seen = new Set();
  for (const t of reviewTexts(stored)) {
    for (const re of MECHANICAL_KPI_PATTERNS) {
      re.lastIndex = 0;
      for (const m of t.text.matchAll(re)) {
        const hit = m[0].trim();
        if (hit && !seen.has(hit)) {
          seen.add(hit);
          leaks.push(hit);
          if (leaks.length >= 8) break;
        }
      }
      if (leaks.length >= 8) break;
    }
    if (leaks.length >= 8) break;
  }
  return {
    highlights_count: highlights.length,
    highlights_with_evidence: highlightsWithEvidence,
    highlights_with_evidence_rate: highlights.length > 0 ? round2(highlightsWithEvidence / highlights.length) : null,
    chapters_count: chapters.length,
    chapter_topics: chapterTopics,
    mechanical_kpi_leaks: leaks,
  };
}

/**
 * Efficiency telemetry read from a stored review bundle (`usage`, `latency_ms` / `seconds`, `steps`, `tool_calls`,
 * prefix-cache breakdown, repair stage share, retries, and duplicate tool calls).
 * Unknown / absent telemetry stays strictly `null` (never `0`).
 */
export function efficiencyOf(stored) {
  // Unknown is not false: emptyUsage() / createUsageAccumulator() carry numeric 0 counters with source: null.
  const usageUnknown = stored?.usage_source === null || stored?.usage?.source === null;
  const inp = stored?.usage?.input;
  const out = stored?.usage?.output;
  const inputTokens = !usageUnknown && Number.isFinite(inp) && inp >= 0 ? Math.round(inp) : null;
  const outputTokens = !usageUnknown && Number.isFinite(out) && out >= 0 ? Math.round(out) : null;
  const totalTokens = inputTokens != null && outputTokens != null ? inputTokens + outputTokens : null;
  const rawUncached = stored?.usage?.input_uncached;
  const rawCacheRead = stored?.usage?.cache_read;
  const inputUncached = !usageUnknown && Number.isFinite(rawUncached) && rawUncached >= 0 ? Math.round(rawUncached) : null;
  const cacheRead = !usageUnknown && Number.isFinite(rawCacheRead) && rawCacheRead >= 0 ? Math.round(rawCacheRead) : null;
  const cacheHitRate = cacheRead != null && inputTokens != null && inputTokens > 0
    ? round2(cacheRead / inputTokens)
    : null;
  const nonNegInt = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  const repairRounds = nonNegInt(stored?.repair_rounds);
  const truncationRetries = nonNegInt(stored?.truncation_retries);
  const duplicateToolCalls = nonNegInt(stored?.duplicate_tool_calls);

  const validStageUsage = (st) => Boolean(
    st
    && typeof st === 'object'
    && !Array.isArray(st)
    && st.source !== null
    && Number.isFinite(st.input) && st.input >= 0
    && Number.isFinite(st.output) && st.output >= 0,
  );
  const stages = stored?.usage?.stages && typeof stored.usage.stages === 'object' && !Array.isArray(stored.usage.stages)
    ? stored.usage.stages
    : null;
  let repairTokens = null;
  if (!usageUnknown && stages && validStageUsage(stages.first)) {
    if (stages.repair != null) {
      if (validStageUsage(stages.repair)) {
        repairTokens = Math.round(stages.repair.input + stages.repair.output);
      }
    } else if ((repairRounds == null || repairRounds === 0) && stored?.verification?.repaired !== true) {
      repairTokens = 0;
    }
  }
  const repairTokenShare = repairTokens != null && totalTokens != null && totalTokens > 0
    ? round2(repairTokens / totalTokens)
    : null;

  let latencyMs = null;
  if (Number.isFinite(stored?.latency_ms) && stored.latency_ms >= 0) {
    latencyMs = Math.round(stored.latency_ms);
  } else if (Number.isFinite(stored?.seconds) && stored.seconds >= 0) {
    latencyMs = Math.round(stored.seconds * 1000);
  }
  const steps = nonNegInt(stored?.steps);
  const toolCalls = nonNegInt(stored?.tool_calls)
    ?? (Array.isArray(stored?.tool_calls) ? stored.tool_calls.length : null);
  return {
    total_tokens: totalTokens,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    input_uncached: inputUncached,
    cache_read: cacheRead,
    cache_hit_rate: cacheHitRate,
    repair_tokens: repairTokens,
    repair_token_share: repairTokenShare,
    latency_ms: latencyMs,
    steps,
    tool_calls: toolCalls,
    repair_rounds: repairRounds,
    truncation_retries: truncationRetries,
    duplicate_tool_calls: duplicateToolCalls,
  };
}

/**
 * Quality check for optional post-draft 5v5 matchup blueprint (`draft_blueprint`, v115+).
 * Returns `null` when omitted (historical reviews), or structural/non-mechanical/no-vision checks when present.
 */
export function draftBlueprintOf(stored) {
  const bp = reviewOf(stored)?.draft_blueprint;
  if (bp == null) return null;
  if (typeof bp !== 'object' || Array.isArray(bp)) {
    return { valid: false, complete: false, my_roles: 0, enemy_roles: 0, no_quota: false, no_sight: false };
  }
  const coreVals = BLUEPRINT_TEXTS.map((k) => str(bp[k]));
  const mine = listOf(bp.my_team_roles).filter((x) => x && typeof x === 'object' && str(x.hero) && str(x.job));
  const enemies = listOf(bp.enemy_roles).filter((x) => x && typeof x === 'object' && str(x.hero) && str(x.job));
  const steps = listOf(bp.teamfight_steps).map(str).filter(Boolean);
  const legacyFightPlan = str(bp.teamfight_plan);
  const complete = coreVals.every(Boolean) && mine.length > 0 && enemies.length > 0 && (steps.length >= 2 || Boolean(legacyFightPlan));
  const allTexts = [...coreVals.filter(Boolean), ...(legacyFightPlan ? [legacyFightPlan] : []), ...steps, ...mine.map((x) => str(x.job)), ...enemies.map((x) => str(x.job))].filter(Boolean);
  const noQuota = !allTexts.some((v) => isMechanicalQuota(v));
  const noSight = !BLUEPRINT_TEXTS.some((k) => {
    const v = str(bp[k]);
    return Boolean(v && sightClaims(v).length > 0);
  }) && !(legacyFightPlan && pastSightClaims(legacyFightPlan).length > 0)
    && !steps.some((s) => pastSightClaims(s).length > 0)
    && ![...mine, ...enemies].some((x) => {
      const v = str(x.job);
      return v && sightClaims(v).length > 0;
    });
  return {
    valid: complete && noQuota && noSight,
    complete,
    my_roles: mine.length,
    enemy_roles: enemies.length,
    no_quota: noQuota,
    no_sight: noSight,
  };
}

function referenceLookupStatsFromLog(stored) {
  const callLog = Array.isArray(stored?.tool_call_log)
    ? stored.tool_call_log
    : Array.isArray(stored?.tool_calls)
      ? stored.tool_calls
      : null;
  if (!callLog) return null;

  const byKind = {};
  let hasRefKind = false;
  let wikiCalls = 0;
  let wikiTruncated = 0;
  let wikiTruncatedKnown = 0;
  let wikiPatchMismatch = 0;
  let wikiPatchMismatchKnown = 0;
  let wikiUpstreamEmpty = 0;
  let wikiUpstreamEmptyKnown = 0;

  for (const c of callLog) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
    const toolName = typeof c.name === 'string' && c.name.trim()
      ? c.name.trim()
      : typeof c.tool === 'string' && c.tool.trim()
        ? c.tool.trim()
        : null;
    const args = c.args && typeof c.args === 'object' && !Array.isArray(c.args) ? c.args : {};
    const kind = typeof c.kind === 'string' && c.kind.trim()
      ? c.kind.trim()
      : typeof c.args_kind === 'string' && c.args_kind.trim()
        ? c.args_kind.trim()
        : typeof args.kind === 'string' && args.kind.trim()
          ? args.kind.trim()
          : null;

    const effectiveKind = kind
      ?? (toolName === 'mechanics_lookup'
        ? (args.source === 'wiki' || ['search', 'mechanic', 'table', 'list'].includes(String(args.mode ?? '').toLowerCase()) || args.table != null || args.section != null ? 'wiki' : 'kb')
        : toolName === 'match_baselines'
          ? 'matchup'
          : null);

    if ((toolName === 'reference_lookup' || toolName === 'match_patch_data' || toolName === 'mechanics_lookup' || toolName === 'match_baselines') && effectiveKind) {
      byKind[effectiveKind] = (byKind[effectiveKind] ?? 0) + 1;
      hasRefKind = true;
    }

    const isWikiCall = ((toolName === 'reference_lookup' || toolName === 'mechanics_lookup') && effectiveKind === 'wiki') || toolName === 'wiki_lookup';
    if (isWikiCall) {
      wikiCalls += 1;
      // Unknown is not false: only count an outcome as established when the entry actually
      // recorded a boolean flag for that outcome (historical logs without wiki_* flags stay unknown).
      if (typeof c.wiki_truncated === 'boolean' || typeof c.truncated === 'boolean') {
        wikiTruncatedKnown += 1;
        if (c.wiki_truncated === true || c.truncated === true || c.cut === true) wikiTruncated += 1;
      }
      if (typeof c.wiki_patch_mismatch === 'boolean' || typeof c.patch_mismatch === 'boolean' || typeof c.has_wiki_patch_gap === 'boolean') {
        wikiPatchMismatchKnown += 1;
        if (c.wiki_patch_mismatch === true || c.patch_mismatch === true || c.has_wiki_patch_gap === true) wikiPatchMismatch += 1;
      }
      if (typeof c.wiki_upstream_empty === 'boolean' || typeof c.upstream_empty === 'boolean') {
        wikiUpstreamEmptyKnown += 1;
        if (c.wiki_upstream_empty === true || c.upstream_empty === true) wikiUpstreamEmpty += 1;
      }
    } else {
      if (typeof c.wiki_truncated === 'boolean') {
        wikiTruncatedKnown += 1;
        if (c.wiki_truncated === true) wikiTruncated += 1;
      }
      if (typeof c.wiki_patch_mismatch === 'boolean') {
        wikiPatchMismatchKnown += 1;
        if (c.wiki_patch_mismatch === true) wikiPatchMismatch += 1;
      }
      if (typeof c.wiki_upstream_empty === 'boolean') {
        wikiUpstreamEmptyKnown += 1;
        if (c.wiki_upstream_empty === true) wikiUpstreamEmpty += 1;
      }
    }
  }

  const hasAnyWikiOutcome = wikiTruncatedKnown > 0 || wikiPatchMismatchKnown > 0 || wikiUpstreamEmptyKnown > 0;
  if (!hasRefKind && wikiCalls === 0 && !hasAnyWikiOutcome) return null;
  const reference_lookup_by_kind = hasRefKind
    ? Object.fromEntries(Object.entries(byKind).sort(([a], [b]) => a.localeCompare(b)))
    : null;
  const outcomeCount = (known, count) => {
    if (wikiCalls > 0) return known === wikiCalls ? count : null;
    return known > 0 ? count : null;
  };
  const outTruncated = outcomeCount(wikiTruncatedKnown, wikiTruncated);
  const outPatchMismatch = outcomeCount(wikiPatchMismatchKnown, wikiPatchMismatch);
  const outUpstreamEmpty = outcomeCount(wikiUpstreamEmptyKnown, wikiUpstreamEmpty);
  return {
    ...(reference_lookup_by_kind ? { reference_lookup_by_kind } : {}),
    ...(wikiCalls > 0 || hasRefKind ? { wiki_calls: wikiCalls } : {}),
    ...(outTruncated != null ? { wiki_truncated: outTruncated } : {}),
    ...(outPatchMismatch != null ? { wiki_patch_mismatch: outPatchMismatch } : {}),
    ...(outUpstreamEmpty != null ? { wiki_upstream_empty: outUpstreamEmpty } : {}),
  };
}

function toolErrorsFromLog(stored) {
  const callLog = Array.isArray(stored?.tool_call_log) ? stored.tool_call_log : null;
  if (!callLog) return null;
  if (callLog.length === 0) return { tool_error_count: 0, tool_errors_by_name: {} };
  const byName = {};
  let count = 0;
  for (const c of callLog) {
    if (!c || typeof c !== 'object' || Array.isArray(c) || typeof c.ok !== 'boolean') return null;
    const toolName = typeof c.name === 'string' && c.name.trim()
      ? c.name.trim()
      : typeof c.tool === 'string' && c.tool.trim()
        ? c.tool.trim()
        : null;
    if (!toolName) return null;
    if (c.ok === false) {
      count += 1;
      byName[toolName] = (byName[toolName] ?? 0) + 1;
    }
  }
  return {
    tool_error_count: count,
    tool_errors_by_name: Object.fromEntries(Object.entries(byName).sort(([a], [b]) => a.localeCompare(b))),
  };
}

/**
 * Tool answer size / truncation telemetry written by #538 (`stored.tool_stats`),
 * plus optional `reference_lookup` sub-kind, wiki outcome, and tool error telemetry from `stored.tool_call_log`.
 * Unknown is not false: absent, malformed, or partially corrupted `cut` entries stay `null`
 * so historical or damaged records never dilute truncation rates or averages.
 */
export function toolStatsOf(stored) {
  const rawTs = stored?.tool_stats;
  const ts = rawTs && typeof rawTs === 'object' && !Array.isArray(rawTs) ? rawTs : null;
  const answers = ts && Number.isInteger(ts.answers) && ts.answers >= 0 ? ts.answers : null;
  const largest = ts && Number.isFinite(ts.largest) && ts.largest >= 0 ? Math.round(ts.largest) : null;
  const charsTotal = ts && Number.isFinite(ts.chars_total) && ts.chars_total >= 0 ? Math.round(ts.chars_total) : null;
  const refOpens = ts && Number.isInteger(ts.ref_opens) && ts.ref_opens >= 0 ? ts.ref_opens : null;
  let cut = null;
  if (ts && Array.isArray(ts.cut)) {
    const normalized = [];
    let allValid = true;
    for (const x of ts.cut) {
      if (!x || typeof x !== 'object' || typeof x.tool !== 'string' || !x.tool.trim() || !Number.isFinite(x.chars) || x.chars < 0) {
        allValid = false;
        break;
      }
      normalized.push({
        tool: x.tool.trim(),
        ...(typeof x.hero === 'string' && x.hero.trim() ? { hero: x.hero.trim() } : {}),
        chars: Math.round(x.chars),
      });
    }
    if (allValid) cut = normalized;
  }

  const logStats = referenceLookupStatsFromLog(stored);
  const toolErrorStats = toolErrorsFromLog(stored);
  const nonNegInt = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  let tsRefByKind = null;
  if (!logStats?.reference_lookup_by_kind && ts?.reference_lookup_by_kind && typeof ts.reference_lookup_by_kind === 'object' && !Array.isArray(ts.reference_lookup_by_kind)) {
    const entries = Object.entries(ts.reference_lookup_by_kind);
    if (entries.length) {
      const normalized = {};
      let allValid = true;
      for (const [k, v] of entries) {
        if (typeof k !== 'string' || !k.trim() || !Number.isInteger(v) || v < 0) { allValid = false; break; }
        normalized[k.trim()] = v;
      }
      if (allValid) tsRefByKind = Object.fromEntries(Object.entries(normalized).sort(([a], [b]) => a.localeCompare(b)));
    }
  }
  const refByKind = logStats?.reference_lookup_by_kind ?? tsRefByKind;
  const wikiCalls = logStats?.wiki_calls ?? nonNegInt(ts?.wiki_calls);
  const wikiTruncated = logStats?.wiki_truncated ?? nonNegInt(ts?.wiki_truncated);
  const wikiPatchMismatch = logStats?.wiki_patch_mismatch ?? nonNegInt(ts?.wiki_patch_mismatch);
  const wikiUpstreamEmpty = logStats?.wiki_upstream_empty ?? nonNegInt(ts?.wiki_upstream_empty);
  const hasRefOrWiki = refByKind != null || wikiCalls != null || wikiTruncated != null || wikiPatchMismatch != null || wikiUpstreamEmpty != null;

  if (answers == null && largest == null && charsTotal == null && refOpens == null && cut == null && !hasRefOrWiki && toolErrorStats == null) return null;
  const cutCount = cut != null ? cut.length : null;
  return {
    answers,
    largest,
    chars_total: charsTotal,
    ref_opens: refOpens,
    cut,
    cut_count: cutCount,
    had_cut: cutCount != null ? cutCount > 0 : null,
    ...(refByKind != null ? { reference_lookup_by_kind: refByKind } : {}),
    ...(wikiCalls != null ? { wiki_calls: wikiCalls } : {}),
    ...(wikiTruncated != null ? { wiki_truncated: wikiTruncated } : {}),
    ...(wikiPatchMismatch != null ? { wiki_patch_mismatch: wikiPatchMismatch } : {}),
    ...(wikiUpstreamEmpty != null ? { wiki_upstream_empty: wikiUpstreamEmpty } : {}),
    ...(toolErrorStats ? { tool_error_count: toolErrorStats.tool_error_count, tool_errors_by_name: toolErrorStats.tool_errors_by_name } : {}),
  };
}

function kbCallsFromStored(stored) {
  const callLog = Array.isArray(stored?.tool_call_log)
    ? stored.tool_call_log
    : Array.isArray(stored?.tool_calls)
      ? stored.tool_calls
      : null;
  if (callLog) {
    let count = 0;
    for (const c of callLog) {
      if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
      const toolName = typeof c.name === 'string' && c.name.trim()
        ? c.name.trim()
        : typeof c.tool === 'string' && c.tool.trim()
          ? c.tool.trim()
          : null;
      const args = c.args && typeof c.args === 'object' && !Array.isArray(c.args) ? c.args : {};
      const kind = typeof c.kind === 'string' && c.kind.trim()
        ? c.kind.trim()
        : typeof c.args_kind === 'string' && c.args_kind.trim()
          ? c.args_kind.trim()
          : typeof args.kind === 'string' && args.kind.trim()
            ? args.kind.trim()
            : null;
      if (
        toolName === 'mechanics_lookup'
        || (toolName === 'reference_lookup' && (kind === 'kb' || kind === 'wiki'))
        || toolName === 'kb_lookup'
        || toolName === 'wiki_lookup'
      ) {
        count += 1;
      }
    }
    return count;
  }
  const tsVal = stored?.tool_stats?.kb_calls;
  return Number.isInteger(tsVal) && tsVal >= 0 ? tsVal : null;
}

function softOnlySkippedRepairOf(stored) {
  const v = stored?.verification;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (Array.isArray(v.problems)) {
    const hasSoft = v.problems.some((p) => p && typeof p === 'object' && p.soft === true);
    const hasHard = v.problems.some((p) => p && typeof p === 'object' && p.soft !== true);
    return v.repaired === false && hasSoft && !hasHard;
  }
  return typeof v.soft_only_skipped_repair === 'boolean' ? v.soft_only_skipped_repair : null;
}

/**
 * A stored count of problems by kind and place ({ hard: { 'moment@finding': 2 }, soft: {…} }) as two totals:
 * `<name>_hard` and `<name>_soft`. Nothing for a review stored before the counts were kept (unknown, not zero).
 */
function hardSoft(name, counts) {
  if (!counts || typeof counts !== 'object' || !counts.hard || !counts.soft) return {};
  const total = (m) => Object.values(m).reduce((a, n) => a + (Number.isInteger(n) ? n : 0), 0);
  return { [`${name}_hard`]: total(counts.hard), [`${name}_soft`]: total(counts.soft) };
}

/**
 * One review's scores. `rubric` is null when the game has none.
 * @param {any} stored
 * @param {any} [rubric]
 */
export function scoreReview(stored, rubric = null) {
  const v = stored?.verification;
  const rev = reviewOf(stored);
  const efficiency = efficiencyOf(stored);
  const tokensPerStep = efficiency.total_tokens != null && efficiency.steps != null && efficiency.steps > 0
    ? Math.round(efficiency.total_tokens / efficiency.steps)
    : null;
  const rawSourceMode = stored?.source_mode ?? rev?.source_mode ?? null;
  const sourceMode = typeof rawSourceMode === 'string' && rawSourceMode.trim() ? rawSourceMode.trim() : null;
  const repairRounds = Number.isInteger(stored?.repair_rounds) && stored.repair_rounds >= 0 ? stored.repair_rounds : null;
  return {
    style: styleOf(stored),
    claim_support: validClaimCounts(v?.claim_support),
    logic: logicOf(stored),
    coach: coachOf(stored),
    efficiency,
    tokens_per_step: tokensPerStep,
    tool_stats: toolStatsOf(stored),
    kb_calls: kbCallsFromStored(stored),
    repair_rounds: repairRounds,
    soft_only_skipped_repair: softOnlySkippedRepairOf(stored),
    source_mode: sourceMode,
    draft_blueprint: draftBlueprintOf(stored),
    // A review with no game plan has no main reason to score (#388).
    has_game_plan: Boolean(rev?.game_plan && typeof rev.game_plan === 'object'),
    rubric: rubric ? rubricOf(stored, rubric) : null,
    verification: v && typeof v === 'object' ? { repaired: v.repaired === true, dropped: Number.isInteger(v.dropped) ? v.dropped : null, first_pass_problems: Number.isInteger(v.first_pass_problems) ? v.first_pass_problems : Number.isInteger(stored?.check_counts?.first_pass_problems) ? stored.check_counts.first_pass_problems : null, ...hardSoft('first_pass', v.first_pass ?? stored?.check_counts?.first_pass), ...hardSoft('residual', v.residual ?? stored?.check_counts?.residual) } : null,
  };
}

const jaccard = (a, b) => { const A = new Set(a); const B = new Set(b); if (!A.size && !B.size) return null; let both = 0; for (const x of A) if (B.has(x)) both += 1; return both / (A.size + B.size - both); };

/**
 * How far several reviews of one game (same hero and language) agree.
 * - `main_reason`: how many gave each reason, and the share of the commonest among those that gave one;
 * - `first_finding_overlap`: over every pair of reviews whose first finding cites something, how much of what
 *   it cites is the same (Jaccard over its evidence refs), averaged; null when fewer than two reviews cite anything.
 * A review of another prompt version is another run: this measures what a reader would get on another day,
 * not the noise of one prompt alone.
 */
export function stabilityOf(storedList) {
  const reviews = (storedList ?? []).map(reviewOf).filter((r) => r && typeof r === 'object');
  const reasons = {};
  for (const r of reviews) { const k = r.game_plan?.main_reason; if (typeof k === 'string') reasons[k] = (reasons[k] ?? 0) + 1; }
  const given = Object.values(reasons).reduce((a, n) => a + n, 0);
  // A review whose first finding cites nothing (or that has no finding) has nothing to compare: it is left out,
  // not counted as disagreeing with the ones that do cite.
  const firsts = reviews.map((r) => findingView(r.findings?.[0]).refs).filter((refs) => refs.length > 0);
  const pairs = [];
  for (let i = 0; i < firsts.length; i += 1) for (let j = i + 1; j < firsts.length; j += 1) { const s = jaccard(firsts[i], firsts[j]); if (s != null) pairs.push(s); }
  return {
    reviews: reviews.length,
    main_reason: reasons,
    main_reason_agreement: given >= 2 ? Math.round((Math.max(...Object.values(reasons)) / given) * 100) / 100 : null,
    first_finding_overlap: pairs.length ? Math.round((pairs.reduce((a, s) => a + s, 0) / pairs.length) * 100) / 100 : null,
  };
}

const mean = (list) => (list.length ? Math.round((list.reduce((a, n) => a + n, 0) / list.length) * 100) / 100 : null);
/** n, mean and sample standard deviation of per-review values: what tells a change from noise (compareSummaries). */
const spread = (list) => {
  const xs = list.filter((x) => Number.isFinite(x));
  if (xs.length < 2) return null;
  const m = xs.reduce((a, n) => a + n, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, n) => a + (n - m) ** 2, 0) / (xs.length - 1));
  return { n: xs.length, mean: Math.round(m * 1000) / 1000, sd: Math.round(sd * 1000) / 1000 };
};
/**
 * The spread of a pooled share (Σ part / Σ whole over reviews, as top_dense_sentences reports it) with reviews as the
 * samples: the ratio's linearized variance, given as the sd whose sd²/n it is (Codex on #556).
 * @param {[number, number][]} pairs  each review's (part, whole), whole > 0
 */
const ratioSpread = (pairs) => {
  const xs = pairs.filter(([, w]) => w > 0);
  if (xs.length < 2) return null;
  const n = xs.length;
  const r = xs.reduce((a, [p]) => a + p, 0) / xs.reduce((a, [, w]) => a + w, 0);
  const wMean = xs.reduce((a, [, w]) => a + w, 0) / n;
  const varR = xs.reduce((a, [p, w]) => a + (p - r * w) ** 2, 0) / ((n - 1) * n * wMean ** 2);
  return { n, mean: Math.round(r * 1000) / 1000, sd: Math.round(Math.sqrt(varR * n) * 1000) / 1000 };
};
/** Per-review values of a rubric row's numbers (a yes/no is 1/0; must_not is the review's count). */
const rubricSpread = (list, prefix) => {
  const yes = (k) => spread(list.filter((s) => s.rubric[k] != null).map((s) => (s.rubric[k] === true ? 1 : 0)));
  const out = {
    [`${prefix}.hit_rate`]: spread(list.map((s) => s.rubric.hit_rate)),
    [`${prefix}.praise_rate`]: spread(list.map((s) => s.rubric.praise_rate).filter((x) => x != null)),
    [`${prefix}.must_not_violations`]: spread(list.map((s) => s.rubric.must_not.length)),
    ...Object.fromEntries(['lead_ok', 'main_reason_ok', 'story_ok', 'cause_named', 'turning_fight_covered', 'key_deaths_examined', 'findings_within_max'].map((k) => [`${prefix}.${k}`, yes(k)])),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
};
const share = (k, n) => (n ? Math.round((k / n) * 100) / 100 : null);

/**
 * The scores of many reviews as one row of numbers: what a baseline keeps and a later run is compared with.
 * Rubric numbers are over the reviews that have a rubric, and approved rubrics are counted apart from drafts.
 * @param {ReturnType<typeof scoreReview>[]} scores
 */
export function summarize(scores) {
  const zh = scores.filter((s) => s.style.english);
  const nonZh = scores.filter((s) => s.style?.english == null && typeof s.style?.cjk_in_non_zh === 'boolean');
  const withRubric = (status) => scores.filter((s) => s.rubric && s.rubric.status === status);
  const rubricRow = (list) => (list.length ? {
    reviews: list.length,
    hit_rate: mean(list.map((s) => s.rubric.hit_rate).filter((x) => x != null)),
    ...(list.some((s) => s.rubric.praise_rate != null) ? { praise_rate: mean(list.map((s) => s.rubric.praise_rate).filter((x) => x != null)) } : {}),
    ...(list.some((s) => s.rubric.findings_within_max != null) ? { findings_within_max: share(list.filter((s) => s.rubric.findings_within_max === true).length, list.filter((s) => s.rubric.findings_within_max != null).length) } : {}),
    must_not_violations: list.reduce((a, s) => a + s.rubric.must_not.length, 0),
    // must_not points a rubric marks `hard`: a floor, not a rate (compareSummaries counts any as worse).
    hard_violations: list.reduce((a, s) => a + s.rubric.must_not.filter((m) => m.hard).length, 0),
    turning_fight_covered: share(list.filter((s) => s.rubric.turning_fight_covered === true).length, list.filter((s) => s.rubric.turning_fight_covered != null).length),
    ...(list.some((s) => s.rubric.key_deaths != null)
      ? {
          key_deaths_examined: share(
            list.filter((s) => s.rubric.key_deaths_examined === true).length,
            list.filter((s) => s.rubric.key_deaths_examined != null).length,
          ),
        }
      : {}),
    // Over the reviews whose rubric says which points may lead.
    lead_ok: share(list.filter((s) => s.rubric.lead_ok === true).length, list.filter((s) => s.rubric.lead_ok != null).length),
    main_reason_ok: share(list.filter((s) => s.rubric.main_reason_ok === true).length, list.filter((s) => s.rubric.main_reason_ok != null).length),
    // Over the reviews whose rubric names the game's main cause (story_cause, #437 P5).
    cause_named: share(list.filter((s) => s.rubric.cause_named === true).length, list.filter((s) => s.rubric.cause_named != null).length),
    story_ok: share(list.filter((s) => s.rubric.story_ok === true).length, list.filter((s) => s.rubric.story_ok != null).length),
    // Reported, not judged: how often each tracked point was said, over the reviews whose rubric tracks it.
    ...(list.some((s) => s.rubric.tracked) ? { tracked: Object.fromEntries([...new Set(list.flatMap((s) => Object.keys(s.rubric.tracked ?? {})))].sort().map((id) => {
      const with_ = list.filter((s) => s.rubric.tracked && id in s.rubric.tracked);
      return [id, share(with_.filter((s) => s.rubric.tracked[id] === true).length, with_.length)];
    })) } : {}),
  } : null);
  const rules = scores.flatMap((s) => s.logic.rules);
  const judgedRules = rules.filter((x) => x.has_rule || x.thin);
  const firstPassProblems = scores.map((s) => s.verification?.first_pass_problems).filter((x) => Number.isFinite(x));
  const totalHighlights = scores.reduce((a, s) => a + (s.coach?.highlights_count ?? 0), 0);
  const totalHighlightsWithEvidence = scores.reduce((a, s) => a + (s.coach?.highlights_with_evidence ?? 0), 0);
  const tokensList = scores.map((s) => s.efficiency?.total_tokens).filter((x) => Number.isFinite(x));
  const tokensPerStepList = scores.map((s) => s.tokens_per_step).filter((x) => Number.isFinite(x));
  const latencyList = scores.map((s) => s.efficiency?.latency_ms).filter((x) => Number.isFinite(x));
  const stepsList = scores.map((s) => s.efficiency?.steps).filter((x) => Number.isFinite(x));
  const toolCallsList = scores.map((s) => s.efficiency?.tool_calls).filter((x) => Number.isFinite(x));
  const inputUncachedList = scores.map((s) => s.efficiency?.input_uncached).filter((x) => Number.isFinite(x));
  const cacheReadList = scores.map((s) => s.efficiency?.cache_read).filter((x) => Number.isFinite(x));
  const outputTokensList = scores.map((s) => s.efficiency?.output_tokens).filter((x) => Number.isFinite(x));
  const dupToolCallsList = scores.map((s) => s.efficiency?.duplicate_tool_calls).filter((x) => Number.isFinite(x));
  const cachePairs = scores
    .filter((s) => Number.isFinite(s.efficiency?.cache_read) && Number.isFinite(s.efficiency?.input_tokens) && s.efficiency.input_tokens > 0)
    .map((s) => [s.efficiency.cache_read, s.efficiency.input_tokens]);
  const cacheHitRate = cachePairs.length
    ? share(cachePairs.reduce((a, [c]) => a + c, 0), cachePairs.reduce((a, [, i]) => a + i, 0))
    : null;
  const repairTokenPairs = scores
    .filter((s) => Number.isFinite(s.efficiency?.repair_tokens) && Number.isFinite(s.efficiency?.total_tokens) && s.efficiency.total_tokens > 0)
    .map((s) => [s.efficiency.repair_tokens, s.efficiency.total_tokens]);
  const repairTokenShare = repairTokenPairs.length
    ? share(repairTokenPairs.reduce((a, [r]) => a + r, 0), repairTokenPairs.reduce((a, [, t]) => a + t, 0))
    : null;
  const withToolErrors = scores.filter((s) => Number.isInteger(s.tool_stats?.tool_error_count) && s.tool_stats.tool_error_count >= 0);
  const toolErrorCounts = {};
  let toolErrorTotal = 0;
  for (const s of withToolErrors) {
    toolErrorTotal += s.tool_stats.tool_error_count;
    if (s.tool_stats.tool_errors_by_name && typeof s.tool_stats.tool_errors_by_name === 'object') {
      for (const [name, n] of Object.entries(s.tool_stats.tool_errors_by_name)) {
        if (Number.isInteger(n) && n > 0) toolErrorCounts[name] = (toolErrorCounts[name] ?? 0) + n;
      }
    }
  }
  const toolErrorCount = withToolErrors.length ? toolErrorTotal : null;
  const toolErrorsByName = withToolErrors.length
    ? Object.fromEntries(Object.entries(toolErrorCounts).sort(([a], [b]) => a.localeCompare(b)))
    : null;
  const intMean = (list) => (list.length ? Math.round(list.reduce((a, n) => a + n, 0) / list.length) : null);
  const withToolCut = scores.filter((s) => s.tool_stats?.had_cut != null);
  const cutCounts = {};
  let toolCutTotal = 0;
  for (const s of withToolCut) {
    toolCutTotal += s.tool_stats.cut_count;
    for (const c of s.tool_stats.cut) cutCounts[c.tool] = (cutCounts[c.tool] ?? 0) + 1;
  }
  const cutByTool = withToolCut.length
    ? Object.fromEntries(Object.entries(cutCounts).sort(([a], [b]) => a.localeCompare(b)))
    : null;
  const largestToolList = scores.map((s) => s.tool_stats?.largest).filter((x) => Number.isFinite(x));
  const toolCharsList = scores.map((s) => s.tool_stats?.chars_total).filter((x) => Number.isFinite(x));
  const refOpensList = scores.map((s) => s.tool_stats?.ref_opens).filter((x) => Number.isFinite(x));
  const withRefKinds = scores.filter((s) => s.tool_stats?.reference_lookup_by_kind && typeof s.tool_stats.reference_lookup_by_kind === 'object');
  const refKindCounts = {};
  for (const s of withRefKinds) {
    for (const [k, n] of Object.entries(s.tool_stats.reference_lookup_by_kind)) {
      if (Number.isInteger(n) && n > 0) refKindCounts[k] = (refKindCounts[k] ?? 0) + n;
    }
  }
  const referenceLookupByKind = withRefKinds.length
    ? Object.fromEntries(Object.entries(refKindCounts).sort(([a], [b]) => a.localeCompare(b)))
    : null;
  const sumToolStatInt = (key) => {
    const vals = scores.map((s) => s.tool_stats?.[key]).filter((x) => Number.isInteger(x) && x >= 0);
    return vals.length ? vals.reduce((a, n) => a + n, 0) : null;
  };
  // Unknown is not false: if any review with wiki_calls > 0 lacks an established integer for a
  // wiki outcome (historical or mixed-version batch), return null rather than undercounting failures.
  const sumWikiOutcome = (key) => {
    const wikiReviews = scores.filter((s) => (s.tool_stats?.wiki_calls ?? 0) > 0);
    if (!wikiReviews.length) return sumToolStatInt(key);
    if (wikiReviews.some((s) => !Number.isInteger(s.tool_stats?.[key]) || s.tool_stats[key] < 0)) return null;
    return wikiReviews.reduce((a, s) => a + s.tool_stats[key], 0);
  };
  const wikiCallsTotal = sumToolStatInt('wiki_calls');
  const wikiTruncatedTotal = sumWikiOutcome('wiki_truncated');
  const wikiPatchMismatchTotal = sumWikiOutcome('wiki_patch_mismatch');
  const wikiUpstreamEmptyTotal = sumWikiOutcome('wiki_upstream_empty');
  const kbCallsVals = scores.map((s) => s.kb_calls).filter((x) => Number.isInteger(x) && x >= 0);
  const kbCallsTotal = kbCallsVals.length ? kbCallsVals.reduce((a, n) => a + n, 0) : null;
  const withSoftTelemetry = scores.filter((s) => typeof s.soft_only_skipped_repair === 'boolean');
  const softOnlySkippedRepairs = withSoftTelemetry.length
    ? withSoftTelemetry.filter((s) => s.soft_only_skipped_repair === true).length
    : null;
  const withRepairTelemetry = scores.filter((s) => Number.isInteger(s.repair_rounds) || s.verification != null);
  const repairedTotal = withRepairTelemetry.filter((s) => (Number.isInteger(s.repair_rounds) && s.repair_rounds > 0) || s.verification?.repaired === true).length;
  const repairRate = share(repairedTotal, withRepairTelemetry.length);
  const sourceModeDegradedCount = scores.filter((s) => s.source_mode === 'opendota_parsed_only').length;
  const withBlueprint = scores.filter((s) => s.draft_blueprint != null);
  const validBlueprint = withBlueprint.filter((s) => s.draft_blueprint.valid === true);
  // What compareSummaries reads to tell a change from noise (n, mean, sd of each judged number's per-review values).
  const bit = (b) => (b ? 1 : 0);
  const perReview = {
    first_pass_problems_mean: firstPassProblems,
    without_game_plan: scores.map((s) => bit(!s.has_game_plan)),
    matchup_both_ways: scores.map((s) => bit(s.logic.matchup_both_ways)),
    chinese_reviews_with_english_words: zh.map((s) => bit(s.style.english.words > 0)),
    english_words_per_chinese_review: zh.map((s) => s.style.english.words),
    non_zh_reviews_with_cjk: nonZh.map((s) => bit(s.style.cjk_in_non_zh === true)),

    mechanical_kpi_leaks: scores.map((s) => s.coach?.mechanical_kpi_leaks?.length ?? 0),
    tool_cut_rate: withToolCut.map((s) => bit(s.tool_stats.had_cut === true)),
    blueprint_valid_rate: withBlueprint.map((s) => bit(s.draft_blueprint.valid === true)),

  };
  // Pooled shares: the same statistic as the number reported, its spread over reviews.
  // (rules within one review are not independent samples: each review's counts are one pair)
  const judgedOf = (sc) => sc.logic.rules.filter((x) => x.has_rule || x.thin);
  const pooled = {
    thin_rules: ratioSpread(scores.map((sc) => [judgedOf(sc).filter((x) => x.thin).length, judgedOf(sc).length])),
    rules_that_say_only_once: ratioSpread(scores.map((sc) => [judgedOf(sc).filter((x) => x.says_only_once).length, judgedOf(sc).length])),
    top_dense_sentences: ratioSpread(scores.map((s) => [s.style.top.dense, s.style.top.sentences])),
    highlights_with_evidence_rate: ratioSpread(scores.map((s) => [s.coach?.highlights_with_evidence ?? 0, s.coach?.highlights_count ?? 0])),
  };
  const noise = {
    // Every judged number with its per-review values (a review's share where the number pools several reviews).
    ...Object.fromEntries(Object.entries(perReview).map(([k, xs]) => [k, spread(xs)]).filter(([, v]) => v)),
    ...Object.fromEntries(Object.entries(pooled).filter(([, v]) => v)),
    ...rubricSpread(withRubric('approved'), 'rubric_approved'),
    ...rubricSpread(withRubric('draft'), 'rubric_draft'),
  };
  return {
    reviews: scores.length,
    noise,
    verdict_chars: mean(scores.map((s) => s.style.verdict_chars)),
    verdict_chars_chinese: mean(zh.map((s) => s.style.verdict_chars)),
    chars: mean(scores.map((s) => s.style.chars)),
    top_dense_sentences: share(scores.reduce((a, s) => a + s.style.top.dense, 0), scores.reduce((a, s) => a + s.style.top.sentences, 0)),
    top_numbers_per_sentence: mean(scores.map((s) => s.style.top.mean)),
    chinese_reviews_with_english_words: share(zh.filter((s) => s.style.english.words > 0).length, zh.length),
    english_words_per_chinese_review: mean(zh.map((s) => s.style.english.words)),
    non_zh_reviews_with_cjk: scores.filter((s) => s.style?.cjk_in_non_zh === true).length,
    findings: mean(scores.map((s) => s.logic.findings)),
    thin_rules: share(judgedRules.filter((x) => x.thin).length, judgedRules.length),
    rules_that_say_only_once: share(judgedRules.filter((x) => x.says_only_once).length, judgedRules.length),
    matchup_both_ways: share(scores.filter((s) => s.logic.matchup_both_ways).length, scores.length),
    repaired: share(scores.filter((s) => s.verification?.repaired).length, scores.filter((s) => s.verification).length),
    repair_rate: repairRate,
    soft_only_skipped_repairs: softOnlySkippedRepairs,
    first_pass_problems_mean: mean(firstPassProblems),
    ...claimSummary(scores),
    source_mode_degraded_count: sourceModeDegradedCount,
    without_game_plan: share(scores.filter((s) => !s.has_game_plan).length, scores.length),
    highlights_mean: mean(scores.map((s) => s.coach?.highlights_count ?? 0)),
    highlights_with_evidence_rate: share(totalHighlightsWithEvidence, totalHighlights),
    chapters_mean: mean(scores.map((s) => s.coach?.chapters_count ?? 0)),
    mechanical_kpi_leaks: scores.reduce((a, s) => a + (s.coach?.mechanical_kpi_leaks?.length ?? 0), 0),
    tokens_per_review: intMean(tokensList),
    tokens_per_step_mean: intMean(tokensPerStepList),
    latency_ms_mean: intMean(latencyList),
    steps_mean: mean(stepsList),
    tool_calls_mean: mean(toolCallsList),
    input_uncached_mean: intMean(inputUncachedList),
    cache_read_mean: intMean(cacheReadList),
    cache_hit_rate: cacheHitRate,
    output_tokens_mean: intMean(outputTokensList),
    repair_token_share: repairTokenShare,
    duplicate_tool_calls_mean: mean(dupToolCallsList),
    tool_cut_rate: share(withToolCut.filter((s) => s.tool_stats.had_cut === true).length, withToolCut.length),
    tool_cut_total: withToolCut.length ? toolCutTotal : null,
    cut_by_tool: cutByTool,
    tool_error_count: toolErrorCount,
    tool_errors_by_name: toolErrorsByName,
    largest_tool_chars_max: largestToolList.length ? Math.max(...largestToolList) : null,
    tool_chars_total_mean: toolCharsList.length ? Math.round(toolCharsList.reduce((a, n) => a + n, 0) / toolCharsList.length) : null,
    ref_opens_mean: mean(refOpensList),
    reference_lookup_by_kind: referenceLookupByKind,
    kb_calls_total: kbCallsTotal,
    wiki_calls: wikiCallsTotal,
    wiki_truncated: wikiTruncatedTotal,
    wiki_patch_mismatch: wikiPatchMismatchTotal,
    wiki_upstream_empty: wikiUpstreamEmptyTotal,
    blueprint_rate: share(withBlueprint.length, scores.length),
    blueprint_valid_rate: share(validBlueprint.length, withBlueprint.length),
    rubric_approved: rubricRow(withRubric('approved')),
    rubric_draft: rubricRow(withRubric('draft')),
  };
}

/** Judge summary metrics compared when both runs include `--judge` output. */
export const JUDGE_BETTER = {
  'judge.semantic_hit_rate_mean': 1,
  'judge.coaching_clarity_mean': 1,
  'judge.coaching_insight_mean': 1,
  'judge.coaching_depth_mean': 1,
  'judge.must_not_violations_total': -1,
};

/**
 * Which way is better for each summary number: +1 higher, -1 lower. Numbers not listed are not judged.
 * Retired schema fields (`thin_rules`, `rules_that_say_only_once`, `focus_card_valid_rate`) remain readable on
 * `summarize()` for historical p5–p33 diagnostics, but no longer gate modern reviews.
 */
export const BETTER = {
  top_dense_sentences: -1, chinese_reviews_with_english_words: -1, english_words_per_chinese_review: -1, non_zh_reviews_with_cjk: -1, matchup_both_ways: -1, without_game_plan: -1,
  highlights_with_evidence_rate: 1, first_pass_problems_mean: -1, mechanical_kpi_leaks: -1, blueprint_valid_rate: 1,
  tool_cut_rate: -1,
  'rubric_approved.hit_rate': 1, 'rubric_approved.praise_rate': 1, 'rubric_approved.findings_within_max': 1, 'rubric_approved.must_not_violations': -1, 'rubric_approved.turning_fight_covered': 1, 'rubric_approved.key_deaths_examined': 1, 'rubric_approved.lead_ok': 1, 'rubric_approved.main_reason_ok': 1, 'rubric_approved.cause_named': 1, 'rubric_approved.story_ok': 1,
  'rubric_draft.hit_rate': 1, 'rubric_draft.praise_rate': 1, 'rubric_draft.findings_within_max': 1, 'rubric_draft.must_not_violations': -1, 'rubric_draft.turning_fight_covered': 1, 'rubric_draft.key_deaths_examined': 1, 'rubric_draft.lead_ok': 1, 'rubric_draft.main_reason_ok': 1, 'rubric_draft.cause_named': 1, 'rubric_draft.story_ok': 1,
  main_reason_agreement: 1, first_finding_overlap: 1,
  ...JUDGE_BETTER,
};

/**
 * Build a comparable `{ judge, noise }` view from a `runJudgeBatch()` output (or saved JSON report's `.judge` object).
 * Returns null when the judge output has no summary or zero judged reviews.
 */
export function judgeSummaryForCompare(judgeOut) {
  if (!judgeOut || typeof judgeOut !== 'object') return null;
  const sum = judgeOut.summary && typeof judgeOut.summary === 'object' ? judgeOut.summary : judgeOut;
  if (!(sum.judged > 0)) return null;
  const ok = Array.isArray(judgeOut.results) ? judgeOut.results.filter((r) => r?.status === 'ok') : [];
  const judgeNoise = {
    'judge.semantic_hit_rate_mean': spread(ok.map((r) => r.semantic_hit_rate).filter((x) => Number.isFinite(x))),
    'judge.coaching_clarity_mean': spread(ok.map((r) => r.coaching_clarity).filter((x) => Number.isFinite(x))),
    'judge.coaching_insight_mean': spread(ok.map((r) => r.coaching_insight).filter((x) => Number.isFinite(x))),
    'judge.coaching_depth_mean': spread(ok.map((r) => r.coaching_depth).filter((x) => Number.isFinite(x))),
    'judge.must_not_violations_total': spread(ok.map((r) => (Array.isArray(r.must_not_violations) ? r.must_not_violations.length : NaN)).filter((x) => Number.isFinite(x))),
  };
  return {
    judge: {
      judged: sum.judged,
      semantic_hit_rate_mean: Number.isFinite(sum.semantic_hit_rate_mean) ? sum.semantic_hit_rate_mean : null,
      coaching_clarity_mean: Number.isFinite(sum.coaching_clarity_mean) ? sum.coaching_clarity_mean : null,
      coaching_insight_mean: Number.isFinite(sum.coaching_insight_mean) ? sum.coaching_insight_mean : null,
      ...(Number.isFinite(sum.coaching_depth_mean) ? { coaching_depth_mean: sum.coaching_depth_mean } : {}),
      must_not_violations_total: Number.isFinite(sum.must_not_violations_total) ? sum.must_not_violations_total : null,
    },
    noise: Object.fromEntries(Object.entries(judgeNoise).filter(([, v]) => v)),
  };
}

/**
 * Evaluate absolute `--judge` floor/ceiling gates (`minHitRate`, `minClarity`, `minInsight`, `minDepth`, `maxMustNot`).
 * Unknown / missing metrics never pass a configured gate ("Unknown is not false").
 * @returns {{ key: string, before: number, after: number | null }[]}
 */
export function checkJudgeFloors(judgeOut, floors) {
  if (!floors || typeof floors !== 'object') return [];
  const active = [
    ['minHitRate', 'judge.semantic_hit_rate_mean', 'min'],
    ['minClarity', 'judge.coaching_clarity_mean', 'min'],
    ['minInsight', 'judge.coaching_insight_mean', 'min'],
    ['minDepth', 'judge.coaching_depth_mean', 'min'],
    ['maxMustNot', 'judge.must_not_violations_total', 'max'],
  ].filter(([field]) => Number.isFinite(floors[field]));
  if (!active.length) return [];
  const view = judgeSummaryForCompare(judgeOut);
  if (!view) return [{ key: 'judge.judged', before: 1, after: 0 }];
  const failures = [];
  for (const [field, key, mode] of active) {
    const limit = floors[field];
    const prop = key.slice('judge.'.length);
    const val = view.judge[prop];
    const ok = Number.isFinite(val) && (mode === 'min' ? val >= limit : val <= limit);
    if (!ok) failures.push({ key, before: limit, after: Number.isFinite(val) ? val : null });
  }
  return failures;
}

/**
 * What got worse between two summaries (and what got better), for the numbers BETTER judges. A change smaller
 * than `tolerance` is not listed; a number missing on either side is not compared.
 * Optionally accepts `beforeJudge` / `afterJudge` (`runJudgeBatch` outputs or saved `.judge` blocks) and absolute
 * `judgeFloors` (`{ minHitRate, minClarity, minInsight, minDepth, maxMustNot }`).
 * @param {any} before
 * @param {any} after
 * @param {{ tolerance?: number, z?: number, beforeJudge?: any, afterJudge?: any, judgeFloors?: { minHitRate?: number, minClarity?: number, minInsight?: number, minDepth?: number, maxMustNot?: number } | null }} [opts]
 * @returns {{ worse: { key: string, before: number, after: number | null }[], better: { key: string, before: number, after: number }[], within_noise?: { key: string, before: number, after: number, direction: 'up' | 'down' }[] }}
 */
export function compareSummaries(before, after, { tolerance = 0.02, z = NOISE_Z, beforeJudge = null, afterJudge = null, judgeFloors = null } = {}) {
  const attachJudge = (base, rawJudge) => {
    const view = judgeSummaryForCompare(rawJudge);
    if (!view) return base;
    return {
      ...base,
      judge: view.judge,
      noise: { ...(base?.noise ?? {}), ...view.noise },
    };
  };
  const left = (beforeJudge ?? before?.judge) ? attachJudge(before, beforeJudge ?? before.judge) : before;
  const right = (afterJudge ?? after?.judge) ? attachJudge(after, afterJudge ?? after.judge) : after;
  const at = (o, key) => key.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);
  const worse = []; const better = []; const withinNoise = [];
  for (const [key, dir] of Object.entries(BETTER)) {
    const a = at(left, key); const b = at(right, key);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    // Judge violation counts are run totals, so always compare per-review rate across runs of different sizes
    // even when one side has n=1 or omits per-review `results` (where spread() is unavailable).
    if (key === 'judge.must_not_violations_total') {
      const nLeft = left?.judge?.judged;
      const nRight = right?.judge?.judged;
      if (Number.isFinite(nLeft) && nLeft > 0 && Number.isFinite(nRight) && nRight > 0) {
        const diff = (b / nRight) - (a / nLeft);
        if (Math.abs(diff) <= tolerance) continue;
        const na = left?.noise?.[key]; const nb = right?.noise?.[key];
        if (na && nb) {
          const se = Math.sqrt((na.sd ** 2) / na.n + (nb.sd ** 2) / nb.n);
          if (se > 0 && Math.abs(diff) < z * se) { withinNoise.push({ key, before: a, after: b, direction: diff * dir < 0 ? 'down' : 'up' }); continue; }
        }
        (diff * dir < 0 ? worse : better).push({ key, before: a, after: b });
        continue;
      }
    }
    // With both sides' spread known (summaries from this version on), the change is that of the per-review statistic
    // (a total such as must_not_violations compares as violations per review, so runs of different sizes compare), and
    // one inside z standard errors is noise, not worse or better: at 3 reviews a game, one review more or less moves a
    // share by 0.07–0.2.
    const na = left?.noise?.[key]; const nb = right?.noise?.[key];
    if (na && nb) {
      const diff = nb.mean - na.mean;
      if (Math.abs(diff) <= tolerance) continue;
      const se = Math.sqrt((na.sd ** 2) / na.n + (nb.sd ** 2) / nb.n);
      // Not "no change": the sample is too small to tell. A drop here is listed apart so a run can stop for judgment.
      if (se > 0 && Math.abs(diff) < z * se) { withinNoise.push({ key, before: a, after: b, direction: diff * dir < 0 ? 'down' : 'up' }); continue; }
      (diff * dir < 0 ? worse : better).push({ key, before: a, after: b });
      continue;
    }
    if (Math.abs(b - a) <= tolerance) continue;
    ((b - a) * dir < 0 ? worse : better).push({ key, before: a, after: b });
  }
  // Hard floors: a rubric point marked `hard` that any review broke is worse, whatever the sample says.
  const hardAfter = right?.rubric_approved?.hard_violations ?? 0;
  if (hardAfter > 0) worse.push({ key: 'rubric_approved.hard_violations', before: left?.rubric_approved?.hard_violations ?? 0, after: hardAfter });
  if (judgeFloors) {
    const existing = new Set(worse.map((w) => w.key));
    for (const f of checkJudgeFloors(afterJudge ?? right?.judge, judgeFloors)) {
      if (!existing.has(f.key)) {
        worse.push(f);
        existing.add(f.key);
      }
    }
  }
  const worseKeys = new Set(worse.map((w) => w.key));
  const filteredNoise = withinNoise.filter((n) => !worseKeys.has(n.key));
  return filteredNoise.length ? { worse, better, within_noise: filteredNoise } : { worse, better };
}
/** A change of a judged number counts once it is this many standard errors away (about 90%, two-sided). */
export const NOISE_Z = 1.64;
