/**
 * One-sided timing evidence for a decision. No Aegis pickup is a death
 * clock. The log can miss a last hit (for example, by a creep), so we
 * cannot count kills to infer the randomized respawn or a scaled timer.
 *
 * Sources checked in this repo:
 *   lib/data/wiki/data/mechanisms.json → 肉山 (standard play, 8–11 min)
 *   lib/data/reference/data/patch-notes.json → 7.42, Roshan
 *   lib/data/kb/rules-source.json → shard_tormentor_and_roshan
 * For 7.42 use only the absolute minimum (5 min), even at the first
 * recorded death. From that floor onward we make no statement.
 */
import { traceClock } from '../../packages/review-engine/src/trace/index.js';
import { classifyMatchType, STANDARD_PVP_GAME_MODES } from './matchType.js';
import { patchForGame } from './patchData.js';

const absent = () => null;
const clock = ticks => traceClock(Math.floor(ticks / 10)) + '.' + ticks % 10;

export function roshanClock(trace, match) {
  const kills = trace?.roshan_kills;
  if (!Array.isArray(kills) || !kills.length ||
      !Number.isSafeInteger(Number(trace.match_id)) || Number(trace.match_id) <= 0 ||
      (match?.match_id != null && Number(match.match_id) !== Number(trace.match_id)) ||
      !STANDARD_PVP_GAME_MODES.has(match?.game_mode) ||
      classifyMatchType(match).is_standard_pvp !== true) return absent;
  const pd = patchForGame(trace.match_id, match);
  if (!pd.exact || !['7.41', '7.42'].includes(pd.major)) return absent;
  const floor = pd.major === '7.41' ? 4800 : 3000;
  const times = [];
  for (const row of kills) {
    if (!Array.isArray(row) || row.length < 3 || !Number.isFinite(row[0]) ||
        row[0] < 0 || !Number.isSafeInteger(row[0] * 10)) return absent;
    times.push(row[0] * 10);
  }
  times.sort((a, b) => a - b);
  // Contradictory clocks or a duplicate cast doubt on the mode or log.
  if (times.some((n, i) => i > 0 && n - times[i - 1] < floor)) return absent;
  return at => {
    if (!Number.isFinite(at)) return null;
    const tick = at * 10;
    const start = times.find(t => t <= tick && tick < t + floor);
    if (start == null) return null;
    return { killed_at: clock(start), cannot_respawn_before: clock(start + floor) };
  };
}
