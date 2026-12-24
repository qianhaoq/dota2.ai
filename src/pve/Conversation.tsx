import React, { useEffect, useRef, useState } from 'react';
import { useLang } from '../coach/ui';
import { useCoachPreferences } from '../coach/coachStore';
import { narrateToolStep } from '../../lib/agent/coachPersona.js';
import { ByokKeyBar } from '../coach/OwnModel';
import { AgentApiError, type AdvisorEvidence, type ToolStep } from '../agent/api';
import { askOnSurface } from '../agent/advisorClient';
import { CoachReply, CoachSource } from './CoachReply';
import { combat, counters, defense, encounters, rooms, type AttackTopic } from './combat';
import { choicesFor, clearsFor, drillFor, drills, exchange, heroDrillsFor, heroes, inrun, labels, moveKeys, n5Meta, tactics, timeOf, type Move } from './guide';
import { DEFAULT_EXCHANGE_POINTS, POINT_PRESETS, type PointChoice } from './InRunHub';
import { Icon, T, words } from './ui';
import type { Hero, Run } from './api';
import { useRunsAccount } from './runsStore';
import { useUserState } from '../user/userStore';

const C = {
  room: words('How do I play this room and what should I watch for?', '这关怎么打，有哪些容易踩的坑？', 'Как пройти этот этап и чего опасаться?', '¿Cómo paso esta sala y qué peligros hay?'),
  vs: words('How do I survive this attack? Which item should I delay for a save?', '这招怎么扛，保命装应该替掉或推迟哪件？', 'Как пережить эту атаку и покупку чего отложить ради защиты?', '¿Cómo sobrevivo a este golpe y qué compra aplazo para defenderme?'),
  points: words('How should I allocate these points before the run, and why?', '局外这些点数优先投哪几格？为什么？', 'Куда вложить эти очки перед забегом и почему?', '¿Cómo distribuyo estos puntos antes de jugar y por qué?'),
  tier: words('How do I play this hero? How hard is it?', '这个英雄怎么打？上手难吗？', 'Как играть за этого героя? Насколько это сложно?', '¿Cómo juego con este héroe? ¿Qué tan difícil es?'),
  order: words('How did a winning team level and shop?', '有通关局的加点和出装顺序吗？', 'Какими были прокачка и покупки в победном забеге?', '¿Qué se mejoró y compró en una victoria?'),
  apply: words('What should I click first, which skill do I save and when can I attack again?', '第一下点哪儿、留哪个技能、什么时候能打回去？', 'Куда нажать сначала, какое умение сохранить и когда снова бить?', '¿Dónde hago clic, qué habilidad guardo y cuándo vuelvo a atacar?'),
  compare: words('Which of these souvenirs would you take for N5? How should I adapt my build?', '这几件纪念品打 N5 怎么选？拿到后技能和出装怎么调整？', 'Какой из этих сувениров взять на N5? Как изменить прокачку и сборку?', '¿Cuál de estos recuerdos elegirías para N5? ¿Cómo adapto las habilidades y los objetos?'),
  faq: words('Quick answers', '速查问答', 'Быстрые ответы', 'Respuestas rápidas'),
  first: words('Which souvenir should I start with?', '开局选哪个纪念品？', 'Какой сувенир взять первым?', '¿Con qué recuerdo empiezo?'),
  pivot: words('What if I miss my first choice?', '没刷到首选怎么办？', 'Что взять вместо него?', '¿Y si no aparece mi primera opción?'),
  final: words('How do I survive the second health bar?', '第二条血怎么活下来？', 'Как пережить вторую фазу?', '¿Cómo sobrevivo a la segunda barra?'),
  buy: words('What should I build?', '装备先做什么？', 'Что собрать?', '¿Qué objetos compro?'),
  ask: words('Ask the event coach', '问活动教练', 'Спросить тренера', 'Pregunta al entrenador'),
  question: words('Describe your choices, squad or boss problem…', '说说你刷到的纪念品、阵容，或卡在哪一招…', 'Опиши сувениры, команду или атаку босса…', 'Describe tus recuerdos, equipo o el ataque que te cuesta…'),
  follow: words('Ask a follow-up…', '继续追问…', 'Задать ещё вопрос…', 'Sigue preguntando…'),
  review: words('Review this run', '复盘这局', 'Разобрать забег', 'Analizar partida'),
  prompt: words('What should I change on my next N5 attempt with this hero?', '结合这局，我用这个英雄再打 N5，最值得调整什么？', 'Что изменить в следующем забеге на N5 этим героем?', '¿Qué cambio me conviene hacer en el próximo intento de N5 con este héroe?'),
  reset: words('Clear chat', '清空对话', 'Очистить чат', 'Borrar chat'),
  thinking: words('Checking the guide and available records…', '正在对照攻略和已有记录…', 'Сопоставляю гайд с записями…', 'Consultando la guía y los registros…'),
  guide: words('Guide', '攻略建议', 'Гайд', 'Guía'),
  match: words('Match', '对局记录', 'Матч', 'Registro'),
  community: words('Community log', '社区记录', 'Данные сообщества', 'Comunidad'),
  reported: words('Self-reported', '玩家自述', 'С твоих слов', 'Tu relato'),
  sample: words('Sample', '社区样本', 'Выборка', 'Muestra'),
  refs: words('What this is based on', '查看依据', 'Основания', 'Ver referencias'),
  noModel: words('The AI coach is unavailable. You can still use the guide and quick answers.', 'AI 教练暂时不可用，仍可查看攻略和速查问答。', 'ИИ-тренер недоступен. Гайд и быстрые ответы доступны.', 'El entrenador de IA no está disponible. Puedes ver la guía y las respuestas rápidas.'),
  mismatch: words('Select a hero who played in this match.', '请从这局的四名英雄中选择。', 'Выбери участника этого матча.', 'Elige un héroe de esta partida.'),
  key: words('Check your DeepSeek key and balance or remove the key to use the site model.', '请检查 DeepSeek 密钥、余额及服务状态，或移除密钥使用站点模型。', 'Проверь ключ и баланс DeepSeek или убери ключ для использования модели сайта.', 'Revisa tu clave y saldo de DeepSeek o quita la clave para usar el modelo del sitio.'),
  unsupported: words('The answer could not be verified. Try a more specific question.', '这次回答未能通过核验。可以换一个更具体的问题重试。', 'Ответ не удалось проверить. Попробуй задать более точный вопрос.', 'No se pudo verificar la respuesta. Prueba con una pregunta más concreta.'),
  failed: words('Could not complete this turn. Check the match or try again.', '本次回答未完成，请检查对局信息或重试。', 'Не удалось получить ответ. Проверь матч или повтори попытку.', 'No se pudo responder. Revisa la partida o vuelve a intentarlo.'),
  privacy: words('Omit names, Steam IDs and account details.', '请勿填写姓名、Steam ID 或账号信息。', 'Не указывай имя, Steam ID и личные данные.', 'Omite nombres, Steam ID y datos de cuenta.'),
  squad: words('Teammates (optional, up to 3)', '队友阵容（可选，最多 3 位）', 'Союзники (до 3, необязательно)', 'Compañeros (opcional, hasta 3)'),
  squadPrompt: words('How should our squad split roles, wave clear, saves and souvenirs for N5?', '我们这套阵容打 N5 怎么分工清场、保命、救箱子和选纪念品？', 'Как нашей команде распределить роли, зачистку, спасения и сувениры на N5?', '¿Cómo debería repartir roles, limpieza, salvadas y recuerdos este equipo para N5?'),
  clearSquad: words('Clear teammates', '清空队友', 'Сбросить союзников', 'Quitar compañeros'),
  checking: words('Checking', '查阅', 'Проверка', 'Consultando'),
  chipsLabel: words('Quick questions', '一键诊断提问', 'Быстрые вопросы', 'Preguntas rápidas'),
  chipMine: words('My record with this hero', '我这个英雄的战绩', 'Мои забеги этим героем', 'Mi historial con este héroe'),
  chipMineQ: words(
    'Look at my own runs with this hero: how many have I played and won, where do my latest runs end, and what should I change first?',
    '看看我自己用这个英雄的对局记录：打了几把、赢了几把，最近几把都打到哪里输的，我最该先改什么？',
    'Посмотри мои забеги этим героем: сколько сыграно и выиграно, где заканчиваются последние и что менять первым?',
    'Mira mis partidas con este héroe: cuántas he jugado y ganado, dónde terminan las últimas y qué debo cambiar primero.',
  ),
  chipNext: words('Which hero next?', '还没通关的先打哪个', 'Кого проходить следующим?', '¿Qué héroe sigue?'),
  chipNextQ: words(
    'Look at my N5 checklist: which heroes have I not marked yet, and which one should I take on next, and why?',
    '看看我的 N5 清单：还有哪些英雄没标记，下一个该打哪个，为什么？',
    'Посмотри мой список N5: какие герои ещё не отмечены и кого проходить следующим — и почему?',
    'Mira mi lista de N5: ¿qué héroes me faltan por marcar y cuál debería intentar ahora, y por qué?',
  ),
  chipBreakthrough: words('0→1 clear plan', '0→1 卡关突破路线', 'План первого прохождения', 'Plan 0→1 para pasar N5'),
  chipBreakthroughQ: words('I keep getting stuck in Midway of Madness. Give me a concrete 0-to-1 plan: easiest 4-hero starter squad, opening souvenirs, personal saves, and how to beat the boss that wipes me.', '我一直卡在迷乱奇境打不过，请给我一套最稳的 0 到 1 突破路线：最易上手的 4 人入门阵容、当前英雄开局纪念品与保命装、以及通关最关键的生存要点。', 'Я застрял в «Балагане безумия». Дай чёткий план с 0 до 1: самый простой отряд из 4 героев, стартовые сувениры, сейв-предметы и главные правила выживания.', 'Me quedo atascado en el Circo de la Locura. Dame un plan 0→1: escuadrón inicial más fácil de 4 héroes, recuerdos iniciales, objetos defensivos y claves de supervivencia.'),
  chipPlaybook: words('Real N5 items & skills', 'N5 真实出装与加点', 'Предметы и прокачка N5', 'Objetos y habilidades N5'),
  chipPlaybookQ: words('Using real N5 telemetry for this hero, break down the highest win-rate opening souvenirs, top endgame items (including Shard/Scepter), skill leveling order, socket augment priorities, and lifesteal pool traps.', '基于这个英雄的真实 N5 对局数据，帮我拆解高胜率开局纪念品、核心终局出装（含魔晶/神杖）、主加技能顺序、强化插孔重点和吸血装池子注意事项。', 'По реальным данным N5 этого героя разбери лучшие стартовые сувениры, итоговые предметы (включая Shard/Scepter), прокачку, усиления в гнёздах и ловушки пула вампиризма.', 'Con los datos reales de N5 de este héroe, detalla los mejores recuerdos iniciales, objetos finales (Fragmento/Cetro), orden de habilidades, mejoras de engarce y avisos de robo de vida.'),
  chipHeroPlan: words('Hero N5 build', '当前英雄 N5 路线', 'Билд героя на N5', 'Ruta N5 del héroe'),
  chipHeroPlanQ: words('How do I clear N5 with this hero? Give the opening souvenir, item order, antique recipe, personal save, and Finale role.', '用这个英雄打通 N5，开局纪念品、出装顺序、古董合成、保命装和终场分工怎么安排？', 'Как пройти N5 этим героем? Назови стартовый сувенир, порядок предметов, рецепт антиквариата, сейв и роль в финале.', '¿Cómo paso N5 con este héroe? Indica recuerdo inicial, orden de objetos, receta de reliquia, defensa personal y rol en el final.'),
  chipInRun: words('NPCs & socket tools', '局内 NPC 与强化工具', 'NPC и инструменты', 'NPC y herramientas'),
  chipInRunQ: words('For this hero on N5, how should I spend Augment Socket Tools (Upgrader 1,500g, Extractor 500g, Duplicator 3,125g, Cleanser 625g), avoid Item Augment traps (0% Common Amp, Legendary-only Extra Charge), and pick the best Quest/Backstage NPC offers?', '这个英雄打 N5 时，4 种强化工具（升级器/提取器/复制器/净化器）和装备级强化陷阱（白装强化增幅 0%、仅传说额外充能 +1）怎么规划，15 位任务/后台 NPC 哪些必拿哪些该跳？', 'Для этого героя на N5: как тратить инструменты гнёзд (1500/500/3125/625), избежать ловушек усилений предметов и что выбирать у квестовых и закулисных NPC?', 'Para este héroe en N5, ¿cómo priorizo las herramientas de engarce (1500/500/3125/625), evito las trampas de mejoras de objeto y qué elijo en los NPC?'),
  chipAntiSynergy: words('Souvenir trap audit', '纪念品负协同避坑', 'Проверка анти-синергий', 'Trampas de recuerdos'),
  chipAntiSynergyQ: words('Check my hero’s souvenir pool and drops for fatal anti-synergies (like Gorgon’s Gem + Nothl Spear, Gorgon’s Gem + Phoenix Ash, Fragile Egg, Hexed Bargain, and Gatling Core on Encore) and tell me how to recover if picked.', '帮我排查当前英雄纪念品池与掉落里的致命负协同与陷阱（如蛇发女妖宝石+虚无之矛、凤凰余烬、易碎蛋、诅咒交易、安可期加特林核心等），以及误拿后如何止损。', 'Проверь пул сувениров и выпавшие варианты на фатальные анти-синергии (Gorgon’s Gem + Nothl Spear, Phoenix Ash, Хрупкое яйцо, Проклятая сделка, Gatling Core на «На бис») и как это исправить.', 'Audita los recuerdos de este héroe contra antisinergias letales (Gema de la Gorgona + Lanza de Nothl, Ceniza de Fénix, Huevo frágil, Pacto maldito y Núcleo Multicañón en Bis) y cómo remediarlas.'),
  chipEarlyBoss: words('Act I–II boss survival', '前两幕首领防暴毙', 'Выживание на боссах актов I–II', 'Sobrevivir a jefes Acto I–II'),
  chipEarlyBossQ: words('Which Act I and Act II boss attacks deal the highest burst and which save item stops them?', '第一、二幕首领哪些高伤技能最容易暴毙，分别该交什么保命装怎么躲？', 'Какие атаки боссов I и II актов наносят больше всего урона и каким сейвом их контрить?', '¿Qué ataques de los jefes del Acto I y II hacen más daño y con qué objeto defensivo se contrarrestan?'),
  chipEncore: words('Cogliacci & Encore', '木偶王与安可要点', 'Кольяччи и «На бис»', 'Cogliacci y Bis'),
  chipEncoreQ: words('What causes most wipes on Cogliacci Grand Finale and Encore, and how should this hero react?', '打木偶王终场和安可最容易团灭的机制是什么，这个英雄具体怎么应对？', 'Из-за каких механик чаще всего гибнут на Кольяччи и «На бис», и как действовать этим героем?', '¿Qué mecánicas causan más derrotas en Cogliacci y Bis, y cómo debe reaccionar este héroe?'),
  revFull: words('Full replay audit', '全面复盘本场', 'Полный разбор матча', 'Análisis completo'),
  revDeaths: words('Deaths & ready saves', '死亡与未交保命装审计', 'Смерти и неиспользованные сейвы', 'Muertes y defensas sin usar'),
  revDeathsQ: words('Audit every death in this run: what killed me, what damage type was it, and where did I die with a defensive save off cooldown?', '逐条排查我本场每次阵亡：是被什么伤害类型击杀的，哪些时候保命装已经转好却没按？', 'Разбери каждую мою смерть в этом забеге: от какого типа урона я погиб и где умер с готовым сейвом?', 'Audita cada muerte de esta partida: qué me mató, qué tipo de daño fue y dónde morí con una defensa lista sin usar.'),
  revTeam: words('4-hero team & penalties', '4 人全队与惩罚词条审计', 'Аудит отряда и штрафов', 'Auditoría de equipo y penalizaciones'),
  revTeamQ: words('Audit all 4 players in this replay: boss damage shares, deaths, empty sockets, eldritch penalties, and what held the squad back.', '审计本场 4 名队友的首领伤害占比、死亡次数、空插孔和诡异惩罚词条，找出全队最主要的卡点。', 'Разбери всех 4 игроков из реплея: доли урона по боссам, смерти, пустые гнёзда, жуткие штрафы и главное слабое место команды.', 'Audita a los 4 jugadores del replay: porcentaje de daño al jefe, muertes, huecos vacíos, penalizaciones y el mayor cuello de botella.'),
  revClearDiff: words('Diff vs N5 clear', '对照 N5 通关差距', 'Сравнение с победой N5', 'Diferencia vs victoria N5'),
  revClearDiffQ: words('Compare my run against this hero’s N5 guide and verified N5 clear: what are the top 3 concrete fixes for my next attempt?', '把本场出装、保命装和强化对照该英雄的攻略和 N5 通关实录，给出下局最优先改的三件事。', 'Сравни мой забег с гайдом героя и подтверждённой победой на N5: какие 3 конкретных изменения сделать в следующей попытке?', 'Compara mi partida con la guía y una victoria verificada de N5: ¿cuáles son los 3 cambios prioritarios para el próximo intento?'),
  setupHeading: words('Tailor my N5 clear plan', '定制我的 N5 通关方案', 'Настроить план на N5', 'Personaliza tu plan N5'),
  setupPoints: words('Strange Exchange pts', '奇异交易所点数', 'Очки обменника', 'Puntos de intercambio'),
  setupQueue: words('Queue', '游玩方式', 'Режим', 'Modo'),
  setupSolo: words('Solo queue', '单排为主', 'Соло', 'En solitario'),
  setupParty: words('Party / stack', '组排配合', 'В группе', 'En grupo'),
  setupStuck: words('Stuck on', '当前卡点', 'Где застрял', 'Atascado en'),
  setupFinaleEncore: words('Cogliacci & Encore', '木偶王与安可', 'Кольяччи и «На бис»', 'Cogliacci y Bis'),
  setupSecond: words('Act II bosses', '二幕首领', 'Боссы II акта', 'Jefes Acto II'),
  setupRooms: words('Act I–II rooms', '前两幕清杂', 'Комнаты I–II актов', 'Salas Actos I–II'),
  setupRunCta: words('Build my N5 plan', '按此配置生成 N5 通关方案', 'Собрать мой план N5', 'Generar mi plan N5'),
  setupPtsInvalid: words('Enter 0–146', '请填 0–146', 'От 0 до 146', 'Usa 0–146'),
  copilotTitle: words('AI PvE Co-Pilot', 'AI 实战副驾驶', 'ИИ-помощник PvE', 'Copiloto IA PvE'),
  copilotHint: words('Live with your hero, points & boss view', '随当前英雄、点数与首领联动', 'Связано с героем, очками и боссом', 'Conectado a tu héroe, puntos y jefe'),
};

