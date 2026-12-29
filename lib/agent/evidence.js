/**
 * Evidence for the reader: the tool record behind a `ref`, recomputed from
 * the trace (never taken from the model), with display names for every hero,
 * item and ability key in it. This is what an evidence card shows, so the
 * reader checks a claim against the record itself.
 */
import { lazyDataJson, lazySet, loadDataJson } from '../data/jsonLoader.js';
import { STATIC_HEROES, HEROES_BY_KEY } from '../../packages/review-engine/src/staticHeroes.js';
import { runTraceTool } from '../../packages/review-engine/src/trace/index.js';
import { heroAbilities, laneReport, lineupTiming, proItemChoices } from './knowledgeTools.js';
import { draftReport } from './draftReport.js';
import { buildCheck, powerSpikes } from './situationTools.js';
import { itemImpact } from './itemImpact.js';
import { placeNames } from './places.js';
import { windowReport } from './windowReport.js';
import { farmReport } from './farmReport.js';
import { fightReport, gameState } from './fightReport.js';
import { siegeReport } from './siegeReport.js';
import { roshanReport } from './roshanReport.js';
import { keyMoments } from './keyMoments.js';
import { wardReport } from './wardReport.js';
import { macroReport } from './macroReport.js';
import { saveReport } from './saveReport.js';
import { checkupForHero } from './benchmarks.js';
import { heroInfo, heroMatchup, itemInfo, patchChanges } from './referenceTools.js';
import { compareHeroes, heroTrack, logRow } from './replayQuery.js';
import { decisionPoints } from './decisionPoints.js';
import { skillBuild } from './skillBuild.js';
import { ultimateOf, ultimatesOf } from './ultimates.js';
import { patchForGame } from './patchData.js';
import { resolveDegradedRef } from './matchJsonAdapter.js';
import { REF_SHAPE } from './refRegistry.js';
import { memoizeReport } from './reportMemo.js';

export { ultimateOf, ultimatesOf, resolveDegradedRef };

const ITEM_NAMES = lazyDataJson('reference/data/names.json', { pick: 'items' });

// By the key a replay uses for the hero, which is not always the internal slug ("queen_of_pain" for queenofpain).
const HERO_BY_SLUG = HEROES_BY_KEY;
// Each hero's own abilities, then those from Aghanim's Shard or Scepter and the innate ones (#495: those had no name).
let _abilityById = null;
const abilityById = () => (_abilityById ??= (() => {
  const ab = loadDataJson('reference/data/abilities.json');
  return new Map([
    ...Object.entries(ab.granted ?? {}).map(([id, { en, zh }]) => [id, { id, en, zh }]),
    ...Object.values(ab.heroes ?? {}).flat().map((a) => [a.id, a]),
  ]);
})());
const REF = REF_SHAPE;
/** Every hero, ability and item name the data has in Chinese: a string that is one of these is a real name, whatever it resembles. */
export const KNOWN_ZH_NAMES = lazySet(() => new Set(
  [...Object.values(STATIC_HEROES).map((h) => h.nameZh), ...abilityById().values()]
    .map((v) => (typeof v === 'string' ? v : v?.zh))
    .concat(Object.values(ITEM_NAMES ?? {}).map((i) => i?.zh))
    .filter(Boolean),
));

/** A tool answer cut down to what its summary ref covers: top-level values and one level of maps, no record lists. */
function summaryOf(result) {
  if (!result) return null;
  return Object.fromEntries(Object.entries(result).filter(([, v]) => !Array.isArray(v)));
}

/** An ability's name in both languages from the ability data, or null: a check is not worded with a made-up name. */
export function abilityName(key) {
  const a = abilityById().get(key);
  return a?.en && a?.zh ? { en: a.en, zh: a.zh } : null;
}

/** Whether the ability data marks this ability as its hero's ultimate. False for a key the data does not hold. */
export const isUltimate = (key) => abilityById().get(key)?.ult === true;

