/**
 * Canonical Dota 2 match-type classifier (single source of truth across upstream mappers,
 * scoreboards, review engine benchmarks, PVE blocking, recent lists, and player trends).
 *
 * IDs follow official Valve / OpenDota `dotaconstants` (`lobby_type.json`, `game_mode.json`):
 * - `pve`: Co-op Bots (lobby 4), Local Bots (10), Tutorial (lobby 3 / mode 6, 10),
 *   New Player Mode (lobby 14), Event modes (lobby 12 / mode 7 Diretide, 9 Greeviling, 19 Event),
 *   or explicit `human_players < 10` outside 1v1 Mid.
 * - `turbo`: Turbo mode (`game_mode === 23` or mode label `"Turbo"`).
 * - `custom`: Ability Draft (mode 18), Custom (mode 15), ARDM (mode 20), Mid Only / 1v1 Mid
 *   (lobby 8 / mode 11, 21), Practice (lobby 1, 10 humans), Mutation (mode 24), Featured (lobby 15), etc.
 * - `ranked`: Ranked matchmaking (`lobby_type` 5, 6, 7) in a standard PvP mode.
 * - `unranked`: Standard PvP unranked matchmaking (`lobby_type` 0 normal, 2 tournament, 9 battle_cup, 13 gauntlet).
 * - `unknown`: Missing/insufficient mode & lobby metadata (honors "Unknown is not false": booleans stay `null`).
 */

export const TURBO_GAME_MODE = 23;

export const PVE_LOBBY_TYPES = Object.freeze(new Set([
  3,  // tutorial
  4,  // coop_bots
  10, // local_bots
  12, // event
  14, // new_player
]));

export const PVE_GAME_MODES = Object.freeze(new Set([
  6,  // intro
  7,  // diretide
  9,  // greeviling
  10, // tutorial
  19, // event
]));

export const RANKED_LOBBY_TYPES = Object.freeze(new Set([
  5, // ranked_team_mm
  6, // ranked_solo_mm
  7, // ranked
]));

export const UNRANKED_LOBBY_TYPES = Object.freeze(new Set([
  0,  // normal
  2,  // tournament
  9,  // battle_cup
  13, // gauntlet
]));

export const CUSTOM_LOBBY_TYPES = Object.freeze(new Set([
  1,  // practice
  8,  // 1v1_mid
  15, // featured
]));

export const CUSTOM_GAME_MODES = Object.freeze(new Set([
  8,  // reverse_captains_mode
  11, // mid_only
  13, // limited_heroes
  14, // compendium_matchmaking
  15, // custom
  18, // ability_draft
  20, // all_random_death_match
  21, // 1v1_mid
  24, // mutation
  25, // coaches_challenge
]));

export const STANDARD_PVP_GAME_MODES = Object.freeze(new Set([
  1,  // all_pick
  2,  // captains_mode
  3,  // random_draft
  4,  // single_draft
  5,  // all_random
  12, // least_played
  16, // captains_draft
  17, // balanced_draft
  22, // all_draft (Ranked / Unranked All Pick)
]));

const quad = (en, zh, ru, es) => Object.freeze({ en, zh, ru, es });

export const MATCH_TYPE_LABELS = Object.freeze({
  ranked: quad('Ranked', '天梯', 'Рейтинг', 'Clasificatoria'),
  unranked: quad('Unranked', '普通匹配', 'Обычная', 'Normal'),
  turbo: quad('Turbo', '加速模式', 'Турбо', 'Turbo'),
  pve: quad('PVE / Bots', '人机 / PVE', 'PVE / Боты', 'PVE / Bots'),
  custom: quad('Custom / Fun', '娱乐 / 自定义', 'Особый режим', 'Personalizada'),
});

