/**
 * The deep review as the model hands it in (`submit_review`), and the limits the check and the prompt share.
 */

export const DEEP_REVIEW_SCHEMA = 'dota2.ai/deep-review@1';
export const DEEP_REVIEW_PROMPT_VERSION = 148;
export const MAX_REFS = 3;
export const MAX_FINDINGS = 3;
export const MAX_FINDING_ACTIONS = 3;
export const MAX_ACTION_ITEMS = 4;
export const MAX_HIGHLIGHTS = 3;
export const MAX_HIGHLIGHT_EVIDENCE = 3;
/** A card's big figure is a figure: its value is at most this long ("38:58", "7 / 11", "2,000 gold"), or it is left off the card. */
export const MAX_HEADLINE_VALUE = 14;
/** Chronological chapters are optional since v148 (superseded by `game_plan.tempo_check`); legacy v84–147 reviews still carry 2–7 chapters. */
export const MIN_CHAPTERS = 0;
export const MAX_CHAPTERS = 7;
export const MAX_CHAPTER_EVIDENCE = 3;
export const MAX_PLAN_EVIDENCE = 4;
export const TEMPO_PHASES = ['early', 'mid', 'late'];
export const MAX_TEMPO_CHECKS = 3;
export const MAX_TEMPO_EVIDENCE = 2;
export const MAX_BLUEPRINT_ROLES = 5;
export const MAX_BLUEPRINT_STEPS = 4;
/** Prose fields of `draft_blueprint` checked by position. */
export const BLUEPRINT_TEXTS = ['our_strengths', 'our_weaknesses', 'win_condition', 'teamfight_plan'];
/** Chronological Dota 2 coaching progression for adaptive chapters. */
export const CHAPTER_TOPICS = [
  'draft',
  'game_plan',
  'laning',
  'midgame',
  'vision_and_macro',
  'skills_and_items',
  'other',
];
/** What a game's course is put down to. A judgment, not a fact: it ships only with the sentence that argues it. */
export const PLAN_REASONS = ['your_play', 'team_play', 'enemy_play', 'line_ups', 'unclear'];
/** The prose fields of `game_plan` checked by position. */
export const PLAN_TEXTS = ['why', 'against_your_plan'];
/** A stated time may be this far from a tool's time (rounding to the second, "about 30:10"). */
export const CLOCK_TOLERANCE = 3;
/** From here up a number is checked wherever it stands; below, only decimals, counts and evidence. */
export const BIG = 100;
/** Integers up to this are too common to check by matching ("two fights", "level 3"). */
export const TRIVIAL = 3;

const STR = { type: 'string' };
const SLOT_FORMAT_ENUM = ['raw', 'clock', 'gold', 'percent', 'share', 'count', 'ratio'];
const EVIDENCE_SLOT = {
  type: 'object',
  additionalProperties: false,
  required: ['key', 'ref', 'path'],
  properties: {
    key: STR,
    ref: STR,
    path: STR,
    format: { type: 'string', enum: SLOT_FORMAT_ENUM },
  },
};
const EVIDENCE_ITEM = {
  type: 'object',
  additionalProperties: false,
  required: ['refs', 'fact'],
  properties: {
    refs: { type: 'array', minItems: 1, maxItems: MAX_REFS, items: STR },
    fact: { ...STR, description: 'Facts in cited refs.' },
  },
};
const EVIDENCE_ITEM_WITH_SLOTS = {
  type: 'object',
  additionalProperties: false,
  required: ['refs', 'fact'],
  properties: {
    refs: { type: 'array', minItems: 1, maxItems: MAX_REFS, items: STR },
    fact: { ...STR, description: 'Facts in cited refs (may use {{key}} placeholders backed by slots).' },
    slots: { type: 'array', maxItems: 6, items: EVIDENCE_SLOT },
  },
};

/**
 * A card's one big figure: a number or a clock, and what it is in a few words. It is the model's pick of what to
 * show large, and it is held to the records the card's own evidence cites — one that is not in them is left off
 * the card, and the card stands without it (`verifyReview`).
 */
const headlineOf = (description) => ({
  type: 'object',
  required: ['value', 'label'],
  description,
  properties: { value: STR, label: STR },
});
const headlineWithSlotOf = (description) => ({
  type: 'object',
  required: ['label'],
  description,
  properties: {
    value: STR,
    label: STR,
    ref: STR,
    path: STR,
    format: { type: 'string', enum: SLOT_FORMAT_ENUM },
  },
});

