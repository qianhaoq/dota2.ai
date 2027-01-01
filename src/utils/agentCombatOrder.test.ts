import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { reviewToolkit, verifyReview, verifyText } from '../../lib/agent/deepReview.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { playChecks } from '../../lib/agent/review/playChecks.js';
import { orderReminder } from '../../lib/agent/review/combatOrder.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)
)).toString()));
const hero = 'beastmaster', lang = 'zh';
const kit = (t=trace, h=hero) => reviewToolkit({trace:t, hero:h, lang, webSearch:null})!;
const tools = kit();
const fight = (n:number,t=trace,h=hero) => (kit(t,h).runTool('fight_report',{hero:h,fight:n}) as any).fight;
const siege = (t=trace,h=hero) => (kit(t,h).runTool('siege_report',{hero:h,push:7}) as any).push;
const timeline = (t=trace, from=1495,to=1545) =>
  kit(t).runTool('fight_timeline',{hero,from,to}) as any;
const seat = (k:string) => trace.heroes.findIndex((v:any)=>v.key===k);
const pa='phantom_assassin', sky='skywrath_mage';

describe('who arrived, who got the kill, and which towers were already down', () => {
  it('recomputes both sets of distances and the recorded kill sequence from each opened ref',()=>{
    const tower=siege(), next=fight(9), later=fight(11);
    expect(tower.positions_from_me_at_fall).toMatchObject({
      clock:'25:05',distance:{sven:14579,skywrath_mage:507,phantom_assassin:12177,mirana:null},
    });
    expect(next.player_samples.positions_from_me_at_engagement).toMatchObject({
      clock:'25:10',distance:{sven:13935,skywrath_mage:979,phantom_assassin:11973},
    });
    expect(next.player_samples.positions_from_me_at_first_death).toMatchObject({
      clock:'25:25',distance:{sven:10711,skywrath_mage:3788,phantom_assassin:1124},
    });
    expect(next.deaths_in_order).toEqual([
      {t:1525.5,clock:'25:25',hero:'undying',killer:'axe',row:52644},
      {t:1527.2,clock:'25:27',hero:'axe',killer:'dark_willow',row:52832},
      {t:1530.6,clock:'25:30',hero,killer:pa,row:53066},
    ]);
    expect(next.logged_lane_towers_lost_before_engagement).toEqual({
      my_team:['tower1_mid','tower1_bot'],enemy:['tower1_top','tower1_mid','tower1_bot','tower2_top'],
    });
    const other=fight(9,trace,'axe').logged_lane_towers_lost_before_engagement;
    expect(other.my_team).toEqual(next.logged_lane_towers_lost_before_engagement.enemy);
    expect(other.enemy).toEqual(next.logged_lane_towers_lost_before_engagement.my_team);
    for(const team of [null,undefined,0]){
      const copy=structuredClone(trace);
      copy.heroes[seat('axe')].team=team;
      const unknown=fight(9,copy,'axe');
      expect(unknown.logged_lane_towers_lost_before_engagement).toBeNull();
      expect(unknown.first_structure_losses).toBeNull();
    }
    expect(later.deaths_in_order.slice(2,4)).toEqual([
      {t:1833,clock:'30:33',hero:'axe',killer:'sven',row:66118},
      {t:1833.7,clock:'30:33',hero:sky,killer:pa,row:66167},
    ]);
    expect(later.player_samples.logged_bkb_uses_from_engagement).toEqual([{clock:'30:34',t:1834.7,actor:pa,row:66230}]);
    for(const record of [tower,next,later]){
      const opened=resolveRef(trace,record.ref,{hero,lang})!.record as any;
      for(const key of ['positions_from_me_at_fall','logged_lane_towers_lost_before_engagement','deaths_in_order','player_samples']){
        if(key in record)expect(opened[key]).toEqual(record[key]);
      }
    }
  });
  it('keeps absent sources unknown and does not turn a summon or an illusion into its owner',()=>{
    const copy=structuredClone(trace);
    copy.buildings=undefined;
    copy.item_uses=undefined;
    copy.deaths.find((d:number[])=>d[0]===1527.2)[2]=-1;
    const sparse=fight(9,copy);
    expect(sparse.logged_lane_towers_lost_before_engagement).toBeNull();
    expect(sparse.player_samples.logged_bkb_uses_from_engagement).toBeNull();
    expect(sparse.deaths_in_order[1].killer).toBeNull();
    for(const unit of ['illusion:npc_dota_hero_axe','npc_dota_beastmaster_boar']){
      const t=structuredClone(trace);
      t.deaths.find((d:number[])=>d[0]===1527.2)[2]=t.names.push(unit)-1;
      expect(fight(9,t).deaths_in_order[1].killer).toBe(unit.startsWith('illusion:')?'illusion:axe':'beastmaster_boar');
    }
  });
  it.each(['x','y','alive'])('does not infer a distance, activity or death when a distant hero lacks %s that second',field=>{
    const copy=structuredClone(trace);
    for (const t of [1500,1510]) copy.states[seat('sven')][field][t-copy.t0]=null;
    const absent=(rows:any[])=>rows.find(h=>h.hero==='sven');
    expect(absent(siege(copy).pushing_side_not_hitting)).toEqual({hero:'sven',known:false});
    expect(absent(fight(9,copy).my_team.not_in_it)).toEqual({hero:'sven',known:false});
  });
  it('does not borrow previous positions, corpse positions or another body of a multi-unit hero',()=>{
    const copy=structuredClone(trace);
    copy.states[seat(sky)].x[1505-copy.t0]=null;
    copy.states[seat(hero)].alive[1510-copy.t0]=0;
    copy.states[seat(pa)].y[1525-copy.t0]=null;
    expect(siege(copy).positions_from_me_at_fall.distance[sky]).toBeNull();
    const facts=fight(9,copy).player_samples;
    expect(facts.positions_from_me_at_engagement).toBeNull();
    expect(facts.positions_from_me_at_first_death.distance[pa]).toBeNull();
    // Reports memoize immutable traces. Use a new trace for a missing origin.
    const noOrigin=structuredClone(copy);
    noOrigin.states[seat(hero)].x[1505-noOrigin.t0]=null;
    expect(siege(noOrigin).positions_from_me_at_fall).toBeNull();
    const dup=structuredClone(trace);
    dup.heroes[seat(hero)].key='arc_warden';
    expect(siege(dup,'arc_warden').positions_from_me_at_fall).toBeNull();
    expect(fight(9,dup,'arc_warden').player_samples.positions_from_me_at_first_death).toBeNull();
  });
  it('keeps the order before an explicitly scoped contact, across unsorted logs and absent timestamps',()=>{
    const {buildings}=trace;
    const earlier = (a:any[])=>fight(9,{...trace,buildings:a}).logged_lane_towers_lost_before_engagement;
    expect(earlier([buildings[0],buildings[0],[null,buildings[1][1],3,0],[1510,buildings[6][1],2,0]]))
      .toEqual({my_team:[],enemy:['tower1_top']});
    expect(earlier([])).toBeNull();
    expect(earlier([buildings[6]])).toBeNull();
    expect(earlier([buildings[4],buildings[1],buildings[2]]).enemy).toEqual(['tower1_mid','tower1_bot']);
  });
});

