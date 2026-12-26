/**
 * The check: what a review states about the game must be in what the tools returned during the run
 * (verifyReview), and how its text is worded (wordingProblems, sightClaims).
 */
import { TRACE_TOOLS } from '../../../packages/review-engine/src/trace/index.js';
import { KNOWLEDGE_TOOLS } from '../knowledgeTools.js';
import { AGENT_TOOLS, unwrapConsolidatedSource } from '../consolidatedTools.js';
import { KNOWN_ZH_NAMES } from '../evidence.js';
import { lazyDataJson } from '../../data/jsonLoader.js';
import { findZhHeroMisnames } from './zhHeroNames.js';
import { materializeReviewSlots } from './slotRender.js';
import {
  CLOCK_RE as CLOCK,
  SECONDS_UNIT_RE as SECONDS_UNIT,
  buildFactEnvelope,
  clockToSeconds,
} from './factEnvelope.js';
import {
  BIG,
  BLUEPRINT_TEXTS,
  CLOCK_TOLERANCE,
  MAX_ACTION_ITEMS,
  MAX_BLUEPRINT_ROLES,
  MAX_BLUEPRINT_STEPS,
  MAX_FINDINGS,
  MAX_FINDING_ACTIONS,
  MAX_HIGHLIGHTS,
  MAX_HEADLINE_VALUE,
  MAX_HIGHLIGHT_EVIDENCE,
  MAX_PLAN_EVIDENCE,
  MAX_REFS,
  MAX_STORY_BEATS,
  MAX_STORY_EVIDENCE,
  MAX_TEMPO_CHECKS,
  MAX_TEMPO_EVIDENCE,
  MIN_BLUEPRINT_STEPS,
  MIN_TEMPO_CHECKS,
  PLAN_REASONS,
  PLAN_TEXTS,
  TEMPO_PHASES,
  TRIVIAL,
} from './schema.js';

const KB_ITEMS = lazyDataJson('kb/data/items-and-counters.json', { pick: 'items' });
const ITEM_NAME_TABLE = lazyDataJson('reference/data/names.json', { pick: 'items' });
const HERO_NAME_TABLE = lazyDataJson('reference/data/names.json', { pick: 'heroes' });

let cachedBkbBlockedItems = null;
function bkbBlockedItemsList() {
  if (cachedBkbBlockedItems) return cachedBkbBlockedItems;
  const out = [];
  for (const [key, item] of Object.entries(KB_ITEMS ?? {})) {
    if (!item || typeof item !== 'object') continue;
    const mech = typeof item.active_mechanics === 'string' ? item.active_mechanics : '';
    const caps = Array.isArray(item.capabilities) ? item.capabilities : [];
    if (!/blocked by debuff immunity/i.test(mech) || caps.includes('catch_pierces_bkb')) continue;
    const names = [...new Set([item.zh, item.en, ITEM_NAME_TABLE?.[key]?.zh, ITEM_NAME_TABLE?.[key]?.en].filter((s) => typeof s === 'string' && s.trim().length >= 2))];
    if (names.length) out.push({ key, names });
  }
  cachedBkbBlockedItems = out;
  return out;
}

let cachedNonBkbItems = null;
function allNonBkbItemsList() {
  if (cachedNonBkbItems) return cachedNonBkbItems;
  const byKey = new Map();
  const add = (key, rawNames) => {
    if (!key || key === 'black_king_bar') return;
    let set = byKey.get(key);
    if (!set) { set = new Set(); byKey.set(key, set); }
    for (const s of rawNames) {
      if (typeof s !== 'string') continue;
      const trimmed = s.trim();
      const isAscii = /^[\x00-\x7f]+$/.test(trimmed);
      if (isAscii ? trimmed.length >= 3 : trimmed.length >= 2) set.add(trimmed.toLowerCase());
    }
  };
  for (const [key, item] of Object.entries(KB_ITEMS ?? {})) {
    if (item && typeof item === 'object') add(key, [item.zh, item.en]);
  }
  for (const [key, item] of Object.entries(ITEM_NAME_TABLE ?? {})) {
    if (item && typeof item === 'object') add(key, [item.zh, item.en]);
  }
  cachedNonBkbItems = [...byKey.entries()]
    .map(([key, set]) => ({
      key,
      names: [...set].map((nm) => ({
        nm,
        ascii: /^[\x00-\x7f]+$/.test(nm),
      })),
    }))
    .filter((e) => e.names.length > 0);
  return cachedNonBkbItems;
}

const isWordChar = (ch) => ch !== undefined && /[a-z0-9]/i.test(ch);
function findNameInLower(haystackLower, nmLower, ascii) {
  let pos = 0;
  while ((pos = haystackLower.indexOf(nmLower, pos)) >= 0) {
    if (!ascii || (!isWordChar(haystackLower[pos - 1]) && !isWordChar(haystackLower[pos + nmLower.length]))) {
      return pos;
    }
    pos += 1;
  }
  return -1;
}

const SENTENCE_SPLIT_RE = /[。！？!?\n；;]+/;
const MECHANICS_CLAUSE_SPLIT_RE = /[。！？!?\n；;，,]+|\b(?:then|and\s+then|while|whereas|but|however|instead)\b|然后|但是|不过|而|再接|再补|换成|改用|配合/gi;
const POSITIVE_PIERCE_ZH_RE = /(?:可|能|能够|会|直接|写明可)?(?:对(?:通常的)?减益免疫(?:单位|目标)?施放|无视(?:减益|技能)免疫|穿透(?:减益免疫|技能免疫|黑皇杖|BKB)|穿\s*BKB)/i;
const POSITIVE_PIERCE_EN_RE = /\b(?:pierces?\s+(?:debuff\s+immunity|spell\s+immunity|bkb)|castable\s+on\s+(?:debuff[- ]immune|spell[- ]immune|bkb))\b/i;
const NEGATION_BEFORE_RE = /(?:不|无法|不能|难以|并不会|并非|别指望|被[^，。；！？]{0,8}挡|not\s+|cannot\s+|can't\s+|doesn't\s+|does\s+not\s+|blocked\s+by\s+|never\s+)$/i;

/**
 * Deterministic KB mechanics contradiction check: catches positive claims that a KB-verified
 * BKB-blocked item (e.g. Heaven's Halberd, Eul's, Orchid, Hex) pierces or can be cast on
 * Debuff Immune targets. Scoped to the same clause and skips when another non-BKB item becomes
 * the subject between the blocked item and the pierce claim.
 * @param {string} text
 * @returns {string[]}
 */
export function mechanicsContradictions(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const list = bkbBlockedItemsList();
  if (!list.length) return [];
  const otherItems = allNonBkbItemsList();
  const hasInterveningOtherItem = (segment, selfKey) => {
    const segLow = segment.toLowerCase();
    for (const item of otherItems) {
      if (item.key === selfKey) continue;
      for (const { nm, ascii } of item.names) {
        if (findNameInLower(segLow, nm, ascii) >= 0) return true;
      }
    }
    return false;
  };
  const hits = [];
  for (const clause of text.split(MECHANICS_CLAUSE_SPLIT_RE)) {
    if (!clause || !clause.trim()) continue;
    const lower = clause.toLowerCase();
    for (const entry of list) {
      let matchIdx = -1;
      let matchedName = '';
      for (const nm of entry.names) {
        const nmLow = nm.toLowerCase();
        const ascii = /^[\x00-\x7f]+$/.test(nmLow);
        const idx = findNameInLower(lower, nmLow, ascii);
        if (idx >= 0 && (matchIdx < 0 || idx < matchIdx)) {
          matchIdx = idx;
          matchedName = nm;
        }
      }
      if (matchIdx < 0) continue;
      // Inspect the window immediately following the item name within this clause (<= 52 chars).
      const after = clause.slice(matchIdx + matchedName.length, matchIdx + matchedName.length + 52);
      const m = POSITIVE_PIERCE_ZH_RE.exec(after) ?? POSITIVE_PIERCE_EN_RE.exec(after);
      if (!m) continue;
      const beforeClaim = after.slice(0, m.index);
      if (NEGATION_BEFORE_RE.test(beforeClaim)) continue;
      if (hasInterveningOtherItem(beforeClaim, entry.key)) continue;
      hits.push(`${matchedName} (${entry.key}) is blocked by Debuff Immunity`);
    }
  }
  return [...new Set(hits)];
}

/**
 * Extract the player's own held item timeline `{ key -> { t, clock, names } }` from tool sources
 * so false item-ordering claims ("don't put Heart before BKB" when Heart was held 10 min after BKB)
 * are caught deterministically.
 */
function collectPlayerHeldItemTimes(sources, playerHero) {
  const map = new Map();
  const secOf = (v) => (Number.isFinite(v?.t) ? v.t : clockToSeconds(v?.clock ?? v));
  const add = (key, t, nameHint = null, purchasedT = null) => {
    if (typeof key !== 'string' || !key || !Number.isFinite(t)) return;
    const prev = map.get(key);
    const nextT = prev ? Math.min(prev.t, t) : t;
    const pCandidates = [prev?.purchasedT, purchasedT].filter((x) => Number.isFinite(x));
    const nextPurchasedT = pCandidates.length ? Math.min(...pCandidates) : null;
    const names = prev?.names?.length
      ? prev.names
      : [...new Set([
        nameHint,
        ITEM_NAME_TABLE?.[key]?.zh,
        ITEM_NAME_TABLE?.[key]?.en,
        KB_ITEMS?.[key]?.zh,
        KB_ITEMS?.[key]?.en,
      ].filter((s) => typeof s === 'string' && s.trim().length >= 2))];
    map.set(key, { key, t: nextT, ...(nextPurchasedT != null ? { purchasedT: nextPurchasedT } : {}), names });
  };
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) visit(x); return; }
    for (const src of unwrapConsolidatedSource(node)) {
      if (!src || typeof src !== 'object') continue;
      const sameHero = !playerHero || !src.hero || src.hero === playerHero || src.player_hero === playerHero;
      if (sameHero && Array.isArray(src.my_big_items_in_order)) {
        for (const it of src.my_big_items_in_order) {
          if (it?.in_stash_at_end) continue;
          const pSec = secOf(it?.first_purchased);
          const sec = secOf(it?.first_held) ?? (it?.consumed_on_pickup ? secOf(it?.granted_by_tormentor) : null);
          if (sec != null) add(it.item, sec, it.name, pSec);
        }
      }
      if (sameHero && Array.isArray(src.first_big_items)) {
        for (const it of src.first_big_items) {
          if (it?.in_stash_at_end) continue;
          const pSec = secOf(it?.first_purchased);
          const sec = secOf(it?.first_held) ?? (it?.consumed_on_pickup ? secOf(it?.granted_by_tormentor) : null);
          if (sec != null) add(it.item, sec, it.name, pSec);
        }
      }
      if (sameHero && Array.isArray(src.items) && (!src.ref || String(src.ref).startsWith('items:') || src.side === 'my_team' || src.hero === playerHero)) {
        for (const it of src.items) {
          if (!it || typeof it !== 'object' || it.in_stash_at_end) continue;
          const pSec = secOf(it.first_purchased);
          const sec = secOf(it.first_held) ?? (it.consumed_on_pickup ? secOf(it.granted_by_tormentor) : null);
          if (sec != null && typeof it.item === 'string') add(it.item, sec, it.name, pSec);
        }
      }
      if (sameHero && Array.isArray(src.consumed_upgrades)) {
        for (const it of src.consumed_upgrades) {
          if (!it || typeof it !== 'object' || typeof it.item !== 'string' || it.in_stash_at_end) continue;
          const pSec = secOf(it.first_purchased);
          const sec = secOf(it.first_held) ?? secOf(it.granted_by_tormentor);
          if (sec != null) add(it.item, sec, it.name, pSec);
        }
      }
      if (typeof src.ref === 'string' && playerHero && src.ref.startsWith(`item:${playerHero}:`) && !src.in_stash_at_end) {
        const pSec = secOf(src.first_purchased);
        const sec = secOf(src.first_held) ?? secOf(src.granted_by_tormentor);
        if (sec != null && typeof src.item === 'string') add(src.item, sec, src.name, pSec);
      }
    }
  };
  for (const s of [].concat(sources ?? [])) visit(s);
  return map;
}

