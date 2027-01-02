/**
 * The player's own event runs, for the coach (#809): what the public record lists for the account bound on the page,
 * and, for the latest runs of one hero, what their parsed replays say about how far each got.
 *
 * What this is not:
 * - Nothing here names the account or a match: the coach is told heroes, results, dates and counts, never an id.
 * - The public record has no difficulty, so a win is a win at a difficulty nobody published. Only a parsed replay
 *   says the difficulty of its run.
 * - A run whose replay is not stored is "not parsed": nothing is parsed for this, and nothing is said about its
 *   bosses or deaths. A replay that could not be read in time is "not known now" (`replay: null`), not "not parsed".
 */
import { isMidwayTrace, midwayBossAudit, midwayDeathAudit } from '../../../packages/review-engine/src/trace/midway.js';
import { book, combat, encounters, labels } from './data.js';
import { nameOf, timeOf } from './guide.js';
import { rankN5Heroes } from './n5.js';

/**
 * How many of a hero's latest runs are listed, and have their stored replays read. Five left out the one parsed
 * run of a player who played the hero six times in a day (2026-12-19, live).
 */
export const HISTORY_RUNS = 8;
/**
 * What a turn may wait for the record and the replays together: past it they are "not known now". The coach waits
 * only when it asked for the record, and the upstream took 6.9 s for one account's list on 2026-12-19: ten seconds
 * is the upstream call's own timeout for one attempt.
 */
export const HISTORY_BUDGET_MS = 10_000;

const LATE = Symbol('late');
const within = (promise, ms) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(LATE), ms);
  timer.unref?.();
  Promise.resolve(promise).then((value) => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(LATE); });
});

/**
 * @param {{
 *   readRuns: ((account: string, opts?: { signal?: AbortSignal }) => Promise<{ data?: any, error?: string }>) | null,
 *   readTrace: ((id: string, opts?: { signal?: AbortSignal }) => Promise<any>) | null,
 *   account: string | null, hero: string, signal?: AbortSignal, budgetMs?: number,
 * }} o
 * @returns {Promise<null | { error: string } | { data: any, hero: string, traces: Map<string, any>, read: Set<string> }>}
 *   null: no account is bound. `read`: the runs whose stored replay was looked for in time (found or not).
 *   `readTrace` must answer null only for "nothing is stored for this run" and throw when the store could not
 *   be read: a lenient reader would turn a failed read into "not parsed".
 */
export async function readHistory({ readRuns, readTrace, account, hero, signal, budgetMs = HISTORY_BUDGET_MS }) {
  if (!account || typeof readRuns !== 'function') return null;
  const began = Date.now();
  const listed = await within(readRuns(account, { signal }), budgetMs);
  signal?.throwIfAborted();
  if (listed === LATE) return { error: 'runs_unavailable' };
  if (!listed?.data) return { error: typeof listed?.error === 'string' ? listed.error : 'runs_unavailable' };
  const traces = new Map();
  const read = new Set();
  const latest = listed.data.runs.filter((run) => run.hero === hero).slice(0, HISTORY_RUNS);
  if (typeof readTrace === 'function' && latest.length) {
    await within(Promise.all(latest.map(async (run) => {
      try {
        const trace = await readTrace(run.id, { signal });
        if (trace == null) { read.add(run.id); return; } // nothing is stored for this run: "not parsed"
        // A stored trace is this run's only when it says so itself, and has this hero in it. One that does not
        // is neither this run's replay nor "not parsed": unknown.
        if (isMidwayTrace(trace) && String(trace.match_id) === run.id && trace.heroes?.some((h) => h.hero === hero)) {
          traces.set(run.id, trace);
          read.add(run.id);
        }
      } catch { /* not read: unknown, never "not parsed" */ }
    })), Math.max(0, budgetMs - (Date.now() - began)));
    signal?.throwIfAborted();
  }
  return { data: listed.data, hero, traces, read };
}

