/**
 * Whole-game reader for the web and DSH. Keep the raw replay private. Columns are
 * intentionally sparse and whitelisted. A game clock, a sampled position and a
 * combat-log timestamp have different precision. No player POV is reconstructed.
 */
import { modifierImpact } from '../../packages/review-engine/src/trace/modifierImpact.js';
import { uniqueUnit } from '../../packages/review-engine/src/trace/tools/decisionSample.js';
import { classifyDeath, fightParticipation, isNonCombatAbility, matchFights, resurrections, sieges } from '../../packages/review-engine/src/trace/index.js';
import { unit } from '../../packages/review-engine/src/trace/query.js';
import { AUTO_TRIGGERED_ACTIVE_ABILITIES, buildingTeam, gameEnd, goldLead } from '../../packages/review-engine/src/trace/tools/shared.js';
import { xpLeadOf } from '../../packages/review-engine/src/value/fromTrace.js';
import { leadWindows } from './windowReport.js';
import { FARM_OBJECTIVE } from './farmReport.js';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { isUltimate, namesIn } from './evidence.js';
import { MAP_WORLD_HALF } from './mapBounds.js';
import { recordedAncientFall } from './replayBounds.js';
import { waveTrack,farmTrack } from './waveFacts.js';
import { replayFacts } from './matchFacts.js';
import { SEGMENT_SECONDS } from '../../packages/review-engine/src/trace/frames.js';

const num = n => Number.isFinite(n) ? n : null;
const engineKey = v => typeof v === 'string' && /^[a-z][a-z0-9_]{0,93}$/.test(v) ? v : null;
const states = new Set(['stunned', 'feared', 'hexed', 'rooted', 'silenced', 'taunted', 'slept', 'nightmared', 'debuff_immune']);
const spans = rows => Array.isArray(rows)
  ? rows.filter(r => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]) &&
    r[1] > r[0] && r[2] !== 'unobserved_end').map(([a,b]) => [a,b])
  : null;

export function observedControls(control) {
  return control ? Object.entries(control).flatMap(([key,rows]) =>
    states.has(key) ? (spans(rows) ?? []).map(([a,b]) => [a,b,key]) : []) : null;
}

// The third field is the sampled timer, not the end of the interval.
// A reset, losing the item or the replay ending can cut the interval short.
const timers = rows => Array.isArray(rows) && rows.every(r => Array.isArray(r) &&
  Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[1] > r[0] && r[2] !== 'unobserved_end')
  ? rows.map(([a,b,c]) => Number.isFinite(c) && c > 0 ? [a,b,c] : [a,b]) : null;

// Linking an optional siege report needs more state than drawing the board.
// Keep the complete source order or omit all links. Filtering a sparse trace
// first would silently change the ordinal of every later push.
function siegeFalls(trace, hero) {
  const falls = new Map();
  if (!Array.isArray(trace.damage) || !Array.isArray(trace.buildings)) return falls;
  // A pre-existing report could not index pushes with missing state columns.
  // Keep log links on these traces, even when a new reader can compute more.
  const columns = ['x', 'y', 'alive', 'hp', 'max_hp', 'mana', 'level'];
  if (!trace.heroes.every((_, i) => columns.every(k => Array.isArray(trace.states?.[i]?.[k])))) return falls;
  let pushes;
  try { pushes = sieges(trace); } catch { return falls; }
  pushes.forEach((push, i) => {
    if (push.same_name || !Number.isFinite(push.fell_at) || !Number.isFinite(push.from)) return;
    const hits = trace.buildings.filter(r => r?.[1] === push.building);
    if (hits.length !== 1 || hits[0][0] !== push.fell_at) return;
    falls.set(hits[0], falls.has(hits[0]) ? null : { cite:'sieges:'+hero+':'+(i+1), pushFrom:push.from });
  });
  return falls;
}

