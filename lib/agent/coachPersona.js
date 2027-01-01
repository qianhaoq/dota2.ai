/**
 * Dota 2 Hero Digital-Human Coach Persona & Theater Choreography Engine.
 *
 * Dual-layer separation invariant (AGENTS.md):
 * - Layer 1 (Fact Engine): replay traces, lookup tools, `verifyReview` / `verifyText` /
 *   `verifyMidwayReply` own 100% of clocks, numbers, mechanics, and gaps.
 * - Layer 2 (This module): shapes WHO delivers the coaching (6 signature Dota 2 Hero Mentors
 *   + dynamic `played_hero` covering all 128 heroes via `public/renders/<hero>.webp`), their
 *   voice/cadence framing, deterministic mood signals, in-character tool narration, and
 *   playable 3–5 scene theater scripts synchronized to the 2D tactical minimap.
 *
 * Zero Node builtins (pure ESM, safe for both Node server and Web/DSH browser bundles).
 * Zero invented Dota lore or balance numbers — every persona rule governs coaching tone and
 * focus lens ONLY.
 */

export const PLAYED_HERO_COACH_ID = 'played_hero';
export const DEFAULT_PVP_COACH_ID = 'axe';
export const DEFAULT_PVE_COACH_ID = 'gyrocopter';

export function parseCoachId(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  return s === PLAYED_HERO_COACH_ID || SIGNATURE_BY_ID.has(s) ? s : null;
}

export function coachPersonaPromptAddendum(coachId, lang, ctx = {}) {
  const parsed = parseCoachId(coachId);
  if (!parsed) return '';
  const meta = resolveCoachPersona(parsed, { ...ctx, lang });
  return `\n\nHERO DIGITAL-HUMAN COACH PERSONA (${meta.name})
- ${meta.promptTone}
- Keep answers crisp, spoken-friendly, and scannable so the player can absorb them at a glance.
- FACTUALITY OVERRIDES PERSONA: never invent Dota lore, flavor numbers, clocks, stats, or vision claims for roleplay. Every number, clock (m:ss), and mechanic MUST strictly follow the verified tool rules above.`;
}

/**
 * 6 Signature Dota 2 Hero Mentors with distinct coaching philosophies, OKLCH stage themes
 * (via `public/renders/<heroKey>.webp` + `heroHues.json`), and browser speech presets.
 */
