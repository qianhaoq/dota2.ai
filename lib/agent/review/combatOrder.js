/**
 * Compare a named last hit and the timing of BKB to the returned combat
 * log. No damage totals, visibility, hypothetical actions, or credit for
 * initiating a kill are interchangeable with the logged killing unit.
 */
import { CLOCK_RE, clockToSeconds } from './factEnvelope.js';
import { readerKeyPattern } from './zhHeroNames.js';
import { FIGHT_GAP } from '../../../packages/review-engine/src/trace/tools/shared.js';
import { logOrder } from '../../../packages/review-engine/src/trace/logOrder.js';

const list = a => Array.isArray(a) ? a : [];
const finite = d => Number.isFinite(d?.t);
const at = (event, second) => Math.floor(event.t) === second && clockToSeconds(event.clock) === second;

function ledger(row) {
  const timeline = row.ref.startsWith('timeline:');
  const events = timeline ? list(row.events) : [];
  const deaths = timeline ? events.filter(e => e.kind === 'death') : list(row.deaths_in_order);
  const uses = timeline ? events.filter(e => e.kind === 'item' && e.item === 'black_king_bar')
    .map(({t, clock, hero, row}) => ({t, clock, actor:hero, row})) : list(row.player_samples?.logged_bkb_uses_from_engagement);
  return { deaths: deaths.filter(finite), uses: uses.filter(finite) };
}

// A short replay for the model's own cited pauses. Only repeat data already
// visible in this run. A command timestamp is not an immunity interval.
export function orderReminder(row) {
  const { deaths, uses } = ledger(row);
  const { events, unknown } = logOrder([
    ...deaths.map(({ t, clock, killer, hero, row }) => ({ t, clock, killer, victim:hero, row })),
    ...uses.map(({ t, clock, actor, row }) => ({ t, clock, used_bkb:actor, row })),
  ]);
  return events.length ? { ref:row.ref, events, ...(unknown.size ? {order_unknown_at:[...unknown]} : {}) } : null;
}

// A named hero can die again. An earlier kill in a separate record cannot
// disprove a claim about the activation, even if the killer is the same.
// Require a single log spanning both sides of the command and a continuous
// death sequence, using exactly the grouping in matchFights.
function exchange(log, use) {
  if (!log.uses.some(u => u.t === use.t && u.actor === use.actor)) return [];
  const seq = log.deaths.slice().sort((a,b) => a.t - b.t);
  let right = seq.findIndex(d => d.t > use.t);
  if (right <= 0 || seq[right].t - seq[right-1].t > FIGHT_GAP) return [];
  let left = right - 1;
  while (left && seq[left].t - seq[left-1].t <= FIGHT_GAP) left--;
  while (right+1 < seq.length && seq[right+1].t - seq[right].t <= FIGHT_GAP) right++;
  return seq.slice(left, right+1);
}

// Require a direct statement with an explicit clock in the same clause.
// Resolve only names from this match. A wave, an earlier assist, a passive
// or plural subject is not a report of who was awarded a kill that second.
const subject = /^@(\w+)@(?:亲手)?(?:击杀了?|杀掉了?|收掉了?|杀死了?|killed|finishedoff|matóa|matastea|убил[аи]?)@(\w+)@$/iu;
const disposal = /^@(\w+)@(?:亲手)?把@(\w+)@(?:击杀|打死|收掉|杀掉)了?$/u;
const after = /^@(\w+)@(?:开了?|开启)(?:黑皇杖|BKB)(?:以|之)?后(?:把|将)?((?:@\w+@、?)+)(?:依次|先后|全)?(?:击杀|收掉|带走)了?$/iu;
const afterVerb = /^@(\w+)@(?:开了?(?:黑皇杖|BKB)后(?:击杀|收掉)了?|(?:used|activated)BKBthenkilled|usóBKBymatóa|прожалБКБизатемубил)@(\w+)@$/iu;
const directPronoun = /^@(\w+)@(?:[^@、]{1,12}、)?亲手把[他她](?:打倒|打死|击杀|收掉|杀掉)了?$/u;

export function combatCheck(player, names, labels, uncertain) {
  const tokens = Object.create(null);
  for (const [key, display] of Object.entries(names)) {
    if (!display || typeof display !== 'string' || !/^[a-z0-9_]+$/.test(key)) continue;
    const aliases = Object.keys(labels).filter(k => labels[k] === display);
    for (const s of [display, ...aliases]) {
      const k = s.toLowerCase();
      tokens[k] = k in tokens && tokens[k] !== '@'+key+'@' ? null : '@'+key+'@';
    }
  }
  const pattern = readerKeyPattern(tokens, true);
  return (sentence, rows, errors) => {
    if (!pattern || !player || !rows.length || !/\d:\d\d/.test(sentence) || sentence.includes('@')) return;
    if (/[?？]|假设|假定|要是|万一|\b(?:suppose|imagine|supón|imagina)\b|предположим/iu.test(sentence)) return;
    const logs = rows.filter(r => /^(?:timeline:\d+-\d+|fights:\w+:\d+)$/.test(r.ref)).map(ledger);
    if (!logs.length) return;
    const deaths = logs.flatMap(l => l.deaths);
    const uses = logs.flatMap(l => l.uses);
    // A fight and a timeline may report the same event. Two different
    // deaths, tied timestamps or conflicting attribution cannot break a tie.
    const certain = rows => rows.length && rows.every(r =>
      r.hero === rows[0].hero && r.killer === rows[0].killer && r.t === rows[0].t) ? rows[0] : null;
    for (const clause of sentence.split(/[，,]/)) {
      const times = clause.match(CLOCK_RE);
      if (times?.length !== 1 || uncertain.test(clause) || /[:：]\d{2}\.\d|[-–—~至约]/u.test(clause)) continue;
      const [clock] = times;
      const sec = clockToSeconds(clock);
      const q = clause.replace(/(?:\b(?:at|a las)|(?<!\p{L})в|在)?\s*\d{1,3}:\d\d/iu,' ')
        .replace(pattern, k => tokens[k.toLowerCase()])
        .replace(/你(?!们|方|家|队|的)|我(?!们|方|家|队|的)|\byou\b|(?<!\p{L})(?:ты|tú)(?!\p{L})/giu,'@'+player+'@')
        .replace(/\s+/gu,'').replace(/\.$/u,'').replace(/^matastea/iu,'@'+player+'@matastea');
      const direct = subject.exec(q) ?? disposal.exec(q);
      const claim = direct ?? directPronoun.exec(q);
      if (claim) {
        const d = certain(deaths.filter(d => at(d,sec) && (!direct || d.hero === direct[2])));
        if (d && names[d.hero] && names[d.killer] && d.killer !== claim[1]) {
          errors.add(clock+' '+d.hero+' was killed by '+d.killer+'. Keep last hit distinct from setup or damage.');
        }
      }
      const bkb = after.exec(q) ?? afterVerb.exec(q);
      if (!bkb) continue;
      const actor = bkb[1], activations = uses.filter(u => u.actor === actor && at(u,sec));
      if (!activations.length || !activations.every(u => u.t === activations[0].t)) continue;
      const use = activations[0];
      const exchangeDeaths = logs.flatMap(l => exchange(l, use));
      const victims = bkb[2].replace(/@/g,'').split('、');
      for (const victim of victims) {
        const d = certain(exchangeDeaths.filter(d => d.hero === victim));
        if (d?.killer === actor && d.t < use.t) {
          errors.add(d.clock+' '+actor+' killed '+victim+' before the '+clock+' BKB use.');
        }
      }
    }
  };
}
