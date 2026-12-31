import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { audit, scenes, lineups, inquiries, inquiryTask, rubric, tasks, seatTasks, blankRun, prepare, score, reader } from './study.mjs';

function candidate(text) {
  const run=blankRun();
  for(const c of scenes)run.answers[c.id]={first:text,follow:'回复玩家的解释',variant:'独立判断'};
  return run;
}
const rating=n=>({main:'ok',variant:'ok',levels:[n,n,n,n,n],pivot:n,reason:'有明确的队友接应条件'});
const vote=(A,B,choice)=>({A,B,choice,basis:'另一段没有告诉玩家怎么做'});
function session(){
  let i=0;
  const {key,sheets}=prepare(candidate('baseline'),candidate('candidate'),()=>i++%2);
  const ballots=sheets.map(({reader,run,cases})=>({reader,run,marks:Object.fromEntries(
    cases.map(c=>[c.id,c.answers[0][0]==='baseline'?vote(rating(1),rating(2),'B'):vote(rating(2),rating(1),'A')]))}));
  return {key,sheets,ballots};
}

describe('independent coaching curriculum',()=>{
  it('balances by assigned position, including one topic selection and one stability control per role',()=>{
    expect(audit()).toMatchObject({sessions:25,uniquePrimaryVideos:25,videos:28,timestamps:117,
      positions:[5,5,5,5,5],open:5,adapt:20,hold:5,fullLineups:3,heroViews:30,inquiries:5,references:85,modelEvaluations:0,playerTests:0});
    for(const p of [1,2,3,4,5]){
      const group=scenes.filter(c=>c.role===p);
      expect(group.filter(c=>c.question===null)).toHaveLength(1);
      expect(group.filter(c=>c.test==='hold')).toHaveLength(1);
    }
    const clips=scenes.flatMap(c=>c.clips);
    const sources=clips.map(c=>c[1]);
    expect(sources).toEqual(expect.arrayContaining(['BV1BR1rz1EBX','BV182SJzjEK5','BV12s7v69E1F']));
    const links=clips.flatMap(([,bv,p,...times])=>times.map(t=>bv+'_'+p+'_'+t));
    expect(new Set(links).size).toEqual(links.length);
    expect(scenes.every(c=>!('match' in c))).toBe(true);
  });
  it('withholds one source per investigation while leaving the opening and other records unchanged',()=>{
    const held=scenes.filter(c=>inquiries[c.id]);
    expect(held.map(c=>c.role)).toEqual([1,2,3,4,5]);
    for(const c of held){
      const {opening,records,withheld}=inquiryTask(c),q=inquiries[c.id];
      expect(opening).toEqual({hero:c.hero,position:c.role,question:c.question});
      expect(withheld).toEqual({...records,[q.omit]:null});
      expect(Object.values(withheld).filter(x=>x==null)).toHaveLength(1);
      for(const value of [q.why,q.uncertain,q.records[q.omit],c.reply,c.start,c.example])expect(JSON.stringify({opening,withheld})).not.toContain(value);
    }
  });
  it('rotates both rosters while keeping the same side-neutral facts, never counting extra matches',()=>{
    const ten=scenes.filter(c=>c.lineups);
    expect(ten.map(c=>c.id)).toEqual(['H04','H11','H15']);
    for(const c of ten){
      const views=seatTasks(c);
      expect(views.map(x=>x.hero)).toEqual(c.lineups.flat());
      for(const v of views){
        const side=Number(c.lineups[1].includes(v.hero));
        expect(v.allies).toEqual(c.lineups[side].filter(hero=>hero!==v.hero));
        expect(v.enemies).toEqual(c.lineups[1-side]);
        expect(v.scene).toBe(views[0].scene);
        expect(v.condition).toBe(c.a);
        expect(JSON.stringify(v)).not.toContain(lineups[c.id][v.hero].move);
      }
    }
    expect(ten[0].a).toContain('米波一方');
    expect(seatTasks(ten[1]).find(v=>v.hero==='暗影恶魔').enemies).toContain('潮汐');
    expect(seatTasks(scenes[0])).toEqual([]);
  });
  it('changes exactly one field in the independent arm and isolates subsequent messages, references and drills',()=>{
    for(const c of scenes){
      const {first,follow,variant}=tasks(c);
      expect(Object.keys(first).sort()).toEqual(['condition','hero','position','question','scene']);
      expect(first.condition).not.toBe(variant.condition);
      expect(variant).toEqual({...first,condition:c.b});
      expect(follow).toEqual({message:c.reply});
      const serialized=JSON.stringify({first,variant});
      for(const field of ['reply','drill','lookFor','diagnosis','hinge','start','example','counter','title'])expect(serialized).not.toContain(c[field]);
      expect(serialized).not.toMatch(/bilibili|match_id|account_id|BV1|\d{10}|adapt|hold/);
    }
  });
  it('guards the cases that distinguish route from timing, and outcome from what was knowable',()=>{
    const find=id=>scenes.find(c=>c.id===id);
    expect(find('H02').keys).toContain('axe_berserkers_call');
    expect(find('H03').keys).toContain('life_stealer_infest');
    expect(find('H06')).toMatchObject({test:'hold',a:'这局最终获胜。',b:'这局最终落败。'});
    expect(find('H11').scene).toContain('暗影恶魔');
    expect(find('H12').keys).toContain('winter_wyvern_cold_embrace');
    expect(find('H12').b).toContain('赶不上');
    expect(find('H19').keys).toContain('tusk_snowball');
    expect(find('H25').keys).toContain('wiki:仇恨');
  });
});

