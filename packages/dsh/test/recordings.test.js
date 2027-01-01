import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {playbackOf} from '../../../lib/agent/playback.js';
import {linkHeroNames} from '../../review-engine/src/trace/index.js';
import {createDshService} from '../src/service.js';
import {alignTimeline} from '../src/recordings/alignment.js';
import {readIndex, steamHomes} from '../src/recordings/library.js';
import {recordingService} from '../src/recordings/index.js';
import {FOLDER,HORN,START,TIMELINE,MATCH,marker,part,chunk,init,steamIndex,seedRecording,timeline} from './recordingFixture.js';

const original = new URL('../../review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url);
const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(original))));
const board=playbackOf(trace,'axe','en'); // The hero in the media is NOT the supplied replay seat.
const owner={get:()=>({host:'127.0.0.1'}), invocation:{peer:{principal:{kind:'owner'}}}};
const find={op:'find',hero:'axe',startTime:START};
const align=(json, start=START)=>alignTimeline(json,undefined,board,start);

describe('Dota event clock',()=>{
  it('separates two matches in one session and covers only material between corroborated clocks',()=>{
    const j=timeline();
    const next=j.entries.map(e=>({...e,time:String(Number(e.time)+3600000)}));
    const rows=align({...j,entries:[...next,...j.entries].reverse()});
    expect(rows).toEqual([[{from:0,to:2421.9,offset:HORN,seat:6}]]);
    expect(align({...j,entries:next})).toEqual([]);
    expect(align({...j,entries:next.filter(e=>e.icon!=='horn')})).toEqual([]);
    expect(align({...j,match_id:'9100904019'})).toEqual([]);
    expect(align({...j,entries:[{time:'0',type:'phase',phaseid:'9100904019'},...j.entries]})).toEqual([]);
  });
  it('supports retained mid-game markers and splits out two pauses with an unknown interval between each pair of runs',()=>{
    const j=timeline();
    const partial={...j,entries:j.entries.slice(6)};
    const [[row]]=align(partial,null);
    expect(row.from).toBe(1146.5);
    expect(row.offset).toBe(73);
    const split=j.entries.map(e=>({...e,time:String(Number(e.time)+(e.time>2000000?36000:e.time>1200000?16000:0))}));
    const [rows]=align({...j,entries:split});
    expect(rows.map(r=>[r.from,r.to,r.offset])).toEqual([[0,1125.3,73],[1146.5,1895.4,89],[2017.5,2421.9,109]]);
  });
  it('does not infer a match from a date, a filename, repeated markers, or free text',()=>{
    const j=timeline();
    for(const entries of [[], j.entries.slice(0,3),Array(5).fill(marker(47.5,'death')),
      j.entries.map(e=>({...e,icon:'',description:'Match 9100904020'})),
      j.entries.map(e=>({...e,type:'user_marker'}))]) expect(align({...j,entries})).toEqual([]);
    expect(align({...j,starttime:null})).toEqual([]);
    expect(alignTimeline(j,null,{...board,events:[]},START)).toEqual([]);
    expect(alignTimeline(j,null,{...board,events:board.events.filter(e=>e.kind==='cast')},START)).toEqual([]);
  });
  it('does not deduce the player from global objectives or inconsistent personal markers',()=>{
    const j=timeline();
    const objectives=j.entries.filter(e=>e.icon==='tower_kill');
    expect(align({...j,entries:objectives})[0][0].seat).toBeNull();
    const one=j.entries.slice(0,4);
    one[3]=marker(299.4,'death'); // this time it was PA, not Beastmaster, who died
    expect(align({...j,entries:one})).toEqual([]);
  });
  it('never pairs generic assist markers with arbitrary deaths in another game',()=>{
    const j=timeline();
    const assists=board.events.filter(e=>e.kind==='death').map(e=>marker(e.t,'assist'));
    expect(align({...j,entries:[...assists,marker(1087.9,'tower_kill')]})).toEqual([]);
    expect(align({...j,entries:[...assists,...j.entries]})).toEqual(align(j));
  });
  it('keeps the timeline origin with end-only or rotated markers and stays clear of repeated rax pushes',()=>{
    const {starttime,...rest}=timeline();
    expect(align({...rest,endtime:'2495000'})).toEqual(align(timeline()));
    expect(align({...rest,starttime:1200000,endtime:'2495000'})[0][0].offset).toBe(HORN);
    expect(align({...rest,endtime:'1000'})).toEqual([]);
    expect(align({...rest,starttime,entries:[marker(2421.9,'barracks_kill'),marker(2424.1,'barracks_kill'),
      marker(2449.1,'tower_kill'),marker(2455.4,'barracks_kill'),marker(2458.5,'barracks_kill')]})).toEqual([]);
  });
});

