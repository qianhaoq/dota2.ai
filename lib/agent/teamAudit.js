/**
 * Party Match Recap (`#558` — 开黑复盘局):
 * Deterministically compiles a compact 3-phase factual dossier (`laning` / `midgame` / `late_fights`)
 * for all 5 heroes of one side of a parsed replay, runs a single structured-JSON LLM recap
 * (with at most 1 repair round), and enforces every fact, ref, no-vision, and lighthearted-tone invariant.
 *
 * Invariants upheld:
 * - #405: The model judges; tools give facts and references. ZERO hardcoded blame scores or culprit rules.
 * - Unknown is not false: missing trace arrays, unknown winner, or short games (< 10:00) stay `null` + `gaps`.
 * - No fog of war / vision claims: every sentence is checked by `sightClaims` + `verifyText` / `verifyReview`.
 * - Lighthearted, zero-sting tone: `blockedToneTerms` blocks morbid/funeral, courtroom/criminal, and personal-insult phrasing.
 * - Always reads traces through `linkHeroNames`.
 * - Never exposes internal win-probability percentages.
 */
import { lazyDataJson, loadDataJson } from '../data/jsonLoader.js';
import { deepseekLanguageLock, normalizeUiLang } from '../aiLanguage.js';
import { HEROES_BY_KEY } from '../../packages/review-engine/src/staticHeroes.js';
import {
  consumedUpgradeTime,
  isNonCombatAbility,
  itemTimeline,
  linkHeroNames,
  matchOverview,
  realDeaths,
  runTraceTool,
  traceClock,
} from '../../packages/review-engine/src/trace/index.js';
import { laneReport } from './knowledgeTools.js';
import { draftReport } from './draftReport.js';
import { farmReport } from './farmReport.js';
import { fightReport, gameState } from './fightReport.js';
import { fightOverview } from './fightOverview.js';
import { deathOverview } from './deathOverview.js';
import { decisionPoints } from './decisionPoints.js';
import { wardReport } from './wardReport.js';
import { macroReport } from './macroReport.js';
import { siegeReport } from './siegeReport.js';
import { roshanReport } from './roshanReport.js';
import { keyMoments } from './keyMoments.js';
import { inferTeamRolesFromReplay } from './roleFromReplay.js';
import { patchForGame } from './patchData.js';
import { ultimateOf, ultimatesOf } from './ultimates.js';
import { placeNames } from './places.js';
import { heroNames } from './review/toolkit.js';
import { normalizeZhHeroMisnames } from './review/zhHeroNames.js';
import { parseTranslationJson } from './review/translate.js';
import {
  collectFacts,
  sightClaims,
  stripHandles,
  str,
  verifyReview,
  verifyText,
} from './review/verify.js';
import { MAX_REFS } from './review/schema.js';
import { runAgent } from './loop.js';
import { createUsageAccumulator, mergeUsages } from './usage.js';
import { INTERACTIVE_LLM_PROFILE } from './verifiedRunner.js';
import { dispatchMechanicsQuery } from './wikiLookup.js';
import {
  DEGRADED_BLIND_SPOTS,
  DEGRADED_SOURCE_MODE,
  canUseDegradedOpenDota,
  createDegradedToolkit,
  degradedHeroes,
  resolveDegradedRef,
} from './matchJsonAdapter.js';
import { wikiHeroAbilityMechanics } from '../data/wiki/query.js';

const ITEM_NAMES = lazyDataJson('reference/data/names.json', { pick: 'items' });
let _abilityNames = null;
const abilityNamesMap = () => (_abilityNames ??= (() => {
  const ab = loadDataJson('reference/data/abilities.json');
  return new Map([
    ...Object.values(ab.heroes ?? {}).flat().filter((a) => a?.id).map((a) => [a.id, { en: a.en, zh: a.zh, ru: a.en, es: a.en }]),
    ...Object.entries(ab.granted ?? {}).map(([k, a]) => [k, { en: a.en, zh: a.zh, ru: a.en, es: a.en }]),
  ]);
})());

function abilityNamesIn(value, lang = 'en') {
  const seen = new Set();
  const note = (s) => {
    if (typeof s !== 'string' || !s) return;
    if (abilityNamesMap().has(s)) { seen.add(s); return; }
    if (s.includes(':')) {
      for (const part of s.split(':')) if (abilityNamesMap().has(part)) seen.add(part);
    }
  };
  const walk = (v) => {
    if (typeof v === 'string') { note(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x);
  };
  walk(value);
  const L = lang === 'zh' ? 'zh' : lang === 'ru' ? 'ru' : lang === 'es' ? 'es' : 'en';
  return Object.fromEntries(
    [...seen].sort().map((k) => [k, abilityNamesMap().get(k)?.[L] ?? abilityNamesMap().get(k)?.en]).filter(([, n]) => Boolean(n)),
  );
}

export const TEAM_AUDIT_SCHEMA = 'dota2.ai/team-audit@1';
export const TEAM_AUDIT_PROMPT_VERSION = 5;
export const TEAM_AUDIT_PHASES = Object.freeze(['laning', 'midgame', 'late_fights']);
export const TEAM_AUDIT_TONES = Object.freeze(['spicy', 'objective']);
export const TEAM_AUDIT_SIDES = Object.freeze(['radiant', 'dire', 'loser']);

const SUBMIT_TEAM_AUDIT_TOOL = Object.freeze({
  name: 'submit_team_audit',
  description: 'Submit the verified 3-phase Party Match Recap JSON once you have finished reviewing the dossier and any optional drill-down lookups.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['headline', 'phase_verdicts', 'reversal_arcs', 'blind_spots'],
    properties: {
      headline: { type: 'string' },
      phase_verdicts: {
        type: 'array',
        minItems: 1,
        maxItems: 3,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['phase', 'phase_summary', 'team_shared', 'culprits', 'redeemed'],
          properties: {
            phase: { type: 'string', enum: ['laning', 'midgame', 'late_fights'] },
            phase_summary: { type: 'string' },
            team_shared: { type: 'boolean' },
            culprits: {
              type: 'array',
              minItems: 0,
              maxItems: 2,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['hero', 'tag', 'roast', 'evidence'],
                properties: {
                  hero: { type: 'string' },
                  tag: { type: 'string' },
                  roast: { type: 'string' },
                  evidence: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 3,
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      required: ['refs', 'fact'],
                      properties: {
                        refs: { type: 'array', minItems: 1, maxItems: MAX_REFS, items: { type: 'string' } },
                        fact: { type: 'string' },
                      },
                    },
                  },
                },
              },
            },
            redeemed: {
              type: 'array',
              minItems: 0,
              maxItems: 2,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['hero', 'note'],
                properties: {
                  hero: { type: 'string' },
                  note: { type: 'string' },
                  could_improve: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['refs', 'fact'],
                    properties: {
                      refs: { type: 'array', minItems: 1, maxItems: MAX_REFS, items: { type: 'string' } },
                      fact: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      reversal_arcs: {
        type: 'array',
        minItems: 0,
        maxItems: 3,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['hero', 'from_phase', 'to_phase', 'arc_label', 'summary'],
          properties: {
            hero: { type: 'string' },
            from_phase: { type: 'string', enum: ['laning', 'midgame', 'late_fights'] },
            to_phase: { type: 'string', enum: ['laning', 'midgame', 'late_fights'] },
            arc_label: { type: 'string' },
            summary: { type: 'string' },
          },
        },
      },
      blind_spots: {
        type: 'array',
        minItems: 0,
        maxItems: 5,
        items: { type: 'string' },
      },
    },
  },
});

const TEAM_AUDIT_MECHANICS_TOOL = Object.freeze({
  name: 'mechanics_lookup',
  description: 'Check Dota 2 KB or Wiki mechanics (BKB pierce, Break, Dispel, Root/Stun castability, ability/item rules) before commenting on spell holds or item counters.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['mode'],
    properties: {
      source: { type: 'string', enum: ['kb', 'wiki'] },
      mode: { type: 'string', enum: ['rule', 'hero', 'item', 'interact', 'counters', 'macro', 'search', 'mechanic'] },
      hero: { type: 'string' },
      ability: { type: 'string' },
      item: { type: 'string' },
      query: { type: 'string' },
    },
  },
});

export const TEAM_AUDIT_TOOL_SPECS = Object.freeze([
  Object.freeze({
    name: 'inspect_fight',
    description: 'Open one teamfight timeline (`timeline:<from>-<to>`) by its fight index from the dossier for exact second-by-second casts, deaths, BKB/save windows, and opener details.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['fight_index'],
      properties: {
        fight_index: { type: 'integer', minimum: 1 },
      },
    },
  }),
  Object.freeze({
    name: 'inspect_death',
    description: 'Open one hero death context (`death:<hero>:<n>`) for exact controls, spell_blocked_s, ready_not_cast abilities/items, and ally distances.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['hero', 'index'],
      properties: {
        hero: { type: 'string' },
        index: { type: 'integer', minimum: 1 },
      },
    },
  }),
  Object.freeze({
    name: 'inspect_state',
    description: 'Open a 1 Hz snapshot of all 10 hero positions, HP/mana, levels, and alive status at second `t` (`state:<hero>:<t>`). Does NOT show vision/fog.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['t'],
      properties: {
        t: { type: 'integer', minimum: 0 },
        hero: { type: 'string' },
      },
    },
  }),
  TEAM_AUDIT_MECHANICS_TOOL,
  SUBMIT_TEAM_AUDIT_TOOL,
]);

export const TEAM_AUDIT_DEGRADED_TOOL_SPECS = Object.freeze([
  Object.freeze({
    name: 'inspect_od_ref',
    description: 'Open one OpenDota parsed match record (`od:fight:<n>`, `od:building:<n>`, `od:phase:<hero>:<n>`, `od:lane:<hero>`, `od:items:<hero>`) in full.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['ref'],
      properties: {
        ref: { type: 'string' },
      },
    },
  }),
  TEAM_AUDIT_MECHANICS_TOOL,
  SUBMIT_TEAM_AUDIT_TOOL,
]);

const LANING_END_SEC = 600;
const MIDGAME_END_SEC = 1500;
const BIG_ITEM_MIN_GOLD = 1800;
const ALWAYS_NOTABLE_ITEMS = new Set([
  'blink',
  'black_king_bar',
  'force_staff',
  'glimmer_cape',
  'aghanims_shard',
  'ultimate_scepter',
  'manta',
  'orchid',
  'pipe',
  'crimson_guard',
  'guardian_greaves',
  'aeon_disk',
  'lotus_orb',
  'sheepstick',
  'refresher',
  'satanic',
]);

const MAX_DOSSIER_BYTES = 14_000;
const MAX_CULPRITS_PER_PHASE = 2;
const MAX_REDEEMED_PER_PHASE = 2;
const MAX_EVIDENCE_PER_CULPRIT = 3;
const MAX_REVERSAL_ARCS = 3;
const MAX_BLIND_SPOTS = 5;

const DEFAULT_BLIND_SPOTS = {
  en: [
    'The replay does not record fog of war or who could see whom.',
    'Team voice chat, pings, and shot-calling are not in the replay data.',
  ],
  zh: [
    '录像不包含战争迷雾与视野信息，无法判断谁能看到谁。',
    '队内语音、沟通与信号指挥不在录像数据中。',
  ],
  ru: [
    'Реплей не содержит туман войны и данные о том, кто кого видел.',
    'Голосовой чат, пинги и коллы команды отсутствуют в данных реплея.',
  ],
  es: [
    'La repetición no registra la niebla de guerra ni quién veía a quién.',
    'El chat de voz, los pings y las llamadas del equipo no están en los datos de la repetición.',
  ],
};

const NOT_REACHED_SUMMARY = {
  en: 'This match ended before this phase was reached.',
  zh: '本局在进入该阶段前便已结束。',
  ru: 'Матч завершился до наступления этого этапа.',
  es: 'La partida terminó antes de llegar a esta fase.',
};

const FALLBACK_HEADLINE = {
  en: {
    radiant: 'Radiant three-phase party recap',
    dire: 'Dire three-phase party recap',
  },
  zh: {
    radiant: '天辉三阶段开黑复盘',
    dire: '夜魇三阶段开黑复盘',
  },
  ru: {
    radiant: 'Командный разбор Сил Света по трём этапам',
    dire: 'Командный разбор Сил Тьмы по трём этапам',
  },
  es: {
    radiant: 'Resumen grupal en tres fases de Radiant',
    dire: 'Resumen grupal en tres fases de Dire',
  },
};

const FALLBACK_TAG = {
  en: 'Key moment',
  zh: '本段焦点',
  ru: 'Фокус этапа',
  es: 'Momento clave',
};

/**
 * Deterministic tone guardrail for Party Match Recap prose:
 * blocks morbid/funeral imagery, courtroom/criminal framing, and personal insults
 * while carefully avoiding official Dota 2 hero/ability/item names (e.g. 不朽尸王, 最后遗言,
 * 黄泉颤抖, 冥界亚龙, 死亡先知, Shallow Grave, Grave Chill, execute).
 */
const BLOCKED_TONE_ZH_RE = /(?:陪葬|殉葬|送葬|下葬|安葬|葬礼|棺材|棺木|黄泉路|阴间|收尸|尸体|躺尸|鞭尸|活埋|骨灰|送终|火葬|坟墓|进坟|掘坟|上坟|灵堂|自杀|自尽|暴毙|猝死|送命|送死|处刑|处决|死刑|枪毙|拷打|凌迟|问斩|斩首|血债|审案|公审|定罪|罪人|罪魁|战犯|抓战犯|毒瘤|傻瓜|蠢货|智障|脑残|垃圾|废物|菜鸡|菜逼|坑货|坑逼|混子)/g;
const BLOCKED_TONE_EN_RE = /\b(?:funerals?|coffins?|caskets?|corpses?|suicid(?:e|al)|buried alive|cremat(?:e|ed|ion)|graveyard|digging a grave|death sentence|firing squad|public execution|courtroom|guilty|culprits?|criminals?|convict(?:ed)?|scapegoats?|idiots?|morons?|stupid|worthless|trash|garbage|cancer)\b/gi;
const BLOCKED_TONE_RU_RE = /(?<![А-Яа-яЁё])(?:похорон[а-яё]*|гроб(?:ом|у|ы|а)?|труп[а-яё]*|самоубий[а-яё]*|виновник[а-яё]*|преступник[а-яё]*|казн[а-яё]*|идиот[а-яё]*|мусор[а-яё]*)(?![А-Яа-яЁё])/gi;
const BLOCKED_TONE_ES_RE = /\b(?:funerales?|ata[uú]d(?:es)?|cad[aá]ver(?:es)?|suicid(?:io|arse|a)|enterrad[oa]s?\s+viv[oa]s?|cementerios?|pena\s+de\s+muerte|fusilamiento|culpables?|criminales?|chivos?\s+expiatorios?|idiotas?|imb[eé]ciles?|est[uú]pid[oa]s?|basura|escoria|in[uú]til(?:es)?)\b/gi;

/**
 * Return unique sensitive/morbid/harsh tone terms found in `text`.
 * @param {unknown} text
 * @returns {string[]}
 */
export function blockedToneTerms(text) {
  if (typeof text !== 'string' || !text) return [];
  const hits = new Set();
  for (const re of [BLOCKED_TONE_ZH_RE, BLOCKED_TONE_EN_RE, BLOCKED_TONE_RU_RE, BLOCKED_TONE_ES_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      hits.add(m[0]);
    }
  }
  return [...hits];
}

