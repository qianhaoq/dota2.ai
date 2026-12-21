/** Offline preview only. The event router, projection, multi-tool loop and answer verifier are real. */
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
  const userMsg = messages.find(m => m.role === 'user');
  const brief = JSON.parse(userMsg.content);
  const toolMessages = messages.filter(m => m.role === 'tool');

  if (toolMessages.length === 0) {
    if (brief.mode === 'review' && brief.run_attached?.has_verified_n5_replay && brief.run_attached?.reported_boss === 'morphling') {
      return {
        text: '',
        toolCalls: [
          { id: 'c1', name: 'pve_run_inspection', args: { boss: 'morphling' } },
          { id: 'c2', name: 'pve_encounter_math', args: { boss: 'morphling', attack: 'strike' } },
        ],
      };
    }
    if (brief.mode === 'review') {
      return {
        text: '',
        toolCalls: [
          { id: 'c1', name: 'pve_run_inspection', args: {} },
          { id: 'c2', name: 'pve_hero_guide', args: {} },
        ],
      };
    }
    return {
      text: '',
      toolCalls: [
        { id: 'c1', name: 'pve_encounter_math', args: { move: 'spotlight' } },
      ],
    };
  }

  const parsedTools = toolMessages.map(m => {
    try { return JSON.parse(m.content); } catch { return {}; }
  });
  const guide = parsedTools.find(t => String(t.ref || '').startsWith('midway:hero:'));
  const encounter = parsedTools.find(t => /^midway:(?:boss|stage|move|room):/.test(String(t.ref || '')));

  if (brief.mode === 'review' && encounter?.attacks?.[0]) {
    const atk = encounter.attacks[0];
    return {
      text: [
        `${atk.cue}\n${atk.play}\n${atk.counter_name} · ${atk.save_timing}`,
        `${atk.counter_name} · ${atk.counter_use}\n${atk.counter_press}\n${atk.counter_risk}`,
      ].join('\n\n'),
      toolCalls: [],
    };
  }
  if (brief.mode === 'review' && guide) {
    return {
      text: `${guide.hero}\n${guide.escape_tool}`,
      toolCalls: [],
    };
  }
  const drillText = encounter?.regroup_tip || (Array.isArray(encounter?.steps) ? encounter.steps.join(' ') : (encounter?.stage_tactics || ''));
  const heroTip = encounter?.hero_action || guide?.escape_tool || '';
  return {
    text: [drillText, heroTip].filter(Boolean).join('\n\n'),
    toolCalls: [],
  };
}

export function mockMidwayRouter(getMatchDetail) {
  const resolveClientIp = req => req.ip || 'local';
  const guard = validateReviewPostRequest;
  const service = createMidwayService({ getMatchDetail, live: false });
  return createMidwayRouter({
    service,
    chat: createAdvisorChat({ complete, guard, resolveClientIp }),
    guard,
    resolveClientIp,
  });
}
