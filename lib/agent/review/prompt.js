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
  const voice = lang === 'zh'
    ? '像在带玩家看录像。verdict 只说一句「看到什么，接着怎么做」，约三十字。正文再说谁接得上、结果如何。数字放证据。阵亡前冷却已好和当时能出手是两回事。'
    : 'Coach aloud. Cue, then action. Check follow-up and outcome. Cooldown alone cannot establish castability.';
  const instructions = replayCopy.review.join('\n')
    .replace('{OPENING}', voice)
    .replace('{MAX_FINDINGS}', String(MAX_FINDINGS))
    .replace('{MAX_HIGHLIGHTS}', String(MAX_HIGHLIGHTS))
    .replace('{MAX_STORY_BEATS}', String(MAX_STORY_BEATS));
  return `${deepseekLanguageLock(lang)}\n\n${instructions}`;
}
