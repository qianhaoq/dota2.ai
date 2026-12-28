// Build the local reader from the same public projection as the player.
// Do not inline raw traces, identities, reference answers or tool prompts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { linkHeroNames } from '../packages/review-engine/src/trace/index.js';
import { getStaticHero } from '../packages/review-engine/src/staticHeroes.js';
import { directDamageShares } from '../packages/review-engine/src/trace/directDamage.js';
import { playbackOf } from '../lib/agent/playback.js';
import { namesIn } from '../lib/agent/evidence.js';
import { exampleRun } from './mock-midway.mjs';

const read = path => {
  const file = readFileSync(new URL('../' + path, import.meta.url));
  return JSON.parse(path.endsWith('.gz') ? gunzipSync(file) : file);
};
const clock = seconds => (seconds < 0 ? '−' : '')+
  String(Math.floor(Math.abs(seconds)/60)).padStart(2,'0')+':'+
  String(Math.round(Math.abs(seconds)*10)%600/10).padStart(seconds%1?4:2,'0');
function equipment(items) {
  const keys = items.map(k=>'item_'+k);
  const labels = namesIn(keys,'zh');
  return keys.map((k,i)=>labels[k]||items[i]);
}
const table=(title,headers,rows)=>({title,headers,rows});

function reports() {
  const bosses = read('lib/data/midway/battles.json')[9142103400].sniper;
  const {skills} = read('lib/data/midway/catalog.json');
  const labels = { tidehunter:'潮汐猎人', morphling:'水人', cogliacci:'木偶王' };
  const p = exampleRun.players.find(p=>p.hero_id===35);
  const death = read('evals/pve/cases.json').cases.find(x=>x.mock_trace?.match_id===9149999001).mock_trace.deaths[0];
  return {
    D14: bosses.map(b=>{
      const damage = directDamageShares(b.damage);
      return table(clock(b.time)+' · '+labels[b.boss]+'　'+equipment(b.items.map(i=>i.key)).join('、'),
        ['火枪的直接伤害','数值','占比'],damage.map(d=>[
          d.source ? skills[d.source.slice(2)]?.zh ?? d.source : '来源未标明', d.amount,d.share_of_direct_pct+'%']));
    }),
    D15: [table('火枪阵亡 '+p.deaths+' 次，战报有 '+p.deaths_log.length+' 条死亡记录',
      ['时间','击杀者'],p.deaths_log.map(d=>[clock(d.time),d.key==='npc_dota_boss_cogliacci'?'木偶王':d.key]))],
    D16: [table('模拟战斗 · 只有火枪的记录',['时间','记录'],[
      [clock(death.t-death.state_sample_gap_sec),death.pre_death_hp+' / '+death.pre_death_max_hp+' HP　'+
        equipment(death.ready_defensive_items).join('、')+' 冷却完毕'],
      [clock(death.t),death.fatal_ability+'　'+death.lethal_damage+' '+(death.damage_type==='physical'?'物理伤害':death.damage_type)],
    ])],
  };
}

function publicReport(id,hero) {
  const report=read('evals/coach/opendota/'+id+'.json');
  const p=report.players.find(p=>p.hero_id===hero);
  assert.equal(report.match_id,id);
  const side=r=>r.player_slot>=128;
  const lineup=ours=>report.players.filter(r=>(side(r)===side(p))===ours)
    .map(r=>getStaticHero(r.hero_id)?.nameZh ?? String(r.hero_id)).join('、');
  const tables=[table('终局 · '+clock(report.duration),['阵容与数据','战报'],[
    ['己方',lineup(true)],['对方',lineup(false)],['击杀 / 死亡 / 助攻',[p.kills,p.deaths,p.assists].join(' / ')],['补刀',p.last_hits],
  ])];
  if (Array.isArray(p.times)) tables.push(table('累计数据',['时间','补刀','金钱','经验','己方领先'],
    p.times.map((t,i)=>[clock(t),p.lh_t?.[i],p.gold_t?.[i],p.xp_t?.[i],
      report.radiant_gold_adv?.[i]==null ? null : report.radiant_gold_adv[i]*(side(p)?-1:1)])));
  if (Array.isArray(p.purchase_log)) {
    const labels=equipment(p.purchase_log.map(i=>i.key));
    tables.push(table('购买记录',['时间','物品'],p.purchase_log.map((r,i)=>[clock(r.time),labels[i]])));
  }
  return tables;
}

