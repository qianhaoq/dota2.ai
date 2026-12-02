/**
 * The deep review: an agent investigates one player's game with the replay
 * and knowledge tools and submits a structured review
 * (`dota2.ai/deep-review@1`).
 *
 * The prompt teaches first-principles Dota 2 data facts and coaching judgment;
 * the review is verified by code (verifyReview) so every stated fact must come
 * from tool outputs returned in that run. One repair round is allowed; anything
 * still unbacked is dropped.
 */
export { DEEP_REVIEW_SCHEMA, DEEP_REVIEW_PROMPT_VERSION, MAX_FINDINGS, MIN_CHAPTERS, CHAPTER_TOPICS, PLAN_REASONS, FOCUS_DOMAINS, FOCUS_TEXTS, BLUEPRINT_TEXTS, MAX_BLUEPRINT_ROLES, SUBMIT_REVIEW } from './review/schema.js';
export { deepReviewSystem } from './review/prompt.js';
export { collectFacts, collectKnowledgeFacts, statedFacts, sightClaims, pastSightClaims, urlClaims, stripHandles, withoutHandles, wordingProblems, englishWords, sentenceFacts, NUMBERS_PER_SENTENCE, suggestChildRefs, verifyReview, highlightsOf, chaptersOf, planOf, planGapOf, focusOf, blueprintOf, isMechanicalQuota, verifyText } from './review/verify.js';
export { reviewToolkit, nameHeroes, heroNames, withoutZeroFix } from './review/toolkit.js';
export { headingOf, rejoinSplitFindings, ACTIVE_FOCUS_PROMPT_NOTE, REVIEW_CHECKPOINT_VERSION, summarizeToolCall, compactToolCallLog, runDeepReview } from './review/run.js';
export { TRANSLATE_SYSTEM, extractTranslatable, applyTranslation, parseTranslationJson, translateReview } from './review/translate.js';
export { placeNames } from './places.js';
