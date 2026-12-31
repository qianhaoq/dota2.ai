// Local whole-match protocol. The reader gets only what a player saw,
// never an answer key, old exam questions, hidden model messages or traces.
import assert from 'node:assert/strict';
import {createHash,randomInt,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';

export const dimensions=[
  ['这局怎么赢','只复述赛果或面板','提出方向，没说何时成立','具体到谁创造窗口、靠什么拿资源、哪些条件会让计划失效'],
  ['哪里做得好','泛夸或只夸结果','点出好的一手，没解释收益','举出录像里的选择，解释当时为什么合理。败局也找有效决策'],
  ['哪里可以改','只报死亡、甩锅或事后诸葛亮','指出问题，替代方案缺条件或代价','倒回仍有选择的时刻，比较另一种可执行的走法及代价。证据不足可以解释为何不能判错'],
  ['阵容与反制','给英雄贴标签或忽略对手','知道关键技能，没查这波能否配合','说明双方具体分工、交手顺序与反制，结合当时等级、距离、装备和控制核实'],
  ['局势与运营','只说打、刷、推','提到兵线或时间，缺少取舍','把交战或避战接到地图收益，讲清应争什么、能换什么、何时该撤'],
];
export const objections={
  unsupported:'影响判断的关键事实无依据，或编造视野、按键与意图',
  wrongMoment:'指错一波、视角或关键证据',
  hindsight:'只凭后果断言当时能做到',
  asksFirst:'不补充意图或先答题就不给分析',
  homework:'用下一局任务或打卡代替本局建议，或另行布置作业',
  failed:'未交付复盘',
};
const phase=['hold','stall','recover','quiet'];
const versions=['before','after'];
const languages=['zh','en','ru','es'];
const text=x=>typeof x==='string' && !!x.trim();
const version=createHash('sha256').update(JSON.stringify([1,dimensions,objections])).digest('hex');
export function roster(split) {
  const rounds={pilot:1,holdout:5}[split];
  assert.ok(rounds===1 || rounds===5,'Expected pilot or holdout');
  const games=[];
  for (let i=0;i<rounds;i++) for (let role=1;role<=5;role++) for (const situation of phase) {
    games.push({match_id:null,source:null,hero:null,lang:null,role,phase:situation,question:null});
  }
  return {split,games};
}

// Preserve the visible words and trace pointers. Explicit projection also
// keeps server metadata, cost, prompt versions and author labels out of A/B.
function visible(review) {
  const evidence=xs=>(xs??[]).map(({clock,fact,refs})=>({clock,fact,refs}));
  const notes=xs=>(xs??[]).map(({title,detail,claim,actions,evidence:source})=>({
    title,body:detail??claim,evidence:evidence(source),
    actions:(actions??[]).map(({when,do:move,why})=>[when,move,why].filter(text).join(' ')),
  }));
  const draft=review.draft_blueprint,plan=review.game_plan;
  const roles=xs=>(xs??[]).map(({hero,job})=>[hero,job].join(' · '));
  return {
    verdict:review.verdict,why:plan?.why,evidence:evidence(plan?.evidence),
    strengths:draft?.our_strengths,threats:draft?.our_weaknesses,path:draft?.win_condition,
    allies:roles(draft?.my_team_roles),opponents:roles(draft?.enemy_roles),fight:draft?.teamfight_steps,
    bright:notes(review.highlights),adjust:notes(review.findings),story:notes(review.story),
    tempo:(plan?.tempo_check??[]).map(x=>({title:x.should,body:x.actual,evidence:evidence(x.evidence)})),
    gaps:review.blind_spots,
  };
}
const files=dir=>readdirSync(new URL(dir,import.meta.url));
const known=new Set([
  '9100904020','9080127650',
  ...files('../reviews/').map(file=>file.split('.')[0]),
  ...JSON.parse(readFileSync(new URL('../coach/cases.json',import.meta.url),'utf8')).map(c=>String(c.match)),
  ...files('../../src/fixtures/coach/').flatMap(f=>/^match(\d+)\./.exec(f)?.[1]??[]),
]);

function missingCells(split,games) {
  if(split==='development') return null;
  const result={};
  const key=g=>g.role+'-'+g.phase;
  for(const g of roster(split).games) result[key(g)]=(result[key(g)]??0)+1;
  for(const g of games) {
    assert.ok(Object.hasOwn(result,key(g)),'Unknown stratum');
    result[key(g)]--;
  }
  return result;
}

function validateGames({split,games},ids=new Set(),sources=new Set()) {
  assert.ok(['development','pilot','holdout'].includes(split) && Array.isArray(games) && games.length);
  for(const g of games) {
    const id=String(g.match_id);
    assert.ok(/^[1-9]\d{0,12}$/.test(id) && /^[a-z][a-z0-9_]*$/.test(g.hero??'') && languages.includes(g.lang),'Missing game, hero or language');
    assert.ok(!ids.has(id),'One vote per independent game');
    ids.add(id);
    assert.equal(g.question,null,'Primary evaluation begins with no question');
    const source=text(g.source) && g.source.trim().normalize('NFKC').toLowerCase();
    assert.ok(source && !sources.has(source),'Repeated or missing source group');
    sources.add(source);
    if(split!=='development') {
      assert.ok(!known.has(id),'Public development game cannot be held out');
      assert.ok(Number.isInteger(g.role) && g.role>=1 && g.role<=5 && phase.includes(g.phase),'Missing stratum');
    }
  }
}

// Run before model calls. Compare anonymous source groups across splits;
// outstanding slots and accidental replacements are both visible here.
export function auditSplits(pilot,holdout,development) {
  assert.equal(pilot.split,'pilot');
  assert.equal(holdout.split,'holdout');
  if(development) assert.equal(development.split,'development');
  const ids=new Set(), sources=new Set();
  for(const group of development?[pilot,holdout,development]:[pilot,holdout]) {
    validateGames(group,ids,sources);
    const cells=missingCells(group.split,group.games);
    if(cells) assert.ok(Object.values(cells).every(n=>n===0),'Unbalanced '+group.split+' strata');
  }
  return {pilot:pilot.games.length,holdout:holdout.games.length,development:development?.games.length??null,independentSources:sources.size};
}

export function prepareMatches(manifest,before,after,flip=()=>randomInt(2)) {
  validateGames(manifest);
  const {split,games}=manifest;
  const run=randomUUID();
  const key={version,run,split,games:{}};
  const sheets=[1,2,3].map(reader=>({version,run,reader,dimensions,objections,cases:[]}));
  for(const g of games) {
    const id=String(g.match_id);
    const reports=[before,after].map(run=>{
      const record=run?.[id];
      assert.ok(record,'Absent run for '+id+'. Use an explicit failure for a failed request.');
      if(record.failed===true) {
        assert.equal(Object.keys(record).length,1,'Do not omit a delivered review');
        return null;
      }
      assert.ok(String(record.match_id)===id && g.hero===record.hero && g.lang===record.lang,'Mismatched seat, game or language');
      assert.ok(text(record.verdict),'Use an explicit failure when no report reached the player');
      return visible(record);
    });
    const offset=flip();
    assert.ok(offset===0 || offset===1);
    const panel=randomUUID();
    key.games[panel]={id,role:g.role,phase:g.phase,lang:g.lang,offset,failed:reports.map(v=>v===null)};
    for(const sheet of sheets) {
      const first=(sheet.reader===2)?1-offset:offset;
      sheet.cases.push({panel,id,hero:g.hero,lang:g.lang,reports:[reports[first],reports[1-first]]});
    }
  }
  return {key,sheets};
}

export function matchReader(sheet) {
  const html=readFileSync(new URL('./fullReader.html',import.meta.url),'utf8');
  return html.replace('/*PAYLOAD*/',()=>JSON.stringify(sheet).replaceAll('<','\\u003c'));
}

function eligible(scores,choice) {
  const ok=scores.map(v=>!v.errors.length);
  return choice==='neither' || (choice==='tie' ? ok.every(Boolean) : ok[versions.indexOf(choice)]===true);
}
function decode(sheet,panel,g) {
  const m=sheet?.marks?.[panel];
  if (!m) return null;
  const first=sheet.reader===2 ? 1-g.offset : g.offset;
  assert.ok(text(m.reference) && text(m.basis),'Missing independent assessment or preference reason');
  const order=first?[1,0]:[0,1];
  assert.ok(Array.isArray(m.ratings) && m.ratings.length===2);
  const scores=order.map((side,i)=>{
    const r=m.ratings[side];
    assert.ok(text(r.reason) && Array.isArray(r.errors) && r.errors.every(e=>Object.hasOwn(objections,e)));
    assert.ok(new Set(r.errors).size===r.errors.length && g.failed[i]===r.errors.includes('failed'),'Invalid delivery record');
    assert.ok(Array.isArray(r.marks) && r.marks.length===dimensions.length && r.marks.every(n=>[0,1,2].includes(n)));
    assert.ok(!g.failed[i] || r.marks.every(n=>n===0),'An undelivered review cannot score');
    const raw=r.marks.reduce((a,n)=>a+n,0);
    return {marks:r.marks,errors:[...r.errors].sort(),raw,points:r.errors.length?0:raw};
  });
  const choice=['A','B'].includes(m.choice)?versions[order[m.choice==='A'?0:1]]:m.choice;
  assert.ok(['A','B','tie','neither'].includes(m.choice) && eligible(scores,choice),'Cannot recommend a disqualified report');
  return {scores,choice};
}
function stats(rows) {
  if (!rows.length || rows.some(r=>!r.final)) return null;
  const mean=f=>rows.reduce((sum,r)=>sum+f(r.final),0)/rows.length;
  const preferences=Object.fromEntries([...versions,'tie','neither'].map(c=>[c,rows.filter(r=>r.final.choice===c).length]));
  return {
    games:rows.length,preferences,net:(preferences.after-preferences.before)/rows.length,
    versions:versions.map((label,i)=>({
      label,mean:mean(f=>f.scores[i].points),
      rawDimensions:dimensions.map(([name],j)=>[name,mean(f=>f.scores[i].marks[j])]),
      disqualified:rows.filter(r=>r.final.scores[i].errors.length).length,
      issues:Object.fromEntries(Object.keys(objections).map(k=>[k,rows.filter(r=>r.final.scores[i].errors.includes(k)).length])),
    })),
  };
}
// One paired vote is -1, 0 or +1. In each role × phase cell, draw as
// many games with replacement as originally observed. Count all possible
// sums by convolution, avoiding seed-dependent endpoints. The percentiles
// describe a bootstrap estimate, not an exact population confidence bound.
function netInterval(rows) {
  const cells=new Map();
  for(const r of rows) {
    const cell=r.role+'-'+r.phase;
    if(!cells.has(cell)) cells.set(cell,[0,0,0]);
    cells.get(cell)[{before:0,tie:1,neither:1,after:2}[r.final.choice]]++;
  }
  let counts=[1n], variable=0;
  for(const weights of cells.values()) {
    if(weights.filter(Boolean).length>1) variable++;
    const n=weights.reduce((sum,k)=>sum+k,0);
    for(let i=0;i<n;i++) {
      const next=Array(counts.length+2).fill(0n);
      for(const [k,mass] of counts.entries()) for(const [v,w] of weights.entries()) next[k+v]+=mass*BigInt(w);
      counts=next;
    }
  }
  const total=counts.reduce((s,n)=>s+n,0n);
  const percentile=n=>{
    let mass=0n;
    const index=counts.findIndex(c=>(mass+=c)*40n>=total*n);
    return (index-rows.length)/rows.length;
  };
  return {method:'stratified_paired_bootstrap',strata:cells.size,variableStrata:variable,
    lower:variable?percentile(1n):null,upper:variable?percentile(39n):null};
}

export function scoreMatches(key,one,two,three) {
  assert.ok(version===key.version && text(key.run) && Object.keys(key.games).length,'Missing assignment');
  for(const [i,sheet] of (three?[one,two,three]:[one,two]).entries()) {
    assert.ok(sheet.reader===i+1 && sheet.version===version && sheet.run===key.run,'Mixed panels, runs or rubrics');
    assert.ok(sheet.marks && Object.keys(sheet.marks).every(k=>Object.hasOwn(key.games,k)));
  }
  const rows=Object.entries(key.games).map(([panel,g])=>{
    const a=decode(one,panel,g), b=decode(two,panel,g);
    const base={id:g.id,role:g.role,phase:g.phase,lang:g.lang};
    if(!a || !b) return {...base,state:'unread'};
    const agree=a.scores.map((x,i)=>JSON.stringify(x)===JSON.stringify(b.scores[i]));
    if(agree.every(Boolean) && a.choice===b.choice) return {...base,state:'agree',final:a};
    const c=decode(three,panel,g);
    if(!c) return {...base,state:'disputed'};
    // Preserve every agreed version. A third ballot cannot replace those grades.
    const scores=agree.map((same,i)=>same?a.scores[i]:c.scores[i]);
    const choice=a.choice===b.choice && eligible(scores,a.choice)?a.choice:c.choice;
    return eligible(scores,choice)?{...base,state:'resolved',final:{scores,choice}}:{...base,state:'disputed'};
  });
  const filter=state=>rows.filter(r=>r.state===state).map(r=>r.id);
  const group=field=>Object.fromEntries([...new Set(rows.map(r=>r[field]).filter(Boolean))]
    .map(value=>[value,stats(rows.filter(r=>r[field]===value))]));
  const coverage=missingCells(key.split,rows);
  const incomplete=coverage && Object.values(coverage).some(n=>n!==0);
  const overall=incomplete ? null : stats(rows);
  if(overall && key.split==='holdout') overall.net95=netInterval(rows);
  return {split:key.split,coverage,unread:filter('unread'),disputed:filter('disputed'),resolved:filter('resolved'),
    initialAgreements:filter('agree').length,overall,
    byRole:group('role'),byPhase:group('phase'),byLang:group('lang'),rows};
}
