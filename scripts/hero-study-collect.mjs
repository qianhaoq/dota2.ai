#!/usr/bin/env node
/** Collect full replays for the anonymous hero study. No AI or production calls.
 * node scripts/hero-study-collect.mjs --out /private/study --extract /path/to/dota-extract --limit 5 --pilot
 * Without --limit: preview. Coverage below is preliminary, not an acceptance check.
 */
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { STATIC_HEROES } from '../packages/review-engine/src/staticHeroes.js';
import { CURRENT_RELEASE,gamePatch } from '../lib/agent/patchData.js';
import { partition } from './hero-study-read.mjs';
import { readManifest, runCorpusCollect, parseRateLimitHeaders } from './corpus-collect.mjs';
import { explorer } from './opendota-explorer.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const PILOT = [29, 38, 27, 70, 39]; // Tide, Beastmaster, Shadow Shaman, Ursa, QoP
const allHeroes = Object.keys(STATIC_HEROES).map(Number);
const positive = n => Number.isSafeInteger(n) && n > 0;
const roster = c => [...(c.radiant_team || []), ...(c.dire_team || [])];

// OpenDota's public match average is capped. It is a discovery key only.
// Never store the lookup account or assume the match server is a player's region.
export async function qualifyLadder({rawMatch, compactMatch, openDotaGet}, {
  checkRank = /** @type {(hero:number)=>boolean} */ (() => true), now = Date.now, pace = () => wait(1200),
} = {}) {
  if(!compactMatch || !Array.isArray(compactMatch.players) || !Array.isArray(rawMatch?.players)) return false;
  // The anonymous seat and the account looked up must describe the exact
  // same participant. Never inherit an earlier attempt's classification.
  for (const p of compactMatch.players) if(p) delete p.evidence;
  if(!positive(compactMatch.match_id) || Number(rawMatch.match_id)!==compactMatch.match_id ||
      rawMatch.players.length!==10 || !compactMatch.players.every((p,i)=>{
        const raw=rawMatch.players[i];
        return raw && p && Number.isInteger(p.player_slot) && (p.player_slot>=0 && p.player_slot<=4 ||
          p.player_slot>=128 && p.player_slot<=132) && raw.hero_id===p.hero_id && raw.player_slot===p.player_slot &&
          (p.rank_tier!==80 || raw.rank_tier===80) && !(raw.leaver_status>1);
      }) || new Set(compactMatch.players.map(p=>p.player_slot)).size!==10) return false;
  const end = compactMatch.start_time + compactMatch.duration;
  const observed = () => Math.floor(now() / 1000);
  if (compactMatch.source !== 'public' || compactMatch.game_mode !== 22 || compactMatch.lobby_type !== 7 ||
      !positive(compactMatch.start_time) || !positive(compactMatch.duration) || !positive(observed()) || observed() < end ||
      compactMatch.players.length !== 10 || new Set(compactMatch.players.map(p => p.hero_id)).size !== 10 ||
      !compactMatch.players.every(p => STATIC_HEROES[p.hero_id])) return false;
  compactMatch.server_cluster = positive(rawMatch.cluster) ? rawMatch.cluster : null;
  let count = 0;
  for (const [i, seat] of compactMatch.players.entries()) {
    if (seat.rank_tier !== 80) continue;
    count++;
    seat.evidence = { source: 'opendota.match.rank_tier', checked_at: observed(), tier: 'immortal' };
    const account = rawMatch.players[i].account_id;
    if (!checkRank(seat.hero_id) || !positive(account) || account >= 4294967295 || observed() - end > 3600) continue;
    const r = await openDotaGet('/players/' + account);
    const p = r.data;
    const at = observed();
    if (r.status === 'ok' && p?.profile?.account_id === account && p.rank_tier === 80 &&
        positive(p.leaderboard_rank) && at >= end && at - end <= 3600) {
      // A contemporaneous public leaderboard observation, not the exact ranking at game start.
      seat.evidence = { source: 'opendota.player.leaderboard_rank', checked_at: at, tier: 'leaderboard' };
    }
    if (r.status !== 'quota_reserve') await pace();
  }
  return count > 0;
}

export function pickStudyMatch(pool, ids, counts, target, seconds) {
  const needs = new Set(ids.filter(id => (counts[id] || 0) < target));
  const freq = {};
  for (const c of pool) for (const h of roster(c)) freq[h] = (freq[h] || 0) + 1;
  let choice = null, score = 0;
  for (const c of pool) {
    const age = seconds - c.start_time - c.duration;
    if (age < 0 || !positive(c.match_id) || !positive(c.start_time) || !positive(c.duration)) continue;
    const heroes = new Set(roster(c));
    if (heroes.size !== 10) continue;
    let gain = 0;
    for (const h of heroes) {
      if (needs.has(h)) gain += (1 + (target - (counts[h] || 0)) / target) / Math.sqrt(freq[h]);
    }
    // Prefer recent matches where we can check current individual leaderboard evidence.
    gain *= age < 3300 ? 2 : 1;
    if (gain > score) { choice = c; score = gain; }
  }
  return choice;
}

