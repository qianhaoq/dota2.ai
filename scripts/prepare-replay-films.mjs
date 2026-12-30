#!/usr/bin/env node
/**
 * Publish just the cuts, never the sources. Run on a media workstation.
 * An approved 1× source can cover an entire game, or only part of a fight.
 * No Steam process, API keys, remote inputs or web request paths here.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { approvedWindows } from '../lib/replayClips.js';
import { filmIndex, filmSizeLimit } from '../lib/replayFilms.js';
import { heroByKey } from '../packages/review-engine/src/staticHeroes.js';

const read = async file => JSON.parse(await readFile(file,'utf8'));
const fail = message => { throw new Error(message); };
async function checksum(file) {
  if (!(await lstat(file)).isFile()) fail('A regular file is required');
  const hash=createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

/** Use exactly the web reader's evidence anchoring. A review direction
 * selects a verified decision. It cannot supply the cut time or input file. */
async function decisions(reviewFile, boardFile, id) {
  const {createServer}=await import('vite');
  const server=await createServer({
    root:fileURLToPath(new URL('..',import.meta.url)),configFile:false,envFile:false,
    server:{middlewareMode:true,watch:null,hmr:false},optimizeDeps:{noDiscovery:true},logLevel:'error',
  });
  try {
    const {review,status}=await read(reviewFile), b=await read(boardFile);
    if (!['ready','ok'].includes(status) || id!==b.match_id || id!==String(review?.match_id) || b.status!=='ok' || b.me!==review.hero)
      fail('Review and playback must be for the same match and hero');
    const {programme,anchorsOf}=await server.ssrLoadModule('/src/studio/director.ts');
    const {coachStops}=await server.ssrLoadModule('/src/studio/playback.ts');
    const {openingPause}=await server.ssrLoadModule('/src/studio/MatchReading.tsx');
    const stops=coachStops(review,b);
    return programme(b,review,stops,openingPause(review,stops)).map(({index,pair})=>{
      const stop=stops[index], anchors=anchorsOf(stop,b);
      return {at:stop.t, first:Math.min(...anchors), last:Math.max(...anchors), pair, me:b.me};
    });
  } finally { await server.close(); }
}

// Keep both cameras on an identical game clock. A cut can lose padding,
// never a cited action. Missing cameras stay absent. No inference of sight.
export function planFilms(sources, picks) {
  const cuts=[];
  for (const p of picks) {
    const {at,first=at,last=at}=p;
    if (![first,at,last].every(Number.isFinite) || first>at || last<at || first<0 || last-first>=32) continue;
    const candidates=[];
    for (const s of sources) for (const w of s.windows) {
      if (w.from<=first && last<w.to) candidates.push({source:s,window:w});
    }
    const cameras=[];
    for (const hero of [...(p.pair ?? []),p.me,...candidates.map(c=>c.source.hero)]) {
      if (cameras.some(c=>c.source.hero===hero)) continue;
      const candidate=candidates.find(c=>c.source.hero===hero);
      if (!candidate) continue;
      const group=[...cameras,candidate];
      const from=Math.max(first-7,...group.map(c=>c.window.from));
      const to=Math.min(last+7,...group.map(c=>c.window.to));
      if (to-from>=1) cameras.push(candidate);
      if (cameras.length===2) break;
    }
    if (!cameras.length) continue;
    // For a long exchange, split the remaining padding between both ends.
    // A 30 s play still needs its last hit in both camera cuts.
    const pad=Math.min(7,(32-(last-first))/2);
    const from=Math.max(first-pad,...cameras.map(c=>c.window.from));
    const to=Math.min(last+7,...cameras.map(c=>c.window.to),from+32);
    if (last>=to || cuts.some(c=>c.from<to && c.to>from)) continue;
    cuts.push({from,to,at,cameras});
  }
  return cuts.sort((a,b)=>a.from-b.from);
}

export async function prepare(input, output, reviewFile, boardFile) {
  const m=await read(input);
  const id=m.match_id;
  if (m.schema!=='dota-cameras/v1' || m.approved_for_public_review!==true || m.identities_redacted!==true ||
      !Array.isArray(m.sources) || !m.sources.length || m.sources.length>128) fail('Missing approval or sources');
  const sources=[];
  for (const row of m.sources) {
    const windows=approvedWindows({...m,schema:'dota-client/v1',windows:row.windows},id);
    if (!windows || !heroByKey(row.hero) || typeof row.file!=='string' || !/^[a-zA-Z0-9_-]{1,96}\.mp4$/.test(row.file)) fail('Invalid source');
    const file=path.join(path.dirname(path.resolve(input)),row.file);
    if (await checksum(file)!==row.sha256) fail('Source digest mismatch');
    sources.push({file,windows,hero:row.hero});
  }
  const picks=reviewFile && boardFile ? await decisions(reviewFile,boardFile,id) : m.moments;
  if (!Array.isArray(picks) || !picks.length || picks.length>64) fail('No verified moments');
  const plan=planFilms(sources,picks);
  if (!plan.length) fail('No source covers the chosen moments');
  await mkdir(output,{recursive:true});
  const work=await mkdtemp(path.join(output,'.cut-'));
  try {
    const result={schema:'dota-film/v1',match_id:id,approved_for_public_review:true,identities_redacted:true,scenes:[]};
    const moves=[];
    for (const {from,to,at,cameras} of plan) {
      const views=[];
      for (const {source,window} of cameras) {
        const offset=window.offset+from-window.from;
        const file=path.join(work,moves.length+'.mp4');
        const duration=to-from;
        const {stderr}=await promisify(execFile)(process.env.DOTA2AI_FFMPEG || 'ffmpeg',[
          '-nostdin','-loglevel','error','-progress','pipe:2','-protocol_whitelist','file',
          '-ss',String(offset),'-f','mov','-i',source.file,'-t',String(duration),
          '-map','0:v:0','-map_metadata','-1','-map_chapters','-1','-an','-sn','-dn',
          '-vf','scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=30,format=yuv420p',
          '-c:v','libx264','-preset','slow','-threads','3','-crf','29','-maxrate','1300k','-bufsize','1800k','-g','30','-movflags','+faststart',
          '-fs',String(filmSizeLimit),file,
        ],{timeout:120000,maxBuffer:65536,killSignal:'SIGKILL'});
        const frames=Number([...stderr.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1]);
        if (!frames || Math.abs(frames/30-duration)>.05 || (await lstat(file)).size>=filmSizeLimit) fail('Incomplete cut');
        const sha256=await checksum(file);
        views.push({hero:source.hero,sha256});
        moves.push([file,path.join(output,sha256+'.mp4')]);
      }
      result.scenes.push({from,to,at,views});
    }
    if (!filmIndex(result,id)) fail('Invalid film manifest');
    const index=path.join(work,id+'.json');
    await writeFile(index,JSON.stringify(result,null,2)+'\n');
    for (const [file,final] of moves) await rename(file,final);
    await rename(index,path.join(output,id+'.json'));
    return {match:id,scenes:plan.length,views:moves.length};
  } finally { await rm(work,{recursive:true,force:true}); }
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if (![2,4].includes(args.length)) fail('Usage: node scripts/prepare-replay-films.mjs cameras.json output-dir [verified-review.json playback.json]');
  console.log(await prepare(...args));
}
