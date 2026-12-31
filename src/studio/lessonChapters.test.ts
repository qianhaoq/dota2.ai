import { describe, expect, it } from 'vitest';
import type { DeepReview } from '../agent/api';
import type { CoachReport } from '../coach/types';
import { coachStops, type Playback, type ReplayEvent } from './playback';
import { controlWindows, chapterKeyPlays, chapterLog, lessonChapters, linkedMoments, otherCasts, recordedChapters } from './lessonChapters';
import { eventText } from './replayCopy';
import { lessonTrends } from './lessonFrame';

const cast:ReplayEvent={kind:'cast',t:80.3,actor:0,target:1,ref:'log:cast:4',key:'lion_voodoo'};
const death:ReplayEvent={kind:'death',t:80.3,actor:1,target:0,ref:'log:death:1'};
const events:ReplayEvent[]=[
  {kind:'cast',actor:0,ref:'log:cast:1',t:10,key:'ability_lamp_use'},
  {...cast,ref:'log:cast:2',t:30.5}, {...cast,ref:'log:cast:3',key:'ability_lamp_use',t:79},
  cast,death,{kind:'effect',t:80.3,actor:0,target:1,ref:'log:effect:4',key:'modifier_lion_voodoo'},
  {kind:'cast',t:83,actor:1,ref:'log:cast:5',key:'earthshaker_echo_slam'},
  {kind:'building',t:105,ref:'log:building:1',key:'tower1'},
];
const unit={singleBody:true,samples:[],icon:null,items:null,controls:null,abilities:null} as const;
const board={status:'ok',heroes:[{...unit,hero:'lion',side:'me'},
  {...unit,hero:'earthshaker',side:'enemy',abilities:[{key:'earthshaker_echo_slam',ultimate:true,cd:null,levels:[]}]}],
  home:'northeast',me:'lion',match_id:'1222000011',events,gaps:[],from:0,to:140,interval:1,half:8300,names:{},end:'last_sample',
  trends:{gold:{kind:'income',lead:[0,1350,-4170]},xp:[0,2020,-800]},
} as unknown as Playback;
const good={fact:'先手羊',refs:[cast.ref],clock:'1:20'};
const bad={fact:'阵亡',refs:[death.ref],clock:'1:20'};
const earlier={fact:'另一次',refs:['log:cast:2'],clock:'0:30'};
const review:DeepReview={
  schema:'x',match_id:1222000011,hero:'lion',lang:'zh',verdict:'等第一轮',blind_spots:[],
  highlights:[{title:'先手',detail:'完整控制',evidence:[good]}],
  story:[{title:'反打',detail:'反手',evidence:[{...bad}]}],
  findings:[{title:'拉开',claim:'站位',evidence:[bad,earlier],actions:[{when:'交完控制',do:'拉开',why:'避免一起被控'}]}],
};

