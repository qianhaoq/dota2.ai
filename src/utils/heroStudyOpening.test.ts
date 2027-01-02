import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import {readerLanes,laneExamples,pickLanes} from '../../lib/agent/study/lanes.js';
import {library} from '../../lib/agent/study/library.js';
import {pathToDecision} from '../../lib/agent/study/development.js';
import {studySkills} from '../../lib/agent/matchFacts.js';
import {minuteBalance} from '../../lib/agent/study/minutes.js';

const seat=(hero:string,match:number)=>library.open(hero)!.rows.find((x:any)=>x.match===match);
const skills=(hero:string,levels:Record<string,number[][]>)=>{
  const trace={match_id:9184626878,t0:0,heroes:[{key:hero}],n:600,
    states:[{level:Array.from({length:600},(_,i)=>Math.ceil((i+1)/60))}],
    abilities:[Object.fromEntries(Object.entries(levels).map(([k,levels])=>[k,{levels}]))]};
  return studySkills(trace,0)!.map((s:any)=>[s[1],s[4]]);
};

describe('the point spent and the extra action that becomes available',()=>{
  it('keeps the actual point even when the secondary control sorts before it',()=>{
    expect(skills('puck',{puck_illusory_orb:[[100,1]],puck_ethereal_jaunt:[[100,1]]})).toEqual([
      ['puck_ethereal_jaunt','linked'],['puck_illusory_orb','ability']]);
    expect(skills('bane',{bane_nightmare:[[101,1]],bane_nightmare_end:[[101,1]]})).toEqual([
      ['bane_nightmare','ability'],['bane_nightmare_end','linked']]);
    expect(skills('invoker',{invoker_invoke:[[0,1]],invoker_quas:[[0,1]]})).toEqual([
      ['invoker_invoke','innate'],['invoker_quas','ability']]);
  });
  it('only merges the paired attacks with matching sequences',()=>{
    const one=[[82,1],[190,2]];
    const two=[[82,1],[194,2]];
    expect(skills('jakiro',{jakiro_liquid_fire:one,jakiro_liquid_ice:one}).map(x=>x[1]))
      .toEqual(['ability','linked','ability','linked']);
    expect(skills('jakiro',{jakiro_liquid_fire:one,jakiro_liquid_ice:two}).filter(x=>x[1]==='ability')).toHaveLength(4);
    expect(skills('axe',{axe_berserkers_call:one,axe_battle_hunger:one}).filter(x=>x[1]==='ability')).toHaveLength(4);
  });
});

describe('reading from the lane to the mid game',()=>{
  it('separates individual minutes from the cumulative lane deficit and rejects incomplete evidence',()=>{
    const d=structuredClone(seat('warlock',9184615849).development);
    const minutes=minuteBalance(d)!;
    expect(minutes[6]).toEqual([-145,0,-118,0,0,0,0]);
    expect(minutes[9]).toEqual([-259,-49,-292,0,0,-104,-100]);
    expect(d.ledger.differential[8]).toBe(-1646);
    expect(d.ledger.primary[5].minutes[9]).toEqual([464,49,226,0,0,52,50]);
    expect(d.ledger.primary[1].minutes[9]).toEqual([205,0,0,0,0,0,0]);
    d.ledger.primary[5].minutes[9][0]=null;
    expect(minuteBalance(d)).toBeNull();
    d.ledger.primary[5].minutes[9][0]=463;
    expect(minuteBalance(d)).toBeNull();
    d.ledger.primary[5].minutes[9][0]=464;
    d.ledger.primary[1].minutes=null;
    expect(minuteBalance(d)).toBeNull();
  });
  it('distinguishes a rotation from a permanent lane and separates different sources of a loss',()=>{
    const row=seat('warlock',9184615849);
    const v=pathToDecision(row,651)!;
    expect(v.lane).toEqual({ally:[['warlock',1,1,4,6],['chaos_knight',16,38,4,6]],
      enemy:[['axe',21,70,5,7],['dazzle',2,5,2,6]],gain5:-286,gain10:-2065,
      creeps:-1128,neutral:-165,killsAssists:-86,structures:-250});
    const d=row.development;
    const interrupted=d.losses.find((e:any)=>e.at===317.8);
    expect(d.roster[interrupted.killer][0]).toBe('pudge');
    expect(interrupted.farm).toEqual([313.1,356.1,[[5,5],[9,0]]]);
    expect(interrupted.moves).toEqual(expect.arrayContaining([
      [314.2,8,'pudge_meat_hook',null,expect.any(Number)],
      [315.5,8,'pudge_dismember',1,expect.any(Number)],
      [317,0,'warlock_shadow_word',1,expect.any(Number)],
    ]));
    expect(d.losses.find((x:any)=>Math.floor(x.at)===457).region).toBe('ally_mid');
    expect(v.interval).toBeNull();
    const {exchange}=pathToDecision(row,901)!;
    expect(exchange).toMatchObject({
      at:317.8,killer:'pudge',victim:'chaos_knight',farm:[313.1,356.1,[['axe',5],['dazzle',0]]],
      damage:[['pudge',471,'pudge_meat_hook',150,314],['axe',176,'axe_counter_helix',120,317],['dazzle',89,null,46,316]],
      actions:expect.arrayContaining([[314.2,'pudge','pudge_meat_hook',null],[317,'warlock','warlock_shadow_word','chaos_knight']]),
    });
    expect(pathToDecision(row,901)?.interval).toEqual({start:600,end:900,creeps:74,neutral:69,killsAssists:0});
  });
  it('does not describe an item use before its time or expose later stages and results',()=>{
    const row=seat('warlock',9184626878);
    expect(pathToDecision(row,599)).toBeNull();
    const before=pathToDecision(row,885)!;
    expect(before.items?.at(-1)).toEqual([881.8,'item_solar_crest',null,null]);
    expect(pathToDecision(row,890)?.items?.at(-1)).toEqual([881.8,'item_solar_crest',886.7,'axe']);
    expect(pathToDecision(row,870)?.items?.flat()).not.toContain('item_solar_crest');
    const changed=structuredClone(row);
    changed.won=!changed.won;
    changed.development.after.length=0;
    changed.development.steps=changed.development.steps.filter((s:any)=>s[0]<885);
    changed.development.steps.at(-1)[4]=null;
    expect(pathToDecision(changed,885)).toEqual(before);
    expect(pathToDecision({...row,development:null},885)).toBeNull();
    expect(pathToDecision({...row,seat:5},885)).toBeNull();
  });
  it('preserves genuinely unassigned lanes, mirrored accounts and contact times',()=>{
    const a=seat('anti_mage',9184635052),b=seat('bane',9184635052);
    expect(pathToDecision(a,900)?.lane?.gain10).toBe(-924);
    expect(pathToDecision(b,900)?.lane?.gain10).toBe(924);
    const d=a.development;
    expect(d.ledger.primary.find((v:any)=>v.near?.first>0)).toBeTruthy();
    const example=structuredClone(a);
    example.development.ledger.at=null;
    expect(pathToDecision(example,910)?.lane).toBeNull();
  });
});

