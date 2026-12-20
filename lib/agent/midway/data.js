import { lazyDataJson, lazyObject } from '../../data/jsonLoader.js';
import { createCombat } from './combat.js';
import { createGuide } from './guide.js';
import { createInRun } from './inrun.js';
import { createPlaybook } from './playbook.js';
import { createSouvenirs } from './souvenirs.js';

// Keep the event snapshots out of the DSH host bundle and cold start (ADR-005).
export const catalog = lazyDataJson('midway/catalog.json');
export const labels = lazyDataJson('midway/labels.json');
export const tactics = lazyDataJson('midway/tactics.json');
export const priorities = lazyDataJson('midway/priorities.json');
export const drills = lazyDataJson('midway/drills.json');
export const clears = lazyDataJson('midway/clears.json');
export const exchange = lazyDataJson('midway/exchange.json');
export const notes = lazyDataJson('midway/heroes.json');
export const advisor = lazyDataJson('midway/advisor.json');
export const augments = lazyDataJson('midway/augments.json');
export const battles = lazyDataJson('midway/battles.json');
export const combat = lazyDataJson('midway/combat.json');
export const counters = lazyDataJson('midway/counters.json');
export const defense = lazyDataJson('midway/defense.json');
export const encounters = lazyDataJson('midway/encounters.json');
export const rooms = lazyDataJson('midway/rooms.json');
export const saves = lazyDataJson('midway/saves.json');
export const kit = lazyObject(() => createCombat(catalog, augments, combat));
export const plans = lazyDataJson('midway/plans.json');
export const plays = lazyDataJson('midway/plays.json');
export const book = lazyObject(() => createGuide(catalog, plans, plays, notes, clears, drills));
export const tooltips = lazyDataJson('midway/souvenirs.json');
// What the game calls the event's units, abilities and items (scripts/midway-names.mjs).
export const names = lazyDataJson('midway/names.json');
export const souvenirs = lazyObject(() => createSouvenirs(catalog, tooltips));
export const playbookData = lazyDataJson('midway/playbook.json');
export const playbook = lazyObject(() => createPlaybook(catalog, plans, notes, battles, clears, playbookData));
export const inrunData = lazyDataJson('midway/inrun.json');
export const inrun = lazyObject(() => createInRun(catalog, augments, names, inrunData));
