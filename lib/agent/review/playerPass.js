/**
 * Complete only missing seats, at most once, inside an admitted review.
 * The server owns the deadline and the completion. The packet contains
 * neither the focal player's history nor any generated text or cross-game
 * examples. This is deliberately not a way to amend the primary verdict.
 */
import { deepseekLanguageLock } from '../../aiLanguage.js';
import { namesIn } from '../evidence.js';
import { SUBMIT_REVIEW } from './schema.js';
import { inspectPlayers, playerInstructions } from './players.js';

export const SUBMIT_PLAYERS = {
  name: 'submit_players',
  description: 'Return one cue for each requested hero with a recorded clip.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['players'],
    properties: { players: SUBMIT_REVIEW.input_schema.properties.players },
  },
};

export const PLAYER_CONTEXT = 'Nearby lists adjacent observations by clip ref as [seconds,event,key,actor,target] within four seconds of the action. A death row has killer as actor and victim as target. A missing target, result or observation is unknown. Names are display labels for keys.';

export function playerSystem(lang) {
  return [
    deepseekLanguageLock(lang),
    'You coach a Dota 2 replay. Call submit_players once. For each supplied row, select a concrete decision worth replaying and copy its hero and exact ref.',
    'Speak as a coach watching the clip. Let the recorded order suggest a question, a well-timed move or a concrete alternative. Vary the sentence with each decision. A cast records an attempt. Sequence alone says nothing about causality, sight, intent or blame.',
    'Use third person and the names supplied for the action, player or target. Put the decision in words. The UI shows the clock and figures separately. Use the original identifiers in hero and ref.',
    lang === 'zh' ? '每人一句，四十字以内。像跟队友一起按暂停看录像。抓住这个人此刻最值得讨论的一件事，点出技能、目标或出手顺序。可以问他在等谁，也可以指出这一手替队友争取了什么。用每行 names 里的中文名。'
      : 'One short sentence per player, under 150 characters.',
  ].join('\n');
}

export function mergePlayerNotes(...groups) {
  const bySeat = new Map();
  for (const group of groups) {
    for (const note of group) if (!bySeat.has(note.slot)) bySeat.set(note.slot, note);
  }
  return [...bySeat.values()].sort((a, b) => a.slot - b.slot);
}

export async function fillMissingPlayers({ complete, dossier, players, lang, signal }) {
  if (!dossier || !complete || signal?.aborted) return null;
  const rows = dossier.rows.filter(r => r.clips.length && !players.some(p => p.hero === r.hero));
  if (!rows.length) return null;
  const requested = new Set(rows.map(r => r.hero));
  const format = playerInstructions(dossier).format + ' ' + PLAYER_CONTEXT;
  const packet = rows.map(row => {
    const nearby = dossier.nearby?.[row.slot] ?? {};
    const names = namesIn([row.hero, row.skills, row.bought, row.clips.map(c => c.slice(3)),
      Object.values(nearby).flatMap(events => events.map(e => e.slice(2)))], lang);
    return { ...row, nearby, names };
  });
  const request = {
    system: playerSystem(lang),
    messages: [{ role: 'user', content: JSON.stringify({ format, rows: packet }) }],
    tools: [SUBMIT_PLAYERS],
    playerClips: true,
    signal,
  };
  // No retry or fallback-provider restart for an optional batch. Preserve
  // charge accounting even for a malformed, truncated or unsupported reply.
  let reply;
  try {
    reply = await complete(request);
  } catch {
    return { notes: [], requested: rows.length, status: 'failed' };
  }
  if (!reply) return null; // job lacks remaining time for a request
  const call = reply.toolCalls?.length === 1 ? reply.toolCalls[0] : null;
  const valid = !signal?.aborted && !reply.truncated && !call?.argsError &&
    call?.name === SUBMIT_PLAYERS.name && Array.isArray(call.args?.players);
  const checked = valid ? inspectPlayers(call.args.players, dossier, lang) : { notes: [], rejected: [] };
  const notes = checked.notes.filter(n => requested.has(n.hero));
  const acceptedHeroes = new Set(notes.map(n => n.hero));
  const rejected = [];
  if (valid) {
    for (const r of checked.rejected) {
      if (!r.hero || r.reason === 'unknown_hero' || requested.has(r.hero)) rejected.push(r);
    }
    for (const n of checked.notes) {
      if (!requested.has(n.hero)) rejected.push({ hero: n.hero, ref: n.clips[0]?.ref ?? null, reason: 'not_requested' });
    }
    const accounted = new Set([...acceptedHeroes, ...rejected.map(r => r.hero).filter(Boolean)]);
    for (const hero of requested) {
      if (!accounted.has(hero)) rejected.push({ hero, ref: null, reason: 'omitted' });
    }
  }
  return { notes, requested: rows.length, usage: reply.usage,
    ...(rejected.length ? { rejected } : {}),
    status: !valid ? 'invalid' : notes.length === rows.length ? 'complete' : 'partial' };
}
