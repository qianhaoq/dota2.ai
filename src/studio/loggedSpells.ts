import type { Playback, ReplayEvent } from './playback';

type Group={key:string;name:string;ultimate:boolean;audit?:string;events:ReplayEvent[]};

// Only the cast log can supply an instant. A point, cooldown or passive
// trigger is not a cast. Keep the clock range visible for partial boards.
export function loggedSpells(b:Playback,seat:number) {
  const actor=b.heroes[seat];
  if (!actor?.singleBody || !actor.abilities?.length || b.heroes.filter(u=>u.hero===actor.hero).length!==1) return [];
  const groups:Group[]=[];
  const refs=new Set<string>();
  for (const e of b.events) if (e.kind==='cast' && e.actor===seat) {
    if (refs.has(e.ref))return [];
    refs.add(e.ref);
  }
  for(const {key,ultimate} of actor.abilities) {
    const events=b.events.filter(e=>e.kind==='cast' && e.actor===seat && e.key===key &&
      /^log:cast:\d+$/.test(e.ref) && e.t>=b.from && e.t<=b.to);
    if (!events.length || groups.some(g=>g.key===key))continue;
    const {hero}=actor;
    const short=key.startsWith(hero+'_')?key.slice(hero.length+1):key;
    const prefix='cast:'+hero+':'+short+':';
    const cited=events.every(e=>e.cite?.startsWith(prefix)&&/^[1-9]\d*$/.test(e.cite.slice(prefix.length)));
    const audit=cited&&b.facts?.complete&&b.from===0&&b.end==='ancient' ? 'audit:'+hero+':'+short:undefined;
    groups.push({key,ultimate,name:b.names[key]??key.replace(/_/g,' '),audit,events});
  }
  return groups;
}
