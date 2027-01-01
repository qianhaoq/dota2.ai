// Match independent Steam Timeline markers against the parsed game's log.
// These are synchronisation points, never editorial votes for the coach.
// The log has victims and killers, not a complete assist roster. Treating
// each assist as any death creates plausible-looking clocks in unrelated games.
const icons = new Set(['horn', 'kill', 'death', 'tower_kill', 'barracks_kill', 'roshan_kill', 'hero_pick']);
const ms = v => (typeof v === 'number' && Number.isSafeInteger(v) || typeof v === 'string' && /^\d{1,12}$/.test(v)) ? Number(v) : NaN;
const distance = 0.8; // Seconds of event delivery and replay sampling jitter.
const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)];

function gameLog(board) {
  const rows = new Map();
  function add(kind, t, seat) {
    if (!rows.has(kind)) rows.set(kind, []);
    rows.get(kind).push({t, seat});
  }
  for (const e of board.events) {
    if (!Number.isFinite(e.t) || e.t < 0) continue;
    if (e.kind === 'death') {
      if (Number.isInteger(e.target)) add('death', e.t, e.target);
      if (Number.isInteger(e.actor)) add('kill', e.t, e.actor);
    } else if (e.kind === 'building') {
      if (/^tower[1-4]$/.test(e.key)) add('tower_kill', e.t);
      else if (/^(melee|range)_rax$/.test(e.key)) add('barracks_kill', e.t);
    } else if (e.kind === 'roshan') add('roshan_kill', e.t);
  }
  return rows;
}

function sessions(json) {
  if (!Array.isArray(json?.entries) || json.entries.length > 50000) return [];
  const start = ms(json.starttime), end = ms(json.endtime);
  // Steam event clocks, like recording_zero_timeline_offset_ms, are
  // timeline-relative. Some timelines specify only an end. Never rebase
  // these events a second time against a rolling capture's retention start.
  if (Object.hasOwn(json,'starttime') ? !Number.isFinite(start) : !(end>0)) return [];
  if (Object.hasOwn(json,'endtime') && (!(end>0) || start>end)) return [];
  const marks = [];
  for (const e of json.entries) {
    const time = ms(e?.time);
    if (time<start || time>end) continue;
    const at = time / 1000;
    if (!Number.isFinite(at) || at < 0) continue;
    if (e.type === 'phase') {
      const id = String(e.phaseid ?? e.phase_id ?? e.gamephaseid ?? '');
      if (/^\d{8,12}$/.test(id)) marks.push({at, kind:'phase', id});
    }
    if (e.type !== 'event' || typeof e.icon !== 'string') continue;
    const kind = e.icon.toLowerCase().replace(/^(?:dota2?|steam)_/, '');
    if (icons.has(kind)) marks.push({at,kind});
  }
  marks.sort((a,b)=>a.at-b.at);
  const groups = [];
  let group = {marks:[]};
  for (const mark of marks) {
    if (mark.kind === 'hero_pick' || mark.kind === 'phase' || mark.kind === 'horn') {
      if (group.marks.length || group.horn != null) {
        if (group.marks.length) groups.push(group);
        group = {marks:[]};
      }
      if (mark.kind === 'phase') group.id = mark.id;
      if (mark.kind === 'horn') group.horn = mark.at;
    } else {
      group.marks.push(mark);
    }
  }
  if (group.marks.length) groups.push(group);
  return groups;
}

