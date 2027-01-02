/**
 * Translate a verified deep review into the remaining site languages in one
 * tool-free completion, keeping every structural field (refs, clocks, topic,
 * patch metadata, main_reason) intact.
 */
import { jsonrepair } from 'jsonrepair';
import { checkedCue } from './players.js';
import { SUPPORTED_LANGS, normalizeUiLang } from '../../aiLanguage.js';
import { placeNames } from '../places.js';
import { createUsageAccumulator } from '../usage.js';
import { BLUEPRINT_TEXTS, PLAN_TEXTS } from './schema.js';
import { CLOCK_RE } from './factEnvelope.js';
import { heroNames, nameHeroes } from './toolkit.js';
import { distanceRulerAdvice, figureOf, isMechanicalQuota, pastSightClaims, sightClaims, statedFacts, str, verifyReview, verifyText } from './verify.js';

const clocksIn = (v) => {
  const out = new Set();
  const walk = (x) => {
    if (typeof x === 'string') { for (const m of x.match(CLOCK_RE) ?? []) out.add(m); return; }
    if (Array.isArray(x)) { for (const item of x) walk(item); return; }
    if (x && typeof x === 'object') for (const val of Object.values(x)) walk(val);
  };
  walk(v);
  return out;
};
const hasSightClaim = (v, pastOnly = false) => {
  const fn = pastOnly ? pastSightClaims : sightClaims;
  if (typeof v === 'string') return fn(v).length > 0;
  if (Array.isArray(v)) return v.some((x) => hasSightClaim(x, pastOnly));
  if (v && typeof v === 'object') return Object.values(v).some((x) => hasSightClaim(x, pastOnly));
  return false;
};
/** Every clock time and number stated in a translated fact field must match one in the verified source field. */
function factsMatchSource(baseText, trText) {
  const base = statedFacts(baseText);
  const cand = statedFacts(trText);
  const baseTimes = new Set(base.times);
  for (const t of cand.times) if (!baseTimes.has(t)) return false;
  for (const n of cand.numbers) {
    const ok = base.numbers.some((b) => Math.abs(n.value - b.value) <= 1e-6 && Boolean(n.percent) === Boolean(b.percent));
    if (!ok) return false;
  }
  return true;
}

/**
 * A card's big figure in another language: the translated value states exactly the base figure's clocks and
 * numbers (the words around them may be translated: "16 场" → "16 fights"), and the label adds none of its own.
 * Anything else, and this language's card has no figure — never the base's words under another language, and
 * never a reason to throw the translation away: the figure is settled here, on its own, and stays out of the
 * prose the whole translation is judged by (a translator's "who saw you" in a label costs that label, not the
 * language).
 */
function figureIn(baseHeadline, translated) {
  const base = figureOf(baseHeadline); const cand = figureOf(translated);
  if (!base || !cand) return null;
  if (!factsMatchSource(base.value, cand.value) || !factsMatchSource(cand.value, base.value)) return null;
  if (!factsMatchSource(base.label, cand.label)) return null;
  return sightClaims(cand.value).length || sightClaims(cand.label).length ? null : cand;
}
/** The card with this figure in the base figure's place, or without one. */
const withFigure = (card, figure) => Object.fromEntries(Object.entries(card).flatMap(([k, v]) => (k !== 'headline' ? [[k, v]] : figure ? [[k, figure]] : [])));

const LANG_LABEL = {
  en: 'English',
  zh: 'Simplified Chinese (简体中文)',
  ru: 'Russian (русский язык)',
  es: 'Spanish (español)',
};

const listOf = (v) => (Array.isArray(v) ? v : []);