// The compiler removes duplicates, non-reference games and ineligible
// players. A later run can fill exactly those holes, using only a coverage
// report (never the validation or blind corpus as reference material).
export function auditedSeats(audit,ids,pro=false) {
  const counts={},ranked={};
  if (audit?.release!==CURRENT_RELEASE) throw new Error('Incompatible coverage report');
  for(const id of ids) {
    const r=audit.heroes?.[id];
    if(!r || ![r.leaderboard,r.immortal,r.pro,r.n].every(n=>Number.isSafeInteger(n)&&n>=0) ||
        r.leaderboard+r.immortal+r.pro!==r.n || r.n>20) throw new Error('Incomplete coverage report');
    counts[id]=pro?r.pro:r.leaderboard+r.immortal;
    ranked[id]=pro?0:r.leaderboard;
  }
  return {counts,ranked};
}

async function eligiblePool(get, pro) {
  const after = Math.floor(Date.now() / 1000) - (pro ? 10 * 86400 : 7200);
  const q = pro
    ? `select m.match_id,m.start_time,m.duration,m.leagueid,l.tier,m.game_mode,m.lobby_type,
        array_agg(pm.hero_id) filter (where pm.player_slot < 128) radiant_team,
        array_agg(pm.hero_id) filter (where pm.player_slot >= 128) dire_team
      from matches m join player_matches pm using(match_id) join leagues l using(leagueid)
      where m.start_time > ${after} and m.duration >= 1200 and l.tier in ('premium','professional')
      group by m.match_id,m.start_time,m.duration,m.leagueid,l.tier,m.game_mode,m.lobby_type order by m.match_id desc limit 2000`
    : `select match_id,start_time,duration,avg_rank_tier,num_rank_tier,radiant_team,dire_team
      from public_matches where avg_rank_tier=75 and num_rank_tier>=3 and lobby_type=7 and game_mode=22
      and duration>=1200 and start_time+duration>${after} and start_time>${after - 12*3600}
      order by match_id desc limit 5000`;
  return explorer(q, { fetchImpl: get, apiKey: '', attempts: 2 });
}