const fmtSimpleClock = (t) => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(Math.trunc(t)) / 60)}:${String(Math.abs(Math.trunc(t)) % 60).padStart(2, '0')}`;

const normHeroSlug = (k) => (typeof k === 'string' ? k.toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[^a-z0-9]/g, '') : '');
let cachedAllHeroes = null;
function allHeroesList() {
  if (cachedAllHeroes) return cachedAllHeroes;
  const out = [];
  for (const h of Object.values(HERO_NAME_TABLE ?? {})) {
    if (!h || typeof h !== 'object') continue;
    const slug = normHeroSlug(h.slug ?? h.en ?? '');
    if (!slug) continue;
    const names = [...new Set([h.en, h.zh].filter((s) => typeof s === 'string' && s.trim().length >= 1))]
      .map((s) => {
        const nm = s.trim().toLowerCase();
        return { nm, ascii: /^[\x00-\x7f]+$/.test(nm) };
      })
      .filter((e) => (e.ascii ? e.nm.length >= 3 : e.nm.length >= 2));
    if (names.length) out.push({ slug, names });
  }
  cachedAllHeroes = out;
  return out;
}

function findLastNameInLower(haystackLower, nmLower, ascii) {
  let pos = 0;
  let last = -1;
  while ((pos = haystackLower.indexOf(nmLower, pos)) >= 0) {
    if (!ascii || (!isWordChar(haystackLower[pos - 1]) && !isWordChar(haystackLower[pos + nmLower.length]))) {
      last = pos;
    }
    pos += 1;
  }
  return last;
}

function lastRegexIndex(re, str) {
  re.lastIndex = 0;
  let last = -1;
  let m;
  while ((m = re.exec(str)) !== null) last = m.index;
  return last;
}

const PLAYER_SUBJECT_RE = /\b(?:you|your|tú|tu|tus)\b|你|自己|\b(?:вы|ваш[а-я]*)\b/gi;
const OTHER_SUBJECT_RE = /\b(?:enemy|enemies|opponent|opponents|ally|allies|teammate|teammates|they|he|she|enemig[oa]s?|rival(?:es)?|aliad[oa]s?|ellos|él|ella)\b|敌方|对面|对手|队友|友方|他们|他|她|\b(?:враг[а-я]*|соперник[а-я]*|союзник[а-я]*|они|он|она)\b/gi;

/**
 * Deterministic item-order contradiction check: catches explicit historical claims that the player
 * bought/put item B ahead of item A when tool timelines show B was actually first held strictly
 * after A (>30 s). Scoped to the described hero so claims about allies or enemies are skipped.
 * @param {string} text
 * @param {Map<string, any>} heldMap
 * @param {{ playerHero?: string | null, heroNames?: Record<string, string> | null }} [opts]
 */
export function itemOrderContradictions(text, heldMap, opts = {}) {
  if (typeof text !== 'string' || !text.trim() || !(heldMap instanceof Map) || heldMap.size < 2) return [];
  const playerSlug = normHeroSlug(opts?.playerHero ?? '');
  const matchHeroNames = opts?.heroNames && typeof opts.heroNames === 'object' ? opts.heroNames : {};
  const playerNameEntries = [];
  const otherHeroEntries = [];
  const seenOther = new Set();
  for (const h of allHeroesList()) {
    const isPlayer = Boolean(playerSlug && h.slug === playerSlug);
    for (const nmEntry of h.names) {
      if (isPlayer) playerNameEntries.push(nmEntry);
      else if (!seenOther.has(nmEntry.nm)) { seenOther.add(nmEntry.nm); otherHeroEntries.push(nmEntry); }
    }
  }
  for (const [hk, label] of Object.entries(matchHeroNames)) {
    if (typeof label !== 'string' || !label.trim()) continue;
    const nm = label.trim().toLowerCase();
    const ascii = /^[\x00-\x7f]+$/.test(nm);
    if (ascii ? nm.length < 3 : nm.length < 1) continue;
    const slug = normHeroSlug(hk);
    if (playerSlug && slug === playerSlug) playerNameEntries.push({ nm, ascii });
    else if (!seenOther.has(nm)) { seenOther.add(nm); otherHeroEntries.push({ nm, ascii }); }
  }
  const subjectIsOtherHero = (prefix) => {
    if (!prefix || !prefix.trim()) return false;
    const low = prefix.toLowerCase();
    let lastPlayer = lastRegexIndex(PLAYER_SUBJECT_RE, prefix);
    for (const { nm, ascii } of playerNameEntries) {
      const idx = findLastNameInLower(low, nm, ascii);
      if (idx > lastPlayer) lastPlayer = idx;
    }
    let lastOther = lastRegexIndex(OTHER_SUBJECT_RE, prefix);
    for (const { nm, ascii } of otherHeroEntries) {
      const idx = findLastNameInLower(low, nm, ascii);
      if (idx > lastOther) lastOther = idx;
    }
    return lastOther > lastPlayer;
  };
  const clauseHasOtherSubject = (sentence, matchIndex) => {
    const fullPrefix = sentence.slice(0, matchIndex);
    const clausePrefix = fullPrefix.split(/[，,]/).pop() ?? '';
    if (subjectIsOtherHero(clausePrefix)) return true;
    const hasPlayerInClause = (() => {
      const low = clausePrefix.toLowerCase();
      if (lastRegexIndex(PLAYER_SUBJECT_RE, clausePrefix) >= 0) return true;
      return playerNameEntries.some(({ nm, ascii }) => findLastNameInLower(low, nm, ascii) >= 0);
    })();
    if (hasPlayerInClause) return false;
    return subjectIsOtherHero(fullPrefix);
  };
  const entries = [...heldMap.entries()].map(([k, v]) => {
    const key = v?.key ?? k;
    const names = Array.isArray(v?.names) && v.names.length
      ? v.names
      : (() => {
        const meta = ITEM_NAME_TABLE?.[key];
        const list = [
          meta?.zh,
          meta?.en,
          ...(key === 'black_king_bar' ? ['BKB'] : []),
          ...(key === 'blink' ? ['跳刀'] : []),
          ...(key === 'ultimate_scepter' ? ['A杖', '蓝杖'] : []),
          ...(key === 'aghanims_shard' ? ['魔晶'] : []),
          ...(key === 'heart' ? ['Heart', '龙心'] : []),
        ].filter((nm) => typeof nm === 'string' && nm.length >= 2);
        return list.length ? [...new Set(list)] : [key];
      })();
    return { ...v, key, names };
  });
  const matchItemsIn = (frag) => {
    if (!frag) return [];
    const low = frag.toLowerCase();
    const hits = [];
    for (const e of entries) {
      for (const nm of e.names) {
        const idx = low.indexOf(nm.toLowerCase());
        if (idx >= 0) {
          hits.push({ ...e, idx, label: nm });
          break;
        }
      }
    }
    return hits.sort((a, b) => a.idx - b.idx);
  };
  const out = [];
  const checkPair = (claimedEarlierList, claimedLaterList) => {
    for (const b of claimedEarlierList) {
      for (const a of claimedLaterList) {
        if (b.key === a.key) continue;
        // Respect both `first_purchased` and `first_held`: if item B was purchased before or near
        // item A even though delivery delayed `first_held`, do not flag a purchase-order claim as contradictory.
        const bOrderT = Number.isFinite(b.purchasedT) ? Math.min(b.t, b.purchasedT) : b.t;
        const aOrderT = Number.isFinite(a.purchasedT) ? Math.max(a.t, a.purchasedT) : a.t;
        if (b.t > a.t + 30 && bOrderT > aOrderT + 30) {
          out.push(`${b.label} (${fmtSimpleClock(b.t)}) was held after ${a.label} (${fmtSimpleClock(a.t)}), not before`);
        }
      }
    }
  };
  // Only flag assertions about what actually happened in this match — never forward-looking
  // next-game recommendations ("Next game, buy Heart before BKB" or "下局建议先出龙心再补BKB").
  const ZH_STOP_BEFORE = /(?:别再让|不要再让|别再把|不要再把|不再让|不再把)\s*([^，。；！？\n]{1,36}?)\s*(?:插到|放到|排到|出在)\s*([^，。；！？\n]{1,20}?)\s*前面/g;
  const ZH_PAST_BEFORE = /(?:先出|先买|先做)了\s*([^，。；！？\n]{1,28}?)\s*(?:再|才|然后)(?:出|买|做)\s*([^，。；！？\n]{1,24})/g;
  const ZH_PAST_BEFORE_REV = /在\s*([^，。；！？\n]{1,20}?)\s*之前(?:先)?(?:出|买|做)了\s*([^，。；！？\n]{1,28})/g;
  const EN_PAST_BEFORE = /\b(?:built|bought|got|finished|completed|rushed|queued)\s+([^,.;!\n]{2,32}?)\s+before\s+([^,.;!\n]{2,32})\b/gi;
  const EN_STOP_BEFORE = /\b(?:stop|quit|don't\s+keep|do\s+not\s+keep)\s+(?:building|buying|putting|getting|rushing)\s+([^,.;!\n]{2,32}?)\s+before\s+([^,.;!\n]{2,32})\b/gi;
  const ZH_HYPOTHETICAL_OR_FUTURE_PREFIX = /(?:如果|假如|要是|若|下局|下一把|下次|建议|应该|可以|不如|尝试|换成|改为|没有|没|并未|并非|从未|并没有|不是|绝未|未曾)[^，。；！？\n]{0,16}$/;
  const EN_HYPOTHETICAL_OR_FUTURE_PREFIX = /\b(?:should\s+have|could\s+have|would\s+have|might\s+have|had\s+you|if\s+you(?:\s+had)?|better\s+to\s+have|should|could|would|might|next\s+game|try\s+to|consider|recommend(?:ed)?\s+having|never|not|did\s+not|didn't|had\s+not|hadn't|have\s+not|haven't|has\s+not|hasn't|without|neither|nor)\s*(?:ever\s+)?$/i;

  for (const sentence of text.split(SENTENCE_SPLIT_RE)) {
    if (!sentence.trim()) continue;
    ZH_STOP_BEFORE.lastIndex = 0;
    let ms;
    while ((ms = ZH_STOP_BEFORE.exec(sentence)) !== null) {
      const earlier = matchItemsIn(ms[1]);
      let later = matchItemsIn(ms[2]);
      if (!later.length && /^[它其]/.test(ms[2].trim())) {
        const prior = matchItemsIn(sentence.slice(0, ms.index));
        if (prior.length) later = [prior[prior.length - 1]];
      }
      checkPair(earlier, later);
    }
    ZH_PAST_BEFORE.lastIndex = 0;
    let mp;
    while ((mp = ZH_PAST_BEFORE.exec(sentence)) !== null) {
      const clausePrefix = sentence.slice(0, mp.index).split(/[，,]/).pop() ?? '';
      if (ZH_HYPOTHETICAL_OR_FUTURE_PREFIX.test(clausePrefix.trim())) continue;
      if (clauseHasOtherSubject(sentence, mp.index)) continue;
      checkPair(matchItemsIn(mp[1]), matchItemsIn(mp[2]));
    }
    ZH_PAST_BEFORE_REV.lastIndex = 0;
    let mr;
    while ((mr = ZH_PAST_BEFORE_REV.exec(sentence)) !== null) {
      const clausePrefix = sentence.slice(0, mr.index).split(/[，,]/).pop() ?? '';
      if (ZH_HYPOTHETICAL_OR_FUTURE_PREFIX.test(clausePrefix.trim())) continue;
      if (clauseHasOtherSubject(sentence, mr.index)) continue;
      checkPair(matchItemsIn(mr[2]), matchItemsIn(mr[1]));
    }
    EN_PAST_BEFORE.lastIndex = 0;
    let me;
    while ((me = EN_PAST_BEFORE.exec(sentence)) !== null) {
      const clausePrefix = sentence.slice(0, me.index).split(/[，,]/).pop() ?? '';
      if (EN_HYPOTHETICAL_OR_FUTURE_PREFIX.test(clausePrefix.trim())) continue;
      if (clauseHasOtherSubject(sentence, me.index)) continue;
      checkPair(matchItemsIn(me[1]), matchItemsIn(me[2]));
    }
    EN_STOP_BEFORE.lastIndex = 0;
    let mes;
    while ((mes = EN_STOP_BEFORE.exec(sentence)) !== null) {
      checkPair(matchItemsIn(mes[1]), matchItemsIn(mes[2]));
    }
  }
  return [...new Set(out)];
}

/** Catch broken dangling parenthetical digits (e.g. "黑皇杖到手（3）之前" or "BKB (3) before") left by corrupted prose/repairs. */
const MALFORMED_FRAGMENT_RE = /(?:[\u4e00-\u9fff][（(]\s*\d{1,2}\s*[）)](?:之前|之后|前后|前|后|时|内)|[A-Za-z]\s*\(\s*\d{1,2}\s*\)\s+(?:before|after|prior\s+to)\b)/gi;
export function malformedFragments(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  return [...new Set(text.match(MALFORMED_FRAGMENT_RE) ?? [])];
}

const ALL_BRACKET_LABEL_RE = /^(?:all|all\s+brackets|全部分段|全分段|все\s+рейтинги|todos\s+los\s+rangos)$/i;

/**
 * Inspect tool sources for match-level rank/bracket signals (never descending into multi-bracket
 * reference tables like `by_bracket`, `lane_matchups`, or KB/wiki filter echoes): returns true when
 * tool outputs establish that THIS match's bracket is unknown (`match_brief.bracket === null`,
 * `bracket_basis: "not known: every bracket"`, `most_built_in_this_bracket === null`,
 * `public_items_in_this_bracket === null`, or `public_items_all_brackets` fallback) AND no match-level
 * source established a specific rank bracket for this game.
 */
function hasUnknownBracketSources(sources) {
  let sawUnknownIndicator = false;
  let sawKnownBracket = false;
  const checkBracketValue = (val) => {
    if (val === null) {
      sawUnknownIndicator = true;
      return;
    }
    if (typeof val === 'string' && val.trim()) {
      if (ALL_BRACKET_LABEL_RE.test(val.trim())) sawUnknownIndicator = true;
      else sawKnownBracket = true;
      return;
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const k = typeof val.key === 'string' ? val.key.trim() : typeof val.bracket === 'string' ? val.bracket.trim() : '';
      if (k) {
        if (ALL_BRACKET_LABEL_RE.test(k)) sawUnknownIndicator = true;
        else sawKnownBracket = true;
      }
    }
  };
  const inspectRecord = (src) => {
    if (!src || typeof src !== 'object' || Array.isArray(src)) return;
    // Skip KB/wiki reference records whose `bracket` field is only an echoed query filter, not the match's rank.
    if (src.background_only === true || src.source === 'kb' || src.source === 'wiki') return;
    if (Object.hasOwn(src, 'bracket_basis') && typeof src.bracket_basis === 'string' && src.bracket_basis.trim()) {
      if (/\bnot\s+known\b|\bunknown\b/i.test(src.bracket_basis)) sawUnknownIndicator = true;
      else sawKnownBracket = true;
    }
    if (Object.hasOwn(src, 'bracket')) {
      checkBracketValue(src.bracket);
    }
    if (Object.hasOwn(src, 'most_built_in_this_bracket')) {
      if (src.most_built_in_this_bracket === null) sawUnknownIndicator = true;
      else if (src.most_built_in_this_bracket && typeof src.most_built_in_this_bracket === 'object') {
        const b = src.most_built_in_this_bracket.bracket;
        if (typeof b === 'string' && ALL_BRACKET_LABEL_RE.test(b.trim())) sawUnknownIndicator = true;
        else sawKnownBracket = true;
      }
    }
    if (Object.hasOwn(src, 'public_items_in_this_bracket')) {
      if (src.public_items_in_this_bracket === null) sawUnknownIndicator = true;
      else if (src.public_items_in_this_bracket && typeof src.public_items_in_this_bracket === 'object') {
        const b = src.public_items_in_this_bracket.bracket;
        if (typeof b === 'string' && ALL_BRACKET_LABEL_RE.test(b.trim())) sawUnknownIndicator = true;
        else sawKnownBracket = true;
      }
    }
    if (src.public_items_all_brackets && typeof src.public_items_all_brackets === 'object') {
      sawUnknownIndicator = true;
    }
    if (src.public_source && typeof src.public_source === 'object' && typeof src.public_source.bracket === 'string' && src.public_source.bracket.trim()) {
      checkBracketValue(src.public_source.bracket);
    }
  };
  for (const s of [].concat(sources ?? [])) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
    for (const src of unwrapConsolidatedSource(s)) inspectRecord(src);
  }
  return sawUnknownIndicator && !sawKnownBracket;
}

const BRACKET_CLAIM_PATTERNS = [
  /(?:同段位|同分段|本段位|本分段|该段位|该分段|当前段位|当前分段)/g,
  /\b(?:in\s+)?(?:this|your|same|the\s+same)\s+(?:rank\s+)?bracket\b/gi,
  /(?:на\s+этом\s+рейтинге|этого\s+рейтинга|в\s+этом\s+рейтинге|на\s+тво[её]м\s+рейтинге|на\s+вашем\s+рейтинге)/gi,
  /\b(?:en\s+)?(?:este|tu|el\s+mismo|mismo)\s+rango\b/gi,
];
const BRACKET_NEG_BEFORE = /(?:没有|无|缺少|缺失|不含|未获取|未提供|未记录|未公开|未包含|无法确认|未知|不代表|并非|不是|看不到|查不到|没有提供)[^，。；！？\n]{0,12}$|\b(?:no|without|missing|lacks?|unknown|unavailable|not)\s+(?:data\s+(?:for|in)\s+)?$|(?:нет\s+данных|отсутству(?:ет|ют)|неизвестн[а-я]*)\s+(?:для|по|о)?\s*$|\b(?:sin\s+datos|no\s+hay\s+datos|desconocid[oa])\s+(?:de|para|en)?\s*$/i;
const BRACKET_NEG_AFTER = /^[^，。；！？\n]{0,10}(?:数据缺失|无数据|没有数据|未知|不可查|未记录|为空)|^(?:\s+(?:data|stats|baseline))?\s+(?:is\s+|are\s+)?(?:unknown|missing|unavailable|not\s+(?:available|recorded))\b|^[^.,;!?\n]{0,14}(?:неизвестн|отсутству|нет\s+данных|desconocid[oa]|no\s+disponible|sin\s+datos)/i;

/**
 * Deterministic bracket-scope contradiction guard: when tool outputs establish that match bracket is
 * unknown (and all-brackets fallback was served), catch positive claims calling data "同段位"/"this bracket".
 * Explicit negations ("无同段位数据", "no data for this bracket") are allowed.
 * @param {string} text
 * @param {any[]} sources
 * @param {{ bracketUnknown?: boolean }} [opts]
 * @returns {string[]}
 */
export function bracketScopeContradictions(text, sources, opts = {}) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const unknown = typeof opts?.bracketUnknown === 'boolean' ? opts.bracketUnknown : hasUnknownBracketSources(sources);
  if (!unknown) return [];
  const hits = [];
  for (const clause of text.split(/[。！？!?\n；;，,]+/)) {
    if (!clause || !clause.trim()) continue;
    for (const re of BRACKET_CLAIM_PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(clause)) !== null) {
        const before = clause.slice(0, m.index);
        const after = clause.slice(m.index + m[0].length);
        if (BRACKET_NEG_BEFORE.test(before) || BRACKET_NEG_AFTER.test(after)) continue;
        hits.push(m[0].trim());
      }
    }
  }
  return [...new Set(hits)];
}

const DISTANCE_RULER_PATTERNS = [
  /(?<![\d.:])(?:[3-9]\d{2}|[1-4]\d{3})\+?\s*(?:码|单位|距离|范围)(?:以?[内外])?/g,
  /(?<![\d.:])(?:[3-9]\d{2}|[1-4]\d{3})\s*以?[内外](?!\s*(?:金|金币|块|经济|血|蓝|生命|魔法|伤害|秒|分钟|场|局))/g,
  /(?:距离|相距|离[^，。；！？\n]{1,8}(?:超过|大于|小于|不到|高于|低于))\s*(?:[3-9]\d{2}|[1-4]\d{3})(?![:\d]|(?:\s*(?:金|金币|块|经济|血|蓝|生命|魔法|伤害|秒|分钟)))/g,
  /\b(?:(?:within|inside|outside|beyond|under|over|at\s+least|at\s+most|less\s+than|more\s+than)\s+)?(?:[3-9]\d{2}|[1-4]\d{3})\s*(?:units?|range|radius)\b/gi,
  /(?:(?:в\s+радиусе|в\s+пределах|ближе|дальше)\s+)?(?:[3-9]\d{2}|[1-4]\d{3})\s*(?:единиц|юнитов|дальности|радиуса)/gi,
  /\b(?:(?:a\s+menos\s+de|dentro\s+de|fuera\s+de|en\s+un\s+radio\s+de)\s+)?(?:[3-9]\d{2}|[1-4]\d{3})\s*(?:unidades|de\s+rango|de\s+radio)\b/gi,
];
const NON_SPATIAL_PREFIX_RE = /(?:金币|经济|买活|血量|生命|蓝量|魔法|伤害)\s*$/;

/**
 * Deterministic unit-distance ruler guard for forward-looking advice (`actions[].when`, `actions[].do`,
 * `draft_blueprint.teamfight_steps`): players cannot measure engine units in live play, so advice like
 * "1200 内不到两个队友就不进" or "within 1200 units" must be rewritten as visible on-screen cues.
 * Gold/HP/mana/clock numbers ("1437 金币", "15:00") are unaffected.
 * @param {string} text
 * @returns {string[]}
 */
export function distanceRulerAdvice(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const hits = [];
  for (const re of DISTANCE_RULER_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const before = text.slice(Math.max(0, m.index - 12), m.index);
      if (NON_SPATIAL_PREFIX_RE.test(before)) continue;
      hits.push(m[0].trim());
    }
  }
  return [...new Set(hits)];
}

/** A non-empty string, trimmed; else null. */
export const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Catch mechanical numeric quotas ("<= 3 deaths", "60+ CS", "不超过 3 次死亡", "не более 3 смертей", "menos de 3 muertes") that Focus Cards and fixes forbid. */
const MECHANICAL_QUOTA = /(?:(?:<=|>=|≤|≥|<|>|\bat\s+(?:most|least)\b|\bno\s+more\s+than\b|\bfewer\s+than\b|\bless\s+than\b|\bkeep\b[^.\n]{0,20}\bunder\b|\b(?:al\s+menos|como\s+m[aá]ximo|no\s+m[aá]s\s+de|menos\s+de|m[aá]ximo|m[ií]nimo)\b|不超过|少于|控制在|至少|不少于|低于|高于|не\s+(?:более|больше|менее|меньше)|меньше|менее|минимум|максимум)\s*\d+(?:\.\d+)?\s*(?:deaths?|kills?|assists?|cs|last\s*hits?|denies|gpm|xpm|wards?|observers?|sentries|times?|muertes?|bajas?|asesinatos?|asistencias?|s[uú]bditos?|creeps?|denegaciones?|centinelas?|veces?|次|死|阵亡|补刀|正补|反补|眼|真眼|假眼|смерт(?:ей|и|ь)?(?![а-яё])|убийств(?:а|о)?(?![а-яё])|ассист(?:ов|а)?(?![а-яё])|крип(?:ов|а)?(?![а-яё])|добиван(?:ий|ия)?(?![а-яё])|денай(?:ев|а)?(?![а-яё])|вард(?:ов|а)?(?![а-яё])|раз(?:а)?(?![а-яё]))|\b\d+\+\s*(?:cs|last\s*hits?|gpm|xpm|wards?|observers?|sentries|denies)\b)/i;
export const isMechanicalQuota = (text) => typeof text === 'string' && MECHANICAL_QUOTA.test(text);

/** Map-schedule / spawn / objective-rule keywords required in a clause before `kb.map_clocks` may back a clock absent from replay tools. */
const KB_MAP_CLOCK_CONTEXT = /(?:tormentor|roshan|shard|aghanim|rune|bounty|water\s+rune|power\s+rune|lotus|wisdom|shrine|siege|catapult|flagbearer|ranged\s+creep|creep\s+wave|wave|spawn|respawn|unlock|activate|tormentador|fragmento|runa|recompensa|loto|sabidur[ií]a|santuario|asedio|catapulta|abanderado|oleada|aparece|reaparece|desbloquea|activa|痛苦魔方|魔方|肉山|魔晶|神符|赏金|圣水|强化符|莲花|智慧|神龛|攻城车|投石车|旗手|远程兵|兵线|刷新|重生|解锁|激活|терзател|рошан|осколок|рун|лотос|святын|катапульт|осадн|знаменос|волн|появл|респавн)/i;

const MOMENT_TOLERANCE = 15;

/**
 * Extract structured, patch-verified KB facts returned by KB/Wiki tools during this run.
 * Strictly rejects `stale_unverified` records and `patch_matched === false` records so stale
 * 2024 numbers or cross-patch constants can NEVER enter the verified pool.
 */
export function collectKnowledgeFacts(kbSources) {
  const out = {
    constants: new Set(),
    percentages: new Set(),
    durations: new Set(),
    map_clocks: new Set(),
  };
  for (const src of [].concat(kbSources ?? [])) {
    if (!src || typeof src !== 'object' || src.error) continue;
    if (src.freshness === 'stale_unverified' || src.patch_matched === false) continue;
    const vf = src.kb_verified_facts && typeof src.kb_verified_facts === 'object'
      ? src.kb_verified_facts
      : (Array.isArray(src.constants) || Array.isArray(src.percentages) || Array.isArray(src.durations) || Array.isArray(src.map_clocks) ? src : null);
    if (!vf || vf.freshness === 'stale_unverified' || vf.patch_matched === false) continue;
    for (const c of vf.constants ?? []) if (typeof c === 'number' && Number.isFinite(c)) out.constants.add(Math.abs(c));
    for (const p of vf.percentages ?? []) if (typeof p === 'number' && Number.isFinite(p)) out.percentages.add(Math.abs(p));
    for (const d of vf.durations ?? []) if (typeof d === 'number' && Number.isFinite(d)) out.durations.add(Math.abs(d));
    for (const clk of vf.map_clocks ?? []) {
      const sec = clockToSeconds(clk);
      if (sec != null) out.map_clocks.add(sec);
    }
  }
  return out;
}

/**
 * Everything checkable in the model-visible tool results of a run (Verification v2, Typed Fact Envelope).
 * Delegates to `buildFactEnvelope` in `./factEnvelope.js` so `verifyReview` and `verifyText` only
 * consume facts within the truncated view the model actually saw.
 */
export function collectFacts(sources, options = {}) {
  return buildFactEnvelope(sources, options);
}

/** A number of seconds is a length of time, not a count of things: tools give it with a decimal and prose rounds it. */
const COUNT_UNIT = /^\s*(次|个|人|波|场|秒|座|补刀|正补|反补|假眼|真眼|开雾|买活|助攻|times?\b|deaths?\b|kills?\b|assists?\b|casts?\b|fights?\b|seconds?\b|secs?\b|segundos?\b|seg\.?(?![a-záéíóúñ])|veces?\b|muertes?\b|bajas?\b|asesinatos?\b|asistencias?\b|peleas?\b|lanzamientos?\b|casteos?\b|s[uú]bditos?\b|creeps?\b|denegaciones?\b|centinelas?\b|humos?\b|recompras?\b|s\b|cs\b|last\s*hits?\b|denies\b|wards?\b|observers?\b|sentries\b|smokes?\b|buybacks?\b|раз(?:а)?(?![а-яё])|смерт(?:ей|и|ь)?(?![а-яё])|убийств(?:а|о)?(?![а-яё])|каст(?:ов|а)?(?![а-яё])|драк(?:и|а)?(?![а-яё])|файт(?:ов|а)?(?![а-яё])|сек(?:унд[ауы]?)?(?![а-яё]))/i;

/** Words that mark a number as an approximation ("约 5200", "about 5,200", "5200 左右"): only such a number may be off the tool's. */
// A bare 约 is "about" — not the end of a word that has it (节约 "save", 预约, 合约 …: "节约 11000 金币" is exact).
const APPROX_BEFORE = /((?<![节预制合签条公简隐邀违履特婚赴誓契规爽失毁解续租])约|大约|大概|将近|about|around|roughly|nearly|approximately|unos|unas|cerca\s+de|alrededor\s+de|aproximadamente|aprox\.?|casi|около|примерно|приблизительно|почти|~|～|≈)\s*$/i;
// 左右/上下 may follow a unit: "11100 码左右", "5000 金左右".
const APPROX_AFTER = /^\s*(?:码|米|金币|金|经济|经验|点|秒|分钟|次|个|人|units?|gold)?\s*(左右|上下)/i;

/** Directional prefixes right before a big number to detect sign inversions ("我方领先 4500" when lead was -4500). */
const NEG_OP_BEFORE = /(?:^|[\s（(，,、：:;；])[-−]\s*$/;
const POS_OP_BEFORE = /(?:^|[\s（(，,、：:;；])\+\s*$/;
const NEG_FOUNTAIN_BEFORE = /(?<!不)(?:远离(?:自家)?泉水|背离(?:自家)?泉水|\bmoved\s+away\s+from\s+(?:own\s+)?fountain(?:\s+by)?|\bse\s+alej[oó]\s+de\s+(?:la\s+|su\s+)?fuente(?:\s+en)?|\balej[aá]ndose\s+de\s+(?:la\s+|su\s+)?fuente(?:\s+en)?|отдалил(?:ся|ась|ись)?\s+от\s+(?:сво[её]го\s+)?фонтана(?:\s+на)?|уш[её]л\s+от\s+(?:сво[её]го\s+)?фонтана(?:\s+на)?)\s*(?:约|大约|大概|将近|about|around|roughly|nearly|approximately|unos|unas|cerca\s+de|alrededor\s+de|aproximadamente|aprox\.?|casi|около|примерно|приблизительно|почти|~|～|≈)?\s*$/i;
const POS_FOUNTAIN_BEFORE = /(?<!不)(?:往家走了?|朝(?:自家)?泉水走了?|\bmoved\s+toward\s+(?:own\s+)?fountain(?:\s+by)?|\bse\s+acerc[oó]\s+a\s+(?:la\s+|su\s+)?fuente(?:\s+en)?|\bavanz[oó]\s+hacia\s+(?:la\s+|su\s+)?fuente(?:\s+en)?|приблизил(?:ся|ась|ись)?\s+к\s+(?:сво[её]му\s+)?фонтану(?:\s+на)?|двинул(?:ся|ась|ись)?\s+к\s+(?:сво[её]му\s+)?фонтану(?:\s+на)?)\s*(?:约|大约|大概|将近|about|around|roughly|nearly|approximately|unos|unas|cerca\s+de|alrededor\s+de|aproximadamente|aprox\.?|casi|около|примерно|приблизительно|почти|~|～|≈)?\s*$/i;
const NEG_LEAD_BEFORE = /(?<!不)(?:落后|亏|\bbehind(?:\s+by)?|\bdown(?:\s+by)?|\btrailing(?:\s+by)?|\bdeficit(?:\s+of)?|\bpor\s+detr[aá]s(?:\s+en|\s+por)?|\batr[aá]s(?:\s+en|\s+por)?|\babajo(?:\s+por)?|\bd[eé]ficit(?:\s+de)?|\bdesventaja(?:\s+de)?|отставан(?:ие|ием)(?:\s+(?:в|на))?|отста[её]т\s+на|отставали?\s+на|в\s+минусе\s+на|проигрыва(?:ет|ют|ли)\s+на)\s*(?:约|大约|大概|将近|about|around|roughly|nearly|approximately|unos|unas|cerca\s+de|alrededor\s+de|aproximadamente|aprox\.?|casi|около|примерно|приблизительно|почти|~|～|≈)?\s*$/i;
const POS_LEAD_BEFORE = /(?<!不)(?:领先|\bahead(?:\s+by)?|\bup(?:\s+by)?|\bleading(?:\s+by)?|\blead(?:\s+of)?|\bpor\s+delante(?:\s+en|\s+por)?|\badelante(?:\s+en|\s+por)?|\barriba(?:\s+por)?|\bventaja(?:\s+de)?|\blideraba(?:n)?(?:\s+por)?|преимуществ(?:о|ом)(?:\s+(?:в|на))?|впереди\s+на|ве(?:д[её]т|дут|ли)\s+на|в\s+плюсе\s+на)\s*(?:约|大约|大概|将近|about|around|roughly|nearly|approximately|unos|unas|cerca\s+de|alrededor\s+de|aproximadamente|aprox\.?|casi|около|примерно|приблизительно|почти|~|～|≈)?\s*$/i;
const ENEMY_PREP_PHRASE = /(?:向|朝|往|远离|背离|离开)\s*(?:敌方|对面|对手|对方|敌人)|\b(?:toward|towards|away\s+from)\s+(?:the\s+)?(?:enem(?:y|ies)|opponents?)\b|\b(?:hacia|lejos\s+de)\s+(?:el\s+|los\s+)?(?:enemigos?|rivales?|oponentes?)\b|(?:к|от)\s+(?:враг(?:у|ам|а)|противник(?:у|ам|а)|соперник(?:у|ам|а))/gi;
const ENEMY_SUBJECT = /(?:敌方|对面|对手|对方|敌人|\b(?:the\s+)?enem(?:y|ies)(?:'s)?\b|\btheir(?:\s+team)?\b|\b(?:opposing|opponent(?:'s)?)\s+team\b|\bopponents?\b|\bthey\b|\b(?:el\s+equipo\s+enemigo|los\s+enemigos|el\s+enemigo|los\s+rivales|sus\s+rivales|ellos)\b|враг(?:и|ов)?|вражеск(?:ая|ой)\s+команд(?:а|ы)|противник(?:и|ов)?|соперник(?:и|ов)?|их\s+команд(?:а|ы))/i;
const MY_SUBJECT = /(?:我方|己方|你方|你们|我们|自家|自己|你(?![方们])|\b(?:my|your|our)\s+team\b|\byou\b|\bwe\b|\b(?:mi|tu|nuestro)\s+equipo\b|\b(?:t[uú]|nosotros)\b|(?:наш(?:а|ей)|ваш(?:а|ей)|тво(?:я|ей))\s+команд(?:а|ы)|(?<![а-яё])(?:мы|вы|ты)(?![а-яё]))/i;
const FACTION_SUBJECT = /(?:天辉|夜魇|\bradiant\b|\bdire\b|сил(?:ы)?\s+света|сил(?:ы)?\s+тьмы)/i;
const RANGE_DASH_BEFORE = /\d\s*[-−–]\s*$/;
const STAT_BONUS_AFTER = /^\s*(?:(?:hp|health|mana|mp|dmg|damage|armor|attack\s*speed|as|move(?:ment)?\s*speed|ms|range|cast\s*range|radius|all\s*stats|str|agi|int|strength|agility|intelligence|magic\s*resist)\b|生命值?|血量|蓝量|魔法值?|攻击力?|护甲|攻速|移速|施法距离|攻击距离|伤害|属性|力量|敏捷|智力)/i;

/** Non-factual static Dota 2 role & building-tier labels (e.g. `4号位`/`pos 4`, `4塔`/`tier 4`/`T4`) exempt only in `evidence.fact`. Factual match values like levels (`level 6`) and fight headcounts (`5v5`) remain strictly verified against cited replay records. */
const SHORTHAND_POS_BEFORE = /\bpos(?:ition)?\s*$/i;
const SHORTHAND_POS_AFTER = /^\s*号位/;
const SHORTHAND_TIER_BEFORE = /(?:\btier\s*|(?<![A-Za-z])T)$/i;
const SHORTHAND_TIER_AFTER = /^\s*(?:塔|号塔|级塔)/;

function isDotaShorthand(value, raw, before, after, percent, decimal) {
  if (percent || decimal || value >= BIG || !Number.isInteger(value)) return false;
  if (value >= 1 && value <= 5) {
    if (SHORTHAND_POS_BEFORE.test(before) || SHORTHAND_POS_AFTER.test(after)) return true;
  }
  if (value >= 1 && value <= 4) {
    if (SHORTHAND_TIER_BEFORE.test(before) || SHORTHAND_TIER_AFTER.test(after)) return true;
  }
  return false;
}

/** Clock times and numbers a piece of review text states. `counted` = followed by a counting word ("7 次", "11 deaths", "9.3 seconds"). */
export function statedFacts(text) {
  const times = []; const numbers = [];
  const s = String(text ?? '');
  const rest = s.replace(CLOCK, (m) => { times.push(m); return ' '; });
  for (const m of rest.matchAll(/\d[\d,]*(?:\.\d+)?(\s*k\b|万)?/gi)) {
    const unit = m[1];
    const mult = !unit ? 1 : unit === '万' ? 10000 : 1000;
    const raw = m[0].replace(/(?:\s*k|万)$/i, '').replace(/,/g, '');
    const value = Number(raw) * mult;
    if (!Number.isFinite(value)) continue;
    const before = rest.slice(Math.max(0, m.index - 16), m.index);
    const after = rest.slice(m.index + m[0].length);
    const percent = /^\s*[%％]/.test(after);
    const decimal = raw.includes('.') && !unit;
    const approx = Boolean(unit) || APPROX_BEFORE.test(before) || APPROX_AFTER.test(after);
    const shorthand = isDotaShorthand(value, raw, before, after, percent, decimal);
    numbers.push({
      text: percent ? `${m[0].trim()}%` : m[0].trim(),
      value,
      approx,
      decimal,
      counted: COUNT_UNIT.test(after),
      ...(SECONDS_UNIT.test(after) ? { seconds: true } : {}),
      ...(percent ? { percent } : {}),
      ...(shorthand ? { shorthand: true } : {}),
    });
  }
  return { times, numbers };
}

/** Find big numbers (>= BIG) whose explicit direction/sign contradicts every directional value in `signed`. Never bypassed by unrelated unsigned numbers. */
function signMismatches(text, signed) {
  if (!signed || signed.size === 0 || typeof text !== 'string' || !text) return [];
  const rest = text.replace(CLOCK, ' ');
  const out = [];
  for (const m of rest.matchAll(/\d[\d,]*(?:\.\d+)?(\s*k\b|万)?/gi)) {
    const unit = m[1];
    const mult = !unit ? 1 : unit === '万' ? 10000 : 1000;
    const raw = m[0].replace(/(?:\s*k|万)$/i, '').replace(/,/g, '');
    const value = Number(raw) * mult;
    if (!Number.isFinite(value) || value < BIG) continue;
    const after = rest.slice(m.index + m[0].length);
    if (/^\s*[%％]/.test(after)) continue;
    const before = rest.slice(Math.max(0, m.index - 28), m.index);
    if (RANGE_DASH_BEFORE.test(before)) continue;
    const clauseBefore = rest.slice(Math.max(0, m.index - 48), m.index).split(/[。；;！？!?\n，,]/).at(-1) ?? '';
    let rawSign = 0;
    let kind = null;
    let dirMatch = null;
    if (NEG_OP_BEFORE.test(before)) { rawSign = -1; kind = 'op'; dirMatch = clauseBefore.match(NEG_OP_BEFORE); }
    else if (POS_OP_BEFORE.test(before)) { rawSign = 1; kind = 'op'; dirMatch = clauseBefore.match(POS_OP_BEFORE); }
    else if (NEG_FOUNTAIN_BEFORE.test(before)) { rawSign = -1; kind = 'fountain'; }
    else if (POS_FOUNTAIN_BEFORE.test(before)) { rawSign = 1; kind = 'fountain'; }
    else if (NEG_LEAD_BEFORE.test(before)) { rawSign = -1; kind = 'lead'; dirMatch = clauseBefore.match(NEG_LEAD_BEFORE); }
    else if (POS_LEAD_BEFORE.test(before)) { rawSign = 1; kind = 'lead'; dirMatch = clauseBefore.match(POS_LEAD_BEFORE); }
    if (!rawSign) continue;
    // Skip "+250 HP" / "+300 damage" item/ability stat bonuses so they aren't misread as directional leads.
    if (kind === 'op' && rawSign > 0 && STAT_BONUS_AFTER.test(after)) continue;

    // Normalize the clause's grammatical subject to the tool's player-relative perspective (`my_team_*`).
    let perspective = 1;
    if (kind !== 'fountain') {
      const prefix = (dirMatch ? clauseBefore.slice(0, dirMatch.index) : clauseBefore).replace(ENEMY_PREP_PHRASE, ' ');
      if (FACTION_SUBJECT.test(prefix)) continue;
      const myM = prefix.match(MY_SUBJECT);
      const enM = prefix.match(ENEMY_SUBJECT);
      if (myM && enM) perspective = myM.index < enM.index ? 1 : -1;
      else if (enM) perspective = -1;
      else if (myM) perspective = 1;
      else if (kind === 'lead') continue; // Do not reject verbal lead/behind claims when the subject cannot be established.
    }
    const statedSign = rawSign * perspective;
    const approx = Boolean(unit) || APPROX_BEFORE.test(before) || APPROX_AFTER.test(after);
    const tol = approx ? value * 0.06 : 1;
    if (has(signed, statedSign * value, tol)) continue;
    if (has(signed, -statedSign * value, tol)) out.push(`${statedSign > 0 ? '+' : '-'}${m[0].trim()}`);
  }
  return out;
}

/**
 * Statements about who could see whom. A replay trace holds positions and
 * distances, never vision (fog of war, wards): such a statement cannot be
 * backed by any tool, however it is worded. A sentence that says the data
 * does not show it is not a claim.
 * @returns {string[]} the offending phrases
 */
const SIGHT = [
  /(?:在|进入|出现在|站在|走进|暴露在|离开|脱离)[^，。；！？\n]{0,12}视野|视野[里内中]|(?:没有?|有|丢了|失去|缺乏|拿到|获得|取得)视野|视野盲区|摸黑|(?:走|钻|探|踏)进黑(?!皇)|(?:在|进入|走进|躲在|从|探)[^，。；！？\n]{0,6}(?:战争)?迷雾|被(?:敌方|对面)?(?:假眼|眼位?)照到|看得[见到]|看不[见到]|没看[见到]|(?:看见|看到|发现)了?你/g,
  /\b(?:in|within|into|out of|outside|had|has|have|no|without|lost|gave|gives|lack(?:ed|ing)?\s+of?)\s+(?:(?:your|their|his|her|its|the|enemy|enemy's|full|any)\s+){0,3}(?:vision|sight|line of sight)\b|\b(?:could(?:n't| not)?|can(?:'t|not)?|did(?:n't| not)|never)\s+see\b|\bsaw\s+you\b|\bspotted\s+(?:you|by)\b|\b(?:in|into|from)\s+(?:the\s+)?fog(?:\s+of\s+war)?\b|\bwalk(?:ing|ed)\s+blind\b|\bunder\s+(?:their|enemy)\s+(?:observer|ward)\b|\bvisible\s+to\b/gi,
  /(?:в поле зрения|в\s+(?:тво[её]м|вашем|их)\s+обзоре|под (?:вижном|обзором|вардом)|без (?:вижна|обзора)|(?:не было|нет) (?:вижна|обзора)|в тумане войны|из тумана|вслепую|(?:не\s+)?(?:у?видели?|заметили?)\s+(?:тебя|вас)|мог(?:ла|ли)?\s+(?:у?видеть|заметить))/gi,
  /\b(?:en\s+(?:su|tu|la)\s+visi[oó]n|bajo\s+(?:su\s+|el\s+)?(?:ward|centinela|visi[oó]n)|sin\s+visi[oó]n|no\s+(?:ten[ií]a|tiene)(?:s|n)?\s+visi[oó]n|en\s+la\s+niebla(?:\s+de\s+guerra)?|desde\s+la\s+niebla|a\s+ciegas|(?:no\s+)?te\s+(?:vieron|vio|detectaron)|pod[ií]an?\s+verte|visible\s+para\s+(?:el\s+enemigo|los\s+enemigos))\b/gi,
];
/**
 * Past-tense / historical fog-of-war claims for forward-looking advice fields (`finding.actions`,
 * `game_plan.tempo_check[].should`, `draft_blueprint.teamfight_steps`): still blocks claims about
 * who saw whom or lacked vision in THIS replay, while allowing actionable future vision-control
 * coaching (e.g. "先在肉山坑外布假眼建立视野", "avoid walking blind into unwarded jungle").
 */
const PAST_SIGHT = [
  /(?:当时|这波|那波|这局|那次|那时|刚才|此前)[^，。；！？\n]{0,10}(?:没有?|有|缺乏|丢了|失去)视野|(?:敌方|对面|对手)(?:没有?|有|缺乏|拿到)视野|(?:当时|这波|那波|这局|那次|那时)[^，。；！？\n]{0,10}(?:摸黑|(?:走|钻|探|踏)进黑(?!皇)|(?:战争)?迷雾)|(?:站在|暴露在|走进|进入)(?:敌方|对面|对手)?[^，。；！？\n]{0,6}视野|在(?:敌方|对面|对手)视野[里内中]|被(?:敌方|对面)?(?:假眼|眼位?)照到|看得[见到]|你?没看[见到]|(?:敌方|对面|对手)?(?:早就?)?(?:看见|看到|发现)了?你|(?:敌方|对面|对手)在(?:战争)?迷雾[里内中]/g,
  /\b(?:had|was|were)\s+(?:no|without|in|within|under|full)\s+(?:(?:your|their|his|her|its|the|enemy|enemy's|full|any)\s+){0,3}(?:vision|sight|line of sight|observer|ward)\b|\b(?:enemy|enemies|they|opponent|opponents)\s+(?:have|has|had|lack|lacked)\s+(?:no\s+)?(?:vision|sight)\b|\b(?:could(?:n't| not)?|did(?:n't| not)|never)\s+see\b|\bsaw\s+you\b|\bspotted\s+(?:you|by)\b|\bunder\s+(?:their|enemy)\s+(?:observer|ward)\b|\bvisible\s+to\s+(?:the\s+)?enemy\b|\bwalked\s+(?:into\s+(?:the\s+)?fog|blind)\b|\b(?:was|were)\s+(?:hiding\s+|waiting\s+)?in\s+(?:the\s+)?fog(?:\s+of\s+war)?\b/gi,
  /(?:не было\s+(?:вижна|обзора)|(?:не\s+)?(?:у?видели?|заметили?)\s+(?:тебя|вас)|мог(?:ла|ли)?\s+(?:у?видеть|заметить)|под\s+(?:вражеским\s+)?(?:вардом|обзором|вижном)|в\s+их\s+обзоре|заш[её]л\s+вслепую|стоял\s+в\s+тумане)/gi,
  /\b(?:no\s+ten[ií]a(?:s|n)?\s+visi[oó]n|(?:no\s+)?te\s+(?:vieron|vio|detectaron)|pod[ií]an?\s+verte|bajo\s+(?:su\s+|el\s+)?(?:ward|centinela|visi[oó]n)|en\s+su\s+visi[oó]n|entraste\s+a\s+ciegas|estaba(?:n)?\s+en\s+la\s+niebla)\b/gi,
];
const NOT_A_CLAIM = /(?:录像|数据|记录|工具)(?:(?!(?:显示|表明|说明|可见|你|你们|敌方|对面|对手))[^，。；！？\n]){0,18}(?:没有|不含|不包含|不记录|不显示|无法判断|看不出|查不到|看不到)[^，。；！？\n]{0,18}(?:视野|战争迷雾|迷雾|谁看到|看得见)|(?:无法|不能)(?:判断|确定|知道)[^，。；！？\n]{0,12}(?:视野|谁看到|看得见)|(?:replay|data|record(?:ed|s)?|trace)(?:(?!\b(?:shows?\s+(?:that\s+)?|proves?\s+(?:that\s+)?|indicates?\s+(?:that\s+)?|you|your|they|their|he|she|we|enemy|enemies|ally|allies|opponent|opponents|hero|heroes)\b)[^.,;!?\n]){0,24}(?:has no|does not (?:show|have|record|contain|include)|cannot (?:tell|know|show|say)|can't (?:tell|know|show|say))[^.,;!?\n]{0,24}(?:vision|sight|fog|who (?:saw|could see))|(?:cannot|can't)\s+(?:tell|know|say)\s+(?:whether|who)[^.,;!?\n]{0,24}(?:see|saw|vision|sight)|репле[ейя](?:(?!(?:показыва(?:ет|ют)|доказыва(?:ет|ют)|ты|вы|враг|враги|противник|союзник|герой))[^.,;!?\n]){0,20}(?:нет|не содержит)[^.,;!?\n]{0,20}(?:обзор|вижн|туман)|нельзя определить[^.,;!?\n]{0,20}(?:обзор|вижн|видел)|(?:repetici[oó]n|datos|registro)(?:(?!\b(?:muestra[n]?\s+que|demuestra[n]?\s+que|t[uú]|usted(?:es)?|enemig[oa]s?|aliad[oa]s?|rival(?:es)?|h[eé]roes?)\b)[^.,;!?\n]){0,24}(?:no\s+(?:tiene|contiene|registra|muestra|indica)|no\s+permite\s+saber)[^.,;!?\n]{0,24}(?:visi[oó]n|niebla|qui[eé]n\s+ve[ií]a)|no\s+(?:se\s+puede|es\s+posible)\s+(?:saber|determinar)[^.,;!?\n]{0,24}(?:visi[oó]n|niebla|qui[eé]n\s+ve[ií]a|si\s+te\s+vieron)/i;
/**
 * Strictly scoped replay/ward-log data-limitation disclaimers recognized ONLY inside
 * `blind_spots` (never in verdict, findings, chapters, evidence, chat, or teamAudit).
 * Subjects must be explicit data sources (never bare "observer", "wards", "开雾", "вардов",
 * or "centinelas"), and gameplay claims ("with no vision coverage", "couldn't see who",
 * "没有视野信息就走进野区") remain strictly rejected even inside `blind_spots`.
 */
const BLIND_SPOT_DISCLAIMER_PATTERNS = [
  // ZH: explicit data/ward-log source lacks vision/fog (forbidding gameplay subjects in between)
  /(?:录像|数据|记录|工具|回放|(?:假眼|真眼|眼位|开雾)(?:数据|信息|记录|位置|落点))(?:(?!(?:显示|表明|说明|可见|你|你们|敌方|对面|对手))[^，。；！？\n]){0,18}(?:没有|不含|不包含|不记录|不提供|不显示|不反映|无法判断|无法确认|无法核实|无法还原|看不出|查不到|看不到)[^，。；！？\n]{0,18}(?:视野|战争迷雾|迷雾|谁看到|谁能看到|谁看到了|看得见)/,
  /(?:无法|不能)(?:判断|确定|确认|核实|知道|还原|证明)[^，。；！？\n]{0,18}(?:视野|战争迷雾|迷雾|谁看到|谁能看到|谁看到了|看得见|是否被看到)/,
  /(?:^|[；;]\s*)(?:没有|缺少|缺失|不含|无)[^，。；！？\n]{0,12}(?:视野|战争迷雾|迷雾)[^，。；！？\n]{0,6}(?:数据|记录|回放)(?=$|[，。；！？\n])/,
  /(?:真实视野|双方视野|实际视野|战争迷雾|视野信息|视野数据|视野状态)[^，。；！？\n]{0,12}(?:未记录|无数据|没有数据|没有回放数据|缺失|不可查|未知|无法核实|无法确认|无法还原|不提供)/,
  // EN: explicit data/ward-placement source lacks vision/fog (forbidding gameplay subjects/predicates in between)
  /\b(?:replay|data|record(?:ed|s)?|trace|log|(?:ward|observer|smoke)\s+(?:data|placements?|locations?|positions?))\b(?:(?!\b(?:shows?\s+(?:that\s+)?|proves?\s+(?:that\s+)?|indicates?\s+(?:that\s+)?|you|your|they|their|he|she|we|enemy|enemies|ally|allies|opponent|opponents|hero|heroes)\b)[^.,;!?\n]){0,36}\b(?:has\s+no|have\s+no|lacks?|do(?:es)?\s+not\s+(?:show|have|record|contain|include|capture|provide|establish|prove|tell)|don't\s+(?:show|have|record|contain|include|capture|provide|establish|prove|tell)|doesn't\s+(?:show|have|record|contain|include|capture|provide|establish|prove|tell)|cannot\s+(?:tell|know|show|say|confirm|establish|prove|determine)|can't\s+(?:tell|know|show|say|confirm|establish|prove|determine)|only\s+(?:records?|gives?|shows?|tracks?|lists?|provides?)[^.,;!?\n]{0,32},?\s*(?:not|without)\b)[^.,;!?\n]{0,36}\b(?:vision|sight|line\s+of\s+sight|fog(?:\s+of\s+war|-of-war)?|who\s+(?:saw|could\s+see|had\s+vision))\b/i,
  /\b(?:cannot|can't|unable\s+to|impossible\s+to)\s+(?:tell|know|say|confirm|determine|establish|verify|prove)\s+(?:whether|if|who)[^.,;!?\n]{0,36}\b(?:see|saw|vision|sight|fog|spotted|visible)\b/i,
  /(?:^|[;]\s*)(?:there\s+(?:is|are)\s+)?(?:no|missing)\s+(?:(?:actual|true|real|exact|replay)\s+)?(?:(?:fog(?:\s+of\s+war|-of-war)?|vision|line[- ]of[- ]sight)\s*(?:or|\/|and)\s*){0,2}(?:vision|fog(?:\s+of\s+war|-of-war)?|line[- ]of[- ]sight)\s+(?:data|records?)\b/i,
  /\b(?:(?:actual|true|real|exact)\s+)?(?:vision|line[- ]of[- ]sight|fog(?:\s+of\s+war|-of-war)?(?:\s+coverage)?|who\s+(?:saw|could\s+see|had\s+vision))\b[^.,;!?\n]{0,24}\b(?:(?:is|are)\s+(?:not\s+(?:recorded|available|included|tracked|captured|shown|known|in\s+the\s+(?:replay|trace|data))|unavailable|unrecorded|missing|unknown|omitted)|(?:isn't|aren't)\s+(?:recorded|available|included|tracked|captured|shown|known))\b/i,
  /\b(?:ward|observer)\s+(?:locations?|placements?|positions?|data)\b[^.,;!?\n]{0,36}\bbut\s+(?:(?:actual|true|real)\s+)?(?:vision|fog(?:\s+of\s+war|-of-war)?(?:\s+coverage)?|line[- ]of[- ]sight)\s+(?:is\s+not|isn't|are\s+not|aren't)\b/i,
  /\b(?:gives?|records?|provides?|shows?|contains?)\s+(?:only\s+)?(?:ward|observer|smoke)\s+(?:locations?|placements?|positions?|data)[^.,;!?\n]{0,24},\s*not\s+[^.,;!?\n]{0,24}\b(?:vision|sight|fog(?:\s+of\s+war|-of-war)?|who\s+(?:saw|could\s+see))\b/i,
  // RU: explicit replay/ward-data source lacks vision/fog (forbidding gameplay subjects/predicates in between)
  /(?:репле[ейя]|данны[хе]|запис[иь]|данные\s+о\s+вардах)(?:(?!(?:показыва(?:ет|ют)|доказыва(?:ет|ют)|ты|вы|враг|враги|противник|союзник|герой))[^.,;!?\n]){0,28}(?:нет|не\s+(?:содерж(?:ит|ат)|показыва(?:ет|ют)|записыва(?:ет|ют)|дают|отража(?:ет|ют)|позволя(?:ет|ют)\s+определить)|только[^.,;!?\n]{0,28}(?:,\s*(?:а\s+)?не|без\s+данных))[^.,;!?\n]{0,28}(?:обзор|вижн|туман|кто\s+кого\s+видел)/i,
  /(?:нельзя|невозможно)\s+(?:определить|установить|узнать|проверить|подтвердить)[^.,;!?\n]{0,28}(?:обзор|вижн|туман|видел|заметил)/i,
  /(?:^|[;]\s*)(?:нет|отсутству(?:ют|ет))\s+данных\s+(?:об?\s+)?(?:обзор[ае]?|вижн[ае]?|туман[ае]?)/i,
  /(?:обзор|вижн|туман\s+войны)[^.,;!?\n]{0,20}(?:не\s+записан|недоступн|отсутству|неизвестн)/i,
  // ES: explicit replay/ward-data source lacks vision/fog (forbidding gameplay subjects/predicates in between)
  /(?:repetici[oó]n|datos|registro|datos\s+de\s+(?:wards?|centinelas?))(?:(?!\b(?:muestra[n]?\s+que|demuestra[n]?\s+que|t[uú]|usted(?:es)?|enemig[oa]s?|aliad[oa]s?|rival(?:es)?|h[eé]roes?)\b)[^.,;!?\n]){0,30}(?:no\s+(?:tiene[n]?|contiene[n]?|registra[n]?|muestra[n]?|indica[n]?|permite[n]?\s+(?:saber|determinar))|s[oó]lo\s+(?:muestra[n]?|registra[n]?|indica[n]?)[^.,;!?\n]{0,28},?\s*no\b)[^.,;!?\n]{0,30}(?:visi[oó]n|niebla|qui[eé]n\s+ve[ií]a)/i,
  /no\s+(?:se\s+puede|es\s+posible)\s+(?:saber|determinar|confirmar|verificar)[^.,;!?\n]{0,30}(?:visi[oó]n|niebla|qui[eé]n\s+ve[ií]a|si\s+te\s+vieron)/i,
  /(?:^|[;]\s*)(?:sin|no\s+hay|faltan?)\s+datos\s+de\s+(?:visi[oó]n|niebla(?:\s+de\s+guerra)?)/i,
  /(?:la\s+)?(?:visi[oó]n|niebla(?:\s+de\s+guerra)?)[^.,;!?\n]{0,24}(?:no\s+est[aá]n?\s+(?:registrad[oa]s?|disponibles?)|son\s+desconocid[oa]s?|es\s+desconocid[oa])/i,
];
const BLIND_SPOT_DISCLAIMER_GLOBAL = BLIND_SPOT_DISCLAIMER_PATTERNS.map(
  (re) => new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`),
);
/**
 * Strictly scoped factual enemy-exposure phrases permitted ONLY when backed by an observed
 * extractor-verified `exposed_to_enemy` value matching polarity (`true` vs `false`), hero, and clock.
 * Never permits ward attribution ("under enemy ward", "被假眼照到"), fog-of-war speculation ("in fog",
 * "walked blind", "摸黑"), or player-side sight claims ("couldn't see", "had no vision", "没有视野").
 */