/** Extract only the translatable prose fields of a verified review. */
export function extractTranslatable(review) {
  if (!review || typeof review !== 'object') return { verdict: '', highlights: [], findings: [], blind_spots: [] };
  const highlights = listOf(review.highlights).filter((h) => h && typeof h === 'object');
  const story = listOf(review.story).filter((s) => s && typeof s === 'object');
  const findings = listOf(review.findings).filter((f) => f && typeof f === 'object');
  const out = {
    verdict: typeof review.verdict === 'string' ? review.verdict : '',
    ...(Array.isArray(review.players) && review.players.length ? {players:review.players.map(p=>p.text)} : {}),
    ...(story.length ? {
      story: story.map((s) => ({
        title: typeof s.title === 'string' ? s.title : '',
        detail: typeof s.detail === 'string' ? s.detail : '',
        ...(Array.isArray(s.evidence) && s.evidence.length ? { evidence: s.evidence.map((e) => (typeof e?.fact === 'string' ? e.fact : '')) } : {}),
      })),
    } : {}),
    highlights: highlights.map((h) => ({
      title: typeof h.title === 'string' ? h.title : '',
      detail: typeof h.detail === 'string' ? h.detail : '',
      ...(figureOf(h.headline) ? { headline: figureOf(h.headline) } : {}),
      ...(Array.isArray(h.evidence) && h.evidence.length ? { evidence: h.evidence.map((e) => (typeof e?.fact === 'string' ? e.fact : '')) } : {}),
    })),
    findings: findings.map((f) => ({
      title: typeof f.title === 'string' ? f.title : '',
      claim: typeof f.claim === 'string' ? f.claim : '',
      ...(figureOf(f.headline) ? { headline: figureOf(f.headline) } : {}),
      ...(Array.isArray(f.actions) && f.actions.length ? {
        actions: f.actions.map((a) => ({
          when: typeof a?.when === 'string' ? a.when : '',
          do: typeof a?.do === 'string' ? a.do : '',
          why: typeof a?.why === 'string' ? a.why : '',
        })),
      } : {}),
      evidence: listOf(f.evidence).map((e) => (typeof e?.fact === 'string' ? e.fact : '')),
    })),
    blind_spots: listOf(review.blind_spots),
  };
  if (review.game_plan && typeof review.game_plan === 'object' && !Array.isArray(review.game_plan)) {
    const gp = {};
    for (const k of PLAN_TEXTS) if (typeof review.game_plan[k] === 'string') gp[k] = review.game_plan[k];
    gp.evidence = listOf(review.game_plan.evidence).map((e) => (typeof e?.fact === 'string' ? e.fact : ''));
    if (Array.isArray(review.game_plan.tempo_check) && review.game_plan.tempo_check.length) {
      gp.tempo_check = review.game_plan.tempo_check.map((row) => ({
        should: typeof row?.should === 'string' ? row.should : '',
        actual: typeof row?.actual === 'string' ? row.actual : '',
        ...(Array.isArray(row?.evidence) && row.evidence.length ? { evidence: row.evidence.map((e) => (typeof e?.fact === 'string' ? e.fact : '')) } : {}),
      }));
    }
    out.game_plan = gp;
  }
  if (review.draft_blueprint && typeof review.draft_blueprint === 'object' && !Array.isArray(review.draft_blueprint)) {
    const b = review.draft_blueprint;
    const bp = {};
    for (const k of BLUEPRINT_TEXTS) if (typeof b[k] === 'string') bp[k] = b[k];
    bp.my_team_roles = listOf(b.my_team_roles).map((r) => (typeof r?.job === 'string' ? r.job : ''));
    bp.enemy_roles = listOf(b.enemy_roles).map((r) => (typeof r?.job === 'string' ? r.job : ''));
    bp.teamfight_steps = listOf(b.teamfight_steps).map((s) => (typeof s === 'string' ? s : ''));
    if (BLUEPRINT_TEXTS.every((k) => typeof bp[k] === 'string') && bp.my_team_roles.length && bp.enemy_roles.length && bp.teamfight_steps.length >= 2) {
      out.draft_blueprint = bp;
    }
  }
  return out;
}