const day = (start) => new Date(start * 1000).toISOString().slice(0, 10);
const result = (won) => (won === true ? 'won' : won === false ? 'lost' : null);

/**
 * The two audits say what they could not establish (`gaps`). A run's row keeps those about what it shows — the
 * difficulty, the bosses met, the deaths — and leaves out the ones about what it does not show (damage, sockets,
 * items held, saves).
 */
const NOT_SHOWN_HERE = /socket|affix|inventory|defensive|cooldown|state_sample|lethal_damage|boss_damage|damage_may|damage_totals/;
/** The audit could not say the hero's deaths, or its count may include deaths the scoreboard does not count. */
const DEATHS_NOT_SURE = /squad_contest_deaths|deaths_unknown/;

/**
 * What one parsed replay says about the hero's run: its difficulty, each boss met, and the deaths the scoreboard
 * counts — with what the audits could not establish beside it (`gaps`), never as a number.
 */
function replayOf(trace, hero, lang) {
  const L = (v) => nameOf(v, lang);
  const bosses = midwayBossAudit(trace, { hero });
  const deaths = midwayDeathAudit(trace, { hero });
  const gaps = [...new Set([
    ...(Array.isArray(bosses?.gaps) ? bosses.gaps : ['boss_audit_unavailable']),
    ...(Array.isArray(deaths?.gaps) ? deaths.gaps : ['death_audit_unavailable']),
  ])].filter((gap) => !NOT_SHOWN_HERE.test(gap));
  const fights = Array.isArray(bosses?.boss_fights) ? bosses.boss_fights : null;
  // A count that may include squad-contest deaths (a trace from before they were told apart) is not the run's
  // death count: the record's own `deaths` is, and stands in the same row.
  const total = Number.isInteger(deaths?.total_deaths) && !gaps.some((gap) => DEATHS_NOT_SURE.test(gap)) ? deaths.total_deaths : null;
  // Deaths outside the boss fights are the total less those in the fights: said only when the trace has its boss
  // fights and each has its count. With no fight recorded, the deaths are not "all outside the fights".
  const inFights = fights?.length && fights.every((f) => Number.isInteger(f.deaths_in_fight))
    ? fights.reduce((n, f) => n + f.deaths_in_fight, 0) : null;
  const outside = total != null && inFights != null && total >= inFights ? total - inFights : null;
  if (outside == null) gaps.push('deaths_outside_boss_fights_not_established');
  return {
    parsed: true,
    difficulty: bosses?.verified_difficulty ?? null,
    bosses_met: fights && fights.map((f) => ({
      boss: f.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[f.boss]?.name ?? { en: f.boss }),
      killed: typeof f.killed === 'boolean' ? f.killed : null,
      your_deaths_in_fight: Number.isInteger(f.deaths_in_fight) ? f.deaths_in_fight : null,
    })),
    your_deaths: total,
    your_deaths_outside_boss_fights: outside,
    gaps,
  };
}

/**
 * The reader's N5 checklist (#812): the heroes they ticked as cleared on the page. It is their own mark, kept on
 * their device and checked against nothing; a hero not ticked is only that. Beside each hero not ticked stand two
 * facts already known: its row in the N5-only sample of all heroes, and the reader's own tally from their record.
 * In roster order: which to take on next is the coach's call.
 * @param {string[] | null} cleared hero keys; null when no checklist came with the question (unknown, not empty)
 * @param {{ heroes: Record<string, any>, totals: { runs: number } } | null} record the reader's record, when it was read
 * @param {{ data?: any, stale?: boolean } | null} n5Heroes the N5-only table of all heroes, as the tools hold it
 */
