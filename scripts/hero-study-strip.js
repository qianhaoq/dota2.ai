// Only a full recording has the same coverage for last hits, actions and
// damage. Load one match on demand when the reader opens this chart.
function minuteStrip(from,to){
  if(!scenes?.whole||from<0||from>=to)return ''
  const title=from<600?'每十秒看补刀和换血':'每十秒看十个人的操作'
  return '<details id="hs-strip" class="cp-fold" data-from="'+from+'" data-to="'+to+'">'+
    '<summary>'+title+'</summary><div id="hs-grid"></div><div id="hs-slice" aria-live="polite"></div></details>'
}

function stripPath(){
  const panel=get('hs-strip')
  if(!panel?.open||!panel.chart)return ''
  const a=panel.chart.start/60
  const base=chapter==='lane'?'m'+(a+1):'p'+a
  return '/'+base+'/'+(panel.dataset.focus||'grid')
}

const swatch={l:'兵',n:'野',d:'反',u:'待定'}
function stripTime(s,j,body,precise=true){
  return '<button class="cp-cue" data-cue="'+t(s,true)+'" data-view="'+j+'" aria-haspopup="dialog">'+
    '<time>'+t(s,precise)+'</time>'+body+'</button>'
}

function shortCell(block,j){
  const bins={l:0,n:0,d:0,u:0}
  for(const [,,k] of block.farm??[])bins[k]++
  const farm=Object.entries(bins).flatMap(([k,v])=>v?['<b class="hp-'+k+'">'+swatch[k]+v+'</b>']:[])
  const died=block.actions?.some(x=>x[1]==='death'&&x[4]===j)
  const cast=block.actions?.find(x=>x[1]==='cast'&&x[2]===j)
  const tick=died?'<b class="hp-fell">阵亡</b>':cast?(tile(cast[3])||'<b>施法</b>'):''
  if(tick)farm.push(tick)
  if(!farm.length&&block.damage?.length)farm.push('<b class="hp-trade">伤害</b>')
  if(!farm.length&&block.actions?.length)farm.push('<b>动作</b>')
  return farm.join('')||'·'
}

function stripBody(block,j,d){
  const jump=(s,who=j,body='')=>stripTime(s,who,body)
  const {from,to,farm,actions,points,damage}=block
  const title='<div class="row hp-hd">'+clockHero(d,j)+'<b>'+t(from)+' – '+t(to)+'</b>'+
    '<button class="cp-cue" data-cue="'+t(from,true)+'" data-view="'+j+'" aria-haspopup="dialog">▶ 看回放</button></div>'
  const lane=farm?.map(([s,,k])=>jump(s,j,'<b class="hp-'+k+'">'+swatch[k]+'</b>')).join('')
  const spells=[],uses=[]
  for(const [s,type,a,k,b] of actions??[]){
    if(type==='death'){
      const kill=a!=null&&a!==b?clockHero(d,a)+' → ':''
      spells.push([s,jump(s,b,kill+clockHero(d,b)+' 阵亡')])
    }else{
      const target=b!=null&&b!==a?' → '+clockHero(d,b):''
      const text=clockHero(d,a)+withArt(k)+target
      const list=type==='item_use'?uses:spells
      list.push([s,jump(s,a,text)])
    }
  }
  for(const [s,k,level,lv] of points??[]){
    spells.push([s,jump(s,j,(lv!=null?lv+' 级 ':'')+'加点 '+(k.startsWith('special_bonus_')?name(k):withArt(k))+' '+n(level))])
  }
  const chron=rows=>rows.sort((a,b)=>a[0]-b[0]).map(x=>x[1]).join('')
  const rows=new Map()
  for(const [s,a,b,k,value] of damage??[]){
    const id=a*10+b
    if(!rows.has(id))rows.set(id,{a,b,start:s,total:0,hits:[]})
    const bucket=rows.get(id)
    bucket.total+=value
    bucket.hits.push(stripTime(s,a,(k?withArt(k):'未标技能')+'　'+n(value),false))
  }
  const trades=[...rows.values()].sort((a,b)=>b.total-a.total).map(({a,b,start,total,hits})=>
    '<details><summary>'+clockHero(d,a)+' → '+clockHero(d,b)+'　共 '+n(total)+' <span class="muted">· '+t(start)+' 起</span></summary><div class="hp-events">'+hits.join('')+'</div></details>').join('')
  const moves=spells.length?'<div class="hp-events hp-moves">'+chron(spells)+'</div>':''
  const bag=uses.length?'<details><summary>道具使用记录 · '+uses.length+'</summary><small>可能有连续指令，次数不代表生效次数。</small><div class="hp-events">'+chron(uses)+'</div></details>':''
  return title+(lane?'<div class="hp-events hp-farm">'+lane+'</div>':'')+moves+bag+trades+
    (!lane&&!moves&&!bag&&!trades?'<small>这一格缺少可列的记录，可直接看回放。</small>':'')
}

