import {describe,expect,it} from 'vitest';
import {studyMinute} from './studyMinute';

const record:Parameters<typeof studyMinute>[0]={
  end:501.2,keys:Array.from({length:10},(_,j)=>'seat_'+j),
  farm:[[419.9,1,'d',11],[420,1,'l',12],[469.9,9,'d',44],[470,9,'u',45],[472.2,1,'l',46],
    [472.2,1,'l',47],[472.2,1,'l',48],[472.2,1,'n',49],[480,1,'n',52],[501.2,1,'l',53]],
  actions:[[460,'cast',1,'pulse',null,21],[473,'cast',8,'heal',1,23],
    [474,'item_use',1,'item_blink',1,50],[477,'death',null,null,9,20],[480,'cast',1,'pulse',null,22]],
  summary:[{skills:null},{skills:[[472,'pulse',2,4,'ability'],[473,'secondary',0,4,'linked'],[480,'talent',1,10,'talent']]}],
  damage:[[471,1,9,null,110,30],[473,8,1,'spell',101,31],[500,1,8,'spell',2,34],[501,8,1,'spell',3,35]],
};
describe('ten-second panels in the full replay study',()=>{
  it('keeps individual farm credits on the same tenth and splits at exact boundaries',()=>{
    const {rows,cells}=studyMinute(record,420,[1,9])!;
    expect(cells).toHaveLength(6);
    const [me,enemy]=rows;
    expect(me.blocks[0].farm).toEqual([[420,1,'l',12]]);
    expect(me.blocks[5].farm).toEqual(record.farm!.slice(4,8));
    expect(enemy.blocks[4].farm).toEqual([[469.9,9,'d',44]]);
    expect(enemy.blocks[5].farm).toEqual([[470,9,'u',45]]);
    expect(studyMinute(record,480,[1])!.rows[0].blocks[0].farm).toEqual([[480,1,'n',52]]);
  });
  it('records relevant third party actions, targeted self uses once and unassigned killers',()=>{
    const [me,enemy]=studyMinute(record,420,[1,9])!.rows.map(x=>x.blocks[5]);
    expect(me.actions).toEqual(record.actions!.slice(1,3));
    expect(me.points).toEqual([[472,'pulse',2,4,'ability']]);
    expect(enemy.actions).toEqual([[477,'death',null,null,9,20]]);
    expect(enemy.points).toBeNull();
    expect(enemy.damage).toEqual([[471,1,9,null,110,30]]);
    expect(me.damage?.map(a=>a[4])).toEqual([110,101]);
  });
  it('allows a short last minute without adding an unfinished second of damage',()=>{
    const cut=studyMinute(record,480,[1])!;
    expect(cut.cells).toEqual([{from:480,to:490},{from:490,to:500},{from:500,to:501.2}]);
    expect(cut.rows[0].blocks[2].damage).toEqual([[500,1,8,'spell',2,34]]);
    expect(cut.rows[0].blocks[2].farm).toBeNull();
    expect(cut.rows[0].blocks[0].points).toEqual([[480,'talent',1,10,'talent']]);
  });
  it('does not turn unavailable sources into zeros or silently choose another seat',()=>{
    const absent={...record,actions:undefined,summary:undefined,damage:null,farm:null};
    expect(studyMinute(absent,420,[1])!.rows[0].blocks[5]).toEqual({
      from:470,to:480,actions:null,points:null,damage:null,farm:null});
    for(const s of [421,Infinity,NaN,-60,540])expect(studyMinute(record,s,[1])).toBeNull();
    for(const seats of [[10],[-1],[1,1],[.2],[]])expect(studyMinute(record,420,seats)).toBeNull();
    expect(studyMinute({...record,keys:record.keys.slice(1)},420,[1])).toBeNull();
    expect(studyMinute({...record,keys:Array(10).fill('axe')},420,[1])).toBeNull();
  });
});
