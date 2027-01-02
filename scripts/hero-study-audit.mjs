#!/usr/bin/env node
/** Publication checks for a public, identity-free study. Run without --input
 * to check a released snapshot. With --input, rederive each selected row,
 * stage, decision, scene and cross-link from the original private traces. */
import {strict as assert} from 'node:assert';
import {lstatSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {AUTO_TRIGGERED_ACTIVE_ABILITIES,isNonCombatAbility} from '../packages/review-engine/src/trace/index.js';
import {STATIC_HEROES,heroByKey} from '../packages/review-engine/src/staticHeroes.js';
import {studyLibrary,caseId,examples} from '../lib/agent/study/library.js';
import {economicObservation,hasMultipleBodies} from '../lib/agent/study/context.js';
import {prefixScore} from '../lib/agent/study/lookup.js';
import {minuteBalance} from '../lib/agent/study/minutes.js';
import {partition,prepareStudy,structure,readGame,selectReads} from './hero-study-read.mjs';
import {linkAlternatives} from './hero-study-scenes.mjs';
import {pilotIds,readSource,validRead} from './hero-study-compile.mjs';

export const publicationRoot='lib/data/reference/data/study';
const tiers=['leaderboard','immortal','pro'];
const allowedSources=['opendota.player.leaderboard_rank','opendota.match.rank_tier','opendota.league'];
const bump=(values,key,n=1)=>{ values[key]=(values[key]??0)+n; };
const count=(rows,tier)=>rows.filter(r=>r.tier===tier).length;

// Walk the JSON once. Serializing the entire corpus again to match quoted
// keys kept a second large copy alive while scanning millions of coordinates.
// Check decoded keys, including escaped punctuation, separately from values.
const privateKey=/account|personaname|playername|nickname|realname|email|steam|avatar|profile|history|api_?key|password|authorization|token|credential|address|replay_?salt|signed_url|chat|auth_key/i;
const unapproved=/^(?:name|player|players|user|url|salt|ip|trace|raw|headers|persona|cookie|logs|prompts|dem|playback|recording)$/i;
const privateValue=/https?:\/\/|7656119\d{10}|Bearer\s+|\.dem(?:\.bz2)?(?:"|$)/i;

export function checkPublicFields(data) {
  const checked=new Set();
  function visit(v) {
    if (v==null) return;
    if (typeof v==='string') {
      if (privateValue.test(v)) assert.fail('Private value in publication');
      return;
    }
    if (typeof v==='number') {
      if (Math.abs(v)>=1e16 && privateValue.test(String(v))) assert.fail('Private value in publication');
      return;
    }
    if (typeof v==='boolean') return;
    if (typeof v!=='object' || typeof v.toJSON==='function') assert.fail('Unapproved field in publication');
    if (Array.isArray(v)) {
      for (let i=0; i<v.length; i++) visit(v[i]);
      return;
    }
    for (const key of Object.keys(v)) {
      if (!checked.has(key)) {
        if (privateKey.test(key)) assert.fail('Private keys in publication');
        if (unapproved.test(key)) assert.fail('Unapproved field in publication');
        if (privateValue.test(key)) assert.fail('Private value in publication');
        checked.add(key);
      }
      visit(v[key]);
    }
  }
  visit(data);
}

function checkStageCoverage(r,row) {
  assert(validRead(r,row),'Incomplete deep study');
  assert.equal(r.method,'full_trace');
  assert.equal(r.revision,1);
  assert.equal(r.stages.length,Math.ceil(row.duration/300));
  assert.equal(r.stages.reduce((n,s)=>n+s.skills,0),row.skills.length);
  const picks=row.skills.filter(([, , , ,kind])=>!['innate','linked','granted'].includes(kind));
  assert.equal(r.stages.reduce((n,s)=>n+s.points,0),picks.length);
  if(row.stats.taken!=null)assert.equal(r.stages.reduce((n,s)=>n+s.taken,0),row.stats.taken);
  for(const stage of r.stages) {
    assert(stage.positions==null || stage.positions<=Math.ceil(stage.to-stage.from));
    assert(stage.netAt==null || stage.netAt<stage.to);
    for (const [at] of stage.objectives??[]) assert(at>=stage.from && at<=stage.to);
  }
}

function checkDecision(c,row,book,db) {
  assert(/^log:(cast|item_use):\d+$/.test(c.ref));
  const b=c.before, a=c.after;
  assert(b.hero===row.hero && b.at>0 && b.at<=a.to && a.to<=row.duration);
  assert(b.role===null || (b.role===row.role && b.at>600.5));
  assert(b.sampled==null || b.sampled+.5<b.at);
  assert(b.netAt==null || b.netAt<b.at);
  assert(!b.prior?.some(e=>e[0]>=b.at));
  assert(!a.actions?.some(e=>e[0]<=b.at || e[0]>=a.to));
  assert(a.damageFrom===Math.ceil(b.at) && a.damageUntil===Math.floor(a.to));
  if(hasMultipleBodies(row.hero)) {
    assert.equal(b.scope,'economy');
    for(const k of ['sampled','region','hp','mana','level','ally','enemy','control','prior'])assert.equal(b[k],null);
    assert.equal(c.scene,null);
    assert.equal(c.resources.cooldown,null);
    assert.equal(c.resources.hp,null);
  }
  if(c.scene) {
    assert.equal(c.scene.seats[c.scene.focus],row.hero);
    assert(c.scene.prior+.5<b.at && c.scene.frames.some(f=>f[0]===c.scene.prior));
    assert(c.scene.frames.every(f=>f[0]+.5<=a.to && f[1].length===10));
  }
  const id=caseId(book,row,c);
  const resolved=db.resolve(book.snapshot,id,1);
  assert(resolved?.row===row && resolved.example===c,'Reference changed');
  assert.equal(db.resolve(book.snapshot,id,row.match),null);
}

function checkRow(row,book) {
  assert(row.hero===book.hero && row.hotfix===book.hotfix && row.release===book.release);
  assert(Number.isSafeInteger(row.match) && row.match>1 && partition(row.match)==='reference');
  assert(row.seat>=0 && row.seat<10 && Number.isSafeInteger(row.seat));
  assert(row.ended>row.start && Math.abs(row.ended-row.start-row.duration)<=3);
  assert(tiers.includes(row.tier) && row.source===allowedSources[tiers.indexOf(row.tier)]);
  assert(Number.isSafeInteger(row.checked) && row.checked>=row.ended);
  if(row.tier==='leaderboard') assert(row.checked-row.ended<=3600);
  if(row.tier==='pro') assert(row.league>0 && ['premium','professional'].includes(row.leagueTier));
  assert(row.skills?.length>0 && row.skills.every(p=>p[0]<=row.duration));
  if(row.development?.ledger.at&&row.development.ledger.primary.some(p=>p.minutes!=null))
    assert(minuteBalance(row.development),'Minute earnings disagree with the 5m/10m ledger');
}

function privateReader(dirs) {
  const index=new Map();
  for(const dir of dirs) {
    const list=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
    for(const id of Object.keys(list.collected)) if(!index.has(Number(id)))index.set(Number(id),dir);
  }
  return match=>{
    const dir=index.get(match);
    assert(dir,'Source missing for match '+match);
    const {m,t}=readSource(dir,match);
    const game=prepareStudy(m,t);
    assert(game,'Rejected source for match '+match);
    return game;
  };
}

function recompute(books,load) {
  // Decode a match once, even when several heroes were selected from it.
  const byMatch=new Map(), rebuilt=new Map();
  let references=0;
  for (const book of books) {
    rebuilt.set(book.hero,new Map());
    for (const row of book.rows) {
      if (!byMatch.has(row.match))byMatch.set(row.match,[]);
      byMatch.get(row.match).push([book,row]);
    }
  }
  for(const [id,seats] of byMatch) {
    const game=load(id);
    assert.equal(game.m.match_id,id);
    for(const [book,row] of seats) {
      const rederived=structure(game,row.seat);
      assert(rederived,'Seat unavailable on recomputation');
      if(book.reads.some(r=>r.match===id)) {
        const read=readGame(game,row.seat);
        assert(read && validRead(read,row));
        // Independently enumerate active ultimate rows from the source.
        // This catches a spaced sample silently dropping a cast.
        const ultimates=new Set(row.skills.filter(s=>s[4]==='ultimate'||s[5]===true).map(s=>s[1]));
        const selected=new Set(read.cases.map(c=>c.ref));
        const {names,heroes,casts}=game.t;
        for(const [idx,[at,who,key]] of casts.entries()){
          if(at<0 || at>row.duration || names[who]!==heroes[row.seat].npc || !ultimates.has(names[key]) ||
            AUTO_TRIGGERED_ACTIVE_ABILITIES.has(names[key]) || isNonCombatAbility(names[key])) continue;
          assert(selected.has('log:cast:'+idx),'Missing active ultimate '+row.hero+' '+id+' '+at);
        }
        rebuilt.get(row.hero).set(id,read);
        delete rederived.examples;
      }
      assert.deepEqual(rederived,row,'Changed row '+row.hero+' '+id);
      for(const c of examples(book,row)) {
        const [,kind,n]=c.ref.split(':');
        const event=(kind==='cast'?game.t.casts:game.t.item_uses)[Number(n)];
        assert(event && event[0]===c.before.at && game.t.names[event[1]]===game.t.heroes[row.seat].npc &&
          game.t.names[event[2]]===c.move.key,'Action differs from its cited row');
        references++;
      }
    }
  }
  for(const book of books) {
    const reads=book.reads.map(r=>rebuilt.get(book.hero).get(r.match));
    linkAlternatives(reads,prefixScore);
    assert.deepEqual(reads,book.reads,'Deep study changed '+book.hero);
  }
  return {games:byMatch.size,references};
}

export function readStudyFile(root,path) {
  const file=join(root,path);
  assert(lstatSync(root).isDirectory() && lstatSync(file).isFile());
  if(path.includes('/'))assert(lstatSync(join(root,path.split('/')[0])).isDirectory());
  return readFileSync(file);
}

export function auditStudy({root=publicationRoot,dirs=[],pilot=false,capture}={}) {
  const ids=pilot?pilotIds:Object.keys(STATIC_HEROES).map(Number);
  const read=path=>{
    const bytes=readStudyFile(root,path);
    capture?.set(path,bytes);
    return bytes;
  };
  const pointer=JSON.parse(read('current.json'));
  assert.deepEqual(Object.keys(pointer),['snapshot']);
  // The release must be validated even on a build host with retrieval off.
  const db=studyLibrary(read,()=>true);
  const manifest=db.version();
  assert(manifest && manifest.snapshot===pointer.snapshot,'Missing or invalid active study');
  checkPublicFields(manifest);
  assert.equal(Object.keys(manifest.index).length,ids.length,'Incomplete hero pool');
  const totals={heroes:0,records:0,leaderboard:0,immortal:0,pro:0,deep:0,stages:0,cases:0,retrievable:0,economy:0,ultimates:0,contrasts:0};
  const games=new Set(), hotfixes=new Set(), all=[],coverage=[],deepByTier={};
  for (const id of ids) {
    const info=manifest.index[id];
    assert.equal(heroByKey(info?.hero)?.id,id);
    const book=db.open(info.hero,manifest.snapshot);
    assert(book && book.id===id,'Cannot read '+id);
    checkPublicFields(book);
    hotfixes.add(book.hotfix);
    assert(book.rows.length<=20 && book.rows.length>=10 && book.rows.filter(r=>r.tier!=='pro').length>=10);
    assert.equal(book.reads.length,3);
    assert.deepEqual(book.reads.map(r=>r.match),selectReads(book.rows).map(r=>r.match));
    const stats={id,hero:book.hero,n:book.rows.length,reads:3,stages:0,cases:0,retrievable:0,economy:0,ultimates:0,contrasts:0};
    for(const tier of tiers) {
      stats[tier]=count(book.rows,tier);
      assert.equal(info[tier],stats[tier]);
      bump(totals,tier,stats[tier]);
    }
    const roles={},outcomes={};
    for(const row of book.rows) {
      checkRow(row,book);
      games.add(row.match);
      bump(roles,row.role??'unknown'); bump(outcomes,row.won?'win':'loss');
      const rec=book.reads.find(r=>r.match===row.match);
      if(rec) {
        assert.equal(row.examples,undefined);
        checkStageCoverage(rec,row);
        bump(deepByTier,row.tier);
        const ultimateKeys=new Set(row.skills.filter(s=>s[4]==='ultimate'||s[5]===true).map(s=>s[1]));
        stats.ultimates+=rec.cases.filter(c=>ultimateKeys.has(c.move.key)).length;
        stats.stages+=rec.stages.length;
        stats.contrasts+=rec.alternatives?.length??0;
        for(const a of rec.alternatives??[]) {
          assert(rec.cases.some(c=>c.ref===a.ref));
          assert(a.other!==rec.match && book.reads.find(r=>r.match===a.other)?.cases.some(c=>c.ref===a.alternative));
        }
      }
      for(const c of examples(book,row)) {
        checkDecision(c,row,book,db);
        stats.cases++;
        if(economicObservation(c.before)){stats.retrievable++;stats.economy++;}
        else if(c.before.role && c.before.sampled!=null && c.before.level!=null)stats.retrievable++;
      }
    }
    assert.deepEqual(roles,info.roles);assert.deepEqual(outcomes,info.outcomes);
    assert.equal(stats.cases,info.cases);
    for (const k of ['cases','stages','contrasts','retrievable','economy','ultimates'])bump(totals,k,stats[k]);
    totals.heroes++;totals.records+=stats.n;totals.deep+=stats.reads;
    coverage.push({...stats,roles,outcomes,deep:book.reads.map(r=>r.match)});
    if(dirs.length)all.push(book);
  }
  assert.equal(hotfixes.size,1,'Mixed patches');
  totals.games=games.size;
  for(const k of ['records','deep','cases','games'])assert.equal(totals[k],manifest[k]);
  const replay=dirs.length?recompute(all,privateReader(dirs)):null;
  if(replay)assert.deepEqual(replay,{games:totals.games,references:totals.cases});
  return {snapshot:manifest.snapshot,release:manifest.release,hotfix:[...hotfixes][0],totals,deepByTier,replay,coverage};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {values:v}=parseArgs({options:{root:{type:'string'},input:{type:'string',multiple:true},
    report:{type:'string'},pilot:{type:'boolean'},check:{type:'boolean'}}});
  const result=auditStudy({root:v.root,dirs:v.input,pilot:v.pilot});
  if(v.report)writeFileSync(v.report,JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify({...result,coverage:undefined}));
}