function safeRun(fn) {
  try {
    const out = fn();
    return out && typeof out === 'object' ? out : null;
  } catch {
    return null;
  }
}

/**
 * Parse and validate GET `/api/agent/:matchId/team-audit` query params.
 * @param {any} raw
 */
export function parseTeamAuditQuery(raw = {}) {
  const q = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawSide = q.side == null || q.side === '' ? 'loser' : typeof q.side === 'string' ? q.side.trim().toLowerCase() : null;
  if (!rawSide || !TEAM_AUDIT_SIDES.includes(rawSide)) return { error: 'invalid_side' };
  const rawTone = q.tone == null || q.tone === '' ? 'spicy' : typeof q.tone === 'string' ? q.tone.trim().toLowerCase() : null;
  if (!rawTone || !TEAM_AUDIT_TONES.includes(rawTone)) return { error: 'invalid_tone' };
  const model = typeof q.model === 'string' && q.model.trim() ? q.model.trim() : null;
  return {
    side: /** @type {'radiant' | 'dire' | 'loser'} */ (rawSide),
    lang: normalizeUiLang(q.lang),
    tone: /** @type {'spicy' | 'objective'} */ (rawTone),
    model,
  };
}

/**
 * Parse and validate POST `/api/agent/:matchId/team-audit` request body.
 * @param {any} raw
 */
export function parseTeamAuditBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'invalid_input' };
  const base = parseTeamAuditQuery(raw);
  if (base.error) return base;
  const refresh = raw.refresh === true || raw.force === true;
  return { ...base, refresh };
}

/**
 * Resolve which side (`radiant` or `dire`) is being audited from the trace and optional match record.
 * Never guesses the winner when `requestedSide === 'loser'` and neither fallen ancient nor match metadata
 * establishes who won.
 *
 * @param {any} rawTrace
 * @param {'radiant' | 'dire' | 'loser'} [requestedSide]
 * @param {any} [match]
 * @returns {{ side: 'radiant' | 'dire', teamId: 2 | 3, winner: 'radiant' | 'dire' | null, won: boolean | null } | { error: 'invalid_trace' | 'invalid_side' | 'winner_unknown', side: null, teamId: null, winner: null, won: null }}
 */
export function resolveAuditSide(rawTrace, requestedSide = 'loser', match = null) {
  const req = requestedSide == null || requestedSide === '' ? 'loser' : String(requestedSide).trim().toLowerCase();
  if (!TEAM_AUDIT_SIDES.includes(req)) {
    return { error: 'invalid_side', side: null, teamId: null, winner: null, won: null };
  }
  const hasTrace = Boolean(rawTrace && typeof rawTrace === 'object' && Array.isArray(rawTrace.heroes) && rawTrace.heroes.length > 0);
  if (!hasTrace) {
    if (!canUseDegradedOpenDota(match)) {
      return { error: 'invalid_trace', side: null, teamId: null, winner: null, won: null };
    }
    const winner = typeof match?.radiant_win === 'boolean' ? (match.radiant_win ? 'radiant' : 'dire') : null;
    if (req === 'loser') {
      if (!winner) return { error: 'winner_unknown', side: null, teamId: null, winner: null, won: null };
      const side = winner === 'radiant' ? 'dire' : 'radiant';
      return { side, teamId: side === 'radiant' ? 2 : 3, winner, won: false };
    }
    const side = /** @type {'radiant' | 'dire'} */ (req);
    return { side, teamId: side === 'radiant' ? 2 : 3, winner, won: winner ? winner === side : null };
  }

  const trace = linkHeroNames(rawTrace);
  let winner = null;

  // 1. Primary truth: fallen Ancient in trace.buildings.
  if (Array.isArray(trace.buildings) && Array.isArray(trace.names)) {
    const fort = trace.buildings.find((b) => Array.isArray(b) && /_fort$/.test(trace.names[b[1]] ?? ''));
    if (fort) {
      const name = trace.names[fort[1]] ?? '';
      if (/goodguys/.test(name)) winner = 'dire';
      else if (/badguys/.test(name)) winner = 'radiant';
    }
  }

  // 2. Secondary: matchOverview result from a radiant hero's perspective.
  if (!winner && Array.isArray(trace.buildings) && Array.isArray(trace.deaths)) {
    const radHero = trace.heroes.find((h) => h.team === 2);
    if (radHero) {
      const ov = safeRun(() => matchOverview(trace, {}, { perspective: radHero.key, match }));
      if (ov?.result === 'my_team_won') winner = 'radiant';
      else if (ov?.result === 'my_team_lost') winner = 'dire';
    }
  }

  // 3. Tertiary: explicit boolean `match.radiant_win`.
  if (!winner && typeof match?.radiant_win === 'boolean') {
    winner = match.radiant_win ? 'radiant' : 'dire';
  }

  if (req === 'loser') {
    if (!winner) return { error: 'winner_unknown', side: null, teamId: null, winner: null, won: null };
    const side = winner === 'radiant' ? 'dire' : 'radiant';
    return { side, teamId: side === 'radiant' ? 2 : 3, winner, won: false };
  }

  const side = /** @type {'radiant' | 'dire'} */ (req);
  const teamId = side === 'radiant' ? 2 : 3;
  return { side, teamId, winner, won: winner ? winner === side : null };
}

function durationFromTrace(trace, ov, match) {
  if (Number.isFinite(ov?.duration?.t) && ov.duration.t >= 0) return Math.round(ov.duration.t);
  if (Array.isArray(trace.buildings) && Array.isArray(trace.names)) {
    const fort = trace.buildings.find((b) => Array.isArray(b) && /_fort$/.test(trace.names[b[1]] ?? ''));
    if (fort && Number.isFinite(fort[0]) && fort[0] >= 0) return Math.round(fort[0]);
  }
  if (typeof match?.duration === 'number' && Number.isFinite(match.duration) && match.duration >= 0) {
    return Math.round(match.duration);
  }
  if (Number.isFinite(trace.t0) && Number.isFinite(trace.n) && trace.n > 0) {
    const end = trace.t0 + trace.n - 1;
    if (end >= 0) return Math.round(end);
  }
  return null;
}

/**
 * Determine which hero on the audited side should be passed to `evidence.js` (`fetchEvidence`)
 * when opening a given `ref`.
 */
function ownerHeroForRef(ref, sideHeroSet, anchorHero) {
  if (typeof ref !== 'string') return anchorHero;
  const parts = ref.split(':');
  if (parts[0] === 'od' && parts.length >= 3 && sideHeroSet.has(parts[2])) return parts[2];
  if (parts.length >= 2 && sideHeroSet.has(parts[1])) return parts[1];
  return anchorHero;
}