describe('Unscripted replay lessons',()=>{
  const build=(r:DeepReview)=>lessonChapters(board,r,coachStops(r,board));
  it('merges commentary on one row, never on the clock alone',()=>{
    const chapters=build(review);
    expect(chapters.map(c=>c.at)).toEqual([30.5,80.3,80.3]);
    expect(chapters[0].notes).toEqual([]);
    const kill=chapters.find(c=>c.ref===death.ref)!;
    expect(kill.notes.map(n=>n.kind)).toEqual(['change','story']);
    expect(kill.notes[0].actions?.[0].do).toBe('拉开');
    expect(chapters.find(c=>c.ref===cast.ref)?.notes.map(n=>n.kind)).toEqual(['keep']);
    expect(linkedMoments(board,kill).map(c=>[c.at,c.ref])).toEqual([[30.5,'log:cast:2']]);
    expect(kill.before).toBe(75);
    const log=chapterLog(board,kill);
    expect(chapterKeyPlays(board,kill,log).map(e=>e.ref)).toContain('log:cast:5');
    expect(log.some(e=>e.ref==='log:effect:4')).toBe(true);
    expect(otherCasts(board,kill,log).map(e=>e.ref)).toEqual(['log:cast:2']);
  });

  it('respects the correction clock even when the first citation is a successful earlier play',()=>{
    const f={...review.findings[0],headline:{label:'死亡',value:'1:20'},evidence:[earlier,bad]};
    const chapter=build({...review,findings:[f]}).find(c=>c.notes.some(n=>n.kind==='change'));
    expect([chapter?.at,chapter?.ref]).toEqual([80.3,death.ref]);
    const cut=build({...review,findings:[f],watch:[{ref:earlier.refs[0],ally:'lion',enemy:'earthshaker'}]});
    expect(cut.find(c=>c.at===80.3 && c.ref===death.ref)?.pair).toBeUndefined();
  });
  it('never borrows a lesson, clock or verdict from another seat, a summary or missing evidence',()=>{
    expect(build({...review,hero:'axe'})).toEqual([]);
    expect(build({...review,match_id:1222000012})).toEqual([]);
    expect(build({...review,source_mode:'opendota_parsed_only'})).toEqual([]);
    expect(build({...review,story:[],highlights:[],findings:[{...review.findings[0],evidence:[]}]})).toEqual([]);
    const records=recordedChapters(board,[{...death,ref:'made_up'},cast,cast,death]);
    expect(records.map(c=>c.ref)).toEqual([cast.ref,death.ref]);
    expect(records.every(c=>!c.notes.length)).toBe(true);
  });
  it('keeps simultaneous controls distinct and never claims a cast window or identifies clones',()=>{
    const c=build(review).find(c=>c.ref===death.ref)!;
    const intervals:[number,number,string][]=[[76.4,80,'silenced'],[76.4,80,'feared'],[80,80.3,'stunned']];
    const data={...board,heroes:[{...board.heroes[0],controls:[...intervals,[110,111,'hexed'] as [number,number,string]]}]};
    expect(controlWindows(data,c)).toEqual(intervals);
    const withState=(key:string)=>({...data,heroes:[{...data.heroes[0],controls:[[78,81,key] as [number,number,string]]}]});
    expect(controlWindows(withState('debuff_immune'),c)).toEqual([]);
    expect(controlWindows(withState('stunned'),c)).toEqual([]);
    expect(controlWindows(withState('stunned'),c,true)).toEqual([[78,81,'stunned']]);
    const silence={...withState('silenced'),events:[{...cast,kind:'item' as const,key:'item_armlet'}]};
    expect(controlWindows(silence,c)).toEqual([[78,81,'silenced']]);
    expect(controlWindows({...withState('debuff_immune'),events:[]},c)).toEqual([]);
    expect(controlWindows({...data,heroes:[{...data.heroes[0],singleBody:undefined}]},c)).toEqual([]);
    expect(controlWindows({...data,heroes:[{...data.heroes[0],controls:null}]},c)).toEqual([]);
  });
  it('keeps the credited kills cited by the coach after a death in their own scenes',()=>{
    const heroKill:ReplayEvent={t:123.4,kind:'death',actor:0,target:1,ref:'log:death:3'};
    const b={...board,events:[...events,heroKill]};
    const positive={...review,story:[],findings:[],highlights:[{title:'Recovered',detail:'02:03 and 02:04',evidence:[bad]}]};
    const chapters=lessonChapters(b,positive,coachStops(positive,b));
    expect(chapters.map(c=>c.at)).toEqual([80.3,123.4]);
    expect(chapters[1].event).toBe(heroKill);
    expect(chapters[1].before).toBe(114);
    expect(lessonChapters(board,positive,coachStops(positive,board))).toHaveLength(1);
  });
  it('keeps both unit and item self targets explicit for a unique body only',()=>{
    const b={...board,names:{lion:'莱恩',item_holy_locket:'圣洁吊坠'}};
    for(const kind of ['cast','item'] as const){
      const row={...cast,kind,target:0,key:'item_holy_locket'};
      expect(eventText(b,row,'zh')).toContain('→ 自己');
      expect(eventText({...b,heroes:[{...b.heroes[0],singleBody:undefined}]},row,'zh')).not.toContain('→ 自己');
      expect(eventText(b,{...row,target:null},'zh')).not.toContain('→ 自己');
    }
  });
  it('uses the income ledger from the review with no scoreboard splicing',()=>{
    const report={match:{id:board.match_id},timeline:{radiant_gold_adv:[0,-3181,2339]}} as unknown as CoachReport;
    const lead=(b:Playback)=>lessonTrends(b,60,120,report).find(r=>r.key==='income');
    expect(lead(board)).toMatchObject({before:1350,after:-4170});
    expect(lead({...board,trends:{gold:{kind:'income',lead:[0,1350,null]},xp:null}})).toBeUndefined();
    expect(lead({...board,trends:null})).toMatchObject({before:3181,after:-2339});
  });
});
