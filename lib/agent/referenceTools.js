/**
 * Reference tools: Dota 2 knowledge the repository already holds, for the model to look up instead of recalling
 * (#405, A). Each answers a question of fact — what an item does on this game's patch, a hero's base numbers, how two
 * heroes do against each other in public games, what this patch changed — with its source and sample. What it means
 * for this game is the model's to judge.
 *
 * - item_info: the item as it was on the game's release (lib/agent/patchData.js): cost, components, bonuses, its
 *   active and passive text, notes.
 * - hero_info: a hero's attribute, attack type, Valve's roles and base numbers (lib/data/constants/heroes.json, the
 *   site's table of the current patch; a game on another patch is told so).
 * - hero_matchup: two heroes against each other in public games by bracket (STRATZ, lib/coach/matchupsRank.js): the
 *   win rate against the hero's own, and the lane against its own lanes. Too few games is no answer, never "even".
 * - patch_changes: what the newest patch's notes (lib/coach/data/patch-notes.json) say about a hero or an item.
 */
import { lazyDataJson } from '../data/jsonLoader.js';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { resolveHeroEntity, resolveItemKey } from '../data/entityResolver.js';
import { currentAghsUpgrades, patchData, patchForGame } from './patchData.js';
import { normalizeUiLang } from '../aiLanguage.js';
import { BRACKETS, BRACKET_LABEL, RANK_SOURCE, heroVsRank, laneVsRank, reviewBracket } from '../data/reference/matchupsRank.js';
import { MATCHUP_SOURCE, heroVs, itemLifts, laneMatchup } from '../data/reference/matchups.js';
import { wikiItemMeta } from '../data/wiki/query.js';
import { kbItem, kbMeta } from '../data/kb/query.js';

const ITEM_NAMES = lazyDataJson('reference/data/names.json', { pick: 'items' });
const CONST_ITEMS = lazyDataJson('constants/items.json');
const HEROES = lazyDataJson('constants/heroes.json');
const HEROES_META = lazyDataJson('constants/meta.json');
const NOTES = lazyDataJson('reference/data/patch-notes.json');

