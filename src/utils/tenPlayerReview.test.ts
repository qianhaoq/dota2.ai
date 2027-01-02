import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {describe,it,expect,vi} from 'vitest';
import {playerDossier,playerKey,bindPlayers,recheckPlayers} from '../../lib/agent/review/players.js';
import {applyTranslation} from '../../lib/agent/review/translate.js';
import {createPlayerBatch,withBatchNotes} from '../../lib/agent/service/playerBatch.js';
import {DEEP_REVIEW_PROMPT_VERSION} from '../../lib/agent/review/schema.js';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import {tideStudy} from '../../scripts/tide-study.mjs';

const t=linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9091400302.json.gz',import.meta.url))).toString()));
const d=playerDossier(t)!;
const entries=(lang='zh')=>tideStudy(lang).review.players;
const zh=bindPlayers(entries(),d,'zh');
const signal=()=>new AbortController().signal;
describe('actor-bound personal cues',()=>{
  it('keeps recorded clips but withholds match statistics for a late start or a missing end',()=>{
    const from=20*60;
    const later=(r:any[])=>r[0]>=from;
    const suffix={...t,t0:from,n:t.n-from,
      states:t.states.map((state:Record<string,unknown>)=>Object.fromEntries(
        Object.entries(state).map(([key,value])=>[key,Array.isArray(value)?value.slice(from):value]))),
      damage:t.damage.filter(later),wards:t.wards.filter(later),item_uses:t.item_uses.filter(later),
      purchases:t.purchases.filter(later),casts:t.casts.filter(later),deaths:t.deaths.filter(later)};
    for(const record of [suffix,{...t,buildings:[]}]) {
      const snapshot=playerDossier(record)!;
      expect(snapshot.rows).toHaveLength(10);
      expect(snapshot.rows[0].clips.length).toBeGreaterThan(0);
      for (const row of snapshot.rows) {
        expect(row).toMatchObject({direct:null,taken:null,bought:null,skills:null,placed:null});
        for(const [,at] of row.clips) expect(at).toBeGreaterThanOrEqual(record.t0);
      }
    }
    expect(d.rows[0].taken).toBe(67948);
    expect(d.rows[0].direct).toBeGreaterThan(0);
  });
  it('preserves the map without inventing placement counts when item uses are missing',()=>{
    for (const item_uses of [undefined,null,[]]) {
      const rows=playerDossier({...t,item_uses})!.rows;
      expect(rows).toHaveLength(10);
      for (const row of rows) {
        expect(row.placed).toBeNull();
        expect(row).not.toHaveProperty('placed_at_least');
      }
    }
    expect(playerDossier({...t,wards:undefined})!.rows.map((r:{placed:number|null})=>r.placed)).toEqual(Array(10).fill(null));
  });
  it('keeps confirmed lower bounds and localizes missing owners to their own side',()=>{
    // This game includes an end-only ward on each team.
    expect(d.rows[0]).toMatchObject({placed:null,placed_at_least:4});
    expect(d.rows[5].placed).toBeNull();
    expect(d.rows[5]).not.toHaveProperty('placed_at_least');
    const timed=t.wards.filter((w:any[])=>Number.isFinite(w[0]));
    const counts=playerDossier({...t,wards:timed})!.rows.map((r:{placed:number|null})=>r.placed);
    expect(counts).toEqual([4,11,24,3,7,0,7,16,19,7]);
    const partial=t.wards.filter((w:any[])=>Number.isFinite(w[0])||w[2]===2);
    const rows=playerDossier({...t,wards:partial})!.rows;
    expect(rows.map((r:{placed:number|null})=>r.placed)).toEqual([null,null,null,null,null,0,7,16,19,7]);
    expect(rows[1].placed_at_least).toBe(11);
    expect(rows[5]).not.toHaveProperty('placed_at_least');
  });
  it('can disable new player batches without invalidating a previously verified cue',async()=>{
    const read=vi.fn(),acquire=vi.fn();
    const start=createPlayerBatch({read,write:vi.fn(),acquire,release:vi.fn()});
    try {
      vi.stubEnv('DOTA2AI_PLAYER_NOTES','0');
      expect(await start(t,'zh','example')).toBeNull();
      expect(read).not.toHaveBeenCalled();
      expect(acquire).not.toHaveBeenCalled();
      expect(recheckPlayers(zh,d,'zh')).toEqual(zh);
    } finally {vi.unstubAllEnvs();}
  });
  it.each(['en','zh','es','ru'])('preserves ten independent verifiable clips in %s',lang=>{
    const p=bindPlayers(entries(lang),d,lang);
    expect(new Set(p.map(r=>r.hero)).size).toBe(10);
    expect(recheckPlayers(p,d,lang)).toEqual(p);
    for(const [i,n] of p.entries()) {
      expect(n.match_id).toBe(9091400302);
      expect(n.slot).toBe(i);
      const clip=n.clips[0],actor=d.rows[i];
      expect(clip.from).toBeLessThan(clip.at);
      expect(clip.to).toBeGreaterThan(clip.at);
      expect(actor.clips.find((c:unknown[])=>c[0]===clip.ref && c[1]===clip.at)?.slice(4)).toContain(n.hero);
    }
  });
  it.each(['这里对面有眼。','潮汐猎人看到敌人。','敌人没有看到你。','@someone 你过来。','这里有 999999 点伤害。',
    '这次开大 67,948 次。','幻影刺客先手。','22:11 跟上。','https://example.org','<p>出手</p>'])('drops only the unsupported seat for %s',text=>{
    const list=entries();
    const p=bindPlayers([{...list[0],text},...list.slice(1)],d,'zh');
    expect(p).toHaveLength(9);
    expect(p.map(r=>r.hero)).not.toContain(list[0].hero);
  });
  it('rejects switched heroes, clocks, duplicate or stale rows, and missing actors',()=>{
    const [a,b]=entries();
    expect(bindPlayers([{...a,hero:b.hero}],d,'zh')).toHaveLength(0);
    expect(bindPlayers([a,a],d,'zh')).toHaveLength(1);
    const n=zh[0];
    for(const change of [{hero:'ursa'},{slot:9},{match_id:1},{clips:[{...n.clips[0],at:20}]},{clips:[{...n.clips[0],ref:'log:cast:1'}]}])
      expect(recheckPlayers([{...n,...change}],d,'zh')).toHaveLength(0);
    expect(playerDossier({...t,heroes:t.heroes.slice(1)})).toBeNull();
  });
  it('does not translate or relocate the match anchors and drops a new sight claim',()=>{
    const base={lang:'zh',hero:'tidehunter',match_id:9091400302,verdict:'开团前看看队友。',players:zh};
    const tr={verdict:'Check your team before initiating.',players:zh.map(p=>entries('en').find(r=>r.hero===p.hero)!.text)};
    const built=applyTranslation(base,tr,'en') as any;
    expect(built?.players?.map((p:any)=>p.clips)).toEqual(zh.map(p=>p.clips));
    const wrong=applyTranslation(base,{...tr,players:['They saw Ursa.',...tr.players.slice(1)]},'en') as any;
    expect(wrong?.players).toHaveLength(9);
    expect(wrong.players[0].slot).toBe(1);
  });
  it('separates model, language, trace input and the frozen study version',()=>{
    const keys=[playerKey(d,'en','a'),playerKey(d,'en','b'),playerKey(d,'ru','a'),
      playerKey({...d,snapshot:'other'},'en','a'),playerKey({...d,build:255},'en','a')];
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every(k=>!k.includes('other')&&!k.includes('tidehunter'))).toBe(true);
  });
});
function harness(){
  const db=new Map<string,unknown>();
  const write=vi.fn(async(k:string,x:unknown)=>{db.set(k,x);});
  const read=vi.fn(async (key:string)=>db.get(key));
  const acquire=vi.fn(async()=>({acquired:true}));
  const release=vi.fn(async()=>{});
  const batch=createPlayerBatch({read,write,acquire,release});
  const join=()=>batch(t,'zh','local') as Promise<any>;
  return {join,read,write,acquire,release};
}
describe('shared work attached to an admitted review',()=>{
  it('recovers later seats across instances only for the original input and language',async()=>{
    const {join,read,write,release}=harness();
    const a=await join();
    const contender=vi.fn(async()=>({acquired:false}));
    const remote=createPlayerBatch({read,write,acquire:contender,release});
    const b=await remote(t,'zh','local') as any;
    expect(b.input.busy).toBe(true);
    const original={hero:'ursa',lang:'zh',match_id:d.match_id,verdict:'停一下。',players:zh.slice(0,1)};
    const payload={review:original,reviews:{zh:original,en:{hero:'ursa'}},prompt_version:DEEP_REVIEW_PROMPT_VERSION};
    const record={primary_lang:'zh',player_batch:b.ref};
    const refresh=()=>withBatchNotes(record,payload,read);
    await b.finish(original,signal());
    expect(await refresh()).toBe(payload);
    await a.finish({players:zh},signal());
    const result=await refresh();
    expect(result.review).toEqual({...original,players:zh});
    expect(result.reviews.zh).toBe(result.review);
    expect(result.reviews.en).toBe(payload.reviews.en);
    expect(original.players).toHaveLength(1);
    expect(contender).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    const changed=(updates:any)=>withBatchNotes({...record,...updates},payload,read);
    expect(await changed({primary_lang:'es'})).toBe(payload);
    expect(await changed({player_batch:{...b.ref,model:'other'}})).toBe(payload);
    const n=read.mock.calls.length;
    expect(await changed({player_batch:{...b.ref,key:b.ref.key+'/other'}})).toBe(payload);
    expect(await withBatchNotes(record,{...payload,review:{...original,match_id:999}},read)).toMatchObject({review:{players:original.players}});
    expect(read).toHaveBeenCalledTimes(n);
    read.mockResolvedValueOnce({dossier:{...d,build:99},players:zh});
    expect(await refresh()).toBe(payload);
    read.mockRejectedValueOnce(Error('read failed'));
    expect(await refresh()).toBe(payload);
    read.mockResolvedValueOnce({dossier:d,players:[...zh.slice(0,9),{...zh[9],clips:zh[1].clips}]});
    expect((await refresh()).review.players).toEqual(zh.slice(0,9));
  });
  it('coalesces two seats and makes the next seat a cache read',async()=>{
    const {join,acquire,write,release}=harness();
    const [a,b]=await Promise.all([join(),join()]);
    expect(a.input.busy).not.toBe(true);
    expect(b.input.busy).toBe(true);
    const other:any={hero:'ursa',verdict:'watch'};
    const finish=b.finish(other,signal());
    await a.finish({players:zh},signal());
    await finish;
    expect(other.players).toEqual(zh);
    expect(other.hero).toBe('ursa');
    expect(other.verdict).toBe('watch');
    await a.finish(null,signal());
    const hit=await join();
    expect(hit.input.notes).toEqual(zh);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });
  it('does not lose the main review on cancellation or a failed cache and lease',async()=>{
    const {join,acquire,write,release}=harness();
    const a=await join(),b=await join();
    const c=new AbortController(),other={hero:'warlock'};
    const follower=b.finish(other,c.signal);
    c.abort();
    await follower;
    write.mockRejectedValueOnce(Error('cache'));
    release.mockRejectedValueOnce(Error('lease'));
    await a.finish({players:zh},signal());
    expect(other).toEqual({hero:'warlock'});
    const retry=await join();
    expect(retry.input.busy).not.toBe(true);
    expect(acquire).toHaveBeenCalledTimes(2);
    await retry.finish(null,signal());
    expect(release).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it('retains the other nine and permits an admitted retry for the missing seat',async()=>{
    const {join}=harness();
    const a=await join();
    await a.finish({players:zh.slice(1)},signal());
    const next=await join();
    expect(next.input.notes).toEqual(zh.slice(1));
    expect(next.input.busy).not.toBe(true);
    await next.finish({players:zh},signal());
    expect((await join()).input.notes).toEqual(zh);
  });
});
