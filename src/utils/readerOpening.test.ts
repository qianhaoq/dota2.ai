import {describe,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import {readerOpening,readerLanes} from '../../lib/agent/study/lanes.js';
import {createAgentHandlers} from '../../lib/agent/httpContract.js';
import {createAgentService} from '../../lib/agent/service.js';
import {playbackOf} from '../../lib/agent/playback.js';
import {leadUp} from '../study/BeforeDeath';
import {fitsLocal} from '../study/LocalOpening';

const load=(url:URL)=>linkHeroNames(JSON.parse(gunzipSync(readFileSync(url)).toString()));
const tide=load(new URL('../../packages/review-engine/test/fixtures/trace-9091400302.json.gz',import.meta.url));
const roar=load(new URL('../../evals/coach/trace-9184670298.json.gz',import.meta.url));
const hero='tidehunter',id='9091400302';
const read=(source:any=tide,unit=hero)=>readerOpening(source,unit,'zh') as any;

describe('current opening, scoped to one recording and one POV',()=>{
  it('uses the local ledger on an older patch even with cross-game retrieval disabled',()=>{
    vi.stubEnv('DOTA2AI_HERO_STUDY','0');
    try{
      expect(readerLanes(tide,hero,'zh')).toMatchObject({status:'unavailable'});
      const a=read(),b=read(tide,'ursa');
      expect(fitsLocal(a,id,hero)).toBe(true);
      expect(fitsLocal(a,id,'ursa')).toBe(false);
      expect(fitsLocal(a,'9184670298',hero)).toBe(false);
      expect(fitsLocal({...a,source:'lane_examples'},id,hero)).toBe(false);
      expect(a).not.toHaveProperty('examples');
      expect(a.local.lane).toMatchObject({gain5:-636,gain10:-724,creeps:148,killsAssists:-621});
      expect(a.local.lane.ally[0]).toEqual([hero,15,41,5,6]);
      expect(a.local.lane.enemy[0]).toEqual(['ursa',24,37,2,7]);
      expect(b.local.lane.ally).toEqual(a.local.lane.enemy);
      expect(b.local.lane.enemy).toEqual(a.local.lane.ally);
      expect(b.local.lane.gain10).toBe(724);
      expect(a.local.trades[1]).toEqual([300,'ursa',1192,2028]);
      expect(b.local.trades[1]).toEqual([300,hero,2028,1192]);
      expect(a.local.minutes.flat().reduce((s:number,n:number)=>s+n,0)).toBe(-724);
      expect(a.losses).toHaveLength(3);
      expect(a.losses[0]).toMatchObject({at:261.4,from:249,last:[257.9,'l'],health:[465,981],killer:'hoodwink'});
      expect(a.losses[1]).toMatchObject({at:367.9,from:355,last:null,health:[202,1050],toward:-1328});
      expect(fitsLocal({...a,losses:[{...a.losses[0],last:[999,'l']}]},id,hero)).toBe(false);
    }finally{vi.unstubAllEnvs();}
  });
  it('shows personal income apart from losses and never assigns a cast or position to a clone',()=>{
    const a=read();
    expect(a.income).toEqual([[660,0,54,0,0,40,0,-38],[1038,101,147,0,0,46,0,-115],
      [591,151,225,90,0,110,0,0],[1080,57,824,217,0,64,34,-362]]);
    expect(fitsLocal({...a,income:[[null]]},id,hero)).toBe(false);
    expect(fitsLocal({...a,local:null},id,hero)).toBe(false);
    const noCosts=read({...tide,gold:tide.gold.filter((r:number[])=>r[2]!==1)});
    expect(noCosts.income.map((r:number[])=>r[7])).toEqual([null,null,null,null]);
    const me=tide.names.indexOf(tide.heroes[0].npc);
    expect(read({...tide,gold:tide.gold.filter((r:number[])=>r[1]!==me)}).status).toBe('unavailable');
    for(const key of ['meepo','arc_warden']){
      const npc='npc_dota_hero_'+key;
      const result=read({...tide,heroes:tide.heroes.map((h:any,i:number)=>i?h:{...h,key,npc}),
        names:tide.names.map((v:string,j:number)=>j===me?npc:v)},key);
      expect(fitsLocal(result,id,key)).toBe(true);
      expect(result).toMatchObject({local:null,losses:null,gaps:['multiple_bodies'],income:a.income});
    }
  });
  it('keeps casts tied to the caster and samples missing HP as unknown',()=>{
    const b=playbackOf(tide,hero,'zh') as any;
    const scene=leadUp(b,0,261.4);
    expect(scene.frames[0]).toEqual({tick:249,hp:[465,981]});
    expect(scene.frames.at(-1)?.hp?.[0]).toBe(44);
    expect(scene.events.map(e=>e.ref)).toEqual(['log:item_use:85','log:cast:92','log:cast:96','log:cast:97','log:cast:98','log:cast:100','log:cast:103']);
    expect(scene.events[3]).toMatchObject({actor:7,key:'hoodwink_bushwhack',t:259.4,target:null});
    expect(scene.events.at(-1)).toMatchObject({actor:1,target:5,t:261.2});
    b.heroes[0].samples[249-b.from][3]=null;
    b.heroes[0].samples[260-b.from][2]=null;
    b.heroes[0].samples[261-b.from]=null;
    expect(leadUp({...b,facts:null},0,261.4).events).toHaveLength(0);
    expect(leadUp({...b,facts:{hits:[[261,5,0,null,22,0]]}},0,261.4).events).toHaveLength(0);
    const next=leadUp(b,0,261.4);
    for(const i of [0,11,12])expect(next.frames[i].hp).toBeNull();
  });
  it('keeps movements and exchanges without assigning an unconfirmed opponent',()=>{
    for(const unit of ['spirit_breaker','ringmaster']){
      const r=read(roar,unit);
      expect(r).toMatchObject({gaps:['unconfirmed_lane'],local:{lane:null,minutes:null}});
      expect(r.local.trades).toHaveLength(2);
      expect(r.local.periods.map((p:any)=>p.start)).toEqual([600,900]);
      expect(fitsLocal(r,String(roar.match_id),unit)).toBe(true);
    }
    expect(read(roar,'beastmaster').local).toEqual((readerLanes(roar,'beastmaster','zh') as any).local);
  });
  it('reports gaps without substituting older samples or another life',()=>{
    for(const change of [{heroes:null},{names:null},{gold:[null]},{gold:[[0]]},{creep_kills:[]},{creep_kills:null},
      {t0:20},{states:null},{heroes:tide.heroes.map((u:any,i:number)=>i===0?{...u,npc:null}:u)}]){
      expect(read({...tide,...change})).toMatchObject({status:'unavailable'});
    }
    expect(read({...tide,deaths:null}).losses).toBeNull();
    const blank=(keys:string[])=>tide.states.map((s:any,i:number)=>i?s:{...s,...Object.fromEntries(
      keys.map(k=>[k,s[k].map((v:any,j:number)=>j+tide.t0===249?null:v)]))});
    expect(read({...tide,states:blank(['hp'])}).losses[0].health).toBeNull();
    expect(read({...tide,states:blank(['alive'])}).losses[0]).toMatchObject({from:null,toward:null,last:null,health:null});
    expect(read({...tide,damage:null}).local.trades).toBeNull();
  });
  it('renders through the shared web and DSH contract, without starting a review or treating another game as local',async()=>{
    const complete=vi.fn();
    const svc=createAgentService({traces:{get:async()=>tide},complete,model:'local'});
    const handlers=createAgentHandlers({service:svc});
    const input={view:'opening',hero,lang:'zh'};
    const result:any=await handlers.cases(id,input);
    expect(result.status).toBe(200);
    expect(fitsLocal(result.body,id,hero)).toBe(true);
    for(const change of [{view:'anything'},{hero:[]},{view:['opening']},{at:0},{after:'1'},{case_id:'one'},{snapshot:'old'}]){
      expect((await handlers.cases(id,{...input,...change})).status).toBe(400);
    }
    expect((await handlers.cases('9184670298',input)).status).toBe(404);
    expect(complete).not.toHaveBeenCalled();
  });
});