const VERIFIED_NEGATIVE_EXPOSURE_PATTERNS = [
  /(?:未|没有?|并不|并非)暴露在(?:敌方|对面|对手)?视野(?:中|内|里)?|对(?:敌方|对面|对手)不可见|(?:不|未)(?:处于|处在)(?:敌方|对面|对手)?暴露状态/g,
  /\b(?:(?:was|were|is|are|stayed|remained|stood)\s+)?not\s+(?:exposed|visible)\s+to\s+(?:the\s+)?(?:enemy|enemies|opponent|opponents)\b/gi,
  /(?:не\s+видим(?:ы|ым)?\s+для\s+(?:врага|врагов|противника|противников)|не\s+в\s+(?:поле\s+зрения|обзоре)\s+(?:врага|врагов|противника|противников))/gi,
  /\bno\s+(?:(?:estaba[ns]?|estuvo|es|era[n]?)\s+)?(?:visible|expuesto|expuesta)\s+(?:para|al)\s+(?:el\s+enemigo|los\s+enemigos|enemigo)\b/gi,
];
const VERIFIED_POSITIVE_EXPOSURE_PATTERNS = [
  /(?:暴露在|处在|处于|留在|站在)(?:敌方|对面|对手)?(?:视野(?:中|内|里)?|暴露状态)|对(?:敌方|对面|对手)可见/g,
  /\b(?:(?:was|were|is|are|stayed|remained|stood)\s+)?(?:exposed|visible)\s+to\s+(?:the\s+)?(?:enemy|enemies|opponent|opponents)\b/gi,
  /(?:видим(?:ы|ым)?\s+для\s+(?:врага|врагов|противника|противников)|в\s+(?:поле\s+зрения|обзоре)\s+(?:врага|врагов|противника|противников))/gi,
  /\b(?:visible|expuesto|expuesta)\s+(?:para|al)\s+(?:el\s+enemigo|los\s+enemigos|enemigo)\b/gi,
];
const SECOND_PERSON_RE = /你|\b(?:you|your|yourself)\b|(?<![а-яё])(?:ты|тебя|тебе|вы|вас|вам)(?![а-яё])|\b(?:t[uú]|te|tu|tus|estabas|estuviste)\b/i;
const WINDOW_START_RE = /窗口起(?:始|点|初)|窗口开始|\bat\s+(?:the\s+)?window\s+start\b|\bwhen\s+the\s+window\s+(?:began|started)\b|в\s+начале\s+окна|\bal\s+inicio\s+de\s+la\s+ventana\b/i;