/**
 * Merge translated prose onto the base review's structural fields. Returns null if malformed.
 * @param {any} baseReview
 * @param {any} tr
 * @param {string} targetLang
 * @param {{ heroes?: Record<string, string>, places?: Record<string, string>, sources?: any[] | null }} [opts]
 */
export function applyTranslation(baseReview, tr, targetLang, { heroes = {}, places = {}, sources = null, kbSources = null } = {}) {
  if (!baseReview || typeof baseReview !== 'object' || Array.isArray(baseReview)) return null;
  if (!tr || typeof tr !== 'object' || Array.isArray(tr)) return null;
  const lang = normalizeUiLang(targetLang);
  const verdict = str(tr.verdict);
  if (str(baseReview.verdict) && !verdict) return null;

  const strList = (base, cand) => {
    const b = Array.isArray(base) ? base : [];
    if (b.length === 0) return [];
    if (!Array.isArray(cand) || cand.length !== b.length) return null;
    const out = [];
    for (const item of cand) {
      const s = str(item);
      if (!s) return null;
      out.push(s);
    }
    return out;
  };

  // Story beats: preserve structural clock, refs, and evidence clocks.
  const baseStory = listOf(baseReview.story).filter((s) => s && typeof s === 'object');
  const story = [];
  if (baseStory.length) {
    if (!Array.isArray(tr.story) || tr.story.length !== baseStory.length) return null;
    for (let i = 0; i < baseStory.length; i += 1) {
      const b = baseStory[i]; const c = tr.story[i];
      if (!c || typeof c !== 'object') return null;
      const title = str(c.title); const detail = str(c.detail);
      if (!title || !detail) return null;
      const bEv = listOf(b.evidence);
      let evidence;
      if (bEv.length) {
        const facts = strList(bEv.map((e) => e?.fact), c.evidence);
        if (!facts) return null;
        evidence = bEv.map((e, j) => ({ ...e, fact: facts[j] }));
      }
      story.push({ ...b, title, detail, ...(evidence ? { evidence } : {}) });
    }
  }

  // Highlights: preserve structural evidence refs/clocks.
  const baseHighlights = listOf(baseReview.highlights).filter((h) => h && typeof h === 'object');
  const highlights = [];
  if (baseHighlights.length) {
    if (!Array.isArray(tr.highlights) || tr.highlights.length !== baseHighlights.length) return null;
    for (let i = 0; i < baseHighlights.length; i += 1) {
      const b = baseHighlights[i]; const c = tr.highlights[i];
      if (!c || typeof c !== 'object') return null;
      const title = str(c.title); const detail = str(c.detail);
      if (!title || !detail) return null;
      const bEv = listOf(b.evidence);
      let evidence;
      if (bEv.length) {
        const facts = strList(bEv.map((e) => e?.fact), c.evidence);
        if (!facts) return null;
        evidence = bEv.map((e, j) => ({ ...e, fact: facts[j] }));
      }
      highlights.push(withFigure({ ...b, title, detail, ...(evidence ? { evidence } : {}) }, figureIn(b.headline, c.headline)));
    }
  }

  const blind_spots = strList(baseReview.blind_spots, tr.blind_spots);
  if (!blind_spots) return null;

  const baseFindings = listOf(baseReview.findings).filter((f) => f && typeof f === 'object');
  if (baseFindings.length && (!Array.isArray(tr.findings) || tr.findings.length !== baseFindings.length)) return null;
  if (!baseFindings.length && tr.findings != null && (!Array.isArray(tr.findings) || tr.findings.length !== 0)) return null;
  const findings = [];
  for (let i = 0; i < baseFindings.length; i += 1) {
    const bf = baseFindings[i];
    const tf = tr.findings[i];
    if (!tf || typeof tf !== 'object') return null;
    const title = str(tf.title);
    const claim = str(tf.claim);
    if (!title || !claim) return null;
    const bEv = listOf(bf.evidence);
    const evFacts = strList(bEv.map((e) => e?.fact), tf.evidence);
    if (!evFacts) return null;
    const evidence = bEv.map((e, j) => ({ ...e, fact: evFacts[j] }));
    const bActions = listOf(bf.actions).filter((a) => a && typeof a === 'object');
    let actions = [];
    if (bActions.length) {
      if (!Array.isArray(tf.actions) || tf.actions.length !== bActions.length) return null;
      actions = [];
      for (let j = 0; j < bActions.length; j += 1) {
        const ba = bActions[j];
        const ta = tf.actions[j];
        if (!ta || typeof ta !== 'object') return null;
        const when = str(ta.when);
        const doText = str(ta.do);
        const why = str(ta.why);
        if (!when || !doText || !why || isMechanicalQuota(when) || isMechanicalQuota(doText) || isMechanicalQuota(why)) return null;
        if (distanceRulerAdvice(when).length > 0 || distanceRulerAdvice(doText).length > 0) return null;
        actions.push({ ...ba, when, do: doText, why });
      }
    }
    findings.push(withFigure({
      ...bf,
      title,
      claim,
      actions,
      evidence,
    }, figureIn(bf.headline, tf.headline)));
  }

  let game_plan;
  if (baseReview.game_plan && typeof baseReview.game_plan === 'object' && !Array.isArray(baseReview.game_plan)) {
    const bgp = baseReview.game_plan;
    const tgp = tr.game_plan;
    if (!tgp || typeof tgp !== 'object') return null;
    const bEv = listOf(bgp.evidence);
    const gpEv = strList(bEv.map((e) => e?.fact), tgp.evidence);
    if (!gpEv) return null;
    const nextGp = { ...bgp, evidence: bEv.map((e, j) => ({ ...e, fact: gpEv[j] })) };
    for (const k of PLAN_TEXTS) {
      if (typeof bgp[k] === 'string') {
        const v = str(tgp[k]);
        if (!v) return null;
        nextGp[k] = v;
      }
    }
    const bTempo = listOf(bgp.tempo_check).filter((row) => row && typeof row === 'object');
    if (bTempo.length) {
      if (!Array.isArray(tgp.tempo_check) || tgp.tempo_check.length !== bTempo.length) return null;
      const tempoOut = [];
      for (let j = 0; j < bTempo.length; j += 1) {
        const bt = bTempo[j];
        const tt = tgp.tempo_check[j];
        if (!tt || typeof tt !== 'object') return null;
        const should = str(tt.should);
        const actual = str(tt.actual);
        if (!should || !actual || isMechanicalQuota(should)) return null;
        const btEv = listOf(bt.evidence);
        let rowEv;
        if (btEv.length) {
          const facts = strList(btEv.map((e) => e?.fact), tt.evidence);
          if (!facts) return null;
          rowEv = btEv.map((e, k) => ({ ...e, fact: facts[k] }));
        }
        tempoOut.push({ ...bt, should, actual, ...(rowEv ? { evidence: rowEv } : {}) });
      }
      nextGp.tempo_check = tempoOut;
    }
    game_plan = nextGp;
  }

  let draft_blueprint;
  if (baseReview.draft_blueprint && typeof baseReview.draft_blueprint === 'object' && !Array.isArray(baseReview.draft_blueprint)) {
    const bbp = baseReview.draft_blueprint;
    const tbp = tr.draft_blueprint;
    if (!tbp || typeof tbp !== 'object' || Array.isArray(tbp)) return null;
    const nextBp = {};
    for (const k of BLUEPRINT_TEXTS) {
      const v = str(tbp[k]);
      if (!v || isMechanicalQuota(v)) return null;
      nextBp[k] = v;
    }
    const baseMine = listOf(bbp.my_team_roles).filter((r) => r && typeof r === 'object');
    const baseEnemy = listOf(bbp.enemy_roles).filter((r) => r && typeof r === 'object');
    const mineJobs = strList(baseMine.map((r) => r.job), tbp.my_team_roles);
    const enemyJobs = strList(baseEnemy.map((r) => r.job), tbp.enemy_roles);
    if (!mineJobs || !enemyJobs || mineJobs.some(isMechanicalQuota) || enemyJobs.some(isMechanicalQuota)) return null;
    nextBp.my_team_roles = baseMine.map((r, j) => ({ hero: r.hero, job: mineJobs[j] }));
    nextBp.enemy_roles = baseEnemy.map((r, j) => ({ hero: r.hero, job: enemyJobs[j] }));
    const baseSteps = listOf(bbp.teamfight_steps);
    const trSteps = strList(baseSteps, tbp.teamfight_steps);
    if (!trSteps || trSteps.length < 2 || trSteps.some((s) => isMechanicalQuota(s) || distanceRulerAdvice(s).length > 0)) return null;
    nextBp.teamfight_steps = trSteps;
    draft_blueprint = nextBp;
  }

  // Guard invariants on translated prose:
  // 1. Every verified fact field must preserve only numbers and clocks present in its corresponding verified source field.
  // 2. No field may introduce clock times absent from the verified base review or introduce vision claims.
  const factPairs = [
    [typeof baseReview.verdict === 'string' ? baseReview.verdict : '', verdict ?? ''],
    ...baseStory.flatMap((b, i) => [
      [b.title ?? '', story[i].title],
      [b.detail ?? '', story[i].detail],
      ...listOf(b.evidence).map((e, j) => [e?.fact ?? '', story[i].evidence?.[j]?.fact ?? '']),
    ]),
    ...baseHighlights.flatMap((b, i) => [
      [b.title ?? '', highlights[i].title],
      [b.detail ?? '', highlights[i].detail],
      ...listOf(b.evidence).map((e, j) => [e?.fact ?? '', highlights[i].evidence?.[j]?.fact ?? '']),
    ]),
  ];
  for (let i = 0; i < baseFindings.length; i += 1) {
    const bf = baseFindings[i];
    const tf = findings[i];
    factPairs.push([bf.title ?? '', tf.title], [bf.claim ?? '', tf.claim]);
    const bEv = listOf(bf.evidence);
    for (let j = 0; j < bEv.length; j += 1) factPairs.push([bEv[j]?.fact ?? '', tf.evidence[j]?.fact ?? '']);
    const bActs = listOf(bf.actions);
    for (let j = 0; j < bActs.length; j += 1) {
      factPairs.push([bActs[j]?.when ?? '', tf.actions?.[j]?.when ?? '']);
      factPairs.push([bActs[j]?.do ?? '', tf.actions?.[j]?.do ?? '']);
      factPairs.push([bActs[j]?.why ?? '', tf.actions?.[j]?.why ?? '']);
    }
  }
  const baseBlindSpots = listOf(baseReview.blind_spots);
  for (let i = 0; i < baseBlindSpots.length; i += 1) {
    factPairs.push([baseBlindSpots[i] ?? '', blind_spots[i] ?? '']);
  }
  if (baseReview.game_plan && typeof baseReview.game_plan === 'object' && game_plan) {
    for (const k of PLAN_TEXTS) if (typeof baseReview.game_plan[k] === 'string') factPairs.push([baseReview.game_plan[k], game_plan[k]]);
    const bEv = listOf(baseReview.game_plan.evidence);
    for (let j = 0; j < bEv.length; j += 1) factPairs.push([bEv[j]?.fact ?? '', game_plan.evidence[j]?.fact ?? '']);
    const bTempo = listOf(baseReview.game_plan.tempo_check);
    for (let j = 0; j < bTempo.length; j += 1) {
      factPairs.push([bTempo[j]?.should ?? '', game_plan.tempo_check?.[j]?.should ?? '']);
      factPairs.push([bTempo[j]?.actual ?? '', game_plan.tempo_check?.[j]?.actual ?? '']);
      const btEv = listOf(bTempo[j]?.evidence);
      for (let k = 0; k < btEv.length; k += 1) factPairs.push([btEv[k]?.fact ?? '', game_plan.tempo_check?.[j]?.evidence?.[k]?.fact ?? '']);
    }
  }
  if (baseReview.draft_blueprint && typeof baseReview.draft_blueprint === 'object' && draft_blueprint) {
    for (const k of BLUEPRINT_TEXTS) factPairs.push([baseReview.draft_blueprint[k] ?? '', draft_blueprint[k] ?? '']);
    const bMine = listOf(baseReview.draft_blueprint.my_team_roles);
    const bEnemy = listOf(baseReview.draft_blueprint.enemy_roles);
    for (let j = 0; j < bMine.length; j += 1) factPairs.push([bMine[j]?.job ?? '', draft_blueprint.my_team_roles[j]?.job ?? '']);
    for (let j = 0; j < bEnemy.length; j += 1) factPairs.push([bEnemy[j]?.job ?? '', draft_blueprint.enemy_roles[j]?.job ?? '']);
    const bSteps = listOf(baseReview.draft_blueprint.teamfight_steps);
    for (let j = 0; j < bSteps.length; j += 1) factPairs.push([bSteps[j] ?? '', draft_blueprint.teamfight_steps?.[j] ?? '']);
  }
  for (const [b, c] of factPairs) if (!factsMatchSource(b, c)) return null;

  const allowedClocks = clocksIn(extractTranslatable({...baseReview,players:undefined}));
  // The cards' figures are not in here: each was settled on its own by `figureIn` (its clocks and numbers are the
  // base figure's exactly, and it claims no sight), so an optional figure cannot cost the translation.
  const candidateProse = {
    verdict,
    ...(story.length ? { story: story.map((s) => ({ title: s.title, detail: s.detail, ...(s.evidence ? { evidence: s.evidence.map((e) => e.fact) } : {}) })) } : {}),
    highlights: highlights.map((h) => ({ title: h.title, detail: h.detail, ...(h.evidence ? { evidence: h.evidence.map((e) => e.fact) } : {}) })),
    blind_spots,
    findings: findings.map((f) => ({
      title: f.title,
      claim: f.claim,
      ...(f.actions?.length ? { actions: f.actions.map((a) => ({ when: a.when, do: a.do, why: a.why })) } : {}),
      evidence: f.evidence.map((e) => e.fact),
    })),
    ...(game_plan ? {
      game_plan: {
        ...Object.fromEntries(PLAN_TEXTS.filter((k) => typeof game_plan[k] === 'string').map((k) => [k, game_plan[k]])),
        evidence: (game_plan.evidence ?? []).map((e) => e.fact),
        ...(game_plan.tempo_check ? {
          tempo_check: game_plan.tempo_check.map((row) => ({
            should: row.should,
            actual: row.actual,
            ...(row.evidence ? { evidence: row.evidence.map((e) => e.fact) } : {}),
          })),
        } : {}),
      },
    } : {}),
    ...(draft_blueprint ? {
      draft_blueprint: {
        ...Object.fromEntries(BLUEPRINT_TEXTS.map((k) => [k, draft_blueprint[k]])),
        my_team_roles: draft_blueprint.my_team_roles.map((r) => r.job),
        enemy_roles: draft_blueprint.enemy_roles.map((r) => r.job),
        teamfight_steps: draft_blueprint.teamfight_steps,
      },
    } : {}),
  };
  for (const c of clocksIn(candidateProse)) if (!allowedClocks.has(c)) return null;
  const descriptiveProse = {
    verdict,
    ...(candidateProse.story ? { story: candidateProse.story } : {}),
    highlights: candidateProse.highlights,
    blind_spots,
    findings: findings.map((f) => ({ title: f.title, claim: f.claim, evidence: f.evidence.map((e) => e.fact) })),
    ...(game_plan ? {
      game_plan: {
        ...Object.fromEntries(PLAN_TEXTS.filter((k) => typeof game_plan[k] === 'string').map((k) => [k, game_plan[k]])),
        evidence: (game_plan.evidence ?? []).map((e) => e.fact),
        ...(game_plan.tempo_check ? {
          tempo_check: game_plan.tempo_check.map((row) => ({
            actual: row.actual,
            ...(row.evidence ? { evidence: row.evidence.map((e) => e.fact) } : {}),
          })),
        } : {}),
      },
    } : {}),
    ...(draft_blueprint ? {
      draft_blueprint: {
        our_strengths: draft_blueprint.our_strengths,
        our_weaknesses: draft_blueprint.our_weaknesses,
        win_condition: draft_blueprint.win_condition,
        my_team_roles: draft_blueprint.my_team_roles.map((r) => r.job),
        enemy_roles: draft_blueprint.enemy_roles.map((r) => r.job),
      },
    } : {}),
  };
  const forwardProse = [
    ...findings.flatMap((f) => (f.actions ?? []).flatMap((a) => [a.when, a.do, a.why])),
    ...(game_plan?.tempo_check ? game_plan.tempo_check.map((row) => row.should) : []),
    ...(draft_blueprint?.teamfight_steps ?? []),
  ];
  if (hasSightClaim(descriptiveProse, false) || hasSightClaim(forwardProse, true)) return null;

  const {players:sourcePlayers,...base}=baseReview;
  const players=Array.isArray(sourcePlayers) && Array.isArray(tr.players) && sourcePlayers.length===tr.players.length
    ? sourcePlayers.flatMap((row,i)=>{
      const text=str(tr.players[i]);
      return text && checkedCue(text,lang,row.clips?.[0]?.at,Object.keys(heroes)) &&
        factsMatchSource(row.text,text) && verifyText(text,[{fact:row.text}],[],{lang}).ok ? [{...row,text}]:[];
    }):[];
  const built = nameHeroes({
    ...base,
    ...(players.length?{players}:{}),
    lang,
    verdict: verdict ?? '',
    ...(story.length ? { story } : {}),
    highlights,
    findings,
    ...(draft_blueprint ? { draft_blueprint } : {}),
    blind_spots,
    ...(game_plan ? { game_plan } : {}),
  }, heroes, places);

  if (sources) {
    const check = verifyReview(built, sources, [], { lang, kbSources });
    const onFigure = (p) => p.where === 'highlight_headline' || p.where === 'finding_headline';
    // Reject on any hard error (including `language` when a zh field lacks CJK) or leaked engine `key`.
    // For soft `english` loanwords inside an otherwise fluent Chinese review, tolerate incidental
    // 1–3 word gaming borrowings instead of discarding the entire translation and re-running a 200k-token review.
    const zhEnglishExceeded = (() => {
      if (lang !== 'zh') return false;
      const allWords = new Set();
      for (const p of check.problems) {
        if (onFigure(p) || p.kind !== 'english') continue;
        const words = String(p.text ?? '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
        if (words.length >= 4) return true;
        for (const w of words) allWords.add(w);
      }
      return allWords.size >= 8;
    })();
    if (zhEnglishExceeded || check.problems.some((p) => !onFigure(p) && (!p.soft || p.kind === 'key'))) return null;
    // A figure ships in this language when it holds in this language's words and nothing was found against it;
    // one that does not leaves its card, and the card stands.
    const figureHolds = (where, held, i) => held.has(i) && !check.problems.some((p) => p.where === where && p.index === i);
    return {
      ...built,
      ...(Array.isArray(built.highlights) ? { highlights: built.highlights.map((h, i) => (h?.headline && !figureHolds('highlight_headline', check.headlines.highlights, i) ? withFigure(h, null) : h)) } : {}),
      ...(Array.isArray(built.findings) ? { findings: built.findings.map((f, i) => (f?.headline && !figureHolds('finding_headline', check.headlines.findings, i) ? withFigure(f, null) : f)) } : {}),
    };
  }

  return built;
}

/** Parse a JSON object from model text, tolerating code fences and minor JSON glitches. */
export function parseTranslationJson(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const slice = text.slice(start, end + 1);
  try {
    const parsed = JSON.parse(slice);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    try {
      const parsed = JSON.parse(jsonrepair(slice));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
}

export const TRANSLATE_SYSTEM = [
  'You are a precise Dota 2 coaching translator.',
  'Translate the provided verified match review JSON into each requested target language.',
  'STRICT RULES:',
  '1. Preserve the EXACT JSON structure, array lengths, and key names for every language.',
  '2. Keep EVERY game clock time (e.g. 27:27, 30:26, -0:30) and EVERY number (counts, gold, damage, seconds, percentages) EXACTLY identical — never round, drop, or alter any number. Use a dot "." for decimals (e.g. 3.4), never a comma.',
  '3. Use the provided hero_names and place_names for each target language. For Russian and Spanish, keep standard English Dota 2 hero/item/ability names (e.g. Phantom Assassin, Black King Bar, Blink Dagger) and write natural coaching prose in the target language.',
  '4. Keep the direct, evidence-based coaching tone ("you" / "你" / "ты" / "tú"). Never add new facts, tool names, or record IDs.',
  '5. Output ONLY one valid JSON object whose top-level keys are the requested language codes. No markdown fences or extra text.',
].join('\n');

/**
 * Translate a verified review into all remaining site languages.
 * Never throws: if translation fails for any language, that language is simply omitted.
 *
 * @param {{ complete: Function, review: any, sourceLang: string, targetLangs?: string[], trace?: any, sources?: any[] | null, signal?: AbortSignal, onEvent?: (e: object) => void }} o
 */
export async function translateReview({ complete, review, sourceLang, targetLangs, trace = null, sources = null, kbSources = null, signal, onEvent }) {
  const src = normalizeUiLang(sourceLang);
  const targets = [...new Set((targetLangs ?? SUPPORTED_LANGS.filter((l) => l !== src)).map(normalizeUiLang).filter((l) => l !== src))];
  const usageAcc = createUsageAccumulator();
  let steps = 0;
  const reviews = {};
  if (!complete || !review || !targets.length) return { reviews, steps, usage: usageAcc.snapshot() };

  const payload = extractTranslatable(review);
  const namesByLang = Object.fromEntries(targets.map((l) => [l, {
    heroes: trace ? heroNames(trace, l) : {},
    places: placeNames(l),
  }]));

  const runOnce = async (langs) => {
    onEvent?.({ type: 'translating', langs });
    const req = {
      source_language: `${src} (${LANG_LABEL[src]})`,
      target_languages: Object.fromEntries(langs.map((l) => [l, LANG_LABEL[l]])),
      hero_names: Object.fromEntries(langs.map((l) => [l, namesByLang[l].heroes])),
      place_names: Object.fromEntries(langs.map((l) => [l, namesByLang[l].places])),
      review: payload,
    };
    const res = await complete({
      system: TRANSLATE_SYSTEM,
      messages: [{ role: 'user', content: JSON.stringify(req) }],
      tools: [],
      signal,
    });
    steps += 1;
    usageAcc.add(res?.usage);
    const raw = typeof res?.text === 'string' ? res.text : '';
    const parsed = parseTranslationJson(raw);
    if (parsed) {
      for (const l of langs) {
        if (reviews[l]) continue;
        const built = applyTranslation(review, parsed[l], l, { ...namesByLang[l], sources, kbSources });
        if (built) reviews[l] = built;
      }
    }
    return raw.trim().length > 0;
  };

  try {
    const hadText = await runOnce(targets);
    const missing = targets.filter((l) => !reviews[l]);
    if (hadText && missing.length > 0 && !signal?.aborted) {
      await runOnce(missing);
    }
  } catch {
    // Translation is best-effort after the verified primary review: never discard the verified primary review.
  }

  return { reviews, steps, usage: usageAcc.snapshot() };
}