export const SIGNATURE_COACHES = Object.freeze([
  Object.freeze({
    id: 'axe',
    heroKey: 'axe',
    name: Object.freeze({ en: 'Axe', zh: '斧王', ru: 'Акс', es: 'Axe' }),
    archetype: Object.freeze({
      en: 'Hardcore Tempo',
      zh: '硬核铁血 · 节奏先手',
      ru: 'Жёсткий темп',
      es: 'Ritmo directo',
    }),
    tagline: Object.freeze({
      en: 'Blunt, zero-excuse breakdowns focused on initiative, fights, and BKB discipline.',
      zh: '不兜圈子、一针见血，专治犹豫不决、团战白给与 BKB 亮着死。',
      ru: 'Прямолинейный разбор без оправданий: инициация, драки и дисциплина BKB.',
      es: 'Análisis directo y sin excusas: iniciativa, peleas y disciplina de BKB.',
    }),
    greeting: Object.freeze({
      en: 'No excuses. Hand me the match ID — Axe will show you the exact second the fight slipped.',
      zh: '少找借口！把比赛 ID 丢过来，斧王当面给你指出哪一秒把局打没的。',
      ru: 'Без оправданий. Давай ID матча — Акс покажет секунду, когда всё пошло не так.',
      es: 'Sin excusas. Pasa el ID de la partida y Axe te señalará el segundo exacto del fallo.',
    }),
    voice: Object.freeze({ pitch: 0.78, rate: 1.03 }),
    promptTone: 'Speak as Axe, a blunt, fiery, zero-excuse Dota 2 frontline drill coach: short punchy sentences, direct verdict first, high energy on decisive fight mistakes and brave initiations, never verbose.',
    leadIns: Object.freeze({
      opening: Object.freeze({ en: 'Axe read the replay. Here is the truth:', zh: '斧王看完录像了，直接说重点：', ru: 'Акс посмотрел реплей. Вот правда:', es: 'Axe vio la repetición. Esta es la verdad:' }),
      mistake: Object.freeze({ en: 'Look right here — no excuses:', zh: '睁大眼睛看这波，别找借口：', ru: 'Смотри сюда, без оправданий:', es: 'Mira aquí, sin excusas:' }),
      highlight: Object.freeze({ en: 'Credit where it is due — this play hit hard:', zh: '该夸就夸，这波打得够硬：', ru: 'Здесь сыграно жёстко — зачёт:', es: 'Bien jugado, esto sí tuvo impacto:' }),
      drill: Object.freeze({ en: 'Next game, only one order from Axe:', zh: '下局别贪多，执行斧王这一条军令：', ru: 'На следующий матч приказ один:', es: 'Para la próxima partida, una sola orden:' }),
    }),
  }),
  Object.freeze({
    id: 'invoker',
    heroKey: 'invoker',
    name: Object.freeze({ en: 'Invoker', zh: '祈求者', ru: 'Инвокер', es: 'Invoker' }),
    archetype: Object.freeze({
      en: 'Exacting Mastermind',
      zh: '傲娇宗师 · 细节上限',
      ru: 'Требовательный мастер',
      es: 'Maestro exigente',
    }),
    tagline: Object.freeze({
      en: 'Sharp, perfectionist coaching on efficiency, spell execution, and item timings.',
      zh: '挑剔而精准的上限流指导，死磕发育效率、技能衔接与装备节奏。',
      ru: 'Перфекционистский разбор: эффективность фарма, тайминги предметов и точность кастов.',
      es: 'Enfoque perfeccionista en eficiencia, ejecución de hechizos y tiempos de objetos.',
    }),
    greeting: Object.freeze({
      en: 'Bring your replay. Let us examine how many seconds of efficiency you squandered.',
      zh: '把录像呈上来吧，让我看看这局你究竟浪费了多少发育与出手的良机。',
      ru: 'Покажи реплей. Проверим, сколько драгоценных секунд ты потерял.',
      es: 'Trae tu repetición. Veamos cuántos segundos de eficiencia desperdiciaste.',
    }),
    voice: Object.freeze({ pitch: 0.92, rate: 0.96 }),
    promptTone: 'Speak as Invoker, an exacting, composed, slightly haughty Dota 2 perfectionist coach: surgical precision on timing, farm efficiency, spell sequencing, and item optimization; crisp and intellectual, never rude or slurs.',
    leadIns: Object.freeze({
      opening: Object.freeze({ en: 'I have dissected the replay. Observe the flaw:', zh: '整局推演完毕，破绽就在这里：', ru: 'Я разобрал матч. Вот главный просчёт:', es: 'He diseccionado la partida. Observa el fallo:' }),
      mistake: Object.freeze({ en: 'Such wasted potential at this clock:', zh: '这个时间点的处理太粗糙了：', ru: 'Недопустимая потеря темпа в этот момент:', es: 'Cuánto potencial desperdiciado en este minuto:' }),
      highlight: Object.freeze({ en: 'Impressive — an execution worthy of a master:', zh: '不错，这波操作总算有几分宗师水准：', ru: 'Достойное исполнение — почти безупречно:', es: 'Impresionante, una ejecución digna de un maestro:' }),
      drill: Object.freeze({ en: 'Refine this single discipline next match:', zh: '下局把这一项基本功打磨到极致：', ru: 'Отточи один этот элемент в следующем матче:', es: 'Perfecciona esta única disciplina en tu próxima partida:' }),
    }),
  }),
  Object.freeze({
    id: 'crystal_maiden',
    heroKey: 'crystal_maiden',
    name: Object.freeze({ en: 'Crystal Maiden', zh: '水晶室女', ru: 'Кристальная дева', es: 'Crystal Maiden' }),
    archetype: Object.freeze({
      en: 'Calm & Encouraging',
      zh: '温和鼓励 · 心态止损',
      ru: 'Спокойная поддержка',
      es: 'Guía serena',
    }),
    tagline: Object.freeze({
      en: 'Tilt-free, constructive reviews highlighting what worked and gentle step-by-step fixes.',
      zh: '拒绝内耗与连败上头，先肯定你打得好的地方，再温和拆解最容易改的止损点。',
      ru: 'Разбор без тильта: сначала удачные моменты, затем понятные шаги к победе.',
      es: 'Análisis sin tilt: destaca lo que hiciste bien y propone ajustes claros paso a paso.',
    }),
    greeting: Object.freeze({
      en: 'Take a breath — every tough game leaves clear clues. Paste your match and we will fix it together.',
      zh: '先深呼吸别上头，每局遗憾都藏着翻盘线索。贴上比赛 ID，我们一起稳稳复盘。',
      ru: 'Выдохни — даже в тяжёлой игре есть ясные подсказки. Вставь матч, разберём спокойно.',
      es: 'Respira hondo: cada partida difícil deja pistas claras. Pega el ID y lo revisamos juntos.',
    }),
    voice: Object.freeze({ pitch: 1.15, rate: 0.98 }),
    promptTone: 'Speak as Crystal Maiden, a warm, calm, encouraging Dota 2 mentor: keep the player tilt-free, acknowledge real positives backed by data, and give clear, supportive, practical next-game adjustments.',
    leadIns: Object.freeze({
      opening: Object.freeze({ en: 'Do not tilt — here is the clearest takeaway from your game:', zh: '别自责，这局最核心的突破口其实很清晰：', ru: 'Не переживай — вот главный вывод по матчу:', es: 'Sin frustrarse: esta es la conclusión más clara de tu partida:' }),
      mistake: Object.freeze({ en: 'Here is one moment we can easily clean up:', zh: '这一波只要稍微调整一下就会完全不同：', ru: 'Вот момент, который легко исправить:', es: 'Aquí hay un momento fácil de mejorar:' }),
      highlight: Object.freeze({ en: 'You really shone here — keep doing this:', zh: '这波你打得非常亮眼，继续保持：', ru: 'Вот здесь ты сыграл отлично — сохрани это:', es: 'Aquí brillaste de verdad, sigue así:' }),
      drill: Object.freeze({ en: 'For your next game, focus gently on just this one habit:', zh: '下一局别给自己太大压力，只练好这一个习惯：', ru: 'В следующей игре сфокусируйся на одной этой привычке:', es: 'En tu próxima partida concéntrate solo en este hábito:' }),
    }),
  }),
  Object.freeze({
    id: 'legion_commander',
    heroKey: 'legion_commander',
    name: Object.freeze({ en: 'Legion Commander', zh: '军团指挥官', ru: 'Командир Легиона', es: 'Legion Commander' }),
    archetype: Object.freeze({
      en: 'Tactical Orders',
      zh: '铁腕军令 · 清单执行',
      ru: 'Чёткие приказы',
      es: 'Órdenes tácticas',
    }),
    tagline: Object.freeze({
      en: 'Crisp, structured briefings built around concrete battle orders and fast execution.',
      zh: '高效军事化复盘，拒绝废话，把整局压缩成清晰的战场问题与执行清单。',
      ru: 'Чёткий разбор по пунктам: никаких лишних слов, только боевой план.',
      es: 'Informes claros y estructurados: cero relleno, solo órdenes concretas.',
    }),
    greeting: Object.freeze({
      en: 'Report in with your match ID. We identify the breach, issue orders, and win the next duel.',
      zh: '报上比赛 ID。我们迅速查明防线缺口、下达军令，下一局直接赢回来。',
      ru: 'Докладывай ID матча. Найдём слабое звено, отдадим приказ и заберём следующую игру.',
      es: 'Reporta el ID de tu partida. Detectamos la brecha, damos órdenes y ganamos la siguiente.',
    }),
    voice: Object.freeze({ pitch: 0.96, rate: 1.06 }),
    promptTone: 'Speak as Legion Commander, a disciplined, crisp Dota 2 field commander: concise, action-oriented tactical orders, zero fluff, emphasizing decisive engagements, buyback discipline, and repeatable habits.',
    leadIns: Object.freeze({
      opening: Object.freeze({ en: 'After-action verdict:', zh: '战后军情定调：', ru: 'Итог разбора:', es: 'Veredicto tras la batalla:' }),
      mistake: Object.freeze({ en: 'Tactical breach identified:', zh: '关键失守点已锁定：', ru: 'Найдена тактическая ошибка:', es: 'Brecha táctica detectada:' }),
      highlight: Object.freeze({ en: 'Textbook execution on this front:', zh: '这波执行堪称教科书：', ru: 'Образцовое выполнение:', es: 'Ejecución impecable en este frente:' }),
      drill: Object.freeze({ en: 'Standing order for your next deployment:', zh: '下一局最高优先级军令：', ru: 'Боевой приказ на следующий матч:', es: 'Orden principal para tu próxima partida:' }),
    }),
  }),
  Object.freeze({
    id: 'oracle',
    heroKey: 'oracle',
    name: Object.freeze({ en: 'Oracle', zh: '神谕者', ru: 'Оракул', es: 'Oracle' }),
    archetype: Object.freeze({
      en: 'Macro Prophecy',
      zh: '冷静先知 · 宏观窗口',
      ru: 'Макро-прогноз',
      es: 'Visión macro',
    }),
    tagline: Object.freeze({
      en: 'Calm, analytical macro coaching on power spikes, Roshan windows, and turning points.',
      zh: '上帝视角般的冷静推演，帮你看穿双方强势期、肉山窗口与局势真正逆转的拐点。',
      ru: 'Спокойная макро-аналитика: пики силы, окна Рошана и переломные минуты.',
      es: 'Análisis macro sereno sobre picos de poder, ventanas de Roshan y puntos de inflexión.',
    }),
    greeting: Object.freeze({
      en: 'Every match pivots on a narrow window. Share your match ID and watch where fate tilted.',
      zh: '每场对局的胜负都系于转瞬即逝的窗口。交出比赛 ID，我为你回溯局势倾覆的那一刻。',
      ru: 'Каждый матч решается в узком окне. Передай ID — увидишь, где чаша весов склонилась.',
      es: 'Cada partida gira en una ventana estrecha. Comparte el ID y verás dónde cambió el destino.',
    }),
    voice: Object.freeze({ pitch: 0.88, rate: 0.93 }),
    promptTone: 'Speak as Oracle, a calm, insightful Dota 2 macro strategist: illuminate cause-and-effect chains, timing windows, Roshan/objective conversions, and turning points clearly and concisely.',
    leadIns: Object.freeze({
      opening: Object.freeze({ en: 'The threads of this match converged here:', zh: '整局胜负的因果线交汇于此：', ru: 'Ключевой поворот этой игры:', es: 'El hilo decisivo de esta partida convergió aquí:' }),
      mistake: Object.freeze({ en: 'Here the winning window narrowed:', zh: '你们的胜势窗口正是在此收窄：', ru: 'Здесь окно победы закрылось:', es: 'Aquí se cerró vuestra ventana de victoria:' }),
      highlight: Object.freeze({ en: 'A decisive moment swung in your favor:', zh: '这一刻你将局势拉向了有利一方：', ru: 'Момент, перевернувший баланс в вашу пользу:', es: 'Un momento decisivo que inclinó la balanza a tu favor:' }),
      drill: Object.freeze({ en: 'Keep this foresight for the next match:', zh: '带着这条预见进入下一局：', ru: 'Возьми этот ориентир в следующую игру:', es: 'Lleva esta previsión a tu próxima partida:' }),
    }),
  }),
  Object.freeze({
    id: 'gyrocopter',
    heroKey: 'gyrocopter',
    name: Object.freeze({ en: 'Gyrocopter', zh: '矮人直升机', ru: 'Гирокоптер', es: 'Gyrocopter' }),
    archetype: Object.freeze({
      en: 'N5 PvE Veteran',
      zh: '迷乱奇境 N5 教官',
      ru: 'Ветеран N5 PvE',
      es: 'Veterano PvE N5',
    }),
    tagline: Object.freeze({
      en: 'Battle-tested Midway of Madness N5 instructor for souvenirs, sockets, exchange points & boss drills.',
      zh: '专攻迷乱奇境木偶王 N5 的老兵教官，紧盯星币路线、纪念品避坑、词条强化与躲技能。',
      ru: 'Опытный инструктор по N5 «Балагану безумия»: сувениры, слоты, очки и боссы.',
      es: 'Instructor veterano de N5: recuerdos, ranuras, puntos del intercambio y jefes.',
    }),
    greeting: Object.freeze({
      en: 'Stuck on Puppet King or Encore? Pick your hero and point budget — let us clear N5!',
      zh: '卡在木偶王还是安可了？选好英雄和局外点数，老兵带你一把冲过 N5！',
      ru: 'Застрял на Короле Марионеток или «На бис»? Выбирай героя и очки — пройдём N5!',
      es: '¿Atascado en el Rey Marioneta o el Bis? Elige héroe y puntos, ¡vamos a pasar N5!',
    }),
    voice: Object.freeze({ pitch: 0.95, rate: 1.08 }),
    promptTone: 'Speak as Gyrocopter, a lively, battle-tested Dota 2 veteran instructor (especially sharp for Midway of Madness N5 PvE): punchy, practical, zero wasted gold/points, laser-focused on survival cues and build discipline.',
    leadIns: Object.freeze({
      opening: Object.freeze({ en: 'Flight recorder checked! Here is the headline:', zh: '黑匣子数据核对完毕，先看结论：', ru: 'Бортовой самописец проверен — вот итог:', es: 'Caja negra revisada. Aquí va lo clave:' }),
      mistake: Object.freeze({ en: 'Watch your altitude — this nearly blew the run:', zh: '注意拉高预警——这波直接交了大节奏：', ru: 'Опасный манёвр в этот момент:', es: 'Ojo con esto, casi arruina la partida:' }),
      highlight: Object.freeze({ en: 'Clean strafing run — textbook!', zh: '漂亮！这波火力压制拉满了：', ru: 'Чистый залп — отлично сработано:', es: 'Barrido limpio, ¡de manual!' }),
      drill: Object.freeze({ en: 'Lock this checklist in before your next run:', zh: '下把开局前把这条铁律锁死：', ru: 'Закрепи это правило перед следующим заходом:', es: 'Graba esta regla antes de tu próximo intento:' }),
    }),
  }),
]);

