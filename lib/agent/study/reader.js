/**
 * Public, retrospective hero studies. Never imported by the agent toolkit.
 * Only structured facts and citations from the same frozen edition may be
 * joined. A URL cannot select a file, invoke a model or enqueue a parse.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { namesIn } from '../evidence.js';
import { library } from './library.js';
import { opening } from './lanes.js';
import { heroByKey, STATIC_HEROES } from '../../../packages/review-engine/src/staticHeroes.js';

const hash=data=>createHash('sha256').update(data).digest('hex');
const localFile=file=>new URL('../../../study.local/'+file,import.meta.url);
let edition;
let excerpts;
let defenses;
function readEdition() {
  if (edition === undefined) {
    try {
      const file = new URL('../../../docs/research/hero-notes-7.42a.json', import.meta.url);
      const bytes = readFileSync(file);
      edition = JSON.parse(bytes);
      try {
        const index=JSON.parse(readFileSync(localFile('index.json'),'utf8'));
        if(index.version===1&&index.snapshot===edition.snapshot&&index.notes===hash(bytes)){
          excerpts=index.pages;
          if (Array.isArray(index.defenses)) defenses=index.defenses;
        }
      } catch {
        // Text and charts remain usable on a host without compiled diagrams.
      }
    } catch {
      edition = null;
    }
  }
  return edition;
}

// File names are derived entirely from the release manifest. Neither a URL
// parameter nor any name from a match can select a file on disk.
function excerpt(book, note, match) {
  if(!note || edition?.heroes?.[book.hero]!==note || edition.snapshot!==book.snapshot)return null;
  const page=excerpts?.[book.hero+'.'+match];
  return page && /^[a-f0-9]{64}$/.test(page.hash) ? page : null;
}

export function studyExcerpt(hero, match, snapshot, lang) {
  if(typeof hero!=='string'||!/^[a-z][a-z0-9_]{1,50}$/.test(hero)||
      typeof match!=='string'||!/^[1-9][0-9]{0,14}$/.test(match)||
      typeof snapshot!=='string'||library.version()?.snapshot!==snapshot)return null;
  const book=library.open(hero,snapshot);
  const entry=book?.reads.find(r=>String(r.match)===match);
  const note=entry&&readEdition()?.heroes?.[hero];
  const index=entry&&excerpt(book,note,entry.match);
  if(!index)return null;
  try {
    const bytes=readFileSync(localFile(index.hash+'.json.gz'));
    if(hash(bytes)!==index.hash)return null;
    const data=JSON.parse(gunzipSync(bytes,{maxOutputLength:1024*1024}));
    const {game,cut,seat,cues}=data;
    if(data.version!==1||data.match!==entry.match||data.hero!==hero||data.snapshot!==snapshot||
       cut.match!==entry.match||cut.clock!==index.clock||game.keys[seat]!==hero||
       !cues[cut.clock]?.some(e=>e[0]===cut.at))return null;
    const names=namesIn([game.keys,game.actions,game.windows.map(w=>w?.items),cues],lang);
    return {...data,names};
  } catch {
    return null;
  }
}

function available(snapshot) {
  return snapshot && readEdition()?.snapshot===snapshot && defenses?.length ? defenses : null;
}
const itemSummary=({item,enemy,clocks})=>({item,enemy,clocks});
const heroKey=k=>typeof k==='string'&&/^[a-z][a-z0-9_]{1,50}$/.test(k);
const gameId=k=>typeof k==='string'&&/^[1-9][0-9]{0,14}$/.test(k);

// This catalogue is a separate player-initiated study. It contains no
// judgment, no label for effectiveness and no current-match evidence.
export function defenseStudy(hero,enemy,query,lang) {
  if(!heroKey(hero)||!heroKey(enemy)||hero===enemy)return null;
  const v=library.version();
  const list=available(v?.snapshot);
  if(!list||!v.release||![hero,enemy].every(key=>{
    const record=v.index[heroByKey(key)?.id];
    return record?.hero===key&&record.ready;
  }))return null;
  const {omit,match,item,snapshot}=query;
  if(match===undefined && item===undefined && snapshot===undefined){
    if(!gameId(omit))return null;
    const ranks={leaderboard:0,immortal:1,pro:2};
    const rows=list.filter(p=>p.enemy===enemy&&String(p.match)!==omit).sort((a,b)=>
      Number(b.hero===hero)-Number(a.hero===hero)||ranks[a.tier]-ranks[b.tier]||b.match-a.match);
    // One result per item. Never rank by the result of the fight.
    const examples=[];
    for(const row of rows)if(!examples.some(e=>e.item===row.item)){
      const {hero,match,tier,role}=row;
      examples.push({hero,match,tier,role,...itemSummary(row)});
    }
    return {hero,enemy,omit,snapshot:v.snapshot,release:v.release,examples,
      names:namesIn(examples.map(e=>e.hero),lang)};
  }
  if(snapshot!==v.snapshot||!gameId(match)||omit!==undefined||typeof item!=='string')return null;
  const page=list.find(p=>p.hero===hero&&p.enemy===enemy&&String(p.match)===match&&p.item===item);
  if(!page||!/^[a-f0-9]{64}$/.test(page.hash))return null;
  try {
    const bytes=readFileSync(localFile(page.hash+'.json.gz'));
    if(hash(bytes)!==page.hash)return null;
    const data=JSON.parse(gunzipSync(bytes,{maxOutputLength:1024*1024}));
    const {game,seat,lesson,cues}=data;
    if(data.version!==1||data.match!==page.match||data.hero!==hero||data.snapshot!==snapshot||
       game.keys[seat]!==hero||lesson.item!==item||lesson.enemy!==enemy||
       lesson.times.length!==page.clocks.length||
       lesson.times.some((u,i)=>u.clock!==page.clocks[i]||cues[u.clock]?.[0]?.[0]!==u.at))return null;
    const names=namesIn([game.keys,game.actions,game.windows.map(w=>w?.items),cues],lang);
    for(const use of lesson.times)if(use.notes){
      use.note=use.notes[lang]??use.notes.en;
      delete use.notes;
    }
    return {...data,names};
  } catch {
    return null;
  }
}

function article(book, note, row) {
  const page = note?.pages?.find(p => p.match === row.match);
  const anchor = note?.clips?.find(a => a[0] === row.match);
  const reading = book.reads.find(r => r.match === row.match);
  const event = reading?.cases.find(c => c.ref === anchor?.[1]);
  if (!page || !event || event.before.hero !== book.hero ||
      ![page.headline, page.lane, page.mid, page.test].every(s => typeof s === 'string' && s.trim())) return null;

  const { before, move, after, scene } = event;
  const individual = before.scope !== 'economy';
  // This bookmark and the other moments mentioned in the written analysis
  // have different clocks. Only the bound event owns this position diagram.
  return {
    clock: excerpt(book,note,row.match)?.clock ?? null,
    zh: { headline: page.headline, lane: page.lane, mid: page.mid, test: page.test },
    play: {
      at: before.at, action: move.key, target: move.target ?? null, ref: event.ref,
      scene: individual && scene?.seats?.[scene.focus] === book.hero ? scene : null,
      follow: individual ? after.actions?.slice(0, 4).map(a => a.slice(0, 3)) ?? null : null,
    },
    stages: reading.stages.map(s => [s.from, s.to, s.level, s.lh, s.net, s.netAt]),
  };
}

function summary(book, note, row) {
  const { match, tier, role, duration, won, kda, stats, hero } = row;
  const skills = row.skills.filter(s => ['ability', 'ultimate', 'talent'].includes(s[4]));
  const roster = row.development?.roster;
  const laning = opening(row);
  // First possession is not purchase time. Multiple heroes and units can
  // share an inventory log. Only use what is recorded for this study.
  const gear = row.held?.map(([at, key]) => [at, 'item_' + key]) ?? null;
  return {
    match, tier, role, duration, won, kda, hero, laning, gear,
    roster: roster?.map(([key, side]) => [key, side]) ?? null,
    skills: skills.length ? skills : null,
    stats: { net: stats.net, damage: stats.damage, taken: stats.taken, lastHits: stats.lastHits },
    study: article(book, note, row),
  };
}

// The published film and the optional position diagram can describe two
// different casts in one game. The page heading belongs to the three film
// lessons. A diagram-only edition retains its own exercise. Never mix them.
function readingQuestion(note, reads, rows) {
  if (!note || reads.length !== 3 || new Set(reads).size !== 3) return null;
  const clocks = reads.map(id => rows.find(r => r.match === id)?.study?.clock);
  if (clocks.every(c => c == null)) return note.question ?? null;
  const clinic = note.clinic;
  if (!Array.isArray(clinic?.cuts) || clinic.cuts.length !== 3 ||
      !reads.every((id, i) => clocks[i] && clinic.cuts.some(c => c.match === id && c.clock === clocks[i]))) return null;
  return typeof clinic.question === 'string' ? clinic.question : null;
}

export function heroReader(hero, lang, db = library, read = readEdition) {
  if (typeof hero !== 'string' || !/^[a-z][a-z0-9_]{1,50}$/.test(hero)) return null;
  const manifest = db.version();
  const book = manifest && db.open(hero, manifest.snapshot);
  if (!book || book.snapshot !== manifest.snapshot || book.hero !== hero) return null;
  const source = read();
  const note = source?.snapshot === book.snapshot ? source.heroes?.[hero] : null;
  const rows = book.rows.map(r => summary(book, note, r));
  if(db===library&&read===readEdition){
    const options=available(book.snapshot)?.filter(p=>p.hero===hero);
    if(options?.length)for(const row of rows){
      const clips=options.filter(p=>p.match===row.match);
      if(clips.length)row.defenses=clips.map(itemSummary);
    }
  }
  const reads = book.reads.flatMap(r => rows.some(x => x.match === r.match && x.study) ? [r.match] : []);
  const heroes = Object.entries(manifest.index).flatMap(([id, meta]) => {
    const h = STATIC_HEROES[id];
    return meta.ready && h ? [[meta.hero, h.nameEn, h.nameZh.replace('獸', '兽'), meta.n]] : [];
  });
  const names = namesIn(rows.map(r => [
    r.hero, r.roster?.map(a => a[0]), r.gear?.map(a => a[1]), r.skills?.map(a => a[1]),
    r.study?.play, r.laning?.items, r.laning?.support, r.laning?.exchange,
    r.laning?.openingHeld, r.laning?.bought, r.laning?.deaths,
  ]), lang);
  return {
    snapshot: book.snapshot, release: book.release, hero, heroes, rows, names, reads,
    question: reads.length === book.reads.length ? readingQuestion(note, reads, rows) : null,
    games: manifest.games, records: manifest.records,
  };
}
