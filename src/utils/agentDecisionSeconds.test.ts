import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { reviewToolkit, verifyReview } from '../../lib/agent/deepReview.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { decisionSample, positionsAt } from '../../packages/review-engine/src/trace/tools/decisionSample.js';
import { tempoReport } from '../../packages/review-engine/src/trace/tools/timeline.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)
)).toString()));
const hero = 'beastmaster', roar = 'beastmaster_primal_roar';
const seat = trace.heroes.findIndex((h:any) => h.key === hero);
const kit = (t=trace, who=hero) => reviewToolkit({trace:t, hero:who, lang:'zh'})!;
const read = (tool:string, args:Record<string,unknown>={}, k=kit()) =>
  k.runTool(tool,{hero,...args}) as any;
const deaths = read('death_context',{index:4});
const d = deaths.deaths[0];
const check = (raw:any, rows:any[], k=kit()) => verifyReview(raw,[k.context,...rows],[],{lang:'zh'});
const errors = (r:any) => r.problems.filter((p:any)=>p.kind==='play');
const story = (detail:string, ref:string|string[], fact='这波交手', clock='8:27') => ({
  story:[{clock,title:'回看这一波', detail, evidence:[{refs:Array.isArray(ref)?ref:[ref],fact}]}],
});
const suggestion = (what:string, when='8:15', refs:unknown=[d.ref]) => ({
  findings:[{title:'留人',claim:'你先倒了。',evidence:[{refs,fact:'双方交手。'}],
    actions:[{when,do:what,why:'给队友留时间。'}]}],
});

