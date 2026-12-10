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
import { CONSUMED_ON_PICKUP, consumedUpgradeTime } from '../../../packages/review-engine/src/trace/index.js';

const WHEN_KEYS = ['consumed_on_pickup', 'player_first_purchased', 'purchase_not_known', 'player_granted_by_tormentor', 'player_first_held', 'player_blessing_first_purchased', 'in_stash_at_end', 'player_has_it_at_end'];

/** Whether the match record says this hero ended the game with Aghanim's Shard: true, false, or null when it does not say. */
export function shardAtEndOf(match, heroId) {
  const p = Array.isArray(match?.players) ? match.players.find((x) => x && x.hero_id === heroId) : null;
  const v = p?.aghanims_shard;
  if (v === 1 || v === true) return true;
  if (v === 0 || v === false) return false;
  return null;
}

/** Whether the match record says this hero ended the game with Aghanim's Scepter / Blessing: true, false, or null. */
export function scepterAtEndOf(match, heroId) {
  const p = Array.isArray(match?.players) ? match.players.find((x) => x && x.hero_id === heroId) : null;
  const v = p?.aghanims_scepter;
  if (v === 1 || v === true) return true;
  if (v === 0 || v === false) return false;
  return null;
}

/**
 * @param {any} timelineRes an `item_timeline` answer for the player
 * @param {{ shardAtEnd?: boolean | null, scepterAtEnd?: boolean | null }} [known] what the match record says, when there is one
 */
export function playerItemTimes(timelineRes, { shardAtEnd = null, scepterAtEnd = null } = {}) {
  const firstHeld = new Map((Array.isArray(timelineRes?.items) ? timelineRes.items : []).map((i) => [i.item, i.first_held]));
  const consumed = Array.isArray(timelineRes?.consumed_upgrades) ? timelineRes.consumed_upgrades : null;
  const purchaseOf = (key) => consumed?.find((c) => c.item === key) ?? null;
  /** Effective acquisition time `{ t, clock }` whether held in a slot or consumed on pickup. */
  const effectiveTime = (key) => {
    if (firstHeld.has(key)) return firstHeld.get(key);
    const row = purchaseOf(key) ?? (key === 'ultimate_scepter' ? purchaseOf('ultimate_scepter_2') : null);
    return row && !row.in_stash_at_end ? consumedUpgradeTime(row) : null;
  };
  /**
   * Whether the hero is established to have possessed `key` before `cutoffSec` (`true` / `false`),
   * or `null` when unknown. For consumed-on-pickup upgrades, a purchase timestamp before `cutoffSec`
   * alone does not prove pickup before `cutoffSec` (it may have sat in stash or on a courier), whereas
   * a slot sample (`first_held`), an instant Tormentor grant, `in_stash_at_end`, or a purchase at/after
   * `cutoffSec` does establish possession status.
   */
  const hadBy = (key, cutoffSec) => {
    if (firstHeld.has(key)) return firstHeld.get(key).t < cutoffSec;
    if (!CONSUMED_ON_PICKUP.has(key) && key !== 'ultimate_scepter') return null;
    const row = purchaseOf(key) ?? (key === 'ultimate_scepter' ? purchaseOf('ultimate_scepter_2') : null);
    if (!row) return null;
    if (row.first_held) return row.first_held.t < cutoffSec;
    if (row.granted_by_tormentor) return row.granted_by_tormentor.t < cutoffSec;
    if (row.in_stash_at_end) return false;
    if (row.first_purchased && row.first_purchased.t >= cutoffSec) return false;
    return null;
  };
  /** The fields saying when the player got `key`. */
  const when = (key) => {
    if (!CONSUMED_ON_PICKUP.has(key)) {
      const heldClock = firstHeld.get(key)?.clock ?? null;
      if (key === 'ultimate_scepter') {
        const blessing = purchaseOf('ultimate_scepter_2');
        if (blessing || (heldClock == null && scepterAtEnd === true)) {
          return {
            player_first_held: heldClock,
            ...(blessing?.first_purchased ? { player_blessing_first_purchased: blessing.first_purchased.clock } : {}),
            ...(blessing?.in_stash_at_end ? { in_stash_at_end: true } : {}),
            ...(typeof scepterAtEnd === 'boolean' ? { player_has_it_at_end: scepterAtEnd } : {}),
          };
        }
      }
      return { player_first_held: heldClock };
    }
    const row = purchaseOf(key);
    const seen = firstHeld.get(key)?.clock ?? row?.first_held?.clock ?? null;
    const endFlag = key === 'aghanims_shard'
      ? (typeof shardAtEnd === 'boolean' ? shardAtEnd : null)
      : key === 'ultimate_scepter_2'
        ? (typeof scepterAtEnd === 'boolean' ? scepterAtEnd : null)
        : undefined;
    return {
      consumed_on_pickup: true,
      player_first_purchased: row?.first_purchased?.clock ?? null,
      ...(consumed == null ? { purchase_not_known: 'no_purchases_in_trace' } : {}),
      ...(row?.granted_by_tormentor ? { player_granted_by_tormentor: row.granted_by_tormentor.clock } : {}),
      ...(seen != null ? { player_first_held: seen } : {}),
      ...(row?.in_stash_at_end ? { in_stash_at_end: true } : {}),
      // Whether they ended with one is the match record's to say; without it, not known — no purchase row is not "has none".
      ...(endFlag !== undefined ? { player_has_it_at_end: endFlag } : {}),
    };
  };
  /** Whether the replay shows the player getting `key` at all (held in a slot, or bought to be used up). */
  const known = (key) => firstHeld.has(key)
    || purchaseOf(key) != null
    || (key === 'ultimate_scepter' && (purchaseOf('ultimate_scepter_2') != null || scepterAtEnd === true));
  return { firstHeld, effectiveTime, hadBy, when, known };
}

/** The same fields, taken off a row that a brief answer re-builds field by field. */
export function playerWhenOf(row) {
  if (!row?.consumed_on_pickup && row?.player_blessing_first_purchased === undefined && row?.player_has_it_at_end === undefined) {
    return { player_first_held: row?.player_first_held };
  }
  return Object.fromEntries(WHEN_KEYS.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
}