function matchSpans(sentence, patterns) {
  const spans = [];
  for (const re of patterns) {
    for (const m of sentence.matchAll(re)) {
      if (m.index != null && m[0].length > 0) spans.push([m.index, m.index + m[0].length]);
    }
  }
  return spans;
}
const spansOverlap = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;

function mentionedHeroSlugsIn(sentence, heroCtx) {
  const found = new Set();
  const low = sentence.toLowerCase();
  const custom = heroCtx?.hero_names && typeof heroCtx.hero_names === 'object' ? heroCtx.hero_names : null;
  if (custom) {
    for (const [slug, label] of Object.entries(custom)) {
      if (typeof label !== 'string' || !label.trim()) continue;
      const nm = label.trim().toLowerCase();
      const ascii = /^[\x00-\x7f]+$/.test(nm);
      if ((ascii ? nm.length >= 3 : nm.length >= 2) && findNameInLower(low, nm, ascii) >= 0) {
        found.add(normHeroSlug(slug));
      }
    }
  }
  for (const entry of allHeroesList()) {
    for (const { nm, ascii } of entry.names) {
      if (findNameInLower(low, nm, ascii) >= 0) {
        found.add(entry.slug);
        break;
      }
    }
  }
  return [...found];
}

function clauseContainingSpan(sentence, start, end) {
  let lo = 0;
  let hi = sentence.length;
  for (let i = start - 1; i >= 0; i -= 1) {
    if (/[，,；;。！？!?\n]/.test(sentence[i])) { lo = i + 1; break; }
  }
  for (let i = end; i < sentence.length; i += 1) {
    if (/[，,；;。！？!?\n]/.test(sentence[i])) { hi = i; break; }
  }
  return sentence.slice(lo, hi);
}

function isVerifiedExposureBacked(sentence, start, end, wantExposed, exposures, heroCtx) {
  if (!Array.isArray(exposures) || !exposures.length) return false;
  const clause = clauseContainingSpan(sentence, start, end);
  const clauseClocks = statedFacts(clause).times.map(clockToSeconds).filter((s) => s != null);
  const sentenceClocks = clauseClocks.length ? clauseClocks : statedFacts(sentence).times.map(clockToSeconds).filter((s) => s != null);

  const subjectSlug = heroCtx?.player_hero ? normHeroSlug(heroCtx.player_hero) : null;
  const clauseHeroes = mentionedHeroSlugsIn(clause, heroCtx);
  const mentioned = clauseHeroes.length ? clauseHeroes : mentionedHeroSlugsIn(sentence, heroCtx);
  const hasSecondPerson = SECOND_PERSON_RE.test(clause) || (clauseHeroes.length === 0 && SECOND_PERSON_RE.test(sentence));
  const matchesHero = (e) => {
    if (hasSecondPerson || mentioned.length === 0) {
      return e.isSubject === true || (subjectSlug != null && normHeroSlug(e.hero) === subjectSlug);
    }
    const eh = normHeroSlug(e.hero);
    return Boolean(eh && mentioned.includes(eh));
  };

  const heroPool = exposures.filter((e) => e && matchesHero(e));
  if (!heroPool.length) return false;

  const isWindowStartClaim = WINDOW_START_RE.test(clause);
  if (isWindowStartClaim) {
    // Window-start claims must match an explicit `window_start` point observation (never aggregate window totals).
    const startObs = heroPool.filter((e) => e.kind === 'window_start');
    if (!startObs.length) return false;
    const matchingStart = startObs.filter((e) => e.exposed === wantExposed);
    if (!matchingStart.length) return false;
    if (sentenceClocks.length) {
      // Allow citing either the window-start clock (`from`) or the parent death clock (within 30 s after `from`).
      return matchingStart.some((e) => e.from != null && sentenceClocks.some((c) => c >= e.from - CLOCK_TOLERANCE && c <= e.from + 30 + CLOCK_TOLERANCE));
    }
    return true;
  }

  // Reject immediately if any stated clock has an exact-second observation for this hero with the OPPOSITE polarity.
  if (sentenceClocks.length) {
    const exactContradiction = sentenceClocks.some((c) => (
      heroPool.some((e) => e.from != null && e.to != null && e.from === e.to && e.from === c && e.exposed !== wantExposed)
    ));
    if (exactContradiction) return false;
  }

  let pool = heroPool.filter((e) => e.exposed === wantExposed);
  if (!pool.length) return false;

  if (sentenceClocks.length) {
    pool = pool.filter((e) => {
      if (e.from == null || e.to == null) return false;
      const tol = e.from === e.to ? 1 : CLOCK_TOLERANCE;
      return sentenceClocks.some((c) => c >= e.from - tol && c <= e.to + tol);
    });
    if (!pool.length) return false;
  }

  return pool.length > 0;
}

