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

/** The review the scripted model hands in. Every time and number is in the tool results it asked for. Three cards carry a figure; the second finding has none, as a model may leave it out. The one thing to practise next game rests on the first highlight's record. */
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
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进她的黑皇杖，仍然晕住 3.4 秒，她在 27:38 阵亡。' },
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: '30:34 她开黑皇杖时咆哮还在冷却，上一次是 30:25 给了瘟疫法师。' },
          { refs: ['death:beastmaster:9'], fact: '36:05 满血 2915 被连控致死，咆哮就绪没放。' },
          { refs: ['timeline:1805-1860'], fact: '30:26 到 30:48 这波团里，幻影刺客对英雄造成 8524 伤害。' },
        ],
        fix: '对面核心带黑皇杖时，咆哮只留给她；她开了也照吼。',
      },
      {
        title: '没有跳刀也没有黑皇杖',
        claim: '职业比赛里兽王最常出的两件装备，你这局一件都没有。',
        evidence: [{ refs: ['pro_items:beastmaster'], fact: `${PRO_BM.games} 场职业比赛里，闪烁匕首的比例是 ${proShare('blink')}，黑皇杖是 ${proShare('black_king_bar')}；你从未持有。` }],
        fix: '神杖之后先补闪烁匕首或黑皇杖。',
      },
    ],
    chapters: [
      {
        topic: 'draft',
        title: '我方唯一无视技能免疫的点控在你手上',
        analysis: '面对幻影刺客、瘟疫法师和斧王的冲阵与爆发体系，兽王的原始咆哮是我方唯一稳定无视技能免疫的硬控。双方阵容决定了进入中后期后，能否按住幻影刺客的黑皇杖窗口直接左右团战胜负。',
        evidence: [
          { refs: ['draft:beastmaster'], fact: '我方阵容由斯温、兽王、不朽尸王、天怒法师和邪影芳灵组成，对手为斧王、幻影刺客、瘟疫法师、剧毒术士和米拉娜。' },
        ],
      },
      {
        topic: 'game_plan',
        title: '抓中期领先窗口推塔，后期留大按住核心',
        analysis: '这局 19:00 到 29:00 你们握有中期领先窗口（25:00 最多领先 3565），而幻影刺客在 21:29 拿到黑皇杖。这局最契合兽王的思路，是在这波强势期内把赢团转化成外塔，同时把原始咆哮严格留给开黑皇杖进场的幻影刺客。',
        evidence: [
          { refs: ['window:beastmaster:2'], fact: '19:00 到 29:00 你们领先，最多领先 3565（25:00），期间幻影刺客在 21:29 做出黑皇杖。' },
        ],
      },
      {
        topic: 'laning',
        title: '下路顶住游走压力，但前 10 分钟阵亡 4 次',
        analysis: '前 10 分钟你在下路对线待了 445 秒，面对瘟疫法师和米拉娜 2 次游走支援，对线期共阵亡 4 次（0:47、2:51、6:13、8:27）。对面双游走动起来时，兵线过河后的站位需要更克制。',
        evidence: [
          { refs: ['lane:beastmaster'], fact: '10:00 前共阵亡 4 次（0:47、2:51、6:13、8:27），敌方游走 2 次。' },
        ],
      },
      {
        topic: 'midgame',
        title: '全勤参团，30:26 转折团的大招目标决定走向',
        analysis: '16 波团战你全勤参与，27:27 和 33:23 都打出了正面贡献。但 30:26 到 30:48 的转折团里，原始咆哮在 30:25 交给了瘟疫法师，9 秒后幻影刺客 30:34 开出黑皇杖打出 8524 伤害。',
        evidence: [
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: '30:34 她开黑皇杖时咆哮还在冷却，上一次是 30:25 给了瘟疫法师。' },
          { refs: ['timeline:1805-1860'], fact: '30:26 到 30:48 这波团里，幻影刺客对英雄造成 8524 伤害。' },
        ],
      },
      {
        topic: 'vision_and_macro',
        title: '领先窗口的推进转化不足',
        analysis: '你们在 19:00 到 29:00 握有领先（25:00 最多领先 3565），但整段优势期只拆了 2 座建筑、对手拆了 3 座；16 波团战里你们少死人的 6 波里，只有 22:57 那波之后两分钟内拆到了建筑。本局录像未记录眼位数据，断档主要出在赢团后没能迅速集火拆塔。',
        evidence: [
          { refs: ['window:beastmaster:2'], fact: '19:00 到 29:00 你们领先，最多领先 3565（25:00），期间你们拆了 2 座建筑、对面拆了 3 座。' },
          { refs: ['tempo:beastmaster'], fact: '16 波团战里你们少死人的 6 波，之后两分钟内拆到建筑的只有 22:57 这 1 波。' },
        ],
      },
      {
        topic: 'skills_and_items',
        title: '技能加点流畅，但神杖之后缺少先手或魔免件',
        analysis: '你在 7:28 到 6 级点出原始咆哮，14:53 到 10 级拉满野性之斧和召唤野猪，大招在 18:42 和 30:27 准时升级。出装上这局没有补出闪烁匕首或黑皇杖，缺少位移与魔免让你后期更难抢先按住幻影刺客。',
        evidence: [
          { refs: ['skill_build:beastmaster'], fact: '7:28 到 6 级点出原始咆哮，14:53 到 10 级拉满野性之斧和召唤野猪，18:42、30:27 升级大招。' },
          { refs: ['pro_items:beastmaster'], fact: `${PRO_BM.games} 场职业比赛里，闪烁匕首的比例是 ${proShare('blink')}，黑皇杖是 ${proShare('black_king_bar')}；你从未持有。` },
        ],
      },
    ],
    game_plan: {
      main_reason: 'team_play',
      why: '你几乎每波团都在，但 6 波少死人的团只换来 1 次建筑：这主要是队伍没有把团战变成推进，不是你一个人的问题。',
      evidence: [
        { refs: ['tempo:beastmaster'], fact: '16 波团战里你们少死人的 6 波，之后两分钟内拆到建筑的只有 22:57 这 1 波。' },
        { refs: ['window:beastmaster:2'], fact: '19:00 到 29:00 你们领先，最多领先 3565（25:00），期间你们拆了 2 座建筑、对面拆了 3 座。' },
        { refs: ['phase:beastmaster:3'], fact: '20:00 到 30:00 对面拆了 3 座塔（20:02、24:28、25:59），你们在 25:05 拆了 1 座。' },
      ],
    },
    next_game_focus: {
      check_domain: 'fight_positioning_and_spells',
      title: '咆哮只留给开了黑皇杖的核心',
      cue: '对面核心开着黑皇杖进场',
      action: '咆哮只吼她，别交给先冲上来的人',
      why: '27:27 你吼进她的黑皇杖，仍然晕住 3.4 秒，她在 27:38 阵亡。',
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
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: 'At 27:27 you roared into her Black King Bar and she was still stunned 3.4 seconds; she died at 27:38.' },
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'When she went immune at 30:34 the roar was on cooldown: it had gone to Necrophos at 30:25.' },
          { refs: ['death:beastmaster:9'], fact: 'At 36:05 you died from 2915 health to a chain of disables with the roar ready.' },
          { refs: ['timeline:1805-1860'], fact: 'In the fight from 30:26 to 30:48 Phantom Assassin dealt 8524 damage to heroes.' },
        ],
        fix: 'When their carry has a Black King Bar, the roar is hers — cast it even after she turns it on.',
      },
      {
        title: 'No Blink Dagger, no Black King Bar',
        claim: 'The two items professionals build most on Beastmaster: you held neither.',
        evidence: [{ refs: ['pro_items:beastmaster'], fact: `In ${PRO_BM.games} professional games the share with Blink Dagger is ${proShare('blink')} and with Black King Bar ${proShare('black_king_bar')}; you never held either.` }],
        fix: 'After Aghanim\'s, Blink Dagger or Black King Bar comes first.',
      },
    ],
    chapters: [
      {
        topic: 'draft',
        title: 'Your ultimate is the team\'s sole BKB-piercing lock',
        analysis: 'Against Phantom Assassin, Necrophos, and Axe, Primal Roar is your team\'s only reliable spell-immunity-piercing disable. Once Phantom Assassin gets BKB, locking down her commitment window defines the matchup.',
        evidence: [
          { refs: ['draft:beastmaster'], fact: 'Your lineup is Sven, Beastmaster, Undying, Skywrath Mage, and Dark Willow against Axe, Phantom Assassin, Necrophos, Venomancer, and Mirana.' },
        ],
      },
      {
        topic: 'game_plan',
        title: 'Push towers on the mid-game window and hold Roar for PA',
        analysis: 'Your team held a clear mid-game lead from 19:00 to 29:00 (peaking at 3565 at 25:00), while Phantom Assassin finished Black King Bar at 21:29. On Beastmaster here, the sharpest plan is turning won mid-game fights straight into outer towers while reserving Primal Roar strictly for Phantom Assassin\'s BKB.',
        evidence: [
          { refs: ['window:beastmaster:2'], fact: 'From 19:00 to 29:00 your team was ahead, by 3565 at most (25:00); Phantom Assassin finished Black King Bar at 21:29.' },
        ],
      },
      {
        topic: 'laning',
        title: 'Absorbed early roams in bot lane with 4 early deaths',
        analysis: 'You spent 445 seconds in bot lane before 10:00 and faced 2 enemy visits from Necrophos and Mirana, dying 4 times (0:47, 2:51, 6:13, 8:27). Stepping back earlier when enemy rotations start would keep your lane tempo cleaner.',
        evidence: [
          { refs: ['lane:beastmaster'], fact: '4 deaths before 10:00 (0:47, 2:51, 6:13, 8:27) with 2 enemy visits to your lane.' },
        ],
      },
      {
        topic: 'midgame',
        title: 'Constant fight presence, with target choice deciding the 30:26 turn',
        analysis: 'You joined all 16 fights and made key plays at 27:27 and 33:23. In the turning fight from 30:26 to 30:48, however, Primal Roar went onto Necrophos at 30:25, leaving it on cooldown when Phantom Assassin activated BKB at 30:34 and dealt 8524 hero damage.',
        evidence: [
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'When she went immune at 30:34 the roar was on cooldown: it had gone to Necrophos at 30:25.' },
          { refs: ['timeline:1805-1860'], fact: 'In the fight from 30:26 to 30:48 Phantom Assassin dealt 8524 damage to heroes.' },
        ],
      },
      {
        topic: 'vision_and_macro',
        title: 'The 19:00–29:00 lead lacked tower conversion',
        analysis: 'Your team held the lead from 19:00 to 29:00 (peaking at 3565 at 25:00), yet took 2 buildings while the enemy took 3; of the 6 fights your team won out of 16, only the one at 22:57 led to a building within two minutes. This replay does not record ward placements, and the macro gap came down to post-fight tower conversion.',
        evidence: [
          { refs: ['window:beastmaster:2'], fact: 'From 19:00 to 29:00 your team was ahead, by 3565 at most (25:00); it took 2 buildings in that time and the enemy 3.' },
          { refs: ['tempo:beastmaster'], fact: 'Of the 16 fights your team lost fewer heroes in 6; a building followed within two minutes only after the one at 22:57.' },
        ],
      },
      {
        topic: 'skills_and_items',
        title: 'Clean skill progression, missing Blink Dagger or BKB after Aghanim\'s',
        analysis: 'You learned Primal Roar at 7:28 (level 6), maxed Wild Axes and Summon Razorback by 14:53 (level 10), and upgraded Roar at 18:42 and 30:27. On items, skipping both Blink Dagger and Black King Bar left you without instant reach or stun protection in late teamfights.',
        evidence: [
          { refs: ['skill_build:beastmaster'], fact: 'Learned Primal Roar at 7:28 (level 6), maxed Wild Axes and Summon Razorback by 14:53 (level 10), and upgraded Roar at 18:42 and 30:27.' },
          { refs: ['pro_items:beastmaster'], fact: `In ${PRO_BM.games} professional games the share with Blink Dagger is ${proShare('blink')} and with Black King Bar ${proShare('black_king_bar')}; you never held either.` },
        ],
      },
    ],
    game_plan: {
      main_reason: 'team_play',
      why: 'You were at nearly every fight, yet the 6 fights your team came out ahead in brought 1 building: the team did not turn fights into towers, and that is not on you alone.',
      evidence: [
        { refs: ['tempo:beastmaster'], fact: 'Of the 16 fights your team lost fewer heroes in 6; a building followed within two minutes only after the one at 22:57.' },
        { refs: ['window:beastmaster:2'], fact: 'From 19:00 to 29:00 your team was ahead, by 3565 at most (25:00); it took 2 buildings in that time and the enemy 3.' },
        { refs: ['phase:beastmaster:3'], fact: 'From 20:00 to 30:00 the enemy took 3 towers (20:02, 24:28, 25:59) and your team 1, at 25:05.' },
      ],
    },
    next_game_focus: {
      check_domain: 'fight_positioning_and_spells',
      title: 'Hold Primal Roar for the core with Black King Bar',
      cue: 'Their core turns on Black King Bar and walks in',
      action: 'Roar her and nobody else, even through the immunity',
      why: 'At 27:27 you roared into her Black King Bar and she was still stunned 3.4 seconds; she died at 27:38.',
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
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: 'На 27:27 вы дали ульт в её Black King Bar, оглушение длилось 3.4 с, и она погибла на 27:38.' },
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'Когда она нажала BKB на 30:34, ульт был на перезарядке — в 30:25 он ушёл в Necrophos.' },
          { refs: ['death:beastmaster:9'], fact: 'На 36:05 вы погибли с 2915 HP в цепочке контроля с готовым Primal Roar.' },
          { refs: ['timeline:1805-1860'], fact: 'В драке с 30:26 по 30:48 Phantom Assassin нанесла 8524 урона героям.' },
        ],
        fix: 'Когда у вражеского керри есть Black King Bar, держите Primal Roar только для неё — применяйте даже поверх BKB.',
      },
      {
        title: 'Нет ни Blink Dagger, ни Black King Bar',
        claim: 'Два самых популярных предмета про-игроков на Beastmaster: вы не купили ни один из них.',
        evidence: [{ refs: ['pro_items:beastmaster'], fact: `В ${PRO_BM.games} про-матчах доля Blink Dagger составляет ${proShare('blink')}, а Black King Bar — ${proShare('black_king_bar')}; у вас не было ни одного.` }],
        fix: 'Сразу после Aghanim\'s Scepter покупайте Blink Dagger или Black King Bar.',
      },
    ],
    chapters: [
      {
        topic: 'draft',
        title: 'Ваш ульт — единственный контроль сквозь BKB',
        analysis: 'Против Phantom Assassin, Necrophos и Axe именно Primal Roar является единственным надёжным контролем команды сквозь невосприимчивость к эффектам.',
        evidence: [
          { refs: ['draft:beastmaster'], fact: 'Ваш состав: Sven, Beastmaster, Undying, Skywrath Mage и Dark Willow против Axe, Phantom Assassin, Necrophos, Venomancer и Mirana.' },
        ],
      },
      {
        topic: 'game_plan',
        title: 'Давить башни в мидгейм-окне и держать ульт под PA',
        analysis: 'Команда вела с 19:00 по 29:00 (пик 3565 на 25:00), а Phantom Assassin купила Black King Bar на 21:29. Оптимальный план за Beastmaster здесь — конвертировать выигранные драки в башни и приберегать Primal Roar строго под выход PA.',
        evidence: [
          { refs: ['window:beastmaster:2'], fact: 'С 19:00 по 29:00 ваша команда вела (пик 3565 на 25:00), а Phantom Assassin собрала Black King Bar на 21:29.' },
        ],
      },
      {
        topic: 'laning',
        title: 'Плотное давление на нижней линии и 4 ранние смерти',
        analysis: 'До 10:00 вы провели 445 секунд на линии и пережили 2 вражеских смещения (Necrophos и Mirana), но погибли 4 раза (0:47, 2:51, 6:13, 8:27).',
        evidence: [
          { refs: ['lane:beastmaster'], fact: '4 смерти до 10:00 (0:47, 2:51, 6:13, 8:27) и 2 вражеских смещения.' },
        ],
      },
      {
        topic: 'midgame',
        title: 'Полная явка, но выбор цели на 30:26 решил исход',
        analysis: 'Вы участвовали во всех 16 драках, но в переломном файте с 30:26 по 30:48 ульт ушёл в Necrophos на 30:25, и под BKB на 30:34 Phantom Assassin нанесла 8524 урона.',
        evidence: [
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'Когда она нажала BKB на 30:34, ульт был на перезарядке — в 30:25 он ушёл в Necrophos.' },
          { refs: ['timeline:1805-1860'], fact: 'В драке с 30:26 по 30:48 Phantom Assassin нанесла 8524 урона героям.' },
        ],
      },
      {
        topic: 'vision_and_macro',
        title: 'Окно перевеса с 19:00 по 29:00 не перешло в башни',
        analysis: 'Команда вела с 19:00 по 29:00 (пик 3565 на 25:00), но снесла 2 постройки против 3 у соперника; из 6 выигранных драк постройка пала только после драки на 22:57. В реплее нет списка вардов, а ключевой пробел был в командной реализации драк.',
        evidence: [
          { refs: ['window:beastmaster:2'], fact: 'С 19:00 по 29:00 ваша команда вела (пик 3565 на 25:00), но снесла 2 постройки против 3 у врага.' },
          { refs: ['tempo:beastmaster'], fact: 'Из 16 драк ваша команда потеряла меньше героев в 6; постройка в течение двух минут пала лишь после драки на 22:57.' },
        ],
      },
      {
        topic: 'skills_and_items',
        title: 'Чёткая раскачка, но после Aghanim\'s не хватило Blink или BKB',
        analysis: 'На 7:28 вы выучили Primal Roar, к 14:53 довели Wild Axes и Summon Razorback до максимума, а ульт улучшали вовремя на 18:42 и 30:27. По предметам не хватило Blink Dagger или Black King Bar для надёжной инициации и защиты.',
        evidence: [
          { refs: ['skill_build:beastmaster'], fact: 'Primal Roar на 7:28, максимум Wild Axes и Summon Razorback к 14:53, улучшения ульта на 18:42 и 30:27.' },
          { refs: ['pro_items:beastmaster'], fact: `В ${PRO_BM.games} про-матчах доля Blink Dagger составляет ${proShare('blink')}, а Black King Bar — ${proShare('black_king_bar')}; у вас не было ни одного.` },
        ],
      },
    ],
    game_plan: {
      main_reason: 'team_play',
      why: 'Вы были почти в каждой драке, но 6 выигранных драк принесли только 1 постройку: команда не конвертировала драки в башни, и это не только ваша вина.',
      evidence: [
        { refs: ['tempo:beastmaster'], fact: 'Из 16 драк ваша команда потеряла меньше героев в 6; постройка в течение двух минут пала лишь после драки на 22:57.' },
        { refs: ['window:beastmaster:2'], fact: 'С 19:00 по 29:00 ваша команда вела (пик 3565 на 25:00), но снесла 2 постройки против 3 у врага.' },
        { refs: ['phase:beastmaster:3'], fact: 'С 20:00 по 30:00 враги снесли 3 башни (20:02, 24:28, 25:59), а ваша команда 1 на 25:05.' },
      ],
    },
    next_game_focus: {
      check_domain: 'fight_positioning_and_spells',
      title: 'Primal Roar — только в кор с Black King Bar',
      cue: 'Их кор включает Black King Bar и заходит в драку',
      action: 'Давайте ульт в неё и ни в кого другого, даже сквозь иммунитет',
      why: 'На 27:27 вы дали ульт в её Black King Bar, оглушение длилось 3.4 с, и она погибла на 27:38.',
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
        evidence: [
          { refs: ['cast:beastmaster:primal_roar:6'], fact: 'Al 27:27 lanzaste tu definitiva sobre su Black King Bar, el aturdimiento duró 3.4 s y murió al 27:38.' },
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'Cuando activó BKB al 30:34 tu definitiva estaba en recarga: al 30:25 la usaste en Necrophos.' },
          { refs: ['death:beastmaster:9'], fact: 'Al 36:05 moriste con 2915 de vida bajo cadena de control y con Primal Roar listo.' },
          { refs: ['timeline:1805-1860'], fact: 'En la pelea del 30:26 al 30:48, Phantom Assassin infligió 8524 de daño a héroes.' },
        ],
        fix: 'Cuando el carry enemigo tenga Black King Bar, guarda Primal Roar exclusivamente para ella — úsalo incluso a través de la inmunidad.',
      },
      {
        title: 'Sin Blink Dagger ni Black King Bar',
        claim: 'Son los dos objetos más armados por profesionales en Beastmaster y no compraste ninguno.',
        evidence: [{ refs: ['pro_items:beastmaster'], fact: `En ${PRO_BM.games} partidas profesionales, Blink Dagger aparece en ${proShare('blink')} y Black King Bar en ${proShare('black_king_bar')}; no armaste ninguno.` }],
        fix: 'Inmediatamente después de Aghanim\'s Scepter, compra Blink Dagger o Black King Bar.',
      },
    ],
    chapters: [
      {
        topic: 'draft',
        title: 'Tu definitiva era el único control a través de BKB',
        analysis: 'Contra Phantom Assassin, Necrophos y Axe, Primal Roar era la única herramienta fiable de tu equipo para atravesar la inmunidad a efectos negativos.',
        evidence: [
          { refs: ['draft:beastmaster'], fact: 'Tu equipo: Sven, Beastmaster, Undying, Skywrath Mage y Dark Willow contra Axe, Phantom Assassin, Necrophos, Venomancer y Mirana.' },
        ],
      },
      {
        topic: 'game_plan',
        title: 'Presionar torres en la ventana media y guardar el roar para PA',
        analysis: 'Tu equipo lideró del 19:00 al 29:00 (pico de 3565 al 25:00) y Phantom Assassin completó Black King Bar al 21:29. El plan ganador de Beastmaster era convertir las peleas ganadas en torres y reservar Primal Roar para la entrada de PA.',
        evidence: [
          { refs: ['window:beastmaster:2'], fact: 'Del 19:00 al 29:00 tu equipo estuvo por delante (pico de 3565 al 25:00) y Phantom Assassin completó Black King Bar al 21:29.' },
        ],
      },
      {
        topic: 'laning',
        title: 'Mucha presión en línea inferior y 4 muertes tempranas',
        analysis: 'Antes del 10:00 pasaste 445 segundos en línea y enfrentaste 2 rotaciones enemigas (Necrophos y Mirana), pero moriste 4 veces (0:47, 2:51, 6:13, 8:27).',
        evidence: [
          { refs: ['lane:beastmaster'], fact: '4 muertes antes del 10:00 (0:47, 2:51, 6:13, 8:27) y 2 rotaciones enemigas.' },
        ],
      },
      {
        topic: 'midgame',
        title: 'Asistencia total, pero la elección de objetivo al 30:26 decidió el giro',
        analysis: 'Participaste en las 16 peleas, pero en el choque decisivo del 30:26 al 30:48 la definitiva se fue en Necrophos al 30:25 y Phantom Assassin hizo 8524 de daño durante su BKB al 30:34.',
        evidence: [
          { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: 'Cuando activó BKB al 30:34 tu definitiva estaba en recarga: al 30:25 la usaste en Necrophos.' },
          { refs: ['timeline:1805-1860'], fact: 'En la pelea del 30:26 al 30:48, Phantom Assassin infligió 8524 de daño a héroes.' },
        ],
      },
      {
        topic: 'vision_and_macro',
        title: 'La ventaja del 19:00 al 29:00 no se convirtió en torres',
        analysis: 'Tu equipo lideró del 19:00 al 29:00 (pico de 3565 al 25:00), pero tiró 2 estructuras frente a 3 rivales; de 6 peleas ganadas, solo tras la del 22:57 cayó una estructura. La repetición no lista wards y la brecha estuvo en concretar objetivos.',
        evidence: [
          { refs: ['window:beastmaster:2'], fact: 'Del 19:00 al 29:00 tu equipo lideró (pico de 3565 al 25:00), pero tiró 2 estructuras frente a 3 del enemigo.' },
          { refs: ['tempo:beastmaster'], fact: 'De 16 peleas, tu equipo perdió menos héroes en 6; solo tras la pelea del 22:57 cayó una estructura en los dos minutos siguientes.' },
        ],
      },
      {
        topic: 'skills_and_items',
        title: 'Buen orden de habilidades, pero faltó Blink o BKB tras Aghanim\'s',
        analysis: 'Subiste Primal Roar al 7:28, maximizaste Wild Axes y Summon Razorback para el 14:53 y mejoraste la definitiva a tiempo al 18:42 y 30:27. En objetos faltó Blink Dagger o Black King Bar para iniciar y sobrevivir.',
        evidence: [
          { refs: ['skill_build:beastmaster'], fact: 'Primal Roar al 7:28, Wild Axes y Summon Razorback al máximo para el 14:53 y mejoras de definitiva al 18:42 y 30:27.' },
          { refs: ['pro_items:beastmaster'], fact: `En ${PRO_BM.games} partidas profesionales, Blink Dagger aparece en ${proShare('blink')} y Black King Bar en ${proShare('black_king_bar')}; no armaste ninguno.` },
        ],
      },
    ],
    game_plan: {
      main_reason: 'team_play',
      why: 'Estuviste en casi todas las peleas, pero 6 peleas ganadas solo produjeron 1 estructura: el equipo no convirtió las peleas en torres y no fue solo culpa tuya.',
      evidence: [
        { refs: ['tempo:beastmaster'], fact: 'De 16 peleas, tu equipo perdió menos héroes en 6; solo tras la pelea del 22:57 cayó una estructura en los dos minutos siguientes.' },
        { refs: ['window:beastmaster:2'], fact: 'Del 19:00 al 29:00 tu equipo lideró (pico de 3565 al 25:00), pero tiró 2 estructuras frente a 3 del enemigo.' },
        { refs: ['phase:beastmaster:3'], fact: 'Del 20:00 al 30:00 el enemigo tiró 3 torres (20:02, 24:28, 25:59) y tu equipo 1 al 25:05.' },
      ],
    },
    next_game_focus: {
      check_domain: 'fight_positioning_and_spells',
      title: 'Guarda Primal Roar para el core con Black King Bar',
      cue: 'Su core activa Black King Bar y entra a pelear',
      action: 'Lanza Primal Roar sobre ella y nadie más, incluso a través de la inmunidad',
      why: 'Al 27:27 lanzaste tu definitiva sobre su Black King Bar, el aturdimiento duró 3.4 s y murió al 27:38.',
    },
    blind_spots: ['La repetición no tiene niebla de guerra: no es posible saber si la veías en ese momento.'],
  },
};
/** The scripted reading against a named plan: every time and number is in window_report or tempo_report. */
export const MOCK_AGAINST = {
  zh: '你的打法贴合这个思路：16 波团战你到场 16 波，18:45 和 19:46 两座外塔你都打了。但窗口只开了 19:00 到 29:00，这段时间你们拆了 2 座建筑、对面拆了 3 座；幻影刺客 21:29 出了黑皇杖，就在这段领先之内。断在队伍没有把领先换成塔，不在你。',
  en: 'Your play fit the plan: you were at 16 of the 16 fights and hit both outer towers that fell at 18:45 and 19:46. But the window ran only from 19:00 to 29:00, and in it your team took 2 buildings and the enemy 3; Phantom Assassin finished Black King Bar at 21:29, inside that lead. It broke on the team not turning the lead into towers, not on you.',
  ru: 'Ваша игра соответствовала плану: вы были в 16 из 16 драк и били обе внешние башни, павшие на 18:45 и 19:46. Но окно длилось лишь с 19:00 по 29:00, за него вы снесли 2 постройки, а враги 3; Phantom Assassin собрала Black King Bar на 21:29 внутри этого преимущества. План сломался на реализации командного преимущества в башни, не на вас.',
  es: 'Tu juego encajó con el plan: estuviste en 16 de las 16 peleas y golpeaste ambas torres exteriores que cayeron al 18:45 y 19:46. Pero la ventana solo duró del 19:00 al 29:00, donde tu equipo tiró 2 estructuras y el enemigo 3; Phantom Assassin terminó Black King Bar al 21:29 dentro de esa ventaja. Se rompió en no convertir la ventaja en torres como equipo, no en ti.',
};
export const MOCK_ANSWER = {
  zh: '36:05 那次最不应该：你满血 2915，咆哮就绪，被先手后一个技能都没按出来。\n\n下次看到斧王靠近，先把咆哮交给离你最近的威胁。',
  en: 'The one at 36:05: you were on 2915 health with the roar ready, and never got a spell off after the initiation.\n\nNext time Axe closes in, spend the roar on the nearest threat first.',
  ru: 'Смерть на 36:05: у вас было 2915 HP и готовый Primal Roar, но после инициации вы не нажали ни одной способности.\n\nВ следующий раз, когда Axe сближается, сразу отдавайте ульт в ближайшую угрозу.',
  es: 'La muerte del 36:05: tenías 2915 de vida y Primal Roar listo, pero no llegaste a usar ninguna habilidad tras la iniciación.\n\nLa próxima vez que Axe se acerque, usa Primal Roar sobre la amenaza más cercana primero.',
};
/** The answer to "my plan was …": every number is in tempo_report for the player. */
export const MOCK_PLAN_ANSWER = {
  zh: '打法和思路大体一致：16 波团战你到场 16 波，你们在 18:07 到 19:46 拆了 3 座外塔。\n\n没打成主要不在你：你们少死人的 6 波团里，只有 22:57 那一波之后拆到了建筑。',
  en: 'Your play mostly fit the plan: you were at 16 of the 16 fights, and your team took 3 outer towers from 18:07 to 19:46.\n\nWhere it failed was mostly not you: of the 6 fights your team came out ahead in, a building followed only the one at 22:57.',
  ru: 'Ваша игра в целом соответствовала плану: вы были в 16 из 16 драк, а команда снесла 3 внешние башни с 18:07 по 19:46.\n\nПровал был в основном не на вас: из 6 выигранных драк постройка пала только после драки на 22:57.',
  es: 'Tu juego encajó en general con el plan: estuviste en 16 de las 16 peleas y tu equipo tiró 3 torres exteriores del 18:07 al 19:46.\n\nDonde falló casi no fue tu culpa: de las 6 peleas en las que tu equipo salió por delante, solo cayó una estructura tras la del 22:57.',
};