describe('separate actions in one tenth of the replay',()=>{
  it('matches the original PA BKB before the Necrophos death in both reports and admits missing order',()=>{
    for (const record of [fight(12),timeline(trace,2010,2020)]) {
      const log=orderReminder(record);
      expect(log?.events.filter((e:any)=>e.t===2017.5)).toMatchObject([
        {row:73570,used_bkb:pa},{row:73612,victim:'necrolyte',killer:hero},
      ]);
      expect(log).not.toHaveProperty('order_unknown_at');
    }
    const old=structuredClone(trace);
    old.item_uses.find((r:number[])=>r[0]===2017.5)[3]=null;
    const record=fight(12,old);
    expect(record.player_samples.logged_bkb_uses_from_engagement[0]).not.toHaveProperty('row');
    expect(orderReminder(record)).toMatchObject({order_unknown_at:[2017.5]});
  });
});

describe('teleport commands and targeted items in the fight timeline',()=>{
  const channel = {t:1512.4,hero:pa,item:'item_tpscroll',outcome:'completed',completed_at:1517};
  function item(events:any, at=1512.4){return events.events.find((e:any)=>e.kind==='item' && e.t===at)}
  const outcome=(rows:any[],to=1545,source=trace)=>
    item(timeline({...source,tp_events:rows},1495,to)).tp_result_in_window;
  it('exposes a TP order even on an old log and binds a positive item target only to the named unit',()=>{
    const log=timeline();
    expect(item(log)).toMatchObject({item:'tpscroll',hero:pa,tp_result_in_window:null});
    expect(item(log,1528.4)).not.toHaveProperty('target');
    const copy=structuredClone(trace);
    const force=copy.item_uses.find((u:number[])=>u[0]===1528.4);
    force[4]=copy.names.indexOf(copy.heroes[seat(hero)].npc);
    expect(item(timeline(copy),1528.4)).toMatchObject({hero:'dark_willow',item:'force_staff',target:hero});
    force[4]=copy.names.push('illusion:npc_dota_hero_beastmaster')-1;
    expect(item(timeline(copy),1528.4).target).toBe('illusion:beastmaster');
    force[4]=null;
    expect(item(timeline(copy),1528.4)).not.toHaveProperty('target');
  });
  it('requires the exact channel, a unique hero, an in-window end, and an independent position sample',()=>{
    expect(outcome([channel])).toMatchObject({outcome:'completed',clock:'25:17',t:1517,
      distance_from_me:{clock:'25:17',distance:2012}});
    expect(outcome([channel],1516)).toBeNull();
    expect(outcome([channel],1517)).toMatchObject({outcome:'completed'});
    for(const change of [{outcome:null},{outcome:'failed'},{t:1512.5},{item:'teleport'},{hero:'mirana'},
      {completed_at:null},{completed_at:1511},{completed_at:1550}]){
      expect(outcome([{...channel,...change}])).toBeNull();
    }
    expect(outcome([channel,channel])).toBeNull();
    expect(outcome([{...channel,outcome:'interrupted',interrupted_at:1514.3}]))
      .toEqual({outcome:'interrupted',t:1514.3,clock:'25:14'});
    const blank=structuredClone(trace);
    blank.states[seat(pa)].x[1517-blank.t0]=null;
    expect(outcome([channel],1545,blank).distance_from_me.distance).toBeNull();
    blank.states[seat(hero)].alive[1517-blank.t0]=0;
    expect(outcome([channel],1545,blank).distance_from_me).toBeNull();
    blank.heroes[seat(pa)].key='meepo';
    expect(outcome([{...channel,hero:'meepo'}],1545,blank)).toBeNull();
  });
});