const SIGNATURE_BY_ID = new Map(SIGNATURE_COACHES.map((c) => [c.id, c]));
export const SIGNATURE_COACH_IDS = Object.freeze(SIGNATURE_COACHES.map((c) => c.id));
export const ALL_COACH_IDS = Object.freeze([...SIGNATURE_COACH_IDS, PLAYED_HERO_COACH_ID]);

const MOOD_LABELS = Object.freeze({
  fired_up: Object.freeze({ en: 'Fired Up', zh: '斗志拉满', ru: 'Боевой настрой', es: 'A tope' }),
  stern: Object.freeze({ en: 'Critical Fix', zh: '严厉敲打', ru: 'Важный разбор', es: 'Corrección clave' }),
  shocked: Object.freeze({ en: 'Turning Blunder', zh: '致命警报', ru: 'Опасный момент', es: 'Alerta crítica' }),
  proud: Object.freeze({ en: 'Clutch Play', zh: '高光表扬', ru: 'Отличный момент', es: 'Gran jugada' }),
  analytical: Object.freeze({ en: 'Tactical Read', zh: '冷静剖析', ru: 'Тактический взгляд', es: 'Lectura táctica' }),
  empathetic: Object.freeze({ en: 'Stay Composed', zh: '稳住心态', ru: 'Спокойный разбор', es: 'Mantén la calma' }),
  investigating: Object.freeze({ en: 'Watching Replay', zh: '正在查录像', ru: 'Смотрит реплей', es: 'Revisando replay' }),
});