function focusBlock(seat,offset){
  const panel=get('hs-strip'),chart=panel?.chart
  const row=chart?.rows.find(r=>r.seat===seat)
  const block=row?.blocks[offset]
  if(!block)return false
  const token='s'+seat+'-'+offset
  panel.dataset.focus=token
  for(const b of get('hs-grid').querySelectorAll('[data-block]'))
    b.setAttribute('aria-pressed',String(token===b.dataset.block))
  get('hs-slice').innerHTML=stripBody(block,seat,current.rows[selected].development)
  return true
}

function showStrip(start,token){
  const panel=get('hs-strip')
  if(!panel||!Number.isInteger(start)||start<+panel.dataset.from||start>=+panel.dataset.to)return
  const r=current.rows[selected],d=r.development,g=recordingFor(r.match)
  const ids=(start<600?[...d.ledger.members]:d.roster.map((_,i)=>i)).sort((a,b)=>Number(member(d,b))-Number(member(d,a)))
  if(!g||g.keys.some((k,i)=>k!==d.roster[i]?.[0]))return
  const chart=StudyStage.studyMinute(g,start,ids)
  if(!chart)return
  panel.open=true
  panel.chart=chart
  delete panel.dataset.focus
  const tabs=[]
  if(start>=600)for(let s=+panel.dataset.from;s<+panel.dataset.to;s+=60)
    tabs.push('<button data-stepminute="'+s+'" aria-pressed="'+(start===s)+'">'+t(s)+'</button>')
  const header='<div class="hp-row"><small>'+t(start)+'</small>'+chart.cells.map(c=>
    '<small>+'+n(c.from-start)+'s</small>').join('')+'</div>'
  const matrix=chart.rows.map(({seat,blocks})=>{
    const hero=heroName(d,seat)
    const cells=blocks.map((block,k)=>'<button data-block="s'+seat+'-'+k+'" aria-pressed="false" title="'+hero+' · '+
      t(block.from)+' – '+t(block.to)+'" aria-label="'+hero+' '+t(block.from)+' – '+t(block.to)+'">'+shortCell(block,seat)+'</button>').join('')
    return '<div class="hp-row">'+clockHero(d,seat)+cells+'</div>'
  }).join('')
  get('hs-grid').innerHTML=(tabs.length?'<div class="tabs hp-tabs">'+tabs.join('')+'</div>':'')+
    '<div class="row hp-key"><b>点一格看操作和伤害</b><span><b class="hp-l">兵线</b>　<b class="hp-n">野怪</b>　<b class="hp-d">反补</b></span></div>'+
    header+matrix+'<small class="hp-note">含幻象，可能漏掉召唤物补刀。图标标记施法，无法确认靠它补刀。英雄间直接伤害按秒汇总。空格表示缺少记录。</small>'
  get('hs-slice').replaceChildren()
  const which=/^s(\d)-([0-5])$/.exec(token??'')
  if(which)focusBlock(+which[1],+which[2])
  mark()
}

get('panel').addEventListener('toggle',e=>{
  if(e.target.id!=='hs-strip'||!e.target.isConnected||freeze.open)return
  if(e.target.open&&!e.target.chart)showStrip(Number(e.target.dataset.from))
  else mark()
},true)

function stripClick(b){
  const step=b.dataset.stepminute
  const which=/^s(\d)-([0-5])$/.exec(b.dataset.block??'')
  if(step!==undefined){
    showStrip(Number(step))
    get('hs-grid').querySelector('[data-stepminute="'+step+'"]')?.focus({preventScroll:true})
    return true
  }
  if(!which)return false
  if(focusBlock(+which[1],+which[2])){
    mark()
    const area=get('hs-slice')
    if(area.getBoundingClientRect().bottom>innerHeight)area.scrollIntoView({block:'nearest'})
  }
  return true
}
