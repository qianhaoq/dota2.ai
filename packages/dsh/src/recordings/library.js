// Steam Game Recording's local file index. This is deliberately a reader for
// the small subset of CGameRecordingFile we need. No deserialization of tags,
// screenshots, marker text, URLs, chat or other accounts into the RPC result.
// Format: SteamTracking/Protobufs, steam/webuimessages_gamerecordingfiles.proto
import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';

const TL = /^timeline_570_?\d{8}_\d{6}(?:_\d+)?$/;
const RECORD = /^(?:bg|fg)_570_\d{8}_\d{6}(?:_\d+)?$/;
const CLIP = /^clip_570_\d{8}_\d{6}(?:_\d+)?$/;

function* fields(buf) {
  let i = 0;
  const integer = () => {
    let n = 0;
    for (let shift = 0; shift <= 63 && i < buf.length; shift += 7) {
      const b = buf[i++];
      n += (b & 127) * 2 ** shift;
      if (!(b & 128)) return n;
    }
    throw Error('invalid varint');
  };
  let count = 0;
  while (i < buf.length) {
    const tag = integer(), field = Math.floor(tag / 8), type = tag % 8;
    if (field < 1 || field > 0x1fffffff || ++count > 50000) throw Error('bad index');
    if (type === 0) yield [field, integer()];
    else {
      const n = type === 2 ? integer() : type === 1 ? 8 : type === 5 ? 4 : -1;
      if (n < 0 || n > buf.length - i) throw Error('invalid length');
      if (type === 2) yield [field, buf.subarray(i, i + n)];
      i += n;
    }
  }
}

const string = v => Buffer.isBuffer(v) && v.length <= 96 ? v.toString('utf8') : '';
const millis = v => Number.isSafeInteger(v) && v >= 0 && v <= 30 * 86400 * 1000;
export function readIndex(buf, saved = false) {
  const timelines = [];
  const entries = [...fields(buf)];
  // Saved clips can cross game sessions. Only admit a single, non-temporary
  // timeline with a known crop start and original video clock.
  const clip = saved && Object.fromEntries(entries);
  if (clip && (clip[4] !== 570 || clip[8] || !millis(clip[2]) || entries.filter(([i])=>i===1).length!==1)) return [];
  for (const [i, raw] of entries) {
    if (i !== 1 || !Buffer.isBuffer(raw)) continue;
    const t = [...fields(raw)];
    const attrs = Object.fromEntries(t);
    const id = string(attrs[1]);
    if (!TL.test(id) || attrs[2] !== 570) continue;
    if (clip && (!millis(attrs[4]) || t.filter(([n])=>n===5).length!==1)) continue;
    const records = [];
    for (const [k, data] of t) {
      if (k !== 5 || !Buffer.isBuffer(data)) continue;
      const r = Object.fromEntries(fields(data));
      const folder = string(r[1]), offset = r[2] ?? 0, duration = r[3];
      // A rolling recording can start long before the retained part. Its
      // original PTS origin and its remaining timeline coverage are distinct.
      const zero = r[10];
      if (!RECORD.test(folder) && !(clip && CLIP.test(folder))) continue;
      if (!millis(offset) || !millis(duration) || duration === 0 ||
          (zero == null ? !!clip : !millis(zero))) continue;
      const from = clip ? clip[2] : offset;
      const length = clip ? Math.min(duration,attrs[4]) : duration;
      records.push({ folder, from:from / 1000, to:(from + length) / 1000, zero:zero == null ? null : zero / 1000 });
    }
    if (records.length) timelines.push({id, date:attrs[3], records});
  }
  return timelines;
}

export function steamHomes({platform = process.platform, home = homedir(), env = process.env} = {}) {
  if (platform === 'darwin') return [join(home, 'Library', 'Application Support', 'Steam')];
  if (platform === 'win32') return [
    join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam'),
    join(env.ProgramFiles || 'C:\\Program Files', 'Steam'),
    'D:\\Steam', 'E:\\Steam',
  ];
  return [
    join(home, '.local/share/Steam'), join(home, '.steam/steam'), join(home, '.steam/root'),
    join(home, '.steam/debian-installation'),
    join(home, '.var/app/com.valvesoftware.Steam/.local/share/Steam'),
  ];
}

// Trust only a default installation root or the operator's explicit setting.
// Reject links below it, including a whole redirected recording directory.
async function directory(parent, name) {
  const path = join(parent, name);
  const stat = await lstat(path);
  if (!stat.isDirectory() || await realpath(path) !== path) throw Error('not a directory');
  return path;
}
export async function readFileAt(parent, name, limit, prefix = false) {
  const path = join(parent, name);
  const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1 || (!prefix && before.size > limit) || await realpath(path) !== path) throw Error('not a segment');
  const f = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const s = await f.stat();
    if (!s.isFile() || s.nlink !== 1 || s.ino !== before.ino || s.dev !== before.dev || s.size !== before.size) throw Error('changed');
    const b = Buffer.alloc(Math.min(limit, s.size));
    let cursor = 0;
    while (cursor < b.length) {
      const {bytesRead} = await f.read(b, cursor, b.length - cursor, cursor);
      if (!bytesRead) throw Error('short read');
      cursor += bytesRead;
    }
    return b;
  } finally { await f.close(); }
}

