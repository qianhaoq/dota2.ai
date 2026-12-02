/**
 * The deep review as the model hands it in (`submit_review`), and the limits the check and the prompt share.
 */

export const DEEP_REVIEW_SCHEMA = 'dota2.ai/deep-review@1';
export const DEEP_REVIEW_PROMPT_VERSION = 134;
export const MAX_REFS = 3;
export const MAX_FINDINGS = 3;
export const MAX_HIGHLIGHTS = 4;
export const MAX_HIGHLIGHT_EVIDENCE = 3;
/** A card's big figure is a figure: its value is at most this long ("38:58", "7 / 11", "2,000 gold"), or it is left off the card. */
export const MAX_HEADLINE_VALUE = 14;
export const MIN_CHAPTERS = 2;
export const MAX_CHAPTERS = 7;
export const MAX_CHAPTER_EVIDENCE = 4;
export const MAX_PLAN_EVIDENCE = 4;
export const MAX_BLUEPRINT_ROLES = 5;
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
/** Scenario domains for non-mechanical next-game Focus Cards (PR-13). */
export const FOCUS_DOMAINS = [
  'laning_trading',
  'early_rotation',
  'midgame_farm_tempo',
  'fight_positioning_and_spells',
  'item_timing_and_answer',
  'warding_and_smokes',
  'post_fight_objectives',
  'buyback_discipline',
];
/** Prose fields of `next_game_focus` checked by position. */
export const FOCUS_TEXTS = ['title', 'cue', 'action', 'why'];
/** A stated time may be this far from a tool's time (rounding to the second, "about 30:10"). */
export const CLOCK_TOLERANCE = 3;
/** From here up a number is checked wherever it stands; below, only decimals, counts and evidence. */
export const BIG = 100;
/** Integers up to this are too common to check by matching ("two fights", "level 3"). */
export const TRIVIAL = 3;

const STR = { type: 'string' };
const EVIDENCE_ITEM = {
  type: 'object',
  additionalProperties: false,
  required: ['refs', 'fact'],
  properties: {
    refs: { type: 'array', minItems: 1, maxItems: MAX_REFS, items: STR },
    fact: { ...STR, description: 'Facts present in the cited refs.' },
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

const ROLE_ITEM = {
  type: 'object',
  additionalProperties: false,
  required: ['hero', 'job'],
  properties: {
    hero: STR,
    job: STR,
  },
};

export const SUBMIT_REVIEW = {
  name: 'submit_review',
  description: 'Submit the review once.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['verdict', 'highlights', 'findings', 'chapters', 'game_plan', 'blind_spots'],
    properties: {
      verdict: STR,
      highlights: {
        type: 'array', minItems: 0, maxItems: MAX_HIGHLIGHTS,
        description: 'Things done well.',
        items: {
          type: 'object', additionalProperties: false, required: ['title', 'detail'],
          properties: {
            title: STR,
            detail: { ...STR, description: '1–2 sentences.' },
            headline: headlineOf('Optional: one number or clock from this evidence to show big + what it is (few words).'),
            evidence: { type: 'array', maxItems: MAX_HIGHLIGHT_EVIDENCE, items: EVIDENCE_ITEM },
          },
        },
      },
      findings: {
        type: 'array', minItems: 0, maxItems: MAX_FINDINGS,
        items: {
          type: 'object', additionalProperties: false, required: ['title', 'claim', 'evidence', 'fix'],
          properties: {
            title: { ...STR, description: 'Concise root-cause heading (no numbers).' },
            claim: { ...STR, description: '1–2 sentences (1–2 numbers max).' },
            headline: headlineOf('As in highlights.'),
            evidence: { type: 'array', minItems: 1, maxItems: 8, items: EVIDENCE_ITEM },
            fix: { ...STR, description: '2–3 sentences of concrete advice (ordered path when clear; no quotas).' },
          },
        },
      },
      draft_blueprint: {
        type: 'object',
        additionalProperties: false,
        required: ['our_strengths', 'our_weaknesses', 'win_condition', 'my_team_roles', 'enemy_roles', 'teamfight_plan'],
        description: 'Post-draft 5v5 matchup blueprint (pros/cons, 10 hero jobs, teamfight order).',
        properties: {
          our_strengths: STR,
          our_weaknesses: STR,
          win_condition: STR,
          my_team_roles: { type: 'array', minItems: 1, maxItems: MAX_BLUEPRINT_ROLES, items: ROLE_ITEM },
          enemy_roles: { type: 'array', minItems: 1, maxItems: MAX_BLUEPRINT_ROLES, items: ROLE_ITEM },
          teamfight_plan: STR,
        },
      },
      chapters: {
        type: 'array', minItems: 2, maxItems: MAX_CHAPTERS,
        description: 'Chronological.',
        items: {
          type: 'object', additionalProperties: false, required: ['topic', 'title', 'analysis', 'evidence'],
          properties: {
            topic: { type: 'string', enum: CHAPTER_TOPICS },
            title: STR,
            analysis: { ...STR, description: '2–4 sentences.' },
            evidence: { type: 'array', minItems: 1, maxItems: MAX_CHAPTER_EVIDENCE, items: EVIDENCE_ITEM },
          },
        },
      },
      game_plan: {
        type: 'object', additionalProperties: false, required: ['main_reason', 'why'],
        description: 'Whole-game attribution.',
        properties: {
          main_reason: { type: 'string', enum: PLAN_REASONS },
          why: { ...STR, description: '1–2 sentences arguing main_reason.' },
          against_your_plan: { ...STR, description: 'Only if player stated a plan.' },
          evidence: { type: 'array', maxItems: MAX_PLAN_EVIDENCE, items: EVIDENCE_ITEM },
        },
      },
      blind_spots: { type: 'array', items: STR, description: 'Replay gaps.' },
      next_game_focus: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'cue', 'action', 'why', 'check_domain'],
        description: 'Optional non-mechanical practice card (omit on clean stomps; no quotas).',
        properties: {
          title: { ...STR, description: 'Short theme.' },
          cue: { ...STR, description: 'On-screen cue (no vision/fog).' },
          action: { ...STR, description: 'Decision when cue appears.' },
          why: { ...STR, description: '1 grounded sentence from this match.' },
          check_domain: { type: 'string', enum: FOCUS_DOMAINS },
        },
      },
    },
  },
};
