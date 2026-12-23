#!/usr/bin/env node
/**
 * The pin of the event (PVE) coach: one hash over what it is told and everything it reads — its prompts in the four
 * languages, its tool definitions, its repair instruction and every data file. src/utils/agentPromptPin.test.ts holds
 * the hash to MIDWAY_ADVISOR_VERSION, so neither moves without the other; scripts/midway-update.mjs moves both when
 * the game files move.
 *
 *   node scripts/midway-pin.mjs    print the hash of the files as they are
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { MIDWAY_TOOLS, buildMidwayRepairMessage, midwaySystem } from '../lib/agent/midway/advisor.js';
import { SUBMIT_PVE_GUIDE_TOOL, midwayGuideSystem } from '../lib/agent/midway/guideAgent.js';
import {
  catalog, priorities, tactics, drills, clears, exchange, rosterMeta, augments, battles, combat, counters, defense, encounters, inrunData, n5MetaData, plays, rooms, saves, tooltips, names,
} from '../lib/agent/midway/data.js';

const stripTool = ({ name, description, input_schema }) => ({ name, description, input_schema });
const ALL_REPAIR_PROBLEMS = [
  { kind: 'number', text: '9999' },
  { kind: 'missing_run_grounding', text: 'pve_run_inspection_not_called' },
  { kind: 'pve_epistemic', text: 'unverified_n5_difficulty_claim' },
  { kind: 'raw_key', text: 'pve_hero_guide' },
  { kind: 'sight', text: 'vision' },
  { kind: 'url', text: 'https://example.com' },
  { kind: 'language', text: 'wrong_lang' },
];

export const midwayPin = () => createHash('sha256').update(JSON.stringify({
  prompts: ['en', 'zh', 'ru', 'es'].map(midwaySystem),
  guidePrompts: ['en', 'zh', 'ru', 'es'].map(midwayGuideSystem),
  submitGuideTool: stripTool(SUBMIT_PVE_GUIDE_TOOL),
  tools: MIDWAY_TOOLS.map(stripTool),
  repair: ['en', 'zh', 'ru', 'es'].map((lang) => buildMidwayRepairMessage(ALL_REPAIR_PROBLEMS, lang)),
  catalog, priorities, tactics, drills, clears, exchange, rosterMeta, augments, battles, combat, counters, defense, encounters, inrunData, n5MetaData, plays, rooms, saves, tooltips, names,
})).digest('hex');

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) console.log(midwayPin());
