/** Offline preview only. The event router, projection, multi-tool loop and answer verifier are real. */
import { createAdvisorChat } from '../lib/agent/advisorHttp.js';
import { createSlots } from '../lib/agent/slots.js';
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
    if (brief.mode === 'guide') {
      return {
        text: '',
        toolCalls: [
          { id: 'g1', name: 'pve_hero_guide', args: { hero: brief.hero_key } },
          { id: 'g2', name: 'pve_inrun_decisions', args: { topic: 'all', ...(brief.dropped_souvenirs_to_compare?.length ? { souvenirs: brief.dropped_souvenirs_to_compare } : {}) } },
          { id: 'g3', name: 'pve_breakthrough_plan', args: { hero: brief.hero_key, points: brief.exchange_budget?.points ?? 40 } },
        ],
      };
    }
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
  const inrunOut = parsedTools.find(t => String(t.ref || '').startsWith('midway:inrun:'));

  if (brief.mode === 'guide' && guide) {
    const meta = guide.n5_meta;
    const topSv = meta?.opening_souvenirs?.[0];
    const topItem = meta?.final_items?.[0];
    const highContainer = meta?.high_socket_items?.[0];
    const augAmp = meta?.item_augments?.find(a => a.key === 'support_all');
    const augStat = meta?.item_augments?.find(a => a.key === 'item_stat_bonus');
    const augCharge = meta?.item_augments?.find(a => a.key === 'item_extra_charge');
    const fatalWarn = inrunOut?.anti_synergy_warnings?.[0];
    if (brief.lang === 'zh') {
      return {
        text: [
          `## 核心定调与开局决策\n- **${guide.hero}** 在纯 N5 实测排名 #${meta.rank}（${meta.win_rate_pct}% 胜率，${meta.runs} 局）。\n- 开局优先 **${topSv.name}**（${topSv.win_pct}% 胜率，${topSv.runs} 局）。${fatalWarn ? `\n- 注意：**${fatalWarn.title}** — ${fatalWarn.remedy}` : ''}`,
          `## 终局出装与逐件词条强化思路\n- **${topItem.name}**（${topItem.sockets} 孔，${topItem.pick_pct}% 选取）：优先配 **${augStat?.name ?? '装备属性'}**（${augStat?.tiers_display ?? '25% / 50% / 75% / 100%'}）。\n${highContainer ? `- **${highContainer.name}**（${highContainer.sockets} 孔高孔容器）：集中放核心技能强化，并配稀有/传说 **${augAmp?.name ?? '强化增幅'}**（普通档为 0%）。\n` : ''}- **${augCharge?.name ?? '装备额外充能'}**（${augCharge?.tiers_display ?? '+0 / +0 / +0 / +1'}）仅传说生效，留给个人主动保命装 **${guide.personal_defense.name}**。`,
          `## 前期过渡、加点与核心强化抓位\n- 实测主加顺序：${meta.skills.max_order.map(a => a.name).join(' → ')}。\n- 核心强化优先 **${meta.top_augments[0]?.label ?? ''}**（${meta.top_augments[0]?.pick_pct ?? ''}% 选取）。`,
          `## 局外点数与木偶王/安可通关剧本\n- 个人保命装首选 **${guide.personal_defense.name}**：${guide.personal_defense.tip}\n- 木偶王走位要点：${guide.escape_tool}`,
        ].join('\n\n'),
        toolCalls: [],
      };
    }
    return {
      text: [
        `## Core Gameplan & Opening Souvenirs\n- **${guide.hero}** sits at N5 #${meta.rank} (${meta.win_rate_pct}% win rate, ${meta.runs} runs).\n- Prioritize opening **${topSv.name}** (${topSv.win_pct}% win rate, ${topSv.runs} runs).`,
        `## Endgame Build & Per-Item Socket / Augment Plan\n- **${topItem.name}** (${topItem.sockets} sockets, ${topItem.pick_pct}% pick): pair with **${augStat?.name ?? 'Item stats'}**.\n${highContainer ? `- **${highContainer.name}** (${highContainer.sockets} sockets): stack core augments with Rare/Legendary **${augAmp?.name ?? 'Augment amplification'}** (Common is 0%).\n` : ''}- **${augCharge?.name ?? 'Extra item charge'}** (+1 Legendary only) belongs on active save **${guide.personal_defense.name}**.`,
        `## Early Buys, Skill Order & Core Augments\n- Real max order: ${meta.skills.max_order.map(a => a.name).join(' -> ')}.`,
        `## Strange Exchange & Cogliacci Finale / Encore Plan\n- Personal save: **${guide.personal_defense.name}** — ${guide.personal_defense.tip}\n- Escape: ${guide.escape_tool}`,
      ].join('\n\n'),
      toolCalls: [],
    };
  }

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
    chat: createAdvisorChat({
      complete,
      guard,
      resolveClientIp,
      chatLimiter: createSlots({ limit: 120, windowMs: 60_000 }),
    }),
    guard,
    resolveClientIp,
  });
}
