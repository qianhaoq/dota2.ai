/** The short reads for the other nine players travel with the primary
 * investigation. Expansion and cache reads never start a model call.
 * The shared input has no account labels, side-relative words, or personal
 * history. A key can only select an action disclosed for this specific seat. */
import { createHash } from 'node:crypto';
import { playerClipSource } from '../playback.js';
import { library } from '../study/library.js';
import { clockToSeconds } from './factEnvelope.js';
import { sightClaims, statedFacts, verifyText, withoutHandles } from './verify.js';
import { STATIC_HEROES,heroByKey } from '../../../packages/review-engine/src/staticHeroes.js';
import { traceClock } from '../../../packages/review-engine/src/trace/index.js';
import { DEEP_REVIEW_PROMPT_VERSION } from './schema.js';

const compact=a=>a.length?a:null;
const identity=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const byClock=(a,b)=>a.t-b.t || a.ref.localeCompare(b.ref);

/** Sample a few separate actions of each kind. These are navigation options,
 * not a vote for a best play. Include the opposition's actions on that hero. */
function choices(b,i) {
  const u=b.heroes[i];
  const ult=new Set(u.abilities?.filter(x=>x.ultimate).map(x=>x.key));
  const active=b.events.filter(e=>e.t>=b.from && e.t<=b.to && e.actor===i);
  const spells=active.filter(e=>e.kind==='cast' && e.cite);
  const majors=spells.filter(e=>ult.has(e.key));
  const contested=spells.filter(e=>e.target!=null && e.target!==i);
  const deaths=b.events.filter(e=>e.kind==='death' && e.target===i);
  const kills=active.filter(e=>e.kind==='death' && e.target!==i);
  const center=e=>Math.abs(e.t-(b.from+b.to)/2);
  const uses=active.filter(e=>e.kind==='item' && /^item_(?:ward_|dust|smoke_|glimmer_|force_staff|blink|black_king_bar)/.test(e.key));
  const list=[majors[0],majors[Math.floor(majors.length/2)],majors.at(-1),
    contested[0],contested.at(-1),uses[0],uses.at(-1),
    kills[0],kills.sort((a,b)=>center(a)-center(b))[0],deaths.at(-1)];
  if (!list.some(Boolean)) list.push(spells[0],active[0]);
  return [...new Set(list.filter(e=>e && /^log:(cast|death|item_use):\d+$/.test(e.ref)))].sort(byClock);
}

// Give the separate player pass a little of the actual sequence. Only events
// involving this seat inside its playable clip can appear here. Tied rows
// establish no order, and an area spell's affected heroes cannot be inferred.
function clipContext(board, seat, clips) {
  const who = i => board.heroes[i]?.hero ?? null;
  const nearby = board.events.filter(e =>
    e.t >= board.from && e.t <= board.to && (e.actor === seat || e.target === seat) &&
    (e.kind === 'death' || (e.kind === 'cast' && e.cite && e.key && !e.key.startsWith('ability_')) ||
      (e.kind === 'item' && e.key && e.target != null && e.target !== e.actor)));
  const pairs = {};
  for (const [ref,at] of clips) {
    let before, after;
    for (const e of nearby) {
      if (Math.abs(e.t - at) > 4 || e.t === at) continue;
      if (e.t < at && (!before || before.t < e.t)) before = e;
      if (e.t > at && (!after || after.t > e.t)) after = e;
    }
    if (before || after) pairs[ref] = [before,after].filter(Boolean).map(e =>
      [e.t,e.kind,e.key ?? null,who(e.actor),who(e.target)]);
  }
  return pairs;
}

