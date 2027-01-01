import type { Playback, Unit } from '../../src/studio/playback';

export type Question = {
  id:string;
  source:string;
  match?:number;
  hero:string;
  cue?:number;
  turns:{ at?:number; q:string }[];
};
type LogTable = { title:string; headers:string[]; rows:(string|number|null)[][] };
export type Material = { boards: Record<string,Playback>; tables: Record<string,LogTable[]> };

// Same trace, different decision maker. Truncate events and the next sample
// too: even sub-second interpolation must not give away a future Blink.
export function projection(b:Playback, c:Question, unlocked:boolean):Playback {
  const seat=b.heroes.find(h=>h.hero===c.hero);
  if(!seat || (c.match!=null && String(c.match)!==b.match_id)) throw new Error('Missing review seat');
  const flip=seat.side==='enemy';
  const to=unlocked ? b.to : c.cue ?? c.turns[0]?.at ?? b.to;
  if(to<=b.from || to>b.to) throw new Error('Missing decision time');
  const heroes=b.heroes.map((u):Unit=>{
    const samples=u.samples.slice(0,Math.floor(to)-b.from+1);
    if(c.source==='masked' && u.hero==='phantom_assassin') samples[2515-b.from]=null;
    const side=u.hero===seat.hero?'me':(u.side==='enemy')===flip?'ally':'enemy';
    return { ...u,side,samples };
  });
  const events=b.events.filter(e=>e.t<=to).map(e=>!flip || e.kind!=='building' ? e :
    {...e,side:e.side==='enemy'?'ally':e.side==='ally'?'enemy':undefined});
  return { ...b,me:c.hero,to,heroes,events,end:to===b.to?b.end:'last_sample',
    home:flip && b.home ? (b.home==='northeast'?'southwest':'northeast') : b.home };
}
