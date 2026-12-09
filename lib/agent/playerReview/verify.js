/**
 * Deterministic verification & sanitization for Player-Level Cross-Match Coach v2 (`dota2.ai/player-review@2`).
 *
 * Enforces every repository invariant with dual-pool grounding:
 * 1. Replay / Dossier Pool (`replayFacts`): numbers, percentages, clocks, refs, and match IDs
 *    strictly from `dossier` and `inspect_match_replay` results — `evidence[].fact` MUST pass
 *    strictly against this pool (Wiki/STRATZ reference numbers never fake match evidence).
 * 2. Reference / Mechanics Pool (`refFacts`): verified constants/percentages from
 *    `hero_playbook_reference` and `mechanics_lookup` (`isKbVerifiedSource`), admitted for
 *    `verdict`, `root_causes[].claim`, `fix`, `win_playbook`, and follow-up `ask` prose.
 * 3. Zero fog-of-war / vision claims (`sightClaims`), zero external URLs (`urlClaims`),
 *    and strict 4-language UI script lock (`en` | `zh` | `ru` | `es`).
 */
import { distanceRulerAdvice, pastSightClaims, sightClaims, urlClaims } from '../review/verify.js';
import { nameHeroes } from '../review/toolkit.js';
import { placeNames } from '../places.js';
import { stripExternalUrls, stripSightSentences } from '../verifiedRunner.js';
import { isKbVerifiedSource, isWikiReferenceResult } from '../wikiLookup.js';
import { STATIC_HEROES } from '../../../packages/review-engine/src/staticHeroes.js';
import {
  MAX_BLIND_SPOTS,
  MAX_PLAYBOOK_STEPS,
  MAX_PRIORITY_MATCHES,
  MAX_ROOT_CAUSES,
  MAX_STRENGTHS,
  PLAYBOOK_STAGES,
} from './schema.js';

const MATCH_ID_IN_TEXT_RE = /\b[1-9]\d{7,11}\b/g;
const PCT_IN_TEXT_RE = /(?<!\d)(\d{1,3}(?:\.\d{1,2})?)\s*%/g;
const LARGE_NUM_RE = /(?<!\d[.,:/-])\b(\d{3,6})(?:\.\d+)?\b(?![.,:/-]\d|\s*%)/g;
const CLOCK_IN_TEXT_RE = /(?<!\d[:.-])\b(\d{1,2}):([0-5]\d)\b(?![:.-]\d)/g;
const PLAYBOOK_STAGE_SET = new Set(PLAYBOOK_STAGES);
const ITEM_KEY_RE = /^[a-z0-9_]{2,40}$/;

const DEFAULT_BLIND_SPOTS = {
  en: ['Match summaries and replays do not record fog of war, ward vision, or team voice comms.'],
  zh: ['对局汇总与录像均不包含战争迷雾、视野信息或队内语音沟通。'],
  ru: ['Сводки и реплеи не содержат туман войны, обзор и голосовой чат команды.'],
  es: ['Los resúmenes y repeticiones no registran la niebla de guerra, la visión ni el chat de voz.'],
};

/** Round-number cue allowed ONLY in prospective coaching advice (`isAdvice: true`), never in factual claims or `evidence[].fact`. */
const ADVICE_ROUND_NUMBERS = new Set([1000]);
/** Clean round gold/buyback cue thresholds allowed ONLY in purely prospective `when`/`do` cues (never in `evidence`, `claim`, `verdict`, or `why`). */
const PROSPECTIVE_ROUND_CUES = new Set([500, 1000, 1500, 2000, 2500, 3000, 4000]);
/** Standard Dota 2 phase boundary clocks allowed in coaching prose without a specific match timestamp. */
const STANDARD_PHASE_CLOCKS = new Set([
  '0:00', '3:00', '6:00', '7:00', '10:00', '14:00', '15:00', '20:00', '21:00', '25:00', '30:00', '35:00', '40:00', '45:00', '60:00',
]);

const SKIP_FACT_KEYS = new Set([
  'start_time',
  'end_time',
  'started_at',
  'ended_at',
  'played_at',
  'account_id',
  'match_id',
  'hero_id',
  'hero_filter_id',
  'slot',
  'game_mode',
  'lobby_type',
  'lane_role',
  'leaver_status',
  'avg_rank_tier',
  'average_rank',
  'row',
]);

const HARD_PROSE_ERROR_KINDS = new Set([
  'unknown_match_id',
  'unsupported_pct',
  'unsupported_number',
  'unsupported_count',
  'unsupported_clock',
  'advice_ruler',
]);

const heroNamesByLangCache = new Map();
function playerHeroNamesMap(lang) {
  const key = lang === 'zh' ? 'zh' : 'en';
  let map = heroNamesByLangCache.get(key);
  if (!map) {
    map = {};
    for (const h of Object.values(STATIC_HEROES ?? {})) {
      if (h?.internalSlug) map[h.internalSlug] = key === 'zh' ? (h.nameZh ?? h.nameEn ?? h.internalSlug) : (h.nameEn ?? h.internalSlug);
    }
    heroNamesByLangCache.set(key, map);
  }
  return map;
}

function replaceEngineKeys(text, lang) {
  if (typeof text !== 'string' || !text) return text;
  return nameHeroes({ verdict: text }, playerHeroNamesMap(lang), placeNames(lang)).verdict;
}

