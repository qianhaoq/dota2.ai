import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { reviewToolkit, runDeepReview, verifyReview } from '../../lib/agent/deepReview.js';
import { deathRow } from '../../lib/agent/deathOverview.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { buildFactEnvelope } from '../../lib/agent/review/factEnvelope.js';
import { combatantName, recentHeroHits } from '../../packages/review-engine/src/trace/tools/shared.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)
)).toString()));
const hero = 'beastmaster';
const seat = trace.heroes.findIndex((h: any) => h.key === hero);
const kit = (t = trace) => reviewToolkit({ trace: t, hero, lang: 'zh', webSearch: null })!;
const read = (t: any, tool: string, args: object = {}): any => kit(t).runTool(tool, { hero, ...args });
const timeline = { from: 764, to: 801 };
const context = { player_hero: hero, hero_names: { beastmaster: '兽王', axe: '斧王', sven: '斯温' } };

describe('what the coach can actually see', () => {
  it('anchors a lane death in the last complete live sample, never in a later position', () => {
    const early = (t: any) => read(t, 'lane_report').my_deaths_before_10_00;
    const row = early(trace)[0];
    expect(row.last_alive_sample).toEqual({clock:'0:47',region:'dire_bot_lane'});
    const copy = structuredClone(trace);
    const i = 47 - copy.t0;
    copy.states[seat].alive[i] = 0;
    expect(early(copy)[0].last_alive_sample).toBeNull();
    copy.states[seat].alive[i] = 1;
    copy.states[seat].y[i] = null;
    expect(early(copy)[0].last_alive_sample).toBeNull();
    expect(early({ ...trace, deaths: undefined })).toBeNull();
  });
  it('distinguishes a modifier log from observed disable time and preserves unknowns', () => {
    const controls = {
      controls_on_me:[{from:'sven',modifier:'modifier_stunned',dt:-3,duration:2}],
      control_intervals:[{kind:'stunned',from_dt:-3,to_dt:-1.5,seconds:1.5}],
    };
    expect(deathRow(controls).observed_controls).toEqual(['stunned']);
    expect(deathRow({...controls,control_intervals:null}).observed_controls).toBeNull();
    expect(deathRow({})).not.toHaveProperty('observed_controls');
  });
  it('keeps the opener, player contact and structure trade distinct, including missing telemetry', () => {
    const report = read(trace, 'fight_report');
    const open = (t: any, fight: number) => read(t,'fight_report',{fight}).fight;
    const contact = open(trace,6);
    const last = open(trace,15);
    expect(report.fights[5].opener).toMatchObject({hero:'sven',target:'axe',at:'12:33'});
    expect(contact.opener).toMatchObject(report.fights[5].opener);
    expect(contact.my_first_logged_hit_or_control).toEqual({
      side:'my_team', hero, at:'13:14', target:null, kind:'damage', by:'beastmaster_wild_axes',
    });
    expect(last.first_structure_losses).toEqual([
      {structure:'tower3_mid',lost_by:'my_team',denied:false,phase:'within_two_minutes_after'},
    ]);
    expect(last.deaths_in_order.map((d: any) => d.hero)).toEqual(['sven',hero,'axe']);
    expect(open({...trace,buildings:undefined},15).first_structure_losses).toBeNull();
    expect(open({...trace,modifiers:undefined},6).my_first_logged_hit_or_control).toBeNull();
  });
  it('a missing follow-up is not a duration or a damage observation', () => {
    const ref='fights:beastmaster:1';
    const facts = buildFactEnvelope([{ref, first_structure_losses:null}]).refs.get(ref)!;
    expect(facts.durations.has(120)).toBe(false);
    expect(facts.numbers.has(120)).toBe(false);
    const sparse=read({...trace,buildings:undefined},'fight_report',{fight:15}).fight;
    expect(sparse.first_structure_losses).toBeNull();
    expect(Object.keys(sparse).some(k => k.includes('120'))).toBe(false);
  });
  it('does not infer cooldown readiness or damage from a cast or kill', () => {
    const cast = (r: any) => r.events.find((e:any) => e.t===765.8 && e.kind==='cast');
    const kill = (r: any) => r.events.find((e:any) => e.t===778.3 && e.kind==='death');
    const known = read(trace,'fight_timeline',timeline);
    expect(kill(known).recent_damage_buckets.by_hero).toEqual({sven:1027,dark_willow:36});
    expect(cast(known).cooldown_left_one_second_before).toBe(0);
    const sparse = read({...trace,damage:undefined,abilities:undefined},'fight_timeline',timeline);
    expect(kill(sparse).recent_damage_buckets).toBeNull();
    expect(cast(sparse).cooldown_left_one_second_before).toBeNull();
    expect(sparse.damage_taken_by_hero).toBeNull();
    expect(sparse.gaps.some((g:any) => g.topic==='damage')).toBe(true);
  });
  it('still allows a play to be inspected without a building stream and never reports zero unknown deaths', () => {
    const noBuildings = read({...trace,buildings:null},'fight_timeline',timeline);
    expect(noBuildings.gaps).toContainEqual({topic:'buildings',reason:'event_stream_missing'});
    expect(noBuildings.events.some((e:any)=>e.kind==='death')).toBe(true);
    const missing = read({...trace,deaths:undefined,casts:null,item_uses:null},'fight_timeline',timeline);
    expect(missing.hero_deaths_in_window).toBeNull();
    for (const topic of ['deaths','casts','item_uses']) {
      expect(missing.gaps).toContainEqual({topic,reason:'event_stream_missing'});
    }
  });
  it('carries canonical player names across kill rows and exact item names across languages', () => {
    const anti = {names:['npc_dota_hero_antimage'], heroes:[{npc:'npc_dota_hero_antimage',key:'anti_mage',team:2}]};
    expect(combatantName(anti,0)).toBe('anti_mage');
    expect(combatantName({...anti,heroes:[{npc:anti.names[0]}]},0)).toBe('antimage');
    const items = (lang: string) => (reviewToolkit({trace,hero,lang,webSearch:null})!.runTool(
      'item_analysis', {hero,mode:'timeline'}) as any).items;
    const cn = items('zh');
    expect(cn).toContainEqual(expect.objectContaining({item:'magic_wand',name:'魔杖'}));
    expect(cn).toContainEqual(expect.objectContaining({item:'arcane_boots',name:'奥术鞋'}));
    expect(items('en')).toContainEqual(expect.objectContaining({item:'arcane_boots',name:'Arcane Boots'}));
    expect(items('zh')).toEqual(cn);
  });
  it('keeps the pre-cast cooldown scoped as a duration, never a count', () => {
    const ref='timeline:370-390';
    const record={ref,events:[{kind:'cast',clock:'6:20',cooldown_left_one_second_before:0.7}]};
    const facts=buildFactEnvelope([record]).refs.get(ref)!;
    expect(facts.durations.has(0.7)).toBe(true);
    expect(facts.counts.has(0.7)).toBe(false);
    expect(buildFactEnvelope([{ref,events:[{kind:'cast',clock:'6:20',cooldown_left_one_second_before:null}]}])
      .refs.get(ref)!.durations.has(0.7)).toBe(false);
  });
  it('does not attribute a past life, an illusion, friendly damage or a different target to a kill', () => {
    const death=[20.4,0,1];
    const subjects = ['a','b','c','d'];
    const t = {
      names: [...subjects,'illusion:c'],
      heroes: subjects.map((key,i)=>({npc:key,key,team:i%2===0?2:3})),
      deaths:[[15.3,0,3],death],
      damage:[[11,3,0,0,1],[15,3,0,0,2],[16,4,0,0,3],[17,2,0,0,4],[18,3,2,0,5],[19,1,0,0,6],[20,1,0,0,7],[21,3,0,0,8]],
    };
    expect(recentHeroHits(t,death)).toEqual({from:'0:16',through:'0:20',by_hero:{b:13}});
    expect(recentHeroHits({...t,damage:[]},death)).toBeNull();
    expect(recentHeroHits({...t,heroes:t.heroes.map(h=>({...h,team:undefined}))},death)).toBeNull();
    expect(recentHeroHits({...t,deaths:undefined},death)).toBeNull();
  });
});

