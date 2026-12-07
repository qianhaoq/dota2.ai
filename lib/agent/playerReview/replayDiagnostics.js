/**
 * Pure deterministic in-game causal replay diagnostics (`dota2.ai/player-replay-diagnostics@1`).
 *
 * Extracts role-isolated (Core vs Support) upstream in-game causes from up to 10 already-cached
 * 1 Hz replay traces — plus optional best-effort OpenDota `match_detail` rows when < 3 cached
 * replays exist. Zero network calls, zero LLM calls, zero server PII storage (ADR-003).
 *
 * Repository invariants enforced:
 * - Unknown is not false: every metric aggregates ONLY over games whose source fields are present
 *   and complete; missing trace arrays (`controls`, `items`, `buybacks`, `damage`, `deaths`) stay
 *   `null` with explicit `gaps`, never `0` or `false`.
 * - Role isolation: Core (Pos 1–3) and Support (Pos 4–5) are never pooled into a misleading
 *   win-vs-loss delta; games with unknown role stay excluded from role buckets.
 * - Causal facts only (#405): reports neutral in-game mechanics, death contexts, item timing
 *   deltas vs STRATZ hero×position medians, and objective/buyback discipline without hardcoded
 *   blame verdicts.
 */
import {
  deathContext,
  itemTimeline,
  linkHeroNames,
  realDeaths,
} from '../../../packages/review-engine/src/trace/index.js';
import { HEROES_BY_KEY, getStaticHero } from '../../../packages/review-engine/src/staticHeroes.js';
import { lazyDataJson } from '../../data/jsonLoader.js';
import { ALWAYS_KEY_ITEMS, KEY_ITEM_MIN_COST } from '../../data/reference/knowledge.js';
import { checkupForHero, loadDefaultBenchmarks } from '../benchmarks.js';
import { deathOverview } from '../deathOverview.js';
import { decisionPoints } from '../decisionPoints.js';
import { farmReport } from '../farmReport.js';
import { fightReport } from '../fightReport.js';
import { laneReport } from '../knowledgeTools.js';
import { LATE_DEATH_MIN_SEC, macroReport } from '../macroReport.js';
import { classifyTrendMatchMode, inferRoleGroup } from '../playerTrends.js';
import { isBigItemIn, patchForGame } from '../patchData.js';
import { roleFromReplay } from '../roleFromReplay.js';
import { inferRoles } from '../scoreboard.js';

export const PLAYER_REPLAY_DIAGNOSTICS_SCHEMA = 'dota2.ai/player-replay-diagnostics@1';
export const MAX_DIAGNOSTIC_REPLAYS = 10;
export const MAX_DETAIL_ONLY_MATCHES = 4;

const ITEM_NAMES = lazyDataJson('reference/data/names.json', { pick: 'items' });

const DEFENSIVE_ACTIVE_ITEMS = new Set([
  'black_king_bar',
  'force_staff',
  'hurricane_pike',
  'cyclone',
  'wind_waker',
  'ghost',
  'ethereal_blade',
  'glimmer_cape',
  'manta',
  'satanic',
  'blade_mail',
  'lotus_orb',
  'guardian_greaves',
  'mekansm',
  'shivas_guard',
  'crimson_guard',
  'pipe',
  'magic_wand',
  'magic_stick',
  'holy_locket',
  'pavise',
  'solar_crest',
  'cheese',
  'minotaur_horn',
]);

const UNBLOCKED_UNUSED_MIN_SEC = 1.5;
const DEFICIT_FIGHT_GOLD_THRESHOLD = -5000;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const meanOf = (arr) => (arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : null);
const medianOf = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function bucketLaneResult(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (s === 'won' || s === 'won big') return 'won';
  if (s === 'even') return 'even';
  if (s === 'lost' || s === 'lost badly') return 'lost';
  return null;
}

function mergeDtIntervals(intervals) {
  if (!Array.isArray(intervals) || !intervals.length) return [];
  const clean = [];
  for (const iv of intervals) {
    if (!iv || !isNum(iv.from_dt) || !isNum(iv.to_dt) || iv.to_dt <= iv.from_dt) continue;
    clean.push([iv.from_dt, iv.to_dt]);
  }
  if (!clean.length) return [];
  clean.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [clean[0]];
  for (let i = 1; i < clean.length; i += 1) {
    const prev = merged[merged.length - 1];
    if (clean[i][0] <= prev[1] + 1e-6) prev[1] = Math.max(prev[1], clean[i][1]);
    else merged.push(clean[i]);
  }
  return merged.map(([from_dt, to_dt]) => ({ from_dt, to_dt }));
}

function unblockedSecOverIntervals(startDt, intervals) {
  if (!isNum(startDt) || startDt > 0 || !Array.isArray(intervals)) return null;
  let blocked = 0;
  for (const iv of mergeDtIntervals(intervals)) {
    const ovFrom = Math.max(iv.from_dt, startDt);
    const ovTo = Math.min(iv.to_dt, 0);
    if (ovTo > ovFrom) blocked += ovTo - ovFrom;
  }
  return round1(Math.max(0, -startDt - blocked));
}

/**
 * Lower-bound item-unblocked seconds for one death record from `deathContext`.
 * Mirrors `unblocked_seconds_from_first_damage.min` using item-specific control intervals
 * (`item_blocked_intervals`: includes `muted`, `stunned`, `hexed`, `taunted`; excludes
 * `silenced`/`rooted`) over the conservative `[first_hero_damage_dt + 1, 0]` bucket, falling back
 * to `lethal_drop.unblocked_item_seconds.min` on non-hero deaths (when `first_hero_damage_dt` is
 * null). Returns `null` whenever control windows are unobserved or unmeasurable.
 */
function itemUnblockedMinFromDeath(d) {
  if (
    isNum(d?.unblocked_seconds_from_first_damage?.min)
    && Array.isArray(d?.item_blocked_intervals)
    && isNum(d?.first_hero_damage_dt)
    && isNum(d?.continuous_item_block_to_death_seconds)
  ) {
    const startDt = Math.min(0, d.first_hero_damage_dt + 1);
    return unblockedSecOverIntervals(startDt, d.item_blocked_intervals);
  }
  if (d?.non_hero_death_without_enemy_hero_damage === true && isNum(d?.lethal_drop?.unblocked_item_seconds?.min)) {
    return d.lethal_drop.unblocked_item_seconds.min;
  }
  return null;
}

function spellUnblockedMinFromDeath(d) {
  if (isNum(d?.unblocked_seconds_from_first_damage?.min)) {
    return d.unblocked_seconds_from_first_damage.min;
  }
  if (d?.non_hero_death_without_enemy_hero_damage === true && isNum(d?.lethal_drop?.unblocked_spell_seconds?.min)) {
    return d.lethal_drop.unblocked_spell_seconds.min;
  }
  return null;
}

/**
 * Lower-bound unblocked seconds for root-blocked mobility spells (`blocked_by_root: true`).
 * Combines `spell_blocked_intervals` with actual `rooted` intervals from `control_intervals`;
 * when the hero was never rooted in the death window, equals `spellUnblockedMinFromDeath(d)`
 * so unrooted escapes like Anti-Mage Blink are never hidden.
 */