const PLAYED_HERO_COPY = Object.freeze({
  archetype: Object.freeze({
    en: 'Your Hero Self-Coach',
    zh: '本局所玩英雄亲授',
    ru: 'Ваш герой-тренер',
    es: 'Tu propio héroe',
  }),
  tagline: Object.freeze({
    en: 'Coached directly by the exact hero you piloted in this match (all 128 heroes).',
    zh: '由你本局亲手操刀的英雄直接面对面复盘（覆盖全部 128 位英雄）。',
    ru: 'Разбор от лица героя, которым вы играли в этом матче (все 128 героев).',
    es: 'Entrenamiento directo del héroe que jugaste en esta partida (los 128 héroes).',
  }),
  greeting: Object.freeze({
    en: 'You piloted me in this match — let us review every decision together.',
    zh: '这局是你操刀的我——来吧，我亲自带你把每个关键决定复盘清楚。',
    ru: 'Ты управлял мной в этом матче — давай вместе разберём каждое решение.',
    es: 'Me piloteaste en esta partida: revisemos juntos cada decisión clave.',
  }),
  leadIns: Object.freeze({
    opening: Object.freeze({ en: 'Looking back at how you piloted me:', zh: '回头看这局你玩我的表现：', ru: 'Вот как ты сыграл за меня:', es: 'Viendo cómo me jugaste esta partida:' }),
    mistake: Object.freeze({ en: 'Here is where we could have played me much sharper:', zh: '这一波其实可以把我玩得更致命：', ru: 'Здесь мы могли сыграть намного острее:', es: 'Aquí pudimos exprimirme mucho mejor:' }),
    highlight: Object.freeze({ en: 'That was my true power — well played:', zh: '这波打出了我的真正威力，干得好：', ru: 'Вот она, моя настоящая сила:', es: 'Ese fue mi verdadero poder, bien jugado:' }),
    drill: Object.freeze({ en: 'Next time you pick me, lock in this rule:', zh: '下次再选我，记住这一条实战信号：', ru: 'В следующий раз, когда выберешь меня, помни это:', es: 'La próxima vez que me elijas, aplica esta regla:' }),
  }),
});

