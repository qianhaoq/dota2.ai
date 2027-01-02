import {describe,expect,it} from 'vitest';
import {studyGroups,studySide} from './studyPair';

type Game=Parameters<typeof studySide>[0];
const game:Game={
  end:1350,keys:['sand_king','shaman','x','y','z','queen','a','b','c','d'],teams:[2,2,2,2,2,3,3,3,3,3],
  frames:{479:[[20,10,500,1000,200,7],[12,9,41,800,21,4],null,null,null,[0,0,100,980,128,7]],
    480:[[8,6,490,1000,180,7],[0,5,41,800,21,4],null,[1,0,44,500,100,3],['dead'],[0,0,98,980,130,7]],
    481:[null,null,null,null,null,['dead']]},
  windows:[{items:[[100,480,'item_old'],[480,523,'item_current']]},{items:null},null,null,
    {items:null},{items:null},null,null,null,null],
  actions:[[469.9,'cast',0,'past',null,1],[477.8,'cast',4,'unused',6,2],[479.6,'cast',1,'hex',5,3],
    [480,'cast',0,'strike',null,4],[480.8,'death',0,null,5,5]],
  farm:[[469.9,0,'l',6],[470,0,'l',7],[472.2,0,'n',8],[472.2,0,'n',9],[473,1,'d',10],[480,0,'u',11]],
};
const snap=(g:Game=game,at=480)=>studySide(g,'sand_king','queen',at);
describe('comparing the same opponent and role at a common time',()=>{
  it('requires two distinct matches, an identified position and a fixed opposing laner',()=>{
    const a={match:123,role:3,laners:['sven','lion']};
    const rows=[a,a,{...a,match:124,role:null},{...a,match:125,role:4},{...a,match:126,laners:null}];
    expect(studyGroups(rows)).toEqual([]);
    expect(studyGroups([...rows,{match:127,role:3,laners:['lion','lion']}])).toEqual([
      {role:3,enemy:'lion',matches:[123,127]}]);
  });
  it('uses the two measured positions and only living, sampled teammates relative to the opponent',()=>{
    expect(snap()).toMatchObject({distance:10,ally:{hero:'shaman',seat:1,distance:5},
      enemy:{hp:98,max:980,level:7},me:{hp:490},items:['item_current']});
    expect(snap(game,479)).toMatchObject({ally:{distance:15},enemy:{hp:100},items:['item_old']});
    expect(snap(game,481)).toMatchObject({me:{dead:null,hp:null},enemy:{dead:true,hp:null},ally:null,distance:null});
    expect(snap({...game,windows:[]})).toMatchObject({ally:null,distance:null,items:null,
      me:{hp:null},enemy:{hp:null}});
  });
  it('excludes the right boundary, includes a targeted assist spell, preserves simultaneous records',()=>{
    expect(snap()!.actions).toEqual([game.actions![2]]);
    expect(snap()!.farm).toEqual(game.farm!.slice(1,4));
    expect(snap(game,481)!.actions).toEqual(game.actions!.slice(2));
    expect(snap({...game,farm:null,actions:null,frames:{}})).toMatchObject({
      me:{level:null},enemy:{hp:null},farm:null,actions:null,ally:null});
  });
  it('cannot fill a gap with a different game or actor',()=>{
    for(const time of [NaN,-1,1.5,1201])expect(snap(game,time)).toBeNull();
    expect(snap({...game,end:479})).toBeNull();
    expect(snap({...game,teams:Array(10).fill(2)})).toBeNull();
    expect(snap({...game,keys:['another',...game.keys.slice(1)]})).toBeNull();
    expect(snap({...game,keys:[...game.keys.slice(0,9),'queen']})).toBeNull();
  });
});
