/** Offline preview only. The event router, projection, multi-tool loop and answer verifier are real. */
import { midwayStudy } from './midway-study.mjs';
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

export async function complete({ messages }, study = false) {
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
  if (study && brief.mode === 'review') {
    const question = messages.filter(m => m.role === 'user').at(-1)?.content ?? '';
    const answer = midwayStudy(brief, question, parsedTools);
    if (answer) return { text: answer, toolCalls: [] };
  }
  const guide = parsedTools.find(t => String(t.ref || '').startsWith('midway:hero:'));
  const encounter = parsedTools.find(t => /^midway:(?:boss|stage|move|room):/.test(String(t.ref || '')));
  const inrunOut = parsedTools.find(t => String(t.ref || '').startsWith('midway:inrun:'));

  if (brief.mode === 'guide' && guide) {
    const meta = guide.n5_meta;
    const topSv = meta?.opening_souvenirs?.[0];
    const altSv = meta?.opening_souvenirs?.[1];
    const items = (meta?.final_items ?? []).slice(0, 5);
    const highContainer = meta?.high_socket_items?.[0];
    const augAmp = meta?.item_augments?.find(a => a.key === 'support_all');
    const augStat = meta?.item_augments?.find(a => a.key === 'item_stat_bonus');
    const augCharge = meta?.item_augments?.find(a => a.key === 'item_extra_charge');
    const fatalWarn = inrunOut?.anti_synergy_warnings?.[0];
    const buildItems = [];
    const seen = new Set();
    const pushItem = (item_key, role, augments, tip) => {
      if (!item_key || seen.has(item_key)) return;
      seen.add(item_key);
      buildItems.push({ item_key, role, augments, tip });
    };
    if (highContainer) {
      pushItem(
        highContainer.key,
        brief.lang === 'zh' ? '主容器' : 'Container',
        [
          { label: brief.lang === 'zh' ? `传说${augAmp?.name ?? '强化增幅'} +35%` : `Legendary ${augAmp?.name ?? 'Augment amp'} +35%`, tier: 'legendary' },
          { label: brief.lang === 'zh' ? '普通档 0% 勿插' : 'Common 0% trap', tier: 'warn' },
        ],
        brief.lang === 'zh' ? '满孔叠核心强化，配稀有/传说强化增幅' : 'Stack core augments + Rare/Legendary amp',
      );
    }
    for (const it of items) {
      if (buildItems.length >= 5) break;
      pushItem(
        it.key,
        brief.lang === 'zh' ? '属性锚' : 'Stat anchor',
        [{ label: brief.lang === 'zh' ? `${augStat?.name ?? '装备属性'} +100%` : `${augStat?.name ?? 'Item stats'} +100%`, tier: 'rare' }],
        brief.lang === 'zh' ? '堆核心属性与输出基数' : 'Scale core stats and DPS',
      );
    }
    if (guide.personal_defense?.tool && buildItems.length < 6) {
      pushItem(
        guide.personal_defense.tool,
        brief.lang === 'zh' ? '保命装' : 'Save',
        [{ label: brief.lang === 'zh' ? `传说${augCharge?.name ?? '装备额外充能'} +1` : `Legendary ${augCharge?.name ?? 'Extra charge'} +1`, tier: 'legendary' }],
        brief.lang === 'zh' ? '仅传说档 +1 充能，安可保命' : 'Legendary only (+1 charge) for Encore',
      );
    }
    const spec = brief.lang === 'zh'
      ? {
          verdict: `${guide.hero} 纯 N5 排名 #${meta.rank}（${meta.win_rate_pct}% 胜率），开局拿 ${topSv.name} 稳过终场。`,
          openings: [
            { key: topSv.key, badge: 'best', note: `${topSv.win_pct}% 胜率，本英雄首选开局` },
            ...(altSv ? [{ key: altSv.key, badge: 'alt', note: `${altSv.win_pct}% 胜率，优质备选` }] : []),
          ],
          avoid: fatalWarn ? [{ title: fatalWarn.title, reason: fatalWarn.remedy.slice(0, 60) }] : [],
          build: buildItems.slice(0, 6),
          socket_tools: [
            { tool: '升级器 1,500g', action: '优先升核心词条与强化增幅' },
            { tool: '复制器 3,125g', action: '复制高档输出/增幅词条' },
            { tool: '净化器 625g', action: '二幕前洗掉致命负面词条' },
          ],
          skills: {
            early_buys: (meta.early_buys ?? []).slice(0, 3).map(x => x.name),
            shard_scepter: `魔晶 ${meta.shard?.pick_pct ?? ''}% · 神杖 ${meta.scepter?.pick_pct ?? ''}%`,
            top_augments: (meta.top_augments ?? []).slice(0, 3).map(a => ({ name: a.label, value: `${a.pick_pct}%` })),
          },
          exchange: {
            budget_title: `${brief.exchange_budget?.points ?? 40} 点均衡`,
            tracks: ['相关资源 1-4', '强化 1-4', '商店 1-5'],
            survival_alt: '掉命多时优先补相关资源 5-8',
          },
          boss_rules: [
            { cue: '飞轮 · 纯伤', action: '走缺口躲避，不硬吃', danger: 'high' },
            { cue: '木偶王个人保命', action: `${guide.personal_defense.name}：${guide.personal_defense.tip.slice(0, 40)}`, danger: 'high' },
            { cue: '走位要点', action: guide.escape_tool.slice(0, 48), danger: 'med' },
          ],
        }
      : {
          verdict: `${guide.hero} sits at N5 #${meta.rank} (${meta.win_rate_pct}% win rate); open ${topSv.name} for clean clears.`,
          openings: [
            { key: topSv.key, badge: 'best', note: `${topSv.win_pct}% win rate top opener` },
            ...(altSv ? [{ key: altSv.key, badge: 'alt', note: `${altSv.win_pct}% strong backup` }] : []),
          ],
          avoid: fatalWarn ? [{ title: fatalWarn.title, reason: fatalWarn.remedy.slice(0, 60) }] : [],
          build: buildItems.slice(0, 6),
          socket_tools: [
            { tool: 'Upgrader 1,500g', action: 'Upgrade core augments & amp' },
            { tool: 'Duplicator 3,125g', action: 'Duplicate top high-tier perk' },
            { tool: 'Cleanser 625g', action: 'Purge lethal penalties pre-boss' },
          ],
          skills: {
            early_buys: (meta.early_buys ?? []).slice(0, 3).map(x => x.name),
            shard_scepter: `Shard ${meta.shard?.pick_pct ?? ''}% · Scepter ${meta.scepter?.pick_pct ?? ''}%`,
            top_augments: (meta.top_augments ?? []).slice(0, 3).map(a => ({ name: a.label, value: `${a.pick_pct}%` })),
          },
          exchange: {
            budget_title: `${brief.exchange_budget?.points ?? 40} pts balanced`,
            tracks: ['Resources 1-4', 'Augments 1-4', 'Shop 1-5'],
            survival_alt: 'Add Resources 5-8 for extra lives',
          },
          boss_rules: [
            { cue: 'Wheels (pure)', action: 'Walk through gaps; never tank', danger: 'high' },
            { cue: 'Personal save', action: `${guide.personal_defense.name}: ${guide.personal_defense.tip.slice(0, 50)}`, danger: 'high' },
            { cue: 'Escape discipline', action: guide.escape_tool.slice(0, 56), danger: 'med' },
          ],
        };
    return {
      text: '',
      toolCalls: [{ id: 'submit_1', name: 'submit_pve_guide', args: spec }],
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

export function mockMidwayRouter(getMatchDetail, { study = false } = {}) {
  const resolveClientIp = req => req.ip || 'local';
  const guard = validateReviewPostRequest;
  const service = createMidwayService({ getMatchDetail, live: false });
  return createMidwayRouter({
    service,
    chat: createAdvisorChat({
      complete: args => complete(args, study),
      guard,
      resolveClientIp,
      chatLimiter: createSlots({ limit: 120, windowMs: 60_000 }),
    }),
    guard,
    resolveClientIp,
  });
}
