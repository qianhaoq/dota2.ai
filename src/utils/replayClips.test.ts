import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvedWindows, createReplayClips } from '../../lib/replayClips.js';

const id='9100904020';
const meta={
  schema:'dota-client/v1', match_id:id,
  approved_for_public_review:true, identities_redacted:true,
  windows:[{from:0,to:1500,offset:100},{from:1500,to:2200,offset:1700}],
};

describe('optional operator-provided spectator clips',()=>{
  let dir:string;
  const signal=new AbortController().signal;
  beforeEach(async()=>{
    dir=await mkdtemp(join(tmpdir(),'client-clip-test-'));
    await writeFile(join(dir,id+'.json'),JSON.stringify(meta));
    await writeFile(join(dir,id+'.mp4'),'fixture');
  });
  afterEach(async()=>{await rm(dir,{recursive:true,force:true});});
  it('requires a canonical match, explicit approval, redaction and contiguous clock windows',()=>{
    expect(createReplayClips({})).toBeNull();
    expect(approvedWindows(meta,id)).toEqual(meta.windows);
    for (const override of [
      {schema:'other'}, {match_id:9100904020}, {approved_for_public_review:false},
      {identities_redacted:undefined}, {windows:[...meta.windows].reverse()},
      {windows:[{from:-1,to:1,offset:0}]}, {windows:[{from:1,to:3,offset:NaN}]},
      {windows:[{from:0,to:300,offset:0},{from:298,to:320,offset:300}]},
    ]) expect(approvedWindows({...meta,...override},id)).toBeNull();
  });
  it('uses the correct offset after a pause, rejects links and other files, and returns only the allowed clocks',async()=>{
    const render=vi.fn(async()=>Buffer.from('cut'));
    const clips=createReplayClips({DOTA2AI_REPLAY_CLIPS_DIR:dir},render)!;
    expect(await clips.windows(id)).toEqual([[0,1500],[1500,2200]]);
    expect(await clips.windows('../'+id)).toBeNull();
    expect(await clips.windows('https://dota2.ai/r/'+id)).toBeNull();
    expect(await clips.cut(id,{from:1499,to:1501},signal)).toBeNull();
    expect(await clips.cut(id,{from:1500,to:1525},signal)).toBeNull();
    expect(await clips.cut(id,{from:'1500',to:1505},signal)).toBeNull();
    expect(await clips.cut(id,{from:1500,to:1501},AbortSignal.abort())).toBeNull();
    expect(render).not.toHaveBeenCalled();
    expect(await clips.cut(id,{from:1506.3,to:1512.8,input:'other'},signal)).toEqual({bytes:Buffer.from('cut')});
    expect(render).toHaveBeenCalledExactlyOnceWith('ffmpeg',{
      input:join(dir,id+'.mp4'),duration:6.5,offset:1706.3,signal,
    });
    await rm(join(dir,id+'.mp4'));
    await symlink(join(dir,id+'.json'),join(dir,id+'.mp4'));
    expect(await clips.windows(id)).toBeNull();
    expect(await clips.cut(id,{from:3,to:5},signal)).toBeNull();
    expect(render).toHaveBeenCalledTimes(1);
  });
  it('releases its two slots on failure and never exposes process errors',async()=>{
    const group: (()=>void)[]=[];
    const clips=createReplayClips({DOTA2AI_REPLAY_CLIPS_DIR:dir},async()=>{
      await new Promise<void>(resolve=>group.push(resolve)); throw Error('private process error');
    })!;
    const cut=()=>clips.cut(id,{from:1,to:3},signal);
    const first=cut(), second=cut();
    await vi.waitFor(()=>expect(group).toHaveLength(2));
    expect(await cut()).toEqual({busy:true});
    group.forEach(done=>done());
    expect(await Promise.all([first,second])).toEqual([null,null]);
    const last=cut();
    await vi.waitFor(()=>expect(group).toHaveLength(3));
    group[2]();
    expect(await last).toBeNull();
  });
});