function verifiedExposureExemptSpans(sentence, verifiedExposures, heroCtx) {
  if (!Array.isArray(verifiedExposures) || !verifiedExposures.length) return [];
  const exempt = [];
  const negSpans = matchSpans(sentence, VERIFIED_NEGATIVE_EXPOSURE_PATTERNS);
  for (const [start, end] of negSpans) {
    if (isVerifiedExposureBacked(sentence, start, end, false, verifiedExposures, heroCtx)) {
      exempt.push([start, end]);
    }
  }
  const posSpans = matchSpans(sentence, VERIFIED_POSITIVE_EXPOSURE_PATTERNS);
  for (const [start, end] of posSpans) {
    if (negSpans.some(([ns, ne]) => spansOverlap(start, end, ns, ne))) continue;
    if (isVerifiedExposureBacked(sentence, start, end, true, verifiedExposures, heroCtx)) {
      exempt.push([start, end]);
    }
  }
  return exempt;
}
const coveredBySpans = (spans, start, end) => spans.some(([a, b]) => start >= a && end <= b);
function scanSightPatterns(text, patterns, { allowBlindSpotDisclaimer = false, verifiedExposures = null, heroCtx = null } = {}) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  for (const sentence of text.split(/(?<=[。！？!?；;\n])|(?<=\.)\s/)) {
    if (NOT_A_CLAIM.test(sentence)) continue;
    const exempt = [
      ...(allowBlindSpotDisclaimer ? matchSpans(sentence, BLIND_SPOT_DISCLAIMER_GLOBAL) : []),
      ...verifiedExposureExemptSpans(sentence, verifiedExposures, heroCtx),
    ];
    for (const re of patterns) {
      for (const m of sentence.matchAll(re)) {
        const s = m.index ?? 0;
        if (exempt.length && coveredBySpans(exempt, s, s + m[0].length)) continue;
        out.push(m[0].trim());
      }
    }
  }
  return [...new Set(out)];
}
export const sightClaims = (text, opts = {}) => scanSightPatterns(text, SIGHT, opts);
export const pastSightClaims = (text, opts = {}) => scanSightPatterns(text, PAST_SIGHT, { ...opts, allowBlindSpotDisclaimer: false });

const URL_RE = /https?:\/\/[^\s，。；：！？（）【】《》「」『』、]+/gi;
/**
 * External URLs embedded in review or chat text. Reviews and chat replies must never
 * echo web_search URLs or emit external links; flagged as hard `kind: 'url'` errors.
 * @returns {string[]} the offending URLs
 */
export function urlClaims(text) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  for (const m of text.matchAll(URL_RE)) {
    const u = m[0].replace(/[),.;:!?，。；：！？）》」】\]]+$/, '');
    if (u) out.push(u);
  }
  return [...new Set(out)];
}

/**
 * Record handles the model put into a sentence — "（lane:beastmaster）", "(audit:x:roar, cast:x:roar:6/9)",
 * "（overview、fight:3、fight:4）", "（4 换 3，timeline:2194-2233）". They belong in `refs`. A bracket holding
 * nothing else goes whole; a handle listed after or before other words in a bracket goes with its separator.
 * One standing inside a sentence ("fight:3 at 20:20") cannot be cut out without breaking it: wordingProblems names it.
 */
