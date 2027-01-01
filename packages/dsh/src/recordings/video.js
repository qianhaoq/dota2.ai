import { readdir } from 'node:fs/promises';
import { readFileAt } from './library.js';

// ISO BMFF, as written by Steam's DASH recorder. Keep a single video track
// and whole independently decodable fragments. Never load a manifest URL,
// audio stream, screenshot or microphone. No ffmpeg install or temp files.
const MAX_BYTES = 96 * 1024 * 1024;
function check(ok) {
  if (!ok) throw Error('unusable recording');
}
function boxes(b, prefix = false) {
  const list = [];
  let i = 0;
  while (i < b.length) {
    const n = b.readUInt32BE(i), type = b.toString('latin1', i+4, i+8);
    check(n >= 8 && list.length < 256);
    if (prefix && n+i > b.length && type === 'mdat') break;
    check(n+i <= b.length);
    list.push({type, raw:b.subarray(i,i+n), data:b.subarray(i+8,i+n)});
    i += n;
  }
  return list;
}
function unique(list, type) {
  const rows = list.filter(b=>b.type===type);
  check(rows.length === 1);
  return rows[0];
}
function child(b, type) { return unique(boxes(b),type).data; }

function videoInfo(init) {
  const top = boxes(init);
  const moov = unique(top,'moov').data;
  const track = child(moov,'trak');
  const tkhd = child(track,'tkhd');
  const mdia = child(track,'mdia');
  const mdhd = child(mdia,'mdhd');
  const hdlr = child(mdia,'hdlr');
  const scale = mdhd.readUInt32BE(mdhd[0] === 1 ? 20 : 12);
  const id = tkhd.readUInt32BE(tkhd[0] === 1 ? 20 : 12);
  check(scale && id && hdlr.toString('latin1',8,12)==='vide');
  const stsd = child(child(child(mdia,'minf'),'stbl'),'stsd');
  check(stsd.readUInt32BE(4)===1 && /^(avc1|avc3|hvc1|hev1|av01)$/.test(stsd.toString('latin1',12,16)));
  const ext = boxes(moov).find(b=>b.type==='mvex');
  const trex = ext && boxes(ext.data).find(b=>b.type==='trex' && b.data.readUInt32BE(4)===id);
  const defaultDuration = trex?.data.readUInt32BE(12);
  return {id, scale, defaultDuration, init:Buffer.concat([unique(top,'ftyp').raw,unique(top,'moov').raw])};
}

function fragment(bytes, video, prefix = false) {
  const top = boxes(bytes,prefix);
  const moof = unique(top,'moof');
  const traf = child(moof.data,'traf');
  const header = child(traf,'tfhd'), time = child(traf,'tfdt'), run = child(traf,'trun');
  const flags = header.readUIntBE(1,3);
  check(header.readUInt32BE(4)===video.id && !(flags & 1));
  const ticks = time[0] === 1 ? Number(time.readBigUInt64BE(4)) : time.readUInt32BE(4);
  const def = flags & 8 ? header.readUInt32BE(8 + (flags & 2 ? 4 : 0)) : video.defaultDuration;
  const count = run.readUInt32BE(4), fields = run.readUIntBE(1,3);
  check(count > 0 && count <= 10000 && Number.isSafeInteger(ticks));
  let duration = 0, pos = 8 + (fields & 1 ? 4 : 0) + (fields & 4 ? 4 : 0);
  const step = [256,512,1024,2048].filter(mask=>fields & mask).length * 4;
  for (let i=0; i<count; i++,pos+=step) duration += fields & 256 ? run.readUInt32BE(pos) : def;
  check(pos===run.length && duration > 0 && duration <= video.scale*30);
  return {
    ticks, end:ticks + duration,
    rebase(origin) {
      const mdat = unique(top,'mdat');
      check(top.indexOf(mdat)===top.indexOf(moof)+1);
      if (time[0] === 1) time.writeBigUInt64BE(BigInt(ticks-origin),4);
      else time.writeUInt32BE(ticks-origin,4);
      return [moof.raw,mdat.raw];
    },
  };
}

export async function openVideo(dir, record, signal) {
  const video = videoInfo(await readFileAt(dir,'init-stream0.m4s',512*1024));
  const files = [];
  for (const name of await readdir(dir)) {
    const match = /^chunk-stream0-(\d{1,9})\.m4s$/.exec(name);
    if (match) files.push({n:Number(match[1]),name});
  }
  files.sort((a,b)=>a.n-b.n);
  check(files.length && files.length<=50000);
  // Ring buffers may already have discarded the first hours. Derive the
  // actual remaining clock from tfdt and mdhd, never index * 3 seconds.
  const spans = [];
  let originTime = record.zero;
  for (let i=0;i<files.length;) {
    signal?.throwIfAborted();
    const start = i++;
    while (i<files.length && files[i].n === files[i-1].n+1) i++;
    check(spans.length < 64);
    const range = files.slice(start,i);
    const head = async j => fragment(await readFileAt(dir,range[j].name,256*1024,true),video,true);
    const first = await head(0), last = await head(range.length-1);
    // Without a recorded origin, accept only an intact first fragment
    // whose decode clock actually starts at zero. A rotated buffer could
    // otherwise count the discarded time twice.
    if (originTime == null) {
      check(start===0 && range[0].n<=1 && first.ticks===0);
      originTime = record.from;
    }
    const from = Math.max(record.from, originTime + first.ticks / video.scale);
    const to = Math.min(record.to, originTime + last.end / video.scale);
    if (!(from < to)) continue;
    spans.push({
      from, to,
      // timeline seconds -> media timescale. Only read a small number of
      // headers in the search and then full video bytes covering the play.
      async cut(a,z,abort) {
        check(a >= from-1e-6 && z <= to+1e-6 && a<z);
        const begin = Math.round((a-originTime)*video.scale), end = Math.round((z-originTime)*video.scale);
        let low = 0, high = range.length;
        while (low+1<high) {
          abort?.throwIfAborted();
          const mid = (low+high)>>>1;
          if ((await head(mid)).ticks <= begin) low=mid;
          else high=mid;
        }
        const parts = [video.init];
        let origin = null, cursor, total = video.init.length;
        for (let j=low; j<range.length && j-low<100; j++) {
          abort?.throwIfAborted();
          const raw = await readFileAt(dir,range[j].name,MAX_BYTES-total);
          const part = fragment(raw,video);
          if (origin == null) {
            check(part.ticks<=begin && part.end>begin);
            origin = part.ticks;
          } else check(part.ticks===cursor);
          total += raw.length;
          parts.push(...part.rebase(origin));
          cursor = part.end;
          if (cursor>=end) return {data:Buffer.concat(parts), lead:(begin-origin)/video.scale};
        }
        throw Error('missing frames');
      },
    });
  }
  return spans;
}