export async function studyCollect(argv) {
  const {values:v} = parseArgs({ args: argv, options:{
    out:{type:'string'}, extract:{type:'string'}, limit:{type:'string',default:'0'}, target:{type:'string',default:'12'},
    reserve:{type:'string',default:'600'}, pilot:{type:'boolean'}, pro:{type:'boolean'}, pool:{type:'string'},
    audit:{type:'string'},'rank-target':{type:'string',default:'0'},
    holdout:{type:'boolean'},exclude:{type:'string',multiple:true},
  } });
  const limit = Number(v.limit), target = Number(v.target), reserve = Number(v.reserve);
  const rankTarget = Number(v['rank-target']);
  if (!Number.isInteger(rankTarget) || rankTarget<0 || rankTarget>target || (v.pro && rankTarget))
    throw new Error('Invalid leaderboard target');
  if (!v.out || !Number.isInteger(limit) || limit < 0 || !positive(target) || target>20 ||
      !Number.isInteger(reserve) || reserve < 400 || (limit && (!v.extract || !(await stat(v.extract)).isFile()))) {
    throw new Error('Specify --out, --limit >= 0, --target 1..20, --reserve >= 400, and --extract when collecting');
  }
  if (v.pro && v.pool) throw new Error('Professional league verification requires live discovery');
  if(v.holdout && (v.audit || v.pro || v.pilot || rankTarget))throw new Error('Use a separate ranked validation run');
  const ids = v.pilot ? PILOT : allHeroes;
  const dir = v.out;
  const previous = await readManifest(join(dir,'manifest.json'));
  const seen = new Set([...Object.keys(previous.collected),...Object.keys(previous.skipped)].map(Number));
  for(const source of v.exclude??[]) {
    const excluded=JSON.parse(await readFile(join(source,'manifest.json'),'utf8'));
    for(const id of Object.keys(excluded.collected))seen.add(Number(id));
  }
  if(v.holdout && Object.keys(previous.collected).some(id=>partition(Number(id))!=='blind'))
    throw new Error('The holdout directory already contains games from another split');
  const {counts,ranked}=v.audit ? auditedSeats(JSON.parse(await readFile(v.audit,'utf8')),ids,v.pro) :
    {counts:{},ranked:{}};
  async function accountFor(id) {
    if(partition(Number(id))!=='reference') return;
    const data = JSON.parse(await readFile(join(dir,'matches',Number(id)+'.json'),'utf8'));
    for (const p of data.players) {
      if (!p.evidence || (v.pro ? p.evidence.tier !== 'pro' : p.evidence.tier === 'pro')) continue;
      counts[p.hero_id] = (counts[p.hero_id] || 0) + 1;
      if (p.evidence.tier === 'leaderboard') ranked[p.hero_id] = (ranked[p.hero_id] || 0) + 1;
    }
  }
  if (!v.audit) for (const id of Object.keys(previous.collected)) await accountFor(id);
  const short=id=>Math.max(0,target-(counts[id]||0),rankTarget-(ranked[id]||0));
  let left = null, next = 0;
  const get = async (url, options) => {
    if (String(url).startsWith('https://api.opendota.com/')) {
      if (left !== null && left <= reserve) throw new Error('quota_reserve');
      await wait(Math.max(0,next - Date.now()));
      next = Date.now() + 1200;
    }
    const r = await fetch(url, { ...options, redirect:'manual' });
    if (String(url).startsWith('https://api.opendota.com/')) {
      const {day,minute} = parseRateLimitHeaders(r.headers);
      if (day != null) left = day;
      if (minute != null && minute < 3) next += 60_000;
    }
    return r;
  };
  let pool = v.pool ? JSON.parse(await readFile(v.pool,'utf8')) : await eligiblePool(get,v.pro);
  const source = v.pro ? 'pro' : 'public';
  if (limit) await mkdir(dir, {recursive:true,mode:0o700});
  let collected = 0, attempted = 0, refreshedAt = Date.now();
  while ((limit===0 || collected<limit) && (left==null || left>reserve)) {
    if (!v.pro && !v.pool && Date.now()-refreshedAt>1_200_000) {
      pool = await eligiblePool(get,false);
      refreshedAt = Date.now();
    }
    const now=Date.now()/1000;
    pool = pool.filter(r=>!seen.has(r.match_id) && (!v.audit || partition(r.match_id)==='reference') &&
      (!v.holdout || partition(r.match_id)==='blind'));
    const needed=Object.fromEntries(ids.map(id=>[id,target-short(id)]));
    // Old games cannot establish a contemporaneous leaderboard observation.
    const candidates=rankTarget ? pool.filter(r=>now-r.start_time-r.duration<3300 ||
      roster(r).some(h=>ids.includes(h) && (counts[h]||0)<target)):pool;
    const c = pickStudyMatch(candidates,ids,needed,target,now);
    if (!c) break;
    if (!limit) { console.log(JSON.stringify({candidate:c.match_id,source,available:pool.length})); break; }
    seen.add(c.match_id);
    attempted++;
    const candidate = v.pro ? {...c,source} : {...c,source,lobby_type:7,game_mode:22};
    const options = {out:dir,source,max:1,minRank:0,days:v.pro?10:1,reserve,extract:v.extract};
    const r = await runCorpusCollect(options, {
      candidates:[candidate], fetchImpl:get, stratzToken:null, paceMs:0,
      qualifySeats: async info => {
        const {compactMatch:m,rawMatch:raw} = info;
        if (!gamePatch(m.match_id,m).exact || m.start_time !== c.start_time || m.duration < 1200 ||
            m.players.length!==10 || new Set(m.players.map(p=>p.hero_id)).size!==10 ||
            !m.players.every(p=>STATIC_HEROES[p.hero_id])) return false;
        if (v.pro) {
          if (!positive(c.leagueid) || raw.leagueid !== c.leagueid || !['professional','premium'].includes(c.tier)) return false;
          m.leagueid = c.leagueid;
          m.league_tier = c.tier;
          for (const p of m.players) p.evidence = { tier:'pro',source:'opendota.league',checked_at:Math.floor(Date.now()/1000) };
          return true;
        }
        if (!m.players.some(p => p.rank_tier===80 && ids.includes(p.hero_id) && short(p.hero_id))) return false;
        // Leave quota to fetch primary match records for the long tail.
        // Without an individual lookup the seat can only be classified as
        // Immortal. Never promote a seat from its match average.
        const ok=await qualifyLadder(info,{pace:async()=>{}, checkRank:id =>
          !v.holdout && ids.includes(id) && short(id)>0 && (ranked[id]||0)<Math.max(rankTarget,Math.min(8,target)) &&
          (left==null || left>reserve+Math.ceil(ids.reduce((n,h)=>n+Math.max(0,target-(counts[h]||0)),0)/3))});
        return ok && m.players.some(p=>p.evidence && ids.includes(p.hero_id) &&
          ((counts[p.hero_id]||0)<target || (p.evidence.tier==='leaderboard' && (ranked[p.hero_id]||0)<rankTarget)));
      },
    });
    if (r.collected_count) { collected++; await accountFor(c.match_id); }
    console.log(JSON.stringify({id:c.match_id,source,collected,attempted,left,skipped:r.skipped_in_run,
      ready:ids.filter(id=>short(id)===0).length,leaderboard:Object.values(ranked).reduce((a,b)=>a+b,0),
      ...(v.pilot?{pilot:ids.map(id=>counts[id]||0)}:{})}));
    if (r.stopped_reason==='quota_reserve' || attempted>limit*8+10) break;
  }
  return {source,attempted,collected,left,...(v.holdout?{split:'blind'}:{deficit:ids.filter(short).map(id=>[id,short(id)])})};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  studyCollect(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
    console.error('Study collection stopped',e?.name,e?.code ?? 'check arguments or upstream availability');
    process.exitCode=1;
  });
}