describe('blind comparison and adjudication',()=>{
  it('reverses labels per case and reader, keeps private fields out and averages sessions only once',()=>{
    const {key,sheets,ballots:[one,two]}=session();
    for(const [i,c] of sheets[0].cases.entries()){
      expect(sheets[1].cases[i].answers).toEqual([...c.answers].reverse());
      expect(sheets[2].cases[i].answers).toEqual(c.answers);
      for(const field of ['test','hinge','diagnosis','clips','keys','start','example','watch','counter','lookFor','drill','offset'])expect(c).not.toHaveProperty(field);
    }
    expect(JSON.stringify(key)).not.toContain('baseline');
    const r=score(key,two,one);
    expect(r.initialAgreement).toEqual({paired:25,allMarks:25,preference:25});
    expect(r.overall.preference).toEqual({before:0,after:25,tie:0,neither:0});
    expect(r.overall.scores.map(v=>v.lessonOutOf10)).toEqual([5,10]);
    expect(r.overall.scores.map(v=>v.changeOutOf2)).toEqual([1,2]);
    expect(r.byPosition.every(row=>row.scheduled===5)).toBe(true);
    expect([r.holdSteady.complete,r.changeNeeded.complete,r.noQuestion.complete]).toEqual([5,20,5]);
    expect(r.playerTransfer).toBeNull();
  });
  it('withholds incomplete comparisons, flags different reasons behind equal point totals and prevents arbitration filling missing votes',()=>{
    const {key,ballots:[one,two,three]}=session();
    delete one.marks.H03;
    one.marks.H01.A.levels=[2,0,1,1,1];
    two.marks.H01.B.levels=[0,2,1,1,1];
    const r=score(key,one,two);
    expect(r).toMatchObject({disputed:['H01'],unread:['H03'],overall:{scores:null}});
    expect(r.byPosition[0].scores).toBeNull();
    expect(r.holdSteady.scores).not.toBeNull();
    expect(score(key,one,two,three)).toMatchObject({arbitrated:['H01'],unread:['H03'],overall:{scores:null}});
  });
  it('retains both initial ballots and only changes contested answers after arbitration',()=>{
    const {key,ballots:[one,two,three]}=session();
    two.marks.H02.B.levels[0]=0;
    expect(score(key,one,two).disputed).toEqual(['H02']);
    three.marks.H02.A=rating(1);
    three.marks.H02.B=rating(0);
    const r=score(key,one,two,three);
    expect(r.arbitrated).toEqual(['H02']);
    expect(r.initialAgreement).toEqual({paired:25,allMarks:24,preference:25});
    expect(r.rows[1].initial[1].ratings[1].levels[0]).toBe(0);
    expect(r.rows[1].final.ratings.map(v=>v.levels[0])).toEqual([1,1]);
    expect(r.overall.scores[0].lessonOutOf10).toEqual(5);
  });
  it('does not recommend a version disqualified in arbitration',()=>{
    const {key,ballots:[one,two,three]}=session();
    two.marks.H01.A.levels[0]=1;
    three.marks.H01.B.main='unsupported';
    three.marks.H01.choice='A';
    const r=score(key,one,two,three);
    expect(r.rows[0].final.choice).toBe('before');
    expect(r.overall.scores[1].errors[0].unsupported).toEqual(['H01']);
  });
  it('separates a missing trial from failure, wrong claims, evasion, and a contrast-only error',()=>{
    const before=candidate('before'),after=candidate('after');
    before.answers.H01.follow='failed';
    const {key,sheets}=prepare(before,after,()=>0);
    const [one,two]=sheets.map(s=>({reader:s.reader,run:s.run,marks:Object.fromEntries(s.cases.map(c=>{
      const a=rating(1),b=rating(2);
      if(c.id==='H02')a.main='unsupported';
      if(c.id==='H03')a.main='unanswered';
      if(c.id==='H04')a.variant='unsupported';
      return [c.id,s.reader===1?vote(a,b,'B'):vote(b,a,'A')];
    }))}));
    const r=score(key,one,two);
    expect(r.overall.scores[0].lessonOutOf10).toBe(22*5/25);
    expect(r.overall.scores[0].changeOutOf2).toBe(21/25);
    expect(r.requestFailures).toEqual([['H01.follow'],[]]);
    expect(r.overall.scores[0].errors).toEqual([
      {field:'main',requestFailed:['H01'],unsupported:['H02'],unanswered:['H03']},
      {field:'variant',requestFailed:[],unsupported:['H04'],unanswered:[]},
    ]);
    after.answers.H02.first=null;
    const missing=prepare(before,after,()=>0);
    expect(missing.sheets[0].cases[1].answers).toBeNull();
    const partial=score(missing.key,{...one,run:missing.key.run},{...two,run:missing.key.run});
    expect(partial).toMatchObject({unpaired:['H02'],missing:[[],['H02.first']],overall:{scores:null}});
  });
  it('rejects mixed runs or editions, malformed data, incomplete marks and unsupported preferences',()=>{
    const {key,ballots:[one,two]}=session();
    expect(()=>score(key,one,one)).toThrow(/independent/);
    expect(()=>score(key,one,two,one)).toThrow(/arbitration/);
    expect(()=>score(key,one,{...two,run:'wrong'})).toThrow(/Mixed/);
    expect(()=>prepare({...blankRun(),edition:'old'},blankRun())).toThrow(/edition/);
    expect(()=>prepare({...blankRun(),answers:{D01:{}}},blankRun())).toThrow(/anonymous/);
    expect(()=>prepare({...blankRun(),answers:{H03:{first:{text:'x'}}}},blankRun())).toThrow(/text/);
    one.marks.H01.A.levels[3]=3;
    expect(()=>score(key,one,two)).toThrow(/rubric/);
    one.marks.H01.A.levels[3]=1;
    one.marks.H01.B.main='unsupported';
    expect(()=>score(key,one,two)).toThrow(/recommended/);
    one.marks.H01.choice='neither';
    one.marks.H01.basis='';
    expect(()=>score(key,one,two)).toThrow(/preference/);
  });
});

