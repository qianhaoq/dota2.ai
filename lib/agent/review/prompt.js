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
    ? '像按下暂停跟玩家说话。开头用一句短话指出最值得改的选择，三十字左右。先看出手前的局面，再解释当时换个做法能争取什么。把时间、次数和战绩留在证据里。'
    : 'Coach at the pause. Lead with one short decision. Name the cue and what a different choice could change. Leave figures in evidence.';
  const instructions = replayCopy.review.join('\n')
    .replace('{OPENING}', voice)
    .replace('{MAX_FINDINGS}', String(MAX_FINDINGS))
    .replace('{MAX_HIGHLIGHTS}', String(MAX_HIGHLIGHTS))
    .replace('{MAX_STORY_BEATS}', String(MAX_STORY_BEATS));
  return `${deepseekLanguageLock(lang)}\n\n${instructions}`;
}
