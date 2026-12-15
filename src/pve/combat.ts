import { createCombat } from '../../lib/agent/midway/combat.js';
import augments from '../../lib/data/midway/augments.json';
import battles from '../../lib/data/midway/battles.json';
import combat from '../../lib/data/midway/combat.json';
import encounters from '../../lib/data/midway/encounters.json';
import defense from '../../lib/data/midway/defense.json';
import counters from '../../lib/data/midway/counters.json';
import rooms from '../../lib/data/midway/rooms.json';
import saves from '../../lib/data/midway/saves.json';
import { catalog } from './guide';

export { combat, encounters, counters, saves, defense, rooms };
export type Boss = keyof typeof encounters;
export type Room = keyof typeof rooms;
export const roomKeys = Object.keys(rooms) as Room[];
export const isRoom = (key: string | null): key is Room => key !== null && Object.hasOwn(rooms, key);
export type AttackTopic = { boss: Boss; attack: string } | { room: Room };
export type Tool = keyof typeof counters;
export const isBoss = (key: string | null): key is Boss => key !== null && Object.hasOwn(encounters, key);
export const isTool = (key: string | null): key is Tool => key !== null && Object.hasOwn(counters, key);
export const bossKeys = Object.keys(encounters) as Boss[];
export const toolKeys = Object.keys(counters) as Tool[];
export const { target, gem, equipmentRecord, availability, offerUpgrade, timing } = createCombat(catalog, augments, combat);

// The combat tests verify these records against the roster and icon catalog.
// null item sockets = unreadable, a null socket inside an array = confirmed empty.
type Socket = { id: number; rank: number; penalty?: number } | null;
export type Battle = {
  boss: Boss | 'cogliacci';
  time: number;
  items: Array<{ key: string; sockets: Socket[] | null }>;
  damage: Array<{ source: string | null; amount: number }> | null;
  used: Array<{ time: number; item: string }> | null;
};
const records = battles as Record<string, Record<string, Battle[]>>;
export const battlesFor = (id: string, hero: string) =>
  Object.hasOwn(records, id) && Object.hasOwn(records[id], hero) ? records[id][hero] : undefined;
export const npc = 'https://github.com/SteamTracking/GameTracking-Dota2/blob/' + catalog.revision + '/game/dota_addons/dark_carnival/scripts/npc/';