export const SUBTYPE_LABELS = Object.freeze({
  coop_bots: quad('Co-op Bots', '合作人机', 'Совместная с ботами', 'Coop vs Bots'),
  local_bots: quad('Bot Match', '单人打人机', 'Матч с ботами', 'Partida vs Bots'),
  tutorial: quad('Tutorial', '新手教程', 'Обучение', 'Tutorial'),
  new_player: quad('New Player', '新手模式', 'Режим новичка', 'Modo principiante'),
  event: quad('Event / PVE', '活动 / PVE', 'Событие / PVE', 'Evento / PVE'),
  practice_bots: quad('Bot Lobby', '人机房间', 'Лобби с ботами', 'Sala con bots'),
  ability_draft: quad('Ability Draft', '技能征召', 'Ability Draft', 'Ability Draft'),
  battle_cup: quad('Battle Cup', '勇士联赛', 'Боевой кубок', 'Battle Cup'),
  tournament: quad('Tournament', '联赛房间', 'Турнир', 'Torneo'),
  practice: quad('Lobby / Practice', '自定义房间', 'Лобби', 'Sala privada'),
  '1v1_mid': quad('1v1 Mid', '中路 1v1', '1 на 1 мид', '1v1 Mid'),
  ardm: quad('ARDM', '全随机死亡竞赛', 'ARDM', 'ARDM'),
  custom: quad('Custom Mode', '自定义模式', 'Пользовательский', 'Modo personalizado'),
});

const MODE_LABELS = Object.freeze({
  1: { en: 'All Pick', zh: '全英雄选择' },
  2: { en: 'Captains Mode', zh: '队长模式' },
  3: { en: 'Random Draft', zh: '随机征召' },
  4: { en: 'Single Draft', zh: '单一征召' },
  5: { en: 'All Random', zh: '全部随机' },
  7: { en: 'Diretide', zh: '夜魇暗潮' },
  9: { en: 'Greeviling', zh: '贪魔节' },
  10: { en: 'Tutorial', zh: '新手教程' },
  11: { en: 'Mid Only', zh: '仅中路' },
  12: { en: 'Least Played', zh: '最少选用' },
  15: { en: 'Custom', zh: '自定义模式' },
  16: { en: 'Captains Draft', zh: '队长征召' },
  17: { en: 'Balanced Draft', zh: '平衡征召' },
  18: { en: 'Ability Draft', zh: '技能征召' },
  19: { en: 'Event', zh: '活动模式' },
  20: { en: 'All Random Deathmatch', zh: '全随机死亡竞赛' },
  21: { en: '1v1 Mid', zh: '中路 1v1' },
  22: { en: 'All Pick', zh: '全英雄选择' },
  23: { en: 'Turbo', zh: '加速模式' },
  24: { en: 'Mutation', zh: '突变模式' },
});

/** Bilingual game mode label, or null when unknown. */
export const modeLabel = (id) => (Number.isInteger(id) && MODE_LABELS[id] ? MODE_LABELS[id] : null);

/**
 * Factual Dota 2 game_mode extraction honoring "Unknown is not false":
 * returns `{ game_mode: number, is_turbo: boolean }` when established, or `{ game_mode: null, is_turbo: null }`.
 */
export function gameModeOf(match) {
  const gm = match?.game_mode;
  if (Number.isInteger(gm) && gm > 0) {
    return { game_mode: gm, is_turbo: gm === TURBO_GAME_MODE };
  }
  return { game_mode: null, is_turbo: null };
}

function readModeText(match) {
  if (typeof match?.mode === 'string') return match.mode.trim().toLowerCase() || null;
  if (typeof match?.mode?.en === 'string') return match.mode.en.trim().toLowerCase() || null;
  return null;
}

