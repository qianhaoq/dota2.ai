import { linkHeroNames } from '../../../packages/review-engine/src/trace/index.js';

// Bound to a single dossier and a single request. IDs are chosen by the model
// from the server's candidate pool. Neither URLs nor accounts cross this seam.
export function playerReplayAccess({ matches, metadata, details, read, prepare, wait, signal, progress }) {
  const pool = new Map(matches.map(m=>[m.match_id, m]));
  const requests = new Map();
  const failure = status => ({ replay_status: status });
  async function obtain(id) {
    if (signal?.aborted) return 'aborted';
    progress?.(id);
    try {
      const response = await prepare(String(id));
      if (signal?.aborted) return 'aborted';
      if (response.status===429 || response.body?.code==='busy') return 'busy';
      let status = response.body?.status;
      if (status==='running') status = (await wait(String(id), {signal,timeoutMs:60_000})).status;
      if (signal?.aborted) return 'aborted';
      return ['ready','aborted','timeout','busy'].includes(status) ? status : 'unavailable';
    } catch {
      return signal?.aborted ? 'aborted' : 'unavailable';
    }
  }

  return async function loadTrace(value,{fetch=false}={}) {
    const id = Number(value);
    const candidate = pool.get(id);
    if (!Number.isSafeInteger(id) || id<=0 || !candidate || signal?.aborted) return null;
    const meta = metadata.get(id);
    if (!meta) {
      if (!fetch || !prepare || !candidate.hero || candidate.hero==='unknown') return null;
      if (!requests.has(id)) {
        // In addition to existing shared per-caller and daily gates, bound new
        // fan-out per turn. Re-reading another section shares the same attempt.
        if (requests.size>=2) return failure('turn_limit');
        requests.set(id,obtain(id));
      }
      const status=await requests.get(id);
      if (status!=='ready') return failure(status);
    }
    if (signal?.aborted) return null;
    try {
      const raw = await read(String(id));
      if (signal?.aborted || !raw || Number(raw.match_id)!==id || !Array.isArray(raw.heroes)) return null;
      const hero = meta?.hero ?? candidate.hero;
      const seat = raw.heroes.find(h=>h.key===hero);
      if (!seat) return null;
      if (Number.isInteger(candidate.slot) && Number.isInteger(seat.player_index)) {
        const slot = candidate.slot>=128 ? candidate.slot-128+5 : candidate.slot;
        if (slot!==seat.player_index) return failure('seat_mismatch');
      }
      const match=meta?.match ?? details.find(d=>Number(d.match?.match_id)===id)?.match ?? null;
      // Keep only the handle. The raw trace is released after this tool call.
      if (!meta) metadata.set(id,{match_id:id,hero,match});
      return {match_id:id,hero,match,trace:linkHeroNames(raw)};
    } catch { return null; }
  };
}