export type QueueMode = 'solo' | 'party';
export type StuckFocus = 'finale_encore' | 'second' | 'rooms';

function buildSetupQuestion(
  lang: 'en' | 'zh' | 'ru' | 'es',
  heroName: string,
  points: number,
  queue: QueueMode,
  stuck: StuckFocus,
): string {
  const qMap = { solo: C.setupSolo[lang], party: C.setupParty[lang] };
  const sMap = { finale_encore: C.setupFinaleEncore[lang], second: C.setupSecond[lang], rooms: C.setupRooms[lang] };
  if (lang === 'zh') {
    return `我以${qMap[queue]}，目前有 ${points} 点奇异交易所升级点，主要卡在${sMap[stuck]}。请结合 ${heroName} 与 N5 通用公式，给出选人/纪念品、加点与全程配装、${points} 点精确加点方案（含多命保命对比），以及突破${sMap[stuck]}的关键要点。`;
  }
  if (lang === 'ru') {
    return `Я играю (${qMap[queue]}), у меня ${points} очков Обменника, застрял на этапе «${sMap[stuck]}». Дай план на N5 для ${heroName}: выбор героя/сувенира, прокачка и 6 слотов, точное распределение ${points} очков (обычный и вариант на жизни) и ключевые советы для прохождения «${sMap[stuck]}».`;
  }
  if (lang === 'es') {
    return `Juego (${qMap[queue]}), tengo ${points} puntos del Intercambio y me atasco en ${sMap[stuck]}. Dame un plan N5 para ${heroName}: héroe/recuerdo inicial, habilidades y ciclo de 6 objetos, distribución exacta de ${points} puntos (equilibrada y de vidas) y claves para superar ${sMap[stuck]}.`;
  }
  return `I play ${qMap[queue]}, have ${points} Strange Exchange points, and get stuck on ${sMap[stuck]}. Build my N5 clear plan around ${heroName}: best hero/opening souvenir, skill & 6-slot build lifecycle, exact ${points}-point allocation (balanced vs extra lives), and survival checklist for ${sMap[stuck]}.`;
}

