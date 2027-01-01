/**
 * The review agent for the fixture preview server (scripts/mock-review-server.mjs):
 * the real router, service, tools and verifier, over the trace of match
 * 9100904020 — with a scripted "model" and a fake replay pipeline, so nothing
 * leaves the machine and every run gives the same review.
 *
 * - 9100904020: the trace is there from the start.
 * - 9100904100 – 9100904999: the same game under ids with no trace yet; the
 *   fake pipeline "fetches" one in about five seconds. A test takes an id
 *   nobody has used, so a run never meets state left by another.
 * - 8000000001: the replay is gone.
 * The scoreboard for all of them is the identity-free fixture.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createAgentRouter } from '../lib/agent/router.js';
import { createAgentService } from '../lib/agent/service.js';
import { createJsonStore, createTraceStore } from '../lib/agent/stores.js';
import { proItemsFor } from '../lib/agent/proItems.js';
import { patchForGame } from '../lib/agent/patchData.js';

export const AGENT_MATCH = 9100904020;
/** Ids that start with no replay. */
export const isFreshId = (id) => Number(id) >= 9100904100 && Number(id) <= 9100904999;
export const AGENT_GONE = 8000000001;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The pro numbers the scripted finding quotes, read from the same snapshot the pro_item_choices tool answers
// from (lib/agent/proItems.js; Beastmaster is hero 38; shares rounded as the tool rounds them), so a data refresh never leaves the
// script quoting last week's sample and the verifier removing the finding.
// The sample is the one of the release the fixture game was played on (7.42), as the tool picks it.
const PRO_BM = proItemsFor(38, patchForGame(AGENT_MATCH, null));
const proShare = (key) => Math.round(((PRO_BM.items.find(([k]) => k === key)?.[1] ?? 0) / PRO_BM.games) * 100) / 100;
const call = (name, args, id) => ({ id, name, args });

