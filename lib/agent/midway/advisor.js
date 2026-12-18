import { normalizeMatchId } from '../../../packages/review-engine/src/parseMatchId.js';
import { deepseekLanguageLock, normalizeUiLang } from '../../aiLanguage.js';
import { createUsageAccumulator } from '../usage.js';
import { advisor, book, catalog, drills, encounters, priorities as choices, rooms } from './data.js';
import { finalStage, nameOf, stages } from './guide.js';
import { evidenceFor } from './evidence.js';
import { goals } from './exchange.js';

// A separate, stateless advisor. No event turn is a stored deep review.
export const MIDWAY_ADVISOR_VERSION = 8;
const text = value => typeof value === 'string' ? value.trim() : '';
const clean = value => text(value).replace(/sk-[\w-]{12,}|https?:\/\/\S+|[^\s@]+@[^\s@]+\.[^\s@]+|\d{7,}/gi, '…')
  .replace(/[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ');

export function parseMidwayBody(value) {
  if (!book.heroFor(value?.hero)) return { error: 'unknown_hero' };
  if (!['ask', 'review'].includes(value.mode)) return { error: 'invalid_mode' };
  const question = clean(value.question);
  if (!question) return { error: 'empty_question' };
  if (text(value.question).length > 600) return { error: 'question_too_long' };
  const lang = normalizeUiLang(value.lang);
  const history = Array.isArray(value.history) ? value.history.slice(-4)
    .map(h => ({ q: clean(h?.q).slice(0, 600), a: clean(h?.a).slice(0, 1200) })).filter(h => h.q && h.a) : [];
  let run = null;
  if (value.mode === 'review') {
    const input = value.run;
    const id = normalizeMatchId(input?.id);
    if (input?.id != null && !id) return { error: 'invalid_match' };
    const notes = clean(input?.notes);
    const stage = input?.stage ?? null;
    const difficulty = input?.difficulty ?? null;
    const move = input?.move ?? null;
    const boss = input?.boss ?? null;
    const room = input?.room ?? null;
    const attack = input?.attack ?? null;
    if (text(input?.notes).length > 1200 || (stage != null && (typeof stage !== 'string' || !Object.hasOwn(stages, stage)))
      || (difficulty != null && !['N1', 'N2', 'N3', 'N4', 'N5', 'infinite'].includes(difficulty))
      || (move != null && (!finalStage(stage) || typeof move !== 'string' || !Object.hasOwn(drills, move)))
      || (room != null && (stage !== 'rooms' || typeof room !== 'string' || !Object.hasOwn(rooms, room)))
      || (boss != null && (typeof boss !== 'string' || !Object.hasOwn(encounters, boss) || encounters[boss].stage !== stage))
      || (attack != null && (!boss || !encounters[boss].attacks.some(m => m.key === attack)))
      || (!id && !notes && !stage)) return { error: 'invalid_run' };
    run = { id, notes, stage, difficulty, move, boss, attack, room, souvenirs: input.souvenirs === true };
  }
  const roll = value.mode === 'ask' ? book.rollFor(value.hero, value.roll) : [];
  let choice = null;
  if (!run && value.choice != null) {
    const { points, goal } = value.choice;
    if (!Number.isInteger(points) || points < 0 || points > 146 || !goals.includes(goal)) return { error: 'invalid_run' };
    choice = { points, goal };
  }
  const loadout = book.loadoutFor(value.hero, roll, run ? null : value.build);
  return { hero: value.hero, question, lang, history, mode: value.mode, run, roll, choice, loadout };
}

export function midwaySystem(lang) {
  return [
    deepseekLanguageLock(lang),
    ...advisor.lines,
  ].join('\n');
}

export const MIDWAY_PLAN = {
  name: 'submit_midway_plan',
  description: 'Select and order advice and evidence using only the exact keys in this request.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['actions', 'refs'],
    properties: {
      actions: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3, description: 'One to three distinct keys of priorities or guide facts, most useful first. The site supplies the localized text.' },
      refs: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 4, description: 'One to four exact keys in facts backing this answer, most relevant first. Include a key from run_refs when reviewing.' },
    },
  },
};

export const MIDWAY_REPAIR = 'Retry submit_midway_plan. For actions choose one exact key from priorities or a guide fact. For refs choose one exact key from facts, from run_refs when reviewing. Submit only those two arrays of keys.';