const ROLE_ITEM = {
  type: 'object',
  additionalProperties: false,
  required: ['hero', 'job'],
  properties: {
    hero: STR,
    job: STR,
  },
};

const ACTION_ITEM = {
  type: 'object',
  additionalProperties: false,
  required: ['when', 'do', 'why'],
  properties: {
    when: STR,
    do: STR,
    why: STR,
    items: { type: 'array', maxItems: MAX_ACTION_ITEMS, items: STR },
  },
};

function buildSubmitReview({ structuredSlots = false } = {}) {
  const evItem = structuredSlots ? EVIDENCE_ITEM_WITH_SLOTS : EVIDENCE_ITEM;
  const hl = structuredSlots ? headlineWithSlotOf : headlineOf;
  const tempoRow = {
    type: 'object',
    additionalProperties: false,
    required: ['phase', 'should', 'actual'],
    properties: {
      phase: { type: 'string', enum: TEMPO_PHASES },
      should: STR,
      actual: STR,
      evidence: { type: 'array', maxItems: MAX_TEMPO_EVIDENCE, items: evItem },
    },
  };
  return {
    name: 'submit_review',
    description: 'Submit the review once.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['verdict', 'highlights', 'findings', 'game_plan', 'blind_spots'],
      properties: {
        verdict: STR,
        highlights: {
          type: 'array', minItems: 0, maxItems: MAX_HIGHLIGHTS,
          items: {
            type: 'object', additionalProperties: false, required: ['title', 'detail'],
            properties: {
              title: STR,
              detail: STR,
              headline: hl('Optional: 1 figure + label.'),
              evidence: { type: 'array', maxItems: MAX_HIGHLIGHT_EVIDENCE, items: evItem },
            },
          },
        },
        findings: {
          type: 'array', minItems: 0, maxItems: MAX_FINDINGS,
          items: {
            type: 'object', additionalProperties: false, required: ['title', 'claim', 'evidence', 'actions'],
            properties: {
              title: { ...STR, description: 'Short heading (no numbers).' },
              claim: STR,
              headline: hl('As above.'),
              actions: { type: 'array', minItems: 1, maxItems: MAX_FINDING_ACTIONS, items: ACTION_ITEM },
              fix: STR,
              evidence: { type: 'array', minItems: 1, maxItems: 4, items: evItem },
            },
          },
        },
        draft_blueprint: {
          type: 'object',
          additionalProperties: false,
          required: ['our_strengths', 'our_weaknesses', 'win_condition', 'my_team_roles', 'enemy_roles', 'teamfight_plan'],
          properties: {
            our_strengths: STR,
            our_weaknesses: STR,
            win_condition: STR,
            my_team_roles: { type: 'array', minItems: 1, maxItems: MAX_BLUEPRINT_ROLES, items: ROLE_ITEM },
            enemy_roles: { type: 'array', minItems: 1, maxItems: MAX_BLUEPRINT_ROLES, items: ROLE_ITEM },
            teamfight_plan: STR,
            teamfight_steps: { type: 'array', minItems: 2, maxItems: MAX_BLUEPRINT_STEPS, items: STR },
          },
        },
        chapters: {
          type: 'array', minItems: 0, maxItems: MAX_CHAPTERS,
          items: {
            type: 'object', additionalProperties: false, required: ['topic', 'title', 'analysis', 'evidence'],
            properties: {
              topic: { type: 'string', enum: CHAPTER_TOPICS },
              title: STR,
              analysis: STR,
              evidence: { type: 'array', minItems: 1, maxItems: MAX_CHAPTER_EVIDENCE, items: evItem },
            },
          },
        },
        game_plan: {
          type: 'object', additionalProperties: false, required: ['main_reason', 'why'],
          properties: {
            main_reason: { type: 'string', enum: PLAN_REASONS },
            why: STR,
            tempo_check: { type: 'array', minItems: 2, maxItems: MAX_TEMPO_CHECKS, items: tempoRow },
            against_your_plan: STR,
            evidence: { type: 'array', maxItems: MAX_PLAN_EVIDENCE, items: evItem },
          },
        },
        blind_spots: { type: 'array', items: STR },
      },
    },
  };
}

export const SUBMIT_REVIEW = buildSubmitReview({ structuredSlots: false });
export const SUBMIT_REVIEW_WITH_SLOTS = buildSubmitReview({ structuredSlots: true });