function checklistOf(cleared, record, n5Heroes, lang) {
  if (!Array.isArray(cleared)) return { block: null, gaps: ['n5_checklist_not_sent'], evidence: [] };
  const L = (v) => nameOf(v, lang);
  const ticked = new Set(cleared);
  const table = n5Heroes?.data && !n5Heroes.stale ? n5Heroes.data : null;
  const ranked = table ? rankN5Heroes(table.heroes).filter((row) => book.heroFor(row.key)) : [];
  const sampleOf = new Map(ranked.map((row) => [row.key, row]));
  // A record with no run listed may be a private profile: then nothing is known of any hero, not "no runs".
  const tallies = record?.totals?.runs ? record.heroes : null;
  const rest = book.heroes.filter((hero) => !ticked.has(hero.key));
  const block = {
    source: 'ticked by the reader on the page and kept on their device: their own mark, not checked against any record',
    note: 'A hero not ticked is only not ticked: it is not a hero they failed with. The rows are in roster order, not a ranking.'
      + (ranked.length ? ' n5_sample is the N5 runs won among those the hero was in (the rate of the teams that had it) and its place among the heroes with a row: a reference, not this player\'s result.' : ''),
    ticked: ticked.size,
    of: book.heroes.length,
    ticked_heroes: book.heroes.filter((hero) => ticked.has(hero.key)).map(L),
    not_ticked: rest.map((hero) => {
      const sample = sampleOf.get(hero.key);
      const mine = tallies?.[hero.key];
      return {
        hero: L(hero),
        n5_sample: sample ? { runs: sample.runs, wins: sample.wins, win_rate_pct: Math.round((sample.wins / sample.runs) * 100), place: sample.rank } : null,
        your_record: !tallies ? null : mine
          ? { runs: mine.runs, wins: mine.wins, losses: mine.losses, result_unknown: mine.unknown }
          : { runs: 0, wins: 0, losses: 0, result_unknown: 0 },
      };
    }),
    n5_sample: ranked.length
      ? { source: 'Midway Stats', difficulty: 'N5 only', window: `${table.since} – ${table.updated.slice(0, 10)}`, heroes_with_a_row: ranked.length }
      : null,
  };
  return {
    block,
    gaps: ranked.length ? [] : ['n5_sample_of_heroes_not_known_now'],
    evidence: [{
      kind: 'reported',
      label: `${L(labels.n5Checklist)} · ${ticked.size}/${book.heroes.length}`,
      detail: rest.length ? `${L(labels.notTicked)} · ${rest.map(L).join(' · ')}` : `${ticked.size}/${book.heroes.length}`,
    }],
  };
}

/**
 * The answer of `pve_my_runs`, from the player's side.
 * @param {Awaited<ReturnType<typeof readHistory>>} history
 * @param {string} heroKey the hero whose latest runs are asked for
 * @param {{ cleared?: string[] | null, n5Heroes?: any }} [more] the reader's N5 checklist as the page sent it, and
 *   the N5-only table of all heroes
 * @returns {{ result: Record<string, any>, evidence: Array<{ kind: string, label: string, detail: string }> }}
 */