describe('the information available at a decision',()=>{
  it('separates the start of the window, contact and last live seconds',()=>{
    expect(d.opening_sample).toEqual({clock:'8:15',hp:784,mana:325,ultimates:[{ability:roar,cooldown_left:69.3}]});
    expect(d.movement_context).toMatchObject({contact_sample_clock:'8:16',last_alive_sample_clock:'8:27',
      nearest_ally_dist:{at_contact:1220,at_death:365}});
    expect(d.damage_by_second[0]).toMatchObject({value:233,from:'venomancer_plague_ward'});
    expect(d.damage_by_second[0].buckets).toHaveLength(12);
    expect(d.damage_by_second[0].buckets.reduce((n:number,b:any)=>n+b.amount,0)).toBe(233);
    const summary=read('death_context').deaths.find((r:any)=>r.ref===d.ref);
    expect(summary).toMatchObject({opening_sample:{clock:'8:15'},movement_sample_clock:'8:16',
      movement:{nearest_ally_dist:1220},damage_top:expect.arrayContaining([expect.objectContaining({value:233})])});
    expect(summary).not.toHaveProperty('damage_by_second');
  });
  it('shows which ultimates were logged before the first death and whose decision this is',()=>{
    const {fight}=read('fight_report',{fight:11});
    expect(fight.player_samples.at_engagement).toMatchObject({clock:'30:11',hp:2685,ultimates:[{ability:roar,cooldown_left:0}]});
    expect(fight.player_samples.at_first_death).toMatchObject({clock:'30:26',hp:2453,ultimates:[{ability:roar,cooldown_left:74.7}]});
    expect(fight.player_samples.logged_ultimates_from_engagement).toEqual(expect.arrayContaining([
      expect.objectContaining({t:1819.7,actor:'sven',ability:'sven_gods_strength'}),
      expect.objectContaining({t:1825.6,actor:hero,ability:roar,target:'necrolyte'}),
    ]));
    const copy=structuredClone(trace);
    copy.states[seat].alive[1811-copy.t0]=null;
    expect(read('fight_report',{fight:11},kit(copy)).fight.player_samples.at_engagement).toBeNull();
  });
  it('uses a single second for caster, target, alternative targets and teammates',()=>{
    const audit=(t:any)=>read('ability_audit',{ability:roar},kit(t)).casts[6];
    const cast=audit(trace);
    expect(cast).toMatchObject({t:1825.6,positions_from_caster:{clock:'30:25',
      distance:{sven:713,undying:1095,skywrath_mage:1146,dark_willow:1163,necrolyte:661,phantom_assassin:3014,venomancer:1236}},
      enemies_within_1300:['necrolyte','venomancer']});
    const copy=structuredClone(trace);
    copy.states[2].x[1825-copy.t0]=null;
    const partial=audit(copy);
    expect(partial.positions_from_caster.distance.necrolyte).toBeNull();
    expect(partial.target_hp).toBeNull();
    expect(partial.enemies_within_1300).toBeNull();
    copy.states[seat].alive[1825-copy.t0]=0;
    expect(audit(copy).positions_from_caster).toBeNull();
    for(const key of ['arc_warden','meepo','sven']){
      const heroes=trace.heroes.map((h:any,i:number)=>i===seat?{...h,key}:h);
      expect(positionsAt({...trace,heroes},seat,1825)).toBeNull();
    }
    const heroes=trace.heroes.map((h:any,i:number)=>i===2?{...h,key:'meepo',npc:'npc_dota_hero_meepo'}:h);
    expect(positionsAt({...trace,heroes},seat,1825)?.distance).toMatchObject({meepo:null,sven:713});
  });
  it('distinguishes an incomplete enemy roster from the known presence of one enemy',()=>{
    const copy=structuredClone(trace);
    copy.states[0].x[1513-copy.t0]=null;
    const report=read('ability_audit',{ability:'beastmaster_wild_axes'},kit(copy));
    // The summary samples only 40 casts. Open this cast by its stable replay ref.
    const ref = 'cast:beastmaster:wild_axes:64';
    expect(resolveRef(trace,ref,{hero,lang:'zh'})?.record).toMatchObject({t:1513.2,enemies_within_1300:['venomancer']});
    expect(resolveRef(copy,ref,{hero,lang:'zh'})?.record).toMatchObject({t:1513.2,enemies_within_1300:null});
    expect(report.casts_not_known.enemy_heroes_near).toBe(0);
  });
  it('does not borrow a seat from the next second or turn an unknown teammate into a casualty',()=>{
    const copy=structuredClone(trace);
    copy.states[5].alive[1825-copy.t0]=null;
    for(const state of [copy.states[5],null]){
      const states=copy.states.slice();
      states[5]=state;
      const scene=read('game_state',{at:1825},kit({...copy,states}));
      expect(scene.positions_from_hero.distance.sven).toBeNull();
      expect(scene.my_team).toMatchObject({alive:null,ultimates_ready:null,trading_damage_with_enemy_heroes:null});
      expect(scene.my_team.heroes[0]).toMatchObject({hero:'sven',known:false});
    }
  });
  it('does not assume a ready skill from missing or malformed cooldown intervals',()=>{
    const copy=structuredClone(trace);
    const sample=()=>decisionSample(copy,seat,495.3,[roar]);
    for(const cd of [undefined, [[474.4,500.5]], [[474.4,null,89.9]], [[474.4,420.5,89.9]], [[474.4,570,5]]]){
      copy.abilities[seat][roar].cd=cd;
      expect(sample()?.ultimates?.[0].cooldown_left).toBeNull();
    }
    copy.abilities[seat][roar].cd=[[474.4,null,89.9]];
    const record=read('death_context',{index:4},kit(copy)).deaths[0];
    expect(record.ready_not_cast).not.toContain(roar);
    expect(record.at_window_start.abilities.find((a:any)=>a.ability===roar).cooldown_left).toBeNull();
    copy.abilities[seat][roar].cd=[];
    expect(sample()?.ultimates?.[0].cooldown_left).toBe(0);
    delete copy.abilities[seat][roar].levels;
    expect(sample()?.ultimates?.[0].cooldown_left).toBeNull();
    copy.states[seat].hp[495-copy.t0]=null;
    expect(sample()?.hp).toBeNull();
    copy.states[seat].y[495-copy.t0]=null;
    expect(sample()).toBeNull();
  });
});