const HANDLE = '[a-z][a-z_]*:[A-Za-z0-9_/+-]+(?::[A-Za-z0-9_/+-]+)*';
const SOURCE = `(?:${HANDLE}|overview|${[...new Set([...TRACE_TOOLS, ...KNOWLEDGE_TOOLS, ...AGENT_TOOLS].map((t) => t.name))].join('|')})`;
const SEP = '[,，、;；]';
const HANDLES = new RegExp(`\\s*[（(]\\s*${SOURCE}(?:\\s*${SEP}\\s*${SOURCE})*\\s*[)）]`, 'g');
const HANDLE_LISTED = new RegExp(`\\s*${SEP}\\s*${SOURCE}(?=\\s*(?:${SEP}|[)）]))|(?<=[（(])\\s*${SOURCE}\\s*${SEP}\\s*`, 'g');
export const stripHandles = (text) => text.replace(HANDLES, '').replace(HANDLE_LISTED, '');
/** A review as stored, with the handles taken out of its text: `refs` are untouched. */
export function withoutHandles(value) {
  if (typeof value === 'string') return stripHandles(value);
  if (Array.isArray(value)) return value.map(withoutHandles);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'refs' ? v : withoutHandles(v)]));
}
const BARE_HANDLE = new RegExp(`(?<![A-Za-z0-9_:/.])${HANDLE}`, 'g');
const KEY = /(?<![A-Za-z0-9_:/.-])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?![A-Za-z0-9_:])/g;
const CJK_ONLY = /^[\u3400-\u9fff]+$/;
/** A bracket of clock times and nothing else, and a time picked out "of these" straight after it. */
const LISTED = /[（(]((?:\s*-?\d{1,3}:[0-5]\d\s*[,，、;；和]?(?:\s*(?:and|y)\b)?)+)[)）]\s*[,，;；]?\s*(?:其中|当中|of which|of these|of those|among them|de los cuales|de las cuales|entre ellos|entre ellas)[^，,。；;：:（(\d]{0,12}(-?\d{1,3}:[0-5]\d)(?![\d:])/gi;

/** A sentence with more times and numbers than this is dense: a reader keeps two, the rest belong in the evidence. */
export const NUMBERS_PER_SENTENCE = 2;
const SENTENCE = /(?<=[。！？!?；;\n])|(?<=\.)\s/;
/** English words, three letters or more. Abbreviations players use in any language (BKB, TP, GPM) are not counted. */
const ENGLISH_WORD = /[A-Za-z][A-Za-z'-]{2,}/g;
const ABBREVIATION = /^[A-Z]{2,5}$/;
/** Names that are written the same in Chinese. */
const SAME_IN_CHINESE = new Set(['Valve', 'Dota', 'OpenDota', 'STRATZ']);
/** Standard Dota 2 English loanwords widely used in natural Chinese Dota coaching (case-insensitive; Roshan/Aegis intentionally excluded so ZH uses 肉山/不朽盾). */
const DOTA_LOANWORDS_IN_ZH = new Set([
  'gank', 'farm', 'push', 'carry', 'smoke', 'blink', 'stack', 'pull',
  'solo', 'lotus', 'tp', 'bkb', 'dps', 'aoe',
  'cd', 'hp', 'mp', 'xp', 'gpm', 'xpm', 'kda', 'lh', 'dn', 'op',
  'buff', 'debuff', 'combo', 'wave', 'split', 'mid', 'pos',
]);

/**
 * Exact full item/hero names in `KNOWN_ZH_NAMES` that contain Latin letters (e.g. "Eul的神圣法杖",
 * "Diffusal Blade"): strip ONLY the full known name (never its individual words) so bare "Eul" or
 * "Blade" in Chinese prose is still caught as an English leak.
 */
let _knownZhLatinRe = null;
function knownZhLatinRe() {
  if (_knownZhLatinRe !== null) return _knownZhLatinRe;
  const patterns = [...KNOWN_ZH_NAMES]
    .filter((n) => typeof n === 'string' && /[A-Za-z][A-Za-z'-]{2,}/.test(n))
    .sort((a, b) => b.length - a.length)
    .map((n) => {
      const escaped = n
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\s+/g, '\\s+')
        .replace(/([A-Za-z])([\u3400-\u9fff])/g, '$1\\s*$2')
        .replace(/([\u3400-\u9fff])([A-Za-z])/g, '$1\\s*$2');
      const lead = /^[A-Za-z]/.test(n) ? '(?<![A-Za-z])' : '';
      const trail = /[A-Za-z]$/.test(n) ? '(?![A-Za-z])' : '';
      return `${lead}${escaped}${trail}`;
    });
  _knownZhLatinRe = patterns.length ? new RegExp(patterns.join('|'), 'g') : false;
  return _knownZhLatinRe;
}

/** The English words a text carries, for a text meant to be Chinese: what the eval counts and the repair round names. */
export function englishWords(text) {
  if (typeof text !== 'string') return [];
  const re = knownZhLatinRe();
  const stripped = re ? text.replace(re, ' ') : text;
  return (stripped.match(ENGLISH_WORD) ?? []).filter((w) => !ABBREVIATION.test(w) && !SAME_IN_CHINESE.has(w) && !DOTA_LOANWORDS_IN_ZH.has(w.toLowerCase()));
}

/** A text's sentences, and how many times and numbers each states. */
export function sentenceFacts(text) {
  return typeof text === 'string' ? text.split(SENTENCE).map((s) => s.trim()).filter(Boolean).map((sentence) => { const f = statedFacts(sentence); return { sentence, facts: f.times.length + f.numbers.length }; }) : [];
}

/**
 * How a piece of review text is worded, apart from whether its facts are backed:
 * - `key`: a tool's key or field name left in a sentence ("no_ally_within_1200", "audit:tidehunter:ravage").
 * - `name`: four or more Chinese characters one character away from a hero name of this match ("天赋法师" for 天怒法师).
 * - `list`: "…（18:31、19:29、25:33），其中 37:14 那次…" — a time picked out of a list it is not in.
 * Marked `soft`: asked about once in the repair round, never a reason to drop.
 * @param {{ hero_names?: Record<string, string>, place_names?: Record<string, string> }} [names]
 * @returns {{ kind: 'key' | 'name' | 'list', text: string }[]}
 */
export function wordingProblems(text, names = {}) {
  if (typeof text !== 'string' || !text) return [];
  const out = new Map();
  const add = (kind, t) => out.set(`${kind}|${t}`, { kind, text: t });
  const body = stripHandles(text);
  const replaced = { ...names.place_names, ...names.hero_names };
  for (const m of body.matchAll(BARE_HANDLE)) if (!m[0].includes('://')) add('key', m[0]);
  for (const m of body.replace(BARE_HANDLE, ' ').matchAll(KEY)) if (!Object.hasOwn(replaced, m[0])) add('key', m[0]);
  for (const name of new Set(Object.values(names.hero_names ?? {}))) {
    if (typeof name !== 'string' || name.length < 4 || !CJK_ONLY.test(name)) continue;
    for (let i = 0; i + name.length <= body.length; i += 1) {
      const w = body.slice(i, i + name.length);
      if (w === name || !CJK_ONLY.test(w) || KNOWN_ZH_NAMES.has(w)) continue;
      let off = 0;
      for (let k = 0; k < name.length && off < 2; k += 1) if (w[k] !== name[k]) off += 1;
      if (off === 1) add('name', `${w} (${name}?)`);
    }
  }
  for (const { bad, canonical } of findZhHeroMisnames(body, names.hero_names)) {
    add('name', `${bad} (${canonical}?)`);
  }
  for (const m of body.matchAll(LISTED)) {
    const listed = (m[1].match(CLOCK) ?? []).map(clockToSeconds);
    if (listed.length >= 2 && !listed.includes(clockToSeconds(m[2]))) add('list', `${m[2]} (not among ${m[1].trim()})`);
  }
  return [...out.values()];
}

const has = (set, n, slack) => { for (const x of set) if (Math.abs(x - n) <= slack) return true; return false; };
/**
 * A percentage is checked as what it says: "71%" is backed by a tool's share
 * of 0.71 (or by a tool's own 71% / pct field), and "0.71%" is not backed by 0.71.
 * Checked strictly against the `shares` bucket so unrelated integers (like `n: 1` or `last_hits: 42`)
 * cannot back "100%" or "42%".
 */
const percentOk = (shares, n) => has(shares, n.value / 100, 0.006) || (n.value >= 1 && has(shares, n.value, 0.5));
/** Tight KB percentage match: 0.005 slack on decimals (so 0.125% passes while stale 0.1% fails) and 0.05 on integers. */
const kbPercentOk = (kbPercentages, n) => kbPercentages.size > 0 && has(kbPercentages, n.value, n.decimal ? 0.005 : 0.05);
const bigOk = (n, set) => has(set, n.value, n.approx ? n.value * 0.06 : 1);
export const timeInSet = (times, clock) => { const t = clockToSeconds(clock); if (t == null) return false; for (let d = -CLOCK_TOLERANCE; d <= CLOCK_TOLERANCE; d += 1) if (times.has(t + d)) return true; return false; };
const numberInEvidence = (local, n, localShares = local, localDurations = local) => (
  n.percent ? percentOk(localShares, n)
    : n.seconds
      ? (n.value >= BIG ? bigOk(n, localDurations) : (n.value > TRIVIAL || n.decimal) ? has(localDurations, n.value, n.decimal ? 0.05 : 0.95) : false)
      : n.value >= BIG ? bigOk(n, local)
        : (n.value > TRIVIAL || n.decimal) ? has(local, n.value, n.decimal ? 0.05 : 0.5)
          : false
);

/**
 * A card's big figure against the records its own evidence cites: as `numberInEvidence`, and a small whole number
 * — which a sentence may say unchecked ("two fights") — has to stand in them too, because here it is the figure.
 * Like the larger ones it is matched as what it says: "3 seconds" against the records' durations only, so a count
 * of 3 in a record whose duration is unknown does not back it.
 */
const numberInRecords = (local, n, shares, durations) => (
  n.percent || n.decimal || n.value > TRIVIAL ? numberInEvidence(local, n, shares, durations)
    : n.seconds ? has(durations, n.value, 0) : has(local, n.value, 0)
);

/** How many row records the check cites for one line: a line that names more moments than this is a list to split. */
export const MAX_ROW_REFS = 8;

/**
 * The records a line names by their clock under a summary it cites (#625).
 *
 * A summary lists its records as rows — the audit's deaths with the ability ready, the overview's fights — and
 * each row carries its record's `ref` and its game time. A line may cite three records (MAX_REFS), so one that
 * says what such a list says ("ready and not cast at 11:03, 36:05 and 41:57", under the audit) cannot cite every
 * row's record. For a clock the line states that none of its cited records holds, the first row of a cited
 * summary printed at that clock names the record, and that record is cited for the line: the line is then held to
 * its cited records and these, as before — the summary itself still backs only what it states, and a number has
 * to stand in one of the records. They are kept on the line as `row_refs` (rowRefs.js) and open under it.
 *
 * @param {string[]} clocks the clocks the line states
 * @param {string[]} refs the refs the line cites
 * @param {Map<string, any>} knownRefs the run's records (`buildFactEnvelope(...).refs`)
 * @returns {string[]} refs of the rows' records, in the order the line names them; each once, none already cited
 */
export function rowRefsNamedBy(clocks, refs, knownRefs) {
  if (!(knownRefs instanceof Map)) return [];
  const cited = refs.map((r) => knownRefs.get(r)).filter(Boolean);
  const summaries = cited.filter((c) => c.scope === 'summary' && c.rows instanceof Map && c.rows.size > 0);
  if (!summaries.length) return [];
  const out = [];
  for (const clock of new Set(clocks)) {
    if (out.length >= MAX_ROW_REFS) break;
    if (cited.some((c) => timeInSet(c.times, clock)) || out.some((r) => timeInSet(knownRefs.get(r).times, clock))) continue;
    for (const summary of summaries) {
      const row = [...summary.rows].find(([rowRef, at]) => {
        const record = knownRefs.get(rowRef);
        // The row's own record, one moment's: it has to hold the clock that names it. Never another summary.
        return !refs.includes(rowRef) && timeInSet(at, clock) && record && record.scope !== 'summary' && timeInSet(record.times, clock);
      });
      if (row) { out.push(row[0]); break; }
    }
  }
  return out;
}

/** A card's big figure as it is shown: both of its parts, trimmed — or null when either is missing. */
export function figureOf(headline) {
  if (!headline || typeof headline !== 'object' || Array.isArray(headline)) return null;
  const value = str(headline.value); const label = str(headline.label);
  if (!value || !label) return null;
  const slot = headline.slot && typeof headline.slot === 'object' && typeof headline.slot.ref === 'string' && typeof headline.slot.path === 'string'
    ? {
        ref: headline.slot.ref,
        path: headline.slot.path,
        ...(typeof headline.slot.format === 'string' && headline.slot.format ? { format: headline.slot.format } : {}),
      }
    : null;
  return slot ? { value, label, slot } : { value, label };
}

const MOMENT_PROBLEM = /^(.+?)\s+\(not in ([^)]+)\)$/;

/**
 * Pure repair helper: when a `moment` problem fails because the model cited a `ref_scope: 'summary'`
 * record (e.g. `audit:beastmaster:primal_roar`) for an individual event's clock or number (e.g. `27:27` or `3.4`),
 * find up to 3 exact child `ref`s nested inside THAT summary's own tool result object that hold the value.
 * Never relaxes `verifyReview` and never suggests unrelated records from other tools.
 *
 * @param {{ kind?: string, text?: string }} problem
 * @param {any[]} [sources]
 * @param {Map<string, { at: number | null, times?: Set<number>, numbers?: Set<number>, shares?: Set<number>, scope?: 'summary' | 'record', children?: Set<string> }>} [knownRefs]
 * @returns {string[]}
 */
export function suggestChildRefs(problem, sources = [], knownRefs = null) {
  if (!problem || problem.kind !== 'moment' || typeof problem.text !== 'string') return [];
  const m = MOMENT_PROBLEM.exec(problem.text);
  if (!m) return [];
  const rawVal = m[1].trim();
  const citedRefs = m[2].split(',').map((s) => s.trim()).filter(Boolean);
  if (!rawVal || !citedRefs.length) return [];

  const isClock = clockToSeconds(rawVal) != null;
  const num = isClock ? null : statedFacts(rawVal).numbers[0] ?? null;
  if (!isClock && !num) return [];

  const hasMeta = knownRefs instanceof Map && citedRefs.some((r) => knownRefs.get(r)?.children instanceof Set);
  const refsMap = hasMeta ? knownRefs : collectFacts(sources).refs;
  const citedSet = new Set(citedRefs);
  const out = [];
  const seen = new Set();
  for (const ref of citedRefs) {
    const entry = refsMap.get(ref);
    if (!entry || entry.scope !== 'summary' || !(entry.children instanceof Set) || !entry.children.size) continue;
    for (const childRef of entry.children) {
      if (seen.has(childRef) || citedSet.has(childRef)) continue;
      const child = refsMap.get(childRef);
      if (!child || child.scope === 'summary') continue;
      const matches = isClock ? timeInSet(child.times, rawVal) : numberInEvidence(child.numbers, num, child.shares ?? child.numbers, child.durations ?? child.numbers);
      if (matches) {
        seen.add(childRef);
        out.push(childRef);
        if (out.length >= 3) return out;
      }
    }
  }
  return out;
}

/**
 * Pure repair helper: the records of this run whose own moment is the clock a `moment` problem names — the death,
 * purchase, decision or fight that happened then — when the line cited other records for it. At most 3, the exact
 * second first; a summary is never one, nor a record the line already cites. It states where a moment is recorded:
 * whether that record is what the sentence is about stays the model's call, and `verifyReview` checks the repaired
 * line as it checks any other.
 *
 * @param {{ kind?: string, text?: string }} problem
 * @param {Map<string, { at: number | null, scope?: 'summary' | 'record' }> | null} [knownRefs] the check's own
 *   reading of the run's records (`verifyReview(...).refs`); without it there is nothing to name
 * @returns {string[]}
 */
export function recordsAtClock(problem, knownRefs = null) {
  if (!problem || problem.kind !== 'moment' || typeof problem.text !== 'string' || !(knownRefs instanceof Map)) return [];
  const m = MOMENT_PROBLEM.exec(problem.text);
  if (!m) return [];
  const t = clockToSeconds(m[1].trim());
  if (t == null) return [];
  const taken = new Set(m[2].split(',').map((s) => s.trim()));
  const found = [];
  for (const [ref, entry] of knownRefs) {
    if (taken.has(ref) || !entry || entry.scope === 'summary' || typeof entry.at !== 'number') continue;
    const off = Math.abs(entry.at - t);
    if (off <= CLOCK_TOLERANCE) found.push({ ref, off });
  }
  // A stable sort: among records equally near, the order the tools returned them in.
  return found.sort((a, b) => a.off - b.off).slice(0, 3).map((x) => x.ref);
}

/** Extract my_team / enemy hero key sets from draft_report / draft_and_timing tool results, if present. */
function blueprintTeamSets(sources) {
  let myTeam = null;
  let enemy = null;
  for (const raw of [].concat(sources ?? [])) {
    for (const s of unwrapConsolidatedSource(raw)) {
      const lu = s?.lineups;
      if (lu && Array.isArray(lu.my_team) && Array.isArray(lu.enemy)) {
        const mine = lu.my_team.map((x) => (typeof x === 'string' ? x : x?.hero)).filter((x) => typeof x === 'string');
        const theirs = lu.enemy.map((x) => (typeof x === 'string' ? x : x?.hero)).filter((x) => typeof x === 'string');
        if (mine.length && theirs.length) {
          myTeam = new Set(mine);
          enemy = new Set(theirs);
          return { myTeam, enemy };
        }
      }
    }
  }
  return { myTeam, enemy };
}

/** Resolve a draft_blueprint hero reference (canonical key or localized name) against match hero_names and optional team set. */
function resolveBlueprintHero(raw, heroNamesMap, teamSet = null) {
  const s = str(raw);
  if (!s) return null;
  const norm = s.toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
  const mapEntries = heroNamesMap && typeof heroNamesMap === 'object' ? Object.entries(heroNamesMap) : [];
  let key = null;
  if (mapEntries.length) {
    if (Object.hasOwn(heroNamesMap, norm)) {
      key = norm;
    } else {
      const lower = s.toLowerCase();
      const found = mapEntries.find(([, label]) => typeof label === 'string' && label.toLowerCase() === lower);
      if (found) key = found[0];
    }
  } else {
    key = norm;
  }
  if (!key) return null;
  if (teamSet && !teamSet.has(key)) return null;
  return key;
}

/**
 * Check a submitted review against what the tools returned.
 *
 * Checked: every clock time; every number of 100 or more (with sign-inversion check on directional fields);
 * every decimal; every percentage against ratio/share/pct fields; every small count ("7 times", "45 CS")
 * against the tools' own counts; a whole number of seconds may instead be a tool's number rounded ("8 s" for 7.6).
 * An evidence item cites tool records by `ref`: the refs must exist, and every time and every number above 3
 * in its fact must be inside those records. A statement about who could see whom is never backed (sightClaims),
 * including inside `finding.actions`. Mechanical numeric quotas in `finding.actions` and `draft_blueprint` are rejected.
 * When `options.lang` is supplied ('en' | 'zh' | 'ru' | 'es'), target-language checks are enforced explicitly instead of
 * inferring language from stray characters. Wording (wordingProblems) is checked everywhere and marked `soft`.
 * A card's big figure (`headline`) is held to the records the card's own evidence cites; `headlines` lists the cards
 * whose figure holds, and only those ship one — whatever is found against a figure is `soft`.
 *
 * @param {any} review  the submit_review arguments
 * @param {any[]} sources  tool results (and the context the model was given) of this run
 * @param {string[]} [accepted]  text already checked (a verified review): the counts it states may be repeated
 * @param {{ requireStructure?: boolean, lang?: 'en' | 'zh' | 'ru' | 'es' | null, kbSources?: any[] | null }} [options]
 * @returns {{ ok: boolean, hardOk: boolean, problems: { where: 'verdict' | 'whole_review' | 'blind_spots' | 'story' | 'story_evidence' | 'highlight' | 'highlight_evidence' | 'highlight_headline' | 'findings' | 'finding' | 'finding_evidence' | 'finding_headline' | 'finding_action' | 'title' | 'plan' | 'plan_evidence' | 'plan_tempo' | 'plan_tempo_evidence' | 'game_plan' | 'blueprint' | 'blueprint_step' | 'blueprint_my_role' | 'blueprint_enemy_role', index: number, item?: number, kind: 'time' | 'number' | 'count' | 'moment' | 'ref' | 'sight' | 'url' | 'quota' | 'advice_ruler' | 'bracket_scope' | 'mechanics' | 'item_order' | 'malformed' | 'slot' | 'missing' | 'missing_actions' | 'language' | 'key' | 'name' | 'list' | 'unnamed' | 'english' | 'plan' | 'structure' | 'headline', text: string, soft?: true, got?: string }[], unsupported: { findings: Set<number>, evidence: Map<number, Set<number>> }, headlines: { findings: Set<number>, highlights: Set<number> }, refs: Map<string, { at: number | null }> }}
 */
export function verifyReview(rawReview, sources, accepted = [], options = {}) {
  const requireStructure = options?.requireStructure === true;
  const explicitLang = options?.lang === 'en' || options?.lang === 'zh' || options?.lang === 'ru' || options?.lang === 'es' ? options.lang : null;
  const materialized = materializeReviewSlots(rawReview, sources, {
    lang: explicitLang ?? 'en',
    maxToolChars: options?.maxToolChars ?? null,
  });
  const review = materialized.review;
  const listOf = (v) => (Array.isArray(v) ? v : []);
  const known = buildFactEnvelope(sources, { maxToolChars: options?.maxToolChars });
  const kb = collectKnowledgeFacts(options?.kbSources);
  for (const text of listOf(accepted)) {
    for (const n of statedFacts(text).numbers) {
      // A number of seconds is a duration and only that: "every 22 seconds" does not back "22 times".
      // (Seconds are a counted unit too, which is how a duration used to become a count here.)
      if (n.counted && !n.decimal && !n.seconds) known.summary.add(n.value);
      if (n.seconds) known.durations.add(n.value);
    }
  }
  const timeOk = (clock, clause = '') => {
    if (timeInSet(known.times, clock)) return true;
    const sec = clockToSeconds(clock);
    return sec != null && kb.map_clocks.has(sec) && KB_MAP_CLOCK_CONTEXT.test(clause);
  };
  /** Build a card/chapter-local fact scope from valid cited refs on that card/chapter. */
  const buildLocalScope = (refs) => {
    const uniq = [...new Set(refs)];
    const cited = uniq.map((r) => known.refs.get(r)).filter(Boolean);
    if (!cited.length) return null;
    const times = new Set();
    const numbers = new Set();
    const shares = new Set();
    const durations = new Set();
    const signed = new Set();
    const counts = new Set();
    const verifiedExposures = [];
    for (const c of cited) {
      for (const t of c.times) times.add(t);
      for (const n of c.numbers) numbers.add(n);
      for (const sh of c.shares ?? []) shares.add(sh);
      for (const du of c.durations ?? []) durations.add(du);
      for (const sg of c.signed ?? []) signed.add(sg);
      for (const ct of c.counts ?? []) counts.add(ct);
      if (Array.isArray(c.verifiedExposures) && c.verifiedExposures.length) verifiedExposures.push(...c.verifiedExposures);
    }
    return { refs: uniq, times, numbers, shares, durations, signed, counts, verifiedExposures };
  };
  const momentHasNumberNear = (clauseSecs, n) => {
    const minSec = Math.min(...clauseSecs);
    const maxSec = Math.max(...clauseSecs);
    for (const m of known.moments) {
      const overlaps = clauseSecs.some((t) => t >= m.from - MOMENT_TOLERANCE && t <= m.to + MOMENT_TOLERANCE)
        || (clauseSecs.length >= 2 && m.from <= maxSec + MOMENT_TOLERANCE && m.to >= minSec - MOMENT_TOLERANCE);
      if (overlaps && bigOk(n, m.numbers)) return true;
    }
    return false;
  };
  const problems = [...materialized.problems];
  const notes = [];
  const named = [].concat(sources ?? []).filter((s) => s && typeof s === 'object' && !Array.isArray(s) && s.hero_names);
  const names = named.find((s) => s.player_hero) ?? named[0] ?? {};
  const playerHeldItems = collectPlayerHeldItemTimes(sources, names?.player_hero ?? null);
  const bracketUnknown = hasUnknownBracketSources(sources);
  const wording = (where, index, ...texts) => { for (const t of texts) for (const w of wordingProblems(t, names)) if (!notes.some((n) => n.where === where && n.index === index && n.kind === w.kind && n.text === w.text)) notes.push({ where, index, ...w, soft: true }); };
  const CLAUSE_SPLIT = /[。！？!?\n；;]+|(?<!\d),(?!\d)|，|(?<=\.)\s+/;
  /**
   * Cross-moment splice guard: when a clause names replay clock(s) AND a big replay-only number
   * (absent from untimed totals, summary totals, and exact type-matched KB facts), a timed
   * moment record near that clock must actually hold that number.
   * @param {string[]} clauses
   * @returns {string[]} what was found, one line per number: "<number> (not near <clocks>)"
   */
  const splicesIn = (clauses) => {
    const found = [];
    if (!known.moments.length) return found;
    for (const clause of clauses) {
      if (!clause || !clause.trim()) continue;
      const cf = statedFacts(clause);
      if (!cf.times.length || !cf.numbers.length) continue;
      const replayClocks = cf.times.filter((c) => timeInSet(known.times, c));
      if (!replayClocks.length) continue;
      const clauseSecs = replayClocks.map(clockToSeconds).filter((sec) => sec != null);
      if (!clauseSecs.length) continue;
      for (const n of cf.numbers) {
        if (n.percent || n.value < BIG) continue;
        if (!bigOk(n, known.numbers)) continue; // Already flagged as unbacked globally
        const kbExempt = n.seconds ? has(kb.durations, n.value, 0.5) : has(kb.constants, n.value, 0.5);
        if (bigOk(n, known.summary) || bigOk(n, known.untimed) || kbExempt) continue;
        if (!momentHasNumberNear(clauseSecs, n)) found.push(`${n.text} (not near ${[...new Set(replayClocks)].join(', ')})`);
      }
    }
    return found;
  };
  const prose = (where, index, text, { allowForwardVision = false, allowBlindSpotDisclaimer = false, checkNumbers = true, localScope = null, countScope = localScope, scopeMode = 'card' } = {}) => {
    if (typeof text !== 'string') return;
    wording(where, index, text);
    const { times } = statedFacts(text);
    const verifiedExposures = localScope ? localScope.verifiedExposures : known.verifiedExposures;
    const sightCheck = allowForwardVision
      ? pastSightClaims(text, { verifiedExposures, heroCtx: names })
      : sightClaims(text, { allowBlindSpotDisclaimer, verifiedExposures, heroCtx: names });
    for (const s of sightCheck) problems.push({ where, index, kind: 'sight', text: s });
    for (const u of urlClaims(text)) problems.push({ where, index, kind: 'url', text: u });
    for (const mc of mechanicsContradictions(text)) problems.push({ where, index, kind: 'mechanics', text: mc });
    for (const io of itemOrderContradictions(text, playerHeldItems, { playerHero: names?.player_hero ?? null, heroNames: names?.hero_names ?? null })) problems.push({ where, index, kind: 'item_order', text: io });
    for (const mf of malformedFragments(text)) problems.push({ where, index, kind: 'malformed', text: mf });
    if (!allowBlindSpotDisclaimer && bracketUnknown) {
      for (const bs of bracketScopeContradictions(text, sources, { bracketUnknown })) {
        problems.push({ where, index, kind: 'bracket_scope', text: bs });
      }
    }
    const badTimes = new Set();
    const clauses = text.split(CLAUSE_SPLIT);
    const enforceLocalClocks = Boolean(localScope && scopeMode === 'card');
    for (const clause of clauses) {
      if (!clause.trim()) continue;
      for (const c of statedFacts(clause).times) {
        if (!timeOk(c, clause)) {
          if (!badTimes.has(c)) {
            badTimes.add(c);
            problems.push({ where, index, kind: 'time', text: c });
          }
        } else if (enforceLocalClocks && !timeInSet(localScope.times, c) && !timeInSet(known.globalTimes, c)) {
          const sec = clockToSeconds(c);
          const kbMapOk = sec != null && kb.map_clocks.has(sec) && KB_MAP_CLOCK_CONTEXT.test(clause);
          if (!kbMapOk && !badTimes.has(c)) {
            badTimes.add(c);
            problems.push({ where, index, kind: 'moment', text: `${c} (not in ${localScope.refs.join(', ')})` });
          }
        }
      }
    }
    if (checkNumbers) {
      for (const clause of clauses) {
        if (!clause.trim()) continue;
        const cf = statedFacts(clause);
        // In phase-scoped tempo_check rows (`scopeMode === 'phase'`), a clause that explicitly names a
        // verified replay clock is bound to THAT clock's moment by `splicesIn()`; clockless clauses enforce
        // strict row-local scope so numbers from another phase's moment cannot bleed in unattributed.
        const clauseLocal = localScope && (scopeMode === 'card' || !cf.times.some((c) => timeInSet(known.times, c)))
          ? localScope
          : null;
        for (const n of cf.numbers) {
          if (n.percent) {
            if (!percentOk(known.shares, n) && !kbPercentOk(kb.percentages, n)) {
              problems.push({ where, index, kind: 'number', text: n.text });
            } else if (clauseLocal && !percentOk(clauseLocal.shares, n) && !percentOk(known.globalShares, n) && !kbPercentOk(kb.percentages, n)) {
              problems.push({ where, index, kind: 'moment', text: `${n.text} (not in ${clauseLocal.refs.join(', ')})` });
            }
          } else if (n.seconds) {
            const okSec = n.value >= BIG
              ? (bigOk(n, known.durations) || has(kb.durations, n.value, 0.5))
              : n.decimal
                ? (has(known.durations, n.value, 0.05) || has(kb.durations, n.value, 0.05))
                : n.value > TRIVIAL
                  ? (has(known.durations, n.value, 0.95) || has(kb.durations, n.value, 0.5))
                  : true;
            if (!okSec) {
              problems.push({ where, index, kind: n.value >= BIG || n.decimal ? 'number' : 'count', text: n.text });
            } else if (clauseLocal && n.value > TRIVIAL) {
              const localOkSec = n.value >= BIG
                ? (bigOk(n, clauseLocal.durations) || bigOk(n, known.globalDurations) || has(kb.durations, n.value, 0.5))
                : n.decimal
                  ? (has(clauseLocal.durations, n.value, 0.05) || has(known.globalDurations, n.value, 0.05) || has(kb.durations, n.value, 0.05))
                  : (has(clauseLocal.durations, n.value, 0.95) || has(known.globalDurations, n.value, 0.95) || has(kb.durations, n.value, 0.5));
              if (!localOkSec) {
                problems.push({ where, index, kind: 'moment', text: `${n.text} (not in ${clauseLocal.refs.join(', ')})` });
              }
            }
          } else if (n.value >= BIG) {
            if (!bigOk(n, known.numbers) && !has(kb.constants, n.value, 0.5)) {
              problems.push({ where, index, kind: 'number', text: n.text });
            } else if (clauseLocal && !bigOk(n, clauseLocal.numbers) && !bigOk(n, known.globalSummary) && !bigOk(n, known.untimed) && !has(kb.constants, n.value, 0.5)) {
              problems.push({ where, index, kind: 'moment', text: `${n.text} (not in ${clauseLocal.refs.join(', ')})` });
            }
          } else if (n.decimal) {
            if (!has(known.numbers, n.value, 0.05) && !has(kb.constants, n.value, 0.005)) {
              problems.push({ where, index, kind: 'number', text: n.text });
            } else if (clauseLocal && !has(clauseLocal.numbers, n.value, 0.05) && !has(known.globalSummary, n.value, 0.05) && !has(known.untimed, n.value, 0.05) && !has(kb.constants, n.value, 0.005)) {
              problems.push({ where, index, kind: 'moment', text: `${n.text} (not in ${clauseLocal.refs.join(', ')})` });
            }
          } else if (n.counted && n.value > TRIVIAL && !known.summary.has(n.value) && !countScope?.counts?.has(n.value)) {
            problems.push({ where, index, kind: 'count', text: n.text });
          }
        }
      }
    }
    for (const badSign of signMismatches(text, localScope?.signed?.size && scopeMode === 'card' ? localScope.signed : known.signed)) {
      problems.push({ where, index, kind: 'number', text: badSign });
    }
    if (checkNumbers && times.length > 0) {
      for (const spliced of splicesIn(clauses)) problems.push({ where, index, kind: 'moment', text: spliced });
    }
  };
  const rawFindings = listOf(review?.findings);
  const rawBlindSpots = listOf(review?.blind_spots);
  const highlights = listOf(review?.highlights);
  const plan = review?.game_plan && typeof review.game_plan === 'object' && !Array.isArray(review.game_plan) ? review.game_plan : null;
  const blueprint = review?.draft_blueprint && typeof review.draft_blueprint === 'object' && !Array.isArray(review.draft_blueprint) ? review.draft_blueprint : null;

  const CJK = /[\u3400-\u9fff]/;
  const CJK_PUNCT = /[，。、；：（）【】《》「」『』]/;
  const CYRILLIC = /[\u0400-\u04FF]/;
  const inferredChinese = CJK.test([
    review?.verdict,
    ...rawFindings.map((f) => f?.claim),
    ...highlights.map((h) => h?.detail),
    ...(Array.isArray(plan?.tempo_check) ? plan.tempo_check.map((t) => t?.actual) : []),
    blueprint?.win_condition,
    ...(Array.isArray(blueprint?.teamfight_steps) ? blueprint.teamfight_steps : []),
  ].filter((v) => typeof v === 'string').join(''));
  const chinese = explicitLang ? explicitLang === 'zh' : inferredChinese;
  const russian = explicitLang === 'ru';
  const replacedKeys = Object.keys({ ...names.place_names, ...names.hero_names }).filter((k) => /^[a-z][a-z_]*$/.test(k)).sort((a, b) => b.length - a.length);
  const keyWords = replacedKeys.length ? new RegExp(`(?<![A-Za-z_])(?:${replacedKeys.join('|')})(?![A-Za-z_])`, 'g') : null;
  const proseOf = (t) => { const body = stripHandles(typeof t === 'string' ? t : '').replace(BARE_HANDLE, ' ').replace(KEY, ' '); return keyWords ? body.replace(keyWords, ' ') : body; };
  const tongue = (where, index, text) => {
    if (typeof text !== 'string' || !text.trim()) return;
    if (russian) {
      if (CJK.test(text) || CJK_PUNCT.test(text)) {
        problems.push({ where, index, kind: 'language', text: text.slice(0, 80) });
        return;
      }
      if (!CYRILLIC.test(text) && englishWords(proseOf(text)).length > 0) {
        problems.push({ where, index, kind: 'language', text: text.slice(0, 80) });
      }
      return;
    }
    if (!chinese && explicitLang) {
      if (CJK.test(text) || CJK_PUNCT.test(text)) problems.push({ where, index, kind: 'language', text: text.slice(0, 80) });
      return;
    }
    if (chinese && !CJK.test(text) && englishWords(proseOf(text)).length > 0) problems.push({ where, index, kind: 'language', text: text.slice(0, 80) });
  };

  const badItems = new Map();
  const claimBad = new Set();
  const evidence = (index, e, where = 'finding') => {
    const refs = Array.isArray(e?.refs) ? e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS) : [];
    const cited = refs.map((r) => known.refs.get(r));
    if (!refs.length) { problems.push({ where, index, kind: 'ref', text: '(no ref)' }); return; }
    refs.forEach((r, i) => { if (!cited[i]) problems.push({ where, index, kind: 'ref', text: r }); });
    if (cited.some((c) => !c)) return;
    const fact = typeof e?.fact === 'string' ? e.fact : '';
    const stated = statedFacts(fact);
    // The records the line names by their clock under a summary it cites stand with the ones it cites.
    const named = rowRefsNamedBy(stated.times, refs, known.refs).map((r) => known.refs.get(r));
    const times = new Set(); const local = new Set(); const localShares = new Set(); const localDurations = new Set(); const localSigned = new Set();
    for (const c of [...cited, ...named]) {
      for (const t of c.times) times.add(t);
      for (const n of c.numbers) local.add(n);
      for (const sh of c.shares ?? []) localShares.add(sh);
      for (const du of c.durations ?? []) localDurations.add(du);
      for (const sg of c.signed ?? []) localSigned.add(sg);
    }
    const inRecord = (clock) => timeInSet(times, clock);
    wording(where, index, fact);
    const verifiedExposures = cited.flatMap((c) => c.verifiedExposures ?? []);
    for (const s of sightClaims(fact, { verifiedExposures, heroCtx: names })) problems.push({ where, index, kind: 'sight', text: s });
    for (const u of urlClaims(fact)) problems.push({ where, index, kind: 'url', text: u });
    for (const mc of mechanicsContradictions(fact)) problems.push({ where, index, kind: 'mechanics', text: mc });
    for (const mf of malformedFragments(fact)) problems.push({ where, index, kind: 'malformed', text: mf });
    if (bracketUnknown) {
      for (const bs of bracketScopeContradictions(fact, sources, { bracketUnknown })) {
        problems.push({ where, index, kind: 'bracket_scope', text: bs });
      }
    }
    for (const c of new Set(stated.times)) if (!inRecord(c)) problems.push({ where, index, kind: 'moment', text: `${c} (not in ${refs.join(', ')})` });
    for (const n of stated.numbers) {
      if (n.shorthand && !n.percent && !n.decimal && n.value < BIG) continue;
      if ((n.percent || n.value >= BIG || n.value > TRIVIAL || n.decimal) && !numberInEvidence(local, n, localShares, localDurations)) {
        problems.push({ where, index, kind: 'moment', text: `${n.text} (not in ${refs.join(', ')})` });
      }
    }
    for (const badSign of signMismatches(fact, localSigned)) {
      problems.push({ where, index, kind: 'moment', text: `${badSign} (not in ${refs.join(', ')})` });
    }
  };

  /**
   * A card's big figure (`headline`): held to the records the card's own evidence cites — the items that held —
   * and to nothing else. Every clock and every number in it, small ones too, must stand in them, and a number
   * said beside a clock must stand in a record that holds that clock (a card may cite several moments). A figure with
   * no record behind it (a card without evidence, or one whose evidence fell) cannot be shown to be true, so it
   * does not hold. What is found here is soft: it costs the card its figure, and does not send the review back.
   * Wording and language notes are kept apart until the end (`notes`), so which figures hold is settled there:
   * a card stays in `headlines` only when nothing at all stands against its figure.
   * @returns {boolean} whether no check here found anything against it
   */
  const headline = (where, index, h, heldRefs) => {
    if (h == null) return false;
    const from = problems.length;
    const figure = figureOf(h);
    if (!figure) {
      problems.push({ where, index, kind: 'headline', text: 'a headline is a value and a label' });
    } else {
      const refs = [...new Set(heldRefs)];
      const cited = refs.map((r) => known.refs.get(r)).filter(Boolean);
      const inValue = statedFacts(figure.value);
      if (!inValue.times.length && !inValue.numbers.length) {
        problems.push({ where, index, kind: 'headline', text: `${figure.value.slice(0, 40)} (not a number or a clock)` });
      } else if (figure.value.length > MAX_HEADLINE_VALUE) {
        problems.push({ where, index, kind: 'headline', text: `${figure.value.slice(0, 40)} (too long to show big)` });
      } else if (!cited.length) {
        problems.push({ where, index, kind: 'headline', text: `${figure.value} (this card has no evidence that holds)` });
      } else {
        const times = new Set(); const local = new Set(); const shares = new Set(); const durations = new Set(); const signed = new Set();
        for (const c of cited) {
          for (const t of c.times) times.add(t);
          for (const n of c.numbers) local.add(n);
          for (const sh of c.shares ?? []) shares.add(sh);
          for (const du of c.durations ?? []) durations.add(du);
          for (const sg of c.signed ?? []) signed.add(sg);
        }
        const text = `${figure.value}\n${figure.label}`;
        const stated = statedFacts(text);
        const notIn = (what) => problems.push({ where, index, kind: 'headline', text: `${what} (not in ${refs.join(', ')})` });
        const clocks = [...new Set(stated.times)];
        for (const c of clocks) if (!timeInSet(times, c)) notIn(c);
        // A number beside a clock is that moment's: one cited record must hold both. The card's records pooled
        // would let one moment's number stand at another moment's clock.
        const held = clocks.filter((c) => timeInSet(times, c));
        const atItsClock = (n) => cited.some((c) => held.some((t) => timeInSet(c.times, t))
          && numberInRecords(c.numbers, n, c.shares ?? new Set(), c.durations ?? new Set()));
        const beforeNumbers = problems.length;
        for (const n of stated.numbers) {
          if (!numberInRecords(local, n, shares, durations)) notIn(n.text);
          else if (held.length && !atItsClock(n)) problems.push({ where, index, kind: 'headline', text: `${n.text} (not in one record with ${held.join(', ')})` });
        }
        // And inside one record that holds several moments, as in a sentence — the figure is one statement,
        // whatever its punctuation.
        if (problems.length === beforeNumbers) {
          for (const spliced of splicesIn([`${figure.value} ${figure.label}`])) problems.push({ where, index, kind: 'headline', text: spliced });
        }
        for (const badSign of signMismatches(text, signed)) notIn(badSign);
      }
      // Both parts are words a reader sees: the value may carry some too ("3 saw you").
      const verifiedExposures = cited.flatMap((c) => c.verifiedExposures ?? []);
      for (const part of [figure.value, figure.label]) {
        wording(where, index, part);
        for (const s of sightClaims(part, { verifiedExposures, heroCtx: names })) problems.push({ where, index, kind: 'sight', text: s });
        for (const u of urlClaims(part)) problems.push({ where, index, kind: 'url', text: u });
        if (explicitLang) tongue(where, index, part);
      }
    }
    const holds = problems.length === from;
    for (let k = from; k < problems.length; k += 1) problems[k].soft = true;
    return holds;
  };
  // The records a line stands on: the ones it cites, and the ones it names by their clock under a cited summary.
  const refsOf = (e) => {
    const refs = Array.isArray(e?.refs) ? e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS) : [];
    return typeof e?.fact === 'string' ? [...refs, ...rowRefsNamedBy(statedFacts(e.fact).times, refs, known.refs)] : refs;
  };
  const headlines = { findings: new Set(), highlights: new Set() };

  prose('verdict', 0, review?.verdict);
  if (explicitLang) tongue('verdict', 0, review?.verdict);
  rawFindings.forEach((f, i) => {
    const items = Array.isArray(f?.evidence) ? f.evidence : [];
    // Level 1 (Card-local scope): finding title & claim are scoped to this card's valid cited refs + match-wide summary/KB.
    const cardScope = buildLocalScope(items.flatMap((e) => refsOf(e)));
    const before = problems.length;
    prose('finding', i, [f?.title, f?.claim].filter((v) => typeof v === 'string' && v).join('\n'), { localScope: cardScope });
    if (explicitLang) { tongue('finding', i, f?.title); tongue('finding', i, f?.claim); }
    if (problems.length > before) claimBad.add(i);
    if (!(typeof f?.title === 'string' && f.title.trim())) problems.push({ where: 'title', index: i, kind: 'missing', text: 'title' });
    const rawActions = Array.isArray(f?.actions) ? f.actions.slice(0, MAX_FINDING_ACTIONS) : [];
    const validActionCount = rawActions.filter((a) => a && typeof a === 'object' && str(a.when) && str(a.do) && str(a.why)).length;
    if (requireStructure && validActionCount === 0) {
      problems.push({
        where: 'finding_action',
        index: i,
        kind: 'missing_actions',
        text: 'actions',
        got: f == null || typeof f !== 'object' || !('actions' in f) ? 'absent' : Array.isArray(f.actions) ? (f.actions.length ? 'incomplete' : 'empty') : f.actions === null ? 'null' : typeof f.actions,
      });
    }
    rawActions.forEach((a, ai) => {
      if (!a || typeof a !== 'object' || Array.isArray(a)) {
        problems.push({ where: 'finding_action', index: i, item: ai, kind: 'missing', text: `finding[${i}].actions[${ai}]` });
        return;
      }
      for (const field of ['when', 'do', 'why']) {
        const val = str(a[field]);
        if (!val) {
          problems.push({ where: 'finding_action', index: i, item: ai, kind: 'missing', text: `finding[${i}].actions[${ai}].${field}` });
          continue;
        }
        const beforeAct = problems.length;
        prose('finding_action', i, val, { allowForwardVision: true, checkNumbers: true, countScope: cardScope });
        if (isMechanicalQuota(val)) problems.push({ where: 'finding_action', index: i, kind: 'quota', text: val.slice(0, 80) });
        if (field === 'when' || field === 'do') {
          for (const ruler of distanceRulerAdvice(val)) {
            problems.push({ where: 'finding_action', index: i, kind: 'advice_ruler', text: ruler });
          }
        }
        if (explicitLang) tongue('finding_action', i, val);
        for (let k = beforeAct; k < problems.length; k += 1) problems[k].item = ai;
      }
    });
    if (!items.length) { problems.push({ where: 'finding', index: i, kind: 'ref', text: '(no evidence)' }); claimBad.add(i); }
    items.forEach((e, j) => {
      const n = problems.length;
      const hadSlotErr = materialized.problems.some((p) => p.where === 'finding_evidence' && p.index === i && p.item === j && !p.soft);
      evidence(i, e);
      if (explicitLang) tongue('finding', i, e?.fact);
      if (problems.length > n || hadSlotErr) badItems.set(i, (badItems.get(i) ?? new Set()).add(j));
    });
    if (items.length && (badItems.get(i)?.size ?? 0) === items.length) claimBad.add(i);
    if (headline('finding_headline', i, f?.headline, items.flatMap((e, j) => (badItems.get(i)?.has(j) ? [] : refsOf(e))))) headlines.findings.add(i);
  });
  rawBlindSpots.forEach((line, i) => {
    prose('blind_spots', i, line, { allowBlindSpotDisclaimer: true });
    if (explicitLang) tongue('blind_spots', i, line);
  });

  const style = (where, index, kind, text) => { if (!notes.some((n) => n.where === where && n.index === index && n.kind === kind && n.text === text)) notes.push({ where, index, kind, text, soft: true }); };
  const LINE_CHECKED = new Set(['story', 'story_evidence', 'highlight', 'highlight_evidence', 'highlight_headline', 'finding_headline', 'finding_action', 'plan', 'plan_evidence', 'plan_tempo', 'plan_tempo_evidence', 'blueprint', 'blueprint_step', 'blueprint_my_role', 'blueprint_enemy_role']);
  const english = (where, index, ...texts) => {
    if (!chinese) return;
    const words = [...new Set(texts.filter((t) => typeof t === 'string' && (!LINE_CHECKED.has(where) || CJK.test(t))).flatMap((t) => englishWords(proseOf(t))))];
    if (words.length) style(where, index, 'english', words.slice(0, 8).join(', '));
  };

  english('verdict', 0, review?.verdict);
  const rawStory = Array.isArray(review?.story) ? review.story.slice(0, MAX_STORY_BEATS) : [];
  rawStory.forEach((beat, i) => {
    const heldRefs = [];
    const rawEv = Array.isArray(beat?.evidence) ? beat.evidence.slice(0, MAX_STORY_EVIDENCE) : [];
    if (requireStructure && beat && typeof beat === 'object' && !Array.isArray(beat) && !rawEv.length) {
      problems.push({ where: 'story_evidence', index: i, item: 0, kind: 'ref', text: '(no evidence)' });
    }
    rawEv.forEach((e, j) => {
      const n = problems.length;
      const hadSlotErr = materialized.problems.some((p) => p.where === 'story_evidence' && p.index === i && p.item === j && !p.soft);
      evidence(i, e, 'story_evidence');
      tongue('story_evidence', i, e?.fact);
      for (let k = n; k < problems.length; k += 1) problems[k].item = j;
      if (!hadSlotErr && problems.length === n && str(e?.fact)) heldRefs.push(...refsOf(e));
      english('story_evidence', i, e?.fact);
    });
    const beatScope = buildLocalScope(heldRefs.length ? heldRefs : rawEv.flatMap((e) => refsOf(e)));
    for (const k of ['title', 'detail', 'clock']) {
      if (typeof beat?.[k] === 'string' && beat[k].trim()) {
        prose('story', i, beat[k], { localScope: beatScope });
        if (k !== 'clock') {
          tongue('story', i, beat[k]);
          english('story', i, beat[k]);
        }
      }
    }
  });
  highlights.forEach((h, i) => {
    const heldRefs = [];
    const rawEv = Array.isArray(h?.evidence) ? h.evidence.slice(0, MAX_HIGHLIGHT_EVIDENCE) : [];
    if (requireStructure && h && typeof h === 'object' && !Array.isArray(h) && !rawEv.length) {
      problems.push({ where: 'highlight_evidence', index: i, item: 0, kind: 'ref', text: '(no evidence)' });
    }
    rawEv.forEach((e, j) => {
      const n = problems.length;
      const hadSlotErr = materialized.problems.some((p) => p.where === 'highlight_evidence' && p.index === i && p.item === j && !p.soft);
      evidence(i, e, 'highlight_evidence'); tongue('highlight_evidence', i, e?.fact);
      for (let k = n; k < problems.length; k += 1) problems[k].item = j;
      if (!hadSlotErr && problems.length === n && str(e?.fact)) heldRefs.push(...refsOf(e));
      english('highlight_evidence', i, e?.fact);
    });
    // Level 1 (Card-local scope): highlight title & detail are scoped to this highlight's cited refs + match-wide summary/KB.
    const highlightScope = buildLocalScope(heldRefs.length ? heldRefs : rawEv.flatMap((e) => refsOf(e)));
    for (const k of ['title', 'detail']) {
      if (typeof h?.[k] === 'string') { prose('highlight', i, h[k], { localScope: highlightScope }); tongue('highlight', i, h[k]); english('highlight', i, h[k]); }
    }
    if (headline('highlight_headline', i, h?.headline, heldRefs)) headlines.highlights.add(i);
    english('highlight_headline', i, h?.headline?.value, h?.headline?.label);
  });
  rawBlindSpots.forEach((line, i) => english('blind_spots', i, line));
  rawFindings.forEach((f, i) => {
    english('finding', i, f?.title, f?.claim, ...(Array.isArray(f?.evidence) ? f.evidence.map((e) => e?.fact) : []));
    if (Array.isArray(f?.actions)) {
      for (const a of f.actions.slice(0, MAX_FINDING_ACTIONS)) {
        english('finding_action', i, a?.when, a?.do, a?.why);
      }
    }
    english('finding_headline', i, f?.headline?.value, f?.headline?.label);
  });
  if (plan) {
    PLAN_TEXTS.forEach((k, i) => {
      if (typeof plan[k] === 'string') { prose('plan', i, plan[k]); tongue('plan', i, plan[k]); english('plan', i, plan[k]); }
    });
    const planEv = Array.isArray(plan.evidence) ? plan.evidence.slice(0, MAX_PLAN_EVIDENCE) : [];
    planEv.forEach((e, j) => {
      evidence(j, e, 'plan_evidence'); tongue('plan_evidence', j, e?.fact);
    });
    english('plan_evidence', 0, ...planEv.map((e) => e?.fact));
    const tempoList = Array.isArray(plan.tempo_check) ? plan.tempo_check.slice(0, MAX_TEMPO_CHECKS) : [];
    tempoList.forEach((row, ti) => {
      if (!row || typeof row !== 'object' || Array.isArray(row) || !TEMPO_PHASES.includes(row.phase)) {
        problems.push({ where: 'plan_tempo', index: ti, kind: 'structure', text: `invalid_tempo_phase:${String(row?.phase ?? '')}` });
        return;
      }
      const rowEv = Array.isArray(row.evidence) ? row.evidence.slice(0, MAX_TEMPO_EVIDENCE) : [];
      if (requireStructure && !rowEv.length) {
        problems.push({ where: 'plan_tempo_evidence', index: ti, item: 0, kind: 'ref', text: '(no evidence)' });
      }
      const rowRefs = [];
      rowEv.forEach((e, ej) => {
        const n = problems.length;
        const hadSlotErr = materialized.problems.some((p) => p.where === 'plan_tempo_evidence' && p.index === ti && p.item === ej && !p.soft);
        evidence(ti, e, 'plan_tempo_evidence');
        tongue('plan_tempo_evidence', ti, e?.fact);
        for (let k = n; k < problems.length; k += 1) problems[k].item = ej;
        if (!hadSlotErr && problems.length === n) rowRefs.push(...refsOf(e));
        english('plan_tempo_evidence', ti, e?.fact);
      });
      const rowScope = rowRefs.length ? buildLocalScope(rowRefs) : null;
      const should = str(row.should);
      const actual = str(row.actual);
      if (!should) problems.push({ where: 'plan_tempo', index: ti, kind: 'missing', text: `game_plan.tempo_check[${ti}].should` });
      else {
        prose('plan_tempo', ti, should, { allowForwardVision: true });
        if (isMechanicalQuota(should)) problems.push({ where: 'plan_tempo', index: ti, kind: 'quota', text: should.slice(0, 80) });
        tongue('plan_tempo', ti, should);
        english('plan_tempo', ti, should);
      }
      if (!actual) problems.push({ where: 'plan_tempo', index: ti, kind: 'missing', text: `game_plan.tempo_check[${ti}].actual` });
      else {
        prose('plan_tempo', ti, actual, { localScope: rowScope, scopeMode: 'phase' });
        tongue('plan_tempo', ti, actual);
        english('plan_tempo', ti, actual);
      }
    });
  }
  if (blueprint) {
    const bpTeams = blueprintTeamSets(sources);
    BLUEPRINT_TEXTS.forEach((k, i) => {
      const val = str(blueprint[k]);
      if (!val) {
        problems.push({ where: 'blueprint', index: i, kind: 'missing', text: `draft_blueprint.${k}` });
        return;
      }
      prose('blueprint', i, val);
      if (isMechanicalQuota(val)) problems.push({ where: 'blueprint', index: i, kind: 'quota', text: val.slice(0, 80) });
      tongue('blueprint', i, val);
      english('blueprint', i, val);
    });
    const rawSteps = Array.isArray(blueprint.teamfight_steps) ? blueprint.teamfight_steps.slice(0, MAX_BLUEPRINT_STEPS) : [];
    if (rawSteps.length < MIN_BLUEPRINT_STEPS) {
      problems.push({ where: 'blueprint_step', index: 0, kind: 'missing', text: 'draft_blueprint.teamfight_steps' });
    }
    rawSteps.forEach((step, si) => {
      const s = str(step);
      if (!s) {
        problems.push({ where: 'blueprint_step', index: si, kind: 'missing', text: `draft_blueprint.teamfight_steps[${si}]` });
        return;
      }
      prose('blueprint_step', si, s, { allowForwardVision: true });
      if (isMechanicalQuota(s)) problems.push({ where: 'blueprint_step', index: si, kind: 'quota', text: s.slice(0, 80) });
      for (const ruler of distanceRulerAdvice(s)) {
        problems.push({ where: 'blueprint_step', index: si, kind: 'advice_ruler', text: ruler });
      }
      tongue('blueprint_step', si, s);
      english('blueprint_step', si, s);
    });
    const checkSideRoles = (field, where, teamSet, sideIdx) => {
      const raw = Array.isArray(blueprint[field]) ? blueprint[field].slice(0, MAX_BLUEPRINT_ROLES) : [];
      if (!raw.length) {
        problems.push({ where: 'blueprint', index: BLUEPRINT_TEXTS.length + sideIdx, kind: 'missing', text: `draft_blueprint.${field}` });
        return;
      }
      const seen = new Set();
      raw.forEach((item, i) => {
        const heroKey = resolveBlueprintHero(item?.hero, names?.hero_names, teamSet);
        if (!heroKey || seen.has(heroKey)) {
          problems.push({ where, index: i, kind: 'structure', text: `invalid_or_duplicate_hero:${String(item?.hero ?? '')}` });
        } else {
          seen.add(heroKey);
        }
        const job = str(item?.job);
        if (!job) {
          problems.push({ where, index: i, kind: 'missing', text: `draft_blueprint.${field}[${i}].job` });
          return;
        }
        prose(where, i, job);
        if (isMechanicalQuota(job)) problems.push({ where, index: i, kind: 'quota', text: job.slice(0, 80) });
        tongue(where, i, job);
        english(where, i, job);
      });
    };
    checkSideRoles('my_team_roles', 'blueprint_my_role', bpTeams.myTeam, 0);
    checkSideRoles('enemy_roles', 'blueprint_enemy_role', bpTeams.enemy, 1);
  }
  for (const u of unnamedHeroes(review, sources, names)) style('whole_review', 0, 'unnamed', u);
  const planGap = plan ? planGapOf(plan, [...problems, ...notes], known.refs) : null;
  if (planGap) notes.push({ where: 'game_plan', index: 0, kind: 'plan', text: planGap, soft: true });
  if (requireStructure) {
    if (rawFindings.length > MAX_FINDINGS) {
      problems.push({ where: 'findings', index: MAX_FINDINGS, kind: 'structure', text: `too_many_findings (${rawFindings.length} > ${MAX_FINDINGS})` });
    }
    if (MIN_TEMPO_CHECKS > 0) {
      const submittedTempo = Array.isArray(plan?.tempo_check) ? plan.tempo_check.slice(0, MAX_TEMPO_CHECKS) : [];
      const survivingTempo = tempoCheckOf(submittedTempo, problems, known.refs);
      if (submittedTempo.length < MIN_TEMPO_CHECKS) {
        problems.push({ where: 'game_plan', index: 0, kind: 'structure', text: `too_few_tempo_checks (tempo=${submittedTempo.length} < ${MIN_TEMPO_CHECKS})` });
      } else if (survivingTempo.length < MIN_TEMPO_CHECKS) {
        problems.push({ where: 'game_plan', index: 0, kind: 'structure', text: `tempo_checks_dropped_below_min (tempo=${survivingTempo.length} < ${MIN_TEMPO_CHECKS})` });
      }
    }
  }
  problems.push(...notes);
  // A figure holds only when nothing stands against it — the notes on its wording and language included.
  for (const p of problems) {
    if (p.where === 'finding_headline') headlines.findings.delete(p.index);
    else if (p.where === 'highlight_headline') headlines.highlights.delete(p.index);
  }
  return {
    ok: problems.length === 0,
    hardOk: !problems.some((p) => !p.soft),
    problems,
    refs: known.refs,
    unsupported: { findings: claimBad, evidence: badItems },
    headlines,
    materializedReview: review,
    slotStats: materialized.stats,
  };
}

