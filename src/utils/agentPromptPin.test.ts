import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEEP_REVIEW_PROMPT_VERSION, REPAIR_HELP, SUBMIT_REVIEW, TRANSLATE_SYSTEM, deepReviewSystem } from '../../lib/agent/deepReview.js';
import { EARLY_LOOKUP } from '../../lib/agent/matchBrief.js';
import { playerSystem, SUBMIT_PLAYERS, PLAYER_CONTEXT } from '../../lib/agent/review/playerPass.js';
import { playerInstructions } from '../../lib/agent/review/players.js';
import { STUDY_HINT } from '../../lib/agent/study/lookup.js';
import { SUBMIT_REVIEW_WITH_SLOTS } from '../../lib/agent/review/schema.js';
import { STRUCTURED_SLOT_PROMPT_ADDENDUM } from '../../lib/agent/review/slotRender.js';
import { COMPACT_REPAIR_INSTRUCTION } from '../../lib/agent/review/compactRepair.js';
import { TOOL_MARKUP_RETRY_INSTRUCTION, TRUNCATION_RETRY_INSTRUCTION } from '../../lib/agent/loop.js';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { DEGRADED_TOOL_SPECS, degradedSystemAddendum } from '../../lib/agent/matchJsonAdapter.js';
import { trendsPromptNote } from '../../lib/agent/playerTrends.js';
import { playerHistoryPromptNote } from '../../lib/agent/playerHistory.js';
import { WEB_SEARCH_TOOL } from '../../lib/agent/webSearch.js';
import { CHAT_PROMPT_VERSION, chatSystem } from '../../lib/agent/chat.js';
import { ALL_COACH_IDS, coachPersonaPromptAddendum } from '../../lib/agent/coachPersonaCore.js';
import { ADVISOR_PROMPT_VERSION, advisorSystem } from '../../lib/patch/advisor.js';
import { MIDWAY_ADVISOR_VERSION, MIDWAY_TOOLS, buildMidwayRepairMessage, midwaySystem } from '../../lib/agent/midway/advisor.js';
import { SUBMIT_PVE_GUIDE_TOOL, midwayGuideSystem } from '../../lib/agent/midway/guideAgent.js';
import { midwayPin } from '../../scripts/midway-pin.mjs';
import { catalog, priorities, tactics, drills, clears, exchange, rosterMeta, augments, battles, combat, counters, defense, encounters, inrunData, n5MetaData, plays, rooms, saves, tooltips, names } from '../../lib/agent/midway/data.js';
import { PATCH_TOOLS } from '../../lib/patch/tools.js';
import { TEAM_AUDIT_DEGRADED_TOOL_SPECS, TEAM_AUDIT_PROMPT_VERSION, TEAM_AUDIT_TOOL_SPECS, teamAuditSystem } from '../../lib/agent/teamAudit.js';
import { PLAYER_COACH_PROMPT_VERSION, PLAYER_COACH_TOOL_SPECS, playerCoachAskSystem, playerCoachSystem } from '../../lib/agent/playerReview/index.js';
import { TOOL_DOCS, UNTRUSTED_DATA_HINT } from '../../packages/cli/src/toolDocs.js';
import { DSH_TOOL_DOCS } from '../../packages/dsh/src/tools.js';

const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stripTool = ({ name, description, input_schema }: { name: string; description: string; input_schema: unknown }) => ({
  name,
  description,
  input_schema,
});

/**
 * Layer 1 — Cached Deep Review Prompt Pin (coupled to `DEEP_REVIEW_PROMPT_VERSION`).
 *
 * Covers everything that changes what the cached deep review agent is told:
 * system prompt in all 4 languages, degraded OpenDota addendum & tools, translation prompt,
 * `submit_review` schema, retry instructions, `REPAIR_HELP`, role-segmented `recent_player_trends`
 * prompt contracts, `WEB_SEARCH_TOOL`, and every lookup tool's name, description and arguments.
 *
 * Changing any of these requires raising `DEEP_REVIEW_PROMPT_VERSION` and updating `PIN`.
 */
const PIN = { version: 189, hash: '9136946b56f8e8f7b23067ea231a7de59cd6e7f22ba114a2eef4700589eda2a8' };

/**
 * Layer 2 — Independent Surface Change-Detection Pins (DECOUPLED from `DEEP_REVIEW_PROMPT_VERSION`).
 *
 * Editing Chat, Patch Advisor, Team Audit, or external MCP/DSH tool docs updates only that
 * surface's pin below — never invalidating stored Deep Review caches under `DEEP_REVIEW_PROMPT_VERSION`.
 */