/** What "Ask the coach" under My runs asks: the same question as the chip, so the two never drift apart. */
export const MY_RUNS_QUESTION = C.chipMineQ;

const TOOL_LABELS: Record<string, ReturnType<typeof words>> = {
  pve_hero_guide: words('Hero guide', '英雄打法', 'Гайд героя', 'Guía del héroe'),
  pve_souvenir_compare: words('Souvenirs', '纪念品对比', 'Сувениры', 'Recuerdos'),
  pve_items_and_augments: words('Items & augments', '装备与强化', 'Предметы и усиления', 'Objetos y mejoras'),
  pve_encounter_math: words('Boss & survival math', '首领与承伤算力', 'Босс и расчёт урона', 'Jefe y cálculo de daño'),
  pve_squad_analysis: words('Squad synergy', '4 人阵容协同', 'Синергия отряда', 'Sinergia del equipo'),
  pve_exchange_planner: words('Strange Exchange', '局外点数规划', 'Обмен диковин', 'Intercambio'),
  pve_verified_clears: words('N5 clear examples', 'N5 通关实录', 'Победы на N5', 'Victorias N5'),
  pve_run_inspection: words('Run record', '本局战报与记录', 'Запись забега', 'Registro de partida'),
  pve_replay_boss_audit: words('Replay boss audit', '录像首领审计', 'Разбор боссов из реплея', 'Auditoría de jefes del replay'),
  pve_replay_death_audit: words('Replay death audit', '录像阵亡审计', 'Разбор смертей из реплея', 'Auditoría de muertes del replay'),
  pve_replay_team_audit: words('4-hero replay audit', '4 人录像全队审计', 'Аудит всего отряда', 'Auditoría del equipo'),
  pve_breakthrough_plan: words('0→1 breakthrough plan', '0→1 突破方案', 'План прохождения', 'Plan 0→1'),
  pve_my_runs: words('Your runs', '你的对局记录', 'Ваши забеги', 'Tus partidas'),
  pve_n5_playbook: words('N5 meta telemetry', 'N5 实测大盘', 'Статистика N5', 'Datos meta N5'),
  pve_inrun_decisions: words('In-run NPCs & tools', '局内 NPC 与强化工具', 'NPC и инструменты', 'NPC y herramientas'),
};