const ORDINAL_RE = /第\s*\d+\s*(?:场|局|个|把|名|位|件|波)|\b\d+(?:st|nd|rd|th)\b/gi;
const PROSPECTIVE_ADVICE_CUE_RE = /(?:^|[\s，,；;])(?:建议|推荐|优先|尽量|尝试|下一局|下次|如果|若|不要|避免|留足|预留|提前|盯紧|控制在|suggest|recommend|prioritize|try\b|aim\b|next game|if you\b|avoid\b|keep\b|save\b|советую|рекомендую|попробуй|старайся|избегай|recomiendo|sugiero|intenta|prioriza|evita)/i;
const PAST_FACTUAL_CUE_RE = /(?:你(?:近|最近|输了|赢了|场均|平均|当前|已经|在\s*\d+)|(?:这|该|本|上)局|这几局|近\s*\d+|最近\s*\d+|场均|平均|连败|连胜|\d+\s*胜\s*[-–/ ]?\s*\d+\s*负|you (?:lost|won|played|averaged?|have|died)|your (?:last|recent)|\b(?:in|this|that)\s+(?:match|game)\b|averaged?|averaging|\b\d+\s*[Ww]\s*[-–/]\s*\d+\s*[Ll]\b|проиграл|выиграл|в среднем|серия|perdiste|ganaste|promedio|racha de)/i;
const PAST_TENSE_STAT_RE = new RegExp(
  `${PAST_FACTUAL_CUE_RE.source}|\\b(?:was|were|had|did|lost|won|played|died|averaged?)\\b|было|была|были|был|fue|fueron|estuvo|ten[ií]a`,
  'i',
);
/** Affirmative prospective/action sentence cues required before relaxing count/clock checks inside `when`/`do`. */
const PROSPECTIVE_WHEN_DO_CUE_RE = new RegExp(
  `${PROSPECTIVE_ADVICE_CUE_RE.source}|(?:^|[\\s，,；;])(?:当|在|进入|看到|等到|补齐|补出|出完|拿到|留好|留足|预留|先|打|推|控|撤|退|保|补|刷|买|开|when\\b|once\\b|before\\b|after\\b|until\\b|while\\b|hold\\b|farm\\b|buy\\b|push\\b|ward\\b|place\\b|smoke\\b|roshan\\b|когда|если|перед|после|купи|оставь|cuando|antes|despu[eé]s|compra|guarda)`,
  'i',
);
/** Affirmative HP/mana resource-threshold context adjacent to a percentage token in `when`/`do`. */
const PROSPECTIVE_RESOURCE_PCT_BEFORE_RE = /(?:血量|生命(?:值)?|蓝量|魔法(?:值)?|状态|\bhp\b|\bhealth\b|\bmana\b|здоровь\w*|ман\w*|\bvida\b|\bsalud\b|\bman[aá]\b)[^，。；！？,.;!?\n]{0,12}$/i;
const PROSPECTIVE_RESOURCE_PCT_AFTER_RE = /^[^，。；！？,.;!?\n]{0,8}(?:血量|血|生命(?:值)?|蓝量|蓝|魔法(?:值)?|\bhp\b|\bhealth\b|\bmana\b|здоровь\w*|ман\w*|\bvida\b|\bsalud\b|\bman[aá]\b)/i;
/** Affirmative gold/buyback cue context adjacent to a clean round 500–4000 number in `when`/`do`. */
const PROSPECTIVE_GOLD_CUE_BEFORE_RE = /(?:买活|金币|金钱|经济|差|留|存|预留|攒|凑|距|距离|\bgold\b|\bbuyback\b|\bsave\b|\bkeep\b|\breserve\b|\bwithin\b|short\s+of|золот\w*|байбек\w*|\boro\b)[^，。；！？,.;!?\n]{0,14}$/i;
const PROSPECTIVE_GOLD_CUE_AFTER_RE = /^[^，。；！？,.;!?\n]{0,6}(?:金(?:币|钱)?|块|g\b|\bgold\b|\bbuyback\b|золот\w*|\boro\b)/i;

const RECORD_PAIR_PATTERNS = [
  /\b(\d{1,3})\s*[Ww]\s*[-–/]\s*(\d{1,3})\s*[Ll]\b/g,
  /(\d{1,3})\s*胜\s*[-–/ ]?\s*(\d{1,3})\s*负/g,
  /\b(\d{1,3})\s*В\s*[-–/]\s*(\d{1,3})\s*П\b/g,
  /\b(\d{1,3})\s*V\s*[-–/]\s*(\d{1,3})\s*D\b/g,
];
const KDA_TRIPLE_RE = /(?<!\d[.:-])\b(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{1,2})\b(?![.:-]\d)/g;
const FACTUAL_SMALL_PATTERNS = [
  /\b(?:lost|won|played|averaged?|averaging|avg\.?|mean|median|delta(?:\s+of)?|difference(?:\s+of)?|streak(?:\s+of)?|last|recent|past)\s+(\d{1,3}(?:\.\d{1,2})?)\b/gi,
  /\b(\d{1,3}(?:\.\d{1,2})?)\s*(?:-?\s*game\s+(?:losing|loss|win|winning)\s+streak|losing\s+streak|win(?:ning)?\s+streak|wins?|losses?|defeats?|games?|matches?|heroes?|kills?|deaths?|assists?)\b/gi,
  /\bof\s+(?:your\s+)?(?:last\s+|recent\s+)?(\d{1,3})\s+(?:games?|matches?)\b/gi,
  /(?:连败|连胜|输了|赢了|胜局|败局|场均|平均|阵亡|击杀|助攻|差值(?:达|为)?|近|最近)\s*(\d{1,3}(?:\.\d{1,2})?)/g,
  /(\d{1,3}(?:\.\d{1,2})?)\s*(?:连败|连胜|胜|负|场|局|把|个英雄|次阵亡|次击杀|次助攻|人头)/g,
  /(?:серия\s+(?:из\s+)?|проиграл[иа]?\s+|выиграл[иа]?\s+|в\s+среднем\s+|последн(?:их|ие)\s+)(\d{1,3}(?:\.\d{1,2})?)/gi,
  /(\d{1,3}(?:\.\d{1,2})?)\s*(?:поражен\w*|побед\w*|матч\w*|игр\w*|смерт\w*|убийств\w*|геро\w*)/gi,
  /(?:racha\s+de\s+|perdiste\s+|ganaste\s+|promedio\s+de\s+|últimas?\s+)(\d{1,3}(?:\.\d{1,2})?)/gi,
  /(\d{1,3}(?:\.\d{1,2})?)\s*(?:derrotas?|victorias?|partidas?|juegos?|muertes?|asesinatos?|héroes?)/gi,
];

