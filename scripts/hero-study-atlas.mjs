#!/usr/bin/env node
/**
 * Export a self-contained, read-only Chinese research companion. No network,
 * accounts, external assets or executable data. This is a document for the
 * study owner, never model context or a second source for a match verdict.
 */
import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildSync } from 'esbuild';
import { parseArgs } from 'node:util';
import { STATIC_HEROES } from '../packages/review-engine/src/staticHeroes.js';
import { studyLibrary } from '../lib/agent/study/library.js';
import { minuteBalance } from '../lib/agent/study/minutes.js';
import { patchForGame } from '../lib/agent/patchData.js';
import { namesIn } from '../lib/agent/evidence.js';
import { publicationRoot, auditStudy } from './hero-study-audit.mjs';
import { citedEvents,checkedClinic } from './hero-study-cues.mjs';
import { readFrames,lineupKeys } from './hero-study-frames.mjs';
import { unobservedLevels } from '../src/studio/openingLevels.js';
import { readReels } from './hero-study-archive.mjs';

// Membership comes from the stable lane ledger. A visiting hero, a kill
// elsewhere or the nearest survivor cannot identify this lane opponent.
export function opposingLaners(row) {
  const {roster,ledger}=row.development??{};
  if(!ledger?.at||!ledger.members?.includes(row.seat)||roster?.[row.seat]?.[1]!=='ally')return null;
  const keys=ledger.members.filter(j=>roster[j]?.[1]==='enemy').map(j=>roster[j][0]);
  return keys.length?keys:null;
}

export function compactRow(r) {
  const {match,tier,checked,ended,role,lane,won,kda,duration,farm,skills,held,stats,purchases,wards,uses}=r;
  const patch=r.hero==='lone_druid' ? patchForGame(match,{start_time:r.start,game_build:r.build}) : null;
  const purchasePath=patch?.exact?r.development?.orders?.filter(([,key])=>
    !key.startsWith('recipe_')&&key!=='ward_dispenser'&&
    (['boots','blink'].includes(key)||patch.items?.[key]?.components?.length)):undefined;
  return {match,tier,checked,ended,role,purchasePath,lane,won,kda,duration,farm,stats,seat:r.seat,development:r.development,
    minutes:minuteBalance(r.development),laners:opposingLaners(r),skills:skills.filter(x=>['ability','ultimate','talent'].includes(x[4])),
    unobserved:unobservedLevels(skills),
    held:held?.map(([t,k])=>[t,'item_'+k])??null,
    purchases:purchases?.map(([t,k])=>[t,'item_'+k])??null,
    wards:wards?.map(([t,k])=>[t,k])??null,uses:uses?.map(([t,k])=>[t,k])??null};
}

export function atlas(root=publicationRoot,annotations,art=true,frameFile) {
  return openAtlas(root,annotations,frameFile).build(art);
}

// Open the recording set once, then render one or more editions against that
// same verified snapshot. The loader, not a caller, owns frame validation.
export function openAtlas(root=publicationRoot,annotations,frameFile) {
  const db=studyLibrary(f=>readFileSync(join(root,f)),()=>true);
  const manifest=db.version();
  assert(manifest,'Missing or invalid study');
  const {snapshot,index}=manifest;
  let scenes=null;
  if (annotations) {
    assert.equal(annotations.snapshot,snapshot,'Study notes must match the snapshot');
    assert.equal(Object.keys(annotations.heroes).length,Object.keys(index).length);
    if(Object.values(annotations.heroes).some(h=>h.pages)){
      scenes=readFrames(frameFile);
      assert.equal(scenes.snapshot,snapshot);
      assert.equal(scenes.readings,Object.values(annotations.heroes).reduce((n,h)=>n+(h.pages?.length??0),0));
    }
  }
  return {build:(art=true)=>renderAtlas(db,manifest,annotations,scenes,art)};
}