/** The review the scripted model hands in (pure v149 schema). Every time and number is in the tool results it asked for. */
export const MOCK_REVIEW = {
  zh: {
    verdict: '你打满了整场团战，但在幻影刺客拿到黑皇杖后，原始咆哮的目标选择和进场装备还有明显提升空间。',
    highlights: [
      {
        title: '27:27 果断隔着黑皇杖吼住幻影刺客',
        detail: '面对开着黑皇杖的幻影刺客，你 27:27 直接把原始咆哮交在她身上，稳稳控制 3.4 秒并帮队伍在 27:38 完成击杀。',
        headline: { value: '3.4 秒', label: '隔着黑皇杖晕住她' },
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进她的黑皇杖，仍然晕住 3.4 秒，她在 27:38 阵亡。' },
        ],
      },
      {
        title: '16 波团战全勤参团，33:23 团战零死反打',
        detail: '33:23 开打的团战你没有阵亡，打出 1849 英雄伤害并帮队伍打出 1 换 3。',
        headline: { value: '1849', label: '这波团战你打的英雄伤害' },
        evidence: [
          { refs: ['fights:beastmaster:12'], fact: '33:23 开打的团战你没有阵亡，造成 1849 点英雄伤害，双方阵亡比 1 比 3。' },
        ],
      },
    ],
    findings: [
      {
        title: '咆哮给错了人',
        claim: '10 次咆哮里只有 4 次给了幻影刺客，另有 3 次阵亡时咆哮就绪却没放。',
        headline: { value: '36:05', label: '咆哮就绪，人却倒了' },
        actions: [
          {
            when: '幻影刺客带着黑皇杖露头进场时',
            do: '把原始咆哮严格留给幻影刺客，即使她已经开启黑皇杖也直接吼她。',
            why: '原始咆哮无视减益免疫，27:27 吼进她的黑皇杖依然晕住 3.4 秒并促成 27:38 击杀。',
          },
        ],
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进她的黑皇杖，仍然晕住 3.4 秒，她在 27:38 阵亡。' },
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: '30:34 她开黑皇杖时咆哮还在冷却，上一次是 30:25 给了瘟疫法师。' },
          { refs: ['death:beastmaster:9'], fact: '36:05 满血 2915 被连控致死，咆哮就绪没放。' },
          { refs: ['timeline:1805-1860'], fact: '30:26 到 30:48 这波团里，幻影刺客对英雄造成 8524 伤害。' },
        ],
      },
      {
        title: '没有跳刀也没有黑皇杖',
        claim: '职业比赛里兽王最常出的两件装备，你这局一件都没有。',
        actions: [
          {
            when: '阿哈利姆神杖成型准备打中期关键团时',
            do: '优先补闪烁匕首或黑皇杖，提升先手距离和吃控容错。',
            why: `${PRO_BM.games} 场职业比赛里，闪烁匕首的比例是 ${proShare('blink')}，黑皇杖是 ${proShare('black_king_bar')}。`,
            items: ['blink', 'black_king_bar'],
          },
        ],
        evidence: [{ refs: ['pro_items:beastmaster'], fact: `${PRO_BM.games} 场职业比赛里，闪烁匕首的比例是 ${proShare('blink')}，黑皇杖是 ${proShare('black_king_bar')}；你从未持有。` }],
      },
    ],
    draft_blueprint: {
      our_strengths: '兽王的原始咆哮是我方唯一稳定无视技能免疫的点控，配合斯温和天怒法师拥有很强的中期爆发与推塔节奏。',
      our_weaknesses: '缺少第二手穿魔免硬控，一旦大招交偏就很难限制开了黑皇杖的幻影刺客。',
      win_condition: '抓中期优势窗口把赢团立刻转化成防御塔，并把原始咆哮严格留给开黑皇杖进场的幻影刺客。',
      my_team_roles: [
        { hero: 'beastmaster', job: '留原始咆哮按住幻影刺客，并带动推进节奏。' },
        { hero: 'sven', job: '在控制链落地后开大清场与拆塔。' },
        { hero: 'undying', job: '立墓碑拉扯阵型并吸收第一波伤害。' },
        { hero: 'skywrath_mage', job: '配合原始咆哮打满定点爆发。' },
        { hero: 'dark_willow', job: '反手分割战场并限制敌方辅助跟进。' },
      ],
      enemy_roles: [
        { hero: 'phantom_assassin', job: '等黑皇杖成型后切入后排打爆发，必须用原始咆哮按死。' },
        { hero: 'axe', job: '找先手狂战士之吼留人，需注意阵型分散。' },
        { hero: 'necrolyte', job: '持续回血并用死神镰刀收割残血核心。' },
        { hero: 'venomancer', job: '用瘟疫守卫占点拖慢推进并打持续消耗。' },
        { hero: 'mirana', job: '利用月之暗面和神箭找节奏先手。' },
      ],
      teamfight_steps: [
        '先由不朽尸王立墓碑接住前排碰撞，保留原始咆哮不急交。',
        '幻影刺客露头或开启黑皇杖进场瞬间，立刻用原始咆哮将其定死。',
        '斯温与天怒法师在眩晕窗口集火击杀幻影刺客，再转头推进外塔。',
      ],
    },
    game_plan: {
      main_reason: 'team_play',
      why: '你几乎每波团都在，但 6 波少死人的团只换来 1 次建筑：这主要是队伍没有把团战变成推进，不是你一个人的问题。',
      tempo_check: [
        {
          phase: 'early',
          should: '下路面对游走时稳住站位和血量，准时到 6 级建立节奏。',
          actual: '前 10 分钟在下路待了 445 秒，面对 2 次游走阵亡 4 次（0:47、2:51、6:13、8:27）。',
          evidence: [
            { refs: ['lane:beastmaster'], fact: '10:00 前共阵亡 4 次（0:47、2:51、6:13、8:27），敌方游走 2 次。' },
          ],
        },
        {
          phase: 'mid',
          should: '趁中期领先窗口把赢团迅速转成防御塔，压低幻影刺客成型空间。',
          actual: '19:00 到 29:00 最多领先 3565（25:00），但期间你们只拆了 2 座建筑、对手拆了 3 座。',
          evidence: [
            { refs: ['window:beastmaster:2'], fact: '19:00 到 29:00 你们领先，最多领先 3565（25:00），期间你们拆了 2 座建筑、对面拆了 3 座。' },
          ],
        },
        {
          phase: 'late',
          should: '幻影刺客黑皇杖成型后，团战必须把原始咆哮留给她的进场窗口。',
          actual: '30:25 大招给了瘟疫法师，30:34 幻影刺客开黑皇杖在 30:26 到 30:48 团战轰出 8524 伤害。',
          evidence: [
            { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: '30:34 她开黑皇杖时咆哮还在冷却，上一次是 30:25 给了瘟疫法师。' },
            { refs: ['timeline:1805-1860'], fact: '30:26 到 30:48 这波团里，幻影刺客对英雄造成 8524 伤害。' },
          ],
        },
      ],
      evidence: [
        { refs: ['tempo:beastmaster'], fact: '16 波团战里你们少死人的 6 波，之后两分钟内拆到建筑的只有 22:57 这 1 波。' },
        { refs: ['window:beastmaster:2'], fact: '19:00 到 29:00 你们领先，最多领先 3565（25:00），期间你们拆了 2 座建筑、对面拆了 3 座。' },
        { refs: ['phase:beastmaster:3'], fact: '20:00 到 30:00 对面拆了 3 座塔（20:02、24:28、25:59），你们在 25:05 拆了 1 座。' },
      ],
    },
    blind_spots: ['录像里没有战争迷雾：判断不了当时能不能看到她。'],
  },
  en: {
    verdict: 'You showed up to every fight, and sharpening your Primal Roar target choice and mid-game items against Phantom Assassin\'s BKB is the clearest upgrade.',
    highlights: [
      {
        title: 'Decisive BKB-piercing Primal Roar at 27:27',
        detail: 'When Phantom Assassin activated Black King Bar at 27:27, you immediately stunned her through spell immunity for 3.4 seconds and set up her death at 27:38.',
        headline: { value: '3.4 s', label: 'stunned through Black King Bar' },
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: 'At 27:27 you roared into her Black King Bar and she was still stunned 3.4 seconds; she died at 27:38.' },
        ],
      },
      {
        title: 'Full fight attendance and a 1-for-3 fight at 33:23',
        detail: 'In the fight starting at 33:23 you survived without dying, dealt 1849 hero damage, and helped your team win the exchange 1 death to 3.',
        headline: { value: '1849', label: 'hero damage in this fight' },
        evidence: [
          { refs: ['fights:beastmaster:12'], fact: 'In the fight starting at 33:23 you survived with 1849 hero damage dealt as your team traded 1 death for 3.' },
        ],
      },
    ],
    findings: [
      {
        title: 'The roar went to the wrong heroes',
        claim: 'Only 4 of 10 roars were on Phantom Assassin, and 3 of your deaths came with it ready and not cast.',
        headline: { value: '36:05', label: 'died with the roar ready' },
        actions: [
          {
            when: 'When Phantom Assassin commits with Black King Bar ready',
            do: 'Hold Primal Roar strictly for Phantom Assassin — cast it even after she turns on Black King Bar.',
            why: 'Primal Roar pierces Debuff Immunity; at 27:27 it stunned her for 3.4 seconds and set up her death at 27:38.',
          },
        ],
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: 'At 27:27 you roared into her Black King Bar and she was still stunned 3.4 seconds; she died at 27:38.' },
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'When she went immune at 30:34 the roar was on cooldown: it had gone to Necrophos at 30:25.' },
          { refs: ['death:beastmaster:9'], fact: 'At 36:05 you died from 2915 health to a chain of disables with the roar ready.' },
          { refs: ['timeline:1805-1860'], fact: 'In the fight from 30:26 to 30:48 Phantom Assassin dealt 8524 damage to heroes.' },
        ],
      },
      {
        title: 'No Blink Dagger, no Black King Bar',
        claim: 'The two items professionals build most on Beastmaster: you held neither.',
        actions: [
          {
            when: 'Right after finishing Aghanim\'s Scepter for mid-game fights',
            do: 'Prioritize Blink Dagger or Black King Bar for instant reach and disable protection.',
            why: `In ${PRO_BM.games} professional games the share with Blink Dagger is ${proShare('blink')} and with Black King Bar ${proShare('black_king_bar')}.`,
            items: ['blink', 'black_king_bar'],
          },
        ],
        evidence: [{ refs: ['pro_items:beastmaster'], fact: `In ${PRO_BM.games} professional games the share with Blink Dagger is ${proShare('blink')} and with Black King Bar ${proShare('black_king_bar')}; you never held either.` }],
      },
    ],
    draft_blueprint: {
      our_strengths: 'Beastmaster\'s Primal Roar is your team\'s sole reliable BKB-piercing stun, pairing with Sven and Skywrath Mage for strong mid-game burst and tower push.',
      our_weaknesses: 'No backup spell-immunity-piercing disable, so spending Roar on the wrong hero leaves Phantom Assassin unchecked during BKB.',
      win_condition: 'Convert mid-game fight wins straight into towers and hold Primal Roar exclusively for Phantom Assassin\'s BKB window.',
      my_team_roles: [
        { hero: 'beastmaster', job: 'Reserve Primal Roar for Phantom Assassin and lead tower tempo.' },
        { hero: 'sven', job: 'Follow up stun windows to cleave fights and shred towers.' },
        { hero: 'undying', job: 'Drop Tombstone to anchor fights and absorb initial contact.' },
        { hero: 'skywrath_mage', job: 'Layer full magic burst onto Primal Roar targets.' },
        { hero: 'dark_willow', job: 'Zone enemy supports and disrupt counter-initiation.' },
      ],
      enemy_roles: [
        { hero: 'phantom_assassin', job: 'BKB backline burst threat — must be locked down by Primal Roar.' },
        { hero: 'axe', job: 'Frontline Call initiator; punish grouped positioning.' },
        { hero: 'necrolyte', job: 'Sustained fight presence with Reaper\'s Scythe execute.' },
        { hero: 'venomancer', job: 'Area denial with Plague Wards that slows sieges.' },
        { hero: 'mirana', job: 'Moonlight Shadow setup and long-range Sacred Arrow picks.' },
      ],
      teamfight_steps: [
        'Let Undying anchor initial contact with Tombstone while keeping Primal Roar ready.',
        'The moment Phantom Assassin shows or pops Black King Bar, lock her down immediately with Primal Roar.',
        'Burst Phantom Assassin with Sven and Skywrath Mage during the stun, then convert the win into towers.',
      ],
    },
    game_plan: {
      main_reason: 'team_play',
      why: 'You were at nearly every fight, yet the 6 fights your team came out ahead in brought 1 building: the team did not turn fights into towers, and that is not on you alone.',
      tempo_check: [
        {
          phase: 'early',
          should: 'Protect lane positioning against rotations to reach level 6 cleanly.',
          actual: 'Spent 445 seconds in bot lane before 10:00 and died 4 times (0:47, 2:51, 6:13, 8:27) across 2 enemy visits.',
          evidence: [
            { refs: ['lane:beastmaster'], fact: '4 deaths before 10:00 (0:47, 2:51, 6:13, 8:27) with 2 enemy visits to your lane.' },
          ],
        },
        {
          phase: 'mid',
          should: 'Turn the mid-game lead window straight into outer towers before PA scales.',
          actual: 'Led from 19:00 to 29:00 (peaking at 3565 at 25:00) yet took only 2 buildings while the enemy took 3.',
          evidence: [
            { refs: ['window:beastmaster:2'], fact: 'From 19:00 to 29:00 your team was ahead, by 3565 at most (25:00); it took 2 buildings in that time and the enemy 3.' },
          ],
        },
        {
          phase: 'late',
          should: 'Reserve Primal Roar strictly for Phantom Assassin\'s BKB commitment in decisive fights.',
          actual: 'Spent Roar on Necrophos at 30:25, leaving it on cooldown at 30:34 as PA dealt 8524 hero damage from 30:26 to 30:48.',
          evidence: [
            { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'When she went immune at 30:34 the roar was on cooldown: it had gone to Necrophos at 30:25.' },
            { refs: ['timeline:1805-1860'], fact: 'In the fight from 30:26 to 30:48 Phantom Assassin dealt 8524 damage to heroes.' },
          ],
        },
      ],
      evidence: [
        { refs: ['tempo:beastmaster'], fact: 'Of the 16 fights your team lost fewer heroes in 6; a building followed within two minutes only after the one at 22:57.' },
        { refs: ['window:beastmaster:2'], fact: 'From 19:00 to 29:00 your team was ahead, by 3565 at most (25:00); it took 2 buildings in that time and the enemy 3.' },
        { refs: ['phase:beastmaster:3'], fact: 'From 20:00 to 30:00 the enemy took 3 towers (20:02, 24:28, 25:59) and your team 1, at 25:05.' },
      ],
    },
    blind_spots: ['The replay has no fog of war: whether you could see her is unknown.'],
  },
  ru: {
    verdict: 'Вы участвовали во всех драках, а главный резерв роста — выбор цели для Primal Roar и ключевой предмет против BKB Phantom Assassin.',
    highlights: [
      {
        title: 'Своевременный Primal Roar сквозь BKB на 27:27',
        detail: 'Когда Phantom Assassin нажала Black King Bar на 27:27, вы сразу пробили иммунитет ультом на 3.4 с и помогли убить её на 27:38.',
        headline: { value: '3.4 с', label: 'оглушение сквозь Black King Bar' },
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: 'На 27:27 вы дали ульт в её Black King Bar, оглушение длилось 3.4 с, и она погибла на 27:38.' },
        ],
      },
      {
        title: 'Полная явка в драках и размен 1 к 3 на 33:23',
        detail: 'В драке с 33:23 вы выжили, нанесли 1849 урона героям и помогли разменяться 1 в 3.',
        headline: { value: '1849', label: 'урона героям в этой драке' },
        evidence: [
          { refs: ['fights:beastmaster:12'], fact: 'В драке с 33:23 вы выжили и нанесли 1849 урона героям при размене 1 к 3.' },
        ],
      },
    ],
    findings: [
      {
        title: 'Ульт уходил не в тех героев',
        claim: 'Только 4 из 10 Primal Roar пошли в Phantom Assassin, и 3 раза вы погибли с готовым ультом.',
        headline: { value: '36:05', label: 'гибель с готовым ультом' },
        actions: [
          {
            when: 'Когда Phantom Assassin врывается с Black King Bar',
            do: 'Держите Primal Roar строго для Phantom Assassin и применяйте его даже поверх Black King Bar.',
            why: 'Primal Roar пробивает невосприимчивость к эффектам: на 27:27 оглушение длилось 3.4 с и помогло убить её на 27:38.',
          },
        ],
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: 'На 27:27 вы дали ульт в её Black King Bar, оглушение длилось 3.4 с, и она погибла на 27:38.' },
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'Когда она нажала BKB на 30:34, ульт был на перезарядке — в 30:25 он ушёл в Necrophos.' },
          { refs: ['death:beastmaster:9'], fact: 'На 36:05 вы погибли с 2915 HP в цепочке контроля с готовым Primal Roar.' },
          { refs: ['timeline:1805-1860'], fact: 'В драке с 30:26 по 30:48 Phantom Assassin нанесла 8524 урона героям.' },
        ],
      },
      {
        title: 'Нет ни Blink Dagger, ни Black King Bar',
        claim: 'Два самых популярных предмета про-игроков на Beastmaster: вы не купили ни один из них.',
        actions: [
          {
            when: 'Сразу после сборки Aghanim\'s Scepter перед драками мидгейма',
            do: 'Купите Blink Dagger или Black King Bar для мгновенного выхода на цель и защиты от контроля.',
            why: `В ${PRO_BM.games} про-матчах доля Blink Dagger составляет ${proShare('blink')}, а Black King Bar — ${proShare('black_king_bar')}.`,
            items: ['blink', 'black_king_bar'],
          },
        ],
        evidence: [{ refs: ['pro_items:beastmaster'], fact: `В ${PRO_BM.games} про-матчах доля Blink Dagger составляет ${proShare('blink')}, а Black King Bar — ${proShare('black_king_bar')}; у вас не было ни одного.` }],
      },
    ],
    draft_blueprint: {
      our_strengths: 'Primal Roar Beastmaster — единственный надёжный контроль команды сквозь BKB, усиливающий урон Sven и Skywrath Mage.',
      our_weaknesses: 'Нет запасного стана сквозь иммунитет, поэтому ошибка с целью оставляет Phantom Assassin без контроля.',
      win_condition: 'Конвертировать выигранные драки мидгейма в башни и держать Primal Roar строго под Black King Bar Phantom Assassin.',
      my_team_roles: [
        { hero: 'beastmaster', job: 'Хранить Primal Roar под Phantom Assassin и задавать темп пуша.' },
        { hero: 'sven', job: 'Забирать цели по стану и быстро ломать строения.' },
        { hero: 'undying', job: 'Ставить Tombstone и принимать первый контакт.' },
        { hero: 'skywrath_mage', job: 'Вливать полный прокаст в цель под Primal Roar.' },
        { hero: 'dark_willow', job: 'Отрезать саппортов соперника и сбивать контринициацию.' },
      ],
      enemy_roles: [
        { hero: 'phantom_assassin', job: 'Главная угроза под BKB — требует мгновенного Primal Roar.' },
        { hero: 'axe', job: 'Инициатор первой линии, наказывающий за скученность.' },
        { hero: 'necrolyte', job: 'Лечение и добивание через Reaper\'s Scythe.' },
        { hero: 'venomancer', job: 'Замедление осад через Plague Wards.' },
        { hero: 'mirana', job: 'Подготовка выходов через Moonlight Shadow и стрелу.' },
      ],
      teamfight_steps: [
        'Дайте Undying принять первый контакт с Tombstone, не тратя Primal Roar раньше времени.',
        'Как только Phantom Assassin появляется или нажимает BKB, мгновенно закрывайте её через Primal Roar.',
        'Убейте её фокусом Sven и Skywrath Mage, после чего сразу забирайте башни.',
      ],
    },
    game_plan: {
      main_reason: 'team_play',
      why: 'Вы были почти в каждой драке, но 6 выигранных драк принесли только 1 постройку: команда не конвертировала драки в башни, и это не только ваша вина.',
      tempo_check: [
        {
          phase: 'early',
          should: 'Аккуратно держать позицию под вражескими смещениями до 6-го уровня.',
          actual: 'До 10:00 вы провели 445 секунд на линии и погибли 4 раза (0:47, 2:51, 6:13, 8:27) при 2 вражеских смещениях.',
          evidence: [
            { refs: ['lane:beastmaster'], fact: '4 смерти до 10:00 (0:47, 2:51, 6:13, 8:27) и 2 вражеских смещения.' },
          ],
        },
        {
          phase: 'mid',
          should: 'Превращать окно преимущества мидгейма в снесённые внешние башни.',
          actual: 'С 19:00 по 29:00 команда вела до 3565 (25:00), но снесла 2 постройки против 3 у соперника.',
          evidence: [
            { refs: ['window:beastmaster:2'], fact: 'С 19:00 по 29:00 ваша команда вела (пик 3565 на 25:00), но снесла 2 постройки против 3 у врага.' },
          ],
        },
        {
          phase: 'late',
          should: 'Держать Primal Roar строго под выход Phantom Assassin с Black King Bar.',
          actual: 'В 30:25 ульт ушёл в Necrophos, и под BKB на 30:34 Phantom Assassin нанесла 8524 урона за 30:26–30:48.',
          evidence: [
            { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'Когда она нажала BKB на 30:34, ульт был на перезарядке — в 30:25 он ушёл в Necrophos.' },
            { refs: ['timeline:1805-1860'], fact: 'В драке с 30:26 по 30:48 Phantom Assassin нанесла 8524 урона героям.' },
          ],
        },
      ],
      evidence: [
        { refs: ['tempo:beastmaster'], fact: 'Из 16 драк ваша команда потеряла меньше героев в 6; постройка в течение двух минут пала лишь после драки на 22:57.' },
        { refs: ['window:beastmaster:2'], fact: 'С 19:00 по 29:00 ваша команда вела (пик 3565 на 25:00), но снесла 2 постройки против 3 у врага.' },
        { refs: ['phase:beastmaster:3'], fact: 'С 20:00 по 30:00 враги снесли 3 башни (20:02, 24:28, 25:59), а ваша команда 1 на 25:05.' },
      ],
    },
    blind_spots: ['В реплее нет тумана войны: неизвестно, видели ли вы её в тот момент.'],
  },
  es: {
    verdict: 'Estuviste en todas las peleas; el mayor margen de mejora estuvo en elegir el objetivo de Primal Roar y en el objeto clave contra el BKB de Phantom Assassin.',
    highlights: [
      {
        title: 'Primal Roar preciso a través de BKB al 27:27',
        detail: 'Cuando Phantom Assassin activó Black King Bar al 27:27, atravesaste la inmunidad con tu definitiva durante 3.4 s y cayó al 27:38.',
        headline: { value: '3.4 s', label: 'aturdimiento a través de Black King Bar' },
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: 'Al 27:27 lanzaste tu definitiva sobre su Black King Bar, el aturdimiento duró 3.4 s y murió al 27:38.' },
        ],
      },
      {
        title: 'Presencia total en peleas y cambio 1 por 3 al 33:23',
        detail: 'En la pelea desde el 33:23 sobreviviste, hiciste 1849 de daño a héroes y ayudaste a cerrar un intercambio de 1 por 3.',
        headline: { value: '1849', label: 'daño a héroes en esa pelea' },
        evidence: [
          { refs: ['fights:beastmaster:12'], fact: 'En la pelea desde el 33:23 sobreviviste e hiciste 1849 de daño a héroes en un intercambio de 1 por 3.' },
        ],
      },
    ],
    findings: [
      {
        title: 'Tu definitiva se fue a los objetivos equivocados',
        claim: 'Solo 4 de 10 Primal Roar fueron sobre Phantom Assassin, y moriste 3 veces con la definitiva lista.',
        headline: { value: '36:05', label: 'muerte con definitiva lista' },
        actions: [
          {
            when: 'Cuando Phantom Assassin entra con Black King Bar listo',
            do: 'Guarda Primal Roar exclusivamente para Phantom Assassin y úsalo incluso si ya activó Black King Bar.',
            why: 'Primal Roar atraviesa la inmunidad a efectos negativos: al 27:27 la aturdió 3.4 s y cayó al 27:38.',
          },
        ],
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: 'Al 27:27 lanzaste tu definitiva sobre su Black King Bar, el aturdimiento duró 3.4 s y murió al 27:38.' },
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'Cuando activó BKB al 30:34 tu definitiva estaba en recarga: al 30:25 la usaste en Necrophos.' },
          { refs: ['death:beastmaster:9'], fact: 'Al 36:05 moriste con 2915 de vida bajo cadena de control y con Primal Roar listo.' },
          { refs: ['timeline:1805-1860'], fact: 'En la pelea del 30:26 al 30:48, Phantom Assassin infligió 8524 de daño a héroes.' },
        ],
      },
      {
        title: 'Sin Blink Dagger ni Black King Bar',
        claim: 'Son los dos objetos más armados por profesionales en Beastmaster y no compraste ninguno.',
        actions: [
          {
            when: 'Justo después de completar Aghanim\'s Scepter para las peleas de juego medio',
            do: 'Prioriza Blink Dagger o Black King Bar para iniciar al instante y resistir el control.',
            why: `En ${PRO_BM.games} partidas profesionales Blink Dagger aparece en ${proShare('blink')} y Black King Bar en ${proShare('black_king_bar')}.`,
            items: ['blink', 'black_king_bar'],
          },
        ],
        evidence: [{ refs: ['pro_items:beastmaster'], fact: `En ${PRO_BM.games} partidas profesionales, Blink Dagger aparece en ${proShare('blink')} y Black King Bar en ${proShare('black_king_bar')}; no armaste ninguno.` }],
      },
    ],
    draft_blueprint: {
      our_strengths: 'Primal Roar de Beastmaster es el único control fiable que atraviesa BKB, potenciando el daño explosivo de Sven y Skywrath Mage.',
      our_weaknesses: 'No hay un segundo aturdimiento que atraviese BKB, así que gastar la definitiva en otro rival deja libre a Phantom Assassin.',
      win_condition: 'Convertir las peleas ganadas en juego medio en torres y reservar Primal Roar estrictamente para la entrada con BKB de Phantom Assassin.',
      my_team_roles: [
        { hero: 'beastmaster', job: 'Reservar Primal Roar para Phantom Assassin y marcar el ritmo de torres.' },
        { hero: 'sven', job: 'Rematar objetivos aturdidos y derribar estructuras rápido.' },
        { hero: 'undying', job: 'Colocar Tombstone y absorber el primer contacto.' },
        { hero: 'skywrath_mage', job: 'Descargar todo su daño mágico sobre el objetivo de Primal Roar.' },
        { hero: 'dark_willow', job: 'Separar a los apoyos rivales y frenar contrainiciaciones.' },
      ],
      enemy_roles: [
        { hero: 'phantom_assassin', job: 'Amenaza principal con BKB — debe ser detenida con Primal Roar.' },
        { hero: 'axe', job: 'Iniciador de primera línea que castiga posiciones agrupadas.' },
        { hero: 'necrolyte', job: 'Curación sostenida y ejecución con Reaper\'s Scythe.' },
        { hero: 'venomancer', job: 'Control de zona con Plague Wards para frenar asedios.' },
        { hero: 'mirana', job: 'Preparación de emboscadas con Moonlight Shadow y flecha.' },
      ],
      teamfight_steps: [
        'Deja que Undying sostenga el primer contacto con Tombstone mientras guardas Primal Roar.',
        'En cuanto Phantom Assassin aparezca o active BKB, bloquéala al instante con Primal Roar.',
        'Elimínala con el daño de Sven y Skywrath Mage y convierte la ventaja en torres.',
      ],
    },
    game_plan: {
      main_reason: 'team_play',
      why: 'Estuviste en casi todas las peleas, pero 6 peleas ganadas solo produjeron 1 estructura: el equipo no convirtió las peleas en torres y no fue solo culpa tuya.',
      tempo_check: [
        {
          phase: 'early',
          should: 'Cuidar la posición en línea ante rotaciones para llegar limpio a nivel 6.',
          actual: 'Antes del 10:00 pasaste 445 segundos en línea y moriste 4 veces (0:47, 2:51, 6:13, 8:27) con 2 rotaciones enemigas.',
          evidence: [
            { refs: ['lane:beastmaster'], fact: '4 muertes antes del 10:00 (0:47, 2:51, 6:13, 8:27) y 2 rotaciones enemigas.' },
          ],
        },
        {
          phase: 'mid',
          should: 'Convertir la ventana de ventaja del juego medio en torres exteriores.',
          actual: 'Del 19:00 al 29:00 lideraron hasta por 3565 (25:00), pero tiraron 2 estructuras frente a 3 rivales.',
          evidence: [
            { refs: ['window:beastmaster:2'], fact: 'Del 19:00 al 29:00 tu equipo lideró (pico de 3565 al 25:00), pero tiró 2 estructuras frente a 3 del enemigo.' },
          ],
        },
        {
          phase: 'late',
          should: 'Guardar Primal Roar estrictamente para la entrada con BKB de Phantom Assassin.',
          actual: 'Al 30:25 la definitiva se fue en Necrophos y Phantom Assassin hizo 8524 de daño con BKB del 30:26 al 30:48.',
          evidence: [
            { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'Cuando activó BKB al 30:34 tu definitiva estaba en recarga: al 30:25 la usaste en Necrophos.' },
            { refs: ['timeline:1805-1860'], fact: 'En la pelea del 30:26 al 30:48, Phantom Assassin infligió 8524 de daño a héroes.' },
          ],
        },
      ],
      evidence: [
        { refs: ['tempo:beastmaster'], fact: 'De 16 peleas, tu equipo perdió menos héroes en 6; solo tras la pelea del 22:57 cayó una estructura en los dos minutos siguientes.' },
        { refs: ['window:beastmaster:2'], fact: 'Del 19:00 al 29:00 tu equipo lideró (pico de 3565 al 25:00), pero tiró 2 estructuras frente a 3 del enemigo.' },
        { refs: ['phase:beastmaster:3'], fact: 'Del 20:00 al 30:00 el enemigo tiró 3 torres (20:02, 24:28, 25:59) y tu equipo 1 al 25:05.' },
      ],
    },
    blind_spots: ['La repetición no tiene niebla de guerra: no es posible saber si la veías en ese momento.'],
  },
};
export const MOCK_ANSWER = {
  zh: '36:05 那次最不应该：你满血 2915，咆哮就绪，被先手后一个技能都没按出来。\n\n下次看到斧王靠近，先把咆哮交给离你最近的威胁。',
  en: 'The one at 36:05: you were on 2915 health with the roar ready, and never got a spell off after the initiation.\n\nNext time Axe closes in, spend the roar on the nearest threat first.',
  ru: 'Смерть на 36:05: у вас было 2915 HP и готовый Primal Roar, но после инициации вы не нажали ни одной способности.\n\nВ следующий раз, когда Axe сближается, сразу отдавайте ульт в ближайшую угрозу.',
  es: 'La muerte del 36:05: tenías 2915 de vida y Primal Roar listo, pero no llegaste a usar ninguna habilidad tras la iniciación.\n\nLa próxima vez que Axe se acerque, usa Primal Roar sobre la amenaza más cercana primero.',
};

