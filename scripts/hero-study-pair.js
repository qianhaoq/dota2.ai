// A second, explicitly chosen recording shares only the game clock. The
// selected roles and actual enemy laner must agree before either is opened.
function comparisonsFor(h,opponent,position){
  if(!scenes?.whole)return []
  return StudyStage.studyGroups(h.rows).filter(g=>(opponent==='all'||g.enemy===opponent)&&
    (position==='all'||String(g.role)===position))
}
const pairRoot=g=>'#'+current.hero+'/vs/'+g.enemy+'/'+g.role+'/'
function pairChoices(list){
  if(!list.length)return ''
  const links=list.map(g=>'<a href="'+pairRoot(g)+'05:00">'+name(g.enemy)+' · '+g.role+' 号位 ↗</a>').join('')
  return '<div class="sp-picks"><b>两局同步看</b>'+links+'</div>'
}

function pairCard(g,opponent,at){
  const q=StudyStage.studySide(g,current.hero,opponent,at)
  if(!q)return '<small>两局的阵容或时刻无法核对。</small>'
  const watch=(who,s)=>'#'+current.hero+'/'+g.match+'/'+(s<600?'lane':'mid')+'/'+t(s,true)+'/seat-'+who
  const unit=(who,info)=>{
    const bar=info.hp!=null&&info.max>0?Math.min(100,100*info.hp/info.max):null
    const hp=info.dead?'阵亡':info.hp!=null?n(info.hp)+' / '+n(info.max):'—'
    return '<a class="sp-unit" href="'+watch(who,at)+'"><span>'+name(g.keys[who])+
      (info.level!=null?' <small>Lv.'+n(info.level)+'</small>':'')+'</span><b>'+hp+'</b>'+
      '<span class="sp-hp">'+(bar!=null?'<i style="width:'+bar+'%"></i>':'')+'</span></a>'
  }
  const pick=(j)=>j==null?'—':name(g.keys[j])
  const used=(q.actions??[]).slice(-4).map(([s,k,a,key,b])=>{
    const dead=k==='death'
    const caption=dead?'击杀':withArt(key)
    const words=dead&&(a===null||a===b)?pick(b)+' 阵亡':
      pick(a)+' '+caption+(b!=null&&b!==a?' → '+pick(b):'')
    return '<a href="'+watch(dead?b:a,s)+'"><time>'+t(s,true)+'</time><span>'+words+'</span></a>'
  }).join('')
  const farm=['l','n','d','u'].flatMap(k=>{
    const quantity=q.farm?.filter(x=>x[2]===k).length
    return quantity?['<b class="hp-'+k+'">'+swatch[k]+quantity+'</b>']:[]
  }).join('　')
  const gear=q.items?.map(k=>tile(k)||'<small>'+name(k)+'</small>').join('')
  const prev=Math.max(0,at-1)
  const minute=prev<600?'lane/m'+(Math.floor(prev/60)+1):'mid/p'+Math.floor(prev/60)
  const block='#'+current.hero+'/'+g.match+'/'+minute+'/s'+q.i+'-'+Math.floor(prev%60/10)
  return '<article><div class="sp-game"><b>#'+g.match+'</b><a href="'+watch(q.i,at)+'">▶ 回放</a></div>'+
    unit(q.i,q.me)+unit(q.j,q.enemy)+
    '<div class="sp-dist"><span>距'+name(opponent)+' <b>'+n(q.distance)+'</b></span><span>队友 '+(q.ally?
      '<a href="'+watch(q.ally.seat,at)+'">'+name(q.ally.hero)+' <b>'+n(q.ally.distance)+'</b></a>':'—')+'</span></div>'+
    '<div class="sp-items" aria-label="主角持有记录">'+(gear||'<small>持有记录待定</small>')+'</div>'+
    '<div class="sp-recent"><small>'+t(q.from)+'–'+t(at)+'</small><span>'+(farm||'补刀 —')+'</span></div>'+
    '<div class="sp-actions">'+(used||'<small>缺少相关施法或击杀记录</small>')+'</div>'+
    '<a class="sp-more" href="'+block+'">查整分钟 ↗</a></article>'
}
function movePair(at){
  const pan=get('sp-pair'),session=pan?.study
  if(!session||!Number.isInteger(at)||at<0||at>session.end)return
  const {group,games}=session
  session.at=at
  get('sp-slider').value=at
  get('sp-now').textContent=t(at)
  get('sp-deck').innerHTML=games.map(g=>pairCard(g,group.enemy,at)).join('')
  for(const b of pan.querySelectorAll('[data-nudge]'))b.disabled=at===(Number(b.dataset.nudge)<0?0:session.end)
  const which=group.matches.length>2?'/'+games.map(g=>g.match).join('/'):''
  try{history.replaceState(null,'',pairRoot(group)+t(at)+which)}catch{}
}