/** States and map actions the engine names itself: not any hero's ability, so not in the ability data. */
const GENERIC = {
  modifier_stunned: { en: 'Stunned', zh: '眩晕', ru: 'Оглушение', es: 'Aturdido' },
  modifier_bashed: { en: 'Bashed', zh: '重击眩晕', ru: 'Баш', es: 'Aturdido (Bash)' },
  modifier_rooted: { en: 'Rooted', zh: '缠绕', ru: 'Оцепенение', es: 'Inmovilizado' },
  modifier_knockback: { en: 'Knocked back', zh: '击退', ru: 'Отталкивание', es: 'Empujado' },
  modifier_black_king_bar_immune: { en: 'Black King Bar', zh: '黑皇杖', ru: 'Black King Bar', es: 'Black King Bar' },
  black_king_bar_immune: { en: 'Black King Bar', zh: '黑皇杖', ru: 'Black King Bar', es: 'Black King Bar' },
  modifier_minotaur_horn_immune: { en: 'Minotaur Horn', zh: '恶牛角', ru: 'Minotaur Horn', es: 'Minotaur Horn' },
  minotaur_horn_immune: { en: 'Minotaur Horn', zh: '恶牛角', ru: 'Minotaur Horn', es: 'Minotaur Horn' },
  ability_capture: { en: 'Capture', zh: '占领', ru: 'Захват', es: 'Capturar' },
  dota_fountain: { en: 'Fountain', zh: '泉水', ru: 'Фонтан', es: 'Fuente' },
};
const HERO_SLUGS = [...HERO_BY_SLUG.keys()].sort((a, b) => b.length - a.length);
/**
 * A readable form of an engine key the data has no name for (an ability of a
 * summoned unit, a hero's side modifier): the key itself without its
 * prefixes, in words. English in either language — a name is not made up.
 * Null when the key is not an ability or modifier key.
 */
export function tidyKey(key) {
  let s = key; let known = false;
  for (const p of ['modifier_', 'ability_', 'item_']) if (s.startsWith(p)) { s = s.slice(p.length); known = true; }
  const owner = HERO_SLUGS.find((h) => s.startsWith(`${h}_`));
  if (owner) { s = s.slice(owner.length + 1); known = true; }
  if (!known || !s) return null;
  return s.split('_').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** Display names for the engine keys found anywhere in `value`: { key: name }. A damage source ("ursa: attacks") is named by its unit. */
export function namesIn(value, lang) {
  const L = lang === 'zh' ? 'zh' : lang === 'ru' ? 'ru' : lang === 'es' ? 'es' : 'en';
  const out = {};
  const see = (s) => {
    if (out[s] !== undefined) return;
    const item = s.replace(/^item_/, '');
    const short = s.replace(/^modifier_/, '');
    if (HERO_BY_SLUG.has(s)) out[s] = L === 'zh' ? HERO_BY_SLUG.get(s).nameZh : HERO_BY_SLUG.get(s).nameEn;
    else if (abilityById().has(s)) out[s] = abilityById().get(s)[L] ?? abilityById().get(s).en;
    else if (abilityById().has(short)) out[s] = abilityById().get(short)[L] ?? abilityById().get(short).en;
    else if (ITEM_NAMES[item]) out[s] = ITEM_NAMES[item][L] ?? ITEM_NAMES[item].en;
    else if (GENERIC[s]) out[s] = GENERIC[s][L] ?? GENERIC[s].en;
    else if (tidyKey(s)) out[s] = tidyKey(s);
  };
  const walk = (v) => {
    if (typeof v === 'string') { if (/^[a-z][a-z0-9_]{1,60}$/.test(v)) see(v); } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (/^[a-z][a-z0-9_]{1,60}$/.test(k) && typeof x === 'number') see(k);
      else if (typeof x === 'number' && /^[a-z][a-z0-9_]{1,60}(\+[a-z][a-z0-9_]{1,60})+$/.test(k)) k.split('+').forEach(see);
      else if (typeof x === 'number' && /^[a-z][a-z0-9_]{1,60}: /.test(k)) see(k.slice(0, k.indexOf(':')));
      walk(x);
    }
  };
  walk(value);
  return out;
}

// Shared by live evidence and the localized baseline snapshot.
export function lanePlaces(record) {
  return [
    ...(record.how_the_lane_went?.my_rotations_before_10_00?.trips ?? []).map(x => x.destination_region),
    ...(record.my_deaths_before_10_00 ?? []).map(d => d.last_alive_sample?.region),
  ];
}

/**
 * The record a ref points at, told from `hero`'s side, or null.
 * @param {any} trace
 * @param {string} ref
 * @param {{ hero: string, lang?: string, match?: any, bracketData?: any, benchmarkTable?: any, includeGaps?: boolean }} o
 * @returns {{ ref: string, kind: string, record: any, subject_side?: 'me' | 'ally' | 'enemy' | null, gaps?: any[], names: Record<string, string> } | null}
 */
