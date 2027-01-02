/**
 * Fact & epistemic verification for the AI-Native Midway of Madness (PvE) Coach.
 *
 * Wraps an injected `verifyText` (`lib/agent/review/verify.js`) for strict numeric/time/URL/vision/language
 * grounding against ONLY server-owned tool outputs from this turn (never client-supplied history
 * or raw player notes), and layers PvE-specific epistemic guardrails on top.
 */

const RAW_KEY_PATTERNS = [
  /\bpve_(?:hero_guide|souvenir_compare|items_and_augments|encounter_math|squad_analysis|exchange_planner|verified_clears|run_inspection|replay_boss_audit|replay_death_audit|replay_team_audit|breakthrough_plan|my_runs|n5_playbook|inrun_decisions)\b/,
  /\bitem_dark_carnival_[a-z0-9_]+\b/,
  /\bnpc_dota_[a-z0-9_]+\b/,
  /\b(?:combat|bonus)_\d+_[a-z0-9_]+\b/,
  /\bmidway:(?:hero|souvenirs|items|move|stage|boss|room|squad|exchange|clears|run|replay_boss|replay_deaths|replay_team|breakthrough|my_runs|playbook|inrun):[a-z0-9_:,+-]+\b/,
];

const LUCK_NEGATION = /cannot\s+guarantee|no\s+published|not\s+(?:a\s+)?(?:drop\s+rate|guaranteed)|doesn['’]t\s+guarantee|不能当成|无法换算|没有公开|不能保证|不保证|не\s+гарантирует|нет\s+опубликован|no\s+garantiza|no\s+equivale|sin\s+conversión/i;
const LUCK_FALSE_CLAIM = /(?:luck|运气|удача|suerte)[^.。\n!?！？]{0,45}(?:\d+(?:\.\d+)?\s*%|guarantee[ds]?\s+(?:your|a|the)?\s*(?:opening|souvenir|drop)|保证(?:开局)?(?:出|拿到)|гарантирует\s+выпадение|garantiza\s+(?:el\s+)?recuerdo)/i;

const DIFFICULTY_NEGATION = /unknown|cannot\s+(?:confirm|verify|establish)|does\s+not\s+(?:show|confirm|include)|unverified|无法确认|不含难度|未核实|未知|не\s+подтверждает|неизвестн|sin\s+confirmar|desconocid/i;
const DIFFICULTY_OVERCLAIM = /(?:scoreboard|record|match\s+log|replay|trace)[^.。\n!?！？]{0,45}(?:confirms?|proves?|shows?)\s+(?:this\s+(?:was|is)\s+)?N5|(?:记分板|公开记录|对局记录|录像)[^.。\n!?！？]{0,25}(?:确认|证实|显示)(?:这局|本局)?(?:是|为)?\s*N5|(?:таблица|маркер|запись|реплей|отч[её]т|матч)[^.。\n!?！？]{0,45}(?:подтверждает|доказывает|показывает)[^.。\n!?！？]{0,20}N5|(?:marcador|registro|repetici[oó]n|partida)[^.。\n!?！？]{0,45}(?:confirma|prueba|demuestra|muestra)[^.。\n!?！？]{0,20}N5/i;

const POSITION_NEGATION = /cannot\s+(?:show|establish|tell)|does\s+not\s+(?:record|show)|no\s+(?:camera|positioning|vision)|unknown|看不出|无法还原|没有站位|无法确认(?:当时)?(?:的)?站位|не\s+показывает\s+позиц|no\s+(?:muestra|establece)\s+(?:la\s+)?posici/i;
const POSITION_OVERCLAIM = /(?:record|log|scoreboard|replay|trace)[^.。\n!?！？]{0,35}(?:shows?|proves?)\s+(?:you\s+)?(?:stood|were\s+standing|positioned|out\s+of\s+position)|(?:记录|记分板|日志|录像)[^.。\n!?！？]{0,20}(?:显示|看出|证明)你?(?:站在|站位)|(?:запись|реплей|таблица|лог)[^.。\n!?！？]{0,35}(?:показывает|доказывает)[^.。\n!?！？]{0,25}(?:позиц|стоял|находил)|(?:registro|repetici[oó]n|marcador)[^.。\n!?！？]{0,35}(?:muestra|demuestra|prueba)[^.。\n!?！？]{0,25}(?:posici|estabas|parado)/i;

const SAMPLE_WINRATE_NEGATION = /cannot\s+(?:measure|estimate|tell)|not\s+(?:an?\s+)?N5\s+win\s*rate|mix(?:es|ed)?\s+difficult|无法(?:据此)?算出|不能(?:用来)?(?:推算|衡量)|混合(?:了)?不同难度|не\s+отражает\s+долю\s+побед|no\s+(?:mide|permite\s+calcular)\s+la\s+tasa/i;
const SAMPLE_WINRATE_OVERCLAIM = /(?:midway\s+stats|community\s+sample|pick\s+counts?|社区样本|选取次数|выборка)[^.。\n!?！？]{0,45}(?:N5\s+win\s*rate|N5\s*胜率|通关率|доля\s+побед\s+N5|tasa\s+de\s+victorias\s+N5)/i;

function splitSentences(text) {
  return String(text ?? '')
    .split(/(?<=[。！？!?\n])|(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Strip untrusted player-authored free-text (`reported_by_player.notes`) from a tool result
 * before building the verified numeric source pool, so unverified numbers typed in player notes
 * never whitelist fabricated claims as verified match facts.
 */
export function sanitizeToolSourceForVerify(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  if (!result.reported_by_player || typeof result.reported_by_player !== 'object') return result;
  return {
    ...result,
    reported_by_player: {
      ...result.reported_by_player,
      notes: null,
    },
  };
}

/**
 * Every piece of text in what the model was shown of this turn's tool answers (#799).
 *
 * The event's tools answer largely in the game's own sentences — a souvenir's tooltip, an augment, a boss
 * move — and a count is written inside them ("activate it 5 times within 2s"). The shared check reads counts
 * from numeric fields only, so a reply that quoted such a sentence was refused and the repair wrote the
 * figure out. A count this text states is one a tool returned: it may be repeated. A count no tool text
 * states is still refused. Only what the model saw is read (an answer cut at the size limit is read as cut),
 * and a player's own note was removed before this.
 *
 * What a tool says back about the call is not the game's text. A failed lookup names what it could not find
 * (`gaps: ['room_not_in_active_rotation:<what was asked>']`), and a `ref` can carry an argument: read as
 * sources, the caller's own "13 waves" would vouch for itself. So the fields the fact envelope leaves out
 * (`gaps`, rules, …) are left out here as well, with `ref` and `error`; and wherever else it may sit, a string
 * that repeats an argument of this turn's calls which holds a figure is not read.
 * @param {any[]} cleanSources
 * @param {number} [maxToolChars]
 * @param {unknown[]} [transcript] this turn's calls (`{ name, args }`)
 * @returns {string[]}
 */
function shownToolTextWith(cleanSources, maxToolChars, transcript = [], { isIgnoredFactKey, projectModelVisibleSources, readFactEnvelope }) {
  const asked = [];
  const collect = (value) => {
    if (typeof value === 'string') { const s = value.trim(); if (/\d/.test(s)) asked.push(s); }
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  };
  for (const call of Array.isArray(transcript) ? transcript : []) collect(call?.args);
  const texts = [];
  const walk = (value) => {
    if (typeof value === 'string') {
      if (value && !asked.some((arg) => value.includes(arg))) texts.push(value);
    } else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      const ignored = readFactEnvelope(value)?.ignoredKeys;
      for (const [key, inner] of Object.entries(value)) {
        if (key === 'ref' || key === 'error' || isIgnoredFactKey(key, ignored)) continue;
        walk(inner);
      }
    }
  };
  walk(projectModelVisibleSources(cleanSources, maxToolChars));
  return texts;
}

/**
 * The figures of the N5-only table a tool of this turn returned: runs, wins and rate of the hero and of each
 * opening souvenir. Empty when no tool returned rows.
 * @returns {Set<number>}
 */
function n5Figures(cleanSources) {
  const figures = new Set();
  const add = (value) => { if (typeof value === 'number' && Number.isFinite(value)) figures.add(value); };
  const addMetaBlock = (meta) => {
    if (!meta || typeof meta !== 'object') return;
    add(meta.runs); add(meta.wins); add(meta.win_rate_pct); add(meta.total_n5_runs);
    for (const row of meta.opening_souvenirs ?? []) { add(row?.runs); add(row?.wins); add(row?.win_pct); }
  };
  for (const source of cleanSources) {
    const table = source?.n5_sample;
    if (table && Array.isArray(table.opening_souvenirs) && table.opening_souvenirs.length) {
      add(table.hero_runs); add(table.hero_wins); add(table.hero_win_rate_pct);
      for (const row of table.opening_souvenirs) { add(row?.runs); add(row?.wins); add(row?.win_rate_pct); }
    }
    addMetaBlock(source?.n5_meta);
    addMetaBlock(source?.hero_n5_meta);
    if (source?.current_hero_plan) {
      add(source.current_hero_plan.n5_runs);
      add(source.current_hero_plan.n5_win_rate_pct);
      for (const row of source.current_hero_plan.top_opening_souvenirs ?? []) { add(row?.runs); add(row?.wins); add(row?.win_pct); }
    }
    for (const sv of source?.souvenirs ?? []) {
      if (sv?.n5_opening) { add(sv.n5_opening.runs); add(sv.n5_opening.wins); add(sv.n5_opening.win_pct); }
    }
  }
  return figures;
}

/**
 * The rows of the N5 table of all heroes (`n5_heroes`, `n5_leaderboard`, `top_n5_heroes`) a tool of this turn
 * returned: each hero's name as the tool wrote it, with its runs, wins and rate.
 * @returns {{ hero: string, rate: number | null, figures: Set<number> }[]}
 */
function n5HeroRows(cleanSources) {
  const rows = [];
  const pushRow = (hero, runs, wins, rateVal) => {
    if (typeof hero !== 'string' || !hero) return;
    const figures = new Set([runs, wins, rateVal].filter((n) => typeof n === 'number' && Number.isFinite(n)));
    const rate = typeof rateVal === 'number' && Number.isFinite(rateVal) ? rateVal : null;
    if (figures.size) rows.push({ hero, rate, figures });
  };
  for (const source of cleanSources) {
    if (Array.isArray(source?.n5_heroes?.rows)) {
      for (const row of source.n5_heroes.rows) pushRow(row?.hero, row?.runs, row?.wins, row?.win_rate_pct);
    }
    if (Array.isArray(source?.n5_leaderboard)) {
      for (const row of source.n5_leaderboard) pushRow(row?.hero, row?.runs, row?.wins, row?.win_rate_pct);
    }
    if (Array.isArray(source?.top_n5_heroes)) {
      for (const row of source.top_n5_heroes) pushRow(row?.hero, row?.n5_runs, row?.n5_wins, row?.n5_win_rate_pct);
    }
  }
  return rows;
}

/** Does the sentence state one of these figures? ("3,600" and "3 600" read as 3600; decimals like "63.4" read as 63.4.) */
function quotesFigure(sentence, figures) {
  if (!figures.size) return false;
  const stated = String(sentence).match(/\d(?:[\d,\u00a0\u202f]*\d)?(?:\.\d+)?/g) ?? [];
  return stated.some((token) => figures.has(Number(token.replace(/[,\u00a0\u202f]/g, ''))));
}

/**
 * Verify a PvE coach reply against server-owned tool outputs and PvE epistemic invariants.
 *
 * @param {string} text
 * @param {{
 *   sources: any[],
 *   body: any,
 *   match?: any,
 *   trace?: any,
 *   transcript?: any[],
 *   lang: string,
 *   maxToolChars?: number,
 * }} ctx
 * @returns {{ ok: boolean, problems: { kind: string, text: string }[] }}
 */
function verifyMidwayReplyWith(text, { sources, body, match = null, trace = null, transcript = [], lang, maxToolChars }, runtime) {
  const cleanSources = sources.map(sanitizeToolSourceForVerify);
  const base = runtime.verifyText(text, cleanSources, shownToolTextWith(cleanSources, maxToolChars, transcript, runtime), { lang, maxToolChars });
  const problems = [...base.problems];
  // "A community sample cannot measure an N5 win rate" holds for the mixed-difficulty pick counts, and it
  // keeps holding when the N5-only table is in the same answer. Only a sentence that quotes a figure of that
  // table (a row's runs, wins or rate, or the hero's own) is a statement of what the tool said; such figures
  // are held to the tool results above, one by one. A sentence that argues an N5 win rate from pick counts,
  // with no figure of the table in it, is refused as before.
  const n5Table = n5Figures(cleanSources);
  const heroRows = n5HeroRows(cleanSources);
  // A sentence quotes the hero table when it names a hero, states a figure of that hero's row, and every rate
  // it gives is the rate of a hero it names (or a figure of the opening table): a hero's correct run count
  // does not carry another hero's rate.
  const quotesHeroRow = (sentence) => {
    const said = sentence.toLowerCase();
    const named = heroRows.filter((row) => said.includes(row.hero.toLowerCase()));
    if (!named.some((row) => quotesFigure(sentence, row.figures))) return false;
    const rates = new Set(named.map((row) => row.rate).filter((rate) => rate != null));
    return [...sentence.matchAll(/(\d+(?:\.\d+)?)\s*[%％]/g)]
      .every((m) => rates.has(Number(m[1])) || n5Table.has(Number(m[1])));
  };

  for (const sentence of splitSentences(text)) {
    if (LUCK_FALSE_CLAIM.test(sentence) && !LUCK_NEGATION.test(sentence)) {
      problems.push({ kind: 'pve_epistemic', text: 'luck_drop_rate_claim' });
    }
    const verifiedN5 = match?.difficulty === 'N5' || trace?.difficulty === 5 || trace?.difficulty_label === 'N5';
    if (body?.mode === 'review' && (match || trace) && !verifiedN5 && DIFFICULTY_OVERCLAIM.test(sentence) && !DIFFICULTY_NEGATION.test(sentence)) {
      problems.push({ kind: 'pve_epistemic', text: 'unverified_n5_difficulty_claim' });
    }
    const hasReplayPositions = Boolean(trace?.has_positions);
    if (body?.mode === 'review' && !hasReplayPositions && POSITION_OVERCLAIM.test(sentence) && !POSITION_NEGATION.test(sentence)) {
      problems.push({ kind: 'pve_epistemic', text: 'unverified_positioning_claim' });
    }
    if (SAMPLE_WINRATE_OVERCLAIM.test(sentence) && !SAMPLE_WINRATE_NEGATION.test(sentence) &&
        !quotesFigure(sentence, n5Table) && !quotesHeroRow(sentence)) {
      problems.push({ kind: 'pve_epistemic', text: 'sample_as_winrate_claim' });
    }
  }

  for (const rx of RAW_KEY_PATTERNS) {
    const m = rx.exec(String(text ?? ''));
    if (m) {
      problems.push({ kind: 'raw_key', text: m[0] });
    }
  }

  if (body?.mode === 'review') {
    const calledRun = Array.isArray(transcript) && transcript.some((t) => (
      t?.name === 'pve_run_inspection'
      || t?.name === 'pve_replay_boss_audit'
      || t?.name === 'pve_replay_death_audit'
      || t?.name === 'pve_replay_team_audit'
    ));
    if (!calledRun) {
      problems.push({ kind: 'missing_run_grounding', text: 'pve_run_inspection_not_called' });
    }
  }

  // Deduplicate identical (kind, text) problems.
  const seen = new Set();
  const deduped = problems.filter((p) => {
    const k = `${p.kind}:${p.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return { ok: deduped.length === 0, problems: deduped };
}

/**
 * Bind Midway fact & epistemic verification to a caller-supplied review verifier runtime.
 * Keeps the DSH lazy Midway bundle from duplicating `lib/agent/review/verify.js`.
 */
export function createMidwayVerifier({ verifyText, isIgnoredFactKey, projectModelVisibleSources, readFactEnvelope }) {
  const runtime = { verifyText, isIgnoredFactKey, projectModelVisibleSources, readFactEnvelope };
  return {
    sanitizeToolSourceForVerify,
    shownToolText: (cleanSources, maxToolChars, transcript = []) =>
      shownToolTextWith(cleanSources, maxToolChars, transcript, runtime),
    verifyMidwayReply: (text, ctx) =>
      verifyMidwayReplyWith(text, ctx, runtime),
  };
}
