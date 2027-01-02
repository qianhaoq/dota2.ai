import { limit } from './playback';

type Box = { x:number; y:number; w:number; h:number };
export type LabelPoint = { i:number; x:number; y:number; priority:number; tag:HTMLButtonElement };

function overlaps(a: Box,b: Box, gap: number) {
  return Math.abs(a.x-b.x)<(a.w+b.w)*.5+gap && Math.abs(a.y-b.y)<(a.h+b.h)*.5+gap;
}

/** Lay out names in screen space. Give the participants first choice, then
 * the selected hero. Never displace a piece from its sampled coordinates. */
export function layoutPins(width:number, height:number, points: LabelPoint[], bodies: Box[], controls: Box[]) {
  const used=controls.slice();
  points.sort((a,b)=>b.priority-a.priority || a.i-b.i);
  const sizes=points.map(({tag})=>[tag.offsetWidth,tag.offsetHeight]);
  points.forEach(({tag,x,y,priority},i)=>{
    const [w,h]=sizes[i];
    let cost=Infinity;
    const best={x,y,w,h};
    for (const row of [-1,-2,1,-3,2,0,-4,3,4]) {
      const cy=limit(y+row*(h+7),h/2+3,height-h/2-4);
      for (const column of [0,.6,-.6,1.1,-1.1,1.65,-1.65]) {
        const cx=limit(x+column*w,w/2+4,width-w/2-4);
        let price=Math.hypot(cx-x,cy-y)+(cy>y?26:0);
        if (price>=cost) continue;
        const rect={x:cx,y:cy,w,h};
        for (const b of used) if (overlaps(rect,b,3)) price+=3000;
        for (const b of bodies) if (overlaps(rect,b,2)) price+=165;
        if (price<cost) { best.x=cx; best.y=cy; cost=price; }
      }
    }
    // Names that would conceal a more important participant remain in the
    // ten-player strip. The miniature can still be selected directly.
    if (priority===1 && cost>=3000) {tag.hidden=true;return;}
    used.push(best);
    const dx=x-best.x, dy=y-best.y;
    const fraction=Math.min(1,(w/2)/Math.abs(dx),(h/2)/Math.abs(dy));
    const pin=tag.style;
    pin.transform='translate('+(best.x-w/2)+'px,'+(best.y-h/2)+'px)';
    pin.setProperty('--stem-x',w/2+dx*fraction+'px');
    pin.setProperty('--stem-y',h/2+dy*fraction+'px');
    pin.setProperty('--stem',Math.hypot(dx,dy)*(1-fraction)+'px');
    pin.setProperty('--twist',Math.atan2(-dx,dy)+'rad');
  });
}
