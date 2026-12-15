/** Offline preview only. The event router, projection and answer checks are real. */
import { createAdvisorChat } from '../lib/agent/advisorHttp.js';
import { createMidwayRouter } from '../lib/agent/midway/router.js';
import { createMidwayService } from '../lib/agent/midway/service.js';
import { validateReviewPostRequest } from '../lib/matchReview/reviewRequestGuard.js';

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

// Independently verified 4-slot win. The service must still check the ID,
// clock, outcome and every slot before the inventory can be cited.
export const equipmentRun = {
  match_id: 9142103400, start_time: 1797205935, duration: 2715,
  lobby_type: 12, game_mode: 19, human_players: 4, radiant_win: true, od_data: { has_parsed: true },
  players: [35, 72, 128, 104].map((hero_id, player_slot) => ({ hero_id, player_slot, item_neutral: 12422 })),
};

async function complete({ messages }) {
  const { facts, mode } = JSON.parse(messages[0].content);
  if (mode === 'review' && facts.kit_0_morphling?.kind === 'match') {
    return { toolCalls: [{ name: 'submit_midway_plan', args: {
      actions: ['boss_morphling_strike', 'counter_force_staff'],
      refs: ['kit_0_morphling', 'boss_morphling_strike'],
    } }] };
  }
  const guide = Object.keys(facts).find(key => key.endsWith('_boss'));
  const refs = mode === 'review' ? [facts.boss_log_0 ? 'boss_log_0' : facts.team ? 'team' : 'reported', guide] : [guide];
  return { toolCalls: [{ name: 'submit_midway_plan', args: { actions: ['focus_regroup', guide], refs } }] };
}

export function mockMidwayRouter(getMatchDetail) {
  const resolveClientIp = req => req.ip || 'local';
  const guard = validateReviewPostRequest;
  return createMidwayRouter({
    service: createMidwayService({ getMatchDetail, live: false }),
    chat: createAdvisorChat({ complete, guard, resolveClientIp }), guard, resolveClientIp,
  });
}