export function myRunsAnswer(history, heroKey, lang, more = {}) {
  const { cleared = null, n5Heroes = null } = more;
  const L = (v) => nameOf(v, lang);
  const heroName = (key) => L(book.heroFor(key));
  const list = checklistOf(cleared, history?.data ?? null, n5Heroes, lang);
  if (!history) {
    return {
      result: {
        ref: 'midway:my_runs',
        account_bound: false,
        note: `No Steam account came with this question, so nothing is known about this player's own runs. On the dota2.ai event page a Steam friend code can be entered under "${L(labels.myRuns)}" on the review tab; their runs can be read after that.`,
        n5_checklist: list.block,
        gaps: ['no_account_bound', ...list.gaps],
      },
      evidence: list.evidence,
    };
  }
  if (history.error) {
    return {
      result: {
        ref: 'midway:my_runs', account_bound: true, available: false,
        n5_checklist: list.block,
        gaps: [`runs_not_read_now:${history.error}`, ...list.gaps],
      },
      evidence: list.evidence,
    };
  }
  const { data, traces, read } = history;
  const played = Object.entries(data.heroes)
    .filter(([key]) => book.heroFor(key))
    .sort(([, a], [, b]) => b.runs - a.runs || b.losses - a.losses);
  const gaps = ['difficulty_not_published_by_the_public_record'];
  if (!data.totals.runs) gaps.push('no_runs_listed:profile_private_or_no_event_runs');
  const mine = data.heroes[heroKey] ?? null;
  const latest = data.runs.filter((run) => run.hero === heroKey).slice(0, HISTORY_RUNS);
  const replaysRead = heroKey === history.hero;
  if (latest.length && !replaysRead) gaps.push('replays_of_this_hero_not_read_now');
  const rows = latest.map((run) => ({
    date: day(run.start),
    result: result(run.won),
    length: run.duration != null ? timeOf(run.duration) : null,
    deaths: run.deaths,
    // No party size (#816): the record's field is the size of the party the player queued with, it is empty on
    // most event runs, and a 1 was read as "a solo run" of a run four heroes were in.
    left_early: run.left,
    replay: !replaysRead || !read.has(run.id) ? null : traces.has(run.id) ? replayOf(traces.get(run.id), heroKey, lang) : { parsed: false },
  }));
  if (replaysRead && rows.some((row) => row.replay === null)) gaps.push('some_replays_not_read_now');
  if (rows.some((row) => row.replay?.parsed === false)) gaps.push('a_run_not_parsed_has_no_boss_or_death_detail:opening_it_on_the_review_tab_parses_it');

  const tally = (h) => `${L(labels.win)} ${h.wins} · ${L(labels.loss)} ${h.losses}${h.unknown ? ` · ${L(labels.unknown)} ${h.unknown}` : ''}`;
  const evidence = [];
  if (data.totals.runs) {
    evidence.push({
      kind: 'match',
      label: L(labels.myRuns),
      detail: [tally(data.totals), ...played.slice(0, 8).map(([key, h]) => `${heroName(key)} ${h.wins}/${h.runs}`)].join(' · '),
    });
  }
  if (rows.length) {
    evidence.push({
      kind: 'match',
      label: `${L(labels.myRuns)} · ${heroName(heroKey)}`,
      detail: rows.map((row) => [
        row.date,
        row.result === 'won' ? L(labels.win) : row.result === 'lost' ? L(labels.loss) : L(labels.unknown),
        ...(row.length ? [row.length] : []),
        ...(row.deaths != null ? [`${L(labels.deaths)} ${row.deaths}`] : []),
        ...(row.replay?.parsed && row.replay.difficulty ? [row.replay.difficulty] : []),
      ].join(' · ')).join('\n'),
    });
  }
  return {
    result: {
      ref: `midway:my_runs:${heroKey}`,
      account_bound: true,
      record: {
        source: 'public match record (OpenDota)',
        checked: data.checked,
        difficulty: null,
        note: 'The public record does not publish a run\'s difficulty: a win here is a win at an unknown difficulty, not an N5 clear. Only a run whose replay was parsed says its difficulty (replay.difficulty). Dates are UTC.',
      },
      totals: { runs: data.totals.runs, wins: data.totals.wins, losses: data.totals.losses, result_unknown: data.totals.unknown },
      heroes: played.map(([key, h]) => ({
        hero: heroName(key), runs: h.runs, wins: h.wins, losses: h.losses, result_unknown: h.unknown, first_win_on_run: h.first_win,
      })),
      // A hero with a run whose result the record left out is not said to be without a win.
      never_won_with: played.filter(([, h]) => h.wins === 0 && h.unknown === 0).map(([key]) => heroName(key)),
      hero_runs: {
        hero: heroName(heroKey),
        runs: mine?.runs ?? 0,
        wins: mine?.wins ?? 0,
        losses: mine?.losses ?? 0,
        result_unknown: mine?.unknown ?? 0,
        latest_first: rows,
      },
      n5_checklist: list.block,
      gaps: [...gaps, ...list.gaps],
    },
    evidence: [...evidence, ...list.evidence],
  };
}