const langKey = (lang) => (lang === 'zh' || lang === 'ru' || lang === 'es' ? lang : 'en');
const pickL = (bi, lang) => bi?.[langKey(lang)] ?? bi?.en ?? '';

/**
 * Resolve complete display & voice metadata for a chosen coach persona.
 * @param {string | null | undefined} coachId
 * @param {{ matchHeroKey?: string | null, matchHeroName?: string | null, lang?: string, surface?: 'pvp' | 'pve' }} [ctx]
 */
export function resolveCoachPersona(coachId, ctx = {}) {
  const L = langKey(ctx.lang);
  const parsed = parseCoachId(coachId);
  const effectiveId = parsed ?? (ctx.surface === 'pve' ? DEFAULT_PVE_COACH_ID : DEFAULT_PVP_COACH_ID);

  if (effectiveId === PLAYED_HERO_COACH_ID && ctx.matchHeroKey) {
    const heroSlug = String(ctx.matchHeroKey).trim().toLowerCase();
    const displayName = (typeof ctx.matchHeroName === 'string' && ctx.matchHeroName.trim())
      ? ctx.matchHeroName.trim()
      : heroSlug.replace(/_/g, ' ');
    return {
      id: PLAYED_HERO_COACH_ID,
      isPlayedHero: true,
      heroKey: heroSlug,
      name: displayName,
      archetype: pickL(PLAYED_HERO_COPY.archetype, L),
      tagline: pickL(PLAYED_HERO_COPY.tagline, L),
      greeting: pickL(PLAYED_HERO_COPY.greeting, L),
      voice: { pitch: 0.96, rate: 1.0 },
      leadIns: {
        opening: pickL(PLAYED_HERO_COPY.leadIns.opening, L),
        mistake: pickL(PLAYED_HERO_COPY.leadIns.mistake, L),
        highlight: pickL(PLAYED_HERO_COPY.leadIns.highlight, L),
        drill: pickL(PLAYED_HERO_COPY.leadIns.drill, L),
      },
      promptTone: `Speak in-character as the Dota 2 hero ${displayName} coaching the player who piloted you in this match: vivid, direct, first-person partnership ("you piloted me", "next time you pick me"), concise and practical.`,
    };
  }

  const sig = SIGNATURE_BY_ID.get(effectiveId) ?? SIGNATURE_COACHES[0];
  return {
    id: sig.id,
    isPlayedHero: false,
    heroKey: sig.heroKey,
    name: pickL(sig.name, L),
    archetype: pickL(sig.archetype, L),
    tagline: pickL(sig.tagline, L),
    greeting: pickL(sig.greeting, L),
    voice: sig.voice,
    leadIns: {
      opening: pickL(sig.leadIns.opening, L),
      mistake: pickL(sig.leadIns.mistake, L),
      highlight: pickL(sig.leadIns.highlight, L),
      drill: pickL(sig.leadIns.drill, L),
    },
    promptTone: sig.promptTone,
  };
}

/** Parse a `m:ss` (or `-m:ss`) clock string into integer seconds, or null. */
export function parseClockSec(raw) {
  if (typeof raw !== 'string') return null;
  const m = raw.match(/(^|[^\d:])(-)?(\d{1,3}):([0-5]\d)(?!\d)/);
  if (!m) return null;
  const sign = m[2] ? -1 : 1;
  return sign * (Number(m[3]) * 60 + Number(m[4]));
}

function firstClockOf(evidence, fallbackText) {
  for (const ev of Array.isArray(evidence) ? evidence : []) {
    const raw = typeof ev?.clock === 'string' ? ev.clock : typeof ev?.fact === 'string' ? ev.fact : '';
    const m = raw.match(/(-?\d{1,3}:[0-5]\d)/);
    if (m) {
      const sec = parseClockSec(m[1]);
      if (sec != null) return { clockSec: Math.max(0, sec), clockText: m[1] };
    }
  }
  if (typeof fallbackText === 'string') {
    const m = fallbackText.match(/(-?\d{1,3}:[0-5]\d)/);
    if (m) {
      const sec = parseClockSec(m[1]);
      if (sec != null) return { clockSec: Math.max(0, sec), clockText: m[1] };
    }
  }
  return { clockSec: null, clockText: null };
}