// Steam stores the recording location separately for each signed-in user.
// Only this field is used, never a persona name, account ID or login.
async function backgroundPath(dir) {
  const config = await directory(dir,'config');
  const vdf = await readFileAt(config,'localconfig.vdf',8*1024*1024);
  const path = /^\s*"BackgroundRecordPath"\s*"([^"\n\r\0]+)"\s*$/mi.exec(vdf.toString('utf8'))?.[1];
  if (!path || !isAbsolute(path) || /^[\\/]{2}/.test(path)) return;
  const target = path.replaceAll('\\\\','\\');
  if (!(await lstat(target)).isDirectory()) return;
  return realpath(target);
}

async function libraries(options) {
  const roots = new Set();
  const custom = options.config.recordingsDir || options.env.DOTA_RECORDINGS_DIR;
  if (custom) {
    if (!isAbsolute(custom)) throw Error('recordingsDir must be absolute');
    roots.add(await realpath(resolve(custom)));
  } else {
    for (const home of steamHomes(options)) {
      try {
        const users = await directory(await realpath(home), 'userdata');
        for (const ent of (await readdir(users,{withFileTypes:true})).slice(0,128)) {
          if (ent.isDirectory() && /^\d{1,12}$/.test(ent.name)) {
            const dir = await directory(users, ent.name).catch(()=>null);
            if (!dir) continue;
            const custom = await backgroundPath(dir).catch(()=>null);
            if (custom) roots.add(custom);
            const root = await directory(dir, 'gamerecordings').catch(() => null);
            if (root) roots.add(root);
          }
        }
      } catch { /* Not this Steam installation. */ }
    }
  }
  return roots;
}

async function savedMedia(dir, folder) {
  const video=await directory(dir,'video').catch(()=>null);
  if (video) return directory(video,folder);
  return (await directory(dir,folder).catch(()=>null)) ?? (await directory(dir,'dash').catch(()=>null)) ?? dir;
}

async function indexRows(root, saved, signal) {
  if (!saved) {
    const rows=readIndex(await readFileAt(root,'gamerecording.pb',8*1024*1024));
    const video=await directory(root,'video');
    return rows.map(row=>({...row, folder:r=>directory(video,r.folder)}));
  }
  const clips=await directory(root,'clips');
  const list=(await readdir(clips)).filter(name=>CLIP.test(name)).sort().reverse().slice(0,80);
  const savedRows=new Map();
  for (const name of list) {
    signal.throwIfAborted();
    try {
      const dir=await directory(clips,name);
      const [row]=readIndex(await readFileAt(dir,'clip.pb',256*1024),true);
      if (!row) continue;
      if (!savedRows.has(row.id)) savedRows.set(row.id,{...row,records:[],dir,folder:r=>savedMedia(r.dir,r.folder)});
      savedRows.get(row.id).records.push({...row.records[0],dir});
    } catch { /* incomplete or expired clip */ }
  }
  return [...savedRows.values()];
}

// A count and a byte budget also bound damage from stale or corrupt indexes.
export async function* timelineFiles(options, signal, saved = false) {
  let budget = 24 * 1024 * 1024, left = 80;
  for (const root of await libraries(options)) {
    signal?.throwIfAborted();
    const rows = await indexRows(root,saved,signal).catch(()=>[]);
    if (!rows.length) continue;
    const timelines = await directory(root,'timelines').catch(()=>null);
    for (const row of rows.sort((a,b)=>b.id.localeCompare(a.id))) {
      if (--left < 0 || budget <= 0) throw Error('scan limit');
      signal?.throwIfAborted();
      try {
        const paths = [timelines];
        if (saved) paths.push(row.dir,await directory(row.dir,'timelines').catch(()=>null));
        let data;
        for (const dir of paths) {
          if (dir) data=await readFileAt(dir,row.id+'.json',Math.min(budget,6*1024*1024)).catch(()=>null);
          if (data) break;
        }
        if (!data) continue;
        budget -= data.length;
        const json = JSON.parse(data.toString('utf8'));
        if (saved && json.starttime!==undefined && Number(json.starttime)!==0) continue;
        yield {json, date:row.date, records:row.records, folder:row.folder};
      } catch { /* Steam may be rotating the index and video as we read. */ }
    }
  }
}
