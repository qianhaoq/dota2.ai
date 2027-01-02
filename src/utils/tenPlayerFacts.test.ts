import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import { describe,expect,it } from 'vitest';
import { readerScoreboard, traceShop, supportPurchases, studySkills } from '../../lib/agent/matchFacts.js';
import { buildScoreboard } from '../../lib/agent/scoreboard.js';
import { playbackOf } from '../../lib/agent/playback.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import type { CoachReport } from '../coach/types';
import {atTime,type Playback} from '../studio/playback';

const read=()=>linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9091400302.json.gz',import.meta.url))).toString()));
const match=()=>JSON.parse(readFileSync(new URL('../fixtures/coach/match9091400302.parsed.json',import.meta.url),'utf8'));
const board=readerScoreboard(match()) as unknown as CoachReport;
const replay=playbackOf(read(),'tidehunter','zh') as Playback;
describe('ten-player projections',()=>{
  it('uses a suffix for time-local damage and positions only, even when it captures the Ancient',()=>{
    const t=read(),from=1200;
    const late={...t,t0:from,n:t.n-from,damage:t.damage.filter(([s]:number[])=>s>=from),
      wards:t.wards.filter(([s]:number[])=>s>=from),item_uses:t.item_uses.filter(([s]:number[])=>s>=from)};
    const b=playbackOf(late,'tidehunter','zh') as Playback;
    expect(b).toMatchObject({from,end:'ancient',facts:{complete:false}});
    expect(b.facts!.players).toHaveLength(10);
    expect(b.facts!.hits!.filter(h=>h[2]===0).reduce((n,h)=>n+h[4],0)).toBe(50443);
    expect(b.facts!.wards!.length).toBeGreaterThan(0);
    for(const row of b.facts!.players) expect(row).toMatchObject({taken:null,placed:null,support:null});
    expect(replay.facts?.complete).toBe(true);
  });
  it('keeps unowned ward points on the map and withholds exact totals',()=>{
    const trace=read();
    const facts=(playbackOf({...trace,item_uses:undefined},'tidehunter','en') as Playback).facts!;
    expect(facts.wards).toHaveLength(98);
    expect(facts.wards!.every((w:any[])=>w[6]===null)).toBe(true);
    expect(facts.players.map(p=>p.placed)).toEqual(Array(10).fill(null));
    expect(replay.facts!.players[0].placed).toEqual([null,4]);
    expect(replay.facts!.players[5].placed).toEqual([0,null]);
  });
  it('records both Dark Willow upgrades but only three ultimate skill points',()=>{
    const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(
      new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url))).toString()));
    const rows=studySkills(trace,9)!;
    expect(rows.filter(r=>r[4]==='ultimate').map(r=>r.slice(0,4))).toEqual([
      [517.9,'dark_willow_bedlam',1,6],[1400.5,'dark_willow_bedlam',2,12],[2151.2,'dark_willow_bedlam',3,18],
    ]);
    expect(rows.filter(r=>r[4]==='linked').map(r=>r.slice(0,4))).toEqual([
      [517.9,'dark_willow_terrorize',1,6],[1400.5,'dark_willow_terrorize',2,12],[2151.2,'dark_willow_terrorize',3,18],
    ]);
  });
  it('keeps item order, duplicates, neutral, enchantment, backpack, upgrades and unknowns independent',()=>{
    const [tide,,warlock,pudge]=board.players;
    expect(tide.detail?.gear).toEqual({main:['lotus_orb','phase_boots','blink','ghost','consecrated_wraps','mage_slayer'],
      neutral:'unrelenting_eye',enchantment:'enhancement_brawny',scepter:false,shard:true,backpack:['','','']});
    expect(pudge.detail?.gear.main.filter(v=>v==='bracer')).toHaveLength(2);
    expect(warlock.detail?.gear.main[2]).toBe('');
    expect(warlock.detail?.gear.main[5]).toBe('');
    expect(board.players[5].detail?.gear.backpack).toContain('magic_wand');
    const raw=match();
    Object.assign(raw.players[0],{item_0:null,item_1:9900000,item_2:0,aghanims_shard:undefined});
    const first=(readerScoreboard(raw) as unknown as CoachReport).players[0].detail;
    expect(first?.gear.main.slice(0,3)).toEqual([null,null,'']);
    expect(first?.gear.shard).toBeNull();
    expect(buildScoreboard(match()).players[0]).not.toHaveProperty('detail');
  });
  it('cross-checks every incoming total using independent, non-overlapping sources',()=>{
    expect(board.players[0].detail?.taken).toMatchObject({total:67948,enemy:64605,other:3343});
    expect(board.players[0].detail?.taken?.sources[0]).toEqual([70,32183]);
    expect(replay.facts?.players).toHaveLength(10);
    board.players.forEach((p,i)=>{
      const parsed=p.detail!.taken!;
      expect(parsed.sources.reduce((s,r)=>s+r[1],0)+parsed.other!).toBe(parsed.total);
      expect(replay.facts!.players[i].taken?.total).toEqual(parsed.total);
      expect(replay.facts!.hits!.filter(r=>r[2]===i).reduce((s,r)=>s+r[4],0)).toBe(parsed.total);
    });
    const altered=match();
    altered.players[0].damage_taken.npc_dota_hero_ursa=null;
    altered.players[1].damage_taken={};
    altered.players[2].damage_taken=undefined;
    const ps=(readerScoreboard(altered) as unknown as CoachReport).players;
    expect(ps[0].detail?.taken?.total).toBeNull();
    expect(ps[1].detail?.taken).toBeNull();
    expect(ps[2].detail?.taken).toBeNull();
  });
  it('keeps matching original events and counts separately from uses and placements',()=>{
    const [me,shaman]=board.players.map(p=>p.detail!);
    expect(me.support?.estimate).toBe(360);
    expect(me.support?.orders[1].times).toEqual([1804,1804,2000,2082]);
    expect(replay.facts?.players[0].support?.orders[1].times).toEqual([1804.4,1804.6,2000.1,2082.2]);
    expect(shaman.buys![0][0]).toBeLessThan(0);
    expect(shaman.support?.orders.map(x=>x.quantity)).toEqual([4,7,4,4,0]);
    expect(shaman.used).toMatchObject({dust:4,smoke_of_deceit:3});
    expect(shaman.vision.placed).toEqual([3,8]);
    expect(replay.facts?.wards?.filter(r=>r[6]===1)).toHaveLength(11);
    const t=read();
    const orig=traceShop(t,0);
    const row=t.purchases.find((r:number[])=>t.names[r[1]]===t.heroes[0].npc);
    t.purchases.push([...row]);
    expect(traceShop(t,0)).toEqual(orig);
    t.purchases.push([row[0]+1,...row.slice(1)]);
    expect(traceShop(t,0)).toBeNull();
    expect(supportPurchases([[4,'ward_dispenser',1],[4,'gem',2]],{gem:900})?.estimate).toBe(900);
    expect(supportPurchases([[4,'dust',1]],{dust:80},{dust:2})?.estimate).toBeNull();
    expect(supportPurchases([[4,'dust',1]],{})?.estimate).toBeNull();
  });
  it('separates purchase, hold, cast and use and does not expose a future purchase as held',()=>{
    const tide=replay.facts!.players[0];
    expect(tide.skills!.slice(0,1)[0].slice(0,4)).toEqual([.1,'tidehunter_gush',1,1]);
    expect(tide.buys!.find(b=>b[1]==='blink')?.[0]).toBe(1760.7);
    const blink=replay.heroes[0].items!.find(x=>x.key==='item_blink')!;
    expect(atTime(blink.held,1771.9)).toBeTruthy();
    expect(atTime(blink.held,1760.7)).toBeUndefined();
    expect(atTime(blink.held,1741.2)).toBeUndefined();
    expect(replay.events.find(e=>e.key==='tidehunter_ravage' && e.t===1741.2)).toBeTruthy();
    expect(replay.events.find(e=>e.actor===0 && e.key==='item_blink')?.t).toBe(1783);
  });
  it('blanks source streams without inventing zeros, players or upgrade decisions',()=>{
    const raw=match(),t=read();
    for (const k of ['gold_t','obs_placed','sen_placed','purchase_log','item_uses','obs_log']) delete raw.players[0][k];
    const d=(readerScoreboard(raw) as unknown as CoachReport).players[0].detail;
    expect(d).toMatchObject({support:null,buys:null,earned:null,used:{dust:null},vision:{placed:[null,null]}});
    expect(d?.reported).toEqual([{key:'ward_sentry',quantity:4,estimate:200},{key:'dust',quantity:2,estimate:160}]);
    delete raw.players[0].purchase;
    expect((readerScoreboard(raw) as unknown as CoachReport).players[0].detail?.reported).toBeNull();
    for (const k of ['wards','purchases','damage','abilities','talents','net_worth']) delete t[k];
    const b=playbackOf(t,'tidehunter','zh') as Playback;
    expect(b.facts).toMatchObject({wards:null,hits:null});
    expect(b.facts!.players[0]).toMatchObject({skills:null,buys:null,worth:null,support:null,taken:null});
    expect(JSON.stringify(b.facts)).not.toMatch(/account_id|steam_id|personaname/);
  });
});