// The fight reports name the first real death. Engagement, sampled
// positions and individual actions each have a separate clock.
function firstDeaths(trace, seats, player) {
  const out = new Map();
  const refs = new Map(trace.deaths.map((d,i) => [d,'log:death:'+i]));
  matchFights(trace).forEach((fight, i) => {
    const { from, deaths } = fight;
    if (deaths[0]?.[0] !== from || deaths[1]?.[0] === from) return;
    const aliases = ['fight:' + (i+1), ...seats.map(h => 'fights:' + h.key + ':' + (i+1))];
    // A cited fight can start before that death. Only expose the same
    // engagement window used by fight_report for a confirmed participant.
    let fightFrom, fightSeats, fightCenter;
    if (Array.isArray(trace.damage) && trace.damage.length) {
      try {
        const part = fightParticipation(trace,fight);
        if (part.took_part.has(player) && Number.isFinite(part.engaged_at) && part.engaged_at < from) {
          fightFrom = part.engaged_at;
          fightSeats = [...part.took_part];
          if (!part.has_missing_spots && Number.isFinite(part.at?.x) && Number.isFinite(part.at?.y)) {
            fightCenter = [part.at.x,part.at.y];
          }
        }
      } catch { /* Incomplete traces can still identify the death. */ }
    }
    // The public player can replay this ordered group only if it can
    // resolve every original death. Never regroup a filtered projection.
    const group = fightSeats && deaths.map(d=>refs.get(d));
    out.set(deaths[0], {aliases,fightFrom,fightSeats,fightCenter,
      ...(group?.every(Boolean) && {fightDeaths:group})});
  });
  return out;
}

// farm_report counts opposing buildings in log order for each side.
// Both Tier 4 towers count, but neither can be identified by its name.
function objectiveRefs(trace, seats, name) {
  const out = new Map(), lost = { 2:0, 3:0 };
  let complete = true;
  for (const row of Array.isArray(trace.buildings) ? trace.buildings : []) {
    const key = name(row?.[1]);
    if (!key) { complete = false; continue; }
    const owner = buildingTeam(key);
    if (!owner || !FARM_OBJECTIVE.test(key)) continue;
    const n = ++lost[owner];
    if (out.has(key) || key.includes('_tower4')) { out.set(key, undefined); continue; }
    const refs = ['building:' + unit(key)];
    if (complete) for (const h of seats) if (h.team !== owner) refs.push('farm:' + h.key + ':b' + n);
    out.set(key, refs);
  }
  return out;
}

// Recheck the minute from the replay alone. A net worth chart measures
// something different, and a gap can change the numbering of later runs.
function leadPeaks(seat, series) {
  if (!series?.every(Number.isFinite)) return null;
  return leadWindows(series).map(({first,peak,who},i)=>({
    ref:'window:'+seat.key+':'+(i+1), from:first*60, t:peak.m*60, value:Math.abs(peak.v), ahead:who,
  }));
}

// On-demand native samples. No interpolation on the wire. Include one
// neighbouring sample on either side so the camera can cross a chunk edge.
export function playbackFrames(trace, hero, segment) {
  if (!trace?.heroes?.some(h => h.key === hero)) return { status: 'unknown_hero' };
  if (process.env.DOTA2AI_REPLAY_MOTION==='0' || !Number.isSafeInteger(segment) || segment < 0 || !trace.frames ||
      trace.frames.length !== trace.heroes.length) return { status: 'no_frames' };
  const from = segment * SEGMENT_SECONDS;
  const to = Math.min(from + SEGMENT_SECONDS, gameEnd(trace), trace.t0 + trace.n - 1 + 0.999);
  if (!(to > from)) return { status: 'no_frames' };
  const heroes = trace.heroes.map((h, i) => {
    const src = trace.frames[i]?.samples;
    if (!Array.isArray(src) || !uniqueUnit(trace,i)) return null;
    const samples = [];
    for (const row of src) {
      if (!Array.isArray(row) || !Number.isFinite(row[0]) || row[0] < from - .4 || row[0] > to + .4 ||
          !Number.isFinite(row[1]) || !Number.isFinite(row[2])) continue;
      const [t,x,y,alive,hp,max,mana,level] = row;
      if (samples.length && t <= samples.at(-1)[0]) return null;
      samples.push([t,x,y,alive === 1 || alive === 0 ? alive : null,num(hp),num(max),num(mana),num(level)]);
    }
    return samples.length ? { hero: engineKey(h.key), samples } : null;
  });
  return { status:'ok', match_id:String(trace.match_id), me:hero, segment, from, to, heroes };
}

