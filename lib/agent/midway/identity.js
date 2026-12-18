import { lazySet } from '../../data/jsonLoader.js';
import { book, catalog } from './data.js';

const ids = lazySet(() => new Set(Object.values(catalog.roster).map(hero => hero.id)));
export const EVENT_START = 1796257440; // Valve's launch announcement, Unix seconds.

/** Mode 19 and lobby 12 are shared by many events. The souvenir slot is
 * specific to Midway. Never route a generic event or bot game by date alone. */
export function isMidwayMatch(match, matchId) {
  const players = match?.players;
  return String(match?.match_id) === String(matchId) && Number.isSafeInteger(Number(matchId)) && Number(matchId) > 0
    && match?.game_mode === 19 && match.lobby_type === 12
    && Number.isInteger(match.start_time) && match.start_time >= EVENT_START
    && (match.human_players == null || match.human_players === 4)
    && Array.isArray(players) && players.length === 4
    && players.every(p => ids.has(p?.hero_id))
    && new Set(players.map(p => p.hero_id)).size === players.length
    && players.some(p => p.item_neutral === catalog.activator);
}

/** Non-PII seat-to-hero mapping for redirecting `/r/:id?p=<slot>` into `/pve?tab=review&match=:id&hero=<key>`. */
export function midwayPlayersOf(match) {
  if (!Array.isArray(match?.players)) return [];
  return match.players
    .map(p => {
      const hero = book.heroById(p?.hero_id)?.key ?? null;
      return hero && Number.isInteger(p?.player_slot) ? { slot: p.player_slot, hero } : null;
    })
    .filter(Boolean);
}
