// Positions are whole-second measurements. Shared renderer may interpolate
// movement only. Never interpolate HUD resources, hits, controls or distances.
const freeze=get('freeze')
let lens,engine,decoded
const living=point=>point?.length===6
const distance=(a,b)=>living(a)&&living(b)?Math.round(Math.hypot(a[0]-b[0],a[1]-b[1])):null
const asTime=s=>{const [m,v]=s.split(':');return 60*Number(m)+Number(v)}
function recordingFor(id){
  if(!scenes?.whole)return scenes?.games?.[id]
  if(decoded?.match===id)return decoded
  const file=get('game-'+id)
  if(!file)return
  const info=StudyStage.unpack(file)
  if(info.match===id&&info.snapshot===snapshot)decoded=info
  return decoded?.match===id?decoded:null
}
function releaseView(){
  if(lens)cancelAnimationFrame(lens.frame)
  engine?.dispose()
  engine=undefined
  lens=undefined
}
function openFreeze(token,drill,view){
  if(!/^\d{1,3}:[0-5]\d(?:\.\d)?$/.test(token))return
  const r=current.rows[selected],g=recordingFor(r.match)
  const seconds=asTime(token),sec=Math.floor(seconds)
  if(!g||!g.frames[sec]||seconds>g.end)return
  const timed=Object.values(r.cues??{}).flat().filter(e=>e[0]===seconds)
  const links=r.cues?.[token]??r.cues?.[token.replace(/^0(?=\d:)/,'')]??
    timed.filter((e,i,a)=>i===a.findIndex(u=>JSON.stringify(u)===JSON.stringify(e)))
  if(!scenes.whole&&!links.length)return
  const origin=drill!=null?current.clinic.cuts[drill].at:token.includes('.')?seconds:links[0]?.[0]??seconds
  releaseView()
  const focus=Number.isInteger(view)&&g.keys[view]?view:r.seat
  lens={r,g,token,sec,origin,now:origin,j:focus,originSeat:focus,fromRoll:view!=null,offset:0,wide:false,all:false,
    depth:true,rate:1,links,playing:false,low:scenes.whole?0:Math.max(0,sec-4),
    high:scenes.whole?g.end:Math.min(g.end,sec+4.9)}
  if(drill!=null){
    lens.drill=drill
    lens.waiting=true
    lens.now=sec-3
    lens.offset=-3
  }
  drawFreeze()
  freeze.scrollTop=0
  if(lens.waiting)get('cf-resume')?.focus({preventScroll:true})
  const suffix=lens.waiting?'/practice':lens.fromRoll?'/seat-'+focus:''
  try{history.replaceState(null,'','#'+current.hero+'/'+r.match+'/'+chapter+'/'+token+suffix)}catch{}
}
function eventWords([,type,a,b,c]){
  const recipient=who=>who?' → '+name(who):''
  switch(type){
    case 'hold':return '首次持有 '+name(a)
    case 'buy':return '购买 '+name(a)
    case 'use':return '首次使用 '+name(a)+recipient(b)
    case 'ward':return '放置 '+(a==='o'?'假眼':a==='s'?'真眼':'守卫')
    case 'point':return '记录到加点 '+name(a)
    case 'creep':return name(a)+' 兵线正补'
    case 'structure':return b?((b==='ally'?'己方':'对方')+' '+esc(objectiveName(a))+' 倒下'):
      (c?c==='ally'?'己方拿下 ':'对方拿下 ':'归属不明 ')+esc(objectiveName(a))
    case 'death':return a&&a!==b?name(a)+' 击杀 '+name(b):name(b)+' 阵亡'
    case 'cast':return name(a)+' · '+name(b)+recipient(c)
    default:return '—'
  }
}
function waveRow(){
  const {g,r,now}=lens
  const row=g.fronts?.[Math.floor(now)]
  if(!row)return []
  return g.teams[r.seat]===2?row:row.map((_,i)=>row[i^1])
}
function waveLegend(){
  const wave=waveRow()
  const count=v=>v===0?'0':n(v?.[2])
  return '<b>兵线</b>'+['上','中','下'].map((lane,j)=>'<span>'+lane+
    ' <b class="win">'+count(wave[j*2])+'</b> / <b class="lose">'+count(wave[j*2+1])+'</b></span>').join('')
}
const farmKind={l:'兵线正补',d:'反补',n:'野怪',u:'兵线归属待定'}
function farmActions(){
  const {g,now,j,low,high}=lens
  const rows=g.farm?.filter(r=>r[1]===j&&r[0]>=low&&r[0]<=high)
  if(!rows?.length)return
  const before=rows.findLast(r=>r[0]<=now)
  const after=rows.find(r=>r[0]>now)
  const button=(a,k)=>a?'<button data-seek="'+a[0]+'" title="补刀记录 #'+a[3]+'"><small>'+k+'</small><b>'+
    t(a[0],true)+'</b> '+farmKind[a[2]]+'</button>':'<span>—</span>'
  return '<b>'+name(g.keys[j])+'</b>'+button(before,'此前最近')+button(after,'随后第一条')
}
function harvest(){
  get('cf-waves').innerHTML=waveLegend()
  get('cf-waves').setAttribute('aria-pressed',String(!lens.hideWaves))
  const text=lens.waiting?'':farmActions()
  if(lens.farm!==text){
    get('cf-farm').innerHTML=text??''
    lens.farm=text
  }
}
function mapMarks(x,y){
  const {g,now,r}=lens
  const color=ally=>ally?'#006556':'#ab381b'
  const sw=g.teams[r.seat]===2
  const arrows=lens.hideWaves?'':waveRow().map((point,i)=>{
    if(!point)return ''
    const rear=i%2===0
    return '<g transform="translate('+x(point[0])+' '+y(point[1])+') rotate('+(sw===rear?45:225)+')" fill="none">'+
      '<path d="M-6 6L0 0L6 6 M-6 11L0 5L6 11" stroke="white" stroke-width="4.5"/>'+
      '<path d="M-6 6L0 0L6 6 M-6 11L0 5L6 11" stroke="'+color(rear)+'" stroke-width="2.5"/></g>'
  }).join('')
  const eyes=g.wards?.flatMap(([a,b,team,k,u,v])=>{
    if(a>now||!(b==null||b===a?now===a:now<b))return []
    return ['<g transform="translate('+x(u)+' '+y(v)+')"><ellipse rx="6" ry="4" fill="white" stroke="'+color(team===g.teams[r.seat])+'" stroke-width="1.8"/>'+
      '<circle r="2.5" fill="'+(k==='o'?'#be8527':'#1e64ba')+'"/></g>']
  }).join('')??''
  return arrows+eyes
}
function locations(d,series,focal,wide,previous){
  const at=series[focal],full=wide||!living(at)
  const scale=full?20100:3600,unit=370/scale
  const x=u=>196+(u-(full?0:at[0]))*unit,y=v=>173-(v-(full?0:at[1]))*unit
  const here=series.flatMap((p,i)=>{
    if(!living(p))return []
    const a=x(p[0]),b=y(p[1])
    return a>7&&a<385&&b>7&&b<339?[[i,a,b]]:[]
  })
  const grid=full?3000:500
  const lines=Array.from({length:49},(_,i)=>(i-24)*grid)
  const backdrop=lines.map(q=>'<path d="M'+x(q)+' 0V346M0 '+y(q)+'H392" stroke="#d8e4d9" stroke-width=".6"/>').join('')
  const colors=i=>member(d,i)?'#006556':'#ab381b'
  // Draw the previous observations as dots, never a straight line through
  // buildings or between the ends of a blink.
  const trail=here.map(([i])=>previous.map((sample,k)=>{
    const p=sample?.[i]
    return living(p)?'<circle cx="'+x(p[0])+'" cy="'+y(p[1])+'" r="'+(k+2)+'" fill="'+colors(i)+'" opacity="'+(.16+k*.16)+'"/>':''
  }).join('')).join('')
  // Reserve room for every marker before placing names. Anchor the label
  // with a leader so that heroes on top of each other remain distinct.
  const used=here.map(([,a,b])=>[a-6,b-6,a+6,b+6])
  const overlap=([l,t,r,b])=>used.some(([x,y,u,v])=>l<u&&r>x&&t<v&&b>y)
  const labels=here.map(([i,a,b])=>{
    const title=heroName(d,i),w=Math.min(130,26+title.length*12)
    for(let ring=0;ring<=20;ring++)for(const side of [a>196?-1:1,a>196?1:-1])for(const dy of ring?[ring*14,-ring*14]:[0]){
      const l=Math.max(4,Math.min(388-w,a+(side===1?12:-w-12))),top=Math.max(4,Math.min(321,b-10+dy))
      const bounds=[l-2,top-2,l+w+2,top+22]
      if(overlap(bounds))continue
      used.push(bounds)
      const color=colors(i),ink=i===focal?'white':color
      return '<path d="M'+a+' '+b+' L'+(side===1?l:l+w)+' '+(top+10)+'" stroke="'+color+'" opacity=".7"/>'+
        '<rect x="'+l+'" y="'+top+'" rx="3" width="'+w+'" height="20" fill="'+(i===focal?color:'#fffffc')+'" stroke="'+color+'"/>'+
        '<text x="'+(l+6)+'" y="'+(top+14)+'" fill="'+ink+'" font-size="12" font-weight="600">'+(i+1)+' '+title+'</text>'
    }
    return ''
  }).join('')
  const dots=here.map(([i,a,b])=>'<circle cx="'+a+'" cy="'+b+'" r="'+(i===focal?6:4)+'" stroke="white" fill="'+colors(i)+'"/>').join('')
  return '<svg viewBox="0 0 392 346" role="img" aria-label="十人相对位置，'+(full?'全图':'以'+heroName(d,focal)+'为中心')+'">'+backdrop+trail+mapMarks(x,y)+labels+dots+'</svg>'+
    '<small>'+ (full?'全图':'局部')+' · 上北下南 · 每格 '+n(grid)+' 码 · 绿为本方，红为对方'+(previous.length?' · 淡点为此前站位':'')+'</small>'
}
function bodyList(d,series,j){
  const chars=series.map((p,i)=>{
    const a=living(p),health=a&&p[3]>0&&p[2]!=null?Math.min(100,Math.max(0,p[2]/p[3]*100)):null
    const bar=health==null?'':'<i style="width:'+health+'%"></i>'
    const text=p?.[0]==='dead'?'阵亡':a?n(p[2])+' / '+n(p[3]):['arc_warden','meepo'].includes(d.roster[i][0])?'分身未区分':'未定位'
    return '<button data-focal="'+i+'" aria-pressed="'+(i===j)+'"'+(!a?' disabled':'')+'>'+
      '<span class="'+(member(d,i)?'win':'lose')+'">'+(i+1)+'　'+heroName(d,i)+'</span><span>'+bar+'<b>'+text+'</b></span>'+
      '<span>'+n(a?p[4]:null)+'</span><span>'+(i===j&&a?'中心':n(distance(series[j],p)))+'</span></button>'
  })
  return '<div class="cf-bodies"><div><span>选英雄测距</span><span>生命</span><span>魔法</span><span>距离</span></div>'+chars.join('')+'</div>'
}
function hitPanel(d,involved){
  const {g,sec,offset,all}=lens,now=sec+offset
  if(!g.damage)return '<small>缺少英雄伤害记录。</small>'
  const hits=g.damage.filter(([s,a,b])=>s>=sec-4&&s<=sec+4&&(all||involved.has(a)||involved.has(b)))
  const tick=hits.filter(([s])=>s===now).sort((a,b)=>b[4]-a[4])
  const scale=Math.max(1,...hits.map(h=>h[4]))
  const entry=([s,a,b,k,value,id],full)=>'<div class="cf-hit '+(s===now?'cf-selected':'')+'">'+
    '<time>'+t(s)+'</time><span>'+clockHero(d,a)+' → '+clockHero(d,b)+'</span><span>'+(k?name(k):'未标技能')+
    (full?'<small> #'+id+'</small>':'')+'</span><b><i style="width:'+(100*value/scale)+'%"></i>'+n(value)+'</b></div>'
  return '<div class="cf-damage"><div class="row"><b>英雄间伤害</b><small>'+t(now)+' · '+(all?'全图':'附近')+'</small></div>'+
    (tick.length?tick.slice(0,3).map(h=>entry(h,false)).join(''):'<small>当秒未查到匹配的伤害记录。</small>')+
    (hits.length?'<details class="cf-more"'+(lens.more?' open':'')+'><summary>'+(tick.length>3?'本秒另有 '+(tick.length-3)+' 条 · ':'')+
      '查看前后四秒的 '+hits.length+' 条记录</summary>'+
      '<small>按来源、目标和技能逐秒汇总。技能名来自伤害日志，不能把同秒的施法和伤害逐次配对。编号为伤害日志行号。</small>'+
      hits.map(h=>entry(h,true)).join('')+'</details>':'')+'</div>'
}
function clockTabs(){
  const {g,sec,offset,low,high}=lens
  return scenes.offsets.map(v=>'<button data-offset="'+v+'" aria-pressed="'+(offset===v)+'" aria-label="'+t(sec+v)+'"'+
    (sec+v>=low&&sec+v<=high&&g.frames[sec+v]?'':' disabled')+'>'+
    (v===0?(sec===Math.floor(lens.origin)?'原点':'当秒'):(v>0?'+':'')+v+'s')+'</button>').join('')
}
function captions(){
  const {links,r,origin,g,originSeat}=lens
  if(lens.fromRoll&&g.summary)return contextCaption(g,originSeat,origin)
  const entries=links.length?links.filter(e=>e[0]===origin):[]
  if(!entries.length){
    for(const [s,k] of r.skills)if(s===origin)entries.push([s,'point',k])
    for(const [s,k] of r.development.orders??[])if(s===origin)entries.push([s,'buy','item_'+k])
    for(const [s,k] of r.held??[])if(s===origin)entries.push([s,'hold',k])
    for(const [s,type,a,key,b] of g.actions){
      if(s!==origin||a!==r.seat&&b!==r.seat)continue
      entries.push(type==='death'?[s,'death',g.keys[a],g.keys[b]]:[s,'cast',g.keys[a],key,g.keys[b]])
    }
  }
  const chosen=entries.length?entries.map(e=>'<span><time>'+t(e[0],true)+'</time> '+eventWords(e)+'</span>').join(''):
    '<span><time>'+t(origin,true)+'</time> '+name(g.keys[r.seat])+' · 站位与操作</span>'
  const others=links.filter(e=>e[0]!==origin)
  return chosen+(others.length?'<details class="cf-same"><summary>同一秒还有 '+others.length+' 条</summary>'+
    others.map(e=>'<button data-study="'+e[0]+'">'+t(e[0],true)+'　'+eventWords(e)+'</button>').join('')+'</details>':'')
}
function notesAtAnchor(){
  const {r,origin,token}=lens
  if(!r.page||!r.cues)return ''
  const texts=[r.page.lane,r.page.mid,r.page.test]
  const reference=token.replace(/^0(?=\d:)/,'')
  const candidates=texts.flatMap(s=>s.split(/(?<=[。？！])/))
  const line=candidates.find(s=>[...s.matchAll(/\d+:\d\d(?:\.\d+)?/g)].some(([k])=>
    k===reference||r.cues[k]?.some(e=>e[0]===origin)))
  const relevant=line?'<p>'+esc(line)+'</p>':''
  const lesson=line===r.page.test?'':box('换你来打，先看什么？','<p>'+esc(r.page.test)+'</p>')
  const list=new Set(Object.values(r.cues).flat().map(e=>e[0]))
  const steps=[...list].sort((a,b)=>a-b).map(s=>
    '<button data-study="'+s+'" aria-pressed="'+(origin===s)+'">'+t(s,true)+'</button>').join('')
  return '<div class="cf-reader"><strong>跟着看 · '+esc(r.page.headline)+'</strong>'+relevant+
    '<div class="cf-cuts">'+steps+'</div>'+lesson+'</div>'
}
function activity(d){
  const {r,g,sec,j,now,all}=lens
  // The list includes other heroes sampled within 1,800 units. This is
  // proximity, not participation, fog of war or proof that help was possible.
  const involved=new Set([j,r.seat])
  for(const step of scenes.offsets){
    const sample=g.frames[sec+step]
    sample?.forEach((point,i)=>{
      const gap=distance(point,sample[j])
      if(gap!=null&&gap<=1800)involved.add(i)
    })
  }
  const list=g.actions.filter(([s])=>s>=sec-4&&s<sec+5)
  const actions=list.filter(([s,k,a,key,b])=>all||
    (involved.has(a)||involved.has(b)||Math.floor(s)===sec)&&!/^invoker_(wex|quas|exort|invoke)$/.test(key)
  ).map(([s,k,a,key,b,ref])=>{
    const who=a==null?'来源不明':clockHero(d,a)
    const label=k==='death'?(a===b?'阵亡记录':'击杀 '+heroName(d,b)):name(key)+(b==null?'':' → '+heroName(d,b))
    const ident=k==='death'?'阵亡':k==='cast'?'技能':'物品'
    return '<div class="'+(Math.floor(s)===Math.floor(now)?'cf-selected':'')+'"><button class="cp-cue" data-seek="'+s+'" data-ref="log:'+k+':'+ref+'">'+
      t(s,true)+'</button><span>'+who+'</span><span>'+label+'</span><small>'+ident+' #'+ref+'</small></div>'
  }).join('')
  get('cf-actions').innerHTML=actions||'<small>没有符合条件的操作或阵亡记录。</small>'
  get('cf-hits').innerHTML=hitPanel(d,involved)
  get('cf-scope').textContent=all?'全图':'附近'
  get('cf-filter').hidden=all
  get('cf-logs').textContent=all?'只看附近':'全图记录'
}
const conditionsZh={stunned:'眩晕',feared:'恐惧',hexed:'妖术',rooted:'缠绕',silenced:'沉默',taunted:'嘲讽',slept:'睡眠',nightmared:'噩梦',debuff_immune:'减益免疫'}
function inventory(){
  const {g,now,j}=lens
  const loadout=g.windows?.[j]
  const at=([s,z])=>s<=now&&now<z
  const gear=loadout?.items?.filter(at).map(([,,k])=>'<span>'+withArt(k)+'</span>').join('')
  const control=loadout?.controls?.filter(at).map(([,,k])=>'<em>'+esc(conditionsZh[k]??k)+'</em>').join('')
  const skills=levelsSeen(g,j,now)
  const label='<b>'+name(g.keys[j])+'</b>'+(control||'')+(gear||'<small>持有情况不明</small>')+skills
  if(label!==lens.gear){
    get('cf-gear').innerHTML=label
    lens.gear=label
  }
}
function chooseFocal(i){
  if(!lens||!Number.isInteger(i)||!lens.g.keys[i])return
  lens.j=i
  lens.wide=false
  updateFrame(true)
}
function flat(){
  const {r,g,j,now,wide,points}=lens,sec=Math.floor(now)
  const prev=[-3,-2,-1].map(v=>g.frames[sec+v]).filter(Boolean)
  get('cf-picture').innerHTML=locations(r.development,points,j,wide,prev)
}
function picture(){
  const {r,g,depth,wide,now,j,playing,ref}=lens,space=get('cf-picture')
  if(!depth||wide){
    engine?.scene.remove()
    flat()
    return
  }
  if(!engine){
    const here=lens
    const lost=()=>{
      if(!lens||lens!==here)return
      lens.failed=true
      lens.depth=false
      engine?.dispose()
      engine=undefined
      space.replaceChildren()
      updateFrame(true)
    }
    space.replaceChildren()
    try{
      engine=StudyStage.build(space,{game:g,id:r.match,seat:r.seat,
        names:Object.fromEntries(g.keys.map(k=>[k,HERO(k)?.name??k])),
        art:g.keys.map(k=>HERO(k)?.figure?'data:image/webp;base64,'+HERO(k).figure:null),
        lost,select:chooseFocal})
    }catch(e){lost();return}
  }else if(!space.contains(engine.scene))space.replaceChildren(engine.scene)
  return engine.update(now,j,playing,ref,!lens.hideWaves)
}
function setAnchor(s){
  lens.sec=Math.floor(s)
  get('cf-offsets').innerHTML=clockTabs()
}
function nextMove(){
  const {g,now,j,high}=lens
  return g.actions.find(([s,k,a,key,b])=>s>now+.04&&s<=high&&
    (a===j||b===j)&&!/^invoker_(quas|wex|exort|invoke)$/.test(key))
}
function setControls(){
  const {playing,depth,wide,failed,rate,now,low,high}=lens
  const switching=get('cf-views')
  switching.querySelector('[data-depth]').disabled=!!failed
  switching.querySelector('[data-depth]').setAttribute('aria-pressed',String(depth&&!wide))
  switching.querySelector('[data-flat]').setAttribute('aria-pressed',String(!depth&&!wide))
  switching.querySelector('[data-wide]').setAttribute('aria-pressed',String(wide))
  get('cf-zoom').hidden=!depth||wide
  get('cf-legend').textContent=failed?'当前设备无法显示 3D，已切换到俯视图。':
    (depth&&!wide?'拖动旋转，点英雄跟随。位置按秒采样，连续移动有插值。指示线仅表示记录中的目标。':'俯视图按整秒显示站位。')
  get('cf-play').textContent=playing?'Ⅱ 暂停':now>=high?'↺ 重播':'▶ 播放'
  get('cf-rate').textContent=rate+'×'
  get('cf-seek').value=now
  get('cf-now').textContent=t(now,true)
  get('cf-rewind').disabled=lens.origin<=low
  if(!playing&&!lens.waiting)get('cf-next').disabled=!nextMove()
  if(lens.waiting)get('cf-resume').textContent=playing?'Ⅱ　暂停':'▶　看他怎么打'
}
function updateFrame(force=false){
  const {r,g,sec,now,j,playing}=lens,d=r.development,tick=Math.floor(now)
  const moved=lens.tick!==tick
  if(!g.frames[tick])return
  if(moved)lens.deathRows=g.actions.filter(([s,k])=>k==='death'&&s>=tick&&s<tick+1)
  const deaths=lens.deathRows.filter(([s])=>s<=now)
  const changed=moved||force||deaths.length!==lens.deaths
  if(changed){
    lens.more=freeze.querySelector('.cf-more')?.open??lens.more
    if(tick>sec+4||tick<sec-4)setAnchor(tick)
    lens.offset=tick-lens.sec
    lens.tick=tick
    lens.deaths=deaths.length
    const dead=new Set(deaths.map(a=>a[4]))
    lens.points=g.frames[tick].map((p,i)=>dead.has(i)?['dead']:p)
    for(const btn of get('cf-offsets').children)btn.setAttribute('aria-pressed',String(+btn.dataset.offset===lens.offset))
    get('cf-lineup').innerHTML=bodyList(d,lens.points,j)
    get('cf-sample').textContent='站位采样　'+t(tick)
    if(!lens.waiting)activity(d)
  }
  if(!playing||force)setControls()
  else {
    get('cf-seek').value=now
    get('cf-now').textContent=t(now,true)
  }
  inventory()
  if(changed||g.farm&&lens.tenth!==Math.floor(now*10)){
    lens.tenth=Math.floor(now*10)
    harvest()
  }
  const cue=(lens.depth&&!lens.wide||changed)?picture():null
  const fall=deaths.findLast(e=>e[4]===j||e[2]===j)??deaths.at(-1)
  const msg=fall?t(fall[0],true)+' '+eventWords([fall[0],'death',g.keys[fall[2]],g.keys[fall[4]]]):
    cue?t(cue.t,true)+' '+eventWords([cue.t,'cast',g.keys[cue.actor],cue.key,g.keys[cue.target]]):
    lens.stop===lens.origin?'回放中 · 到原点暂停':lens.now===lens.origin?'已到原点 · 可从前四秒回看':'跟随 '+name(g.keys[j])
  if(msg!==lens.caption){get('cf-readout').innerHTML=msg;lens.caption=msg}
}
function stop(){
  cancelAnimationFrame(lens.frame)
  lens.playing=false
  lens.stop=undefined
}
function moveTo(pos,reset=false,ref){
  stop()
  lens.now=Math.min(lens.waiting?lens.origin:lens.high,Math.max(lens.low,Number(pos)))
  if(lens.waiting&&lens.now>=lens.origin){
    lens.waiting=false
    lens.caption=lens.farm=lens.gear=null
    lens.tick=undefined
    drawFreeze()
    get('cf-revealed')?.focus({preventScroll:true})
    return
  }
  if(reset)setAnchor(lens.now)
  lens.ref=ref
  updateFrame(true)
}
function play(until){
  const here=lens
  lens.stop=until
  lens.ref=undefined
  lens.playing=true
  get('cf-next').disabled=false
  setControls()
  let prior=performance.now()
  function step(ts){
    if(here!==lens||!lens.playing||!freeze.open)return
    if(ts-prior>=32){
      lens.now=Math.min(until,lens.now+Math.min(.25,(ts-prior)/1000)*lens.rate)
      prior=ts
      if(lens.now>=until){moveTo(until);return}
      updateFrame()
    }
    lens.frame=requestAnimationFrame(step)
  }
  lens.frame=requestAnimationFrame(step)
}
function drillPrompt(){
  const {drill,waiting,origin}=lens
  if(drill==null)return ''
  const c=current.clinic
  const cut=c.cuts[drill]
  const pick=drill===2?'<button data-recap>三局放一起看　›</button>':
    '<button data-drill="'+(drill+1)+'">看下一局　›</button>'
  if(waiting)return '<div class="cf-prompt"><div><b>第 '+(drill+1)+' / 3 局　'+esc(c.question)+'</b>'+
    '<span>'+esc(cut.watch)+'</span></div><div><button id="cf-resume" data-resume>▶　看他怎么打</button>'+
    '<button data-reveal>直接看讲解</button></div></div>'
  return '<div class="cf-prompt"><div id="cf-revealed" tabindex="-1"><b>第 '+(drill+1)+' / 3 局　'+esc(c.question)+'</b>'+
    '<span>'+esc(cut.after)+'</span></div><div>'+pick+'<button data-drill="'+drill+'">再看一次</button></div></div>'
}
function drawFreeze(){
  const {r,g,origin,low,high}=lens
  freeze.toggleAttribute('data-prompt',!!lens.waiting)
  freeze.innerHTML='<div class="cf-top row"><h3 id="freeze-heading">'+name(g.keys[lens.originSeat])+'　'+(lens.waiting?'出手前':t(origin))+'</h3><small>#'+r.match+
    '</small><button data-close="1" autofocus>关闭　×</button></div><div class="cf-content">'+drillPrompt()+'<div class="cf-captions">'+(lens.waiting?'':captions())+'</div>'+
    '<div class="row cf-nav"><b id="cf-sample"></b><div id="cf-views"><button data-depth>3D</button><button data-flat>俯视</button>'+
    '<button data-wide>全图</button></div><button class="link" id="cf-logs" data-logs></button></div>'+
    '<div id="cf-offsets" class="tabs">'+(lens.waiting?'':clockTabs())+'</div><div class="cf-sides"><div>'+
    '<div class="cf-view"><div id="cf-picture"></div><div id="cf-zoom"><button data-zoom="1.25" aria-label="放大">＋</button>'+
    '<button data-zoom=".8" aria-label="缩小">−</button><button data-zoom="0">复位</button></div></div>'+
    '<div id="cf-readout"></div><div class="cf-run"><button id="cf-play" data-play></button>'+
    '<time id="cf-now"></time><input type="range" min="'+low+'" max="'+high+'" step=".1" id="cf-seek" aria-label="回放进度">'+
    '<time>'+t(high)+'</time><button id="cf-rate" data-rate></button></div>'+
    '<div class="cf-tools"><button id="cf-rewind" data-rewind>从前 4 秒看</button><button data-origin>回到 '+t(origin,true)+'</button>'+
    '<button id="cf-next" data-next>下个动作 ›</button></div>'+
    '<small id="cf-legend"></small><div class="cf-econ"><button data-waves id="cf-waves"'+(g.fronts?'':' hidden')+'></button>'+
    '<details><summary>读法</summary><small>双箭头是最前一组兵的位置，数字是整条路存活的小兵数，绿为我方，红为对方。逐条记录包含英雄与幻象，可能漏掉召唤物补刀。仅凭时间无法定位小兵。</small></details></div>'+
    '<div id="cf-farm"></div><div id="cf-hits"></div></div><div><div id="cf-lineup"></div><div id="cf-gear"></div>'+
    '<small>按类型列出此时记录到的装备。生命、魔法和距离取整秒采样。无法区分分身时不标位置，距离不能证明视野。</small>'+(lens.waiting||lens.originSeat!==r.seat?'':notesAtAnchor())+'</div></div>'+
    '<div class="row cp-heading"><b>操作与阵亡 · 前后四秒</b><small id="cf-scope"></small></div>'+
    '<small id="cf-filter">选中英雄、本人、采样中曾距中心 1,800 码以内的英雄及引用当秒。已收起卡尔切球和切技能。</small>'+
    '<div class="cf-events" id="cf-actions"></div>'+
    '<small>动作保留到 0.1 秒，同一时刻不区分先后。施法不保证命中，未标对象包括对地、非英雄和目标未知的情况。分身可能产生同秒多条记录。</small></div>'
  if(!freeze.open)freeze.showModal()
  get('cf-seek').oninput=e=>moveTo(e.target.value,true)
  updateFrame(true)
}
freeze.addEventListener('click',e=>{
  if(e.target===freeze){freeze.close();return}
  const btn=e.target.closest('button')
  if(!btn||!lens)return
  const f=btn.dataset
  if(f.close){freeze.close();return}
  if(f.drill!=null){openDrill(+f.drill);return}
  if(f.recap!=null){
    freeze.close()
    const panel=document.querySelector('.cp-compare')
    if(panel){
      panel.open=true
      panel.querySelector('summary').focus({preventScroll:true})
      panel.scrollIntoView({block:'start'})
    }
    return
  }
  if(f.resume!=null){
    if(lens.playing)moveTo(lens.now)
    else if(matchMedia('(prefers-reduced-motion: reduce)').matches)moveTo(lens.origin)
    else play(lens.origin)
    return
  }
  if(f.reveal!=null){moveTo(lens.origin);return}
  if(f.study!=null){
    // Same game and same perspective. Keep the WebGL context and camera.
    const when=Number(f.study)
    const links=Object.values(lens.r.cues).flat().filter(e=>e[0]===when)
    if(!links.length)return
    stop()
    lens.drill=undefined
    lens.fromRoll=false
    lens.now=when
    lens.origin=when
    lens.sec=Math.floor(when)
    lens.offset=0
    lens.ref=undefined
    lens.links=links.filter((e,i,a)=>i===a.findIndex(u=>JSON.stringify(u)===JSON.stringify(e)))
    lens.token=t(when,true)
    lens.low=scenes.whole?0:Math.max(0,lens.sec-4)
    lens.high=scenes.whole?lens.g.end:Math.min(lens.g.end,lens.sec+4.9)
    lens.farm=null
    lens.gear=null
    lens.caption=null
    drawFreeze()
    freeze.scrollTop=0
    try{history.replaceState(null,'','#'+current.hero+'/'+lens.r.match+'/'+chapter+'/'+lens.token)}catch{}
    return
  }
  const pos=freeze.scrollTop
  if(f.play!=null){
    if(lens.playing)moveTo(lens.now)
    else {
      if(lens.now>=lens.high)moveTo(lens.low,true)
      play(lens.high)
    }
  }else if(f.rate!=null){
    lens.rate=lens.rate===1?2:lens.rate===2 ? .5 : 1
    setControls()
  }else if(f.rewind!=null){
    moveTo(lens.origin-4)
    setAnchor(lens.origin)
    updateFrame(true)
    play(lens.origin)
  }else if(f.origin!=null)moveTo(lens.origin,true)
  else if(f.next!=null){
    const next=nextMove()
    if(next)moveTo(next[0],true,'log:'+next[1]+':'+next[5])
  }else if(f.zoom!=null)engine?.zoom(+f.zoom)
  else if(f.offset!=null)moveTo(+f.offset?lens.sec+Number(f.offset):
    (lens.sec===Math.floor(lens.origin)?lens.origin:lens.sec))
  else if(f.seek!=null)moveTo(+f.seek,false,f.ref)
  else if(f.focal!=null)chooseFocal(+f.focal)
  else {
    if(f.waves!=null)lens.hideWaves=!lens.hideWaves
    if(f.logs!=null)lens.all=!lens.all
    if(f.wide!=null)lens.wide=true
    if(f.flat!=null||f.depth!=null){lens.wide=false;lens.depth=f.depth!=null}
    updateFrame(true)
  }
  const key=Object.keys(f)[0]
  if(key&&!btn.isConnected)freeze.querySelector('[data-'+key+'="'+f[key]+'"]')?.focus({preventScroll:true})
  freeze.scrollTop=f.seek!=null?0:pos
})
freeze.addEventListener('keydown',e=>{
  if(e.key===' '&&!['BUTTON','INPUT','SUMMARY'].includes(e.target.tagName)){
    e.preventDefault()
    get(lens.waiting?'cf-resume':'cf-play').click()
  }
})
document.addEventListener('visibilitychange',()=>{
  if(document.hidden&&lens?.playing)moveTo(lens.now)
})

freeze.addEventListener('close',()=>{
  if(freeze.open)return
  const addr=addressParts()
  const same=addr[3]&&addr[1]===String(lens?.r.match)&&current?.rows[selected].match===lens?.r.match
  if(same){
    if(get('hs-end')?.open)markTen()
    else mark()
  }
  if(same&&lens?.drill!=null&&!document.querySelector('.cp-compare')?.open){
    get('panel').querySelector('.cp-practice button')?.focus({preventScroll:true})
  }
  releaseView()
  freeze.replaceChildren()
})