/** A hero who killed the player this many times or more is one a review of the game speaks of. */
const UNNAMED_MIN_KILLS = 3;
/** Every string the review shows a reader, refs/enums aside. */
function reviewText(review) {
  const out = [];
  const walk = (v, key) => {
    if (typeof v === 'string') { if (key !== 'refs' && key !== 'main_reason' && key !== 'check_domain' && key !== 'hero' && key !== 'phase' && key !== 'items') out.push(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, key); return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(review, null);
  return out.join('\n');
}
/**
 * The heroes who killed the player most (`killed_by` in a tool's answer about the player, 3 kills or more) whose name (hero_names) is nowhere
 * in the review: "熊战士 (ursa)".
 */
export function unnamedHeroes(review, sources, names = {}) {
  const heroNames = names?.hero_names ?? {};
  const kills = new Map();
  const walk = (v, about) => {
    if (Array.isArray(v)) { for (const x of v) walk(x, about); return; }
    if (!v || typeof v !== 'object') return;
    const self = typeof v.hero === 'string' ? v.hero : about;
    for (const [k, x] of Object.entries(v)) {
      if (k === 'killed_by' && x && typeof x === 'object' && !Array.isArray(x)) {
        if (self === names?.player_hero) for (const [h, n] of Object.entries(x)) if (Number.isFinite(n)) kills.set(h, Math.max(kills.get(h) ?? 0, n));
      } else walk(x, self);
    }
  };
  for (const s of [].concat(sources ?? [])) walk(s, null);
  const text = reviewText(review);
  const named = (k) => text.includes(heroNames[k]) || new RegExp(`(?<![A-Za-z0-9_])${k}(?![A-Za-z0-9_])`).test(text);
  return [...kills].filter(([k, n]) => n >= UNNAMED_MIN_KILLS && k !== names?.player_hero && typeof heroNames[k] === 'string' && CJK_ONLY.test(heroNames[k]) && !named(k))
    .sort((a, b) => b[1] - a[1]).map(([k]) => `${heroNames[k]} (${k})`);
}

/**
 * Why a review would drop its game-plan attribution (`main_reason` + `why`), top-level `evidence`,
 * or entire `game_plan`: 'not_submitted', 'no_reason', or 'no_evidence_that_holds' (or null when
 * attribution and any submitted top-level evidence hold).
 */
export function planGapOf(plan, problems, refs) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return 'not_submitted';
  const plist = Array.isArray(problems) ? problems : [];
  const bad = new Set(plist.filter((p) => p?.where === 'plan' && !p.soft).map((p) => p.index));
  const holds = (k) => !bad.has(PLAN_TEXTS.indexOf(k)) && str(plan[k]);
  const hasReason = Boolean(holds('why') && PLAN_REASONS.includes(plan.main_reason));
  if (!hasReason) return 'no_reason';
  const shipped = planOf(plan, problems, refs);
  const hasSubmittedEvidence = plan.evidence != null && (!Array.isArray(plan.evidence) || plan.evidence.length > 0);
  if (hasSubmittedEvidence && !(shipped?.evidence?.length > 0)) return 'no_evidence_that_holds';
  return null;
}

/**
 * Verified structured actions for one finding (`findings[].actions[]`): drops individual actions whose
 * prose failed hard verification, quota checks, or distance-ruler checks, and filters optional `items`
 * to valid Dota item keys.
 * @param {any} actions
 * @param {any} problems
 * @param {number} findingIndex
 * @param {Set<string> | null} [allowedItems]
 */
export function actionsOf(actions, problems, findingIndex, allowedItems = null) {
  const list = Array.isArray(actions) ? actions.slice(0, MAX_FINDING_ACTIONS) : [];
  const hard = (Array.isArray(problems) ? problems : []).filter((p) => p && !p.soft && p.where === 'finding_action' && p.index === findingIndex);
  const badAction = new Set(hard.map((p) => p.item).filter((x) => Number.isInteger(x)));
  const out = [];
  list.forEach((a, ai) => {
    if (badAction.has(ai) || !a || typeof a !== 'object' || Array.isArray(a)) return;
    const when = str(a.when);
    const doText = str(a.do);
    const why = str(a.why);
    if (!when || !doText || !why) return;
    if (isMechanicalQuota(when) || isMechanicalQuota(doText) || isMechanicalQuota(why)) return;
    if (distanceRulerAdvice(when).length > 0 || distanceRulerAdvice(doText).length > 0) return;
    const items = Array.isArray(a.items)
      ? [...new Set(
        a.items
          .map((k) => (typeof k === 'string' ? k.trim().toLowerCase().replace(/^item_/, '') : ''))
          .filter((k) => k && (allowedItems ? allowedItems.has(k) : Boolean(ITEM_NAME_TABLE?.[k] || KB_ITEMS?.[k]))),
      )].slice(0, MAX_ACTION_ITEMS)
      : [];
    out.push({ when, do: doText, why, ...(items.length ? { items } : {}) });
  });
  return out;
}

/**
 * Verified chronological tempo-check rows (`game_plan.tempo_check[]`): each row pairs optimal phase
 * intent (`should`) against verified replay reality (`actual`) and at least one verified evidence item.
 */
export function tempoCheckOf(tempoCheck, problems, refs) {
  const list = Array.isArray(tempoCheck) ? tempoCheck.slice(0, MAX_TEMPO_CHECKS) : [];
  const hard = (Array.isArray(problems) ? problems : []).filter((p) => p && !p.soft);
  const badRow = new Set(hard.filter((p) => p.where === 'plan_tempo').map((p) => p.index));
  const badEv = (ti, ej) => hard.some((p) => p.where === 'plan_tempo_evidence' && p.index === ti && p.item === ej);
  const fmt = (t) => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(Math.trunc(t)) / 60)}:${String(Math.abs(Math.trunc(t)) % 60).padStart(2, '0')}`;
  const seenPhase = new Set();
  const out = [];
  list.forEach((row, ti) => {
    if (badRow.has(ti) || !row || typeof row !== 'object' || Array.isArray(row)) return;
    if (!TEMPO_PHASES.includes(row.phase) || seenPhase.has(row.phase)) return;
    const should = str(row.should);
    const actual = str(row.actual);
    if (!should || !actual || isMechanicalQuota(should)) return;
    const evidence = (Array.isArray(row.evidence) ? row.evidence.slice(0, MAX_TEMPO_EVIDENCE) : [])
      .map((e, ej) => (badEv(ti, ej) || !str(e?.fact) || !Array.isArray(e?.refs) ? null : {
        fact: e.fact.trim(),
        refs: e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS),
        ...(Array.isArray(e?.rendered_slots) && e.rendered_slots.length ? { rendered_slots: e.rendered_slots } : {}),
      }))
      .filter((e) => e?.refs.length)
      .map((e) => {
        const at = refs?.get?.(e.refs[0])?.at;
        return {
          refs: e.refs,
          ...(at == null ? {} : { clock: fmt(at) }),
          fact: e.fact,
          ...(e.rendered_slots ? { rendered_slots: e.rendered_slots } : {}),
        };
      });
    if (!evidence.length) return;
    seenPhase.add(row.phase);
    out.push({
      phase: row.phase,
      should,
      actual,
      evidence,
    });
  });
  return out;
}

/**
 * Concise whole-game attribution as it ships: `main_reason` + `why`, chronological `tempo_check`,
 * plus any optional `evidence` items that hold.
 */
export function planOf(plan, problems, refs) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return null;
  const plist = Array.isArray(problems) ? problems : [];
  const bad = (where) => new Set(plist.filter((p) => p?.where === where && !p.soft).map((p) => p.index));
  const badText = bad('plan'); const badItems = bad('plan_evidence');
  const text = (k) => (badText.has(PLAN_TEXTS.indexOf(k)) ? null : str(plan[k]));
  const why = text('why');
  const fmt = (t) => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(Math.trunc(t)) / 60)}:${String(Math.abs(Math.trunc(t)) % 60).padStart(2, '0')}`;
  const hasSubmittedEvidence = plan.evidence != null && (!Array.isArray(plan.evidence) || plan.evidence.length > 0);
  const rawEvidence = Array.isArray(plan.evidence) ? plan.evidence : [];
  const evidence = rawEvidence.slice(0, MAX_PLAN_EVIDENCE)
    .map((e, j) => (badItems.has(j) || !str(e?.fact) || !Array.isArray(e?.refs) ? null : {
      fact: e.fact,
      refs: e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS),
      ...(Array.isArray(e?.rendered_slots) && e.rendered_slots.length ? { rendered_slots: e.rendered_slots } : {}),
    })).filter((e) => e?.refs.length)
    .map((e) => {
      const at = refs?.get?.(e.refs[0])?.at;
      return {
        refs: e.refs,
        ...(at == null ? {} : { clock: fmt(at) }),
        fact: e.fact,
        ...(e.rendered_slots ? { rendered_slots: e.rendered_slots } : {}),
      };
    });
  const tempo_check = tempoCheckOf(plan.tempo_check, problems, refs);
  const hasReason = Boolean(why && PLAN_REASONS.includes(plan.main_reason));
  // Preserve verified chronological tempo_check rows even if attribution prose (`why`) or optional
  // top-level `evidence` had a residual failure; drop ONLY the unverified attribution/evidence.
  if (!tempo_check.length) {
    if (!hasReason) return null;
    if (hasSubmittedEvidence && !evidence.length) return null;
  }
  return {
    ...(hasReason ? { main_reason: plan.main_reason, why } : {}),
    tempo_check,
    evidence,
  };
}