function spellAndRootUnblockedMinFromDeath(d, spellUnblockedMin) {
  if (spellUnblockedMin == null || !Array.isArray(d?.control_intervals)) return null;
  const rootIntervals = d.control_intervals.filter((iv) => iv?.kind === 'rooted');
  if (rootIntervals.length === 0) return spellUnblockedMin;
  const combined = [...(Array.isArray(d?.spell_blocked_intervals) ? d.spell_blocked_intervals : []), ...rootIntervals];
  if (isNum(d?.unblocked_seconds_from_first_damage?.min) && isNum(d?.first_hero_damage_dt)) {
    const startDt = Math.min(0, d.first_hero_damage_dt + 1);
    return unblockedSecOverIntervals(startDt, combined);
  }
  if (d?.non_hero_death_without_enemy_hero_damage === true && isNum(d?.lethal_drop?.from_dt)) {
    const startDt = Math.min(0, d.lethal_drop.from_dt + 1);
    return unblockedSecOverIntervals(startDt, combined);
  }
  return null;
}

function itemIdToKey(itemId) {
  if (!Number.isInteger(itemId) || itemId <= 0) return null;
  for (const [key, meta] of Object.entries(ITEM_NAMES ?? {})) {
    if (meta && meta.id === itemId) return key;
  }
  return null;
}

/**
 * Extract compact, strictly causal in-game facts from ONE cached 1 Hz replay trace.
 * Reuses existing single-match reports without duplicating replay parsing rules.
 */
