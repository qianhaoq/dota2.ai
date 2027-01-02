/**
 * The contract pinned by src/utils/agentPromptPin.test.ts and recorded for each evaluation.
 * Hash the checked-out definitions, including uncommitted edits, once per run.
 */
import { createHash } from 'node:crypto';
import { REPAIR_HELP, SUBMIT_REVIEW, TRANSLATE_SYSTEM, deepReviewSystem } from '../lib/agent/deepReview.js';
import { EARLY_LOOKUP } from '../lib/agent/matchBrief.js';
import { playerSystem, SUBMIT_PLAYERS, PLAYER_CONTEXT } from '../lib/agent/review/playerPass.js';
import { playerInstructions } from '../lib/agent/review/players.js';
import { STUDY_HINT } from '../lib/agent/study/lookup.js';
import { SUBMIT_REVIEW_WITH_SLOTS } from '../lib/agent/review/schema.js';
import { STRUCTURED_SLOT_PROMPT_ADDENDUM } from '../lib/agent/review/slotRender.js';
import { COMPACT_REPAIR_INSTRUCTION } from '../lib/agent/review/compactRepair.js';
import { TOOL_MARKUP_RETRY_INSTRUCTION, TRUNCATION_RETRY_INSTRUCTION } from '../lib/agent/loop.js';
import { AGENT_TOOLS } from '../lib/agent/consolidatedTools.js';
import { DEGRADED_TOOL_SPECS, degradedSystemAddendum } from '../lib/agent/matchJsonAdapter.js';
import { trendsPromptNote } from '../lib/agent/playerTrends.js';
import { playerHistoryPromptNote } from '../lib/agent/playerHistory.js';
import { WEB_SEARCH_TOOL } from '../lib/agent/webSearch.js';

const sha256 = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stripTool = ({ name, description, input_schema }) => ({ name, description, input_schema });

export function promptHash() {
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