/**
 * Classify a Dota 2 match into one canonical `match_type` plus explicit capability flags.
 * Strictly honors "Unknown is not false": missing inputs yield `unknown` / `null` rather than guessing.
 *
 * @param {any} match
 * @returns {{
 *   match_type: 'ranked' | 'unranked' | 'turbo' | 'pve' | 'custom' | 'unknown',
 *   subtype: string | null,
 *   game_mode: number | null,
 *   lobby_type: number | null,
 *   is_ranked: boolean | null,
 *   is_turbo: boolean | null,
 *   is_pve: boolean | null,
 *   is_standard_pvp: boolean | null,
 *   standard_benchmarks_apply: boolean | null,
 *   review_supported: boolean,
 *   unsupported_reason?: string | null,
 *   label: { en: string, zh: string, ru: string, es: string } | null,
 * }}
 */
export function classifyMatchType(match) {
  if (!match || typeof match !== 'object') {
    return {
      match_type: 'unknown',
      subtype: null,
      game_mode: null,
      lobby_type: null,
      is_ranked: null,
      is_turbo: null,
      is_pve: null,
      is_standard_pvp: null,
      standard_benchmarks_apply: null,
      review_supported: true,
      label: null,
    };
  }

  const gm = Number.isInteger(match.game_mode) && match.game_mode > 0 ? match.game_mode : null;
  const lt = Number.isInteger(match.lobby_type) && match.lobby_type >= 0 ? match.lobby_type : null;
  const humans = Number.isInteger(match.human_players) && match.human_players >= 0 ? match.human_players : null;
  const modeText = readModeText(match);
  const is1v1 = lt === 8 || gm === 21;

  // 1. PVE / Bots / Tutorial / Event (blocks AI deep review & excluded from PvP stats/trends)
  const pveByLobby = lt != null && PVE_LOBBY_TYPES.has(lt);
  const pveByMode = gm != null && PVE_GAME_MODES.has(gm);
  const pveByHumans = humans != null && humans < 10 && !is1v1;
  const pveByText = modeText === 'event' || modeText === 'diretide' || modeText === 'greeviling' || modeText === 'tutorial';
  if (pveByLobby || pveByMode || pveByHumans || pveByText || match.is_pve === true) {
    const subtype = lt === 4 ? 'coop_bots'
      : lt === 10 ? 'local_bots'
        : lt === 3 || gm === 6 || gm === 10 ? 'tutorial'
          : lt === 14 ? 'new_player'
            : lt === 12 || gm === 7 || gm === 9 || gm === 19 || modeText === 'event' ? 'event'
              : lt === 1 && pveByHumans ? 'practice_bots'
                : pveByHumans ? 'coop_bots'
                  : 'event';
    return {
      match_type: 'pve',
      subtype,
      game_mode: gm,
      lobby_type: lt,
      is_ranked: false,
      is_turbo: gm === TURBO_GAME_MODE,
      is_pve: true,
      is_standard_pvp: false,
      standard_benchmarks_apply: false,
      review_supported: false,
      unsupported_reason: 'pve_not_supported',
      label: SUBTYPE_LABELS[subtype] ?? MATCH_TYPE_LABELS.pve,
    };
  }

  // 2. Turbo (accelerated rules; single-match review allowed without ranked baselines, excluded from standard trends)
  if (gm === TURBO_GAME_MODE || match.is_turbo === true || match.turbo === true || modeText === 'turbo') {
    return {
      match_type: 'turbo',
      subtype: null,
      game_mode: gm ?? TURBO_GAME_MODE,
      lobby_type: lt,
      is_ranked: false,
      is_turbo: true,
      is_pve: false,
      is_standard_pvp: false,
      standard_benchmarks_apply: false,
      review_supported: true,
      label: MATCH_TYPE_LABELS.turbo,
    };
  }

  // 3. Custom / Fun PvP (Ability Draft, Practice lobby, 1v1 Mid, ARDM, Mutation, etc.)
  const customByMode = gm != null && CUSTOM_GAME_MODES.has(gm);
  const customByLobby = lt != null && CUSTOM_LOBBY_TYPES.has(lt);
  const customByText = modeText === 'ability draft' || modeText === 'custom' || modeText === '1v1 mid' || modeText === 'all random deathmatch';
  if (customByMode || customByLobby || customByText) {
    const subtype = gm === 18 || modeText === 'ability draft' ? 'ability_draft'
      : is1v1 ? '1v1_mid'
        : gm === 20 ? 'ardm'
          : lt === 1 ? 'practice'
            : 'custom';
    return {
      match_type: 'custom',
      subtype,
      game_mode: gm,
      lobby_type: lt,
      is_ranked: false,
      is_turbo: false,
      is_pve: false,
      is_standard_pvp: false,
      standard_benchmarks_apply: false,
      review_supported: true,
      label: SUBTYPE_LABELS[subtype] ?? MATCH_TYPE_LABELS.custom,
    };
  }

  // 4. Ranked Standard PvP
  if ((lt != null && RANKED_LOBBY_TYPES.has(lt)) || (lt == null && match.ranked === true)) {
    return {
      match_type: 'ranked',
      subtype: null,
      game_mode: gm,
      lobby_type: lt,
      is_ranked: true,
      is_turbo: false,
      is_pve: false,
      is_standard_pvp: true,
      standard_benchmarks_apply: true,
      review_supported: true,
      label: MATCH_TYPE_LABELS.ranked,
    };
  }

  // 5. Unranked Standard PvP (Normal requires standard PvP game_mode evidence since lobby_type=0 also hosts
  // Turbo, Ability Draft, and Event modes; Tournament / Battle Cup / Gauntlet are dedicated PvP lobbies)
  const hasStandardMode = gm != null && STANDARD_PVP_GAME_MODES.has(gm);
  const unrankedDedicatedLobby = lt === 2 || lt === 9 || lt === 13;
  const unrankedNormalWithStandardMode = lt === 0 && hasStandardMode;
  if (unrankedDedicatedLobby || unrankedNormalWithStandardMode || (lt == null && match.ranked === false && hasStandardMode)) {
    const subtype = lt === 9 ? 'battle_cup' : lt === 2 ? 'tournament' : null;
    return {
      match_type: 'unranked',
      subtype,
      game_mode: gm,
      lobby_type: lt,
      is_ranked: false,
      is_turbo: false,
      is_pve: false,
      is_standard_pvp: true,
      standard_benchmarks_apply: true,
      review_supported: true,
      label: subtype ? SUBTYPE_LABELS[subtype] : MATCH_TYPE_LABELS.unranked,
    };
  }

  // 5b. Normal lobby (lobby_type=0) with missing/unknown game_mode (e.g. Steam Web API fallback):
  // We know it is not Ranked, but cannot rule out Turbo, Ability Draft, or Event modes — keep mode flags null.
  if (lt === 0) {
    return {
      match_type: 'unknown',
      subtype: null,
      game_mode: gm,
      lobby_type: lt,
      is_ranked: false,
      is_turbo: null,
      is_pve: null,
      is_standard_pvp: null,
      standard_benchmarks_apply: null,
      review_supported: true,
      label: null,
    };
  }

  // 6. Standard PvP game_mode known, but lobby_type absent: cannot tell Ranked vs Unranked (`is_ranked: null`),
  // yet we DO know it is standard PvP (not Turbo, not PVE, not Custom).
  if (gm != null && STANDARD_PVP_GAME_MODES.has(gm)) {
    return {
      match_type: 'unknown',
      subtype: null,
      game_mode: gm,
      lobby_type: lt,
      is_ranked: null,
      is_turbo: false,
      is_pve: false,
      is_standard_pvp: true,
      standard_benchmarks_apply: true,
      review_supported: true,
      label: null,
    };
  }

  // 7. Unknown (neither lobby_type nor game_mode established)
  return {
    match_type: 'unknown',
    subtype: null,
    game_mode: gm,
    lobby_type: lt,
    is_ranked: null,
    is_turbo: null,
    is_pve: null,
    is_standard_pvp: null,
    standard_benchmarks_apply: null,
    review_supported: true,
    label: null,
  };
}