export function extractReplayGameDiagnostics(entry, { won = null, benchmarkTable = undefined } = {}) {
  if (!entry?.trace || typeof entry.hero !== 'string') return null;
  const trace = linkHeroNames(entry.trace);
  const hero = entry.hero;
  const heroIdx = Array.isArray(trace.heroes) ? trace.heroes.findIndex((h) => h.key === hero) : -1;
  if (heroIdx < 0) return null;

  const match = entry.match ?? null;
  const matchId = Number(entry.match_id) || Number(trace.match_id) || 0;
  const endSec = isNum(trace.t0) && isNum(trace.n) ? trace.t0 + trace.n - 1 : 0;
  const durationMin = endSec > 0 ? round1(endSec / 60) : (isNum(match?.duration) && match.duration > 0 ? round1(match.duration / 60) : null);

  const role = roleFromReplay(trace, hero, match);
  let roleGroup = role?.kind === 'core' || role?.kind === 'support' ? role.kind : null;
  const rolePos = Number.isInteger(role?.pos) && role.pos >= 1 && role.pos <= 5 ? role.pos : null;
  if (roleGroup == null && match && Array.isArray(match.players) && match.players.length === 10) {
    roleGroup = inferRoleGroup(trace, hero, match);
  }

  const pd = patchForGame(matchId, match);
  const patch = pd?.exact && typeof pd.name === 'string' ? pd.name : (typeof pd?.name === 'string' ? pd.name : null);

  // Determine win/loss from caller or match record (Unknown != false).
  let gameWon = typeof won === 'boolean' ? won : null;
  if (gameWon == null && typeof match?.radiant_win === 'boolean') {
    const team = trace.heroes[heroIdx]?.team;
    if (team === 2 || team === 3) gameWon = (team === 2) === match.radiant_win;
  }

  // 1. Laning (0-10:00)
  let laneResult = null;
  let laneResultRaw = null;
  let lh10 = null;
  let dn10 = null;
  let deathsBefore10 = null;
  let laneEfficiencyPct = null;
  if (endSec >= 600) {
    const lr = laneReport(trace, { hero }, { match });
    if (lr && !lr.error) {
      laneResultRaw = typeof lr.lane_result === 'string' ? lr.lane_result : null;
      laneResult = bucketLaneResult(laneResultRaw);
      const lh = lr.last_hits_at_10_00?.[hero];
      if (isNum(lh)) lh10 = lh;
      const dn = lr.denies_at_10_00?.[hero];
      if (isNum(dn)) dn10 = dn;
      if (isNum(lr.my_deaths_before_10_00_total)) deathsBefore10 = lr.my_deaths_before_10_00_total;
      if (isNum(lr.lane_efficiency_pct)) laneEfficiencyPct = lr.lane_efficiency_pct;
    }
    if (deathsBefore10 == null && Array.isArray(trace.deaths)) {
      const myNpc = trace.names?.indexOf(trace.heroes[heroIdx].npc) ?? -1;
      if (myNpc >= 0) deathsBefore10 = realDeaths(trace).filter((d) => d[1] === myNpc && d[0] < 600).length;
    }
  }

  // 2. Mid-game farm tempo (10-20m CS/min + idle + lane share)
  let csPerMin10To20 = null;
  let idle10To20 = null;
  let idleAfter10 = null;
  let laneGoldShareAfter10 = null;
  if (Array.isArray(trace.states) && trace.states.length > heroIdx && Array.isArray(trace.buildings) && Array.isArray(trace.deaths)) {
    const fr = farmReport(trace, { hero }, { match });
    if (fr && !fr.error) {
      const s10To20 = Array.isArray(fr.stretches) ? fr.stretches.find((s) => s.from === 600 && s.to === 1200) : null;
      if (isNum(s10To20?.my_idle_seconds_25s_plus)) idle10To20 = s10To20.my_idle_seconds_25s_plus;
      if (isNum(fr.my_idle_stretches_after_10_00?.total_seconds)) idleAfter10 = fr.my_idle_stretches_after_10_00.total_seconds;
      if (isNum(fr.my_farm_gold_split_after_10_00?.lane_share_pct)) {
        laneGoldShareAfter10 = round2(fr.my_farm_gold_split_after_10_00.lane_share_pct / 100);
      }
      if (Array.isArray(fr.cs_per_min_by_5m)) {
        const midBins = fr.cs_per_min_by_5m.filter((b) => {
          if (!isNum(b?.cs_per_min)) return false;
          if (b?.from_min === 10 || b?.from_min === 15) return true;
          const m = typeof b?.clock === 'string' ? /^(\d+):00[-–](\d+):00$/.exec(b.clock.trim()) : null;
          if (!m) return false;
          const startMin = Number(m[1]);
          const endMin = Number(m[2]);
          return (startMin === 10 && endMin === 15) || (startMin === 15 && endMin === 20);
        });
        if (midBins.length > 0) csPerMin10To20 = round1(meanOf(midBins.map((b) => b.cs_per_min)));
      }
    }
  }

  // 3. Benchmarks & STRATZ hero×position item timings
  const table = benchmarkTable !== undefined ? benchmarkTable : loadDefaultBenchmarks();
  const checkup = checkupForHero(trace, { hero }, { match, benchmarkTable: table });
  let lh10BenchP50 = null;
  let lh10Band = null;
  let firstBigItemMin = null;
  let stratzMatched = [];
  let stratzUnbuilt = [];
  let stratzScope = null;
  if (checkup && !checkup.error) {
    const lhMetric = Array.isArray(checkup.metrics) ? checkup.metrics.find((m) => m?.key === 'lh_10m') : null;
    if (isNum(lhMetric?.benchmark?.p50)) lh10BenchP50 = lhMetric.benchmark.p50;
    if (typeof lhMetric?.band === 'string') lh10Band = lhMetric.band;
    const fbiMetric = Array.isArray(checkup.metrics) ? checkup.metrics.find((m) => m?.key === 'first_big_item_min') : null;
    if (isNum(fbiMetric?.value)) firstBigItemMin = fbiMetric.value;
    const st = checkup.player_item_timings_vs_stratz;
    if (st && typeof st === 'object') {
      stratzScope = st.scope ?? null;
      stratzMatched = (Array.isArray(st.matched_built) ? st.matched_built : []).map((it) => ({
        item: it.item,
        minute: it.player_minute,
        ...(isNum(it.median_minute) ? { stratz_median_min: it.median_minute } : {}),
        ...(isNum(it.delta_minutes) ? { delta_min: it.delta_minutes } : {}),
      }));
      stratzUnbuilt = (Array.isArray(st.notable_unbuilt) ? st.notable_unbuilt : []).map((it) => ({
        item: it.item,
        ...(isNum(it.median_minute) ? { stratz_median_min: it.median_minute } : {}),
        ...(isNum(it.share_of_public_games) ? { share_pct: Math.round(it.share_of_public_games * 100) } : {}),
        ...(isNum(it.win_rate) ? { win_rate_pct: Math.round(it.win_rate * 100) } : {}),
      }));
    }
  }

  // Exact big-item build order from itemTimeline (even when STRATZ snapshot lacks a cell)
  let bigItemOrder = null;
  let bkbMin = null;
  let blinkMin = null;
  let hasInventory = false;
  if (Array.isArray(trace.items) && trace.items[heroIdx] && typeof trace.items[heroIdx] === 'object' && Object.keys(trace.items[heroIdx]).length > 0) {
    hasInventory = true;
    const itl = itemTimeline(trace, { hero }, { match, patchItems: pd?.items });
    const heldBig = (Array.isArray(itl?.items) ? itl.items : [])
      .filter((it) => it?.first_held && isNum(it.first_held.t) && isBigItemIn(pd, it.item, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS }))
      .sort((a, b) => a.first_held.t - b.first_held.t);
    const stratzByItem = new Map(stratzMatched.map((s) => [s.item, s]));
    bigItemOrder = heldBig.slice(0, 6).map((it) => {
      const m = round1(it.first_held.t / 60);
      const ref = stratzByItem.get(it.item);
      return {
        item: it.item,
        minute: m,
        ...(ref && isNum(ref.stratz_median_min) ? { stratz_median_min: ref.stratz_median_min, delta_min: ref.delta_min } : {}),
      };
    });
    if (firstBigItemMin == null && bigItemOrder.length > 0) firstBigItemMin = bigItemOrder[0].minute;
    const bkb = (Array.isArray(itl?.items) ? itl.items : []).find((it) => it.item === 'black_king_bar' && it?.first_held && isNum(it.first_held.t));
    const blink = (Array.isArray(itl?.items) ? itl.items : []).find((it) => it.item === 'blink' && it?.first_held && isNum(it.first_held.t));
    if (bkb) bkbMin = round1(bkb.first_held.t / 60);
    if (blink) blinkMin = round1(blink.first_held.t / 60);
  }

  // 4. Fights & initiation execution
  let fightStats = null;
  const fightByRef = new Map();
  if (Array.isArray(trace.deaths) && Array.isArray(trace.states) && Array.isArray(trace.damage)) {
    const fRep = fightReport(trace, { hero }, { match });
    if (fRep && !fRep.error && Array.isArray(fRep.fights)) {
      const allFights = fRep.fights;
      let myFights = 0;
      let outnumberedTaken = 0;
      let outnumberedDeaths = 0;
      let deficit5kTaken = 0;
      let deficit5kKnown = 0;
      let soloInitiations = 0;
      let soloInitiationDeaths = 0;
      let myInitiations = 0;
      let initiationMeasuredFights = 0;
      let initiationUnmeasuredFights = 0;
      for (const f of allFights) {
        if (f?.fight) fightByRef.set(f.fight, f);
        if (f?.me !== 'took_part') continue;
        myFights += 1;
        const died = f.me_in_fight?.died === true;
        if (f.more_heroes_took_part === 'enemy') {
          outnumberedTaken += 1;
          if (died) outnumberedDeaths += 1;
        }
        if (isNum(f.my_team_gold_lead)) {
          deficit5kKnown += 1;
          if (f.my_team_gold_lead <= DEFICIT_FIGHT_GOLD_THRESHOLD) deficit5kTaken += 1;
        }
        const ig = f.my_team?.initiation_gap;
        if (ig && typeof ig === 'object' && typeof ig.initiator === 'string' && typeof ig.opened_fight === 'boolean' && isNum(ig.allies_within_1200)) {
          initiationMeasuredFights += 1;
          if (ig.initiator === hero && ig.opened_fight === true) {
            myInitiations += 1;
            if (ig.allies_within_1200 === 0) {
              soloInitiations += 1;
              if (died) soloInitiationDeaths += 1;
            }
          }
        } else {
          // Unknown != false: when initiation_gap is null (e.g. <2 allies in fight, missing positions,
          // or ambiguous opener), never treat the fight as a known non-initiation / 0 solo initiations.
          initiationUnmeasuredFights += 1;
        }
      }
      const initiationAllMeasured = myFights === 0 || initiationUnmeasuredFights === 0;
      fightStats = {
        fights_total: allFights.length,
        my_fights: myFights,
        participation_rate: allFights.length > 0 ? round2(myFights / allFights.length) : null,
        outnumbered_fights_taken: outnumberedTaken,
        outnumbered_fight_deaths: outnumberedDeaths,
        deficit_5k_fights_taken: deficit5kKnown > 0 ? deficit5kTaken : null,
        deficit_5k_fights_sample: deficit5kKnown,
        my_initiations: initiationAllMeasured ? myInitiations : null,
        solo_initiations: initiationAllMeasured ? soloInitiations : null,
        solo_initiation_deaths: initiationAllMeasured ? soloInitiationDeaths : null,
        initiation_measured_fights: initiationMeasuredFights,
        initiation_unmeasured_fights: initiationUnmeasuredFights,
      };
    }
  }

  // 5. Death cause anatomy (reusing deathContext + deathOverview cast constraints)
  let deathAnatomy = null;
  let dcDeaths = null;
  if (Array.isArray(trace.deaths) && Array.isArray(trace.states)) {
    const dcFull = deathContext(trace, { hero });
    if (dcFull && !dcFull.error && Array.isArray(dcFull.deaths)) {
      const overview = deathOverview(dcFull, {
        gamePatch: patch,
        matchHeroSlugs: trace.heroes.map((h) => h.key),
      });
      const rawDeaths = dcFull.deaths;
      dcDeaths = rawDeaths;
      const rows = Array.isArray(overview?.deaths) ? overview.deaths : [];
      let p0to10 = 0;
      let p10to25 = 0;
      let p25Plus = 0;
      let outsideFightKnown = 0;
      let outsideFightPickoffs = 0;
      let unusedItemChecked = 0;
      let unusedReadyDefensiveItems = 0;
      let unusedAbilityChecked = 0;
      let unusedReadyAbilities = 0;
      const hasControls = Array.isArray(trace.controls) && Boolean(trace.controls[heroIdx]);
      const hasItemUses = Array.isArray(trace.item_uses);
      const hasCasts = Array.isArray(trace.casts);
      const hasAbilities = Array.isArray(trace.abilities) && Boolean(trace.abilities[heroIdx]);
      const canAuditItems = hasControls && hasItemUses;
      const canAuditAbilities = hasControls && hasCasts && hasAbilities;
      for (let i = 0; i < rawDeaths.length; i += 1) {
        const d = rawDeaths[i];
        const r = rows[i];
        if (isNum(d?.t)) {
          if (d.t < 600) p0to10 += 1;
          else if (d.t < 1500) p10to25 += 1;
          else p25Plus += 1;
        }
        if (typeof d?.in_a_fight === 'boolean') {
          outsideFightKnown += 1;
          if (d.in_a_fight === false) outsideFightPickoffs += 1;
        }
        // Keep confirmed defensive active items strictly separate from generic ready hero abilities
        // (which include offensive spells like Dragon Slave) so the model judges spell relevance (#405).
        // Items use item-blocking control windows (mute blocks items; silence does not) AND check
        // patch item mana cost against `most_mana_in_window` so unaffordable activations are excluded
        // (and unknown mana for mana-costing defensive items stays unaudited rather than assumed affordable).
        if (canAuditItems && Array.isArray(d?.ready_items_not_used)) {
          const itemUnblockedMin = itemUnblockedMinFromDeath(d);
          if (itemUnblockedMin != null) {
            if (itemUnblockedMin >= UNBLOCKED_UNUSED_MIN_SEC) {
              const defItems = d.ready_items_not_used
                .map((it) => (typeof it === 'string' ? it : it?.item))
                .filter((k) => typeof k === 'string' && DEFENSIVE_ACTIVE_ITEMS.has(k));
              const manaPeak = isNum(d?.most_mana_in_window) ? d.most_mana_in_window : null;
              let hasAffordableDefItem = false;
              let hasUnknownManaDefItem = false;
              for (const itemKey of defItems) {
                const itemMeta = pd?.items?.[itemKey] ?? null;
                const mc = itemMeta ? (isNum(itemMeta.mc) ? itemMeta.mc : 0) : null;
                if (mc === 0) {
                  hasAffordableDefItem = true;
                } else if (mc != null && manaPeak != null) {
                  if (manaPeak >= mc) hasAffordableDefItem = true;
                } else {
                  hasUnknownManaDefItem = true;
                }
              }
              if (hasAffordableDefItem) {
                unusedItemChecked += 1;
                unusedReadyDefensiveItems += 1;
              } else if (!hasUnknownManaDefItem) {
                unusedItemChecked += 1;
              }
            } else {
              unusedItemChecked += 1;
            }
          }
        }
        // Hero abilities use spell-blocking control windows (silence blocks spells; mute does not),
        // and for root-blocked mobility spells (`blocked_by_root: true`) check whether `rooted`
        // intervals actually blocked casting during this death's window rather than blanket-excluding.
        if (canAuditAbilities && Array.isArray(d?.ready_not_cast)) {
          const spellUnblockedMin = spellUnblockedMinFromDeath(d);
          if (spellUnblockedMin != null) {
            if (spellUnblockedMin >= UNBLOCKED_UNUSED_MIN_SEC) {
              const constraints = r?.wiki_cast_constraints ?? {};
              let hasCastableUnusedSpell = false;
              let hasUnmeasurableRootedSpell = false;
              let rootUnblockedMin = undefined;
              for (const ab of d.ready_not_cast) {
                if (constraints[ab]?.blocked_by_root === true) {
                  if (rootUnblockedMin === undefined) {
                    rootUnblockedMin = spellAndRootUnblockedMinFromDeath(d, spellUnblockedMin);
                  }
                  if (rootUnblockedMin == null) hasUnmeasurableRootedSpell = true;
                  else if (rootUnblockedMin >= UNBLOCKED_UNUSED_MIN_SEC) hasCastableUnusedSpell = true;
                } else {
                  hasCastableUnusedSpell = true;
                }
              }
              if (hasCastableUnusedSpell) {
                unusedAbilityChecked += 1;
                unusedReadyAbilities += 1;
              } else if (!hasUnmeasurableRootedSpell) {
                unusedAbilityChecked += 1;
              }
            } else {
              unusedAbilityChecked += 1;
            }
          }
        }
      }
      // Unknown != false: publish whole-game unused-ready totals ONLY when every death in the game
      // had measurable control/readiness coverage; preserve explicit audited/unaudited counts alongside.
      const itemsAllAudited = canAuditItems && unusedItemChecked === rawDeaths.length;
      const abilitiesAllAudited = canAuditAbilities && unusedAbilityChecked === rawDeaths.length;
      deathAnatomy = {
        total: rawDeaths.length,
        phase_0_10: p0to10,
        phase_10_25: p10to25,
        phase_25_plus: p25Plus,
        outside_fight_pickoffs: outsideFightKnown === rawDeaths.length ? outsideFightPickoffs : null,
        outnumbered_fight_deaths: fightStats ? fightStats.outnumbered_fight_deaths : null,
        solo_initiation_deaths: fightStats && isNum(fightStats.solo_initiation_deaths) ? fightStats.solo_initiation_deaths : null,
        unused_ready_defensive_item_deaths: itemsAllAudited ? unusedReadyDefensiveItems : null,
        unused_ready_ability_deaths: abilitiesAllAudited ? unusedReadyAbilities : null,
        defensive_item_audited_deaths: canAuditItems ? unusedItemChecked : 0,
        defensive_item_unaudited_deaths: canAuditItems ? (rawDeaths.length - unusedItemChecked) : rawDeaths.length,
        ability_audited_deaths: canAuditAbilities ? unusedAbilityChecked : 0,
        ability_unaudited_deaths: canAuditAbilities ? (rawDeaths.length - unusedAbilityChecked) : rawDeaths.length,
      };
    }
  }

  // 6. Won-fight objective conversion & player hitting buildings
  let objectiveConversion = null;
  if (Array.isArray(trace.deaths) && Array.isArray(trace.buildings) && Array.isArray(trace.items) && Array.isArray(trace.states)) {
    const dp = decisionPoints(trace, { hero }, { match });
    if (dp && !dp.error && isNum(dp.fights_my_team_won) && dp.fights_my_team_won > 0 && dp.my_team_after_its_wins) {
      const a = dp.my_team_after_its_wins;
      if (isNum(a.took_a_building) && isNum(a.took_roshan)) {
        const myWonPts = (Array.isArray(dp.points) ? dp.points : []).filter((p) => p?.kind === 'after_a_won_fight' && p.won_by === 'my_team');
        const myHitKnown = myWonPts.filter((p) => typeof p.me === 'string');
        const myHitCount = myHitKnown.filter((p) => p.me === 'hit_a_building').length;
        objectiveConversion = {
          won_fights: dp.fights_my_team_won,
          converted: a.took_a_building + a.took_roshan,
          took_building: a.took_a_building,
          took_roshan: a.took_roshan,
          neither: isNum(a.neither) ? a.neither : null,
          my_building_hits: myHitKnown.length > 0 ? myHitCount : null,
          my_building_hits_sample: myHitKnown.length,
        };
      }
    }
  }

  // 7. Late-game buyback discipline (including affordable unused buybacks & pre-death BB drains)
  let buyback = null;
  if (Array.isArray(trace.buybacks) && Array.isArray(trace.deaths)) {
    const mr = macroReport(trace, { hero }, { match });
    if (mr && !mr.error) {
      let lateNoBb = null;
      let affordableUnusedBb = null;
      let lateDeathsAfter30Total = null;
      let bbAffordabilityAudited = null;
      const noLiquidGoldGap = (mr.gaps ?? []).some(
        (g) => g?.topic === 'liquid_gold' && g?.reason === 'net_worth_only_not_unspent_gold_or_reliable_gold',
      );
      if (endSec >= LATE_DEATH_MIN_SEC) {
        const myNpcName = trace.heroes[heroIdx]?.npc;
        const myNpcIdx = Array.isArray(trace.names) && typeof myNpcName === 'string' ? trace.names.indexOf(myNpcName) : -1;
        // `macroReport.my_late_deaths_after_30_00` is capped at 15 rows for presentation; compute
        // whole-game `late_deaths_no_buyback` from uncapped real deaths and only publish
        // `affordable_unused_buybacks` when the presentation list covers every late death.
        const uncappedLate = Array.isArray(dcDeaths)
          ? dcDeaths.filter((d) => isNum(d?.t) && d.t >= LATE_DEATH_MIN_SEC)
          : null;
        const uncappedLateCount = uncappedLate != null
          ? uncappedLate.length
          : (myNpcIdx >= 0 ? realDeaths(trace).filter((d) => d[1] === myNpcIdx && d[0] >= LATE_DEATH_MIN_SEC).length : null);
        lateDeathsAfter30Total = uncappedLateCount;

        if (uncappedLate != null && uncappedLate.every((d) => d.bought_back !== null)) {
          lateNoBb = uncappedLate.filter((d) => d.bought_back === false).length;
        } else if (
          Array.isArray(mr.my_late_deaths_after_30_00)
          && uncappedLateCount != null
          && mr.my_late_deaths_after_30_00.length === uncappedLateCount
          && mr.my_late_deaths_after_30_00.every((d) => d.bought_back !== null)
        ) {
          lateNoBb = mr.my_late_deaths_after_30_00.filter((d) => d.bought_back === false).length;
        }

        if (Array.isArray(mr.my_late_deaths_after_30_00)) {
          const lateList = mr.my_late_deaths_after_30_00;
          bbAffordabilityAudited = lateList.length;
          const lateListComplete = uncappedLateCount != null && lateList.length === uncappedLateCount;
          const liquidKnown = lateListComplete && !noLiquidGoldGap && lateList.every(
            (d) => d.bought_back === true || d.on_buyback_cooldown === true || typeof d.had_liquid_gold_for_buyback === 'boolean',
          );
          if (liquidKnown) {
            affordableUnusedBb = lateList.filter(
              (d) => d.bought_back === false && d.on_buyback_cooldown === false && d.had_liquid_gold_for_buyback === true,
            ).length;
          }
        }
      }
      const drainPartialGap = (mr.gaps ?? []).find(
        (g) => g?.topic === 'pre_death_buyback_drains' && g?.reason === 'liquid_gold_unsampled_for_some_post_25m_deaths',
      );
      const preDeathDrains = Array.isArray(mr.pre_death_buyback_drains) && !drainPartialGap
        ? mr.pre_death_buyback_drains.length
        : null;
      const preDeathDrainsObserved = Array.isArray(mr.pre_death_buyback_drains) && drainPartialGap
        ? mr.pre_death_buyback_drains.length
        : null;
      const preDeathDrainsUnsampled = drainPartialGap && isNum(drainPartialGap.count)
        ? drainPartialGap.count
        : null;
      let diebacks = null;
      if (Array.isArray(mr.buybacks)) {
        const mineBb = mr.buybacks.filter((b) => b.hero === hero);
        if (mineBb.every((b) => b.died_within_60s_after_buyback !== null)) {
          diebacks = mineBb.filter((b) => b.died_within_60s_after_buyback === true).length;
        }
      }
      buyback = {
        late_deaths_no_buyback: lateNoBb,
        affordable_unused_buybacks: affordableUnusedBb,
        ...(lateDeathsAfter30Total != null ? { late_deaths_after_30_total: lateDeathsAfter30Total } : {}),
        ...(bbAffordabilityAudited != null && lateDeathsAfter30Total != null && bbAffordabilityAudited < lateDeathsAfter30Total
          ? { buyback_affordability_audited_deaths: bbAffordabilityAudited }
          : {}),
        pre_death_buyback_drains: preDeathDrains,
        ...(preDeathDrainsObserved != null ? { pre_death_buyback_drains_observed: preDeathDrainsObserved } : {}),
        ...(preDeathDrainsUnsampled != null ? { pre_death_buyback_drains_unsampled_deaths: preDeathDrainsUnsampled } : {}),
        diebacks,
      };
    }
  }

  return {
    ref: `match:${matchId}`,
    match_id: matchId,
    data_depth: 'replay',
    hero,
    won: gameWon,
    role_group: roleGroup,
    role_pos: rolePos,
    duration_min: durationMin,
    patch,
    lane: {
      result: laneResult,
      result_raw: laneResultRaw,
      lh_10m: lh10,
      dn_10m: dn10,
      deaths_before_10: deathsBefore10,
      lane_efficiency_pct: laneEfficiencyPct,
      benchmark_lh_10m_p50: lh10BenchP50,
      lh_10m_band: lh10Band,
    },
    farm_tempo: {
      cs_per_min_10_to_20: csPerMin10To20,
      idle_10_to_20_s: idle10To20,
      idle_after_10_s: idleAfter10,
      lane_gold_share_after_10: laneGoldShareAfter10,
    },
    items: hasInventory
      ? {
          first_big_item_min: firstBigItemMin,
          bkb_min: bkbMin,
          blink_min: blinkMin,
          big_item_order: bigItemOrder,
          stratz_scope: stratzScope,
          notable_unbuilt: stratzUnbuilt,
        }
      : null,
    death_anatomy: deathAnatomy,
    fights: fightStats,
    objective_conversion: objectiveConversion,
    buyback,
  };
}

