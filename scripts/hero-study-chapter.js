// This static reader shares the guide's clock formatter and escaped labels.
// Everything on the page is tied to the single selected recording.
let chapter='lane', puncture=null, windowIndex=0, laneMinute=null
const laneName=x=>['游走或换线','下路','中路','上路'][x??0]
const significant=x=>Number.isFinite(x)?(x>0?'+':'')+n(x):'—'
const ink=x=>x>0?'win':x<0?'lose':'muted'
const groupGold=g=>g?.every(Number.isFinite)?g.reduce((a,b)=>a+b,0):null
const heroName=(d,j)=>j==null?'来源不明':name(d.roster[j][0])
const member=(d,j)=>d.roster[j][1]==='ally'
const heroFace=(d,j,compact=false)=>{
  const [k,,role]=d.roster[j],hero=HERO(k)
  const image=hero?.portrait?portrait(hero):''
  return '<span class="cp-face '+(member(d,j)?'for':'vs')+'">'+image+(compact?'':'<b>'+name(k)+'</b>')+
    (role&&!compact?'<small>'+role+'号</small>':'')+'</span>'
}
const rowOf=(d,h)=>d.roster.findIndex(r=>r[0]===h)
function pairing(r,ally) {
  const d=r.development
  if(!d)return []
  const mapped=d.ledger.members.filter(i=>member(d,i)===ally)
  if(mapped.length)return mapped
  const joined=d.ledger.primary.flatMap((p,j)=>member(d,j)===ally&&p.near?.first!=null?[[j,p.near.seconds.reduce((a,b)=>a+(b||0),0)]]:[])
  return [...(ally?[r.seat]:[]),...joined.sort((a,b)=>b[1]-a[1]).slice(0,2).map(z=>z[0])]
}
const laneDelta=r=>r.development?.ledger.differential?.[9]??null
const verdict=r=>({'won big':'明显领先',won:'领先',even:'接近',lost:'落后','lost badly':'明显落后'})[r.development?.ledger.result]??'分路待定'
const opponents=r=>pairing(r,false).map(j=>heroName(r.development,j)).join('、')||'对手不明'
const scoreLine=r=>'<span class="'+ink(laneDelta(r))+'">'+(laneDelta(r)==null?'无稳定对位':'10 分钟 '+significant(laneDelta(r)))+'</span>'
function titles(h){
  return '<div class="choices opening">'+h.reads.map((read,i)=>{
    const row=of(read)
    return '<button data-choice="'+i+'" aria-pressed="'+(selected===h.rows.indexOf(row))+'"><div class="row"><b>0'+(i+1)+'　'+lane(row)+' · '+role(row)+'</b><span>终局'+result(row)+'</span></div>'+
      '<div class="act">'+(row.page?esc(row.page.headline):'对上'+opponents(row))+'</div>'+
      '<small>'+(row.development?.ledger.result?'对位　':'接触　')+opponents(row)+'</small><div class="row muted">'+scoreLine(row)+'<span>#'+row.match+'</span></div></button>'
  }).join('')+'</div>'
}
function faceoff(r) {
  const d=r.development
  const team=ally=>'<div>'+pairing(r,ally).map(j=>heroFace(d,j)).join('')+'</div>'
  const uneven=d.ledger.result&&pairing(r,true).length!==pairing(r,false).length
  return '<div class="cp-faceoff">'+team(true)+'<b>对</b>'+team(false)+'</div>'+
    (d.ledger.result?uneven?'<small>两边固定分路人数不同。下方金额比较两组英雄，包括转线收入，不能由总差推断个人输赢。</small>':'':
      '<small>没有稳定对位。这里只列本人和近距离接触较长的英雄，详细记录见下方。未给这条线判胜负。</small>')+swapSide(r)
}
function swapSide(r){
  const d=r.development
  const lane=d.ledger.members
  const buttons=d.roster.flatMap(([key,side],j)=>{
    const target=HERO(key)
    if(!target||r.seat===j||!target.rows.some(x=>x.match===r.match))return []
    const url='#'+key+'/'+r.match+'/'+(chapter==='late'?'lane':chapter)
    return [[(lane.includes(j)?0:4)+(side==='enemy'?0:1),'<a class="'+(side==='enemy'?'vs':'for')+'" href="'+url+'">'+name(key)+' ↗</a>']]
  })
  if(!buttons.length)return ''
  return '<div class="cp-switcher"><small>切到同场</small>'+buttons.sort((a,b)=>a[0]-b[0]).map(x=>x[1]).join('')+'</div>'
}
const head=(caption,body='')=>'<div class="row cp-heading"><h4>'+caption+'</h4><small>'+body+'</small></div>'
const story=(s,tag='带看')=>s?'<div class="cp-story"><strong>'+tag+'</strong><p>'+esc(s).replace(/\d+:\d\d(?:\.\d+)?/g,
  a=>'<button class="cp-cue" data-cue="'+a+'" title="查看 '+a+' 前后站位与操作" aria-haspopup="dialog">'+a+'</button>')+'</p></div>':''