function clockToSec(c) {
  if (typeof c === 'number' && Number.isFinite(c)) return c;
  if (typeof c !== 'string') return null;
  const m = /^(-)?(\d{1,3}):([0-5]\d)/.exec(c.trim());
  return m ? (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null;
}

/**
 * Whether ability readiness (`ready_not_cast`) can be honestly established for `heroIdx` in this trace.
 * Unknown is not false: blank/missing `trace.abilities[heroIdx]`, missing `trace.casts`, missing `levels`/`cd`
 * arrays, or an auto-triggered cooldown gap on `death_context` all leave unused-spell totals unknown (`null` + gap).
 */
function hasObservableAbilityReadiness(trace, heroIdx, dov) {
  if (!Array.isArray(trace.casts)) return false;
  if (!Array.isArray(trace.abilities)) return false;
  if (heroIdx < 0) return false;
  const abMap = trace.abilities[heroIdx];
  if (!abMap || typeof abMap !== 'object' || Array.isArray(abMap)) return false;
  const entries = Object.entries(abMap).filter(([k]) => !isNonCombatAbility(k));
  if (entries.length === 0) return false;
  const learned = entries.filter(([, e]) => Array.isArray(e?.levels) && e.levels.some(([, lv]) => lv > 0));
  if (learned.length === 0) return false;
  if (learned.some(([, e]) => !Array.isArray(e?.cd))) return false;
  if (Array.isArray(dov?.gaps) && dov.gaps.some((g) => g?.topic === 'ability_casts')) return false;
  return true;
}

/** Compact a single death row from deathOverview for dossier inclusion. */
function compactDeathEntry(d, includeReady = false) {
  if (!d || typeof d !== 'object') return null;
  const ready = includeReady && Array.isArray(d.me?.ready_not_cast)
    ? d.me.ready_not_cast.filter((a) => typeof a === 'string' && !isNonCombatAbility(a)).slice(0, 3)
    : [];
  const spellBlocked = ready.length > 0 && typeof d.controls?.spell_blocked_seconds_in_window === 'number'
    ? d.controls.spell_blocked_seconds_in_window
    : null;
  const spellBlockedToDeath = ready.length > 0 && typeof d.controls?.continuous_spell_block_to_death_seconds === 'number'
    ? d.controls.continuous_spell_block_to_death_seconds
    : null;
  const unblockedAfterDmg = ready.length > 0 ? d.controls?.unblocked_seconds_from_first_damage : undefined;
  const ultsAbsorbed = ready.length > 0 && Array.isArray(d.enemies?.ultimates_absorbed) && d.enemies.ultimates_absorbed.length > 0
    ? d.enemies.ultimates_absorbed
    : null;
  return {
    ref: d.ref,
    clock: d.clock,
    killer: d.killer ?? null,
    ...(d.place ? { place: d.place } : {}),
    ...(typeof d.around?.in_a_fight === 'boolean' ? { in_a_fight: d.around.in_a_fight } : {}),
    ...(typeof d.around?.traded_within_15s === 'boolean' ? { traded_within_15s: d.around.traded_within_15s } : {}),
    ...(d.around?.bought_back != null ? { bought_back: d.around.bought_back } : {}),
    ...(ready.length > 0 ? { ready_not_cast: ready } : {}),
    ...(spellBlockedToDeath != null && spellBlockedToDeath > 0 ? { spell_blocked_to_death_s: spellBlockedToDeath } : {}),
    ...(spellBlocked != null && spellBlocked > (spellBlockedToDeath ?? 0) ? { spell_blocked_s: spellBlocked } : {}),
    ...(unblockedAfterDmg !== undefined ? { unblocked_s: unblockedAfterDmg } : {}),
    ...(ultsAbsorbed ? { ults_absorbed: ultsAbsorbed } : {}),
  };
}

/**
 * Build a pure, deterministic, fact-only 3-phase team dossier (~6-14 KB) for one side of the match.
 * Follows #405 strictly: ZERO blame scores, ZERO culprit formulas.
 * Follows "Unknown is not false": missing trace arrays or short games stay `null` + `gaps`.
 *
 * @param {any} rawTrace
 * @param {{ side?: 'radiant' | 'dire' | 'loser', match?: any, lang?: string }} [opts]
 */
export function buildTeamPhaseDossier(rawTrace, { side = 'loser', match = null, lang = 'en' } = {}) {
  if (!rawTrace || typeof rawTrace !== 'object' || !Array.isArray(rawTrace.heroes) || rawTrace.heroes.length === 0) {
    return { error: 'invalid_trace' };
  }
  const trace = linkHeroNames(rawTrace);
  const resolved = resolveAuditSide(trace, side, match);
  if ('error' in resolved) return { error: resolved.error };

  const sideHeroes = trace.heroes.filter((h) => h.team === resolved.teamId);
  const enemyHeroes = trace.heroes.filter((h) => h.team !== resolved.teamId);
  if (sideHeroes.length === 0) return { error: 'no_heroes_for_side' };

  const language = normalizeUiLang(lang);
  const anchorHero = sideHeroes[0].key;
  const sideHeroKeys = sideHeroes.map((h) => h.key);
  const sideHeroSet = new Set(sideHeroKeys);
  const heroIdxByKey = new Map(trace.heroes.map((h, idx) => [h.key, idx]));
  const pd = patchForGame(trace.match_id, match);
  const gamePatch = pd.exact ? pd.name : null;
  const ctxFor = (perspective) => ({
    lang: language,
    match,
    perspective,
    ultimateOf,
    ultimatesOf,
    patchItems: pd.items,
  });
  const anchorCtx = ctxFor(anchorHero);

  const hasDeaths = Array.isArray(trace.deaths);
  const hasStates = Array.isArray(trace.states);
  const hasBuildings = Array.isArray(trace.buildings);
  const hasDamage = Array.isArray(trace.damage);
  const hasItems = Array.isArray(trace.items);

  const ov = hasBuildings && hasDeaths && hasStates
    ? safeRun(() => matchOverview(trace, {}, { perspective: anchorHero, match }))
    : null;
  const durationSec = durationFromTrace(trace, ov, match);
  const durationClock = durationSec != null ? traceClock(durationSec) : null;
  const reached10 = durationSec == null ? null : durationSec >= LANING_END_SEC;
  const reached25 = durationSec == null ? null : durationSec >= MIDGAME_END_SEC;

  // Infer positions and lanes from draftReport / roleFromReplay (zero guessing when unknown).
  const draft = hasStates ? safeRun(() => draftReport(trace, { hero: anchorHero }, anchorCtx)) : null;
  const roleRes = hasStates ? safeRun(() => inferTeamRolesFromReplay(trace, resolved.teamId, match)) : null;
  const posByHero = new Map();
  const laneByHero = new Map();
  if (draft && !draft.error) {
    for (const h of draft.lineups?.my_team ?? []) {
      if (h?.hero && Number.isInteger(h.inferred_position)) posByHero.set(h.hero, h.inferred_position);
    }
    for (const l of draft.lanes ?? []) {
      for (const hk of l.my_team ?? []) laneByHero.set(hk, l.lane);
    }
    for (const r of draft.in_no_single_lane ?? []) {
      if (r?.hero && sideHeroSet.has(r.hero) && !laneByHero.has(r.hero)) laneByHero.set(r.hero, 'roaming');
    }
  }
  if (roleRes?.roles instanceof Map) {
    trace.heroes.forEach((h, idx) => {
      if (h.team !== resolved.teamId) return;
      const r = roleRes.roles.get(idx);
      if (r && Number.isInteger(r.pos) && !posByHero.has(h.key)) posByHero.set(h.key, r.pos);
    });
  }

  // Match scoreboard K/D/A lookup (null when match record lacks that hero).
  const matchPlayersByHeroId = new Map(
    (Array.isArray(match?.players) ? match.players : [])
      .filter((p) => p && Number.isInteger(p.hero_id))
      .map((p) => [p.hero_id, p]),
  );

  // Per-hero deaths total from realDeaths (null if trace.deaths absent).
  const deathsTotalByHero = new Map();
  if (hasDeaths && Array.isArray(trace.names)) {
    const allReal = realDeaths(trace);
    for (const h of sideHeroes) {
      const npcIdx = trace.names.indexOf(h.npc);
      const count = npcIdx >= 0 ? allReal.filter((d) => d[1] === npcIdx).length : null;
      deathsTotalByHero.set(h.key, count);
    }
  }

  // Key turning clocks (strictly WITHOUT internal win-probability percentages!).
  const km = ov && hasDeaths ? safeRun(() => keyMoments(trace, { hero: anchorHero }, { match })) : null;
  const fightByRef = new Map((ov?.fights ?? []).map((f) => [f.ref, f]));
  const keyTurningClocks = km?.read === true
    ? (km.largest_changes ?? [])
      .slice(0, 4)
      .map((x) => {
        const f = fightByRef.get(x.ref);
        return f
          ? {
              ref: f.ref,
              clock: f.clock,
              my_team_deaths: f.my_team_deaths,
              enemy_deaths: f.enemy_deaths,
              lost_fewer_heroes: f.lost_fewer_heroes,
            }
          : { ref: x.ref, clock: x.clock, my_team_deaths: x.my_team_deaths, enemy_deaths: x.enemy_deaths };
      })
    : null;
  const fallingStretch = km?.read === true && km.stretch
    ? {
        from: km.stretch.from,
        to: km.stretch.to,
        fights: (km.stretch.fights ?? []).slice(0, 4).map((f) => ({ ref: f.ref, clock: f.clock })),
      }
    : null;

  // Collect raw tool records alongside compact dossier so `collectFacts` & `verifyReview` can check every cited ref.
  /** @type {any[]} */
  const refRecords = [];
  if (ov && !ov.error) refRecords.push(ov);

  const heroMetaList = sideHeroes.map((h) => {
    const info = HEROES_BY_KEY.get(h.key);
    const mp = info?.id != null ? matchPlayersByHeroId.get(info.id) ?? null : null;
    const hasKda = mp && Number.isFinite(mp.kills) && Number.isFinite(mp.deaths) && Number.isFinite(mp.assists);
    return {
      hero: h.key,
      position: posByHero.get(h.key) ?? null,
      lane: laneByHero.get(h.key) ?? null,
      kda: hasKda ? { kills: mp.kills, deaths: mp.deaths, assists: mp.assists } : null,
      deaths: hasDeaths ? (deathsTotalByHero.get(h.key) ?? null) : null,
      en: info?.nameEn ?? h.key,
      zh: info?.nameZh ?? h.key,
      ru: info?.nameEn ?? h.key,
      es: info?.nameEn ?? h.key,
    };
  });

  // Sort hero metadata by position 1..5 when known for readability.
  heroMetaList.sort((a, b) => (a.position ?? 9) - (b.position ?? 9));

  const overviewHeroesMap = Object.fromEntries(
    heroMetaList.map((m) => [
      m.hero,
      {
        position: m.position,
        lane: m.lane,
        ...(m.kda ? { kills: m.kda.kills, deaths: m.kda.deaths, assists: m.kda.assists } : { deaths: m.deaths }),
      },
    ]),
  );

  // Per-hero tool invocations (cached across phases so each hero runs each report at most once).
  const perHeroDeathOverview = new Map();
  const perHeroWard = new Map();
  for (const h of sideHeroes) {
    if (hasDeaths && hasStates) {
      const dc = safeRun(() => runTraceTool(trace, 'death_context', { hero: h.key }, ctxFor(h.key)));
      if (dc && !dc.error) {
        const dov = deathOverview(dc, { gamePatch });
        perHeroDeathOverview.set(h.key, dov);
        refRecords.push(dov);
      }
    }
    const wr = safeRun(() => wardReport(trace, { hero: h.key }));
    if (wr && !wr.error && wr.read === true) {
      perHeroWard.set(h.key, wr);
      refRecords.push(wr);
    }
  }

  // ---------------- Phase 1: Laning (0:00-10:00) ----------------
  const laningGaps = [];
  if (!hasDeaths) laningGaps.push({ topic: 'deaths', reason: 'no_deaths_in_trace' });
  if (reached10 === false) laningGaps.push({ topic: 'lane_at_10', reason: 'game_ended_before_10_00' });
  /** @type {Record<string, any>} */
  const laningByHero = {};
  let anyLaneEconomy = false;

  // Map per-lane 10:00 gold diff from draftReport if available.
  const laneGoldDiffByLane = new Map();
  if (draft && !draft.error && Array.isArray(draft.lanes)) {
    for (const l of draft.lanes) {
      if (l.lane && l.at_10_00 && l.at_10_00.gold_diff != null) {
        laneGoldDiffByLane.set(l.lane, l.at_10_00.gold_diff);
      }
    }
  }

  for (const m of heroMetaList) {
    const hk = m.hero;
    const lr = hasStates ? safeRun(() => laneReport(trace, { hero: hk }, ctxFor(hk))) : null;
    if (lr && !lr.error) {
      if (hasDeaths) {
        refRecords.push(lr);
      } else {
        // Unknown is not false: blank fabricated 0 death fields when trace.deaths is missing.
        refRecords.push({
          ...lr,
          my_deaths_before_10_00_total: null,
          my_deaths_before_10_00: null,
        });
      }
    }
    const dov = perHeroDeathOverview.get(hk) ?? null;
    const earlyDeaths = hasDeaths && dov
      ? (dov.deaths ?? []).filter((d) => Number.isFinite(d.t) && d.t < LANING_END_SEC)
      : null;
    const earlyUnknownTrade = earlyDeaths ? earlyDeaths.filter((d) => typeof d.around?.traded_within_15s !== 'boolean').length : 0;
    const earlyUnknownFight = earlyDeaths ? earlyDeaths.filter((d) => typeof d.around?.in_a_fight !== 'boolean').length : 0;
    const untradedEarly = earlyDeaths
      ? (earlyUnknownTrade > 0 ? null : earlyDeaths.filter((d) => d.around?.traded_within_15s === false).length)
      : null;
    const soloEarly = earlyDeaths
      ? (earlyUnknownFight > 0 || earlyUnknownTrade > 0
        ? null
        : earlyDeaths.filter((d) => d.around?.in_a_fight === false && d.around?.traded_within_15s === false).length)
      : null;
    if (earlyUnknownFight > 0 || earlyUnknownTrade > 0) {
      laningGaps.push({
        topic: 'laning_death_classification',
        hero: hk,
        reason: 'missing_position_or_trade_samples_for_some_deaths',
        unclassified_deaths: Math.max(earlyUnknownFight, earlyUnknownTrade),
      });
    }

    const laneName = lr?.lane ?? m.lane ?? null;
    const lh10 = reached10 !== false && lr?.last_hits_at_10_00 && Object.hasOwn(lr.last_hits_at_10_00, hk)
      ? lr.last_hits_at_10_00[hk]
      : null;
    const gold10 = reached10 !== false && lr?.gold_at_10_00 && Object.hasOwn(lr.gold_at_10_00, hk)
      ? lr.gold_at_10_00[hk]
      : null;
    if (lh10 != null || gold10 != null || lr?.lane_result) anyLaneEconomy = true;

    const rots = lr?.how_the_lane_went?.my_rotations_before_10_00;
    const wr = perHeroWard.get(hk) ?? null;
    const firstWardBucket = Array.isArray(wr?.placed_by_ten_minutes) ? wr.placed_by_ten_minutes[0] : null;
    const firstStretchWards = firstWardBucket
      ? { observers: firstWardBucket.observers, sentries: firstWardBucket.sentries }
      : null;

    laningByHero[hk] = {
      ...(lr && !lr.error ? { ref: lr.ref } : {}),
      position: m.position,
      lane: laneName,
      lane_result: reached10 !== false ? (lr?.lane_result ?? null) : null,
      ...(laneName && laneGoldDiffByLane.has(laneName) && reached10 !== false ? { lane_gold_diff_10: laneGoldDiffByLane.get(laneName) } : {}),
      lh_at_10: lh10,
      gold_at_10: gold10,
      deaths_before_10_count: earlyDeaths ? earlyDeaths.length : null,
      untraded_deaths_before_10: untradedEarly,
      solo_untraded_before_10: soloEarly,
      deaths: earlyDeaths ? earlyDeaths.slice(0, 4).map((d) => compactDeathEntry(d, false)) : null,
      ...(rots && Number.isInteger(rots.count) ? { rotations_before_10: rots.count } : {}),
      ...(firstStretchWards && (firstStretchWards.observers > 0 || firstStretchWards.sentries > 0)
        ? { early_observers: firstStretchWards.observers, early_sentries: firstStretchWards.sentries }
        : {}),
    };
  }
  if (!anyLaneEconomy && reached10 !== false) {
    laningGaps.push({ topic: 'lane_economy', reason: 'no_10_00_lane_economy_in_trace_or_match' });
  }

  const laningPhase = {
    phase: 'laning',
    status: 'ok',
    window: durationSec != null && durationSec < LANING_END_SEC ? `0:00–${durationClock}` : '0:00–10:00',
    by_hero: laningByHero,
    gaps: laningGaps,
  };

  // ---------------- Phase 2: Midgame (10:00-25:00) ----------------
  let midgamePhase;
  if (reached10 === false) {
    midgamePhase = {
      phase: 'midgame',
      status: 'not_reached',
      window: '10:00–25:00',
      economy_source: null,
      by_hero: null,
      team_decisions: null,
      gaps: [{ topic: 'midgame', reason: 'game_ended_before_10_00' }],
    };
  } else {
    const midGaps = [];
    if (!hasDeaths) midGaps.push({ topic: 'deaths', reason: 'no_deaths_in_trace' });
    if (!hasItems) midGaps.push({ topic: 'items', reason: 'no_items_in_trace' });
    /** @type {Record<string, any>} */
    const midByHero = {};
    let anyFarm = false;
    let anyWards = false;
    /** @type {string | null} */
    let midMoneySource = null;
    /** @type {string | null} */
    let midMoneyNote = null;
    /** @type {string | null} */
    let midMoneyGapReason = null;

    for (const m of heroMetaList) {
      const hk = m.hero;
      const fr = hasBuildings && hasDeaths && hasStates
        ? safeRun(() => farmReport(trace, { hero: hk }, ctxFor(hk)))
        : null;
      if (fr && !fr.error) {
        anyFarm = true;
        refRecords.push(fr);
        if (midMoneySource == null && typeof fr.money === 'string') {
          midMoneySource = fr.money;
          if (typeof fr.money_note === 'string' && fr.money_note.trim()) {
            midMoneyNote = fr.money_note.trim();
          }
        }
        if (!midMoneyGapReason && Array.isArray(fr.gaps)) {
          const mg = fr.gaps.find((g) => g?.topic === 'money_by_minute');
          if (typeof mg?.reason === 'string' && mg.reason) midMoneyGapReason = mg.reason;
        }
      }

      const itRes = hasItems ? safeRun(() => itemTimeline(trace, { hero: hk }, ctxFor(hk))) : null;
      if (itRes && !itRes.error) refRecords.push(itRes);
      const bigItems = itRes && !itRes.error && Array.isArray(itRes.items)
        ? (() => {
          const heldRows = itRes.items
            .filter((it) => {
              const cost = Number(pd.items?.[it.item]?.cost ?? 0);
              const tHeld = it.first_held?.t;
              return (cost >= BIG_ITEM_MIN_GOLD || ALWAYS_NOTABLE_ITEMS.has(it.item))
                && Number.isFinite(tHeld)
                && tHeld >= 300
                && tHeld <= 1800;
            })
            .map((it) => ({
              _t: it.first_held.t,
              ref: it.ref,
              item: it.item,
              name: ITEM_NAMES[it.item]?.[language] ?? pd.items?.[it.item]?.dname ?? it.item,
              clock: it.first_held.clock,
              ...(typeof it.delivery_delay_seconds === 'number' && it.delivery_delay_seconds >= 30
                ? { delivery_delay_s: it.delivery_delay_seconds }
                : {}),
            }));
          const heldKeys = new Set(heldRows.map((x) => x.item));
          const consumedRows = (Array.isArray(itRes.consumed_upgrades) ? itRes.consumed_upgrades : [])
            .filter((c) => {
              if (heldKeys.has(c.item) || c.in_stash_at_end) return false;
              const cost = Number(pd.items?.[c.item]?.cost ?? 0);
              const at = consumedUpgradeTime(c);
              return (cost >= BIG_ITEM_MIN_GOLD || ALWAYS_NOTABLE_ITEMS.has(c.item))
                && at != null
                && Number.isFinite(at.t)
                && at.t >= 300
                && at.t <= 1800;
            })
            .map((c) => {
              const at = consumedUpgradeTime(c);
              return {
                _t: at.t,
                ref: c.ref,
                item: c.item,
                name: ITEM_NAMES[c.item]?.[language] ?? pd.items?.[c.item]?.dname ?? c.item,
                clock: at.clock,
                timing: c.first_held ? 'held' : c.granted_by_tormentor ? 'tormentor' : 'purchased',
                consumed_on_pickup: true,
              };
            });
          return [...heldRows, ...consumedRows]
            .sort((a, b) => a._t - b._t)
            .slice(0, 4)
            .map(({ _t: _, ...rest }) => rest);
        })()
        : null;

      const dov = perHeroDeathOverview.get(hk) ?? null;
      const midAbilityObservable = hasObservableAbilityReadiness(trace, heroIdxByKey.get(hk) ?? -1, dov);
      const midDeaths = hasDeaths && dov
        ? (dov.deaths ?? []).filter((d) => Number.isFinite(d.t) && d.t >= LANING_END_SEC && d.t < MIDGAME_END_SEC)
        : null;
      const midUnknownTrade = midDeaths ? midDeaths.filter((d) => typeof d.around?.traded_within_15s !== 'boolean').length : 0;
      const midUnknownFight = midDeaths ? midDeaths.filter((d) => typeof d.around?.in_a_fight !== 'boolean').length : 0;
      const midUntraded = midDeaths
        ? (midUnknownTrade > 0 ? null : midDeaths.filter((d) => d.around?.traded_within_15s === false).length)
        : null;
      const midSolo = midDeaths
        ? (midUnknownFight > 0 ? null : midDeaths.filter((d) => d.around?.in_a_fight === false).length)
        : null;
      if (midUnknownFight > 0 || midUnknownTrade > 0) {
        midGaps.push({
          topic: 'midgame_death_classification',
          hero: hk,
          reason: 'missing_position_or_trade_samples_for_some_deaths',
          unclassified_deaths: Math.max(midUnknownFight, midUnknownTrade),
        });
      }

      const stretch1020 = Array.isArray(fr?.stretches) ? fr.stretches.find((s) => s.from === 600) : null;
      const stretchGain = stretch1020?.gained && Object.hasOwn(stretch1020.gained, hk)
        ? stretch1020.gained[hk]
        : null;
      const isEarnedGold = fr?.money === 'match_data_gold_earned' || fr?.money === 'replay_gold_earned';
      const isNetWorth = fr?.money === 'replay_net_worth';
      const stretch1020Entry = stretch1020?.ref && stretchGain != null
        ? {
            ref: stretch1020.ref,
            clock: stretch1020.clock,
            measure: fr.money,
            ...(isEarnedGold
              ? { gold_earned: stretchGain }
              : isNetWorth
                ? { net_worth_gained: stretchGain }
                : { gained: stretchGain }),
          }
        : null;
      const idleSummary = fr?.my_idle_stretches_after_10_00 ?? null;
      const longestIdle = Array.isArray(idleSummary?.longest_stretches) && idleSummary.longest_stretches[0]
        ? {
            ref: idleSummary.longest_stretches[0].ref,
            from: idleSummary.longest_stretches[0].from,
            to: idleSummary.longest_stretches[0].to,
            duration_s: idleSummary.longest_stretches[0].duration_s,
            place: idleSummary.longest_stretches[0].dominant_region ?? null,
          }
        : null;

      const wr = perHeroWard.get(hk) ?? null;
      if (wr) anyWards = true;

      midByHero[hk] = {
        ...(fr && !fr.error ? { farm_ref: fr.ref } : {}),
        position: m.position,
        stretch_10_20: stretch1020Entry,
        idle_after_10_s: idleSummary?.total_seconds ?? null,
        ...(longestIdle ? { longest_idle: longestIdle } : {}),
        ...(fr?.my_farm_gold_split_after_10_00
          ? {
              lane_creep_gold_share_pct: fr.my_farm_gold_split_after_10_00.lane_share_pct ?? null,
              neutral_gold_share_pct: fr.my_farm_gold_split_after_10_00.neutral_share_pct ?? null,
            }
          : {}),
        big_items: bigItems,
        midgame_deaths_count: midDeaths ? midDeaths.length : null,
        midgame_untraded_deaths: midUntraded,
        midgame_outside_fight_deaths: midSolo,
        deaths: midDeaths ? midDeaths.slice(0, 4).map((d) => compactDeathEntry(d, midAbilityObservable)) : null,
        ...(wr
          ? {
              ward_ref: wr.ref,
              observers_placed: wr.observers_placed,
              sentries_placed: wr.sentries_placed,
              observer_median_lifespan_s: wr.my_observer_median_lifespan_s ?? null,
              short_lived_observers_under_90s: wr.my_observers_short_lived_under_90s ?? null,
            }
          : {}),
      };
    }

    if (!anyFarm) {
      midGaps.push({ topic: 'farm', reason: 'farm_report_unavailable_for_trace' });
    } else {
      if (midMoneySource === 'replay_net_worth') {
        midGaps.push({ topic: 'gold_earned_10_20', reason: 'replay_net_worth_only_not_gold_earned' });
      }
      if (midMoneySource == null || midMoneyGapReason) {
        midGaps.push({
          topic: 'economy_by_minute',
          reason: midMoneyGapReason ?? 'no_per_minute_gold_or_net_worth_in_trace_or_match',
        });
      }
    }
    if (!anyWards) midGaps.push({ topic: 'wards', reason: 'no_ward_placements_or_item_uses_in_trace' });

    const dec = hasBuildings && hasDeaths && hasStates && hasItems
      ? safeRun(() => decisionPoints(trace, { hero: anchorHero }, anchorCtx))
      : null;
    if (dec && !dec.error) refRecords.push(dec);
    const midDecisions = dec && !dec.error && Array.isArray(dec.points)
      ? dec.points
        .filter((p) => {
          if (p?.kind !== 'after_a_won_fight' || p.won_by !== 'my_team') return false;
          const sec = clockToSec(p.clock);
          return sec != null && sec >= LANING_END_SEC && sec < MIDGAME_END_SEC;
        })
        .slice(0, 4)
        .map((p) => ({
          ref: p.ref,
          clock: p.clock,
          fight: p.fight ?? null,
          winners_did: p.winners_did ?? null,
          losers_still_dead_10s_after: Number.isInteger(p.losers_still_dead_10s_after)
            ? p.losers_still_dead_10s_after
            : null,
        }))
      : null;
    if (!dec || dec.error) midGaps.push({ topic: 'decision_points', reason: 'decision_points_unavailable_for_trace' });

    midgamePhase = {
      phase: 'midgame',
      status: 'ok',
      window: durationSec != null && durationSec < MIDGAME_END_SEC ? `10:00–${durationClock}` : '10:00–25:00',
      economy_source: midMoneySource,
      ...(midMoneyNote ? { economy_note: midMoneyNote } : {}),
      by_hero: midByHero,
      team_decisions: midDecisions,
      gaps: midGaps,
    };
  }

  // ---------------- Phase 3: Late Fights (25:00+ or decisive fights) ----------------
  let latePhase;
  if (reached10 === false) {
    latePhase = {
      phase: 'late_fights',
      status: 'not_reached',
      window: '25:00+',
      fights: null,
      by_hero: null,
      objectives: null,
      gaps: [{ topic: 'late_fights', reason: 'game_ended_before_10_00' }],
    };
  } else {
    const lateGaps = [];
    const frFull = hasDeaths && hasStates && hasDamage
      ? safeRun(() => fightReport(trace, { hero: anchorHero }, anchorCtx))
      : null;
    if (frFull && !frFull.error) {
      refRecords.push(frFull);
    } else {
      lateGaps.push({ topic: 'fights', reason: 'missing_deaths_states_or_damage_in_trace' });
    }

    const frOv = frFull && !frFull.error ? fightOverview(frFull) : null;
    const allFightsFull = Array.isArray(frFull?.fights) ? frFull.fights : [];
    const allFightsOv = Array.isArray(frOv?.fights) ? frOv.fights : [];

    // Pick decisive late fights (>= 25:00, plus top keyMoments turning fights; for < 25m games pick decisive fights >= 10:00).
    const turningFightRefs = new Set((keyTurningClocks ?? []).map((x) => x.ref).filter(Boolean));
    const lateCutoff = reached25 === false ? LANING_END_SEC : MIDGAME_END_SEC;
    const fightSecOf = (f) => clockToSec(f?.engaged_at) ?? clockToSec(f?.clock) ?? 0;
    const selectedIndices = [];
    const seenIdx = new Set();
    // 1. Turning fights first (especially mid/late ones).
    allFightsFull.forEach((f, idx) => {
      if (turningFightRefs.has(f.fight) && fightSecOf(f) >= LANING_END_SEC && !seenIdx.has(idx)) {
        seenIdx.add(idx);
        selectedIndices.push(idx);
      }
    });
    // 2. Chronological fights >= lateCutoff (favoring latest / decisive fights).
    const cutoffIndices = allFightsFull
      .map((f, idx) => ({ f, idx }))
      .filter(({ f, idx }) => fightSecOf(f) >= lateCutoff && !seenIdx.has(idx));
    for (const { idx } of cutoffIndices.slice(-5)) {
      seenIdx.add(idx);
      selectedIndices.push(idx);
    }
    selectedIndices.sort((a, b) => a - b);
    const pickedIndices = selectedIndices.slice(-5);

    const compactFights = allFightsFull.length > 0
      ? pickedIndices.map((idx) => {
          const full = allFightsFull[idx];
          const brief = allFightsOv[idx] ?? full;
          const mySide = brief.my_team ?? {};
          const enemySide = brief.enemy ?? {};
          const ultsReady = Array.isArray(full.my_team?.ultimates_ready)
            ? full.my_team.ultimates_ready.map((u) => `${u.hero}:${u.ability}`).slice(0, 5)
            : null;
          const fullGap = full.my_team?.initiation_gap ?? mySide.initiation_gap ?? null;
          return {
            ref: full.ref,
            fight_ref: typeof full.fight === 'string' ? full.fight : `fight:${idx + 1}`,
            clock: full.clock,
            ...(full.opener ? { opener: { side: full.opener.side, hero: full.opener.hero, target: full.opener.target, at: full.opener.at } } : {}),
            lost_fewer_heroes: full.lost_fewer_heroes,
            my_team_deaths: mySide.deaths ?? null,
            enemy_deaths: enemySide.deaths ?? null,
            took_part: mySide.took_part ?? null,
            ...(Array.isArray(mySide.not_in_it) && mySide.not_in_it.length > 0 ? { not_in_it: mySide.not_in_it } : {}),
            ...(Array.isArray(mySide.black_king_bars_ready) && mySide.black_king_bars_ready.length > 0 ? { bkbs_ready: mySide.black_king_bars_ready } : {}),
            ...(ultsReady && ultsReady.length > 0 ? { ultimates_ready: ultsReady } : {}),
            ...(fullGap ? {
              initiation_gap: {
                initiator: fullGap.initiator,
                at: fullGap.at,
                ...(fullGap.opened_fight !== undefined ? { opened_fight: fullGap.opened_fight } : {}),
                ...(fullGap.initiator_hit_by_enemy_before !== undefined ? { hit_before: fullGap.initiator_hit_by_enemy_before } : {}),
                nearest_ally_dist: fullGap.nearest_ally_dist,
              },
            } : {}),
            ...(mySide.stun_overlap_seconds != null && mySide.stun_overlap_seconds > 0 ? { stun_overlap_s: mySide.stun_overlap_seconds } : {}),
          };
        })
      : null;

    // Macro / Buyback / Dieback per hero.
    /** @type {Record<string, any>} */
    const lateByHero = {};
    let anyMacro = false;
    for (const m of heroMetaList) {
      const hk = m.hero;
      const mr = safeRun(() => macroReport(trace, { hero: hk }));
      if (mr && !mr.error) {
        anyMacro = true;
        refRecords.push(mr);
      }

      const dov = perHeroDeathOverview.get(hk) ?? null;
      const heroIdx = heroIdxByKey.get(hk) ?? -1;
      const abilityObservable = hasObservableAbilityReadiness(trace, heroIdx, dov);
      const lateDeaths = hasDeaths && dov
        ? (dov.deaths ?? []).filter((d) => Number.isFinite(d.t) && d.t >= lateCutoff)
        : null;
      const realUnusedOf = (d) => (Array.isArray(d.me?.ready_not_cast)
        ? d.me.ready_not_cast.filter((a) => typeof a === 'string' && !isNonCombatAbility(a))
        : []);
      const lateDeathsHaveReady = Boolean(lateDeaths && lateDeaths.every((d) => Array.isArray(d.me?.ready_not_cast)));
      const unusedCount = lateDeaths && abilityObservable && lateDeathsHaveReady
        ? lateDeaths.filter((d) => realUnusedOf(d).length > 0).length
        : null;
      if (!abilityObservable) {
        if (!Array.isArray(trace.abilities)) {
          if (!lateGaps.some((g) => g.topic === 'ability_readiness' && !g.hero)) {
            lateGaps.push({ topic: 'ability_readiness', reason: 'abilities_missing_in_trace' });
          }
        } else if (!Array.isArray(trace.casts)) {
          if (!lateGaps.some((g) => g.topic === 'ability_readiness' && !g.hero)) {
            lateGaps.push({ topic: 'ability_readiness', reason: 'casts_missing_in_trace' });
          }
        } else {
          lateGaps.push({
            topic: 'ability_readiness',
            hero: hk,
            reason: 'missing_or_incomplete_ability_samples_for_hero',
          });
        }
      }
      // Keep up to 3 notable late deaths (preferring deaths with ready spells/items or latest deaths) without duplicating lists.
      const pickedLateDeaths = lateDeaths
        ? (() => {
            const withUnused = abilityObservable ? lateDeaths.filter((d) => realUnusedOf(d).length > 0) : [];
            const merged = [...withUnused.slice(-2), ...lateDeaths.slice(-2)];
            const seen = new Set();
            return merged
              .filter((d) => { if (seen.has(d.ref)) return false; seen.add(d.ref); return true; })
              .slice(-3)
              .map((d) => compactDeathEntry(d, abilityObservable));
          })()
        : null;

      const lateJoined = compactFights
        ? compactFights.filter((f) => Array.isArray(f.took_part) && f.took_part.includes(hk)).length
        : null;
      const totalJoined = allFightsFull.length > 0
        ? allFightsFull.filter((f) => Array.isArray(f.my_team?.took_part) && f.my_team.took_part.includes(hk)).length
        : null;

      const lateNoBb = Array.isArray(mr?.my_late_deaths_after_30_00)
        ? mr.my_late_deaths_after_30_00
          .filter((ld) => ld.bought_back === false)
          .slice(0, 3)
          .map((ld) => ({
            ref: ld.ref,
            clock: ld.clock,
            on_buyback_cooldown: ld.on_buyback_cooldown,
            had_liquid_gold_for_buyback: ld.had_liquid_gold_for_buyback,
            ...(ld.respawned != null ? { respawned: ld.respawned } : {}),
            ...(ld.seconds_dead != null ? { seconds_dead: ld.seconds_dead } : {}),
            ...(ld.dead_at_game_end === true ? { dead_at_game_end: true } : {}),
            ...(ld.alive_5s_after_death != null ? { alive_5s_after_death: ld.alive_5s_after_death } : {}),
            ...(ld.my_team_buildings_lost !== undefined ? { my_team_buildings_lost: ld.my_team_buildings_lost } : {}),
            ...(ld.enemy_roshan !== undefined ? { enemy_roshan: ld.enemy_roshan } : {}),
          }))
        : null;
      const diebacks = Array.isArray(mr?.buybacks)
        ? mr.buybacks
          .filter((b) => b.hero === hk && b.died_within_60s_after_buyback === true)
          .slice(0, 3)
          .map((b) => ({ ref: b.ref, clock: b.clock }))
        : null;

      lateByHero[hk] = {
        position: m.position,
        fights_joined_total: totalJoined,
        fights_total: allFightsFull.length > 0 ? allFightsFull.length : null,
        selected_late_fights_joined: lateJoined,
        selected_late_fights_count: compactFights ? compactFights.length : null,
        late_deaths_count: lateDeaths ? lateDeaths.length : null,
        late_deaths_with_unused_spells_count: unusedCount,
        ...(lateNoBb && lateNoBb.length > 0 ? { late_deaths_no_buyback_after_30: lateNoBb } : { late_deaths_no_buyback_after_30: lateNoBb }),
        ...(diebacks && diebacks.length > 0 ? { diebacks_within_60s: diebacks } : { diebacks_within_60s: diebacks }),
        late_deaths: pickedLateDeaths,
      };
    }

    if (!anyMacro || !Array.isArray(trace.buybacks)) {
      lateGaps.push({ topic: 'buybacks', reason: 'no_buybacks_in_trace' });
    }

    // Siege & Roshan highlights.
    const sr = hasDamage && hasStates ? safeRun(() => siegeReport(trace, { hero: anchorHero })) : null;
    if (sr && !sr.error) refRecords.push(sr);
    const highGroundOrLateSieges = sr && !sr.error && Array.isArray(sr.pushes)
      ? sr.pushes
        .filter((p) => /tower[34]|rax|fort/.test(p.building ?? '') || p.took_it)
        .slice(-4)
        .map((p) => ({
          ref: p.ref,
          clock: p.clock,
          building: p.building,
          pushed_by: p.pushed_by,
          took_it: p.took_it,
          hitting: p.hitting,
          owners_near: p.owners_near,
        }))
      : null;

    const rr = Array.isArray(trace.roshan_kills) || hasItems
      ? safeRun(() => roshanReport(trace, { hero: anchorHero }))
      : null;
    if (rr && !rr.error) refRecords.push(rr);
    const roshanHighlights = rr && !rr.error && Array.isArray(rr.takes)
      ? rr.takes.slice(-3).map((tk) => ({
          ref: tk.ref,
          clock: tk.clock,
          taken_by: tk.taken_by,
          aegis_holder: tk.aegis_holder ?? null,
          aegis: tk.aegis ?? null,
          buildings_next_300s: Array.isArray(tk.buildings_taking_side_took_in_the_next_300s)
            ? tk.buildings_taking_side_took_in_the_next_300s.length
            : null,
        }))
      : null;

    if (!sr || sr.error) lateGaps.push({ topic: 'sieges', reason: 'siege_report_unavailable_for_trace' });
    if (!rr || rr.error) lateGaps.push({ topic: 'roshan', reason: 'roshan_report_unavailable_for_trace' });

    latePhase = {
      phase: 'late_fights',
      status: 'ok',
      window: reached25 === false ? `decisive_fights_before_${durationClock ?? 'end'}` : '25:00+',
      fights: compactFights,
      by_hero: lateByHero,
      objectives: {
        sieges: highGroundOrLateSieges,
        roshan: roshanHighlights,
      },
      gaps: lateGaps,
    };
  }

  const globalGaps = [
    { topic: 'vision', reason: 'no_fog_of_war_or_vision_in_replay' },
    { topic: 'voice_chat', reason: 'no_team_comms_in_replay' },
    ...(!ov ? [{ topic: 'match_overview', reason: 'trace_missing_overview_arrays' }] : []),
    ...(!match ? [{ topic: 'match_scoreboard', reason: 'no_match_record_kda_unknown' }] : []),
  ];

  const dossier = {
    overview: {
      match_id: trace.match_id ?? null,
      side: resolved.side,
      won: resolved.won,
      duration_sec: durationSec,
      duration_clock: durationClock,
      heroes: overviewHeroesMap,
      enemy_heroes: enemyHeroes.map((h) => h.key),
      key_turning_clocks: keyTurningClocks,
      ...(fallingStretch ? { falling_stretch: fallingStretch } : {}),
    },
    phases: {
      laning: laningPhase,
      midgame: midgamePhase,
      late_fights: latePhase,
    },
    gaps: globalGaps,
  };

  // Enforce ~14 KB size budget deterministically for dense / ultra-long matches.
  if (Buffer.byteLength(JSON.stringify(dossier), 'utf8') > MAX_DOSSIER_BYTES) {
    for (const hk of sideHeroKeys) {
      const l = dossier.phases.laning.by_hero?.[hk];
      if (Array.isArray(l?.deaths) && l.deaths.length > 2) l.deaths = l.deaths.slice(0, 2);
      const mid = dossier.phases.midgame.by_hero?.[hk];
      if (Array.isArray(mid?.deaths) && mid.deaths.length > 2) mid.deaths = mid.deaths.slice(0, 2);
      if (Array.isArray(mid?.big_items) && mid.big_items.length > 3) mid.big_items = mid.big_items.slice(0, 3);
      const late = dossier.phases.late_fights.by_hero?.[hk];
      if (Array.isArray(late?.late_deaths) && late.late_deaths.length > 2) late.late_deaths = late.late_deaths.slice(-2);
      if (Array.isArray(late?.late_deaths_no_buyback_after_30) && late.late_deaths_no_buyback_after_30.length > 2) {
        late.late_deaths_no_buyback_after_30 = late.late_deaths_no_buyback_after_30.slice(-2);
      }
    }
    if (Array.isArray(dossier.phases.late_fights.fights) && dossier.phases.late_fights.fights.length > 4) {
      dossier.phases.late_fights.fights = dossier.phases.late_fights.fights.slice(-4);
    }
  }
  if (Buffer.byteLength(JSON.stringify(dossier), 'utf8') > MAX_DOSSIER_BYTES) {
    for (const hk of sideHeroKeys) {
      const l = dossier.phases.laning.by_hero?.[hk];
      if (Array.isArray(l?.deaths) && l.deaths.length > 1) l.deaths = l.deaths.slice(0, 1);
      const mid = dossier.phases.midgame.by_hero?.[hk];
      if (Array.isArray(mid?.deaths) && mid.deaths.length > 1) mid.deaths = mid.deaths.slice(0, 1);
      if (Array.isArray(mid?.big_items) && mid.big_items.length > 2) mid.big_items = mid.big_items.slice(0, 2);
      const late = dossier.phases.late_fights.by_hero?.[hk];
      if (Array.isArray(late?.late_deaths_no_buyback_after_30) && late.late_deaths_no_buyback_after_30.length > 1) {
        const affordableOffCd = [...late.late_deaths_no_buyback_after_30]
          .reverse()
          .find((x) => x?.on_buyback_cooldown === false && x?.had_liquid_gold_for_buyback === true);
        late.late_deaths_no_buyback_after_30 = [affordableOffCd ?? late.late_deaths_no_buyback_after_30.at(-1)];
      }
    }
    if (Array.isArray(dossier.phases.late_fights.fights) && dossier.phases.late_fights.fights.length > 3) {
      dossier.phases.late_fights.fights = dossier.phases.late_fights.fights.slice(-3);
    }
  }
  if (Buffer.byteLength(JSON.stringify(dossier), 'utf8') > MAX_DOSSIER_BYTES) {
    for (const hk of sideHeroKeys) {
      const late = dossier.phases.late_fights.by_hero?.[hk];
      if (Array.isArray(late?.late_deaths) && late.late_deaths.length > 1) late.late_deaths = late.late_deaths.slice(-1);
      if (Array.isArray(late?.late_deaths_no_buyback_after_30)) {
        late.late_deaths_no_buyback_after_30 = late.late_deaths_no_buyback_after_30.map((x) => {
          const isAffordableOffCd = x.on_buyback_cooldown === false && x.had_liquid_gold_for_buyback === true;
          return {
            ref: x.ref,
            clock: x.clock,
            on_buyback_cooldown: x.on_buyback_cooldown,
            had_liquid_gold_for_buyback: x.had_liquid_gold_for_buyback,
            ...(x.respawned != null ? { respawned: x.respawned } : {}),
            ...(x.seconds_dead != null ? { seconds_dead: x.seconds_dead } : {}),
            ...(x.dead_at_game_end === true ? { dead_at_game_end: true } : {}),
            ...(isAffordableOffCd && x.alive_5s_after_death != null ? { alive_5s_after_death: x.alive_5s_after_death } : {}),
            ...(isAffordableOffCd && Array.isArray(x.my_team_buildings_lost) && x.my_team_buildings_lost.length > 0
              ? { my_team_buildings_lost: x.my_team_buildings_lost }
              : {}),
            ...(x.enemy_roshan ? { enemy_roshan: x.enemy_roshan } : {}),
          };
        });
      }
    }
    if (Array.isArray(dossier.phases.midgame.team_decisions) && dossier.phases.midgame.team_decisions.length > 2) {
      dossier.phases.midgame.team_decisions = dossier.phases.midgame.team_decisions.slice(0, 2);
    }
    if (Array.isArray(dossier.phases.late_fights.objectives?.sieges) && dossier.phases.late_fights.objectives.sieges.length > 2) {
      dossier.phases.late_fights.objectives.sieges = dossier.phases.late_fights.objectives.sieges.slice(-2);
    }
  }

  // Attach compact digit-free `ability_mechanics` ONLY for hero+ability pairs actually present in
  // `ready_not_cast`, `ultimates_ready`, or `ults_absorbed`, staying strictly within `MAX_DOSSIER_BYTES`.
  // (`ability_mechanics` is in `IGNORED_FACT_KEYS` in `verify.js` so wiki flags never pollute `collectFacts`.)
  {
    const wikiByHero = new Map();
    const getHeroWiki = (hk) => {
      if (!hk) return null;
      if (!wikiByHero.has(hk)) wikiByHero.set(hk, wikiHeroAbilityMechanics(hk));
      return wikiByHero.get(hk);
    };
    const allHeroKeys = trace.heroes.map((h) => h.key).filter(Boolean);
    const pairMap = new Map();
    const addPair = (hk, ab) => {
      if (typeof ab !== 'string' || !ab || pairMap.has(ab)) return;
      if (hk) {
        const w = getHeroWiki(hk);
        if (w?.abilities?.[ab]) { pairMap.set(ab, { wm: w.abilities[ab], patch: w.wiki_patch ?? null }); return; }
      }
      for (const candidate of allHeroKeys) {
        const w = getHeroWiki(candidate);
        if (w?.abilities?.[ab]) { pairMap.set(ab, { wm: w.abilities[ab], patch: w.wiki_patch ?? null }); return; }
      }
    };
    const collectDeaths = (hk, deaths) => {
      if (!Array.isArray(deaths)) return;
      for (const d of deaths) {
        if (Array.isArray(d?.ready_not_cast)) for (const ab of d.ready_not_cast) addPair(hk, ab);
        if (Array.isArray(d?.ults_absorbed)) for (const ab of d.ults_absorbed) addPair(null, ab);
      }
    };
    for (const hk of sideHeroKeys) {
      collectDeaths(hk, dossier.phases.midgame.by_hero?.[hk]?.deaths);
      collectDeaths(hk, dossier.phases.late_fights.by_hero?.[hk]?.late_deaths);
    }
    for (const f of dossier.phases.late_fights.fights ?? []) {
      if (!Array.isArray(f?.ultimates_ready)) continue;
      for (const entry of f.ultimates_ready) {
        if (typeof entry !== 'string') continue;
        const sep = entry.indexOf(':');
        if (sep > 0) addPair(entry.slice(0, sep), entry.slice(sep + 1));
      }
    }
    const candidates = [];
    let wikiPatch = null;
    for (const [ab, { wm, patch }] of pairMap.entries()) {
      const flags = {};
      if (wm.blocked_by_root === true) flags.blocked_by_root = true;
      if (wm.castable_while_stunned === true || typeof wm.castable_while_stunned === 'string') {
        flags.castable_while_stunned = wm.castable_while_stunned;
      }
      if (wm.break) flags.break = wm.break;
      if (wm.dispelled_by) flags.dispelled_by = wm.dispelled_by;
      if (wm.pierces_bkb === true || typeof wm.pierces_bkb === 'string') flags.pierces_bkb = wm.pierces_bkb;
      if (Object.keys(flags).length > 0) {
        if (!wikiPatch && patch) wikiPatch = patch;
        const priority = (flags.blocked_by_root === true || flags.castable_while_stunned === true)
          ? 0
          : (flags.break || flags.pierces_bkb || flags.castable_while_stunned) ? 1 : 2;
        candidates.push({ ab, flags, priority });
      }
    }
    candidates.sort((a, b) => a.priority - b.priority || a.ab.localeCompare(b.ab));
    if (candidates.length > 0) {
      const baseBytes = Buffer.byteLength(JSON.stringify(dossier), 'utf8');
      if (baseBytes < MAX_DOSSIER_BYTES) {
        const patchMismatch = Boolean(gamePatch && wikiPatch && gamePatch !== wikiPatch);
        const mechMap = {
          ...(wikiPatch ? { wiki_patch: wikiPatch } : {}),
          ...(patchMismatch ? { game_patch: gamePatch, wiki_patch_mismatch: true } : {}),
        };
        let added = 0;
        for (const { ab, flags } of candidates) {
          const trial = { ...mechMap, [ab]: flags };
          const withTrial = { ...dossier, ability_mechanics: trial };
          if (Buffer.byteLength(JSON.stringify(withTrial), 'utf8') <= MAX_DOSSIER_BYTES) {
            mechMap[ab] = flags;
            added += 1;
          }
        }
        if (added > 0) {
          dossier.ability_mechanics = mechMap;
        }
      }
    }
  }

  // Collect all candidate refs emitted in the dossier itself AND verified against `refRecords`.
  const hNames = heroNames(trace, language);
  const pNames = placeNames(language);
  const aNames = abilityNamesIn(dossier, language);
  const meta = {
    match_id: trace.match_id ?? null,
    side: resolved.side,
    hero_names: hNames,
    place_names: pNames,
    ability_names: aNames,
  };
  const sources = [meta, dossier, ...refRecords];
  const known = collectFacts(sources);

  // Extract every ref string explicitly present in `dossier` that also exists in `known.refs`.
  const candidateSet = new Set();
  const walkRefs = (v) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const x of v) walkRefs(x);
      return;
    }
    for (const [k, x] of Object.entries(v)) {
      if ((k === 'ref' || k === 'farm_ref' || k === 'ward_ref' || k === 'fight_ref') && typeof x === 'string' && known.refs.has(x)) {
        candidateSet.add(x);
      } else if (x && typeof x === 'object') {
        walkRefs(x);
      }
    }
  };
  walkRefs(dossier);
  if (ov && !ov.error && known.refs.has('overview')) candidateSet.add('overview');

  const candidateRefs = [...candidateSet];
  const refHeroMap = Object.fromEntries(
    candidateRefs.map((r) => [r, ownerHeroForRef(r, sideHeroSet, anchorHero)]),
  );

  return {
    source_mode: 'replay',
    match_id: trace.match_id ?? null,
    side: resolved.side,
    teamId: resolved.teamId,
    won: resolved.won,
    duration_sec: durationSec,
    duration_clock: durationClock,
    lang: language,
    anchorHero,
    heroKeys: sideHeroKeys,
    heroes: heroMetaList,
    heroNames: hNames,
    placeNames: pNames,
    abilityNames: aNames,
    dossier,
    sources,
    known,
    candidateRefs,
    candidateRefSet: candidateSet,
    refHeroMap,
  };
}

