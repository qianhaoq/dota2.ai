// A miniature Steam library. Timestamps belong to the anonymised 9100904020
// trace. The handful of BMFF boxes exercise framing, not a video decoder.
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

export const TIMELINE='timeline_57020261122_084500';
export const FOLDER='bg_570_20261122_090100';
export const SAVED='clip_570_20261122_090100';
export const HORN=73;
export const START=1795344198;
export const MATCH='9100904020';
export const marker=(t,icon)=>({type:'event', time:String(Math.round((t+HORN)*1000)), icon, title:'private marker'});
export function timeline() {
  return {starttime:'0',daterecorded:String(START-HORN),entries:[
    marker(0,'horn'), marker(47.5,'death'),marker(171.6,'death'),marker(299.4,'kill'),
    marker(1087.9,'tower_kill'),marker(1125.3,'tower_kill'),marker(1146.5,'kill'),
    marker(1186.3,'tower_kill'),marker(1202,'tower_kill'),marker(1326.3,'death'),
    marker(1468.7,'tower_kill'),marker(1505.9,'tower_kill'),marker(1530.6,'death'),
    marker(1559.4,'tower_kill'),marker(1842.3,'death'),marker(1895.4,'tower_kill'),
    marker(2017.5,'kill'),marker(2165.5,'death'),marker(2182.4,'tower_kill'),
    marker(2304.4,'tower_kill'),marker(2361.8,'death'),marker(2421.9,'barracks_kill'),
  ]};
}
function integer(n) {
  const a=[];
  while (n>=128) {a.push(128+n%128);n=Math.floor(n/128);}
  return Buffer.from([...a,n]);
}
export function proto(fields) {
  return Buffer.concat(fields.flatMap(([field,x])=>{
    if(typeof x==='number') return [integer(field*8),integer(x)];
    const data=Buffer.from(x);
    return [integer(field*8+2),integer(data.length),data];
  }));
}
export function steamIndex({app=570, name=FOLDER, id=TIMELINE, saved=false, zero=true}={}) {
  const start=(1503+HORN)*1000;
  const rec=proto([[1,name],[2,start],[3,18000],[4,1],...(zero?[[10,start]]:[])]);
  const meta=proto([[1,id],[2,app],[3,START-HORN],[4,saved ? 18000 : 2680000],[5,rec]]);
  return proto([[1,meta],...(saved?[[2,start],[4,app]]:[])]);
}
function n(value) {const b=Buffer.alloc(4);b.writeUInt32BE(value);return b;}
function box(name,...payload) {
  const data=Buffer.concat(payload.map(v=>typeof v==='string' ? Buffer.from(v) : v));
  return Buffer.concat([n(8+data.length),Buffer.from(name),data]);
}
export function init(handler='vide',defaultDuration) {
  return Buffer.concat([
    box('ftyp','iso5'),
    box('moov',...(defaultDuration ? [box('mvex',box('trex',n(0),n(1),n(1),n(defaultDuration),n(0),n(0)))]:[]),
      box('trak',box('tkhd',Buffer.alloc(12),n(1)),box('mdia',
      box('mdhd',Buffer.alloc(12),n(1000)),box('hdlr',Buffer.alloc(8),handler),
      box('minf',box('stbl',box('stsd',n(0),n(1),box('avc1'))))))),
  ]);
}
export function chunk(t,duration=3000,size=32) {
  return Buffer.concat([
    box('styp','msdh'),
    box('moof',box('traf',duration==null ? box('tfhd',n(0x20000),n(1)) : box('tfhd',n(0x20008),n(1),n(duration)),
      box('tfdt',n(1<<24),n(0),n(t)),box('trun',n(0),n(1)))),
    box('mdat',Buffer.alloc(size,7)),
  ]);
}
export const part=k=>'chunk-stream0-'+String(k).padStart(5,'0')+'.m4s';
export function seedRecording(root,{saved=false, json=timeline(), index=steamIndex({saved})}={}) {
  const source=saved ? join(root,'clips',SAVED) : root;
  const dir=join(source,'video',FOLDER);
  mkdirSync(dir,{recursive:true});
  mkdirSync(join(root,'timelines'),{recursive:true});
  writeFileSync(join(source,saved?'clip.pb':'gamerecording.pb'),index);
  writeFileSync(join(root,'timelines',TIMELINE+'.json'),JSON.stringify(json));
  writeFileSync(join(dir,'init-stream0.m4s'),init());
  writeFileSync(join(dir,'init-stream1.m4s'),'microphone');
  for (let i=1;i<=6;i++) writeFileSync(join(dir,part(i)),chunk(3000*(i-1)));
  return dir;
}
