/**
 * When the player got an item, as the build tools say it next to an item they list.
 *
 * An item that sits in a slot is told by `player_first_held`: the slots are sampled all game, so null there is
 * "never held". An upgrade that is used up on pickup (Aghanim's Shard) never sits in one, so that field could only
 * ever be null for it — and null read as "never bought": a review told a player to buy the Shard they had owned for
 * 23 minutes (#707). Such an upgrade is told by what the replay does have, its purchase:
 *
 *   consumed_on_pickup: true
 *   player_first_purchased   the purchase log's time; null = no purchase row
 *   player_granted_by_tormentor  only when the trace names the player as the recipient of a Tormentor's Shard
 *   purchase_not_known       only when the trace has no purchase log at all (then null above is not "not bought")
 *   player_first_held        only when a sample caught it in a slot on its way in
 *   in_stash_at_end          bought, and still in the stash when the game ended: it never reached the hero
 *   player_has_it_at_end     what the match record says; null when there is none (a Tormentor grants a Shard with
 *                            no purchase, so no purchase row is not "has none")
 */
import { CONSUMED_ON_PICKUP } from '../../../packages/review-engine/src/trace/index.js';

const WHEN_KEYS = ['consumed_on_pickup', 'player_first_purchased', 'purchase_not_known', 'player_granted_by_tormentor', 'player_first_held', 'in_stash_at_end', 'player_has_it_at_end'];

/** Whether the match record says this hero ended the game with Aghanim's Shard: true, false, or null when it does not say. */
export function shardAtEndOf(match, heroId) {
  const p = Array.isArray(match?.players) ? match.players.find((x) => x && x.hero_id === heroId) : null;
  const v = p?.aghanims_shard;
  if (v === 1 || v === true) return true;
  if (v === 0 || v === false) return false;
  return null;
}

/**
 * @param {any} timelineRes an `item_timeline` answer for the player
 * @param {{ shardAtEnd?: boolean | null }} [known] what the match record says, when there is one
 */
export function playerItemTimes(timelineRes, { shardAtEnd = null } = {}) {
  const firstHeld = new Map((Array.isArray(timelineRes?.items) ? timelineRes.items : []).map((i) => [i.item, i.first_held]));
  const consumed = Array.isArray(timelineRes?.consumed_upgrades) ? timelineRes.consumed_upgrades : null;
  const purchaseOf = (key) => consumed?.find((c) => c.item === key) ?? null;
  /** The fields saying when the player got `key`. */
  const when = (key) => {
    if (!CONSUMED_ON_PICKUP.has(key)) return { player_first_held: firstHeld.get(key)?.clock ?? null };
    const row = purchaseOf(key);
    const seen = firstHeld.get(key)?.clock ?? row?.first_held?.clock ?? null;
    return {
      consumed_on_pickup: true,
      player_first_purchased: row?.first_purchased?.clock ?? null,
      ...(consumed == null ? { purchase_not_known: 'no_purchases_in_trace' } : {}),
      ...(row?.granted_by_tormentor ? { player_granted_by_tormentor: row.granted_by_tormentor.clock } : {}),
      ...(seen != null ? { player_first_held: seen } : {}),
      ...(row?.in_stash_at_end ? { in_stash_at_end: true } : {}),
      // Whether they ended with one is the match record's to say; without it, not known — no purchase row is not "has none".
      ...(key === 'aghanims_shard' ? { player_has_it_at_end: typeof shardAtEnd === 'boolean' ? shardAtEnd : null } : {}),
    };
  };
  /** Whether the replay shows the player getting `key` at all (held in a slot, or bought to be used up). */
  const known = (key) => firstHeld.has(key) || purchaseOf(key) != null;
  return { firstHeld, when, known };
}

/** The same fields, taken off a row that a brief answer re-builds field by field. */
export function playerWhenOf(row) {
  if (!row?.consumed_on_pickup) return { player_first_held: row?.player_first_held };
  return Object.fromEntries(WHEN_KEYS.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
}