/**
 * Build a compact 3-phase factual dossier for an expired-replay match using ONLY OpenDota parsed JSON
 * (`source_mode: 'opendota_parsed_only'`). Strictly excludes 1 Hz fields and preserves explicit gaps.
 *
 * @param {any} match
 * @param {{ side?: 'radiant' | 'dire' | 'loser', lang?: string }} [opts]
 */
export function buildDegradedTeamPhaseDossier(match, { side = 'loser', lang = 'en' } = {}) {
  const language = normalizeUiLang(lang);
  const resolved = resolveAuditSide(null, side, match);
  if ('error' in resolved) return resolved;

  const roster = degradedHeroes(match);
  const sideRoster = roster.filter((h) => h.team === resolved.side);
  if (sideRoster.length === 0) {
    return { error: 'invalid_trace', side: null, teamId: null, winner: null, won: null };
  }

  const sideHeroKeys = sideRoster.map((h) => h.hero);
  const sideHeroSet = new Set(sideHeroKeys);
  const anchorHero = sideHeroKeys[0];
  const tk = createDegradedToolkit(match, anchorHero, { lang: language });
  if (!tk) return { error: 'invalid_trace', side: null, teamId: null, winner: null, won: null };

  const durationSec = typeof match?.duration === 'number' && Number.isFinite(match.duration) && match.duration >= 0
    ? Math.round(match.duration)
    : null;
  const durationClock = durationSec != null ? traceClock(durationSec) : null;

  const refRecords = [];
  const collectRec = (rec) => {
    if (rec && typeof rec === 'object' && !rec.error) refRecords.push(rec);
    return rec && !rec.error ? rec : null;
  };

  const ov = collectRec(safeRun(() => tk.runTool('match_overview', {})));
  const rosh = collectRec(safeRun(() => tk.runTool('roshan_report', { hero: anchorHero })));
  const macro = collectRec(safeRun(() => tk.runTool('macro_report', { hero: anchorHero })));

  const laningByHero = {};
  const midByHero = {};
  const lateByHero = {};
  const heroMetaList = [];

  for (const h of sideRoster) {
    const p = Array.isArray(match?.players) ? match.players[h.player_index] : null;
    const lane = collectRec(safeRun(() => tk.runTool('lane_report', { hero: h.hero })));
    const econ = collectRec(safeRun(() => tk.runTool('economy_and_tempo', { hero: h.hero })));
    const items = collectRec(safeRun(() => tk.runTool('item_analysis', { hero: h.hero })));
    const wards = collectRec(safeRun(() => tk.runTool('ward_report', { hero: h.hero })));
    const tempo = econ?.tempo && typeof econ.tempo === 'object' ? econ.tempo : null;
    const timeline = items?.item_timeline && typeof items.item_timeline === 'object' ? items.item_timeline : null;
    if (tempo) refRecords.push(tempo);
    if (timeline) refRecords.push(timeline);

    const kills = typeof p?.kills === 'number' ? p.kills : null;
    const deaths = typeof p?.deaths === 'number' ? p.deaths : null;
    const assists = typeof p?.assists === 'number' ? p.assists : null;
    heroMetaList.push({
      hero: h.hero,
      position: Number.isInteger(lane?.role) ? lane.role : null,
      lane: lane?.lane ?? null,
      kda: kills != null && deaths != null && assists != null ? { kills, deaths, assists } : null,
      deaths,
      en: h.en,
      zh: h.zh,
      ru: h.ru ?? h.en,
      es: h.es ?? h.en,
    });

    laningByHero[h.hero] = {
      ...(lane?.ref ? { ref: lane.ref } : {}),
      ...(lane?.at_5_00 ? { at_5_00: lane.at_5_00 } : {}),
      ...(lane?.at_10_00 ? { at_10_00: lane.at_10_00 } : {}),
      ...(wards?.ref ? { ward_ref: wards.ref } : {}),
      ...(wards?.observers_placed != null ? { observers_placed: wards.observers_placed } : {}),
      ...(wards?.sentries_placed != null ? { sentries_placed: wards.sentries_placed } : {}),
    };

    const rawTimelineItems = Array.isArray(timeline?.items) ? timeline.items : null;
    const bigItems = rawTimelineItems
      ? rawTimelineItems
          .filter((x) => x?.clock && typeof x?.item === 'string' && (x.big === true || ALWAYS_NOTABLE_ITEMS.has(x.item) || (typeof x.cost === 'number' && x.cost >= BIG_ITEM_MIN_GOLD)))
          .slice(0, 6)
      : null;
    const econPhases = Array.isArray(tempo?.phases) ? tempo.phases.slice(0, 3) : null;
    midByHero[h.hero] = {
      ...(tempo?.ref ? { ref: tempo.ref } : {}),
      ...(timeline?.ref ? { item_ref: timeline.ref } : {}),
      ...(econPhases ? { phases: econPhases } : {}),
      ...(bigItems ? { key_items: bigItems.map((x) => ({ ...(x.ref ? { ref: x.ref } : {}), item: x.item, clock: x.clock })) } : { key_items: null }),
    };

    lateByHero[h.hero] = {
      ...(tempo?.ref ? { ref: tempo.ref } : {}),
      ...(kills != null && deaths != null && assists != null ? { kda: `${kills}/${deaths}/${assists}` } : {}),
      ...(typeof p?.net_worth === 'number' ? { net_worth: p.net_worth } : {}),
      ...(typeof p?.hero_damage === 'number' ? { hero_damage: p.hero_damage } : {}),
      ...(typeof p?.tower_damage === 'number' ? { tower_damage: p.tower_damage } : {}),
    };
  }

  const fightsKnown = Array.isArray(ov?.fights);
  const fights = fightsKnown ? ov.fights : null;
  const midFights = fights ? fights.filter((f) => Number.isFinite(f?.from) && f.from >= LANING_END_SEC && f.from < MIDGAME_END_SEC).slice(0, 5) : null;
  const lateFights = fights ? fights.filter((f) => Number.isFinite(f?.from) && f.from >= MIDGAME_END_SEC).slice(0, 6) : null;
  const roshanTakes = Array.isArray(rosh?.takes) ? rosh.takes : null;
  const tormentorTakes = Array.isArray(rosh?.tormentors) ? rosh.tormentors : null;
  const macroBuybacks = Array.isArray(macro?.buybacks) ? macro.buybacks : null;

  const midReached = durationSec == null || durationSec >= LANING_END_SEC;
  const lateReached = durationSec == null || durationSec >= MIDGAME_END_SEC;

  const midGaps = [
    ...(!fightsKnown ? [{ topic: 'teamfights', reason: 'teamfights_not_present_in_opendota_json' }] : []),
    ...(roshanTakes == null ? [{ topic: 'objectives', reason: 'no_objectives_in_opendota_json' }] : []),
  ];
  const lateGaps = [
    ...(!fightsKnown ? [{ topic: 'teamfights', reason: 'teamfights_not_present_in_opendota_json' }] : []),
    ...(macroBuybacks == null ? [{ topic: 'buyback_log', reason: 'no_complete_buyback_log_in_opendota_json' }] : []),
  ];

  const dossier = {
    source_mode: DEGRADED_SOURCE_MODE,
    match_id: match?.match_id ?? null,
    side: resolved.side,
    won: resolved.won,
    duration_sec: durationSec,
    duration_clock: durationClock,
    gaps: [
      { topic: 'degraded_opendota_only', note: 'Valve .dem replay expired; 1 Hz positions, spell cooldowns, and control chains are unavailable.' },
      ...(!fightsKnown ? [{ topic: 'teamfights', reason: 'teamfights_not_present_in_opendota_json' }] : []),
      ...(roshanTakes == null ? [{ topic: 'objectives', reason: 'no_objectives_in_opendota_json' }] : []),
    ],
    phases: {
      laning: {
        status: 'ok',
        window: durationSec != null && durationSec < LANING_END_SEC ? `0:00–${durationClock}` : '0:00–10:00',
        by_hero: laningByHero,
        gaps: [],
      },
      midgame: midReached
        ? {
            status: 'ok',
            window: durationSec != null && durationSec < MIDGAME_END_SEC ? `10:00–${durationClock}` : '10:00–25:00',
            by_hero: midByHero,
            fights: midFights,
            ...(rosh?.ref ? { roshan_ref: rosh.ref } : {}),
            roshan_takes: roshanTakes,
            tormentor_takes: tormentorTakes,
            gaps: midGaps,
          }
        : { status: 'not_reached', window: '10:00–25:00', gaps: [] },
      late_fights: lateReached
        ? {
            status: 'ok',
            window: durationClock ? `25:00–${durationClock}` : '25:00+',
            by_hero: lateByHero,
            fights: lateFights,
            ...(macro?.ref ? { macro_ref: macro.ref } : {}),
            buybacks: macroBuybacks,
            gaps: lateGaps,
          }
        : { status: 'not_reached', window: '25:00+', gaps: [] },
    },
  };

  const hNames = Object.fromEntries(roster.map((h) => [h.hero, h[language] ?? h.en ?? h.hero]));
  const pNames = placeNames(language);
  const aNames = abilityNamesIn(dossier, language);
  const meta = {
    match_id: match?.match_id ?? null,
    side: resolved.side,
    source_mode: DEGRADED_SOURCE_MODE,
    hero_names: hNames,
    place_names: pNames,
    ability_names: aNames,
  };
  const sources = [meta, dossier, ...refRecords];
  const known = collectFacts(sources);

  const candidateSet = new Set();
  const walkRefs = (v) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) walkRefs(x); return; }
    for (const [k, x] of Object.entries(v)) {
      if ((k === 'ref' || k.endsWith('_ref')) && typeof x === 'string' && known.refs.has(x)) {
        candidateSet.add(x);
      } else if (x && typeof x === 'object') {
        walkRefs(x);
      }
    }
  };
  walkRefs(dossier);
  for (const rec of refRecords) {
    if (typeof rec?.ref === 'string' && known.refs.has(rec.ref)) candidateSet.add(rec.ref);
  }

  const candidateRefs = [...candidateSet];
  const refHeroMap = Object.fromEntries(
    candidateRefs.map((r) => [r, ownerHeroForRef(r, sideHeroSet, anchorHero)]),
  );

  return {
    source_mode: DEGRADED_SOURCE_MODE,
    match_id: match?.match_id ?? null,
    side: resolved.side,
    teamId: resolved.teamId,
    won: resolved.won,
    duration_sec: durationSec,
    duration_clock: durationClock,
    lang: language,
    anchorHero,
    heroKeys: sideHeroKeys,
    heroes: heroMetaList,
    heroNames: hNames,
    placeNames: pNames,
    abilityNames: aNames,
    dossier,
    sources,
    known,
    candidateRefs,
    candidateRefSet: candidateSet,
    refHeroMap,
  };
}

