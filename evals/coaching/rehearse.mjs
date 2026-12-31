/**
 * Two public traces, with scripted commentary. Measures which facts and
 * navigation links survive the real pipeline. Never scores coaching quality.
 * There is deliberately no provider here and no way to pass private data.
 */
import assert from 'node:assert/strict';
import {playbackOf} from '../../lib/agent/playback.js';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import {studyComplete} from '../../scripts/coach-study.mjs';
import {runDeepReview} from '../../lib/agent/deepReview.js';
import {runChat} from '../../lib/agent/chat.js';
import {resolveRef} from '../../lib/agent/evidence.js';
import {gameState} from '../../lib/agent/fightReport.js';

const languages=['zh','en','ru','es'];
const demos=[
  {id:9100904020,heroes:['beastmaster','sven'],focus:'phantom_assassin',time:1832,
    file:'packages/review-engine/test/fixtures/trace-9100904020.json.gz',
    board:'src/fixtures/agent/match9100904020.scoreboard.json'},
  {id:9080127650,heroes:['night_stalker','slark','witch_doctor'],focus:'slark',time:940,
    file:'evals/coach/trace-9080127650.json.gz',board:'evals/coach/match9080127650.public.json'},
];
const read=file=>readFileSync(new URL('../../'+file,import.meta.url));
const prompts=[
  '那波我其实是想先救队友。按这个目标看，哪一步做得好，哪一步可以换个打法？',
  'I wanted to save a teammate. With that in mind, what did I do well here and what could I have done differently?',
  'Моей целью было спасти союзника. Что в этом эпизоде получилось, а что можно было сделать иначе?',
  'Quería salvar a un aliado. Con esa idea, ¿qué hice bien en esa jugada y qué podía haber hecho de otra forma?',
];

export function collectEvidence(review) {
  const refs=new Set();
  function walk(node) {
    if (!node || typeof node!=='object') return;
    if (Array.isArray(node.refs)) for(const ref of node.refs) refs.add(ref);
    for (const part of Object.values(node)) walk(part);
  }
  walk(review);
  return refs;
}

export async function rehearse() {
  const rows=[],decisions=[],answers=[],examples={};
  for (const d of demos) {
    const trace=linkHeroNames(JSON.parse(gunzipSync(read(d.file))));
    const match=JSON.parse(read(d.board));
    for (const hero of d.heroes) for (const lang of languages) {
      const input={trace,match,hero,lang,complete:studyComplete};
      // The normal review entry point receives no question or answer key.
      const result=await runDeepReview(input);
      const row={match_id:d.id,hero,lang,question:null,status:result.status};
      rows.push(row);
      const r=result.review;
      if (!r) continue;
      const v=result.verification,refs=[...collectEvidence(r)];
      const missing=refs.filter(ref=>!resolveRef(trace,ref,{hero,lang,match})?.record);
      const links=r.watch?.flatMap(p=>[p.setup,p.compare].filter(Boolean)) ?? [];
      Object.assign(row,{
        version:r.prompt_version,firstDraftIssues:v.first_pass_problems,repairs:result.repair_rounds,dropped:v.dropped,
        refs:refs.length,missing,links:links.length,unlinked:links.filter(ref=>!refs.includes(ref)),
        plan:!!(r.game_plan?.why || r.draft_blueprint?.win_condition),bright:r.highlights?.length,
        alternatives:r.findings?.filter(f=>f.actions?.some(a=>a.when && a.do && a.why)).length,
      });
      if (hero!==d.heroes[0]) continue;
      if (lang==='zh') examples[d.id]=r;
      const focus=gameState(trace,{hero,focus:d.focus,at:d.time});
      const frame=resolveRef(trace,focus.ref,{hero,match,lang})?.record;
      decisions.push({match_id:d.id,hero,lang,at:d.time,focus:d.focus,
        reconstructed:!!frame && frame.view==='decision' && frame.focus===d.focus &&
          frame.positions_from_focus?.distance?.[hero]===focus.positions_from_focus?.distance?.[hero] &&
          Number.isFinite(frame.positions_from_focus?.distance?.[hero])});
      if (hero==='beastmaster') {
        const a=await runChat({...input,question:prompts[languages.indexOf(lang)],
          playhead:{time:d.time,focus:hero},resolveReplayTime:true});
        answers.push({lang,askedAt:d.time,returnedAt:a.replay_time ?? null,
          verified:a.status==='ok' && !!a.text && a.unverified?.length===0});
      }
    }
  }
  const main=rows.filter(r=>demos.some(d=>r.match_id===d.id && r.hero===d.heroes[0]));
  const summary={
    scripted:true,independentGames:demos.length,views:demos.reduce((s,d)=>s+d.heroes.length,0),
    languages,attempts:rows.length,verified:rows.filter(r=>r.status==='ok').length,
    clean:rows.filter(r=>r.status==='ok' && r.firstDraftIssues===0 && r.repairs===0 && r.dropped===0).length,
    refs:rows.reduce((s,r)=>s+(r.refs??0),0),unresolved:rows.reduce((s,r)=>s+(r.missing?.length??0),0),
    links:rows.reduce((s,r)=>s+(r.links??0),0),unlinked:rows.reduce((s,r)=>s+(r.unlinked?.length??0),0),
    primaryViews:main.length,withAllThree:main.filter(r=>r.plan && r.bright && r.alternatives).length,
    rebuiltTwoOrigins:decisions.filter(d=>d.reconstructed).length,
    intentRewinds:answers.filter(a=>a.verified && a.returnedAt===1825).length,
  };
  return {summary,rows,decisions,answers,examples};
}