function collectRefs(evidence) {
  const out = [];
  for (const ev of Array.isArray(evidence) ? evidence : []) {
    for (const r of Array.isArray(ev?.refs) ? ev.refs : []) {
      if (typeof r === 'string' && r && !out.includes(r)) out.push(r);
    }
  }
  return out.slice(0, 4);
}

const URGENT_RE = /bkb|black king bar|黑皇|买活|buyback|未按|没按|ready|白给|团灭|高地|dieback|байбэк|не нажал/i;

export function moodLabel(mood, lang) {
  return pickL(MOOD_LABELS[mood] ?? MOOD_LABELS.analytical, lang);
}

const SCENE_BADGES = Object.freeze({
  opening: Object.freeze({ en: 'Verdict', zh: '开场定调', ru: 'Главный вывод', es: 'Veredicto' }),
  mistake: Object.freeze({ en: 'Key Turning Point', zh: '关键复盘', ru: 'Ключевой момент', es: 'Punto clave' }),
  highlight: Object.freeze({ en: 'Highlight', zh: '高光操作', ru: 'Сильный момент', es: 'Jugada destacada' }),
  drill: Object.freeze({ en: 'Next-Game Order', zh: '下局军令', ru: 'Цель на матч', es: 'Orden próxima partida' }),
});

function quickQuestionsForScene(kind, title, clockText, lang) {
  const L = langKey(lang);
  const at = clockText ? (L === 'zh' ? `${clockText} 这波` : L === 'ru' ? `в ${clockText}` : L === 'es' ? `en el ${clockText}` : `at ${clockText}`) : '';
  if (kind === 'mistake') {
    if (L === 'zh') {
      return [
        at ? `${at}我第一步具体应该怎么做？` : `关于「${title}」，实战第一步怎么改？`,
        at ? `${at}我的出装或技能顺序有更好的选择吗？` : '这波如果换出装或站位能打赢吗？',
      ];
    }
    if (L === 'ru') {
      return [
        at ? `Какой первый шаг мне стоило сделать ${at}?` : `Как исправить «${title}» на практике?`,
        at ? `Какой предмет или позиция помогли бы ${at}?` : 'Какая сборка лучше подходила для этого момента?',
      ];
    }
    if (L === 'es') {
      return [
        at ? `¿Cuál debió ser mi primer movimiento ${at}?` : `¿Cómo corrijo "${title}" en la práctica?`,
        at ? `¿Qué objeto o posición me habría salvado ${at}?` : '¿Qué compra alternativa habría funcionado mejor aquí?',
      ];
    }
    return [
      at ? `What should my exact first move have been ${at}?` : `How do I fix "${title}" step by step?`,
      at ? `Would a different item or position have swung the fight ${at}?` : 'Would a different item timing have changed this?',
    ];
  }
  if (kind === 'highlight') {
    if (L === 'zh') return ['这波打得好的核心条件是什么？下局怎么复现？'];
    if (L === 'ru') return ['Почему этот момент сработал и как повторить его снова?'];
    if (L === 'es') return ['¿Por qué funcionó tan bien esta jugada y cómo repetirla?'];
    return ['What made this play work, and how do I replicate it next game?'];
  }
  if (L === 'zh') return ['把这局最关键的一条改法拆成对局里的触发信号。', '下局遇到类似阵容，我前 15 分钟节奏怎么安排？'];
  if (L === 'ru') return ['Разбей главное исправление на чёткий сигнал в игре.', 'Как выстроить первые 15 минут против похожего драфта?'];
  if (L === 'es') return ['Convierte el ajuste principal en una señal visual dentro de la partida.', '¿Cómo planear los primeros 15 minutos contra un draft similar?'];
  return ['Turn the top fix into one clear on-screen cue for my next match.', 'How should I pace my first 15 minutes against a similar draft?'];
}

/**
 * Deterministically transform any verified `DeepReview` into a playable Hero Digital-Human
 * interactive theater briefing (3–5 scenes synchronized with the 2D tactical minimap).
 *
 * Every factual claim, clock, and evidence record comes verbatim from the already-verified
 * review — zero new numbers or claims are ever invented here.
 *
 * @param {any} review
 * @param {{ coachId?: string | null, lang?: string, heroKey?: string | null, heroName?: string | null, won?: boolean | null }} [opts]
 */