export function teamAuditSystem(lang, tone, side, { degraded = false } = {}) {
  const toneBlock = tone === 'spicy'
    ? `TONE = "spicy" (lighthearted, witty Dota 2 post-game banter desk for friends):
- Sound like a charismatic, good-natured Dota 2 broadcast host chatting with friends after a party game — funny, playful, and zero-sting so teammates laugh and happily share it in group chat without anyone feeling attacked.
- Tease ONLY concrete in-game plays, timings, spell/item holds, positioning, and macro turns backed by the dossier.
- Use playful, harmless Dota gameplay metaphors (e.g. in Chinese: "大招留着过年", "提前回泉水喝茶", "单程泉水直通车", "野区深度观光", "走位稍微上头", "买活按钮烫手"; in English: "saving BKB for next game", "one-way fountain express", "scenic jungle tour", "getting a bit too excited up front").
- STRICT TONE & SAFETY GUARDRAIL: NEVER use morbid/funeral/death-ritual metaphors (e.g. 陪葬/送葬/棺材/黄泉路/收尸/尸体/进坟/坟墓/自杀/暴毙/送命/funeral/coffin/corpse/suicide/graveyard), NEVER use courtroom/criminal/execution framing (e.g. 审案/战犯/罪魁/罪人/定罪/处刑/culprit/guilty/criminal/courtroom/scapegoat), and NEVER use profanity, slurs, or personal insults (e.g. 傻瓜/垃圾/废物/菜鸡/坑货/混子/idiot/trash/worthless).`
    : `TONE = "objective" (calm, constructive esports analyst desk):
- Be clear, fair, structured, and constructive without sarcasm or harsh labels.
- Focus on concrete cause-and-effect backed strictly by the dossier.
- STRICT TONE & SAFETY GUARDRAIL: NEVER use morbid/funeral imagery, courtroom/criminal labels, profanity, or personal insults.`;

  return `${deepseekLanguageLock(lang)}

You are a witty, friendly Dota 2 post-game desk host running a 3-phase Party Match Recap ("laning", "midgame", "late_fights") for the ${side} team.
You receive a factual 3-phase ${degraded ? 'OpenDota parsed match' : 'replay'} dossier covering all 5 heroes of the ${side} team, localized hero/place/ability names, and exact \`candidate_refs\`.

AGENTIC DRILL-DOWN TOOLS (OPTIONAL, MAX 4 LOOKUPS):
${degraded
  ? '- When you need more detail on a fight, tower, or phase from OpenDota parsed data, call `inspect_od_ref` (`od:fight:<n>`, `od:building:<n>`, `od:phase:<hero>:<n>`) or `mechanics_lookup` (BKB/Break/Dispel/spell rules). Valve .dem 1 Hz replay data is unavailable here — NEVER guess positions, spell cooldowns, or stun chains.'
  : '- You may call up to 3–4 focused drill-down tools before submitting if a key fight, death, position snapshot, or Dota 2 mechanic needs verification: `inspect_fight` (second-by-second teamfight casts/BKB/opener), `inspect_death` (exact stun-lock vs unused-spell context), `inspect_state` (1 Hz 10-hero positions & HP/mana — no vision), or `mechanics_lookup` (KB/Wiki BKB/Break/Dispel/root rules).'}
- Do NOT call tools for facts already clear in the dossier. Any ref returned by your drill-down calls may also be cited in \`evidence[].refs\`.
- When ready, call \`submit_team_audit\` with the structured 3-phase recap (or return the JSON object directly).

JUDGMENT PRINCIPLES (#405 — YOU JUDGE, TOOLS GIVE FACTS):
- Decide independently from the dossier facts which moments and heroes shaped EACH phase most — do NOT rely on K/D/A alone.
- Read \`ready_not_cast\` together with \`ability_mechanics\` (root-blocked mobility vs stun-castable saves, BKB/Break/Dispel flags), \`spell_blocked_s\`, \`spell_blocked_to_death_s\`, \`unblocked_s\`, and \`ults_absorbed\` (e.g. Legion Commander Duel or stun chains) before teasing someone for holding spells; read \`initiation_gap\` together with \`opener\`, \`opened_fight\`, and \`hit_before\` so being jumped by the enemy is never described as actively initiating.
- A phase can have 0–2 entries in \`culprits\` representing the spotlight moments where a hero's misstep, timing slip, held spell/item, or overextension swung that phase. If the phase struggle was a teamwide rhythm / draft / coordination issue with no single spotlight slip, set \`"team_shared": true\` (you may still list 0 or 1 spotlight hero if relevant).
- Celebrate great play! Use \`redeemed\` (0–2 heroes per phase) for teammates who held steady, created space, or carried that phase. If a standout hero also had one concrete, dossier-backed moment to tighten (such as an unused spell, item, or late-death buyback window), you may optionally include \`could_improve: { refs, fact }\` citing exact \`candidate_refs\` (omit it when there is no such moment).
- Spot fun story arcs in \`reversal_arcs\` (0–3 entries): e.g. a hero who crushed laning then got caught late with spells or buyback unavailable, OR had a rough early lane then stepped up huge in late fights.
- If a phase has \`status: "not_reached"\` in the dossier, keep \`status: "not_reached"\`, \`culprits: []\`, \`redeemed: []\`, \`team_shared: false\`.

${toneBlock}

STRICT FACT & SAFETY RULES:
- Every clock time (m:ss) and every number you write MUST come verbatim from the dossier (do NOT invent or extrapolate numbers).
- Replays have NO fog of war / vision data and NO team voice comms: NEVER claim who saw whom, "had no vision", "walked into fog", or what teammates said.
- NEVER mention win-probability percentages.
- Every \`hero\` field MUST be an exact hero key from \`audited_hero_keys\`.
- In prose fields (\`headline\`, \`phase_summary\`, \`tag\`, \`roast\`, \`fact\`, \`note\`, \`arc_label\`, \`summary\`), write the exact localized display names from \`hero_names\`, \`ability_names\`, and \`place_names\` (never raw engine keys, invented ability translations, or ref handles like \`death:sven:1\`).
- When \`lang=zh\`, use natural Dota 2 Chinese terminology: 假眼 for observer wards, 真眼 for sentry wards, 肉山/不朽盾 for Roshan/Aegis, 遗迹 for Ancient, and 经济/净资产 for net worth.
- Every \`evidence[].refs\` array MUST contain 1–${MAX_REFS} exact ref strings copied from \`candidate_refs\`, and every clock/number inside \`evidence[].fact\` MUST appear in those cited ref records.

OUTPUT: return ONLY one JSON object (no markdown fences, no extra commentary):
{
  "headline": "One engaging 1-sentence overall recap headline for this team's match",
  "phase_verdicts": [
    {
      "phase": "laning" | "midgame" | "late_fights",
      "phase_summary": "1-2 sentences summarizing how this phase played out for the team",
      "team_shared": false,
      "culprits": [
        {
          "hero": "exact_hero_key_on_audited_side",
          "tag": "2-6 word playful, friendly Dota gameplay label (zero morbid or insulting words)",
          "roast": "1-2 lighthearted, factual sentences grounded in the dossier",
          "evidence": [
            { "refs": ["exact_candidate_ref"], "fact": "Short factual line matching the cited ref" }
          ]
        }
      ],
      "redeemed": [
        {
          "hero": "exact_hero_key_on_audited_side",
          "note": "1 short factual sentence highlighting their steady or clutch play in this phase",
          "could_improve": { "refs": ["exact_candidate_ref"], "fact": "Optional short grounded improvement moment (omit if none)" }
        }
      ]
    }
  ],
  "reversal_arcs": [
    {
      "hero": "exact_hero_key_on_audited_side",
      "from_phase": "laning" | "midgame" | "late_fights",
      "to_phase": "laning" | "midgame" | "late_fights",
      "arc_label": "Short playful contrast title",
      "summary": "1 grounded sentence explaining the turnaround"
    }
  ],
  "blind_spots": ["Honest replay limitation 1", "Honest replay limitation 2"]
}`;
}