function renderAtlas(db,manifest,annotations,scenes,art) {
  const {snapshot,release,records,deep,games,index}=manifest;
  const names=new Set(),heroes={};
  for(const g of Object.values(scenes?.games??{})){
    for(const list of [g.actions,g.damage])for(const [,,,k] of list??[])if(k)names.add(k);
    for(const seat of g.windows)for(const [,,k] of seat?.items??[])names.add(k);
    for(const k of lineupKeys(g.summary))names.add(k);
  }
  for(const [id,stats] of Object.entries(index)) {
    const {hero}=stats,book=db.open(hero,snapshot);
    const {nameZh,nameEn,internalSlug}=STATIC_HEROES[id];
    const note=annotations?.heroes[hero];
    if(annotations) {
      assert(note && typeof note.question==='string' && note.question.length<=135 && note.question.trim());
      assert.deepEqual(note.clips.map(x=>x[0]),book.reads.map(r=>r.match));
    }
    const rows=book.rows.map(compactRow);
    for(const row of rows){
      const d=row.development;
      if(!d)continue;
      for(const list of [d.spells,d.uses])for(const [,k] of list??[])names.add(k);
      for(const list of [d.orders,d.opening,d.steps])for(const [,k] of list??[])names.add('item_'+k);
      for(const e of d.losses??[]){
        for(const [,,k] of e.moves??[])names.add(k);
        for(const [,,hit] of e.sources??[])if(hit?.[1])names.add(hit[1]);
      }
      for(const seg of d.after)for(const [k] of seg.casts??[])names.add(k);
      for(const list of [...d.trades,...d.after.map(s=>s.against)])
        for(const [,,,a,b] of list??[])for(const k of [a?.[1],b?.[1]])if(k)names.add(k);
      const page=note?.pages?.find(p=>p.match===row.match);
      if(page)row.page=page;
    }
    if(note?.pages){
      assert.deepEqual(note.pages.map(p=>p.match),book.reads.map(r=>r.match),'Mismatched match study');
      for(const p of note.pages){
        for(const k of ['headline','lane','mid','test'])assert(typeof p[k]==='string'&&p[k].trim()&&p[k].length<360);
        if(!p.pivot)continue;
        assert(/^\d+:\d\d$/.test(p.pivot));
        const [min,sec]=p.pivot.split(':').map(Number);
        const row=rows.find(r=>r.match===p.match);
        assert(row.development.losses?.some(e=>Math.floor(e.at)===min*60+sec),'Unresolved death in '+hero+' '+p.match);
      }
    }
    for (const row of rows) for(const values of [row.skills,row.held,row.purchases,row.uses])
      for(const [,key] of values??[])names.add(key);
    const reads=book.reads.map(({match,stages,cases,alternatives},i)=>{
      const focus=note?.clips[i][1]??null;
      if(note)assert(cases.some(c=>c.ref===focus),'Unknown focus '+hero+' '+match);
      const moments=cases.map(({ref,before,move,resources,after})=>{
        const {at,level,hp,ally,enemy,net,netAt,sampled,control,region}=before;
        names.add(move.key);
        if(move.target)names.add(move.target);
        for(const [,k,target] of after.actions??[]){names.add(k);if(target)names.add(target);}
        return {ref,at,level,hp,ally,enemy,net,netAt,sampled,control,region,move,
          cd:resources.cooldown,post:resources.hp,postAt:resources.sampled,
          direct:after.dealt,taken:after.taken,from:after.damageFrom,to:after.damageUntil,
          actions:after.actions?.map(r=>r.slice(0,3))??null};
      });
      return {match,stages,moments,focus,alternatives};
    });
    for(const r of rows)if(r.page){
      const g=scenes?.games[r.match];
      assert(g,'Missing team frames '+hero+' '+r.match);
      assert.deepEqual(g.keys,r.development.roster.map(p=>p[0]));
      assert.equal(g.end,r.duration);
      r.cues=citedEvents(r,reads.find(a=>a.match===r.match),g);
    }
    const portrait=art?readFileSync(new URL('../public/ink/'+internalSlug+'.webp',import.meta.url)).toString('base64'):null;
    const figure=art&&scenes?readFileSync(new URL('../public/renders/'+internalSlug+'.webp',import.meta.url)).toString('base64'):null;
    heroes[hero]={hero,id:Number(id),name:nameZh,en:nameEn,rows,reads,portrait,figure,
      question:note?.question??null,clinic:checkedClinic(note,rows),stats};
  }
  return {snapshot,release,records,deep,games,heroes,scenes,names:namesIn([...names],'zh')};
}