describe('compare completed lanes independently of the in-fight search',()=>{
  const hero='beastmaster';
  const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(
    new URL('../../evals/coach/trace-9184670298.json.gz',import.meta.url))).toString()));
  it('places the local lane beside three external cases for a reader, never for the model',()=>{
    const reader:any=readerLanes(trace,hero,'zh'),model:any=laneExamples(trace,{hero});
    expect(reader.status).toBe('ok');
    expect(reader.local.lane).toMatchObject({gain5:871,gain10:2078,creeps:1083,neutral:-198,killsAssists:1111});
    expect(reader.local.exchange.at).toBe(335.7);
    expect(reader.local.deaths).toContainEqual([371.2,'ringmaster','furion']);
    expect(reader.local.deaths.flat()).not.toContain(335.7);
    expect(reader.local.minutes[6]).toEqual([87,0,44,0,0,0,-44]);
    expect(reader.role).toBe(5);
    expect(reader.examples.map((e:any)=>e.match)).toEqual([9184568767,9184594087,9184803967]);
    expect(model.background_only).toBe(true);
    expect(model.examples).toEqual(reader.examples);
    expect(model).not.toHaveProperty('local');
    expect(model.gaps).toContain('no_causal_attribution');
    expect(model.examples.every((e:any)=>e.shared===null)).toBe(true);
    expect(laneExamples(trace,{hero,against:'viper'})).toMatchObject({examples:null,gaps:['no_exact_lane_opponent']});
    expect(laneExamples(trace,{hero,at:123})).toMatchObject({examples:null,gaps:['post_match_only']});
  });
  it('excludes this game, requires an actual opposing laner on both sides and ignores the score',()=>{
    const hero='sand_king',a='queen_of_pain';
    const query={match:9184626878,hero,against:a,opponents:[a],role:2};
    const db=library.open(hero)!;
    const picked=pickLanes(db,query);
    expect(picked.map(({row}:any)=>row.match)).toEqual([9184607280]);
    expect(picked[0].shared).toEqual([a]);
    expect(pickLanes(db,{...query,match:9184607280})[0].row.match).toBe(9184626878);
    expect(pickLanes(db,{...query,opponents:['warlock']})).toEqual([]);
    expect(pickLanes(db,{...query,role:5})).toEqual([]);
    const modified=structuredClone(db);
    for(const row of modified.rows){row.won=!row.won;row.development.after=null;}
    expect(pickLanes(modified,query).map(({row}:any)=>row.match)).toEqual([9184607280]);
  });
  it('returns a gap on an unassignable, malformed or missing lane',()=>{
    for(const patch of [{match_id:null},{gold:null},{gold:[null]},{creep_kills:[]},{heroes:{}},{states:null},
      {heroes:trace.heroes.map((h:any)=>h.key===hero?{...h,key:'meepo'}:h)},
      {states:trace.states.map((s:any)=>({...s,alive:null}))}]){
      const changed={...trace,...patch};
      const key=Array.isArray(patch.heroes)?'meepo':hero;
      expect(readerLanes(changed,key,'zh')).toMatchObject({status:'unavailable'});
      expect(laneExamples(changed,{hero:key})).toMatchObject({examples:null});
    }
  });
});