function QuickAnswers({ hero }: { hero: Hero }) {
  const { lang, L } = useLang();
  const s = n5Meta.heroSummary(hero.key, lang)!;
  const heroDrills = heroDrillsFor(hero.key, lang)!;
  const save = defense[hero.key as keyof typeof defense];
  const runs = clearsFor(hero.key, lang);
  const topOpenings = s.opening_souvenirs.slice(0, 4).map(o => `${o.name} (${o.win_pct}%, n=${o.runs})`).join(' · ');
  const topItems = s.final_items.slice(0, 6).map(it => `${it.name} (${it.pick_pct}% / ${it.win_pct}%)`).join(' · ');
  const maxOrder = s.skills.max_order.map(ab => ab.name).join(' → ');
  const topAugs = s.top_augments.slice(0, 5).map(a => `${a.label} (${a.pick_pct}%)`).join(' → ');
  const replies = [
    [L(C.first), topOpenings],
    [L(C.buy), topItems],
    [L(labels.skillPlan), maxOrder],
    [L(combat.augment), topAugs],
    [L(words('Which save?', '保命装买什么？', 'Что купить для спасения?', '¿Qué defensa compro?')),
      L(counters[save.tool as keyof typeof counters].name) + ' · ' + L(save.tip)],
    [L(C.final), heroDrills.escape + ' · ' + heroDrills.aid + ' · ' + L(tactics.encore)],
    ...(['luck', 'offers'] as const).map(key => {
      const item = exchange.lessons[key];
      return [L(item.title), L(item.body)];
    }),
  ].filter(([, a]) => Boolean(a));
  return <section className="mw-faq">
    <h3>{L(C.faq)} · {L(hero)}</h3>
    {replies.map(([q, a]) => (
      <details key={q}>
        <summary>{q}<Icon name="down" size={16} /></summary>
        <p>{a}</p>
      </details>
    ))}
    {!!runs.length && <details>
      <summary>{L(C.order)}<Icon name="down" size={16} /></summary>
      {runs.map(run => <p key={run.id}>
        <strong>#{run.id} · {run.name}</strong><br />
        {run.early && <>{L(labels.unlock)} · {run.early}<br /></>}
        {L(labels.levels)} · {run.skills.slice(0, 6).join(' → ')}<br />
        {L(labels.earlyBuys)} · {run.opening.map(p => timeOf(p.time) + ' ' + p.name).join(' → ')}<br />
        {L(labels.shopLog)} · {run.purchases.map(p => timeOf(p.time) + ' ' + p.name).join(' → ')}<br />
        {L(labels.inventory)} · {run.inventory.filter(Boolean).join(' · ')}
      </p>)}
    </details>}
    <details>
      <summary>{L(labels.move)}<Icon name="down" size={16} /></summary>
      {moveKeys.map(k => {
        const d = drillFor(k, hero.key, lang)!;
        return <details key={k}>
          <summary>{d.title}<Icon name="down" size={14} /></summary>
          <p>{d.signal}</p>
          <ol>{drills[k][lang].steps.map(s => <li key={s}>{s}</li>)}</ol>
          <p>{d.skill}</p><p>{d.fallback}</p>
        </details>;
      })}
    </details>
  </section>;
}