export function buildBriefingScenes(review, opts = {}) {
  const L = langKey(opts.lang ?? review?.lang);
  const coach = resolveCoachPersona(opts.coachId, {
    matchHeroKey: opts.heroKey ?? review?.hero ?? null,
    matchHeroName: opts.heroName ?? null,
    lang: L,
    surface: 'pvp',
  });
  const findings = Array.isArray(review?.findings) ? review.findings : [];
  const highlights = Array.isArray(review?.highlights) ? review.highlights : [];
  const story = Array.isArray(review?.story) ? review.story : [];
  const won = typeof opts.won === 'boolean' ? opts.won : null;

  const overallMood = won === true
    ? (findings.length === 0 ? 'proud' : 'fired_up')
    : coach.id === 'crystal_maiden'
      ? 'empathetic'
      : coach.id === 'oracle'
        ? 'analytical'
        : 'stern';

  const scenes = [];

  // Scene 0: Opening Verdict
  const verdict = typeof review?.verdict === 'string' ? review.verdict.trim() : '';
  const verdictClock = firstClockOf(
    story[0]?.evidence ?? review?.game_plan?.evidence,
    verdict || story[0]?.clock,
  );
  const firstTurnClock = verdictClock.clockSec != null
    ? verdictClock
    : firstClockOf(findings[0]?.evidence, verdict);
  if (verdict) {
    scenes.push({
      id: 'opening',
      kind: 'opening',
      mood: overallMood,
      badge: pickL(SCENE_BADGES.opening, L),
      title: coach.name,
      leadIn: coach.leadIns.opening,
      line: verdict,
      clockSec: firstTurnClock.clockSec,
      clockText: firstTurnClock.clockText,
      cue: null,
      evidence: (review?.game_plan?.evidence ?? findings[0]?.evidence ?? []).slice(0, 2),
      refs: collectRefs(review?.game_plan?.evidence ?? findings[0]?.evidence ?? []),
      quickQuestions: quickQuestionsForScene('opening', verdict, firstTurnClock.clockText, L),
    });
  }

  // Scenes 1..3: Key findings (high-leverage mistakes & fixes)
  findings.slice(0, 3).forEach((f, idx) => {
    const claim = typeof f?.claim === 'string' ? f.claim.trim() : '';
    if (!claim) return;
    const title = typeof f?.title === 'string' && f.title.trim() ? f.title.trim() : `${pickL(SCENE_BADGES.mistake, L)} #${idx + 1}`;
    const clk = firstClockOf(f.evidence, claim);
    const urgent = URGENT_RE.test(claim) || URGENT_RE.test(title);
    const mood = coach.id === 'crystal_maiden'
      ? 'empathetic'
      : urgent
        ? 'shocked'
        : coach.id === 'oracle'
          ? 'analytical'
          : 'stern';
    const act = Array.isArray(f.actions) && f.actions[0] ? f.actions[0] : null;
    const cue = act
      ? {
          when: typeof act.when === 'string' ? act.when.trim() : '',
          do: typeof act.do === 'string' ? act.do.trim() : '',
          why: typeof act.why === 'string' ? act.why.trim() : '',
          items: Array.isArray(act.items) ? act.items.filter((x) => typeof x === 'string') : [],
        }
      : null;
    scenes.push({
      id: `finding-${idx}`,
      kind: 'mistake',
      findingIndex: idx,
      mood,
      badge: `${pickL(SCENE_BADGES.mistake, L)} ${idx + 1}/${Math.min(3, findings.length)}`,
      title,
      leadIn: coach.leadIns.mistake,
      line: claim,
      clockSec: clk.clockSec,
      clockText: clk.clockText,
      cue,
      evidence: Array.isArray(f.evidence) ? f.evidence : [],
      refs: collectRefs(f.evidence),
      quickQuestions: quickQuestionsForScene('mistake', title, clk.clockText, L),
    });
  });

  // Optional Highlight Scene
  const topHighlight = highlights[0];
  if (topHighlight && typeof topHighlight.detail === 'string' && topHighlight.detail.trim()) {
    const clk = firstClockOf(topHighlight.evidence, topHighlight.detail);
    scenes.push({
      id: 'highlight-0',
      kind: 'highlight',
      mood: 'proud',
      badge: pickL(SCENE_BADGES.highlight, L),
      title: typeof topHighlight.title === 'string' && topHighlight.title.trim() ? topHighlight.title.trim() : pickL(SCENE_BADGES.highlight, L),
      leadIn: coach.leadIns.highlight,
      line: topHighlight.detail.trim(),
      clockSec: clk.clockSec,
      clockText: clk.clockText,
      cue: null,
      evidence: Array.isArray(topHighlight.evidence) ? topHighlight.evidence : [],
      refs: collectRefs(topHighlight.evidence),
      quickQuestions: quickQuestionsForScene('highlight', topHighlight.title ?? '', clk.clockText, L),
    });
  }

  // Next-Game Drill Order (distilled strictly from finding[0].actions[0] or game_plan.why)
  const firstAction = findings[0]?.actions?.[0] ?? null;
  const drillOrder = firstAction && typeof firstAction.do === 'string' && firstAction.do.trim()
    ? {
        title: typeof findings[0]?.title === 'string' && findings[0].title.trim()
          ? findings[0].title.trim()
          : pickL(SCENE_BADGES.drill, L),
        when: typeof firstAction.when === 'string' ? firstAction.when.trim() : '',
        do: firstAction.do.trim(),
        items: Array.isArray(firstAction.items) ? firstAction.items.filter((x) => typeof x === 'string') : [],
      }
    : (typeof review?.game_plan?.why === 'string' && review.game_plan.why.trim()
      ? { title: pickL(SCENE_BADGES.drill, L), when: '', do: review.game_plan.why.trim(), items: [] }
      : null);

  if (drillOrder) {
    scenes.push({
      id: 'drill-order',
      kind: 'drill',
      mood: 'fired_up',
      badge: pickL(SCENE_BADGES.drill, L),
      title: drillOrder.title,
      leadIn: coach.leadIns.drill,
      line: drillOrder.do,
      clockSec: firstTurnClock.clockSec,
      clockText: firstTurnClock.clockText,
      cue: drillOrder.when || drillOrder.items.length
        ? { when: drillOrder.when, do: drillOrder.do, why: '', items: drillOrder.items }
        : null,
      evidence: [],
      refs: collectRefs(findings[0]?.evidence ?? []),
      quickQuestions: quickQuestionsForScene('drill', drillOrder.title, null, L),
    });
  }

  return {
    coach,
    overallMood,
    openingLine: verdict,
    scenes,
    drillOrder,
  };
}

