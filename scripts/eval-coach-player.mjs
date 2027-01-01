import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { playerReplayAccess } from '../lib/agent/playerReview/replayAccess.js';
import { createAgentService } from '../lib/agent/service.js';
import { createPlayerCoachTools } from '../lib/agent/playerReview/index.js';

/** D17: a synthetic public candidate pool. Only the first ID has real data.
 * No external service and no model. This tests the selected-match boundary,
 * not whether the model makes the right selection. */
export async function checkSelection() {
  const match = 9100904020;
  const trace = JSON.parse(gunzipSync(readFileSync(new URL('../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))));
  const matches = [0,1,2,3].map(n=>({
    match_id:match+n,hero:{id:38,slug:'beastmaster'},slot:129,radiant:false,won:n===1,ranked:true,
    game_mode:n===2?23:22,lobby_type:7,match_type:n===2?'turbo':'ranked',is_standard_pvp:n!==2,is_turbo:n===2,
    start_time:1776000000-n*5000,duration:2551,
  }));
  const seen = [];
  let ready = false;
  const service = createAgentService({
    traces:{ get:async id => ready && Number(id)===match ? trace : null },
    complete:()=>{throw Error('No model expected');},
  });
  const bundle=await service.playerDossierBundle({matches},{
    scope:'standard',prepareForInspection:async id=>{
      seen.push(id);
      if (Number(id)!==match) return {status:200,body:{status:'failed',reason:'replay_gone'}};
      ready=true;
      return {status:200,body:{status:'ready'}};
    },
  });
  const inspect=createPlayerCoachTools({...bundle,mode:'ask',lang:'zh'}).find(t=>t.name==='inspect_match_replay');
  const ask=(n,fetch=true,sections=['deaths'])=>inspect.run({match_id:match+n,sections,fetch_if_missing:fetch});
  assert.deepEqual(seen,[]);
  assert.equal((await ask(0,false)).data_depth,'summary_only');
  assert.equal((await ask(2)).error,'match_not_in_dossier');
  assert.equal((await ask(9)).error,'match_not_in_dossier');
  assert.deepEqual(seen,[]);
  const [a,b,c]=await Promise.all([ask(0),ask(0,true,['fights']),ask(1)]);
  assert.equal(a.data_depth,'replay');
  assert.equal(a.hero,'beastmaster');
  assert.equal(b.data_depth,'replay');
  assert.equal(c.data_depth,'summary_only');
  assert.equal(c.replay_status,'unavailable');
  assert.equal((await ask(3)).replay_status,'turn_limit');
  assert.equal((await ask(0,false)).data_depth,'replay');
  assert.deepEqual(seen,[String(match),String(match+1)]);
  assert.equal(bundle.replayMetaById.has(match),true);
  assert.equal(bundle.replayMetaById.get(match).trace,undefined);
  // A mismatched seat, stale trace or late completion must never become
  // a new player's replay. Exercise both sides of the async wait boundary.
  const metadata=new Map();
  const load=(options={})=>playerReplayAccess({
    metadata,details:[],matches:[{match_id:match,hero:'beastmaster',slot:129}],
    read:async()=>trace,prepare:async()=>({status:200,body:{status:'ready'}}),
    ...options,
  });
  const fetch={fetch:true};
  assert.equal((await load({matches:[{match_id:match,hero:'beastmaster',slot:128}]})(match,fetch)).replay_status,'seat_mismatch');
  assert.equal(await load({read:async()=>({...trace,match_id:match+1})})(match,fetch),null);
  assert.equal(metadata.size,0);
  const controller=new AbortController();
  let queued=0;
  const interrupted=load({
    signal:controller.signal,
    prepare:async()=>{queued++;return {status:202,body:{status:'running'}};},
    wait:async(_,opts)=>{assert.equal(opts.signal,controller.signal);controller.abort();return {status:'ready'};},
  });
  assert.equal((await interrupted(match,fetch)).replay_status,'aborted');
  assert.equal(await interrupted(match,fetch),null);
  assert.equal(queued,1);
  assert.equal(metadata.size,0);
  const late=new AbortController();
  const duringRead=load({signal:late.signal,read:async()=>{late.abort();return trace;}});
  assert.equal(await duringRead(match,fetch),null);
  assert.equal(metadata.size,0);
  assert.equal(await load()(match),null);
  return {chosen:seen.length,parsed:1};
}
