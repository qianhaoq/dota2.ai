// Retrospective reader only. Context seats never become additional studies.
const tiles=new Set(get('tiles')?.textContent.split(' ')??[])
const tileKey=k=>k?.startsWith('item_recipe_')?'item_recipe':k
const tile=(k,placeholder=false)=>{
  if(k===null||k==='')return '<i class="hs-icon hs-missing" title="'+(k===''?'空位':'未记录')+'">'+(k===''?'':'?')+'</i>'
  const icon=tileKey(k),available=tiles.has(icon)
  if(!available&&!placeholder)return ''
  const label=name(k)
  return '<i class="hs-icon'+(k.startsWith('item_')?'':' hs-skill')+'" data-icon="'+esc(icon)+'" title="'+label+'" aria-label="'+label+
    '" role="img">'+(available?'':label.slice(0,2))+'</i>'
}
const withArt=k=>tile(k)+name(k)
const itemId=k=>k?'item_'+k:k
function contextCaption(g,j,origin){
  const seat=g.summary[j],notes=[]
  for(const [s,k,lv] of seat.skills??[])if(s===origin)notes.push('记录到加点 '+withArt(k)+(lv?' '+lv+' 级':''))
  for(const [s,k] of seat.buys??[])if(s===origin)notes.push('购买 '+withArt(itemId(k)))
  for(const [s,k] of seat.uses??[])if(s===origin)notes.push('使用 '+withArt(k))
  for(const [s,,,k,,,by] of g.wards??[])if(by===j&&s===origin)notes.push('放置 '+(k==='o'?'假眼':'真眼'))
  for(const [s,type] of seat.removed??[])if(s===origin)notes.push('排掉 '+(type==='o'?'假眼':'真眼'))
  for(const [s,,k] of g.windows?.[j]?.items??[])if(s===origin)notes.push('记录到持有 '+withArt(k))
  return '<span><time>'+t(origin,true)+'</time> '+name(seat.hero)+' · '+(notes.join('　')||'站位与操作')+'</span>'
}
function levelsSeen(g,i,now){
  const points=g.summary?.[i]?.skills
  if(!points)return ''
  const latest=new Map()
  for(const [s,k,lv,,kind] of points){
    if(s>now||kind==='talent'||!Number.isFinite(lv))continue
    latest.set(k,lv)
  }
  if(!latest.size)return ''
  return '<div class="hs-ranks"><small>已见加点</small>'+[...latest].map(([k,lv])=>
    '<b title="'+name(k)+' · '+lv+' 级">'+(tile(k)||name(k))+'<sup>'+lv+'</sup></b>').join('')+'</div>'
}
function tenFold(r){
  return scenes?.whole||scenes?.games?.[r.match]?.summary?
    '<details id="hs-end"><summary><b>十人战报</b><small>终局装备 · 加点 · 承伤 · 眼和雾</small></summary><div id="hs-sheet"></div></details>':''
}
function tenFace(k){
  const h=HERO(k)
  return h?.portrait?portrait(h):''
}
const totalBar=(amount,max,style)=>'<span class="hs-amount '+style+'">'+n(amount)+(Number.isFinite(amount)?
  '<i style="width:'+100*amount/max+'%"></i>':'')+'</span>'