const TOOL_NARRATION = Object.freeze({
  death_context: Object.freeze({
    axe: Object.freeze({ en: 'Checking how you died there — no hiding!', zh: '让我放大看一眼这波你怎么死的！', ru: 'Смотрю, как ты умер — ничего не скроешь!', es: 'Revisando cómo moriste ahí, ¡sin excusas!' }),
    default: Object.freeze({ en: 'Inspecting that death window in the replay…', zh: '正在回看这次阵亡前的血量与技能状态…', ru: 'Разбираю обстоятельства этой смерти…', es: 'Analizando los segundos previos a esa muerte…' }),
  }),
  fight_report: Object.freeze({
    axe: Object.freeze({ en: 'Checking who showed up to fight and who farmed!', zh: '看看每波团谁到场了、谁还在刷野！', ru: 'Проверяю, кто пришёл в драку, а кто фармил!', es: '¡Viendo quién peleó y quién se quedó farmeando!' }),
    default: Object.freeze({ en: 'Reviewing teamfight setups and cooldowns…', zh: '正在盘点关键团战的开团与人数状态…', ru: 'Проверяю подготовку и составы в драках…', es: 'Revisando la preparación de cada pelea…' }),
  }),
  fight_timeline: Object.freeze({
    default: Object.freeze({ en: 'Rewinding the fight second by second…', zh: '正在逐秒回放这波团战的技能与走位…', ru: 'Перематываю драку секунда за секундой…', es: 'Rebobinando la pelea segundo a segundo…' }),
  }),
  item_analysis: Object.freeze({
    invoker: Object.freeze({ en: 'Auditing your item timings against optimal craft…', zh: '正在核对你的出装节奏与克制选择…', ru: 'Сверяю тайминги твоих предметов с идеалом…', es: 'Auditando tus tiempos de objetos al detalle…' }),
    default: Object.freeze({ en: 'Checking your item timings and counter builds…', zh: '正在核对出装时间点与克制装备…', ru: 'Проверяю тайминги и сборку предметов…', es: 'Revisando tiempos de compra y objetos clave…' }),
  }),
  economy_and_tempo: Object.freeze({
    oracle: Object.freeze({ en: 'Tracing where the gold and tempo window shifted…', zh: '正在推演经济差与双方节奏窗口的拐点…', ru: 'Отслеживаю перелом по золоту и темпу…', es: 'Rastreando dónde cambió la ventana de oro y ritmo…' }),
    default: Object.freeze({ en: 'Reading economy pace and map tempo…', zh: '正在查看发育效率与全场节奏窗口…', ru: 'Читаю темп экономики и карты…', es: 'Leyendo ritmo económico y control del mapa…' }),
  }),
  roshan_report: Object.freeze({
    default: Object.freeze({ en: 'Checking Roshan and Aegis timings…', zh: '正在核对肉山与不朽盾节奏…', ru: 'Проверяю тайминги Рошана и Аегиса…', es: 'Revisando tiempos de Roshan y Égida…' }),
  }),
  pve_replay_death_audit: Object.freeze({
    gyrocopter: Object.freeze({ en: 'Checking which boss skill caught you in the .dem!', zh: '正在从录像里揪出是哪个 Boss 技能秒了你！', ru: 'Ищу в реплее, какой скилл босса тебя поймал!', es: '¡Buscando en el .dem qué habilidad del jefe te atrapó!' }),
    default: Object.freeze({ en: 'Auditing PvE deaths and unused saves in the replay…', zh: '正在核对录像里的 PvE 致死技能与未交保命装…', ru: 'Проверяю смерти в PvE и неиспользованные сейвы…', es: 'Auditando muertes PvE y salvamentos sin usar…' }),
  }),
  pve_hero_guide: Object.freeze({
    default: Object.freeze({ en: 'Pulling real N5 telemetry, souvenirs & socket builds…', zh: '正在调取 N5 实测高胜率纪念品与孔位出装…', ru: 'Загружаю реальную статистику N5 по герою…', es: 'Consultando telemetría real N5 de recuerdos y objetos…' }),
  }),
});

/**
 * Render an in-character live narration line when a tool executes during review or chat.
 * Falls back cleanly to `null` when callers want their default tool label.
 */
export function narrateToolStep(coachId, toolName, lang) {
  const L = langKey(lang);
  const entry = TOOL_NARRATION[toolName];
  if (!entry) return null;
  const parsed = parseCoachId(coachId);
  const table = (parsed && entry[parsed]) ? entry[parsed] : entry.default;
  return table ? pickL(table, L) : null;
}
