import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import {gameState} from '../../lib/agent/fightReport.js';
import {resolveRef} from '../../lib/agent/evidence.js';
import {collectFacts} from '../../lib/agent/review/verify.js';
import {summarizeToolCall} from '../../lib/agent/review/run.js';
import {runChat} from '../../lib/agent/chat.js';
import {studyComplete} from '../../scripts/coach-study.mjs';
import {readerRecord} from '../agent/evidence/shared';
import {verifiedPicks} from '../../lib/agent/review/watch.js';

const fixture=new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url);
const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(fixture)).toString()));
const hero='beastmaster', focus='phantom_assassin', at=1832;
const frame=(source=trace, params:Record<string,unknown>={})=>gameState(source,{hero,focus,at,...params}) as any;
const who=(s:any,key:string)=>[...s.my_team.heroes,...s.enemy.heroes].find(h=>h.hero===key);
const seat=(key:string)=>trace.heroes.findIndex((u:any)=>u.key===key);
const j=at-trace.t0;

describe('a decision sample is an observation at the cited second',()=>{
  it('distinguishes the two range origins, no-cooldown ultimates and deaths, with no activity or respawn window',()=>{
    const s=frame(trace,{at:1832.98});
    expect(s).toMatchObject({view:'decision',ref:'state:beastmaster:1832:at_phantom_assassin',clock:'30:32',
      positions_from_hero:{distance:{phantom_assassin:1171,skywrath_mage:1043,necrolyte:null}},
      positions_from_focus:{distance:{beastmaster:1171,skywrath_mage:1073}}});
    expect(s.my_team.heroes).toHaveLength(5);
    expect(s.enemy.heroes).toHaveLength(5);
    expect(who(s,hero)).toMatchObject({alive:true,hp:2245,mana:779,ultimates:[{ability:'beastmaster_primal_roar',cooldown_left:68.7}]});
    expect(who(s,focus).ultimates).toBeNull();
    expect(who(s,'necrolyte')).toMatchObject({alive:false,hp:null,mana:null,control_flags:null});
    expect(who(s,'axe').control_flags).toEqual(['rooted']);
    expect(JSON.stringify(s)).not.toMatch(/"(?:doing|respawn_in|ready|bought_back|end|winner|seen|visible|result)"/);
    expect(s.gaps.map((g:any)=>g.topic)).toEqual(expect.arrayContaining(['vision','orders','waves']));
    expect(frame(trace,{focus:hero})).not.toHaveProperty('positions_from_focus');
    expect(gameState(trace,{hero,at})).toMatchObject({ref:'state:beastmaster:1832'});
  });

  it('rebuilds the evidence, preserves its clock, and reverses team membership only for the reader',()=>{
    const s=frame();
    const proof=resolveRef(trace,s.ref,{hero,includeGaps:true}) as any;
    const {ref,gaps,...record}=s;
    expect(proof).toMatchObject({kind:'state',ref,gaps,record});
    expect(collectFacts([s]).refs.get(ref)).toMatchObject({at,scope:'record'});
    const seen=resolveRef(trace,ref,{hero:focus}) as any;
    expect(seen.subject_side).toBe('enemy');
    expect(readerRecord(seen).my_team).toEqual(s.enemy);
    expect(readerRecord(seen).positions_from_hero).toEqual(s.positions_from_hero);
    for (const suffix of ['_fake',':later',':w30']) expect(resolveRef(trace,ref+suffix,{hero})).toBeNull();
    for (const name of [null,'','lina','me',true,1]) expect(frame(trace,{focus:name})).toMatchObject({error:'unknown_focus'});
    expect(frame(trace,{at:trace.t0-.1})).toMatchObject({error:'time_outside_the_replay'});
  });

  it('does not borrow later samples, releases, deaths, cooldowns or sentry and scoreboard information',()=>{
    const cut=(spans:any[])=>spans.filter(([t])=>t<=at).map(([a,b,...v])=>[a,Math.min(at+.01,b),...v]);
    const crop=(rows:any)=>Object.fromEntries(Object.entries(rows).map(([k,v]:any)=>[k,Array.isArray(v)?v.slice(0,j+1):v]));
    const prefix={
      t0:trace.t0,n:j+1,heroes:trace.heroes,names:trace.names,
      deaths:trace.deaths.filter(([t]:number[])=>t<=at),
      states:trace.states.map(crop),
      controls:trace.controls.map((rows:any)=>Object.fromEntries(Object.entries(rows).map(([k,v]:any)=>[k,cut(v)]))),
      abilities:trace.abilities.map((all:any)=>Object.fromEntries(Object.entries(all).map(([k,v]:any)=>[k,{
        levels:v.levels?.filter(([t]:number[])=>t<=at),cd:v.cd && cut(v.cd),
      }]))),
    };
    expect(frame(prefix)).toEqual(frame());
    const after=structuredClone(prefix);
    after.abilities[seat(hero)].beastmaster_primal_roar.cd.push([at+4,null]);
    expect(frame(after)).toEqual(frame(prefix));
  });

  it('leaves a missing source unknown even if a nearby sample or a kill proxy exists',()=>{
    for (const k of ['states','abilities','controls']) {
      const s=frame({...trace,[k]:undefined});
      if (k==='states') {
        expect(who(s,hero)).toMatchObject({alive:null,level:null,hp:null,mana:null,control_flags:null,ultimates:null});
        expect(s.positions_from_hero).toBeNull();
        expect(s.positions_from_focus).toBeNull();
        const log=summarizeToolCall({name:'game_state',args:{hero,at,focus},result:s}) as any;
        expect(log).toMatchObject({at_sec:at,focus});
        expect(log.unknown_heroes).toHaveLength(10);
      }
      if (k==='abilities') expect(who(s,hero).ultimates[0].cooldown_left).toBeNull();
      if (k==='controls') expect(who(s,'axe').control_flags).toBeNull();
    }
    for (const k of ['x','y','alive','hp','mana']) {
      const states=structuredClone(trace.states);
      states[seat(hero)][k][j]=null;
      const s=frame({...trace,states});
      if (['x','y','alive'].includes(k)) {
        expect(s.positions_from_hero).toBeNull();
        expect(s.positions_from_focus.distance[hero]).toBeNull();
      } else expect(who(s,hero)[k]).toBeNull();
    }
    const waves:any={top:[],mid:[],bot:[]};
    waves.top[j-1]=[[0,0,1],[0,0,3]];
    waves.bot[j+1]=[[0,0,1],[0,0,3]];
    const source={...trace,waves,lane_kills:[[at,0,40,100]]};
    expect(frame(source).observed_wave_fronts).toBeNull();
    waves.mid[j]=[null,[2500,2500,4]];
    expect(frame(source).observed_wave_fronts).toMatchObject({top:null,bot:null,mid:{
      clock:'30:32',source:'creep_waves',seconds_ago:0,my_creeps:4,enemy_creeps:null,half:'my_team_half',
    }});
    waves.mid[j][0]=0;
    expect(frame(source).observed_wave_fronts.mid.enemy_creeps).toBe(0);
  });

  it('rejects ambiguous bodies and conflicting live samples on a death boundary',()=>{
    const heroes=structuredClone(trace.heroes);
    heroes[seat(focus)].key='meepo';
    const clone=frame({...trace,heroes},{focus:'meepo'});
    expect(clone.positions_from_focus).toBeNull();
    expect(who(clone,'meepo').alive).toBeNull();
    const victim=trace.names.indexOf(trace.heroes[seat(hero)].npc);
    const s=frame({...trace,deaths:[[at,victim]]});
    expect(s.positions_from_hero).toBeNull();
    expect(s.positions_from_focus.distance[hero]).toBeNull();
    expect(who(s,hero)).toMatchObject({alive:null,hp:null,ultimates:null});
    expect(s.gaps).toContainEqual({topic:hero,reason:'death_at_boundary'});
  });
});

