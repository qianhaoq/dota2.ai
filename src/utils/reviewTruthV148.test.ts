import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createTraceBuilder, linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import { wardReport } from '../../lib/agent/wardReport.js';
import { fightReport } from '../../lib/agent/fightReport.js';
import { fightOverview } from '../../lib/agent/fightOverview.js';
import { buildMatchBrief } from '../../lib/agent/matchBrief.js';
import { reviewToolkit, nameHeroes } from '../../lib/agent/review/toolkit.js';
import { allBracketsItemsFor } from '../../lib/data/reference/bracketItems.js';
import { buildCheck } from '../../lib/agent/situation/buildCheck.js';
import { proItemChoices } from '../../lib/agent/knowledgeTools.js';
import { checkupForHero } from '../../lib/agent/benchmarks.js';
import {
  actionsOf,
  blueprintOf,
  itemOrderContradictions,
  malformedFragments,
  mechanicsContradictions,
  planOf,
  tempoCheckOf,
  verifyReview,
} from '../../lib/agent/review/verify.js';
import { runDeepReview } from '../../lib/agent/review/run.js';
import { applyTranslation, extractTranslatable } from '../../lib/agent/review/translate.js';
import { checkedPart } from '../../lib/agent/chat.js';
import { shapeReview } from '../../lib/agent/replayTool.js';
import { reviewTexts } from '../../lib/agent/evalReview.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAgentService, createFileTraceStore } from '../../lib/agent/service.js';
import { DEEP_REVIEW_PROMPT_VERSION, DEEP_REVIEW_SCHEMA } from '../../lib/agent/review/schema.js';
import { patchData } from '../../lib/agent/patchData.js';

const trace9100 = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);
const match9100 = JSON.parse(
  readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'),
);

function makeWardTrace({ wards, uses, kills }: { wards: any[]; uses: any[]; kills?: any[] }) {
  const heroes = [
    ['primal_beast', 2],
    ['sniper', 2],
    ['monkey_king', 3],
    ['witch_doctor', 3],
  ].map(([key, team], i) => ({ key, npc: `npc_dota_hero_${key}`, team, player_index: i }));
  const names = [...heroes.map((h) => h.npc), 'item_ward_observer', 'item_ward_sentry'];
  const n = (s: string) => names.indexOf(s);
  return {
    t0: 0,
    n: 2000,
    heroes,
    names,
    item_uses: uses.map(([t, hero, item]) => [t, n(`npc_dota_hero_${hero}`), n(item), 0]),
    wards,
    ...(kills !== undefined
      ? { creep_kills: kills.map(([t, hero, kind]) => [t, n(`npc_dota_hero_${hero}`), kind, null, null]) }
      : {}),
  };
}

