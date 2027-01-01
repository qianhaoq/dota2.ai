/**
 * The system prompt of the deep review:
 * sharp, low-density, high-leverage Dota 2 coaching — tools provide factual replay data, STRATZ public
 * baselines, and patch-accurate hero/item mechanics, code verifies every stated fact, and the model
 * exercises genuine Dota 2 judgment with executable in-game cues.
 */
import { replayCopy } from '../toolDescriptions.js';
import { deepseekLanguageLock } from '../../aiLanguage.js';
import { MAX_FINDINGS, MAX_HIGHLIGHTS, MAX_STORY_BEATS } from './schema.js';

export function deepReviewSystem(lang) {
  const instructions = replayCopy.review.join('\n')
    .replace('{MAX_FINDINGS}', String(MAX_FINDINGS))
    .replace('{MAX_HIGHLIGHTS}', String(MAX_HIGHLIGHTS))
    .replace('{MAX_STORY_BEATS}', String(MAX_STORY_BEATS));
  return `${deepseekLanguageLock(lang)}\n\n${instructions}`;
}