export const MOCK_REVIEW_TOOL_CALLS = Object.freeze([
  call('draft_and_timing', { hero: 'beastmaster' }, 'j'),
  call('lane_report', { hero: 'beastmaster' }, 'k'),
  call('skill_build', { hero: 'beastmaster' }, 'l'),
  call('fight_report', { hero: 'beastmaster' }, 'm'),
  call('death_context', { hero: 'beastmaster' }, 'b'),
  // death_context is progressive (#537): the deaths as rows, and the one the review cites opened in full.
  call('death_context', { hero: 'beastmaster', index: 9 }, 'b9'),
  call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'c'),
  call('immunity_windows', { hero: 'phantom_assassin', watch_hero: 'beastmaster', watch_ability: 'primal_roar' }, 'd'),
  call('fight_timeline', { from: 1805, to: 1860 }, 'e'),
  call('item_analysis', { hero: 'beastmaster', mode: 'pro_items' }, 'f'),
  call('economy_and_tempo', { hero: 'beastmaster', sections: ['tempo', 'windows'] }, 'g'),
  call('economy_and_tempo', { hero: 'beastmaster', ref: 'phase:beastmaster:3' }, 'g3'),
  call('economy_and_tempo', { hero: 'beastmaster', ref: 'window:beastmaster:2' }, 'w2'),
]);

