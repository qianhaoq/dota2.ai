import { randomUUID } from 'node:crypto';
import { timelineFiles } from './library.js';
import { alignTimeline } from './alignment.js';
import { openVideo } from './video.js';

const PART = 192 * 1024;
const stale = {status:410, body:{state:'expired'}};
const answer = body => ({status:200,body});

async function locate(options, board, startTime, signal, saved=false) {
  let seen = false, match;
  for await (const source of timelineFiles(options, signal, saved)) {
    seen = true;
    for (const rows of alignTimeline(source.json, source.date, board, startTime)) {
      const spans = [];
      if (source.records.length > 128) return {state:'uncertain'};
      for (const record of source.records) {
        signal.throwIfAborted();
        if (!rows.some(r=>record.to>r.from+r.offset && record.from<r.to+r.offset)) continue;
        const media = await source.folder(record).then(dir=>openVideo(dir,record,signal)).catch(()=>[]);
        for (const part of media) {
          for (const row of rows) {
            const from = Math.ceil(Math.max(part.from-row.offset, row.from, board.from)*1000)/1000;
            const to = Math.floor(Math.min(part.to-row.offset, row.to, board.to)*1000)/1000;
            if (to-from<1) continue;
            spans.push({from,to,cut:(a,z,abort)=>part.cut(a+row.offset,z+row.offset,abort)});
          }
        }
      }
      if (!spans.length) continue;
      spans.sort((a,b)=>a.from-b.from);
      if (match || spans.some((s,i)=>i && s.from<spans[i-1].to)) return {state:'uncertain'};
      const seats = new Set(rows.map(r=>r.seat).filter(s=>s!=null));
      if (seats.size>1) return {state:'uncertain'};
      match = {state:'matched', hero:board.heroes[[...seats][0]]?.hero ?? null, spans};
    }
  }
  if (match) return match;
  if (!saved) {
    const fallback=await locate(options,board,startTime,signal,true);
    if (fallback.state!=='missing') return fallback;
  }
  return {state:seen ? 'uncertain' : 'missing'};
}

// Private panel transport. This isn't an agent tool or a public media route.
// No paths, timeline descriptions or file handles cross this boundary.
export function recordingService(options) {
  const tickets = new Map(), buffers = new Map();
  const {agent,config,env} = options;
  let active = 0;
  function forget(key) {
    clearTimeout(buffers.get(key)?.timer);
    buffers.delete(key);
  }
  return {
    close() {
      tickets.clear();
      for (const key of buffers.keys()) forget(key);
    },
    async request(id, req, ctx, signal) {
      try {
        const host = ctx?.get?.('webServer')?.host;
        if (ctx?.invocation?.peer?.principal?.kind !== 'owner' ||
            (host != null && !['localhost','127.0.0.1','::1'].includes(host)) ||
            config.steamRecordings === false || env.DOTA_STEAM_RECORDINGS === '0')
          return answer({state:'disabled'});
        signal.throwIfAborted();
        if (req?.op === 'part') {
          const b = buffers.get(req.key);
          if (!b || b.id!==id || req.index!==b.index) return stale;
          const data = b.data.subarray(b.index*PART, ++b.index*PART).toString('base64');
          if (b.index*PART >= b.data.length) forget(req.key);
          return answer({data});
        }
        if (active>=2) return {status:429,body:{state:'busy'}};
        active++;
        try {
          if (req?.op === 'find' && typeof req.hero==='string' && /^[a-z][a-z_0-9]{0,63}$/.test(req.hero)) {
            const board = await agent.playback(id,req.hero,'en');
            if (board.status!=='ok' || board.match_id!==id) return answer({state:'unavailable'});
            const found = await locate(options,board,req.startTime,signal);
            if (!found.spans) return answer(found);
            signal.throwIfAborted();
            if (tickets.size >= 12) tickets.delete(tickets.keys().next().value);
            const ticket = randomUUID();
            tickets.set(ticket,{id,spans:found.spans,until:Date.now()+3600000});
            return answer({state:found.state, hero:found.hero, ticket, windows:found.spans.map(s=>[s.from,s.to])});
          }
          if (req?.op !== 'cut') return {status:400,body:{state:'invalid'}};
          const session = tickets.get(req.ticket), {from,to} = req;
          if (!session || session.id!==id || session.until<Date.now()) return stale;
          if (!Number.isFinite(from) || !Number.isFinite(to) || to-from<1 || to-from>24) return stale;
          const span = session.spans.find(s=>s.from<=from && s.to>=to);
          if (!span) return stale;
          const {data,lead} = await span.cut(from,to,signal);
          signal.throwIfAborted();
          if (buffers.size>=2) forget(buffers.keys().next().value);
          const key = randomUUID();
          const timer = setTimeout(()=>forget(key),60000);
          timer.unref?.();
          buffers.set(key,{id,data,index:0,timer});
          return answer({key,lead,parts:Math.ceil(data.length/PART),size:data.length});
        } finally { active--; }
      } catch { return answer({state:'unavailable'}); }
    },
  };
}
