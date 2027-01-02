import { normalizeUiLang, SUPPORTED_LANGS } from '../aiLanguage.js';

export const SITE = 'https://dota2.ai';
/**
 * The card shown when a link has no picture of its own (the home page, a whole match): without one, QQ,
 * Discord and X show a bare line of text. Made from scripts/og-card.html (1200×630).
 */
export const DEFAULT_IMAGE = `${SITE}/og-card.png`;

export const GENERIC = {
  en: {
    title: 'dota2.ai — a Dota 2 post-match coach that shows its evidence',
    description: 'Paste a match ID, pick your hero, get the two or three things most worth fixing — each with the numbers behind it and what to do next game.',
  },
  zh: {
    title: 'dota2.ai — 拿证据说话的 Dota 2 赛后教练',
    description: '贴一个比赛 ID，选你玩的英雄，得到最值得改的两三件事：每条都附依据，并告诉你下一局怎么做。',
  },
  ru: {
    title: 'dota2.ai — тренер по Dota 2, который разбирает реплей с фактами',
    description: 'Вставьте ID матча, выберите своего героя и получите 2–3 главные ошибки с доказательствами из реплея и планом на следующую игру.',
  },
  es: {
    title: 'dota2.ai — entrenador de Dota 2 que analiza tu repetición con pruebas',
    description: 'Pega el ID de partida, elige tu héroe y obtén los 2 o 3 errores más importantes con datos de la repetición y qué cambiar en la próxima partida.',
  },
};

// Only these landing pages vary by language alone. Never build discovery links
// from the SPA catch-all, a request host, a player ID or a user's query string.
const PAGES = {
  '/': GENERIC,
  '/community': {
    en: { title: 'Community Discussions · dota2.ai', description: 'Discuss Dota 2 replays, share strategies and give feedback on the coaching tools.' },
    zh: { title: '玩家讨论区 · dota2.ai', description: '和其他玩家讨论 Dota 2 对局复盘、英雄打法与版本变化，分享工具使用心得和建议。' },
    ru: { title: 'Обсуждения сообщества · dota2.ai', description: 'Обсуждайте реплеи Dota 2, делитесь тактикой и предлагайте улучшения для инструментов разбора.' },
    es: { title: 'Foro de la comunidad · dota2.ai', description: 'Comenta partidas de Dota 2, comparte estrategias y sugiere mejoras para las herramientas de análisis.' },
  },
  '/patch': {
    en: { title: 'Dota 2 patch notes and advice · dota2.ai', description: 'See what changed for heroes and items in the latest patch and ask how it affects your games.' },
    zh: { title: 'Dota 2 版本更新与版本顾问 · dota2.ai', description: '查看新版本的英雄和物品改动，向版本顾问询问这些调整对打法的影响。' },
    ru: { title: 'Обновления Dota 2 и советы по патчу · dota2.ai', description: 'Узнайте, что изменилось у героев и предметов в новом патче и как это повлияет на вашу игру.' },
    es: { title: 'Notas y consejos del parche de Dota 2 · dota2.ai', description: 'Consulta los cambios de héroes y objetos del último parche y pregunta cómo afectan a tus partidas.' },
  },
  '/study': {
    en: { title: 'Dota 2 hero studies · dota2.ai', description: 'Compare high-ranked matches by hero. Read the lane, item timings, rotations and key plays.' },
    zh: { title: 'Dota 2 英雄复盘库 · dota2.ai', description: '按英雄读高分录像，看对线组合、换血、技能加点、出装时间和中期转线。' },
    ru: { title: 'Разборы героев Dota 2 · dota2.ai', description: 'Сравнивайте матчи высокого рейтинга, линии, прокачку способностей, предметы и перемещения героев.' },
    es: { title: 'Estudios de héroes de Dota 2 · dota2.ai', description: 'Compara partidas de alto nivel por héroe, rivales en línea, habilidades, objetos y rotaciones.' },
  },
  '/developers': {
    en: { title: 'Connect to dota2.ai', description: 'Set up the desktop plugin, MCP, the CLI or the HTTP API to review Dota 2 matches.' },
    zh: { title: '接入 dota2.ai', description: '了解如何通过桌面插件、MCP、命令行或 HTTP API 复盘 Dota 2 比赛。' },
    ru: { title: 'Подключение к dota2.ai', description: 'Настройте плагин для компьютера, MCP, командную строку или HTTP API для разбора матчей Dota 2.' },
    es: { title: 'Conéctate a dota2.ai', description: 'Configura el complemento de escritorio, MCP, la CLI o la API HTTP para analizar partidas de Dota 2.' },
  },
  '/stats': {
    en: { title: 'Usage & Traffic Monitor · dota2.ai', description: 'Explore daily traffic and the number of replay parses, reviews and chats by channel.' },
    zh: { title: '使用统计 · dota2.ai', description: '查看每日访问量以及各渠道的录像解析、复盘和对话次数。' },
    ru: { title: 'Активность на dota2.ai', description: 'Смотрите посещаемость по дням и число обработанных реплеев, разборов и чатов по каналам.' },
    es: { title: 'Uso de dota2.ai', description: 'Consulta el tráfico diario y el número de repeticiones procesadas, análisis y chats por canal.' },
  },
};

const pageUrl = (path, lang) => SITE + path + (lang === 'en' ? '' : `?lang=${lang}`);

export const PUBLIC_PATHS = Object.keys(PAGES);
export const PUBLIC_URLS = PUBLIC_PATHS.flatMap(path => SUPPORTED_LANGS.map(lang => pageUrl(path, lang)));

/**
 * Shared by the initial HTTP response and subsequent browser navigation.
 * @param {string} pathname
 * @param {string | null} language URL language on the server, resolved UI language in the browser.
 */
export function publicPageMeta(pathname, language) {
  const lower = pathname.toLowerCase().replace(/\/$/, '') || '/';
  const path = lower === '/index.html' ? '/' : lower;
  if (!Object.hasOwn(PAGES, path)) return null;
  const lang = normalizeUiLang(language);
  const url = pageUrl(path, lang);
  const alternates = SUPPORTED_LANGS.map(code => [code, pageUrl(path, code)]);
  alternates.push(['x-default', pageUrl(path, 'en')]);
  const { title, description } = PAGES[path][lang];
  return { title, description, lang, url, canonical: url, alternates };
}