const SURFACE_PINS = {
  chatVersion: 2,
  chat: '8b5540752baf3f95ce146c6c5ef82b85f1a83ea4ef547b6fdd1a2105ac2124be',
  advisorVersion: 2,
  advisor: '8a826950a2ea80ac0ce17f567f61476bf302b3c157fb477c90c5724fca9b18ca',
  midwayVersion: 28,
  midway: 'a17d8acab41990d5cd02b1d8879609d488d1aa7668372ea8ef1c8672929ae948',
  teamAuditVersion: 5,
  teamAudit: 'a1e4de052570f6cb765cf031a8d056b0d63ea01cce92b9b34bb4063db87fb234',
  playerCoachVersion: 6,
  playerCoach: '79575790595bac763d301cc7d289e2a5d7af41a8d56cd5f93d64cf054aa74289',
  coachPersona: '03fa8f4cbd390b6fda3520b81364d4d17733d8375e5fc16d09532d44b354c7a9',
  externalToolDocs: 'c35eb44d962d410c67fd34addbb6cf4730a81ef55314486c28b90c0eab7cc3cb',
};

function promptHash() {
  return sha256({
    en: deepReviewSystem('en'),
    zh: deepReviewSystem('zh'),
    ru: deepReviewSystem('ru'),
    es: deepReviewSystem('es'),
    degradedEn: degradedSystemAddendum('en'),
    degradedZh: degradedSystemAddendum('zh'),
    degradedRu: degradedSystemAddendum('ru'),
    degradedEs: degradedSystemAddendum('es'),
    translate: TRANSLATE_SYSTEM,
    submit: SUBMIT_REVIEW,
    submitWithSlots: SUBMIT_REVIEW_WITH_SLOTS,
    structuredSlotAddendum: STRUCTURED_SLOT_PROMPT_ADDENDUM,
    truncationRetry: TRUNCATION_RETRY_INSTRUCTION,
    toolMarkupRetry: TOOL_MARKUP_RETRY_INSTRUCTION,
    compactRepairInstruction: COMPACT_REPAIR_INSTRUCTION,
    trendsNotes: {
      general: trendsPromptNote(null),
      core: trendsPromptNote('core'),
      support: trendsPromptNote('support'),
    },
    playerHistoryNote: playerHistoryPromptNote(),
    playerInstructions: playerInstructions({rows:[]}),
    earlyLookup: EARLY_LOOKUP,
    playerPass: { context: PLAYER_CONTEXT, prompts: ['en', 'zh', 'ru', 'es'].map(playerSystem), submit: SUBMIT_PLAYERS },
    studyHint: STUDY_HINT,
    tools: AGENT_TOOLS.map(stripTool),
    degradedTools: DEGRADED_TOOL_SPECS.map(stripTool),
    webSearchTool: stripTool(WEB_SEARCH_TOOL),
    repairHelp: REPAIR_HELP,
  });
}

function chatHash() {
  return sha256({
    en: chatSystem('en'),
    zh: chatSystem('zh'),
    ru: chatSystem('ru'),
    es: chatSystem('es'),
  });
}

function advisorHash() {
  return sha256({
    en: advisorSystem('en'),
    zh: advisorSystem('zh'),
    ru: advisorSystem('ru'),
    es: advisorSystem('es'),
    tools: PATCH_TOOLS.map(stripTool),
  });
}

function teamAuditHash() {
  const prompts: Record<string, string> = {};
  for (const lang of ['en', 'zh', 'ru', 'es']) {
    for (const tone of ['spicy', 'objective']) {
      for (const side of ['radiant', 'dire']) {
        prompts[`${lang}:${tone}:${side}`] = teamAuditSystem(lang, tone, side);
        prompts[`${lang}:${tone}:${side}:degraded`] = teamAuditSystem(lang, tone, side, { degraded: true });
      }
    }
  }
  return sha256({
    prompts,
    tools: TEAM_AUDIT_TOOL_SPECS.map(stripTool),
    degradedTools: TEAM_AUDIT_DEGRADED_TOOL_SPECS.map(stripTool),
  });
}

function externalToolDocsHash() {
  return sha256({ UNTRUSTED_DATA_HINT, TOOL_DOCS, DSH_TOOL_DOCS });
}

function coachPersonaHash() {
  const prompts: Record<string, string> = {};
  for (const lang of ['en', 'zh', 'ru', 'es']) {
    for (const id of ALL_COACH_IDS) {
      prompts[`${lang}:${id}`] = coachPersonaPromptAddendum(id, lang, { matchHeroKey: 'beastmaster', matchHeroName: 'Beastmaster' });
    }
  }
  return sha256(prompts);
}