const heroState = (t: number, hero: string, team: number, slot: number, extra: Record<string, any> = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: slot,
  x: 0,
  y: 0,
  hp: 1500,
  max_hp: 1800,
  mana: 500,
  level: 12,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

describe('PR 1 (v148) Step 1 — Tool truth fixes', () => {
  it('wardReport distinguishes 360s natural observer expiry (hp===0) from real dewards, and keeps unknown null when creep_kills is absent', () => {
    // Reproduces 9121044324 Primal Beast: 2 observers living 359s & 370s with hp===0 (flag 1) and no enemy ward kills -> expired, NOT dewarded.
    const tExpired = makeWardTrace({
      uses: [
        [600, 'primal_beast', 'item_ward_observer'],
        [1200, 'primal_beast', 'item_ward_observer'],
      ],
      wards: [
        [600, 959, 2, 'o', 0, 0, 1],
        [1200, 1570, 2, 'o', 500, 500, 1],
      ],
      kills: [],
    });
    const rExp: any = wardReport(tExpired, { hero: 'primal_beast' });
    expect(rExp.dewarded_count).toBe(0);
    expect(rExp.expired_count).toBe(2);
    expect(rExp.placements.every((p: any) => p.dewarded === false)).toBe(true);

    // Real early deward (70s) + last-second enemy deward (359s WITH matching enemy 'o' kill within 2.5s) -> both dewarded.
    const tDewarded = makeWardTrace({
      uses: [
        [300, 'primal_beast', 'item_ward_observer'],
        [600, 'primal_beast', 'item_ward_observer'],
      ],
      wards: [
        [300, 370, 2, 'o', 0, 0, 1],
        [600, 959, 2, 'o', 500, 500, 1],
      ],
      kills: [[958.5, 'witch_doctor', 'o']],
    });
    const rDew: any = wardReport(tDewarded, { hero: 'primal_beast' });
    expect(rDew.dewarded_count).toBe(2);
    expect(rDew.expired_count).toBe(0);

    // Unknown != false: full-lifespan ward with hp===0 and missing creep_kills stays null + explicit gap.
    const tBlank = makeWardTrace({
      uses: [[600, 'primal_beast', 'item_ward_observer']],
      wards: [[600, 959, 2, 'o', 0, 0, 1]],
    });
    const rBlank: any = wardReport(tBlank, { hero: 'primal_beast' });
    expect(rBlank.dewarded_count).toBeNull();
    expect(rBlank.expired_count).toBeNull();
    expect(rBlank.placements[0].dewarded).toBeNull();
    expect(rBlank.gaps.some((g: any) => g.topic === 'ward_dewarded')).toBe(true);
  });

  it('fightReport excludes item_chipped_vest and necrolyte_heartstopper_aura from opener/initiator and sets factual contact_role', () => {
    const b = createTraceBuilder();
    for (let t = 1000; t <= 1030; t += 1) {
      b.addState(heroState(t, 'primal_beast', 2, 0, { x: 0, y: 0 }));
      b.addState(heroState(t, 'sniper', 2, 1, { x: 1400, y: 0 }));
      b.addState(heroState(t, 'monkey_king', 3, 5, { x: 150, y: 0, life_state: t >= 1015 ? 2 : 0 }));
      b.addState(heroState(t, 'necrolyte', 3, 6, { x: 200, y: 0, life_state: t >= 1018 ? 2 : 0 }));
      b.addState(heroState(t, 'witch_doctor', 3, 7, { x: 250, y: 0, life_state: t >= 1020 ? 2 : 0 }));
    }
    // Passive aura / chipped vest damage BEFORE real engagement must be ignored for opener/initiator.
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1008, attacker: 'npc_dota_hero_necrolyte', attacker_hero: true, target: 'npc_dota_hero_primal_beast', target_hero: true, inflictor: 'necrolyte_heartstopper_aura', value: 40 }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1009, attacker: 'npc_dota_hero_primal_beast', attacker_hero: true, target: 'npc_dota_hero_monkey_king', target_hero: true, inflictor: 'item_chipped_vest', value: 30 }, 2);
    // Monkey King genuinely opens the fight on Primal Beast at 1010.
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1010, attacker: 'npc_dota_hero_monkey_king', attacker_hero: true, target: 'npc_dota_hero_primal_beast', target_hero: true, inflictor: 'monkey_king_boundless_strike', value: 450 }, 3);
    // Primal Beast counter-engages at 1012 and Radiant wins the fight 3-0.
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1012, attacker: 'npc_dota_hero_primal_beast', attacker_hero: true, target: 'npc_dota_hero_monkey_king', target_hero: true, inflictor: 'primal_beast_onslaught', value: 500 }, 4);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1014, attacker: 'npc_dota_hero_sniper', attacker_hero: true, target: 'npc_dota_hero_necrolyte', target_hero: true, value: 500 }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1015, attacker: 'npc_dota_hero_primal_beast', attacker_hero: true, target: 'npc_dota_hero_monkey_king', target_hero: true }, 6);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1018, attacker: 'npc_dota_hero_sniper', attacker_hero: true, target: 'npc_dota_hero_necrolyte', target_hero: true }, 7);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1020, attacker: 'npc_dota_hero_primal_beast', attacker_hero: true, target: 'npc_dota_hero_witch_doctor', target_hero: true }, 8);

    const tr = b.finish({ match_id: 9121044324 });
    const full: any = fightReport(tr, { hero: 'primal_beast' });
    expect(full.fights).toHaveLength(1);
    const f = full.fights[0];
    expect(f.opener).toMatchObject({ side: 'enemy', hero: 'monkey_king', by: 'monkey_king_boundless_strike' });
    expect(f.my_team.initiation_gap).toMatchObject({
      initiator: 'primal_beast',
      opened_fight: false,
      contact_role: 'caught_or_countered',
      first_action_by: 'primal_beast_onslaught',
    });
    const ov: any = fightOverview(full);
    expect(ov.fights[0].my_team.initiation_gap.contact_role).toBe('caught_or_countered');
  });

  it('preserves stash/backpack assembly & component_for in item_analysis and keeps match_brief compact with economy rank', () => {
    const tMod = JSON.parse(JSON.stringify(trace9100));
    const bmIdx = tMod.heroes.findIndex((h: any) => h.key === 'beastmaster');
    const bmNpcIdx = tMod.names.indexOf(tMod.heroes[bmIdx].npc);
    const ensureName = (s: string) => {
      const i = tMod.names.indexOf(s);
      if (i >= 0) return i;
      tMod.names.push(s);
      return tMod.names.length - 1;
    };
    const mhIdx = ensureName('item_mithril_hammer');
    const bkbIdx = ensureName('item_black_king_bar');
    // Inject a classic 6-slot stash assembly: mithril_hammer bought at 1500, sat in stash [1500, 1758], held briefly, then upgraded into BKB at 1760.
    tMod.purchases = Array.isArray(tMod.purchases) ? [...tMod.purchases] : [];
    tMod.purchases.push([1500, bmNpcIdx, mhIdx], [1760, bmNpcIdx, bkbIdx]);
    tMod.items[bmIdx].item_mithril_hammer = { held: [[1758, 1760]], cd: [] };
    tMod.items[bmIdx].item_black_king_bar = { held: [[1760, tMod.t0 + tMod.n - 1]], cd: [] };
    tMod.stash_items = Array.isArray(tMod.stash_items) ? tMod.stash_items : tMod.heroes.map(() => ({}));
    tMod.stash_items[bmIdx] = { ...(tMod.stash_items[bmIdx] ?? {}), item_mithril_hammer: [[1500, 1758]] };

    const kit: any = reviewToolkit({ trace: tMod, hero: 'beastmaster', lang: 'zh', match: match9100 });
    const itemRes: any = kit.runTool('item_analysis', { hero: 'beastmaster', mode: 'full' });
    const mh = itemRes.item_timeline.items.find((i: any) => i.item === 'mithril_hammer');
    expect(mh).toBeTruthy();
    expect(mh.seen_in_stash_before_held).toBe(true);
    expect(mh.component_for).toBe('black_king_bar');

    // matchBrief stays < 5000 bytes, surfaces my_economy_rank, and skips stash component delays.
    const brief: any = buildMatchBrief(tMod, 'beastmaster', { lang: 'zh', match: match9100 });
    expect(JSON.stringify(brief).length).toBeLessThan(5000);
    expect(brief.my_economy_rank).toMatchObject({
      gpm: expect.any(Number),
      team_gpm_rank: expect.any(Number),
      match_gpm_rank: expect.any(Number),
    });
    const mhBrief = (brief.first_big_items ?? []).find((x: any) => x.item === 'mithril_hammer');
    expect(mhBrief?.delivery_delay_seconds).toBeUndefined();

    // Unknown != false: blanking match players omits my_economy_rank without guessing 0.
    const briefNoMatch: any = buildMatchBrief(tMod, 'beastmaster', { lang: 'zh', match: null });
    expect(briefNoMatch.my_economy_rank).toBeUndefined();
  });
});

