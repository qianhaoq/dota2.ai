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
    ? '像带玩家看录像。把最能改变这局的一次选择说成一句口语，三十字左右，让他知道看到什么就该怎么做。先看出手前谁能接，再讲实际后果。数字留在证据里。'
    : 'Coach aloud. Lead with a short cue and the key choice. Check who could follow and what happened. Figures in evidence.';
  const instructions = replayCopy.review.join('\n')
    .replace('{OPENING}', voice)
    .replace('{MAX_FINDINGS}', String(MAX_FINDINGS))
    .replace('{MAX_HIGHLIGHTS}', String(MAX_HIGHLIGHTS))
    .replace('{MAX_STORY_BEATS}', String(MAX_STORY_BEATS));
  return `${deepseekLanguageLock(lang)}\n\n${instructions}`;
}