function showPair(group,clock,ids){
  const pan=get('sp-pair')
  if(!pan)return
  const gap=()=>{pan.innerHTML='<small>找不到这组对局或时刻。请重新选择同位置、同对手的比赛。</small>'}
  if(!group||!/^\d{1,2}:[0-5]\d$/.test(clock))return gap()
  const at=asTime(clock)
  if(ids.some(id=>!/^\d+$/.test(String(id))))return gap()
  const games=ids.length?ids.map(Number):group.matches.slice(0,2)
  if(games.length!==2||games[0]===games[1]||games.some(id=>!group.matches.includes(id)))return gap()
  const files=games.map(recordingFor)
  if(files.some(g=>!g))return gap()
  const end=Math.floor(Math.min(1200,...files.map(g=>g.end)))
  if(at>end)return gap()
  const jump=[0,300,600,900,end].filter((s,i,a)=>s<=end&&a.indexOf(s)===i).map(s=>
    '<button type="button" data-goto="'+s+'">'+t(s)+'</button>').join('')
  const groupRow=group.matches.length>2?'<div class="sp-matches">'+games.map((id,i)=>
    '<label>第 '+(i+1)+' 局<select data-choose="'+i+'">'+group.matches.map(v=>
      '<option value="'+v+'"'+(v===id?' selected':'')+(v===games[1-i]?' disabled':'')+'>#'+v+'</option>').join('')+'</select></label>').join('')+'</div>':''
  pan.innerHTML='<div class="row sp-heading"><b>'+name(current.hero)+' 对 '+name(group.enemy)+' · '+group.role+' 号位</b>'+
    '<a href="'+pairRoot(group).slice(0,-1)+'">收起 ×</a></div>'+groupRow+
    '<div class="sp-clock"><button data-nudge="-10">−10s</button><button data-nudge="-1">−1s</button>'+
    '<output id="sp-now" for="sp-slider"></output><button data-nudge="1">+1s</button><button data-nudge="10">+10s</button></div>'+
    '<input id="sp-slider" type="range" min="0" max="'+end+'" step="1" aria-label="两局同步时间">'+
    '<div class="sp-jumps">'+jump+'</div><div id="sp-deck"></div>'+
    '<small class="sp-note">血量与距离取整秒采样。队友只看有坐标且离对手最近的一位。下方列出此前十秒的主角补刀和双方相关的最后四次施法或击杀。— 表示缺记录。位置无法证明视野。</small>'
  pan.study={group,games:files,end,at}
  get('sp-slider').oninput=e=>movePair(Number(e.target.value))
  for(const choice of pan.querySelectorAll('[data-choose]'))choice.onchange=()=>{
    const picked=games.slice()
    picked[+choice.dataset.choose]=+choice.value
    showPair(group,t(pan.study.at),picked)
    pan.querySelector('[data-choose="'+choice.dataset.choose+'"]')?.focus({preventScroll:true})
  }
  movePair(at)
}
function pairClick(b){
  const pan=get('sp-pair'),state=pan?.study
  if(!state||!pan.contains(b))return false
  const {nudge,goto}=b.dataset
  if(nudge!=null)movePair(Math.max(0,Math.min(state.end,state.at+Number(nudge))))
  if(goto!=null)movePair(Number(goto))
  return true
}