export function resolveRef(trace, ref, { hero, lang = 'en', match = null, bracketData, benchmarkTable, includeGaps = false }) {
  if (typeof ref !== 'string' || !REF.test(ref)) return null;
  if (ref.startsWith('od:') || (!trace && match)) {
    return match ? resolveDegradedRef(match, ref, { hero, lang, includeGaps }) : null;
  }
  if (!trace) return null;
  const pd = patchForGame(trace?.match_id, match);
  const ctx = {
    match,
    perspective: hero,
    lang,
    ultimateOf,
    ultimatesOf,
    patchItems: pd.items,
    ...(bracketData ? { bracketData } : {}),
    ...(benchmarkTable !== undefined ? { benchmarkTable } : {}),
  };
  const [kind, a, b, c] = ref.split(':');
  const run = (name, args) => {
    const r = memoizeReport(trace, `trace:${name}`, args, ctx, () => runTraceTool(trace, name, args, ctx));
    return r?.error ? null : r;
  };
  const memo = (name, args, fn, callCtx = ctx) => memoizeReport(trace, name, args, callCtx, fn);
  let record = null;
  let parentGaps = null;
  const fromParent = (parent, pickRec) => {
    if (!parent || parent.error) return null;
    if (Array.isArray(parent.gaps)) parentGaps = parent.gaps;
    return pickRec(parent);
  };
  if (kind === 'overview' && a === undefined) record = run('match_overview', {});
  else if (kind === 'fight') record = fromParent(run('match_overview', {}), (r) => r.fights.find((f) => f.ref === ref) ?? null);
  else if (kind === 'building') record = fromParent(run('match_overview', {}), (r) => r.buildings.find((x) => x.ref === ref) ?? null);
  else if (kind === 'death' && /^\d{1,3}$/.test(b ?? '') && (c === undefined || /^w\d{1,2}$/.test(c))) record = fromParent(run('death_context', { hero: a, index: Number(b), ...(c ? { window: Number(c.slice(1)) } : {}) }), (r) => r.deaths[0] ?? null);
  else if (kind === 'resurrection' && /^\d{1,3}$/.test(b ?? '') && c === undefined) record = fromParent(run('death_context', { hero: a }), (r) => r.resurrections?.find((x) => x.ref === ref) ?? null);
  else if (kind === 'cast' && b) record = fromParent(run('ability_audit', { hero: a, ability: b }), (r) => r.casts?.find((x) => x.ref === ref) ?? null);
  else if (kind === 'immune') {
    // The ref says which ability was watched, if any ("immune:<hero>:<n>:<watch hero>-<ability>"): resolve the same one.
    const w = typeof c === 'string' ? c.match(/^([a-z_]+)-([a-z0-9_]+)$/) : null;
    if (c !== undefined && !w) return null;
    record = fromParent(run('immunity_windows', { hero: a, ...(w ? { watch_hero: w[1], watch_ability: w[2] } : {}) }), (r) => r.windows.find((x) => x.ref === ref) ?? null);
  } else if (kind === 'timeline' && /^-?\d{1,5}-\d{1,5}$/.test(a ?? '')) { const m = a.match(/^(-?\d+)-(\d+)$/); record = run('fight_timeline', { from: Number(m[1]), to: Number(m[2]) }); } else if (kind === 'item' && b) record = fromParent(run('item_timeline', { hero: a }), (r) => r.items.find((x) => x.ref === ref) ?? r.consumed_upgrades?.find((x) => x.ref === ref) ?? null);
  else if (kind === 'abilities') { const r = memo('hero_abilities', { hero: a }, () => heroAbilities(trace, { hero: a }, ctx)); record = r.error ? null : r; } else if (kind === 'skill_build' && a && b === undefined) { const r = memo('skill_build', { hero: a }, () => skillBuild(trace, { hero: a }, ctx)); record = r.error ? null : r; } else if (kind === 'pro_items') { const r = memo('pro_items', { hero: a }, () => proItemChoices(trace, { hero: a }, ctx)); record = r.error ? null : r; }
  else if (kind === 'lane' && b === undefined) { const r = memo('lane_report', { hero: a }, () => laneReport(trace, { hero: a }, ctx)); record = r.error ? null : r; }
  else if (kind === 'draft' && a && b === undefined) { const r = memo('draft_report', { hero: a }, () => draftReport(trace, { hero: a }, ctx)); record = r.error ? null : r; }
  else if (kind === 'lineup_timing' && a === undefined) record = memo('lineup_timing', {}, () => lineupTiming(trace, {}, ctx));
  else if (kind === 'build' && a && c === undefined) { const args = { hero: a, ...(b ? { killer: b } : {}) }; const r = memo('build_check', args, () => buildCheck(trace, args, ctx)); record = r.error ? null : r; }
  else if (kind === 'item_impact' && a && b === undefined) { const r = memo('item_impact', { hero: a }, () => itemImpact(trace, { hero: a }, ctx)); record = r.error ? null : r; }
  else if (kind === 'spikes' && a && b === undefined) { const r = memo('power_spikes', { hero: a }, () => powerSpikes(trace, { hero: a }, ctx)); record = r.error ? null : r; }
  else if (kind === 'farm' && a && (b === undefined || /^[wbi]?\d{1,2}$/.test(b)) && c === undefined) {
    // Told from the hero in the ref: the summary, a stretch (farm:<hero>:<n>), a window (…:w<n>), a building (…:b<n>), or an idle stretch (…:i<n>).
    record = fromParent(memo('farm_report', { hero: a }, () => farmReport(trace, { hero: a }, ctx)), (r) => (b === undefined ? summaryOf(r) : [...(r.stretches ?? []), ...(r.windows ?? []), ...(r.buildings_your_team_took ?? []), ...(r.my_idle_stretches_after_10_00?.longest_stretches ?? [])].find((x) => x.ref === ref) ?? null));
  } else if (kind === 'window' && a && (b === undefined || /^\d{1,2}$/.test(b)) && c === undefined) {
    // The whole game's lead (the summary) or one window, told from the hero in the ref: the same game read
    // from the other side is another record.
    record = fromParent(memo('window_report', { hero: a }, () => windowReport(trace, { hero: a }, ctx)), (r) => (b === undefined ? summaryOf(r) : (r.windows ?? []).find((w) => w.ref === ref) ?? null));
  } else if (kind === 'fights' && a && (b === undefined || /^\d{1,2}$/.test(b)) && c === undefined) {
    // Every fight read from the state before it, told from the hero in the ref: the totals, or one fight.
    record = fromParent(memo('fight_report', { hero: a }, () => fightReport(trace, { hero: a }, ctx)), (r) => (b === undefined ? summaryOf(r) : (r.fights ?? []).find((f) => f.ref === ref) ?? null));
  } else if (kind === 'sieges' && a && (b === undefined || /^\d{1,3}$/.test(b)) && c === undefined) {
    // Every push on a building, told from the hero in the ref: the totals, or one push.
    record = fromParent(memo('siege_report', { hero: a }, () => siegeReport(trace, { hero: a }), { perspective: a }), (r) => (b === undefined ? summaryOf(r) : (r.pushes ?? []).find((p) => p.ref === ref) ?? null));
  } else if (kind === 'decision' && a && (b === undefined || /^\d{1,3}$/.test(b)) && c === undefined) {
    // The moments a side had a choice, told from the hero in the ref: the totals, or one moment.
    record = fromParent(memo('decision_points', { hero: a }, () => decisionPoints(trace, { hero: a }, ctx)), (r) => (b === undefined ? summaryOf(r) : (r.points ?? []).find((x) => x.ref === ref) ?? null));
  } else if (kind === 'saves' && a && (b === undefined || /^\d{1,3}$/.test(b)) && c === undefined) {
    // What the hero in the ref used on allies: the counts, or one use (saves:<hero>:<n>).
    record = fromParent(memo('save_report', { hero: a }, () => saveReport(trace, { hero: a }), { perspective: a }), (r) => (b === undefined ? summaryOf(r) : (r.given ?? []).find((x) => x.ref === ref) ?? null));
  } else if (kind === 'wards' && a && (b === undefined || /^\d{1,3}$/.test(b)) && c === undefined) {
    // The wards the hero in the ref placed and killed: the counts, or one placement (wards:<hero>:<n>).
    record = fromParent(memo('ward_report', { hero: a }, () => wardReport(trace, { hero: a }), { perspective: a }), (r) => (b === undefined ? summaryOf(r) : (r.placements ?? []).find((x) => x.ref === ref) ?? null));
  } else if (kind === 'macro' && a && (b === undefined || ((b === 'smoke' || b === 'bb' || b === 'rune' || b === 'ld' || b === 'bbdrain' || b === 'glyph' || b === 'scan' || b === 'wisdom' || b === 'tp') && /^\d{1,3}$/.test(c ?? '')))) {
    // Team smokes, power-rune activations, buybacks, late deaths, pre-death buyback drains, glyphs, scans, wisdom shrines & interrupted TPs: summary (`macro:<hero>`) or child event.
    record = fromParent(memo('macro_report', { hero: a }, () => macroReport(trace, { hero: a }, ctx)), (r) => {
      const list = b === 'smoke' ? r.smokes
        : b === 'bb' ? r.buybacks
          : b === 'rune' ? r.runes
            : b === 'ld' ? r.my_late_deaths_after_30_00
              : b === 'bbdrain' ? r.pre_death_buyback_drains
                : b === 'glyph' ? r.glyphs
                  : b === 'scan' ? r.scans
                    : b === 'wisdom' ? r.wisdom_xp_grants
                      : b === 'tp' ? r.interrupted_tps
                        : null;
      return b === undefined ? summaryOf(r) : (list ?? []).find((x) => x.ref === ref) ?? null;
    });
  } else if (kind === 'log' && a && /^\d{1,6}$/.test(b ?? '') && c === undefined) {
    // One row of the replay's log (replayQuery.js).
    record = logRow(trace, a, Number(b), ctx);
  } else if ((kind === 'distance' || kind === 'compare') && /^\d{1,5}-\d{1,5}$/.test(c ?? '')) {
    const [from, to] = c.split('-').map(Number);
    const cmp = compareHeroes(trace, { mode:kind, hero:a, against:b, from, to }, ctx);
    record = cmp.ref === ref ? cmp : null;
  } else if (kind === 'track' && a && /^-?\d{1,5}$/.test(b ?? '') && /^-?\d{1,5}$/.test(c ?? '')) {
    const r = heroTrack(trace, { hero: a, from: Number(b), to: Number(c) });
    record = r.error ? null : r;
  } else if (kind === 'item_info' && a && b === undefined) {
    // Knowledge, not the replay: what an item is on this game's patch (referenceTools.js).
    const r = itemInfo(trace, { item: a }, ctx);
    record = r.error ? null : r;
  } else if (kind === 'hero_info' && a && b === undefined) {
    const r = heroInfo(trace, { hero: a }, ctx);
    record = r.error ? null : r;
  } else if (kind === 'matchup' && a && b && c === undefined) {
    const r = heroMatchup(trace, { hero: a, against: b }, ctx);
    record = r.error ? null : r;
  } else if (kind === 'patch_notes' && a && b === undefined) {
    // A hero or an item: the notes of either (a key is never both).
    const r = patchChanges(trace, heroInfo(trace, { hero: a }, ctx).error ? { item: a } : { hero: a }, ctx);
    record = r.error ? null : r;
  } else if (kind === 'benchmark' && a && b === undefined) {
    const r = memo('checkup_benchmark', { hero: a }, () => checkupForHero(trace, { hero: a }, ctx));
    record = r?.error ? null : r;
  } else if (kind === 'moments' && a && b === undefined) {
    // The fights that moved the chance most, told from the hero in the ref: the totals and the stretch (the fights themselves are fight:N).
    record = fromParent(memo('key_moments', { hero: a }, () => keyMoments(trace, { hero: a }, { match }), { match, perspective: a }), summaryOf);
  } else if (kind === 'roshan' && a && (b === undefined || /^t?\d{1,2}$/.test(b)) && c === undefined) {
    // Every Roshan, told from the hero in the ref: the totals, one take, or one Tormentor kill (`t<n>`).
    record = fromParent(memo('roshan_report', { hero: a }, () => roshanReport(trace, { hero: a }), { perspective: a }), (r) => (b === undefined ? summaryOf(r) : (b.startsWith('t') ? r.tormentors ?? [] : r.takes ?? []).find((x) => x.ref === ref) ?? null));
  } else if (kind === 'state' && a && /^-?\d{1,5}$/.test(b ?? '') && c === undefined) {
    // Before the horn too (a trace keeps pre-horn seconds, as negative game times).
    const r = gameState(trace, { hero: a, at: Number(b) }, ctx);
    record = r.error ? null : r;
  } else if (kind === 'tempo' && b === undefined) record = fromParent(run('tempo_report', { hero: a }), summaryOf);
  else if (kind === 'phase' && /^\d{1,2}$/.test(b ?? '') && c === undefined) record = fromParent(run('tempo_report', { hero: a }), (r) => r.phases.find((x) => x.ref === ref) ?? null);
  else if (kind === 'audit' && b) record = fromParent(run('ability_audit', { hero: a, ability: b }), summaryOf);
  else if (kind === 'deaths' && (b === undefined || /^w\d{1,2}$/.test(b))) // No index: a hero who never died still has a summary (every count zero), which is what a next-game check reads.
  record = fromParent(run('death_context', { hero: a, ...(b ? { window: Number(b.slice(1)) } : {}), include_legacy_habit_counts: true }), summaryOf);
  else if (kind === 'immunity') record = fromParent(run('immunity_windows', { ...(a === 'radiant' || a === 'dire' || a === 'my_team' || a === 'enemy' ? { team: a } : a === 'all' ? {} : { hero: a }), ...(b && c ? { watch_hero: b, watch_ability: c } : {}) }), summaryOf);
  if (!record || record.ref !== ref) return null;
  const { tool, gaps, ...rest } = record;
  const resolvedGaps = Array.isArray(gaps) ? gaps : Array.isArray(parentGaps) ? parentGaps : null;
  // A stretch of the game names the places the hero spent it in: those are the tools' region keys, named like any other key.
  // So do a fight's and a moment's records: where each hero not in it, or at that second, stood.
  const places = kind === 'phase' || kind === 'fights' || kind === 'state' || kind === 'sieges' || kind === 'death' || kind === 'resurrection' || kind === 'roshan' || kind === 'decision' || kind === 'lane' || kind === 'wards' || kind === 'farm' || kind === 'macro' || kind === 'log' || kind === 'track' ? placeNames(lang) : null;
  const placed = kind === 'phase' ? (rest.hero_most_time_in ?? []).map((x) => x.place)
    : kind === 'fights' ? [rest.my_team, rest.enemy].flatMap((s) => (s?.not_in_it ?? []).map((x) => x.place))
      : kind === 'state' ? [rest.my_team, rest.enemy].flatMap((s) => (s?.heroes ?? []).map((x) => x.place))
        : kind === 'sieges' ? [...(rest.pushing_side_not_hitting ?? []), ...(rest.owners_not_near ?? []), ...(rest.me_when_it_fell ? [rest.me_when_it_fell] : [])].map((x) => x.place)
          : kind === 'death' ? [...(rest.attackers_arrived_after_window_start ?? []).map((x) => x.place_at_window_start), ...(rest.movement_context?.waypoints ?? []).map((x) => x.place)]
            : kind === 'resurrection' ? [rest.at?.region]
              : kind === 'roshan' ? [rest.place, ...(rest.attempt?.other_side_when_it_began ?? []).map((x) => x.place)]
                : kind === 'decision' ? [rest.my_place]
                  : kind === 'wards' ? [rest.place]
                    : kind === 'lane' ? lanePlaces(rest)
                      : kind === 'farm' ? [rest.dominant_region]
                        : kind === 'macro' ? [rest.region, rest.start_place, rest.end_place, rest.from_place]
                          : kind === 'log' ? [rest.region]
                          : kind === 'track' ? (rest.seconds ?? []).map((x) => x.place) : [];
  // A fight, push or cast can deliberately be about another player. Keep its record
  // identical to the model's lookup and identify the viewpoint for display.
  const hasSubject = kind === 'cast' || (b && a !== hero &&
    (kind === 'fights' || kind === 'sieges' || (kind === 'farm' && /^b\d+$/.test(b))));
  const teamOf = key => trace.heroes?.find(h => h.key === key)?.team;
  const side = a === hero ? 'me' : hasSubject && [2, 3].includes(teamOf(a)) && [2, 3].includes(teamOf(hero))
    ? teamOf(a) === teamOf(hero) ? 'ally' : 'enemy' : null;
  return {
    ref,
    kind,
    record: rest,
    ...(hasSubject ? { subject_side: side } : {}),
    ...(includeGaps && resolvedGaps?.length ? { gaps: resolvedGaps } : {}),
    names: { ...namesIn(kind === 'cast' ? [rest, a, b, a+'_'+b] : rest, lang), ...(places ? Object.fromEntries(placed.filter(Boolean).map((p) => [p, places[p] ?? p])) : {}) },
  };
}