// Vote for a shared clock offset. Matching the hour or just the horn is
// insufficient. A pause creates two independent offsets. Require agreement
// on both sides and never interpolate a missing stretch.
function runs(group, log, dated) {
  const {marks, horn} = group;
  if (marks.length > 600 || marks.length < 3) return [];
  const votes = new Map();
  for (const [index,mark] of marks.entries()) {
    for (const {t,seat} of log.get(mark.kind) ?? []) {
      const diff = mark.at - t;
      if (horn != null && diff < horn - distance) continue;
      const key = Math.round(diff);
      const row = {index, t, diff, seat};
      for (let i = key - 1; i <= key + 1; i++) {
        if (!votes.has(i)) votes.set(i, []);
        votes.get(i).push(row);
      }
    }
  }
  const candidates = [];
  function segment(points) {
    if (points.length < 3) return;
    const start = points[0], end = points.at(-1);
    const offset = median(points.map(p=>p.diff));
    const anchored = start.index === 0 && horn != null && Math.abs(offset-horn) <= distance;
    const known = group.id || (anchored && dated);
    const kinds = new Set(points.map(p=>marks[p.index].kind));
    if (points.length < (known ? 3 : 4) || end.t - start.t < (known ? 12 : 25) ||
        (kinds.size < 2 && points.length < 5)) return;
    // Ambiguous near-simultaneous deaths cannot identify the player. Each
    // personal marker must agree with the same seat across the segment.
    const personal = points.filter(p=>p.seats.size);
    // Consecutive lanes often fall in the same order, several seconds apart.
    // A short tower / barracks push on its own can fit the wrong lane.
    if (!personal.length && !anchored && (points.length<5 || end.t-start.t<45)) return;
    const seats = [...(personal[0]?.seats ?? [])].filter(s=>personal.every(p=>p.seats.has(s)));
    if (personal.length && !seats.length) return;
    candidates.push({offset,from:anchored ? 0 : start.t,to:end.t,
      seat:personal.length>=2 && seats.length===1 ? seats[0] : null});
  }
  for (const [base, rows] of votes) {
    if (rows.length < 3) continue;
    const near = rows.filter(r=>Math.abs(r.diff-base)<=distance);
    if (near.length<3) continue;
    const center = median(near.map(r=>r.diff));
    let points = [], last = -1;
    for (const p of rows) {
      if (Math.abs(p.diff-center)>distance) continue;
      // An unmatched marker inside an apparent straight line may be a
      // pause or another session. Only keep independently verified runs.
      if (p.index > last+1) {segment(points);points=[];}
      const prev = points.at(-1);
      if (prev && p.index === last) {
        if (p.seat != null && prev.index===p.index) prev.seats.add(p.seat);
        continue;
      }
      last = p.index;
      if (prev && p.t-prev.t < 1) continue;
      points.push({...p,seats:new Set(p.seat==null ? [] : [p.seat])});
    }
    segment(points);
  }
  const result = [];
  for (const row of candidates.sort((a,b)=>a.from-b.from)) {
    const prev = result.at(-1);
    if (prev) {
      // Votes near an integer boundary can land in two adjacent buckets.
      // A simultaneous death may trim a different end in each. Keep only
      // their shared span and don't promote an ambiguous seat.
      if (row.from<prev.to && Math.abs(row.offset-prev.offset)<=distance &&
          (prev.seat==null || row.seat==null || row.seat===prev.seat)) {
        prev.from=row.from;
        prev.to=Math.min(prev.to,row.to);
        if (prev.seat!==row.seat) prev.seat=null;
        continue;
      }
      if (row.from < prev.to || row.offset < prev.offset ||
          (row.seat != null && prev.seat != null && row.seat !== prev.seat)) return [];
    }
    result.push(row);
  }
  return result;
}

export function alignTimeline(json, date, board, startTime) {
  const declared = json?.match_id ?? json?.matchid;
  if (declared != null && String(declared)!==String(board.match_id)) return [];
  const log = gameLog(board);
  if ([...log.values()].some(v=>v.length > 500)) return [];
  const found = [];
  for (const group of sessions(json)) {
    if (group.id && group.id !== String(board.match_id)) continue;
    const epoch = ms(json.daterecorded ?? date);
    const dated = Number.isFinite(epoch) && epoch > 0 && Number.isFinite(startTime) && startTime > 0;
    if (dated && group.horn != null && Math.abs(epoch + group.horn - startTime) > 15 * 60) continue;
    const aligned = runs(group, log, dated);
    if (dated && group.horn == null && aligned.length && Math.abs(epoch + aligned[0].offset - startTime)>15*60) continue;
    if (aligned.length) found.push(aligned);
  }
  return found;
}