/** Replace raw hero/place/ability engine keys in free text with display names; never touches refs. */
function formatProseNames(text, hNames, pNames, aNames = {}) {
  if (typeof text !== 'string' || !text) return '';
  const merged = { ...pNames, ...aNames, ...hNames };
  const keys = Object.keys(merged).filter((k) => merged[k] && merged[k] !== k).sort((a, b) => b.length - a.length);
  let out = stripHandles(text).trim();
  if (keys.length) {
    const re = new RegExp(`(?<![A-Za-z0-9_:])(${keys.join('|')})(?![A-Za-z0-9_:])`, 'g');
    out = out.replace(re, (k) => merged[k]);
  }
  out = normalizeZhHeroMisnames(out, hNames);
  return out.replace(/\s{2,}/g, ' ').trim();
}

/** Drop any sentence that carries a vision claim, blocked tone term, or fails verifyText, preserving clean sentences. */
function cleanSentences(text, sources, lang) {
  if (typeof text !== 'string' || !text.trim()) return { text: '', dropped: 0 };
  const parts = text.split(/(?<=[。！？!?])|(?<=\.)\s+/).map((s) => s.trim()).filter(Boolean);
  const kept = parts.filter((s) => (
    sightClaims(s).length === 0
    && blockedToneTerms(s).length === 0
    && verifyText(s, sources, [], { lang }).ok
  ));
  return { text: kept.join(' ').trim(), dropped: parts.length - kept.length };
}

