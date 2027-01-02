/**
 * Complete only missing seats, at most once, inside an admitted review.
 * The server owns the deadline and the completion. The packet contains
 * neither the focal player's history nor any generated text or cross-game
 * examples. This is deliberately not a way to amend the primary verdict.
 */
import { deepseekLanguageLock } from '../../aiLanguage.js';
import { SUBMIT_REVIEW } from './schema.js';
import { bindPlayers, playerInstructions } from './players.js';

export const SUBMIT_PLAYERS = {
  name: 'submit_players',
  description: 'Return one cue for each requested hero with a recorded clip.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['players'],
    properties: { players: SUBMIT_REVIEW.input_schema.properties.players },
  },
};

export function playerSystem(lang) {
  return [
    deepseekLanguageLock(lang),
    'You coach a Dota 2 replay. Call submit_players once. For each supplied row, select a concrete decision worth replaying and copy its hero and exact ref.',
    'Write a short spoken coaching cue in third person. Use the spell, item or opponent from that clip to explain what to repeat, or a specific alternative with the condition that makes it useful. Treat a death as a death, not proof of a mistake.',
    'A clip shows one action. Its outcome, player intent and line of sight are unknown. The player sees the clock, totals and clip separately. Use words rather than figures. Use localized names in the prose and the original identifiers in hero and ref.',
    lang === 'zh' ? '每人一句，控制在四十字以内。说清这次出手留给谁、等什么或怎么接。' : 'One short sentence per player, under 150 characters.',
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
  const { format } = playerInstructions(dossier);
  const request = {
    system: playerSystem(lang),
    messages: [{ role: 'user', content: JSON.stringify({ format, rows }) }],
    tools: [SUBMIT_PLAYERS],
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
  const notes = valid ? bindPlayers(call.args.players, dossier, lang)
    .filter(n => requested.has(n.hero)) : [];
  return { notes, requested: rows.length, usage: reply.usage,
    status: !valid ? 'invalid' : notes.length === rows.length ? 'complete' : 'partial' };
}
