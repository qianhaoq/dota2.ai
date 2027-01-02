// These are descriptive pairings in a retrospective guide. A visiting
// opponent or a second study of the same match cannot supply a new pair.
/** @param {ReadonlyArray<{match:number,role:number|null,laners:string[]|null}>} rows */
export function studyGroups(rows) {
  /** @type {Map<string,{role:number,enemy:string,matches:number[]}>} */
  const groups=new Map();
  for(const {match,role,laners} of rows){
    if(!Number.isSafeInteger(match)||match<=0||!role||![1,2,3,4,5].includes(role))continue;
    for(const enemy of laners??[]){
      if(!/^[a-z][a-z0-9_]+$/.test(enemy))continue;
      const id=role+'-'+enemy;
      const group=groups.get(id)??{role,enemy,matches:[]};
      if(!group.matches.includes(match))group.matches.push(match);
      groups.set(id,group);
    }
  }
  return [...groups.values()].filter(group=>group.matches.length>1);
}
