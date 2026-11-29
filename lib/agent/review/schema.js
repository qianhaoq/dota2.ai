/**
 * The deep review as the model hands it in (`submit_review`), and the limits the check and the prompt share.
 */

export const DEEP_REVIEW_SCHEMA = 'dota2.ai/deep-review@1';
export const DEEP_REVIEW_PROMPT_VERSION = 97;
export const MAX_REFS = 3;
export const MAX_FINDINGS = 3;
export const MAX_HIGHLIGHTS = 4;
export const MAX_HIGHLIGHT_EVIDENCE = 3;
export const MIN_CHAPTERS = 2;
export const MAX_CHAPTERS = 7;
export const MAX_CHAPTER_EVIDENCE = 4;
export const MAX_PLAN_EVIDENCE = 4;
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

export const SUBMIT_REVIEW = {
  name: 'submit_review',
  description: 'Submit the verified review once after investigating.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['verdict', 'highlights', 'findings', 'chapters', 'game_plan', 'blind_spots'],
    properties: {
      verdict: { ...STR, description: '1 direct summary sentence (1–2 numbers max).' },
      highlights: {
        type: 'array', minItems: 0, maxItems: MAX_HIGHLIGHTS,
        description: '0–4 replay-backed positives.',
        items: {
          type: 'object', additionalProperties: false, required: ['title', 'detail'],
          properties: {
            title: STR,
            detail: { ...STR, description: '1–2 sentences grounded in tool facts.' },
            evidence: { type: 'array', maxItems: MAX_HIGHLIGHT_EVIDENCE, items: EVIDENCE_ITEM },
          },
        },
      },
      findings: {
        type: 'array', minItems: 0, maxItems: MAX_FINDINGS,
        description: '0–3 highest-leverage player-controlled improvements.',
        items: {
          type: 'object', additionalProperties: false, required: ['title', 'claim', 'evidence', 'fix'],
          properties: {
            title: { ...STR, description: 'Short heading (<=12 EN words / <=20 ZH chars, no times/numbers).' },
            claim: { ...STR, description: '1–2 sentences (1–2 numbers max).' },
            evidence: { type: 'array', minItems: 1, maxItems: 8, items: EVIDENCE_ITEM },
            fix: { ...STR, description: '1–2 sentences of natural coaching advice (no quotas).' },
          },
        },
      },
      chapters: {
        type: 'array', minItems: 2, maxItems: MAX_CHAPTERS,
        description: '2–7 chronological walkthrough chapters.',
        items: {
          type: 'object', additionalProperties: false, required: ['topic', 'title', 'analysis', 'evidence'],
          properties: {
            topic: { type: 'string', enum: CHAPTER_TOPICS },
            title: STR,
            analysis: { ...STR, description: '2–4 sentences of grounded analysis.' },
            evidence: { type: 'array', minItems: 1, maxItems: MAX_CHAPTER_EVIDENCE, items: EVIDENCE_ITEM },
          },
        },
      },
      game_plan: {
        type: 'object', additionalProperties: false, required: ['main_reason', 'why'],
        description: 'Concise whole-game attribution.',
        properties: {
          main_reason: { type: 'string', enum: PLAN_REASONS },
          why: { ...STR, description: '1–2 sentences arguing main_reason.' },
          against_your_plan: { ...STR, description: 'ONLY when opening names a stated plan.' },
          evidence: { type: 'array', maxItems: MAX_PLAN_EVIDENCE, items: EVIDENCE_ITEM },
        },
      },
      blind_spots: { type: 'array', items: STR, description: 'Real replay data gaps.' },
      next_game_focus: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'cue', 'action', 'why', 'check_domain'],
        description: 'Optional single non-mechanical practice card for the next game (omit on clean stomps or when no clear personal habit stands out). Never a numeric quota.',
        properties: {
          title: { ...STR, description: 'Short practice theme (<=12 EN words / <=20 ZH chars, no numeric quotas).' },
          cue: { ...STR, description: 'Concrete on-screen cue during a match (clock, item completion, won fight, minimap state — never vision/fog).' },
          action: { ...STR, description: 'Concrete decision or habit to execute when the cue appears.' },
          why: { ...STR, description: '1 sentence tying this habit to this match (facts grounded in tools).' },
          check_domain: { type: 'string', enum: FOCUS_DOMAINS },
        },
      },
    },
  },
};