/**
 * Best-effort compact game card when no 1 Hz trace is cached, using cached OpenDota `/matches/:id`
 * detail (draft, final items, and OpenDota-parsed 10m CS / purchase_log timings when available).
 * Missing 1 Hz fields stay strictly `null` (Unknown != false).
 */
export function extractDetailOnlyGameDiagnostics(match, { hero = null, slot = null, won = null } = {}) {
  if (!match || typeof match !== 'object' || !Array.isArray(match.players) || match.players.length === 0) return null;
  const matchId = Number(match.match_id) || 0;
  if (!matchId) return null;
  const heroObj = hero ? HEROES_BY_KEY.get(hero) : null;
  const seatIdx = Number.isInteger(slot) ? slot : null;
  const player = match.players.find((p, idx) => {
    if (heroObj && Number(p?.hero_id) === heroObj.id) return true;
    if (seatIdx != null) {
      const pSeat = Number.isInteger(p?.player_slot) ? (p.player_slot >= 128 ? p.player_slot - 128 + 5 : p.player_slot) : idx;
      if (pSeat === seatIdx) return true;
    }
    return false;
  });
  if (!player) return null;
  const pIdx = match.players.indexOf(player);
  const pHero = getStaticHero(Number(player.hero_id));
  const heroKey = hero ?? pHero?.internalSlug ?? 'unknown';

  let roleGroup = null;
  let rolePos = null;
  if (match.players.length === 10) {
    const roles = inferRoles(match.players, true);
    const r = roles[pIdx];
    if (r?.source === 'lanes') {
      if (r.kind === 'core' || r.kind === 'support') roleGroup = r.kind;
      if (Number.isInteger(r.pos) && r.pos >= 1 && r.pos <= 5) rolePos = r.pos;
    }
  }

  const finalItems = [player.item_0, player.item_1, player.item_2, player.item_3, player.item_4, player.item_5]
    .map(itemIdToKey)
    .filter(Boolean);
  if (player.aghanims_scepter === 1 && !finalItems.includes('ultimate_scepter')) finalItems.push('ultimate_scepter');
  if (player.aghanims_shard === 1 && !finalItems.includes('aghanims_shard')) finalItems.push('aghanims_shard');

  const pd = patchForGame(matchId, match);
  const purchaseLog = Array.isArray(player.purchase_log) ? player.purchase_log : null;
  let bigItemOrder = null;
  if (purchaseLog && purchaseLog.length > 0) {
    const seen = new Set();
    bigItemOrder = [];
    for (const ev of purchaseLog) {
      const key = typeof ev?.key === 'string' ? ev.key.replace(/^item_/, '') : null;
      if (!key || seen.has(key) || !isBigItemIn(pd, key, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS }) || !isNum(ev.time)) continue;
      seen.add(key);
      bigItemOrder.push({ item: key, minute: round1(ev.time / 60) });
      if (bigItemOrder.length >= 6) break;
    }
  }

  const lh10 = Array.isArray(player.lh_t) && isNum(player.lh_t[10]) ? player.lh_t[10] : null;
  const dn10 = Array.isArray(player.dn_t) && isNum(player.dn_t[10]) ? player.dn_t[10] : null;
  const isRadiant = Number.isInteger(player.player_slot) ? player.player_slot < 128 : pIdx < 5;
  const gameWon = typeof won === 'boolean'
    ? won
    : (typeof match.radiant_win === 'boolean' ? match.radiant_win === isRadiant : null);
  const enemies = match.players
    .filter((p, idx) => (Number.isInteger(p?.player_slot) ? p.player_slot < 128 : idx < 5) !== isRadiant)
    .map((p) => getStaticHero(Number(p?.hero_id))?.internalSlug)
    .filter(Boolean);

  return {
    ref: `match:${matchId}`,
    match_id: matchId,
    data_depth: 'match_detail',
    hero: heroKey,
    won: gameWon,
    role_group: roleGroup,
    role_pos: rolePos,
    duration_min: isNum(match.duration) && match.duration > 0 ? round1(match.duration / 60) : null,
    patch: typeof pd?.name === 'string' ? pd.name : null,
    lane: {
      result: null,
      result_raw: null,
      lh_10m: lh10,
      dn_10m: dn10,
      deaths_before_10: null,
      lane_efficiency_pct: isNum(player.lane_efficiency_pct) ? Math.round(player.lane_efficiency_pct) : null,
      benchmark_lh_10m_p50: null,
      lh_10m_band: null,
    },
    farm_tempo: null,
    items: {
      first_big_item_min: bigItemOrder?.[0]?.minute ?? null,
      bkb_min: bigItemOrder?.find((x) => x.item === 'black_king_bar')?.minute ?? null,
      blink_min: bigItemOrder?.find((x) => x.item === 'blink')?.minute ?? null,
      big_item_order: bigItemOrder,
      final_items: finalItems.length ? finalItems : null,
      stratz_scope: null,
      notable_unbuilt: [],
    },
    enemies: enemies.length ? enemies : null,
    death_anatomy: null,
    fights: null,
    objective_conversion: null,
    buyback: null,
  };
}