describe('PR 1 (v148) Step 2 — 7.42a STRATZ all-bracket fallback, own-hero kit upgrades & benchmark timings', () => {
  const pd742a = patchData('7.42a');

  it('allBracketsItemsFor pools hg/ca/la/di STRATZ items and surfaces in build_check, pro_item_choices & checkupForHero for anonymous matches', () => {
    // Primal Beast hero_id = 137 on 7.42a Pos 3
    const pooled: any = allBracketsItemsFor(137, { pos: 3, kind: 'core' }, pd742a);
    expect(pooled.result).toBeTruthy();
    expect(pooled.result.bracket).toBe('all');
    expect(pooled.result.scope).toBe('all_brackets_combined');
    expect(pooled.result.public_games).toBeGreaterThan(1000);
    expect(pooled.result.items.length).toBeGreaterThanOrEqual(4);
    expect(pooled.result.items.some((x: any) => x.item === 'blink' || x.item === 'black_king_bar')).toBe(true);

    // Unknown != false: missing hero id or role returns null + gap.
    const missing = allBracketsItemsFor(null as any, { pos: null, kind: null } as any, pd742a);
    expect(missing.result).toBeNull();
    expect(missing.gaps.length).toBeGreaterThan(0);

    // Anonymous match (no rank_tier): most_built_in_this_bracket stays null + existing rank_bracket_items gap, while public_items_all_brackets provides Top 6 STRATZ context!
    const anonMatch = { ...match9100, players: match9100.players.map((p: any) => ({ ...p, rank_tier: null })) };
    const build: any = buildCheck(trace9100, { hero: 'beastmaster' }, { lang: 'zh', match: anonMatch });
    expect(build.most_built_in_this_bracket).toBeNull();
    expect(build.gaps.some((g: any) => g.topic === 'rank_bracket_items')).toBe(true);
    expect(build.public_items_all_brackets).toMatchObject({
      bracket: 'all',
      scope: 'all_brackets_combined',
      source: 'STRATZ',
    });
    expect(build.public_items_all_brackets.items.length).toBeGreaterThanOrEqual(3);
    expect(build.public_items_all_brackets.items.length).toBeLessThanOrEqual(6);

    const pro: any = proItemChoices(trace9100, { hero: 'beastmaster' }, { lang: 'zh', match: anonMatch });
    expect(pro.public_items_in_this_bracket).toBeNull();
    expect(pro.public_items_all_brackets?.scope).toBe('all_brackets_combined');

    // counter_mechanics recommended_items are structured objects carrying active_mechanics (not bare name strings).
    const firstKiller = (build.answers_to_top_killers ?? []).find((k: any) => Array.isArray(k.counter_mechanics) && k.counter_mechanics.length);
    if (firstKiller) {
      const rec = firstKiller.counter_mechanics[0].recommended_items?.[0];
      if (rec) {
        expect(typeof rec).toBe('object');
        expect(typeof rec.item).toBe('string');
        expect(typeof rec.name).toBe('string');
      }
    }

    // checkupForHero (`benchmark:<hero>`) always carries player_item_timings_vs_stratz even when cohorts has 0 rows!
    const checkup: any = checkupForHero(trace9100, { hero: 'beastmaster' }, { match: anonMatch });
    expect(checkup.player_item_timings_vs_stratz).toMatchObject({
      scope: 'all_brackets',
      bracket: 'all',
      source: 'STRATZ',
    });
    expect(checkup.player_item_timings_vs_stratz.public_games).toBeGreaterThan(100);
    expect(Array.isArray(checkup.player_item_timings_vs_stratz.matched_built)).toBe(true);
    expect(Array.isArray(checkup.player_item_timings_vs_stratz.notable_unbuilt)).toBe(true);
  });

  it('buildCheck surfaces my_hero_kit_upgrades when player Scepter/Shard intersects enemy breakable passives or channels', () => {
    const tPb = JSON.parse(JSON.stringify(trace9100));
    const replaceHero = (oldKey: string, newKey: string) => {
      const h = tPb.heroes.find((x: any) => x.key === oldKey);
      if (!h) return;
      const oldNpc = h.npc;
      const newNpc = `npc_dota_hero_${newKey}`;
      h.key = newKey;
      h.npc = newNpc;
      const idx = tPb.names.indexOf(oldNpc);
      if (idx >= 0) tPb.names[idx] = newNpc;
    };
    const bmTeam = tPb.heroes.find((x: any) => x.key === 'beastmaster')?.team;
    const enemyKeys = tPb.heroes.filter((x: any) => x.team !== bmTeam).map((x: any) => x.key);
    replaceHero('beastmaster', 'primal_beast');
    replaceHero(enemyKeys[0], 'monkey_king');
    replaceHero(enemyKeys[1], 'necrolyte');
    replaceHero(enemyKeys[2], 'witch_doctor');
    tPb.patch = '7.42a';
    const b: any = buildCheck(tPb, { hero: 'primal_beast' }, { lang: 'zh' });
    expect(b.my_hero_kit_upgrades).toBeTruthy();
    expect(b.my_hero_kit_upgrades.scepter).toMatchObject({
      item: 'ultimate_scepter',
      mechanics: expect.arrayContaining(['applies_break']),
    });
    expect(b.my_hero_kit_upgrades.scepter.matches_enemies?.enemy_breakable_passives?.some((m: any) => m.enemy === 'monkey_king' || m.enemy === 'necrolyte')).toBe(true);
    expect(b.my_hero_kit_upgrades.shard).toMatchObject({
      item: 'aghanims_shard',
      mechanics: expect.arrayContaining(['grants_stun']),
    });
    expect(b.my_hero_kit_upgrades.shard.matches_enemies?.enemy_channeling_threats).toContain('witch_doctor');
  });
});