function renderer(){
  const result=buildSync({
    entryPoints:[fileURLToPath(new URL('../src/studio/studyStage.ts',import.meta.url))],
    target:'es2022',platform:'browser',format:'iife',globalName:'StudyStage',bundle:true,write:false,
    minify:true,legalComments:'inline',define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},
  });
  const licenses=['three','fflate','react'].map(p=>
    readFileSync(new URL('../node_modules/'+p+'/LICENSE',import.meta.url),'utf8')).join('\n');
  return '<script type="text/plain" id="credits">'+licenses+'</script><script>'+
    result.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')+'</script>';
}

// Optional local copy of the same icons as the app, each embedded once.
// No network path, SVG execution or embedded markup.
export function iconSheets(dir) {
  if(!dir)return '';
  const keys=[],css=[];
  for(const type of ['items','abilities']){
    const base=join(dir,type);
    for(const entry of readdirSync(base,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
      if(!entry.isFile()||!/^[a-z][a-z0-9_]{0,89}\.png$/.test(entry.name))continue;
      const k=(type==='items'?'item_':'')+entry.name.slice(0,-4);
      const icon=readFileSync(join(base,entry.name));
      assert(icon.length>=33&&icon.length<=4*1024*1024&&icon.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&
        [16,20].every(i=>icon.readUInt32BE(i)>0&&icon.readUInt32BE(i)<=1536),'Invalid icon '+k);
      keys.push(k);
      css.push('.hs-icon[data-icon="'+k+'"]{background-image:url("data:image/png;base64,'+icon.toString('base64')+'")}');
    }
  }
  return '<style>'+css.join('\n')+'</style><script type="text/plain" id="tiles">'+keys.join(' ')+'</script>';
}

export function documentOf(data,reelDir,icons) {
  const template=readFileSync(new URL('hero-study-atlas.html',import.meta.url),'utf8');
  let literal,reels='';
  if(reelDir){
    assert(data.scenes?.games,'Supply annotated excerpts to verify recordings');
    const collection=readReels(data,reelDir);
    const packed={...data,names:{...data.names,...namesIn(collection.keys,'zh')},
      scenes:{offsets:data.scenes.offsets,whole:true}};
    literal=gzipSync(JSON.stringify(packed)).toString('base64');
    reels=collection.reels;
  }else literal=JSON.stringify(data).replaceAll('<','\\u003c');
  const embed=file=>readFileSync(new URL('hero-study-chapter.'+file,import.meta.url),'utf8');
  return template.replace('/* CHAPTER CSS */',()=>embed('css'))
    .replace('/* CHAPTER JS */',()=>embed('js'))
    .replace('/* SCORE JS */',()=>readFileSync(new URL('hero-study-score.js',import.meta.url),'utf8'))
    .replace('/* SCORE CSS */',()=>readFileSync(new URL('hero-study-score.css',import.meta.url),'utf8'))
    .replace('/* STRIP JS */',()=>readFileSync(new URL('hero-study-strip.js',import.meta.url),'utf8'))
    .replace('/* STRIP CSS */',()=>readFileSync(new URL('hero-study-strip.css',import.meta.url),'utf8'))
    .replace('/* PAIR JS */',()=>readFileSync(new URL('hero-study-pair.js',import.meta.url),'utf8'))
    .replace('/* PAIR CSS */',()=>readFileSync(new URL('hero-study-pair.css',import.meta.url),'utf8'))
    .replace('/* FRAME JS */',()=>readFileSync(new URL('hero-study-freeze.js',import.meta.url),'utf8'))
    .replace('<!-- ICONS -->',()=>iconSheets(icons))
    .replace('<!-- DATA -->',()=>literal)
    .replace('<!-- RENDERER -->',()=>data.scenes?renderer():'')
    .replace('<!-- REELS -->',()=>reels);
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {values:v}=parseArgs({options:{root:{type:'string'},out:{type:'string'},notes:{type:'string'},
    frames:{type:'string'},reels:{type:'string'},icons:{type:'string'},pilot:{type:'boolean'},'without-art':{type:'boolean'}}});
  if(!v.out)throw Error('Provide --out for the offline document');
  const root=v.root??publicationRoot;
  auditStudy({root,pilot:v.pilot});
  const notes=v.notes?JSON.parse(readFileSync(v.notes,'utf8')):null;
  const data=atlas(root,notes,!v['without-art'],v.frames);
  writeFileSync(v.out,documentOf(data,v.reels,v['without-art']?undefined:v.icons));
  console.log(JSON.stringify({snapshot:data.snapshot,records:data.records,reads:data.deep,withNotes:!!notes}));
}