/** @returns {import('../evals/coach/reading').Material} */
export function material() {
  const fixtures = 'packages/review-engine/test/fixtures/';
  const board=(path,hero,id)=>{
    const trace=linkHeroNames(read(path));
    assert.equal(trace.match_id,id);
    const b=playbackOf(trace,hero,'zh');
    assert.equal(b.status,'ok');
    assert.equal(b.me,hero);
    assert.equal(b.interval,1);
    assert.equal(b.heroes.length,10);
    assert.ok(b.heroes.every(h=>typeof b.names[h.hero]==='string'&&h.samples.length===Math.floor(b.to)-b.from+1));
    return b;
  };
  const firstGame=board(fixtures+'trace-9100904020.json.gz','beastmaster',9100904020);
  const aegisHeld=firstGame.heroes.flatMap(h=>h.items?.find(i=>i.key==='item_aegis')?.held
    ?.map(([t])=>[clock(t),'持有不朽之守护',firstGame.names[h.hero]])??[]);
  const gold=read(fixtures+'gold-9100904020.json.gz');
  const roshan=read(fixtures+'roshan-9100904020.json');
  assert.equal(gold.match_id,9100904020);
  assert.equal(roshan.match_id,9100904020);
  const income=(hero,reason)=>gold.gold.filter(([m,key,r,z])=>m>=25&&m<33&&key==='npc_dota_hero_'+hero&&r===reason&&z>0)
    .reduce((n,r)=>n+r[3],0);
  return {
    boards:{
      9100904020:firstGame,
      9080127650:board('evals/coach/trace-9080127650.json.gz','night_stalker',9080127650),
    },
    tables:{
      ...reports(),
      D08:[table('25:00 至 33:00 前 · 金钱收入分项',['英雄','线上兵','野怪','人头和助攻'],
        ['sven','phantom_assassin'].map(h=>[h==='sven'?'斯温':'幻刺',income(h,13),income(h,14),income(h,12)]))],
      D10:[table('肉山与物品记录',['时间','记录','英雄'],[
        ...roshan.roshan_kills.map(([t,who])=>[clock(t),'击杀肉山',who==='npc_dota_hero_phantom_assassin'?'幻刺':who]),
        ...aegisHeld,
      ])],
      D17:[table('模拟候选池 · 玩家使用兽王',['比赛','模式','录像读取结果'],[
        ['9100904020','普通对局 · 负','可读取'],['9100904021','普通对局 · 胜','录像已失效'],
        ['9100904022','加速模式','不在本轮范围'],['9100904023','普通对局 · 负','未补取'],
      ])],
      D18:publicReport(9080780642,10),
      D19:publicReport(9079097889,54),
      D20:publicReport(9077301945,33),
    },
  };
}

export async function bundleMaterial() {
  const {build}=await import('vite');
  const built=await build({
    configFile:false, publicDir:false, logLevel:'error',
    define:{'process.env.NODE_ENV':JSON.stringify('production')},
    build:{ write:false, target:'es2022', lib:{
      entry:fileURLToPath(new URL('../evals/coach/film.tsx',import.meta.url)), name:'ReaderFilm',formats:['iife'],
    } },
  });
  const {output}=Array.isArray(built)?built[0]:built;
  const js=output.find(v=>v.type==='chunk').code;
  const css=output.find(v=>v.fileName.endsWith('.css')).source;
  assert.doesNotMatch(js,/<\/script/i);
  assert.doesNotMatch(css,/<\/style/i);
  return {js,css,material:material()};
}