function finalRoll(r,g){
  const d=r.development
  const max=Math.max(1,...g.summary.flatMap(s=>[s.damage??0,s.taken?.total??0]))
  function compact(j){
    const s=g.summary[j],k=s.hero
    const slots=s.gear.main.map(x=>tile(itemId(x),true)).join('')
    return '<details class="hs-row'+(j===r.seat?' hs-me':'')+'" data-slot="'+j+'"><summary>'+
      '<span class="hs-hero">'+tenFace(k)+'<span><b>'+name(k)+'</b><small>Lv.'+n(s.level)+(d.roster[j][2]?' · '+d.roster[j][2]+'号':'')+'</small></span></span>'+
      '<span class="hs-end-gear">'+slots+'<span class="hs-forest">'+tile(itemId(s.gear.neutral),true)+'</span></span>'+
      '<span class="hs-line"><span>'+s.kda.map(n).join(' / ')+'</span><span>'+n(s.net)+'</span>'+
      totalBar(s.damage,max,'hs-out')+totalBar(s.taken?.total,max,'hs-in')+'</span></summary>'+
      '<div class="hs-breakdown"></div></details>'
  }
  function team(ours){
    const list=g.keys.flatMap((_,j)=>member(d,j)===ours?[j]:[])
    return '<div class="hs-banner '+(ours?'win':'lose')+'"><b>'+(ours?'研究方':'对方')+'　'+(g.summary[list[0]].won?'胜':'负')+'</b>'+
      '<span>终局六格 · 中立</span><span class="hs-line"><span>击 / 死 / 助</span><span>净资产</span><span>输出</span><span>承伤</span></span></div>'+
      list.map(compact).join('')
  }
  return team(true)+team(false)+'<small>点英雄看明细。输出取结算英雄伤害，承伤按全局录像的受伤记录相加。两条共用刻度。位置为估计，入选场次按研究英雄单独统计。</small>'
}
function detailRoll(r,g,j){
  const s=g.summary[j],gear=s.gear
  const stamp=at=>scenes?.whole&&Number.isFinite(at)&&at>=0&&at<=g.end?
    '<button class="cp-cue" data-cue="'+t(at,true)+'" data-view="'+j+'" aria-haspopup="dialog">'+t(at,true)+'</button>':t(at,true)
  const entries=new Map()
  for(const [at,,key] of g.windows?.[j]?.items??[])if(!entries.has(key)&&at<=g.end)entries.set(key,at)
  const gearList=(title,items)=>'<div class="hs-hold"><small>'+title+'</small>'+
    items.map(k=>{
      if(k===null||k==='')return '<span class="hs-blank">'+(k===''?'空位':'未记录')+'</span>'
      const key=itemId(k)
      return '<span>'+withArt(key)+(entries.has(key)?' '+stamp(entries.get(key)):'')+'</span>'
    }).join('')+'</div>'
  const skills=s.skills?.map(([at,k,lv,heroLv,kind])=>'<span class="hs-point">'+
    (kind==='talent'?'✦':tile(k))+'<b>'+(heroLv==null?'':heroLv+' 级　')+name(k)+(lv?' '+lv:'')+'</b>'+stamp(at)+'</span>').join('')
  const placed=(g.wards??[]).filter(([at,,,type,,,by])=>by===j&&at<=g.end&&['o','s'].includes(type))
  const support=[
    ...(s.buys??[]).map(([at,k])=>[at,'买',itemId(k)]),
    ...placed.map(([at,,,type])=>[at,'放',type==='o'?'item_ward_observer':'item_ward_sentry']),
    ...(s.removed??[]).map(([at,type])=>[at,'排',type==='o'?'item_ward_observer':'item_ward_sentry']),
    ...(s.uses??[]).map(([at,k])=>[at,'用',k])
  ].sort((a,b)=>a[0]-b[0])
  const ledger=support.map(([at,what,k])=>'<span>'+stamp(at)+'　'+what+' '+withArt(k)+'</span>').join('')
  const source=s.taken?.sources?.map(([id,amt])=>{
    const h=all.find(v=>v.id===id)
    return h?'<span>'+tenFace(h.hero)+name(h.hero)+'　'+n(amt)+'</span>':''
  }).join('')
  const v=s.vision
  const counts=(rows,pos,type)=>n(rows?.filter(r=>r[pos]===type).length||null)
  const vision='<div class="hs-vision"><span>录像放置　假眼 '+counts(placed,3,'o')+' · 真眼 '+counts(placed,3,'s')+'</span>'+
    '<span>录像排掉　假眼 '+counts(s.removed,1,'o')+' · 真眼 '+counts(s.removed,1,'s')+'</span></div>'+
    (v.some(Number.isFinite)?'<small>结算另记　放置 '+n(v[0])+' / '+n(v[1])+'　排掉 '+n(v[2])+' / '+n(v[3])+'（假眼 / 真眼）</small>':'')
  return '<div class="hs-stats">'+[['建筑伤害',s.tower],['治疗',s.heal],['敌方英雄造成',s.taken?.enemy],['其余来源',s.taken?.other]]
    .map(([k,v])=>stat(k,n(v))).join('')+'</div>'+
    (source?'<div class="hs-from"><small>承伤来源</small>'+source+'</div>':'')+
    gearList('主栏',gear.main)+gearList('中立及附魔',[gear.neutral,gear.enchantment])+
    gearList('背包',gear.backpack)+'<small>时间为首次记录持有此类物品。点时间跟随该英雄，回放只显示当时已记录的物品种类。</small>'+
    '<h4>加点顺序</h4><div class="hs-points">'+(skills||'未记录')+'</div>'+
    '<small>技能旁是首次观测到该级的时间。同级多次升级、缺记录和留点都可能出现。</small>'+
    '<h4>辅助道具与眼位</h4>'+vision+
    '<div class="hs-support">'+(ledger||'未找到可展示的操作')+'</div>'+
    '<small>只统计能定位到此人的记录。放眼按同队唯一匹配的用眼时间归属，排眼按击杀记录。交接或记录缺失会影响两者对应。眼位不能证明谁看到了谁。</small>'
}
function fillTen(active){
  const box=get('hs-sheet'),r=current.rows[selected]
  if(!box)return
  const g=recordingFor(r.match)
  if(!g?.summary){box.textContent='没有完整的十人记录';return}
  if(!box.childElementCount)box.innerHTML=finalRoll(r,g)
  if(active?.dataset?.slot!=null){
    const target=active.querySelector('.hs-breakdown')
    if(target&&!target.childElementCount)target.innerHTML=detailRoll(r,g,Number(active.dataset.slot))
  }
}
function showTen(mode){
  const panel=get('hs-end')
  if(!panel)return
  panel.open=true
  fillTen()
  const line=/^\d$/.test(mode)?panel.querySelector('[data-slot="'+mode+'"]'):null
  if(line){line.open=true;fillTen(line)}
  const target=line||panel
  target.scrollIntoView({block:'start'})
}
get('panel').addEventListener('toggle',e=>{
  if(get('freeze').open||!e.target.isConnected)return
  if(e.target.id==='hs-end'){
    if(e.target.open){fillTen();markTen()}
    else mark()
  }
  if(e.target.matches('.hs-row')&&get('hs-end')?.open){
    if(e.target.open)fillTen(e.target)
    markTen(e.target.open?e.target.dataset.slot:undefined)
  }
},true)
function markTen(slot){
  const panel=get('hs-end')
  if(!panel?.open)return
  if(slot===undefined)slot=panel.querySelector('.hs-row[open]')?.dataset.slot
  try{history.replaceState(null,'','#'+current.hero+'/'+current.rows[selected].match+'/'+chapter+'/ten'+
    (slot===undefined?'':'/'+slot))}catch{}
}