function secToClock(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return null;
  const whole = Math.round(sec);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function clockToSec(str) {
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(String(str ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function smallNumSupported(val, numbers) {
  const tol = Number.isInteger(val) ? 0.1 : 0.15;
  for (const n of numbers) {
    if (Math.abs(val - n) <= tol) return true;
  }
  return false;
}

function splitSentencesForInspect(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.match(/[^。！？!?\n]+(?:[。！？!?]+|$)|[^.\n]+(?:\.(?!\d)|$)/g) ?? [trimmed];
    for (const part of parts) {
      for (const s of part.split(/(?<=[.!?。！？])\s+(?=\S)/)) {
        if (s.trim()) out.push(s.trim());
      }
    }
  }
  return out;
}

function inspectSmallCountsInSentence(sentence, numbers) {
  const problems = [];
  const cleaned = sentence.replace(ORDINAL_RE, ' ');
  const checkVal = (rawNum, contextText) => {
    const val = Number(rawNum);
    if (!Number.isFinite(val) || val >= 200) return;
    if (!smallNumSupported(val, numbers)) {
      problems.push({ kind: 'unsupported_count', text: contextText.trim() });
    }
  };

  for (const re of RECORD_PAIR_PATTERNS) {
    re.lastIndex = 0;
    for (const m of cleaned.matchAll(re)) {
      checkVal(m[1], m[0]);
      checkVal(m[2], m[0]);
    }
  }
  for (const m of cleaned.matchAll(KDA_TRIPLE_RE)) {
    checkVal(m[1], m[0]);
    checkVal(m[2], m[0]);
    checkVal(m[3], m[0]);
  }
  for (const re of FACTUAL_SMALL_PATTERNS) {
    re.lastIndex = 0;
    for (const m of cleaned.matchAll(re)) {
      checkVal(m[1], m[0]);
    }
  }
  return problems;
}

/**
 * Collect dual-pool facts from `dossier` and all tool results returned during this run:
 * - `replayPool` (dossier + `inspect_match_replay`): backs `evidence[].fact` and match claims.
 * - `allPool` (replayPool + `kb_verified_facts` from `hero_playbook_reference` & `mechanics_lookup`):
 *   backs prose analysis, `fix.why`, `win_playbook`, and follow-up `ask` answers.
 */
export function collectDossierFacts(dossier, toolResults = []) {
  const validRefs = new Set(Array.isArray(dossier?.valid_refs) ? dossier.valid_refs : []);
  const validMatchIds = new Set(
    (Array.isArray(dossier?.matches) ? dossier.matches : [])
      .map((m) => Number(m?.match_id))
      .filter((n) => Number.isSafeInteger(n) && n > 0),
  );
  const matchById = new Map(
    (Array.isArray(dossier?.matches) ? dossier.matches : [])
      .filter((m) => Number.isSafeInteger(Number(m?.match_id)))
      .map((m) => [Number(m.match_id), m]),
  );

  const numbers = new Set();
  const pcts = new Set();
  const clocks = new Set();
  const refNumbers = new Set();
  const refPcts = new Set();
  const refClocks = new Set();
  /** @type {Map<number, { numbers: Set<number>, pcts: Set<number>, clocks: Set<number> }>} */
  const byMatchId = new Map();
  const bucketOf = (mid) => {
    let b = byMatchId.get(mid);
    if (!b) {
      b = { numbers: new Set(), pcts: new Set(), clocks: new Set() };
      byMatchId.set(mid, b);
    }
    return b;
  };

  const addNumTo = (set, n) => {
    if (typeof n !== 'number' || !Number.isFinite(n)) return;
    set.add(n);
    set.add(Math.abs(n));
    set.add(Math.round(Math.abs(n)));
  };
  const addPctTo = (set, p) => {
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 100) return;
    set.add(p);
    set.add(Math.round(p));
    set.add(100 - p);
    set.add(100 - Math.round(p));
  };
  const addClockTo = (clockSet, numSet, raw) => {
    if (typeof raw === 'string') {
      const sec = clockToSec(raw);
      if (sec != null) {
        clockSet.add(sec);
        addNumTo(numSet, Math.round((sec / 60) * 10) / 10);
        addNumTo(numSet, Math.floor(sec / 60));
      }
    } else if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw < 7200) {
      clockSet.add(Math.round(raw));
      addNumTo(numSet, Math.round((raw / 60) * 10) / 10);
      addNumTo(numSet, Math.floor(raw / 60));
    }
  };

  const recordNum = (n, scopeMid) => {
    addNumTo(numbers, n);
    if (scopeMid != null) addNumTo(bucketOf(scopeMid).numbers, n);
  };
  const recordPct = (p, scopeMid) => {
    addPctTo(pcts, p);
    if (scopeMid != null) addPctTo(bucketOf(scopeMid).pcts, p);
  };
  const recordClock = (raw, scopeMid) => {
    addClockTo(clocks, numbers, raw);
    if (scopeMid != null) {
      const b = bucketOf(scopeMid);
      addClockTo(b.clocks, b.numbers, raw);
    }
  };

  const WRAPPED_METRIC_KEYS = new Set(['value', 'earlier_avg', 'recent_avg', 'delta']);
  const MATCH_REF_ID_RE = /^match:(\d+)(?::[a-z_]+)?$/;

  const walkReplayObj = (v, key = '', parentKey = '', scopeMid = null) => {
    if (v == null) return;
    if (typeof v === 'string') {
      if (key === 'ref' && /^(?:match:\d+(?::[a-z_]+)?|player:[a-z_]+)$/.test(v)) {
        validRefs.add(v);
      }
      if (key === 'kda') {
        const km = /^(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{1,2})$/.exec(v.trim());
        if (km) {
          recordNum(Number(km[1]), scopeMid);
          recordNum(Number(km[2]), scopeMid);
          recordNum(Number(km[3]), scopeMid);
        }
      }
      if (/(?:clock|at|from|to|bought_back|roshan_at|first_held)$/.test(key) && /^\d{1,2}:[0-5]\d$/.test(v.trim())) {
        recordClock(v.trim(), scopeMid);
      }
      return;
    }
    if (typeof v === 'number' && Number.isFinite(v)) {
      recordNum(v, scopeMid);
      if (key === 't' && v >= 0 && v < 7200) recordClock(v, scopeMid);
      if (/(?:^|_)(?:min|minute|minutes)(?:$|_)/i.test(key) && v >= 0 && v < 180) {
        recordClock(v * 60, scopeMid);
      }
      const effectiveKey = WRAPPED_METRIC_KEYS.has(key) && parentKey ? parentKey : key;
      const absV = Math.abs(v);
      if (/(?:^|_)(?:pct|percent)(?:$|_)/i.test(effectiveKey) && absV <= 100) {
        recordPct(absV, scopeMid);
      } else if (/(?:^|_)(?:rate|share|ratio)(?:$|_)/i.test(effectiveKey) && absV <= 1) {
        recordPct(Math.round(absV * 100), scopeMid);
        recordPct(Math.round(absV * 1000) / 10, scopeMid);
      }
      return;
    }
    if (Array.isArray(v)) {
      for (const item of v) walkReplayObj(item, key, parentKey, scopeMid);
      return;
    }
    if (typeof v === 'object') {
      let nextScope = scopeMid;
      const ownMid = Number(v.match_id);
      if (Number.isSafeInteger(ownMid) && validMatchIds.has(ownMid)) {
        nextScope = ownMid;
      } else if (typeof v.ref === 'string') {
        const rm = MATCH_REF_ID_RE.exec(v.ref);
        if (rm) {
          const refMid = Number(rm[1]);
          if (validMatchIds.has(refMid)) nextScope = refMid;
        }
      }
      if (typeof v.wins === 'number' && typeof v.decided === 'number' && v.decided > 0) {
        recordPct(Math.round((v.wins / v.decided) * 100), nextScope);
      }
      if (typeof v.wins === 'number' && typeof v.losses === 'number' && v.wins + v.losses > 0) {
        recordPct(Math.round((v.wins / (v.wins + v.losses)) * 100), nextScope);
      }
      if (typeof v.total === 'number' && typeof v.sample_games === 'number' && v.sample_games > 0) {
        recordNum(Math.round((v.total / v.sample_games) * 10) / 10, nextScope);
      }
      for (const [k, child] of Object.entries(v)) {
        if (SKIP_FACT_KEYS.has(k) || k === 'wiki_cast_constraints') continue;
        walkReplayObj(child, k, key, nextScope);
      }
    }
  };

  walkReplayObj(dossier);

  for (const res of (Array.isArray(toolResults) ? toolResults : [])) {
    if (!res || typeof res !== 'object') continue;
    if (isWikiReferenceResult(res)) {
      if (isKbVerifiedSource(res)) {
        const vf = res.kb_verified_facts;
        for (const c of (Array.isArray(vf.constants) ? vf.constants : [])) addNumTo(refNumbers, c);
        for (const d of (Array.isArray(vf.durations) ? vf.durations : [])) addNumTo(refNumbers, d);
        for (const p of (Array.isArray(vf.percentages) ? vf.percentages : [])) addPctTo(refPcts, p);
        for (const mc of (Array.isArray(vf.map_clocks) ? vf.map_clocks : [])) addClockTo(refClocks, refNumbers, mc);
      }
      continue;
    }
    // Replay inspection tool output (`inspect_match_replay`): enters replay fact pool.
    walkReplayObj(res);
  }

  const allNumbers = new Set([...numbers, ...refNumbers]);
  const allPcts = new Set([...pcts, ...refPcts]);
  const allClocks = new Set([...clocks, ...refClocks]);

  return {
    validRefs,
    validMatchIds,
    matchById,
    byMatchId,
    numbers,
    pcts,
    clocks,
    allNumbers,
    allPcts,
    allClocks,
  };
}

/**
 * Scope an evidence row's replay fact pool strictly to the cited match(es) whenever `refs`
 * cites only match-specific `match:<id>[:section]` refs (no aggregate `player:*` ref),
 * preventing numbers/clocks from Match A from backing evidence citing Match B.
 */
function factsForEvidence(ev, facts) {
  const refs = Array.isArray(ev?.refs) ? ev.refs : [];
  if (refs.some((r) => typeof r === 'string' && r.startsWith('player:'))) return facts;
  const cited = new Set();
  for (const r of refs) {
    const m = /^match:(\d+)(?::[a-z_]+)?$/.exec(String(r ?? ''));
    if (m) {
      const id = Number(m[1]);
      if (facts.validMatchIds.has(id)) cited.add(id);
    }
  }
  for (const mid of (Array.isArray(ev?.match_ids) ? ev.match_ids : [])) {
    const id = Number(mid);
    if (facts.validMatchIds.has(id)) cited.add(id);
  }
  if (cited.size === 0) return facts;
  const citedList = [...cited];
  if (!citedList.every((id) => facts.byMatchId?.has(id))) return facts;
  const scopedNumbers = new Set();
  const scopedPcts = new Set();
  const scopedClocks = new Set();
  if (citedList.length > 1) scopedNumbers.add(citedList.length);
  for (const id of citedList) {
    const b = facts.byMatchId.get(id);
    for (const n of b.numbers) scopedNumbers.add(n);
    for (const p of b.pcts) scopedPcts.add(p);
    for (const c of b.clocks) scopedClocks.add(c);
  }
  return {
    ...facts,
    validMatchIds: cited,
    numbers: scopedNumbers,
    pcts: scopedPcts,
    clocks: scopedClocks,
  };
}

function pctSupported(val, pcts) {
  for (const p of pcts) {
    if (Math.abs(val - p) <= 1.1) return true;
  }
  return false;
}

function largeNumSupported(val, numbers, validMatchIds, { isAdvice = false, allowRoundCue = false } = {}) {
  if (validMatchIds.has(val)) return true;
  if (isAdvice && ADVICE_ROUND_NUMBERS.has(val)) return true;
  if (allowRoundCue && PROSPECTIVE_ROUND_CUES.has(val)) return true;
  for (const n of numbers) {
    if (Math.abs(val - n) <= Math.max(2, Math.abs(n) * 0.015)) return true;
    if (n >= 1000 && Math.abs(val - Math.round(n / 100) * 100) <= 50) return true;
  }
  return false;
}

function clockSupported(clockStr, clockSecs) {
  if (STANDARD_PHASE_CLOCKS.has(clockStr)) return true;
  const sec = clockToSec(clockStr);
  if (sec == null) return true;
  for (const c of clockSecs) {
    if (Math.abs(sec - c) <= 5) return true;
  }
  return false;
}

export function checkLanguageScript(text, lang, { minLat = 25 } = {}) {
  if (typeof text !== 'string' || text.trim().length < 16) return null;
  const han = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const cyr = (text.match(/[\u0400-\u04ff]/g) ?? []).length;
  const lat = (text.match(/[A-Za-z]/g) ?? []).length;
  if (lang === 'zh' && han < 4 && lat > minLat) return 'expected_zh_language';
  if (lang === 'ru' && cyr < 4 && lat > minLat) return 'expected_ru_language';
  if ((lang === 'en' || lang === 'es') && (han > 6 || cyr > 6)) return `unexpected_non_${lang}_script`;
  return null;
}

/** Check a free-text snippet against dossier/tool facts, clocks, sight claims, URLs, and match IDs. */
export function inspectPlayerProse(
  text,
  facts,
  {
    lang = null,
    langMinLat = 25,
    isAdvice = false,
    allowAdviceSentences = false,
    allowRefFacts = false,
    allowForwardVision = false,
    allowBlindSpotDisclaimer = false,
    prospectiveCueOnly = false,
  } = {},
) {
  const problems = [];
  if (typeof text !== 'string' || !text.trim()) return problems;

  const numPool = allowRefFacts ? facts.allNumbers : facts.numbers;
  const pctPool = allowRefFacts ? facts.allPcts : facts.pcts;
  const clockPool = allowRefFacts ? facts.allClocks : facts.clocks;

  const sightList = allowForwardVision
    ? pastSightClaims(text)
    : sightClaims(text, { allowBlindSpotDisclaimer });
  for (const s of sightList) {
    problems.push({ kind: 'sight', text: s });
  }
  for (const u of urlClaims(text)) {
    problems.push({ kind: 'url', text: u });
  }
  if (prospectiveCueOnly) {
    for (const ruler of distanceRulerAdvice(text)) {
      problems.push({ kind: 'advice_ruler', text: ruler });
    }
  }
  for (const m of text.matchAll(MATCH_ID_IN_TEXT_RE)) {
    const id = Number(m[0]);
    if (!facts.validMatchIds.has(id)) {
      problems.push({ kind: 'unknown_match_id', text: m[0] });
    }
  }

  const checkNumericBlock = (
    block,
    { checkSmallCounts, checkClocks, allowResourcePct = false, allowGoldRoundCue = false },
  ) => {
    if (checkClocks) {
      for (const m of block.matchAll(CLOCK_IN_TEXT_RE)) {
        const raw = m[0];
        if (!clockSupported(raw, clockPool)) {
          problems.push({ kind: 'unsupported_clock', text: raw });
        }
      }
    }
    for (const m of block.matchAll(PCT_IN_TEXT_RE)) {
      const val = Number(m[1]);
      if (!Number.isFinite(val) || pctSupported(val, pctPool)) continue;
      if (allowResourcePct) {
        const idx = m.index ?? 0;
        const before = block.slice(Math.max(0, idx - 24), idx);
        const after = block.slice(idx + m[0].length, idx + m[0].length + 24);
        if (PROSPECTIVE_RESOURCE_PCT_BEFORE_RE.test(before) || PROSPECTIVE_RESOURCE_PCT_AFTER_RE.test(after)) {
          continue;
        }
      }
      problems.push({ kind: 'unsupported_pct', text: m[0] });
    }
    for (const m of block.matchAll(LARGE_NUM_RE)) {
      const val = Number(m[1]);
      if (!Number.isFinite(val) || val < 200) continue;
      if (largeNumSupported(val, numPool, facts.validMatchIds, { isAdvice })) continue;
      if (allowGoldRoundCue && PROSPECTIVE_ROUND_CUES.has(val)) {
        const idx = m.index ?? 0;
        const before = block.slice(Math.max(0, idx - 28), idx);
        const after = block.slice(idx + m[0].length, idx + m[0].length + 24);
        if (PROSPECTIVE_GOLD_CUE_BEFORE_RE.test(before) || PROSPECTIVE_GOLD_CUE_AFTER_RE.test(after)) {
          continue;
        }
      }
      problems.push({ kind: 'unsupported_number', text: m[0] });
    }
    if (checkSmallCounts) {
      problems.push(...inspectSmallCountsInSentence(block, numPool));
    }
  };

  if (prospectiveCueOnly) {
    // Next-game trigger/action cues (`when` / `do`): require AFFIRMATIVE prospective/resource context
    // before allowing any exemption — never bypass percentage, number, or count verification on
    // historical or stat statements (e.g. "The fight participation rate was 93%." or "17 deaths").
    for (const sentence of splitSentencesForInspect(text)) {
      const hasPastMarker = PAST_TENSE_STAT_RE.test(sentence);
      const isProspective = !hasPastMarker && PROSPECTIVE_WHEN_DO_CUE_RE.test(sentence);
      checkNumericBlock(sentence, {
        checkSmallCounts: hasPastMarker || !isProspective,
        checkClocks: hasPastMarker || !isProspective,
        allowResourcePct: !hasPastMarker,
        allowGoldRoundCue: !hasPastMarker,
      });
    }
  } else {
    checkNumericBlock(text, { checkSmallCounts: false, checkClocks: !isAdvice });
    if (!isAdvice) {
      const sentences = allowAdviceSentences ? splitSentencesForInspect(text) : [text];
      for (const sentence of sentences) {
        if (
          allowAdviceSentences
          && PROSPECTIVE_ADVICE_CUE_RE.test(sentence)
          && !PAST_FACTUAL_CUE_RE.test(sentence)
        ) {
          continue;
        }
        problems.push(...inspectSmallCountsInSentence(sentence, numPool));
      }
    }
  }
  if (lang) {
    const langErr = checkLanguageScript(text, lang, { minLat: langMinLat });
    if (langErr) problems.push({ kind: 'language', text: langErr });
  }
  return problems;
}

/** Inspect structured player diagnosis v2 (`dota2.ai/player-review@2`) before optional repair. */
export function inspectPlayerDiagnosis(parsed, dossier, lang, toolResults = []) {
  const facts = collectDossierFacts(dossier, toolResults);
  const problems = [];
  const pushAt = (where, items) => {
    for (const item of items) problems.push({ ...item, where });
  };
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [{ kind: 'schema', where: 'review', text: 'response must be a JSON object' }];
  }
  if (typeof parsed.verdict !== 'string' || !parsed.verdict.trim()) {
    problems.push({ kind: 'schema', where: 'verdict', text: 'missing verdict' });
  } else {
    pushAt('verdict', inspectPlayerProse(parsed.verdict, facts, { lang, allowRefFacts: true }));
  }

  const causes = Array.isArray(parsed.root_causes) ? parsed.root_causes : [];
  if (causes.length === 0) {
    problems.push({ kind: 'schema', where: 'root_causes', text: 'root_causes must contain at least 1 grounded in-game cause' });
  }
  const slicedCauses = causes.slice(0, MAX_ROOT_CAUSES);
  for (let i = 0; i < slicedCauses.length; i += 1) {
    const c = slicedCauses[i];
    if (!c || typeof c !== 'object') continue;
    const base = `root_causes[${i}]`;
    pushAt(`${base}.title`, inspectPlayerProse(c.title, facts, { allowRefFacts: true }));
    pushAt(`${base}.claim`, inspectPlayerProse(c.claim, facts, { lang, langMinLat: 50, allowRefFacts: true }));
    const evs = Array.isArray(c.evidence) ? c.evidence : [];
    if (evs.length === 0) problems.push({ kind: 'missing_evidence', where: `${base}.evidence`, text: String(c.title ?? 'root_cause') });
    for (let j = 0; j < evs.length; j += 1) {
      const ev = evs[j];
      const evPath = `${base}.evidence[${j}]`;
      const refs = Array.isArray(ev?.refs) ? ev.refs : [];
      if (refs.length === 0) problems.push({ kind: 'missing_ref', where: `${evPath}.refs`, text: String(ev?.fact ?? '') });
      for (const r of refs) {
        if (!facts.validRefs.has(r)) problems.push({ kind: 'unknown_ref', where: `${evPath}.refs`, text: String(r) });
      }
      for (const mid of (Array.isArray(ev?.match_ids) ? ev.match_ids : [])) {
        if (!facts.validMatchIds.has(Number(mid))) problems.push({ kind: 'unknown_match_id', where: `${evPath}.match_ids`, text: String(mid) });
      }
      // Evidence facts are STRICTLY replay/dossier-only (`allowRefFacts: false`) AND scoped to the cited match(es)!
      pushAt(`${evPath}.fact`, inspectPlayerProse(ev?.fact, factsForEvidence(ev, facts), { allowRefFacts: false }));
    }
    if (c.fix && typeof c.fix === 'object') {
      pushAt(`${base}.fix.when`, inspectPlayerProse(c.fix.when, facts, {
        isAdvice: true, allowRefFacts: true, allowForwardVision: true, prospectiveCueOnly: true,
      }));
      pushAt(`${base}.fix.do`, inspectPlayerProse(c.fix.do, facts, {
        lang, langMinLat: 50, isAdvice: true, allowRefFacts: true, allowForwardVision: true, prospectiveCueOnly: true,
      }));
      pushAt(`${base}.fix.why`, inspectPlayerProse(c.fix.why, facts, { lang, langMinLat: 50, isAdvice: true, allowRefFacts: true }));
    } else {
      problems.push({ kind: 'missing_fix', where: `${base}.fix`, text: String(c.title ?? 'root_cause') });
    }
  }

  const playbook = Array.isArray(parsed.win_playbook) ? parsed.win_playbook : [];
  if (playbook.length === 0) {
    problems.push({ kind: 'schema', where: 'win_playbook', text: 'win_playbook must contain at least 1 actionable rule' });
  }
  const slicedPlaybook = playbook.slice(0, MAX_PLAYBOOK_STEPS);
  for (let i = 0; i < slicedPlaybook.length; i += 1) {
    const step = slicedPlaybook[i];
    if (!step || typeof step !== 'object') continue;
    const base = `win_playbook[${i}]`;
    pushAt(`${base}.title`, inspectPlayerProse(step.title, facts, { isAdvice: true, allowRefFacts: true, allowForwardVision: true }));
    pushAt(`${base}.when`, inspectPlayerProse(step.when, facts, {
      isAdvice: true, allowRefFacts: true, allowForwardVision: true, prospectiveCueOnly: true,
    }));
    pushAt(`${base}.do`, inspectPlayerProse(step.do, facts, {
      lang, langMinLat: 50, isAdvice: true, allowRefFacts: true, allowForwardVision: true, prospectiveCueOnly: true,
    }));
    pushAt(`${base}.why`, inspectPlayerProse(step.why, facts, { lang, langMinLat: 50, isAdvice: true, allowRefFacts: true }));
  }

  const slicedStrengths = (Array.isArray(parsed.working_strengths) ? parsed.working_strengths : []).slice(0, MAX_STRENGTHS);
  for (let i = 0; i < slicedStrengths.length; i += 1) {
    const s = slicedStrengths[i];
    if (!s || typeof s !== 'object') continue;
    const base = `working_strengths[${i}]`;
    pushAt(`${base}.title`, inspectPlayerProse(s.title, facts, { allowRefFacts: true }));
    pushAt(`${base}.detail`, inspectPlayerProse(s.detail, facts, { lang, langMinLat: 50, allowRefFacts: true }));
    const evs = Array.isArray(s.evidence) ? s.evidence : [];
    for (let j = 0; j < evs.length; j += 1) {
      const ev = evs[j];
      const evPath = `${base}.evidence[${j}]`;
      for (const r of (Array.isArray(ev?.refs) ? ev.refs : [])) {
        if (!facts.validRefs.has(r)) problems.push({ kind: 'unknown_ref', where: `${evPath}.refs`, text: String(r) });
      }
      for (const mid of (Array.isArray(ev?.match_ids) ? ev.match_ids : [])) {
        if (!facts.validMatchIds.has(Number(mid))) problems.push({ kind: 'unknown_match_id', where: `${evPath}.match_ids`, text: String(mid) });
      }
      pushAt(`${evPath}.fact`, inspectPlayerProse(ev?.fact, factsForEvidence(ev, facts), { allowRefFacts: false }));
    }
  }

  const slicedPm = (Array.isArray(parsed.priority_matches) ? parsed.priority_matches : []).slice(0, MAX_PRIORITY_MATCHES);
  for (let i = 0; i < slicedPm.length; i += 1) {
    const pm = slicedPm[i];
    const base = `priority_matches[${i}]`;
    const mid = Number(pm?.match_id);
    if (!facts.validMatchIds.has(mid)) {
      problems.push({ kind: 'unknown_match_id', where: `${base}.match_id`, text: String(pm?.match_id ?? '') });
    }
    pushAt(`${base}.why`, inspectPlayerProse(pm?.why, facts, { allowRefFacts: true }));
  }

  return problems;
}