function slotHistory(rows, remember) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const history = [];
  for (const row of rows) {
    if (!Array.isArray(row) || !Number.isFinite(row[0]) || !Number.isFinite(row[1]) || row[1]<=row[0] ||
        !Array.isArray(row[2]) || (history.length && history.at(-1)[1]>row[0])) return null;
    const slots = [];
    for (const item of row[2]) {
      if (!Array.isArray(item) || !Number.isInteger(item[0]) || item[0]<0 || item[0]>17 ||
          (item[0]>8 && item[0]<15) || !engineKey(item[1]) || !item[1].startsWith('item_') ||
          slots.some(s => s[0] === item[0])) return null;
      slots.push([item[0],remember(item[1]),num(item[2])]);
    }
    history.push([row[0],row[1],slots]);
  }
  return history;
}

export function playbackOf(trace, hero, lang = 'en') {
  return project(trace, hero, lang, false);
}

// Personal notes need the same action identities, ties and match coverage
// as the actual board. They never draw a frame or follow fight/siege links.
export function playerClipSource(trace) {
  return project(trace, trace?.heroes?.[0]?.key, 'en', true);
}

function project(trace, hero, lang, clipsOnly) {
  const roster = trace?.heroes;
  const seat = roster?.find(h => h.key === hero);
  if (!seat) return { status: 'unknown_hero' };
  if (![2,3].includes(seat.team) || !roster.every(h => [2,3].includes(h.team))) return { status: 'no_teams' };
  if (!Number.isSafeInteger(trace.t0) || !Number.isSafeInteger(trace.n) || trace.n < 1 ||
      !Array.isArray(trace.states) || !Array.isArray(trace.names)) return { status: 'no_trace' };
  const name = i => engineKey(trace.names[i]);
  const heroIndex = new Map(roster.map((h,i) => [h.npc, i]));
  const who = i => heroIndex.get(name(i)) ?? null;
  const from = Math.max(0, trace.t0);
  const fort = recordedAncientFall(trace);
  const to = fort ?? trace.t0 + trace.n - 1;
  if (to <= from || to - from > 86400) return { status: 'no_trace' };
  const start = from - trace.t0, n = Math.floor(to) - from + 1;
  const keys = new Set();
  const remember = k => { if (k) keys.add(k); return k; };
  const gaps = [];
  let any = false;
  const heroes = roster.map((h,i) => {
    const st = trace.states[i];
    if (clipsOnly) {
      // Retain the board's live-position requirement, including for a
      // recording that begins late or runs past the Ancient falling.
      for (let k = start; !any && k < start + n; k++) {
        any = st?.alive?.[k] === 1 && Number.isFinite(st?.x?.[k]) && Number.isFinite(st?.y?.[k]);
      }
    }
    const samples = clipsOnly ? null : Array.from({ length: n }, (_,j) => {
      const k = start + j;
      const x = num(st?.x?.[k]), y = num(st?.y?.[k]);
      if (x == null || y == null) return null;
      const alive = st?.alive?.[k];
      if (alive === 1) any = true;
      return [x, y, alive === 1 || alive === 0 ? alive : null,
        num(st?.hp?.[k]), num(st?.max_hp?.[k]), num(st?.mana?.[k]), num(st?.level?.[k])];
    });
    const control = trace.controls?.[i], items = trace.items?.[i], abilities = trace.abilities?.[i];
    const controlSpans = clipsOnly ? null : observedControls(control);
    const inventory = !clipsOnly && items ? Object.entries(items).flatMap(([k,v]) =>
      engineKey(k) && k.startsWith('item_') && !k.startsWith('item_recipe_') && v?.held
        ? [{ key: remember(k), held: spans(v.held), cd: timers(v.cd) }] : []) : null;
    const spells = abilities ? Object.entries(abilities).flatMap(([k,v]) => {
      if (!engineKey(k) || isNonCombatAbility(k) || !v?.levels?.some(([t,level]) => Number.isFinite(t) && level > 0)) return [];
      if (clipsOnly) return [{ key:k, ultimate:isUltimate(k) }];
      return [{ key: remember(k), ultimate: isUltimate(k), cd: timers(v.cd),
        levels: v.levels.filter(([t,l]) => Number.isFinite(t) && Number.isFinite(l)).map(([t,l]) => [t,l]) }];
    }) : null;
    const slots = !clipsOnly && uniqueUnit(trace,i) ? slotHistory(trace.frames?.[i]?.inventory,remember) : null;
    return {
      hero: remember(h.key), side: i === heroIndex.get(seat.npc) ? 'me' : h.team === seat.team ? 'ally' : 'enemy',
      ...(slots ? { slots } : {}),
      ...(uniqueUnit(trace,i) ? { singleBody:true } : {}),
      icon: heroByKey(h.key)?.internalSlug ?? null, samples, controls: controlSpans, items: inventory, abilities: spells,
    };
  });
  if (!any) return { status: 'no_positions' };
  const rows = [];
  // Death classification looks ahead in the entire stream for a new life.
  // One missing entry makes both that classification and fight ids unsafe.
  const intact = rows => Array.isArray(rows) && Array.from(rows).every(r => Array.isArray(r) && Number.isFinite(r[0]));
  const intactDeaths = intact(trace.deaths);
  // Streams are stored separately. Keep original indices in public refs,
  // and restore combat-log order within a shared tenth where known.
  const sourceRow = { casts: 4, item_uses: 3, deaths: 3, buildings: 3, roshan_kills: 3, modifiers: 7 };
  const read = (field, project) => {
    if (!Array.isArray(trace[field]) || (field==='deaths' && !intactDeaths)) { gaps.push(field); return; }
    trace[field].forEach((row,i) => {
      if (!Array.isArray(row)) return;
      const t = row[0];
      if (Number.isFinite(t) && t >= from && t <= to) {
        const out = project(row, i);
        if (out) {
          const n = row[sourceRow[field]];
          rows.push({ log: Number.isInteger(n) ? n : Infinity, event: { t, ...out } });
        }
      }
    });
  };
  // Audit refs count casts by the same unit and ability, including before
  // the horn. Preserve source order on equal timestamps, as abilityAudit
  // does. An automatic activation may be absent from the cast log.
  const ordinal = (rows, group) => {
    const counts = new Map(), result = new Map();
    if (!intact(rows)) return result;
    for (const row of [...rows].sort((a,b) => a[0]-b[0])) {
      const prefix = group(row);
      if (!prefix) continue;
      const n = (counts.get(prefix) ?? 0) + 1;
      counts.set(prefix,n);
      result.set(row,prefix+':'+n);
    }
    return result;
  };
  const casts = ordinal(trace.casts, ([,by,k]) => {
    const actor = roster[who(by)]?.key, key = name(k);
    if (!actor || !key || AUTO_TRIGGERED_ACTIVE_ABILITIES.has(key)) return null;
    return 'cast:'+actor+':'+(key.startsWith(actor+'_') ? key.slice(actor.length+1) : key);
  });
  const deaths = ordinal(trace.deaths, row => {
    const target = roster[who(row[1])]?.key;
    return target && classifyDeath(trace,row).real ? 'death:'+target : null;
  });
  read('casts', ([,by,k,target], i) => who(by) != null && name(k)
    ? { kind: 'cast', actor: who(by), target: who(target), key: remember(name(k)), ref: 'log:cast:' + i,
      cite:casts.get(trace.casts[i]) } : null);
  read('item_uses', ([,by,k,,target], i) => who(by) != null && name(k)
    ? { kind: 'item', actor: who(by), target: who(target), key: remember(name(k)), ref: 'log:item_use:' + i } : null);
  const seats = roster.filter(h => engineKey(h.key));
  const fights = !clipsOnly && intactDeaths ? firstDeaths(trace, seats, roster.indexOf(seat)) : new Map();
  const revivals = intactDeaths ? resurrections(trace) : [];
  read('deaths', (row, i) => {
    const target = who(row[1]);
    if (target == null) return null;
    const c = classifyDeath(trace, row);
    if (c.by === 'clone') return null;
    let cite = deaths.get(row);
    if (!c.real) {
      const own = revivals.filter(r => r.heroIndex === target);
      const hits = own.filter(r => r.t === row[0] && r.row === row[3]);
      if (hits.length === 1) cite = 'resurrection:' + roster[target].key + ':' + (own.indexOf(hits[0])+1);
    }
    return { kind: c.real ? 'death' : 'revive', target, actor: who(row[2]),
      key: c.real ? null : engineKey(c.by), ref: 'log:death:' + i, cite, ...fights.get(row) };
  });
  // A decision may be about the moment the tower fell rather than the
  // first hit. Link only an unambiguous logged destruction, using the same
  // order as siege_report. Both towers by the Ancient can share a name.
  const falls = clipsOnly ? new Map() : siegeFalls(trace, hero);
  const objectives = clipsOnly ? new Map() : objectiveRefs(trace, seats, name);
  read('buildings', ([,b], i) => {
    const m = /^npc_dota_(goodguys|badguys)_(tower[1-4]|melee_rax|range_rax|fort)(?:_(top|mid|bot))?$/.exec(name(b) ?? '');
    if (!m) return null;
    return { kind: 'building', side: (m[1] === 'goodguys' ? 2 : 3) === seat.team ? 'ally' : 'enemy',
      key: m[2], lane: m[3] ?? null, ref: 'log:building:' + i,
      aliases:objectives.get(name(b)), ...falls.get(trace.buildings[i]) };
  });
  read('roshan_kills', ([,by], i) => ({ kind: 'roshan', actor: who(by), ref: 'log:roshan_kill:' + i }));
  read('modifiers', ([,on,k,by,added], i) => {
    const key = name(k);
    if (added !== 1 || who(on) == null || !modifierImpact(key)) return null;
    return { kind: 'effect', key: remember(key), actor: who(by), target: who(on), ref: 'log:effect:' + i };
  });
  rows.sort((a,b) => a.event.t - b.event.t || a.log - b.log);
  // Evidence can name a combat-log row inside a time range. Two spells
  // recorded at the same tenth need separate destinations on the board.
  const events = rows.map(({ log, event }) => Number.isSafeInteger(log) ? { ...event, row:log } : event);
  // Seeing the Ancient fall says nothing about a late recording's opening.
  const full = !from && roster.length===10 && roster.filter(h=>h.team===seat.team).length===5;
  const facts = replayFacts(trace,remember,seat.team,to,full && to===fort);
  if (clipsOnly) return {status:'ok',match_id:String(trace.match_id),from,to,facts,heroes,events};
  // Use the same series for the plot and its cited peaks. Limit the XP
  // reader to the playback horizon even when samples trail the ancient.
  const orient = data => data?.lead.slice(0, Math.floor(to/60)+1)
    .map(v => v == null || seat.team === 2 || !v ? v : -v) ?? null;
  const buildings = Array.isArray(trace.buildings) && trace.buildings.every(Array.isArray);
  const gold = (buildings || trace.buildings == null) && gameEnd(trace)===to ? goldLead(trace) : null;
  const lead = orient(gold);
  const xp = full ? orient(xpLeadOf({...trace, n:start+n})) : null;
  const earned = gold?.source === 'replay_gold_log';
  const trends = full && (lead || xp) ? {
    xp, gold:lead ? { lead, kind:earned ? 'income' : 'net_worth' } : null,
  } : null;
  const fronts=waveTrack(trace,from,n,seat.team);
  const farm=farmTrack(trace,from,to);
  return { status: 'ok', match_id: String(trace.match_id), me: hero, from, to, facts,
    ...(fronts?{fronts}:{}),...(farm?{farm}:{}),
    ...(process.env.DOTA2AI_REPLAY_3D==='0' ? {mapOnly:true} : {}),
    ...(process.env.DOTA2AI_REPLAY_MOTION!=='0' && trace.frames?.some(f => f?.samples?.length) ? { segmentSeconds:SEGMENT_SECONDS } : {}),
    home: seat.team === 2 ? 'southwest' : 'northeast',
    end: to === fort ? 'ancient' : 'last_sample', half: MAP_WORLD_HALF, interval: 1,
    names: namesIn([...keys], lang), heroes, events, gaps, trends,
    leadPeaks:buildings && earned ? leadPeaks(seat,lead) : null };
}