function summarizeRoleBucket(games, roleGroup) {
  const decided = games.filter((g) => typeof g.won === 'boolean');
  const wins = decided.filter((g) => g.won === true).length;
  const losses = decided.length - wins;

  const posCounts = new Map();
  const heroCounts = new Map();
  for (const g of games) {
    if (g.role_pos != null) posCounts.set(g.role_pos, (posCounts.get(g.role_pos) ?? 0) + 1);
    const prev = heroCounts.get(g.hero) ?? { hero: g.hero, games: 0, wins: 0, losses: 0 };
    prev.games += 1;
    if (g.won === true) prev.wins += 1;
    else if (g.won === false) prev.losses += 1;
    heroCounts.set(g.hero, prev);
  }

  // Laning
  const laneRes = games.map((g) => g.lane?.result).filter(Boolean);
  const lh10Vals = games.map((g) => g.lane?.lh_10m).filter(isNum);
  const benchP50Vals = games.map((g) => g.lane?.benchmark_lh_10m_p50).filter(isNum);
  const earlyDeathsVals = games.map((g) => g.lane?.deaths_before_10).filter(isNum);

  // Farm tempo
  const csMidVals = games.map((g) => g.farm_tempo?.cs_per_min_10_to_20).filter(isNum);
  const idle10To20Vals = games.map((g) => g.farm_tempo?.idle_10_to_20_s).filter(isNum);
  const laneShareVals = games.map((g) => g.farm_tempo?.lane_gold_share_after_10).filter(isNum);

  // Key items & STRATZ timing deltas
  const invGames = games.filter((g) => g.items != null && g.data_depth === 'replay');
  const fbiVals = invGames.map((g) => g.items.first_big_item_min).filter(isNum);
  const bkbMins = invGames.map((g) => g.items.bkb_min).filter(isNum);
  const blinkMins = invGames.map((g) => g.items.blink_min).filter(isNum);
  const itemDeltaMap = new Map();
  const unbuiltMap = new Map();
  for (const g of invGames) {
    for (const it of g.items.big_item_order ?? []) {
      if (!isNum(it.stratz_median_min) || !isNum(it.delta_min)) continue;
      const cur = itemDeltaMap.get(it.item) ?? { item: it.item, mins: [], medMins: [], deltas: [] };
      cur.mins.push(it.minute);
      cur.medMins.push(it.stratz_median_min);
      cur.deltas.push(it.delta_min);
      itemDeltaMap.set(it.item, cur);
    }
    for (const ub of g.items.notable_unbuilt ?? []) {
      const cur = unbuiltMap.get(ub.item) ?? { item: ub.item, skipped_games: 0, median_mins: [], win_rates: [] };
      cur.skipped_games += 1;
      if (isNum(ub.stratz_median_min)) cur.median_mins.push(ub.stratz_median_min);
      if (isNum(ub.win_rate_pct)) cur.win_rates.push(ub.win_rate_pct);
      unbuiltMap.set(ub.item, cur);
    }
  }
  const stratzItemDeltas = [...itemDeltaMap.values()]
    .sort((a, b) => b.mins.length - a.mins.length || Math.abs(meanOf(b.deltas)) - Math.abs(meanOf(a.deltas)))
    .slice(0, 5)
    .map((x) => ({
      item: x.item,
      sample_games: x.mins.length,
      median_player_min: round1(medianOf(x.mins)),
      stratz_median_min: round1(medianOf(x.medMins)),
      avg_delta_min: round1(meanOf(x.deltas)),
    }));
  const frequentNotableUnbuilt = [...unbuiltMap.values()]
    .filter((x) => x.skipped_games >= 2 || (invGames.length <= 3 && x.skipped_games >= 1))
    .sort((a, b) => b.skipped_games - a.skipped_games)
    .slice(0, 4)
    .map((x) => ({
      item: x.item,
      skipped_games: x.skipped_games,
      sample_games: invGames.length,
      ...(x.median_mins.length ? { stratz_median_min: round1(medianOf(x.median_mins)) } : {}),
      ...(x.win_rates.length ? { stratz_win_rate_pct: Math.round(meanOf(x.win_rates)) } : {}),
    }));

  // Death anatomy (aggregate only over games with non-null fields)
  const daGames = games.filter((g) => g.death_anatomy != null);
  const daTotals = daGames.reduce((s, g) => s + g.death_anatomy.total, 0);
  const p0to10 = daGames.reduce((s, g) => s + g.death_anatomy.phase_0_10, 0);
  const p10to25 = daGames.reduce((s, g) => s + g.death_anatomy.phase_10_25, 0);
  const p25Plus = daGames.reduce((s, g) => s + g.death_anatomy.phase_25_plus, 0);
  const sumKnown = (fn) => {
    const valid = daGames.map(fn).filter(isNum);
    return valid.length ? { total: valid.reduce((a, b) => a + b, 0), sample_games: valid.length } : null;
  };

  // Fights & objectives
  const fGames = games.filter((g) => g.fights != null && g.fights.fights_total > 0);
  const fightsTotal = fGames.reduce((s, g) => s + g.fights.fights_total, 0);
  const myFightsTotal = fGames.reduce((s, g) => s + g.fights.my_fights, 0);
  const outNumTaken = fGames.reduce((s, g) => s + g.fights.outnumbered_fights_taken, 0);
  const defGames = fGames.filter((g) => isNum(g.fights.deficit_5k_fights_taken) && g.fights.deficit_5k_fights_sample > 0);
  const defTaken = defGames.reduce((s, g) => s + g.fights.deficit_5k_fights_taken, 0);
  const defSample = defGames.reduce((s, g) => s + g.fights.deficit_5k_fights_sample, 0);
  const initMeasuredGames = fGames.filter((g) => isNum(g.fights.my_initiations) && isNum(g.fights.solo_initiations));
  const soloInitTotal = initMeasuredGames.reduce((s, g) => s + g.fights.solo_initiations, 0);
  const myInitTotal = initMeasuredGames.reduce((s, g) => s + g.fights.my_initiations, 0);

  const ocGames = games.filter((g) => g.objective_conversion != null);
  const wonFightsSum = ocGames.reduce((s, g) => s + g.objective_conversion.won_fights, 0);
  const convertedSum = ocGames.reduce((s, g) => s + g.objective_conversion.converted, 0);
  const hitGames = ocGames.filter((g) => isNum(g.objective_conversion.my_building_hits) && g.objective_conversion.my_building_hits_sample > 0);
  const hitSum = hitGames.reduce((s, g) => s + g.objective_conversion.my_building_hits, 0);
  const hitDen = hitGames.reduce((s, g) => s + g.objective_conversion.my_building_hits_sample, 0);

  // Buyback discipline
  const bbNoVals = games.map((g) => g.buyback?.late_deaths_no_buyback).filter(isNum);
  const bbAffVals = games.map((g) => g.buyback?.affordable_unused_buybacks).filter(isNum);
  const bbDrainVals = games.map((g) => g.buyback?.pre_death_buyback_drains).filter(isNum);
  const diebackVals = games.map((g) => g.buyback?.diebacks).filter(isNum);

  // Same-role win vs loss contrast (strictly apples-to-apples!)
  const winGames = games.filter((g) => g.won === true && g.data_depth === 'replay');
  const lossGames = games.filter((g) => g.won === false && g.data_depth === 'replay');
  let sameRoleWinVsLoss = null;
  if (winGames.length > 0 && lossGames.length > 0) {
    const avgOf = (list, fn, rnd = round1) => {
      const vals = list.map(fn).filter(isNum);
      return vals.length ? rnd(meanOf(vals)) : null;
    };
    sameRoleWinVsLoss = {
      wins_sample: winGames.length,
      losses_sample: lossGames.length,
      wins_avg_lh_10m: avgOf(winGames, (g) => g.lane?.lh_10m),
      losses_avg_lh_10m: avgOf(lossGames, (g) => g.lane?.lh_10m),
      wins_avg_first_big_item_min: avgOf(winGames, (g) => g.items?.first_big_item_min),
      losses_avg_first_big_item_min: avgOf(lossGames, (g) => g.items?.first_big_item_min),
      wins_avg_late_no_bb: avgOf(winGames, (g) => g.buyback?.late_deaths_no_buyback, round2),
      losses_avg_late_no_bb: avgOf(lossGames, (g) => g.buyback?.late_deaths_no_buyback, round2),
    };
  }

  return {
    role_group: roleGroup,
    games_analyzed: games.length,
    wins,
    losses,
    positions_played: [...posCounts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([pos, count]) => ({ pos, games: count })),
    heroes_played: [...heroCounts.values()].sort((a, b) => b.games - a.games || a.hero.localeCompare(b.hero)),
    laning: {
      lane_results: laneRes.length
        ? {
            won: laneRes.filter((r) => r === 'won').length,
            even: laneRes.filter((r) => r === 'even').length,
            lost: laneRes.filter((r) => r === 'lost').length,
            sample_games: laneRes.length,
          }
        : null,
      avg_lh_10m: lh10Vals.length ? { value: round1(meanOf(lh10Vals)), sample_games: lh10Vals.length } : null,
      benchmark_lh_10m_p50: benchP50Vals.length ? { value: round1(medianOf(benchP50Vals)), sample_games: benchP50Vals.length } : null,
      avg_deaths_before_10: earlyDeathsVals.length ? { value: round1(meanOf(earlyDeathsVals)), sample_games: earlyDeathsVals.length } : null,
    },
    farm_tempo: {
      avg_cs_per_min_10_to_20: csMidVals.length ? { value: round1(meanOf(csMidVals)), sample_games: csMidVals.length } : null,
      avg_idle_10_to_20_s: idle10To20Vals.length ? { value: Math.round(meanOf(idle10To20Vals)), sample_games: idle10To20Vals.length } : null,
      avg_lane_gold_share_after_10: laneShareVals.length ? { value: round2(meanOf(laneShareVals)), sample_games: laneShareVals.length } : null,
    },
    item_timings: invGames.length > 0
      ? {
          median_first_big_item_min: fbiVals.length ? { value: round1(medianOf(fbiVals)), sample_games: fbiVals.length } : null,
          black_king_bar: {
            held_games: bkbMins.length,
            sample_games: invGames.length,
            hold_rate: round2(bkbMins.length / invGames.length),
            median_min: bkbMins.length ? round1(medianOf(bkbMins)) : null,
          },
          blink: {
            held_games: blinkMins.length,
            sample_games: invGames.length,
            hold_rate: round2(blinkMins.length / invGames.length),
            median_min: blinkMins.length ? round1(medianOf(blinkMins)) : null,
          },
          stratz_timing_deltas: stratzItemDeltas,
          frequent_notable_unbuilt: frequentNotableUnbuilt,
        }
      : null,
    death_anatomy: daGames.length > 0
      ? {
          sample_games: daGames.length,
          deaths_total: daTotals,
          by_phase: { phase_0_10: p0to10, phase_10_25: p10to25, phase_25_plus: p25Plus },
          outside_fight_pickoffs: sumKnown((g) => g.death_anatomy.outside_fight_pickoffs),
          outnumbered_fight_deaths: sumKnown((g) => g.death_anatomy.outnumbered_fight_deaths),
          solo_initiation_deaths: sumKnown((g) => g.death_anatomy.solo_initiation_deaths),
          unused_ready_defensive_item_deaths: sumKnown((g) => g.death_anatomy.unused_ready_defensive_item_deaths),
          unused_ready_ability_deaths: sumKnown((g) => g.death_anatomy.unused_ready_ability_deaths),
        }
      : null,
    fights_and_objectives: {
      fight_participation_rate: fightsTotal > 0 ? { value: round2(myFightsTotal / fightsTotal), sample_fights: fightsTotal, sample_games: fGames.length } : null,
      outnumbered_fights_taken_rate: myFightsTotal > 0 ? { value: round2(outNumTaken / myFightsTotal), outnumbered_fights: outNumTaken, my_fights: myFightsTotal, sample_games: fGames.length } : null,
      deficit_5k_fights_taken_rate: defSample > 0 ? { value: round2(defTaken / defSample), deficit_fights: defTaken, sample_fights: defSample, sample_games: defGames.length } : null,
      solo_initiations: initMeasuredGames.length > 0 && myInitTotal > 0
        ? { solo: soloInitTotal, my_initiations: myInitTotal, sample_games: initMeasuredGames.length }
        : null,
      post_won_fight_conversion_rate: wonFightsSum > 0 ? { value: round2(convertedSum / wonFightsSum), converted: convertedSum, won_fights: wonFightsSum, sample_games: ocGames.length } : null,
      my_building_hit_rate_after_won_fights: hitDen > 0 ? { value: round2(hitSum / hitDen), hits: hitSum, won_fights: hitDen, sample_games: hitGames.length } : null,
    },
    buyback_discipline: {
      late_deaths_no_buyback_per_game: bbNoVals.length ? { value: round2(meanOf(bbNoVals)), total: bbNoVals.reduce((a, b) => a + b, 0), sample_games: bbNoVals.length } : null,
      affordable_unused_buybacks: bbAffVals.length ? { total: bbAffVals.reduce((a, b) => a + b, 0), sample_games: bbAffVals.length } : null,
      pre_death_buyback_drains: bbDrainVals.length ? { total: bbDrainVals.reduce((a, b) => a + b, 0), sample_games: bbDrainVals.length } : null,
      diebacks: diebackVals.length ? { total: diebackVals.reduce((a, b) => a + b, 0), sample_games: diebackVals.length } : null,
    },
    ...(sameRoleWinVsLoss ? { same_role_win_vs_loss: sameRoleWinVsLoss } : {}),
  };
}