describe('a checked reply can offer a second clock without moving the question',()=>{
  const chat={trace,hero,lang:'zh',playhead:{time:at,focus},question:'30:32 我是不是应该留吼？',resolveReplayTime:true};
  it('uses two independently rebuilt records even while pointing at an opponent', async()=>{
    let first:any;
    const turn=await runChat({...chat,complete:async (p:any)=>{
      first??=JSON.parse(p.messages[0].content.split('\n')[0]);
      return studyComplete(p);
    }} as any);
    expect(first.player_hero).toBe(hero);
    expect(first.player_points_here).toEqual({time:at,focus});
    const {tool,hero_names,ability_names,...observed}=first.replay_records[0];
    expect(tool).toBe('game_state');
    expect(hero_names[focus]).toBe('幻影刺客');
    expect(ability_names.beastmaster_primal_roar).toBe('原始咆哮');
    expect(observed).toEqual(frame());
    expect(first.replay_records[1].ref).toBe('state:beastmaster:1832');
    expect(turn).toMatchObject({status:'ok',replay_time:1825});
    expect(turn.unverified).toEqual([]);
  });
  it('does not turn the cursor, a user claim or unchecked prose into a second link',async()=>{
    for (const text of ['30:32','80:44','没有足够的记录。']) {
      const turn=await runChat({...chat,question:'我说 80:44 你就信吗',complete:async()=>({text})} as any);
      expect(turn.replay_time).toBeUndefined();
    }
  });
});

describe('watch links may address only surviving, independent notes',()=>{
  const ally=hero,enemy=focus;
  const root={ref:'main',ally,enemy},early={setup:'early'},later={compare:'later'};
  const note=(ref:string,clock:string)=>({evidence:[{refs:[ref],clock}]});
  const base=[note('early','1:02'),note('main','1:22'),note('later','2:01')];
  const kept=(extra:any,notes=base)=>verifiedPicks([{...root,...extra}],notes,new Set([ally]),new Set([enemy]));
  it('strips arbitrary extra data and keeps distinct earlier and comparison notes',()=>{
    expect(kept({...early,...later,why:'made up',clock:0})).toEqual([{...root,...early,...later}]);
    expect(kept({...early,compare:'early'})).toEqual([{...root,...early}]);
  });
  it('drops self pointers, future setups, removed or ambiguous notes, invalid and tied clocks',()=>{
    expect(kept({setup:'later',compare:'main'})).toEqual([root]);
    for (const notes of [base.slice(1),[...base,base[0]],[...base,base[1]],[...base,note('early','0:22')],
      [note('early','1:22'),...base.slice(1)],[note('early','1:60'),...base.slice(1)]]) {
      expect(kept(early,notes)).toEqual([root]);
    }
    expect(kept({ally:enemy,enemy:ally})).toBeNull();
    expect(kept(early,[base[0],base[2]])).toBeNull();
  });
});