describe('DSH local-only recording access',()=>{
  let dir,root,video,api,agent;
  const send=(payload,ctx=owner,signal=AbortSignal.timeout(8000),id=MATCH)=>api.request(id,payload,ctx,signal);
  beforeEach(()=>{
    dir=mkdtempSync(join(tmpdir(),'dsh-recording-'));
    root=join(dir,'gamerecordings');
    video=seedRecording(root);
    agent={playback:vi.fn(async()=>board)};
    api=recordingService({config:{recordingsDir:root},env:{},agent});
  });
  afterEach(()=>{api.close();rmSync(dir,{recursive:true,force:true});});

  it('requires an owner call on a local listener, supports opt out, and never accepts an input path',async()=>{
    for(const ctx of [null,{}, {...owner,get:()=>({host:'0.0.0.0'})},{invocation:{peer:{principal:{kind:'other'}}}}])
      expect((await send(find,ctx)).body.state).toBe('disabled');
    for(const options of [{config:{steamRecordings:false},env:{}},{config:{},env:{DOTA_STEAM_RECORDINGS:'0'}}]) {
      const off=recordingService({...options,agent});
      expect((await off.request(MATCH,find,owner,AbortSignal.timeout(8000))).body.state).toBe('disabled');
    }
    expect(agent.playback).not.toHaveBeenCalled();
    api=recordingService({config:{},env:{},agent,platform:'linux',home:dir});
    expect((await send({...find,path:root,recordingsDir:root})).body.state).toBe('missing');
  });
  it('finds an alternate Steam location via the per-user VDF without returning IDs, paths or titles',async()=>{
    const [steam]=steamHomes({platform:'darwin',home:dir});
    const config=join(steam,'userdata','123456','config');
    mkdirSync(config,{recursive:true});
    writeFileSync(join(config,'localconfig.vdf'),`"BackgroundRecordPath"  "${root}"\n`);
    api=recordingService({config:{},env:{},agent,platform:'darwin',home:dir});
    const {body}=await send(find);
    expect(body).toEqual({state:'matched',hero:'beastmaster',ticket:expect.any(String),windows:[[1503,1521]]});
    expect(JSON.stringify(body)).not.toMatch(/123456|private marker|gamerecordings|timeline_/);
    const second=join(steam,'userdata','123457','gamerecordings');
    seedRecording(second);
    expect((await send(find)).body).toEqual({state:'uncertain'});
  });
  it('reads saved, indexed clips only when the original time origin is present',async()=>{
    rmSync(root,{recursive:true});
    seedRecording(root,{saved:true,index:steamIndex({saved:true,zero:false})});
    expect((await send(find)).body.state).not.toBe('matched');
    seedRecording(root,{saved:true});
    expect((await send(find)).body.windows).toEqual([[1503,1521]]);
  });
  it('requires a proven clock origin after rotation and honours track-level frame durations',async()=>{
    writeFileSync(join(root,'gamerecording.pb'),steamIndex({zero:false}));
    for(let i=1;i<=6;i++) writeFileSync(join(video,part(i)),chunk((i-1)*3000,null));
    expect((await send(find)).body.state).toBe('uncertain');
    writeFileSync(join(video,'init-stream0.m4s'),init('vide',3000));
    const r=(await send(find)).body;
    expect(r.windows).toEqual([[1503,1521]]);
    expect((await send({op:'cut',ticket:r.ticket,from:1511,to:1519})).body.lead).toBe(2);
    unlinkSync(join(video,part(1)));
    expect((await send(find)).body.state).toBe('uncertain');
  });
  it('uses actual tfdt clocks, refuses gaps, and never joins or exposes audio',async()=>{
    unlinkSync(join(video,part(1)));
    unlinkSync(join(video,part(3)));
    const {body:r}=await send(find);
    expect(r.windows).toEqual([[1506,1509],[1512,1521]]);
    const cut={op:'cut',ticket:r.ticket,from:1514,to:1519};
    for(const extra of [{from:1507},{from:1502},{to:1521.1},{from:1518.9},{ticket:'fake'}, {from:'1514'}])
      expect((await send({...cut,...extra})).status).toBe(410);
    expect((await send(cut,owner,undefined,'9100904019')).status).toBe(410);
    const {body:meta}=await send(cut);
    expect(meta.lead).toBe(2);
    expect(meta.parts).toBe(1);
    const p={op:'part',key:meta.key,index:0};
    expect((await send(p,owner,undefined,'9100904019')).status).toBe(410);
    expect((await send({...p,index:1})).status).toBe(410);
    const data=Buffer.from((await send(p)).body.data,'base64');
    expect(data.length).toBe(meta.size);
    expect(data.readBigUInt64BE(data.indexOf('tfdt')+8)).toBe(0n);
    expect(data.includes('microphone')).toBe(false);
    expect((await send(p)).status).toBe(410);
  });
  it('handles a numbered-but-discontinuous middle fragment and deletion after the scan',async()=>{
    const {body:{ticket}}=await send(find);
    const req={op:'cut',ticket,from:1508,to:1519};
    writeFileSync(join(video,part(4)),chunk(9100));
    expect((await send(req)).body).toEqual({state:'unavailable'});
    unlinkSync(join(video,part(4)));
    expect((await send(req)).body).toEqual({state:'unavailable'});
    expect((await send(find,owner,AbortSignal.abort())).body.state).toBe('unavailable');
    api.close();
    expect((await send(req)).status).toBe(410);
  });
  it('rejects other games, file traversal, malformed indexes, audio, hard links and symlinks',async()=>{
    expect(()=>readIndex(Buffer.from([10,128]))).toThrow();
    for (const index of [steamIndex({app:730}),steamIndex({id:'timeline_570020261122_084500'}),
        steamIndex({name:'../'+FOLDER}),steamIndex({id:'../'+TIMELINE})]) expect(readIndex(index)).toEqual([]);
    const target=join(video,'init-stream0.m4s');
    writeFileSync(target,init('soun'));
    expect((await send(find)).body.state).toBe('uncertain');
    const elsewhere=join(dir,'private');
    writeFileSync(elsewhere,init());
    for (const link of [symlinkSync,linkSync]) {
      unlinkSync(target);
      link(elsewhere,target);
      expect((await send(find)).body.state).toBe('uncertain');
    }
  });
  it('loads through the real private service route and needs no network or model calls',async()=>{
    const fetchImpl=vi.fn(async()=>{throw Error('offline');});
    mkdirSync(join(dir,'traces'));
    copyFileSync(original,join(dir,'traces',MATCH+'.trace.json.gz'));
    const service=createDshService({ctx:{},config:{homeDir:dir,recordingsDir:root},env:{},fetchImpl});
    const req={method:'POST',url:'/api/agent/'+MATCH+'/recording',body:JSON.stringify(find)};
    try {
      expect((await service.handleRequest(req)).body.state).toBe('disabled');
      expect((await service.handleRequest(req,undefined,owner)).body.hero).toBe('beastmaster');
      expect((await service.handleRequest({...req,method:'GET'},undefined,owner)).status).toBe(404);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {service.shutdown();}
  });
});
