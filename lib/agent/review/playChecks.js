/**
 * Check a small set of relational claims. A clock, actor and number can each be
 * real while the sentence joining them is false. Index only the records the
 * current run actually showed, never the raw trace, other games or the replay
 * fetched later by the evidence reader. These checks cannot assign blame.
 */
import { CLOCK_RE, clockToSeconds } from './factEnvelope.js';
import { normalizeZhHeroMisnames, readerKeyPattern } from './zhHeroNames.js';
import { combatCheck, orderReminder } from './combatOrder.js';
import { checkItemDeaths } from './itemDeathClaims.js';
import { checkCastClaims } from './castClaims.js';
import { checkGold } from './goldCheck.js';
import { fightOrigin, namesDistance } from './fightDistance.js';
import { checkPair } from './attackType.js';
import { goldSample } from '../../../packages/review-engine/src/trace/fightGold.js';
import { GOLD_LEAD_SOURCE } from '../../../packages/review-engine/src/trace/index.js';
import { HERO_INPUT_ALIASES, heroByKey } from '../../../packages/review-engine/src/staticHeroes.js';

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

// A charge count alone cannot settle whether the item could be used.
// Challenge an explicit ready / missed-use claim only at the cited death.
function checkCharges(sentence, cited, player, otherActor, at, errors) {
  if (!player || at.length !== 1 || /[?？]|(?:并非|不是说|以为)|\b(?:might|thought|quizás)\b/iu.test(sentence)) return;
  const m = /(小?魔棒|大魔棒|魔杖|\bmagic (?:stick|wand)\b|palo mágico|varita mágica)/iu.exec(sentence);
  if (!m || otherActor(sentence,m.index)) return;
  const item = /大魔棒|魔杖|wand|varita/iu.test(m[0]) ? 'magic_wand' : 'magic_stick';
  const before = sentence.slice(0,m.index).replace(CLOCK_RE,'').trim();
  const rest = sentence.slice(m.index+m[0].length).trim().replace(/\.$/,'');
  if (uncertain.test(before) || /(?:等|直到|不代表|并非|并不|并不是|否认|\b(?:before|until|antes|hasta)\b|пока|ждать)/iu.test(before)) return;
  const ready = /^(?:[,，:：]\s*)?(?:你的?|your|tu|el|la|твой|твоя)?$/iu.test(before) &&
    /^(?:(?:已经|已)?(?:转好|可用|可以按|冷却完毕)|(?:(?:was|is) )?(?:ready|off cooldown)|(?:был[ао]? )?готов[ао]?|(?:estaba )?list[oa])(?=$|[，,、:：])/iu.test(rest);
  const missed = !/冷却|没转好|按不出|还差|\b(?:cd|cooldown|recarga)\b|перезаряд/iu.test(sentence) &&
    /^(?:还?有|had |tenía )?\s*(\d+)\s*(?:层\s*(?:却|但)没(?:按|用|开)(?=$|[，,、])|charges? but (?:you )?(?:didn['’]t|did not) use it|заряд\p{L}*,? но ты не использовал|cargas? pero no (?:lo |la )?usaste)/iu.exec(rest);
  if (!ready && !missed) return;
  const rows = cited.filter(r => deathRef.exec(r.ref)?.[1] === player && clockToSeconds(r.clock) === clockToSeconds(at[0]));
  if (rows.length !== 1) return;
  const timer = list(rows[0].charge_item_cooldowns).find(x => x.item === item);
  if (!(timer?.cooldown_left_at_death > 0)) return;
  // The combat log can show an activation and death within one printed
  // second. The item could have been ready at the start of that second.
  const start = clockToSeconds(timer.cooldown_from);
  if (start == null || start >= clockToSeconds(at[0])) return;
  if (!ready && (!missed || !timer.last_use_in_window || Number(missed[1]) !== timer.charges)) return;
  const use = timer.last_use_in_window ? ' Last recorded use in this window: ' + timer.last_use_in_window + '.' : '';
  errors.add(rows[0].ref + ' at ' + rows[0].clock + ': ' + item + ' had ' + timer.charges +
    ' charges but was on cooldown (' + timer.cooldown_left_at_death + 's left).' + use);
}

// Use the structure's own replay identifier, never infer the player's faction.
// A team name next to a verb ("Dire took ...") does not identify a tower.
function checkTower(sentence, records, at, errors) {
  if (at.length !== 1 || !/塔|tower|torre|башн/iu.test(sentence)) return;
  const match = /(天辉|夜魇)(?:的)?\s*([上下中])路\s*([一二三123])\s*塔/u.exec(sentence)
    ?? /\b(Radiant|Dire)(?:'s|’s)?\s+(top|mid|bot(?:tom)?)\s+(?:tier[- ]?|t)([123])\s+tower\b/iu.exec(sentence);
  if (!match) return;
  // A reference to the tower on the other side (e.g. one still standing)
  // isn't a claim that it fell. Bind the destruction verb to this noun.
  const before = sentence.slice(0, match.index).trimEnd();
  const after = sentence.slice(match.index + match[0].length).trimStart();
  if (/(?:未|不|难以|想|打算|准备|去|可|能)(?:拆|拔|推|拿)/u.test(before)
    || !/(?:拆掉|拆下|拆了|拔掉|拔了|推掉|推了|拿下|推平|拆毁|摧毁)(?:了)?$|\b(?:took|lost|destroyed|razed|demolished)(?: the)?$/iu.test(before)
    && !/^(?:也|就|已|已经|被|被人)?(?:倒了|掉了|被拆掉|被推掉|被拆(?:了|毁|$|[、，,。])|告破|摧毁|被摧毁|被拔掉)|^(?:fell|went down|was (?:destroyed|lost|taken))\b/iu.test(after)) return;
  const team = /天辉|radiant/i.test(match[1]) ? 'goodguys' : 'badguys';
  const lane = ({ 上:'top', 下:'bot', 中:'mid', bottom:'bot' })[match[2].toLowerCase()] ?? match[2].toLowerCase();
  const tier = ({ 一:'1', 二:'2', 三:'3' })[match[3]] ?? match[3];
  const suffix = '_tower' + tier + '_' + lane;
  const seen = new Map();
  for (const r of records) {
    // A push clock is its start. Use only records of the actual fall.
    const losses = [...list(r.events).filter(e => e.kind === 'building'), ...list(r.buildings),
      ...list(r.buildings_winners_took), ...list(r.losers_took_back), ...list(r.buildings_takers_took_next)];
    if (r.kind === 'after_a_tower_fell') losses.push(r);
    for (const event of losses) {
      if (!event?.clock || clockToSeconds(event.clock) !== clockToSeconds(at[0])) continue;
      if (['goodguys' + suffix, 'badguys' + suffix].includes(event.building)) seen.set(event.building, event);
    }
  }
  if (seen.size === 1 && !seen.has(team + suffix)) {
    const tower = [...seen.values()][0];
    errors.add(at[0] + ' ' + tower.building + (tower.lost_by ? ' lost by ' + tower.lost_by : '') + '. Use the recorded side.');
  }
}

// A death's damage period can overlap only part of the stun. Catch a
// specific attacker total moved into the wrong period. Absence from the list
// alone is not evidence that a teammate could not help.
function checkStunDamage(sentence, cited, names, errors) {
  if (!/伤害|damage|daño|урон/iu.test(sentence)) return;
  const casts = cited.filter(r => r.target_follow_up?.hits?.length && r.target);
  if (casts.length !== 1) return;
  const row = casts[0];
  const victim = list(row.deaths_within_12s).find(d => d.hero === row.target);
  for (const clause of sentence.replace(/(\d),(?=\d{3}\b)/g, '$1').split(/[，,]/)) {
    if (!/眩晕(?:期间|中|内)|晕(?:住)?期间|晕中|during (?:the )?stun|durante el aturdimiento|за стан|во время оглушения/iu.test(clause)) continue;
    const amount = /(\d+)\s*(?:点?伤害|damage|(?:de )?daño|урона)/iu.exec(clause);
    if (!amount || uncertain.test(clause) || /受到|吃了|took|received|recibió|получил/iu.test(clause)) continue;
    const value = Number(amount[1]);
    const subject = clause.slice(0, amount.index).toLowerCase();
    const matches = Object.keys(names).filter(h => h !== row.target && typeof names[h] === 'string' && names[h] && subject.includes(names[h].toLowerCase()));
    if (matches.length !== 1) continue;
    const hero = matches[0];
    const victimAt = typeof names[row.target] === 'string' ? subject.indexOf(names[row.target].toLowerCase()) : -1;
    if (victimAt >= 0 && victimAt < subject.indexOf(names[hero].toLowerCase())) continue;
    const hits = row.target_follow_up.hits.filter(h => h.hero === hero);
    const hit = hits.find(h => h.source === 'hero');
    if (!hit || value <= hits.reduce((n,h) => n + (h.inside_damage ?? 0) + (h.boundary_damage ?? 0), 0)) continue;
    const source = value === hit.distance_at_cast_sample || value === row.positions_from_caster?.distance?.[hero] ? 'cast distance'
      : value === victim?.recent_damage_buckets?.by_hero?.[hero] ? 'damage before death' : null;
    if (source) errors.add(row.ref + ' ' + hero + ' ' + value + ' is ' + source + ', not established during stun.'
      + (hit.first_full_second_after ? ' First later full second ' + hit.first_full_second_after + '.' : ''));
  }
}

export function playChecks(player, names = {}, otherActor = () => false, spellNames = {}, sides = {}, attacks) {
  const records = new Map();
  const audits = new Map();
  const builds = new Map();
  // An English name can survive in Chinese prose, even though the final
  // display pass rewrites only lowercase keys. Limit all aliases to this game.
  const labels = Object.create(null);
  const identifiers = Object.create(null);
  for (const [key, display] of Object.entries(names)) {
    const hero = heroByKey(key);
    if (typeof display !== 'string' || !display) continue;
    for (const alias of [key, hero?.nameEn, hero?.nameZh, ...(HERO_INPUT_ALIASES[hero?.id] ?? [])]) {
      if (alias && attacks) {
        const id = alias.toLowerCase();
        identifiers[id] = id in identifiers && identifiers[id] !== key ? null : key;
      }
      if (!alias || alias.length < 3 && /^[a-z]+$/i.test(alias)) continue;
      const k = alias.toLowerCase();
      labels[k] = k in labels && labels[k] !== display ? null : display;
    }
  }
  const heroKey = readerKeyPattern(labels, true);
  const pairedNames = readerKeyPattern(identifiers,true,true);
  const checkCombat = combatCheck(player, names, labels, uncertain);
  const positions = new Map();
  const goldSources = new WeakMap();
  let endpoints;
  let lane = null, opponents;
  function observe(row) {
    const key = row.ref;
    if (typeof key !== 'string') return;
    if (player && row.hero === player && (key === 'build:' + player || key.startsWith('build:' + player + ':')) &&
        row.killed_by && Array.isArray(row.my_big_items_in_order)) builds.set(key, row);
    if (player && row.hero === player && row.ability && key.startsWith('audit:' + player + ':') &&
        row.ref_scope === 'summary' && Number.isSafeInteger(row.casts_total)) audits.set(key, row);
    if (player && key==='overview' && row.player_hero===player && Array.isArray(row.lanes_at_10)) {
      const mine = row.lanes_at_10.filter(l=>list(l?.my_team).includes(player));
      if (mine.length===1) opponents=mine[0].enemy;
    }
    // Brief fight rows share the minute basis once on the parent. Associate
    // only actual children of that visible answer, never a ref from another.
    if (row.gold_source_at_engaged_minute) {
      for (const f of list(row.fights)) if (f?.ref) goldSources.set(f, row.gold_source_at_engaged_minute);
    }
    if (row.gold_lead_source && row.top_fights) {
      const source = Object.keys(GOLD_LEAD_SOURCE).find(k => GOLD_LEAD_SOURCE[k] === row.gold_lead_source);
      if (source) for (const f of list(row.top_fights)) if (f?.ref) goldSources.set(f, source);
    }
    if (player && key === 'lane:' + player && Array.isArray(row.my_deaths_before_10_00)) lane = row.my_deaths_before_10_00;
    const origin=/^(?:farm:([^:]+):b|sieges:([^:]+):)\d+$/.exec(key);
    if (origin && row.positions_from_me_at_fall?.distance) {
      positions.set(key,{origin:origin[1] ?? origin[2],sample:row.positions_from_me_at_fall});
    }
    if (/^(?:timeline|cast|fights?|death|decision|phase|tempo|sieges|state):/.test(key) || positions.has(key)) {
      // A later overview can repeat a child ref. Preserve the exact fields
      // already returned by the detailed lookup of that same ref.
      const merged = records.get(key) ?? {};
      if (goldSources.has(row) && row.gold_sample === undefined && !merged.gold_sample) {
        merged.gold_sample = key.startsWith('fight:')
          ? goldSample(row.my_team_gold_lead_before, goldSources.get(row), row.from)
          : goldSample(row.my_team_gold_lead, goldSources.get(row), clockToSeconds(row.engaged_at));
      }
      for (const [k, v] of Object.entries(row)) {
        if (v != null && merged[k] == null) merged[k] = v;
      }
      records.set(key, merged);
    }
  }

  // Only support an exact distance between two named endpoints. Inspect
  // every occurrence of the number so a second, unrelated use is not
  // licensed by the first. No inference from an unlabeled number or from a
  // nearby timestamp, or from a different player's position in the fight.
  function distanceFact(text,n,refs,cue) {
    if (!positions.size || !n || n.decimal || n.percent || n.counted || n.seconds
      || !/^\d+(?:,\d{3})*$/.test(n.text) || /[@#]/.test(text)) return false;
    const rows=refs ? refs.map(k=>positions.get(k)).filter(Boolean) : [...positions.values()];
    if (!rows.length) return false;
    endpoints ??= readerKeyPattern(labels,true,true);
    if (!endpoints) return false;
    let matched=false;
    for (const sentence of text.split(/[。；;!?\n]|(?<=\.)\s+/)) {
      const times=clocks(sentence);
      if (!times.length) times.push(...clocks(cue));
      for (const part of sentence.replace(CLOCK_RE,' ').split(/[，]|(?<!\d),(?!\d)/)) {
        if (!/\d/.test(part)) continue;
        const values=part.match(/\d+(?:,\d{3})*/g) ?? [];
        if (!values.some(v=>Number(v.replaceAll(',',''))===n.value)) continue;
        if (values.length!==1 || (!times.length && !refs?.length)) return false;
        const pair=[];
        const phrase=part.replace(values[0],'#').replace(endpoints,k=>{pair.push(labels[k.toLowerCase()]);return '@';})
          .replace(/你|\b(?:you|ti|tú)\b|(?<!\p{L})(?:тебя|ты)(?!\p{L})/giu,()=>{pair.push(names[player]);return '@';})
          .replace(/\s/g,'').replace(/\.$/,'');
        if (pair.length!==2 || !pair[0] || !pair[1] || pair[0]===pair[1]) return false;
        if (!/(?:@(?:距离?|离)@(?:还有|有|只有|约|仅|大约|是|为)?#(?:码|个?单位)?|@(?:was|is|were|are)?#(?:units?)?(?:away)?from@|@(?:estaba|estabas|está|estás)?a#(?:unidades)?de@|@(?:был[аи]?)?в#(?:единиц(?:ах|ы)?)?от@)$/iu.test(phrase)) return false;
        if (!rows.some(({origin,sample})=>pair.includes(names[origin]) && sample.clock &&
          times.every(t=>clockToSeconds(t)===clockToSeconds(sample.clock)) &&
          Object.entries(sample.distance).some(([k,d])=>d===n.value && names[k]!==names[origin] && pair.includes(names[k])))) return false;
        matched=true;
      }
    }
    return matched;
  }

  // Compare like with like. An observation can disprove a stated timer or
  // fail to establish a proposed cast. It cannot prove a play was possible.
  function samples(rows) {
    if (!player) return [];
    return rows.flatMap(r => {
      if (deathRef.exec(r.ref)?.[1] === player) return [r.opening_sample];
      if (!r.ref.startsWith('fights:'+player+':')) return [];
      return [r.player_samples?.at_engagement, r.player_samples?.at_first_death];
    }).filter(Boolean);
  }
  function spellIndex(text, ability) {
    const name = spellNames[ability];
    if (!name || typeof name !== 'string') return -1;
    return text.toLowerCase().indexOf(name.toLowerCase());
  }
  function actionCheck(action, refs) {
    const text = action.do;
    if (typeof text !== 'string' || typeof action.when !== 'string' || !player) return [];
    if (conditional.test(action.when) || /等|之后|以后|转好|冷却|下次|\b(?:after|once|wait|when ready|cuando|espera)\b|когда|после/iu.test(action.when+' '+text)) return [];
    const at = clocks(text)[0] ?? clocks(action.when)[0];
    if (!at || /\d:\d\d\.\d/.test(action.when+' '+text)) return [];
    const cited = refs.map(k => records.get(k)).filter(Boolean);
    for (const s of samples(cited)) {
      if (clockToSeconds(at) !== clockToSeconds(s.clock)) continue;
      for (const { ability, cooldown_left: cd } of list(s.ultimates)) {
        const pos = spellIndex(text,ability);
        if (!(cd > 1) || pos < 0) continue;
        const before = text.slice(0,pos).trimEnd();
        const clause = before.split(/[，,。；;]/).at(-1);
        if (uncertain.test(clause) || /不|禁止|切勿|\b(?:without|avoid|hold)\b/iu.test(clause)
          || /已有|现成|还在|留着|充能|层数|刷新|重置|\b(?:charges?|already|refresh|reset)\b/iu.test(text)) continue;
        if (!/(?:开|放|交|用|施放|交给|\bcast|\buse|\blanza|\busa|используй|прожми)$/iu.test(before)) continue;
        const actor = before.replace(/(?:对|向|朝|给)(?!面)([^，。\s]{1,12}?)(?=(?:施放|放|交|开|用)$)/u,
          (whole, name) => labels[name.toLowerCase()] ? '' : whole);
        if (otherActor(actor,actor.length)) continue;
        if (cited.some(r => list(r.player_samples?.logged_ultimates_from_engagement).some(
          e => e.ability === ability && e.actor === player && clockToSeconds(e.clock) === clockToSeconds(at)))) continue;
        return [at+' '+ability+' shows '+cd+'s on cooldown. Check charges, existing summons or a reset before recommending immediate use.'];
      }
    }
    return [];
  }

  // A nonparticipant's distance is from the fight center at engagement.
  // It is not a measurement from the caster several seconds later.
  function checkSpacing(sentence, rows, at, errors) {
    if (!player || !/\d{3}/u.test(sentence) || /\d:\d\d\.\d|[?？]/u.test(sentence) || fightOrigin.test(sentence)) return;
    // “Sven was … away, so he could not follow” still asserts a distance.
    for (const clause of sentence.split(/[，]|(?<!\d),|,(?!\d)/u)) {
      if (uncertain.test(clause)) continue;
      const local = clocks(clause);
      const when = local.length ? local : at;
      const sec = when.length === 1 ? clockToSeconds(when[0]) : null;
      if (sec == null) continue;
      for (const row of rows) {
        const gap = row.my_team?.initiation_gap;
        const engaged = clockToSeconds(row.engaged_at);
        if (!row.ref.startsWith('fights:'+player+':') || gap?.initiator!==player ||
            clockToSeconds(gap.at)!==sec || engaged==null || engaged>=sec) continue;
        for (const ally of list(row.my_team.not_in_it)) {
          if (!namesDistance(clause,names[ally?.hero],ally?.distance)) continue;
          const proof = [...records.values()].some(r => r.ref.startsWith('cast:'+player+':') &&
            clockToSeconds(r.positions_from_caster?.clock)===sec &&
            r.positions_from_caster?.distance?.[ally.hero]===ally.distance);
          if (!proof) errors.add(row.ref+' '+ally.hero+' '+ally.distance+' is distance to the fight center at '+row.engaged_at+
            '. Check positions_from_caster at '+gap.at+' for distance from you.');
        }
      }
    }
  }

  function sampleCheck(sentence, rows, at, errors) {
    if (!player) return;
    for (const part of sentence.split(/[，,]/)) {
      if (!/单次伤害|单次最高|一发打了|单次吃了|一刀打出|single (?:hit|instance)|de un solo golpe|одним ударом/iu.test(part)
        || /非单次|未知|未必|不能|未确定|不清楚|无法|难以|不等于|doesn.t|unknown|unclear|неизвестно|desconocido/iu.test(part)) continue;
      const figures = new Set((part.match(/\d{3,}/g) ?? []).map(Number));
      for (const row of rows) {
        if (deathRef.exec(row.ref)?.[1] !== player) continue;
        for (const hit of list(row.damage_taken ?? row.damage_top)) {
          if (!figures.has(hit?.value)) continue;
          const detail = list(row.damage_by_second).find(b => b.from === hit.from && b.by === hit.by);
          const spans = list(detail?.buckets).map(b => b.clock+' '+b.amount).join(', ');
          errors.add(row.ref+' '+hit.by+' '+hit.value+' is a window total, not evidence of a single hit.'+(spans ? ' '+spans : ''));
        }
      }
    }
    if (at.length !== 1) return;
    const sec = clockToSeconds(at[0]);
    // A death window can cross a buyback. Only disprove an explicit,
    // single-clock hit, never a pause title or the total over a stretch.
    if (clocks(sentence).length === 1 && !/之前|此前|前\d|内|累计|合计|共计|未|不曾|非|before|total|within/iu.test(sentence)
      && /伤害|damage|урон|daño/iu.test(sentence)
      && /你(?:吃|挨|受|被|掉|承受)|\byou (?:took|were hit)|recibiste|ты получил/iu.test(sentence)) {
      const values = new Set((sentence.match(/\d{3,}/g) ?? []).map(Number));
      const hits = rows.filter(r => deathRef.test(r.ref))
        .flatMap(r => list(r.damage_by_second))
        .filter(h => values.has(h.value) && spellIndex(sentence,h.by) >= 0);
      if (hits.length === 1 && hits[0].buckets?.length === 1
        && rows.some(r => deathRef.exec(r.ref)?.[1] === player && list(r.damage_by_second).includes(hits[0]))) {
        const h = hits[0], time = h.buckets[0].clock;
        if (clockToSeconds(time) !== sec && h.buckets[0].amount === h.value) errors.add(h.by+' '+h.value+' was logged at '+time+', not '+at[0]+'.');
      }
    }
    if (/\d:\d\d\.\d/.test(sentence)) return;
    const distance = /(?:最近(?:的)?队友|nearest ally|aliado más cercano|ближайший союзник)\s*(?:距离|离你|在|was|is|a|в)?\s*(\d{3,5})(?![\d:])/iu.exec(sentence);
    if (distance && !/接战|接触|首次受伤|at contact/iu.test(sentence)) {
      for (const row of rows) {
        if (deathRef.exec(row.ref)?.[1] !== player || clockToSeconds(row.clock) !== sec) continue;
        const contact = row.movement_sample_clock ?? row.movement_context?.contact_sample_clock;
        const value = row.movement?.nearest_ally_dist ?? row.movement_context?.nearest_ally_dist?.at_contact;
        if (clockToSeconds(row.movement_context?.last_alive_sample_clock) === sec
          && row.movement_context?.nearest_ally_dist?.at_death === value) continue;
        if (contact && clockToSeconds(contact) !== sec && value === Number(distance[1])) {
          errors.add(row.ref+' nearest ally '+value+' measured at '+contact+', not a death-time reading. Check the last living sample.');
        }
      }
    }
    for (const s of samples(rows)) {
      if (clockToSeconds(s.clock) !== sec) continue;
      for (const { ability, cooldown_left: cd } of list(s.ultimates)) {
        if (!Number.isFinite(cd)) continue;
        const pos = spellIndex(sentence,ability);
        if (pos < 0 || otherActor(sentence,pos)) continue;
        const tail = sentence.slice(pos + spellNames[ability].length).trimStart();
        const claim = /^(?:还差|还剩|冷却还剩|还要|还在冷却|on cooldown for|le quedan|ещё)\s*(\d+(?:\.\d+)?)\s*(?:秒|s\b|seconds?|segundos?|сек)/iu.exec(tail);
        if (claim && Math.abs(Number(claim[1])-cd)>1) errors.add(at[0]+' '+ability+' cooldown was '+cd+'s.');
      }
    }
  }

  function towerCount(sentence, errors, scope) {
    const report = records.get('tempo:'+player);
    const phases = list(report?.phases);
    if (!phases.length || phases.length !== report.phases_total || phases.at(-1)?.to !== report.duration?.t) return;
    const match = /(?:(\d{1,3}:\d\d)\s*(?:以后|后|之后)|(?:since|after)\s+(\d{1,3}:\d\d))[^。;；\n]{0,55}?(?:被拆(?:了|掉)?|被推掉|丢了|lost)\s*(\d+)\s*(?:座(?:防御)?塔|towers?\b|座(?![兵建]))/iu.exec(sentence);
    if (!match || !/塔|tower/iu.test(match[0])) return;
    const enemy = /(?:对面|对方|敌方|他们)(?:被拆|被推|丢了)|\b(?:the enemy|they|opponents?) lost\b/iu.test(match[0]);
    if (!enemy && /(?:天辉|夜魇|对面|对方|敌方|他们|radiant|dire|enemy|they|opponent)/iu.test(match[0])) return;
    const side = enemy ? 'team_took' : 'opponents_took';
    const count = 'buildings_'+side;
    const start = clockToSeconds(match[1] || match[2]);
    const rows = phases.filter(r => r.from >= start);
    if (scope && !scope.has(report.ref) && !rows.every(r => scope.has(r.ref))) return;
    if (!rows.length || rows[0].from !== start || rows.some((r,i) => !Number.isInteger(r[side]?.towers)
      || !Number.isInteger(r[count]) || (i && rows[i-1].to !== r.from))) return;
    const sum = key => rows.reduce((n,r) => n+key(r),0);
    const towers = sum(r => r[side].towers);
    const all = sum(r => r[count]);
    if (all !== towers && Number(match[3]) === all) errors.add(stamp(start)+' to end: '+all+' structures lost, '+towers+' towers.');
  }

  // "At their T1" can still mean the site of a fallen tower. Only a
  // positive claim of tower fire can conflict with all three recorded
  // losses. Never infer what the player saw or who a tower targeted.
  function towerFire(sentence, rows, explicit, errors) {
    if (!player || explicit.length !== 1 || /或|曾经|以前|此前|之前|当时以为|假设|未|不|非|[？?]|\b(?:or|before|earlier|thought)\b/iu.test(sentence)) return;
    const claim = /^(?:在|at )?\d{1,3}:\d\d\s*(?:(?:你们?|我们?|自己)?(?:还在|仍在|又)?(?:顶着|扛着|吃了|扛了)(?:对面|敌方|对方)的?(?:[上中下]路)?([一二三123])塔(?:的攻击|打|硬|强|冲|追)|(?:you|we) (?:tanked|took hits from) (?:their|the enemy(?:'s)?) (?:tier[- ]?|t)([123]) (?:tower|turret)\b)/iu.exec(sentence.trim());
    if (!claim) return;
    const tier = ({一:1,二:2,三:3})[claim[1]] ?? claim[1] ?? claim[2];
    const time = clockToSeconds(explicit[0]);
    for (const r of rows) {
      if (!r.ref.startsWith('fights:'+player+':')) continue;
      const start = clockToSeconds(r.engaged_at), end = list(r.deaths_in_order).at(-1)?.t;
      if (start == null || !Number.isFinite(end) || time < start || time > end) continue;
      const gone = list(r.logged_lane_towers_lost_before_engagement?.enemy);
      if (['top','mid','bot'].every(lane => gone.includes('tower'+tier+'_'+lane))) {
        errors.add(r.ref+' all enemy T'+tier+' towers fell before '+r.engaged_at+'.');
      }
    }
  }

  /** @param {string|null} [cue] Optional clock of the review beat. */
  function contradictions(text, refs = [], cue = null, wholeGame = false) {
    const errors = new Set();
    const scope = new Set(refs);
    const cited = [...scope].map(r => records.get(r)).filter(Boolean);
    for (const sentence of String(text ?? '').split(/[。！!；;\n]|(?<=\.)\s+/)) {
      if (!sentence) continue;
      if (pairedNames) checkPair(sentence,pairedNames,identifiers,sides,attacks,opponents,errors);
      if (conditional.test(sentence)) continue;
      checkCastClaims(sentence, audits, names, spellNames, errors, cue != null);
      checkItemDeaths(sentence, builds, names, errors);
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
      checkSpacing(sentence, wholeGame ? [...records.values()] : cited, at, errors);
      checkCharges(sentence, cited, player, otherActor, at, errors);
      if (explicit.length) checkCombat(sentence, wholeGame ? [...records.values()] : cited, errors);
      checkGold(sentence, wholeGame ? records.values() : cited, player, sides, at, errors);
      if (!uncertain.test(sentence)) {
        towerCount(sentence, errors, wholeGame ? null : scope);
        towerFire(sentence, wholeGame ? records.values() : cited, explicit, errors);
        sampleCheck(sentence,wholeGame ? [...records.values()] : cited,at,errors);
        if (at.length <= 1) checkTower(sentence, wholeGame ? records.values() : cited, at, errors);
        else for (const part of sentence.split(/[，,、]/)) {
          checkTower(part, wholeGame ? records.values() : cited, clocks(part), errors);
        }
        const candidates = wholeGame && !scope.size && explicit.length === 1
          ? [...records.values()].filter(r => r.ref.startsWith('cast:') && r.clock === explicit[0]) : cited;
        if (candidates === cited || candidates.length === 1) {
          const shown = heroKey ? sentence.replace(heroKey, k => labels[k.toLowerCase()]) : sentence;
          checkStunDamage(normalizeZhHeroMisnames(shown, names), candidates, names, errors);
        }
      }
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
        if (key.startsWith('timeline:')) {
          const order = orderReminder(row);
          if (order) notes.set(key, order);
        }
        if (row.positions_from_me_at_fall) {
          const { ref, building, fell_at = row.clock, pushed_by, positions_from_me_at_fall } = row;
          notes.set(key, { ref, building, fell_at, pushed_by, hero:positions.get(key)?.origin, positions_from_me_at_fall });
        }
        if (Number.isFinite(row.t)) times.push(Math.floor(row.t));
        if (deathRef.exec(key)?.[1] === player) {
          const block = row.control_intervals ?? row.observed_controls;
          const jumps = row.enemies?.gap_closers ?? row.initiation_gap_closers;
          if (block?.length || jumps?.length || row.opening_sample || row.movement_sample_clock) notes.set(key, {
            ref: key, clock: row.clock, sampled_controls: block, gap_closers: jumps,
            opening_sample: row.opening_sample,
            contact_sample: row.movement_sample_clock, contact_ally_distance: row.movement?.nearest_ally_dist,
            last_alive: row.movement_context?.last_alive_sample_clock,
            last_ally_distance: row.movement_context?.nearest_ally_dist?.at_death,
            lethal_drop: row.controls?.lethal_drop ?? row.lethal_drop,
            arrived_later: row.enemies?.arrived_after_window_start ?? row.attackers_arrived_after_window_start,
            hp_pct_at_final_spell_block_start: row.controls?.hp_pct_at_final_spell_block_start ?? row.hp_pct_at_final_spell_block_start,
          });
        }
        if (row.target_follow_up || row.positions_from_caster) notes.set(key, {
          ref: key, clock: row.clock, target: row.target, target_follow_up: row.target_follow_up,
          positions_from_caster: row.positions_from_caster,
        });
      }
      for (const f of fights) {
        const start = clockToSeconds(f.engaged_at);
        const end = f.deaths_in_order?.at(-1)?.t ?? clockToSeconds(f.clock);
        if (!refs.includes(f.ref) && !(start != null && times.some(t => t >= start && t <= end))) continue;
        const { ref, opener, my_first_logged_hit_or_control, deaths_in_order, first_structure_losses } = f;
        notes.set(ref, { ref, opener, my_first_logged_hit_or_control, deaths_in_order, first_structure_losses,
          gold_sample: f.gold_sample, my_team_gold_lead: f.my_team_gold_lead,
          logged_lane_towers_lost_before_engagement: f.logged_lane_towers_lost_before_engagement,
          player_samples: f.player_samples });
      }
    }
    // Keep full answers in the transcript. A long cast sequence or control
    // chain must not crowd the original decision out of this short reminder.
    return [...notes.values()].map(n => {
      if (JSON.stringify(n).length <= 1000) return n;
      if (n.player_samples) {
        const { ref, opener, my_first_logged_hit_or_control, first_structure_losses, logged_lane_towers_lost_before_engagement } = n;
        const contact = { ref, opener, my_first_logged_hit_or_control, gold_sample: n.gold_sample, my_team_gold_lead: n.my_team_gold_lead };
        const order = { ...contact, ...orderReminder(n) };
        const trade = { ...order, first_structure_losses, logged_lane_towers_lost_before_engagement };
        const { at_engagement, at_first_death } = n.player_samples;
        return [{ ...trade, at_engagement, at_first_death }, trade, order]
          .find(x => JSON.stringify(x).length <= 1000) ?? contact;
      }
      if (n.target) return { ...n, positions_from_caster: undefined };
      if (n.opening_sample) return { ref: n.ref, clock: n.clock, opening_sample: n.opening_sample,
        contact_sample: n.contact_sample, contact_ally_distance: n.contact_ally_distance };
      return n;
    }).filter(n => JSON.stringify(n).length <= 1000).slice(0, 4);
  }
  return { observe, contradictions, actionCheck, revisit, distanceFact };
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