describe('PR 1 (v148) Step 3 — Verifier guards, structured actions/tempo_check, translation & compatibility', () => {
  it('mechanicsContradictions flags BKB-blocked items falsely claimed to pierce BKB while allowing negated statements and BKB-piercing items', () => {
    expect(mechanicsContradictions('天堂之戟可对减益免疫单位施放，用来打断大圣。')).not.toEqual([]);
    expect(mechanicsContradictions('Heaven\'s Halberd pierces Debuff Immunity against Monkey King.')).not.toEqual([]);
    expect(mechanicsContradictions('天堂之戟无法对减益免疫单位施放，需要等大圣 BKB 结束。')).toEqual([]);
    expect(mechanicsContradictions('Halberd cannot be cast on BKB targets.')).toEqual([]);
    expect(mechanicsContradictions('深渊之刃可无视减益免疫控住开启 BKB 的大圣。')).toEqual([]);
  });

  it('itemOrderContradictions flags false earlier-than build order claims against player item_timeline', () => {
    const heldMap = new Map([
      ['black_king_bar', { t: 1899, clock: '31:39' }],
      ['reaver', { t: 2291, clock: '38:11' }],
      ['heart', { t: 2514, clock: '41:54' }],
    ]);
    // Reproduces 9121044324 live hallucination: claiming Reaver / Heart came BEFORE BKB!
    expect(itemOrderContradictions('别再让掠夺者之斧、恐鳌之心插到黑皇杖前面。', heldMap).length).toBeGreaterThanOrEqual(1);
    expect(itemOrderContradictions('Do not build Heart before Black King Bar.', heldMap).length).toBeGreaterThanOrEqual(1);
    // True chronological order passes cleanly.
    expect(itemOrderContradictions('你先做出黑皇杖，之后才补了恐鳌之心。', heldMap)).toEqual([]);
  });

  it('malformedFragments catches broken parenthetical fragments like 到手（3）之前 and BKB (3) before', () => {
    expect(malformedFragments('黑皇杖到手（3）之前团战站位过深。').length).toBeGreaterThanOrEqual(1);
    expect(malformedFragments('BKB (3) before fighting.').length).toBeGreaterThanOrEqual(1);
    expect(malformedFragments('黑皇杖 31:39 到手之前先围绕队友打。')).toEqual([]);
  });

  it('end-to-end v148 review without chapters ships cleanly via tempo_check + structured actions + teamfight_steps across verify, run, translate, chat, shapeReview & service', async () => {
    const kit: any = reviewToolkit({ trace: trace9100, hero: 'beastmaster', lang: 'zh', match: match9100 });
    const audit = kit.runTool('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' });
    const fights = kit.runTool('fight_report', { hero: 'beastmaster' });
    const tempo = kit.runTool('economy_and_tempo', { hero: 'beastmaster' });
    const v148Payload = {
      verdict: '这局 27:27 咆哮交得过早，错过了压制幻影刺客黑皇杖的关键窗口。',
      highlights: [
        { title: '27:27 命中目标', detail: '27:27 原始咆哮直接命中了目标。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 施放原始咆哮。' }] },
      ],
      findings: [
        {
          title: '原始咆哮未留给幻影刺客开黑皇杖的窗口',
          claim: '27:27 提前交掉原始咆哮后，后续团战缺少无视减益免疫的先手控制。',
          actions: [
            {
              when: '小地图看到敌方核心开启黑皇杖进场时',
              do: '把原始咆哮留给开启黑皇杖的幻影刺客，并提前补出闪烁匕首找侧翼角度',
              why: '原始咆哮无视减益免疫，能直接打断敌方核心的黑皇杖输出窗口',
              items: ['blink', 'black_king_bar', 'not_a_real_item'],
            },
          ],
          fix: '',
          evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 施放原始咆哮。' }],
        },
      ],
      draft_blueprint: {
        our_strengths: '兽王拥有无视减益免疫的强点控。',
        our_weaknesses: '缺少持续远程反手。',
        win_condition: '围绕原始咆哮和召唤物在中期压缩地图。',
        my_team_roles: [{ hero: 'beastmaster', job: '留咆哮给敌方开黑皇杖的核心。' }],
        enemy_roles: [{ hero: 'phantom_assassin', job: '开启黑皇杖切入后排。' }],
        teamfight_plan: '先手控住开黑皇杖核心再集火。',
        teamfight_steps: [
          '开团前站侧翼等待敌方核心露头。',
          '敌方核心开黑皇杖后立刻交原始咆哮集火。',
        ],
      },
      game_plan: {
        main_reason: 'your_play',
        why: '中期核心团战控制目标选择偏急。',
        tempo_check: [
          {
            phase: 'early',
            should: '对线期稳住补刀并尽快补出关键装。',
            actual: '前期正常发育过渡。',
            evidence: [{ refs: ['tempo:beastmaster'], fact: '前期节奏平稳过渡。' }],
          },
          {
            phase: 'mid',
            should: '围绕原始咆哮针对敌方核心黑皇杖窗口打团。',
            actual: '27:27 施放原始咆哮后团战节奏受阻。',
            evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 施放原始咆哮。' }],
          },
        ],
      },
      blind_spots: ['录像不含双方战争迷雾视野。'],
    };

    const checked = verifyReview(v148Payload, [kit.context, audit, fights, tempo], [], { requireStructure: true, lang: 'zh' });
    expect(checked.problems.filter((p: any) => !p.soft)).toEqual([]);
    expect(checked.ok).toBe(true);

    const shippedActions = actionsOf(v148Payload.findings[0].actions, checked.problems, 0, new Set(Object.keys(kit.ctx.patchItems)));
    expect(shippedActions).toHaveLength(1);
    expect(shippedActions[0].items).toEqual(['blink', 'black_king_bar']);

    const shippedTempo = tempoCheckOf(v148Payload.game_plan.tempo_check, checked.problems, checked.refs);
    expect(shippedTempo).toHaveLength(2);
    expect(shippedTempo.map((r: any) => r.phase)).toEqual(['early', 'mid']);

    const shippedPlan = planOf(v148Payload.game_plan, checked.problems, checked.refs);
    expect(shippedPlan?.tempo_check).toHaveLength(2);

    const shippedBp = blueprintOf(v148Payload.draft_blueprint, checked.problems, { heroNames: kit.context.hero_names });
    expect(shippedBp?.teamfight_steps).toHaveLength(2);

    // runDeepReview accepts chapters-free v148 review with tempo_check >= 2 as status: 'ok'
    const steps = [
      {
        toolCalls: [
          { id: 'c1', name: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' } },
          { id: 'c2', name: 'economy_and_tempo', args: { hero: 'beastmaster' } },
        ],
      },
      {
        toolCalls: [{ id: 's1', name: 'submit_review', args: v148Payload }],
      },
    ];
    let turn = 0;
    const ran: any = await runDeepReview({
      complete: async () => steps[turn++] ?? { text: '' },
      trace: trace9100,
      hero: 'beastmaster',
      lang: 'zh',
      match: match9100,
    });
    expect(ran.status).toBe('ok');
    expect(ran.review.chapters).toEqual([]);
    expect(ran.review.findings[0].actions).toHaveLength(1);
    expect(ran.review.findings[0].actions[0].items).toEqual(['blink', 'black_king_bar']);
    expect(ran.review.game_plan.tempo_check).toHaveLength(2);
    expect(ran.review.draft_blueprint.teamfight_steps).toHaveLength(2);

    // nameHeroes normalizes hero keys inside actions, tempo_check, and teamfight_steps while preserving action items
    const named: any = nameHeroes(
      {
        ...ran.review,
        findings: [{
          ...ran.review.findings[0],
          actions: [{ when: 'phantom_assassin 开黑皇杖', do: '用闪烁匕首切入', why: '克制 phantom_assassin', items: ['blink'] }],
        }],
        draft_blueprint: { ...ran.review.draft_blueprint, teamfight_steps: ['先控 phantom_assassin。', '再集火。'] },
      },
      { phantom_assassin: '幻影刺客' },
    );
    expect(named.findings[0].actions[0].when).toContain('幻影刺客');
    expect(named.findings[0].actions[0].items).toEqual(['blink']);
    expect(named.draft_blueprint.teamfight_steps[0]).toContain('幻影刺客');

    // extractTranslatable & applyTranslation round-trip actions, tempo_check, and teamfight_steps cleanly
    const ex: any = extractTranslatable(ran.review);
    expect(ex.findings[0].actions).toHaveLength(1);
    expect(ex.game_plan.tempo_check).toHaveLength(2);
    expect(ex.draft_blueprint.teamfight_steps).toHaveLength(2);
    const applied: any = applyTranslation(ran.review, {
      verdict: 'At 27:27 Roar was spent too early against Phantom Assassin BKB.',
      highlights: [{ title: '27:27 Roar hit', detail: 'Primal Roar hit at 27:27.', evidence: ['Primal Roar cast at 27:27.'] }],
      findings: [{
        title: 'Save Roar for PA BKB',
        claim: 'Spending Roar at 27:27 left no BKB-piercing lockdown.',
        actions: [{ when: 'Enemy core activates BKB', do: 'Hold Roar and Blink from flank', why: 'Pierces Debuff Immunity' }],
        fix: '',
        evidence: ['Primal Roar cast at 27:27.'],
      }],
      draft_blueprint: {
        our_strengths: 'BKB-piercing disable.',
        our_weaknesses: 'Limited counter-initiation.',
        win_condition: 'Play around Roar midgame.',
        my_team_roles: ['Hold Roar for BKB core.'],
        enemy_roles: ['Jump backline with BKB.'],
        teamfight_plan: 'Lock BKB core first.',
        teamfight_steps: ['Wait on flank.', 'Roar enemy core on BKB.'],
      },
      chapters: [],
      game_plan: {
        why: 'Midgame target priority slipped.',
        tempo_check: [
          { should: 'Farm smoothly early.', actual: 'Clean laning transition.', evidence: ['Early tempo held steady.'] },
          { should: 'Hold Roar for BKB.', actual: 'Spent Roar at 27:27.', evidence: ['Primal Roar cast at 27:27.'] },
        ],
        evidence: [],
      },
      blind_spots: ['No fog-of-war vision data.'],
    }, 'en');
    expect(applied).not.toBeNull();
    expect(applied.findings[0].actions[0]).toEqual({
      when: 'Enemy core activates BKB',
      do: 'Hold Roar and Blink from flank',
      why: 'Pierces Debuff Immunity',
      items: ['blink', 'black_king_bar'],
    });
    expect(applied.game_plan.tempo_check[1].phase).toBe('mid');
    expect(applied.draft_blueprint.teamfight_steps).toEqual(['Wait on flank.', 'Roar enemy core on BKB.']);

    // checkedPart, shapeReview, and reviewTexts include new v148 fields
    const part: any = checkedPart(ran.review);
    expect(part.game_plan.tempo_check).toHaveLength(2);
    expect(part.draft_blueprint.teamfight_steps).toHaveLength(2);

    const shaped: any = shapeReview('9100904020', 'beastmaster', 'zh', { review: ran.review });
    expect(shaped.findings[0].actions).toHaveLength(1);
    expect(shaped.game_plan.tempo_check).toHaveLength(2);
    expect(shaped.draft_blueprint.teamfight_steps).toHaveLength(2);

    const texts = reviewTexts(ran.review);
    expect(texts.some((t: any) => t.where === 'finding_action')).toBe(true);
    expect(texts.some((t: any) => t.where === 'plan_tempo')).toBe(true);
    expect(texts.some((t: any) => t.where === 'blueprint_step')).toBe(true);

    // service.isCompatibleReview accepts v148 chapters-free review with tempo_check, while still rejecting v147 without chapters!
    const tmpDir = mkdtempSync(join(tmpdir(), 'v148-svc-'));
    const svc: any = createAgentService({
      traces: createFileTraceStore(tmpDir),
      complete: async () => ({ text: '' }),
      model: 'test-model',
      reviewDir: tmpDir,
    });
    const v148Stored = { ...ran.review, schema: DEEP_REVIEW_SCHEMA, prompt_version: DEEP_REVIEW_PROMPT_VERSION, match_id: '9100904020', hero: 'beastmaster', lang: 'zh' };
    writeFileSync(
      join(tmpDir, `9100904020.beastmaster.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`),
      JSON.stringify({ reviews: { zh: v148Stored }, primary_lang: 'zh', prompt_version: DEEP_REVIEW_PROMPT_VERSION }),
    );
    const v148Peek = await svc.peek('9100904020', 'beastmaster', 'zh');
    expect(v148Peek?.game_plan?.tempo_check).toHaveLength(2);
    expect(v148Peek?.chapters).toEqual([]);

    // Legacy v147 without chapters is still rejected even when tempo_check is present.
    const tmpDir147 = mkdtempSync(join(tmpdir(), 'v147-svc-'));
    const svc147: any = createAgentService({
      traces: createFileTraceStore(tmpDir147),
      complete: async () => ({ text: '' }),
      model: 'test-model',
      reviewDir: tmpDir147,
    });
    const v147NoChapters = { ...v148Stored, prompt_version: 147, chapters: [] };
    writeFileSync(
      join(tmpDir147, `9100904020.beastmaster.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`),
      JSON.stringify({ reviews: { zh: v147NoChapters }, primary_lang: 'zh', prompt_version: DEEP_REVIEW_PROMPT_VERSION }),
    );
    const v147Peek = await svc147.peek('9100904020', 'beastmaster', 'zh');
    expect(v147Peek).toBeNull();
  });
});
