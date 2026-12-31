import {describe,expect,it} from 'vitest';
import {type Playback, type ReplayEvent, type Unit} from './playback';
import {intentChoices} from './replayCopy';
import {seatFacts} from './Lineup';

function board() {
  const unit=(hero:string,side:Unit['side'],x:number):Unit=>({
    hero,side,singleBody:true,icon:null,controls:null,items:null,samples:[[x,0,1,330,660,0,9]],
    abilities:[{key:'call',ultimate:true,levels:[[1,1]],cd:[[30,36,6]]}],
  });
  return {from:30,to:40,events:[],names:{axe:'斧王',sven:'斯温',call:'吼'},
    heroes:[unit('beastmaster','me',50),unit('axe','enemy',1550),unit('sven','ally',300)]} as unknown as Playback;
}
describe('both lineups at one replay frame',()=>{
  it('reads distance, health and an observed timer, never a claim about reach or castability',()=>{
    const b=board();
    for (const lang of ['zh','en','ru','es'] as const) {
      expect(seatFacts(b,1,30.2,lang,'兽王').join('')).toContain('兽王');
    }
    expect(seatFacts(b,1,30.2,'zh','兽王')).toContain('距兽王 1,500');
    const facts=seatFacts(b,1,30.2,'zh');
    expect(facts).toEqual(expect.arrayContaining(['距你 1,500','50% HP','0 MP','吼 冷却 6s']));
    expect(facts.join('')).not.toMatch(/能赶到|能出手|可施放/);
    b.heroes[1].abilities![0].cd=[[31,38,7]];
    expect(seatFacts(b,1,30.2,'zh').join('')).not.toMatch(/冷却/);
    b.heroes[1].abilities![0].cd=null;
    expect(seatFacts(b,1,30.2,'zh').join('')).not.toMatch(/冷却/);
    b.heroes[0].samples=[];
    expect(seatFacts(b,1,30.2,'zh').join('')).not.toMatch(/距你/);
  });
  it('does not carry over health through death or treat missing and ambiguous samples as dead',()=>{
    const b=board();
    b.events=[{target:1,t:30.5,kind:'death'} as ReplayEvent];
    expect(seatFacts(b,1,30.4,'zh')).toContain('50% HP');
    expect(seatFacts(b,1,30.6,'zh')).toEqual(['已阵亡']);
    expect(seatFacts(b,1,31,'zh')).toEqual(['此刻缺记录']);
    delete b.heroes[1].singleBody;
    expect(seatFacts(b,1,30.4,'zh')).toEqual(['此刻缺记录']);
  });
  it('lets the player name an intent relative to the selected ally or opponent',()=>{
    expect(intentChoices(board(),'zh','axe').map(c=>c.label)).toContain('先控斧王');
    expect(intentChoices(board(),'zh','sven').map(c=>c.label)).toContain('先救斯温');
    expect(intentChoices(board(),'zh','unknown').map(c=>c.text).join('')).not.toContain('unknown');
    for (const l of ['en','ru','es'] as const) expect(intentChoices(board(),l,'sven')[0].text).toContain('斯温');
  });
});