function cleanText(text, lang, { allowForwardVision = false, allowBlindSpotDisclaimer = false } = {}) {
  if (typeof text !== 'string') return '';
  let out = stripExternalUrls(text);
  if (allowForwardVision) {
    if (pastSightClaims(out).length > 0) {
      out = out
        .split(/(?<=[。！？!?\n])|(?<=\.)\s+/)
        .map((s) => s.trim())
        .filter((s) => s && pastSightClaims(s).length === 0)
        .join(' ');
    }
  } else if (allowBlindSpotDisclaimer) {
    if (sightClaims(out, { allowBlindSpotDisclaimer: true }).length > 0) {
      out = out
        .split(/(?<=[。！？!?\n])|(?<=\.)\s+/)
        .map((s) => s.trim())
        .filter((s) => s && sightClaims(s, { allowBlindSpotDisclaimer: true }).length === 0)
        .join(' ');
    }
  } else if (sightClaims(out).length > 0) {
    out = stripSightSentences(out, lang, { fallback: '' });
  }
  return replaceEngineKeys(out.trim(), lang);
}

function cleanItemKeys(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(
    raw
      .map((x) => (typeof x === 'string' ? x.trim().toLowerCase().replace(/^item_/, '') : ''))
      .filter((x) => ITEM_KEY_RE.test(x)),
  )].slice(0, 4);
}

