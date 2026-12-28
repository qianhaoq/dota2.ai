/**
 * Check a small set of relational claims. A clock, actor and number can each be
 * real while the sentence joining them is false. Index only the records the
 * current run actually showed, never the raw trace, other games or the replay
 * fetched later by the evidence reader. These checks cannot assign blame.
 */
import { CLOCK_RE, clockToSeconds } from './factEnvelope.js';

const list = v => Array.isArray(v) ? v : [];
const clocks = s => String(s ?? '').match(CLOCK_RE) ?? [];
const stamp = t => Math.floor(t / 60) + ':' + String(Math.floor(t) % 60).padStart(2, '0');
const uncertain = /(?:[?？]|不能|不足以|不代表|不该|避免|不要|下次|下把|不必|无需|别|并非|未必|没|不会|无法|是否|不是|如果|假如|若|可能|\b(?:if|could|would|avoid|not|never|cannot|can['’]t|(?:do|does|did|would|could|should)n['’]t|no|sin|si|evita|quizás)\b|(?:^|\s)(?:не|если|нельзя|возможно)\s)/iu;
const conditional = /(?:如果|假如|若|下次|下把|\b(?:if|si)\b|(?:^|\s)если\s)/iu;
const solo = /单杀|(?:^|\b)solo[- ]kill(?:ed|s)?\b|(?:mataste|mató) (?:tú )?solo\b|уби(?:л[аи]?|ть) в соло/iu;
const taunt = /(?:吃(?:了|到)?(?:[\d. ]+秒)?嘲讽|被(?:斧王)?嘲讽|被斧王吼住)|you (?:were|got) taunted|тебя (?:спровоцировал|заставили атаковать)|te provocaron/iu;
const early = /(?:前\s*(?:10|十)\s*分|(?:10|十)\s*分钟前|before 10(?::00)?|first (?:10|ten) min|до 10(?:-й)? минут|primeros 10 min)/iu;
const lanes = [
  ['bot_lane', /下路|bottom(?: lane)?|bot lane|нижн\p{L}* лини\p{L}*|línea inferior/iu],
  ['top_lane', /上路|top(?: lane)?\b|верхн\p{L}* лини\p{L}*|línea superior/iu],
  ['mid', /中路|\bmid(?: lane)?\b|средн\p{L}* лини\p{L}*|línea central/iu],
];
const deaths = /(?:死(?:了|掉)?|阵亡(?:了)?|died|moriste|умер(?:ла)?)\s*(\d+)\s*(?:次|times|veces|раз)/iu;
const deathRef = /^death:([^:]+):\d+/;