const check = (review: any, rows: any[], opts = {}) =>
  verifyReview(review, [context,...rows], [], opts);
const problems = (r: any) => r.problems.filter((x:any) => x.kind==='play');
const written = (claim:string, ref:string) => ({
  story:[{clock:'6:20',title:'追到河道',detail:claim,evidence:[{refs:[ref],fact:'双方交手'}]}],
});
const kill = {ref:'timeline:370-395',from:370,to:395,events:[
  {t:380.2,clock:'6:20',kind:'death',hero,killer:'axe'},
  {t:380.8,clock:'6:20',kind:'death',hero:'axe',killer:'sven'},
]};
const d = (n:number, time:string, kind:string) => ({
  ref:'death:beastmaster:'+n,clock:time,observed_controls:[kind],
});

describe('the same facts can tell two different stories',()=>{
  it('does not borrow a taunt from another death or an ally',()=>{
    const first=d(1,'6:20','stunned'),second=d(2,'7:20','taunted');
    const source={ref:'deaths:beastmaster',deaths:[first,second]};
    const story=written('6:20 你先吃嘲讽。7:20 你被斧王吼住。',first.ref);
    const rows=[source,{...second,clock:'6:20',ref:'death:sven:1'}];
    expect(problems(check(story,rows)).map((p:any)=>p.text)).toEqual([
      expect.stringContaining('death:beastmaster:1 at 6:20'),
    ]);
    expect(problems(check(written('6:20 松鼠先捆住你。7:20 你被斧王吼住。',first.ref),rows))).toEqual([]);
    expect(problems(check(written('6:20 如果你被斧王吼住，就来不及了。',first.ref),rows))).toEqual([]);
    expect(problems(check(written('6:20 斧王吼住了斯温。',first.ref),rows))).toEqual([]);
  });
  it('ties personal control to the specified death window and leaves other players and non-claims alone',()=>{
    const window={...d(1,'6:20','stunned'),ref:'death:beastmaster:1:w4'};
    const long={...d(1,'6:20','taunted'),ref:'death:beastmaster:1:w20'};
    const rows=[window,long,{...long,ref:'death:sven:1'}];
    const claim='6:20 你被斧王吼住，没能开大。';
    expect(problems(check(written(claim,window.ref),rows))).toHaveLength(1);
    expect(problems(check(written(claim,long.ref),[...rows].reverse()))).toEqual([]);
    expect(problems(check(written(claim,window.ref),[{...window,observed_controls:null}]))[0]?.text).toContain('unknown');
    expect(problems(check(written('6:20 斯温被斧王吼住。',window.ref),rows))).toEqual([]);
    expect(problems(check(written('6:20 你被吼住。',window.ref),rows))).toEqual([]);
    expect(problems(check(written('如果你站得更远，就不会被斧王吼住。',window.ref),rows))).toEqual([]);
    const early=written('你被斧王吼住，没能开大。',window.ref);
    early.story[0].clock='6:19';
    expect(problems(check(early,rows))).toHaveLength(1);
    const other=written('你被斧王吼住。','death:sven:1');
    expect(problems(check(other,rows))).toHaveLength(1);
  });

  it('retains control details when another tool references that same death with only a duration',()=>{
    const summary=d(1,'6:20','taunted');
    const audit={ref:summary.ref,clock:summary.clock,spell_blocked_seconds_in_window:2};
    const claim=written('你吃嘲讽。',summary.ref);
    for (const rows of [[audit,summary],[summary,audit]]) {
      expect(problems(check(claim,rows))).toEqual([]);
    }
    const stun=d(1,'6:20','stunned');
    expect(problems(check(claim,[audit,stun]))[0].text).toContain('stunned');
  });
  it('distinguishes a lane assignment from the location of every early death',()=>{
    const lane={ref:'lane:beastmaster',lane:'bot',my_deaths_before_10_00:[
      {clock:'1:08',last_alive_sample:{region:'river_bot_lane'}},
      {clock:'6:20',last_alive_sample:{region:'dire_top_lane'}},
    ]};
    for(const verdict of ['前十分钟你在下路死了 2 次。','You died 2 times in bottom lane before 10:00.',
      'En los primeros 10 minutos moriste 2 veces en la línea inferior.',
      'До 10 минут ты умер 2 раза на нижней линии.']) {
      expect(problems(check({verdict},[lane]))).toMatchObject([{where:'verdict',text:expect.stringContaining('dire_top_lane')}]);
    }
    for (const verdict of ['前十分钟斯温在下路死了 2 次。','前十分钟你死了 2 次，下路的塔却保住了。']) {
      expect(problems(check({verdict},[lane]))).toEqual([]);
    }
    expect(problems(check({verdict:'前十分钟你死了 2 次，其中一次在上路，其余在下路。'},[lane]))).toEqual([]);
    expect(problems(check({verdict:'前十分钟你在下路死了 2 次。'},[{...lane,ref:'lane:sven'}]))).toEqual([]);
  });
  it('orders two deaths within one second and refuses to break actual ties',()=>{
    const wrong=written('6:20 斧王先倒你也倒。',kill.ref);
    expect(problems(check(wrong,[kill]))).toMatchObject([{where:'story',text:expect.stringContaining('beastmaster then axe')}]);
    expect(problems(check(written('6:20 你先倒，随后是斧王。',kill.ref),[kill]))).toEqual([]);
    expect(problems(check(wrong,[{...kill,events:kill.events.map(e=>({...e,t:380.5}))}]))).toEqual([]);
    expect(problems(check(wrong,[{...kill,ref:'timeline:379-382'}]))).toEqual([]);
    expect(problems(check(wrong,[kill],{maxToolChars:85}))).toEqual([]);
  });
  it('preserves the detailed encounter when the overview repeats its ref in either order',()=>{
    const ref='fights:beastmaster:1';
    const full={ref,deaths_in_order:kill.events};
    const slim={ref:'fights:beastmaster',ref_scope:'summary',fights:[{ref,clock:'6:20'}]};
    for(const rows of [[slim,full],[full,slim]]) {
      expect(problems(check(written('斧王先倒，你随后阵亡。',ref),rows))).toMatchObject([
        {text:expect.stringContaining('beastmaster then axe')},
      ]);
    }
  });
  it('separates a last hit from a solo kill with or without a logged helper',()=>{
    const ref='cast:beastmaster:primal_roar:3';
    const row={ref,clock:'6:20',deaths_within_12s:[{hero:'axe',clock:'6:22',killer:hero,recent_damage_buckets:{by_hero:{beastmaster:14,sven:88}}}]};
    const wrong = {highlights:[{title:'单杀斧王',detail:'逼走对面辅助',evidence:[{refs:[ref],fact:'斧王阵亡。'}]}]};
    expect(problems(check(wrong,[row]))).toMatchObject([{where:'highlight',text:expect.stringContaining('sven')}]);
    expect(problems(check(wrong,[{ref,clock:'6:20'}]))).toHaveLength(1);
    expect(problems(check(written('你拿到击杀，但不能说是单杀。',ref),[row]))).toEqual([]);
    expect(problems(check(written('You solo-killed Axe.',ref),[row]))).toHaveLength(1);
    expect(problems(check(written('Do not go for a solo kill.',ref),[row]))).toEqual([]);
    for (const line of ['别追着单杀。','下次不要尝试单杀。','Don’t chase a solo kill.','你没单杀斧王。','You didn’t solo kill Axe.']) {
      expect(problems(check(written(line,ref),[row]))).toEqual([]);
    }
    const item = {refs:[ref],fact:'你单杀了斧王。'};
    const test = {story:[{title:'追击',detail:'斧王倒下。',evidence:[item]}]};
    expect(problems(check(test,[row]))).toMatchObject([{where:'story_evidence',item:0}]);
  });
  it('checks the proposed action at delivery, not purchase or another player’s build',()=>{
    const item={ref:'item:beastmaster:blink',item:'blink',first_purchased:'5:45',first_held:'7:09'};
    const proposal=(change:string,when='6:20')=>({findings:[{
      title:'选择跳点',claim:'你被先手。',evidence:[{refs:[kill.ref],fact:'你先倒下。'}],
      actions:[{when,do:change,why:'后排更容易跟进。'}],
    }]});
    expect(problems(check(proposal('Use Blink Dagger to escape'),[item,kill]))).toMatchObject([
      {where:'finding_action',item:0,text:expect.stringContaining('7:09')},
    ]);
    expect(problems(check(proposal('Use Blink Dagger to escape','7:10'),[item]))).toEqual([]);
    expect(problems(check(proposal('Buy Blink Dagger next'),[item]))).toEqual([]);
    for(const line of ['Let Sven use Blink Dagger to initiate.', '斯温用闪烁匕首先手，你再跟上。','让斯温用跳刀。']) {
      expect(problems(check(proposal(line),[item,kill]))).toEqual([]);
    }
    const conditional=proposal('用跳刀先手', '拿到闪烁匕首以后');
    conditional.findings[0].title='6:20 选择跳点';
    expect(problems(check(conditional,[item,kill]))).toEqual([]);
    conditional.findings[0].actions[0].when='When it arrives';
    expect(problems(check(conditional,[item,kill]))).toEqual([]);
    const bkb={...item,item:'black_king_bar',ref:'item:beastmaster:black_king_bar'};
    for (const line of ['开 BKB。','Use BKB.','When Axe blinks, use BKB.', '斧王进场，开 BKB。']) expect(problems(check(proposal(line),[bkb,kill]))).toHaveLength(1);
    expect(problems(check(proposal('Use Blink Dagger to escape'),[{...item,ref:'item:sven:blink'}]))).toEqual([]);
    expect(problems(check(proposal('Use Blink Dagger to escape'),[{...item,first_held:null}]))).toEqual([]);
    expect(problems(check(proposal('Use Blink Dagger to escape'),[{...item,in_stash_at_end:true}]))).toEqual([]);
    expect(problems(check(proposal('Use Blink Dagger to escape'),[item],{maxToolChars:30}))).toEqual([]);
  });
  it('repairs with the checked encounter in the same run, never needing an extra API round',async()=>{
    const f=read(trace,'fight_report',{fight:6}).fight;
    const step=(name:string,args:object)=>({toolCalls:[{id:name,name,args}]});
    const draft=(title:string)=>step('submit_review',{
      verdict:'斯温先动手。',blind_spots:[],findings:[],
      highlights:[{title,detail:'斯温先手斧王。',evidence:[{refs:[f.ref],fact:'斯温先手斧王。'}]}],
      game_plan:{main_reason:'team_play',why:'斯温先手。',evidence:[{refs:[f.ref],fact:'斯温先手斧王。'}]},
    });
    const replies=[step('fight_report',{hero,fight:6}),draft('单杀斧王'),draft('等到斯温开团')];
    const requests:any[]=[];
    const result:any=await runDeepReview({
      hero,trace,lang:'zh',complete:async (request:any)=>{requests.push({messages: structuredClone(request.messages)});return replies[requests.length-1];},
    });
    expect(requests).toHaveLength(3);
    const feedback=JSON.parse(requests[2].messages.at(-1).content);
    expect(feedback.replay_recheck).toHaveLength(1);
    expect(feedback.replay_recheck[0]).toMatchObject({ref:f.ref,opener:f.opener,my_first_logged_hit_or_control:f.my_first_logged_hit_or_control});
    expect(result.review.highlights[0].title).toBe('等到斯温开团');
    expect(result.verification.repaired).toBe(true);
    expect(result.tool_calls).toEqual([{name:'fight_report',args:{hero,fight:6}}]);
  });
});