const box=(title,content,clazz='')=>'<details class="cp-fold '+clazz+'"><summary>'+title+'</summary>'+content+'</details>'
const goldSources=['兵线','野怪','击杀与助攻','建筑','肉山与魔方','赏金符','其他']
const minuteRange=m=>m===0?'计时前':t((m-1)*60)+' – '+t(m*60)
const minuteTotal=arr=>arr.reduce((a,b)=>a+b,0)
function byMinute(r,m) {
  const rows=r.minutes
  if(!rows||!Number.isInteger(m)||m<0||m>10)return ''
  const d=r.development,vs=rows[m],from=(m-1)*60,until=m*60
  const wrap=v=>'<b class="'+ink(v)+'">'+significant(v)+'</b>'
  const values=(list)=>list.map(v=>'<span>'+n(v)+'</span>').join('')
  const local=(a)=>[a[0],a[1],a[2],minuteTotal(a.slice(3)),minuteTotal(a)]
  const list=d.ledger.members.slice().sort((a,b)=>Number(member(d,b))-Number(member(d,a)))
  const players=list.map(j=>{
    const a=d.ledger.primary[j].minutes[m]
    return '<div>'+clockHero(d,j)+values(local(a))+'</div>'
  }).join('')
  const extras=goldSources.slice(3).flatMap((label,j)=>vs[j+3]?[label+' '+wrap(vs[j+3])]:[])
  const inTime=s=>(!m||s>=from)&&s<until
  const actions=(d.losses??[]).filter(e=>inTime(e.at)&&(list.includes(e.victim)||list.includes(e.killer)))
    .map(e=>[e.at,(e.killer!=null&&e.killer!==e.victim?clockHero(d,e.killer)+'　→　':'')+clockHero(d,e.victim)+' 阵亡'])
  for(const [s,key,side] of d.towers??[])if(inTime(s))actions.push([s,(side==='ally'?'我方':'对方')+' '+esc(objectiveName(key))+' 被拆'])
  for(const [s,key,,lv] of r.skills)if(inTime(s))actions.push([s,heroName(d,r.seat)+'　'+(lv==null?'':lv+' 级　')+name(key)])
  actions.sort((a,b)=>a[0]-b[0])
  const events=actions.map(([s,v])=>'<span>'+seekLink(s)+'　'+v+'</span>').join('')
  const total=minuteTotal(vs)
  return '<div class="cp-cut"><div class="cp-cut-title"><b>'+minuteRange(m)+'</b><span>这段 '+wrap(total)+
    '　累计 '+wrap(!m?total:d.ledger.differential[m-1])+'</span>'+(m&&scenes?.whole?seekLink(from,'▷　从 '+t(from)+' 看'):'')+'</div>'+
    '<div class="cp-cut-grid"><div><span>英雄</span><span>兵线</span><span>野怪</span><span>击杀助攻</span><span>其他</span><span>收入</span></div>'+players+
    '<div><span>两边差额</span>'+local(vs).map(wrap).join('')+'</div></div>'+
    (extras.length?'<small>其他收入差　'+extras.join('　')+'</small>':'')+
    (events?'<div class="cp-cut-events">'+events+'</div>':'')+
    '<small>按固定分路统计全图收入。时间列出分路英雄的击杀或阵亡、本人加点和各路掉塔，不能把全部差额归到一次击杀。</small>'+
    minuteStrip(from,until)+'</div>'
}
function inspectMinute(m){
  const r=current.rows[selected],box=get('cp-dive')
  if(!box||!r.minutes||!Number.isInteger(m)||m<0||m>10)return
  laneMinute=laneMinute===m?null:m
  for(const b of get('notebook').querySelectorAll('[data-minute]')){
    b.setAttribute('aria-pressed',String(laneMinute===Number(b.dataset.minute)))
  }
  box.innerHTML=byMinute(r,laneMinute)
  mark()
  if(laneMinute!=null&&innerWidth<=690&&box.getBoundingClientRect().bottom>innerHeight)
    box.scrollIntoView({block:'nearest'})
}
function difference(r) {
  const d=r.development,a=d.ledger.at,series=d.ledger.differential
  if(!a||!series)return ''
  const max=Math.max(...series.map(Math.abs),1)
  const x=i=>i*28+15,y=g=>50-g*32/max
  const area='<svg viewBox="0 0 282 114" role="img" aria-label="每分钟两组英雄累计收入差"><line x1="4" x2="278" y1="50" y2="50" stroke="#aab9b1"/>'+
    series.map((v,i)=>'<rect x="'+(x(i)-8)+'" width="16" y="'+Math.min(y(v),50)+'" height="'+Math.max(.7,Math.abs(50-y(v)))+'" rx="1" fill="'+
     (v>0?'#24826d':'#c4542f')+'"><title>'+t((i+1)*60)+' '+significant(v)+'</title></rect><text x="'+x(i)+'" y="111">'+(i+1)+'</text>'+
     ([4,9].includes(i)?'<text x="'+(i===9?x(i)-4:x(i))+'" y="'+(y(v)+(v>=0?-4:11))+'" text-anchor="'+(i===9?'end':'middle')+'">'+significant(v)+'</text>':'')).join('')+'</svg>'
  const [us,them]=a[1]
  const rows=goldSources.flatMap((k,i)=>us[i]||them[i]?[[k,us[i],them[i],us[i]-them[i],goldGap(r,i,0)]]:[])
    .sort((a,b)=>Math.abs(b[3])-Math.abs(a[3]))
  const top=Math.max(...rows.map(q=>Math.abs(q[3])),1)
  const ledger='<div class="cp-balance"><div><span>来源</span><span>我方</span><span>对手</span><span>5 分钟差</span><span>10 分钟差</span></div>'+
    rows.map(([k,u,v,d,early])=>'<div><span>'+k+'</span><span>'+n(u)+'</span><span>'+n(v)+'</span><span class="'+ink(early)+'">'+significant(early)+'</span><b class="cp-end '+ink(d)+'"><i style="width:'+Math.abs(d)/top*100+'%"></i>'+significant(d)+'</b></div>').join('')+'</div>'
  const button=(i,label='')=>'<button data-minute="'+i+'" aria-pressed="'+(i===laneMinute)+'" aria-controls="cp-dive" aria-label="'+
    minuteRange(i)+' 收入差 '+significant(minuteTotal(r.minutes[i]))+'">'+label+'</button>'
  const plot=r.minutes?'<div class="cp-select-minute">'+area+'<div>'+series.map((_,i)=>button(i+1)).join('')+
    '</div></div><div class="cp-mini-hint">'+button(0,'计时前 '+significant(minuteTotal(r.minutes[0])))+
    '<small>点柱子，看这一分钟谁赚了什么</small></div>':area
  return '<div class="cp-finance"><div>'+head('对位累计收入差','1–10 分钟')+plot+'</div><div>'+
    head('钱差在哪里',n(groupGold(us))+'　对　'+n(groupGold(them)))+ledger+'</div></div>'+
    (r.minutes?'<div id="cp-dive" aria-live="polite">'+byMinute(r,laneMinute)+'</div>':'')+
    '<small>表内我方与对手是 10 分钟累计值。按这两组英雄的全图收入相加，含其他路的收获。排除初始金钱、自然增长、卖装备和死亡扣款。收入差和净资产差分开读。</small>'
}
const clockHero=(d,j)=>'<b class="'+(member(d,j)?'win':'lose')+'">'+heroName(d,j)+'</b>'
function players(r,all=false) {
  const d=r.development,p=d.ledger.primary
  const ids=all?d.roster.map((_,i)=>i):[...pairing(r,true),...pairing(r,false)]
  const marks=(p,k)=>p.marks.map(row=>n(row[k])).join(' → ')
  const title=['英雄','正补','反补','等级','经验','阵亡秒数','兵线金','野怪金','击杀助攻金','接近秒数']
  const cells=ids.map(j=>{
    const q=p[j],credits=q.credit?.[1]
    return '<tr'+(j===r.seat?' class="on"':'')+'><td>'+clockHero(d,j)+(all?' · '+laneName(d.roster[j][3]):'')+'</td>'+
      [0,1,2,3].map(k=>'<td>'+marks(q,k)+'</td>').join('')+
      '<td>'+q.dead.map(n).join(' / ')+'</td><td>'+n(credits?.[0])+'</td><td>'+n(credits?.[1])+'</td><td>'+n(credits?.[2])+'</td><td>'+(q.near?.seconds.map(n).join(' / ')??'—')+'</td></tr>'
  }).join('')
  return '<div class="cp-grid"><table><thead><tr>'+title.map(k=>'<th>'+k+'</th>').join('')+'</tr></thead><tbody>'+cells+'</tbody></table></div>'
}
function userTip(d){
  return '<small>箭头前后为 5、10 分钟的累计值。秒数用斜线分开两段，接近按 1–5、5–10 分钟相距不超过 1,600 码的存活采样计算。三种收入取前十分钟。正补计数可能漏掉尚未回写的召唤物补刀。表格可以横移。</small>'
}
const timeline=(rows,limit=Infinity)=>'<div class="cp-sequence">'+rows.slice(0,limit).map(([at,k,v])=>
  '<div><time>'+seekLink(at)+'</time><span>'+k+'</span><span>'+v+'</span></div>').join('')+'</div>'