/** A "model" that asks for the same lookups every time, then submits the canned review / answers the question. */
async function complete({ system, messages, tools }) {
  // Handle trilingual translation call cleanly without delay so switching languages in E2E is instant.
  if (tools.length === 0 && system.includes('Dota 2 coaching translator')) {
    const req = JSON.parse(messages[0]?.content ?? '{}');
    const stated = Boolean(req?.review?.game_plan?.against_your_plan);
    const pack = (l) => {
      const base = MOCK_REVIEW[l];
      return {
        verdict: base.verdict,
        highlights: base.highlights.map((h) => ({ title: h.title, detail: h.detail, ...(h.headline ? { headline: h.headline } : {}), ...(h.evidence?.length ? { evidence: h.evidence.map((e) => e.fact) } : {}) })),
        findings: base.findings.map((f) => ({ title: f.title, claim: f.claim, ...(f.headline ? { headline: f.headline } : {}), evidence: f.evidence.map((e) => e.fact), fix: f.fix })),
        chapters: base.chapters.map((c) => ({ title: c.title, analysis: c.analysis, evidence: c.evidence.map((e) => e.fact) })),
        blind_spots: base.blind_spots,
        ...(base.next_game_focus ? { next_game_focus: { title: base.next_game_focus.title, cue: base.next_game_focus.cue, action: base.next_game_focus.action, why: base.next_game_focus.why } } : {}),
        game_plan: {
          ...(stated ? { against_your_plan: MOCK_AGAINST[l] } : {}),
          why: base.game_plan.why,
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
      return { toolCalls: [
        call('match_overview', {}, 'a'),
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
      ] };
    }
    // A review for a plan the player named reads the game against it.
    const stated = /their plan this game was to/.test(messages[0]?.content ?? '');
    const review = stated ? { ...MOCK_REVIEW[lang], game_plan: { ...MOCK_REVIEW[lang].game_plan, against_your_plan: MOCK_AGAINST[lang] } } : MOCK_REVIEW[lang];
    return { toolCalls: [call('submit_review', review, 's')] };
  }
  // A question about the player's plan is answered from the tempo of the game, like the real coach is told to.
  const asked = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const plan = /思路|my plan|мой план/i.test(asked);
  if (last.role === 'tool') return { text: (plan ? MOCK_PLAN_ANSWER : MOCK_ANSWER)[lang] };
  if (plan) return { toolCalls: [call('economy_and_tempo', { hero: 'beastmaster', sections: ['tempo'] }, 'p'), call('draft_and_timing', { hero: 'beastmaster' }, 'r')] };
  return { toolCalls: [call('death_context', { hero: 'beastmaster', index: 9 }, 'q')] };
}

export function createMockAgent({ root, resolveClientIp, extraMatches = null, mapError = null }) {
  const fixture = gunzipSync(readFileSync(path.join(root, 'packages/review-engine/test/fixtures/trace-9100904020.json.gz')));
  const scoreboard = JSON.parse(readFileSync(path.join(root, 'src/fixtures/agent/match9100904020.scoreboard.json'), 'utf8'));
  const traceFor = (id) => gzipSync(JSON.stringify({ ...JSON.parse(fixture.toString()), match_id: id }));
  const objects = new Map([[`${AGENT_MATCH}.trace.json.gz`, traceFor(AGENT_MATCH)]]);
  const blobs = { get: async (key) => objects.get(key) ?? null, put: async (key, body) => { objects.set(key, body); } };
  const traces = createTraceStore(blobs, { keep: 6 });
  const knows = (id) => Number(id) === AGENT_MATCH || Number(id) === AGENT_GONE || isFreshId(id);
  /** The scoreboard of the fixture game, under whichever of the mock ids was asked for. */
  const getMatchDetail = async (id) => {
    if (knows(id)) return { ...structuredClone(scoreboard), match_id: Number(id) };
    const extra = extraMatches?.get(Number(id));
    if (extra) return structuredClone(extra);
    throw Object.assign(new Error('HTTP 404'), { status: 404, upstream: 'opendota' });
  };
  const pipeline = {
    async run(id, { onStage = () => {} } = {}) {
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
  const router = createAgentRouter({
    service: createAgentService({ traces, pipeline, complete, model: 'mock', docs: createJsonStore(blobs), feedback, getMatchDetail }),
    getMatchDetail,
    ...(mapError ? { mapError } : {}),
    resolveClientIp, readLimiter: noLimit, reviewLimiter: noLimit, chatLimiter: noLimit, parseLimiter: noLimit, parseDailyMax: 1e9,
  });
  return { router, getMatchDetail, knows };
}