// Separate the authority to rank advice from the authority to write a match
// observation. Only localized editorial content can ever become answer text.
// Scoreboard, samples and even the player’s own notes are reference-only.
function checkAnswer(reply, facts, priorities, run) {
  if (reply?.truncated) return null;
  const calls = reply?.toolCalls;
  let answer;
  if (calls?.length) {
    if (calls.length !== 1 || calls[0]?.name !== MIDWAY_PLAN.name || calls[0].argsError) return null;
    answer = calls[0].args;
  } else {
    // Some local adapters return a plain JSON object instead of a tool call.
    try { answer = JSON.parse(text(reply?.text)); } catch { return null; }
  }
  if (!answer || typeof answer !== 'object' || Array.isArray(answer) ||
      !Object.hasOwn(answer, 'actions') || !Object.hasOwn(answer, 'refs') || Object.keys(answer).length !== 2) return null;
  const { actions, refs } = answer;
  if (!Array.isArray(actions) || !actions.length || actions.length > 3 || new Set(actions).size !== actions.length) return null;
  const paragraphs = [];
  for (const key of actions) {
    if (typeof key !== 'string') return null;
    if (Object.hasOwn(priorities, key)) paragraphs.push(priorities[key]);
    else if (Object.hasOwn(facts, key) && facts[key].kind === 'guide') {
      paragraphs.push(facts[key].label + '\n' + facts[key].detail);
    } else return null;
  }
  if (!Array.isArray(refs) || !refs.length || refs.length > 4 ||
    refs.some(k => typeof k !== 'string' || !Object.hasOwn(facts, k))) return null;
  const evidence = [...new Set(refs)].map(k => facts[k]);
  if (run && !evidence.some(f => ['match', 'reported', 'community'].includes(f.kind))) return null;
  return { text: paragraphs.join('\n\n'), evidence };
}

export function createMidwayAdvisor({ readMatch, updates }) {
  return async function answer({ body, complete, signal }) {
    const { hero, lang, question, history, mode, run, roll } = body;
    const selected = book.heroFor(hero);
    let match = null;
    if (run?.id) {
      const result = await readMatch(run.id, lang, { signal, souvenirs: run.souvenirs });
      if (result.error) return { status: result.error };
      match = result.match;
      if (!match.players.some(p => p.hero === hero)) return { status: 'hero_mismatch' };
    }
    // Only the hero sample, never search text or visitor identifiers.
    const sample = await updates?.sample(selected);
    signal?.throwIfAborted();
    const facts = evidenceFor(body, match, sample);
    const pool = catalog.roster[hero];
    const items = keys => keys.map(key => nameOf(catalog.items[key], lang));
    const priorities = Object.fromEntries(Object.entries(choices).map(([key, value]) => [key, nameOf(value, lang)]));
    const context = {
      hero: nameOf(selected, lang), mode,
      ...(run?.move ? { reported_move: 'move_' + run.move } : {}),
      ...(run?.room ? { reported_move: run.room } : {}),
      ...(run?.attack ? { reported_move: 'boss_' + run.boss + '_' + run.attack } : {}),
      event_shop: items(pool.store), antiques: items(pool.antiques),
      starting_souvenirs: pool.opening.map(key => nameOf(catalog.souvenirs[key], lang)),
      ...(body.loadout.active ? { preview: hero + '_augments_1' } : {}),
      ...(roll?.length ? { options_to_compare: roll.map(key => 'drop_' + key) } : {}),
      ...(run ? { run_refs: Object.keys(facts).filter(k => ['match', 'reported', 'community'].includes(facts[k].kind)) } : {}),
      priorities, facts, history, question,
    };
    const input = { role: 'user', content: JSON.stringify(context) };
    const usage = createUsageAccumulator();
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await complete({
        system: midwaySystem(lang), messages: attempt ? [input, { role: 'user', content: MIDWAY_REPAIR }] : [input],
        signal, tools: [MIDWAY_PLAN],
      });
      signal?.throwIfAborted();
      usage.add(reply?.usage);
      const answer = checkAnswer(reply, facts, priorities, run);
      if (answer) return { status: 'ok', ...answer, unverified: [], usage: usage.snapshot() };
    }
    return { status: 'unsupported_answer', usage: usage.snapshot() };
  };
}