export function playChecks(player, names = {}, otherActor = () => false) {
  const records = new Map();
  let lane = null;
  function observe(row) {
    const key = row.ref;
    if (typeof key !== 'string') return;
    if (player && key === 'lane:' + player && Array.isArray(row.my_deaths_before_10_00)) lane = row.my_deaths_before_10_00;
    if (/^(?:timeline|cast|fights|death):/.test(key)) {
      // A later overview can repeat a child ref. Preserve the exact fields
      // already returned by the detailed lookup of that same ref.
      const merged = records.get(key) ?? {};
      for (const [k, v] of Object.entries(row)) {
        if (v != null && merged[k] == null) merged[k] = v;
      }
      records.set(key, merged);
    }
  }

  function contradictions(text, refs = [], cue = null) {
    const errors = new Set();
    const cited = [...new Set(refs)].map(r => records.get(r)).filter(Boolean);
    for (const sentence of String(text ?? '').split(/[。！!；;\n]|(?<=\.)\s+/)) {
      if (!sentence || conditional.test(sentence)) continue;
      if (early.test(sentence) && lane?.length && !uncertain.test(sentence)) {
        const mentioned = sentence.split(/[，,]/).find(clause => deaths.test(clause));
        const claim = deaths.exec(mentioned ?? '');
        const named = lanes.filter(([, re]) => re.test(mentioned ?? ''));
        if (claim && named.length === 1 && Number(claim[1]) === lane.length && !otherActor(mentioned, claim.index)) {
          const [place] = named[0];
          const other = lane.find(d => {
            const pos = d?.last_alive_sample?.region;
            return typeof pos === 'string' && /_(?:bot_lane|top_lane|mid)$/.test(pos) && !pos.endsWith('_'+place);
          });
          if (other) errors.add(other.clock + ' last alive in ' + other.last_alive_sample.region + '. The early death count covers all lanes.');
        }
      }
      for (const clause of sentence.split(/[，,]|[—–]{2}/)) {
        if (!solo.test(clause) || uncertain.test(clause)) continue;
        const rows = cited.flatMap(r => [...list(r.events), ...list(r.deaths_within_12s), ...list(r.other_deaths)]);
        const hit = rows.find(d => d?.killer === player && Object.keys(d.recent_damage_buckets?.by_hero ?? {}).some(h => h !== player));
        errors.add('Solo kill not established. ' + (hit
          ? hit.clock + ' ' + hit.hero + ' took damage from ' + Object.keys(hit.recent_damage_buckets.by_hero).join(', ')
          : 'A last hit does not exclude allied damage, control or saves.'));
      }
      const explicit = clocks(sentence);
      const at = explicit.length ? explicit : clocks(cue);
      // A story may pause before a death. Its clock disambiguates multiple
      // records, but cannot invalidate the only cited player's death.
      if (taunt.test(sentence) && player) {
        const citedDeaths = cited.filter(x => deathRef.test(x.ref));
        const own = citedDeaths.filter(x => deathRef.exec(x.ref)[1] === player);
        const events = explicit.length || own.length > 1 && at.length ? own.filter(x => at.includes(x.clock)) : own;
        for (const clause of sentence.split(/[，,]/)) {
          const m = taunt.exec(clause);
          if (!m || uncertain.test(clause) || otherActor(clause, m.index)) continue;
          if (citedDeaths.length && !own.length && /你|\byou\b|тебя|te provocaron/iu.test(clause)) {
            errors.add(citedDeaths[0].ref + ' is another hero’s death, not ' + player + '’s control record.');
          }
          if (events.length !== 1) continue;
          const row = events[0];
          const kinds = Array.isArray(row.control_intervals)
            ? row.control_intervals.map(c => c?.kind).filter(Boolean) : list(row.observed_controls);
          if (!kinds.includes('taunted')) {
            errors.add(row.ref + ' at ' + row.clock + ' does not establish a taunt. Recorded controls: ' + (kinds.join(', ') || 'unknown'));
          }
        }
      }
      if (!player || uncertain.test(sentence) || !/(先倒|先死|died first|murió primero|умер первым)/iu.test(sentence)) continue;
      for (const row of cited) {
        const events = row.deaths_in_order ?? list(row.events).filter(e => e.kind === 'death');
        for (const me of list(events).filter(e => e.hero === player && at.includes(e.clock))) {
          for (const other of list(events)) {
            if (other.hero === player || !names[other.hero] || other.clock !== me.clock || !(other.t > me.t)) continue;
            const claim = sentence.split(names[other.hero]).slice(1).some(s => /^\s*(?:先倒|先死|died first|murió primero|умер первым).{0,10}(?:你|you|tú|ты)/iu.test(s));
            if (claim) errors.add(row.ref + ' ' + me.clock + ' death order: ' + me.hero + ' then ' + other.hero);
          }
        }
      }
    }
    return [...errors];
  }
  // A long report can bury the opener under the damage and kill counts. On
  // repair, bring the facts around the author's own pauses back together. No
  // new lookup or synthetic reference, no inferred causation or priorities.
  function revisit(review) {
    if (!player) return [];
    const notes = new Map();
    const fights = [...records.values()].filter(r => r.ref.startsWith('fights:' + player + ':') && (r.deaths_in_order?.length || r.opener));
    for (const card of [...list(review?.story), ...list(review?.findings), ...list(review?.highlights)]) {
      const times = clocks(card?.clock).map(clockToSeconds).filter(Number.isFinite);
      const refs = list(card?.evidence).flatMap(e => list(e?.refs));
      for (const key of refs) {
        const row = records.get(key);
        if (!row) continue;
        if (Number.isFinite(row.t)) times.push(Math.floor(row.t));
        if (deathRef.exec(key)?.[1] === player) {
          const block = row.control_intervals ?? row.observed_controls;
          const jumps = row.enemies?.gap_closers ?? row.initiation_gap_closers;
          if (block?.length || jumps?.length) notes.set(key, {
            ref: key, clock: row.clock, sampled_controls: block, gap_closers: jumps,
            hp_pct_at_final_spell_block_start: row.controls?.hp_pct_at_final_spell_block_start ?? row.hp_pct_at_final_spell_block_start,
          });
        }
      }
      for (const f of fights) {
        const start = clockToSeconds(f.engaged_at);
        const end = f.deaths_in_order?.at(-1)?.t ?? clockToSeconds(f.clock);
        if (!refs.includes(f.ref) && !(start != null && times.some(t => t >= start && t <= end))) continue;
        const { ref, opener, my_first_logged_hit_or_control, deaths_in_order, first_structure_losses } = f;
        notes.set(ref, { ref, opener, my_first_logged_hit_or_control, deaths_in_order, first_structure_losses });
      }
    }
    return [...notes.values()].filter(n => JSON.stringify(n).length <= 1000).slice(0, 4);
  }
  return { observe, contradictions, revisit };
}

// Only adjudicate a concrete use during the play being reviewed. A proposed
// purchase or future build is not a claim that the item was in inventory.
export function beforeDelivery(action, title, held, otherActor = () => false) {
  if (typeof action?.do !== 'string' || !held.size) return [];
  if (/拿到|到手|有了|买到|做出|出完|下次|once|after getting|when you (?:get|have)|(?:when|after|on) (?:it arrives|delivery)|conseguir|после покупки/iu.test(action.when)) return [];
  const text = action.do.toLowerCase().replace(/之鞋/g, '鞋');
  if (/买|出装|等到|拿到后|到手后|做出|补出|下次|下把|buy|purchase|after getting|compr|купи/iu.test(text)) return [];
  const when = clocks(action.when + ' ' + text);
  const fallback = clocks(title + ' ' + action.why);
  const times = (when.length ? when : fallback).map(clockToSeconds).filter(Number.isFinite);
  if (!times.length || Math.max(...times) - Math.min(...times) > 30) return [];
  const errors = [];
  for (const { t, names, key } of held.values()) {
    if (Math.floor(t) <= Math.max(...times)) continue;
    for (const name of names) {
      const word = name.toLowerCase().replace(/之鞋$/, '鞋');
      const at = text.indexOf(word);
      if (at < 0) continue;
      // "When Axe jumps, pop BKB" addresses the player despite the
      // explicitly named opponent in the preceding trigger clause.
      const local = text.slice(0, at).split(/[，,。]/).pop();
      if (otherActor(local, local.length)) continue;
      const before = local.slice(-28);
      if (uncertain.test(before) || /不用|不要|还没|等|之后|以后|队友|让|once|when you get|do not|don't/iu.test(before)) continue;
      if (/(?:用|开|按|吃|交|靠|use |activate |pop |usa |activa |нажми |используй )[^。]{0,12}$/iu.test(before)) {
        errors.push(key + ' first held ' + stamp(t) + ', after ' + stamp(Math.max(...times)) + '.');
        break;
      }
    }
  }
  return errors;
}