const fail = (error, extra = {}) => ({ error, ...extra });
const pct = (x) => Math.round(x * 1000) / 10;
const norm = (s) => String(s ?? '').trim().toLowerCase();
const slug = (s) => norm(s).replace(/^npc_dota_hero_/, '').replace(/^item_/, '').replace(/[\s'-]+/g, '_');
const pick = (o, lang) => (o && typeof o === 'object' ? o[lang] ?? o.en ?? null : o ?? null);
const majorOf = (name) => (typeof name === 'string' ? name.match(/^\d+\.\d+/)?.[0] ?? null : null);

/** The hero a model names: by key ("sven", "npc_dota_hero_sven"), official EN/ZH/RU name, or curated legacy/community alias. */
function heroOf(x) {
  return resolveHeroEntity(x, { allowNumericId: false, allowLegacyAliases: true });
}

/** The item a model names: by key ("black_king_bar", "item_black_king_bar"), EN/ZH/RU nickname, or official name. */
function itemKeyOf(x, items) {
  return resolveItemKey(x, items);
}

/** `match_patch_data`'s kinds. An item is asked for as `item` or `items`, one name or a list (#766). */
export const PATCH_DATA_KINDS = ['abilities', 'item', 'items', 'hero', 'patch'];
/** How many items one `match_patch_data` call answers. */
export const PATCH_DATA_ITEMS_PER_CALL = 6;

/**
 * A list of items, each answered by `one`. A list longer than one call answers is not cut in silence: the names
 * left out come back under `not_answered`, so the model knows it has not been told about them.
 */
export function itemsInfo(names, one) {
  const asked = names.slice(0, PATCH_DATA_ITEMS_PER_CALL);
  const rest = names.slice(PATCH_DATA_ITEMS_PER_CALL);
  return { items: asked.map(one), ...(rest.length ? { not_answered: rest } : {}) };
}

export function itemInfo(trace, args = {}, ctx = {}) {
  const pd = ctx.patchData ?? patchForGame(trace.match_id, ctx.match);
  const key = itemKeyOf(args.item, pd.items);
  if (!key) return fail('unknown_item', { hint: 'use the item key as the replay or build_check names it, e.g. "black_king_bar", or its English name' });
  const it = pd.items[key];
  const lang = normalizeUiLang(ctx.lang);
  const rawWikiMeta = wikiItemMeta(key, ctx.wikiOpts);
  const wikiMeta = rawWikiMeta
    ? {
        wiki_patch: rawWikiMeta.wiki_patch,
        ...(typeof rawWikiMeta.tempest_clonable === 'boolean' ? { tempest_clonable: rawWikiMeta.tempest_clonable } : {}),
        ...(rawWikiMeta.disassemble ? { disassemble: rawWikiMeta.disassemble } : {}),
        ...(rawWikiMeta.shareability ? { shareability: rawWikiMeta.shareability } : {}),
        ...(rawWikiMeta.has_notes ? { has_notes: true } : {}),
      }
    : null;
  // Prefer release-snapshot `it.cd`/`it.mc` (from Valve game files via coach-patch-snapshots.mjs);
  // for older snapshots that predate cd/mc extraction, fall back to constants/items.json ONLY on its exact
  // letter release (`pd.name === HEROES_META.patch`, e.g. 7.42), or to release-exact KB Wiki cd/mc when
  // `pd.name === kbPatch`. Never copy 7.42 cd/mc onto a different letter or historical release — missing
  // source stays omitted + gaps.
  const kbM = kbMeta(ctx.kbOpts);
  const kbPatch = kbM?.target_patch ?? null;
  const kbMajor = majorOf(kbPatch);
  const kbSameMajor = pd.exact && Boolean(kbMajor) && pd.major === kbMajor;
  const kbItemEntry = kbSameMajor ? kbItem(key, ctx.kbOpts)?.item ?? null : null;
  const constItems = ctx.constItems ?? CONST_ITEMS;
  const exactConstRelease = pd.exact && pd.name === HEROES_META.patch;
  const constItem = exactConstRelease ? constItems?.[key] ?? null : null;
  const exactKbRelease = pd.exact && Boolean(kbPatch) && pd.name === kbPatch && ctx.constItems === undefined;
  const kbCd = exactKbRelease && Number.isFinite(kbItemEntry?.cd) && kbItemEntry.cd > 0 ? kbItemEntry.cd : null;
  const kbMc = exactKbRelease && Number.isFinite(kbItemEntry?.mc) && kbItemEntry.mc > 0 ? kbItemEntry.mc : null;
  const constCd = typeof constItem?.cd === 'number' && Number.isFinite(constItem.cd) && constItem.cd > 0 ? constItem.cd : null;
  const constMc = typeof constItem?.mc === 'number' && Number.isFinite(constItem.mc) && constItem.mc > 0 ? constItem.mc : null;
  const cooldown = Number.isFinite(it.cd) && it.cd > 0 ? it.cd : (constCd ?? kbCd);
  const manaCost = Number.isFinite(it.mc) && it.mc > 0 ? it.mc : (constMc ?? kbMc);
  const snapshotHasItemCdMc = ctx.constItems === undefined
    && Object.values(pd.items ?? {}).some((x) => (Number.isFinite(x?.cd) && x.cd > 0) || (Number.isFinite(x?.mc) && x.mc > 0));
  const hasCdMcSource = Boolean(snapshotHasItemCdMc || constItem || (exactKbRelease && kbItemEntry && (kbCd != null || kbMc != null)));
  const cdMcGaps = pd.exact && !Number.isFinite(it.cd) && !Number.isFinite(it.mc) && !hasCdMcSource
    ? (exactConstRelease
      ? [{ topic: 'item_cooldown_mana_cost', reason: 'not_in_constants_item_data' }]
      : [{ topic: 'item_cooldown_mana_cost', reason: `cooldown_mana_cost_not_in_release_snapshot_for_${pd.name}` }])
    : [];
  const kbUnchanged = kbItemEntry && (pd.name === kbPatch
    || JSON.stringify(pd.items?.[key] ?? null) === JSON.stringify(patchData(kbPatch)?.items?.[key] ?? null));
  const kbMechanics = kbUnchanged && (kbItemEntry.dispel_tier || kbItemEntry.active_mechanics || (Array.isArray(kbItemEntry.capabilities) && kbItemEntry.capabilities.length))
    ? {
        ...(kbItemEntry.dispel_tier ? { dispel_tier: kbItemEntry.dispel_tier } : {}),
        ...(Array.isArray(kbItemEntry.capabilities) && kbItemEntry.capabilities.length ? { capabilities: kbItemEntry.capabilities } : {}),
        ...(kbItemEntry.active_mechanics ? { active_mechanics: kbItemEntry.active_mechanics } : {}),
      }
    : null;
  return {
    ref: `item_info:${key}`, item: key, name: ITEM_NAMES[key]?.[lang] ?? ITEM_NAMES[key]?.en ?? it.dname ?? key,
    patch: pd.name, patch_exact: pd.exact,
    cost: Number.isFinite(it.cost) ? it.cost : null,
    components: Array.isArray(it.components) ? it.components.map((c) => ITEM_NAMES[c]?.[lang] ?? ITEM_NAMES[c]?.en ?? c) : [],
    bonuses: (it.attrib ?? []).filter((a) => a?.key && a.key !== 'max_level' && a.key !== 'model_scale').map((a) => ({ key: a.key, value: a.value })),
    // Valve's own text for what it does (English: the game files').
    abilities: (it.abilities ?? []).map((a) => ({ type: a.type, title: a.title, text: a.description })),
    ...(typeof it.notes === 'string' && it.notes ? { notes: it.notes } : {}),
    // Valve's hint lines: what a number means where the bonuses alone mislead (Witless Shako reduces max mana).
    ...(Array.isArray(it.hint) && it.hint.length ? { hint: it.hint.filter((x) => typeof x === 'string') } : typeof it.hint === 'string' && it.hint ? { hint: [it.hint] } : {}),
    ...(cooldown != null ? { cooldown } : {}),
    ...(manaCost != null ? { mana_cost: manaCost } : {}),
    ...(kbMechanics ? { kb_mechanics: kbMechanics } : {}),
    ...(wikiMeta ? { wiki_meta: wikiMeta } : {}),
    gaps: [
      ...(pd.exact ? [] : [{ topic: 'patch', reason: pd.reason ?? 'release_not_known_exactly' }]),
      ...cdMcGaps,
    ],
  };
}

export function heroInfo(trace, args = {}, ctx = {}) {
  const s = heroOf(args.hero);
  if (!s) return fail('unknown_hero');
  const h = HEROES[String(s.id)] ?? Object.values(HEROES).find((x) => x.id === s.id);
  if (!h) return fail('no_data_for_hero');
  // The game's release only when established: compare full release name (including letter patches like 7.42a)
  // against HEROES_META.patch so letter-patch drift emits an explicit gap instead of being masked by majorOf().
  const pg = patchForGame(trace.match_id, ctx.match);
  const game = pg.exact ? pg.name : null;
  const lang = normalizeUiLang(ctx.lang);
  const aghs = currentAghsUpgrades(s.id, lang, ctx.abilitiesData);
  const num = (v) => (Number.isFinite(v) ? v : null);
  return {
    ref: `hero_info:${s.internalSlug ?? slug(s.internalName)}`, hero: s.internalSlug ?? slug(s.internalName),
    name: lang === 'zh' ? s.nameZh : s.nameEn,
    primary_attribute: { str: 'strength', agi: 'agility', int: 'intelligence', all: 'universal' }[h.primary_attr] ?? h.primary_attr ?? null,
    attack_type: h.attack_type ? norm(h.attack_type) : null,
    roles: h.roles ?? [],
    base: {
      health: num(h.base_health), mana: num(h.base_mana), armor: num(h.base_armor), magic_resistance: num(h.base_mr),
      attack_damage: num(h.base_attack_min) != null && num(h.base_attack_max) != null ? [h.base_attack_min, h.base_attack_max] : null,
      // OpenDota's table: attack_rate is the base attack time (seconds), base_attack_time the base attack speed.
      attack_range: num(h.attack_range), base_attack_time: num(h.attack_rate), base_attack_speed: num(h.base_attack_time), attack_point: num(h.attack_point),
      move_speed: num(h.move_speed), day_vision: num(h.day_vision), night_vision: num(h.night_vision),
      strength: num(h.base_str), agility: num(h.base_agi), intelligence: num(h.base_int),
      gain_per_level: { strength: num(h.str_gain), agility: num(h.agi_gain), intelligence: num(h.int_gain) },
    },
    aghanims_scepter: aghs.scepter,
    aghanims_shard: aghs.shard,
    data_patch: HEROES_META.patch,
    // Full per-ability flags and patch-specific cooldowns: hero_abilities.
    gaps: [
      ...(!game ? [{ topic: 'patch', reason: `the game's patch is not established (${pg.reason ?? 'unknown'}); base numbers and Scepter/Shard text are of ${HEROES_META.patch}` }]
        : game !== HEROES_META.patch ? [{ topic: 'patch', reason: `base numbers and Scepter/Shard text are of ${HEROES_META.patch}; the game was on ${game}` }] : []),
      ...(aghs.scepter == null ? [{ topic: 'aghanims_scepter', reason: 'not_in_valve_ability_data' }] : []),
      ...(aghs.shard == null ? [{ topic: 'aghanims_shard', reason: 'not_in_valve_ability_data' }] : []),
    ],
  };
}

export function heroMatchup(trace, args = {}, ctx = {}) {
  const a = heroOf(args.hero); const b = heroOf(args.against);
  if (!a || !b) return fail('unknown_hero');
  const keyA = a.internalSlug ?? slug(a.internalName); const keyB = b.internalSlug ?? slug(b.internalName);
  // The player's bracket when the match data has public medals; else every bracket.
  const view = trace.heroes.find((h) => h.key === ctx.perspective) ?? null;
  const me = view ? (ctx.match?.players ?? []).find((p) => p && p.hero_id === heroByKey(view.key)?.id) : null;
  const known = ctx.match ? reviewBracket(ctx.match.players ?? [], me ?? {}) : null;
  const brackets = known ? [known.key] : BRACKETS;
  const row = (br) => {
    const w = heroVsRank(a.id, b.id, br); const l = laneVsRank(a.id, b.id, br);
    return {
      bracket: pick(BRACKET_LABEL[br], normalizeUiLang(ctx.lang)),
      win: w ? { games: w.n, win_rate: pct(w.wr), own_win_rate: pct(w.base), reading: w.verdict } : null,
      lane_when_they_met: l ? { lanes: l.n, won: pct(l.won), even: pct(l.even), lost: pct(l.lost), own_lanes_won: pct(l.base.won), own_lanes_lost: pct(l.base.lost), reading: l.verdict } : null,
    };
  };
  const rows = brackets.map(row);
  const proWr = heroVs(a.id, b.id);
  const proLane = laneMatchup(a.id, b.id);
  const yourLifts = itemLifts(a.id, b.id);
  const theirLifts = itemLifts(b.id, a.id);
  const hasPro = Boolean(proWr || proLane || yourLifts.length || theirLifts.length);
  const proMatches = hasPro
    ? {
        win_rate: proWr ? { games: proWr.n, win_rate: pct(proWr.wr), own_win_rate: pct(proWr.base), reading: proWr.verdict } : null,
        lane_at_10_00: proLane ? { lanes: proLane.n, gold10_mean: proLane.mean, gold10_p25: proLane.p25, gold10_p75: proLane.p75, ahead_pct: pct(proLane.ahead), reading: proLane.verdict } : null,
        ...(yourLifts.length ? { pro_items_built_more_by_hero: yourLifts.slice(0, 5).map((x) => ({ item: x.key, rate: pct(x.rate), usual: pct(x.base), games: x.n })) } : {}),
        ...(theirLifts.length ? { pro_items_built_more_by_against: theirLifts.slice(0, 5).map((x) => ({ item: x.key, rate: pct(x.rate), usual: pct(x.base), games: x.n })) } : {}),
        source: `OpenDota professional matches since ${MATCHUP_SOURCE.since} (${MATCHUP_SOURCE.games} games)`,
      }
    : null;
  return {
    ref: `matchup:${keyA}:${keyB}`, hero: keyA, against: keyB,
    bracket_basis: known ? (known.basis === 'player' ? 'the player\'s medal' : 'the median public medal of the match') : 'not known: every bracket',
    by_bracket: rows,
    pro_matches: proMatches,
    source: `${RANK_SOURCE.attribution?.en ?? 'STRATZ'}; public matches of ${RANK_SOURCE.patch}, ${RANK_SOURCE.weeks?.count ?? '?'} weeks to ${RANK_SOURCE.weeks?.to ?? '?'}`,
    reading_rule: 'win_rate is hero against that enemy, own_win_rate the hero against everyone; "reading" is favoured / unfavoured only two standard errors away from its own (100+ games, 50+ lanes). pro_matches gives professional match win rate, 10:00 lane gold diff, and items pros build significantly more in this matchup. Reference data only, not this game.',
    gaps: (() => {
      const noPublic = rows.every((r) => !r.win && !r.lane_when_they_met);
      return [
        ...(noPublic ? [{ topic: 'matchup', reason: 'too_few_games' }] : []),
        ...(!noPublic && !hasPro ? [{ topic: 'pro_matchup', reason: 'too_few_pro_games' }] : []),
      ];
    })(),
  };
}

export function patchChanges(trace, args = {}, ctx = {}) {
  const lang = ctx.lang === 'zh' ? 'zh' : 'en';
  const notes = ctx.notes ?? NOTES;
  const pg = patchForGame(trace.match_id, ctx.match);
  // Null when the game's patch is not established (the lookup fell back to the current table).
  const game = pg.exact ? pg.name : null;
  const lines = (list) => (list ?? []).flatMap((g) => (g.lines ?? []).map((l) => ({
    ...(g.about ? { about: g.about } : {}),
    ...(g.name ? { ability: pick(g.name, lang) } : {}),
    ...(g.patch ? { patch: g.patch } : {}),
    text: pick(l, lang),
  })));
  let about; let found;
  if (args.hero != null) {
    const s = heroOf(args.hero);
    if (!s) return fail('unknown_hero');
    about = s.internalSlug ?? slug(s.internalName);
    found = notes.heroes?.[about] ?? null;
    found = found ? lines(found) : [];
  } else if (args.item != null) {
    // An item the site knows (this patch's data or the notes): a name nobody knows is an error, never "no changes".
    const known = itemKeyOf(args.item, pg.items) ?? (notes.items?.[slug(args.item)] ? slug(args.item) : null)
      ?? Object.entries(notes.items ?? {}).find(([, v]) => norm(v?.name?.en) === norm(args.item) || norm(v?.name?.zh) === norm(args.item))?.[0] ?? null;
    if (!known) return fail('unknown_item', { hint: 'use the item key as the replay or build_check names it, or its English name' });
    about = known;
    const it = notes.items?.[about] ?? Object.entries(notes.items ?? {}).find(([, v]) => norm(v?.name?.en) === norm(args.item) || norm(v?.name?.zh) === norm(args.item))?.[1] ?? null;
    if (it && !notes.items?.[about]) about = Object.entries(notes.items).find(([, v]) => v === it)[0];
    found = it ? [
      ...(it.tag ? [{ text: pick(it.tag, lang) }] : []),
      ...(it.lines ?? []).map((l) => ({ text: pick(l, lang) })),
      ...(it.updates ?? []).flatMap((u) => (u.lines ?? []).map((l) => ({
        ...(u.patch ? { patch: u.patch } : {}),
        text: pick(l, lang),
      }))),
    ] : [];
  } else return fail('give_hero_or_item');
  const releaseVersions = Array.isArray(notes.releases) ? notes.releases.map((r) => r?.version).filter(Boolean) : [];
  const gameReleaseIdx = game && releaseVersions.length ? releaseVersions.indexOf(game) : -1;
  const coveredByReleases = releaseVersions.length ? gameReleaseIdx >= 0 : game === notes.version;
  const laterReleases = gameReleaseIdx >= 0 ? releaseVersions.slice(gameReleaseIdx + 1) : [];
  const gaps = !game
    ? [{ topic: 'patch', reason: `the game's patch is not established (${pg.reason ?? 'unknown'}); these are the notes of ${notes.version}` }]
    : !coveredByReleases
      // The notes cover releases up through notes.version: a game on another release may have changes they do not list.
      ? [{ topic: 'patch', reason: `these are the notes of ${notes.version}; the game was on ${game}${pg.hotfix ? ` after the hotfix of ${pg.hotfix}` : ''}, whose later changes they do not list` }]
      : laterReleases.length
        ? [{ topic: 'patch', reason: `these are the notes of ${notes.version} (including later ${laterReleases.join(', ')}); the game was on ${game}${pg.hotfix ? ` after the hotfix of ${pg.hotfix}` : ''}, so changes marked ${laterReleases.join(', ')} were not yet live${pg.hotfix ? ' and hotfix changes are not listed' : ''}` }]
        : pg.hotfix
          ? [{ topic: 'patch', reason: `these are the notes of ${notes.version}; the game was on ${game} after the hotfix of ${pg.hotfix}, whose later changes they do not list` }]
          : [];
  return {
    ref: `patch_notes:${about}`, about, notes_of: notes.version,
    ...(releaseVersions.length ? { releases: releaseVersions } : {}),
    game_patch: game,
    changes: found,
    source: notes.url,
    gaps,
  };
}

const ANY_HERO = { type: 'string', description: 'Hero key as in match_overview (e.g. "sven"), or its English name. Any hero, not only this match\'s.' };
export const REFERENCE_TOOLS = [
  {
    name: 'item_info',
    description: 'What an item is on this game\'s patch: cost, components, bonuses, and Valve\'s text for its active and passive. Look an item up here before saying what it does or what it is for.',
    input_schema: { type: 'object', properties: { item: { type: 'string', description: 'Item key (e.g. "black_king_bar", as build_check and item_timeline name items) or its English name.' } }, required: ['item'], additionalProperties: false },
    run: itemInfo,
  },
  {
    name: 'hero_info',
    description: 'A hero\'s primary attribute, attack type, Valve\'s roles, base numbers (health, armor, attack, range, speed, vision, attribute gain), and official Aghanim\'s Scepter and Aghanim\'s Shard effects (granted abilities and upgrades). For full per-ability flags and patch-specific cooldowns use hero_abilities.',
    input_schema: { type: 'object', properties: { hero: ANY_HERO }, required: ['hero'], additionalProperties: false },
    run: heroInfo,
  },
  {
    name: 'hero_matchup',
    description: 'How one hero does against another in public games (STRATZ), in the player\'s bracket when known: win rate with the other on the enemy team against its own, and how their lanes went when they met. Public games, not this game; too few games gives no answer.',
    input_schema: { type: 'object', properties: { hero: ANY_HERO, against: ANY_HERO }, required: ['hero', 'against'], additionalProperties: false },
    run: heroMatchup,
  },
  {
    name: 'patch_changes',
    description: 'What the newest patch notes say about one hero (abilities, talents, numbers) or one item. Says which patch the notes are of and which the game was on.',
    input_schema: { type: 'object', properties: { hero: ANY_HERO, item: { type: 'string', description: 'Item key or English name.' } }, additionalProperties: false },
    run: patchChanges,
  },
];
