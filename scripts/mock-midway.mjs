/** Offline preview only. The event router, projection and answer checks are real. */
import { createAdvisorChat } from '../lib/agent/advisorHttp.js';
import { createMidwayRouter } from '../lib/agent/midway/router.js';
import { createMidwayService } from '../lib/agent/midway/service.js';
import { validateReviewPostRequest } from '../lib/matchReview/reviewRequestGuard.js';
import { deepseekLanguageLock } from '../lib/aiLanguage.js';

// Public example on the page, trimmed to event evidence. No profiles or chat.
export const exampleRun = {
  match_id: 9139904700, start_time: 1797148796, duration: 2262,
  lobby_type: 12, game_mode: 19, human_players: 4, radiant_win: false, od_data: { has_parsed: true },
  players: [2, 105, 98, 35].map((hero_id, player_slot) => ({
    hero_id, player_slot, item_neutral: 12422,
    ...(hero_id === 35 ? {
      deaths: 8, gold_spent: 40637, level: 27,
      item_0: 12326, item_1: 156, item_2: 141, item_3: 12354, item_4: 158, item_5: 17,
      damage: { npc_dota_boss_cogliacci: 63873 }, damage_taken: { npc_dota_boss_cogliacci: 17559 },
      deaths_log: [2117, 2219, 2263].map(time => ({ time, key: 'npc_dota_boss_cogliacci' })),
      purchase_log: [{ time: 1353, key: 'mjollnir' }],
    } : {}),
  })),
};

async function complete({ messages, system }) {
  const { facts, mode } = JSON.parse(messages[0].content);
  const guide = Object.keys(facts).find(key => key.endsWith('_boss'));
  const refs = mode === 'review' ? [facts.boss_log_0 ? 'boss_log_0' : facts.team ? 'team' : 'reported', guide] : [guide];
  const advice = {
    zh: '先跟灯移动，等独轮车经过再停下输出。',
    en: 'Follow the light and wait for the unicycle to pass before stopping to attack.',
    ru: 'Иди за светом и атакуй после проезда моноцикла.',
    es: 'Sigue la luz y espera a que pase el monociclo antes de atacar.',
  };
  const lang = Object.keys(advice).find(key => system.startsWith(deepseekLanguageLock(key)));
  return { toolCalls: [{ name: 'submit_midway_plan', args: { advice: advice[lang], refs } }] };
}

export function mockMidwayRouter(getMatchDetail) {
  const resolveClientIp = req => req.ip || 'local';
  const guard = validateReviewPostRequest;
  return createMidwayRouter({
    service: createMidwayService({ getMatchDetail, live: false }),
    chat: createAdvisorChat({ complete, guard, resolveClientIp }), guard, resolveClientIp,
  });
}