/**
 * Verify one evidence item `{ refs, fact }` against `candidateRefSet`, `sources`, and `verifyReview`'s
 * strict per-ref moment/number/sight/tone/language checks.
 */
function checkEvidenceItem(ev, ctx) {
  const { sources, candidateRefSet, lang } = ctx;
  const problems = [];
  const rawRefs = Array.isArray(ev?.refs) ? ev.refs.filter((r) => typeof r === 'string') : [];
  const validRefs = [...new Set(rawRefs.filter((r) => candidateRefSet.has(r)))].slice(0, MAX_REFS);
  for (const r of rawRefs) {
    if (!candidateRefSet.has(r)) problems.push({ kind: 'ref', text: r });
  }
  const fact = str(ev?.fact);
  if (!fact) {
    problems.push({ kind: 'missing', text: 'fact' });
    return { ok: false, validRefs, fact: null, problems };
  }
  for (const s of sightClaims(fact)) problems.push({ kind: 'sight', text: s });
  for (const term of blockedToneTerms(fact)) problems.push({ kind: 'tone', text: term });
  if (!validRefs.length) {
    problems.push({ kind: 'ref', text: '(no valid ref)' });
    return { ok: false, validRefs, fact, problems };
  }
  // Reuse `verifyReview`'s exact per-ref evidence verification!
  const synthetic = verifyReview(
    {
      verdict: '',
      findings: [{ title: 't', claim: 'c', fix: '', evidence: [{ refs: validRefs, fact }] }],
    },
    sources,
    [],
    { lang },
  );
  const hardEvProblems = synthetic.problems.filter((p) => !p.soft && p.where === 'finding');
  for (const p of hardEvProblems) {
    if (!problems.some((x) => x.kind === p.kind && x.text === p.text)) {
      problems.push({ kind: p.kind, text: p.text });
    }
  }
  // Also enforce global prose verification on `fact`.
  const proseCheck = verifyText(fact, sources, [], { lang });
  for (const p of proseCheck.problems) {
    if (!problems.some((x) => x.kind === p.kind && x.text === p.text)) {
      problems.push({ kind: p.kind, text: p.text });
    }
  }
  return { ok: problems.length === 0, validRefs, fact, problems };
}

/**
 * Inspect a parsed team-audit LLM JSON object and collect every hard verification problem.
 */
function inspectTeamAudit(parsed, built) {
  const problems = [];
  const sideHeroSet = new Set(built.heroKeys);
  const { sources, lang, candidateRefSet } = built;

  const checkField = (where, text, required = false) => {
    const s = str(text);
    if (!s) {
      if (required) problems.push({ where, kind: 'missing', text: where });
      return;
    }
    for (const sc of sightClaims(s)) problems.push({ where, kind: 'sight', text: sc });
    for (const term of blockedToneTerms(s)) problems.push({ where, kind: 'tone', text: term });
    const v = verifyText(s, sources, [], { lang });
    for (const p of v.problems) {
      if (!problems.some((x) => x.where === where && x.kind === p.kind && x.text === p.text)) {
        problems.push({ where, kind: p.kind, text: p.text });
      }
    }
  };

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [{ where: 'root', kind: 'missing', text: 'invalid_json_object' }];
  }

  checkField('headline', parsed.headline, true);

  const rawPhases = Array.isArray(parsed.phase_verdicts) ? parsed.phase_verdicts : [];
  if (rawPhases.length === 0) {
    problems.push({ where: 'phase_verdicts', kind: 'missing', text: 'empty_phase_verdicts' });
  }

  const byPhase = new Map();
  for (const pv of rawPhases) {
    if (pv && typeof pv === 'object' && TEAM_AUDIT_PHASES.includes(pv.phase)) {
      byPhase.set(pv.phase, pv);
    }
  }

  for (const phaseId of TEAM_AUDIT_PHASES) {
    const dossierPhase = built.dossier.phases[phaseId];
    const pv = byPhase.get(phaseId);
    if (!pv) {
      if (dossierPhase?.status !== 'not_reached') {
        problems.push({ where: `phase.${phaseId}`, kind: 'missing', text: phaseId });
      }
      continue;
    }
    checkField(`phase.${phaseId}.summary`, pv.phase_summary, dossierPhase?.status !== 'not_reached');
    if (dossierPhase?.status === 'not_reached') continue;

    const culprits = Array.isArray(pv.culprits) ? pv.culprits.slice(0, MAX_CULPRITS_PER_PHASE) : [];
    culprits.forEach((c, ci) => {
      const prefix = `phase.${phaseId}.culprit[${ci}]`;
      const hk = typeof c?.hero === 'string' ? c.hero.trim() : '';
      if (!sideHeroSet.has(hk)) {
        problems.push({ where: `${prefix}.hero`, kind: 'hero', text: hk || '(missing)' });
      }
      checkField(`${prefix}.tag`, c?.tag, false);
      checkField(`${prefix}.roast`, c?.roast, true);
      const evs = Array.isArray(c?.evidence) ? c.evidence.slice(0, MAX_EVIDENCE_PER_CULPRIT) : [];
      if (evs.length === 0) {
        problems.push({ where: `${prefix}.evidence`, kind: 'missing', text: 'empty_evidence' });
      }
      evs.forEach((ev, ei) => {
        const res = checkEvidenceItem(ev, { sources, candidateRefSet, lang });
        for (const p of res.problems) {
          problems.push({ where: `${prefix}.evidence[${ei}]`, kind: p.kind, text: p.text });
        }
      });
    });

    const redeemed = Array.isArray(pv.redeemed) ? pv.redeemed.slice(0, MAX_REDEEMED_PER_PHASE) : [];
    redeemed.forEach((r, ri) => {
      const prefix = `phase.${phaseId}.redeemed[${ri}]`;
      const hk = typeof r?.hero === 'string' ? r.hero.trim() : '';
      if (!sideHeroSet.has(hk)) {
        problems.push({ where: `${prefix}.hero`, kind: 'hero', text: hk || '(missing)' });
      }
      checkField(`${prefix}.note`, r?.note, true);
      if (r?.could_improve != null) {
        const res = checkEvidenceItem(r.could_improve, { sources, candidateRefSet, lang });
        for (const p of res.problems) {
          problems.push({ where: `${prefix}.could_improve`, kind: p.kind, text: p.text });
        }
      }
    });
  }

  const arcs = Array.isArray(parsed.reversal_arcs) ? parsed.reversal_arcs.slice(0, MAX_REVERSAL_ARCS) : [];
  arcs.forEach((a, ai) => {
    const prefix = `reversal_arcs[${ai}]`;
    const hk = typeof a?.hero === 'string' ? a.hero.trim() : '';
    if (!sideHeroSet.has(hk)) {
      problems.push({ where: `${prefix}.hero`, kind: 'hero', text: hk || '(missing)' });
    }
    if (!TEAM_AUDIT_PHASES.includes(a?.from_phase) || !TEAM_AUDIT_PHASES.includes(a?.to_phase) || a.from_phase === a.to_phase) {
      problems.push({ where: `${prefix}.phases`, kind: 'phase', text: `${a?.from_phase}->${a?.to_phase}` });
    }
    checkField(`${prefix}.arc_label`, a?.arc_label, false);
    checkField(`${prefix}.summary`, a?.summary, true);
  });

  const blindSpots = Array.isArray(parsed.blind_spots) ? parsed.blind_spots.slice(0, MAX_BLIND_SPOTS) : [];
  blindSpots.forEach((line, bi) => {
    checkField(`blind_spots[${bi}]`, line, false);
  });

  return problems;
}

/**
 * Sanitize and normalize a parsed LLM response into `dota2.ai/team-audit@1`,
 * dropping any remaining unverified claims, vision claims, invalid hero keys, or invalid refs.
 */