describe('check only explicit contradictions in evidence that was returned',()=>{
  it('questions an order to cast now, but not a conditional, hold, other player or charge',()=>{
    for(const what of ['开原始咆哮','对幻影刺客放原始咆哮','先放原始咆哮，不要再追']){
      expect(errors(check(suggestion(what),[deaths]))).toContainEqual(
        expect.objectContaining({where:'finding_action',text:expect.stringContaining('69.3s')}));
    }
    for(const what of ['不放原始咆哮','先不交原始咆哮','原始咆哮还有充能才交','等原始咆哮转好','让斯温放原始咆哮','如果刷新了就用原始咆哮']){
      expect(errors(check(suggestion(what),[deaths]))).toEqual([]);
    }
    for(const refs of [undefined,null,[],{},'untrusted']){
      const raw=suggestion('开原始咆哮');
      raw.findings[0].evidence[0].refs=refs;
      expect(check(raw,[deaths]).problems.length).toBeGreaterThan(0);
    }
    expect(errors(check(suggestion('开原始咆哮','8:15',['death:beastmaster:3']),[deaths]))).toEqual([]);
    const copied=structuredClone(trace);
    copied.abilities[seat][roar].cd=[[474.4,495.2,89.9]];
    const row=read('death_context',{index:4},kit(copied));
    expect(row.deaths[0].ready_not_cast).toContain(roar);
    expect(errors(check(suggestion('开原始咆哮','8:15.3'),[row]))).toEqual([]);
  });
  it('keeps timers and distances on their observed clocks, including equal readings',()=>{
    const assess=(s:string,r=deaths)=>errors(check(story(s,d.ref),[r]));
    expect(assess('8:15 原始咆哮还剩5秒。')[0]?.text).toContain('69.3s');
    expect(assess('8:15 原始咆哮还剩69秒。')).toEqual([]);
    expect(assess('8:27 最近队友在1220。')[0]?.text).toContain('8:16');
    expect(assess('8:16 最近队友在1220。')).toEqual([]);
    expect(assess('8:27 最近队友在365。')).toEqual([]);
    const copy=structuredClone(trace), i=507-copy.t0;
    for(const j of [5,7,8,9]){
      copy.states[j].x[i]=copy.states[seat].x[i]+(j===9?1220:1800);
      copy.states[j].y[i]=copy.states[seat].y[i];
    }
    const row=read('death_context',{index:4},kit(copy));
    expect(row.deaths[0].movement_context.nearest_ally_dist).toMatchObject({at_contact:1220,at_death:1220});
    expect(assess('8:27 最近队友在1220。',row)).toEqual([]);
  });
  it('never passes off totals as a single hit, or a previous life as this one',()=>{
    expect(errors(check(story('蛇棒单次伤害233。',d.ref),[deaths]))[0]?.text).toContain('window total');
    expect(errors(check(story('233点是累计伤害，单次伤害未知。',d.ref),[deaths]))).toEqual([]);
    const k=kit(trace,'undying');
    const report=read('death_context',{hero:'undying',index:14,window:30},k);
    const row=report.deaths[0];
    expect(row).toMatchObject({ref:'death:undying:14:w30',opening_sample:null,window_includes_prior_deaths:['39:45']});
    expect(row.damage_by_second[0]).toMatchObject({by:'necrolyte_reapers_scythe',value:1269,buckets:[{clock:'39:45',amount:1269}]});
    const assess=(when:string)=>errors(check(story(when+' 你吃了死神镰刀1269点伤害。',row.ref,'尸王阵亡','40:04'),[report],k));
    expect(assess('40:04')[0]?.text).toContain('39:45');
    expect(assess('40:04.9')[0]?.text).toContain('39:45');
    expect(errors(check(story('40:04 你并未吃到死神镰刀1269点伤害。',row.ref),[report],k))).toEqual([]);
    expect(assess('39:45')).toEqual([]);
  });
  it('separates tower deaths from pressure and from losses of barracks or the Ancient',()=>{
    const tempo=read('economy_and_tempo');
    const phase=tempo.tempo.phases[4];
    expect(phase).toMatchObject({from:2400,to:2551,buildings_opponents_took:12,opponents_took:{towers:5,barracks:6,ancients:1}});
    const claim='40:00 后我们被拆了 12 座塔。';
    expect(errors(check({verdict:claim},[tempo]))[0]?.text).toContain('5 towers');
    const disputed=errors(check(story(claim,phase.ref,claim,'40:00'),[tempo]));
    expect(disputed.map((e:any)=>e.where)).toEqual(expect.arrayContaining(['story','story_evidence']));
    expect(errors(check(story('40:00 后我们被拆了5座塔。',phase.ref),[tempo]))).toEqual([]);
    expect(errors(check(story('40:00 后对面丢了12座塔。',phase.ref),[tempo]))).toEqual([]);
    const split=structuredClone(tempo);
    Object.assign(split.tempo.phases[4],{
      team_took:{towers:3,barracks:0,ancients:0},buildings_team_took:3,
      opponents_took:{towers:1,barracks:1,ancients:1},buildings_opponents_took:3,
    });
    for(const claim of ['40:00 后对面丢了3座塔。','After 40:00, the enemy lost 3 towers.']){
      expect(errors(check(story(claim,phase.ref,claim),[split]))).toEqual([]);
    }
    expect(errors(check(story('40:00 后我们丢了3座塔。',phase.ref),[split]))[0]?.text).toContain('1 towers');
    expect(errors(check(story('30:00 后我们被拆了15座塔。',phase.ref),[tempo]))).toEqual([]);
    expect(errors(check(story('30:00 后我们被拆了15座塔。',['phase:beastmaster:4',phase.ref]),[tempo]))[0]?.text).toContain('8 towers');
    const decisions=read('decision_points'), r=decisions.points[10];
    expect(r.buildings_winners_took).toContainEqual(expect.objectContaining({clock:'31:35',building:'badguys_tower2_mid'}));
    expect(errors(check(story('31:35 天辉中路二塔被拆、32:18 对面打掉肉山。',r.ref),[decisions]))).toHaveLength(1);
    expect(errors(check(story('31:35 夜魇中路二塔被拆。',r.ref),[decisions]))).toEqual([]);
  });
  it('does not attribute a teammate’s same-value hit to the reviewed hero',()=>{
    const ally=read('death_context',{hero:'sven',index:8});
    const mine=read('death_context',{index:9});
    const refs=[ally.deaths[0].ref,mine.deaths[0].ref];
    const fact='39:04 斯温吃了反击螺旋160点伤害。';
    for(const [report,clock] of [[ally,'39:04'],[mine,'36:03']]){
      expect(report.deaths[0].damage_by_second).toContainEqual(expect.objectContaining({
        by:'axe_counter_helix',value:160,buckets:[{clock,amount:160}],
      }));
    }
    expect(errors(check(story(fact,refs,fact,'39:04'),[ally,mine]))).toEqual([]);
  });
  it('returns a gap for a broken source and keeps missing structures unknown',()=>{
    for(const key of ['buildings','damage']){
      const blank={...trace,[key]:undefined};
      for(const r of [tempoReport(blank,{hero}),read('economy_and_tempo',{},kit(blank))]){
        expect(r).toMatchObject({error:'missing_tempo_log',gaps:[{topic:key}]});
      }
    }
    const t=tempoReport({...trace,buildings:[]},{hero}) as any;
    expect(t.buildings_total).toBeNull();
    expect(t.phases[4]).toMatchObject({buildings:null,opponents_took:null,buildings_opponents_took:null});
    expect(t.gaps).toContainEqual(expect.objectContaining({topic:'buildings'}));
  });
  it('retains independent farm and window lookups when damage is unavailable',()=>{
    const k=kit({...trace,damage:undefined});
    for(const section of ['farm','windows']){
      expect(read('economy_and_tempo',{sections:[section]},k)[section]).toBeDefined();
    }
    const ref='farm:beastmaster:b1';
    expect(read('economy_and_tempo',{ref},k)).toMatchObject({ref});
    expect(read('economy_and_tempo',{ref:'phase:beastmaster:1'},k)).toMatchObject({error:'missing_tempo_log'});
  });
});
