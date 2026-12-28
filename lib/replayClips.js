/**
 * Opt-in cutting of authorised, redacted Dota client captures. The server never
 * runs a game client, accepts a source URL or publishes the uncut recording.
 * A manifest lists contiguous 1× intervals on the game clock, split at pauses,
 * cuts and seeks. Only the operator can supply or approve these files.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { normalizeMatchId } from '../packages/review-engine/src/parseMatchId.js';

const execute = promisify(execFile);
const maxBytes = 12 * 1024 * 1024;
const clock = value => Number.isFinite(value) && value >= 0 && value <= 86400;

export function approvedWindows(meta, id) {
  if (!id || normalizeMatchId(id) !== id || typeof id !== 'string' ||
      meta?.schema !== 'dota-client/v1' || meta.match_id !== id ||
      meta.approved_for_public_review !== true || meta.identities_redacted !== true ||
      !Array.isArray(meta.windows) || !meta.windows.length || meta.windows.length > 256) return null;
  let lastEnd = 0;
  const rows = [];
  for (const w of meta.windows) {
    if (!clock(w?.from) || !clock(w.to) || !clock(w.offset) || w.from < lastEnd || w.to - w.from < 1) return null;
    rows.push({ from:w.from, to:w.to, offset:w.offset });
    lastEnd = w.to;
  }
  return rows;
}

async function encode(ffmpeg, { input, offset, duration, signal }) {
  const folder=await mkdtemp(path.join(tmpdir(),'dota2ai-cut-'));
  const output=path.join(folder,'watch.webm');
  try {
    await execute(ffmpeg, [
      '-nostdin','-v','error','-protocol_whitelist','file','-ss',String(offset),
      '-f','mov','-i',input,'-t',String(duration),'-map','0:v:0','-map_metadata','-1',
      '-map_chapters','-1','-an','-sn','-dn','-vf',
      'scale=1280:720:force_original_aspect_ratio=decrease,format=yuv420p',
      '-r','30','-threads','2','-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','6',
      '-b:v','1800k','-fs',String(maxBytes),output,
    ],{ timeout:45000, maxBuffer:65536, signal, killSignal:'SIGKILL' });
    const stat=await lstat(output);
    if (!stat.isFile() || !stat.size || stat.size>=maxBytes) return null;
    return await readFile(output);
  } finally {
    await rm(folder,{recursive:true,force:true});
  }
}

export function createReplayClips(env=process.env, render=encode) {
  const dir=env.DOTA2AI_REPLAY_CLIPS_DIR;
  if (!dir || !path.isAbsolute(dir)) return null;
  const binary=env.DOTA2AI_FFMPEG || 'ffmpeg';
  async function source(id) {
    if (!id || typeof id!=='string' || normalizeMatchId(id)!==id) return null;
    try {
      const manifest=path.join(dir,id+'.json');
      const input=path.join(dir,id+'.mp4');
      const [meta,video]=await Promise.all([lstat(manifest),lstat(input)]);
      if (!meta.isFile() || meta.size>32768 || !video.isFile() || !video.size) return null;
      const windows=approvedWindows(JSON.parse(await readFile(manifest,'utf8')),id);
      return windows && { windows,input };
    } catch { return null; }
  }
  let inUse=0;
  return {
    async windows(id) {
      const data=await source(id);
      return data?.windows.map(({from,to})=>[from,to]) ?? null;
    },
    async cut(id, request, signal) {
      const from=request?.from, to=request?.to;
      if (!clock(from) || !clock(to) || to-from>24 || to-from<1) return null;
      const data=await source(id);
      const w=data?.windows.find(row=>row.from<=from && to<=row.to);
      if (!w || signal.aborted) return null;
      if (inUse>=2) return {busy:true};
      inUse++;
      try {
        const bytes=await render(binary,{input:data.input,offset:w.offset+(from-w.from),duration:to-from,signal});
        return bytes && !signal.aborted ? {bytes} : null;
      } catch { return null; }
      finally { inUse--; }
    },
  };
}