function finalizeTeamAudit(parsed, built, tone) {
  const { sources, known, lang, candidateRefSet, heroNames: hNames, placeNames: pNames, abilityNames: aNames = {}, refHeroMap } = built;
  const sideHeroSet = new Set(built.heroKeys);
  const posMap = new Map(built.heroes.map((h) => [h.hero, h.position]));
  let dropped = 0;

  const cleanText = (raw) => {
    const s = str(raw);
    if (!s) return '';
    const cleaned = cleanSentences(s, sources, lang);
    if (cleaned.dropped > 0) dropped += cleaned.dropped;
    return formatProseNames(cleaned.text, hNames, pNames, aNames);
  };

  let headline = cleanText(parsed?.headline);
  if (!headline) {
    headline = FALLBACK_HEADLINE[lang]?.[built.side] ?? FALLBACK_HEADLINE.en[built.side];
  }

  const rawPhases = Array.isArray(parsed?.phase_verdicts) ? parsed.phase_verdicts : [];
  const byPhase = new Map();
  for (const pv of rawPhases) {
    if (pv && typeof pv === 'object' && TEAM_AUDIT_PHASES.includes(pv.phase)) {
      byPhase.set(pv.phase, pv);
    }
  }

  const citedRefs = new Set();
  const phases = TEAM_AUDIT_PHASES.map((phaseId) => {
    const dossierPhase = built.dossier.phases[phaseId];
    const windowStr = dossierPhase?.window ?? '';
    if (dossierPhase?.status === 'not_reached') {
      return {
        phase: phaseId,
        window: windowStr,
        status: 'not_reached',
        phase_summary: NOT_REACHED_SUMMARY[lang] ?? NOT_REACHED_SUMMARY.en,
        team_shared: false,
        culprits: [],
        redeemed: [],
      };
    }

    const pv = byPhase.get(phaseId) ?? {};
    const phaseSummary = cleanText(pv.phase_summary);
    const rawCulprits = Array.isArray(pv.culprits) ? pv.culprits.slice(0, MAX_CULPRITS_PER_PHASE) : [];
    const culprits = [];

    for (const c of rawCulprits) {
      const hk = typeof c?.hero === 'string' ? c.hero.trim() : '';
      if (!sideHeroSet.has(hk)) {
        dropped += 1;
        continue;
      }
      const roast = cleanText(c?.roast);
      if (!roast) {
        dropped += 1;
        continue;
      }
      const rawTag = str(c?.tag);
      let tag = '';
      if (
        rawTag
        && sightClaims(rawTag).length === 0
        && blockedToneTerms(rawTag).length === 0
        && verifyText(rawTag, sources, [], { lang }).ok
      ) {
        tag = formatProseNames(rawTag, hNames, pNames, aNames);
      } else {
        if (rawTag) dropped += 1;
        tag = FALLBACK_TAG[lang] ?? FALLBACK_TAG.en;
      }

      const rawEvs = Array.isArray(c?.evidence) ? c.evidence.slice(0, MAX_EVIDENCE_PER_CULPRIT) : [];
      const evidence = [];
      for (const ev of rawEvs) {
        const checked = checkEvidenceItem(ev, { sources, candidateRefSet, lang });
        if (!checked.ok || !checked.validRefs.length || !checked.fact) {
          dropped += 1;
          continue;
        }
        const at = known.refs.get(checked.validRefs[0])?.at ?? null;
        for (const r of checked.validRefs) citedRefs.add(r);
        evidence.push({
          refs: checked.validRefs,
          ...(at != null ? { clock: traceClock(at) } : {}),
          fact: formatProseNames(checked.fact, hNames, pNames, aNames),
        });
      }

      if (evidence.length === 0) {
        dropped += 1;
        continue;
      }

      culprits.push({
        hero: hk,
        position: posMap.get(hk) ?? null,
        tag,
        roast,
        evidence,
      });
    }

    const rawRedeemed = Array.isArray(pv.redeemed) ? pv.redeemed.slice(0, MAX_REDEEMED_PER_PHASE) : [];
    const redeemed = [];
    for (const r of rawRedeemed) {
      const hk = typeof r?.hero === 'string' ? r.hero.trim() : '';
      if (!sideHeroSet.has(hk)) {
        dropped += 1;
        continue;
      }
      const note = cleanText(r?.note);
      if (!note) {
        dropped += 1;
        continue;
      }
      let couldImprove = null;
      if (r?.could_improve != null) {
        const checked = checkEvidenceItem(r.could_improve, { sources, candidateRefSet, lang });
        if (checked.ok && checked.validRefs.length > 0 && checked.fact) {
          const at = known.refs.get(checked.validRefs[0])?.at ?? null;
          for (const ref of checked.validRefs) citedRefs.add(ref);
          couldImprove = {
            refs: checked.validRefs,
            ...(at != null ? { clock: traceClock(at) } : {}),
            fact: formatProseNames(checked.fact, hNames, pNames, aNames),
          };
        } else {
          dropped += 1;
        }
      }
      redeemed.push({
        hero: hk,
        position: posMap.get(hk) ?? null,
        note,
        ...(couldImprove ? { could_improve: couldImprove } : {}),
      });
    }

    return {
      phase: phaseId,
      window: windowStr,
      status: 'ok',
      phase_summary: phaseSummary,
      team_shared: pv.team_shared === true,
      culprits,
      redeemed,
    };
  });

  const rawArcs = Array.isArray(parsed?.reversal_arcs) ? parsed.reversal_arcs.slice(0, MAX_REVERSAL_ARCS) : [];
  const reversalArcs = [];
  for (const a of rawArcs) {
    const hk = typeof a?.hero === 'string' ? a.hero.trim() : '';
    if (!sideHeroSet.has(hk) || !TEAM_AUDIT_PHASES.includes(a?.from_phase) || !TEAM_AUDIT_PHASES.includes(a?.to_phase) || a.from_phase === a.to_phase) {
      dropped += 1;
      continue;
    }
    const summary = cleanText(a?.summary);
    if (!summary) {
      dropped += 1;
      continue;
    }
    const rawLabel = str(a?.arc_label);
    const arcLabel = rawLabel
      && sightClaims(rawLabel).length === 0
      && blockedToneTerms(rawLabel).length === 0
      && verifyText(rawLabel, sources, [], { lang }).ok
      ? formatProseNames(rawLabel, hNames, pNames, aNames)
      : `${hNames[hk] ?? hk}`;
    reversalArcs.push({
      hero: hk,
      from_phase: a.from_phase,
      to_phase: a.to_phase,
      arc_label: arcLabel,
      summary,
    });
  }

  const rawBlindSpots = Array.isArray(parsed?.blind_spots) ? parsed.blind_spots.slice(0, MAX_BLIND_SPOTS) : [];
  const blindSpots = [];
  for (const line of rawBlindSpots) {
    const s = str(line);
    if (!s) continue;
    const cleaned = cleanText(s);
    if (!cleaned) continue;
    blindSpots.push(cleaned);
  }
  if (blindSpots.length === 0) {
    blindSpots.push(...(DEFAULT_BLIND_SPOTS[lang] ?? DEFAULT_BLIND_SPOTS.en));
  }
  if (built.source_mode === DEGRADED_SOURCE_MODE) {
    for (const line of DEGRADED_BLIND_SPOTS(lang)) {
      if (blindSpots.length >= MAX_BLIND_SPOTS) break;
      if (!blindSpots.includes(line)) blindSpots.push(line);
    }
  }

  // Expose ref -> audited-side hero mapping for every cited ref (plus overview) so EvidenceCard loads cleanly.
  /** @type {Record<string, string>} */
  const refHeroes = {};
  for (const r of citedRefs) {
    refHeroes[r] = refHeroMap[r] ?? built.anchorHero;
  }
  if (built.candidateRefSet.has('overview')) {
    refHeroes.overview = built.anchorHero;
  }

  return {
    audit: {
      schema: TEAM_AUDIT_SCHEMA,
      prompt_version: TEAM_AUDIT_PROMPT_VERSION,
      ...(built.source_mode === DEGRADED_SOURCE_MODE ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
      match_id: built.match_id,
      side: built.side,
      won: built.won,
      duration_sec: built.duration_sec,
      duration_clock: built.duration_clock,
      lang,
      tone,
      headline,
      phases,
      reversal_arcs: reversalArcs,
      blind_spots: blindSpots,
      heroes: built.heroes,
      display_names: hNames,
      ref_heroes: refHeroes,
    },
    dropped,
  };
}

function buildTeamAuditRepairMessage(problems) {
  const summary = problems
    .slice(0, 12)
    .map((p) => `${p.where}:${p.kind}:${p.text}`)
    .join('; ');
  const hasToneIssue = problems.some((p) => p.kind === 'tone');
  const toneHint = hasToneIssue
    ? ' Replace every flagged morbid/funeral, courtroom/criminal, or insulting term with lighthearted, friendly Dota 2 gameplay banter.'
    : '';
  return `These items failed replay verification: ${summary}. Call submit_team_audit (or return ONLY the JSON object with the exact same schema) fixing every flagged item. Keep every clock and number strictly verbatim from the dossier or tool results, cite only exact strings from candidate_refs or tool results whose record contains the stated facts, use only hero keys from audited_hero_keys, and remove any vision/fog-of-war claims.${toneHint}`;
}

/**
 * Run a 3-phase agentic Party Match Recap over a parsed replay trace (or degraded OpenDota match JSON).
 * Allows up to 4 optional drill-down tool inspections (`inspect_fight`, `inspect_death`, `inspect_state`,
 * `mechanics_lookup` — or `inspect_od_ref` + `mechanics_lookup` in degraded mode), streams `tool_start`
 * events via `onEvent`, enforces every fact/ref/no-vision/tone invariant, and runs at most 1 repair round.
 *
 * @param {{ complete: Function, trace?: any, side?: 'radiant' | 'dire' | 'loser', lang?: string, tone?: 'spicy' | 'objective', match?: any, signal?: AbortSignal, onEvent?: (e: any) => void }} opts
 * @returns {Promise<any>}
 */
export async function runTeamAudit({
  complete,
  trace = null,
  side = 'loser',
  lang = 'en',
  tone = 'spicy',
  match = null,
  signal,
  onEvent = () => {},
}) {
  const normTone = TEAM_AUDIT_TONES.includes(tone) ? tone : 'spicy';
  const built = trace
    ? buildTeamPhaseDossier(trace, { side, match, lang })
    : canUseDegradedOpenDota(match)
      ? buildDegradedTeamPhaseDossier(match, { side, lang })
      : { error: 'no_trace' };
  if ('error' in built) {
    return { status: built.error };
  }

  const isDegraded = built.source_mode === DEGRADED_SOURCE_MODE;
  const linkedTrace = trace ? linkHeroNames(trace) : null;
  const sideHeroSet = new Set(built.heroKeys);
  const sources = [...built.sources];
  const candidateRefSet = new Set(built.candidateRefSet);
  const refHeroMap = { ...built.refHeroMap };
  const mergedAbilityNames = { ...built.abilityNames };

  const registerRecord = (rec, ownerHero = built.anchorHero) => {
    if (!rec || typeof rec !== 'object' || rec.error) return;
    sources.push(rec);
    const extraAbilities = abilityNamesIn(rec, built.lang);
    Object.assign(mergedAbilityNames, extraAbilities);
    const addRef = (r) => {
      if (typeof r !== 'string' || !r) return;
      candidateRefSet.add(r);
      if (!refHeroMap[r]) refHeroMap[r] = ownerHeroForRef(r, sideHeroSet, ownerHero);
    };
    if (typeof rec.ref === 'string') addRef(rec.ref);
    if (Array.isArray(rec.fights)) for (const f of rec.fights) if (typeof f?.ref === 'string') addRef(f.ref);
    if (Array.isArray(rec.deaths)) for (const d of rec.deaths) if (typeof d?.ref === 'string') addRef(d.ref);
  };

  const runDrilldownTool = (name, args = {}) => {
    if (name === 'mechanics_lookup') {
      const out = safeRun(() => dispatchMechanicsQuery(args ?? {}, { lang: built.lang }));
      if (out && !out.error) sources.push(out);
      return out ?? { error: 'mechanics_lookup_failed' };
    }
    if (isDegraded) {
      if (name === 'inspect_od_ref') {
        const ref = typeof args?.ref === 'string' ? args.ref.trim() : '';
        if (!ref) return { error: 'missing_ref' };
        const ownerHero = ownerHeroForRef(ref, sideHeroSet, built.anchorHero);
        const got = safeRun(() => resolveDegradedRef(match, ref, { hero: ownerHero, lang: built.lang, includeGaps: true }));
        if (!got?.record) return { error: 'unknown_ref', ref };
        const rec = { ...got.record, ...(got.gaps?.length ? { gaps: got.gaps } : {}) };
        registerRecord(rec, ownerHero);
        return rec;
      }
      return { error: 'unavailable_in_degraded_mode', tool: name };
    }
    if (!linkedTrace) return { error: 'no_trace' };
    if (name === 'inspect_fight') {
      const idx = Number(args?.fight_index);
      if (!Number.isInteger(idx) || idx < 1) return { error: 'invalid_fight_index' };
      const ov = safeRun(() => matchOverview(linkedTrace, {}, { perspective: built.anchorHero, match }));
      const f = Array.isArray(ov?.fights) ? ov.fights.find((x) => x?.ref === `fight:${idx}`) ?? ov.fights[idx - 1] : null;
      if (!f || !Number.isFinite(f.from) || !Number.isFinite(f.to)) return { error: 'fight_not_found', fight_index: idx };
      const rec = safeRun(() => runTraceTool(linkedTrace, 'fight_timeline', { from: f.from, to: f.to }, { perspective: built.anchorHero }));
      if (!rec || rec.error) return rec ?? { error: 'fight_not_found' };
      registerRecord(rec, built.anchorHero);
      return rec;
    }
    if (name === 'inspect_death') {
      const hk = typeof args?.hero === 'string' ? args.hero.trim() : '';
      const idx = Number(args?.index);
      if (!hk || !Number.isInteger(idx) || idx < 1) return { error: 'invalid_death_args' };
      const perspective = sideHeroSet.has(hk) ? hk : built.anchorHero;
      const rec = safeRun(() => runTraceTool(linkedTrace, 'death_context', { hero: hk, index: idx }, { perspective }));
      if (!rec || rec.error) return rec ?? { error: 'death_not_found' };
      registerRecord(rec, perspective);
      return rec;
    }
    if (name === 'inspect_state') {
      const t = Number(args?.t);
      if (!Number.isFinite(t) || t < 0) return { error: 'invalid_time' };
      const hk = typeof args?.hero === 'string' && sideHeroSet.has(args.hero.trim()) ? args.hero.trim() : built.anchorHero;
      const rec = safeRun(() => gameState(linkedTrace, { hero: hk, at: Math.round(t) }, { perspective: hk }));
      if (!rec || rec.error) return rec ?? { error: 'state_not_found' };
      registerRecord(rec, hk);
      return rec;
    }
    return { error: 'unknown_tool', tool: name };
  };

  const payload = {
    ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
    audited_side: built.side,
    won: built.won,
    tone: normTone,
    audited_hero_keys: built.heroKeys,
    hero_names: built.heroNames,
    place_names: built.placeNames,
    ability_names: built.abilityNames,
    candidate_refs: built.candidateRefs,
    dossier: built.dossier,
  };

  const system = teamAuditSystem(built.lang, normTone, built.side, { degraded: isDegraded });
  const initialMessages = [{ role: 'user', content: JSON.stringify(payload) }];
  const toolSpecs = isDegraded ? TEAM_AUDIT_DEGRADED_TOOL_SPECS : TEAM_AUDIT_TOOL_SPECS;

  const interactiveComplete = (opts) => complete({
    ...opts,
    extraBody: opts?.extraBody ?? INTERACTIVE_LLM_PROFILE.extraBody,
    reasoningEffort: opts?.reasoningEffort ?? INTERACTIVE_LLM_PROFILE.reasoningEffort,
  });

  const agentRun = await runAgent({
    complete: interactiveComplete,
    system,
    messages: initialMessages,
    tools: toolSpecs,
    runTool: runDrilldownTool,
    finalTools: [SUBMIT_TEAM_AUDIT_TOOL.name],
    isFinal: (c) => c.name === SUBMIT_TEAM_AUDIT_TOOL.name,
    maxSteps: 6,
    maxToolCalls: 4,
    signal,
    onEvent,
  });

  const stageUsages = [agentRun.usage];
  let totalSteps = agentRun.steps ?? 1;
  let parsed = null;
  let rawAssistantText = agentRun.text ?? '';
  let repairMessages = Array.isArray(agentRun.messages) ? [...agentRun.messages] : [...initialMessages];

  if (agentRun.status === 'final' && agentRun.final && typeof agentRun.final === 'object' && !Array.isArray(agentRun.final)) {
    parsed = agentRun.final;
    rawAssistantText = JSON.stringify(agentRun.final);
  } else if (agentRun.status === 'answered' && typeof agentRun.text === 'string' && agentRun.text.trim()) {
    parsed = parseTranslationJson(agentRun.text);
  } else if (agentRun.status === 'budget' && !signal?.aborted) {
    const wrapMsgs = [
      ...repairMessages,
      { role: 'user', content: 'Tool lookup budget reached. Call submit_team_audit now with the grounded 3-phase Party Match Recap JSON.' },
    ];
    const wrapAcc = createUsageAccumulator();
    const wrapRes = await interactiveComplete({
      system,
      messages: wrapMsgs,
      tools: [SUBMIT_TEAM_AUDIT_TOOL],
      signal,
    });
    wrapAcc.add(wrapRes?.usage);
    stageUsages.push(wrapAcc.snapshot());
    totalSteps += 1;
    const submitCall = Array.isArray(wrapRes?.toolCalls)
      ? wrapRes.toolCalls.find((c) => c.name === SUBMIT_TEAM_AUDIT_TOOL.name && !c.argsError && c.args && typeof c.args === 'object')
      : null;
    if (submitCall) {
      parsed = submitCall.args;
      rawAssistantText = JSON.stringify(submitCall.args);
    } else if (typeof wrapRes?.text === 'string') {
      parsed = parseTranslationJson(wrapRes.text);
      rawAssistantText = wrapRes.text;
    }
    repairMessages = [...wrapMsgs, { role: 'assistant', content: rawAssistantText || '{}' }];
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const usage = mergeUsages(stageUsages);
    return { status: 'failed', reason: 'invalid_response', usage, usage_source: usage.source };
  }

  const runtimeBuilt = {
    ...built,
    abilityNames: mergedAbilityNames,
    sources,
    known: collectFacts(sources),
    candidateRefSet,
    candidateRefs: [...candidateRefSet],
    refHeroMap,
  };

  let problems = inspectTeamAudit(parsed, runtimeBuilt);
  let repaired = false;
  if (problems.length > 0 && !signal?.aborted) {
    repaired = true;
    const repairAcc = createUsageAccumulator();
    // Keep clean assistant text message (no dangling unmatched tool_call_id from final submit_team_audit).
    const baseMsgs = agentRun.status === 'final'
      ? [...repairMessages.slice(0, -1), { role: 'assistant', content: rawAssistantText }]
      : repairMessages;
    const repairPrompt = buildTeamAuditRepairMessage(problems);
    const secondRes = await interactiveComplete({
      system,
      messages: [...baseMsgs, { role: 'user', content: repairPrompt }],
      tools: [SUBMIT_TEAM_AUDIT_TOOL],
      signal,
    });
    repairAcc.add(secondRes?.usage);
    stageUsages.push(repairAcc.snapshot());
    totalSteps += 1;

    const repairedCall = Array.isArray(secondRes?.toolCalls)
      ? secondRes.toolCalls.find((c) => c.name === SUBMIT_TEAM_AUDIT_TOOL.name && !c.argsError && c.args && typeof c.args === 'object')
      : null;
    const repairedParsed = repairedCall
      ? repairedCall.args
      : (typeof secondRes?.text === 'string' ? parseTranslationJson(secondRes.text) : null);
    if (repairedParsed && typeof repairedParsed === 'object' && !Array.isArray(repairedParsed)) {
      parsed = repairedParsed;
      problems = inspectTeamAudit(parsed, runtimeBuilt);
    }
  }

  const usage = mergeUsages(stageUsages);
  const { audit, dropped } = finalizeTeamAudit(parsed, runtimeBuilt, normTone);

  return {
    status: 'ok',
    audit,
    usage,
    usage_source: usage.source,
    steps: totalSteps,
    tool_calls: (agentRun.transcript ?? []).map((t) => ({ name: t.name, args: t.args })),
    verification: {
      repaired,
      dropped,
      remaining_problems: problems.length,
    },
  };
}