// Sweep the actual playable interval, including seconds away from a scripted
// chapter. Each seat is the origin once per second. Rotate the second origin
// to cover both friendly and enemy perspectives. Distance counts are directed.
export function checkFrames() {
  return demos.map(({id,file})=>{
    const trace=linkHeroNames(JSON.parse(gunzipSync(read(file))));
    const names=trace.heroes.map(h=>h.key);
    const board=playbackOf(trace,names[0],'en');
    assert.equal(board.end,'ancient');
    assert.equal(new Set(names).size,10);
    const row={match_id:id,from:board.from,to:board.to,seats:names.length,frames:0,distances:0,unknown:0};
    for(let at=board.from;at<=board.to;at++) {
      const j=at-trace.t0, offset=1+at%(names.length-1);
      const states=names.map((hero,i)=>gameState(trace,{
        hero,focus:names[(i+offset)%names.length],at:Math.min(at+.9,board.to),
      }));
      for(const [i,state] of states.entries()) {
        const hero=names[i], target=(i+offset)%names.length;
        const {ref,gaps,...record}=state;
        assert.equal(ref,'state:'+hero+':'+at+':at_'+names[target]);
        const full=resolveRef(trace,ref,{hero,includeGaps:true});
        assert.equal(full.ref,ref);
        assert.deepEqual(full.record,{ref,...record});
        assert.deepEqual(full.gaps,gaps);
        assert.deepEqual(state.positions_from_focus,states[target].positions_from_hero);
        const team=trace.heroes[i].team, origin=trace.states[i];
        for(const [side,allies] of [[state.my_team,true],[state.enemy,false]]) {
          const expected=trace.heroes.filter(h=>(h.team===team)===allies).map(h=>h.key);
          assert.deepEqual(side.heroes.map(h=>h.hero),expected);
        }
        const me=state.my_team.heroes.find(h=>h.hero===hero);
        if (me.alive===true) {
          assert.equal(origin.alive[j],1);
          assert.equal(me.hp,origin.hp?.[j]??null);
          assert.equal(me.mana,origin.mana?.[j]??null);
        } else assert.equal(state.positions_from_hero,null);
        for(const [k,key] of names.entries()){
          if(i===k) continue;
          const d=state.positions_from_hero?.distance[key]??null;
          const back=states[k].positions_from_hero;
          assert.equal(d,back?.distance[hero]??null);
          if(!back || !state.positions_from_hero) {
            assert.equal(d,null);
            row.unknown++;
          } else {
            const other=trace.states[k];
            assert.equal(d,Math.round(Math.hypot(origin.x[j]-other.x[j],origin.y[j]-other.y[j])));
            row.distances++;
          }
        }
        row.frames++;
      }
    }
    assert.ok(row.frames && row.distances && row.unknown);
    return row;
  });
}
