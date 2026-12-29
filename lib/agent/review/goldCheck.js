import { clockToSeconds } from './factEnvelope.js';
import { replayCopy } from '../toolDescriptions.js';

const subject = /^(?:fights|state|decision):([^:]+):\d+$/;

// Tool payloads and cached evidence stay relative to the queried hero. Use
// only the affiliations visible in this run to read the signed amount from
// the reviewer's seat. Preserve non-enumerable fact envelopes on every copy.
export function playerGoldView(sources, player) {
  if (!player) return sources;
  const withFields = (obj, fields) => {
    const descriptors = Object.getOwnPropertyDescriptors(obj);
    for (const [key, value] of Object.entries(fields)) descriptors[key] = { enumerable:true, value };
    return Object.defineProperties({}, descriptors);
  };
  function view(row) {
    if (!row || typeof row !== 'object') return row;
    const who = subject.exec(row.ref)?.[1];
    if (who && who !== player.player_hero && Number.isFinite(row.my_team_gold_lead)) {
      const side = player.hero_sides?.[who];
      if (side === 'ally') return row;
      const delta = side === 'enemy' ? -row.my_team_gold_lead : null;
      const sample = row.gold_sample;
      return withFields(row, {
        my_team_gold_lead: delta,
        ...(sample ? { gold_sample: delta == null ? null : { ...sample, ahead: delta > 0 ? 'my_team' : delta < 0 ? 'enemy' : 'even' } } : {}),
      });
    }
    // Full fight lookup, brief fight rows, item decisions or a direct ref.
    const fields = {};
    for (const key of ['fight', 'fights', 'points']) {
      const child = row[key];
      if (Array.isArray(child)) {
        const next = child.map(view);
        if (next.some((v,i) => v !== child[i])) fields[key] = next;
      } else if (child?.ref) {
        const next = view(child);
        if (next !== child) fields[key] = next;
      }
    }
    return Object.keys(fields).length ? withFields(row, fields) : row;
  }
  return sources.map(view);
}

// A complete affirmative clause about team gold. A personal, kill or XP
// lead and a lead held earlier are different claims. A denial later in
// the sentence ("but we didn't win") doesn't negate this clause.
let phrases;
function claim(sentence) {
  if (/[?？]/.test(sentence)) return null;
  phrases ??= Object.entries(replayCopy.goldClaims).map(([side, patterns]) =>
    [side, new RegExp('^(?:' + patterns.join('|') + ')$', 'iu')]);
  const line = sentence.trim().replace(/^(?:(?:at|en|в|在)\s*)?\d+:\d\d(?:\.\d+)?[，,:：\s]*/iu, '');
  const clause = line.split(/[，。]|,(?!\d)/, 1)[0].trim().replace(/\.$/, '');
  const side = phrases.find(([, pattern]) => pattern.test(clause))?.[0];
  if (!side) return null;
  const figure = /(?:领先|落后)了?\s*(\d[\d,]*)/u.exec(clause);
  return { side, clause, value: figure ? Number(figure[1].replaceAll(',', '')) : null };
}

// A fight:N on the match overview uses the first death. A fights:hero:N
// lookup uses the first contact. Do not transfer a sample across a minute
// boundary or infer the exact second of a replay net-worth point.
export function checkGold(sentence, rows, player, sides, at, errors) {
  if (!player || at.length !== 1) return;
  const t = clockToSeconds(at[0]);
  const stated = claim(sentence);
  if (!stated || t == null) return;
  let sample, value;
  for (const r of rows) {
    const after = r.gold_sample_after?.minute_index === Math.floor(t / 60);
    const g = after ? r.gold_sample_after : r.gold_sample;
    if (!g || g.minute_index !== Math.floor(t / 60)) continue;
    const overview = /^fight:\d+$/.test(r.ref);
    const actor = subject.exec(r.ref)?.[1];
    if (!overview && actor !== player && !['ally','enemy'].includes(sides?.[actor])) continue;
    const amount = after ? r.my_team_gold_lead_2min_after : overview ? r.my_team_gold_lead_before : r.my_team_gold_lead;
    if (!Number.isFinite(amount) || !g.ahead || !g.source) continue;
    if (/net worth/iu.test(stated.clause) && g.source !== 'replay_net_worth') continue;
    if (/gold earned/iu.test(stated.clause) && g.source === 'replay_net_worth') continue;
    const event = overview ? Math.floor(r.from) : clockToSeconds(r.clock);
    if (clockToSeconds(r.engaged_at) !== t && event !== t
      && !(g.minute_index * 60 === t && g.source !== 'replay_net_worth')) continue;
    if (sample && (sample.ahead !== g.ahead || value !== amount)) return;
    sample = g;
    value = amount;
  }
  if (sample && (sample.ahead !== stated.side || stated.value != null && stated.value !== Math.abs(value))) {
    errors.add('Team gold at minute ' + sample.minute_index + ' (' + sample.source + '): ' + sample.ahead
      + ' by ' + Math.abs(value) + '. Check "' + sentence.slice(0, 100) + '".');
  }
}
