import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ACTIVE_FOCUS_PROMPT_NOTE, DEEP_REVIEW_PROMPT_VERSION, SUBMIT_REVIEW, TRANSLATE_SYSTEM, deepReviewSystem } from '../../lib/agent/deepReview.js';
import { TOOL_MARKUP_RETRY_INSTRUCTION, TRUNCATION_RETRY_INSTRUCTION } from '../../lib/agent/loop.js';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { DEGRADED_TOOL_SPECS, degradedSystemAddendum } from '../../lib/agent/matchJsonAdapter.js';
import { trendsPromptNote } from '../../lib/agent/playerTrends.js';

/**
 * What the model is told: the system prompt in all languages, the degraded OpenDota system addendum
 * and tool definitions, the translation prompt, the review it must hand in, opening coaching context
 * contracts (`active_focus` & role-segmented `recent_player_trends`), and every lookup tool's name,
 * description and arguments. A stored review is kept under the prompt version
 * (`<match>.<hero>.p<version>`), so text that changes without the version changing leaves reviews
 * written to the old text standing as if they were current.
 *
 * Changing any of it: raise DEEP_REVIEW_PROMPT_VERSION and put the new version and hash here. Two branches
 * that both do so meet on this one line when they merge, instead of both shipping as the same version.
 */
const PIN = { version: 141, hash: 'e393b684227ef1cd18b818b6eb1c7ad773a6cbc4041097aebd8f15006497cf33' };

function promptHash() {
  const tools = AGENT_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  const degradedTools = DEGRADED_TOOL_SPECS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  return createHash('sha256').update(JSON.stringify({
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
    truncationRetry: TRUNCATION_RETRY_INSTRUCTION,
    toolMarkupRetry: TOOL_MARKUP_RETRY_INSTRUCTION,
    activeFocusNote: ACTIVE_FOCUS_PROMPT_NOTE,
    trendsNotes: {
      general: trendsPromptNote(null),
      core: trendsPromptNote('core'),
      support: trendsPromptNote('support'),
    },
    tools,
    degradedTools,
  })).digest('hex');
}

describe('deep review prompt pin', () => {
  it('the prompt version is the pinned one', () => {
    expect(DEEP_REVIEW_PROMPT_VERSION).toBe(PIN.version);
  });

  it('the prompt, the review schema and the tool definitions are what that version was pinned to', () => {
    // A failure here means the model is now told something else: raise DEEP_REVIEW_PROMPT_VERSION and update PIN.
    expect(promptHash()).toBe(PIN.hash);
  });
});
