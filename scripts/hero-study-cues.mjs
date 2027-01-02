// Match every cited clock to evidence retained in this recording. Only send
// the referenced events to the reader, not another copy of the full replay.
export function clocks(text){
  return [...text.matchAll(/(\d+):(\d\d)(?:\.(\d+))?/g)].map(([clock,m,s,f])=>{
    if(Number(s)>59)throw Error('Invalid clock '+clock);
    return [clock,Number(m)*60+Number(s),f===undefined?null:Number('0.'+f)];
  });
}

// Keep the coaching prompt separate from the answer and from the retrieval
// corpus. Never move a question to a different match by changing array order.
export function checkedClinic(note,rows){
  if(!note?.clinic)return null;
  const {question,cuts,practice}=note.clinic;
  const ok=(s,n)=>typeof s==='string'&&s.trim()&&s.length<=n&&!clocks(s).length;
  if(!ok(question,56)||!ok(practice,128)||!Array.isArray(cuts)||cuts.length!==3||
    new Set(cuts.map(c=>c.match)).size!==3)throw Error('Invalid lesson');
  const anchors=cuts.map(({match,clock,at,watch,after},i)=>{
    const r=rows.find(v=>v.match===match);
    if(!r?.page||note.pages[i]?.match!==match||!/^\d+:[0-5]\d(?:\.\d)?$/.test(clock)||
       !r.cues?.[clock]?.length||!ok(watch,64)||!ok(after,100))throw Error('Missing practice scene '+match+' '+clock);
    if(!r.cues[clock].some(a=>a[0]===at))throw Error('Wrong practice action '+match+' '+at);
    if(!(at>=4&&at<=r.duration))throw Error('No lead-in '+match+' '+clock);
    const chapter=['lane','mid'].find(k=>clocks(r.page[k]).some(([v])=>v===clock));
    if(!chapter)throw Error('No written account '+match+' '+clock);
    return {match,clock,watch,after,chapter,at};
  });
  return {question,cuts:anchors,practice};
}

export function citedEvents(row,read,game){
  const {development:d,page,match}=row;
  const seconds=new Map(),key=i=>i==null?null:d.roster[i][0],self=key(row.seat);
  if(!self||page.match!==match||read&&read.match!==match)throw Error('Mismatched recording '+match);
  const add=(t,...values)=>{
    if(!Number.isFinite(t)||t<0)return;
    const sec=Math.floor(t);
    if(!seconds.has(sec))seconds.set(sec,new Map());
    const entry=[Math.round(t*10)/10,...values];
    seconds.get(sec).set(JSON.stringify(entry),entry);
  };
  for(const [s,k] of row.skills)add(s,'point',k);
  for(const [s,k] of d.orders??[])add(s,'buy','item_'+k);
  for(const [s,k] of row.held??[])add(s,'hold',k);
  for(const [s,k,,,u] of d.steps??[]){
    add(s,'hold','item_'+k);
    if(u)add(u[0],'use','item_'+k,u[2]??null);
  }
  for(const [s,k] of row.wards??[])add(s,'ward',k);
  for(const [s,k,x] of [...d.uses??[],...d.spells??[]])add(s,'cast',self,k,x??null);
  for(const [s,k,side,by] of d.towers??[])add(s,'structure',k,side,by??null);
  for(const [i,e] of (d.losses??[]).entries()){
    add(e.at,'death',key(e.killer),key(e.victim),i);
    for(const [s,j,k,x] of e.moves??[])add(s,'cast',key(j),k,key(x));
    if(e.farm)for(const a of e.farm.slice(0,2))add(a,'creep',key(e.victim));
  }
  for(const seg of d.after){
    for(const [s,k,side,by] of seg.objectives??[])add(s,'structure',k,side,by??null);
    for(const [s,h,v] of seg.encounters??[])add(s,'death',h,v,null);
    for(const [k,,[s,x]] of seg.casts??[])add(s,'cast',self,k,x??null);
    for(const [s,k] of seg.teleports??[])add(s,'cast',self,k,null);
  }
  for(const m of read?.moments??[])add(m.at,'cast',self,m.move.key,m.move.target??null);
  const cues={};
  for(const field of ['headline','lane','mid','test']){
    for(const [clock,sec,f] of clocks(page[field])){
      const exact=([t])=>Math.floor(t)===sec&&(f===null||Math.abs(t-sec-f)<1e-6);
      const list=[...(seconds.get(sec)?.values()??[])].filter(exact);
      // The summary records first item use and personal kills only. A
      // subsequent cast or a teammate's death needs its own raw row.
      if(!list.length&&game){
        for(const a of game.actions){
          if(!exact(a))continue;
          const [t,type,i,k,x]=a;
          if(type==='death')list.push([t,'death',key(i),key(x),null]);
          else if(i===row.seat||x===row.seat)list.push([t,'cast',key(i),k,key(x)]);
        }
      }
      if(list.length===0)throw Error('Missing event '+self+' '+match+' '+field+' '+clock);
      if(game&&!game.frames[sec])throw Error('Missing team sample '+self+' '+match+' '+clock);
      cues[clock]=list.sort((a,b)=>a[0]-b[0]).filter((e,_,a)=>!(e[1]==='cast'&&e[2]===self&&
        a.some(u=>u[0]===e[0]&&u[1]==='use'&&u[2]===e[3])));
    }
  }
  return cues;
}