export const MOCK_ASK_TOOL_CALL = Object.freeze(call('death_context', { hero: 'beastmaster', index: 9 }, 'q'));

/** A "model" that asks for the same lookups every time, then submits the canned review / answers the question. */
async function complete({ system, messages, tools }) {
  // Handle trilingual translation call cleanly without delay so switching languages in E2E is instant.
  if (tools.length === 0 && system.includes('Dota 2 coaching translator')) {
    const req = JSON.parse(messages[0]?.content ?? '{}');
    const pack = (l) => {
      const base = MOCK_REVIEW[l];
      return {
        verdict: base.verdict,
        highlights: base.highlights.map((h) => ({ title: h.title, detail: h.detail, ...(h.headline ? { headline: h.headline } : {}), evidence: h.evidence.map((e) => e.fact) })),
        findings: base.findings.map((f) => ({
          title: f.title,
          claim: f.claim,
          ...(f.headline ? { headline: f.headline } : {}),
          actions: f.actions.map((a) => ({ when: a.when, do: a.do, why: a.why })),
          evidence: f.evidence.map((e) => e.fact),
        })),
        draft_blueprint: {
          our_strengths: base.draft_blueprint.our_strengths,
          our_weaknesses: base.draft_blueprint.our_weaknesses,
          win_condition: base.draft_blueprint.win_condition,
          my_team_roles: base.draft_blueprint.my_team_roles.map((r) => r.job),
          enemy_roles: base.draft_blueprint.enemy_roles.map((r) => r.job),
          teamfight_steps: base.draft_blueprint.teamfight_steps,
        },
        blind_spots: base.blind_spots,
        game_plan: {
          why: base.game_plan.why,
          tempo_check: base.game_plan.tempo_check.map((row) => ({
            should: row.should,
            actual: row.actual,
            evidence: row.evidence.map((e) => e.fact),
          })),
          evidence: base.game_plan.evidence.map((e) => e.fact),
        },
      };
    };
    const out = {};
    for (const l of Object.keys(req.target_languages ?? {})) if (MOCK_REVIEW[l]) out[l] = pack(l);
    return { text: JSON.stringify(out), usage: { input: 100, output: 100 } };
  }
  // A review takes long enough for the page to show the coach's steps (it polls every 2.5 s); a chat answer is quick.
  await sleep(tools.some((t) => t.name === 'submit_review') ? 2000 : 350);
  const lang = system.includes('简体中文') ? 'zh' : system.includes('на русском языке') ? 'ru' : system.includes('en español') ? 'es' : 'en';
  const last = messages.at(-1);
  if (tools.some((t) => t.name === 'submit_review')) {
    if (last.role === 'user') {
      return { toolCalls: [...MOCK_REVIEW_TOOL_CALLS] };
    }
    return { toolCalls: [call('submit_review', MOCK_REVIEW[lang], 's')] };
  }
  if (last.role === 'tool') return { text: MOCK_ANSWER[lang] };
  return { toolCalls: [MOCK_ASK_TOOL_CALL] };
}