export function playerDossier(trace) {
  if (!trace || trace.heroes?.length!==10 || new Set(trace.heroes.map(h=>h.key)).size!==10) return null;
  const b=playerClipSource(trace);
  if (b.status!=='ok' || !b.facts) return null;
  const who=i=>b.heroes[i]?.hero??null;
  const rows=b.heroes.map((u,i)=>{
    const v=b.facts.players[i];
    const clips=choices(b,i).map(e=>[e.ref,e.t,e.kind,e.key??null,who(e.actor),who(e.target)]);
    const direct=b.facts.complete ? b.facts.hits?.filter(r=>r[1]===i && (b.heroes[r[2]].side==='enemy')!==(u.side==='enemy')) : null;
    const placed=v.placed?.every(Number.isInteger) ? v.placed[0]+v.placed[1] : null;
    const confirmed=b.facts.wards?.filter(w=>w[6]===i).length;
    const skills=compact(v.skills?.filter(x=>['ability','ultimate'].includes(x[4])).slice(0,4).map(x=>x[1])??[]);
    const bought=compact(v.support?.orders.filter(x=>x.times.length).map(x=>[x.key,x.quantity??null])??[]);
    return {hero:u.hero,slot:i,clips,skills,direct:direct?.length?direct.reduce((n,r)=>n+r[4],0):null,
      taken:v.taken?.total??null,bought,placed,
      ...(placed==null&&confirmed ? {placed_at_least:confirmed} : {})};
  });
  if(!rows.some(r=>r.clips.length)) return null;
  return {match_id:Number(b.match_id),build:trace.build??null,from:b.from,to:b.to,
    snapshot:library.version()?.snapshot??null,rows,
    nearby:rows.map(r=>clipContext(b,r.slot,r.clips))};
}

export function safeDossier(trace) {
  if(process.env.DOTA2AI_PLAYER_NOTES==='0')return null;
  try { return playerDossier(trace); } catch { return null; }
}

export function playerInstructions(dossier) {
  if (!dossier) return null;
  return {
    task:'In submit_review.players return {hero,ref,text} for each row with clips. Copy hero and one ref exactly. Speak in the UI language. Pick the detail unique to this play and give a short third-person cue, e.g. which target, timing or escape route matters. Put the decision in words, the UI supplies the clock and numbers. Use localized prose under 40 Chinese or 150 other characters. These clips are for players only.',
    format:'Clips are [ref,seconds,event,key,actor,target]. Direct damage excludes summons. Bought and placed are separate. placed_at_least is a lower bound when ward ownership is incomplete. Missing means unknown.',
    rows:dossier.rows,
  };
}

export function playerKey(dossier,lang,model) {
  return 'ten.'+dossier.match_id+'.'+lang+'.v'+DEEP_REVIEW_PROMPT_VERSION+'.'+identity([model,dossier])+'.json';
}

// Player clips encode actions, never line of sight. Unlike primary evidence,
// this projection contains no exposure records that could justify an exception.
const sight=/看到|看见|视野|(?:这里|那里|河道|高地|对面|敌方|我方|附近)(?:没?有|放了)(?:真|假)?眼|\b(?:visible|saw|spotted|vision|warded)\b|(?:видел|видна|виден|заметил|вижн|обзором)|\b(?:vio|vieron|visi[oó]n|detect[oó]|revel[oó])\b/iu;

// Single-word hero names that are also ordinary English/Spanish prose words
// (e.g. "tiny gap", "doom", "bane", Spanish "largo"/"muerta") require
// capitalized hero casing so normal prose is not dropped, while real
// Title-Case/ALL-CAPS off-roster mentions ("Tiny", "Doom", "Largo", "Muerta")
// still fail closed.
const AMBIGUOUS_EN_HERO_NAMES = new Set([
  'axe', 'bane', 'chen', 'dazzle', 'disruptor', 'doom', 'enigma', 'hoodwink',
  'io', 'juggernaut', 'largo', 'lich', 'lion', 'luna', 'mars', 'muerta',
  'oracle', 'phoenix', 'puck', 'razor', 'silencer', 'sniper', 'spectre',
  'tinker', 'tiny', 'tusk', 'undying', 'viper', 'visage', 'warlock', 'weaver',
]);

const names=Object.values(STATIC_HEROES).map(h=>{
  const lower = h.nameEn.toLowerCase();
  if (AMBIGUOUS_EN_HERO_NAMES.has(lower)) {
    const escaped = h.nameEn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const upper = h.nameEn.toUpperCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [h.id, h.nameZh, new RegExp(`(?:^|[^A-Za-z])(?:${escaped}|${upper})(?=$|[^A-Za-z])`)];
  }
  return [h.id, h.nameZh,
    new RegExp('(?:^|[^a-z])'+lower.replace(/[^a-z0-9]+/g,'[ _-]+')+'(?=$|[^a-z])','i')];
});