function selectedDeath(r){
  const all=r.development?.losses??[]
  const index=puncture??Math.max(0,all.findIndex(e=>r.page?.pivot&&t(e.at).replace(/^0/,'')===r.page.pivot))
  return all[index]??all[0]
}
function lost(r){
  const d=r.development,all=d.losses??[],e=selectedDeath(r)
  if(!e)return ''
  const tabs='<div class="tabs cp-deaths">'+all.map((v,i)=>'<button data-loss="'+i+'" aria-pressed="'+(e===v)+'"><time>'+t(v.at)+'</time> '+heroName(d,v.victim)+'</button>').join('')+'</div>'
  const a=e.farm
  const moves=(e.moves??[]).map(([s,j,k,b])=>[s,clockHero(d,j),name(k)+(b!=null?' → '+heroName(d,b):'')])
  moves.push([e.at,clockHero(d,e.victim),'阵亡'+(e.killer!=null&&e.victim!==e.killer?' · '+heroName(d,e.killer)+' 击杀':'')])
  const sources=(e.sources??[]).map(([j,amount,[s,k,x]])=>'<div>'+clockHero(d,j)+'<b>'+n(amount)+'</b><small>其中 '+t(s)+' '+(k?name(k):'未标技能')+' '+n(x)+'</small></div>').join('')
  const gap=a?'<div class="cp-gap"><b>'+heroName(d,e.victim)+'的兵线正补</b><span>'+seekLink(a[0])+' → '+seekLink(a[1])+'</span><span>两次记录之间，'+a[2].map(([j,v])=>heroName(d,j)+'记录 '+v+' 个').join('，')+'。</span></div>':''
  return '<div class="cp-casualty">'+head('回看交手','选阵亡时刻 · 包含转线和其他路的交手')+tabs+
    '<div class="cp-exchange"><div>'+timeline(moves)+'</div><div><small>'+t(Math.max(0,Math.floor(e.at)-7))+' 至 '+t(Math.floor(e.at))+' · '+heroName(d,e.victim)+'承受的英雄直接伤害</small>'+sources+
    '<small>位置采样　'+(e.region?zone(e.region):'—')+'　·　记录 '+e.ref+'</small></div></div>'+gap+
    '<small>动作列表只列相关英雄的部分记录，参与伤害不等于获得助攻。伤害按整秒汇总。正补间隔不能直接折算成漏兵数。</small></div>'
}
function encounters(r,list){
  const d=r.development
  const spike=(h)=>h?seekLink(h[0],t(h[0]))+' '+(h[1]?name(h[1]):'未标技能')+' '+n(h[2]):'—'
  const rows=(list??[]).map(([j,a,b,c,z])=>'<tr><td>'+heroName(d,j)+'</td><td>'+n(a)+'</td><td>'+n(b)+'</td><td>'+spike(c)+'</td><td>'+spike(z)+'</td></tr>').join('')
  return rows?'<div class="cp-grid"><table><thead><tr><th>对手</th><th>我打他</th><th>他打我</th><th>我方最高单条</th><th>对方最高单条</th></tr></thead><tbody>'+rows+'</tbody></table></div>':'<small>这段没有可展示的双方直接伤害记录。</small>'
}
function openingPage(r){
  const d=r.development
  return story(r.page?.lane,'对线')+difference(r)+head(d.ledger.result?'谁把兵吃到了':'谁在附近','5 分钟 → 10 分钟')+players(r)+
    box('查看十人分路和接触时间',players(r,true)+userTip(d))+
    box('分两段对比换血',d.trades.map((a,j)=>'<small>'+t(j*300)+' – '+t((j+1)*300)+'</small>'+encounters(r,a)).join('')+
      '<small>按英雄名下的直接伤害统计，每条包括整秒内同一来源的伤害。建筑、召唤物等来源另计。</small>')+lost(r)
}

