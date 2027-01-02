import type {Harvest} from './playback';

// Full recording only. Excerpts can have a complete farm ledger while their
// casts and damage only cover a few seconds on each side of a citation.
type Press = [number,'cast'|'item_use'|'death',number|null,string|null,number|null,number];
type Hit = [number,number,number,string|null,number,number];
type Session = {
  end:number;
  keys:string[];
  farm?:Harvest[]|null;
  actions?:Press[]|null;
  damage?:Hit[]|null;
  summary?:{skills:[number,string,number,number|null,string][]|null}[];
};
type Point = [number,string,number,number|null,string];
type Block = {
  from:number;
  to:number;
  farm:Harvest[] | null;
  actions:Press[] | null;
  damage:Hit[] | null;
  points:Point[] | null;
};

function inRange<T extends [number,...unknown[]]>(rows:T[]|null|undefined,from:number,to:number) {
  if(!rows?.length)return null;
  return rows.filter(([s])=>s>=from && s<to);
}

// Never join two events on the clock. Two creeps can die on the same
// tenth. Damage is an entire second and does not identify the cast.
export function studyMinute(game:Session,start:number,seats:number[]) {
  if(!Number.isSafeInteger(start)||start<0||start%60||!Number.isFinite(game?.end)||!(game?.end>start)||
    game.keys?.length!==10||new Set(game.keys).size!==10||
    !seats?.length||new Set(seats).size!==seats.length||
    seats.some(i=>!Number.isInteger(i)||i<0||i>=10))return null;
  const end=Math.min(game.end,start+60);
  const cells=Array.from({length:Math.ceil((end-start)/10)},(_,i)=>{
    const from=start+10*i;
    return {from,to:Math.min(from+10,end)};
  });
  const credits=inRange(game.farm,start,end);
  const moves=inRange(game.actions,start,end);
  const hits=inRange(game.damage,start,Math.floor(end));
  const rows=seats.map(seat=>{
    const skills=game.summary?.[seat]?.skills;
    const blocks=cells.map(({from,to}):Block=>{
      const farm=inRange(credits,from,to)?.filter(x=>x[1]===seat);
      const actions=inRange(moves,from,to)?.filter(x=>x[2]===seat||x[4]===seat);
      const damage=inRange(hits,from,to)?.filter(x=>x[1]===seat||x[2]===seat);
      const points=inRange(skills,from,to)?.filter(x=>['ability','ultimate','talent'].includes(x[4]));
      return {from,to,farm:farm?.length?farm:null,actions:actions?.length?actions:null,
        damage:damage?.length?damage:null,points:points?.length?points:null};
    });
    return {seat,blocks};
  });
  return {start,end,cells,rows};
}