/**
 * Drop unsupported refs, hallucinated match IDs, unsupported clocks/numbers, vision claims, and URLs
 * so every shipped `dota2.ai/player-review@2` strictly reflects dossier + verified tool facts.
 */
export function sanitizePlayerDiagnosis(parsed, dossier, lang, toolResults = []) {
  const facts = collectDossierFacts(dossier, toolResults);
  let dropped = 0;

  const hasHardProseErr = (text, opts = {}, scopeFacts = facts) => inspectPlayerProse(text, scopeFacts, opts).some(
    (p) => HARD_PROSE_ERROR_KINDS.has(p.kind),
  );

  const cleanGroundedText = (rawText, inspectOpts, cleanOpts = {}) => {
    const cleaned = cleanText(rawText, lang, cleanOpts);
    if (!cleaned) return '';
    if (!hasHardProseErr(cleaned, inspectOpts)) return cleaned;
    const sentences = splitSentencesForInspect(cleaned);
    if (sentences.length <= 1) return '';
    const kept = sentences.filter((s) => !hasHardProseErr(s, inspectOpts));
    if (!kept.length) return '';
    const joined = kept.join(' ').trim();
    if (hasHardProseErr(joined, inspectOpts)) return '';
    dropped += 1;
    return joined;
  };

  const cleanEvidenceList = (list) => {
    const out = [];
    for (const ev of (Array.isArray(list) ? list : [])) {
      if (!ev || typeof ev !== 'object') { dropped += 1; continue; }
      const refs = (Array.isArray(ev.refs) ? ev.refs : []).filter((r) => facts.validRefs.has(r));
      const matchIds = (Array.isArray(ev.match_ids) ? ev.match_ids : [])
        .map((n) => Number(n))
        .filter((n) => facts.validMatchIds.has(n));
      const fact = cleanText(ev.fact, lang);
      const scopedFacts = factsForEvidence({ refs, match_ids: matchIds }, facts);
      if (!refs.length || !fact || hasHardProseErr(fact, { allowRefFacts: false }, scopedFacts)) {
        dropped += 1;
        continue;
      }
      out.push({
        refs: [...new Set(refs)].slice(0, 4),
        ...(matchIds.length ? { match_ids: [...new Set(matchIds)].slice(0, 5) } : {}),
        fact,
      });
    }
    return out;
  };

  const prospectiveOpts = {
    isAdvice: true,
    allowRefFacts: true,
    allowForwardVision: true,
    prospectiveCueOnly: true,
  };

  const cleanFix = (rawFix) => {
    if (!rawFix || typeof rawFix !== 'object') return null;
    const when = cleanGroundedText(rawFix.when, prospectiveOpts, { allowForwardVision: true });
    const doAct = cleanGroundedText(rawFix.do, prospectiveOpts, { allowForwardVision: true });
    const why = cleanGroundedText(rawFix.why, { isAdvice: true, allowRefFacts: true });
    const items = cleanItemKeys(rawFix.items);
    if (!when || !doAct || !why) return null;
    return { when, do: doAct, why, ...(items.length ? { items } : {}) };
  };

  const root_causes = [];
  for (const c of (Array.isArray(parsed?.root_causes) ? parsed.root_causes : []).slice(0, MAX_ROOT_CAUSES)) {
    const title = cleanText(c?.title, lang);
    const claim = cleanText(c?.claim, lang);
    const evidence = cleanEvidenceList(c?.evidence);
    const fix = cleanFix(c?.fix);
    if (!title || !claim || !evidence.length || !fix || hasHardProseErr(`${title} ${claim}`, { allowRefFacts: true })) {
      dropped += 1;
      continue;
    }
    root_causes.push({ title, claim, evidence, fix });
  }

  const win_playbook = [];
  for (const s of (Array.isArray(parsed?.win_playbook) ? parsed.win_playbook : []).slice(0, MAX_PLAYBOOK_STEPS)) {
    const stage = typeof s?.stage === 'string' && PLAYBOOK_STAGE_SET.has(s.stage.trim()) ? s.stage.trim() : 'teamfight';
    const title = cleanText(s?.title, lang, { allowForwardVision: true });
    const when = cleanGroundedText(s?.when, prospectiveOpts, { allowForwardVision: true });
    const doAct = cleanGroundedText(s?.do, prospectiveOpts, { allowForwardVision: true });
    const why = cleanGroundedText(s?.why, { isAdvice: true, allowRefFacts: true });
    const items = cleanItemKeys(s?.items);
    if (
      !title || !when || !doAct || !why
      || hasHardProseErr(title, { isAdvice: true, allowRefFacts: true, allowForwardVision: true })
    ) {
      dropped += 1;
      continue;
    }
    win_playbook.push({ stage, title, when, do: doAct, why, ...(items.length ? { items } : {}) });
  }

  const working_strengths = [];
  for (const st of (Array.isArray(parsed?.working_strengths) ? parsed.working_strengths : []).slice(0, MAX_STRENGTHS)) {
    const title = cleanText(st?.title, lang);
    const detail = cleanText(st?.detail, lang);
    const evidence = cleanEvidenceList(st?.evidence);
    if (!title || !detail || !evidence.length || hasHardProseErr(`${title} ${detail}`, { allowRefFacts: true })) {
      dropped += 1;
      continue;
    }
    working_strengths.push({ title, detail, evidence });
  }

  const priority_matches = [];
  const seenPm = new Set();
  for (const pm of (Array.isArray(parsed?.priority_matches) ? parsed.priority_matches : []).slice(0, MAX_PRIORITY_MATCHES)) {
    const mid = Number(pm?.match_id);
    if (!facts.validMatchIds.has(mid) || seenPm.has(mid)) {
      dropped += 1;
      continue;
    }
    seenPm.add(mid);
    const row = facts.matchById.get(mid);
    const why = cleanGroundedText(pm?.why, { allowRefFacts: true });
    if (!why) { dropped += 1; continue; }
    priority_matches.push({
      match_id: mid,
      hero: (lang === 'zh' ? row?.zh : row?.en) ?? cleanText(pm?.hero, lang) ?? row?.hero ?? '',
      hero_slug: row?.hero ?? null,
      slot: row?.slot ?? null,
      won: row?.won ?? null,
      kda: row?.kda ?? null,
      why,
    });
  }

  const rawBlind = (Array.isArray(parsed?.blind_spots) ? parsed.blind_spots : [])
    .map((s) => cleanText(s, lang, { allowBlindSpotDisclaimer: true }))
    .filter((s) => {
      if (!s || hasHardProseErr(s, { allowRefFacts: true, allowBlindSpotDisclaimer: true })) {
        if (s) dropped += 1;
        return false;
      }
      return true;
    })
    .slice(0, MAX_BLIND_SPOTS);
  const blind_spots = rawBlind.length ? rawBlind : (DEFAULT_BLIND_SPOTS[lang] ?? DEFAULT_BLIND_SPOTS.en);

  let verdict = cleanGroundedText(parsed?.verdict, { allowRefFacts: true });
  if (!verdict) {
    if (parsed?.verdict) dropped += 1;
    verdict = root_causes[0]?.claim ?? '';
  }

  return {
    verdict,
    root_causes,
    win_playbook,
    working_strengths,
    priority_matches,
    blind_spots,
    dropped,
  };
}