export function createMockAgent({ root, resolveClientIp, extraMatches = null, mapError = null, completion = complete, clips = null, films = null, extraTraces = null, syntheticIds = false }) {
  const fixture = gunzipSync(readFileSync(path.join(root, 'packages/review-engine/test/fixtures/trace-9100904020.json.gz')));
  const scoreboard = JSON.parse(readFileSync(path.join(root, 'src/fixtures/agent/match9100904020.scoreboard.json'), 'utf8'));
  const traceFor = (id) => gzipSync(JSON.stringify({ ...JSON.parse(fixture.toString()), match_id: id }));
  const objects = new Map([[`${AGENT_MATCH}.trace.json.gz`, traceFor(AGENT_MATCH)]]);
  for (const [id,trace] of extraTraces??[]) {
    if (JSON.parse(gunzipSync(trace).toString()).match_id!==id || extraMatches?.get(id)?.match_id!==id) {
      throw new Error('Study replay does not match its scoreboard');
    }
    objects.set(id+'.trace.json.gz',trace);
  }
  const blobs = { get: async (key) => objects.get(key) ?? null, put: async (key, body) => { objects.set(key, body); } };
  const traces = createTraceStore(blobs, { keep: 6 });
  // Only the automated test server is allowed to reuse a trace under disposable IDs.
  const knows = (id) => Number(id) === AGENT_MATCH || (syntheticIds && (Number(id) === AGENT_GONE || isFreshId(id)));
  /** The scoreboard of the fixture game, under whichever of the mock ids was asked for. */
  const getMatchDetail = async (id) => {
    if (knows(id)) return { ...structuredClone(scoreboard), match_id: Number(id) };
    const extra = extraMatches?.get(Number(id));
    if (extra) return structuredClone(extra);
    throw Object.assign(new Error('HTTP 404'), { status: 404, upstream: 'opendota' });
  };
  const pipeline = {
    async run(id, { onStage = () => {} } = {}) {
      if (!syntheticIds) return { ok: false, reason: 'no_replay_url' };
      if (Number(id) === AGENT_GONE) return { ok: false, reason: 'replay_gone' };
      if (!isFreshId(id)) return { ok: false, reason: 'no_replay_url' };
      for (const stage of ['locating', 'downloading', 'extracting', 'building', 'storing']) { onStage(stage); await sleep(1000); }
      await traces.put(id, traceFor(Number(id)));
      return { ok: true };
    },
  };
  const noLimit = { tryConsume: () => ({ ok: true, retryAfterSec: 0 }) };
  // Readers' words on findings are kept apart from the reviews, as in production (agent/feedback/).
  const said = new Map();
  const feedback = createJsonStore({ get: async (key) => said.get(key) ?? null, put: async (key, body) => { said.set(key, body); } });
  const service = createAgentService({ traces, pipeline, complete: completion, model: 'mock', docs: createJsonStore(blobs), feedback, getMatchDetail });
  const router = createAgentRouter({
    clips, films,
    service,
    getMatchDetail,
    ...(mapError ? { mapError } : {}),
    resolveClientIp, readLimiter: noLimit, reviewLimiter: noLimit, chatLimiter: noLimit, parseLimiter: noLimit, parseDailyMax: 1e9,
  });
  return { router, getMatchDetail, knows, service };
}