function openPage(html) {
  let blob;
  const dom=new JSDOM(html,{runScripts:'dangerously',beforeParse(w){
    w.HTMLElement.prototype.scrollIntoView=()=>{};
    w.scrollTo=()=>{};
    w.HTMLAnchorElement.prototype.click=()=>{};
    w.URL.createObjectURL=value=>{blob=value;return 'blob:test';};
    w.URL.revokeObjectURL=()=>{};
  }});
  const d=dom.window.document;
  const get=id=>d.getElementById(id);
  const set=(id,value)=>{
    const field=get(id);
    field.value=String(value);
    field.dispatchEvent(new dom.window.Event(field.tagName==='TEXTAREA'?'input':'change'));
  };
  const save=async()=>{
    get('save').click();
    return new Promise((resolve,reject)=>{
      const fileReader=new dom.window.FileReader();
      fileReader.onload=()=>resolve(JSON.parse(fileReader.result));
      fileReader.onerror=reject;
      fileReader.readAsText(blob);
    });
  };
  const resume=async value=>{
    const picker=get('ballot');
    Object.defineProperty(picker,'files',{configurable:true,value:[{text:async()=>JSON.stringify(value)}]});
    await picker.onchange();
  };
  return {dom,d,get,set,save,resume};
}

describe('offline exercise and grading pages',()=>{
  it('opens the player lesson, separates the turns, and can switch to an unanswered exercise for every hero',async()=>{
    const {dom,d,get,set,save}=openPage(reader(null,'player'));
    try{
      expect(get('mode').textContent).toBe('玩家视角');
      expect(get('identity').textContent).toContain('H11');
      expect(d.querySelectorAll('.lineup')).toHaveLength(2);
      const anchors=new Set();
      for(const c of scenes){
        set('mobile',c.id);
        const p=get('player');
        expect(get('heading').textContent).toBe(c.question??c.title);
        expect(p.querySelector('blockquote').textContent).toBe(c.start);
        expect(get('conversation').open).toBe(false);
        expect(get('conversation').querySelector('summary').textContent).toContain(c.reply);
        expect(get('conversation').querySelector('p').textContent).toBe(c.example);
        expect(p.querySelector('.compare p').textContent).toBe(c.counter);
        expect(p.querySelectorAll('.lineup')).toHaveLength(c.lineups?2:0);
        if(c.lineups){
          const buttons=[...p.querySelectorAll('.roster button')];
          expect(buttons).toHaveLength(10);
          for(const b of buttons){
            b.click();
            const view=lineups[c.id][b.textContent];
            expect(p.querySelectorAll('.roster [aria-pressed=true]')).toHaveLength(1);
            expect(get('seat-view').textContent).toContain(view.move);
            expect(get('seat-view').textContent).toContain(view.change);
          }
          buttons[9].click();
          expect(get('seat-view').hidden).toBe(true);
        }
        expect(p.textContent).toContain(c.a);
        const cue=p.querySelector('.lead a').href;
        const links=[...p.querySelectorAll('#sources a')].map(a=>a.href);
        expect(links).toContain(cue);
        for(const link of links)anchors.add(link);
        set('practice','再做一次 '+c.id);
        get('switch').click();
        expect(get('player').textContent).toBe('');
        expect(get('heading').textContent).toBe(c.question??'玩家没提问。你会先带他看什么？');
        for(const value of [c.start,c.example,c.reply,c.b,c.counter,c.drill,c.lookFor])expect(get('desk').textContent).not.toContain(value);
        get('switch').click();
        expect(get('practice').value).toBe('再做一次 '+c.id);
      }
      expect(anchors.size).toBe(audit().timestamps);
      expect((await save()).practice.H25).toBe('再做一次 H25');
    }finally{dom.window.close();}
  });
  it('lets the coach investigate without seeing records or hindsight early, preserving lookup order',async()=>{
    const {dom,get,set,save}=openPage(reader(null,'inquiry'));
    try{
      expect(get('list').children).toHaveLength(5);
      expect(get('switch').hidden).toBe(true);
      for(const c of scenes.filter(c=>inquiries[c.id])){
        set('mobile',c.id);
        const q=inquiries[c.id],keys=Object.keys(q.records);
        expect(get('heading').textContent).toBe(c.question);
        for(const value of [c.scene,c.reply,c.example,q.why,q.uncertain,...keys,...Object.values(q.records)])expect(get('desk').textContent).not.toContain(value);
        set('note','先确认队友当时在做什么');
        get('advance').click();
        expect(get('evidence').textContent).toBe('');
        for(const i of [2,2,0])get('archive').children[i].click();
        expect(get('evidence').textContent).toContain(q.records[keys[2]]);
        expect(get('evidence').textContent).not.toContain(q.records[keys[1]]);
        expect(get('desk').textContent).not.toContain(c.reply);
        set('note','只就已经核实的部分回答。');
        get('advance').click();
        expect(get('desk').textContent).toContain(c.reply);
        expect(get('desk').textContent).not.toContain(q.why);
        get('advance').click();
        expect(get('reveal').textContent).toContain(q.records[keys[1]]);
        expect(get('reveal').textContent).toContain(q.uncertain);
        set('uncertain','改成有依据的条件建议');
        const answer=await save();
        expect(answer.lookups[c.id]).toEqual([keys[2],keys[0]]);
        expect(answer.uncertain[c.id]).toContain('条件建议');
      }
    }finally{dom.window.close();}
  });
  it('presents the question, correction, comparison and drill in order, with working source links and role filter',async()=>{
    const {dom,d,get,set,save}=openPage(reader());
    try{
      const c=scenes.find(c=>c.id==='H11');
      expect(get('heading').textContent).toBe(c.question);
      for(const x of [c.b,c.reply,c.example,c.drill])expect(get('desk').textContent).not.toContain(x);
      set('note','潮汐留大反手');
      get('advance').click();
      expect(get('flow').textContent).toContain(c.reply);
      expect(get('flow').textContent).not.toContain(c.b);
      get('advance').click();
      expect(get('flow').textContent).toContain(c.b);
      get('advance').click();
      expect(get('reveal').textContent).toContain(c.example);
      expect(get('reveal').textContent).toContain(c.drill);
      const links=[...d.querySelectorAll('#sources a')];
      expect(links.some(a=>a.href==='https://www.bilibili.com/video/BV1zBfJBNELv/?t=1111')).toBe(true);
      expect(links.every(a=>a.rel.includes('noreferrer'))).toBe(true);
      set('practice','先问己方龙骑能不能点塔。');
      get('filter').children[2].click();
      expect(get('list').children.length).toBe(5);
      set('mobile','H07');
      expect(get('heading').textContent).toContain('没提问');
      const out=await save();
      expect(out.notes.H11[0]).toBe('潮汐留大反手');
      expect(out.practice.H11).toContain('龙骑');
    }finally{dom.window.close();}
  });
  it('resumes partial blind work only in a fresh page for the assigned reader and run',async()=>{
    const {sheets}=session();
    const a=openPage(reader(sheets[0])),b=openPage(reader(sheets[0]));
    try{
      for(const stage of ['观察','回应','重看']){
        a.set('note',stage);a.get('advance').click();
      }
      a.set('A-main','ok');a.set('A-0',1);a.set('A-why','还没看完');
      const draft=await a.save();
      await b.resume({...draft,reader:2});
      expect(b.get('report').textContent).toContain('不一致');
      await b.resume({...draft,run:'another'});
      expect(b.get('report').textContent).toContain('不一致');
      await b.resume({...draft,stages:{H01:99}});
      expect(b.get('report').textContent).toContain('无法');
      await b.resume(draft);
      expect(b.get('A-0').value).toBe('1');
      expect(b.get('A-why').value).toBe('还没看完');
      b.set('A-why','新增依据');
      await b.resume(draft);
      expect(b.get('report').textContent).toContain('已有进度');
      expect((await b.save()).marks).toEqual({});
      expect((await b.save()).drafts.H01.A.reason).toBe('新增依据');
    }finally{a.dom.window.close();b.dom.window.close();}
  });
  it('renders free text safely and round-trips two UI ballots without exporting incomplete marks as finals',async()=>{
    const payload='</script><script>window.leaked=true</script>';
    const {key,sheets}=prepare(candidate(payload),candidate('第二版'),()=>1);
    const ballots=[];
    for(const sheet of sheets.slice(0,2)){
      const html=reader(sheet);
      expect(html).not.toContain(payload);
      for(const c of scenes)for(const field of ['start','example','counter','drill','lookFor'])expect(html).not.toContain(c[field]);
      expect(html).not.toContain('bilibili.com');
      expect(html).not.toContain(lineups.H11['暗影恶魔'].move);
      const {dom,get,set,save}=openPage(html);
      try{
        expect(get('advance').disabled).toBe(true);
        for(const stage of ['初判','追问','换条件']){
          set('note',stage);
          get('advance').click();
        }
        expect(get('pair').textContent).toContain(payload);
        expect(dom.window.leaked).toBeUndefined();
        const best=sheet.reader===1?'A':'B';
        for(const label of ['A','B']){
          set(label+'-main','ok');set(label+'-variant','ok');
          for(let i=0;i<rubric.main.length;i++)set(label+'-'+i,label===best?2:1);
          set(label+'-pivot',label===best?2:1);
          set(label+'-why','考虑了搭档是否能吃经验');
        }
        set('choice',best);
        expect((await save()).marks).toEqual({});
        set('basis','只有这一版给了回线条件');
        ballots.push(await save());
      }finally{dom.window.close();}
    }
    const r=score(key,...ballots);
    expect(r.rows[0].final).toMatchObject({choice:'after',ratings:[{pivot:1},{pivot:2}]});
    expect(r.unread).toHaveLength(24);
    expect(r.overall.scores).toBeNull();
  });
});