/**
 * Verify sanitized diagnosis prose matches the requested UI language script.
 * Checks `verdict`, full combined prose, and narrative body paragraphs (`claim`, `do`, `why`, `detail`)
 * without falsely rejecting an entire localized review when a short technical `evidence[].fact` or
 * `when` tag contains English Dota 2 hero/item names (e.g. `Primal Beast`, `Black King Bar`, `STRATZ`).
 */
export function checkDiagnosisLanguage(sanitized, lang) {
  if (!sanitized || !lang) return null;
  const verdictErr = checkLanguageScript(sanitized.verdict, lang);
  if (verdictErr) return verdictErr;
  const bodyChunks = [
    ...(sanitized.root_causes ?? []).flatMap((c) => [
      c.claim,
      ...(c.fix ? [c.fix.do, c.fix.why] : []),
    ]),
    ...(sanitized.win_playbook ?? []).flatMap((s) => [s.do, s.why]),
    ...(sanitized.working_strengths ?? []).map((s) => s.detail),
  ].filter((s) => typeof s === 'string' && s.trim());
  for (const chunk of bodyChunks) {
    const err = checkLanguageScript(chunk, lang, { minLat: 50 });
    if (err) return err;
  }
  const allChunks = [
    sanitized.verdict,
    ...(sanitized.root_causes ?? []).flatMap((c) => [
      c.title,
      c.claim,
      ...(c.evidence ?? []).map((e) => e.fact),
      ...(c.fix ? [c.fix.when, c.fix.do, c.fix.why] : []),
    ]),
    ...(sanitized.win_playbook ?? []).flatMap((s) => [s.title, s.when, s.do, s.why]),
    ...(sanitized.working_strengths ?? []).flatMap((s) => [s.title, s.detail]),
    ...(sanitized.priority_matches ?? []).map((pm) => pm.why),
  ].filter((s) => typeof s === 'string' && s.trim());
  return checkLanguageScript(allChunks.join(' '), lang);
}