/**
 * Compile role-isolated cross-match causal replay diagnostics from cached 1 Hz replay entries
 * plus optional best-effort OpenDota `match_detail` rows (for players with < 3 cached traces).
 *
 * @param {{ match_id: number, hero: string, trace: any, match?: any, won?: boolean | null }[]} replayEntries
 * @param {{
 *   prebuiltReplayCards?: any[],
 *   detailOnlyEntries?: { match: any, hero?: string | null, slot?: number | null, won?: boolean | null }[],
 *   wonByMatchId?: Map<number, boolean | null>,
 *   benchmarkTable?: any,
 * }} [opts]
 */
export function buildReplayDiagnostics(replayEntries = [], opts = {}) {
  const wonMap = opts.wonByMatchId instanceof Map ? opts.wonByMatchId : new Map();
  const benchmarkTable = opts.benchmarkTable !== undefined ? opts.benchmarkTable : loadDefaultBenchmarks();
  const seen = new Set();
  const games = [];

  for (const preCard of (Array.isArray(opts.prebuiltReplayCards) ? opts.prebuiltReplayCards : [])) {
    if (games.length >= MAX_DIAGNOSTIC_REPLAYS) break;
    if (!preCard || preCard.data_depth !== 'replay') continue;
    const mid = Number(preCard.match_id) || 0;
    if (mid > 0 && seen.has(mid)) continue;
    const won = wonMap.has(mid) ? wonMap.get(mid) : (typeof preCard.won === 'boolean' ? preCard.won : null);
    if (mid > 0) seen.add(mid);
    games.push(won === preCard.won ? preCard : { ...preCard, won });
  }

  for (const entry of (Array.isArray(replayEntries) ? replayEntries : [])) {
    if (games.length >= MAX_DIAGNOSTIC_REPLAYS) break;
    if (!entry?.trace || typeof entry.hero !== 'string') continue;
    const mid = Number(entry.match_id) || Number(entry.trace.match_id) || 0;
    if (mid > 0 && seen.has(mid)) continue;
    const modeCheck = classifyTrendMatchMode(entry.match);
    if (modeCheck.excluded) continue;
    const won = typeof entry.won === 'boolean' ? entry.won : (wonMap.has(mid) ? wonMap.get(mid) : null);
    const card = extractReplayGameDiagnostics(entry, { won, benchmarkTable });
    if (card) {
      if (mid > 0) seen.add(mid);
      games.push(card);
    }
  }

  let detailOnlyAdded = 0;
  for (const d of (Array.isArray(opts.detailOnlyEntries) ? opts.detailOnlyEntries : [])) {
    if (detailOnlyAdded >= MAX_DETAIL_ONLY_MATCHES) break;
    const mid = Number(d?.match?.match_id) || 0;
    if (!mid || seen.has(mid)) continue;
    const modeCheck = classifyTrendMatchMode(d.match);
    if (modeCheck.excluded) continue;
    const won = typeof d.won === 'boolean' ? d.won : (wonMap.has(mid) ? wonMap.get(mid) : null);
    const card = extractDetailOnlyGameDiagnostics(d.match, { hero: d.hero, slot: d.slot, won });
    if (card) {
      seen.add(mid);
      games.push(card);
      detailOnlyAdded += 1;
    }
  }

  if (games.length === 0) return null;

  const replayGames = games.filter((g) => g.data_depth === 'replay');
  const coreGames = games.filter((g) => g.role_group === 'core');
  const supportGames = games.filter((g) => g.role_group === 'support');
  const unknownRoleGames = games.length - coreGames.length - supportGames.length;

  const primaryRole = coreGames.length > 0 && coreGames.length >= supportGames.length
    ? 'core'
    : supportGames.length > 0
      ? 'support'
      : null;

  const gaps = [];
  if (replayGames.length === 0) {
    gaps.push({ topic: 'replay_traces', reason: 'no_1hz_replays_cached_using_match_detail_only' });
  } else if (replayGames.length < 3) {
    gaps.push({ topic: 'replay_sample', reason: `only_${replayGames.length}_cached_1hz_replays_parse_more_losses_for_deeper_diagnosis` });
  }
  if (unknownRoleGames > 0) {
    gaps.push({ topic: 'role_isolation', reason: `${unknownRoleGames}_games_omitted_from_role_buckets_due_to_unknown_role` });
  }
  const unmeasuredInitGames = replayGames.filter((g) => isNum(g.fights?.initiation_unmeasured_fights) && g.fights.initiation_unmeasured_fights > 0).length;
  if (unmeasuredInitGames > 0) {
    gaps.push({
      topic: 'initiation_gap',
      reason: `${unmeasuredInitGames}_replays_had_participating_fights_with_unmeasured_initiation_gap_kept_null`,
    });
  }
  const partialDeathAuditGames = replayGames.filter(
    (g) => (isNum(g.death_anatomy?.defensive_item_unaudited_deaths) && g.death_anatomy.defensive_item_unaudited_deaths > 0)
      || (isNum(g.death_anatomy?.ability_unaudited_deaths) && g.death_anatomy.ability_unaudited_deaths > 0),
  ).length;
  if (partialDeathAuditGames > 0) {
    gaps.push({
      topic: 'death_audit_coverage',
      reason: `${partialDeathAuditGames}_replays_had_deaths_without_complete_control_or_readiness_audit_totals_kept_null`,
    });
  }
  const truncatedBbGames = replayGames.filter(
    (g) => isNum(g.buyback?.buyback_affordability_audited_deaths)
      && isNum(g.buyback?.late_deaths_after_30_total)
      && g.buyback.buyback_affordability_audited_deaths < g.buyback.late_deaths_after_30_total,
  ).length;
  if (truncatedBbGames > 0) {
    gaps.push({
      topic: 'buyback_audit_coverage',
      reason: `${truncatedBbGames}_replays_exceeded_15_late_deaths_after_30_00_affordable_unused_buybacks_kept_null`,
    });
  }
  const partialDrainGames = replayGames.filter(
    (g) => isNum(g.buyback?.pre_death_buyback_drains_unsampled_deaths) && g.buyback.pre_death_buyback_drains_unsampled_deaths > 0,
  ).length;
  if (partialDrainGames > 0) {
    gaps.push({
      topic: 'pre_death_buyback_drains',
      reason: `${partialDrainGames}_replays_had_unsampled_liquid_gold_on_some_post_25m_deaths_totals_kept_null`,
    });
  }

  return {
    ref: 'player:replay_diagnostics',
    schema: PLAYER_REPLAY_DIAGNOSTICS_SCHEMA,
    data_depth: replayGames.length > 0 ? 'replay' : 'match_detail',
    replays_parsed: replayGames.length,
    detail_only_games: detailOnlyAdded,
    match_ids: games.map((g) => g.match_id),
    primary_role: primaryRole,
    role_counts: {
      core: coreGames.length,
      support: supportGames.length,
      unknown: unknownRoleGames,
    },
    by_role_group: {
      core: coreGames.length > 0 ? summarizeRoleBucket(coreGames, 'core') : null,
      support: supportGames.length > 0 ? summarizeRoleBucket(supportGames, 'support') : null,
    },
    games,
    ...(gaps.length ? { gaps } : {}),
  };
}
