#!/usr/bin/env node
/**
 * The pin of the event (PVE) coach: one hash over what it is told and everything it reads — its prompts in the four
 * languages, its plan schema, its repair instruction and every data file. src/utils/agentPromptPin.test.ts holds the
 * hash to MIDWAY_ADVISOR_VERSION, so neither moves without the other; scripts/midway-update.mjs moves both when the
 * game files move.
 *
 *   node scripts/midway-pin.mjs    print the hash of the files as they are
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { MIDWAY_PLAN, MIDWAY_REPAIR, midwaySystem } from '../lib/agent/midway/advisor.js';
import {
  catalog, priorities, tactics, drills, clears, exchange, notes, augments, battles, combat, counters, defense, encounters, plans, plays, rooms, saves, tooltips,
} from '../lib/agent/midway/data.js';

export const midwayPin = () => createHash('sha256').update(JSON.stringify({
  prompts: ['en', 'zh', 'ru', 'es'].map(midwaySystem), tool: MIDWAY_PLAN, repair: MIDWAY_REPAIR, catalog, priorities, tactics, drills, clears, exchange, notes, augments, battles, combat, counters, defense, encounters, plans, plays, rooms, saves, tooltips,
})).digest('hex');

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) console.log(midwayPin());