const check = (text:string, sources:any[], refs:string[]=sources.map(r=>r.ref), opts={}) => {
  const r=verifyReview({story:[{title:'正面交手',detail:text,evidence:[{refs,fact:'交手记录'}]}]},
    [tools.context,...sources],[],opts);
  return r.problems.filter((entry:any)=>entry.kind==='play');
};
const turn=timeline(), river=timeline(trace,1805,1860);
const kill='斧王闪进来吼，你回吼他、25:27亲手把他打倒。';
const rush='幻影刺客30:34开黑皇杖后把天怒、斯温、不朽尸王、你、邪影芳灵依次收掉。';
describe('actor, second, victim and BKB belong to one log entry',()=>{
  it('binds the last hit to the named victim or a unique death in the second',()=>{
    const push=fight(9);
    for (const statement of [kill,'25:27你击杀了斧王。','25:27 你把斧王打死了。','幻刺25:27收掉斧王。',
      'You killed Axe at 25:27.', 'A las 25:27 mataste a Axe.', 'В 25:27 ты убил Axe.']) {
      for(const rows of [[turn],[push],[turn,push]]) {
        expect(check(statement,rows),statement).toMatchObject([
          {where:'story',text:expect.stringContaining('axe was killed by dark_willow')},
        ]);
      }
    }
    expect(check('30:33 你击杀天怒。',[river])[0]?.text).toContain('skywrath_mage was killed by phantom_assassin');
  });
  it('does not assign the victim from a tied second, another lookup or another life',()=>{
    for(const statement of ['25:27 小仙女击杀斧王。','25:27 你们击杀了斧王。','25:27 你帮忙杀了斧王。',
      '25:27 你打出了最高伤害。','25:27 你没有击杀斧王。','如果 25:27 你能击杀斧王。','你击杀过斧王。',
      '25:27 的团，你后来击杀斧王。','25:30 幻刺击杀了你。','25:30 你击杀斧王。',
      'Did you kill Axe at 25:27?', 'No mataste a Axe a las 25:27.', 'В 25:27 ты не убил Axe.']) {
      expect(check(statement,[turn]),statement).toEqual([]);
    }
    expect(check('30:33 你亲手把他打倒。',[river])).toEqual([]);
    expect(check(kill,[river,turn],[river.ref])).toEqual([]);
    expect(check(kill,[turn],[turn.ref],{maxToolChars:86})).toEqual([]);
    expect(check(kill,[{ref:turn.ref,events:null}])).toEqual([]);
    const event=turn.events.find((e:any)=>e.t===1527.2);
    for(const extra of [{killer:null},{killer:'beastmaster_boar'},{killer:'illusion:axe'},{t:null},{kind:'clone'}]) {
      expect(check(kill,[{ref:turn.ref,events:[{...event,...extra}]}])).toEqual([]);
    }
    expect(check(kill,[turn,{ref:'fights:beastmaster:9',deaths_in_order:[{...event,killer:'sven'}]}])).toEqual([]);
  });
  it('separates the first kill from the four kills after activating BKB',()=>{
    for(const sample of [river,fight(11)]){
      for(const statement of [rush,'30:34 幻刺开BKB后击杀天怒。','30:34 Phantom Assassin used BKB then killed Skywrath Mage.',
        '30:34 Phantom Assassin usó BKB y mató a Skywrath Mage.', '30:34 Phantom Assassin прожал БКБ и затем убил Skywrath Mage.']){
        expect(check(statement,[sample]),statement).toMatchObject([
          {text:expect.stringContaining('30:33 phantom_assassin killed skywrath_mage before the 30:34 BKB use')},
        ]);
      }
      for(const statement of ['30:34 幻刺开BKB后击杀斯温。','30:34 幻刺开BKB后把斯温、不朽尸王、你、邪影芳灵依次收掉。',
        '30:34 幻刺开BKB前击杀天怒。','天怒被击杀后，幻刺在30:34开BKB。','30:34 斯温开BKB后击杀斧王。',
        '30:34 幻刺开BKB后击杀斧王。','30:34 幻刺没开BKB就击杀天怒。']) {
        expect(check(statement,[sample]),statement).toEqual([]);
      }
    }
    const event=river.events.find((e:any)=>e.t===1833.7&&e.kind==='death');
    const use=river.events.find((e:any)=>e.item==='black_king_bar'&&e.hero===pa);
    for(const extra of [[],[event],[use],[event,{...use,hero:'sven'}],[event,use,{...use,t:1834.8}],
      [use,{...event,t:1834.7,clock:'30:34'}],[use,event,{...event,t:1845,clock:'30:45'}]]) {
      expect(check(rush,[{ref:river.ref,events:extra}])).toEqual([]);
    }
  });
  it('distinguishes the old site of a tower from actually tanking it',()=>{
    const push=fight(9), falseFire='25:25 你顶着对面一塔打。';
    for(const sentence of [falseFire,'25:25 You tanked their T1 tower.']){
      expect(check(sentence,[push])).toMatchObject([{text:expect.stringContaining('all enemy T1 towers fell before 25:10')}]);
    }
    for(const sentence of ['25:25 在对面一塔前打。','25:25 别顶着对面一塔打。','25:25 你顶着对面二塔打。','25:25 你顶着己方一塔打。','23:00 你顶着对面一塔打。',
      '25:25 你并未顶着对面一塔打。','25:25 你不需要顶着对面一塔打。','25:25 看起来像顶着对面一塔打。','25:25 假设顶着对面一塔打。']){
      expect(check(sentence,[push]),sentence).toEqual([]);
    }
    expect(check(falseFire,[{...push,logged_lane_towers_lost_before_engagement:null}])).toEqual([]);
    expect(check(falseFire,[{...push,logged_lane_towers_lost_before_engagement:{enemy:['tower1_top','tower1_top','tower1_mid']}}])).toEqual([]);
    expect(check(falseFire,[{...push,ref:'fights:axe:9'}])).toEqual([]);
  });
  it('keeps questions and hypotheticals intact and never uses a different life to disprove a later kill',()=>{
    const issues=(text:string,logs:any[])=>verifyText(text,[tools.context,...logs],[],{lang:'zh'})
      .problems.filter((e:any)=>e.kind==='play');
    for(const q of ['25:27 你击杀了斧王，对吗？','假设，25:27 你击杀了斧王，接下来怎么办？',
      '假设，25:27 你击杀了斧王，接下来撤走。','You killed Axe at 25:27, right?']){
      expect(issues(q,[turn]),q).toEqual([]);
    }
    const slice=timeline(trace,1820,1835);
    expect(issues('30:34 幻刺开BKB后击杀兽王。',[turn,slice])).toEqual([]);
    expect(issues('30:34 幻刺开BKB后击杀兽王。',[turn,river])).toEqual([]);
    expect(issues('30:34 幻刺开BKB后击杀天怒。',[slice])).toEqual([]);
    const synthetic={...river,events:[
      {t:1730,clock:'28:50',kind:'death',hero,killer:pa},...slice.events,
      {t:1837,clock:'30:37',kind:'death',hero:'sven',killer:pa},
    ]};
    expect(issues('30:34 幻刺开BKB后击杀兽王。',[synthetic])).toEqual([]);
    expect(issues('30:34 幻刺开BKB后击杀天怒。',[river])).toMatchObject([{text:expect.stringContaining('skywrath_mage')}]);
    const older=timeline(trace,1645,1665);
    expect(issues('30:34 幻刺开BKB后击杀天怒。',[older,river])).toEqual(issues('30:34 幻刺开BKB后击杀天怒。',[river]));
    expect(issues('30:34 幻刺开BKB后击杀天怒。',[{...river,events:[
      ...river.events, {t:1846,clock:'30:46',kind:'death',hero:sky,killer:pa},
    ]}])).toEqual([]);
  });
  it('sends only scoped, already-seen order back on a repair and retains the opening',()=>{
    const f=fight(9);
    const checks=playChecks(hero,tools.context.hero_names);
    for(const row of [turn,f,river])checks.observe(row);
    const reminder=checks.revisit({story:[{evidence:[{refs:[f.ref,turn.ref]}]}]});
    expect(reminder.map((n:any)=>n.ref).sort()).toEqual([f.ref,turn.ref]);
    expect(reminder.find((n:any)=>n.ref===f.ref)).toMatchObject({opener:f.opener,my_first_logged_hit_or_control:f.my_first_logged_hit_or_control});
    const log=reminder.find((n:any)=>n.ref===turn.ref) as any;
    expect(log.events).toContainEqual({t:1527.2,clock:'25:27',killer:'dark_willow',victim:'axe',row:52832});
    expect(reminder.every((n:any)=>JSON.stringify(n).length<=1000)).toBe(true);
    expect(checks.revisit({story:[{evidence:[{refs:['timeline:100-160']}]}]})).toEqual([]);
  });
});
