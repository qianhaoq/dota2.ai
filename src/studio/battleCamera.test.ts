import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { playbackOf } from '../../lib/agent/playback.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { defaultCamera, positionAt, type Shot, type Playback } from './playback';
import { battleCamera, FIELD_OF_VIEW, UNITS } from './battleCamera';

const raw=JSON.parse(gunzipSync(readFileSync(new URL(
  '../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url,
))).toString());
const b=playbackOf(linkHeroNames(raw),'beastmaster','zh') as Playback;
const hero=(name:string)=>b.heroes.findIndex(h=>h.hero===name);
const shot=(time:number,eventRef?:string):Shot=>({
  mode:'depth',time,frameAt:time,eventRef,playing:false,focus:hero('beastmaster'),inspect:false,stop:null,
  rate:1,camera:defaultCamera,
});

function screen(board:Playback,s:Shot,aspect:number,i:number) {
  const {x,z,distance:d,yaw}=battleCamera(board,s,aspect);
  const {pitch}=s.camera;
  const eye=new PerspectiveCamera(FIELD_OF_VIEW,aspect,.05,260);
  eye.position.set(x+d*Math.cos(pitch)*Math.sin(yaw),.45+d*Math.sin(pitch),z+d*Math.cos(pitch)*Math.cos(yaw));
  eye.lookAt(x,.45,z);
  eye.updateMatrixWorld();
  const [u,v]=positionAt(board,i,s.time)!;
  return new Vector3(u/UNITS,0,-v/UNITS).project(eye);
}

describe('3D camera on a chosen play',()=>{
  it('includes the two participants of a distant cast even on a narrow screen',()=>{
    for(const aspect of [.62,1,1.3,2]) {
      for (const ref of [undefined,'log:cast:436']) {
        const s=shot(761.4,ref);
        for(const i of [hero('sven'),hero('axe')]) {
          const p=screen(b,s,aspect,i);
          expect(Math.max(Math.abs(p.x),Math.abs(p.y))).toBeLessThan(.72);
        }
        const away=screen(b,s,aspect,hero('beastmaster'));
        expect(Math.max(Math.abs(away.x),Math.abs(away.y))).toBeGreaterThan(1);
        expect(screen(b,s,aspect,hero('axe')).x*screen(b,s,aspect,hero('sven')).x).toBeLessThan(0);
        expect(screen(b,s,aspect,hero('sven')).y).toBeCloseTo(screen(b,s,aspect,hero('axe')).y,5);
      }
    }
  });

  it('distinguishes two casts at one clock and does not track a random item when the play has no positions',()=>{
    const a=battleCamera(b,shot(1318.7,'log:cast:834'),1);
    const d=battleCamera(b,shot(1318.7,'log:cast:835'),1);
    expect(a.x).toBeLessThan(d.x);
    const user={...shot(761.4),inspect:true};
    expect(battleCamera(b,shot(761.4,'not-in-this-playback'),1)).toEqual(battleCamera(b,user,1));
    expect(battleCamera(b,shot(761.6),1)).toEqual(battleCamera(b,{...user,time:761.6},1));
    const blank={...b,heroes:b.heroes.map((h,i)=>[hero('sven'),hero('axe')].includes(i)?{...h,samples:[]}:h)};
    expect(battleCamera(blank,shot(761.4),1)).toEqual(battleCamera(blank,user,1));
    expect(positionAt(blank,hero('axe'),761.4)).toBeNull();
  });

  it('keeps a paused replay on the same play and a manual inspection on the selected hero',()=>{
    const s=shot(1647.4,'log:cast:1081');
    const start=battleCamera(b,s,1.5);
    const clip={...s,playing:true,range:{from:1640,to:1657}};
    for(const time of [1640,1647.3,1647.4,1653.3,1657]){
      expect(battleCamera(b,{...clip,time},1.5)).toEqual(start);
      expect(battleCamera(b,{...clip,time,playing:false},1.5)).toEqual(start);
    }
    const mine={...clip,inspect:true,focus:hero('sven')};
    expect(Math.abs(screen(b,mine,1.5,mine.focus).x)).toBeLessThan(.01);
    expect(positionAt(b,hero('skywrath_mage'),1653.3)).toBeNull();
  });

  it('fits long-distance targets at any orbit angle at default zoom',()=>{
    const actors=[hero('beastmaster'),hero('sven')];
    const board={...b,events:[{kind:'cast' as const,t:1647.4,actor:actors[0],target:actors[1],ref:'long'}]};
    for(const yaw of [-1.4,0,.3,2]) for(const pitch of [.33,.79,1.38]) for(const i of actors) {
      const p=screen(board,{...shot(1647.4),camera:{pitch,yaw,zoom:1}},.68,i);
      expect(Math.max(Math.abs(p.x),Math.abs(p.y),Math.abs(p.z))).toBeLessThan(1);
    }
  });
});
