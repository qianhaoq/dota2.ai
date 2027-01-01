import type { Lang } from '../coach/ui';
import { createCombat } from '../../lib/agent/midway/combat.js';
import { createGuide, fieldSlug, nameOf } from '../../lib/agent/midway/guide.js';
import { createInRun } from '../../lib/agent/midway/inrun.js';
import { createN5Meta } from '../../lib/agent/midway/n5Meta.js';
import { createSouvenirs } from '../../lib/agent/midway/souvenirs.js';
import augments from '../../lib/data/midway/augments.json';
import catalog from '../../lib/data/midway/catalog.json';
import battles from '../../lib/data/midway/battles.json';
import combat from '../../lib/data/midway/combat.json';
import defense from '../../lib/data/midway/defense.json';
import names from '../../lib/data/midway/names.json';
import plays from '../../lib/data/midway/plays.json';
import labels from '../../lib/data/midway/labels.json';
import tactics from '../../lib/data/midway/tactics.json';
import rosterMeta from '../../lib/data/midway/roster_meta.json';
import clears from '../../lib/data/midway/clears.json';
import exchange from '../../lib/data/midway/exchange.json';
import drills from '../../lib/data/midway/drills.json';
import tooltips from '../../lib/data/midway/souvenirs.json';
import n5MetaData from '../../lib/data/midway/n5_meta.json';
import inrunData from '../../lib/data/midway/inrun.json';

export { CHECKED_ON, finalStage, nameOf, roles, stages, timeOf } from '../../lib/agent/midway/guide.js';
export { COGLIACCI_VERIFIED_HP, COGLIACCI_HP_SAMPLE_N, VERIFIED_CLEARS_SAMPLE_N } from '../../lib/agent/midway/n5Meta.js';
export { catalog, plays, labels, tactics, drills, exchange, rosterMeta, n5MetaData, inrunData };
export type Move = keyof typeof drills;
export const moveKeys = Object.keys(drills) as Move[];
export const isMove = (key: string | null): key is Move => key !== null && Object.hasOwn(drills, key);
export const tierNames = [labels.easy, labels.medium, labels.hard];
export const { heroes, heroFor, choicesFor, rollFor, recipesFor, clearsFor, drillFor, heroDrillsFor } =
  createGuide(catalog, rosterMeta, plays, clears, drills, n5MetaData);
/** What the game says a souvenir does, its numbers and its augments. Null for a key the game tables do not hold. */
export const { souvenirFor } = createSouvenirs(catalog, tooltips);
const kit = createCombat(catalog, augments, combat);
/** Valve-verified in-run socket tools, item augment scaling traps, 15 Event NPCs & deterministic souvenir anti-synergy checks. */
export const inrun = createInRun(catalog, augments, names, inrunData);
/** Measured pure-N5 player telemetry across 25,790+ runs shared identically with the AI PvE Coach. */
export const n5Meta = createN5Meta(catalog, augments, kit, battles, clears, n5MetaData, rosterMeta, combat, inrun, defense);

// These are reader links. The model only receives the reviewed facts.
export function references(key: string, lang: Lang) {
  const gameFiles = 'https://github.com/SteamTracking/GameTracking-Dota2/blob/' + catalog.revision + '/game/';
  const locale = lang === 'en' ? '' : '/' + lang;
  const steam = { en: 'english', zh: 'schinese', ru: 'russian', es: 'spanish' }[lang];
  const selected = heroFor(key)!;
  const terms = { en: 'Midway of Madness Puppet King', zh: '迷乱奇境 木偶王', ru: 'Балаган безумия Король кукол', es: 'Circo de la Locura Rey Marioneta' };
  const query = encodeURIComponent(['Dota 2', terms[lang], 'N5', nameOf(selected, lang)].join(' '));
  return {
    valve: 'https://store.steampowered.com/news/app/570/view/689775938650508005?l=' + steam,
    rules: gameFiles + 'dota/pak01_dir/resource/localization/dark_carnival_game_mode_english.txt#L737-L752',
    exchange: gameFiles + 'dota/pak01_dir/scripts/events/dark_carnival/blessings.vdata#L360-L1018',
    economy: gameFiles + 'dota/pak01_dir/scripts/dark_carnival_game_mode.vdata#L243-L317',
    tutorial: gameFiles + 'dota/pak01_dir/resource/localization/dark_carnival_game_mode_english.txt#L90-L119',
    achievement: lang === 'zh' ? 'https://www.dota2.com.cn/article/details/20261210/220546.html'
      : gameFiles + 'dota/pak01_dir/resource/localization/dark_carnival_game_mode_english.txt#L825',
    pool: gameFiles + 'dota/pak01_dir/scripts/dark_carnival_game_mode_item_pool.vdata',
    skills: gameFiles + 'dota_addons/dark_carnival/resource/addon_english.txt',
    codex: lang === 'zh' ? 'https://miluantujian.com/#home' : 'https://miluantujian.com/en/',
    wiki: 'https://midwaywiki.com' + locale + '/souvenirs',
    hero: 'https://midwaymadness.org' + locale + '/heroes/' + fieldSlug(key),
    augments: 'https://midwaymadness.org' + locale + '/augments',
    bestiary: 'https://midwaymadness.org' + locale + '/bosses',
    builds: 'https://midwaymadness.org' + locale + '/leaderboard?difficulty=5',
    stats: 'https://midwaystats.com/hero/' + fieldSlug(key),
    bilibili: 'https://search.bilibili.com/all?keyword=' + query,
    douyin: 'https://www.douyin.com/search/' + query,
    youtube: 'https://www.youtube.com/results?search_query=' + query,
    reddit: 'https://www.reddit.com/r/DotA2/search/?restrict_sr=1&sort=new&q=' +
      encodeURIComponent('Midway of Madness ' + selected.en + ' Puppet King'),
    bosses: 'https://dotacounterpick.com' + locale + '/midway-of-madness',
    strategy: 'https://www.dotaflix.com.br/en/guias/circo-da-loucura-dificuldades-altas',
    video: 'https://www.youtube.com/watch?v=IPYsch6cb00',
    china: 'https://www.douyin.com/video/7718395464424492339',
    spanish: 'https://www.youtube.com/watch?v=LIe7S40l3Z4',
  };
}