/**
 * Verified chronological causal story beats as they ship: each beat ships only when its prose holds
 * AND at least one cited evidence item holds.
 * @param {any} story
 * @param {any} problems
 * @param {any} refs
 */
export function storyOf(story, problems, refs) {
  const list = (Array.isArray(story) ? story : []).slice(0, MAX_STORY_BEATS);
  const hard = (Array.isArray(problems) ? problems : []).filter((p) => p && !p.soft);
  const badBeat = new Set(hard.filter((p) => p.where === 'story').map((p) => p.index));
  const badItem = (i, j) => hard.some((p) => p.where === 'story_evidence' && p.index === i && p.item === j);
  const fmt = (t) => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(Math.trunc(t)) / 60)}:${String(Math.abs(Math.trunc(t)) % 60).padStart(2, '0')}`;
  const out = [];
  list.forEach((beat, i) => {
    if (out.length >= MAX_STORY_BEATS) return;
    if (!beat || typeof beat !== 'object' || Array.isArray(beat) || badBeat.has(i)) return;
    const title = str(beat.title);
    const detail = str(beat.detail);
    if (!title || !detail) return;
    const evidence = (Array.isArray(beat.evidence) ? beat.evidence.slice(0, MAX_STORY_EVIDENCE) : [])
      .map((e, j) => (badItem(i, j) || !str(e?.fact) || !Array.isArray(e?.refs) ? null : {
        fact: e.fact.trim(),
        refs: e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS),
        ...(Array.isArray(e?.rendered_slots) && e.rendered_slots.length ? { rendered_slots: e.rendered_slots } : {}),
      }))
      .filter((e) => e?.refs.length)
      .map((e) => {
        const at = refs?.get?.(e.refs[0])?.at;
        return {
          refs: e.refs,
          ...(at == null ? {} : { clock: fmt(at) }),
          fact: e.fact,
          ...(e.rendered_slots ? { rendered_slots: e.rendered_slots } : {}),
        };
      });
    if (!evidence.length) return;
    const explicitClock = str(beat.clock);
    const resolvedClock = explicitClock || evidence.find((e) => e.clock)?.clock || null;
    out.push({ ...(resolvedClock ? { clock: resolvedClock } : {}), title, detail, evidence });
  });
  return out;
}

/**
 * Verified highlights as they ship: a highlight ships only when its prose holds AND at least one cited
 * evidence item holds. A highlight ships its big figure only when `heldHeadlines` — the check's
 * `headlines.highlights` — names it and evidence of its own ships with it.
 * @param {any} highlights
 * @param {any} problems
 * @param {any} refs
 * @param {Set<number> | null} [heldHeadlines]
 */
export function highlightsOf(highlights, problems, refs, heldHeadlines = null) {
  const list = Array.isArray(highlights) ? highlights : [];
  const hard = (Array.isArray(problems) ? problems : []).filter((p) => p && !p.soft);
  const badHighlight = new Set(hard.filter((p) => p.where === 'highlight').map((p) => p.index));
  const badItem = (i, j) => hard.some((p) => p.where === 'highlight_evidence' && p.index === i && p.item === j);
  const fmt = (t) => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(Math.trunc(t)) / 60)}:${String(Math.abs(Math.trunc(t)) % 60).padStart(2, '0')}`;
  const out = [];
  list.forEach((h, i) => {
    if (out.length >= MAX_HIGHLIGHTS) return;
    if (!h || typeof h !== 'object' || Array.isArray(h) || badHighlight.has(i)) return;
    const title = str(h.title); const detail = str(h.detail);
    if (!title || !detail) return;
    const evidence = (Array.isArray(h.evidence) ? h.evidence.slice(0, MAX_HIGHLIGHT_EVIDENCE) : [])
      .map((e, j) => (badItem(i, j) || !str(e?.fact) || !Array.isArray(e?.refs) ? null : {
        fact: e.fact.trim(),
        refs: e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS),
        ...(Array.isArray(e?.rendered_slots) && e.rendered_slots.length ? { rendered_slots: e.rendered_slots } : {}),
      }))
      .filter((e) => e?.refs.length)
      .map((e) => {
        const at = refs?.get?.(e.refs[0])?.at;
        return {
          refs: e.refs,
          ...(at == null ? {} : { clock: fmt(at) }),
          fact: e.fact,
          ...(e.rendered_slots ? { rendered_slots: e.rendered_slots } : {}),
        };
      });
    if (!evidence.length) return;
    const figure = heldHeadlines?.has?.(i) ? figureOf(h.headline) : null;
    out.push({ title, detail, ...(figure ? { headline: figure } : {}), evidence });
  });
  return out;
}

/**
 * Verified post-draft 5v5 matchup blueprint as it ships, or null if omitted or failed any hard verification.
 * Individual invalid role rows are dropped cleanly while preserving verified entries; returns null if any
 * core prose field failed, either team's role list becomes empty, or fewer than 2 valid `teamfight_steps` survive.
 * @param {any} blueprint
 * @param {any} problems
 * @param {{ heroNames?: Record<string, string> | null, teams?: { myTeam?: Set<string> | null, enemy?: Set<string> | null } | null }} [options]
 */
export function blueprintOf(blueprint, problems, { heroNames: heroNamesMap = null, teams = null } = {}) {
  if (!blueprint || typeof blueprint !== 'object' || Array.isArray(blueprint)) return null;
  const hard = (Array.isArray(problems) ? problems : []).filter((p) => p && !p.soft);
  if (hard.some((p) => p.where === 'blueprint')) return null;
  const texts = {};
  for (const k of BLUEPRINT_TEXTS) {
    const val = str(blueprint[k]);
    if (!val || isMechanicalQuota(val)) return null;
    texts[k] = val;
  }
  const cleanSide = (field, where, teamSet) => {
    const badIdx = new Set(hard.filter((p) => p.where === where).map((p) => p.index));
    const list = Array.isArray(blueprint[field]) ? blueprint[field].slice(0, MAX_BLUEPRINT_ROLES) : [];
    const seen = new Set();
    const out = [];
    list.forEach((item, i) => {
      if (badIdx.has(i) || !item || typeof item !== 'object') return;
      const hero = resolveBlueprintHero(item.hero, heroNamesMap, teamSet);
      const job = str(item.job);
      if (!hero || seen.has(hero) || !job || isMechanicalQuota(job)) return;
      seen.add(hero);
      out.push({ hero, job });
    });
    return out;
  };
  const my_team_roles = cleanSide('my_team_roles', 'blueprint_my_role', teams?.myTeam ?? null);
  const enemy_roles = cleanSide('enemy_roles', 'blueprint_enemy_role', teams?.enemy ?? null);
  if (!my_team_roles.length || !enemy_roles.length) return null;
  const badStep = new Set(hard.filter((p) => p.where === 'blueprint_step').map((p) => p.index));
  const teamfight_steps = Array.isArray(blueprint.teamfight_steps)
    ? blueprint.teamfight_steps
      .slice(0, MAX_BLUEPRINT_STEPS)
      .map((s, si) => (badStep.has(si) ? null : str(s)))
      .filter((s) => Boolean(s) && !isMechanicalQuota(s) && distanceRulerAdvice(s).length === 0)
    : [];
  if (teamfight_steps.length < MIN_BLUEPRINT_STEPS) return null;
  return {
    our_strengths: texts.our_strengths,
    our_weaknesses: texts.our_weaknesses,
    win_condition: texts.win_condition,
    my_team_roles,
    enemy_roles,
    teamfight_steps,
  };
}

/**
 * Check free text (a chat answer) the same way a review's prose is checked:
 * clock times, numbers of 100 or more, decimals, and small counts. `accepted`
 * is text that was already checked; a count it states ("7 times") may be repeated.
 * @returns {{ ok: boolean, problems: { kind: string, text: string }[] }}
 */
export function verifyText(text, sources, accepted = [], options = {}) {
  const r = verifyReview({ verdict: text, findings: [] }, sources, accepted, options);
  const problems = r.problems.filter((p) => !p.soft);
  return { ok: problems.length === 0, problems: problems.map(({ kind, text: t }) => ({ kind, text: t })) };
}