type Turn = { q: string; a: string; evidence: AdvisorEvidence[]; turn_manifest?: string };
function errorCopy(code: string) {
  if (code.startsWith('byok_')) return C.key;
  if (['rate_limited', 'caller_daily_cap', 'daily_cap', 'busy'].includes(code)) return T.limited;
  if (code === 'unsupported_answer') return C.unsupported;
  if (code === 'unavailable') return C.noModel;
  if (code === 'hero_mismatch') return C.mismatch;
  return C.failed;
}

export function Conversation({
  hero, run, roll, topic, choice, defaultPoints, pointsValid = true, docked = false,
  queueMode: propQueue, stuckFocus: propStuck, setupTouched: propTouched,
  onSetupTouched, onSelectPoints, onSelectQueue, onSelectStuck,
  build, verifiedId, hasLiveTrace, externalPrompt, onExternalPromptConsumed,
}: {
  hero: Hero; run?: Run; roll?: string[]; build?: string | null; topic?: Move | AttackTopic | null; choice?: PointChoice;
  defaultPoints?: number; pointsValid?: boolean; docked?: boolean;
  queueMode?: QueueMode; stuckFocus?: StuckFocus; setupTouched?: boolean;
  onSetupTouched?: () => void; onSelectPoints?: (points: number) => void;
  onSelectQueue?: (q: QueueMode) => void; onSelectStuck?: (s: StuckFocus) => void;
  verifiedId?: string | null; hasLiveTrace?: boolean; externalPrompt?: { id: number; hero: string; text: string } | null;
  onExternalPromptConsumed?: () => void;
}) {
  const { lang, L } = useLang();
  const { coachId } = useCoachPreferences('pve');
  const [squad, setSquad] = useState<string[]>([]);
  const initialPts = choice?.points ?? defaultPoints ?? DEFAULT_EXCHANGE_POINTS;
  const [setupPoints, setSetupPoints] = useState<number>(initialPts);
  const [setupDraft, setSetupDraft] = useState<string | null>(null);
  const [localQueue, setLocalQueue] = useState<QueueMode>('solo');
  const [localStuck, setLocalStuck] = useState<StuckFocus>('finale_encore');
  const [localTouched, setLocalTouched] = useState(false);
  const queueMode = propQueue ?? localQueue;
  const stuckFocus = propStuck ?? localStuck;
  const setupTouched = propTouched ?? localTouched;
  const markTouched = () => { setLocalTouched(true); onSetupTouched?.(); };
  const setQueue = (q: QueueMode) => { setLocalQueue(q); onSelectQueue?.(q); markTouched(); };
  const setStuck = (s: StuckFocus) => { setLocalStuck(s); onSelectStuck?.(s); markTouched(); };
  const syncedPoints = choice?.points ?? defaultPoints;
  useEffect(() => {
    if (syncedPoints != null) {
      setSetupPoints(syncedPoints);
      setSetupDraft(null);
    }
  }, [syncedPoints]);
  const pickSetupPoints = (pts: number) => {
    setSetupPoints(pts);
    setSetupDraft(null);
    markTouched();
    onSelectPoints?.(pts);
  };
  const options = roll?.length ? choicesFor(hero.key, lang).filter(o => roll.includes(o.key)).map(o => o.name) : [];
  const threatQuestion = (t: AttackTopic) => {
    if ('room' in t) return [L(rooms[t.room].name), L(C.room)].join(' · ');
    const boss = encounters[t.boss];
    return [L(boss.name), L(boss.attacks.find(m => m.key === t.attack)!.cue), L(C.vs)].join(' · ');
  };
  const suggested = choice ? [choice.points + ' ' + L(labels.points), L(exchange.goals[choice.goal as keyof typeof exchange.goals]), L(C.points)].join(' · ')
    : topic && typeof topic === 'object' ? threatQuestion(topic)
    : topic ? drills[topic][lang].title + ' · ' + L(C.apply)
    : options.length ? L(C.compare)
    : squad.length ? L(C.squadPrompt) : '';
  const [question, setQuestion] = useState(suggested);
  const lastSuggestion = useRef(suggested);
  useEffect(() => {
    const last = lastSuggestion.current;
    setQuestion(text => !text || text === last ? suggested : text);
    lastSuggestion.current = suggested;
  }, [suggested]);
  const account = useRunsAccount();
  // The N5 checklist the reader keeps on this device, as hero keys: the coach is told which heroes are ticked.
  const ticked = useUserState().midwayN5;
  const cleared = heroes.filter(h => ticked?.includes(h.id)).map(h => h.key);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [steps, setSteps] = useState<ToolStep[]>([]);
  const [draftStream, setDraftStream] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const startReview = run && !turns.length;
  const prompt = startReview ? L(C.prompt) : turns.length ? L(C.follow) : L(C.question);
  const toggleTeammate = (key: string) => {
    setSquad(prev => prev.includes(key) ? prev.filter(k => k !== key) : prev.length < 3 ? [...prev, key] : prev);
  };
  const send = async (overrideQ?: string, opts?: { includeSetup?: boolean }) => {
    if (busy || controller.current) return;
    const q = (overrideQ ?? question).trim() || (startReview ? L(C.prompt) : '');
    if (!q) return;
    const useSetup = !run && (opts?.includeSetup === true || setupTouched);
    const effectiveChoice = !run
      ? (useSetup ? { points: setupPoints, goal: choice?.goal ?? 'balanced' } : choice)
      : undefined;
    const effectiveProfile = useSetup ? { queue: queueMode, stuck: stuckFocus } : undefined;
    const ac = new AbortController();
    controller.current = ac;
    setBusy(true);
    setError('');
    setSteps([]);
    setDraftStream('');
    let answer = '';
    let evidence: AdvisorEvidence[] = [];
    let manifest: string | undefined;
    let failure = '';
    try {
      await askOnSurface('/api/pve/chat', {
        lang, hero: hero.key, question: q, mode: run ? 'review' : 'ask', run, roll,
        coach: coachId,
        ...(!run && squad.length ? { squad } : {}),
        ...(effectiveChoice ? { choice: effectiveChoice } : {}),
        ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        ...(build ? { build } : {}),
        // The account bound under "My runs": the coach can then read the reader's own runs from the public record.
        ...(account ? { account } : {}),
        // Nothing ticked is not sent: a reader who never used the checklist has not said "none cleared".
        ...(cleared.length ? { cleared } : {}),
        history: turns.slice(-4).map(({ q, a, turn_manifest }) => ({ q, a, ...(turn_manifest ? { turn_manifest } : {}) })),
      }, {
        onStep: step => { if (!ac.signal.aborted) setSteps(prev => [...prev, step]); },
        onDelta: delta => {
          answer += delta;
          if (!ac.signal.aborted) setDraftStream(answer);
        },
        onReplace: text => {
          answer = text;
          if (!ac.signal.aborted) setDraftStream(answer);
        },
        onText: text => { answer = text; },
        onEvidence: rows => { evidence = rows; },
        onManifest: m => { manifest = m; },
        onError: code => { failure = code; },
      }, ac.signal);
      if (ac.signal.aborted) return;
      if (failure || !answer || !evidence.length) setError(failure || 'unsupported_answer');
      else {
        setTurns(prev => [...prev, { q, a: answer, evidence, ...(manifest ? { turn_manifest: manifest } : {}) }]);
        setQuestion('');
      }
    } catch (e) {
      if (!ac.signal.aborted) setError(e instanceof AgentApiError ? e.code : 'failed');
    } finally {
      if (controller.current === ac) {
        controller.current = null;
        if (!ac.signal.aborted) {
          setBusy(false);
          setSteps([]);
          setDraftStream('');
        }
      }
    }
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  const onConsumedRef = useRef(onExternalPromptConsumed);
  onConsumedRef.current = onExternalPromptConsumed;
  const lastExternalId = useRef<number>(0);
  useEffect(() => {
    if (
      busy
      || controller.current
      || !externalPrompt
      || externalPrompt.hero !== hero.key
      || externalPrompt.id <= lastExternalId.current
      || !externalPrompt.text.trim()
    ) return;
    lastExternalId.current = externalPrompt.id;
    onConsumedRef.current?.();
    void sendRef.current(externalPrompt.text);
  }, [externalPrompt, hero.key, busy]);
  const promptChips = run
    ? [
        { label: L(C.revFull), text: L(C.prompt) },
        ...(hasLiveTrace ? [
          { label: L(C.revDeaths), text: L(C.revDeathsQ) },
          { label: L(C.revTeam), text: L(C.revTeamQ) },
        ] : []),
        { label: L(C.revClearDiff), text: L(C.revClearDiffQ) },
      ]
    : [
        // Only with an account bound: without one the coach has no record of the reader to look at.
        ...(account ? [{ label: L(C.chipMine), text: L(C.chipMineQ) }] : []),
        // Only with something ticked and something left: otherwise the checklist has nothing to choose between.
        ...(cleared.length > 0 && cleared.length < heroes.length ? [{ label: L(C.chipNext), text: L(C.chipNextQ) }] : []),
        { label: L(C.chipBreakthrough), text: L(C.chipBreakthroughQ) },
        { label: L(C.chipPlaybook), text: L(C.chipPlaybookQ) },
        { label: L(C.chipInRun), text: L(C.chipInRunQ) },
        { label: L(C.chipAntiSynergy), text: L(C.chipAntiSynergyQ) },
        { label: L(C.chipHeroPlan), text: L(C.chipHeroPlanQ) },
        { label: L(C.chipEarlyBoss), text: L(C.chipEarlyBossQ) },
        { label: L(C.chipEncore), text: L(C.chipEncoreQ) },
      ];
  const queueSummary = L(queueMode === 'solo' ? C.setupSolo : C.setupParty);
  const stuckSummary = L(stuckFocus === 'finale_encore' ? C.setupFinaleEncore : stuckFocus === 'second' ? C.setupSecond : C.setupRooms);
  const rollAnti = !run && roll?.length
    ? (inrun.checkAntiSynergies(roll, lang, { includePairWatchouts: false }) as { activeWarnings: Array<{ key: string; severity: string; title: string }> }).activeWarnings
    : [];
  const runSetupPlan = () => {
    markTouched();
    void send(buildSetupQuestion(lang, L(hero), setupPoints, queueMode, stuckFocus), { includeSetup: true });
  };
  return (
    <div className={run ? 'mw-talk is-review-talk' : docked ? 'mw-talk mw-talk-docked' : 'mw-body mw-talk'}>
      {(!run || turns.length > 0) && (
        <div className="mw-row mw-talk-head">
          <h3><Icon name="ask" size={17} />{L(run ? C.review : docked ? C.copilotTitle : C.ask)} · {L(hero)}</h3>
          {turns.length > 0 && <button type="button" className="mw-text" disabled={busy} onClick={() => { setTurns([]); setError(''); setQuestion(''); }}>{L(C.reset)}</button>}
        </div>
      )}
      {!run && docked && (
        <div className="mw-dock-brief">
          <p className="mw-note">{setupPoints} {L(labels.points)} · {queueSummary} · {stuckSummary}</p>
          {rollAnti.length > 0 && (
            <p className="mw-dock-anti" role="alert">⚠ {rollAnti[0].title}</p>
          )}
          <button type="button" className="mw-primary mw-dock-cta" disabled={busy || !pointsValid || setupDraft !== null} onClick={runSetupPlan}>
            <Icon name="crown" size={15} /> {L(C.setupRunCta)}
          </button>
        </div>
      )}
      {!!options.length && <p className="mw-tag">{options.join(' · ')}</p>}
      {!run && <details className="mw-squad-picker">
        <summary>{L(C.squad)}{squad.length ? ` · ${squad.map(k => L(heroes.find(h => h.key === k)!)).join(' · ')}` : ''}<Icon name="down" size={14} /></summary>
        <div className="mw-squad-grid">
          {heroes.filter(h => h.key !== hero.key).map(h => (
            <button key={h.key} type="button" aria-pressed={squad.includes(h.key)}
              disabled={!squad.includes(h.key) && squad.length >= 3}
              onClick={() => toggleTeammate(h.key)}>{L(h)}</button>
          ))}
        </div>
        {!!squad.length && <button type="button" className="mw-text" onClick={() => setSquad([])}>{L(C.clearSquad)}</button>}
      </details>}
      {(topic || choice) && suggested !== question && <button type="button" className="mw-text" disabled={busy}
        onClick={() => setQuestion(suggested)}>{suggested}</button>}
      {!busy && !turns.length && !topic && !choice && (
        <div className="mw-chips" role="group" aria-label={L(C.chipsLabel)}>
          {promptChips.map((chip, idx) => (
            <button
              key={chip.label}
              type="button"
              className={'mw-chip' + (run && idx === 0 ? ' is-primary-chip' : '')}
              onClick={() => void send(chip.text)}
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}
      <div className="mw-history" aria-live="polite">
        {turns.map(({ q, a, evidence }, i) => (
          <article key={i}>
            <p className="mw-question">{q}</p>
            <p className="mw-tag">{L(T.coach)}</p>
            <CoachReply answer={a} />
            <details open={!!run}>
              <summary>{L(C.refs)} · {evidence.length}<Icon name="down" size={15} /></summary>
              {evidence.map((row, idx) => <CoachSource key={idx} row={row} label={L(C[row.kind])} hero={hero}
                verifiedId={verifiedId && verifiedId === run?.id ? verifiedId : null} />)}
            </details>
          </article>
        ))}
        {busy && (steps.length > 0 || draftStream) && (
          <article className="mw-stream-draft">
            {steps.length > 0 && (() => {
              const liveQuote = narrateToolStep(coachId, steps[steps.length - 1].tool, lang);
              return liveQuote ? <p className="hc-live-note">{liveQuote}</p> : null;
            })()}
            {steps.length > 0 && <div className="mw-steps" role="status">
              {steps.map((s, idx) => (
                <span key={idx} className="mw-step-chip">
                  {L(C.checking)} {TOOL_LABELS[s.tool] ? L(TOOL_LABELS[s.tool]) : s.tool}{s.about ? ` · ${s.about}` : ''}
                </span>
              ))}
            </div>}
            {draftStream && <CoachReply answer={draftStream} />}
          </article>
        )}
      </div>
      <div className="mw-composer">
        <form className="mw-composer-box" onSubmit={e => { e.preventDefault(); void send(); }}>
          <textarea aria-label={prompt} rows={startReview ? 2 : 2} maxLength={600} placeholder={prompt}
            value={question} onChange={e => setQuestion(e.target.value)} disabled={busy}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }} />
          {busy ? <button type="button" className="mw-secondary mw-composer-btn" onClick={() => { controller.current?.abort(); controller.current = null; setBusy(false); setSteps([]); setDraftStream(''); }}>
            <Icon name="close" size={16} /> {L(T.stop)}
          </button> : <button className="mw-primary mw-composer-btn" type="submit" disabled={!startReview && !question.trim()}>
            <Icon name={startReview ? 'review' : 'send'} size={16} />{L(startReview ? C.review : T.submit)}
          </button>}
        </form>
        <div className="mw-composer-foot">
          <span className="mw-note">{L(C.privacy)}</span>
          <ByokKeyBar onSaved={() => setError('')} />
        </div>
      </div>
      {!run && !docked && (
        <section className="mw-coach-setup" aria-label={L(C.setupHeading)}>
          <div className="mw-setup-row">
            <span className="mw-setup-label">{L(C.setupPoints)}</span>
            <div className="mw-seg mw-setup-pills" role="group" aria-label={L(C.setupPoints)}>
              {POINT_PRESETS.map((pts) => (
                <button key={pts} type="button" aria-pressed={setupDraft === null && setupPoints === pts}
                  onClick={() => pickSetupPoints(pts)}>{pts}</button>
              ))}
            </div>
            <input className="mw-setup-input" type="number" inputMode="numeric" min={0} max={146} step={1}
              aria-label={L(C.setupPoints)} aria-invalid={setupDraft !== null}
              value={setupDraft ?? setupPoints}
              onChange={(e) => {
                const s = e.target.value;
                if (/^\d{1,3}$/.test(s) && Number(s) <= 146) pickSetupPoints(Number(s));
                else setSetupDraft(s);
              }} />
            {setupDraft !== null && <span className="mw-error" role="alert">{L(C.setupPtsInvalid)}</span>}
          </div>
          <div className="mw-setup-row">
            <span className="mw-setup-label">{L(C.setupQueue)}</span>
            <div className="mw-seg mw-setup-pills" role="group" aria-label={L(C.setupQueue)}>
              {([['solo', C.setupSolo], ['party', C.setupParty]] as const).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={queueMode === key}
                  onClick={() => setQueue(key)}>{L(label)}</button>
              ))}
            </div>
            <span className="mw-setup-label">{L(C.setupStuck)}</span>
            <div className="mw-seg mw-setup-pills" role="group" aria-label={L(C.setupStuck)}>
              {([['finale_encore', C.setupFinaleEncore], ['second', C.setupSecond], ['rooms', C.setupRooms]] as const).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={stuckFocus === key}
                  onClick={() => setStuck(key)}>{L(label)}</button>
              ))}
            </div>
            <button type="button" className="mw-primary mw-setup-cta" disabled={busy || !pointsValid || setupDraft !== null}
              onClick={runSetupPlan}>
              <Icon name="crown" size={15} /> {L(C.setupRunCta)}
            </button>
          </div>
        </section>
      )}
      {busy && !draftStream && <p role="status" className="mw-note">{L(C.thinking)}</p>}
      {error && <p role="alert" className="mw-error">{L(errorCopy(error))}</p>}
      {!run && !docked && !options.length && !squad.length && !turns.length && !topic && !choice && <QuickAnswers hero={hero} />}
    </div>
  );
}
