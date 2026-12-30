/**
 * Only final, silent edits live here. They can be served without an encoder,
 * a game process, access to the original capture, or a model call.
 */
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { normalizeMatchId } from '../packages/review-engine/src/parseMatchId.js';
import { heroByKey } from '../packages/review-engine/src/staticHeroes.js';

const bundled = fileURLToPath(new URL('../lessons/', import.meta.url));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const canonical = id => typeof id === 'string' && !!id && normalizeMatchId(id) === id;
export const filmSizeLimit = 12 * 1024 * 1024;

// Optional, separately edited teaching captions. Never sent to the model.
// Refuse to attach prose if this projection does not contain the named play.
function withCaption(scene, note, board, lang) {
  if (!note || note.at !== scene.at || !['en','zh','es','ru'].includes(lang)) return scene;
  const anchor = board.events.find(e => e.t === note.at && e.kind === note.kind && e.key === note.key &&
    (board.heroes[e.actor]?.hero ?? null) === note.actor && (board.heroes[e.target]?.hero ?? null) === note.target);
  const text = note.text?.[lang];
  if (!anchor || !Array.isArray(text) || text.length !== scene.views.length + 1 ||
      text.some(t => typeof t !== 'string' || !t.trim() || t.length > 420) ||
      scene.views.some((v,i) => v.hero !== note.cameras?.[i])) return scene;
  const opening = Array.isArray(note.open_for) && note.open_for.includes(board.me) &&
    scene.views.some(v=>v.hero===board.me);
  return { ...scene, lesson:{ title:text[0], ref:anchor.ref, ...(opening && {opening:true}),
    byHero:Object.fromEntries(scene.views.map((v,i)=>[v.hero,text[i+1]])) } };
}

export function filmIndex(meta, id) {
  if (!canonical(id) || meta?.schema !== 'dota-film/v1' || meta.match_id !== id ||
      meta.approved_for_public_review !== true || meta.identities_redacted !== true ||
      !Array.isArray(meta.scenes) || !meta.scenes.length || meta.scenes.length > 64) return null;
  const scenes = [], used = new Set();
  let end = 0;
  for (const scene of meta.scenes) {
    const { from, to, at, views } = scene ?? {};
    if (![from, to, at].every(Number.isFinite) || from < end || from > at || at >= to ||
        to > 86400 || to - from < 1 || to - from > 32 ||
        !Array.isArray(views) || !views.length || views.length > 10) return null;
    const seats = new Set(), cameras = [];
    for (const v of views) {
      const { hero, sha256 } = v ?? {};
      if (typeof hero !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(hero) || !heroByKey(hero) ||
          seats.has(hero) || !digest(sha256) || used.has(sha256)) return null;
      seats.add(hero);
      used.add(sha256);
      cameras.push({ hero, sha256 });
    }
    scenes.push({ from, to, at, views: cameras });
    end = to;
  }
  return scenes;
}

async function regular(file, max) {
  const stat = await lstat(file);
  if (!stat.isFile() || !stat.size || stat.size > max) throw Error('Invalid film');
  return readFile(file);
}

// An editor can annotate a player's decision even if that player has no
// recording. Bind the copy to the *event*, separately from the list of
// cameras. Check both teams even when the reader changes their own seat.
export function projectRoles(data, board, lang) {
  if (data?.schema!=='dota-roles/v1' || data.match_id!==board.match_id ||
      !['en','zh','es','ru'].includes(lang) || !Array.isArray(data.teams) || data.teams.length!==2 ||
      !data.teams.every(side=>Array.isArray(side) && side.length===5) ||
      !Array.isArray(data.seats) || data.seats.length!==10 || board.heroes.length!==10) return;
  const roster=new Set(data.teams.flat());
  const team=new Set(data.teams.find(side=>side.includes(board.me)));
  const sideOf=hero=>team.has(hero)?'ally':'enemy';
  if (team.size!==5 || roster.size!==10 || board.heroes.some(h=>!roster.has(h.hero) ||
      h.side!==(h.hero===board.me?'me':sideOf(h.hero)))) return;
  const events=new Map(board.events.map(e=>[e.ref,e]));
  const ok=s=>typeof s==='string' && s.trim() && s.length<=240;
  const seen=new Set(), result=[];
  for (const seat of data.seats) {
    const job=seat?.plan?.[lang];
    if (!ok(job) || seen.has(seat.hero) || !board.heroes.some(h=>h.hero===seat.hero) ||
        !Array.isArray(seat.plays) || !seat.plays.length || seat.plays.length>10) return;
    seen.add(seat.hero);
    const plays=[];
    for (const p of seat.plays) {
      const e=events.get(p?.ref), title=p?.title?.[lang], text=p?.text?.[lang];
      // Older parses lack the recipient of some items. Omit just that
      // observation rather than guessing the recipient from the edition.
      if (!ok(title) || !ok(text) || !e || e.t!==p.at || e.t<board.from || e.t>board.to ||
          e.kind!==p.kind || (e.key??null)!==p.key ||
          (board.heroes[e.actor]?.hero??null)!==p.actor || (board.heroes[e.target]?.hero??null)!==p.target ||
          (e.kind==='building' && (e.lane!==p.lane || !roster.has(p.teamHero) || sideOf(p.teamHero)!==e.side))) continue;
      if (plays.length && plays.at(-1).at>=e.t) return;
      plays.push({at:e.t,ref:e.ref,title,text});
    }
    if (plays.length) result.push({hero:seat.hero,job,plays});
  }
  return result.length ? result : undefined;
}

// The release directory is read-only. Optional operator editions use the
// same format. No caller can name an input path, origin, offset or stream.
export function createReplayFilms(root = process.env.DOTA2AI_REPLAY_FILMS_DIR || bundled) {
  if (!path.isAbsolute(root)) return null;
  async function scenes(id) {
    if (!canonical(id)) return null;
    try {
      const bytes = await regular(path.join(root, id + '.json'), 96 * 1024);
      return filmIndex(JSON.parse(bytes.toString('utf8')), id);
    } catch { return null; }
  }
  return {
    async rolesForBoard(board,lang) {
      if (!canonical(board.match_id)) return;
      try {
        const data=await regular(path.join(root,board.match_id+'.roles.json'),96*1024);
        return projectRoles(JSON.parse(data.toString('utf8')),board,lang);
      } catch { /* Recordings don't require a written guide. */ }
    },
    async forBoard(board, lang) {
      const list = await scenes(board.match_id);
      if (!list) return [];
      let notes;
      try {
        const data = JSON.parse((await regular(path.join(root,board.match_id+'.notes.json'),96*1024)).toString('utf8'));
        if (data.match_id === board.match_id && Array.isArray(data.notes)) notes = data.notes;
      } catch { /* uncaptioned film */ }
      const roster = new Set(board.heroes.map(h => h.hero));
      return list.filter(s => s.from >= board.from && s.to <= board.to && s.views.every(v => roster.has(v.hero)))
        .map(s=>withCaption(s,notes?.find(n=>n?.at===s.at),board,lang));
    },
    async read(id, hash) {
      if (!digest(hash)) return null;
      const list = await scenes(id);
      if (!list?.some(s => s.views.some(v => v.sha256 === hash))) return null;
      try {
        const bytes = await regular(path.join(root, hash + '.mp4'), filmSizeLimit);
        return createHash('sha256').update(bytes).digest('hex') === hash ? bytes : null;
      } catch { return null; }
    },
  };
}