const itemLink=(key)=>withArt('item_'+key)
const pickupList=rows=>rows?.map(([s,k])=>slot([s,'item_'+k])).join('')||'—'
function spellPath(r) {
  const d=r.development
  const entries=r.skills.filter(([,,,,type])=>type!=='talent')
  const order=[...new Set(entries.map(x=>x[1]))]
  const levelPicks='<div class="cp-points">'+entries.slice(0,12).map(([at,k,spell,lv])=>
    '<div class="color'+order.indexOf(k)+'"><small>'+n(lv)+' 级</small><b>'+withArt(k)+'</b><span>'+seekLink(at,t(at))+' · '+n(spell)+' 级</span></div>').join('')+'</div>'
  const castRows=[...d.spells??[],...d.uses??[]].sort((a,b)=>a[0]-b[0])
  const toggled=x=>/^invoker_(quas|wex|exort|invoke)$/.test(x[1])
  const commands=list=>timeline(list.map(([s,k,b])=>[s,name(k),b?'→ '+name(b):'']))
  const switching=castRows.filter(toggled)
  const choices=order.flatMap(k=>{
    const casts=(d.spells??[]).filter(x=>x[1]===k)
    if(!casts.length||toggled(casts[0]))return []
    const by=new Map()
    for(const [s,,target] of casts)if(target)by.set(target,(by.get(target)??0)+1)
    const targets=[...by].map(([key,num])=>name(key)+' × '+num).join('　')
    return ['<div><b>'+name(k)+'</b><span>'+casts.length+' 次</span><span>'+targets+'</span></div>']
  })
  const start=r.held?.filter(([s])=>s<1)
  return head('开局前后的装备','购买和携带分开看')+
    '<div class="detail"><div class="pane">'+line('出门购买',d.opening?.length?pickupList(d.opening):'<small>没有开局前的购买明细</small>')+
    line('首秒已见',tags(start))+'</div></div>'+
    head('技能顺序','上面是英雄等级，下面是采样时刻和技能等级')+levelPicks+
    (r.unobserved?.length?'<p class="cp-caution">英雄 '+r.unobserved.join('、')+' 级未单独记到加点，可能留了点，也可能采样较晚。</p>':'')+
    '<small>前 12 次常规升级，首次看到的技能等级可能晚于实际点击。天赋及后续等级见下方明细。</small>'+
    head('前十分钟，技能交给了谁')+'<div class="cp-targets">'+choices.join('')+'</div>'+
    '<small>只列能确认的英雄目标。技能次数还包含对地、对非英雄和目标缺失的记录。施法记录无法证明命中。</small>'+
    head('连着看操作','含出门 · 技能及物品')+
    commands(castRows.filter(x=>!toggled(x)))+
    (switching.length?box('展开切球及技能切换的原始记录','<small>同秒可能有多条记录，不能折算成实际按键次数。</small>'+commands(switching)):'')+
    box('全场加点与天赋',tags(r.skills))
}
function midPage(r){
  const d=r.development,stages=d.after
  const at=Math.min(stages.length-1,windowIndex),s=stages[at]
  const tabs='<div class="tabs cp-deaths">'+stages.map((o,j)=>'<button data-route="'+j+'" aria-pressed="'+(j===at)+'">'+t(o.from)+' – '+t(o.to)+'</button>').join('')+'</div>'
  const income=s.earned
  const ledger=income?.map((v,j)=>v?'<span>'+goldSources[j]+' <b>'+n(v)+'</b></span>':'').join('')
  const marks=[
    ...(s.objectives??[]).map(([u,k,side,by,where])=>[u,esc(objectiveName(k)),
      (side?side==='ally'?'我方建筑倒下':'敌方建筑倒下':by?by==='ally'?'我方击杀':'敌方击杀':'归属不明')+(where?' · 本人在'+zone(where):'')]),
    ...(s.encounters??[]).map(([a,k,v])=>k===v||!k?[a,name(v),'阵亡记录']:[a,name(k),'击杀 '+name(v)]),
    ...(s.teleports??[]).map(([a,k,b,c])=>[a,name(k),(b?zone(b):'—')+' → '+(c?zone(c):'—')]),
    ...(r.wards??[]).filter(([z])=>z>=s.from&&z<s.to).map(([a,k])=>[a,'放置',k==='o'?'假眼':k==='s'?'真眼':'守卫']),
    ...(d.steps??[]).flatMap(([a,k,,,u])=>[...(a>=s.from&&a<s.to?[[a,'首次持有',itemLink(k)]]:[]),
      ...(u&&u[0]>=s.from&&u[0]<s.to?[[u[0],'首次使用',itemLink(k)+(u[2]?' → '+name(u[2]):'')]]:[])])
  ].sort((a,b)=>a[0]-b[0])
  const cast=(s.casts??[]).map(([k,count,[time],targets])=>'<div><b>'+name(k)+'</b><span>'+count+' 次</span><span>'+
    (targets?.map(([h,q])=>name(h)+' × '+q).join('　')??'首次记录 '+seekLink(time))+'</span></div>').join('')
  const timelineRoute=s.movement?.map(([a,b])=>'<span><time>'+seekLink(a,t(a))+'</time><b>'+(b?zone(b):'—')+'</b></span>').join('')??''
  const activity=s.places?.map(([label,v])=>zone(label)+' '+n(v)+' 秒').join('　')
  const path=buildPath(r)
  const gear=path.map(([a,k,,,u,total])=>[a,itemLink(k),u?'首用 '+seekLink(u[0])+(u[2]?' → '+name(u[2]):'')+(total?' · 全局 '+total+' 次':''):'']).sort((a,b)=>a[0]-b[0])
  return story(r.page?.mid,'中期')+head('装备到手后怎么用','首次持有 → 首次记录使用')+
    (gear.length?timeline(gear):'<small>没有可确认的合成装记录。</small>')+
    (r.purchasePath?.length?head('德鲁伊的购物记录','无法区分本体和熊灵的持有情况')+pickupList(r.purchasePath):'')+
    box('展开全部持有和购买记录','<div class="detail"><div class="pane">'+line('出门购买',pickupList(d.opening))+line('之后购买',pickupList(d.orders))+
      line('首次持有',tags(r.held))+line('辅助购买',tags(r.purchases))+'</div></div>')+
    head('中期的钱从哪来','本人分段收入 · 点一行看去向')+streams(stages,at)+
    head('跟着他换路','位置按每分钟中点采样')+tabs+'<div class="cp-track">'+timelineRoute+'</div>'+
    '<small>'+(activity||'没有足够的位置记录。')+'　·　阵亡 '+n(s.dead)+' 秒</small>'+
    minuteStrip(s.from,s.to)+
    head('这段钱从哪里来',t(s.from)+' – '+t(Math.floor(s.to/60)*60)+' · 计完整分钟')+
    '<div class="cp-sources">'+(ledger??'—')+'</div>'+
    (marks.length?head('带着装备去哪里','建筑属于团队事件')+timeline(marks)+
      '<small>传送标明使用前与约六秒后的采样，不能证明成功抵达。建筑旁的地点为本人倒塔前最近采样，不能证明参与拆塔。</small>':'')+
    (cast?head('这段打法','已知的英雄目标')+'<div class="cp-targets">'+cast+'</div>':'')+encounters(r,s.against)
}
function showNotebook(r){
  const d=r.development
  if(!d)return ''
  const deep=current.reads.some(x=>x.match===r.match)
  const list=[['lane','对线拆解'],['spell','加点与操作'],['mid','转线与出装'],...(deep?[['late','整局逐段']]:[])]
  if(!deep&&chapter==='late')chapter='lane'
  const tabs=list.map(([v,k])=>'<button data-section="'+v+'" aria-pressed="'+(chapter===v)+'">'+k+'</button>').join('')
  const body=chapter==='lane'?openingPage(r):chapter==='spell'?spellPath(r):chapter==='mid'?midPage(r):''
  return '<section class="panel cp" id="notebook"><div class="row"><b>'+tier(r.tier)+'　#'+r.match+'　'+t(r.duration)+'</b><small>'+
    role(r)+' · '+(d.ledger.result?lane(r)+'收入'+verdict(r):'分路待定')+'　|　终局'+result(r)+'</small>'+
    (scenes?.whole?'<button data-cue="0:00" class="cp-screen" aria-haspopup="dialog">▶　整局 3D</button>':'')+'</div>'+faceoff(r)+
    tenFold(r)+'<div class="cp-switch">'+tabs+'</div>'+(r.page&&['lane','mid'].includes(chapter)?'<small>点时间回看站位、装备和操作。</small>':'')+
    body+(chapter==='late'?'':story(r.page?.test,'下一局'))+'</section>'
}
const buildPath=r=>(r.development.steps??[]).filter(([,k,b])=>b&&!['ward_dispenser','tango_single'].includes(k)||k==='boots'||k==='blink')
const goldGap=(r,k,interval=1)=>{
  const a=r.development.ledger.at?.[interval]
  return a&&[a[0][k],a[1][k]].every(Number.isFinite)?a[0][k]-a[1][k]:null
}
function compareGames(h,selectedRow){
  const asEnemy=r=>r.development.ledger.members.filter(j=>!member(r.development,j)).map(j=>r.development.roster[j][0])
  const opponents=asEnemy(selectedRow)
  const common=r=>asEnemy(r).filter(k=>opponents.includes(k))
  const books=h.reads.map(of)
  const extras=h.rows.filter(r=>!books.includes(r)&&(selectedRow===r||common(r).length>0))
  const compare=[...new Set([...books,...extras])]
  const label=v=>'<b class="'+ink(v)+'">'+significant(v)+'</b>'
  const rows=compare.map(r=>{
    const d=r.development
    const primary=d.ledger.primary[r.seat]
    const sequence=r.skills.filter(e=>e[4]!=='talent').slice(0,4)
    const foes=asEnemy(r)
    const names=foes.map(k=>opponents.includes(k)&&r!==selectedRow?'<strong class="cp-again">'+name(k)+'</strong>':name(k)).join('、')
    const path=buildPath(r).filter(([s])=>s<1200).slice(-4)
    const index=books.indexOf(r)
    const place=d.after?.[0]?.places?.[0]
    return '<tr class="'+(r===selectedRow?'on':'')+'"><td><button class="link" data-seat="'+h.rows.indexOf(r)+'">'+
      (index>=0?'深读 '+(index+1):tier(r.tier))+' · '+role(r)+'<small>#'+r.match+'</small></button></td>'+
      '<td>'+(names||'分路待定')+'</td><td>'+label(d.ledger.differential?.[4])+' → '+label(laneDelta(r))+'</td>'+
      [0,1,2].map(k=>'<td>'+label(goldGap(r,k))+'</td>').join('')+
      '<td>'+primary.marks.map(m=>n(m[0])+' / '+n(m[1])).join(' → ')+'</td>'+
      '<td>'+sequence.map(([,k],j)=>name(k)+(j===1?'<br>':j===0||j===2?' → ':'')).join('')+'</td>'+
      '<td>'+(place?zone(place[0])+' · '+n(place[1])+' 秒':'—')+'</td>'+
      '<td>'+(path.map(([s,k])=>t(s)+' '+itemLink(k)).join('<br>')||'—')+'</td></tr>'
  })
  const keys=['看这场','对手','5 → 10 分钟收入差','兵线差','野怪差','击杀助攻差','本人正补 / 反补','前四次加点','10–15 分钟最常在','20 分钟前装备']
  return box('横向看这三局'+(extras.length?' · 另有 '+extras.length+' 场可比':'')+
    (compare.some(r=>r!==selectedRow&&common(r).length)?'　高亮相同对手':''),
    differentChoices(h)+'<small>收入差按两组分路英雄的全图收入计算，分项截至 10 分钟。补刀看本人 5 和 10 分钟。装备列展示 20 分钟前最后四件合成装、鞋或跳刀的首次持有时间。表格可横移。</small>'+
    '<div class="cp-grid"><table><thead><tr>'+keys.map(k=>'<th>'+k+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>','cp-compare')
}
function streams(stages,at){
  const totals=stages.map(s=>groupGold(s.earned?.slice(0,3)))
  const max=Math.max(1,...totals.map(x=>x??0))
  const header='<div class="cp-streams"><div><small>本人收入</small><small>三个来源</small>'+goldSources.slice(0,3).map(k=>'<small>'+k+'</small>').join('')+'</div>'
  return header+stages.map((s,j)=>{
    const stamps=s.earned?.slice(0,3)
    const widths=stamps?.map(n=>'<i style="width:'+n/max*100+'%"></i>').join('')??''
    return '<button data-route="'+j+'" aria-pressed="'+(at===j)+'"><span>'+t(s.from)+'起</span><span>'+widths+'</span>'+
      [0,1,2].map(i=>'<b>'+n(stamps?.[i])+'</b>').join('')+'</button>'
  }).join('')+'</div>'
}

function rehearsal(h){
  const c=h.clinic
  return c?'<div class="cp-practice"><strong>'+esc(c.question)+'</strong>'+
    '<button data-drill="0" aria-haspopup="dialog">▶　教练带看三段</button></div>':''
}
function differentChoices(h){
  const c=h.clinic
  if(!c)return ''
  const breaks=c.cuts.map(({match,after,at},i)=>{
    const row=h.rows.find(r=>r.match===match)
    return '<button data-drill="'+i+'" aria-haspopup="dialog"><b>0'+(i+1)+'　'+t(at,true)+'　▷</b>'+
      '<small>'+role(row)+' · '+opponents(row)+'</small><span>'+esc(after)+'</span></button>'
  }).join('')
  return '<strong>'+esc(c.question)+'</strong><div class="cp-breaks">'+breaks+'</div>'+
    '<p class="cp-lesson"><b>下次试试</b>'+esc(c.practice)+'</p>'
}
function openDrill(i){
  const c=current.clinic?.cuts?.[i]
  if(!c)return
  chapter=c.chapter
  puncture=null
  windowIndex=0
  show(i)
  mark()
  openFreeze(c.clock,i)
}

// The study owner can go directly to a real matchup across every admitted
// record. Use only stable lane members. Keep uncertain and visiting seats
// accessible in the full list, without manufacturing a pairing.
function opponentPicker(h){
  const confirmed=h.rows.filter(r=>r.laners)
  const offered=new Set(confirmed.flatMap(r=>r.laners))
  const title=offered.size?'按对线英雄和位置找局':'对线组合待核实'
  return '<details id="hs-versus"><summary>'+title+'<small>'+confirmed.length+' / '+h.rows.length+' 局有固定对位</small></summary>'+
    '<div id="vs-input"></div><div id="vs-out"></div></details>'
}
function matchupCard(r){
  const d=r.development,deep=current.reads.findIndex(p=>p.match===r.match)
  const path='#'+current.hero+'/'+r.match+'/'
  const links=(label,key)=>'<a href="'+path+key+'">'+label+' ↗</a>'
  const delta=v=>'<b class="'+ink(v)+'">'+significant(v)+'</b>'
  const sides=side=>d.ledger.members.filter(j=>d.roster[j][1]===side).map(j=>{
    const key=d.roster[j][0]
    return '<span>'+(HERO(key)?portrait(HERO(key)):'')+name(key)+'</span>'
  }).join('')
  const points=r.skills.filter(v=>v[4]!=='talent').slice(0,4)
  const steps=buildPath(r).filter(([at])=>at>=0&&at<1200).slice(0,4)
  const choice=(at,key,caption,tab)=>{
    const body='<span>'+(tile(key)||name(key))+'<small>'+caption+'</small></span>'
    if(!scenes?.whole||!Number.isFinite(at)||at<0||at>r.duration)return body
    return '<a href="'+path+tab+'/'+t(at,true)+'/seat-'+r.seat+'" title="'+name(key)+' · '+t(at,true)+'">'+body+'</a>'
  }
  const picks=points.map(([s,k,,level])=>choice(s,k,'Lv.'+n(level),'spell')).join('')
  const gear=steps.map(([s,k])=>choice(s,'item_'+k,t(s),'mid')).join('')
  const cs=d.ledger.primary[r.seat].marks[1]
  const place=d.after?.[0]?.places?.[0]
  return '<article class="vs-card" data-game="'+r.match+'"><div class="row"><b>'+tier(r.tier)+' · '+role(r)+' · '+lane(r)+'</b>'+
    '<small>#'+r.match+'</small></div>'+
    '<div class="vs-duo"><div>'+sides('ally')+'</div><small>对</small><div>'+sides('enemy')+'</div></div>'+
    (r.page?'<strong>'+esc(r.page.headline)+'</strong>':'')+
    '<div class="row"><b>收入差 5′ → 10′　'+delta(d.ledger.differential[4])+' → '+delta(laneDelta(r))+'</b>'+
    '<small>本人正 / 反　'+n(cs[0])+' / '+n(cs[1])+'</small></div>'+
    '<div class="vs-ledger">'+['兵线','野怪','击杀助攻'].map((s,i)=>'<span>'+s+' '+delta(goldGap(r,i))+'</span>').join('')+'</div>'+
    '<div class="vs-build"><small>前四次加点</small><div>'+(picks||'—')+'</div><small>前四件装备</small><div>'+(gear||'—')+'</div></div>'+
    '<small>10–15′ 停留最久　'+(place?zone(place[0])+' · '+n(place[1])+' 秒':'—')+'</small>'+
    '<div class="vs-links">'+links(deep<0?'对线':'深读 '+(deep+1),'lane')+links('操作','spell')+links('转线','mid')+'</div></article>'
}
function fillOpponents(clock,ids=[]){
  const opponent=get('vs-foe').value,role=get('vs-role').value
  const groups=comparisonsFor(current,opponent,role)
  const list=current.rows.filter(r=>r.laners&&(opponent==='all'||r.laners.includes(opponent))&&
    (role==='all'||String(r.role??'unknown')===role))
  get('vs-out').innerHTML='<div class="vs-count" role="status">'+name(current.hero)+' 对 '+
    (opponent==='all'?'全部对手':name(opponent))+'　·　'+list.length+' 局</div>'+
    (clock?'<div id="sp-pair"></div>':pairChoices(groups))+
    (list.length?'<div class="vs-grid">'+list.map(matchupCard).join('')+'</div>'+
      '<small>按前十分钟估计分路。收入差统计同路英雄的全图收入，分项截至十分钟。装备取 20 分钟前首次见到的前四种合成装、鞋或跳刀。'+
      (scenes?.whole?'开局后的图标可点开看当时的站位。':'点操作或转线看完整记录。')+'</small>':
      '<p>没有符合条件的固定对位。试试其他位置，或到下方查看全部比赛。</p>')
  if(clock)showPair(groups.find(g=>g.enemy===opponent&&String(g.role)===role),clock,ids)
  else try{history.replaceState(null,'','#'+current.hero+'/vs/'+opponent+'/'+role)}catch{}
}
function openOpponents(foe='all',position='all',clock,ids){
  const panel=get('hs-versus')
  if(!panel)return
  const counts=new Map(),roles=new Set()
  for(const r of current.rows)if(r.laners){
    for(const key of r.laners)counts.set(key,1+(counts.get(key)??0))
    roles.add(String(r.role??'unknown'))
  }
  const option=(id,txt)=>'<option value="'+esc(id)+'">'+txt+'</option>'
  const foes=[...counts].sort((a,b)=>b[1]-a[1]||name(a[0]).localeCompare(name(b[0]),'zh-CN'))
  // An unmatched, explicit filter is a gap. Never silently broaden a link.
  const bad=(foe!=='all'&&!counts.has(foe)&&!HERO(foe))||!['all','1','2','3','4','5','unknown'].includes(position)
  if(foe!=='all'&&HERO(foe)&&!counts.has(foe))foes.push([foe,0])
  if(!bad&&position!=='all')roles.add(position)
  get('vs-input').innerHTML='<label>对线英雄<select id="vs-foe">'+option('all','全部对手')+
    foes.map(([k,n])=>option(k,name(k)+' · '+n+' 局')).join('')+'</select></label>'+
    '<label>本人位置<select id="vs-role">'+option('all','全部位置')+[...roles].sort().map(p=>option(p,p==='unknown'?'待定':p+' 号位')).join('')+'</select></label>'
  panel.open=true
  if(bad)get('vs-out').innerHTML='<p>没有这个英雄或位置，请重新选择。</p>'
  else {
    get('vs-foe').value=foe
    get('vs-role').value=position
    fillOpponents(clock,ids)
  }
  const target=get('sp-pair')??panel
  target.scrollIntoView({block:'start'})
}
get('panel').addEventListener('change',e=>{
  if(e.target.id==='vs-foe'||e.target.id==='vs-role')fillOpponents()
})
get('panel').addEventListener('toggle',e=>{
  if(e.target.id!=='hs-versus'||!e.target.isConnected)return
  if(e.target.open){
    if(!get('vs-input').childElementCount)openOpponents()
    else if(addressParts()[1]!=='vs')fillOpponents()
  }else if(addressParts()[1]==='vs')mark()
},true)