/**
 * Drop individual sentences containing factual/vision/URL errors from follow-up prose.
 * Returns `{ ok: true, text }` only if non-empty text survives with zero remaining problems
 * (including language check); otherwise returns `{ ok: false, problems }`.
 */
export function sanitizeAskAnswer(rawText, facts, lang) {
  let text = stripExternalUrls(typeof rawText === 'string' ? rawText : '');
  if (sightClaims(text).length > 0) {
    text = stripSightSentences(text, lang, { fallback: '' });
  }
  text = text.trim();
  if (!text) return { ok: false, reason: 'empty_response', problems: [] };

  const inspectOpts = { lang, allowAdviceSentences: true, allowRefFacts: true };
  const initialProblems = inspectPlayerProse(text, facts, inspectOpts);
  if (initialProblems.length === 0) return { ok: true, text: replaceEngineKeys(text, lang), droppedSentences: 0 };

  if (initialProblems.some((p) => p.kind === 'language')) {
    return { ok: false, reason: 'wrong_language', problems: initialProblems };
  }

  const lines = text.split('\n');
  let droppedSentences = 0;
  const keptLines = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (keptLines.length && keptLines[keptLines.length - 1] !== '') keptLines.push('');
      continue;
    }
    const parts = trimmed.match(/[^。！？!?\n]+(?:[。！？!?]+|$)|[^.\n]+(?:\.(?!\d)|$)/g) ?? [trimmed];
    const sentences = [];
    for (const part of parts) {
      const sub = part.split(/(?<=[.!?。！？])\s+(?=\S)/);
      for (const s of sub) if (s.trim()) sentences.push(s.trim());
    }
    const kept = [];
    for (const s of sentences) {
      if (inspectPlayerProse(s, facts, { allowAdviceSentences: true, allowRefFacts: true }).length === 0) kept.push(s);
      else droppedSentences += 1;
    }
    if (kept.length > 0) keptLines.push(kept.join(' '));
  }
  const cleaned = keptLines.join('\n').trim();
  if (!cleaned) {
    return { ok: false, reason: 'unverified', problems: initialProblems };
  }
  const remaining = inspectPlayerProse(cleaned, facts, inspectOpts);
  if (remaining.length > 0) {
    return {
      ok: false,
      reason: remaining.some((p) => p.kind === 'language') ? 'wrong_language' : 'unverified',
      problems: remaining,
    };
  }
  return { ok: true, text: replaceEngineKeys(cleaned, lang), droppedSentences };
}