// In Chinese, several full names end in the complete name of another
// hero. Take the longest match at each position and check every mention.
const chineseNames = new Map(names.filter(([,zh])=>zh?.length>1).map(([id,zh])=>[zh,id]));
const fullNames = new RegExp([...chineseNames.keys()].sort((a,b)=>b.length-a.length)
  .map(n=>n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gu');

function cueRejectionReason(text,lang,at,roster) {
  if(typeof text!=='string' || !text.trim()) return 'empty';
  if(text.length>(lang==='zh'?62:180)) return 'too_long';
  if(withoutHandles(text)!==text || /https?:|[\r\n<>]|(?:^|\s)@[\w.-]+/.test(text)) return 'handle_or_markup';
  if(sight.test(text) || sightClaims(text).length) return 'sight';
  if(!Number.isFinite(at)) return 'invalid_at';
  const facts=statedFacts(text);
  if(facts.numbers.length) return 'number';
  if(facts.times.some(k=>{
    const sec=clockToSeconds(k);
    return sec===null || sec!==Math.trunc(at);
  })) return 'clock_mismatch';
  if(roster?.length===10) {
    const ids=new Set(roster.map(k=>heroByKey(k)?.id));
    if ((text.match(fullNames) ?? []).some(n => !ids.has(chineseNames.get(n)))) return 'off_roster_hero';
    if (names.some(([id,,en]) => !ids.has(id) && en.test(text))) return 'off_roster_hero';
  }
  return null;
}

/** The UI supplies numerical measurements separately. A roster number or
 * an amount of damage cannot prove a count of casts. A named clock must
 * identify this clip, not another action in the same dossier. */
export function checkedCue(text,lang,at,roster) {
  return cueRejectionReason(text,lang,at,roster)===null;
}

export function inspectPlayers(entries,dossier,lang) {
  if (!dossier || !Array.isArray(entries))return {notes:[],rejected:[]};
  const notes=[];
  const rejected=[];
  const roster=dossier.rows.map(p=>p.hero);
  for (const entry of entries.slice(0,10)) {
    if (!entry || typeof entry.hero!=='string' || typeof entry.ref!=='string' || typeof entry.text!=='string') {
      rejected.push({hero:typeof entry?.hero==='string'?entry.hero:null,ref:typeof entry?.ref==='string'?entry.ref:null,reason:'malformed'});
      continue;
    }
    const row=dossier.rows.find(r=>r.hero===entry.hero);
    if (!row) { rejected.push({hero:entry.hero,ref:entry.ref,reason:'unknown_hero'}); continue; }
    const event=row.clips.find(c=>c[0]===entry.ref);
    if (!event) { rejected.push({hero:entry.hero,ref:entry.ref,reason:'unknown_ref'}); continue; }
    if (notes.some(n=>n.hero===entry.hero)) { rejected.push({hero:entry.hero,ref:entry.ref,reason:'duplicate_hero'}); continue; }
    const text=entry.text.trim();
    // Numbers in another hero's row, account handles and external examples
    // are deliberately outside this check. The verified primary stands even
    // if one of these supplementary entries cannot be used.
    const cueReason=cueRejectionReason(text,lang,event[1],roster);
    if (cueReason) { rejected.push({hero:entry.hero,ref:entry.ref,reason:cueReason}); continue; }
    const clipClock=Number.isFinite(event[1])?traceClock(event[1]):null;
    const nearby=dossier.nearby?.[row.slot]?.[event[0]];
    const source={...row,clips:[event],...(clipClock?{clock:clipClock}:{}),...(nearby?.length?{nearby}:{})};
    const verified=verifyText(text,[source],[],{lang});
    if (!verified.ok) {
      const kinds=[...new Set(verified.problems.map(p=>p.kind))].join(',');
      rejected.push({hero:entry.hero,ref:entry.ref,reason:`verify:${kinds||'unknown'}`});
      continue;
    }
    const [ref,at]=event;
    notes.push({match_id:dossier.match_id,slot:row.slot,hero:row.hero,text,
      clips:[{ref,at,from:Math.max(dossier.from,at-5),to:Math.min(dossier.to,at+5)}]});
  }
  return {notes:notes.sort((a,b)=>a.slot-b.slot),rejected};
}

export function bindPlayers(entries,dossier,lang) {
  return inspectPlayers(entries,dossier,lang).notes;
}

export function recheckPlayers(notes,dossier,lang) {
  if (!Array.isArray(notes)||!dossier)return [];
  const entries=notes.flatMap(n=>n?.match_id===dossier.match_id && n?.hero===dossier.rows[n.slot]?.hero &&
    n.clips?.length===1 && dossier.rows[n.slot]?.clips.some(([ref,t])=>n.clips[0]?.ref===ref && n.clips[0]?.at===t)
    ? [{hero:n.hero,ref:n.clips[0].ref,text:n.text}]:[]);
  return bindPlayers(entries,dossier,lang);
}