function playerCoachHash() {
  const prompts: Record<string, string> = {};
  for (const lang of ['en', 'zh', 'ru', 'es']) {
    prompts[`diag:${lang}`] = playerCoachSystem(lang);
    prompts[`ask:${lang}`] = playerCoachAskSystem(lang);
  }
  return sha256({ prompts, tools: PLAYER_COACH_TOOL_SPECS.map(stripTool) });
}

describe('deep review prompt pin', () => {
  it('the prompt version is the pinned one', () => {
    expect(DEEP_REVIEW_PROMPT_VERSION).toBe(PIN.version);
  });

  it('the prompt, the review schema, repair instructions and the tool definitions are what that version was pinned to', () => {
    // A failure here means the Deep Review model is now told something else: raise DEEP_REVIEW_PROMPT_VERSION and update PIN.
    expect(promptHash()).toBe(PIN.hash);
  });
});

describe('decoupled surface prompt & tool-doc pins (independent of DEEP_REVIEW_PROMPT_VERSION)', () => {
  it('pins chatSystem across all 4 languages with its own CHAT_PROMPT_VERSION', () => {
    expect(CHAT_PROMPT_VERSION).toBe(SURFACE_PINS.chatVersion);
    expect(chatHash()).toBe(SURFACE_PINS.chat);
  });

  it('pins advisorSystem across all 4 languages and PATCH_TOOLS schemas with its own ADVISOR_PROMPT_VERSION', () => {
    expect(ADVISOR_PROMPT_VERSION).toBe(SURFACE_PINS.advisorVersion);
    expect(advisorHash()).toBe(SURFACE_PINS.advisor);
  });

  it('pins the stateless event coach, its tool definitions and its repair instruction', () => {
    expect(MIDWAY_ADVISOR_VERSION).toBe(SURFACE_PINS.midwayVersion);
    // The hash is scripts/midway-pin.mjs's, the one the daily data update (scripts/midway-update.mjs) writes here
    // together with the version: prompts in four languages, tool schemas, repair instruction and every data file.
    expect(midwayPin()).toBe(SURFACE_PINS.midway);
    const repairProblems = [
      { kind: 'number', text: '9999' },
      { kind: 'missing_run_grounding', text: 'pve_run_inspection_not_called' },
      { kind: 'pve_epistemic', text: 'unverified_n5_difficulty_claim' },
      { kind: 'raw_key', text: 'pve_hero_guide' },
      { kind: 'sight', text: 'vision' },
      { kind: 'url', text: 'https://example.com' },
      { kind: 'language', text: 'wrong_lang' },
    ];
    expect(sha256({
      prompts: ['en', 'zh', 'ru', 'es'].map((lang) => midwaySystem(lang)),
      guidePrompts: ['en', 'zh', 'ru', 'es'].map(midwayGuideSystem),
      submitGuideTool: stripTool(SUBMIT_PVE_GUIDE_TOOL),
      tools: MIDWAY_TOOLS.map(stripTool),
      repair: ['en', 'zh', 'ru', 'es'].map((lang) => buildMidwayRepairMessage(repairProblems, lang)),
      catalog, priorities, tactics, drills, clears, exchange, rosterMeta, augments, battles, combat, counters, defense, encounters, inrunData, n5MetaData, plays, rooms, saves, tooltips, names,
    })).toBe(midwayPin());
  });

  it('pins teamAuditSystem across all languages, tones, and sides with its own TEAM_AUDIT_PROMPT_VERSION', () => {
    expect(TEAM_AUDIT_PROMPT_VERSION).toBe(SURFACE_PINS.teamAuditVersion);
    expect(teamAuditHash()).toBe(SURFACE_PINS.teamAudit);
  });

  it('pins playerCoachSystem and playerCoachAskSystem across all 4 languages with PLAYER_COACH_PROMPT_VERSION', () => {
    expect(PLAYER_COACH_PROMPT_VERSION).toBe(SURFACE_PINS.playerCoachVersion);
    expect(playerCoachHash()).toBe(SURFACE_PINS.playerCoach);
  });

  it('pins Hero Digital-Human Coach persona prompt framing across all coaches and 4 languages', () => {
    expect(coachPersonaHash()).toBe(SURFACE_PINS.coachPersona);
  });

  it('pins external MCP/DSH static tool descriptions (TOOL_DOCS, DSH_TOOL_DOCS, UNTRUSTED_DATA_HINT)', () => {
    expect(externalToolDocsHash()).toBe(SURFACE_PINS.externalToolDocs);
  });
});
